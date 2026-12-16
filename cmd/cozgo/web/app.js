// cozgo causal-profile viewer. No dependencies; served by `cozgo view`.

import { initHints, readCurve, readChange, startTour, share } from './learn.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const SCOPES = [
  { id: 'app', label: 'Your code' },
  { id: 'dep', label: 'Dependencies' },
  { id: 'go', label: 'Go runtime & stdlib' },
  { id: 'c', label: 'C/C++' },
];
const SORTS_SINGLE = [['impact', 'Impact'], ['max', 'Max speedup'], ['samples', 'Samples']];
const SORTS_COMPARE = [['impact', 'Impact (newer run)'], ['change', 'Biggest change'], ['samples', 'Samples']];

const state = {
  data: null,
  point: null, // progress point name, or '*' for all (single profile only)
  scopes: new Set(['app', 'dep', 'go']),
  minPoints: 3,
  sort: 'impact',
  query: '',
  selected: null,
  showTable: false,
  view: null, // 'time' or 'percent'; null picks time when comparing, percent otherwise
  learn: localStorage.getItem('cozgo-learn') === '1',
  rows: [],
};

// ---------- helpers ----------

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pct(v, signed = true) {
  if (v == null || Number.isNaN(v)) return '—';
  const s = Math.abs(v * 100).toFixed(1) + '%';
  if (!signed) return s;
  return (v > 0.0005 ? '+' : v < -0.0005 ? '−' : '') + s;
}
function num(n) { return n == null ? '—' : Number(n).toLocaleString(); }
function dur(ns) {
  let s = Math.round(ns / 1e9);
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}
function el(tag, attrs = {}, parent) {
  const isSvg = ['svg', 'g', 'path', 'line', 'circle', 'rect', 'text'].includes(tag);
  const e = isSvg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (v != null) e.setAttribute(k, v);
  }
  if (parent) parent.appendChild(e);
  return e;
}
const color = (slot) => `var(--s${(slot % 8) + 1})`;
const compare = () => state.data && state.data.profiles.length > 1;

function fmtTime(ns) {
  if (ns == null || !isFinite(ns)) return '—';
  const a = Math.abs(ns);
  const [v, u] = a >= 1e9 ? [ns / 1e9, 's'] : a >= 1e6 ? [ns / 1e6, 'ms'] : a >= 1e3 ? [ns / 1e3, 'µs'] : [ns, 'ns'];
  return `${+v.toPrecision(Math.abs(v) >= 100 ? 3 : 2)} ${u}`;
}

// Baseline time per unit of progress for a point in profile i (0 if unknown).
function baselineOf(i, point) {
  return state.data.profiles[i]?.points.find((p) => p.name === point)?.baselineNs || 0;
}

// The time view needs one progress point with a known baseline in every run.
function timeAvailable() {
  return state.point !== '*' && state.data.profiles.every((_, i) => baselineOf(i, state.point) > 0);
}
function timeView() {
  if (!timeAvailable()) return false;
  return state.view ? state.view === 'time' : compare();
}

// What a measurement plots as: Coz's relative speedup, or estimated time per
// unit of progress (baseline × (1 − speedup)), which compares across runs.
function plotValue(run, point, m) {
  return timeView() ? baselineOf(run, point) * (1 - m.programSpeedup) : m.programSpeedup;
}

// Estimated time a line costs per unit of progress in run i: its share of
// the time, fitted from its whole curve.
function lineCost(metricOf, run) {
  if (!metricOf) return null;
  return baselineOf(run, state.point) * share(metricOf.series[0]);
}

function unitPhrase(point) {
  return pointKind(point) === 'latency' ? `“${point}” latency` : `time per “${point}”`;
}

// ---------- data shaping ----------

function allPoints() {
  const seen = new Map();
  for (const p of state.data.profiles) for (const pt of p.points) if (!seen.has(pt.name)) seen.set(pt.name, pt);
  return [...seen.values()];
}
// Colors follow the progress point, never its rank.
function pointSlot(name) { return allPoints().findIndex((p) => p.name === name); }

function usable(series) { return series && series.measurements.length >= state.minPoints; }

// The curve(s) of a line that pass the current filters, and its headline numbers.
function metric(line) {
  if (!line) return null;
  const series = line.series.filter((s) => usable(s) && (state.point === '*' || s.point === state.point));
  if (!series.length) return null;
  const best = series.reduce((a, b) => (b.impact > a.impact ? b : a));
  return { series, impact: best.impact, max: Math.max(...series.map((s) => s.max)), samples: line.samples, experiments: line.experiments };
}

