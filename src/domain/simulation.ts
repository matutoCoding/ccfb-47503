import type {
  CoverageAnalysis, PlanEntry, SimulationRun, Slope, SnowGun, SnowGunSpec, WeatherSample,
} from './types.ts';
import { clamp, degToRad, wetBulb } from './physics.ts';
import { getSlopeMask, cellToWorld } from './terrain.ts';

/**
 * 造雪沉积仿真（CPU 侧逐小时高度场累积，与 GPU 粒子可视化共用同一组参数）。
 *
 * 每台雪机每小时的实际出雪体积 V（m³）按湿球效率折算后，通过一个风偏置的
 * 二维高斯核沉积到积雪高度场：
 *   - 核中心沿炮口朝向 + 风向漂移，漂移距离与射程、风速相关
 *   - 核宽度由射程决定，沿朝向方向拉伸（扇形喷射形态）
 *   - 雪道多边形外的网格不接雪
 * 厚度换算：厚度(cm) = 体积(m³) / 单元面积(m²) × 100
 */

export interface SimOptions {
  hours: number;
  targetDepthCm: number;
}

export const DEFAULT_SIM_OPTIONS: SimOptions = { hours: 12, targetDepthCm: 10 };

interface GunRuntime {
  gun: SnowGun;
  spec: SnowGunSpec;
}

/** 计算单台雪机在给定气象下的小时出雪量（m³/h）与效率 */
export function gunHourlyOutput(_gun: SnowGun, spec: SnowGunSpec, w: WeatherSample): {
  outputM3: number;
  efficiency: number;
  wetBulbC: number;
} {
  const tw = wetBulb(w.tempC, w.humidityPct);
  let eff = 1;
  if (tw >= spec.criticalWetBulb) eff = 0;
  else if (tw > spec.ratedWetBulb) {
    eff = clamp((spec.criticalWetBulb - tw) / (spec.criticalWetBulb - spec.ratedWetBulb), 0, 1);
  }
  // 大风额外折减：超过 6 m/s 后雾滴被吹散，每 m/s 再降 3%，封顶 30%
  const windPenalty = clamp((w.windSpeed - 6) * 0.03, 0, 0.3);
  eff = clamp(eff * (1 - windPenalty), 0, 1);
  return { outputM3: spec.ratedOutput * eff, efficiency: eff, wetBulbC: tw };
}

/**
 * 沉积核在一个网格单元上的权重（未归一化）。
 * 采用次高斯（sub-Gaussian，指数 0.8 < 1）而非普通高斯（指数 2）：
 * 真实雪炮扇形抛洒在中心区较均匀、边缘快速截断，次高斯的"平顶陡坡"形态
 * 比普通高斯的尖峰更贴合，能避免雪在核中心过度堆积成小山。
 *   r = (lx/σx)² + (ly/σy)²，权重 = exp(-0.5·r^0.8)
 */
function kernelWeight(
  dx: number, dy: number, heading: number,
  sigmaX: number, sigmaY: number,
): number {
  // 旋转到炮口局部坐标（x = 喷射方向）
  const cos = Math.cos(-heading);
  const sin = Math.sin(-heading);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  const r2 = (lx * lx) / (sigmaX * sigmaX) + (ly * ly) / (sigmaY * sigmaY);
  return Math.exp(-0.5 * Math.pow(r2, 0.8));
}

