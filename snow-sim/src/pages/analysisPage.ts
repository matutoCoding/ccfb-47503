// 积雪分析页:厚度分级地图 + 覆盖率统计 + 薄弱区清单 + 一键推演
import { SIM } from '../sim/config';
import { analyzeField, CLASS_COLORS, type DepthClass } from '../sim/analysis';
import { runFullPlan } from '../sim/simRunner';
import { store } from '../data/store';
import { h, fmt, toast } from '../ui/dom';
import { TopDownMap, type MapGunMarker } from '../ui/topDownMap';
import { buildRuntimes } from '../ui/gunRuntimeView';

export function renderAnalysisPage(mount: HTMLElement): void {
  const run = store.currentRun!;
  const field = store.ensureField(run);
  let target: number = store.targetDepth;

  const canvas = h('canvas', { class: 'map' }) as HTMLCanvasElement;
  const mapCard = h('div', { class: 'card' });
  const statsHost = h('div', {});
  const weakHost = h('div', { class: 'card' });

  function markers(): MapGunMarker[] {
    return store.guns
      .filter((g) => g.runId === run!.id)
      .map((gun) => ({ gun, range: store.template(gun.templateId).range, label: '' }));
  }

  let map = new TopDownMap(canvas, run, field, {
    analysisMode: true,
    targetDepth: target,
    showRanges: false,
  });

  function refresh(): void {
    const report = analyzeField(field, target);
    map.update(field, markers(), { analysisMode: true, targetDepth: target, weakSpots: report.weakSpots });
    renderStats(report);
    renderWeak(report);
  }

  function renderStats(report: ReturnType<typeof analyzeField>): void {
    statsHost.innerHTML = '';
    const order: DepthClass[] = ['bare', 'thin', 'ok', 'deep'];
    const labels: Record<DepthClass, string> = {
      bare: '裸露(<5cm)', thin: '偏薄(未达标)', ok: '达标', deep: '过厚(>1.8 目标)',
    };
    statsHost.append(
      h('div', { class: 'card' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px' },
          h('h3', { style: 'margin:0', text: '覆盖分析' }),
          h('div', { class: 'pill-input' },
            h('span', { class: 'muted small', text: '目标厚度' }),
            h('input', {
              type: 'number', min: '0.1', max: '2', step: '0.05', value: String(target),
              style: 'width:90px',
              onchange: (e) => {
                target = Number((e.target as HTMLInputElement).value);
                store.targetDepth = target;
                refresh();
              },
            }),
            h('span', { class: 'muted small', text: 'm' }),
          ),
        ),
        h('div', { class: 'grid grid-3', style: 'margin-top:12px' },
          stat('目标覆盖率', `${(report.targetCoverage * 100).toFixed(1)}%`, `厚度 ≥ ${target.toFixed(2)}m`),
          stat('可滑覆盖率', `${(report.thinCoverage * 100).toFixed(1)}%`, `厚度 ≥ ${SIM.thinDepth}m`),
          stat('露草皮比例', `${(report.bareRatio * 100).toFixed(1)}%`, '厚度 < 5cm', report.bareRatio > 0.05),
        ),
        h('div', { class: 'grid grid-3', style: 'margin-top:10px' },
          stat('平均厚度', `${fmt(report.meanDepth * 100)} cm`, ''),
          stat('最大厚度', `${fmt(report.maxDepth * 100)} cm`, ''),
          stat('积雪总量', `${fmt(report.totalSnowVolume, 0)} m³`, ''),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', { text: '厚度分级占比' }),
        ...order.map((cls) => {
          const pct = (report.counts[cls] / report.cellCount) * 100;
          return h('div', { style: 'display:flex;align-items:center;gap:10px;margin-bottom:7px' },
            h('span', { class: 'small', style: 'width:120px;display:flex;gap:6px;align-items:center' },
              h('i', { style: `width:11px;height:11px;border-radius:3px;background:${CLASS_COLORS[cls]};display:inline-block` }),
              labels[cls],
            ),
            h('div', { style: 'flex:1;background:var(--panel-2);border-radius:5px;height:16px;overflow:hidden' },
              h('div', { style: `width:${pct.toFixed(2)}%;height:100%;background:${CLASS_COLORS[cls]}` }),
            ),
            h('span', { class: 'small mono', style: 'width:56px;text-align:right', text: `${pct.toFixed(1)}%` }),
          );
        }),
      ),
    );
  }

  function renderWeak(report: ReturnType<typeof analyzeField>): void {
    weakHost.innerHTML = '';
    weakHost.append(h('h3', { text: `薄弱/裸露区域(前 ${report.weakSpots.length} 块,红圈已标在地图)` }));
    if (!report.weakSpots.length) {
      weakHost.append(h('p', { class: 'muted', text: '没有成片的薄弱区,覆盖良好。' }));
      return;
    }
    weakHost.append(
      h('div', { class: 'scroll-x' },
        h('table', {},
          h('thead', {}, h('tr', {},
            h('th', { text: '#' }), h('th', { text: '中心网格坐标' }),
            h('th', { text: '最小厚度' }), h('th', { text: '连片格点数' }),
            h('th', { text: '估算面积' }), h('th', { text: '处置建议' }),
          )),
          h('tbody', {}, ...report.weakSpots.map((sp, i) =>
            h('tr', {},
              h('td', { class: 'mono', text: String(i + 1) }),
              h('td', { class: 'mono', text: `(${sp.gx.toFixed(0)}, ${sp.gz.toFixed(0)})` }),
              h('td', { class: 'mono', style: sp.depth < 0.05 ? 'color:#ff9598' : '', text: `${fmt(sp.depth * 100, 1)} cm` }),
              h('td', { class: 'mono', text: String(sp.size) }),
              h('td', { class: 'mono', text: `${fmt((sp.size * run.cellSize * run.cellSize) / 10000, 3)} ha` }),
              h('td', { class: 'small', text: sp.depth < 0.05 ? '补造雪或就近加炮' : '延长该方向造雪时长' }),
            ),
          )),
        ),
      ),
    );
  }

  const actionCard = h('div', { class: 'card' },
    h('h3', { text: '快速推演' }),
    h('p', { class: 'muted small', text: '按当前气象方案与炮位,在 CPU 上逐小时推演完整夜间窗口(结果与 3D 仿真页同一物理模型)。' }),
    h('div', { class: 'btn-row' },
      h('button', { class: 'primary', text: '推演整个气象窗口', onclick: () => {
        const wp = store.currentWeather;
        if (!wp) return toast('缺少气象方案');
        const runtimes = buildRuntimes(run, store.guns, store.templates);
        const before = field.simHours;
        runFullPlan(field, runtimes, wp.samples);
        toast(`已从 ${before}h 推演到 ${field.simHours}h`);
        refresh();
      } }),
      h('button', { text: '清空积雪重算', onclick: () => {
        store.resetField(run.id);
        const f = store.field(run.id)!;
        field.depth.set(f.depth);
        field.simHours = 0;
        refresh();
      } }),
    ),
  );

  mapCard.append(
    h('h3', { text: '厚度分级地图(俯视图)' }),
    canvas,
    h('div', { class: 'legend', style: 'margin-top:8px' },
      h('span', {}, h('i', { style: `background:${CLASS_COLORS.bare}` }), '裸露'),
      h('span', {}, h('i', { style: `background:${CLASS_COLORS.thin}` }), '偏薄'),
      h('span', {}, h('i', { style: `background:${CLASS_COLORS.ok}` }), '达标'),
      h('span', {}, h('i', { style: `background:${CLASS_COLORS.deep}` }), '过厚'),
      h('span', {}, h('i', { style: 'background:#e5484d;border-radius:50%' }), '薄弱区中心'),
    ),
  );

  mount.append(
    actionCard,
    h('div', { class: 'grid grid-2' }, mapCard, statsHost),
    weakHost,
  );
  refresh();
}

function stat(label: string, value: string, sub: string, warn = false) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', style: `font-size:19px;${warn ? 'color:#ff9598' : ''}`, text: value }),
    h('div', { class: 'stat-sub', text: sub }),
  );
}
