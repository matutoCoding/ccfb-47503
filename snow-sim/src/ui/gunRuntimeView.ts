// 造雪机运行时构造:页面层把 SnowGun + 模板转成推演/渲染所需结构
import type { SnowGun, GunTemplate, SkiRun } from '../types';
import type { GunRuntime } from '../sim/deposition';
import { sampleField } from '../sim/terrain';

export function buildRuntimes(
  run: SkiRun,
  guns: SnowGun[],
  templates: GunTemplate[],
): GunRuntime[] {
  const tplOf = (id: string) => templates.find((t) => t.id === id) ?? templates[0];
  return guns
    .filter((g) => g.runId === run.id)
    .map((gun) => ({ gun, template: tplOf(gun.templateId) }));
}

/** 炮口世界坐标(米) */
export function gunOrigin(rt: GunRuntime, run: SkiRun): [number, number, number] {
  const x = rt.gun.gx * run.cellSize;
  const z = rt.gun.gz * run.cellSize;
  const y = sampleField(run.ground, run.cols, run.rows, rt.gun.gx, rt.gun.gz) + rt.template.muzzleHeight;
  return [x, y, z];
}

/** 由射程/仰角反推初速度:v = sqrt(g*R / (cos²a·(tan a - (R落地/R))))
 * 简化:同高度抛体 R = v² sin(2a)/g,取 1.35 倍余量补偿空气阻力与雪粒轻飘特性 */
export function muzzleSpeed(range: number, elevationDeg: number): number {
  const a = (elevationDeg * Math.PI) / 180;
  const ideal = Math.sqrt((9.81 * range) / Math.sin(2 * a));
  return ideal * 1.16;
}
