import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateTestSlopes } from './testSlopes.ts';
import { DEFAULT_GUN_SPECS } from './gunSpecs.ts';
import { generateWeather, DEFAULT_WEATHER_CONFIG } from './weather.ts';
import { analyzeCoverage, buildNightPlan, gunHourlyOutput, runSimulation } from './simulation.ts';
import { buildSlopeMask, cellToWorld } from './terrain.ts';
import type { Slope, SnowGun, WeatherSample } from './types.ts';

const slopes = generateTestSlopes();

test('生成 5 条测试雪道，网格与海拔场完整', () => {
  assert.equal(slopes.length, 5);
  for (const s of slopes) {
    const n = s.grid.cols * s.grid.rows;
    assert.equal(s.terrain.length, n);
    assert.equal(s.slopeDeg.length, n);
    assert.ok(s.polygon.length >= 20);
    assert.ok(s.contours.length >= 3, `${s.name} 等高线过少`);
    assert.ok(s.cellSize > 0);
    // 海拔有限且有落差
    assert.ok(s.terrain.every((z) => Number.isFinite(z)));
    assert.ok(Math.max(...s.terrain) - Math.min(...s.terrain) > 20);
    // 坡度在合理范围 0–45°
    assert.ok(s.slopeDeg.every((d) => d >= 0 && d < 45));
  }
});

test('五条雪道难度与形态各不相同', () => {
  const names = new Set(slopes.map((s) => s.name));
  assert.equal(names.size, 5);
  const levels = new Set(slopes.map((s) => s.level));
  assert.ok(levels.has('初级') && levels.has('中级') && levels.has('高级'));
});

function placeGuns(slope: Slope, count: number): SnowGun[] {
  const spec = DEFAULT_GUN_SPECS[0];
  const mask = buildSlopeMask(slope);
  // 沿纵向均匀取若干行，每行选雪道内部最靠近中轴的网格
  const { cols, rows } = slope.grid;
  const guns: SnowGun[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(((i + 1) / (count + 1)) * rows);
    let best = -1;
    let bestD = Infinity;
    const midC = (cols - 1) / 2;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!mask[idx]) continue;
      const d = Math.abs(c - midC);
      if (d < bestD) {
        bestD = d;
        best = idx;
      }
    }
    assert.ok(best >= 0, '测试雪道存在空行，无法布点');
    guns.push({
      id: `gun-${i}`,
      specId: spec.id,
      position: cellToWorld(slope, best),
      heading: Math.PI / 2,
      elevationDeg: 28,
    });
  }
  return guns;
}

test('逐小时仿真：厚度单调不减，末帧覆盖率 > 0', () => {
  const slope = slopes[0];
  const guns = placeGuns(slope, 10);
  const weather = generateWeather(DEFAULT_WEATHER_CONFIG);
  const run = runSimulation(slope, guns, DEFAULT_GUN_SPECS, weather, { hours: 12, targetDepthCm: 10 });

  assert.equal(run.frames.length, 12);
  let prevTotal = -1;
  for (const f of run.frames) {
    const total = f.snowDepthCm.reduce((a, b) => a + b, 0);
    assert.ok(total >= prevTotal - 1e-9, '积雪厚度出现减少');
    prevTotal = total;
    assert.ok(f.efficiency >= 0 && f.efficiency <= 1);
  }
  const analysis = analyzeCoverage(slope, run.frames[11].snowDepthCm, 10);
  assert.ok(analysis.coveragePct > 0);
  assert.ok(analysis.coveredCells <= analysis.totalCells);
  assert.ok(analysis.avgDepthCm > 0);
});

test('雪量守恒：无风与强风漂移下，沉积体积都等于累计出雪量', () => {
  const slope = slopes[0];
  const guns = placeGuns(slope, 6);
  const cellArea = slope.cellSize * slope.cellSize;
  const mask = buildSlopeMask(slope);

  for (const windSpeed of [0, 3, 9]) {
    const weather: WeatherSample[] = Array.from({ length: 6 }, (_, h) => ({
      hour: h, tempC: -14, humidityPct: 40, windSpeed, windDir: 0.7,
    }));
    const run = runSimulation(slope, guns, DEFAULT_GUN_SPECS, weather, { hours: 6, targetDepthCm: 10 });
    const produced = run.frames.reduce((sum, f) => sum + f.outputM3, 0);
    const deposited =
      run.frames[5].snowDepthCm.reduce((sum, d, i) => sum + (mask[i] ? d : 0), 0) / 100 * cellArea;
    // 风漂移重新归一化后，沉积总量应严格等于出雪量（容忍 0.5% 舍入误差）
    assert.ok(
      Math.abs(deposited - produced) / Math.max(1e-6, produced) < 0.005,
      `风速 ${windSpeed} 守恒失败：产出 ${produced.toFixed(1)} 沉积 ${deposited.toFixed(1)}`,
    );
  }
});

