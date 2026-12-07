// WGSL 着色器:GPU 雪粒模拟(compute) + 地形/雪粒/雪炮渲染
// 设计要点见 SnowGpuEngine 顶部注释

export const SIM_WGSL = /* wgsl */ `
struct SimUniforms {
  c0: vec4<f32>,       // x:dt(s) y:time(s) z:particleCount w:活跃炮数
  wind: vec4<f32>,     // xyz:风矢量(m/s) w:湍流强度
  physics: vec4<f32>,  // x:重力 y:阻力系数 z:积雪量化(米/原子单位) w:网格间距(米)
  grid: vec4<u32>,     // x:cols y:rows z:帧序号 w:保留
};

struct GunGpu {
  origin: vec4<f32>,   // xyz:炮口世界坐标 w:发射权重(出雪份额)
  dir: vec4<f32>,      // xyz:初速度方向(单位向量) w:初速度 m/s
  params: vec4<f32>,   // x:扇形角(rad) y:每次落地沉积厚度(米) z:射程格数 w:启用(1/0)
};

struct Particle {
  pos: vec4<f32>,      // xyz:位置 w:归属炮序号
  vel: vec4<f32>,      // xyz:速度 w:剩余寿命(s)
  state: vec4<f32>,    // x:随机种子 y:活跃标志 z:累计存活 w:保留
};

@group(0) @binding(0) var<uniform> U: SimUniforms;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> snowAtomic: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read> ground: array<f32>;
@group(0) @binding(4) var<storage, read> guns: array<GunGpu>;
@group(0) @binding(5) var<storage, read_write> snowDepth: array<f32>;

fn randState(seed: ptr<function, f32>) -> f32 {
  *seed = fract(*seed * 127.1031 + 311.7137);
  return *seed;
}

fn hash1(n: f32) -> f32 {
  return fract(sin(n) * 43758.5453123);
}

// 三维 value noise,用于风湍流/雪粒颤振
fn lattice(ix: i32, iy: i32, iz: i32) -> f32 {
  return hash1(f32(ix) * 19.19 + f32(iy) * 7.13 + f32(iz) * 3.71);
}

fn noise3(p: vec3<f32>) -> f32 {
  var ip = floor(p);
  var f = fract(p);
  var u = f * f * (3.0 - 2.0 * f);
  var ix = i32(ip.x);
  var iy = i32(ip.y);
  var iz = i32(ip.z);
  var x00 = mix(lattice(ix, iy, iz), lattice(ix + 1, iy, iz), u.x);
  var x10 = mix(lattice(ix, iy + 1, iz), lattice(ix + 1, iy + 1, iz), u.x);
  var x01 = mix(lattice(ix, iy, iz + 1), lattice(ix + 1, iy, iz + 1), u.x);
  var x11 = mix(lattice(ix, iy + 1, iz + 1), lattice(ix + 1, iy + 1, iz + 1), u.x);
  var y0 = mix(x00, x10, u.y);
  var y1 = mix(x01, x11, u.y);
  return mix(y0, y1, u.z) * 2.0 - 1.0;
}

// 某格点当前地表高程(裸坡 + 积雪)
fn surfAt(i: i32) -> f32 {
  return ground[i] + f32(atomicLoad(&snowAtomic[i])) * U.physics.z;
}

// 网格双线性采样(ground 或 snowAtomic 量化值)
fn groundHeightAt(wx: f32, wz: f32) -> f32 {
  var cols = U.grid.x;
  var rows = U.grid.y;
  var cell = U.physics.w;
  var gx = clamp(wx / cell, 0.0, f32(cols) - 1.001);
  var gz = clamp(wz / cell, 0.0, f32(rows) - 1.001);
  var x0 = i32(floor(gx));
  var z0 = i32(floor(gz));
  var fx = gx - f32(x0);
  var fz = gz - f32(z0);
  var i00 = z0 * i32(cols) + x0;
  var h00 = surfAt(i00);
  var h10 = surfAt(i00 + 1);
  var h01 = surfAt(i00 + i32(cols));
  var h11 = surfAt(i00 + i32(cols) + 1);
  return mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
}

// 在炮口锥形喷射区内生成一个新粒子
fn respawn(pid: u32, p: ptr<function, Particle>, frame: u32) {
  var gunCount = i32(U.c0.w);
  if gunCount == 0 {
    (*p).state.y = 0.0; // 休眠
    return;
  }
  // 按发射权重选炮:权重前缀和扫描
  var r = hash1(f32(pid) * 0.6180339 + f32(frame) * 0.7548776) ;
  var acc = 0.0;
  var chosen = 0;
  for (var i = 0; i < gunCount; i++) {
    acc += guns[i].origin.w;
    if r <= acc { chosen = i; break; }
  }
  var g = guns[chosen];
  if g.params.w < 0.5 || g.origin.w <= 0.0 {
    (*p).state.y = 0.0;
    return;
  }
  var seed = hash1(f32(pid) * 12.9898 + f32(frame) * 78.233 + 1.0);
  // 圆锥内随机方向
  var ang = g.params.x * sqrt(randState(&seed));
  var azm = randState(&seed) * 6.2831853;
  var baseDir = g.dir.xyz;
  var upHint = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(baseDir.y) > 0.9);
  var right = normalize(cross(baseDir, upHint));
  var up = cross(right, baseDir);
  var dir = normalize(
    baseDir * cos(ang) + (right * cos(azm) + up * sin(azm)) * sin(ang)
  );
  (*p).pos = vec4<f32>(g.origin.xyz, f32(chosen));
  (*p).vel = vec4<f32>(dir * g.dir.w, 14.0);
  (*p).state = vec4<f32>(seed, 1.0, 0.0, 0.0);
}

@compute @workgroup_size(256)
fn simulate(@builtin(global_invocation_id) gid: vec3<u32>) {
  var pid = gid.x;
  if pid >= u32(U.c0.z) { return; }
  var frame = U.grid.z;
  var p = particles[pid];
  var dt = U.c0.x;

  if p.state.y < 0.5 {
    // 休眠粒子:每帧有机会被重新启用(炮恢复工作时)
    if hash1(f32(pid) + f32(frame) * 3.17) < 0.08 {
      respawn(pid, &p, frame);
      if p.state.y > 0.5 { particles[pid] = p; }
    }
    return;
  }

  // ---- 积分:重力 + 阻力 + 风 + 湍流颤振 ----
  var turb = U.wind.w;
    var n1 = noise3(p.pos.xyz * 0.35 + vec3<f32>(U.c0.y * 0.21, 0.0, 0.0));
  var n2 = noise3(p.pos.xyz * 0.35 + vec3<f32>(13.7, U.c0.y * 0.17, 5.1));
  var flutter = vec3<f32>(n1, n2 * 0.6 + 0.25, n2 - n1) * turb;
  var accel = vec3<f32>(0.0, -U.physics.x, 0.0)
    + (U.wind.xyz - p.vel.xyz) * U.physics.y
    + flutter;
  p.vel.xyz += accel * dt;
  p.pos.xyz += p.vel.xyz * dt;
  p.vel.w -= dt;
  p.state.z += dt;

  var cols = i32(U.grid.x);
  var rows = i32(U.grid.y);
  var cell = U.physics.w;
  var gx = p.pos.x / cell;
  var gz = p.pos.z / cell;

  // 飞出网格或寿命到期:回收
  if gx < 0.0 || gz < 0.0 || gx >= f32(cols) - 1.0 || gz >= f32(rows) - 1.0
     || p.vel.w <= 0.0 || p.pos.y < -50.0 {
    respawn(pid, &p, frame);
    particles[pid] = p;
    return;
  }

  // ---- 地形碰撞 -> 积雪原子累加 ----
  var surface = groundHeightAt(p.pos.x, p.pos.z);
  if p.pos.y <= surface {
    var ci = clamp(i32(gx), 0, cols - 1);
    var cj = clamp(i32(gz), 0, rows - 1);
    var cellIndex = cj * cols + ci;
    var gunIdx = i32(p.pos.w);
    var depositM = guns[gunIdx].params.y;
    if depositM > 0.0 {
      var units = i32(round(depositM / U.physics.z));
      if units > 0 { atomicAdd(&snowAtomic[cellIndex], units); }
    }
    respawn(pid, &p, frame);
  }
  particles[pid] = p;
}

// 把原子积雪量化值转成 f32 米,供渲染阶段只读访问
@compute @workgroup_size(256)
fn convertDepth(@builtin(global_invocation_id) gid: vec3<u32>) {
  var idx = gid.x;
  if idx >= arrayLength(&snowAtomic) { return; }
  snowDepth[idx] = f32(atomicLoad(&snowAtomic[idx])) * U.physics.z;
}
`;

