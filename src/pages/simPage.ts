/** 页面 4：造雪仿真 —— WebGPU 10 万雪粒飘落可视化 + 逐小时积雪高度场累积 */
import { gunAimVector, runSimulation } from '../domain/simulation.ts';
import type { SimulationRun } from '../domain/types.ts';
import { wetBulb, degToRad } from '../domain/physics.ts';
import { currentLayout, getState, saveSimulation, update } from '../state/store.ts';
import { clear, fmt, h, hourLabel } from '../ui/dom.ts';
import { drawLineChart } from '../ui/charts.ts';
import { drawSlopeMap, fitView } from '../ui/mapRenderer.ts';
import { ParticleEngine, type EmitterConfig, type EngineStats } from '../gpu/ParticleEngine.ts';
import { onDispose } from '../ui/lifecycle.ts';

let engine: ParticleEngine | null = null;

export function renderSimPage(root: HTMLElement): void {
  engine?.stop();
  engine = null;
  let disposed = false;
  clear(root);
  const state = getState();
  const slope = state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];
  const layout = currentLayout();

  root.append(
    h('div', { class: 'page-head' }, [
      h('h1', {}, ['造雪仿真']),
      h('p', {}, ['雪粒从炮口喷出后在重力、风曳力与空气阻力作用下飘落（WebGPU compute 积分，10 万粒子）；逐小时出雪量按湿球效率折算并沉积到积雪高度场。']),
    ]),
  );

  if (!layout.guns.length) {
    root.append(h('div', { class: 'card empty' }, [
      '当前雪道尚未布设雪机，请先到 ',
      h('a', { href: '#/guns', style: 'color:var(--accent)' }, ['造雪机页面']),
      ' 放置雪机。',
    ]));
    return;
  }

  // 控制条
  const hoursInput = h('input', { type: 'number', min: '1', max: String(state.weather.length), value: String(state.simHours) }) as HTMLInputElement;
  const targetInput = h('input', { type: 'number', min: '5', max: '120', value: String(state.targetDepthCm) }) as HTMLInputElement;
  const runBtn = h('button', { class: 'primary' }, ['▶ 运行逐小时仿真']) as HTMLButtonElement;
  root.append(h('div', { class: 'card', style: 'margin-bottom:16px' }, [
    h('div', { class: 'grid grid-4' }, [
      h('label', { class: 'field' }, [h('span', {}, ['仿真小时数']), hoursInput]),
      h('label', { class: 'field' }, [h('span', {}, ['目标厚度 cm']), targetInput]),
      h('div', { class: 'field' }, [h('span', {}, ['雪机数量']), h('input', { value: String(layout.guns.length), disabled: true })]),
      h('div', { class: 'field' }, [h('span', {}, ['气象样本']), h('input', { value: `${state.weather.length} 小时`, disabled: true })]),
    ]),
    h('div', { class: 'btn-row' }, [runBtn]),
  ]));

  // 双画布：地图层在下（z 1，带容器底色）、粒子层透明叠加在上（z 2）
  const mapCanvas = h('canvas', { style: 'height:440px;position:absolute;inset:0;z-index:1;background:#0a1120' }) as HTMLCanvasElement;
  const particleCanvas = h('canvas', { style: 'height:440px;position:absolute;inset:0;z-index:2;background:transparent' }) as HTMLCanvasElement;
  const stack = h('div', { class: 'card canvas-wrap', style: 'position:relative;padding:0;border-radius:12px;overflow:hidden;height:440px' }, [
    mapCanvas, particleCanvas,
    h('div', { class: 'hud', id: 'hud', style: 'z-index:3' }, [h('div', { class: 'muted' }, ['初始化粒子引擎…'])]),
  ]);
  root.append(stack);

  // 时间轴
  const hourSlider = h('input', {
    type: 'range', min: '0', max: '0', value: '0', style: 'width:100%', disabled: true,
  }) as HTMLInputElement;
  const hourLabelEl = h('span', { class: 'mono' }, ['未运行']);
  root.append(h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('div', { class: 'inline', style: 'justify-content:space-between' }, [
      h('p', { class: 'section-title', style: 'margin:0' }, ['积雪高度场（逐小时累积）']),
      hourLabelEl,
    ]),
    hourSlider,
  ]));

  // 曲线区
  const chartCard = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('p', { class: 'section-title' }, ['逐小时出雪量与湿球效率']),
    h('div', { class: 'chart-wrap' }, [h('canvas', { id: 'sim-chart', style: 'height:240px' })]),
  ]);
  root.append(chartCard);

  let view = fitView(slope, 800, 440);
  let sim: SimulationRun | null = state.latestSim && state.latestSim.slopeId === slope.id ? state.latestSim : null;
  let shownHour = 0;

  function sizeCanvases(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = mapCanvas.getBoundingClientRect();
    for (const c of [mapCanvas, particleCanvas]) {
      c.width = Math.floor(rect.width * dpr);
      c.height = Math.floor(440 * dpr);
    }
    const mctx = mapCanvas.getContext('2d')!;
    mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view = fitView(slope, rect.width, 440);
  }

  function drawMap(frame: number): void {
    const ctx = mapCanvas.getContext('2d')!;
    const depth = sim && frame >= 0 ? sim.frames[Math.min(frame, sim.frames.length - 1)].snowDepthCm : null;
    drawSlopeMap(ctx, slope, view, {
      showContours: true,
      guns: layout.guns,
      specs: state.gunSpecs,
      snowDepthCm: depth,
      targetDepthCm: state.targetDepthCm,
    });
  }

  // ---------- 粒子引擎 ----------
  const eng = new ParticleEngine(particleCanvas, (stats: EngineStats) => updateHud(stats));
  engine = eng;
  void eng.init().then((backend) => {
    // 用户在引擎初始化期间切走了页面：放弃后续 DOM 操作并释放已分配资源
    if (disposed) {
      eng.dispose();
      return;
    }
    sizeCanvases();
    eng.resize();
    const emitters = buildEmitters();
    eng.setEmitters(emitters);
    eng.setGround(slope.bounds.minY);
    eng.setCamera({ scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY });
    eng.start();
    const hud = document.getElementById('hud');
    if (hud) {
      const firstWeather = state.weather[0];
      const tw = wetBulb(firstWeather.tempC, firstWeather.humidityPct);
      hud.replaceChildren(
        h('div', {}, ['后端：', h('b', {}, [backend]), '　粒子：', h('b', {}, ['100,000'])]),
        h('div', { class: 'muted' }, [`当前湿球 ${fmt(tw, 1)}℃　风 ${fmt(firstWeather.windSpeed)} m/s`]),
        h('div', { id: 'fps-line' }, ['FPS：—']),
      );
    }
    drawMap(-1);
  });

  function updateHud(stats: EngineStats): void {
    const el = document.getElementById('fps-line');
    if (!el) return;
    const cls = stats.fps >= 45 ? 'fps-good' : 'fps-bad';
    el.innerHTML = `FPS：<span class="${cls}">${stats.fps}</span>　帧耗时 ${stats.frameMs} ms`;
  }

  function buildEmitters(): EmitterConfig[] {
    const totalRated = layout.guns.reduce((sum, g) => {
      const spec = state.gunSpecs.find((s) => s.id === g.specId);
      return sum + (spec?.ratedOutput ?? 0);
    }, 0) || 1;
    return layout.guns.map((g) => {
      const spec = state.gunSpecs.find((s) => s.id === g.specId)!;
      const aim = gunAimVector(g);
      const baseSpeed = spec.range / 3.2;
      return {
        x: g.position.x,
        y: g.position.y,
        dirX: aim.x,
        dirY: aim.y,
        // 锥形半角（弧度）：真实雪炮扇形喷流，±约 17°
        spread: 0.6,
        // 炮口初速 m/s：射程越远初速越高
        speed: baseSpeed,
        // 俯仰角的向上分量：先抛高再在重力作用下下落，形成可见抛物线
        upVel: baseSpeed * Math.tan(degToRad(g.elevationDeg)),
        muzzleHeight: 3.2,
        weight: spec.ratedOutput / totalRated,
      };
    });
  }

  // 风随当前展示小时联动
  function syncWind(hour: number): void {
    const w = state.weather[Math.min(hour, state.weather.length - 1)] ?? state.weather[0];
    if (!w) return;
    eng.setWind(Math.cos(w.windDir) * w.windSpeed, Math.sin(w.windDir) * w.windSpeed);
  }
  syncWind(0);

  // ---------- 运行仿真 ----------
  runBtn.onclick = () => {
    runBtn.disabled = true;
    runBtn.textContent = '仿真计算中…';
    setTimeout(() => {
      const hours = Math.min(Number(hoursInput.value) || 12, state.weather.length);
      const target = Number(targetInput.value) || 10;
      update({ simHours: hours, targetDepthCm: target });
      sim = runSimulation(slope, layout.guns, state.gunSpecs, state.weather, { hours, targetDepthCm: target });
      void saveSimulation(sim);
      shownHour = hours - 1;
      hourSlider.max = String(hours - 1);
      hourSlider.value = String(shownHour);
      hourSlider.disabled = false;
      drawMap(shownHour);
      updateHourLabel();
      drawChart();
      runBtn.disabled = false;
      runBtn.textContent = '▶ 重新运行仿真';
    }, 30);
  };

  hourSlider.oninput = () => {
    shownHour = Number(hourSlider.value);
    syncWind(shownHour);
    drawMap(shownHour);
    updateHourLabel();
  };

  function updateHourLabel(): void {
    if (!sim) return;
    const f = sim.frames[shownHour];
    hourLabelEl.textContent = `${hourLabel(f.hour, state.weatherConfig.startHourOfDay)}　湿球 ${fmt(f.wetBulbC, 1)}℃　效率 ${fmt(f.efficiency * 100, 0)}%　出雪 ${fmt(f.outputM3, 1)} m³`;
  }

  function drawChart(): void {
    if (!sim) return;
    requestAnimationFrame(() => {
      const c = document.getElementById('sim-chart');
      if (!c) return;
      drawLineChart(c as HTMLCanvasElement, [
        { label: '小时出雪量 m³', color: '#4da3ff', values: sim!.frames.map((f) => f.outputM3) },
        { label: '湿球效率 %', color: '#ffb454', values: sim!.frames.map((f) => f.efficiency * 100) },
        { label: '湿球温度 ℃', color: '#ff8fa3', values: sim!.frames.map((f) => f.wetBulbC), dashed: true },
      ], {
        xLabels: sim!.frames.map((f) => hourLabel(f.hour, state.weatherConfig.startHourOfDay)),
      });
    });
  }

  // 已有仿真结果则直接展示
  if (sim) {
    shownHour = sim.frames.length - 1;
    hourSlider.max = String(shownHour);
    hourSlider.value = String(shownHour);
    hourSlider.disabled = false;
    requestAnimationFrame(() => { drawMap(shownHour); updateHourLabel(); drawChart(); });
  } else {
    requestAnimationFrame(() => drawMap(-1));
  }

  window.addEventListener('resize', onResize);
  function onResize(): void {
    sizeCanvases();
    eng.resize();
    eng.setCamera({ scale: view.scale, offsetX: view.offsetX, offsetY: view.offsetY });
    drawMap(sim ? shownHour : -1);
  }

  onDispose(() => {
    disposed = true;
    window.removeEventListener('resize', onResize);
    eng.dispose();
    if (engine === eng) engine = null;
  });
}
