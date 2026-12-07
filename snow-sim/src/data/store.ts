// 应用状态中心:当前雪道/炮/气象/雪场,变更时通知页面
import type { SkiRun, SnowGun, WeatherPlan, SnowField, GunTemplate } from '../types';
import { BUILTIN_GUN_TEMPLATES, SIM } from '../sim/config';
import { createTestRuns } from '../sim/terrain';
import { emptySnowField } from '../sim/deposition';
import { generateWeatherPlan } from '../sim/weather';
import { storage } from './storage';

type Listener = () => void;

class AppStore {
  runs: SkiRun[] = [];
  guns: SnowGun[] = [];
  templates: GunTemplate[] = [...BUILTIN_GUN_TEMPLATES];
  weatherPlans: WeatherPlan[] = [];
  currentRunId: string | null = null;
  currentWeatherId: string | null = null;
  targetDepth: number = SIM.defaultTargetDepth;
  /** 每个雪道一份 CPU 雪场缓存 */
  fields = new Map<string, SnowField>();
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => boolean {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  get currentRun(): SkiRun | undefined {
    return this.runs.find((r) => r.id === this.currentRunId);
  }

  get currentWeather(): WeatherPlan | undefined {
    return this.weatherPlans.find((w) => w.id === this.currentWeatherId);
  }

  field(runId?: string): SnowField | undefined {
    return this.fields.get(runId ?? this.currentRunId ?? '');
  }

  ensureField(run: SkiRun): SnowField {
    let f = this.fields.get(run.id);
    if (!f) {
      f = emptySnowField(run.id, run.cols, run.rows, run.cellSize);
      this.fields.set(run.id, f);
    }
    return f;
  }

  resetField(runId: string): void {
    const run = this.runs.find((r) => r.id === runId);
    if (run) this.fields.set(runId, emptySnowField(runId, run.cols, run.rows));
    this.emit();
  }

  template(id: string): GunTemplate {
    return this.templates.find((t) => t.id === id) ?? this.templates[0];
  }

  /** 首次加载:种子数据(5 条测试雪道 + 默认气象 + 每道示例炮) */
  async init(): Promise<void> {
    const stored = await storage.listRuns();
    if (stored.length) {
      this.runs = stored;
    } else {
      this.runs = createTestRuns();
      for (const r of this.runs) await storage.putRun(r);
    }
    this.guns = await storage.listGuns();
    if (!this.guns.length) this.seedGuns();
    this.weatherPlans = await storage.listWeather();
    if (!this.weatherPlans.length) {
      const wp = generateWeatherPlan('典型夜间窗口(18:00-次日10:00)');
      await storage.putWeather(wp);
      this.weatherPlans = [wp];
    }
    this.currentRunId = this.runs[0]?.id ?? null;
    this.currentWeatherId = this.weatherPlans[0]?.id ?? null;
    this.emit();
  }

  /** 沿雪道两侧交错布设 9 台炮(贴近真实雪场供水点间距) */
  seedGuns(): void {
    const made: SnowGun[] = [];
    for (const run of this.runs) {
      const spots: [number, number, number, string][] = [
        [run.cols * 0.18, run.rows * 0.10, 180, 'tpl-fan-400'],
        [run.cols * 0.82, run.rows * 0.12, 180, 'tpl-fan-400'],
        [run.cols * 0.30, run.rows * 0.30, 180, 'tpl-fan-200'],
        [run.cols * 0.70, run.rows * 0.32, 180, 'tpl-fan-200'],
        [run.cols * 0.16, run.rows * 0.50, 180, 'tpl-fan-400'],
        [run.cols * 0.84, run.rows * 0.52, 180, 'tpl-fan-400'],
        [run.cols * 0.32, run.rows * 0.70, 180, 'tpl-fan-200'],
        [run.cols * 0.68, run.rows * 0.72, 180, 'tpl-fan-200'],
        [run.cols * 0.50, run.rows * 0.88, 0, 'tpl-stick-lance'],
      ];
      spots.forEach(([gx, gz, heading, tpl], i) => {
        made.push({
          id: `${run.id}-gun${i}`,
          runId: run.id,
          templateId: tpl,
          gx,
          gz,
          headingDeg: heading,
          throttle: 1,
          enabled: true,
        });
      });
    }
    this.guns = made;
    void storage.putGuns(made);
  }

  async saveGun(g: SnowGun): Promise<void> {
    const i = this.guns.findIndex((x) => x.id === g.id);
    if (i >= 0) this.guns[i] = g;
    else this.guns.push(g);
    await storage.putGun(g);
    this.emit();
  }

  async deleteGun(id: string): Promise<void> {
    this.guns = this.guns.filter((g) => g.id !== id);
    await storage.deleteGun(id);
    this.emit();
  }

  addGun(runId: string): SnowGun {
    const run = this.runs.find((r) => r.id === runId);
    const g: SnowGun = {
      id: `gun-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
      runId,
      templateId: 'tpl-fan-400',
      gx: run ? run.cols / 2 : 80,
      gz: run ? run.rows / 2 : 60,
      headingDeg: 180,
      throttle: 1,
      enabled: true,
    };
    void this.saveGun(g);
    return g;
  }
}

export const store = new AppStore();