export const RENDER_WGSL = /* wgsl */ `
struct CameraUniforms {
  view: mat4x4<f32>,
  proj: mat4x4<f32>,
  eye: vec4<f32>,
};
struct RenderUniforms {
  cam: CameraUniforms,
  params: vec4<f32>, // x:渲染模式 0自然 1分析 y:目标厚度 z:积雪量化 w:时间
  grid: vec4<f32>,   // x:cols y:rows z:cell w:保留
};

struct Particle {
  pos: vec4<f32>,
  vel: vec4<f32>,
  state: vec4<f32>,
};

@group(0) @binding(0) var<uniform> R: RenderUniforms;
@group(0) @binding(1) var<storage, read> ground: array<f32>;
@group(0) @binding(2) var<storage, read> snowDepth: array<f32>;
@group(0) @binding(3) var<storage, read> particles: array<Particle>;
@group(0) @binding(4) var<storage, read> gunTransforms: array<mat4x4<f32>>;

fn depthAt(i: u32) -> f32 {
  return snowDepth[i];
}

fn snowColor(d: f32) -> vec4<f32> {
  if R.params.x > 0.5 {
    // 分析模式:裸露/偏薄/达标/过厚 四级配色
    var targetDepth = R.params.y;
    if d < 0.05 { return vec4<f32>(0.541, 0.353, 0.169, 1.0); }
    if d < 0.3 || d < targetDepth { return vec4<f32>(0.961, 0.647, 0.141, 1.0); }
    if d > targetDepth * 1.8 { return vec4<f32>(0.376, 0.647, 0.980, 1.0); }
    return vec4<f32>(0.859, 0.918, 0.996, 1.0);
  }
  // 自然模式:雪厚混合地表色
  var bare = vec3<f32>(0.36, 0.30, 0.22);
  var snow = vec3<f32>(0.93, 0.96, 1.0);
  var k = smoothstep(0.0, 0.25, d);
  return vec4<f32>(mix(bare, snow, k), 1.0);
}

// ---------- 地形 ----------
struct VOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) color: vec4<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) depth: f32,
};

@vertex
fn terrainVertex(@builtin(vertex_index) vi: u32) -> VOut {
  var cols: u32 = u32(R.grid.x);
  var rows: u32 = u32(R.grid.y);
  var cell: f32 = R.grid.z;
  // 每格两个三角形:6 顶点
  var quad: u32 = vi / 6u;
  var corner: u32 = vi % 6u;
  var width: u32 = cols - 1u;
  var qx: u32 = quad % width;
  var qz: u32 = quad / width;
  var ox = array<u32, 6>(0u, 1u, 1u, 0u, 1u, 0u);
  var oz = array<u32, 6>(0u, 0u, 1u, 0u, 1u, 1u);
  var cx = qx + ox[corner];
  var cz = qz + oz[corner];
  var i = cz * cols + cx;
  var h = ground[i] + depthAt(i);
  var world = vec4<f32>(f32(cx) * cell, h, f32(cz) * cell, 1.0);

  // 中心差分法线
  var xl = max(i32(cx) - 1, 0);
  var xr = min(i32(cx) + 1, i32(cols) - 1);
  var zt = max(i32(cz) - 1, 0);
  var zb = min(i32(cz) + 1, i32(rows) - 1);
  var hl = ground[zt * i32(cols) + xl] + depthAt(u32(zt * i32(cols) + xl));
  var hr = ground[zt * i32(cols) + xr] + depthAt(u32(zt * i32(cols) + xr));
  var ht = ground[zt * i32(cols) + i32(cx)] + depthAt(u32(zt * i32(cols) + i32(cx)));
  var hb = ground[zb * i32(cols) + i32(cx)] + depthAt(u32(zb * i32(cols) + i32(cx)));
  var n = normalize(vec3<f32>(hl - hr, 2.0 * cell, ht - hb));

  var out: VOut;
  out.clip = R.cam.proj * R.cam.view * world;
  out.normal = n;
  out.depth = depthAt(i);
  out.color = snowColor(out.depth);
  return out;
}

@fragment
fn terrainFragment(in: VOut) -> @location(0) vec4<f32> {
  var light = normalize(vec3<f32>(-0.4, 1.0, 0.3));
  var shade = 0.55 + 0.45 * max(dot(normalize(in.normal), light), 0.0);
  var col = in.color.rgb * shade;
  return vec4<f32>(col, 1.0);
}

// ---------- 雪粒(实例化公告板) ----------
struct POut {
  @builtin(position) clip: vec4<f32>,
  @location(0) alpha: f32,
};

@vertex
fn particleVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> POut {
  var p = particles[ii];
  var out: POut;
  out.alpha = 0.0;
  if p.state.y < 0.5 {
    out.clip = vec4<f32>(0.0, 0.0, -99.0, 1.0);
    return out;
  }
  var corner = array<vec2<f32>, 4>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  );
  var c = corner[vi % 4u];
  var view = R.cam.view;
  var right = vec3<f32>(view[0][0], view[1][0], view[2][0]);
  var up = vec3<f32>(view[0][1], view[1][1], view[2][1]);
  var size = 0.55;
  var world = vec4<f32>(
    p.pos.xyz + (right * c.x + up * c.y) * size, 1.0
  );
  out.clip = R.cam.proj * R.cam.view * world;
  // 寿命将尽时淡出
  var lifeFrac = clamp(p.vel.w / 14.0, 0.0, 1.0);
  out.alpha = min(1.0, 0.25 + lifeFrac * 0.75);
  return out;
}

@fragment
fn particleFragment(in: POut) -> @location(0) vec4<f32> {
  if in.alpha <= 0.0 { discard; }
  return vec4<f32>(0.92, 0.96, 1.0, in.alpha);
}

// ---------- 雪炮标记(实例化锥体) ----------
struct GOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) shade: f32,
};

@vertex
fn gunVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> GOut {
  // 8 顶点立方体(12 三角形通过 index buffer 绘制)
  var s = 1.6;
  var h = 2.6;
  var corners = array<vec3<f32>, 8>(
    vec3<f32>(-s, 0.0, -s), vec3<f32>(s, 0.0, -s),
    vec3<f32>(s, 0.0, s), vec3<f32>(-s, 0.0, s),
    vec3<f32>(-s*0.4, h, -s*0.4), vec3<f32>(s*0.4, h, -s*0.4),
    vec3<f32>(s*0.4, h, s*0.4), vec3<f32>(-s*0.4, h, s*0.4),
  );
  var model = gunTransforms[ii];
  var world = model * vec4<f32>(corners[vi], 1.0);
  var out: GOut;
  out.clip = R.cam.proj * R.cam.view * world;
  out.shade = 0.6 + 0.4 * f32(vi) / 8.0;
  return out;
}

@fragment
fn gunFragment(in: GOut) -> @location(0) vec4<f32> {
  return vec4<f32>(vec3<f32>(1.0, 0.45, 0.1) * in.shade, 1.0);
}
`;
