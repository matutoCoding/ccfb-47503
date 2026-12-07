// 3D 渲染冒烟验证:确认 WebGPU 引擎初始化、FPS 正常、无控制台错误
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const BASE = 'http://127.0.0.1:4173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const preview = spawn('npm run preview -- --port 4173 --host 127.0.0.1', { shell: true });
await sleep(2500);

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: 'new',
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--no-sandbox', '--window-size=1600,1000'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  await page.goto(`${BASE}/#/sim`, { waitUntil: 'networkidle0' });
  await sleep(4000);
  const fps = await page.$eval('#fps-val', (el) => parseFloat(el.textContent));
  const hasCanvas = await page.$$eval('canvas.gpu-canvas', (els) => els.length === 1);
  console.log('FPS:', fps, 'canvas:', hasCanvas, 'errors:', errors.length);
  if (errors.length) console.log(errors.slice(0, 5));
  await page.screenshot({ path: 'test/shots/diag-sim.png' });
  if (!fps || fps < 30 || errors.length) process.exit(1);
} finally {
  await browser.close();
  preview.kill();
}
