/** 页面 5：积雪分析 —— 覆盖率、薄雪区/过厚区标注、厚度分布直方图、雪机位置调整对比 */
import { analyzeCoverage } from '../domain/simulation.ts';
import type { CoverageAnalysis, SnowGun } from '../domain/types.ts';
import { currentLayout, getState, saveLayout } from '../state/store.ts';
import { clear, fmt, h } from '../ui/dom.ts';
import { canvasToWorld, drawSlopeMap, fitView, worldToCanvas, DEPTH_LEGEND } from '../ui/mapRenderer.ts';
import { onDispose } from '../ui/lifecycle.ts';

export function renderAnalysisPage(root: HTMLElement): void {
  clear(root);
  const state = getState();
  const slope = state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];
  const layout = currentLayout();
  const sim = state.latestSim?.slopeId === slope.id ? state.latestSim : null;

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['积雪分析']),
      h('p', {}, ['基于最近一次仿真的末帧厚度场：标红厚度不足单元、标黄过厚需推平单元；可直接在图上拖拽雪机并重新仿真对比覆盖变化。']),
    ]),
  );

  if (!sim) {
    root.append(h('div', { class: 'card empty' }, [
      '尚无仿真结果，请先到 ',
      h('a', { href: '#/sim', style: 'color:var(--accent)' }, ['造雪仿真页面']),
      ' 运行仿真。',
    ]));
    return;
  }

  const lastFrame = sim.frames[sim.frames.length - 1];
  const analysis: CoverageAnalysis = analyzeCoverage(slope, lastFrame.snowDepthCm, sim.targetDepthCm);
  const thinSet = new Set(analysis.thinCells);
  const overSet = new Set(analysis.overThickCells);

  // KPI
  root.append(h('div', { class: 'grid grid-4' }, [
    kpi('覆盖率', fmt(analysis.coveragePct), '%', analysis.coveragePct >= 85 ? 'good' : analysis.coveragePct >= 60 ? 'warn' : 'bad'),
    kpi('平均厚度', fmt(analysis.avgDepthCm), 'cm', ''),
    kpi('薄雪单元', String(analysis.thinCells.length), `/${analysis.totalCells}`, 'bad'),
    kpi('过厚需推平', String(analysis.overThickCells.length), '单元', overSet.size ? 'warn' : 'good'),
  ]));

  // 地图
  const canvas = h('canvas', { style: 'height:460px' }) as HTMLCanvasElement;
  const mapCard = h('div', { class: 'card canvas-wrap', style: 'margin-top:16px' }, [
    canvas,
    h('div', { class: 'hud' }, [
      h('div', {}, ['总雪量：', h('b', {}, [`${fmt(analysis.totalSnowVolumeM3, 0)} m³`])]),
      h('div', { class: 'muted' }, ['红色＝厚度不足　黄色描边＝过厚（≥目标 1.5 倍）　拖拽雪机后点"重新仿真"']),
    ]),
    h('div', { class: 'legend' }, [
      ...DEPTH_LEGEND.map((l) => h('span', { class: 'key' }, [
        h('span', { class: 'swatch', style: `background:${l.color}` }), l.label,
      ])),
      h('span', { class: 'key' }, [h('span', { class: 'swatch', style: 'background:rgba(255,80,80,0.5)' }), '薄雪警示']),
    ]),
  ]);
  root.append(mapCard);

  let view = fitView(slope, 800, 460);
  let showThin = true;
  let showOver = true;

  function draw(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(460 * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view = fitView(slope, rect.width, 460);
    drawSlopeMap(ctx, slope, view, {
      showContours: false,
      guns: layout.guns,
      specs: state.gunSpecs,
      snowDepthCm: lastFrame.snowDepthCm,
      targetDepthCm: sim!.targetDepthCm,
      thinCells: showThin ? thinSet : null,
    });
    // 过厚单元黄色描边
    if (showOver) {
      const cellPx = slope.cellSize * view.scale;
      ctx.strokeStyle = 'rgba(255,204,102,0.9)';
      ctx.lineWidth = 1.4;
      for (const i of overSet) {
        const col = i % slope.grid.cols;
        const row = Math.floor(i / slope.grid.cols);
        const wx = slope.bounds.minX + (col + 0.5) * slope.cellSize - slope.cellSize / 2;
        const wy = slope.bounds.minY + (row + 0.5) * slope.cellSize - slope.cellSize / 2;
        const c = worldToCanvas({ x: wx, y: wy }, view);
        ctx.strokeRect(c.x, c.y, cellPx + 0.6, cellPx + 0.6);
      }
    }
  }
  requestAnimationFrame(draw);

  // 雪机拖拽
  let dragGun: SnowGun | null = null;
  function pos(ev: MouseEvent): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  canvas.addEventListener('mousedown', (ev) => {
    const p = pos(ev);
    for (let i = layout.guns.length - 1; i >= 0; i--) {
      const c = worldToCanvas(layout.guns[i].position, view);
      if (Math.hypot(c.x - p.x, c.y - p.y) <= 12) { dragGun = layout.guns[i]; return; }
    }
  });
  canvas.addEventListener('mousemove', (ev) => {
    if (!dragGun) return;
    const w = canvasToWorld(pos(ev), view);
    dragGun.position = { x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 };
    draw();
  });
  const onMouseUpAnalysis = (): void => {
    if (dragGun) { void saveLayout(layout); dragGun = null; }
  };
  window.addEventListener('mouseup', onMouseUpAnalysis);
  onDispose(() => window.removeEventListener('mouseup', onMouseUpAnalysis));

  // 操作按钮
  root.append(h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('div', { class: 'btn-row' }, [
      h('button', { class: 'ghost', onclick: () => { showThin = !showThin; draw(); } }, ['薄雪区 开/关']),
      h('button', { class: 'ghost', onclick: () => { showOver = !showOver; draw(); } }, ['过厚区 开/关']),
      h('a', { href: '#/sim' }, [h('button', { class: 'primary' }, ['应用新位置并重新仿真 →'])]),
      h('a', { href: '#/guns' }, [h('button', { class: 'ghost' }, ['去雪机页增删雪机'])]),
    ]),
  ]));

  // 厚度分布直方图
  const histCard = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['积雪厚度分布']),
    h('canvas', { id: 'hist', style: 'height:220px' }),
  ]);
  root.append(histCard);
  requestAnimationFrame(() => drawHistogram(document.getElementById('hist') as HTMLCanvasElement, lastFrame.snowDepthCm, sim.targetDepthCm));

  // 逐雪道对比表（全部 5 条雪道最近一次仿真的覆盖情况——若有）
  const tableRows = state.slopes.map((s) => {
    const r = s.id === slope.id ? sim : null;
    const a = r ? analyzeCoverage(s, r.frames[r.frames.length - 1].snowDepthCm, r.targetDepthCm) : null;
    return h('tr', {}, [
      h('td', {}, [s.name]),
      h('td', {}, [h('span', { class: `pill ${s.level}` }, [s.level])]),
      h('td', { class: 'num mono' }, [a ? `${fmt(a.coveragePct)}%` : '—']),
      h('td', { class: 'num mono' }, [a ? `${fmt(a.avgDepthCm)} cm` : '—']),
      h('td', { class: 'num mono' }, [a ? String(a.thinCells.length) : '—']),
      h('td', { class: 'num mono' }, [a ? `${fmt(a.totalSnowVolumeM3, 0)} m³` : '—']),
    ]);
  });
  root.append(h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['雪道覆盖汇总']),
    h('table', {}, [
      h('thead', {}, [h('tr', {}, [
        h('th', {}, ['雪道']), h('th', {}, ['难度']), h('th', { class: 'num' }, ['覆盖率']),
        h('th', { class: 'num' }, ['平均厚度']), h('th', { class: 'num' }, ['薄雪单元']), h('th', { class: 'num' }, ['总雪量']),
      ])]),
      h('tbody', {}, tableRows),
    ]),
  ]));
}

