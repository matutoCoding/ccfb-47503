/**
 * 雪道地图 Canvas2D 渲染器：多边形、等高线、坡度/海拔着色、积雪厚度热力图、雪机。
 * 所有页面复用同一套世界坐标→画布坐标变换。
 */
import type { Slope, SnowGun, SnowGunSpec, Vec2 } from '../domain/types.ts';
import { getSlopeMask, cellToWorld } from '../domain/terrain.ts';

export interface MapView {
  scale: number;
  /** 世界坐标原点在画布中的像素偏移 */
  offsetX: number;
  offsetY: number;
}

export function fitView(slope: Slope, width: number, height: number, pad = 18): MapView {
  const w = slope.bounds.maxX - slope.bounds.minX;
  const h = slope.bounds.maxY - slope.bounds.minY;
  const scale = Math.min((width - pad * 2) / w, (height - pad * 2) / h);
  return {
    scale,
    offsetX: (width - w * scale) / 2 - slope.bounds.minX * scale,
    offsetY: (height - h * scale) / 2 - slope.bounds.minY * scale,
  };
}

export function worldToCanvas(p: Vec2, view: MapView): Vec2 {
  return { x: p.x * view.scale + view.offsetX, y: p.y * view.scale + view.offsetY };
}

export function canvasToWorld(p: Vec2, view: MapView): Vec2 {
  return { x: (p.x - view.offsetX) / view.scale, y: (p.y - view.offsetY) / view.scale };
}

function pathPolygon(ctx: CanvasRenderingContext2D, poly: Vec2[], view: MapView): void {
  ctx.beginPath();
  poly.forEach((p, i) => {
    const c = worldToCanvas(p, view);
    if (i === 0) ctx.moveTo(c.x, c.y);
    else ctx.lineTo(c.x, c.y);
  });
  ctx.closePath();
}

/** 厚度（cm）→ 热力色：蓝（薄）→ 青 → 绿 → 黄 → 红（厚） */
export function depthColor(d: number, target: number): string {
  const t = Math.min(1, d / Math.max(target, 1));
  const stops: Array<[number, [number, number, number]]> = [
    [0, [38, 76, 132]],
    [0.35, [56, 146, 200]],
    [0.6, [70, 209, 143]],
    [0.85, [255, 180, 84]],
    [1, [255, 107, 107]],
  ];
  let a = stops[0];
  let b = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i][0] && t <= stops[i + 1][0]) {
      a = stops[i];
      b = stops[i + 1];
      break;
    }
  }
  const k = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
  const r = Math.round(a[1][0] + (b[1][0] - a[1][0]) * k);
  const g = Math.round(a[1][1] + (b[1][1] - a[1][1]) * k);
  const bl = Math.round(a[1][2] + (b[1][2] - a[1][2]) * k);
  return `rgb(${r},${g},${bl})`;
}

export interface DrawOptions {
  showContours?: boolean;
  showSlope?: boolean;
  snowDepthCm?: number[] | null;
  targetDepthCm?: number;
  thinCells?: Set<number> | null;
  guns?: SnowGun[];
  specs?: SnowGunSpec[];
  selectedGunId?: string | null;
  rangePreview?: boolean;
}

export function drawSlopeMap(
  ctx: CanvasRenderingContext2D,
  slope: Slope,
  view: MapView,
  opts: DrawOptions = {},
): void {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  const mask = getSlopeMask(slope);

  // 1. 网格底色：海拔/坡度 或 积雪厚度
  const field = opts.snowDepthCm;
  const target = opts.targetDepthCm ?? 10;
  const cellPx = slope.cellSize * view.scale;
  // 海拔范围只算一次，避免在逐单元循环里重复全数组扫描
  const zMin = Math.min(...slope.terrain);
  const zSpan = Math.max(1, Math.max(...slope.terrain) - zMin);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const wp = cellToWorld(slope, i);
    const c = worldToCanvas({ x: wp.x - slope.cellSize / 2, y: wp.y - slope.cellSize / 2 }, view);
    if (field) {
      const d = field[i] ?? 0;
      ctx.fillStyle = depthColor(d, target);
    } else if (opts.showSlope) {
      const deg = slope.slopeDeg[i];
      const t = Math.min(1, deg / 30);
      ctx.fillStyle = `rgba(${Math.round(110 + 120 * t)},${Math.round(170 - 60 * t)},${Math.round(140 - 70 * t)},0.95)`;
    } else {
      const t = (slope.terrain[i] - zMin) / zSpan;
      ctx.fillStyle = `rgba(${Math.round(90 + 90 * t)},${Math.round(130 + 80 * t)},${Math.round(170 + 70 * t)},0.95)`;
    }
    ctx.fillRect(c.x, c.y, cellPx + 0.6, cellPx + 0.6);
  }

  // 2. 薄雪区描边（厚度不足警示）
  if (opts.thinCells && field) {
    ctx.fillStyle = 'rgba(255,80,80,0.28)';
    for (const i of opts.thinCells) {
      const wp = cellToWorld(slope, i);
      const c = worldToCanvas({ x: wp.x - slope.cellSize / 2, y: wp.y - slope.cellSize / 2 }, view);
      ctx.fillRect(c.x, c.y, cellPx + 0.6, cellPx + 0.6);
    }
  }

  // 3. 雪道边界
  pathPolygon(ctx, slope.polygon, view);
  ctx.strokeStyle = 'rgba(220,235,255,0.85)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // 4. 等高线
  if (opts.showContours !== false) {
    ctx.lineWidth = 1;
    for (const line of slope.contours) {
      const pts = line.points;
      for (let k = 0; k + 1 < pts.length; k += 2) {
        const a = worldToCanvas(pts[k], view);
        const b = worldToCanvas(pts[k + 1], view);
        ctx.strokeStyle = 'rgba(180,205,240,0.42)';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  // 5. 雪机与射程
  if (opts.guns && opts.specs) {
    for (const gun of opts.guns) {
      const spec = opts.specs.find((s) => s.id === gun.specId);
      const c = worldToCanvas(gun.position, view);
      if (spec && opts.rangePreview) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, spec.range * view.scale, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(77,163,255,0.06)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(77,163,255,0.35)';
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const selected = gun.id === opts.selectedGunId;
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(-gun.heading);
      ctx.fillStyle = selected ? '#ffcc66' : '#4da3ff';
      ctx.strokeStyle = '#e6edf7';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(11, 0);
      ctx.lineTo(-8, -7);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-8, 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      if (selected) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, 15, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffcc66';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }
}

/** 地图左上角图例 HTML 片段由各页面自行渲染 */
export const DEPTH_LEGEND = [
  { color: 'rgb(38,76,132)', label: '0' },
  { color: 'rgb(56,146,200)', label: '35%' },
  { color: 'rgb(70,209,143)', label: '60%' },
  { color: 'rgb(255,180,84)', label: '85%' },
  { color: 'rgb(255,107,107)', label: '≥100% 目标' },
];
