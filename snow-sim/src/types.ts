// 全局共享类型定义

/** 雪道:由规则网格高度场描述 */
export interface SkiRun {
  id: string;
  name: string;
  /** 网格列数(沿宽向 X) */
  cols: number;
  /** 网格行数(沿长向 Z) */
  rows: number;
  /** 网格间距,米 */
  cellSize: number;
  /** 裸坡地面高程,米,长度 cols*rows,行优先 */
  ground: Float32Array;
  /** 坡度(度),长度 cols*rows */
  slope: Float32Array;
  /** 等高线层级(米),用于绘制 */
  contourLevels: number[];
  /** 难度标签 */
  difficulty: '初级' | '中级' | '高级';
  createdAt: number;
}

/** 造雪机类型模板 */
export interface GunTemplate {
  id: string;
  name: string;
  /** 额定出水/出雪量,立方米/小时(新雪体积) */
  maxOutput: number;
  /** 标称射程,米 */
  range: number;
  /** 喷口仰角,度 */
  elevation: number;
  /** 扇形喷射半角,度 */
  spread: number;
  /** 炮口离地高度,米 */
  muzzleHeight: number;
  /** 额定湿球温度以下才能满功率,摄氏度 */
  ratedWetBulb: number;
}

/** 布设在雪道上的造雪机实例 */
export interface SnowGun {
  id: string;
  runId: string;
  templateId: string;
  /** 网格坐标(浮点,可连续移动) */
  gx: number;
  gz: number;
  /** 朝向角,度,0 = 沿 +Z 向下 */
  headingDeg: number;
  /** 流量阀门 0..1 */
  throttle: number;
  enabled: boolean;
}

/** 单小时气象样本 */
export interface WeatherSample {
  /** 距起始的小时序号 */
  hour: number;
  /** 干球气温 ℃ */
  tempC: number;
  /** 相对湿度 0..1 */
  rh: number;
  /** 风速 m/s */
  windSpeed: number;
  /** 风向,度,0=+Z(顺坡向下),90=+X */
  windDirDeg: number;
}

/** 一套随时间变化的气象方案 */
export interface WeatherPlan {
  id: string;
  name: string;
  /** 起始时刻标签 */
  startLabel: string;
  hours: number;
  samples: WeatherSample[];
  createdAt: number;
}

/** 逐格积雪状态(CPU 侧推演与分析共用) */
export interface SnowField {
  runId: string;
  cols: number;
  rows: number;
  /** 网格间距,米 */
  cellSize: number;
  /** 积雪厚度,米 */
  depth: Float32Array;
  /** 已推演到的小时数 */
  simHours: number;
}

/** 作业计划条目 */
export interface PlanEntry {
  hour: number;
  gunId: string;
  gunName: string;
  /** 计划出雪量 m³/h(已乘湿球效率与阀门) */
  output: number;
  wetBulbC: number;
  running: boolean;
  reason: string;
}

export interface WorkPlan {
  id: string;
  name: string;
  runId: string;
  weatherPlanId: string;
  /** 目标厚度,米 */
  targetDepth: number;
  entries: PlanEntry[];
  createdAt: number;
}

/** 持久化在 IndexedDB 里的记录(去掉 TypedArray,改成普通数组) */
export interface StoredRun extends Omit<SkiRun, 'ground' | 'slope'> {
  ground: number[];
  slope: number[];
}
