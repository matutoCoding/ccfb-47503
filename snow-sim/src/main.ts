import { store } from './data/store';
import { clearEl, h, toast } from './ui/dom';
import { currentRoute, navigate, ROUTES, type RouteId } from './ui/router';
import { renderRunsPage } from './pages/runsPage';
import { renderGunsPage } from './pages/gunsPage';
import { renderWeatherPage } from './pages/weatherPage';
import { renderSimPage } from './pages/simPage';
import { renderAnalysisPage } from './pages/analysisPage';
import { renderPlanPage } from './pages/planPage';

type PageRenderer = (mount: HTMLElement) => Promise<void> | void;

const RENDERERS: Record<RouteId, PageRenderer> = {
  runs: renderRunsPage,
  guns: renderGunsPage,
  weather: renderWeatherPage,
  sim: renderSimPage,
  analysis: renderAnalysisPage,
  plan: renderPlanPage,
};

function renderNav(): void {
  const nav = document.getElementById('nav')!;
  clearEl(nav);
  const active = currentRoute();
  for (const r of ROUTES) {
    nav.append(
      h(
        'a',
        {
          class: `nav-item ${r.id === active ? 'active' : ''}`,
          href: `#/${r.id}`,
        },
        h('span', { class: 'nav-icon', text: r.icon }),
        h('span', { text: r.label }),
      ),
    );
  }
}

function renderRunPicker(): void {
  const sel = document.getElementById('run-select') as HTMLSelectElement;
  clearEl(sel);
  for (const run of store.runs) {
    sel.append(h('option', { value: run.id, text: run.name, selected: run.id === store.currentRunId }));
  }
  sel.onchange = () => {
    store.currentRunId = sel.value;
    store.emit();
  };
}

async function renderPage(): Promise<void> {
  renderNav();
  renderRunPicker();
  const page = document.getElementById('page')!;
  clearEl(page);
  const route = currentRoute();
  const def = ROUTES.find((r) => r.id === route)!;
  page.append(
    h('div', { class: 'page-head' },
      h('h1', { class: 'page-title', text: `${def.icon} ${def.label}` }),
      h('p', { class: 'page-desc', text: def.desc }),
    ),
  );
  const mount = h('div');
  page.append(mount);
  try {
    await RENDERERS[route](mount);
  } catch (err) {
    mount.append(
      h('div', { class: 'error-box', text: `页面渲染失败:${(err as Error).message}` }),
    );
  }
}

async function bootstrap(): Promise<void> {
  try {
    await store.init();
  } catch (err) {
    toast(`初始化失败:${(err as Error).message}`, 5000);
  }
  window.addEventListener('hashchange', renderPage);
  store.subscribe(() => renderRunPicker());
  if (!location.hash) navigate('runs');
  await renderPage();
}

void bootstrap();
