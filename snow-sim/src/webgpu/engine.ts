// WebGPU 造雪引擎
// 数据流:
//   CPU(权威) -- 逐小时高斯沉积 --> SnowField.depth
//        | setSnowField 同步量化差值
//        v
//   GPU snowAtomic(i32) <-- compute 粒子落地 atomicAdd(可视化实时薄沉积)
//        + ground(f32) --> 地形顶点着色实时抬升
//   GPU 粒子:环形池,寿命/出界/落地即按发射权重在某台炮口重生
import { SIM } from '../sim/config';
import { sampleField } from '../sim/terrain';
import { OrbitCamera } from './camera';
import { mat4TranslateRotateY } from './mat4';
import { RENDER_WGSL, SIM_WGSL } from './shaders';

export interface GunFrameState {
  /** 炮口世界坐标 */
  origin: [number, number, number];
  /** 朝向角(弧度,0=+Z) */
  headingRad: number;
  /** 仰角(弧度) */
  elevationRad: number;
  /** 初速度 m/s */
  speed: number;
  /** 喷射半角(弧度) */
  spreadRad: number;
  /** 发射权重(本帧出雪份额,0 表示不发射) */
  emitWeight: number;
  /** 每个粒子落地沉积厚度(米) */
  depositPerParticle: number;
  /** 射程(格) */
  rangeCells: number;
}

const DEPTH_QUANT = 1e-7; // 积雪原子单位:0.1 微米,保证薄沉积不被量化归零
const GRAVITY = 9.81;
const DRAG = 0.42;
const WORKGROUP = 256;

const SIM_UNIFORM_SIZE = 64;
const RENDER_UNIFORM_SIZE = 176; // 相机144 + params16 + grid16
const GUN_GPU_SIZE = 48;
const PARTICLE_SIZE = 48;
const MAX_GUNS = 32;

export class SnowGpuEngine {
  readonly canvas: HTMLCanvasElement;
  readonly camera: OrbitCamera;
  private device!: GPUDevice;
  private context!: GPUCanvasContext;
  private format!: GPUTextureFormat;

  private simPipeline!: GPUComputePipeline;
  private convertPipeline!: GPUComputePipeline;
  private terrainPipeline!: GPURenderPipeline;
  private particlePipeline!: GPURenderPipeline;
  private gunPipeline!: GPURenderPipeline;

  private simUniforms!: GPUBuffer;
  private renderUniforms!: GPUBuffer;
  private particleBuffer!: GPUBuffer;
  private gunBuffer!: GPUBuffer;
  private gunTransformBuffer!: GPUBuffer;
  private groundBuffer!: GPUBuffer;
  private snowBuffer!: GPUBuffer;
  private snowDepthBuffer!: GPUBuffer;
  private gunIndexBuffer!: GPUBuffer;

  private computeBindGroup!: GPUBindGroup;
  private convertBindGroup!: GPUBindGroup;
  private renderBindGroup!: GPUBindGroup;

  private cols = 0;
  private rows = 0;
  private cell = 2;
  private ground!: Float32Array;
  private particleCount = SIM.particleCount;
  private gunStates: GunFrameState[] = [];
  private wind: [number, number, number] = [0, 0, 0];
  private turbulence = 0.6;
  private renderMode: 0 | 1 = 0;
  private targetDepth: number = SIM.defaultTargetDepth;
  private frame = 0;
  private simTime = 0;
  private running = false;
  private lastT = 0;
  private rafId = 0;
  private fps = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  onFps?: (fps: number) => void;
  onPick?: (gx: number, gz: number) => void;
  private resizeObserver?: ResizeObserver;

  constructor(canvas: HTMLCanvasElement, target: [number, number, number]) {
    this.canvas = canvas;
    this.camera = new OrbitCamera(canvas, target);
    canvas.addEventListener('dblclick', this.handleDblClick);
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.gpu;
  }

  async init(ground: Float32Array, cols: number, rows: number, cell: number): Promise<void> {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('未找到支持 WebGPU 的 GPU 适配器');
    this.device = await adapter.requestDevice();
    this.device.lost.then((info) => {
      if (info.reason !== 'destroyed') console.error('GPU device lost:', info.message);
    });
    this.device.addEventListener('uncapturederror', (e) => {
      console.error('WebGPU error:', (e as GPUUncapturedErrorEvent).error.message);
    });
    this.format = navigator.gpu.getPreferredCanvasFormat();
    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) throw new Error('无法获取 WebGPU canvas context');
    this.context = ctx;
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.cols = cols;
    this.rows = rows;
    this.cell = cell;
    this.ground = ground;

