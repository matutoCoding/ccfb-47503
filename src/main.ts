import './styles.css';
import { currentRoute, navigate, onRouteChange, type Route } from './router.ts';
import { getState, loadPersisted, saveLayout, selectedSlope, subscribe, update } from './state/store.ts';
import { getSlopeMask, cellToWorld } from './domain/terrain.ts';
import { idb, STORES } from './state/db.ts';
import type { SnowGunSpec } from './domain/types.ts';
import { initWebGPU } from './gpu/device.ts';
import { h } from './ui/dom.ts';
import { disposePage } from './ui/lifecycle.ts';
import { renderSlopesPage } from './pages/slopesPage.ts';
import { renderGunsPage } from './pages/gunsPage.ts';
import { renderWeatherPage } from './pages/weatherPage.ts';
import { renderSimPage } from './pages/simPage.ts';
import { renderAnalysisPage } from './pages/analysisPage.ts';
import { renderPlanPage } from './pages/planPage.ts';

const NAV: Array<{ route: Route; label: string; icon: string }> = [
  { route: 'slopes', label: '雪道', icon: '⛰' },
  { route: 'guns', label: '造雪机', icon: '🔫' },
  { route: 'weather', label: '气象', icon: '🌡' },
  { route: 'sim', label: '造雪仿真', icon: '❄' },
  { route: 'analysis', label: '积雪分析', icon: '📊' },
  { route: 'plan', label: '作业计划', icon: '📋' },
];

const navEl = document.getElementById('nav')!;
const viewEl = document.getElementById('view')!;

function renderNav(active: Route): void {
  navEl.replaceChildren(
    ...NAV.map((item) =>
      h('button', {
        class: `nav-item ${item.route === active ? 'active' : ''}`,
        onclick: () => navigate(item.route),
      }, [h('span', { class: 'nav-icon' }, [item.icon]), item.label]),
    ),
  );
}

const RENDERERS: Record<Route, (root: HTMLElement) => void> = {
  slopes: renderSlopesPage,
  guns: renderGunsPage,
  weather: renderWeatherPage,
  sim: renderSimPage,
  analysis: renderAnalysisPage,
  plan: renderPlanPage,
};

function renderRoute(route: Route): void {
  disposePage();
  renderNav(route);
  RENDERERS[route](viewEl);
}

async function bootstrap(): Promise<void> {
  // GPU 能力探测
  const gpu = await initWebGPU();
  const statusEl = document.getElementById('gpu-status')!;
  if (gpu) {
    const info = gpu.adapter.info;
    update({ gpuAvailable: true });
    statusEl.innerHTML = `<span class="dot ok"></span>WebGPU 已启用<br><span class="muted">${[info.vendor, info.architecture].filter(Boolean).join(' ') || 'GPU 可用'}</span>`;
  } else {
    statusEl.innerHTML = '<span class="dot no"></span>WebGPU 不可用<br><span class="muted">已切换 CPU 回退模式</span>';
  }

  await loadPersisted();
  const state = getState();
  // 首次启动（库中无自定义档案）时把内置雪机档案落库，保证刷新后仍可在 IDB 中检索
  const persistedSpecs = await idbGetAllSpecs();
  if (persistedSpecs.length === 0) {
    await Promise.all(state.gunSpecs.map((s) => idbPutSpec(s)));
  }
  // 首次进入时若当前雪道无雪机，给一套默认布设，便于立即体验仿真
  if (!state.layouts[state.selectedSlopeId]?.guns.length) {
    seedDefaultGuns();
  }

  if (!location.hash) location.hash = '#/slopes';
  onRouteChange(renderRoute);
  renderRoute(currentRoute());

  // 保持订阅（状态灯等全局刷新预留）
  subscribe(() => {});
}

/**
 * 默认布设：沿雪道纵向均匀布置 8 台雪机，横向左右交替错开，
 * 保证扇形射程相互搭接、覆盖整条雪道。
 */
function seedDefaultGuns(): void {
  const slope = selectedSlope();
  const mask = getSlopeMask(slope);
  const { cols, rows } = slope.grid;
  const guns = [];
  const GUN_COUNT = 14;
  for (let k = 0; k < GUN_COUNT; k++) {
    const r = Math.floor(((k + 0.5) / GUN_COUNT) * rows);
    // 偶数台偏左、奇数台偏右，在该行内部单元里选最接近目标列的点
    const targetFrac = k % 2 === 0 ? 0.25 : 0.75;
    const targetCol = targetFrac * cols;
    let best = -1;
    let bestD = Infinity;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!mask[idx]) continue;
      const d = Math.abs(c - targetCol);
      if (d < bestD) { bestD = d; best = idx; }
    }
    if (best < 0) continue;
    const wp = cellToWorld(slope, best);
    guns.push({
      id: `gun-seed-${k}`,
      specId: getState().gunSpecs[0].id,
      position: wp,
      // 朝向山下（世界 -Y），与测试雪道"Y 增大＝上山"的约定一致
      heading: Math.PI / 2,
      elevationDeg: 28,
    });
  }
  if (guns.length) void saveLayout({ slopeId: slope.id, guns });
}

void bootstrap();

async function idbGetAllSpecs(): Promise<SnowGunSpec[]> {
  return idb.getAll<SnowGunSpec>(STORES.gunSpecs);
}
async function idbPutSpec(spec: SnowGunSpec): Promise<void> {
  await idb.put(STORES.gunSpecs, spec.id, spec);
}
