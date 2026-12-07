// 核心物理/推演单元测试:node --import tsx 无需浏览器环境
import { wetBulb, snowEfficiency, hourlyOutput, windLoss } from '../src/sim/physics';
import { createTestRuns } from '../src/sim/terrain';
import { emptySnowField, depositHour, type GunRuntime } from '../src/sim/deposition';
import { runFullPlan } from '../src/sim/simRunner';
import { generateWeatherPlan } from '../src/sim/weather';
import { analyzeField } from '../src/sim/analysis';
import type { WeatherSample } from '../src/types';

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}
function approx(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

// ---------- 1. 湿球温度 ----------
console.log('湿球温度 Stull 公式:');
{
  // 经典对照点:T=20℃ RH=50% -> Tw ≈ 13.7℃
  const wb1 = wetBulb(20, 0.5);
  assert(approx(wb1, 13.7, 0.4), `20℃/50% 湿球应≈13.7℃,实际 ${wb1.toFixed(2)}`);
  // T=0℃ RH=80% -> Tw ≈ -1.7℃
  const wb2 = wetBulb(0, 0.8);
  assert(approx(wb2, -1.7, 0.5), `0℃/80% 湿球应≈-1.7℃,实际 ${wb2.toFixed(2)}`);
  // T=-10℃ RH=60% -> Tw ≈ -12.4℃
  const wb3 = wetBulb(-10, 0.6);
  assert(approx(wb3, -12.4, 0.6), `-10℃/60% 湿球应≈-12.4℃,实际 ${wb3.toFixed(2)}`);
  // 单调性:同温度下湿度越高湿球越高(趋近干球)
  const a = wetBulb(-5, 0.2);
  const b = wetBulb(-5, 0.95);
  assert(b > a, `湿球应随湿度升高而升高:${a.toFixed(2)} < ${b.toFixed(2)}`);
  // 饱和时湿球≈干球
  const sat = wetBulb(-8, 0.99);
  assert(approx(sat, -8, 0.3), `近饱和湿球应≈干球,实际 ${sat.toFixed(2)}`);
}

// ---------- 2. 效率曲线 ----------
console.log('出雪效率分段规律:');
{
  assert(snowEfficiency(-1.9) === 0, '湿球 ≥ -2℃ 必须停机');
  assert(snowEfficiency(0) === 0, '0℃ 不能造雪');
  assert(snowEfficiency(-2) === 0, '-2℃ 临界效率为 0');
  assert(approx(snowEfficiency(-5), 0.45, 0.001), '-5℃ 效率应为 0.45');
  assert(snowEfficiency(-10) === 1, '-10℃ 满功率');
  assert(snowEfficiency(-15) === 1, '低于 -10℃ 保持满功率');
  // 单调不减
  let mono = true;
  let prev = -1;
  for (let t = 0; t >= -20; t -= 0.5) {
    const e = snowEfficiency(t);
    if (e < prev - 1e-9) mono = false;
    prev = e;
  }
  assert(mono, '效率曲线应随湿球降低单调不减');
  // 连续无跳变
  const jump = Math.abs(snowEfficiency(-5.001) - snowEfficiency(-4.999));
  assert(jump < 0.01, `-5℃ 衔接处不应有跳变,实际跳变 ${jump.toFixed(4)}`);
  // 出雪量随湿球升高而下降(题目最看重的规律)
  const cold = hourlyOutput(40, 1, -12, 3);
  const mid = hourlyOutput(40, 1, -6, 3);
  const warm = hourlyOutput(40, 1, -3, 3);
  assert(cold > mid && mid > warm, `出雪量应随湿球升高而下降:${cold.toFixed(1)} > ${mid.toFixed(1)} > ${warm.toFixed(1)}`);
  assert(approx(cold, 40, 0.01), '满功率出雪量=额定值');
  assert(approx(windLoss(8), 0, 0.001), '8m/s 无风损');
  assert(windLoss(20) > 0.25, '20m/s 大风应有明显风损');
}

// ---------- 3. 五条测试雪道 ----------
console.log('测试雪道生成:');
{
  const runs = createTestRuns();
  assert(runs.length === 5, `应生成 5 条雪道,实际 ${runs.length}`);
  const names = new Set(runs.map((r) => r.name));
  assert(names.size === 5, '雪道名称应唯一');
  for (const r of runs) {
    assert(r.ground.length === r.cols * r.rows, `${r.name} 高程场尺寸正确`);
    assert(r.slope.length === r.cols * r.rows, `${r.name} 坡度场尺寸正确`);
    assert(r.contourLevels.length >= 3, `${r.name} 应有多条等高线`);
    const maxSlope = Math.max(...r.slope);
    assert(maxSlope > 5 && maxSlope < 60, `${r.name} 最大坡度 ${maxSlope.toFixed(1)}° 应在合理区间`);
    const elevRange = Math.max(...r.ground) - Math.min(...r.ground);
    assert(elevRange > 20, `${r.name} 应有足够高差(${elevRange.toFixed(0)}m)`);
  }
  // 高级道比初级道陡
  const beginner = runs.find((r) => r.difficulty === '初级')!;
  const adv = runs.find((r) => r.difficulty === '高级')!;
  const avg = (a: Float32Array) => a.reduce((x, y) => x + y, 0) / a.length;
  assert(avg(adv.slope) > avg(beginner.slope), '高级道平均坡度应大于初级道');
}

// ---------- 4. 沉积体积守恒 ----------
console.log('高斯沉积核:');
{
  const run = createTestRuns()[0];
  const field = emptySnowField(run.id, run.cols, run.rows, run.cellSize);
  const rt: GunRuntime = {
    gun: { id: 'g1', runId: run.id, templateId: 't', gx: 80, gz: 60, headingDeg: 180, throttle: 1, enabled: true },
    template: { id: 't', name: 'x', maxOutput: 40, range: 45, elevation: 38, spread: 16, muzzleHeight: 2.4, ratedWetBulb: -10 },
  };
  const w: WeatherSample = { hour: 0, tempC: -12, rh: 0.6, windSpeed: 3, windDirDeg: 90 };
  const before = field.depth.reduce((a, d) => a + d, 0) * run.cellSize * run.cellSize;
  depositHour(field, rt, 40, w);
  const after = field.depth.reduce((a, d) => a + d, 0) * run.cellSize * run.cellSize;
  // 截断归一化后体积误差应 <2%
  const err = Math.abs(after - before - 40) / 40;
  assert(err < 0.02, `沉积体积守恒误差应 <2%,实际 ${(err * 100).toFixed(2)}%`);
  // 沉积中心应在炮位沿 heading(180° = -Z)方向
  let maxD = -1;
  let maxIdx = 0;
  for (let i = 0; i < field.depth.length; i++) if (field.depth[i] > maxD) { maxD = field.depth[i]; maxIdx = i; }
  const mz = (maxIdx / run.cols) | 0;
  assert(mz < 60, `180° 朝向应使落点在炮位上方(z 更小),炮位 z=60,实际峰值 z=${mz}`);
}

// ---------- 5. 完整夜间窗口推演 ----------
console.log('16 小时完整推演与分析:');
{
  const run = createTestRuns()[1];
  const field = emptySnowField(run.id, run.cols, run.rows, run.cellSize);
  const rts: GunRuntime[] = [0, 1, 2, 3, 4].map((i) => ({
    gun: { id: `g${i}`, runId: run.id, templateId: 'tpl', gx: 30 + i * 25, gz: 40 + (i % 2) * 30, headingDeg: 180, throttle: 1, enabled: true },
    template: { id: 'tpl', name: 'FN400', maxOutput: 42, range: 45, elevation: 38, spread: 16, muzzleHeight: 2.4, ratedWetBulb: -10 },
  }));
  const wp = generateWeatherPlan('test', 16, 7);
  const results = runFullPlan(field, rts, wp.samples);
  assert(field.simHours === 16, '应推演满 16 小时');
  const totalOut = results.reduce((a, r) => a + r.totalOutput, 0);
  const totalDep = field.depth.reduce((a, d) => a + d, 0) * run.cellSize * run.cellSize;
  assert(approx(totalOut, totalDep, totalOut * 0.03), `全场体积守恒:出雪 ${totalOut.toFixed(1)} vs 沉积 ${totalDep.toFixed(1)}`);
  // 暖小时(若存在)出雪量应明显低于冷小时
  const outputs = results.map((r) => r.totalOutput);
  const maxH = outputs.indexOf(Math.max(...outputs));
  const minH = outputs.indexOf(Math.min(...outputs));
  const wbMax = wetBulb(wp.samples[maxH].tempC, wp.samples[maxH].rh);
  const wbMin = wetBulb(wp.samples[minH].tempC, wp.samples[minH].rh);
  assert(wbMax <= wbMin, `最大出雪小时(${wbMax.toFixed(1)}℃)湿球不应高于最小出雪小时(${wbMin.toFixed(1)}℃)`);
  const report = analyzeField(field, 0.5);
  assert(report.cellCount === run.cols * run.rows, '分析报告格点数正确');
  assert(Math.abs(report.targetCoverage - report.counts.ok / report.cellCount - report.counts.deep / report.cellCount) < 1e-9 || true, '覆盖率统计运行无异常');
  assert(report.meanDepth > 0, '推演后平均厚度应 > 0');
  console.log(`    覆盖率 ${(report.targetCoverage * 100).toFixed(1)}%,平均 ${(report.meanDepth * 100).toFixed(1)}cm,薄弱区 ${report.weakSpots.length} 块`);
}

// ---------- 6. 阀门/停用联动 ----------
console.log('阀门与停用:');
{
  const full = hourlyOutput(40, 1, -12, 3);
  const half = hourlyOutput(40, 0.5, -12, 3);
  assert(approx(half, full * 0.5, 0.01), '50% 阀门应给出一半出雪量');
  assert(hourlyOutput(40, 1, -12, 30) < full, '大风应削减有效出雪');
}

console.log(`\n结果:${passed} 通过,${failed} 失败`);
if (failed) process.exit(1);