    const simModule = this.device.createShaderModule({ code: SIM_WGSL });
    const renderModule = this.device.createShaderModule({ code: RENDER_WGSL });
    const shaderChecks = await Promise.all([
      simModule.getCompilationInfo(),
      renderModule.getCompilationInfo(),
    ]);
    for (const [idx, info] of shaderChecks.entries()) {
      for (const m of info.messages) {
        console.warn(`WGSL[${idx}] ${m.type} ${m.lineNum}:${m.linePos} ${m.message}`);
      }
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) {
        throw new Error(
          `WGSL 编译错误:${errs
            .map((m) => `${m.lineNum}:${m.linePos} ${m.message}`)
            .join(' | ')}`,
        );
      }
    }

    // ---- buffers ----
    this.simUniforms = this.device.createBuffer({ size: SIM_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.renderUniforms = this.device.createBuffer({ size: RENDER_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.groundBuffer = this.device.createBuffer({ size: ground.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.groundBuffer, 0, ground);

    const n = cols * rows;
    this.snowBuffer = this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.snowDepthBuffer = this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.gunBuffer = this.device.createBuffer({ size: GUN_GPU_SIZE * MAX_GUNS, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.gunTransformBuffer = this.device.createBuffer({ size: 64 * MAX_GUNS, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.particleBuffer = this.device.createBuffer({ size: PARTICLE_SIZE * this.particleCount, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.seedParticles();

    // 立方体索引(36)
    const cubeIdx = new Uint16Array([
      0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
      1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
    ]);
    this.gunIndexBuffer = this.device.createBuffer({ size: cubeIdx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.gunIndexBuffer, 0, cubeIdx);

    // ---- compute pipeline ----
    this.simPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: simModule, entryPoint: 'simulate' },
    });
    this.computeBindGroup = this.device.createBindGroup({
      layout: this.simPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.simUniforms } },
        { binding: 1, resource: { buffer: this.particleBuffer } },
        { binding: 2, resource: { buffer: this.snowBuffer } },
        { binding: 3, resource: { buffer: this.groundBuffer } },
        { binding: 4, resource: { buffer: this.gunBuffer } },
      ],
    });

    // ---- 原子积雪 -> f32 转换管线(渲染前每帧执行) ----
    this.convertPipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: { module: simModule, entryPoint: 'convertDepth' },
    });
    this.convertBindGroup = this.device.createBindGroup({
      layout: this.convertPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.simUniforms } },
        { binding: 2, resource: { buffer: this.snowBuffer } },
        { binding: 5, resource: { buffer: this.snowDepthBuffer } },
      ],
    });

    // ---- render pipelines ----
    const camLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = this.device.createPipelineLayout({ bindGroupLayouts: [camLayout] });

    this.terrainPipeline = this.device.createRenderPipeline({
      layout,
      vertex: { module: renderModule, entryPoint: 'terrainVertex' },
      fragment: { module: renderModule, entryPoint: 'terrainFragment', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { depthWriteEnabled: true, depthCompare: 'less', format: 'depth24plus' },
    });
    this.particlePipeline = this.device.createRenderPipeline({
      layout,
      vertex: { module: renderModule, entryPoint: 'particleVertex' },
      fragment: {
        module: renderModule,
        entryPoint: 'particleFragment',
        targets: [{ format: this.format, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } } }],
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: { depthWriteEnabled: false, depthCompare: 'less', format: 'depth24plus' },
    });
    this.gunPipeline = this.device.createRenderPipeline({
      layout,
      vertex: { module: renderModule, entryPoint: 'gunVertex' },
      fragment: { module: renderModule, entryPoint: 'gunFragment', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { depthWriteEnabled: true, depthCompare: 'less', format: 'depth24plus' },
    });

    this.renderBindGroup = this.device.createBindGroup({
      layout: camLayout,
      entries: [
        { binding: 0, resource: { buffer: this.renderUniforms } },
        { binding: 1, resource: { buffer: this.groundBuffer } },
        { binding: 2, resource: { buffer: this.snowDepthBuffer } },
        { binding: 3, resource: { buffer: this.particleBuffer } },
        { binding: 4, resource: { buffer: this.gunTransformBuffer } },
      ],
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
  }

  /** 初始粒子:错峰寿命,避免开机瞬间全体重生 */
  private seedParticles(): void {
    const data = new ArrayBuffer(PARTICLE_SIZE * this.particleCount);
    const f32 = new Float32Array(data);
    for (let i = 0; i < this.particleCount; i++) {
      const o = i * 12;
      f32[o + 4] = 0; f32[o + 5] = 0; f32[o + 6] = 0; // vel
      f32[o + 7] = Math.random() * SIM.particleMaxLife;
      f32[o + 8] = Math.random(); // seed
      f32[o + 9] = 0; // 休眠,等首帧 respawn
    }
    this.device.queue.writeBuffer(this.particleBuffer, 0, data);
  }

  setGuns(states: GunFrameState[]): void {
    this.gunStates = states.slice(0, MAX_GUNS);
    const gpu = new ArrayBuffer(GUN_GPU_SIZE * MAX_GUNS);
    const view = new DataView(gpu);
    const transforms = new Float32Array(16 * MAX_GUNS);
    for (let i = 0; i < states.length && i < MAX_GUNS; i++) {
      const g = states[i];
      const o = i * 12;
      view.setFloat32((o + 0) * 4, g.origin[0], true);
      view.setFloat32((o + 1) * 4, g.origin[1], true);
      view.setFloat32((o + 2) * 4, g.origin[2], true);
      view.setFloat32((o + 3) * 4, g.emitWeight, true);
      // 方向:heading 绕 Y,elevation 仰角
      const ce = Math.cos(g.elevationRad);
      const dx = Math.sin(g.headingRad) * ce;
      const dy = Math.sin(g.elevationRad);
      const dz = Math.cos(g.headingRad) * ce;
      view.setFloat32((o + 4) * 4, dx, true);
      view.setFloat32((o + 5) * 4, dy, true);
      view.setFloat32((o + 6) * 4, dz, true);
      view.setFloat32((o + 7) * 4, g.speed, true);
      view.setFloat32((o + 8) * 4, g.spreadRad, true);
      view.setFloat32((o + 9) * 4, g.depositPerParticle, true);
      view.setFloat32((o + 10) * 4, g.rangeCells, true);
      view.setFloat32((o + 11) * 4, g.emitWeight > 0 ? 1 : 0, true);
      // 标记立方体:放在炮位地面
      const m = mat4TranslateRotateY(g.origin[0], g.origin[1] - 2.4, g.origin[2], g.headingRad);
      transforms.set(m, i * 16);
    }
    this.device.queue.writeBuffer(this.gunBuffer, 0, gpu);
    this.device.queue.writeBuffer(this.gunTransformBuffer, 0, transforms);
  }

  setWind(wx: number, wy: number, wz: number, turbulence = 0.6): void {
    this.wind = [wx, wy, wz];
    this.turbulence = turbulence;
  }

  setRenderMode(mode: 0 | 1, targetDepth?: number): void {
    this.renderMode = mode;
    if (targetDepth !== undefined) this.targetDepth = targetDepth;
  }

  /** CPU 雪场全量同步(重置/加载计划后) */
  resetSnowField(depth: Float32Array): void {
    const quant = new Int32Array(depth.length);
    for (let i = 0; i < depth.length; i++) quant[i] = Math.round(depth[i] / DEPTH_QUANT);
    this.device.queue.writeBuffer(this.snowBuffer, 0, quant);
  }

  /** CPU 小时级推演后,按差值增量同步(GPU 自身的实时沉积保留) */
  syncSnowDelta(prev: Float32Array, next: Float32Array): void {
    const n = prev.length;
    const delta = new Int32Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      const d = Math.round((next[i] - prev[i]) / DEPTH_QUANT);
      if (d !== 0) {
        delta[i] = d;
        any = true;
      }
    }
    if (any) this.device.queue.writeBuffer(this.snowBuffer, 0, delta);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastT = performance.now();
    const loop = (t: number) => {
      if (!this.running) return;
      const dt = Math.min(0.05, (t - this.lastT) / 1000);
      this.lastT = t;
      this.frame++;
      this.simTime += dt;
      this.renderFrame(dt);
      this.fpsAccum += dt;
      this.fpsFrames++;
      if (this.fpsAccum >= 0.5) {
        this.fps = this.fpsFrames / this.fpsAccum;
        this.onFps?.(this.fps);
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  private renderFrame(dt: number): void {
    const device = this.device;
    const simData = new ArrayBuffer(SIM_UNIFORM_SIZE);
    const simView = new DataView(simData);
    simView.setFloat32(0, dt, true);
    simView.setFloat32(4, this.simTime, true);
    simView.setFloat32(8, this.particleCount, true);
    simView.setFloat32(12, this.gunStates.length, true);
    simView.setFloat32(16, this.wind[0], true);
    simView.setFloat32(20, this.wind[1], true);
    simView.setFloat32(24, this.wind[2], true);
    simView.setFloat32(28, this.turbulence, true);
    simView.setFloat32(32, GRAVITY, true);
    simView.setFloat32(36, DRAG, true);
    simView.setFloat32(40, DEPTH_QUANT, true);
    simView.setFloat32(44, this.cell, true);
    simView.setUint32(48, this.cols, true);
    simView.setUint32(52, this.rows, true);
    simView.setUint32(56, this.frame, true);
    device.queue.writeBuffer(this.simUniforms, 0, simData);

    // 渲染 uniforms:view / proj / eye / params
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const view = this.camera.view();
    const proj = this.camera.proj(aspect);
    const render = new ArrayBuffer(RENDER_UNIFORM_SIZE);
    const rf = new Float32Array(render);
    // 与 WGSL struct CameraUniforms{ view, proj, eye } 内存顺序一致
    rf.set(view, 0);
    rf.set(proj, 16);
    const eye = this.camera.eye();
    rf.set(eye, 32);
    rf[36] = this.renderMode;
    rf[37] = this.targetDepth;
    rf[38] = DEPTH_QUANT;
    rf[39] = this.simTime;
    // grid vec4 偏移 40
    rf[40] = this.cols;
    rf[41] = this.rows;
    rf[42] = this.cell;
    rf[43] = 0;
    device.queue.writeBuffer(this.renderUniforms, 0, render);

    const encoder = device.createCommandEncoder();
    // compute:粒子积分 + 积雪原子累加
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.simPipeline);
      pass.setBindGroup(0, this.computeBindGroup);
      pass.dispatchWorkgroups(Math.ceil(this.particleCount / WORKGROUP));
      pass.end();
    }
    // 原子积雪量化值 -> f32 米(供只读渲染管线)
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.convertPipeline);
      pass.setBindGroup(0, this.convertBindGroup);
      pass.dispatchWorkgroups(Math.ceil(this.cols * this.rows / WORKGROUP));
      pass.end();
    }
    // render
    const depthTex = this.device.createTexture({
      size: [this.canvas.width, this.canvas.height],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.09, g: 0.12, b: 0.16, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setBindGroup(0, this.renderBindGroup);
    // 地形:(cols-1)*(rows-1) 个 quad
    pass.setPipeline(this.terrainPipeline);
    pass.draw(6 * (this.cols - 1) * (this.rows - 1));
    // 雪粒
    pass.setPipeline(this.particlePipeline);
    pass.draw(4, this.particleCount);
    // 雪炮
    if (this.gunStates.length) {
      pass.setPipeline(this.gunPipeline);
      pass.setIndexBuffer(this.gunIndexBuffer, 'uint16');
      pass.drawIndexed(36, this.gunStates.length);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    depthTex.destroy();
  }

  private resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** 双击拾取:射线与地形(按当前地面高程近似)求交,返回网格坐标 */
  private handleDblClick = (e: MouseEvent) => {
    if (!this.onPick) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    const eye = this.camera.eye();
    const aspect = this.canvas.width / this.canvas.height;
    const f = Math.tan(this.camera.fov / 2);
    const yaw = this.camera.yaw;
    const pitch = this.camera.pitch;
    const fwd = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up = [
      -Math.sin(yaw) * Math.sin(pitch),
      Math.cos(pitch),
      -Math.cos(yaw) * Math.sin(pitch),
    ];
    const dir = [
      fwd[0] + right[0] * ndcX * f * aspect + up[0] * ndcY * f,
      fwd[1] + right[1] * ndcX * f * aspect + up[1] * ndcY * f,
      fwd[2] + right[2] * ndcX * f * aspect + up[2] * ndcY * f,
    ];
    const dl = Math.hypot(dir[0], dir[1], dir[2]);
    dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
    // 步进求交:固定步长沿射线走,走到地表以下即返回
    let t = 0;
    while (t < 2000) {
      const x = eye[0] + dir[0] * t;
      const y = eye[1] + dir[1] * t;
      const z = eye[2] + dir[2] * t;
      const gx = x / this.cell;
      const gz = z / this.cell;
      if (gx < 0 || gz < 0 || gx >= this.cols - 1 || gz >= this.rows - 1) return;
      const h = sampleField(this.ground, this.cols, this.rows, gx, gz);
      if (y <= h + 0.5) {
        this.onPick(gx, gz);
        return;
      }
      t += Math.max(1, this.cell * 0.5);
    }
  };

  /** 外部查询当前 FPS */
  getFps(): number {
    return this.fps;
  }

  dispose(): void {
    this.stop();
    this.camera.dispose();
    this.canvas.removeEventListener('dblclick', this.handleDblClick);
    this.resizeObserver?.disconnect();
    this.device?.destroy();
  }
}
