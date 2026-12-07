// 程序化测试雪道生成:5 条不同形态的雪道高度场
import type { SkiRun } from '../types';

export const GRID_COLS = 160;
export const GRID_ROWS = 120;
export const CELL_SIZE = 2; // 米,雪道范围 320m × 240m

/** 可复现的种子随机数 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二维 value noise,周期格点 + smoothstep 插值 */
function makeValueNoise2D(seed: number) {
  const rand = mulberry32(seed);
  const size = 256;
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rand() * 2 - 1;
  const at = (ix: number, iz: number) => {
    const x = ((ix % size) + size) % size;
    const z = ((iz % size) + size) % size;
    return grid[z * size + x];
  };
  return (x: number, z: number) => {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);
    const a = at(ix, iz);
    const b = at(ix + 1, iz);
    const c = at(ix, iz + 1);
    const d = at(ix + 1, iz + 1);
    return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
  };
}

function fbm(noise: (x: number, z: number) => number, x: number, z: number) {
  return noise(x, z) * 0.65 + noise(x * 2.3 + 40, z * 2.3) * 0.25 + noise(x * 5 + 90, z * 5) * 0.1;
}

/** 由高程场计算坡度(度),中心差分 */
export function computeSlope(ground: Float32Array, cols: number, rows: number, cell: number) {
  const slope = new Float32Array(cols * rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const xl = Math.max(0, x - 1);
      const xr = Math.min(cols - 1, x + 1);
      const zt = Math.max(0, z - 1);
      const zb = Math.min(rows - 1, z + 1);
      const dhdx = (ground[z * cols + xr] - ground[z * cols + xl]) / ((xr - xl) * cell);
      const dhdz = (ground[zb * cols + x] - ground[zt * cols + x]) / ((zb - zt) * cell);
      slope[z * cols + x] = (Math.atan(Math.hypot(dhdx, dhdz)) * 180) / Math.PI;
    }
  }
  return slope;
}

function contourLevels(ground: Float32Array): number[] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of ground) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const levels: number[] = [];
  for (let v = Math.ceil(lo / 5) * 5; v <= hi; v += 5) levels.push(v);
  return levels;
}

let runSeq = 0;
function makeRun(
  name: string,
  difficulty: SkiRun['difficulty'],
  heightFn: (nx: number, nz: number, noise: (x: number, z: number) => number) => number,
  seed: number,
): SkiRun {
  const cols = GRID_COLS;
  const rows = GRID_ROWS;
  const noise = makeValueNoise2D(seed);
  const ground = new Float32Array(cols * rows);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      ground[z * cols + x] = heightFn(
        x / (cols - 1),
        z / (rows - 1),
        (qx, qz) => fbm(noise, qx, qz),
      );
    }
  }
  return {
    id: `run-${seed}`,
    name,
    cols,
    rows,
    cellSize: CELL_SIZE,
    ground,
    slope: computeSlope(ground, cols, rows, CELL_SIZE),
    contourLevels: contourLevels(ground),
    difficulty,
    createdAt: Date.now() + runSeq++,
  };
}

/** 生成内置的 5 条测试雪道 */
export function createTestRuns(): SkiRun[] {
  return [
    // 1. 初级:宽缓直道,平均坡度 ~10°
    makeRun(
      '青松平缓道',
      '初级',
      (nx, nz, n) => {
        const base = 60 - 46 * nz;
        const rolls = 1.6 * n(nx * 3, nz * 3) + 0.6 * n(nx * 8, nz * 8);
        const edgeCrown = 1.2 * (nx - 0.5) * (nx - 0.5) * 4; // 两侧略高,利于排水
        return base + rolls + edgeCrown;
      },
      101,
    ),
    // 2. 中级:中段有陡坡鼓包,平均 ~18°
    makeRun(
      '白桦中级道',
      '中级',
      (nx, nz, n) => {
        const base = 95 - 78 * nz;
        const midSteep = -9 * Math.exp(-((nz - 0.55) ** 2) / 0.012); // 中段突然变陡
        const sideSwing = 3.5 * Math.sin(nz * Math.PI * 2) * (nx - 0.5);
        const rolls = 2.2 * n(nx * 3.5, nz * 3.5);
        return base + midSteep + sideSwing + rolls;
      },
      202,
    ),
    // 3. 高级:V 型冲沟,侧壁 30°+
    makeRun(
      '黑龙冲沟道',
      '高级',
      (nx, nz, n) => {
        const base = 150 - 128 * nz;
        const channelCurve = 0.08 * Math.sin(nz * Math.PI * 1.5);
        const d2 = Math.abs(nx - 0.5 - channelCurve) * 2;
        const rough = 1.4 * n(nx * 6, nz * 6);
        return base + 26 * d2 * d2 + rough;
      },
      303,
    ),
    // 4. 中级:碗状区,四周边缘高、中心低
    makeRun(
      '云顶碗状区',
      '中级',
      (nx, nz, n) => {
        const cx = nx - 0.5;
        const cz = nz - 0.62;
        const r = Math.hypot(cx * 1.15, cz);
        const bowl = 34 * r * r;
        const base = 88 - 30 * nz;
        const rolls = 1.8 * n(nx * 4, nz * 4);
        return base + bowl + rolls;
      },
      404,
    ),
    // 5. 初级:月牙弯道,弯线两侧有护堤
    makeRun(
      '月牙弯练习道',
      '初级',
      (nx, nz, n) => {
        const base = 55 - 40 * nz;
        const centerLine = 0.5 + 0.22 * Math.sin(nz * Math.PI * 1.25);
        const d = nx - centerLine;
        const berm = 5 * d * d * 8; // 弯道护堤
        const bank = 2.5 * d * Math.sin(nz * Math.PI); // 弯道侧倾
        const rolls = 1.2 * n(nx * 5, nz * 5);
        return base + berm + bank + rolls;
      },
      505,
    ),
  ];
}

/* ---------- 网格采样工具(CPU 推演与 GPU 共用) ---------- */

export const idx = (x: number, z: number, cols: number) => z * cols + x;

/** 双线性采样高度场,gx/gz 为连续网格坐标 */
export function sampleField(
  field: Float32Array,
  cols: number,
  rows: number,
  gx: number,
  gz: number,
): number {
  const cx = Math.min(cols - 1.001, Math.max(0, gx));
  const cz = Math.min(rows - 1.001, Math.max(0, gz));
  const x0 = Math.floor(cx);
  const z0 = Math.floor(cz);
  const fx = cx - x0;
  const fz = cz - z0;
  const a = field[z0 * cols + x0];
  const b = field[z0 * cols + x0 + 1];
  const c = field[(z0 + 1) * cols + x0];
  const d = field[(z0 + 1) * cols + x0 + 1];
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}