test('湿球温度规律：同样雪机，暖湿天气出雪量显著低于干冷天气', () => {
  const gun = placeGuns(slopes[0], 1)[0];
  const spec = DEFAULT_GUN_SPECS[0];
  const cold: WeatherSample = { hour: 0, tempC: -15, humidityPct: 40, windSpeed: 2, windDir: 0 };
  const warm: WeatherSample = { hour: 0, tempC: -2, humidityPct: 90, windSpeed: 2, windDir: 0 };
  const rCold = gunHourlyOutput(gun, spec, cold);
  const rWarm = gunHourlyOutput(gun, spec, warm);
  assert.equal(rCold.efficiency, 1);
  assert.ok(rWarm.efficiency < 0.5, `暖湿效率应很低，got ${rWarm.efficiency}`);
  assert.ok(rCold.outputM3 > rWarm.outputM3 * 3);
});

test('临界湿球温度以上完全停产', () => {
  const gun = placeGuns(slopes[0], 1)[0];
  const spec = DEFAULT_GUN_SPECS[0];
  const r = gunHourlyOutput(gun, spec, { hour: 0, tempC: 2, humidityPct: 95, windSpeed: 1, windDir: 0 });
  assert.equal(r.efficiency, 0);
  assert.equal(r.outputM3, 0);
});

test('覆盖分析：薄雪区与过厚区互斥且都在雪道内', () => {
  const slope = slopes[1];
  const guns = placeGuns(slope, 3);
  const weather = generateWeather(DEFAULT_WEATHER_CONFIG);
  const run = runSimulation(slope, guns, DEFAULT_GUN_SPECS, weather, { hours: 10, targetDepthCm: 30 });
  const a = analyzeCoverage(slope, run.frames[9].snowDepthCm, 30);
  const thin = new Set(a.thinCells);
  for (const i of a.overThickCells) assert.ok(!thin.has(i), '同一单元不能既薄又厚');
  assert.equal(a.coveredCells + a.thinCells.length, a.totalCells);
});

test('夜间计划：只安排在夜窗内且效率为正的时段', () => {
  const slope = slopes[0];
  const guns = placeGuns(slope, 2);
  const weather = generateWeather(DEFAULT_WEATHER_CONFIG);
  const run = runSimulation(slope, guns, DEFAULT_GUN_SPECS, weather, { hours: 12, targetDepthCm: 40 });
  const current = analyzeCoverage(slope, run.frames[3].snowDepthCm, 40);
  const entries = buildNightPlan(slope, guns, DEFAULT_GUN_SPECS, weather, current, 0, 12, 40);
  assert.ok(entries.length > 0);
  for (const e of entries) {
    assert.ok(e.startHour >= 0 && e.endHour <= 12);
    assert.ok(e.endHour > e.startHour);
    assert.ok(e.avgEfficiency > 0);
    assert.ok(e.plannedM3 > 0);
  }
});

test('雪机位置调整改变覆盖分布：移动雪机后薄雪单元集合发生变化', () => {
  const slope = slopes[2];
  const g1 = placeGuns(slope, 4);
  const weather = generateWeather(DEFAULT_WEATHER_CONFIG);
  // 用较低目标让部分单元达标、部分偏薄，移动后两类集合才会发生切换
  const target = 8;
  const run1 = runSimulation(slope, g1, DEFAULT_GUN_SPECS, weather, { hours: 8, targetDepthCm: target });
  // 横向移动到雪道另一侧，改变扇形覆盖区域
  const g2 = g1.map((g) => ({ ...g, position: { x: g.position.x + 30, y: g.position.y } }));
  const run2 = runSimulation(slope, g2, DEFAULT_GUN_SPECS, weather, { hours: 8, targetDepthCm: target });
  const set1 = new Set(analyzeCoverage(slope, run1.frames[7].snowDepthCm, target).thinCells);
  const set2 = new Set(analyzeCoverage(slope, run2.frames[7].snowDepthCm, target).thinCells);
  let symmetricDiff = 0;
  for (const i of set1) if (!set2.has(i)) symmetricDiff++;
  for (const i of set2) if (!set1.has(i)) symmetricDiff++;
  assert.ok(symmetricDiff > 5, `移动雪机应明显改变薄雪区分布，对称差=${symmetricDiff}`);
});
