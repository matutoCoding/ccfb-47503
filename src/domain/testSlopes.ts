import type { ContourLine, Slope, Vec2 } from './types.ts';
import { computeSlopeDegrees } from './terrain.ts';

/** 确定性伪随机（mulberry32），保证测试雪道每次生成都一致 */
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

/** 圆角矩形多边形（沿边采样 n 个点） */
function roundedRect(
  minX: number, minY: number, maxX: number, maxY: number,
  radius: number, jitter: number, rng: () => number,
): Vec2[] {
  const pts: Vec2[] = [];
  const corners: Array<[number, number, number, number]> = [
    [maxX - radius, minY + radius, -90, 0],
    [maxX - radius, maxY - radius, 0, 90],
    [minX + radius, maxY - radius, 90, 180],
    [minX + radius, minY + radius, 180, 270],
  ];
  const perArc = 6;
  const perEdge = 8;
  for (const [cx, cy, a0, a1] of corners) {
    for (let k = 0; k < perArc; k++) {
      const a = ((a0 + ((a1 - a0) * k) / perArc) * Math.PI) / 180;
      pts.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
    }
    const next = corners[(corners.findIndex((c) => c[0] === cx && c[1] === cy) + 1) % 4];
    const ex = next[0] + radius * Math.cos((next[2] * Math.PI) / 180);
    const ey = next[1] + radius * Math.sin((next[2] * Math.PI) / 180);
    const sx = pts[pts.length - 1].x;
    const sy = pts[pts.length - 1].y;
    for (let k = 1; k <= perEdge; k++) {
      const t = k / perEdge;
      pts.push({
        x: sx + (ex - sx) * t + (rng() - 0.5) * jitter,
        y: sy + (ey - sy) * t + (rng() - 0.5) * jitter,
      });
    }
  }
  return pts;
}

/** 梯形雪道（上窄下宽的雪道形状） */
function trapezoid(topW: number, bottomW: number, h: number, jitter: number, rng: () => number): Vec2[] {
  const base: Vec2[] = [
    { x: -bottomW / 2, y: 0 },
    { x: bottomW / 2, y: 0 },
    { x: topW / 2, y: h },
    { x: -topW / 2, y: h },
  ];
  // 每条边插值细分并加抖动，得到自然边界
  const out: Vec2[] = [];
  const perEdge = 10;
  for (let i = 0; i < base.length; i++) {
    const a = base[i];
    const b = base[(i + 1) % base.length];
    for (let k = 0; k < perEdge; k++) {
      const t = k / perEdge;
      out.push({
        x: a.x + (b.x - a.x) * t + (rng() - 0.5) * jitter,
        y: a.y + (b.y - a.y) * t + (rng() - 0.5) * jitter,
      });
    }
  }
  return out;
}

interface SlopeBlueprint {
  id: string;
  name: string;
  level: Slope['level'];
  cols: number;
  rows: number;
  polygon: Vec2[];
  /** 海拔函数（世界坐标 m → m） */
  heightFn: (x: number, y: number) => number;
  /** 等高线间隔 m */
  contourInterval: number;
}

function blueprints(): SlopeBlueprint[] {
  const rng = mulberry32(20261206);
  return [
    {
      id: 'slope-beginner-wonderland',
      name: '萌新春雪道',
      level: '初级',
      cols: 60,
      rows: 72,
      polygon: roundedRect(-90, 0, 90, 520, 24, 6, rng),
      // 缓坡：520m 落差 58m，约 6.4°
      heightFn: (_x, y) => 1820 - (y / 520) * 58 + 1.2 * Math.sin(y / 90),
      contourInterval: 5,
    },
    {
      id: 'slope-pine-road',
      name: '松林道',
      level: '中级',
      cols: 56,
      rows: 88,
      polygon: trapezoid(90, 150, 700, 7, rng),
      // 中级道：700m 落差 160m，带侧向起伏
      heightFn: (x, y) => 1900 - (y / 700) * 160 + 6 * Math.sin(x / 45) * Math.cos(y / 160),
      contourInterval: 10,
    },
    {
      id: 'slope-eagle-ridge',
      name: '雄鹰山脊',
      level: '高级',
      cols: 48,
      rows: 96,
      polygon: trapezoid(55, 110, 820, 5, rng),
      // 高级道：上部陡、下部缓，脊线隆起
      heightFn: (x, y) =>
        2150 -
        230 * Math.pow(y / 820, 1.35) +
        7 * Math.exp(-(x * x) / 500) * Math.cos((y / 820) * Math.PI),
      contourInterval: 15,
    },
    {
      id: 'slope-north-cirque',
      name: '北坡碗状区',
      level: '高级',
      cols: 72,
      rows: 72,
      polygon: roundedRect(-220, 0, 220, 560, 90, 8, rng),
      // 碗状地形：边缘高、中心沟谷低
      heightFn: (x, y) =>
        2050 -
        (y / 560) * 90 +
        14 * Math.pow(x / 220, 2) -
        9 * Math.exp(-(x * x) / 900) +
        3 * Math.sin(y / 70),
      contourInterval: 10,
    },
    {
      id: 'slope-meander',
      name: '九曲回环道',
      level: '中级',
      cols: 64,
      rows: 96,
      polygon: (() => {
        // 蜿蜒蛇形边界
        const left: Vec2[] = [];
        const right: Vec2[] = [];
        const n = 40;
        for (let k = 0; k <= n; k++) {
          const y = (k / n) * 760;
          const cx = 55 * Math.sin(y / 150);
          left.push({ x: cx - 55 + (rng() - 0.5) * 5, y });
          right.push({ x: cx + 55 + (rng() - 0.5) * 5, y });
        }
        return [...left, ...right.reverse()];
      })(),
      heightFn: (x, y) =>
        1980 - (y / 760) * 175 + 5 * Math.sin(y / 120) + 3 * Math.cos(x / 30),
      contourInterval: 10,
    },
  ];
}

