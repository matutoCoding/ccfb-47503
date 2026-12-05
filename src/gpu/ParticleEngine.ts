/**
 * 雪粒粒子引擎：WebGPU compute 积分 + 点精灵渲染，10 万粒子目标 ≥45 FPS。
 * 不支持 WebGPU 时自动回退到 CPU(JS) 积分 + Canvas2D 渲染。
 */
import { RENDER_WGSL, SIM_WGSL } from './shaders.ts';
import { initWebGPU } from './device.ts';

export interface EmitterConfig {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  /** 锥形散布角（弧度） */
  spread: number;
  /** 初速度 m/s */
  speed: number;
  /** 俯仰产生的向上初速分量 m/s（世界 +Y），让粒子走抛物线 */
  upVel: number;
  muzzleHeight: number;
  /** 发射权重（多雪机之间分配粒子数） */
  weight: number;
}

export interface Camera2D {
  /** 世界米 → 像素 */
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface EngineStats {
  fps: number;
  particles: number;
  backend: 'WebGPU' | 'CPU2D';
  frameMs: number;
}

const PARTICLE_COUNT = 100_000;
const FLOATS_PER_EMITTER = 9;
/** emitter 缓冲区槽位上限（单雪道雪机数实际远低于此） */
const MAX_EMITTERS = 64;

export class ParticleEngine {
  readonly particleCount = PARTICLE_COUNT;
  private canvas: HTMLCanvasElement;
  private stats: EngineStats = { fps: 0, particles: PARTICLE_COUNT, backend: 'CPU2D', frameMs: 0 };
  private onStats?: (s: EngineStats) => void;

  private device: GPUDevice | null = null;
  private context: GPUCanvasContext | null = null;
  private simPipeline: GPUComputePipeline | null = null;
  private renderPipeline: GPURenderPipeline | null = null;
  private simBindGroup: GPUBindGroup | null = null;
  private renderBindGroup: GPUBindGroup | null = null;
  private paramBuffer: GPUBuffer | null = null;
  private cameraBuffer: GPUBuffer | null = null;
  private emitterBuffer: GPUBuffer | null = null;
  private buffers: GPUBuffer[] = [];
  private format: GPUTextureFormat = 'bgra8unorm';

  // CPU 回退状态
  private cpu: {
    px: Float32Array; py: Float32Array; vx: Float32Array; vy: Float32Array;
    age: Float32Array; life: Float32Array;
    ctx: CanvasRenderingContext2D;
  } | null = null;

  private emitters: EmitterConfig[] = [];
  private wind = { x: 0, y: 0 };
  // 世界坐标 +Y 朝上（与地图一致），重力把粒子拉向低 Y（山下）
  private gravity = 9.8;
  private groundY = 0;
  private camera: Camera2D = { scale: 1, offsetX: 0, offsetY: 0 };
  private dpr = 1;
  private running = false;
  private raf = 0;
  private lastT = 0;
  private time = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;

  constructor(canvas: HTMLCanvasElement, onStats?: (s: EngineStats) => void) {
    this.canvas = canvas;
    this.onStats = onStats;
  }

  async init(): Promise<EngineStats['backend']> {
    const gpu = await initWebGPU();
    if (gpu) {
      try {
        await this.initGpu(gpu.device);
        this.stats.backend = 'WebGPU';
        return 'WebGPU';
      } catch (err) {
        console.warn('WebGPU 管线创建失败，回退 CPU', err);
      }
    }
    this.initCpu();
    this.stats.backend = 'CPU2D';
    return 'CPU2D';
  }

  // ---------------- WebGPU ----------------

  private async initGpu(device: GPUDevice): Promise<void> {
    this.device = device;
    const ctx = this.canvas.getContext('webgpu');
    if (!ctx) throw new Error('webgpu context unavailable');
    this.context = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format: this.format, alphaMode: 'premultiplied' });

    const simModule = device.createShaderModule({ code: SIM_WGSL });
    const renderModule = device.createShaderModule({ code: RENDER_WGSL });

    // WGSL 编译错误是异步 validation，createShaderModule 不会同步抛错，
    // 必须主动查询编译信息，否则会得到一个"看似成功、实则无效"的管线。
    const [simInfo, renderInfo] = await Promise.all([
      simModule.getCompilationInfo(),
      renderModule.getCompilationInfo(),
    ]);
    const messages = [...simInfo.messages, ...renderInfo.messages].filter((m) => m.type === 'error');
    if (messages.length) {
      throw new Error(`WGSL 编译失败：${messages.map((m) => m.message).join('; ')}`);
    }

