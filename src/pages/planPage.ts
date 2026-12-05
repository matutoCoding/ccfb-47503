/** 页面 6：作业计划 —— 夜间造雪窗口排程、IndexedDB 持久化、JSON/CSV 导出 */
import { analyzeCoverage, buildNightPlan } from '../domain/simulation.ts';
import type { WorkPlan } from '../domain/types.ts';
import { currentLayout, deletePlan, getState, savePlan, update } from '../state/store.ts';
import { clear, downloadCsv, downloadJson, fmt, h, hourLabel } from '../ui/dom.ts';

export function renderPlanPage(root: HTMLElement): void {
  clear(root);
  const state = getState();
  const slope = state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];
  const layout = currentLayout();
  const sim = state.latestSim?.slopeId === slope.id ? state.latestSim : null;

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['夜间造雪作业计划']),
      h('p', {}, ['按逐小时湿球效率贪心排程：优先占用效率最高的夜窗时段，直到预计雪量补足薄雪区缺口；计划保存于 IndexedDB 并可导出 JSON/CSV。']),
    ]),
  );

  // 雪道切换
  root.append(h('div', { class: 'btn-row', style: 'margin-bottom:14px' },
    state.slopes.map((s) => h('button', {
      class: s.id === slope.id ? 'primary' : 'ghost',
      onclick: () => {
        update({ selectedSlopeId: s.id });
        renderPlanPage(root);
      },
    }, [s.name])),
  ));

  if (!layout.guns.length) {
    root.append(h('div', { class: 'card empty' }, ['该雪道没有雪机，无法编排作业计划。']));
    renderSavedPlans();
    return;
  }

  // 夜窗设置
  const windowStart = h('input', { type: 'number', min: '0', max: String(state.weather.length - 1), value: '0' }) as HTMLInputElement;
  const windowEnd = h('input', { type: 'number', min: '1', max: String(state.weather.length), value: String(Math.min(12, state.weather.length)) }) as HTMLInputElement;
  const planName = h('input', { value: `${slope.name}夜间造雪计划` }) as HTMLInputElement;
  const genBtn = h('button', { class: 'primary' }, ['生成作业计划']) as HTMLButtonElement;

  root.append(h('div', { class: 'card' }, [
    h('p', { class: 'section-title' }, ['夜窗与缺口']),
    h('div', { class: 'grid grid-4' }, [
      h('label', { class: 'field' }, [h('span', {}, ['计划名称']), planName]),
      h('label', { class: 'field' }, [h('span', {}, ['窗口起始（小时序号）']), windowStart]),
      h('label', { class: 'field' }, [h('span', {}, ['窗口结束（小时序号）']), windowEnd]),
      h('div', { class: 'field' }, [
        h('span', {}, ['当前缺口']),
        h('input', {
          value: sim
            ? `${analyzeCoverage(slope, sim.frames[sim.frames.length - 1].snowDepthCm, sim.targetDepthCm).thinCells.length} 个薄雪单元`
            : '无仿真，按全场估算',
          disabled: true,
        }),
      ]),
    ]),
    h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:10px' }, [
      `小时序号 0 对应 ${hourLabel(0, state.weatherConfig.startHourOfDay)}，气象序列共 ${state.weather.length} 小时`,
    ]),
    genBtn,
  ]));

  const resultCard = h('div', { class: 'card', style: 'margin-top:16px;display:none' });
  root.append(resultCard);

  genBtn.onclick = () => {
    const ws = Number(windowStart.value);
    const we = Number(windowEnd.value);
    if (!(we > ws) || ws < 0 || we > state.weather.length) {
      resultCard.style.display = 'block';
      resultCard.replaceChildren(h('p', { style: 'color:var(--bad)' }, ['夜窗时间设置无效']));
      return;
    }
    const current = sim
      ? analyzeCoverage(slope, sim.frames[sim.frames.length - 1].snowDepthCm, sim.targetDepthCm)
      : {
          totalCells: slope.grid.cols * slope.grid.rows,
          coveredCells: 0,
          coveragePct: 0,
          avgDepthCm: 0,
          thinCells: Array.from({ length: slope.grid.cols * slope.grid.rows }, (_, i) => i),
          overThickCells: [],
          totalSnowVolumeM3: 0,
        };
    const target = sim?.targetDepthCm ?? state.targetDepthCm;
    const currentDepth = sim ? sim.frames[sim.frames.length - 1].snowDepthCm : undefined;
    const entries = buildNightPlan(
      slope, layout.guns, state.gunSpecs, state.weather, current, ws, we, target, currentDepth,
    );

    if (!entries.length) {
      resultCard.style.display = 'block';
      resultCard.replaceChildren(h('p', { style: 'color:var(--warn)' }, ['所选夜窗内没有湿球温度支持造雪的时段，请扩大窗口或更换气象过程。']));
      return;
    }

    const estimated = entries.reduce((a, e) => a + e.plannedM3, 0);
    // 简化的覆盖率预估：新增雪量 / 薄雪区目标雪量
    const cellArea = slope.cellSize * slope.cellSize;
    const deficitM3 = (current.thinCells.length * cellArea * target) / 100;
    const projected = Math.min(100, Math.round((current.coveragePct + (deficitM3 ? (estimated / deficitM3) * (100 - current.coveragePct) : 0)) * 10) / 10);

    const plan: WorkPlan = {
      id: `plan-${Date.now().toString(36)}`,
      name: planName.value || '未命名计划',
      slopeId: slope.id,
      createdAt: Date.now(),
      windowStart: ws,
      windowEnd: we,
      entries,
      estimatedSnowM3: Math.round(estimated * 10) / 10,
      projectedCoveragePct: projected,
      notes: `基于 ${state.weatherConfig.seed} 号气象过程；目标厚度 ${target} cm`,
    };

    resultCard.style.display = 'block';
    resultCard.replaceChildren(
      h('p', { class: 'section-title' }, ['排程结果（甘特视图）']),
      h('div', { class: 'grid grid-4', style: 'margin-bottom:14px' }, [
        miniKpi('作业条目', String(entries.length), '条'),
        miniKpi('预计出雪', fmt(plan.estimatedSnowM3, 1), 'm³'),
        miniKpi('预计覆盖率', fmt(plan.projectedCoveragePct, 1), '%'),
        miniKpi('夜窗时长', `${we - ws}`, 'h'),
      ]),
      gantt(plan, state.weatherConfig.startHourOfDay),
      h('table', {}, [
        h('thead', {}, [h('tr', {}, [
          h('th', {}, ['雪机']), h('th', {}, ['时段']), h('th', { class: 'num' }, ['时长 h']),
          h('th', { class: 'num' }, ['平均湿球 ℃']), h('th', { class: 'num' }, ['平均效率']), h('th', { class: 'num' }, ['计划出雪 m³']),
        ])]),
        h('tbody', {}, entries.map((e) => {
          const gun = layout.guns.find((g) => g.id === e.gunId);
          const spec = state.gunSpecs.find((s) => s.id === gun?.specId);
          return h('tr', {}, [
            h('td', {}, [spec?.name ?? e.gunId]),
            h('td', { class: 'mono' }, [`${hourLabel(e.startHour, state.weatherConfig.startHourOfDay)} – ${hourLabel(e.endHour, state.weatherConfig.startHourOfDay)}`]),
            h('td', { class: 'num mono' }, [String(e.endHour - e.startHour)]),
            h('td', { class: 'num mono' }, [fmt(e.avgWetBulbC, 1)]),
            h('td', { class: 'num mono' }, [`${fmt(e.avgEfficiency * 100, 0)}%`]),
            h('td', { class: 'num mono' }, [fmt(e.plannedM3, 1)]),
          ]);
        })),
      ]),
      h('div', { class: 'btn-row', style: 'margin-top:14px' }, [
        h('button', { class: 'primary', onclick: () => void savePlan(plan).then(() => renderPlanPage(root)) }, ['💾 保存到 IndexedDB']),
        h('button', { onclick: () => downloadJson(`${plan.name}.json`, plan) }, ['导出 JSON']),
        h('button', {
          onclick: () => downloadCsv(`${plan.name}.csv`, [
            ['雪机', '开始', '结束', '时长h', '平均湿球℃', '平均效率', '计划出雪m3'],
            ...entries.map((e) => [
              state.gunSpecs.find((s) => s.id === layout.guns.find((g) => g.id === e.gunId)?.specId)?.name ?? e.gunId,
              hourLabel(e.startHour, state.weatherConfig.startHourOfDay),
              hourLabel(e.endHour, state.weatherConfig.startHourOfDay),
              String(e.endHour - e.startHour),
              String(e.avgWetBulbC),
              String(e.avgEfficiency),
              String(e.plannedM3),
            ]),
          ]),
        }, ['导出 CSV']),
      ]),
    );
  };

  renderSavedPlans();

  function renderSavedPlans(): void {
    const existing = document.getElementById('saved-plans');
    existing?.remove();
    const card = h('div', { class: 'card', id: 'saved-plans', style: 'margin-top:16px' }, [
      h('p', { class: 'section-title' }, [`已保存计划（IndexedDB，${state.plans.length} 份）`]),
    ]);
    if (!state.plans.length) {
      card.append(h('div', { class: 'empty' }, ['暂无保存的计划']));
    } else {
      card.append(h('table', {}, [
        h('thead', {}, [h('tr', {}, [
          h('th', {}, ['计划名称']), h('th', {}, ['雪道']), h('th', {}, ['创建时间']),
          h('th', { class: 'num' }, ['出雪 m³']), h('th', { class: 'num' }, ['预计覆盖率']), h('th', {}, ['操作']),
        ])]),
        h('tbody', {}, state.plans.map((p) => {
          const sp = state.slopes.find((s) => s.id === p.slopeId);
          return h('tr', {}, [
            h('td', {}, [p.name]),
            h('td', {}, [sp?.name ?? p.slopeId]),
            h('td', { class: 'mono' }, [new Date(p.createdAt).toLocaleString('zh-CN')]),
            h('td', { class: 'num mono' }, [fmt(p.estimatedSnowM3, 1)]),
            h('td', { class: 'num mono' }, [`${fmt(p.projectedCoveragePct, 1)}%`]),
            h('td', {}, [h('div', { class: 'inline' }, [
              h('button', { class: 'ghost', onclick: () => downloadJson(`${p.name}.json`, p) }, ['JSON']),
              h('button', { class: 'danger', onclick: () => void deletePlan(p.id).then(() => renderPlanPage(root)) }, ['删除']),
            ])]),
          ]);
        })),
      ]));
    }
    root.append(card);
  }
}