/**
 * Marching Squares 提取单条等高线（带线性插值），返回多段折线。
 * 简化处理：不拼接跨单元线段，每段独立，足够可视化与"等高线导入"演示。
 */
function extractContour(grid: number[], cols: number, rows: number, level: number): Vec2[] {
  const pts: Vec2[] = [];
  const v = (r: number, c: number): number => grid[r * cols + c];
  const interp = (a: number, b: number): number => (level - a) / (b - a || 1e-12);
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = v(r, c);
      const b = v(r, c + 1);
      const cc = v(r + 1, c + 1);
      const d = v(r + 1, c);
      const idx =
        (a > level ? 1 : 0) |
        (b > level ? 2 : 0) |
        (cc > level ? 4 : 0) |
        (d > level ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      // 四条边的交点（单位格子坐标），编号 0=top 1=right 2=bottom 3=left
      const edge: Vec2[] = [
        { x: c + interp(a, b), y: r },
        { x: c + 1, y: r + interp(b, cc) },
        { x: c + interp(d, cc), y: r + 1 },
        { x: c, y: r + interp(a, d) },
      ];
      // 每种 case 连接的两条边（5/10 为鞍点，输出两段共四个交点）
      const EDGE_PAIRS: Record<number, Array<[number, number]>> = {
        1: [[0, 3]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]],
        5: [[0, 1], [2, 3]],
        6: [[0, 2]], 7: [[3, 2]], 8: [[3, 2]],
        9: [[0, 2]],
        10: [[0, 3], [1, 2]],
        11: [[1, 2]], 12: [[3, 1]], 13: [[0, 1]], 14: [[0, 3]],
      };
      for (const [e1, e2] of EDGE_PAIRS[idx]) {
        pts.push(edge[e1], edge[e2]);
      }
    }
  }
  return pts;
}

function buildSlope(bp: SlopeBlueprint): Slope {
  const xs = bp.polygon.map((p) => p.x);
  const ys = bp.polygon.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const cellSize = Math.max(maxX - minX, maxY - minY) / Math.max(bp.cols, bp.rows);
  const cols = Math.ceil((maxX - minX) / cellSize);
  const rows = Math.ceil((maxY - minY) / cellSize);

  const terrain = new Array<number>(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = minX + (c + 0.5) * cellSize;
      const y = minY + (r + 0.5) * cellSize;
      terrain[r * cols + c] = bp.heightFn(x, y);
    }
  }
  const slopeDeg = computeSlopeDegrees(terrain, cols, rows, cellSize);

  const zMin = Math.min(...terrain);
  const zMax = Math.max(...terrain);
  const contours: ContourLine[] = [];
  for (let z = Math.ceil(zMin / bp.contourInterval) * bp.contourInterval; z < zMax; z += bp.contourInterval) {
    const gridPts = extractContour(terrain, cols, rows, z);
    if (gridPts.length < 4) continue;
    const points: Vec2[] = gridPts.map((p) => ({
      x: minX + p.x * cellSize,
      y: minY + p.y * cellSize,
    }));
    contours.push({ elevation: Math.round(z * 10) / 10, points });
  }

  return {
    id: bp.id,
    name: bp.name,
    level: bp.level,
    bounds: { minX, minY, maxX, maxY },
    polygon: bp.polygon,
    contours,
    grid: { cols, rows },
    terrain,
    slopeDeg,
    cellSize,
    createdAt: Date.parse('2026-12-01T00:00:00Z'),
  };
}

/** 生成全部 5 条测试雪道 */
export function generateTestSlopes(): Slope[] {
  return blueprints().map(buildSlope);
}