/** 运行完整逐小时仿真 */
export function runSimulation(
  slope: Slope,
  guns: SnowGun[],
  specs: SnowGunSpec[],
  weather: WeatherSample[],
  opts: SimOptions,
): SimulationRun {
  const hours = clamp(Math.max(1, Math.floor(opts.hours)), 1, Math.max(1, weather.length));
  const n = slope.grid.cols * slope.grid.rows;
  const mask = getSlopeMask(slope);
  const cellArea = slope.cellSize * slope.cellSize;
  const runtime: GunRuntime[] = guns
    .map((gun) => ({ gun, spec: specs.find((s) => s.id === gun.specId)! }))
    .filter((rt) => !!rt.spec);

  // 预计算每台雪机的受影响网格与归一化权重（几何不随时间变）
  const gunKernels = runtime.map((rt) => buildKernel(rt, slope, mask));

  const snow = new Array<number>(n).fill(0); // 厚度 cm
  const frames: SimulationRun['frames'] = [];

  for (let h = 0; h < hours; h++) {
    const w = weather[h];
    let hourOutput = 0;
    let effSum = 0;
    let twSum = 0;

    runtime.forEach((rt, gi) => {
      const r = gunHourlyOutput(rt.gun, rt.spec, w);
      hourOutput += r.outputM3;
      effSum += r.efficiency;
      twSum += r.wetBulbC;
      if (r.outputM3 <= 0) return;

      const kernel = gunKernels[gi];
      if (kernel.terms.length === 0) {
        // 雪机可能布在雪道外或射程内无任何雪道单元，出雪无法沉积
        console.warn(`雪机 ${rt.gun.id} 的沉积核内没有雪道单元，该小时出雪量未沉积`);
        return;
      }
      // 风偏置作用在沉积核中心（沿风的去向漂移），强风时加大
      const windShift = clamp((w.windSpeed - 1) * 2.2, 0, 18);
      const shiftX = Math.cos(w.windDir) * windShift;
      const shiftY = Math.sin(w.windDir) * windShift;
      const shiftedCenterX = kernel.centerX + shiftX;
      const shiftedCenterY = kernel.centerY + shiftY;

      // 风把核中心推离预计算位置后，权重分布随之改变，必须按漂移后中心
      // 重新求和归一化，否则每台雪机的实际沉积体积 ≠ outputM3（雪量不守恒）。
      let shiftedSum = 0;
      const shiftedWeights = new Float64Array(kernel.terms.length);
      for (let ti = 0; ti < kernel.terms.length; ti++) {
        const t = kernel.terms[ti];
        const wt = kernelWeight(
          t.worldX - shiftedCenterX,
          t.worldY - shiftedCenterY,
          rt.gun.heading, kernel.sigmaX, kernel.sigmaY,
        );
        shiftedWeights[ti] = wt;
        shiftedSum += wt;
      }
      if (shiftedSum <= 0) return;

      for (let ti = 0; ti < kernel.terms.length; ti++) {
        const t = kernel.terms[ti];
        // 体积 m³ → 厚度 cm；归一化系数用漂移后的权重和，保证本台雪机沉积总量 = outputM3
        snow[t.index] += (r.outputM3 * (shiftedWeights[ti] / shiftedSum) / cellArea) * 100;
      }
    });

    frames.push({
      hour: h,
      wetBulbC: runtime.length ? twSum / runtime.length : wetBulb(w.tempC, w.humidityPct),
      efficiency: runtime.length ? effSum / runtime.length : 0,
      outputM3: Math.round(hourOutput * 100) / 100,
      snowDepthCm: Float64Array.from(snow) as unknown as number[],
    });
  }

  return {
    id: `sim-${Date.now()}-${Math.round(weather[0]?.tempC ?? 0 * 100)}`,
    slopeId: slope.id,
    gunIds: guns.map((g) => g.id),
    startedAt: Date.now(),
    hours,
    frames,
    targetDepthCm: opts.targetDepthCm,
  };
}

interface KernelTerm { index: number; worldX: number; worldY: number }
interface BuiltKernel { terms: KernelTerm[]; weightSum: number; sigmaX: number; sigmaY: number; centerX: number; centerY: number }

function buildKernel(rt: GunRuntime, slope: Slope, mask: boolean[]): BuiltKernel {
  const { gun, spec } = rt;
  const range = spec.range;
  // 喷射中心：炮口朝向 45% 射程处。
  // 真实雪炮的雪粒在空气中扩散，落点是一个沿朝向拉长的扇形椭圆，
  // 纵向（喷射方向）σ 取射程 0.42，横向 0.34，覆盖到射程边缘外一点。
  const centerDist = range * 0.45;
  const centerX = gun.position.x + Math.cos(gun.heading) * centerDist;
  const centerY = gun.position.y + Math.sin(gun.heading) * centerDist;
  const sigmaX = range * 0.42;
  const sigmaY = range * 0.34;
  const reach = range * 1.5;

  const terms: KernelTerm[] = [];
  let weightSum = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const wp = cellToWorld(slope, i);
    const dGun = Math.hypot(wp.x - gun.position.x, wp.y - gun.position.y);
    if (dGun > reach) continue;
    const dx = wp.x - centerX;
    const dy = wp.y - centerY;
    const wt = kernelWeight(dx, dy, gun.heading, sigmaX, sigmaY);
    if (wt < 0.005) continue;
    terms.push({ index: i, worldX: wp.x, worldY: wp.y });
    weightSum += wt;
  }
  return { terms, weightSum, sigmaX, sigmaY, centerX, centerY };
}

/** 积雪覆盖分析（基于某一帧厚度场） */
export function analyzeCoverage(
  slope: Slope,
  snowDepthCm: number[],
  targetDepthCm: number,
): CoverageAnalysis {
  const mask = getSlopeMask(slope);
  const cellArea = slope.cellSize * slope.cellSize;
  let total = 0;
  let covered = 0;
  let depthSum = 0;
  let volume = 0;
  const thin: number[] = [];
  const over: number[] = [];

  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    total++;
    const d = snowDepthCm[i] ?? 0;
    depthSum += d;
    volume += (d / 100) * cellArea;
    if (d >= targetDepthCm) covered++;
    else thin.push(i);
    if (d >= targetDepthCm * 1.5) over.push(i);
  }

  return {
    totalCells: total,
    coveredCells: covered,
    coveragePct: total ? Math.round((covered / total) * 1000) / 10 : 0,
    avgDepthCm: total ? Math.round((depthSum / total) * 10) / 10 : 0,
    thinCells: thin,
    overThickCells: over,
    totalSnowVolumeM3: Math.round(volume),
  };
}

