// 小时级积雪推演:逐小时把各炮出雪量沉积到高度场
import type { SnowField, WeatherSample } from '../types';
import { depositHour, gunHourOutput } from './deposition';
import type { GunRuntime } from './deposition';
import { wetBulb } from './physics';

export interface HourGunStat {
  gunId: string;
  output: number;
  wetBulbC: number;
}

export interface HourStepResult {
  hour: number;
  totalOutput: number;
  perGun: HourGunStat[];
}

/** 推演一个小时,直接累加进 field */
export function stepHour(
  field: SnowField,
  runtimes: GunRuntime[],
  weather: WeatherSample,
): HourStepResult {
  const wb = wetBulb(weather.tempC, weather.rh);
  const perGun: HourGunStat[] = [];
  let totalOutput = 0;
  for (const rt of runtimes) {
    const output = gunHourOutput(rt, weather);
    if (output > 0) depositHour(field, rt, output, weather);
    totalOutput += output;
    perGun.push({ gunId: rt.gun.id, output, wetBulbC: wb });
  }
  field.simHours += 1;
  return { hour: field.simHours - 1, totalOutput, perGun };
}

/** 一次性推演完整气象方案,返回逐小时结果与最终雪场 */
export function runFullPlan(
  field: SnowField,
  runtimes: GunRuntime[],
  samples: WeatherSample[],
): HourStepResult[] {
  return samples.map((w) => stepHour(field, runtimes, w));
}
