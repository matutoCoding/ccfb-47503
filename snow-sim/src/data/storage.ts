// IndexedDB 封装:雪道 / 造雪机 / 气象方案 / 作业计划
import type {
  SkiRun,
  StoredRun,
  SnowGun,
  WeatherPlan,
  WorkPlan,
} from '../types';

const DB_NAME = 'snow-sim-db';
const DB_VERSION = 1;
const STORES = ['runs', 'guns', 'weather', 'plans'] as const;
type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

function toStored(run: SkiRun): StoredRun {
  return { ...run, ground: Array.from(run.ground), slope: Array.from(run.slope) };
}

function fromStored(s: StoredRun): SkiRun {
  return { ...s, ground: Float32Array.from(s.ground), slope: Float32Array.from(s.slope) };
}

export const storage = {
  // ---- 雪道 ----
  async putRun(run: SkiRun): Promise<void> {
    await tx('runs', 'readwrite', (s) => s.put(toStored(run)));
  },
  async getRun(id: string): Promise<SkiRun | undefined> {
    const s = await tx<StoredRun | undefined>('runs', 'readonly', (st) => st.get(id));
    return s ? fromStored(s) : undefined;
  },
  async listRuns(): Promise<SkiRun[]> {
    const all = await tx<StoredRun[]>('runs', 'readonly', (s) => s.getAll());
    return all.map(fromStored);
  },
  async deleteRun(id: string): Promise<void> {
    await tx('runs', 'readwrite', (s) => s.delete(id));
  },

  // ---- 造雪机 ----
  async putGun(g: SnowGun): Promise<void> {
    await tx('guns', 'readwrite', (s) => s.put(g));
  },
  async putGuns(gs: SnowGun[]): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction('guns', 'readwrite');
      const store = t.objectStore('guns');
      for (const g of gs) store.put(g);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  },
  async listGuns(runId?: string): Promise<SnowGun[]> {
    const all = await tx<SnowGun[]>('guns', 'readonly', (s) => s.getAll());
    return runId ? all.filter((g) => g.runId === runId) : all;
  },
  async deleteGun(id: string): Promise<void> {
    await tx('guns', 'readwrite', (s) => s.delete(id));
  },

  // ---- 气象方案 ----
  async putWeather(w: WeatherPlan): Promise<void> {
    await tx('weather', 'readwrite', (s) => s.put(w));
  },
  async listWeather(): Promise<WeatherPlan[]> {
    return tx<WeatherPlan[]>('weather', 'readonly', (s) => s.getAll());
  },
  async deleteWeather(id: string): Promise<void> {
    await tx('weather', 'readwrite', (s) => s.delete(id));
  },

  // ---- 作业计划 ----
  async putPlan(p: WorkPlan): Promise<void> {
    await tx('plans', 'readwrite', (s) => s.put(p));
  },
  async listPlans(): Promise<WorkPlan[]> {
    return tx<WorkPlan[]>('plans', 'readonly', (s) => s.getAll());
  },
  async deletePlan(id: string): Promise<void> {
    await tx('plans', 'readwrite', (s) => s.delete(id));
  },
};
