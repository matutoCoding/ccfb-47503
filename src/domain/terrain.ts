import type { Slope, Vec2 } from './types.ts';
import { clamp } from './physics.ts';

/** 网格下标 → 世界坐标（单元中心） */
export function cellToWorld(slope: Slope, index: number): Vec2 {
  const col = index % slope.grid.cols;
  const row = Math.floor(index / slope.grid.cols);
  return {
    x: slope.bounds.minX + (col + 0.5) * slope.cellSize,
    y: slope.bounds.minY + (row + 0.5) * slope.cellSize,
  };
}

/** 世界坐标 → 最近网格下标（越界夹紧） */
export function worldToCell(slope: Slope, p: Vec2): number {
  const col = clamp(
    Math.floor((p.x - slope.bounds.minX) / slope.cellSize),
    0,
    slope.grid.cols - 1,
  );
  const row = clamp(
    Math.floor((p.y - slope.bounds.minY) / slope.cellSize),
    0,
    slope.grid.rows - 1,
  );
  return row * slope.grid.cols + col;
}

/** 射线法判断点是否在多边形内 */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 由海拔高度场计算逐网格坡度（度），中心差分 */
export function computeSlopeDegrees(terrain: number[], cols: number, rows: number, cellSize: number): number[] {
  const out = new Array<number>(cols * rows).fill(0);
  const at = (r: number, c: number): number =>
    terrain[clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dzdx = (at(r, c + 1) - at(r, c - 1)) / (2 * cellSize);
      const dzdy = (at(r + 1, c) - at(r - 1, c)) / (2 * cellSize);
      out[r * cols + c] = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI;
    }
  }
  return out;
}

/** 高度场双线性插值采样（世界坐标） */
export function sampleBilinear(field: number[], slope: Slope, p: Vec2): number {
  const { minX, minY } = slope.bounds;
  const { cols, rows } = slope.grid;
  const fx = clamp((p.x - minX) / slope.cellSize - 0.5, 0, cols - 1.001);
  const fy = clamp((p.y - minY) / slope.cellSize - 0.5, 0, rows - 1.001);
  const c0 = Math.min(Math.floor(fx), cols - 1);
  const r0 = Math.min(Math.floor(fy), rows - 1);
  // 相邻行列夹紧，避免单列/单行网格时 c0+1、r0+1 越界取到 undefined
  const c1 = Math.min(c0 + 1, cols - 1);
  const r1 = Math.min(r0 + 1, rows - 1);
  const tx = fx - c0;
  const ty = fy - r0;
  const i00 = r0 * cols + c0;
  const i10 = r0 * cols + c1;
  const i01 = r1 * cols + c0;
  const i11 = r1 * cols + c1;
  const a = field[i00] * (1 - tx) + field[i10] * tx;
  const b = field[i01] * (1 - tx) + field[i11] * tx;
  return a * (1 - ty) + b * ty;
}

/** 生成雪道内单元掩码（true = 雪道内部） */
export function buildSlopeMask(slope: Slope): boolean[] {
  const n = slope.grid.cols * slope.grid.rows;
  const mask = new Array<boolean>(n);
  for (let i = 0; i < n; i++) {
    mask[i] = pointInPolygon(cellToWorld(slope, i), slope.polygon);
  }
  return mask;
}

/**
 * 带缓存的雪道掩码：雪道几何在会话内不可变，掩码只算一次。
 * 用 WeakMap 让雪道对象被回收时缓存自动释放，避免内存泄漏。
 */
const maskCache = new WeakMap<Slope, boolean[]>();

export function getSlopeMask(slope: Slope): boolean[] {
  let cached = maskCache.get(slope);
  if (!cached) {
    cached = buildSlopeMask(slope);
    maskCache.set(slope, cached);
  }
  return cached;
}

/** 多边形面积（鞋带公式，m²） */
export function polygonArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}