function gantt(plan: WorkPlan, startHourOfDay: number): HTMLElement {
  const span = plan.windowEnd - plan.windowStart;
  const gunIds = [...new Set(plan.entries.map((e) => e.gunId))];
  const rows = gunIds.map((gid) => {
    const blocks = plan.entries.filter((e) => e.gunId === gid).map((e) => {
      const left = ((e.startHour - plan.windowStart) / span) * 100;
      const width = ((e.endHour - e.startHour) / span) * 100;
      return h('div', {
        style: `position:absolute;left:${left}%;width:${width}%;top:4px;bottom:4px;background:linear-gradient(90deg,#4da3ff,#67e8f9);border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:11px;color:#081322;font-weight:700`,
        title: `${hourLabel(e.startHour, startHourOfDay)}-${hourLabel(e.endHour, startHourOfDay)} 效率${fmt(e.avgEfficiency * 100, 0)}%`,
      }, [`${fmt(e.avgEfficiency * 100, 0)}%`]);
    });
    return h('div', { style: 'display:flex;align-items:center;gap:10px;margin-bottom:6px' }, [
      h('div', { style: 'width:120px;font-size:12px;color:var(--fg-dim);flex-shrink:0' }, [gid.slice(0, 14)]),
      h('div', { style: 'position:relative;flex:1;height:30px;background:var(--bg-panel);border-radius:8px;border:1px solid var(--border)' }, blocks),
    ]);
  });
  const ticks = Array.from({ length: span + 1 }, (_, i) => {
    const left = (i / span) * 100;
    return h('div', { style: `position:absolute;left:${left}%;top:0;font-size:10px;color:var(--fg-dim);transform:translateX(-50%)` }, [
      hourLabel(plan.windowStart + i, startHourOfDay),
    ]);
  });
  return h('div', { style: 'margin-bottom:16px' }, [
    h('div', { style: 'display:flex;gap:10px;margin-bottom:4px' }, [
      h('div', { style: 'width:120px;flex-shrink:0' }),
      h('div', { style: 'position:relative;flex:1;height:16px' }, ticks),
    ]),
    ...rows,
  ]);
}

function miniKpi(label: string, value: string, unit: string): HTMLElement {
  return h('div', { class: 'kpi' }, [
    h('div', { class: 'label' }, [label]),
    h('div', { class: 'value', style: 'font-size:20px' }, [value, h('span', { class: 'unit' }, [unit])]),
  ]);
}
