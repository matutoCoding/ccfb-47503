// 造雪物理:湿球温度 + 出雪量效率曲线
// 参考:Stull (2011) 湿球温度经验式,以及雪场造雪作业通用的湿球阈值规律

/**
 * Stull (2011) 湿球温度经验公式
 * @param tempC 干球温度 ℃
 * @param rh 相对湿度 0..1
 * @returns 湿球温度 ℃(适用范围 -20~50℃ / RH 5~99%,误差通常 <0.4℃)
 */
export function wetBulb(tempC: number, rh: number): number {
  const RH = Math.min(99, Math.max(1, rh * 100));
  const t = tempC;
  const tw =
    t * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) +
    Math.atan(t + RH) -
    Math.atan(RH - 1.676789) +
    0.00391838 * Math.pow(RH, 1.5) * Math.atan(0.023101 * RH) -
    4.686035;
  return tw;
}

/**
 * 造雪效率 0..1,由湿球温度决定。
 * 行业经验阈值:
 *  - 湿球 ≥ -2℃:成雪困难,停机(0)
 *  - -2 ~ -5℃:成雪但含水量高,出雪量快速爬升
 *  - -5 ~ -10℃:优质造雪区间,效率继续提升
 *  - ≤ -10℃:满功率(1)
 */
export function snowEfficiency(wetBulbC: number): number {
  if (wetBulbC >= -2) return 0;
  if (wetBulbC <= -10) return 1;
  if (wetBulbC >= -5) {
    // -2 → 0,-5 → 0.45,平滑插值
    const x = (-2 - wetBulbC) / 3; // 0..1
    return 0.45 * x * x;
  }
  // -5 → 0.45,-10 → 1
  const x = (-5 - wetBulbC) / 5; // 0..1
  return 0.45 + 0.55 * x;
}

/**
 * 大风折损:风速过高时部分雪被吹出雪道,有效落雪减少。
 * 10 m/s 以下无折损,15 m/s 时折损约 15%,20 m/s 约 30%。
 */
export function windLoss(windSpeed: number): number {
  if (windSpeed <= 10) return 0;
  const x = Math.min(1, (windSpeed - 10) / 10);
  return 0.3 * x * x;
}

/** 效率分段的中文说明,供 UI/计划页展示 */
export function efficiencyBand(wetBulbC: number): { label: string; color: string } {
  if (wetBulbC >= -2) return { label: '无法造雪', color: '#e5484d' };
  if (wetBulbC >= -5) return { label: '低效造雪', color: '#f5a524' };
  if (wetBulbC >= -10) return { label: '优质造雪', color: '#7bb26a' };
  return { label: '满功率', color: '#3b82f6' };
}

/**
 * 单台造雪机某小时的实际出雪量(新雪体积 m³/h)
 * @param maxOutput 额定出雪量 m³/h
 * @param throttle 阀门 0..1
 * @param wetBulbC 当小时湿球温度
 * @param windSpeed 当小时风速 m/s
 */
export function hourlyOutput(
  maxOutput: number,
  throttle: number,
  wetBulbC: number,
  windSpeed: number,
): number {
  const eff = snowEfficiency(wetBulbC);
  return maxOutput * throttle * eff * (1 - windLoss(windSpeed));
}
