// 气象方案生成:气温/湿度/风随小时变化(典型夜间造雪窗口)
import type { WeatherPlan, WeatherSample } from '../types';
import { mulberry32 } from './terrain';
import { wetBulb } from './physics';

/**
 * 生成一套夜间造雪气象(默认 18:00 起 16 小时,跨到次日 10:00)。
 * 气温按日变化曲线,凌晨 5 点最冷;湿度与气温反相;风含阵性脉动。
 */
export function generateWeatherPlan(
  name: string,
  hours = 16,
  seed = 7,
  startHourOfDay = 18,
): WeatherPlan {
  const rand = mulberry32(seed);
  const samples: WeatherSample[] = [];
  // 缓慢变化的风基准
  let windBase = 3 + rand() * 3;
  let dirBase = 200 + rand() * 120;

  for (let h = 0; h < hours; h++) {
    const clock = (startHourOfDay + h) % 24;
    // 日变化:15 点最热,5 点最冷,余弦曲线
    const phase = ((clock - 15) / 24) * Math.PI * 2;
    const diurnal = Math.cos(phase); // 1 最热,-1 最冷
    const meanTemp = -6; // 窗口平均气温
    const tempC = meanTemp + 5 * diurnal + (rand() - 0.5) * 0.8;

    // 湿度:冷时更潮,加噪声
    const rh = Math.min(
      0.95,
      Math.max(0.25, 0.62 - 0.18 * diurnal + (rand() - 0.5) * 0.1),
    );

    // 风:基准慢漂移 + 阵性
    windBase += (rand() - 0.5) * 1.2;
    windBase = Math.min(14, Math.max(1.5, windBase));
    dirBase += (rand() - 0.5) * 24;
    const gust = rand() < 0.22 ? rand() * 4 : 0;
    const windSpeed = Math.min(22, windBase + gust);
    const windDirDeg = (dirBase + 360) % 360;

    samples.push({ hour: h, tempC, rh, windSpeed, windDirDeg });
  }

  return {
    id: `wp-${seed}-${hours}`,
    name,
    startLabel: `${String(startHourOfDay).padStart(2, '0')}:00 起`,
    hours,
    samples,
    createdAt: Date.now(),
  };
}

/** 小时标签,如 "18:00" */
export function hourClockLabel(plan: WeatherPlan, hour: number): string {
  const start = Number(plan.startLabel.slice(0, 2));
  return `${String((start + hour) % 24).padStart(2, '0')}:00`;
}

export interface WeatherStat {
  hour: number;
  tempC: number;
  rh: number;
  wetBulbC: number;
  windSpeed: number;
  windDirDeg: number;
}

export function planStats(plan: WeatherPlan): WeatherStat[] {
  return plan.samples.map((s) => ({
    hour: s.hour,
    tempC: s.tempC,
    rh: s.rh,
    wetBulbC: wetBulb(s.tempC, s.rh),
    windSpeed: s.windSpeed,
    windDirDeg: s.windDirDeg,
  }));
}
