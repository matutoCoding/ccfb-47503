import type { WeatherSample } from './types.ts';
import { clamp, wetBulb } from './physics.ts';

/**
 * 夜间逐小时气象合成模型（确定性，给定日期生成可复现序列）。
 * 干球温度 = 日均值 + 昼夜正弦项 + 天气过程扰动
 * 湿度   = 基础湿度 + 反相昼夜项 + 扰动（与温度负相关）
 * 风     = 基风 + 阵风随机游走，风向缓慢摆动
 */
export interface WeatherConfig {
  /** 仿真小时数 */
  hours: number;
  /** 起始小时（一天中的钟点，0–23），夜间计划一般 18 */
  startHourOfDay: number;
  /** 夜间平均气温 ℃ */
  meanTempC: number;
  /** 昼夜振幅 ℃ */
  diurnalAmplitudeC: number;
  /** 基础湿度 % */
  baseHumidityPct: number;
  /** 基础风速 m/s */
  baseWindMS: number;
  /** 随机种子 */
  seed: number;
}

export const DEFAULT_WEATHER_CONFIG: WeatherConfig = {
  hours: 14,
  startHourOfDay: 18,
  meanTempC: -9,
  diurnalAmplitudeC: 4,
  baseHumidityPct: 62,
  baseWindMS: 2.5,
  seed: 47503,
};

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateWeather(cfg: WeatherConfig): WeatherSample[] {
  const rng = mulberry(cfg.seed);
  const out: WeatherSample[] = [];
  // 天气过程：两次冷暖扰动包络
  const wave1 = 2.2 * Math.sin(cfg.seed % 7);
  const wave2 = 1.6 * Math.cos((cfg.seed % 11) * 0.7);
  let gust = 0;
  let dir = -0.4 + rng();

  for (let h = 0; h < cfg.hours; h++) {
    const clock = (cfg.startHourOfDay + h) % 24;
    // 最冷在凌晨 5 点前后：相位偏移使 5:00 取谷值
    const diurnal = -cfg.diurnalAmplitudeC * Math.cos(((clock - 5) / 24) * 2 * Math.PI);
    const synoptic = wave1 * Math.sin((h / cfg.hours) * Math.PI * 1.3 + 0.7) + wave2 * Math.sin((h / 7) * Math.PI);
    const tempC = cfg.meanTempC + diurnal + synoptic + (rng() - 0.5) * 0.8;

    const humidityPct = clamp(
      cfg.baseHumidityPct - diurnal * 3.2 + (rng() - 0.5) * 9 + (synoptic > 0 ? 6 : 0),
      18,
      98,
    );

    // 阵风一阶随机游走
    gust = gust * 0.72 + (rng() - 0.5) * 2.4;
    const windSpeed = clamp(cfg.baseWindMS + gust + Math.sin(h / 3.2) * 0.8, 0, 12);
    dir += (rng() - 0.5) * 0.35;

    out.push({
      hour: h,
      tempC: Math.round(tempC * 10) / 10,
      humidityPct: Math.round(humidityPct),
      windSpeed: Math.round(windSpeed * 10) / 10,
      windDir: dir,
    });
  }
  return out;
}

/** 为气象采样附加湿球温度 */
export function withWetBulb(w: WeatherSample): number {
  return wetBulb(w.tempC, w.humidityPct);
}
