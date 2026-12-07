// 浏览器端到端验证:启动 vite preview,用系统 Chrome(WebGPU)逐页巡检
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SHOT_DIR = resolve(ROOT, 'test', 'shots');
mkdirSync(SHOT_DIR, { recursive: true });

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:4173';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForServer(url, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* 未就绪 */ }
    await sleep(300);
  }
  throw new Error('preview server 未就绪');
}

const preview = spawn('npm run preview -- --port 4173 --host 127.0.0.1', {
  cwd: ROOT,
  shell: true,
});
let serverLog = '';
preview.stdout.on('data', (d) => { serverLog += d; });
preview.stderr.on('data', (d) => { serverLog += d; });

const failures = [];
const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail });
  if (!cond) failures.push(`${name} ${detail}`);
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

let browser;
try {
  await waitForServer(BASE);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: [
      '--enable-unsafe-webgpu',
      '--enable-gpu',
      '--use-angle=d3d11',
      '--no-sandbox',
      '--window-size=1600,1000',
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`${msg.text()} @ ${msg.location()?.url || ''}`);
  });
  page.on('response', (res) => {
    if (res.status() === 404) consoleErrors.push(`404 ${res.url()}`);
  });
  page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR: ${err.message}`));

  // ---- 首页/雪道页 ----
  await page.goto(`${BASE}/#/runs`, { waitUntil: 'networkidle0' });
  await sleep(1200);
  const gpu = await page.evaluate(() => !!navigator.gpu);
  check('浏览器暴露 navigator.gpu', gpu);
  const runRows = await page.$$eval('tbody tr', (els) => els.length);
  check('雪道列表为 5 条', runRows === 5, `实际 ${runRows} 行`);
  await page.screenshot({ path: `${SHOT_DIR}/1-runs.png`, fullPage: true });

  // ---- 造雪机页 ----
  await page.goto(`${BASE}/#/guns`, { waitUntil: 'networkidle0' });
  await sleep(800);
  const gunRows = await page.$$eval('tbody tr', (els) => els.length);
  check('当前雪道布设 9 台炮', gunRows === 9, `实际 ${gunRows} 行`);
  await page.screenshot({ path: `${SHOT_DIR}/2-guns.png`, fullPage: true });

  // ---- 气象页 ----
  await page.goto(`${BASE}/#/weather`, { waitUntil: 'networkidle0' });
  await sleep(800);
  const weatherRows = await page.$$eval('tbody tr', (els) => els.length);
  check('气象明细 16 小时', weatherRows === 16, `实际 ${weatherRows} 行`);
  const wbText = await page.$$eval('tbody td', (els) => els.map((e) => e.textContent).filter(Boolean).slice(0, 8));
  check('气象表含湿球数据', wbText.length >= 8, wbText.join(' | '));
  await page.screenshot({ path: `${SHOT_DIR}/3-weather.png`, fullPage: true });

  // ---- 造雪仿真页(WebGPU) ----
  await page.goto(`${BASE}/#/sim`, { waitUntil: 'networkidle0' });
  await sleep(3500);
  const errBox = await page.$('.error-box');
  check('WebGPU 初始化无错误框', !errBox, errBox ? await errBox.evaluate((e) => e.textContent) : '');
  const diag = await page.$$eval('canvas.gpu-canvas', (els) => {
    const c = els[0];
    return c ? { width: c.width, height: c.height, clientW: c.clientWidth, clientH: c.clientHeight } : null;
  });
  check('GPU canvas 尺寸非零', !!diag && diag.width > 0 && diag.height > 0, JSON.stringify(diag));
  const fpsSamples = [];
  for (let i = 0; i < 6; i++) {
    const v = await page.$eval('#fps-val', (el) => el.textContent).catch(() => '--');
    const n = parseFloat(v);
    if (!Number.isNaN(n)) fpsSamples.push(n);
    await sleep(700);
  }
  const fpsAvg = fpsSamples.length ? fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length : 0;
  const fpsMin = fpsSamples.length ? Math.min(...fpsSamples) : 0;
  check('10 万粒子渲染有 FPS 读数', fpsAvg > 0, `平均 ${fpsAvg.toFixed(1)} / 最低 ${fpsMin.toFixed(1)} (headless 保守值)`);
  await page.screenshot({ path: `${SHOT_DIR}/4-sim.png` });

  // 推进 3 个小时(侧栏会重渲染,每次都重新查询按钮)
  const hourBefore = await page.$eval('#hour-label', (el) => el.textContent);
  for (let i = 0; i < 3; i++) {
    await page.$$eval('button', (els) => els.find((e) => e.textContent.includes('推进 1 小时'))?.click());
    await sleep(400);
  }
  const hourAfter = await page.$eval('#hour-label', (el) => el.textContent);
  check('小时推演推进', hourBefore !== hourAfter, `${hourBefore} -> ${hourAfter}`);
  await page.screenshot({ path: `${SHOT_DIR}/4b-sim-3h.png` });

  // ---- 积雪分析页 ----
  await page.goto(`${BASE}/#/analysis`, { waitUntil: 'networkidle0' });
  await sleep(800);
  const runBtn = await page.$$eval('button', (els) => els.some((e) => e.textContent.includes('推演整个气象窗口')));
  check('分析页有推演按钮', runBtn);
  await page.$$eval('button', (els) => els.find((e) => e.textContent.includes('推演整个气象窗口'))?.click());
  await sleep(2500);
  const bodyText = await page.$eval('main', (el) => el.textContent);
  const coverageMatch = bodyText.match(/目标覆盖率\s*([\d.]+%)/);
  check('分析页产出覆盖率', bodyText.includes('目标覆盖率'), coverageMatch?.[1] || '');
  check('分析页产出薄弱区', bodyText.includes('薄弱'), '');
  await page.screenshot({ path: `${SHOT_DIR}/5-analysis.png`, fullPage: true });

  // ---- 作业计划页 ----
  await page.goto(`${BASE}/#/plan`, { waitUntil: 'networkidle0' });
  await sleep(800);
  await page.$$eval('button', (els) => els.find((e) => e.textContent.includes('生成并模拟验证覆盖率'))?.click());
  await sleep(3000);
  const planText = await page.$eval('main', (el) => el.textContent);
  check('计划生成逐小时条目', planText.includes('逐小时排班明细'), '');
  check('计划含模拟验证', planText.includes('模拟验证结果'), '');
  check('计划含甘特图', planText.includes('设备运行甘特图'), '');
  const entryRows = await page.$$eval('tbody tr', (els) => els.length);
  check('计划条目 = 9 炮 × 16 小时', entryRows >= 144, `实际 ${entryRows} 行`);
  await page.screenshot({ path: `${SHOT_DIR}/6-plan.png`, fullPage: true });

  // ---- IndexedDB 持久化验证 ----
  const idb = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('snow-sim-db');
    req.onsuccess = () => {
      const db = req.result;
      resolve({ stores: Array.from(db.objectStoreNames) });
    };
    req.onerror = () => resolve({ stores: [] });
  }));
  check('IndexedDB 4 个存储仓', idb.stores.length === 4, idb.stores.join(','));
  const planCount = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('snow-sim-db');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('plans', 'readonly');
      const r = tx.objectStore('plans').count();
      r.onsuccess = () => resolve(r.result);
    };
  }));
  check('作业计划已写入 IndexedDB', planCount >= 1, `plans=${planCount}`);

  check('浏览器控制台无错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' || '));
  await browser.close();
} catch (err) {
  failures.push(`脚本异常:${err.stack || err}`);
  console.error(err);
} finally {
  preview.kill();
}

writeFileSync(resolve(SHOT_DIR, 'server-log.txt'), serverLog);
console.log(`\n${checks.length - failures.length}/${checks.length} 项通过`);
if (failures.length) {
  console.error('失败项:');
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
