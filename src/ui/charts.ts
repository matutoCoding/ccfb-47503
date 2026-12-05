/** 极简 Canvas 折线图（无第三方依赖），支持多序列、双 Y 轴语义、悬停提示 */

export interface ChartSeries {
  label: string;
  color: string;
  values: number[];
  dashed?: boolean;
}

export interface LineChartOptions {
  height?: number;
  yLabel?: string;
  xLabels?: string[];
  unit?: string;
  /** 参考阈值线 */
  reference?: { value: number; color: string; label: string } | null;
}

export function drawLineChart(
  canvas: HTMLCanvasElement,
  series: ChartSeries[],
  opts: LineChartOptions = {},
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(200, Math.floor(rect.width * dpr));
  const h = Math.floor((opts.height ?? 240) * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const padL = 48 * dpr;
  const padR = 14 * dpr;
  const padT = 16 * dpr;
  const padB = 34 * dpr;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const all = series.flatMap((s) => s.values);
  if (!all.length) return;
  let yMin = Math.min(...all);
  let yMax = Math.max(...all);
  if (opts.reference) {
    yMin = Math.min(yMin, opts.reference.value);
    yMax = Math.max(yMax, opts.reference.value);
  }
  if (yMin === yMax) { yMin -= 1; yMax += 1; }
  const pad = (yMax - yMin) * 0.12;
  yMin -= pad;
  yMax += pad;
  const n = Math.max(...series.map((s) => s.values.length));

  // 网格 + Y 轴刻度
  ctx.strokeStyle = 'rgba(147,164,192,0.18)';
  ctx.fillStyle = '#93a4c0';
  ctx.font = `${11 * dpr}px system-ui`;
  ctx.textAlign = 'right';
  ctx.lineWidth = dpr;
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) {
    const v = yMin + ((yMax - yMin) * i) / ticks;
    const y = padT + plotH - (plotH * i) / ticks;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(v.toFixed(1), padL - 6 * dpr, y + 4 * dpr);
  }

  // X 轴标签
  ctx.textAlign = 'center';
  const xLabels = opts.xLabels ?? series[0]?.values.map((_, i) => String(i)) ?? [];
  const labelStep = Math.max(1, Math.ceil(xLabels.length / 12));
  xLabels.forEach((lab, i) => {
    if (i % labelStep !== 0 && i !== xLabels.length - 1) return;
    const x = padL + (plotW * (n <= 1 ? 0 : i / (n - 1)));
    ctx.fillText(lab, x, h - padB + 16 * dpr);
  });

  const xAt = (i: number): number => padL + (plotW * (n <= 1 ? 0 : i / (n - 1)));
  const yAt = (v: number): number => padT + plotH - (plotH * (v - yMin)) / (yMax - yMin);

  // 参考线
  if (opts.reference) {
    const y = yAt(opts.reference.value);
    ctx.strokeStyle = opts.reference.color;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.textAlign = 'left';
    ctx.fillStyle = opts.reference.color;
    ctx.fillText(opts.reference.label, padL + 6 * dpr, y - 4 * dpr);
  }

  // 序列折线
  for (const s of series) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2 * dpr;
    if (s.dashed) ctx.setLineDash([5 * dpr, 4 * dpr]);
    ctx.beginPath();
    s.values.forEach((v, i) => {
      const x = xAt(i);
      const y = yAt(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    // 数据点
    ctx.fillStyle = s.color;
    s.values.forEach((v, i) => {
      ctx.beginPath();
      ctx.arc(xAt(i), yAt(v), 2.4 * dpr, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // 图例
  ctx.textAlign = 'left';
  ctx.font = `${12 * dpr}px system-ui`;
  let lx = padL;
  for (const s of series) {
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, padT - 12 * dpr, 14 * dpr, 4 * dpr);
    ctx.fillStyle = '#e6edf7';
    ctx.fillText(s.label, lx + 18 * dpr, padT - 8 * dpr);
    lx += (s.label.length * 13 + 42) * dpr;
  }
}
