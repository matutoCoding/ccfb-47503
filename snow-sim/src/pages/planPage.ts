// 作业计划页:按气象窗口逐小时逐炮排班,存 IndexedDB,导出 JSON/CSV
import type { PlanEntry, WorkPlan } from '../types';
import { store } from '../data/store';
import { storage } from '../data/storage';
import { gunHourOutput, type GunRuntime } from '../sim/deposition';
import { efficiencyBand, wetBulb } from '../sim/physics';
import { hourClockLabel } from '../sim/weather';
import { analyzeField } from '../sim/analysis';
import { runFullPlan } from '../sim/simRunner';
import { emptySnowField } from '../sim/deposition';
import { h, fmt, download, toast } from '../ui/dom';
import { buildRuntimes } from '../ui/gunRuntimeView';

export async function renderPlanPage(mount: HTMLElement): Promise<void> {
  const run = store.currentRun!;
  const wp = store.weatherPlans.find((p) => p.id === store.currentWeatherId) ?? store.weatherPlans[0]!;

  const planHost = h('div', {});
  const savedHost = h('div', { class: 'card' });

  const generateCard = h('div', { class: 'card' },
    h('h3', { text: '生成夜间造雪作业计划' }),
    h('div', { class: 'grid grid-3' },
      h('div', { class: 'stat' },
        h('div', { class: 'stat-label', text: '气象窗口' }),
        h('div', { class: 'stat-value', style: 'font-size:16px', text: `${wp.name}` }),
        h('div', { class: 'stat-sub', text: `${wp.startLabel} · ${wp.hours} 小时` }),
      ),
      h('div', { class: 'stat' },
        h('div', { class: 'stat-label', text: '在线造雪机' }),
        h('div', { class: 'stat-value', style: 'font-size:16px', text: `${store.guns.filter((g) => g.runId === run.id && g.enabled).length} 台` }),
        h('div', { class: 'stat-sub', text: `共 ${store.guns.filter((g) => g.runId === run.id).length} 台布设` }),
      ),
      h('div', { class: 'stat' },
        h('div', { class: 'stat-label', text: '目标厚度' }),
        h('div', { class: 'stat-value', style: 'font-size:16px', text: `${fmt(store.targetDepth * 100, 0)} cm` }),
        h('div', { class: 'stat-sub', text: '可在积雪分析页调整' }),
      ),
    ),
    h('div', { class: 'btn-row', style: 'margin-top:14px' },
      h('button', { class: 'primary', text: '生成作业计划', onclick: () => generate(false) }),
      h('button', { text: '生成并模拟验证覆盖率', onclick: () => generate(true) }),
    ),
  );

  mount.append(generateCard, planHost, savedHost);
  renderSaved();

  function generate(withVerify: boolean): void {
    const runtimes = buildRuntimes(run!, store.guns, store.templates);
    const entries: PlanEntry[] = [];
    for (const sample of wp.samples) {
      const wb = wetBulb(sample.tempC, sample.rh);
      for (const rt of runtimes) {
        const output = gunHourOutput(rt, sample);
        const band = efficiencyBand(wb);
        let reason: string;
        if (!rt.gun.enabled) reason = '设备停用';
        else if (wb >= -2) reason = `湿球 ${fmt(wb, 1)}℃ ≥ -2℃,无法成雪,停机`;
        else reason = `${band.label}:湿球 ${fmt(wb, 1)}℃,效率 ${(output / Math.max(1e-6, rt.template.maxOutput * rt.gun.throttle) * 100).toFixed(0)}%`;
        entries.push({
          hour: sample.hour,
          gunId: rt.gun.id,
          gunName: rt.template.name,
          output,
          wetBulbC: wb,
          running: output > 0,
          reason,
        });
      }
    }

    const plan: WorkPlan = {
      id: `plan-${Date.now()}`,
      name: `${run!.name} 夜间造雪计划 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      runId: run!.id,
      weatherPlanId: wp.id,
      targetDepth: store.targetDepth,
      entries,
      createdAt: Date.now(),
    };
    void storage.putPlan(plan).then(() => {
      toast('作业计划已保存到 IndexedDB');
      renderSaved();
    });
    renderPlan(plan, runtimes, withVerify);
  }

  function renderPlan(plan: WorkPlan, runtimes: GunRuntime[], withVerify: boolean): void {
    planHost.innerHTML = '';
    const total = plan.entries.reduce((a, e) => a + e.output, 0);
    const runningHours = new Set(plan.entries.filter((e) => e.running).map((e) => e.hour)).size;
    const verifyCard = h('div', { class: 'card' });

    planHost.append(
      h('div', { class: 'card' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px' },
          h('h3', { style: 'margin:0', text: plan.name }),
          h('div', { class: 'btn-row' },
            h('button', { text: '导出 JSON', onclick: () => download(`${plan.name}.json`, JSON.stringify(plan, null, 2)) }),
            h('button', { text: '导出 CSV', onclick: () => download(`${plan.name}.csv`, toCsv(plan), 'text/csv') }),
            h('button', { class: 'danger', text: '删除', onclick: async () => {
              await storage.deletePlan(plan.id);
              planHost.innerHTML = '';
              renderSaved();
            } }),
          ),
        ),
        h('div', { class: 'grid grid-3', style: 'margin-top:12px' },
          mini('计划总出雪量', `${fmt(total, 0)} m³`, '新雪体积'),
          mini('有造雪小时', `${runningHours} / ${wp.hours} h`, '湿球低于临界的时段'),
          mini('参与设备', `${runtimes.length} 台`, ''),
        ),
      ),
      ganttCard(plan, runtimes),
      h('div', { class: 'card' },
        h('h3', { text: '逐小时排班明细' }),
        h('div', { class: 'scroll-x' },
          h('table', {},
            h('thead', {}, h('tr', {},
              h('th', { text: '时刻' }), h('th', { text: '造雪机' }),
              h('th', { text: '湿球℃' }), h('th', { text: '计划出雪 m³/h' }),
              h('th', { text: '状态' }), h('th', { text: '依据' }),
            )),
            h('tbody', {}, ...plan.entries.map((e) =>
              h('tr', {},
                h('td', { class: 'mono', text: hourClockLabel(wp, e.hour) }),
                h('td', { text: e.gunName }),
                h('td', { class: 'mono', text: fmt(e.wetBulbC, 1) }),
                h('td', { class: 'mono', text: e.running ? fmt(e.output, 1) : '—' }),
                h('td', {}, h('span', { class: `tag ${e.running ? 'green' : 'gray'}`, text: e.running ? '运行' : '停机' })),
                h('td', { class: 'small muted', text: e.reason }),
              ),
            )),
          ),
        ),
      ),
      verifyCard,
    );

    if (withVerify) {
      const probe = emptySnowField(run!.id, run!.cols, run!.rows);
      runFullPlan(probe, runtimes, wp.samples);
      const report = analyzeField(probe, plan.targetDepth);
      verifyCard.append(
        h('h3', { text: '模拟验证结果(独立雪场推演,不影响当前积雪)' }),
        h('div', { class: 'grid grid-3' },
          mini('目标覆盖率', `${(report.targetCoverage * 100).toFixed(1)}%`, `厚度 ≥ ${plan.targetDepth.toFixed(2)}m`, report.targetCoverage < 0.9),
          mini('可滑覆盖率', `${(report.thinCoverage * 100).toFixed(1)}%`, '厚度 ≥ 0.3m'),
          mini('平均/最大厚度', `${fmt(report.meanDepth * 100, 1)} / ${fmt(report.maxDepth * 100, 1)} cm`, ''),
        ),
        report.targetCoverage < 0.9
          ? h('div', { class: 'warn-box', style: 'margin-top:12px', text: `覆盖率不足 90%:仍有 ${report.weakSpots.length} 片薄弱区,建议在薄弱区附近增设造雪机或延长窗口后重新生成计划。` })
          : h('p', { class: 'muted small', style: 'margin-top:12px', text: '覆盖率达标,该计划可直接下发夜班执行。' }),
      );
    } else {
      verifyCard.append(h('p', { class: 'muted', text: '点击「生成并模拟验证覆盖率」可预演该计划的积雪覆盖效果。' }));
    }
  }

  /** 甘特图:每台炮一行,按小时着色(绿=运行,灰=停机,红=高温停机) */
  function ganttCard(plan: WorkPlan, runtimes: GunRuntime[]) {
    const card = h('div', { class: 'card' }, h('h3', { text: '设备运行甘特图' }));
    const rowH = 30;
    const labelW = 170;
    const hourW = 34;
    const width = labelW + wp.hours * hourW + 10;
    const height = runtimes.length * rowH + 34;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.style.display = 'block';
    const NS = 'http://www.w3.org/2000/svg';
    const txt = (x: number, y: number, text: string, fill = '#8fa3b8', size = 11) => {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', String(x));
      t.setAttribute('y', String(y));
      t.setAttribute('fill', fill);
      t.setAttribute('font-size', String(size));
      t.textContent = text;
      svg.appendChild(t);
    };
    wp.samples.forEach((s, i) => txt(labelW + i * hourW + 4, 16, hourClockLabel(wp, s.hour)));
    runtimes.forEach((rt, row) => {
      const y = 26 + row * rowH;
      txt(8, y + 18, rt.template.name.slice(0, 14));
      wp.samples.forEach((s) => {
        const e = plan.entries.find((x) => x.hour === s.hour && x.gunId === rt.gun.id)!;
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('x', String(labelW + s.hour * hourW + 1));
        rect.setAttribute('y', String(y + 4));
        rect.setAttribute('width', String(hourW - 3));
        rect.setAttribute('height', '20');
        rect.setAttribute('rx', '4');
        const wb = wetBulb(s.tempC, s.rh);
        rect.setAttribute('fill', e.running ? '#7bb26a' : wb >= -2 ? '#e5484d' : '#3a4a5e');
        const title = document.createElementNS(NS, 'title');
        title.textContent = `${hourClockLabel(wp, s.hour)} ${rt.template.name}:${e.reason}`;
        rect.appendChild(title);
        svg.appendChild(rect);
      });
    });
    card.append(svg, h('div', { class: 'legend', style: 'margin-top:8px' },
      h('span', {}, h('i', { style: 'background:#7bb26a' }), '运行'),
      h('span', {}, h('i', { style: 'background:#e5484d' }), '高温停机'),
      h('span', {}, h('i', { style: 'background:#3a4a5e' }), '待命/停用'),
    ));
    return card;
  }

  async function renderSaved(): Promise<void> {
    savedHost.innerHTML = '';
    const plans = (await storage.listPlans()).filter((p) => p.runId === run!.id).reverse();
    savedHost.append(
      h('h3', { text: `已保存计划(${plans.length})` }),
      plans.length
        ? h('div', { class: 'scroll-x' },
          h('table', {},
            h('thead', {}, h('tr', {},
              h('th', { text: '计划名称' }), h('th', { text: '生成时间' }),
              h('th', { text: '总出雪 m³' }), h('th', { text: '条目' }), h('th', { text: '操作' }),
            )),
            h('tbody', {}, ...plans.map((p) => h('tr', {},
              h('td', { text: p.name }),
              h('td', { class: 'small muted', text: new Date(p.createdAt).toLocaleString('zh-CN', { hour12: false }) }),
              h('td', { class: 'mono', text: fmt(p.entries.reduce((a, e) => a + e.output, 0), 0) }),
              h('td', { class: 'mono', text: String(p.entries.length) }),
              h('td', {}, h('div', { class: 'btn-row' },
                h('button', { style: 'width:auto', text: 'JSON', onclick: () => download(`${p.name}.json`, JSON.stringify(p, null, 2)) }),
                h('button', { style: 'width:auto', text: 'CSV', onclick: () => download(`${p.name}.csv`, toCsv(p), 'text/csv') }),
                h('button', { class: 'danger', style: 'width:auto', text: '删除', onclick: async () => {
                  await storage.deletePlan(p.id);
                  renderSaved();
                } }),
              )),
            ))),
          ),
        )
        : h('p', { class: 'muted', text: '暂无已保存计划。' }),
    );
  }
}

function mini(label: string, value: string, sub: string, warn = false) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', style: `font-size:18px;${warn ? 'color:#ff9598' : ''}`, text: value }),
    h('div', { class: 'stat-sub', text: sub }),
  );
}

function toCsv(plan: WorkPlan): string {
  const head = 'hour,gunId,gunName,wetBulbC,outputM3h,running,reason';
  const rows = plan.entries.map((e) =>
    [e.hour, e.gunId, `"${e.gunName}"`, e.wetBulbC.toFixed(2), e.output.toFixed(2), e.running ? 1 : 0, `"${e.reason}"`].join(','),
  );
  // 加 UTF-8 BOM,Excel 直接打开不乱码
  return '﻿' + [head, ...rows].join('\n');
}
