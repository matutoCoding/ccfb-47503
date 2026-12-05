/** 页面 2：造雪机 —— 类型档案（类型/射程/出雪量/湿球特征点）与雪道布设（拖拽调整位置） */
import type { SnowGun, SnowGunSpec } from '../domain/types.ts';
import { degToRad, radToDeg } from '../domain/physics.ts';
import { currentLayout, getState, saveGunSpecs, saveLayout, update } from '../state/store.ts';
import { clear, fmt, h } from '../ui/dom.ts';
import { canvasToWorld, drawSlopeMap, fitView, worldToCanvas } from '../ui/mapRenderer.ts';
import { onDispose } from '../ui/lifecycle.ts';

export function renderGunsPage(root: HTMLElement): void {
  clear(root);
  const state = getState();
  const slope = state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];
  if (state.selectedSlopeId !== slope.id) update({ selectedSlopeId: slope.id });
  const layout = currentLayout();

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['造雪机管理']),
      h('p', {}, ['维护雪机类型档案（额定射程、出雪量与湿球温度特征点），在雪道图上点击放置、拖拽移动雪机，右键调整朝向。']),
    ]),
  );

  // 雪道切换
  root.append(h('div', { class: 'btn-row', style: 'margin-bottom:14px' },
    state.slopes.map((s) =>
      h('button', {
        class: s.id === slope.id ? 'primary' : 'ghost',
        onclick: () => { update({ selectedSlopeId: s.id }); renderGunsPage(root); },
      }, [s.name])),
  ));

  const canvas = h('canvas', { style: 'height:460px' }) as HTMLCanvasElement;
  const mapCard = h('div', { class: 'card canvas-wrap' }, [
    canvas,
    h('div', { class: 'hud' }, [
      h('div', {}, ['雪机数量：', h('b', {}, [String(layout.guns.length)])]),
      h('div', { class: 'muted' }, ['左键空地＝放置　·　拖拽＝移动　·　双击＝删除　·　右键＝旋转朝向']),
    ]),
  ]);
  root.append(mapCard);

  let selectedId: string | null = layout.guns[0]?.id ?? null;
  let view = fitView(slope, 800, 460);

  function draw(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(460 * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view = fitView(slope, rect.width, 460);
    drawSlopeMap(ctx, slope, view, {
      showContours: true,
      guns: layout.guns,
      specs: state.gunSpecs,
      selectedGunId: selectedId,
      rangePreview: true,
    });
  }
  requestAnimationFrame(draw);

  // ---------- 地图交互 ----------
  function eventPos(ev: MouseEvent): { x: number; y: number } {
    const rect2 = canvas.getBoundingClientRect();
    return { x: ev.clientX - rect2.left, y: ev.clientY - rect2.top };
  }
  function hitGun(px: number, py: number): SnowGun | null {
    for (let i = layout.guns.length - 1; i >= 0; i--) {
      const c = worldToCanvas(layout.guns[i].position, view);
      if (Math.hypot(c.x - px, c.y - py) <= 12) return layout.guns[i];
    }
    return null;
  }
  let dragging: SnowGun | null = null;

  canvas.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    const p = eventPos(ev);
    const gun = hitGun(p.x, p.y);
    if (ev.button === 2) {
      if (gun) rotateGun(gun, p);
      return;
    }
    if (gun) {
      selectedId = gun.id;
      dragging = gun;
    } else {
      placeGun(p);
    }
    draw();
    renderInspector();
  });
  canvas.addEventListener('mousemove', (ev) => {
    if (!dragging) return;
    const w = canvasToWorld(eventPos(ev), view);
    dragging.position = { x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 };
    draw();
    renderInspector();
  });
  const onMouseUp = (): void => {
    if (dragging) {
      void saveLayout(layout);
      dragging = null;
    }
  };
  window.addEventListener('mouseup', onMouseUp);
  const onResizeGuns = (): void => draw();
  window.addEventListener('resize', onResizeGuns);
  onDispose(() => {
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('resize', onResizeGuns);
  });
  canvas.addEventListener('dblclick', (ev) => {
    const gun = hitGun(eventPos(ev).x, eventPos(ev).y);
    if (!gun) return;
    layout.guns = layout.guns.filter((g) => g.id !== gun.id);
    if (selectedId === gun.id) selectedId = layout.guns[0]?.id ?? null;
    void saveLayout(layout);
    draw();
    renderInspector();
  });
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

  function placeGun(px: { x: number; y: number }): void {
    const w = canvasToWorld(px, view);
    const gun: SnowGun = {
      id: `gun-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
      specId: state.gunSpecs[0].id,
      position: { x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 },
      heading: -Math.PI / 2,
      elevationDeg: 28,
    };
    layout.guns.push(gun);
    selectedId = gun.id;
    void saveLayout(layout);
  }
  function rotateGun(gun: SnowGun, px: { x: number; y: number }): void {
    const w = canvasToWorld(px, view);
    gun.heading = Math.atan2(w.y - gun.position.y, w.x - gun.position.x);
    void saveLayout(layout);
  }

  // ---------- 右侧编辑区 ----------
  const side = h('div', { class: 'grid grid-2', style: 'margin-top:16px;align-items:start' });
  root.append(side);

  const specCard = h('div', { class: 'card' }, [h('p', { class: 'section-title' }, ['雪机类型档案'])]);
  side.append(specCard);
  const inspectorCard = h('div', { class: 'card' });
  side.append(inspectorCard);

  function renderSpecs(): void {
    specCard.replaceChildren(h('p', { class: 'section-title' }, ['雪机类型档案']));
    for (const spec of state.gunSpecs) {
      const box = h('div', { style: 'border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:10px;background:var(--bg-panel)' });
      box.append(
        h('div', { class: 'inline', style: 'justify-content:space-between;margin-bottom:8px' }, [
          h('input', {
            value: spec.name,
            onchange: (e: Event) => { spec.name = (e.target as HTMLInputElement).value; void saveGunSpecs(state.gunSpecs); },
          }),
          h('span', { class: 'tag' }, [spec.kind]),
        ]),
      );
      const grid = h('div', { class: 'grid grid-2' });
      grid.append(
        numberField('射程 m', spec.range, 10, 120, (v) => { spec.range = v; }),
        numberField('额定出雪 m³/h', spec.ratedOutput, 5, 120, (v) => { spec.ratedOutput = v; }),
        numberField('额定湿球 ℃', spec.ratedWetBulb, -20, 0, (v) => { spec.ratedWetBulb = v; }),
        numberField('临界湿球 ℃', spec.criticalWetBulb, -10, 2, (v) => { spec.criticalWetBulb = v; }),
      );
      box.append(grid);
      box.append(h('div', { class: 'muted', style: 'font-size:11px;margin-top:6px' }, [
        `湿球 ≤ ${spec.ratedWetBulb}℃ 满功率；${spec.ratedWetBulb}～${spec.criticalWetBulb}℃ 线性衰减；≥ ${spec.criticalWetBulb}℃ 停产`,
      ]));
      specCard.append(box);
    }
    specCard.append(h('button', {
      class: 'ghost',
      onclick: () => {
        const spec: SnowGunSpec = {
          id: `spec-${Date.now().toString(36)}`,
          name: '自定义雪机',
          kind: '风扇式',
          range: 50,
          ratedOutput: 35,
          ratedWetBulb: -8,
          criticalWetBulb: -2,
          waterPressure: 10,
        };
        state.gunSpecs.push(spec);
        void saveGunSpecs(state.gunSpecs).then(renderSpecs);
      },
    }, ['＋ 新增类型档案']));

    function numberField(label: string, value: number, min: number, max: number, apply: (v: number) => void): HTMLElement {
      return h('label', { class: 'field' }, [
        h('span', {}, [`${label}：${fmt(value, 1)}`]),
        h('input', {
          type: 'number', min: String(min), max: String(max), value: String(value),
          onchange: (e: Event) => {
            const v = Number((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) { apply(v); void saveGunSpecs(state.gunSpecs); draw(); renderInspector(); }
          },
        }),
      ]);
    }
  }

  function renderInspector(): void {
    inspectorCard.replaceChildren(h('p', { class: 'section-title' }, ['雪机实例参数']));
    const gun = layout.guns.find((g) => g.id === selectedId);
    if (!gun) {
      inspectorCard.append(h('div', { class: 'empty' }, ['在地图上放置或选择一台雪机']));
      return;
    }
    const spec = state.gunSpecs.find((s) => s.id === gun.specId);
    inspectorCard.append(
      h('label', { class: 'field' }, [
        h('span', {}, ['类型档案']),
        h('select', {
          onchange: (e: Event) => { gun.specId = (e.target as HTMLSelectElement).value; void saveLayout(layout); draw(); renderInspector(); },
        }, state.gunSpecs.map((s) => {
          const opt = h('option', { value: s.id }, [s.name]);
          if (s.id === gun.specId) opt.selected = true;
          return opt;
        })),
      ]),
      h('div', { class: 'grid grid-2' }, [
        h('label', { class: 'field' }, [h('span', {}, ['位置 X (m)']), h('input', {
          type: 'number', value: String(gun.position.x),
          onchange: (e: Event) => { gun.position.x = Number((e.target as HTMLInputElement).value); void saveLayout(layout); draw(); },
        })]),
        h('label', { class: 'field' }, [h('span', {}, ['位置 Y (m)']), h('input', {
          type: 'number', value: String(gun.position.y),
          onchange: (e: Event) => { gun.position.y = Number((e.target as HTMLInputElement).value); void saveLayout(layout); draw(); },
        })]),
      ]),
      h('label', { class: 'field' }, [
        h('span', {}, [`朝向：${fmt(radToDeg(gun.heading), 0)}°`]),
        h('input', {
          type: 'range', min: '-180', max: '180', value: String(Math.round(radToDeg(gun.heading))),
          oninput: (e: Event) => {
            gun.heading = degToRad(Number((e.target as HTMLInputElement).value));
            void saveLayout(layout); draw();
          },
        }),
      ]),
      h('label', { class: 'field' }, [
        h('span', {}, [`俯仰角：${gun.elevationDeg}°`]),
        h('input', {
          type: 'range', min: '10', max: '55', value: String(gun.elevationDeg),
          oninput: (e: Event) => {
            gun.elevationDeg = Number((e.target as HTMLInputElement).value);
            void saveLayout(layout);
          },
        }),
      ]),
      h('div', { class: 'muted', style: 'font-size:12px' }, [
        `当前射程 ${spec?.range ?? '—'} m　·　额定出雪 ${spec?.ratedOutput ?? '—'} m³/h`,
      ]),
      h('button', {
        class: 'danger', style: 'margin-top:10px',
        onclick: () => {
          layout.guns = layout.guns.filter((g) => g.id !== gun.id);
          selectedId = layout.guns[0]?.id ?? null;
          void saveLayout(layout); draw(); renderInspector();
        },
      }, ['删除该雪机']),
    );
  }

  renderSpecs();
  renderInspector();
}
