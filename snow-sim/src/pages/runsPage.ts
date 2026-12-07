// 雪道页:雪道列表、等高线/坡度地图、高程坡度统计、JSON 导入
import type { SkiRun, StoredRun } from '../types';
import { store } from '../data/store';
import { storage } from '../data/storage';
import { computeSlope, createTestRuns } from '../sim/terrain';
import { h, fmt, toast } from '../ui/dom';
import { TopDownMap } from '../ui/topDownMap';

function stats(run: SkiRun) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let steep = 0;
  const slopeBins = [0, 0, 0, 0, 0]; // <8, 8-15, 15-25, 25-35, >35
  for (const v of run.ground) {
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
  }
  for (const s of run.slope) {
    steep = Math.max(steep, s);
    if (s < 8) slopeBins[0]++;
    else if (s < 15) slopeBins[1]++;
    else if (s < 25) slopeBins[2]++;
    else if (s < 35) slopeBins[3]++;
    else slopeBins[4]++;
  }
  const n = run.cols * run.rows;
  return {
    min, max, mean: sum / n, steep,
    slopePct: slopeBins.map((b) => (b / n) * 100),
    area: (n * run.cellSize * run.cellSize) / 10000, // 公顷
  };
}

export async function renderRunsPage(mount: HTMLElement): Promise<void> {
  let showSlope = false;
  let map: TopDownMap | null = null;

  const run = store.currentRun ?? store.runs[0];
  if (!run) {
    mount.append(h('div', { class: 'warn-box', text: '暂无雪道数据' }));
    return;
  }
  const field = store.field(run.id) ?? null;

  // ---- 左侧:地图 ----
  const mapCard = h('div', { class: 'card' });
  const canvas = h('canvas', { class: 'map' }) as HTMLCanvasElement;
  mapCard.append(
    h('div', { class: 'btn-row', style: 'margin-bottom:10px' },
      h('button', {
        class: `ghost ${!showSlope ? 'primary' : ''}`,
        text: '等高线视图',
        onclick: () => { showSlope = false; redraw(); },
      }),
      h('button', {
        class: `ghost ${showSlope ? 'primary' : ''}`,
        text: '坡度视图',
        onclick: () => { showSlope = true; redraw(); },
      }),
    ),
    canvas,
    h('div', { class: 'legend', style: 'margin-top:8px' },
      h('span', {}, h('i', { style: 'background:#5a7a3a' }), '低海拔'),
      h('span', {}, h('i', { style: 'background:#b4c896' }), '高海拔'),
      h('span', { class: 'muted', text: showSlope ? '颜色越亮坡度越陡' : '深色折线为 5 米等高线' }),
    ),
  );

  // ---- 右侧 ----
  const s = stats(run);
  const infoCard = h('div', { class: 'card' },
    h('h3', { text: '雪道概况' }),
    h('div', { class: 'kv' },
      h('span', { class: 'k', text: '难度' }), difficultyTag(run.difficulty),
      h('span', { class: 'k', text: '网格规模' }), h('span', { text: `${run.cols} × ${run.rows} @ ${run.cellSize}m` }),
      h('span', { class: 'k', text: '雪道面积' }), h('span', { text: `${fmt(s.area, 2)} 公顷` }),
      h('span', { class: 'k', text: '高程范围' }), h('span', { class: 'mono', text: `${fmt(s.min)} ~ ${fmt(s.max)} m` }),
      h('span', { class: 'k', text: '平均高程' }), h('span', { class: 'mono', text: `${fmt(s.mean)} m` }),
      h('span', { class: 'k', text: '最大坡度' }), h('span', { class: 'mono', text: `${fmt(s.steep)}°` }),
      h('span', { class: 'k', text: '等高线条数' }), h('span', { class: 'mono', text: `${run.contourLevels.length} 条(5m 间距)` }),
    ),
  );

  const slopeCard = h('div', { class: 'card' },
    h('h3', { text: '坡度分布' }),
    slopeBars(s.slopePct),
  );

  // ---- 导入/重建 ----
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' }) as HTMLInputElement;
  fileInput.onchange = () => importRun(fileInput);
  const ioCard = h('div', { class: 'card' },
    h('h3', { text: '雪道数据' }),
    h('p', { class: 'muted small', style: 'line-height:1.7', text: '支持导入外部高程网格 JSON(字段:name, cols, rows, cellSize, ground[], 可选 slope[])。导出格式与 IndexedDB 存储一致。' }),
    h('div', { class: 'btn-row' },
      h('button', { class: 'primary', text: '导入等高线 JSON', onclick: () => fileInput.click() }),
      h('button', { text: '导出当前雪道', onclick: () => exportRun(run) }),
      h('button', { class: 'danger', text: '重建 5 条测试雪道', onclick: regenerate }),
    ),
    fileInput,
  );

  const listCard = h('div', { class: 'card' },
    h('h3', { text: `测试雪道(${store.runs.length})` }),
    h('div', { class: 'scroll-x' }, runTable()),
  );

  mount.append(
    h('div', { class: 'grid grid-2' }, mapCard, h('div', {}, infoCard, slopeCard, ioCard)),
    listCard,
  );

  redraw();

  function redraw(): void {
    const renderRun = showSlope ? slopeViewRun(run) : run;
    map?.dispose();
    map = new TopDownMap(canvas, renderRun, field, {
      showContours: !showSlope,
      showRanges: false,
      showDepth: false,
    });
  }
}

