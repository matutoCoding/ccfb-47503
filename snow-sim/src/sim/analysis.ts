// 积雪覆盖分析:厚度分级、覆盖率、薄弱区定位、等高线提取
import type { SnowField } from '../types';
import { SIM } from './config';

export type DepthClass = 'bare' | 'thin' | 'ok' | 'deep';

export interface CoverageReport {
  cellCount: number;
  meanDepth: number;
  maxDepth: number;
  /** 达到目标厚度的格点比例 0..1 */
  targetCoverage: number;
  /** 达到最低可滑厚度的格点比例 0..1 */
  thinCoverage: number;
  /** 露草皮(厚度 < 0.05m)格点比例 */
  bareRatio: number;
  /** 各等级格点数 */
  counts: Record<DepthClass, number>;
  /** 分级图,长度与高度场一致 */
  classes: Uint8Array;
  /** 薄弱/裸露区的连通块代表点(网格坐标),用于在地图上标注 */
  weakSpots: { gx: number; gz: number; depth: number; size: number }[];
  totalSnowVolume: number;
}

export function classifyDepth(depth: number, target: number): DepthClass {
  if (depth < 0.05) return 'bare';
  if (depth < SIM.thinDepth) return 'thin';
  if (depth < target) return 'thin';
  if (depth > target * 1.8) return 'deep';
  return 'ok';
}

export const CLASS_COLORS: Record<DepthClass, string> = {
  bare: '#8a5a2b',
  thin: '#f5a524',
  ok: '#dbeafe',
  deep: '#60a5fa',
};

/**
 * 生成覆盖报告。薄弱区用 4 邻域泛洪找连通块,只保留面积较大的。
 */
export function analyzeField(field: SnowField, targetDepth: number): CoverageReport {
  const { cols, rows, depth, cellSize } = field;
  const n = cols * rows;
  const classes = new Uint8Array(n);
  const classIndex: Record<DepthClass, number> = { bare: 0, thin: 1, ok: 2, deep: 3 };
  const counts = { bare: 0, thin: 0, ok: 0, deep: 0 };
  let sum = 0;
  let max = 0;
  let targetHits = 0;
  let thinHits = 0;
  let bare = 0;

  for (let i = 0; i < n; i++) {
    const d = depth[i];
    const cls = classifyDepth(d, targetDepth);
    classes[i] = classIndex[cls];
    counts[cls]++;
    sum += d;
    max = Math.max(max, d);
    if (d >= targetDepth) targetHits++;
    if (d >= SIM.thinDepth) thinHits++;
    if (d < 0.05) bare++;
  }

  // 薄弱连通块(bare+thin)
  const weakMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) weakMask[i] = classes[i] <= 1 ? 1 : 0;
  const visited = new Uint8Array(n);
  const weakSpots: CoverageReport['weakSpots'] = [];
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    if (!weakMask[start] || visited[start]) continue;
    let size = 0;
    let sx = 0;
    let sz = 0;
    let minD = Infinity;
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % cols;
      const z = (i / cols) | 0;
      size++;
      sx += x;
      sz += z;
      minD = Math.min(minD, depth[i]);
      const nbrs = [i - 1, i + 1, i - cols, i + cols];
      for (const nb of nbrs) {
        if (nb < 0 || nb >= n || visited[nb] || !weakMask[nb]) continue;
        // 防止跨行连通
        const nx2 = nb % cols;
        if (Math.abs(nx2 - x) > 1) continue;
        visited[nb] = 1;
        stack.push(nb);
      }
    }
    if (size >= 24) {
      weakSpots.push({
        gx: sx / size,
        gz: sz / size,
        depth: minD,
        size,
      });
    }
  }
  weakSpots.sort((a, b) => b.size - a.size);

  return {
    cellCount: n,
    meanDepth: sum / n,
    maxDepth: max,
    targetCoverage: targetHits / n,
    thinCoverage: thinHits / n,
    bareRatio: bare / n,
    counts,
    classes,
    weakSpots: weakSpots.slice(0, 12),
    totalSnowVolume: sum * cellSize * cellSize,
  };
}

/**
 * Marching squares 提取某层级的等值线,返回屏幕归一化折线点(已按 cols/rows 归一)。
 */
export function extractContours(
  field: Float32Array,
  cols: number,
  rows: number,
  level: number,
): { x: number; z: number }[][] {
  const lines: { x: number; z: number }[][] = [];
  const interp = (a: number, b: number) => (level - a) / (b - a);
  for (let z = 0; z < rows - 1; z++) {
    for (let x = 0; x < cols - 1; x++) {
      const tl = field[z * cols + x];
      const tr = field[z * cols + x + 1];
      const br = field[(z + 1) * cols + x + 1];
      const bl = field[(z + 1) * cols + x];
      let code = 0;
      if (tl > level) code |= 8;
      if (tr > level) code |= 4;
      if (br > level) code |= 2;
      if (bl > level) code |= 1;
      if (code === 0 || code === 15) continue;
      // 四条边的交点(0=上,1=右,2=下,3=左)
      const pts: Record<number, { x: number; z: number }> = {
        0: { x: x + interp(tl, tr), z },
        1: { x: x + 1, z: z + interp(tr, br) },
        2: { x: x + interp(bl, br), z: z + 1 },
        3: { x, z: z + interp(tl, bl) },
      };
      const pairs: Record<number, [number, number][]> = {
        1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]],
        5: [[3, 0], [2, 1]], 6: [[0, 2]], 7: [[3, 0]], 8: [[0, 3]],
        9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[0, 1]], 12: [[1, 3]],
        13: [[2, 1]], 14: [[3, 2]],
      };
      for (const [e1, e2] of pairs[code]) {
        const p1 = pts[e1];
        const p2 = pts[e2];
        lines.push([
          { x: p1.x / (cols - 1), z: p1.z / (rows - 1) },
          { x: p2.x / (cols - 1), z: p2.z / (rows - 1) },
        ]);
      }
    }
  }
  return lines;
}
