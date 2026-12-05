/**
 * WGSL 着色器：10 万雪粒的 GPU 运动积分（compute）+ 点精灵渲染（vertex/fragment）。
 *
 * 粒子运动模型（每帧 dt 积分）：
 *   v += (gravity + wind·drag + buoyancy)·dt
 *   p += v·dt
 *   age += dt；落地或超龄后按发射权重从某台雪机炮口重生
 * 重生用确定性哈希，避免 GPU 端随机数开销与分支发散。
 */

export const SIM_WGSL = /* wgsl */ `
struct Params {
  dt: f32,
  particleCount: u32,
  emitterCount: u32,
  windX: f32,
  windY: f32,
  gravity: f32,
  drag: f32,
  groundY: f32,
  time: f32,
  _pad0: f32,
  _pad1: f32,
};

struct Emitter {
  posX: f32, posY: f32,
  dirX: f32, dirY: f32,
  spread: f32, speed: f32,
  upVel: f32,
  muzzleHeight: f32, weight: f32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> posX: array<f32>;
@group(0) @binding(2) var<storage, read_write> posY: array<f32>;
@group(0) @binding(3) var<storage, read_write> velX: array<f32>;
@group(0) @binding(4) var<storage, read_write> velY: array<f32>;
@group(0) @binding(5) var<storage, read_write> age: array<f32>;
@group(0) @binding(6) var<storage, read_write> life: array<f32>;
@group(0) @binding(7) var<storage, read> emitters: array<Emitter>;

fn hash11(n: u32) -> f32 {
  var x = n;
  x = (x ^ 2747636419u) * 2654435769u;
  x = (x ^ (x >> 16)) * 2246822519u;
  x = x ^ (x >> 16);
  return f32(x) / 4294967295.0;
}

fn pickEmitter(r: f32) -> u32 {
  let n = params.emitterCount;
  if (n == 1u) { return 0u; }
  var acc = 0.0;
  for (var i = 0u; i < n; i = i + 1u) {
    acc = acc + emitters[i].weight;
    if (r <= acc) { return i; }
  }
  return n - 1u;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.particleCount) { return; }

  var px = posX[idx];
  var py = posY[idx];
  var vx = velX[idx];
  var vy = velY[idx];
  var a = age[idx] + params.dt;

  let dead = a >= life[idx] || py <= params.groundY;
  if (dead) {
    // 重生：按发射权重选雪机，炮口锥形散布 + 初速
    let r0 = hash11(idx + u32(params.time * 1000.0));
    let r1 = hash11(idx * 7u + 13u + u32(params.time * 1000.0));
    let r2 = hash11(idx * 13u + 41u);
    let ei = pickEmitter(r0);
    let em = emitters[ei];
    let angleJitter = (r1 - 0.5) * em.spread;
    let c = cos(angleJitter);
    let s = sin(angleJitter);
    let dirX = em.dirX * c - em.dirY * s;
    let dirY = em.dirX * s + em.dirY * c;
    let speed = em.speed * (0.75 + 0.5 * r2);
    px = em.posX;
    py = em.posY + em.muzzleHeight;
    // 平面喷射速度 + 俯仰向上分量，叠加风的初始牵引
    vx = dirX * speed + params.windX * 0.25;
    vy = dirY * speed + em.upVel;
    a = 0.0;
    // 寿命 3–7s：足够展现抛物线飘落，又避免粒子在炮口附近长期堆积
    life[idx] = 3.0 + hash11(idx + 99u) * 4.0;
  } else {
    // 空气阻力下的重力 + 风曳力积分（半隐式 Euler）。
    // 世界 +Y 朝上：gravity 为正标量，重力加速度沿 -Y。
    let dragF = params.drag;
    vx = vx + ((params.windX - vx) * dragF) * params.dt;
    vy = vy + (-params.gravity + (params.windY - vy) * dragF) * params.dt;
    px = px + vx * params.dt;
    py = py + vy * params.dt;
  }

  posX[idx] = px;
  posY[idx] = py;
  velX[idx] = vx;
  velY[idx] = vy;
  age[idx] = a;
}
`;

export const RENDER_WGSL = /* wgsl */ `
struct Camera {
  scale: f32,
  offsetX: f32,
  offsetY: f32,
  canvasW: f32,
  canvasH: f32,
  pointSize: f32,
};

@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> posX: array<f32>;
@group(0) @binding(2) var<storage, read> posY: array<f32>;
@group(0) @binding(3) var<storage, read> age: array<f32>;
@group(0) @binding(4) var<storage, read> life: array<f32>;

struct VSOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) alpha: f32,
  @location(1) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32,
      @builtin(instance_index) ii: u32) -> VSOut {
  // 每实例一个四角点精灵（triangle strip 由索引缓冲展开）
  let corner = array<vec2<f32>, 4>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0),  vec2<f32>(1.0, 1.0));
  let u = corner[vi];
  // 世界坐标（米）→ 画布像素（scale/offset 与 Canvas2D 地图一致）→ NDC。
  // X 必须按画布宽度归一、Y 按高度归一，否则非正方形画布上粒子横向错位。
  let screenX = posX[ii] * cam.scale + cam.offsetX;
  // 世界 +Y（山上）映射到画布上方，故对画布高度取反
  let screenY = cam.canvasH - (posY[ii] * cam.scale + cam.offsetY);
  let sx = screenX / cam.canvasW * 2.0 - 1.0;
  let sy = 1.0 - screenY / cam.canvasH * 2.0;
  // 点精灵尺寸：X 按宽度、Y 按高度归一，保证圆点不被拉成椭圆
  let px = sx + (u.x * cam.pointSize) / cam.canvasW;
  let py = sy + (u.y * cam.pointSize) / cam.canvasH;

  var out: VSOut;
  out.clip = vec4<f32>(px, py, 0.0, 1.0);
  let lifeFrac = clamp(age[ii] / max(life[ii], 0.001), 0.0, 1.0);
  // 新生淡入、衰老淡出
  out.alpha = min(1.0, lifeFrac * 6.0) * (1.0 - lifeFrac * lifeFrac * 0.35);
  out.uv = u * 0.5 + 0.5;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4<f32> {
  let d = distance(in.uv, vec2<f32>(0.5, 0.5));
  if (d > 0.5) { discard; }
  let core = smoothstep(0.5, 0.12, d);
  return vec4<f32>(0.92, 0.96, 1.0, core * in.alpha);
}
`;
