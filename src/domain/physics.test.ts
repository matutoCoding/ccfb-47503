import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wetBulb, gunEfficiency, actualOutput, windChill } from './physics.ts';

test('湿球温度：Stull 公式已知锚点 20℃/50%RH ≈ 13.7℃', () => {
  const tw = wetBulb(20, 50);
  assert.ok(Math.abs(tw - 13.7) < 0.3, `got ${tw}`);
});

test('湿球温度：饱和湿度下近似等于干球温度（Stull 标称误差 <1℃）', () => {
  for (const t of [-15, -5, 0, 10]) {
    assert.ok(Math.abs(wetBulb(t, 100) - t) < 0.6, `t=${t} got ${wetBulb(t, 100)}`);
  }
});

test('湿球温度：不高于干球温度，且随湿度单调上升', () => {
  for (const t of [-20, -10, 0, 15, 30]) {
    let prev = -Infinity;
    for (let rh = 10; rh <= 100; rh += 10) {
      const tw = wetBulb(t, rh);
      assert.ok(tw <= t + 1e-9, `Tw(${t},${rh})=${tw} > T`);
      assert.ok(tw >= prev - 1e-9, '非单调');
      prev = tw;
    }
  }
});

test('湿球温度：随干球温度单调上升', () => {
  for (const rh of [20, 50, 80]) {
    let prev = -Infinity;
    for (let t = -20; t <= 30; t += 5) {
      const tw = wetBulb(t, rh);
      assert.ok(tw >= prev - 1e-9);
      prev = tw;
    }
  }
});

test('湿球温度：造雪工况示例 -5℃/70%RH 落在 -7℃ 附近', () => {
  const tw = wetBulb(-5, 70);
  assert.ok(tw < -5 && tw > -9, `got ${tw}`);
});

const point = { ratedWetBulb: -8, criticalWetBulb: -1.5 };

test('出雪效率：低于额定湿球温度恒为 1', () => {
  assert.equal(gunEfficiency(-20, point), 1);
  assert.equal(gunEfficiency(-8, point), 1);
});

test('出雪效率：达到临界湿球温度降为 0', () => {
  assert.equal(gunEfficiency(-1.5, point), 0);
  assert.equal(gunEfficiency(5, point), 0);
});

test('出雪效率：额定与临界中点处约为 0.5，全程线性', () => {
  const mid = (-8 + -1.5) / 2;
  assert.ok(Math.abs(gunEfficiency(mid, point) - 0.5) < 1e-12);
  const q = -8 + (-1.5 - -8) * 0.25;
  assert.ok(Math.abs(gunEfficiency(q, point) - 0.75) < 1e-12);
});

test('出雪效率：湿球升高 → 出雪量单调下降（核心规律）', () => {
  let prev = Infinity;
  for (let tw = -15; tw <= 0; tw += 0.5) {
    const out = actualOutput(30, tw, point);
    assert.ok(out <= prev + 1e-12, `tw=${tw} 出雪量反弹`);
    prev = out;
  }
  assert.equal(actualOutput(30, -15, point), 30);
  assert.equal(actualOutput(30, 0, point), 0);
});

test('出雪效率：临界附近 1℃ 变化导致明显衰减', () => {
  const e1 = gunEfficiency(-2.5, point);
  const e2 = gunEfficiency(-1.5, point);
  assert.ok(e1 > 0 && e2 === 0);
  assert.ok(e1 < 0.2, `临界前1℃应接近停产，got ${e1}`);
});

test('风寒温度：风速越大体感越冷，暖区不修正', () => {
  assert.equal(windChill(5, 10), 5);
  const calm = windChill(-10, 2);
  const windy = windChill(-10, 15);
  assert.ok(windy < calm);
});
