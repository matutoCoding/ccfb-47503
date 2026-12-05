/** 页面 3：气象 —— 逐小时气温/湿度/风/湿球温度曲线与造雪窗口判读 */
import { wetBulb, windChill } from '../domain/physics.ts';
import { getState, regenerateWeather, subscribe } from '../state/store.ts';
import { clear, fmt, h, hourLabel } from '../ui/dom.ts';
import { drawLineChart } from '../ui/charts.ts';
import { onDispose } from '../ui/lifecycle.ts';

export function renderWeatherPage(root: HTMLElement): void {
  clear(root);
  const state = getState();
  const cfg = state.weatherConfig;

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['气象时序']),
      h('p', {}, ['夜间逐小时干球温度、相对湿度、风与湿球温度（Stull 经验式计算）。湿球温度是造雪出雪效率的决定因素。']),
    ]),
  );

  // 参数面板
  const paramCard = h('div', { class: 'card' }, [h('p', { class: 'section-title' }, ['气象参数（调整后重新合成时序）'])]);
  const paramGrid = h('div', { class: 'grid grid-4' });
  paramCard.append(paramGrid);
  root.append(paramCard);

  const seeds: Array<[string, number]> = [['冷空气过程 A', 47503], ['回暖过程 B', 8128], ['大风过程 C', 19023], ['静稳晴夜 D', 33071]];
  paramGrid.append(
    slider('夜间平均气温 ℃', cfg.meanTempC, -25, 5, 0.5, (v) => { cfg.meanTempC = v; }),
    slider('昼夜振幅 ℃', cfg.diurnalAmplitudeC, 0, 10, 0.5, (v) => { cfg.diurnalAmplitudeC = v; }),
    slider('基础湿度 %', cfg.baseHumidityPct, 20, 95, 1, (v) => { cfg.baseHumidityPct = v; }),
    slider('基础风速 m/s', cfg.baseWindMS, 0, 8, 0.5, (v) => { cfg.baseWindMS = v; }),
  );
  paramCard.append(h('div', { class: 'btn-row', style: 'margin-top:6px' }, [
    ...seeds.map(([name, seed]) => h('button', {
      class: cfg.seed === seed ? 'primary' : 'ghost',
      onclick: () => regenerateWeather(seed),
    }, [name])),
    h('button', {
      class: 'ghost',
      onclick: () => regenerateWeather(Math.floor(Math.random() * 1e6)),
    }, ['🎲 随机过程']),
  ]));

  function slider(label: string, value: number, min: number, max: number, step: number, apply: (v: number) => void): HTMLElement {
    const out = h('label', { class: 'field' }, [
      h('span', {}, [`${label}：${fmt(value, 1)}`]),
      h('input', {
        type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
        oninput: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          apply(v);
          out.querySelector('span')!.textContent = `${label}：${fmt(v, 1)}`;
        },
        onchange: () => regenerateWeather(cfg.seed),
      }),
    ]);
    return out;
  }

  // KPI
  const twValues = state.weather.map((w) => wetBulb(w.tempC, w.humidityPct));
  const goodHours = state.weather.filter((w) => wetBulb(w.tempC, w.humidityPct) <= -8).length;
  const deadHours = state.weather.filter((w) => wetBulb(w.tempC, w.humidityPct) >= -1.5).length;
  root.append(h('div', { class: 'grid grid-4', style: 'margin:16px 0' }, [
    kpi('最低湿球温度', fmt(Math.min(...twValues), 1), '℃', 'good'),
    kpi('高效造雪小时', String(goodHours), 'h', goodHours >= 6 ? 'good' : 'warn'),
    kpi('停产小时', String(deadHours), 'h', deadHours ? 'bad' : 'good'),
    kpi('平均风速', fmt(avg(state.weather.map((w) => w.windSpeed)), 1), 'm/s', ''),
  ]));

  // 图表
  const chartCard = h('div', { class: 'card' }, [
    h('p', { class: 'section-title' }, ['温度与湿球温度']),
    h('div', { class: 'chart-wrap' }, [h('canvas', { id: 'chart-temp', style: 'height:260px' })]),
  ]);
  const chartCard2 = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['湿度与风']),
    h('div', { class: 'chart-wrap' }, [h('canvas', { id: 'chart-hw', style: 'height:240px' })]),
  ]);
  root.append(chartCard, chartCard2);

  const labels = state.weather.map((w) => hourLabel(w.hour, cfg.startHourOfDay));
  requestAnimationFrame(() => {
    drawLineChart(
      document.getElementById('chart-temp') as HTMLCanvasElement,
      [
        { label: '干球温度 ℃', color: '#ffb454', values: state.weather.map((w) => w.tempC) },
        { label: '湿球温度 ℃', color: '#4da3ff', values: twValues },
        { label: '风寒温度 ℃', color: '#9b8cff', values: state.weather.map((w) => windChill(w.tempC, w.windSpeed)), dashed: true },
      ],
      { xLabels: labels, reference: { value: -1.5, color: 'rgba(255,107,107,0.8)', label: '造雪临界湿球 -1.5℃' } },
    );
    drawLineChart(
      document.getElementById('chart-hw') as HTMLCanvasElement,
      [
        { label: '相对湿度 %', color: '#46d18f', values: state.weather.map((w) => w.humidityPct) },
        { label: '风速 m/s', color: '#ff8fa3', values: state.weather.map((w) => w.windSpeed) },
      ],
      { xLabels: labels },
    );
  });

  // 逐小时表格
  const rows = state.weather.map((w) => {
    const tw = wetBulb(w.tempC, w.humidityPct);
    const windowTag = tw <= -8 ? h('span', { class: 'tag', style: 'color:var(--good);border-color:var(--good)' }, ['高效'])
      : tw >= -1.5 ? h('span', { class: 'tag', style: 'color:var(--bad);border-color:var(--bad)' }, ['停产'])
        : h('span', { class: 'tag', style: 'color:var(--warn);border-color:var(--warn)' }, ['衰减']);
    return h('tr', {}, [
      h('td', { class: 'mono' }, [hourLabel(w.hour, cfg.startHourOfDay)]),
      h('td', { class: 'num mono' }, [fmt(w.tempC)]),
      h('td', { class: 'num mono' }, [String(w.humidityPct)]),
      h('td', { class: 'num mono' }, [fmt(tw, 1)]),
      h('td', { class: 'num mono' }, [fmt(w.windSpeed)]),
      h('td', {}, [windowTag]),
    ]);
  });
  root.append(h('div', { class: 'card scroll', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['逐小时采样']),
    h('table', {}, [
      h('thead', {}, [h('tr', {}, [
        h('th', {}, ['时刻']), h('th', { class: 'num' }, ['气温℃']), h('th', { class: 'num' }, ['湿度%']),
        h('th', { class: 'num' }, ['湿球℃']), h('th', { class: 'num' }, ['风速m/s']), h('th', {}, ['造雪窗口']),
      ])]),
      h('tbody', {}, rows),
    ]),
  ]));

  // 参数调整触发 store 更新（气象重生成）时整页重渲染；
  // 跳过订阅时的立即回调，仅响应后续状态变化
  const unsub = subscribe((s) => {
    if (s.weather !== state.weather) renderWeatherPage(root);
  });
  onDispose(unsub);
}

function kpi(label: string, value: string, unit: string, tone: string): HTMLElement {
  return h('div', { class: `kpi ${tone}` }, [
    h('div', { class: 'label' }, [label]),
    h('div', { class: 'value' }, [value, h('span', { class: 'unit' }, [unit])]),
  ]);
}
function avg(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
}