function drawHistogram(canvas: HTMLCanvasElement, depth: number[], target: number): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.floor(rect.width * dpr);
  const h = Math.floor(220 * dpr);
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const bins = 20;
  const maxV = Math.max(target * 1.6, ...depth);
  const counts = new Array<number>(bins).fill(0);
  for (const d of depth) {
    const b = Math.min(bins - 1, Math.floor((d / maxV) * bins));
    counts[b]++;
  }
  const padL = 48 * dpr;
  const padB = 34 * dpr;
  const padT = 16 * dpr;
  const plotW = w - padL - 16 * dpr;
  const plotH = h - padT - padB;
  const maxC = Math.max(...counts, 1);
  const bw = plotW / bins;
  ctx.font = `${11 * dpr}px system-ui`;
  counts.forEach((c, i) => {
    const bh = (c / maxC) * plotH;
    const x = padL + i * bw;
    const y = padT + plotH - bh;
    const binMid = ((i + 0.5) / bins) * maxV;
    ctx.fillStyle = binMid >= target ? '#46d18f' : binMid >= target * 0.6 ? '#ffb454' : '#4da3ff';
    ctx.fillRect(x + dpr, y, bw - 2 * dpr, bh);
  });
  // 目标线
  const tx = padL + (Math.min(target / maxV, 1)) * plotW;
  ctx.strokeStyle = '#ff6b6b';
  ctx.setLineDash([6 * dpr, 4 * dpr]);
  ctx.beginPath();
  ctx.moveTo(tx, padT);
  ctx.lineTo(tx, padT + plotH);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#ff6b6b';
  ctx.textAlign = 'left';
  ctx.fillText(`目标 ${target}cm`, tx + 5 * dpr, padT + 10 * dpr);
  ctx.fillStyle = '#93a4c0';
  ctx.textAlign = 'center';
  ctx.fillText('0', padL, h - padB + 16 * dpr);
  ctx.fillText(`${fmt(maxV, 0)}cm`, w - 16 * dpr, h - padB + 16 * dpr);
  ctx.save();
  ctx.translate(12 * dpr, padT + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText('网格单元数', 0, 0);
  ctx.restore();
}

function kpi(label: string, value: string, unit: string, tone: string): HTMLElement {
  return h('div', { class: `kpi ${tone}` }, [
    h('div', { class: 'label' }, [label]),
    h('div', { class: 'value' }, [value, h('span', { class: 'unit' }, [unit])]),
  ]);
}