function difficultyTag(d: SkiRun['difficulty']) {
  const cls = d === '初级' ? 'green' : d === '中级' ? 'blue' : 'red';
  return h('span', { class: `tag ${cls}`, text: d });
}

function slopeBars(pct: number[]) {
  const labels = ['<8° 缓坡', '8-15°', '15-25°', '25-35°', '>35° 陡坡'];
  return h('div', {}, ...labels.map((lb, i) =>
    h('div', { style: 'display:flex;align-items:center;gap:10px;margin-bottom:7px' },
      h('span', { class: 'small muted', style: 'width:88px', text: lb }),
      h('div', { style: 'flex:1;background:var(--panel-2);border-radius:5px;height:16px;overflow:hidden' },
        h('div', { style: `width:${pct[i].toFixed(1)}%;height:100%;background:linear-gradient(90deg,#3b82f6,#60a5fa)` }),
      ),
      h('span', { class: 'small mono', style: 'width:52px;text-align:right', text: `${pct[i].toFixed(1)}%` }),
    ),
  ));
}

function runTable() {
  return h('table', {},
    h('thead', {}, h('tr', {},
      h('th', { text: '雪道' }), h('th', { text: '难度' }),
      h('th', { text: '高程范围(m)' }), h('th', { text: '最大坡度' }),
      h('th', { text: '面积(ha)' }), h('th', { text: '操作' }),
    )),
    h('tbody', {}, ...store.runs.map((r) => {
      const s = stats(r);
      return h('tr', {},
        h('td', { text: r.name }),
        h('td', {}, difficultyTag(r.difficulty)),
        h('td', { class: 'mono', text: `${fmt(s.min)} ~ ${fmt(s.max)}` }),
        h('td', { class: 'mono', text: `${fmt(s.steep)}°` }),
        h('td', { class: 'mono', text: fmt(s.area, 2) }),
        h('td', {}, h('button', {
          class: r.id === store.currentRunId ? 'primary' : 'ghost',
          text: r.id === store.currentRunId ? '当前' : '切换',
          onclick: () => { store.currentRunId = r.id; store.emit(); location.reload(); },
        })),
      );
    })),
  );
}

/** 坡度视图:把坡度值伪造成高程场渲染(0-45° 归一) */
function slopeViewRun(run: SkiRun): SkiRun {
  const ground = new Float32Array(run.slope.length);
  for (let i = 0; i < ground.length; i++) ground[i] = run.slope[i];
  return { ...run, ground, contourLevels: [8, 15, 25, 35] };
}

async function importRun(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const json = JSON.parse(await file.text()) as StoredRun;
    if (!json.cols || !json.rows || !Array.isArray(json.ground)) throw new Error('缺少 cols/rows/ground 字段');
    const ground = Float32Array.from(json.ground);
    const slope = json.slope ? Float32Array.from(json.slope) : computeSlope(ground, json.cols, json.rows, json.cellSize);
    const run: SkiRun = {
      id: json.id || `run-import-${Date.now()}`,
      name: json.name || file.name.replace(/\.json$/i, ''),
      cols: json.cols,
      rows: json.rows,
      cellSize: json.cellSize || 2,
      ground,
      slope,
      contourLevels: json.contourLevels || [],
      difficulty: json.difficulty || '中级',
      createdAt: Date.now(),
    };
    if (!run.contourLevels.length) {
      let lo = Infinity; let hi = -Infinity;
      for (const v of ground) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      for (let v = Math.ceil(lo / 5) * 5; v <= hi; v += 5) run.contourLevels.push(v);
    }
    await storage.putRun(run);
    store.runs = await storage.listRuns();
    store.currentRunId = run.id;
    store.emit();
    toast(`已导入雪道:${run.name}`);
    location.hash = '#/runs';
    location.reload();
  } catch (err) {
    toast(`导入失败:${(err as Error).message}`, 3500);
  } finally {
    input.value = '';
  }
}

function exportRun(run: SkiRun): void {
  const data: StoredRun = { ...run, ground: Array.from(run.ground), slope: Array.from(run.slope) };
  const blob = JSON.stringify(data, null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([blob], { type: 'application/json' }));
  a.download = `${run.name}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('雪道 JSON 已导出');
}

async function regenerate(): Promise<void> {
  if (!confirm('将删除全部雪道与造雪机并重建 5 条测试雪道,确认?')) return;
  const fresh = createTestRuns();
  for (const r of fresh) await storage.putRun(r);
  store.runs = fresh;
  store.guns = [];
  store.fields.clear();
  store.seedGuns();
  store.currentRunId = fresh[0].id;
  store.emit();
  toast('已重建 5 条测试雪道');
  location.reload();
}
