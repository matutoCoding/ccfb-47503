// 造雪机页:类型模板库 + 雪道布设地图(拖动/点击放置)+ 参数编辑
import type { SnowGun } from '../types';
import { store } from '../data/store';
import { h, fmt, toast } from '../ui/dom';
import { TopDownMap, type MapGunMarker } from '../ui/topDownMap';

export function renderGunsPage(mount: HTMLElement): void {
  const run = store.currentRun!;
  let selectedId: string | null = store.guns.find((g) => g.runId === run.id)?.id ?? null;

  const canvas = h('canvas', { class: 'map' }) as HTMLCanvasElement;
  const mapCard = h('div', { class: 'card' },
    h('h3', { text: `布设于「${run.name}」的造雪机` }),
    h('p', { class: 'muted small', text: '拖动橙色标记调整炮位;点击空白处把选中炮移到该点;圆圈为标称射程覆盖范围。' }),
    canvas,
  );

  const side = h('div', {});

  function markers(): MapGunMarker[] {
    return store.guns
      .filter((g) => g.runId === run!.id)
      .map((gun) => ({
        gun,
        range: store.template(gun.templateId).range,
        label: store.template(gun.templateId).name,
        color: gun.id === selectedId ? '#22d3ee' : undefined,
      }));
  }

  let map = new TopDownMap(canvas, run, store.field(run.id) ?? null, {
    draggableGuns: true,
    showRanges: true,
    onGunMove: (gunId, gx, gz) => {
      const g = store.guns.find((x) => x.id === gunId);
      if (!g) return;
      void store.saveGun({ ...g, gx, gz });
    },
    onGunClick: (gunId) => { selectedId = gunId; renderSide(); map.update(store.field(run.id) ?? null, markers(), mapOpts()); },
    onBackgroundClick: (gx, gz) => {
      if (!selectedId) return;
      const g = store.guns.find((x) => x.id === selectedId);
      if (g && g.runId === run.id) void store.saveGun({ ...g, gx, gz });
    },
  });
  map.update(store.field(run.id) ?? null, markers(), { draggableGuns: true, showRanges: true });

  function mapOpts() {
    return { draggableGuns: true, showRanges: true };
  }

  // store 变化后刷新地图
  const unsub = store.subscribe(() => {
    map.update(store.field(run.id) ?? null, markers(), mapOpts());
  });

  const tplCard = h('div', { class: 'card' },
    h('h3', { text: '造雪机类型库' }),
    h('div', { class: 'grid grid-3' }, ...store.templates.map((t) =>
      h('div', { class: 'stat' },
        h('div', { class: 'stat-label', text: t.name }),
        h('div', { class: 'stat-value', style: 'font-size:17px', text: `${t.maxOutput} m³/h` }),
        h('div', { class: 'stat-sub', text: `射程 ${t.range}m · 仰角 ${t.elevation}° · 锥角 ${t.spread}°` }),
        h('div', { class: 'stat-sub', text: `炮口高 ${t.muzzleHeight}m · 满功率湿球 ≤ ${t.ratedWetBulb}℃` }),
      ),
    )),
  );

  function renderSide(): void {
    side.innerHTML = '';
    const guns = store.guns.filter((g) => g.runId === run!.id);
    const gun = guns.find((g) => g.id === selectedId) ?? null;

    const listCard = h('div', { class: 'card' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px' },
        h('h3', { style: 'margin:0', text: `炮位清单(${guns.length})` }),
        h('button', { class: 'primary', style: 'width:auto', text: '+ 新增炮', onclick: () => {
          const g = store.addGun(run!.id);
          selectedId = g.id;
        } }),
      ),
      h('div', { class: 'scroll-x' },
        h('table', {},
          h('thead', {}, h('tr', {},
            h('th', { text: '类型' }), h('th', { text: '网格位置' }),
            h('th', { text: '朝向' }), h('th', { text: '状态' }), h('th', { text: '' }),
          )),
          h('tbody', {}, ...guns.map((g) => h('tr', {
            style: g.id === selectedId ? 'background:rgba(34,211,238,.08)' : '',
          },
            h('td', { text: store.template(g.templateId).name.split('(')[0] }),
            h('td', { class: 'mono', text: `(${fmt(g.gx, 0)}, ${fmt(g.gz, 0)})` }),
            h('td', { class: 'mono', text: `${fmt(g.headingDeg, 0)}°` }),
            h('td', {}, h('span', { class: `tag ${g.enabled ? 'green' : 'gray'}`, text: g.enabled ? '启用' : '停用' })),
            h('td', {}, h('button', {
              class: 'ghost', style: 'width:auto', text: '选择',
              onclick: () => { selectedId = g.id; renderSide(); map.update(store.field(run.id) ?? null, markers(), mapOpts()); },
            })),
          ))),
        ),
      ),
    );

    const editorCard = h('div', { class: 'card' });
    if (!gun) {
      editorCard.append(h('h3', { text: '参数编辑' }), h('p', { class: 'muted', text: '选择或新增一台造雪机进行编辑。' }));
    } else {
      const tpl = store.template(gun.templateId);
      const patch = (p: Partial<SnowGun>) => void store.saveGun({ ...gun!, ...p });
      editorCard.append(
        h('h3', { text: '参数编辑' }),
        row('类型', selectEl(store.templates.map((t) => [t.id, t.name]), gun.templateId, (v) => patch({ templateId: v }))),
        row('网格 X', numberInput(gun.gx, 0, run.cols - 1, 0.5, (v) => patch({ gx: v }))),
        row('网格 Z', numberInput(gun.gz, 0, run.rows - 1, 0.5, (v) => patch({ gz: v }))),
        row('朝向(°)', numberInput(gun.headingDeg, 0, 360, 1, (v) => patch({ headingDeg: v }))),
        row('阀门开度', rangeInput(gun.throttle, 0, 1, 0.05, (v) => patch({ throttle: v }), `${(gun.throttle * 100).toFixed(0)}%`)),
        h('div', { class: 'btn-row', style: 'margin-top:10px' },
          h('button', {
            class: gun.enabled ? '' : 'primary',
            text: gun.enabled ? '停用该炮' : '启用该炮',
            onclick: () => patch({ enabled: !gun.enabled }),
          }),
          h('button', {
            class: 'danger', text: '删除',
            onclick: async () => {
              if (!confirm('删除该造雪机?')) return;
              await store.deleteGun(gun.id);
              selectedId = null;
              toast('已删除');
            },
          }),
        ),
        h('div', { class: 'kv', style: 'margin-top:12px' },
          h('span', { class: 'k', text: '额定出雪量' }), h('span', { class: 'mono', text: `${tpl.maxOutput} m³/h(新雪)` }),
          h('span', { class: 'k', text: '标称射程' }), h('span', { class: 'mono', text: `${tpl.range} m` }),
        ),
      );
    }
    side.append(listCard, editorCard);
  }

  mount.append(h('div', { class: 'grid grid-2' }, mapCard, side), tplCard);
  renderSide();

  // 页面销毁时取消订阅(导航重渲染会丢弃旧节点)
  const observer = new MutationObserver(() => {
    if (!document.body.contains(mount)) { unsub(); observer.disconnect(); }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

function row(label: string, control: HTMLElement) {
  return h('div', { class: 'field-row' }, h('label', { text: label }), control);
}

function numberInput(value: number, min: number, max: number, step: number, on: (v: number) => void) {
  return h('input', {
    type: 'number', value: String(value), min: String(min), max: String(max), step: String(step),
    onchange: (e) => on(Number((e.target as HTMLInputElement).value)),
  });
}

function rangeInput(value: number, min: number, max: number, step: number, on: (v: number) => void, valText: string) {
  return h('div', { class: 'pill-input' },
    h('input', {
      type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
      oninput: (e) => on(Number((e.target as HTMLInputElement).value)),
    }),
    h('span', { class: 'range-val', text: valText }),
  );
}

function selectEl(options: [string, string][], value: string, on: (v: string) => void) {
  const sel = h('select', {}, ...options.map(([v, label]) =>
    h('option', { value: v, text: label, selected: v === value }))) as HTMLSelectElement;
  sel.onchange = () => on(sel.value);
  return sel;
}
