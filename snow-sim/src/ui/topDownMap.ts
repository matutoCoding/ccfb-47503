// 2D 俯视地图:高程着色 + 等高线 + 积雪分级 + 雪炮标记/拖动/范围圈
import type { SkiRun, SnowGun, SnowField } from '../types';
import { SIM } from '../sim/config';
import { extractContours, classifyDepth, CLASS_COLORS } from '../sim/analysis';

export interface MapGunMarker {
  gun: SnowGun;
  range: number;
  label: string;
  color?: string;
}

export interface MapOptions {
  showContours?: boolean;
  /** 积雪分级配色(分析模式),否则按厚度白色晕染 */
  analysisMode?: boolean;
  targetDepth?: number;
  showDepth?: boolean;
  draggableGuns?: boolean;
  showRanges?: boolean;
  weakSpots?: { gx: number; gz: number; depth: number }[];
  onGunMove?: (gunId: string, gx: number, gz: number) => void;
  onGunClick?: (gunId: string) => void;
  onBackgroundClick?: (gx: number, gz: number) => void;
}

export class TopDownMap {
  private canvas: HTMLCanvasElement;
  private run: SkiRun;
  private field: SnowField | null;
  private markers: MapGunMarker[] = [];
  private opts: MapOptions;
  private contours: { x: number; z: number }[][];
  private resizeObs: ResizeObserver;

  constructor(canvas: HTMLCanvasElement, run: SkiRun, field: SnowField | null, opts: MapOptions = {}) {
    this.canvas = canvas;
    this.run = run;
    this.field = field;
    this.opts = opts;
    this.contours = run.contourLevels.flatMap((lv) => extractContours(run.ground, run.cols, run.rows, lv));
    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this.onDown);
    // 容器宽度变化(含首次布局完成)时重绘,避免 clientWidth=0
    this.resizeObs = new ResizeObserver(() => this.render());
    this.resizeObs.observe(canvas);
    this.render();
  }

  update(field: SnowField | null, markers: MapGunMarker[], opts?: MapOptions): void {
    this.field = field;
    this.markers = markers;
    if (opts) this.opts = opts;
    this.render();
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.resizeObs.disconnect();
  }

  private toGrid(e: PointerEvent | MouseEvent): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    return [u * this.run.cols, v * this.run.rows];
  }

  private hitGun(gx: number, gz: number): MapGunMarker | null {
    const tol = 4 / Math.max(this.canvas.getBoundingClientRect().width / this.run.cols, 0.01);
    for (let i = this.markers.length - 1; i >= 0; i--) {
      const m = this.markers[i];
      if (Math.hypot(m.gun.gx - gx, m.gun.gz - gz) <= tol) return m;
    }
    return null;
  }

  private onDown = (e: PointerEvent) => {
    const [gx, gz] = this.toGrid(e);
    const hit = this.hitGun(gx, gz);
    if (hit) {
      this.opts.onGunClick?.(hit.gun.id);
      if (!this.opts.draggableGuns) return;
      const canvas = this.canvas;
      canvas.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const [mx, mz] = this.toGrid(ev);
        const cx = Math.min(this.run.cols - 2, Math.max(1, mx));
        const cz = Math.min(this.run.rows - 2, Math.max(1, mz));
        this.opts.onGunMove?.(hit.gun.id, cx, cz);
      };
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    } else {
      this.opts.onBackgroundClick?.(gx, gz);
    }
  };

  private render(): void {
    const { canvas, run } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || (canvas.parentElement?.clientWidth ?? 600);
    if (w <= 0) return; // 尚未布局,等 ResizeObserver 触发
    const h = Math.max(120, Math.round((w * run.rows) / run.cols));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. 高程底图
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of run.ground) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    const img = ctx.createImageData(run.cols, run.rows);
    for (let i = 0; i < run.cols * run.rows; i++) {
      const f = (run.ground[i] - lo) / Math.max(1e-6, hi - lo);
      // 山地棕绿 -> 高处浅
      const r = 70 + f * 110;
      const g = 92 + f * 100;
      const b = 58 + f * 90;
      let rr = r;
      let gg = g;
      let bb = b;
      // 2. 积雪叠加
      if (this.field && this.opts.showDepth !== false) {
        const d = this.field.depth[i];
        if (this.opts.analysisMode) {
          const cls = classifyDepth(d, this.opts.targetDepth ?? SIM.defaultTargetDepth);
          const hex = CLASS_COLORS[cls];
          rr = parseInt(hex.slice(1, 3), 16);
          gg = parseInt(hex.slice(3, 5), 16);
          bb = parseInt(hex.slice(5, 7), 16);
        } else if (d > 0.001) {
          const k = Math.min(1, d / 0.4);
          rr = rr * (1 - k) + 235 * k;
          gg = gg * (1 - k) + 242 * k;
          bb = bb * (1 - k) + 252 * k;
        }
      }
      img.data[i * 4] = rr;
      img.data[i * 4 + 1] = gg;
      img.data[i * 4 + 2] = bb;
      img.data[i * 4 + 3] = 255;
    }
    const off = document.createElement('canvas');
    off.width = run.cols;
    off.height = run.rows;
    off.getContext('2d')!.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, w, h);

    // 3. 等高线
    if (this.opts.showContours) {
      ctx.strokeStyle = 'rgba(40,30,15,0.45)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (const seg of this.contours) {
        ctx.moveTo(seg[0].x * w, seg[0].z * h);
        ctx.lineTo(seg[1].x * w, seg[1].z * h);
      }
      ctx.stroke();
    }

    // 4. 薄弱区标记
    if (this.opts.weakSpots) {
      for (const spot of this.opts.weakSpots) {
        const x = (spot.gx / run.cols) * w;
        const y = (spot.gz / run.rows) * h;
        ctx.strokeStyle = '#e5484d';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - 4, y);
        ctx.lineTo(x + 4, y);
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x, y + 4);
        ctx.stroke();
      }
    }

    // 5. 雪炮:范围圈 + 朝向 + 标记
    for (const m of this.markers) {
      const x = (m.gun.gx / run.cols) * w;
      const y = (m.gun.gz / run.rows) * h;
      if (this.opts.showRanges) {
        ctx.fillStyle = 'rgba(59,130,246,0.07)';
        ctx.strokeStyle = 'rgba(59,130,246,0.4)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(x, y, (m.range / run.cellSize / run.cols) * w, (m.range / run.cellSize / run.rows) * h, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      const heading = (m.gun.headingDeg * Math.PI) / 180;
      const hx = Math.sin(heading);
      const hz = Math.cos(heading);
      ctx.strokeStyle = m.gun.enabled ? (m.color ?? '#f97316') : '#888';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + hx * 12, y + hz * 12);
      ctx.stroke();
      ctx.fillStyle = m.gun.enabled ? (m.color ?? '#f97316') : '#aaa';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
}
