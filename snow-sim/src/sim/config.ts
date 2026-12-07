// 全局仿真常量与物理参数

export const SIM = {
  /** 目标积雪厚度默认值,米 */
  defaultTargetDepth: 0.5,
  /** 勉强可滑的最小厚度,米(分析页"偏薄"阈值) */
  thinDepth: 0.3,
  /** 新雪密度,吨/立方米(蓬松人工雪 ~0.45) */
  newSnowDensity: 0.45,
  /** 一小时的秒数 */
  secondsPerHour: 3600,
  /** 沉积高斯核相对射程的 sigma 比例 */
  sigmaRatio: 0.32,
  /** 粒子最长存活秒数(超时回收) */
  particleMaxLife: 14,
  /** GPU 粒子数(达标性能基线:10 万 ≥45 FPS) */
  particleCount: 100_000,
} as const;

/** 内置造雪机模板库 */
export const BUILTIN_GUN_TEMPLATES = [
  {
    id: 'tpl-fan-400',
    name: '风炮式 FN-400(全自动)',
    maxOutput: 42,
    range: 45,
    elevation: 38,
    spread: 16,
    muzzleHeight: 2.4,
    ratedWetBulb: -10,
  },
  {
    id: 'tpl-fan-200',
    name: '风炮式 FN-200(移动型)',
    maxOutput: 24,
    range: 32,
    elevation: 35,
    spread: 18,
    muzzleHeight: 1.9,
    ratedWetBulb: -8,
  },
  {
    id: 'tpl-stick-lance',
    name: '枪式雪枪 SL-9(高压水)',
    maxOutput: 12,
    range: 22,
    elevation: 42,
    spread: 12,
    muzzleHeight: 3.2,
    ratedWetBulb: -7,
  },
] as const;
