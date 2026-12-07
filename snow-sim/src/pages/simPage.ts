// 造雪仿真页:WebGPU 3D 雪粒 + 逐小时积雪累积 + FPS 监控
import { SIM } from '../sim/config';
import { snowEfficiency, wetBulb, windLoss } from '../sim/physics';
import { stepHour } from '../sim/simRunner';
import type { GunRuntime } from '../sim/deposition';
import { generateWeatherPlan, hourClockLabel } from '../sim/weather';
import { SnowGpuEngine, type GunFrameState } from '../webgpu/engine';
import { sampleField } from '../sim/terrain';
import { store } from '../data/store';
import { h, fmt, toast } from '../ui/dom';
import { buildRuntimes, gunOrigin, muzzleSpeed } from '../ui/gunRuntimeView';

interface SimSession {
  engine: SnowGpuEngine;
  runtimes: GunRuntime[];
  field: ReturnType<typeof store.ensureField>;
  hour: number;
  auto: boolean;
  speed: number; // 模拟秒/真实秒
  accum: number;
  lastFrame: number;
  raf: number;
  disposed: boolean;
}

export async function renderSimPage(mount: HTMLElement): Promise<void> {
  const run = store.currentRun!;

  if (!SnowGpuEngine.isSupported()) {
    mount.append(h('div', { class: 'error-box' },
      h('h3', { text: '当前浏览器不支持 WebGPU' }),
      h('p', { text: '请使用 Chrome/Edge 113+ 或支持 WebGPU 的浏览器,并在 chrome://gpu 确认硬件加速已开启。' }),
    ));
    return;
  }

  const field = store.ensureField(run);
  let weather = store.currentWeather ?? store.weatherPlans[0] ?? generateWeatherPlan('默认');
  let session: SimSession | null = null;
  let renderMode: 0 | 1 = 0;

  const stage = h('div', { class: 'gpu-stage' },
    h('canvas', { class: 'gpu-canvas' }) as HTMLCanvasElement,
    h('div', { class: 'gpu-overlay' },
      h('span', { class: 'chip' }, 'FPS: ', h('b', { id: 'fps-val', text: '--' })),
      h('span', { class: 'chip' }, '粒子数: ', h('b', { text: SIM.particleCount.toLocaleString() })),
      h('span', { class: 'chip' }, '时刻: ', h('b', { id: 'hour-label', text: '-' })),
      h('span', { class: 'chip' }, '湿球: ', h('b', { id: 'wb-label', text: '-' })),
    ),
  );
  const canvas = stage.querySelector('canvas') as HTMLCanvasElement;

  const side = h('div', { class: 'gpu-side' });

  mount.append(h('div', { class: 'gpu-layout' }, stage, side));

  // ---------- 引擎初始化 ----------
  let engine: SnowGpuEngine;
  try {
    // 目标点取地形几何中心的实际高程
    const centerGx = run.cols / 2;
    const centerGz = run.rows / 2;
    const centerY = sampleField(run.ground, run.cols, run.rows, centerGx, centerGz);
    engine = new SnowGpuEngine(canvas, [
      (run.cols * run.cellSize) / 2,
      centerY,
      (run.rows * run.cellSize) / 2,
    ]);
    await engine.init(run.ground, run.cols, run.rows, run.cellSize);
    engine.resetSnowField(field.depth);
    engine.setRenderMode(0, store.targetDepth);
    engine.onFps = (fps) => {
      const el = document.getElementById('fps-val');
      if (el) el.textContent = fps.toFixed(0);
    };
    engine.start();
  } catch (err) {
    mount.innerHTML = '';
    mount.append(h('div', { class: 'error-box', text: `WebGPU 初始化失败:${(err as Error).message}` }));
    return;
  }

  const runtimes = buildRuntimes(run, store.guns, store.templates);
  session = {
    engine,
    runtimes,
    field,
    hour: field.simHours,
    auto: false,
    speed: 900, // 真实 1 秒 = 模拟 15 分钟(4 秒推进 1 小时)
    accum: 0,
    lastFrame: performance.now(),
    raf: 0,
    disposed: false,
  };

  // ---------- 每帧:更新炮 GPU 状态 + 风 + 自动推进小时 ----------
  const tick = () => {
    if (!session || session.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - session.lastFrame) / 1000);
    session.lastFrame = now;

    const sample = weather.samples[Math.min(session.hour, weather.hours - 1)];
    const wb = wetBulb(sample.tempC, sample.rh);
    const wRad = (sample.windDirDeg * Math.PI) / 180;
    engine.setWind(
      Math.sin(wRad) * sample.windSpeed,
      0,
      Math.cos(wRad) * sample.windSpeed,
      0.7,
    );

    // 自动推进
    if (session.auto && session.hour < weather.hours) {
      session.accum += dt * session.speed;
      if (session.accum >= SIM.secondsPerHour) {
        session.accum -= SIM.secondsPerHour;
        advanceHour();
      }
    }

    pushGunStates(wb, sample.windSpeed);
    updateOverlay(wb);
    session.raf = requestAnimationFrame(tick);
  };

  function pushGunStates(wb: number, windSpeed: number): void {
    const states: GunFrameState[] = session!.runtimes.map((rt) => {
      const eff = rt.gun.enabled ? snowEfficiency(wb) * (1 - windLoss(windSpeed)) * rt.gun.throttle : 0;
      const origin = gunOrigin(rt, run);
      const speed = muzzleSpeed(rt.template.range, rt.template.elevation);
      const totalRate = session!.runtimes.reduce(
        (sum, r) => sum + (r.gun.enabled ? r.template.maxOutput * r.gun.throttle * snowEfficiency(wb) : 0),
        0,
      );
      const myRate = rt.gun.enabled ? rt.template.maxOutput * rt.gun.throttle * snowEfficiency(wb) : 0;
      const weight = totalRate > 0 ? myRate / totalRate : 0;
      // 每粒子落地厚度:该炮小时体积按预计落地粒子数均摊
      const landPerHour = SIM.particleCount * weight * (SIM.secondsPerHour / SIM.particleMaxLife);
      const deposit = landPerHour > 0 ? (rt.template.maxOutput * rt.gun.throttle * eff) / landPerHour : 0;
      return {
        origin,
        headingRad: (rt.gun.headingDeg * Math.PI) / 180,
        elevationRad: (rt.template.elevation * Math.PI) / 180,
        speed,
        spreadRad: (rt.template.spread * Math.PI) / 180,
        emitWeight: eff > 0.001 ? weight : 0,
        depositPerParticle: deposit,
        rangeCells: rt.template.range / run.cellSize,
      };
    });
    engine.setGuns(states);
  }

  function updateOverlay(wb: number) {
    const hl = document.getElementById('hour-label');
    const wl = document.getElementById('wb-label');
    if (hl) {
      const h = Math.min(session!.hour, weather.hours - 1);
      hl.textContent = `${hourClockLabel(weather, h)}(${session!.hour}/${weather.hours}h)`;
    }
    if (wl) {
      wl.textContent = `${fmt(wb, 1)}℃ · 效率 ${(snowEfficiency(wb) * 100).toFixed(0)}%`;
    }
  }

  /** 推进一个仿真小时:CPU 权威沉积 + GPU 增量同步 */
  function advanceHour(): void {
    if (!session) return;
    if (session.hour >= weather.hours) {
      session.auto = false;
      renderControls();
      toast('气象窗口已推演完成');
      return;
    }
    const sample = weather.samples[session.hour];
    const prev = Float32Array.from(field.depth);
    const result = stepHour(field, session.runtimes, sample);
    engine.syncSnowDelta(prev, field.depth);
    session.hour = field.simHours;
    if (result.totalOutput <= 0) {
      const wb = wetBulb(sample.tempC, sample.rh);
      if (wb >= -2) toast(`${hourClockLabel(weather, sample.hour)} 湿球 ${fmt(wb, 1)}℃,高于 -2℃ 临界,全部停机`);
    }
    renderStats();
  }

  // ---------- 侧栏 ----------
  function renderControls(): void {
    side.innerHTML = '';
    const sample = weather.samples[Math.min(session!.hour, weather.hours - 1)];
    const wb = wetBulb(sample.tempC, sample.rh);
    const eff = snowEfficiency(wb);
    side.append(
      h('div', { class: 'card' },
        h('h3', { text: '推演控制' }),
        h('div', { class: 'btn-row' },
          h('button', {
            class: session!.auto ? '' : 'primary',
            text: session!.auto ? '⏸ 暂停' : '▶ 自动推演',
            onclick: () => {
              if (session!.hour >= weather.hours) return toast('窗口已结束,请重置');
              session!.auto = !session!.auto;
              session!.accum = 0;
              renderControls();
            },
          }),
          h('button', { text: '⏭ 推进 1 小时', onclick: () => { session!.auto = false; advanceHour(); renderControls(); } }),
          h('button', { class: 'danger', text: '↺ 重置积雪', onclick: () => {
            if (!confirm('清空当前雪道的全部积雪并归零仿真时钟?')) return;
            store.resetField(run.id);
            const f = store.field(run.id)!;
            Object.assign(field, f);
            engine.resetSnowField(f.depth);
            session!.hour = 0;
            session!.auto = false;
            session!.accum = 0;
            renderControls();
            renderStats();
          } }),
        ),
        h('div', { class: 'field-row', style: 'margin-top:12px' },
          h('label', { text: '推演速度' }),
          h('div', { class: 'pill-input' },
            h('input', {
              type: 'range', min: '120', max: '3600', step: '60', value: String(session!.speed),
              oninput: (e) => { session!.speed = Number((e.target as HTMLInputElement).value); },
            }),
            h('span', { class: 'range-val', text: `${(session!.speed / 60).toFixed(0)}分/秒` }),
          ),
        ),
        h('div', { class: 'field-row' },
          h('label', { text: '渲染模式' }),
          h('select', {
            onchange: (e) => {
              renderMode = Number((e.target as HTMLSelectElement).value) as 0 | 1;
              engine.setRenderMode(renderMode, store.targetDepth);
            },
          },
            h('option', { value: '0', text: '自然渲染(雪覆地表)', selected: renderMode === 0 }),
            h('option', { value: '1', text: '分析渲染(厚度分级)', selected: renderMode === 1 }),
          ),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', { text: '当前小时工况' }),
        h('div', { class: 'kv' },
          h('span', { class: 'k', text: '时刻' }), h('span', { class: 'mono', text: hourClockLabel(weather, sample.hour) }),
          h('span', { class: 'k', text: '干球温度' }), h('span', { class: 'mono', text: `${fmt(sample.tempC)}℃` }),
          h('span', { class: 'k', text: '相对湿度' }), h('span', { class: 'mono', text: `${(sample.rh * 100).toFixed(0)}%` }),
          h('span', { class: 'k', text: '湿球温度' }), h('span', { class: 'mono', style: 'color:#22d3ee;font-weight:700', text: `${fmt(wb)}℃` }),
          h('span', { class: 'k', text: '风' }), h('span', { class: 'mono', text: `${fmt(sample.windSpeed)} m/s @ ${sample.windDirDeg.toFixed(0)}°` }),
          h('span', { class: 'k', text: '出雪效率' }), h('span', { class: 'mono', style: `color:${eff > 0 ? '#7bb26a' : '#e5484d'};font-weight:700`, text: `${(eff * 100).toFixed(0)}%` }),
        ),
        wb >= -2 ? h('div', { class: 'warn-box', style: 'margin-top:10px', text: '湿球温度 ≥ -2℃,成雪条件不足,造雪机停机等待降温。' })
          : h('p', { class: 'muted small', style: 'margin-top:10px', text: wb > -10 ? '处于低效/优质造雪区间,出雪量随湿球下降继续爬升。' : '湿球 ≤ -10℃,设备满功率运行。' }),
      ),
      statsCard(),
      h('div', { class: 'card' },
        h('h3', { text: '操作提示' }),
        h('ul', { class: 'muted small', style: 'line-height:1.9;margin:0;padding-left:18px' },
          h('li', { text: '左键拖动旋转视角,滚轮缩放,右键平移' }),
          h('li', { text: '调整炮位请到「造雪机」页,回来即可看到覆盖变化' }),
          h('li', { text: '雪粒落地会实时在地表积出薄雪;整点由 CPU 物理模型做权威体积沉积' }),
          h('li', { text: '性能基线:10 万粒子 ≥ 45 FPS(左上角实测)' }),
        ),
      ),
    );
  }

  function statsCard() {
    const card = h('div', { class: 'card' }, h('h3', { text: '积雪进展' }));
    const host = h('div', {});
    card.append(host);
    renderStatsInto(host);
    return card;
  }

  function renderStats(): void {
    const host = side.querySelectorAll('.card')[2]?.querySelector('div');
    if (host) renderStatsInto(host as HTMLElement);
  }

  function renderStatsInto(host: HTMLElement): void {
    host.innerHTML = '';
    let sum = 0;
    let max = 0;
    let cover = 0;
    for (const d of field.depth) {
      sum += d;
      max = Math.max(max, d);
      if (d >= store.targetDepth) cover++;
    }
    const n = field.depth.length;
    const volume = sum * run.cellSize * run.cellSize;
    host.append(
      h('div', { class: 'grid grid-3' },
        miniStat('已推演', `${field.simHours} h`),
        miniStat('平均厚度', `${fmt((sum / n) * 100, 1)} cm`),
        miniStat('最大厚度', `${fmt(max * 100, 1)} cm`),
      ),
      h('div', { class: 'grid grid-3', style: 'margin-top:10px' },
        miniStat('达标覆盖率', `${((cover / n) * 100).toFixed(1)}%`),
        miniStat('积雪总量', `${fmt(volume, 0)} m³`),
        miniStat('目标厚度', `${fmt(store.targetDepth * 100, 0)} cm`),
      ),
    );
  }

  function miniStat(label: string, value: string) {
    return h('div', { class: 'stat' },
      h('div', { class: 'stat-label', text: label }),
      h('div', { class: 'stat-value', style: 'font-size:16px', text: value }),
    );
  }

  renderControls();
  tick();

  // 离开页面清理
  const cleanup = () => {
    if (!session || session.disposed) return;
    session.disposed = true;
    cancelAnimationFrame(session.raf);
    engine.dispose();
    observer.disconnect();
  };
  const observer = new MutationObserver(() => {
    if (!document.body.contains(mount)) cleanup();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', cleanup, { once: true });
}