function displayName(loc) {
  const info = state.data.sources[loc] || {};
  const [file, line] = splitLoc(loc);
  const base = file.split('/').pop();
  if (info.func) return { title: (info.package && info.package !== 'main' ? info.package + '.' : '') + info.func, file, line, base, info };
  return { title: `${base}:${line}`, file, line, base, info };
}
function splitLoc(loc) {
  const i = loc.lastIndexOf(':');
  return i < 0 ? [loc, ''] : [loc.slice(0, i), loc.slice(i + 1)];
}
function shortPath(file, info) {
  if (info.scope === 'dep' && info.module) {
    const i = file.indexOf(info.module.replace(/[A-Z]/g, (c) => '!' + c.toLowerCase()));
    if (i >= 0) return info.module + file.slice(i + info.module.length).replace(/^[^/]*/, '');
  }
  const src = file.lastIndexOf('/src/');
  if (info.scope === 'go' && src >= 0) return file.slice(src + 5);
  return file.split('/').slice(-3).join('/');
}

function buildRows() {
  const [A, B] = state.data.profiles;
  const byLoc = (p) => new Map(p.lines.map((l) => [l.location, l]));
  const a = byLoc(A);
  const b = B ? byLoc(B) : new Map();
  const locs = new Set([...a.keys(), ...b.keys()]);
  const q = state.query.trim().toLowerCase();
  const rows = [];
  const scopeCounts = {};
  for (const loc of locs) {
    const ma = metric(a.get(loc));
    const mb = B ? metric(b.get(loc)) : null;
    if (!ma && !mb) continue;
    const name = displayName(loc);
    const scope = name.info.scope || 'app';
    scopeCounts[scope] = (scopeCounts[scope] || 0) + 1;
    if (!state.scopes.has(scope)) continue;
    if (q) {
      const hay = [loc, name.title, name.info.package, name.info.module].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const main = B ? mb || ma : ma;
    rows.push({
      loc, name, a: ma, b: mb, main,
      change: B && ma && mb ? mb.impact - ma.impact : null,
      samples: (a.get(loc)?.samples || 0) + (b.get(loc)?.samples || 0),
    });
  }
  const key = {
    impact: (r) => (compare() ? (r.b ? r.b.impact : -Infinity) : r.main.impact),
    max: (r) => r.main.max,
    samples: (r) => r.samples,
    change: (r) => (r.change == null ? -Infinity : Math.abs(r.change)),
  }[state.sort] || ((r) => r.main.impact);
  rows.sort((x, y) => key(y) - key(x) || x.loc.localeCompare(y.loc));
  state.rows = rows;
  state.scopeCounts = scopeCounts;
}

// ---------- controls ----------

function renderControls() {
  const pts = allPoints();
  const sel = $('point');
  sel.innerHTML = '';
  if (!compare() && pts.length > 1) el('option', { value: '*', text: 'All progress points' }, sel);
  for (const p of pts) el('option', { value: p.name, text: `${p.name} (${p.kind})` }, sel);
  if (state.point == null || ![...sel.options].some((o) => o.value === state.point)) {
    state.point = sel.options[0]?.value ?? '*';
  }
  sel.value = state.point;

  const sorts = compare() ? SORTS_COMPARE : SORTS_SINGLE;
  $('sort').innerHTML = '';
  for (const [v, t] of sorts) el('option', { value: v, text: t }, $('sort'));
  if (!sorts.some(([v]) => v === state.sort)) state.sort = 'impact';
  $('sort').value = state.sort;

  $('minPoints').value = state.minPoints;
  renderScopes();
}

function renderScopes() {
  const fs = $('scopes');
  fs.querySelectorAll('.chip').forEach((c) => c.remove());
  for (const s of SCOPES) {
    const n = state.scopeCounts?.[s.id] || 0;
    if (!n && !state.scopes.has(s.id)) continue;
    const lab = el('label', { class: 'chip' }, fs);
    const box = el('input', { type: 'checkbox', value: s.id }, lab);
    box.checked = state.scopes.has(s.id);
    const span = el('span', {}, lab);
    span.append(s.label + ' ');
    el('span', { class: 'n', text: n }, span);
  }
}

function wireControls() {
  $('controls').addEventListener('submit', (e) => e.preventDefault());
  $('point').addEventListener('change', (e) => { state.point = e.target.value; update(); });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; update(); });
  $('minPoints').addEventListener('change', (e) => {
    state.minPoints = Math.max(2, Math.min(21, parseInt(e.target.value, 10) || 3));
    update();
  });
  $('query').addEventListener('input', (e) => { state.query = e.target.value; update(); });
  $('scopes').addEventListener('change', (e) => {
    if (e.target.checked) state.scopes.add(e.target.value);
    else state.scopes.delete(e.target.value);
    update();
  });
  $('rows').addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (row) select(row.dataset.loc);
  });
  $('rows').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = state.rows.findIndex((r) => r.loc === state.selected);
    const next = state.rows[Math.max(0, Math.min(state.rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) select(next.loc, true);
  });
  $('theme').addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    localStorage.setItem('cozgo-theme', root.dataset.theme);
    themeLabel();
  });
  $('learn').addEventListener('click', () => setLearn(!state.learn));
  $('tourBtn').addEventListener('click', () => startTour(tourSteps()));
  $('welcomeTour').addEventListener('click', () => { dismissWelcome(); startTour(tourSteps()); });
  $('welcomeLearn').addEventListener('click', () => { dismissWelcome(); setLearn(true); });
  $('welcomeClose').addEventListener('click', dismissWelcome);
  let t;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(renderDetail, 100); });
}

