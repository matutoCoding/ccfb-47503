// 气象页:逐小时温/湿/风表格与曲线,湿球温度对照,方案新建/删除
import type { WeatherPlan } from '../types';
import { store } from '../data/store';
import { storage } from '../data/storage';
import { generateWeatherPlan, hourClockLabel, planStats } from '../sim/weather';
import { efficiencyBand, snowEfficiency, wetBulb } from '../sim/physics';
import { h, fmt, toast } from '../ui/dom';

export async function renderWeatherPage(mount: HTMLElement): Promise<void> {
  let plan = store.currentWeather ?? store.weatherPlans[0];

  const planBar = h('div', { class: 'card' },
    h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
      h('select', { style: 'width:280px', onchange: (e) => {
        plan = store.weatherPlans.find((p) => p.id === (e.target as HTMLSelectElement).value)!;
        store.currentWeatherId = plan.id;
        redraw();
      } }, ...store.weatherPlans.map((p) =>
        h('option', { value: p.id, text: `${p.name}(${p.hours}h)`, selected: plan?.id === p.id }))),
      h('button', { class: 'primary', style: 'width:auto', text: '生成新夜间方案', onclick: async () => {
        const wp = generateWeatherPlan(`夜间方案 ${store.weatherPlans.length + 1}`, 16, Date.now() % 100000);
        await storage.putWeather(wp);
        store.weatherPlans = await storage.listWeather();
        store.currentWeatherId = wp.id;
        toast('已生成新气象方案');
        redraw();
      } }),
      h('button', { class: 'danger', style: 'width:auto', text: '删除当前方案', onclick: async () => {
        if (!plan || store.weatherPlans.length <= 1) return toast('至少保留一套方案');
        if (!confirm(`删除方案「${plan.name}」?`)) return;
        await storage.deleteWeather(plan.id);
        store.weatherPlans = await storage.listWeather();
        store.currentWeatherId = store.weatherPlans[0].id;
        plan = store.weatherPlans[0];
        redraw();
      } }),
    ),
  );

  const chartCard = h('div', { class: 'card' });
  const tableCard = h('div', { class: 'card' });

  mount.append(planBar, chartCard, tableCard);

  function redraw(): void {
    if (!plan) return;
    drawChart(chartCard, plan);
    drawTable(tableCard, plan);
  }
  redraw();
}

