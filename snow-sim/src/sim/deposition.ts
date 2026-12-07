// 积雪沉积模型:风向偏移的二维高斯沉积核
// GPU 粒子弹道的落地点分布与该核标定为同一组参数(sigmaRatio / 射程比例)
import type { SnowGun, GunTemplate, SnowField, WeatherSample } from '../types';
import { SIM } from './config';
import { hourlyOutput, wetBulb, windLoss } from './physics';
import { sampleField } from './terrain';

export interface GunRuntime {
  gun: SnowGun;
  template: GunTemplate;
}

/**
 * 单台炮一小时的出雪量(m³ 新雪)
 */
export function gunHourOutput(rt: GunRuntime, w: WeatherSample): number {
  if (!rt.gun.enabled) return 0;
  return hourlyOutput(
    rt.template.maxOutput,
    rt.gun.throttle,
    wetBulb(w.tempC, w.rh),
    w.windSpeed,
  );
}

/**
 * 把一小时的出雪量按高斯核铺到高度场上。
 * 核中心位于炮口沿 heading 方向 range*0.55 处(弹道落点主区),
 * 风会把中心向下风方向再推一段;核外 3σ 截断。
 */
export function depositHour(
  field: SnowField,
  rt: GunRuntime,
  outputM3: number,
  weather: WeatherSample,
): void {
  if (outputM3 <= 0) return;
  const { cols, rows, cellSize, depth } = field;
  const { gun, template } = rt;

  const heading = (gun.headingDeg * Math.PI) / 180;
  const hx = Math.sin(heading);
  const hz = Math.cos(heading);

  // 射程(米)-> 网格格数
  const sigmaCells = (template.range * SIM.sigmaRatio) / cellSize;
  const reachCells = (template.range * 0.55) / cellSize;

  // 风偏移:强风把雪云整体往下风向推,上限 0.8σ
  const wRad = (weather.windDirDeg * Math.PI) / 180;
  const windPush =
    (Math.min(weather.windSpeed, 20) / 20) * 0.8 * sigmaCells * (1 - windLoss(weather.windSpeed) * 0.5);
  const wx = Math.sin(wRad);
  const wz = Math.cos(wRad);

  const cx = gun.gx + hx * reachCells + wx * windPush;
  const cz = gun.gz + hz * reachCells + wz * windPush;
  const s2 = 2 * sigmaCells * sigmaCells;

  const r = Math.ceil(sigmaCells * 3);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(cols - 1, Math.ceil(cx + r));
  const z0 = Math.max(0, Math.floor(cz - r));
  const z1 = Math.min(rows - 1, Math.ceil(cz + r));

  // 先算核权重和,保证体积守恒(截断误差归一化)
  let weightSum = 0;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dz = z - cz;
      weightSum += Math.exp(-(dx * dx + dz * dz) / s2);
    }
  }
  if (weightSum === 0) return;

  const cellArea = cellSize * cellSize;
  const perWeight = outputM3 / (weightSum * cellArea); // 厚度(米)/单位权重
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dz = z - cz;
      const wgt = Math.exp(-(dx * dx + dz * dz) / s2);
      depth[z * cols + x] += wgt * perWeight;
    }
  }
}

/** 创建空积雪场 */
export function emptySnowField(runId: string, cols: number, rows: number, cellSize = 2): SnowField {
  return {
    runId,
    cols,
    rows,
    cellSize,
    depth: new Float32Array(cols * rows),
    simHours: 0,
  };
}

/** 某台炮当前炮口的世界高程(地面 + 炮口高度) */
export function muzzleWorldHeight(
  rt: GunRuntime,
  ground: Float32Array,
  cols: number,
  rows: number,
): number {
  return sampleField(ground, cols, rows, rt.gun.gx, rt.gun.gz) + rt.template.muzzleHeight;
}