function themeLabel() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('theme').textContent = dark ? 'Light mode' : 'Dark mode';
}

function select(loc, scroll) {
  state.selected = loc;
  history.replaceState(null, '', '#' + encodeURIComponent(loc));
  for (const r of $('rows').children) r.setAttribute('aria-selected', r.dataset.loc === loc ? 'true' : 'false');
  if (scroll) $('rows').querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: 'nearest' });
  renderDetail();
}

// ---------- header ----------

function renderHeader() {
  const files = $('files');
  files.innerHTML = '';
  state.data.profiles.forEach((p, i) => {
    const f = el('div', { class: 'file' }, files);
    if (compare()) {
      const k = el('span', { class: 'key' }, f);
      k.style.color = color(i);
      el('span', { text: i === 0 ? 'Before' : 'After' }, f);
    }
    el('span', { class: 'name', text: p.name }, f);
    el('span', { class: 'term', 'data-hint': 'runs', tabindex: 0, text: `${num(p.experiments)} experiments · ${p.runs} run${p.runs === 1 ? '' : 's'} · ${dur(p.runtimeNs)}` }, f);
  });
  const warnings = state.data.profiles.flatMap((p) => (p.warnings || []).map((w) => `${p.name}: ${w}`));
  $('warnings').hidden = !warnings.length;
  $('warnings').innerHTML = warnings.map((w) => `<p>${esc(w)}</p>`).join('');
}

// ---------- ranked list ----------

function renderList() {
  document.body.classList.toggle('compare', compare());
  const timeCols = compare() && timeView();
  $('listHead').innerHTML = timeCols
    ? '<span>#</span><span>Line</span><span><span class="term" data-hint="curve" tabindex="0">Curves</span></span><span class="num"><span class="term" data-hint="cost" tabindex="0">Costs</span></span><span class="num"><span class="term" data-hint="costChange" tabindex="0">Change</span></span>'
    : compare()
    ? '<span>#</span><span>Line</span><span><span class="term" data-hint="curve" tabindex="0">Curves</span></span><span class="num"><span class="term" data-hint="impact" tabindex="0">Impact</span></span><span class="num"><span class="term" data-hint="change" tabindex="0">Change</span></span>'
    : '<span>#</span><span>Line</span><span><span class="term" data-hint="curve" tabindex="0">Curve</span></span><span class="num"><span class="term" data-hint="impact" tabindex="0">Impact</span></span><span class="num"><span class="term" data-hint="max" tabindex="0">Max</span></span>';

  const rows = $('rows');
  rows.innerHTML = '';
  if (!state.rows.length) {
    el('div', { class: 'empty', text: 'No lines match. Lower “Min points”, show more scopes, or clear the filter.' }, rows);
    return;
  }
  // One y-scale for every sparkline, so curve heights compare across rows.
  const ys = state.rows.flatMap((r) => sparkCurves(r).flatMap(([s, , run]) => s.measurements.map((m) => plotValue(run, s.point, m))));
  const yDom = timeView() ? [0, Math.max(1, ...ys)] : [Math.min(0, ...ys), Math.max(0.01, ...ys)];

  state.rows.forEach((r, i) => {
    const row = el('div', { class: 'row', role: 'option', 'data-loc': r.loc, 'aria-selected': r.loc === state.selected ? 'true' : 'false' }, rows);
    el('span', { class: 'rank', text: i + 1 }, row);
    const where = el('div', { class: 'where' }, row);
    const fn = el('div', { class: 'fn', text: r.name.title }, where);
    const scope = r.name.info.scope;
    if (scope && scope !== 'app') el('span', { class: 'badge', text: scope === 'dep' ? 'dep' : scope === 'go' ? 'Go' : 'C', 'data-hint': scope === 'c' ? null : scope }, fn);
    const loc = el('div', { class: 'loc', title: r.loc }, where);
    el('bdi', { text: `${shortPath(r.name.file, r.name.info)}:${r.name.line}` }, loc);
    row.appendChild(sparkline(r, yDom));
    if (timeCols) {
      const c0 = lineCost(r.a, 0), c1 = lineCost(r.b, 1);
      el('span', { class: 'num', text: r.b ? fmtTime(c1) : '—' }, row);
      el('span', { class: 'num', text: r.a && r.b ? (c1 - c0 >= 0 ? '+' : '−') + fmtTime(Math.abs(c1 - c0)) : r.b ? 'new' : 'gone' }, row);
      row.setAttribute('aria-label', `${r.name.title}, costs ${fmtTime(c1)} per unit`);
      return;
    }
    el('span', { class: 'num', text: pct(r.main.impact) }, row);
    if (compare()) {
      // Neutral: a line losing impact after an optimization is usually the point.
      el('span', { class: 'num', text: r.change == null ? (r.b ? 'new' : 'gone') : pct(r.change) }, row);
    } else {
      el('span', { class: 'num', text: pct(r.main.max) }, row);
    }
    row.setAttribute('aria-label', `${r.name.title}, impact ${pct(r.main.impact)}`);
  });
}

