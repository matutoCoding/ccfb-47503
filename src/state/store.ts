/**
 * 全局应用状态：极简响应式 store（订阅-发布），页面挂载时订阅、卸载时取消。
 */
import type {
  SimulationRun, Slope, SnowGun, SnowGunSpec, WeatherSample, WorkPlan,
} from '../domain/types.ts';
import { generateTestSlopes } from '../domain/testSlopes.ts';
import { DEFAULT_GUN_SPECS } from '../domain/gunSpecs.ts';
import { DEFAULT_WEATHER_CONFIG, generateWeather } from '../domain/weather.ts';
import { DEFAULT_SIM_OPTIONS } from '../domain/simulation.ts';
import { idb, STORES } from './db.ts';

export interface GunLayout {
  slopeId: string;
  guns: SnowGun[];
}

export interface AppState {
  slopes: Slope[];
  selectedSlopeId: string;
  gunSpecs: SnowGunSpec[];
  layouts: Record<string, GunLayout>;
  weather: WeatherSample[];
  weatherConfig: typeof DEFAULT_WEATHER_CONFIG;
  simHours: number;
  targetDepthCm: number;
  latestSim: SimulationRun | null;
  plans: WorkPlan[];
  gpuAvailable: boolean;
}

type Listener = (s: AppState) => void;

const slopes = generateTestSlopes();

const state: AppState = {
  slopes,
  selectedSlopeId: slopes[0].id,
  gunSpecs: DEFAULT_GUN_SPECS.map((s) => ({ ...s })),
  layouts: {},
  weather: generateWeather(DEFAULT_WEATHER_CONFIG),
  weatherConfig: { ...DEFAULT_WEATHER_CONFIG },
  simHours: DEFAULT_SIM_OPTIONS.hours,
  targetDepthCm: DEFAULT_SIM_OPTIONS.targetDepthCm,
  latestSim: null,
  plans: [],
  gpuAvailable: false,
};

const listeners = new Set<Listener>();

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function getState(): AppState {
  return state;
}

export function update(patch: Partial<AppState>): void {
  Object.assign(state, patch);
  for (const fn of listeners) fn(state);
}

export function selectedSlope(): Slope {
  return state.slopes.find((s) => s.id === state.selectedSlopeId) ?? state.slopes[0];
}

export function currentLayout(): GunLayout {
  const id = state.selectedSlopeId;
  if (!state.layouts[id]) {
    state.layouts[id] = { slopeId: id, guns: [] };
  }
  return state.layouts[id];
}

// ---------- 持久化动作 ----------

export async function loadPersisted(): Promise<void> {
  try {
    const [specs, layouts, sims, plans] = await Promise.all([
      idb.getAll<SnowGunSpec>(STORES.gunSpecs),
      idb.getAll<GunLayout>(STORES.gunLayouts),
      idb.getAll<SimulationRun>(STORES.simulations),
      idb.getAll<WorkPlan>(STORES.plans),
    ]);
    if (specs.length) state.gunSpecs = specs;
    for (const lay of layouts) state.layouts[lay.slopeId] = lay;
    if (sims.length) {
      sims.sort((a, b) => b.startedAt - a.startedAt);
      state.latestSim = sims[0];
    }
    state.plans = plans.sort((a, b) => b.createdAt - a.createdAt);
    update({});
  } catch (err) {
    console.warn('IndexedDB 读取失败，使用内存默认值', err);
  }
}

export async function saveGunSpecs(specs: SnowGunSpec[]): Promise<void> {
  update({ gunSpecs: specs });
  await Promise.all(specs.map((s) => idb.put(STORES.gunSpecs, s.id, s)));
}

export async function saveLayout(layout: GunLayout): Promise<void> {
  state.layouts[layout.slopeId] = layout;
  update({ layouts: { ...state.layouts } });
  await idb.put(STORES.gunLayouts, layout.slopeId, layout);
}

export async function saveSimulation(sim: SimulationRun): Promise<void> {
  update({ latestSim: sim });
  await idb.put(STORES.simulations, sim.id, sim);
}

export async function deleteSimulation(id: string): Promise<void> {
  await idb.delete(STORES.simulations, id);
  if (state.latestSim?.id === id) update({ latestSim: null });
}

export async function savePlan(plan: WorkPlan): Promise<void> {
  const plans = [plan, ...state.plans.filter((p) => p.id !== plan.id)];
  update({ plans });
  await idb.put(STORES.plans, plan.id, plan);
}

export async function deletePlan(id: string): Promise<void> {
  await idb.delete(STORES.plans, id);
  update({ plans: state.plans.filter((p) => p.id !== id) });
}

export function regenerateWeather(seed: number): void {
  const cfg = { ...state.weatherConfig, seed };
  state.weatherConfig = cfg;
  state.weather = generateWeather(cfg);
  update({ weather: [...state.weather], weatherConfig: { ...cfg } });
}
