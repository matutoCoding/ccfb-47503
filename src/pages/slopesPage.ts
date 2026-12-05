/** 页面 1：雪道 —— 五条测试雪道的等高线、坡度、海拔展示（模拟"导入"） */
import { polygonArea } from '../domain/terrain.ts';
import { getState, update } from '../state/store.ts';
import { clear, fmt, h } from '../ui/dom.ts';
import { drawSlopeMap, fitView } from '../ui/mapRenderer.ts';

export function renderSlopesPage(root: HTMLElement): void {
  clear(root);
  const state = getState();
  const slope = state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['雪道管理']),
      h('p', {}, ['内置 5 条测试雪道，由参数化地形生成器构建并"导入"等高线与坡度网格；雪道多边形、海拔高度场与坡度场均可在下方查看。']),
    ]),
  );

  const selector = h('div', { class: 'btn-row', style: 'margin-bottom:16px' },
    state.slopes.map((s) =>
      h('button', {
        class: s.id === slope.id ? 'primary' : 'ghost',
        onclick: () => { update({ selectedSlopeId: s.id }); renderSlopesPage(root); },
      }, [`${s.name} `, h('span', { class: `pill ${s.level}` }, [s.level])]),
    ),
  );
  root.append(selector);

  const canvas = h('canvas', { style: 'height:480px' }) as HTMLCanvasElement;
  const layer = h('div', { class: 'card canvas-wrap' }, [canvas]);
  root.append(layer);

  // 图层切换
  let mode: 'terrain' | 'slope' = 'terrain';
  let showContours = true;
  const modeBar = h('div', { class: 'btn-row', style: 'margin:12px 0' }, [
    h('button', { class: 'primary', id: 'mode-terrain', onclick: () => switchMode('terrain') }, ['海拔着色']),
    h('button', { class: 'ghost', id: 'mode-slope', onclick: () => switchMode('slope') }, ['坡度着色']),
    h('button', { class: 'ghost', id: 'toggle-contours', onclick: () => { showContours = !showContours; draw(); } }, ['等高线 开/关']),
  ]);
  layer.append(modeBar);

  function switchMode(m: 'terrain' | 'slope'): void {
    mode = m;
    document.getElementById('mode-terrain')!.className = m === 'terrain' ? 'primary' : 'ghost';
    document.getElementById('mode-slope')!.className = m === 'slope' ? 'primary' : 'ghost';
    draw();
  }

  // 统计卡片
  const zMin = Math.min(...slope.terrain);
  const zMax = Math.max(...slope.terrain);
  const maxSlope = Math.max(...slope.slopeDeg);
  const avgSlope = slope.slopeDeg.reduce((a, b) => a + b, 0) / slope.slopeDeg.length;
  const area = polygonArea(slope.polygon);
  const length = slope.bounds.maxY - slope.bounds.minY;

  const stats = h('div', { class: 'grid grid-4', style: 'margin-top:16px' }, [
    kpi('雪道长度', fmt(length, 0), 'm'),
    kpi('覆盖面积', fmt(area / 10000, 2), 'ha'),
    kpi('海拔落差', fmt(zMax - zMin, 1), 'm'),
    kpi('平均/最大坡度', `${fmt(avgSlope)} / ${fmt(maxSlope)}`, '°'),
  ]);
  root.append(stats);

  const detail = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['导入数据明细']),
    h('table', {}, [
      h('thead', {}, [h('tr', {}, [
        h('th', {}, ['字段']), h('th', {}, ['值']), h('th', {}, ['说明']),
      ])]),
      h('tbody', {}, [
        row('网格分辨率', `${slope.grid.cols} × ${slope.grid.rows}`, '海拔/积雪高度场共用'),
        row('单元尺寸', `${fmt(slope.cellSize, 2)} m`, '规则四边形网格'),
        row('等高线条数', `${slope.contours.length} 条`, `间隔 ${slope.contours[1] ? slope.contours[1].elevation - slope.contours[0].elevation : '—'} m，Marching Squares 提取`),
        row('海拔范围', `${fmt(zMin, 1)} – ${fmt(zMax, 1)} m`, '网格单元中心采样'),
        row('边界顶点', `${slope.polygon.length} 个`, '带自然抖动的雪道多边形'),
      ]),
    ]),
  ]);
  root.append(detail);

  function draw(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(480 * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const view = fitView(slope, rect.width, 480);
    drawSlopeMap(ctx, slope, view, {
      showContours,
      showSlope: mode === 'slope',
      snowDepthCm: null,
    });
  }
  requestAnimationFrame(draw);
}

function kpi(label: string, value: string, unit: string): HTMLElement {
  return h('div', { class: 'kpi' }, [
    h('div', { class: 'label' }, [label]),
    h('div', { class: 'value' }, [value, h('span', { class: 'unit' }, [unit])]),
  ]);
}

function row(k: string, v: string, note: string): HTMLElement {
  return h('tr', {}, [h('td', {}, [k]), h('td', { class: 'mono' }, [v]), h('td', { class: 'muted' }, [note])]);
}