/**
 * 生成夜间作业计划：在夜窗内为每台雪机安排开关时段。
 * 策略：按每小时湿球效率从高到低贪心占用最佳时段，直到预计雪量补足缺口。
 */
export function buildNightPlan(
  slope: Slope,
  guns: SnowGun[],
  specs: SnowGunSpec[],
  weather: WeatherSample[],
  current: CoverageAnalysis,
  windowStart: number,
  windowEnd: number,
  targetDepthCm: number,
  currentDepthCm?: number[],
): PlanEntry[] {
  const cellArea = slope.cellSize * slope.cellSize;
  // 缺口体积：每个薄雪单元只计"目标厚度 − 现有厚度"的差额（m³）；
  // 无厚度场时退回按完整目标估算。
  const deficitM3 = currentDepthCm
    ? current.thinCells.reduce(
        (sum, idx) => sum + (Math.max(0, targetDepthCm - (currentDepthCm[idx] ?? 0)) / 100) * cellArea,
        0,
      )
    : (current.thinCells.length * cellArea * targetDepthCm) / 100;

  type Slot = { idx: number; hour: number; tw: number; eff: number; out: number };
  const slots: Slot[] = weather
    .map((w, idx) => ({ idx, hour: w.hour, tw: wetBulb(w.tempC, w.humidityPct) }))
    .filter((s) => s.hour >= windowStart && s.hour < windowEnd)
    .map((s) => {
      let effBest = 0;
      let outSum = 0;
      for (const g of guns) {
        const spec = specs.find((sp) => sp.id === g.specId);
        if (!spec) continue;
        const r = gunHourlyOutput(g, spec, weather[s.idx]);
        effBest = Math.max(effBest, r.efficiency);
        outSum += r.outputM3;
      }
      return { idx: s.idx, hour: s.hour, tw: s.tw, eff: effBest, out: outSum };
    })
    .sort((a, b) => b.eff - a.eff);

  const entries: PlanEntry[] = [];
  let planned = 0;
  // 记录被选中时段的真实气象数组下标，避免用业务小时号当数组下标
  const usedIdx = new Set<number>();
  for (const slot of slots) {
    if (slot.eff <= 0) continue;
    if (planned >= deficitM3 && usedIdx.size > 0) break;
    usedIdx.add(slot.idx);
    planned += slot.out;
  }
  const hours = [...usedIdx].sort((a, b) => a - b);
  // 把连续气象下标合并成时段；对外的 startHour/endHour 仍输出业务小时号（weather[idx].hour）
  let segStart = -1;
  let prev = -1;
  const segs: Array<[number, number]> = []; // 半开区间 [起始下标, 结束下标)
  for (const hr of hours) {
    if (segStart < 0) segStart = hr;
    else if (hr !== prev + 1) {
      segs.push([segStart, prev + 1]);
      segStart = hr;
    }
    prev = hr;
  }
  if (segStart >= 0) segs.push([segStart, prev + 1]);

  for (const g of guns) {
    const spec = specs.find((sp) => sp.id === g.specId);
    if (!spec) continue;
    for (const [a, b] of segs) {
      let twSum = 0;
      let effSum = 0;
      let out = 0;
      for (let idx = a; idx < b; idx++) {
        const r = gunHourlyOutput(g, spec, weather[idx]);
        twSum += r.wetBulbC;
        effSum += r.efficiency;
        out += r.outputM3;
      }
      const span = b - a;
      entries.push({
        gunId: g.id,
        startHour: weather[a].hour,
        endHour: weather[b - 1].hour + 1,
        plannedM3: Math.round(out * 10) / 10,
        avgWetBulbC: Math.round((twSum / span) * 10) / 10,
        avgEfficiency: Math.round((effSum / span) * 100) / 100,
      });
    }
  }
  return entries;
}

/** 由炮口朝向与俯仰角估算粒子初速度方向（单位向量，2D 平面投影用 heading） */
export function gunAimVector(gun: SnowGun): { x: number; y: number; up: number } {
  const elev = degToRad(gun.elevationDeg);
  return {
    x: Math.cos(gun.heading) * Math.cos(elev),
    y: Math.sin(gun.heading) * Math.cos(elev),
    up: Math.sin(elev),
  };
}
