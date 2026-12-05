/**
 * 造雪气象物理：湿球温度计算 + 出雪量效率模型
 *
 * 湿球温度采用 Stull (2011) 经验公式（适用 RH 5–99%、T -20–50℃，误差 <1℃），
 * 并对低温低湿段的非单调伪影做前缀最大值单调化、对湿球>干球做物理钳制：
 *   Tw_raw = T·atan(0.151977·(RH+8.313659)^½)
 *      + atan(T+RH) − atan(RH−1.676541)
 *      + 0.00391838·RH^1.5·atan(0.0231015·RH) − 4.686035
 * 参考：Stull, R. (2011). Wet-Bulb Temperature from Relative Humidity and Air Temperature.
 *      J. Appl. Meteor. Climatol., 50, 2267–2269.
 */

/** Stull 原始经验式（未修正） */
function stullRaw(t: number, rh: number): number {
  return (
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676541) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.0231015 * rh) -
    4.686035
  );
}

/** 由干球温度(℃)与相对湿度(%)计算湿球温度(℃) */
export function wetBulb(tempC: number, humidityPct: number): number {
  const rh = clamp(humidityPct, 0, 100);
  // 单调化：物理上湿球随相对湿度单调上升（同温度下湿度越大蒸发冷却越弱）。
  // Stull 在 -20℃ 低湿段存在非单调伪影，取 0→RH 的前缀最大值消除它，
  // 同时钳制湿球不高于干球。常规造雪温区（0 ~ -15℃）Stull 本身单调，修正为恒等。
  let envelope = -Infinity;
  const step = 5;
  for (let x = 0; x <= rh; x += step) {
    envelope = Math.max(envelope, stullRaw(tempC, Math.min(x, 100)));
  }
  envelope = Math.max(envelope, stullRaw(tempC, rh));
  return Math.min(envelope, tempC);
}

export interface GunEfficiencyPoint {
  /** 额定（满功率）湿球温度 ℃，Tw 低于此值效率恒为 1 */
  ratedWetBulb: number;
  /** 造雪临界湿球温度 ℃，Tw 达到此值效率降为 0 */
  criticalWetBulb: number;
}

/**
 * 出雪效率（0–1）随湿球温度的分段线性模型。
 *
 * 机理：雪机把水雾抛入空气，水滴须在落地前冻结。湿球温度决定蒸发/对流换热的
 * 总吸热速率（含潜热），Tw 越高冻结预算越小，成雪比例越低：
 *   Tw ≤ rated   → 冻结预算充足，全部水雾成雪，效率 1
 *   rated < Tw < critical → 随 Tw 线性下降（越接近临界，越多水滴未成雪即落地）
 *   Tw ≥ critical → 无冻结窗口，效率 0
 * 分段线性与主流雪机厂家手册的"出雪量–湿球温度"曲线形态一致，
 * 且可由每台雪机档案的两个特征点标定。
 */
export function gunEfficiency(wetBulbC: number, p: GunEfficiencyPoint): number {
  if (wetBulbC <= p.ratedWetBulb) return 1;
  if (wetBulbC >= p.criticalWetBulb) return 0;
  // 线性衰减：rated 处为 1，critical 处为 0
  const span = p.criticalWetBulb - p.ratedWetBulb;
  return clamp((p.criticalWetBulb - wetBulbC) / span, 0, 1);
}

/** 实际出雪量 m³/h = 额定出雪量 × 湿球效率 */
export function actualOutput(ratedOutputM3H: number, wetBulbC: number, p: GunEfficiencyPoint): number {
  return ratedOutputM3H * gunEfficiency(wetBulbC, p);
}

/**
 * 风寒体感温度（℃），用于气象页展示与造雪窗口判读。
 * 加拿大环境部风寒公式（风速 m/s，气温 ℃），低温段适用。
 */
export function windChill(tempC: number, windSpeedMS: number): number {
  if (windSpeedMS < 1.79 || tempC > 0) return tempC;
  const vKmh = windSpeedMS * 3.6;
  return (
    13.12 +
    0.6215 * tempC -
    11.37 * Math.pow(vKmh, 0.16) +
    0.3965 * tempC * Math.pow(vKmh, 0.16)
  );
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

export function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}