function drawChart(card: HTMLElement, plan: WeatherPlan): void {
  card.innerHTML = '';
  const stats = planStats(plan);
  card.append(
    h('h3', { text: '逐小时气象曲线(含湿球温度与造雪效率)' }),
    h('div', { class: 'legend', style: 'margin-bottom:8px' },
      h('span', {}, h('i', { style: 'background:#f97316' }), '干球温度 ℃'),
      h('span', {}, h('i', { style: 'background:#22d3ee' }), '湿球温度 ℃'),
      h('span', {}, h('i', { style: 'background:#a78bfa' }), '相对湿度 %'),
      h('span', {}, h('i', { style: 'background:#7bb26a' }), '风速 m/s'),
      h('span', {}, h('i', { style: 'background:#e5484d' }), '-2℃ 造雪临界线'),
    ),
  );
  const canvas = h('canvas', { class: 'chart' }) as HTMLCanvasElement;
  card.append(canvas);
  requestAnimationFrame(() => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const hgt = 260;
    canvas.width = w * dpr;
    canvas.height = hgt * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const padL = 44;
    const padR = 44;
    const padT = 14;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = hgt - padT - padB;
    const n = stats.length;
    const x = (i: number) => padL + (i / (n - 1)) * plotW;
    // 左轴温度 -25..5,右轴百分比 0..100
    const yT = (t: number) => padT + ((5 - t) / 30) * plotH;
    const yP = (p: number) => padT + (1 - p / 100) * plotH;

    // 网格
    ctx.strokeStyle = 'rgba(255,255,255,.08)';
    ctx.fillStyle = '#8fa3b8';
    ctx.font = '11px system-ui';
    ctx.lineWidth = 1;
    for (let t = -25; t <= 5; t += 5) {
      ctx.beginPath();
      ctx.moveTo(padL, yT(t));
      ctx.lineTo(w - padR, yT(t));
      ctx.stroke();
      ctx.fillText(`${t}`, 8, yT(t) + 4);
    }
    // 临界线 -2
    ctx.strokeStyle = 'rgba(229,72,77,.7)';
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(padL, yT(-2));
    ctx.lineTo(w - padR, yT(-2));
    ctx.stroke();
    ctx.setLineDash([]);

    const series = (vals: number[], yfn: (v: number) => number, color: string, width = 2) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      vals.forEach((v, i) => {
        const px = x(i);
        const py = yfn(v);
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      });
      ctx.stroke();
    };
    series(stats.map((s) => s.tempC), yT, '#f97316');
    series(stats.map((s) => s.wetBulbC), yT, '#22d3ee');
    series(stats.map((s) => s.rh * 100), yP, '#a78bfa');
    series(stats.map((s) => s.windSpeed), yP, '#7bb26a');

    // X 轴时刻
    ctx.fillStyle = '#8fa3b8';
    stats.forEach((s, i) => {
      if (i % 2 === 0) ctx.fillText(hourClockLabel(plan, s.hour), x(i) - 12, hgt - 12);
    });
    ctx.fillText('温度(℃) →', padL, hgt - 0 + 0);
  });

  // 湿球规律说明卡
  const goodHours = stats.filter((s) => snowEfficiency(s.wetBulbC) > 0).length;
  const fullHours = stats.filter((s) => snowEfficiency(s.wetBulbC) === 1).length;
  card.append(
    h('div', { class: 'grid grid-3', style: 'margin-top:12px' },
      stat('可造雪小时', `${goodHours} / ${plan.hours} h`, '湿球 < -2℃'),
      stat('满功率小时', `${fullHours} h`, '湿球 ≤ -10℃'),
      stat('平均湿球温度', `${fmt(stats.reduce((a, s) => a + s.wetBulbC, 0) / stats.length, 1)} ℃`, '决定出雪量的核心指标'),
    ),
  );
}

function stat(label: string, value: string, sub: string) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', style: 'font-size:18px', text: value }),
    h('div', { class: 'stat-sub', text: sub }),
  );
}

function drawTable(card: HTMLElement, plan: WeatherPlan): void {
  card.innerHTML = '';
  const stats = planStats(plan);
  card.append(
    h('h3', { text: '逐小时明细' }),
    h('div', { class: 'scroll-x' },
      h('table', {},
        h('thead', {}, h('tr', {},
          h('th', { text: '时刻' }), h('th', { text: '干球℃' }), h('th', { text: '湿度%' }),
          h('th', { text: '湿球℃' }), h('th', { text: '风速m/s' }), h('th', { text: '风向°' }),
          h('th', { text: '造雪效率' }), h('th', { text: '工况' }),
        )),
        h('tbody', {}, ...stats.map((s) => {
          const eff = snowEfficiency(s.wetBulbC);
          const band = efficiencyBand(s.wetBulbC);
          return h('tr', {},
            h('td', { class: 'mono', text: hourClockLabel(plan, s.hour) }),
            h('td', { class: 'mono', text: fmt(s.tempC) }),
            h('td', { class: 'mono', text: fmt(s.rh * 100, 0) }),
            h('td', { class: 'mono', style: 'color:#22d3ee;font-weight:600', text: fmt(s.wetBulbC) }),
            h('td', { class: 'mono', text: fmt(s.windSpeed) }),
            h('td', { class: 'mono', text: fmt(s.windDirDeg, 0) }),
            h('td', { class: 'mono', text: `${(eff * 100).toFixed(0)}%` }),
            h('td', {}, h('span', {
              class: `tag ${band.color === '#e5484d' ? 'red' : band.color === '#f5a524' ? 'orange' : band.color === '#7bb26a' ? 'green' : 'blue'}`,
              text: band.label,
            })),
          );
        })),
      ),
    ),
    h('p', { class: 'muted small', style: 'margin-top:10px', text: `湿球温度由 Stull(2011)经验式计算:Tw=f(T, RH)。效率规律:Tw≥-2℃ 停机;-5℃ 约 45%;-10℃ 满功率。当前方案首小时湿球示例:${fmt(wetBulb(plan.samples[0].tempC, plan.samples[0].rh))}℃。` }),
  );
}
