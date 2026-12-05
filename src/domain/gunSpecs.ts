import type { SnowGunSpec } from './types.ts';

/** 内置雪机类型档案（额定点/临界点可在页面上编辑） */
export const DEFAULT_GUN_SPECS: SnowGunSpec[] = [
  {
    id: 'spec-fan-eco',
    name: 'TF-9 风扇式雪机',
    kind: '风扇式',
    range: 45,
    ratedOutput: 32,
    ratedWetBulb: -8,
    criticalWetBulb: -1.5,
    waterPressure: 8,
  },
  {
    id: 'spec-fan-pro',
    name: 'TF-12 大功率风扇式',
    kind: '风扇式',
    range: 60,
    ratedOutput: 55,
    ratedWetBulb: -7,
    criticalWetBulb: -2,
    waterPressure: 12,
  },
  {
    id: 'spec-cannon',
    name: 'TC-400 炮筒式雪枪',
    kind: '炮筒式',
    range: 75,
    ratedOutput: 24,
    ratedWetBulb: -10,
    criticalWetBulb: -2.5,
    waterPressure: 16,
  },
];