// [series, color slot, run index] for a row's sparkline.
function sparkCurves(r) {
  return compare()
    ? [[r.a, 0], [r.b, 1]].filter(([m]) => m).map(([m, i]) => [m.series[0], i, i])
    : r.main.series.map((s) => [s, pointSlot(s.point), 0]);
}

function sparkline(r, [y0, y1]) {
  const w = 132, h = 32, pad = 3;
  const svg = el('svg', { class: 'spark', width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' });
  const x = (v) => pad + v * (w - 2 * pad);
  const y = (v) => h - pad - ((v - y0) / (y1 - y0)) * (h - 2 * pad);
  el('line', { x1: pad, x2: w - pad, y1: y(0), y2: y(0), stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
  for (const [s, slot, run] of sparkCurves(r)) {
    const d = s.measurements.map((m, j) => `${j ? 'L' : 'M'}${x(m.speedup).toFixed(1)},${y(plotValue(run, s.point, m)).toFixed(1)}`).join('');
    el('path', { d, fill: 'none', stroke: color(slot), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
  }
  return svg;
}

// ---------- detail ----------

function curvesFor(row) {
  if (compare()) {
    return [[row.a, 0, 'Before'], [row.b, 1, 'After']]
      .filter(([m]) => m)
      .map(([m, slot, label]) => ({ label, slot, run: slot, series: m.series[0] }));
  }
  return row.main.series.map((s) => ({ label: s.point, slot: pointSlot(s.point), run: 0, series: s }));
}

function renderDetail() {
  const d = $('detail');
  const row = state.rows.find((r) => r.loc === state.selected);
  d.innerHTML = '';
  if (!row) {
    helpText(d);
    return;
  }
  const { name } = row;
  const h = el('h1', { text: name.title }, d);
  if (name.info.scope === 'dep' && name.info.module) el('span', { class: 'badge', text: name.info.module, 'data-hint': 'dep', tabindex: 0 }, h);
  if (name.info.scope === 'go') el('span', { class: 'badge', text: 'Go runtime/stdlib', 'data-hint': 'go', tabindex: 0 }, h);
  el('div', { class: 'path', text: row.loc }, d);

  const tiles = el('div', { class: 'tiles' }, d);
  const tile = (label, value, delta) => {
    const t = el('div', { class: 'tile' }, tiles);
    const key = { Impact: 'impact', 'Max speedup': 'max', Experiments: 'experiments', Samples: 'samples' }[label] || 'baseline';
    el('span', { class: 'label term', text: label, 'data-hint': key, tabindex: 0 }, el('div', {}, t));
    el('div', { class: 'value', text: value }, t);
    if (delta) el('div', { class: 'delta ' + (delta.cls || ''), text: delta.text }, t);
  };
  const m = row.main;
  if (compare() && row.a && row.b) {
    const ch = (b, a) => ({ text: `${pct(b - a)} vs before` });
    tile('Impact', pct(row.b.impact), ch(row.b.impact, row.a.impact));
    tile('Max speedup', pct(row.b.max), ch(row.b.max, row.a.max));
  } else {
    tile('Impact', pct(m.impact));
    tile('Max speedup', pct(m.max));
  }
  if (timeAvailable()) {
    const unit = pointKind(state.point) === 'latency' ? 'Latency' : `Time per ${state.point}`;
    const now = baselineOf(compare() ? 1 : 0, state.point);
    tile(unit, fmtTime(now), compare() ? { text: `${fmtTime(baselineOf(0, state.point))} before` } : null);
  }
  tile('Experiments', num(compare() ? (row.a?.experiments || 0) + (row.b?.experiments || 0) : m.experiments));
  tile('Samples', num(row.samples));
  const verdictSlot = el('div', {}, d);

  // Chart card
  const card = el('div', { class: 'card' }, d);
  const pt = state.point === '*' ? 'each progress point' : `“${state.point}”`;
  const head = el('div', { class: 'card-head' }, card);
  const titles = el('div', {}, head);
  el('h2', { text: timeView() ? 'Estimated time if this line were faster' : 'Causal speedup' }, titles);
  el('p', {
    class: 'sub',
    text: timeView()
      ? `Estimated ${unitPhrase(state.point)} as this line is made faster. Lower is faster, and runs share one scale.`
      : `How much ${pt} would speed up if this line were made faster, relative to this run’s own speed.`,
  }, titles);
  if (timeAvailable()) {
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Chart units' }, head);
    for (const [v, label, hint] of [['time', 'Time', 'timeView'], ['percent', 'Speedup %', 'percentView']]) {
      const b = el('button', { type: 'button', 'data-hint': hint, 'aria-pressed': (v === 'time') === timeView() ? 'true' : 'false', text: label }, seg);
      b.addEventListener('click', () => { state.view = v; renderList(); renderDetail(); });
    }
  }
  const curves = curvesFor(row);
  if (curves.length > 1) {
    const lg = el('div', { class: 'legend' }, card);
    for (const c of curves) {
      const s = el('span', {}, lg);
      const k = el('span', { class: 'key' }, s);
      k.style.color = color(c.slot);
      s.append(c.label);
    }
  }
  const chartBox = el('div', { class: 'chart' }, card);
  drawChart(chartBox, curves);
  const toggle = el('button', { class: 'ghost table-toggle', type: 'button', text: state.showTable ? 'Hide data table' : 'Show data table', 'aria-expanded': state.showTable }, card);
  toggle.addEventListener('click', () => { state.showTable = !state.showTable; renderDetail(); });
  if (state.showTable) dataTable(card, curves);

  if (state.learn) {
    const card = explainCard(d, row);
    const pill = el('button', { class: 'verdict', type: 'button' }, verdictSlot);
    pill.append(card.verdicts.join(' · ') + ' ');
    el('span', { 'aria-hidden': 'true', text: '↓' }, pill);
    pill.addEventListener('click', () => card.box.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  // Source card
  const src = el('div', { class: 'card' }, d);
  el('h2', { text: 'Source' }, src);
  const sub = el('p', { class: 'sub', text: 'Loading…' }, src);
  loadSource(row.loc, src, sub);

  helpText(d);
}

function pointKind(name) {
  return allPoints().find((p) => p.name === name)?.kind;
}

function explainCard(parent, row) {
  const box = el('div', { class: 'card explain' }, parent);
  el('div', { class: 'eyebrow', text: 'Learning mode' }, box);
  const verdicts = [];
  const add = (reading) => {
    verdicts.push(reading.verdict);
    el('h2', { text: reading.verdict }, box);
    for (const t of reading.text) el('p', { text: t }, box);
  };
  const name = row.name.info.func ? `${row.name.title} (line ${row.name.line})` : row.name.title;
  if (compare()) {
    const pt = state.point;
    add(readChange({
      name,
      before: row.a,
      after: row.b,
      unit: pointKind(pt) === 'latency' ? `each “${pt}” transaction` : `each “${pt}”`,
      baselines: [baselineOf(0, pt), baselineOf(1, pt)],
      fmtTime,
      timeShown: timeView(),
    }));
  }
  const m = compare() ? row.b || row.a : row.main;
  const series = m.series.reduce((a, b) => (b.impact > a.impact ? b : a));
  const byImpact = [...state.rows].sort((x, y) => y.main.impact - x.main.impact);
  const bySamples = [...state.rows].sort((x, y) => y.samples - x.samples);
  add(readCurve({
    series,
    name,
    kind: pointKind(series.point),
    rank: byImpact.findIndex((r) => r.loc === row.loc) + 1,
    total: state.rows.length,
    samples: row.samples,
    samplesRank: bySamples.findIndex((r) => r.loc === row.loc) + 1,
    experiments: m.experiments,
  }));
  if (state.point === '*' && m.series.length > 1) {
    el('p', { class: 'note', text: `This reading uses “${series.point}”, the progress point this line affects most. Pick a progress point above to read another.` }, box);
  }
  return { box, verdicts };
}

function tourSteps() {
  const top = state.rows[0];
  const pts = allPoints();
  const steps = [
    {
      title: 'What “faster” means',
      target: () => $('point').closest('label'),
      text: [
        'Coz needs to know what progress looks like. You mark it in code: NamedProgress counts finished work (throughput), Begin and End time each transaction (latency).',
        `This profile has ${pts.length} progress point${pts.length === 1 ? '' : 's'}: ${pts.map((p) => `${p.name} (${p.kind})`).join(', ')}.`,
      ],
    },
    {
      title: 'Lines ranked by payoff',
      target: () => $('rows').querySelector('.row'),
      text: [
        'Coz picks a line, pretends it is faster, and measures how much the program speeds up. It repeats this thousands of times for many lines.',
        top ? `The top line, ${top.name.title}, gives the biggest average speedup (+${(top.main.impact * 100).toFixed(1)}% impact). The tiny curves share one scale, so taller means more payoff.` : '',
      ].filter(Boolean),
    },
    {
      title: 'The causal curve',
      target: () => document.querySelector('.chart svg'),
      text: [
        'Across: how much faster Coz made the line. Up: how much faster the program got. Hover to see each measurement and how many experiments back it.',
        'Steep means the line is on the critical path. Flat means it is not, however busy it looks. Below zero means speeding it up hurts, usually because of contention.',
      ],
    },
    {
      title: 'Impact is not the same as hot',
      target: () => document.querySelector('.tiles'),
      text: [
        'Samples count how often a line was running: what a regular profiler shows. Impact is what Coz measured: what optimizing the line would actually buy.',
        'Sort by Samples to see how differently a sampling profiler would rank the same lines.',
      ],
    },
    {
      title: 'Your code, dependencies, or Go',
      target: () => $('scopes'),
      text: [
        'Go programs spend time in the runtime too: allocation, scheduling, channel and lock waits. Those lines show what your code triggers. Filter them in or out here.',
      ],
    },
    {
      title: 'Source',
      target: () => document.querySelector('.code') || [...document.querySelectorAll('.card h2')].find((h) => h.textContent === 'Source')?.parentElement,
      text: ['The code around the selected line, from your machine. If it is not found, start the viewer with -src or -map to say where the sources live.'],
    },
  ];
  if (compare()) {
    steps.push({
      title: 'Comparing runs',
      target: () => $('listHead').querySelector('[data-hint="change"]'),
      text: [
        'Change is the newer run’s impact minus the older one’s. After an optimization, the line you sped up usually drops: it has less left to give.',
        'Lines that rise now account for a bigger share of what is left, so they are candidates for the next round.',
        'Percentages are relative to each run’s own speed, which is why a line can drop even though the program got faster. The chart’s Time view puts both runs on one scale.',
      ],
    });
  }
  steps.push({
    title: 'Keep the explanations',
    target: () => $('learn'),
    text: ['Learning mode adds a plain-language reading next to every curve. Dotted underlines anywhere explain a term on hover.'],
  });
  return steps;
}

function setLearn(on) {
  if (on) dismissWelcome();
  state.learn = on;
  localStorage.setItem('cozgo-learn', on ? '1' : '0');
  $('learn').setAttribute('aria-pressed', on ? 'true' : 'false');
  renderDetail();
}

function dismissWelcome() {
  $('welcome').hidden = true;
  localStorage.setItem('cozgo-welcomed', '1');
}

function helpText(parent) {
  const p = el('div', { class: 'card help' }, parent);
  p.innerHTML = `
    <h2>Reading a causal profile</h2>
    <p>Coz virtually speeds up one line at a time and measures how the program's progress points respond.
    Each curve plots <b>line speedup</b> (x) against <b>program speedup</b> (y).</p>
    <p><b>A steep curve</b> means optimizing that line pays off directly. <b>A flat curve</b> means it is not
    on the critical path, however hot it looks in a sampling profiler. <b>A curve that drops below zero</b>
    usually means contention: making that code faster makes something else wait more.</p>
    <p><b>Impact</b> is the average program speedup across the line speedups Coz tested (the area under
    the curve divided by its width), which is how Coz ranks lines.</p>`;
}

async function loadSource(loc, card, sub) {
  try {
    const r = await fetch('api/source?loc=' + encodeURIComponent(loc) + '&context=8');
    const s = await r.json();
    if (state.selected !== loc) return;
    if (!s.found) {
      sub.textContent = 'Source file not found on this machine. Pass -src <dir> or -map from=to if the profile was recorded elsewhere.';
      return;
    }
    sub.textContent = s.path;
    const pre = el('pre', { class: 'code' }, card);
    s.lines.forEach((text, i) => {
      const n = s.start + i;
      const div = el('div', { class: n === s.line ? 'hl' : '' }, pre);
      el('span', { class: 'ln', text: n }, div);
      el('span', { text: text.replace(/\t/g, '    ') || ' ' }, div);
    });
    const hl = pre.querySelector('.hl');
    if (hl) pre.scrollTop = hl.offsetTop - pre.clientHeight / 2;
  } catch (e) {
    sub.textContent = 'Could not load source: ' + e.message;
  }
}

function dataTable(parent, curves) {
  const t = el('table', { class: 'data' }, parent);
  const head = el('tr', {}, el('thead', {}, t));
  el('th', { text: 'Line speedup' }, head);
  for (const c of curves) el('th', { text: `${c.label}: ${timeView() ? unitPhrase(c.series.point) : 'program speedup'} (experiments)` }, head);
  const xs = [...new Set(curves.flatMap((c) => c.series.measurements.map((m) => m.speedup)))].sort((a, b) => a - b);
  const body = el('tbody', {}, t);
  for (const x of xs) {
    const tr = el('tr', {}, body);
    el('td', { text: pct(x, false) }, tr);
    for (const c of curves) {
      const m = c.series.measurements.find((m) => m.speedup === x);
      const v = m && (timeView() ? fmtTime(plotValue(c.run, c.series.point, m)) : pct(m.programSpeedup));
      el('td', { text: m ? `${v} (${m.experiments})` : '—' }, tr);
    }
  }
}

// ---------- main chart ----------

function tickLabel(t) {
  const v = +(Math.abs(t) * 100).toFixed(1);
  return (t < 0 && v ? '−' : '') + v + '%';
}

function niceTicks(lo, hi, count = 5) {
  const span = hi - lo;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(10));
  return { ticks, lo: Math.min(lo, ticks[0]), hi: Math.max(hi, ticks[ticks.length - 1]) };
}

function drawChart(box, curves) {
  const W = Math.max(320, box.clientWidth || 640);
  const H = 300;
  const M = { l: 52, r: 16, t: 10, b: 44 };
  const time = timeView();
  const val = (c, m) => plotValue(c.run, c.series.point, m);
  const ys = curves.flatMap((c) => c.series.measurements.map((m) => val(c, m)));
  let lo = Math.min(0, ...ys), hi = Math.max(time ? 1 : 0.02, ...ys);
  const padY = (hi - lo) * 0.08;
  const yt = niceTicks(lo - (lo < 0 ? padY : 0), hi + padY);
  const yLabel = time ? fmtTime : tickLabel;
  lo = yt.lo; hi = yt.hi;
  const x = (v) => M.l + v * (W - M.l - M.r);
  const y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img',
    'aria-label': `${time ? 'Estimated time' : 'Program speedup'} versus line speedup. Use “Show data table” for the values.` }, box);
  for (const t of yt.ticks) {
    el('line', { class: t === 0 ? 'zero' : 'grid', x1: M.l, x2: W - M.r, y1: y(t), y2: y(t) }, svg);
    el('text', { x: M.l - 8, y: y(t) + 4, 'text-anchor': 'end', text: yLabel(t) }, svg);
  }
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    el('text', { x: x(t), y: H - M.b + 18, 'text-anchor': t === 0 ? 'start' : t === 1 ? 'end' : 'middle', text: `${t * 100}%` }, svg);
  }
  el('text', { class: 'axis-title term', 'data-hint': 'lineSpeedup', x: (M.l + W - M.r) / 2, y: H - 6, 'text-anchor': 'middle', text: 'Line speedup' }, svg);
  el('text', { class: 'axis-title term', 'data-hint': time ? 'timeView' : 'programSpeedup', x: -(M.t + H - M.b) / 2, y: 13, transform: 'rotate(-90)', 'text-anchor': 'middle', text: time ? (pointKind(curves[0].series.point) === 'latency' ? 'Latency' : 'Time per unit') : 'Program speedup' }, svg);


  for (const c of curves) {
    const ms = c.series.measurements;
    const d = ms.map((m, j) => `${j ? 'L' : 'M'}${x(m.speedup).toFixed(1)},${y(val(c, m)).toFixed(1)}`).join('');
    el('path', { class: 'series', d, stroke: color(c.slot) }, svg);
  }
  for (const c of curves) {
    for (const m of c.series.measurements) {
      el('circle', { class: 'marker', cx: x(m.speedup), cy: y(val(c, m)), r: 4, fill: color(c.slot) }, svg);
    }
  }
  // Direct label at the end of each curve when there are few and they sit apart.
  if (curves.length > 1 && curves.length <= 4) {
    const ends = curves.map((c) => { const m = c.series.measurements.at(-1); return { c, y: y(val(c, m)) }; }).sort((a, b) => a.y - b.y);
    const apart = ends.every((e, i) => i === 0 || e.y - ends[i - 1].y > 14);
    if (apart) for (const e of ends) {
      el('text', { x: W - M.r - 6, y: e.y - 8, 'text-anchor': 'end', text: e.c.label }, svg);
    }
  }

  // Hover: crosshair snapped to the nearest tested speedup, tooltip per curve.
  const xs = [...new Set(curves.flatMap((c) => c.series.measurements.map((m) => m.speedup)))].sort((a, b) => a - b);
  const cross = el('line', { class: 'cross', y1: M.t, y2: H - M.b, visibility: 'hidden' }, svg);
  const hit = el('rect', { class: 'hit', x: M.l - 8, y: 0, width: W - M.l - M.r + 16, height: H - M.b }, svg);
  const tip = $('tooltip');
  hit.addEventListener('pointermove', (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const v = (px - M.l) / (W - M.l - M.r);
    const near = xs.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), xs[0]);
    cross.setAttribute('x1', x(near));
    cross.setAttribute('x2', x(near));
    cross.setAttribute('visibility', 'visible');
    let html = `<div class="t">Line sped up by ${pct(near, false)}</div>`;
    for (const c of curves) {
      const m = c.series.measurements.find((m) => m.speedup === near);
      html += `<div class="r"><span><span class="key" data-slot="${c.slot}"></span>${esc(c.label)}</span>` +
        `<span class="v">${m ? (time ? fmtTime(val(c, m)) : pct(m.programSpeedup)) : '—'}</span></div>`;
      if (m && time) {
        const saved = baselineOf(c.run, c.series.point) - val(c, m);
        html += `<div class="r"><span></span><span>${saved >= 0 ? 'saves' : 'costs'} ${fmtTime(Math.abs(saved))} (${pct(m.programSpeedup)})</span></div>`;
      }
      if (m) html += `<div class="r"><span></span><span>${m.experiments} experiment${m.experiments === 1 ? '' : 's'}</span></div>`;
    }
    tip.innerHTML = html;
    tip.querySelectorAll('[data-slot]').forEach((k) => { k.style.color = color(+k.dataset.slot); });
    tip.hidden = false;
    const tx = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14);
    tip.style.left = tx + 'px';
    tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + 'px';
  });
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}

// ---------- lifecycle ----------

function update() {
  buildRows();
  renderScopes();
  renderList();
  if (!state.rows.some((r) => r.loc === state.selected)) state.selected = state.rows[0]?.loc ?? null;
  for (const r of $('rows').children) if (r.dataset.loc) r.setAttribute('aria-selected', r.dataset.loc === state.selected ? 'true' : 'false');
  renderDetail();
}

async function load() {
  const r = await fetch('api/data');
  if (!r.ok) throw new Error(await r.text());
  state.data = await r.json();
  renderHeader();
  buildRows();
  renderControls();
  update();
}

async function poll() {
  try {
    const r = await fetch('api/version');
    const v = await r.json();
    $('live').hidden = false;
    if (v.version !== state.data.version) {
      await load();
      $('live').classList.remove('pulse');
      void $('live').offsetWidth;
      $('live').classList.add('pulse');
    }
  } catch {
    $('live').hidden = true;
  }
  setTimeout(poll, 2000);
}

(async function main() {
  const theme = localStorage.getItem('cozgo-theme');
  if (theme) document.documentElement.dataset.theme = theme;
  state.selected = decodeURIComponent(location.hash.slice(1)) || null;
  wireControls();
  initHints();
  themeLabel();
  $('learn').setAttribute('aria-pressed', state.learn ? 'true' : 'false');
  if (!localStorage.getItem('cozgo-welcomed')) $('welcome').hidden = false;
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeLabel);
  try {
    await load();
  } catch (e) {
    $('detail').textContent = 'Could not load the profile: ' + e.message;
    return;
  }
  setTimeout(poll, 2000);
})();
