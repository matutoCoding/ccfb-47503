/**
 * 领域模型：雪道、造雪机、气象、仿真结果、作业计划
 * 所有距离单位：米；温度：摄氏度；厚度：厘米；时间：小时
 */

export type Vec2 = { x: number; y: number };

/** 等高线（同一海拔的闭合或开放折线，世界坐标米） */
export interface ContourLine {
  /** 海拔 m */
  elevation: number;
  /** 折线点序列（世界坐标 m） */
  points: Vec2[];
}

/** 雪道 */
export interface Slope {
  id: string;
  name: string;
  /** 难度标识 */
  level: '初级' | '中级' | '高级';
  /** 世界坐标包围盒（米） */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** 多边形边界（世界坐标米），雪道覆盖区域 */
  polygon: Vec2[];
  /** 导入的等高线 */
  contours: ContourLine[];
  /** 规则网格尺寸（高度场/积雪场共用） */
  grid: { cols: number; rows: number };
  /** 地表海拔高度场（米），行优先长度 cols*rows */
  terrain: number[];
  /** 坡度（度），逐网格 */
  slopeDeg: number[];
  /** 网格单元在世界坐标中的尺寸（米） */
  cellSize: number;
  createdAt: number;
}

/** 造雪机类型档案 */
export interface SnowGunSpec {
  id: string;
  name: string;
  kind: '炮筒式' | '风扇式';
  /** 额定射程 m */
  range: number;
  /** 额定出雪量 m³/h（湿球温度 ≤ 额定点时） */
  ratedOutput: number;
  /** 额定湿球温度点 ℃（低于此温度出雪量不继续增加） */
  ratedWetBulb: number;
  /** 造雪临界湿球温度 ℃（高于此完全无法造雪） */
  criticalWetBulb: number;
  /** 额定工况水压 bar */
  waterPressure: number;
}

/** 布设在雪道上的造雪机实例 */
export interface SnowGun {
  id: string;
  specId: string;
  /** 世界坐标 m */
  position: Vec2;
  /** 炮口朝向（弧度，0 = +X 方向） */
  heading: number;
  /** 俯仰角（度） */
  elevationDeg: number;
}

/** 单小时气象采样 */
export interface WeatherSample {
  /** 距仿真起点的小时序号 */
  hour: number;
  /** 干球气温 ℃ */
  tempC: number;
  /** 相对湿度 %（0–100） */
  humidityPct: number;
  /** 风速 m/s */
  windSpeed: number;
  /** 风向（弧度，风的去向） */
  windDir: number;
}

/** 逐小时仿真帧结果 */
export interface SimHourFrame {
  hour: number;
  wetBulbC: number;
  /** 该小时综合出雪效率 0–1 */
  efficiency: number;
  /** 该小时全场实际出雪体积 m³ */
  outputM3: number;
  /** 该小时结束时的积雪厚度场（厘米），行优先 */
  snowDepthCm: number[];
}

/** 一次完整仿真记录 */
export interface SimulationRun {
  id: string;
  slopeId: string;
  gunIds: string[];
  startedAt: number;
  /** 仿真小时数 */
  hours: number;
  frames: SimHourFrame[];
  /** 目标积雪厚度 cm */
  targetDepthCm: number;
}

/** 积雪分析结论 */
export interface CoverageAnalysis {
  /** 雪道内网格单元总数 */
  totalCells: number;
  /** 达标（≥ 目标厚度）单元数 */
  coveredCells: number;
  /** 覆盖率 % */
  coveragePct: number;
  /** 平均积雪厚度 cm（雪道内） */
  avgDepthCm: number;
  /** 厚度不足单元的网格下标 */
  thinCells: number[];
  /** 过厚（≥ 目标 1.5 倍）单元的网格下标，需要压雪车推平 */
  overThickCells: number[];
  /** 雪量估算 m³ */
  totalSnowVolumeM3: number;
}

/** 夜间造雪作业计划条目（单台雪机一个时段） */
export interface PlanEntry {
  gunId: string;
  /** 夜间作业起止，小时序号（相对 18:00） */
  startHour: number;
  endHour: number;
  /** 计划出雪量 m³ */
  plannedM3: number;
  /** 该时段平均湿球温度 ℃ */
  avgWetBulbC: number;
  /** 平均效率 0–1 */
  avgEfficiency: number;
}

export interface WorkPlan {
  id: string;
  name: string;
  slopeId: string;
  createdAt: number;
  /** 夜窗起止（小时序号，相对 18:00） */
  windowStart: number;
  windowEnd: number;
  entries: PlanEntry[];
  /** 预计新增雪量 m³ */
  estimatedSnowM3: number;
  /** 预计覆盖率提升后达到的 % */
  projectedCoveragePct: number;
  notes: string;
}