    this.simPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: simModule, entryPoint: 'main' },
    });

    this.renderPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: renderModule,
        entryPoint: 'vs',
      },
      fragment: {
        module: renderModule,
        entryPoint: 'fs',
        targets: [{
          format: this.format,
          // 标准 alpha 合成：fragment 输出非预乘颜色，用 src-alpha 混合实现透明叠加，
          // 保证粒子画布在地图层之上正确透出下层内容
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    const n = PARTICLE_COUNT;
    const makeStorage = (): GPUBuffer =>
      device.createBuffer({
        size: Math.max(16, n * 4),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

    this.buffers = [
      makeStorage(), makeStorage(), makeStorage(), makeStorage(),
      makeStorage(), makeStorage(),
    ];
    // 初始粒子：全部标记为"死亡"，第一帧由 compute 重生
    const deadAge = new Float32Array(n).fill(999);
    const zeroLife = new Float32Array(n).fill(0);
    device.queue.writeBuffer(this.buffers[4], 0, deadAge);
    device.queue.writeBuffer(this.buffers[5], 0, zeroLife);

    this.paramBuffer = device.createBuffer({
      // Params 含 12 个 f32（48 字节），uniform 按 16 字节对齐
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cameraBuffer = device.createBuffer({
      // Camera 含 6 个 f32（24 字节），补齐到 32
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.emitterBuffer = device.createBuffer({
      size: MAX_EMITTERS * FLOATS_PER_EMITTER * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this.simBindGroup = device.createBindGroup({
      layout: this.simPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.paramBuffer } },
        ...this.buffers.map((b, i) => ({ binding: i + 1, resource: { buffer: b } })),
        { binding: 7, resource: { buffer: this.emitterBuffer } },
      ],
    });
    this.renderBindGroup = device.createBindGroup({
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.cameraBuffer } },
        { binding: 1, resource: { buffer: this.buffers[0] } },
        { binding: 2, resource: { buffer: this.buffers[1] } },
        { binding: 3, resource: { buffer: this.buffers[4] } },
        { binding: 4, resource: { buffer: this.buffers[5] } },
      ],
    });
  }

  private writeEmitters(): void {
    const data = new Float32Array(MAX_EMITTERS * FLOATS_PER_EMITTER);
    const ems = this.emitters.slice(0, MAX_EMITTERS);
    ems.forEach((e, i) => {
      data.set(
        [e.x, e.y, e.dirX, e.dirY, e.spread, e.speed, e.upVel, e.muzzleHeight, e.weight],
        i * FLOATS_PER_EMITTER,
      );
    });
    if (this.device && this.emitterBuffer) {
      this.device.queue.writeBuffer(this.emitterBuffer, 0, data);
    }
    if (this.cpu) this.cpuEmitters = this.emitters;
  }

  // ---------------- CPU 回退 ----------------

  private cpuEmitters: EmitterConfig[] = [];

  private initCpu(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    const n = PARTICLE_COUNT;
    this.cpu = {
      px: new Float32Array(n), py: new Float32Array(n),
      vx: new Float32Array(n), vy: new Float32Array(n),
      age: new Float32Array(n).fill(999),
      life: new Float32Array(n),
      ctx,
    };
    this.cpuEmitters = this.emitters;
  }

  private hash(n: number): number {
    let x = (n | 0) >>> 0;
    x = Math.imul(x ^ 2747636419, 2654435769);
    x = Math.imul(x ^ (x >>> 16), 2246822519);
    x ^= x >>> 16;
    return x / 4294967296;
  }

  private stepCpu(dt: number): void {
    const c = this.cpu!;
    const ems = this.cpuEmitters;
    if (!ems.length) return;
    const totalW = ems.reduce((a, e) => a + e.weight, 0) || 1;
    const n = PARTICLE_COUNT;
    const g = this.gravity;
    const drag = 0.35;
    for (let i = 0; i < n; i++) {
      let px = c.px[i];
      let py = c.py[i];
      let vx = c.vx[i];
      let vy = c.vy[i];
      let a = c.age[i] + dt;
      if (a >= c.life[i] || py <= this.groundY) {
        const r0 = this.hash(i + Math.floor(this.time * 1000));
        let acc = 0;
        let ei = ems.length - 1;
        for (let k = 0; k < ems.length; k++) {
          acc += ems[k].weight / totalW;
          if (r0 <= acc) { ei = k; break; }
        }
        const em = ems[ei];
        const r1 = this.hash(i * 7 + 13);
        const r2 = this.hash(i * 13 + 41);
        const jitter = (r1 - 0.5) * em.spread;
        const cos = Math.cos(jitter);
        const sin = Math.sin(jitter);
        const dirX = em.dirX * cos - em.dirY * sin;
        const dirY = em.dirX * sin + em.dirY * cos;
        const speed = em.speed * (0.75 + 0.5 * r2);
        px = em.x;
        py = em.y + em.muzzleHeight;
        vx = dirX * speed + this.wind.x * 0.25;
        vy = dirY * speed + em.upVel;
        a = 0;
        c.life[i] = 3 + this.hash(i + 99) * 4;
      } else {
        // 世界 +Y 朝上：重力沿 -Y（g 为正值，加速度取 -g）
        vx += (this.wind.x - vx) * drag * dt;
        vy += (-g + (this.wind.y - vy) * drag) * dt;
        px += vx * dt;
        py += vy * dt;
      }
      c.px[i] = px; c.py[i] = py; c.vx[i] = vx; c.vy[i] = vy; c.age[i] = a;
    }
  }

  private renderCpu(): void {
    const c = this.cpu!;
    const ctx = c.ctx;
    // camera 为 CSS 像素，backing store 为物理像素，统一乘 dpr
    const scale = this.camera.scale * this.dpr;
    const offsetX = this.camera.offsetX * this.dpr;
    const offsetY = this.camera.offsetY * this.dpr;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(235,242,255,0.85)';
    const n = PARTICLE_COUNT;
    const dot = Math.max(1, this.dpr);
    for (let i = 0; i < n; i++) {
      const sx = c.px[i] * scale + offsetX;
      const sy = h - (c.py[i] * scale + offsetY);
      if (sx < -4 || sy < -4 || sx > w + 4 || sy > h + 4) continue;
      const frac = Math.min(1, c.age[i] / Math.max(c.life[i], 0.001));
      ctx.globalAlpha = Math.min(1, frac * 6) * (1 - frac * frac * 0.35);
      ctx.fillRect(sx - dot, sy - dot, dot * 2, dot * 2);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------- 公共 API ----------------

  setEmitters(ems: EmitterConfig[]): void {
    this.emitters = ems;
    this.writeEmitters();
  }

  setWind(x: number, y: number): void {
    this.wind = { x, y };
  }

  setGround(y: number): void {
    this.groundY = y;
  }

  setCamera(cam: Camera2D): void {
    this.camera = cam;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastT = performance.now();
    const loop = (t: number) => {
      if (!this.running) return;
      const dt = Math.min(0.05, (t - this.lastT) / 1000);
      this.lastT = t;
      this.time += dt;
      const frameStart = performance.now();
      this.frame(dt);
      const frameMs = performance.now() - frameStart;

      this.fpsAccum += dt;
      this.fpsFrames++;
      if (this.fpsAccum >= 0.5) {
        this.stats.fps = Math.round(this.fpsFrames / this.fpsAccum);
        this.stats.frameMs = Math.round(frameMs * 100) / 100;
        this.onStats?.({ ...this.stats });
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** 释放全部 GPU 资源；页面卸载时调用，避免反复进出造成缓冲区/管线泄漏 */
  dispose(): void {
    this.stop();
    if (!this.device) return;
    for (const b of this.buffers) b.destroy();
    this.buffers = [];
    this.paramBuffer?.destroy();
    this.cameraBuffer?.destroy();
    this.emitterBuffer?.destroy();
    this.paramBuffer = null;
    this.cameraBuffer = null;
    this.emitterBuffer = null;
    this.simPipeline = null;
    this.renderPipeline = null;
    this.simBindGroup = null;
    this.renderBindGroup = null;
    try {
      this.context?.unconfigure();
    } catch {
      // 上下文可能已随 canvas 移除，忽略
    }
    this.context = null;
    this.device = null;
    this.cpu = null;
  }

  private frame(dt: number): void {
    if (this.device && this.context && this.simPipeline && this.renderPipeline) {
      this.frameGpu(dt);
    } else if (this.cpu) {
      this.stepCpu(dt);
      this.renderCpu();
    }
  }

  private frameGpu(dt: number): void {
    const device = this.device!;
    // Params 结构含 f32 与 u32 混合字段，必须用共享 ArrayBuffer 的双视图写入，
    // 否则 u32 会被按 f32 位模式解释（粒子数被读成约 12 亿，边界守卫失效）。
    const paramBytes = new ArrayBuffer(48);
    const pf = new Float32Array(paramBytes);
    const pu = new Uint32Array(paramBytes);
    pf[0] = dt;
    pu[1] = PARTICLE_COUNT;          // particleCount: u32
    pu[2] = Math.max(1, Math.min(MAX_EMITTERS, this.emitters.length)); // emitterCount: u32
    pf[3] = this.wind.x;
    pf[4] = this.wind.y;
    pf[5] = this.gravity;
    pf[6] = 0.35;                    // drag：较低阻力，保持雪粒横向动量形成扇形
    pf[7] = this.groundY;
    pf[8] = this.time;
    // pf[9], pf[10] 为填充
    device.queue.writeBuffer(this.paramBuffer!, 0, paramBytes);

    const cam = new Float32Array([
      // 画布 backing store 是物理像素，camera 的 scale/offset 是 CSS 像素，统一乘 dpr。
      // 字段顺序须与 WGSL Camera 结构一致：scale, offsetX, offsetY, canvasW, canvasH, pointSize
      this.camera.scale * this.dpr,
      this.camera.offsetX * this.dpr,
      this.camera.offsetY * this.dpr,
      this.canvas.width,
      this.canvas.height,
      1.8 * this.dpr,
    ]);
    device.queue.writeBuffer(this.cameraBuffer!, 0, cam);

    const encoder = device.createCommandEncoder();
    const computePass = encoder.beginComputePass();
    computePass.setPipeline(this.simPipeline!);
    computePass.setBindGroup(0, this.simBindGroup!);
    computePass.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / 256));
    computePass.end();

    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context!.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.renderPipeline!);
    pass.setBindGroup(0, this.renderBindGroup!);
    pass.draw(4, PARTICLE_COUNT);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }
}
