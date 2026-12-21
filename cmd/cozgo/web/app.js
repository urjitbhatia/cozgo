// cozgo causal-profile viewer. No dependencies; served by `cozgo view`.
//
// One profile: lines ranked by how much faster the program would get if each
// were sped up (Coz's causal curves).
// Two profiles: what changed between them, in time per unit of progress, and
// which lines it came from. Coz's curves move to a "Room left to improve" tab,
// because they are relative to each run's own speed and do not compare across
// runs.

import { initHints, readCurve, readLineChange, startTour, share } from './learn.js';
import { renderGuide } from './guide.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const SCOPES = [
  { id: 'app', label: 'Your code' },
  { id: 'dep', label: 'Dependencies' },
  { id: 'go', label: 'Go runtime & stdlib' },
  { id: 'c', label: 'C/C++' },
];
const SORTS_SINGLE = [['impact', 'Payoff (average)'], ['max', 'Best case'], ['samples', 'Samples']];
const SORTS_COMPARE = [['saved', 'Time saved'], ['after', 'Time after'], ['next', 'Room left to improve']];
// Below this many experiments a line's numbers are mostly noise.
const FEW = 30;

const state = {
  data: null,
  point: null, // progress point name, or '*' for all (single profile only)
  scopes: new Set(['app', 'dep', 'go']),
  minPoints: 3,
  sort: null,
  query: '',
  selected: null,
  showTable: false,
  tab: 'changed', // compare detail: 'changed' or 'next'
  showBefore: false,
  learn: localStorage.getItem('cozgo-learn') === '1',
  rows: [], // in display order
  groups: [], // compare: rows grouped by function
  noisy: [], // compare: rows with too few measurements
  collapsed: new Set(),
  showNoisy: false,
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
function fmtTime(ns) {
  if (ns == null || !isFinite(ns)) return '—';
  const a = Math.abs(ns);
  const [v, u] = a >= 1e9 ? [ns / 1e9, 's'] : a >= 1e6 ? [ns / 1e6, 'ms'] : a >= 1e3 ? [ns / 1e3, 'µs'] : [ns, 'ns'];
  return `${+v.toPrecision(Math.abs(v) >= 100 ? 3 : 2)} ${u}`;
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

// ---------- data shaping ----------

function allPoints() {
  const seen = new Map();
  for (const p of state.data.profiles) for (const pt of p.points) if (!seen.has(pt.name)) seen.set(pt.name, pt);
  return [...seen.values()];
}
// Colors follow the progress point, never its rank.
function pointSlot(name) { return allPoints().findIndex((p) => p.name === name); }
function pointKind(name) { return allPoints().find((p) => p.name === name)?.kind; }

// Baseline time per unit of progress for a point in profile i (0 if unknown).
function baselineOf(i, point) {
  return state.data.profiles[i]?.points.find((p) => p.name === point)?.baselineNs || 0;
}
// Times are only known for one progress point with a baseline in every run.
function timeKnown() {
  return state.point !== '*' && state.data.profiles.every((_, i) => baselineOf(i, state.point) > 0);
}

// Words for the selected progress point.
function unitWords(point = state.point) {
  return pointKind(point) === 'latency'
    ? { each: `each ${point}`, per: `per ${point}`, short: point }
    : { each: `each unit of ${point}`, per: `per unit of ${point}`, short: `unit of ${point}` };
}

function usable(series) { return series && series.measurements.length >= state.minPoints; }

// The curve(s) of a line that pass the current filters, and its headline numbers.
function metric(line) {
  if (!line) return null;
  const series = line.series.filter((s) => usable(s) && (state.point === '*' || s.point === state.point));
  if (!series.length) return null;
  const best = series.reduce((a, b) => (b.impact > a.impact ? b : a));
  return { series, impact: best.impact, max: Math.max(...series.map((s) => s.max)), samples: line.samples, experiments: line.experiments };
}

// Estimated time a line costs per unit of progress in run i: its share of
// the time, fitted from its whole curve, times the run's time per unit.
function costOf(m, run) {
  if (!m || !timeKnown()) return null;
  return baselineOf(run, state.point) * share(m.series[0]);
}

function displayName(loc) {
  const info = state.data.sources[loc] || {};
  const [file, line] = splitLoc(loc);
  const base = file.split('/').pop();
  const func = info.func ? (info.package && info.package !== 'main' ? info.package + '.' : '') + info.func : null;
  return { title: func || `${base}:${line}`, func, file, line, base, info };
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

// "≈ same" when a change is within what Coz's noise allows.
function sameCost(c0, c1) {
  return Math.abs(c1 - c0) < Math.max(0.12 * Math.max(c0, c1), 0.01 * baselineOf(0, state.point));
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
    const row = { loc, name, a: ma, b: mb, main: B ? mb || ma : ma, samples: (a.get(loc)?.samples || 0) + (b.get(loc)?.samples || 0) };
    if (B) {
      row.c0 = costOf(ma, 0);
      row.c1 = costOf(mb, 1);
      row.noisy = !ma || !mb || ma.experiments < FEW || mb.experiments < FEW;
    } else {
      row.noisy = ma.experiments < FEW;
    }
    rows.push(row);
  }
  state.scopeCounts = scopeCounts;

  if (!B) {
    const key = { impact: (r) => r.main.impact, max: (r) => r.main.max, samples: (r) => r.samples }[state.sort] || ((r) => r.main.impact);
    // Noisy lines go last, whatever the sort.
    rows.sort((x, y) => (x.noisy - y.noisy) || key(y) - key(x) || x.loc.localeCompare(y.loc));
    state.rows = rows;
    return;
  }

  // Compare: lines with enough data, grouped by function; the rest set aside.
  const timed = timeKnown();
  const sort = timed ? state.sort : 'next';
  const key = {
    saved: (r) => r.c0 - r.c1,
    after: (r) => r.c1,
    next: (r) => r.b?.impact ?? -Infinity,
  }[sort];
  const good = rows.filter((r) => !r.noisy);
  state.noisy = rows.filter((r) => r.noisy).sort((x, y) => (y.b?.experiments || 0) - (x.b?.experiments || 0));
  const groups = new Map();
  for (const r of good) {
    const k = r.name.func || r.name.file;
    if (!groups.has(k)) groups.set(k, { key: k, title: r.name.func || r.name.base, info: r.name.info, rows: [] });
    groups.get(k).rows.push(r);
  }
  for (const g of groups.values()) {
    g.rows.sort((x, y) => key(y) - key(x) || x.loc.localeCompare(y.loc));
    g.c0 = g.rows.reduce((s, r) => s + (r.c0 || 0), 0);
    g.c1 = g.rows.reduce((s, r) => s + (r.c1 || 0), 0);
    g.sortKey = sort === 'saved' ? g.c0 - g.c1 : sort === 'after' ? g.c1 : Math.max(...g.rows.map(key));
  }
  state.groups = [...groups.values()].sort((x, y) => y.sortKey - x.sortKey || x.key.localeCompare(y.key));
  state.rows = [
    ...state.groups.flatMap((g) => (state.collapsed.has(g.key) ? [] : g.rows)),
    ...(state.showNoisy ? state.noisy : []),
  ];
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
  if (!sorts.some(([v]) => v === state.sort)) state.sort = sorts[0][0];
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
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      const k = toggle.dataset.toggle;
      if (k === '\u0000noisy') state.showNoisy = !state.showNoisy;
      else if (state.collapsed.has(k)) state.collapsed.delete(k);
      else state.collapsed.add(k);
      update();
      return;
    }
    const row = e.target.closest('.row');
    if (row) select(row.dataset.loc);
  });
  $('rows').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    step(e.key === 'ArrowDown' ? 1 : -1);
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
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { refitLabels(); renderDetail(); }, 100); });
  $('guideBtn').addEventListener('click', () => openGuide(true));
  $('compactBtn').addEventListener('click', () => setView('compact', !document.body.classList.contains('compact')));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const focus = document.body.classList.contains('focus');
    if (document.body.classList.contains('guide-open')) {
      if (e.key === 'Escape') openGuide(false);
      return;
    }
    if (e.key === 'Escape' && focus) setView('focus', false);
    else if (e.key === 'f') setView('focus', !focus);
    else if (focus && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'j' || e.key === 'k')) {
      e.preventDefault();
      step(e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1);
    }
  });
}

// openGuide shows or hides the "How it works" page, built from the open
// profile so its examples are the user's own lines.
function openGuide(on) {
  document.body.classList.toggle('guide-open', on);
  $('guide').hidden = !on;
  $('guideBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
  if (!on) {
    $('guideBtn').focus();
    return;
  }
  const ranked = state.rows.filter((r) => (compare() ? r.b : r.main));
  const curveOf = (r) => (compare() ? r.b : r.main);
  const best = [...ranked].sort((a, b) => curveOf(b).impact - curveOf(a).impact)[0];
  const flat = [...ranked].filter((r) => Math.abs(curveOf(r).impact) < 0.01).sort((a, b) => (b.samples || 0) - (a.samples || 0))[0];
  const label = (r) => (r.name.func ? `${r.name.title} (line ${r.name.line})` : r.name.title);
  const s0 = best && curveOf(best).series.reduce((a, b) => (b.impact > a.impact ? b : a));
  renderGuide($('guide'), {
    point: state.point,
    kind: pointKind(state.point),
    profiles: state.data.profiles,
    lineCount: state.rows.length + state.noisy.length,
    top: best ? { name: label(best), series: s0, impact: s0.impact, max: s0.max, experiments: curveOf(best).experiments } : null,
    flat: flat && flat.samples ? { name: label(flat) } : null,
    compare: compare(),
    drawChart,
    pct,
    num,
  }, () => openGuide(false));
  $('guide').scrollTop = 0;
  $('guide').querySelector('button')?.focus();
}

function step(by) {
  const i = state.rows.findIndex((r) => r.loc === state.selected);
  const next = state.rows[Math.max(0, Math.min(state.rows.length - 1, i + by))];
  if (next) select(next.loc, true);
}

// Views: "focus" hides the list so the detail gets the whole window;
// "compact" narrows the list to names and changes, and is remembered.
function setView(name, on) {
  document.body.classList.toggle(name, on);
  if (name === 'compact') {
    localStorage.setItem('cozgo-compact', on ? '1' : '');
    $('compactBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
    $('compactBtn').textContent = on ? 'Full list' : 'Compact';
  }
  refitLabels();
  renderDetail();
}

function themeLabel() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('theme').textContent = dark ? 'Light mode' : 'Dark mode';
}

function select(loc, scroll) {
  state.selected = loc;
  history.replaceState(null, '', '#' + encodeURIComponent(loc));
  for (const r of $('rows').querySelectorAll('.row')) r.setAttribute('aria-selected', r.dataset.loc === loc ? 'true' : 'false');
  if (scroll) $('rows').querySelector(`.row[aria-selected="true"]`)?.scrollIntoView({ block: 'nearest' });
  renderDetail();
}

// ---------- header ----------

function renderHeader() {
  const files = $('files');
  files.innerHTML = '';
  state.data.profiles.forEach((p, i) => {
    const f = el('div', { class: 'file' }, files);
    if (compare()) {
      el('span', { class: `swatch ${i === 0 ? 'before' : 'after'}` }, f);
      el('span', { text: i === 0 ? 'Before' : 'After' }, f);
    }
    el('span', { class: 'name', text: p.name }, f);
    el('span', { class: 'term', 'data-hint': 'runs', tabindex: 0, text: `${num(p.experiments)} experiments · ${p.runs} run${p.runs === 1 ? '' : 's'} · ${dur(p.runtimeNs)}` }, f);
  });
  const warnings = state.data.profiles.flatMap((p) => (p.warnings || []).map((w) => `${p.name}: ${w}`));
  $('warnings').hidden = !warnings.length;
  $('warnings').innerHTML = warnings.map((w) => `<p>${esc(w)}</p>`).join('');
  $('welcomeText').textContent = compare()
    ? 'The summary above the list shows how much faster the program got and which code it came from. The list shows where the time went, line by line.'
    : 'Coz shows which lines would actually speed up your program if you optimized them, which is often not the hottest ones.';
}

// ---------- compare: summary band ----------

// The answer to "what improved?", in one sentence and two bars.
function renderSummary() {
  const box = $('summary');
  box.innerHTML = '';
  box.hidden = !compare();
  if (!compare()) return;
  if (!timeKnown()) {
    el('h2', { class: 'headline', text: 'Before and after' }, box);
    el('p', { class: 'sub', text: `Coz did not record a time for ${state.point} in both runs, so only its relative curves can be compared. See “Room left to improve”.` }, box);
    return;
  }
  const b0 = baselineOf(0, state.point), b1 = baselineOf(1, state.point);
  const u = unitWords();
  const latency = pointKind(state.point) === 'latency';
  const ratio = b0 / b1;
  const same = Math.abs(ratio - 1) < 0.03;
  // The progress point's name is set in the user's code, so it is shown as code
  // and explains itself on hover.
  const rest = same
    ? ` runs at about the same speed: ${fmtTime(b0)} → ${fmtTime(b1)}`
    : latency
      ? ` got ${ratio > 1 ? `${ratio.toFixed(1)}× faster` : `${(1 / ratio).toFixed(1)}× slower`}: ${fmtTime(b0)} → ${fmtTime(b1)}`
      : ` throughput ${ratio > 1 ? `rose ${ratio.toFixed(1)}×` : `fell ${(1 / ratio).toFixed(1)}×`}: one every ${fmtTime(b0)} → one every ${fmtTime(b1)}`;
  const h = el('h2', { class: 'headline' }, box);
  if (latency) h.append('Each ');
  el('code', { class: 'pname term', 'data-hint': latency ? 'pointNameLatency' : 'pointNameThroughput', tabindex: 0, text: state.point }, h);
  h.append(rest + ' ');
  el('span', { class: 'delta-text', text: `(${b1 <= b0 ? '−' : '+'}${fmtTime(Math.abs(b1 - b0))} ${u.per})` }, h);

  // Function totals from every line measured in both runs, whatever the filters.
  const funcs = summaryFunctions();
  const sum0 = funcs.reduce((s, f) => s + f.c0, 0), sum1 = funcs.reduce((s, f) => s + f.c1, 0);
  // Line estimates only add up for mostly sequential work; otherwise show totals.
  const adds = funcs.length && Math.abs(sum0 - b0) <= 0.2 * b0 && Math.abs(sum1 - b1) <= 0.2 * b1;
  const max = Math.max(b0, b1);
  const bars = el('div', { class: 'stack-bars' }, box);
  for (const [i, b, label] of [[0, b0, 'Before'], [1, b1, 'After']]) {
    const row = el('div', { class: 'stack-row' }, bars);
    el('span', { class: 'stack-label', text: label }, row);
    const track = el('div', { class: `stack ${i ? 'after' : 'before'}`, role: 'img' }, row);
    track.style.width = (100 * b / max) + '%';
    const parts = [];
    if (adds) {
      const shown = funcs.slice(0, 4);
      for (const f of shown) parts.push({ name: f.title, v: i ? f.c1 : f.c0 });
      const rest = funcs.slice(4).reduce((s, f) => s + (i ? f.c1 : f.c0), 0);
      if (rest > 0) parts.push({ name: 'other lines', v: rest });
      const left = b - parts.reduce((s, p) => s + p.v, 0);
      if (left > 0.02 * b) parts.push({ name: 'not attributed', v: left, rest: true });
    } else {
      parts.push({ name: 'total', v: b });
    }
    const total = parts.reduce((s, p) => s + p.v, 0);
    for (const [k, p] of parts.filter((q) => q.v > 0).entries()) {
      const seg = el('div', { class: 'seg-part' + (p.rest ? ' rest' : ''), title: `${p.name}: ${fmtTime(p.v)}`, 'data-part': p.name }, track);
      if (k % 2) seg.classList.add('alt');
      seg.style.flex = `${p.v / total} 1 0`; // sized by value alone, never by its label
      seg.dataset.labels = JSON.stringify([`${p.name} ${fmtTime(p.v)}`, fmtTime(p.v)]);
    }
    track.setAttribute('aria-label', `${label}: ${fmtTime(b)} ${u.per}. ` + parts.map((p) => `${p.name} ${fmtTime(p.v)}`).join(', '));
    el('span', { class: 'stack-total', text: fmtTime(b) }, row);
  }

  refitLabels(); // after every segment is in place, so their widths are final
  if (adds) summaryLegend(box, funcs, b0, b1);
  const story = el('p', { class: 'story' }, box);
  story.textContent = summaryStory(funcs, b0, b1, u);
  const note = el('p', { class: 'note' }, box);
  note.append(adds
    ? 'Function times are estimated from Coz’s experiments. '
    : 'Line estimates don’t add up to the total here (common in concurrent programs), so only totals are shown. ');
  el('span', { class: 'term', 'data-hint': 'estimated', tabindex: 0, text: 'How is this measured?' }, note);
}

// summaryLegend names every piece of the bars, including slivers too thin to
// label, with its before and after time. Hovering an entry lights up its pieces.
function summaryLegend(box, funcs, b0, b1) {
  const lg = el('div', { class: 'seg-legend' }, box);
  el('span', { class: 'seg-legend-title', text: 'Each bar is split by function, left to right:' }, lg);
  const items = funcs.slice(0, 4).map((f) => [f.title, f.c0, f.c1]);
  const rest = funcs.slice(4);
  if (rest.length) items.push(['other lines', rest.reduce((s, f) => s + f.c0, 0), rest.reduce((s, f) => s + f.c1, 0)]);
  const sum0 = items.reduce((s, i) => s + i[1], 0), sum1 = items.reduce((s, i) => s + i[2], 0);
  if (b0 - sum0 > 0.02 * b0 || b1 - sum1 > 0.02 * b1) items.push(['not attributed', Math.max(0, b0 - sum0), Math.max(0, b1 - sum1), true]);
  const tiny = 0.005 * Math.max(b0, b1); // too small to see in either bar
  for (const [name, c0, c1, rest] of items) {
    if (c0 <= tiny && c1 <= tiny) continue;
    const it = el('span', { class: 'seg-item' + (rest ? ' rest' : ''), tabindex: 0 }, lg);
    if (rest) {
      it.classList.add('term');
      it.dataset.hint = 'notAttributed';
    }
    el('b', { text: name }, it);
    it.append(` ${fmtTime(c0)} → ${fmtTime(c1)}`);
    const light = (on) => box.querySelectorAll(`.seg-part[data-part="${CSS.escape(name)}"]`).forEach((s) => s.classList.toggle('lit', on));
    it.addEventListener('pointerenter', () => light(true));
    it.addEventListener('pointerleave', () => light(false));
    it.addEventListener('focus', () => light(true));
    it.addEventListener('blur', () => light(false));
  }
}

// fitLabel puts the longest of labels that fits whole inside box, or none:
// a cut-off number reads as a different number.
function fitLabel(box, labels) {
  box.dataset.labels = JSON.stringify(labels);
  const span = el('span', {}, box);
  for (const t of labels) {
    span.textContent = t;
    if (box.scrollWidth <= box.clientWidth) return;
  }
  span.remove();
}

function refitLabels() {
  for (const box of document.querySelectorAll('[data-labels]')) {
    box.querySelector('span')?.remove();
    fitLabel(box, JSON.parse(box.dataset.labels));
  }
}

function summaryFunctions() {
  const [A, B] = state.data.profiles;
  const bl = new Map(B.lines.map((l) => [l.location, l]));
  const funcs = new Map();
  for (const la of A.lines) {
    const ma = metric(la), mb = metric(bl.get(la.location));
    if (!ma || !mb) continue;
    const name = displayName(la.location);
    const k = name.func || name.file;
    if (!funcs.has(k)) funcs.set(k, { title: name.func || name.base, c0: 0, c1: 0 });
    const f = funcs.get(k);
    f.c0 += costOf(ma, 0);
    f.c1 += costOf(mb, 1);
  }
  return [...funcs.values()].sort((x, y) => y.c0 - x.c0);
}

function summaryStory(funcs, b0, b1, u) {
  if (!funcs.length) return '';
  const total = b0 - b1;
  const byChange = [...funcs].sort((x, y) => Math.abs(y.c0 - y.c1) - Math.abs(x.c0 - x.c1));
  const top = byChange[0];
  const d = top.c0 - top.c1;
  const parts = [];
  if (Math.abs(total) > 0.03 * b0 && Math.sign(d) === Math.sign(total)) {
    const share = d / total;
    const lead = share >= 0.8 ? 'Almost all of it' : share >= 0.5 ? 'Most of it' : `About ${Math.round(share * 100)}% of it`;
    parts.push(`${lead} came from ${top.title} (${d > 0 ? '−' : '+'}${fmtTime(Math.abs(d))}).`);
  }
  const steady = funcs.find((f) => f !== top && f.c0 >= 0.05 * b0 && sameCost(f.c0, f.c1));
  if (steady && total > 0) {
    parts.push(`${steady.title} is unchanged (${fmtTime(steady.c1)}), so it is now a bigger share of ${u.each}.`);
  }
  return parts.join(' ');
}

// ---------- list ----------

function renderList() {
  document.body.classList.toggle('compare', compare());
  if (compare()) renderCompareList();
  else renderSingleList();
}

function renderSingleList() {
  $('listTitle').innerHTML = '';
  el('h2', { text: 'Lines Coz tested' }, $('listTitle'));
  el('p', { class: 'sub', text: 'The lines Coz chose to test, ranked by how much faster the program gets if you speed each one up. Which to work on is your call. Click a line for detail.' }, $('listTitle'));
  $('listHead').innerHTML = '<span>#</span><span>Line</span><span><span class="term" data-hint="curve" tabindex="0">Curve</span></span>'
    + '<span class="num"><span class="term" data-hint="impact" tabindex="0">Payoff</span></span>'
    + '<span class="num"><span class="term" data-hint="max" tabindex="0">Best case</span></span>';

  const rows = $('rows');
  rows.innerHTML = '';
  if (!state.rows.length) {
    el('div', { class: 'empty', text: 'No lines match. Show more scopes, clear the filter, or lower “Min points” under More filters.' }, rows);
    return;
  }
  // One y-scale for every sparkline, so curve heights compare across rows.
  const ys = state.rows.flatMap((r) => r.main.series.flatMap((s) => s.measurements.map((m) => m.programSpeedup)));
  const yDom = [Math.min(0, ...ys), Math.max(0.01, ...ys)];
  state.rows.forEach((r, i) => {
    const row = el('div', { class: 'row single' + (r.noisy ? ' noisy' : ''), role: 'option', 'data-loc': r.loc, 'aria-selected': r.loc === state.selected ? 'true' : 'false' }, rows);
    el('span', { class: 'rank', text: i + 1 }, row);
    row.appendChild(whereCell(r, true));
    row.appendChild(sparkline(r, yDom));
    el('span', { class: 'num', text: pct(r.main.impact) }, row);
    el('span', { class: 'num', text: pct(r.main.max) }, row);
    row.setAttribute('aria-label', `${r.name.title}, payoff ${pct(r.main.impact)}${r.noisy ? ', few measurements' : ''}`);
  });
}

function whereCell(r, withFunc, badgeNoisy = true) {
  const where = el('div', { class: 'where' });
  if (withFunc) {
    const fn = el('div', { class: 'fn', text: r.name.title, title: r.name.title, 'data-truncates': '' }, where);
    const scope = r.name.info.scope;
    if (scope && scope !== 'app') el('span', { class: 'badge', text: scope === 'dep' ? 'dep' : scope === 'go' ? 'Go' : 'C', 'data-hint': scope === 'c' ? null : scope }, fn);
    if (r.noisy && badgeNoisy) el('span', { class: 'badge', text: 'few measurements', 'data-hint': 'fewMeasurements' }, fn);
  }
  const loc = el('div', { class: 'loc', title: r.loc, 'data-truncates': '' }, where);
  el('bdi', { text: `${shortPath(r.name.file, r.name.info)}:${r.name.line}` }, loc);
  return where;
}

function renderCompareList() {
  const timed = timeKnown();
  const u = unitWords();
  $('listTitle').innerHTML = '';
  el('h2', { text: timed ? `Where the time went, ${u.per}` : 'Lines Coz tested in both runs' }, $('listTitle'));
  el('p', {
    class: 'sub',
    text: 'Each row is a source line in your program, grouped by function. These are not separate runs: '
      + 'every line has a Before and an After value. Coz chose which lines to test; which to optimize is up to you. '
      + (timed ? { saved: 'Sorted by time saved.', after: 'Sorted by time after.', next: 'Sorted by room left to improve.' }[state.sort] : ''),
  }, $('listTitle'));
  $('listHead').innerHTML = timed
    ? '<span>Function / line</span><span><span class="swatch before"></span>Before <span class="swatch after"></span>After</span>'
      + '<span class="num"><span class="term" data-hint="cost" tabindex="0">Time</span></span>'
      + '<span class="num"><span class="term" data-hint="costChange" tabindex="0">Change</span></span>'
    : '<span>Function / line</span><span></span><span class="num"><span class="term" data-hint="impact" tabindex="0">Payoff after</span></span><span></span>';

  const rows = $('rows');
  rows.innerHTML = '';
  if (!state.groups.length && !state.noisy.length) {
    el('div', { class: 'empty', text: 'No lines match. Show more scopes, clear the filter, or lower “Min points” under More filters.' }, rows);
    return;
  }
  const scale = Math.max(1e-9, ...state.groups.map((g) => Math.max(g.c0, g.c1)));
  for (const g of state.groups) {
    const open = !state.collapsed.has(g.key);
    const head = el('div', { class: 'row group' }, rows);
    const btn = el('button', { type: 'button', class: 'group-btn', 'data-toggle': g.key, 'aria-expanded': open ? 'true' : 'false' }, head);
    el('span', { class: 'caret', 'aria-hidden': 'true', text: open ? '▾' : '▸' }, btn);
    el('span', { class: 'gname', text: g.title, title: g.title, 'data-truncates': '' }, btn);
    if (g.info.scope && g.info.scope !== 'app') el('span', { class: 'badge', text: g.info.scope === 'dep' ? 'dep' : g.info.scope === 'go' ? 'Go' : 'C' }, btn);
    if (g.rows.length > 1) el('span', { class: 'count', text: `${g.rows.length} lines` }, btn);
    compareCells(head, g.c0, g.c1, scale, timed, g.rows[0]);
    if (!open) continue;
    for (const r of g.rows) lineRow(rows, r, scale, timed);
  }
  if (state.noisy.length) {
    const head = el('div', { class: 'row group noisy-head' }, rows);
    const btn = el('button', { type: 'button', class: 'group-btn', 'data-toggle': '\u0000noisy', 'aria-expanded': state.showNoisy ? 'true' : 'false' }, head);
    el('span', { class: 'caret', 'aria-hidden': 'true', text: state.showNoisy ? '▾' : '▸' }, btn);
    el('span', { class: 'gname term', 'data-hint': 'fewMeasurements', text: `Not enough measurements (${state.noisy.length})` }, btn);
    if (state.showNoisy) for (const r of state.noisy) lineRow(rows, r, scale, timed, true);
  }
}

function lineRow(parent, r, scale, timed, noisy) {
  const row = el('div', { class: 'row line' + (noisy ? ' noisy' : ''), role: 'option', 'data-loc': r.loc, 'aria-selected': r.loc === state.selected ? 'true' : 'false' }, parent);
  const where = whereCell(r, noisy, false);
  row.appendChild(where);
  if (noisy) {
    el('span', { class: 'why', text: !r.a ? 'only measured after' : !r.b ? 'only measured before' : `${Math.min(r.a.experiments, r.b.experiments)} experiments` }, row);
    el('span', {}, row);
    el('span', {}, row);
    row.setAttribute('aria-label', `${r.name.title} line ${r.name.line}, not enough measurements`);
    return;
  }
  compareCells(row, r.c0, r.c1, scale, timed, r);
  row.setAttribute('aria-label', timed
    ? `${r.name.title} line ${r.name.line}: ${fmtTime(r.c0)} before, ${fmtTime(r.c1)} after`
    : `${r.name.title} line ${r.name.line}, payoff after ${pct(r.b.impact)}`);
}

function compareCells(row, c0, c1, scale, timed, r) {
  if (!timed) {
    el('span', {}, row);
    el('span', { class: 'num', text: pct(r.b?.impact) }, row);
    el('span', {}, row);
    return;
  }
  row.appendChild(pairBars(c0, c1, scale));
  el('span', { class: 'num', text: `${fmtTime(c0)} → ${fmtTime(c1)}` }, row);
  el('span', { class: 'num change', text: changeText(c0, c1) }, row);
}

function changeText(c0, c1) {
  if (sameCost(c0, c1)) return '≈ same';
  return (c1 < c0 ? '−' : '+') + fmtTime(Math.abs(c1 - c0));
}

function pairBars(c0, c1, scale) {
  const box = el('div', { class: 'pair', 'aria-hidden': 'true' });
  for (const [v, cls] of [[c0, 'before'], [c1, 'after']]) {
    const b = el('div', { class: 'bar ' + cls }, box);
    b.style.width = Math.max(0.5, (100 * v) / scale) + '%';
  }
  return box;
}

function sparkline(r, [y0, y1]) {
  const w = 132, h = 32, pad = 3;
  const svg = el('svg', { class: 'spark', width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' });
  const x = (v) => pad + v * (w - 2 * pad);
  const y = (v) => h - pad - ((v - y0) / (y1 - y0)) * (h - 2 * pad);
  el('line', { x1: pad, x2: w - pad, y1: y(0), y2: y(0), stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
  for (const s of r.main.series) {
    const d = s.measurements.map((m, j) => `${j ? 'L' : 'M'}${x(m.speedup).toFixed(1)},${y(m.programSpeedup).toFixed(1)}`).join('');
    el('path', { d, fill: 'none', stroke: color(pointSlot(s.point)), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
  }
  return svg;
}

// ---------- detail ----------

function renderDetail() {
  const d = $('detail');
  const row = state.rows.find((r) => r.loc === state.selected) || state.noisy.find((r) => r.loc === state.selected);
  d.innerHTML = '';
  if (!row) {
    helpText(d);
    return;
  }
  const { name } = row;
  const focus = document.body.classList.contains('focus');
  const tools = el('div', { class: 'detail-tools' }, d);
  if (focus) {
    const prev = el('button', { type: 'button', class: 'ghost', text: '↑ Previous', title: 'Previous line (k or ↑)' }, tools);
    prev.addEventListener('click', () => step(-1));
    const next = el('button', { type: 'button', class: 'ghost', text: '↓ Next', title: 'Next line (j or ↓)' }, tools);
    next.addEventListener('click', () => step(1));
  }
  const fb = el('button', { type: 'button', class: 'ghost toggle', id: 'focusBtn', 'aria-pressed': focus ? 'true' : 'false',
    title: focus ? 'Show the list again (f or Esc)' : 'Hide the list and give this panel the whole window (f)', text: focus ? 'Exit focus' : 'Focus' }, tools);
  fb.addEventListener('click', () => setView('focus', !focus));
  const h = el('h1', { text: name.func ? `${name.title}, line ${name.line}` : name.title }, d);
  if (name.info.scope === 'dep' && name.info.module) el('span', { class: 'badge', text: name.info.module, 'data-hint': 'dep', tabindex: 0 }, h);
  if (name.info.scope === 'go') el('span', { class: 'badge', text: 'Go runtime/stdlib', 'data-hint': 'go', tabindex: 0 }, h);
  el('div', { class: 'path', text: row.loc }, d);

  if (compare()) compareDetail(d, row);
  else singleDetail(d, row);

  const src = el('div', { class: 'card' }, d);
  el('h2', { text: 'Source' }, src);
  const sub = el('p', { class: 'sub', text: 'Loading…' }, src);
  loadSource(row.loc, src, sub);
  if (!compare()) helpText(d);
}

function tiles(parent, list) {
  const box = el('div', { class: 'tiles' }, parent);
  for (const [label, hint, value, delta] of list) {
    const t = el('div', { class: 'tile' }, box);
    el('span', { class: 'label term', text: label, 'data-hint': hint, tabindex: 0 }, el('div', {}, t));
    el('div', { class: 'value', text: value }, t);
    if (delta) el('div', { class: 'delta', text: delta }, t);
  }
  return box;
}

function singleDetail(d, row) {
  const m = row.main;
  tiles(d, [
    ['Payoff (average)', 'impact', pct(m.impact)],
    ['Best case', 'max', pct(m.max)],
    ['Experiments', 'experiments', num(m.experiments)],
    ['Samples', 'samples', num(row.samples)],
  ]);
  const verdictSlot = el('div', {}, d);
  const card = el('div', { class: 'card' }, d);
  const pt = state.point === '*' ? 'each progress point' : state.point;
  el('h2', { text: 'If you sped this line up, how much faster would the program get?' }, card);
  el('p', { class: 'sub', text: `Coz’s measurements for ${pt}. Across: how much faster the line was made. Up: how much faster the program got.` }, card);
  const curves = m.series.map((s) => ({ label: s.point, color: color(pointSlot(s.point)), series: s }));
  legend(card, curves);
  drawChart(el('div', { class: 'chart' }, card), curves);
  tableToggle(card, curves);
  if (state.learn) {
    const ex = curveReading(d, row, m, 'Learning mode');
    verdictPill(verdictSlot, ex);
  }
}

function compareDetail(d, row) {
  const timed = timeKnown();
  const u = unitWords();
  if (row.noisy) {
    el('p', { class: 'warn', text: !row.a || !row.b
      ? `Coz measured this line in only one run (${row.a ? 'before' : 'after'}), so there is nothing to compare.`
      : `Coz ran only ${Math.min(row.a.experiments, row.b.experiments)} experiments on this line in one of the runs, so its numbers are mostly noise.` }, d);
  }

  const tabs = el('div', { class: 'tabs', role: 'tablist' }, d);
  const panels = {};
  for (const [id, label] of [['changed', 'Before vs after'], ['next', 'Room left to improve']]) {
    const b = el('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': state.tab === id ? 'true' : 'false', 'aria-controls': `panel-${id}`, text: label }, tabs);
    b.addEventListener('click', () => { state.tab = id; renderDetail(); });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { state.tab = state.tab === 'changed' ? 'next' : 'changed'; renderDetail(); $(`tab-${state.tab}`).focus(); }
    });
    panels[id] = el('div', { role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}` }, d);
    panels[id].hidden = state.tab !== id;
  }
  // One line on what each tab answers, so the two are not confused.
  el('p', { class: 'tab-purpose', text: `Looking back: how much time this line took ${u.per} in the Before run and in the After run.` }, panels.changed);
  el('p', { class: 'tab-purpose', text: 'Looking ahead: Coz’s prediction, from the After run, of how much faster the program would get if you made this line faster still. Coz picked and measured this line; whether it is worth your effort is your call.' }, panels.next);

  // What changed: this line's time before and after, against the whole unit.
  const p = panels.changed;
  if (timed && row.a && row.b) {
    const b0 = baselineOf(0, state.point), b1 = baselineOf(1, state.point);
    const big = el('p', { class: 'big-change' + (row.noisy ? ' rough' : '') }, p);
    if (row.noisy) big.append('≈ ');
    big.append(`${fmtTime(row.c0)} → ${fmtTime(row.c1)} `);
    el('span', { text: u.per }, big);
    const saved = row.c0 - row.c1;
    const total = b0 - b1;
    const bits = [];
    if (sameCost(row.c0, row.c1)) bits.push('about the same as before');
    else {
      bits.push(`${saved > 0 ? '−' : '+'}${fmtTime(Math.abs(saved))} (${saved > 0 ? `${(row.c0 / row.c1).toFixed(1)}× less` : `${(row.c1 / row.c0).toFixed(1)}× more`})`);
      if (saved > 0 && total > 0) bits.push(`${Math.round((100 * saved) / total)}% of the total improvement`);
    }
    el('p', { class: 'sub', text: row.noisy ? 'Rough estimate from too few experiments.' : bits.join(' · ') }, p);
    const max = Math.max(b0, b1);
    const bars = el('div', { class: 'line-bars' }, p);
    for (const [label, c, b, cls] of [['Before', row.c0, b0, 'before'], ['After', row.c1, b1, 'after']]) {
      const r = el('div', { class: 'lb-row' }, bars);
      el('span', { class: 'stack-label', text: label }, r);
      const track = el('div', { class: 'lb-track', role: 'img', 'aria-label': `${label}: this line ${fmtTime(c)} of ${fmtTime(b)} ${u.per}` }, r);
      track.style.width = (100 * b / max) + '%';
      const fill = el('div', { class: 'lb-fill ' + cls }, track);
      fill.style.width = Math.min(100, (100 * c) / b) + '%';
      el('span', { class: 'lb-text', text: `${fmtTime(c)} of ${fmtTime(b)}` }, r);
    }
    el('p', { class: 'note', text: `The light track is the whole ${u.short}; the filled part is this line’s share of it.` }, p);
    if (state.learn && row.noisy) {
      const ex = el('div', { class: 'card explain' }, p);
      el('div', { class: 'eyebrow', text: 'Learning mode' }, ex);
      el('h2', { text: 'Too little data to judge' }, ex);
      el('p', { text: 'Coz picks lines in proportion to how often they run, so rarely-running lines get few experiments and their estimates can be off by a lot. Run the program for longer if this line matters to you.' }, ex);
    } else if (state.learn) {
      const ex = el('div', { class: 'card explain' }, p);
      el('div', { class: 'eyebrow', text: 'Learning mode' }, ex);
      const reading = readLineChange({ name: row.name.func ? `${row.name.title} (line ${row.name.line})` : row.name.title, unit: u.each, unitShort: u.short, c0: row.c0, c1: row.c1, b0, b1, same: sameCost(row.c0, row.c1), fmtTime });
      el('h2', { text: reading.verdict }, ex);
      for (const t of reading.text) el('p', { text: t }, ex);
    }
  } else {
    el('p', { class: 'sub', text: timed ? 'This line has no curve in one of the runs.' : `No time was recorded for ${state.point}, so changes can only be read from the curves in “Room left to improve”.` }, p);
  }

  // What to optimize next: Coz's curve for the newer run.
  const n = panels.next;
  const m = row.b;
  el('h2', { class: 'panel-title', text: 'If you sped this line up further, how much faster would the program get?' }, n);
  if (!m) {
    el('p', { class: 'sub', text: 'Coz has no usable curve for this line in the After run.' }, n);
    return;
  }
  // The curve is the point of this tab, so it comes first; the numbers sit in its header.
  const card = el('div', { class: 'card chart-card' }, n);
  const head = el('div', { class: 'chart-head' }, card);
  tiles(head, [
    ['Payoff (average)', 'impact', pct(m.impact)],
    ['Best case', 'max', pct(m.max)],
    ['Experiments', 'experiments', num(m.experiments)],
  ]);
  const curves = [{ label: 'After', color: 'var(--after)', series: m.series[0] }];
  if (state.showBefore && row.a) curves.unshift({ label: 'Before', color: 'var(--before)', series: row.a.series[0], ghost: true });
  const lab = el('label', { class: 'check' }, head);
  const cb = el('input', { type: 'checkbox' }, lab);
  cb.checked = state.showBefore;
  cb.disabled = !row.a;
  cb.addEventListener('change', () => { state.showBefore = cb.checked; renderDetail(); });
  lab.append(' Show the Before run too');
  legend(card, curves);
  drawChart(el('div', { class: 'chart' }, card), curves, true);
  el('p', { class: 'note', text: 'Coz’s measurements for the After run. Across: how much faster the line was made. Up: how much faster the program got.' }, card);
  if (state.showBefore && row.a) {
    el('p', { class: 'note', text: 'Each run is measured against its own speed, so an After curve below the Before one means less is left to gain in this line, not that the program got slower.' }, card);
  }
  tableToggle(card, curves);
  if (state.learn) curveReading(n, row, m, 'Learning mode');
}

function legend(parent, curves) {
  if (curves.length < 2) return;
  const lg = el('div', { class: 'legend' }, parent);
  for (const c of curves) {
    const s = el('span', {}, lg);
    const k = el('span', { class: 'key' }, s);
    k.style.color = c.color;
    s.append(c.label);
  }
}

function tableToggle(card, curves) {
  const toggle = el('button', { class: 'ghost table-toggle', type: 'button', text: state.showTable ? 'Hide data table' : 'Show data table', 'aria-expanded': state.showTable }, card);
  toggle.addEventListener('click', () => { state.showTable = !state.showTable; renderDetail(); });
  if (state.showTable) dataTable(card, curves);
}

function curveReading(parent, row, m, eyebrow) {
  const box = el('div', { class: 'card explain' }, parent);
  el('div', { class: 'eyebrow', text: eyebrow }, box);
  const name = row.name.func ? `${row.name.title} (line ${row.name.line})` : row.name.title;
  const series = m.series.reduce((a, b) => (b.impact > a.impact ? b : a));
  const ranked = compare() ? state.rows.filter((r) => r.b) : state.rows;
  const byImpact = [...ranked].sort((x, y) => (compare() ? y.b.impact - x.b.impact : y.main.impact - x.main.impact));
  const bySamples = [...ranked].sort((x, y) => y.samples - x.samples);
  const reading = readCurve({
    series,
    name,
    kind: pointKind(series.point),
    rank: byImpact.findIndex((r) => r.loc === row.loc) + 1 || null,
    total: ranked.length,
    samples: row.samples,
    samplesRank: bySamples.findIndex((r) => r.loc === row.loc) + 1,
    experiments: m.experiments,
  });
  el('h2', { text: reading.verdict }, box);
  for (const t of reading.text) el('p', { text: t }, box);
  if (state.point === '*' && m.series.length > 1) {
    el('p', { class: 'note', text: `This reading uses ${series.point}, the progress point this line affects most. Pick a progress point above to read another.` }, box);
  }
  return { box, verdict: reading.verdict };
}

function verdictPill(slot, ex) {
  const pill = el('button', { class: 'verdict', type: 'button' }, slot);
  pill.append(ex.verdict + ' ');
  el('span', { 'aria-hidden': 'true', text: '↓' }, pill);
  pill.addEventListener('click', () => ex.box.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

function tourSteps() {
  const pts = allPoints();
  const pointStep = {
    title: 'What “faster” means',
    target: () => $('point').closest('label'),
    text: [
      'Coz needs to know what progress looks like. You mark it in code: NamedProgress counts finished work (throughput), Begin and End time each transaction (latency).',
      `This profile has ${pts.length} progress point${pts.length === 1 ? '' : 's'}: ${pts.map((p) => `${p.name} (${p.kind})`).join(', ')}.`,
    ],
  };
  const learnStep = {
    title: 'Keep the explanations',
    target: () => $('learn'),
    text: ['Learning mode adds a plain-language reading next to each result. Dotted underlines anywhere explain a term on hover.'],
  };
  if (compare()) {
    const g = state.groups[0];
    return [
      {
        title: 'The result',
        target: () => $('summary'),
        text: [
          'This is the answer to “what improved?”: how long each unit of progress took before and after, and which functions the time went to.',
          'The bars are estimated from Coz’s experiments, so read them as approximate.',
        ],
      },
      {
        title: 'Where the time went',
        target: () => $('rows').querySelector('.group') || $('rows'),
        text: [
          'Each row is a source line in your program, grouped by function. They are not separate runs: every line has a gray Before bar and a blue After bar.',
          g ? `${g.title} is at the top because it saved the most time (${fmtTime(g.c0)} → ${fmtTime(g.c1)}).` : '',
        ].filter(Boolean),
      },
      {
        title: 'One line in detail',
        target: () => document.querySelector('.line-bars') || $('detail'),
        text: ['The selected line’s time before and after. The light track is the whole unit of progress, so you can see both the time and the share.'],
      },
      {
        title: 'Room left to improve',
        target: () => $('tab-next'),
        text: [
          'Coz’s own view: if you sped this line up further, how much faster would the program get? It ranks what to work on next.',
          'Its percentages are relative to each run’s own speed, so they are not a way to compare runs. That is what the times are for.',
        ],
      },
      pointStep,
      learnStep,
    ];
  }
  const top = state.rows[0];
  return [
    pointStep,
    {
      title: 'Lines ranked by payoff',
      target: () => $('rows').querySelector('.row'),
      text: [
        'Coz picks a line, pretends it is faster, and measures how much the program speeds up. It repeats this thousands of times for many lines.',
        top ? `The top line, ${top.name.title}, gives the biggest average speedup (+${(top.main.impact * 100).toFixed(1)}%). The small curves share one scale, so taller means more payoff.` : '',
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
      title: 'Payoff is not the same as hot',
      target: () => document.querySelector('.tiles'),
      text: [
        'Samples count how often a line was running: what a regular profiler shows. Payoff is what Coz measured: what optimizing the line would actually buy.',
        'Sort by Samples to see how differently a sampling profiler would rank the same lines.',
      ],
    },
    {
      title: 'Your code, dependencies, or Go',
      target: () => $('scopes'),
      text: ['Go programs spend time in the runtime too: allocation, scheduling, channel and lock waits. Those lines show what your code triggers. Filter them in or out here.'],
    },
    learnStep,
  ];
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
    <p><b>Payoff</b> is the average program speedup across the line speedups Coz tested (Coz calls it
    impact). <b>Best case</b> is the largest speedup measured.</p>`;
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
  } catch (e) {
    sub.textContent = 'Could not load source: ' + e.message;
  }
}

function dataTable(parent, curves) {
  const t = el('table', { class: 'data' }, parent);
  const head = el('tr', {}, el('thead', {}, t));
  el('th', { text: 'Line speedup' }, head);
  for (const c of curves) el('th', { text: `${c.label}: program speedup (experiments)` }, head);
  const xs = [...new Set(curves.flatMap((c) => c.series.measurements.map((m) => m.speedup)))].sort((a, b) => a - b);
  const body = el('tbody', {}, t);
  for (const x of xs) {
    const tr = el('tr', {}, body);
    el('td', { text: pct(x, false) }, tr);
    for (const c of curves) {
      const m = c.series.measurements.find((m) => m.speedup === x);
      el('td', { text: m ? `${pct(m.programSpeedup)} (${m.experiments})` : '—' }, tr);
    }
  }
}

// ---------- curve chart ----------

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

// curves: [{ label, color, series, ghost }]
function drawChart(box, curves, tall = false) {
  const W = Math.max(320, box.clientWidth || 640);
  // A tall chart grows with the window, so the curve fills the space it has.
  const H = tall ? Math.round(Math.max(280, Math.min(520, W * 0.5, window.innerHeight - box.getBoundingClientRect().top - 110))) : 280;
  const M = { l: 66, r: 16, t: 10, b: 44 };
  const ys = curves.flatMap((c) => c.series.measurements.map((m) => m.programSpeedup));
  let lo = Math.min(0, ...ys), hi = Math.max(0.02, ...ys);
  const padY = (hi - lo) * 0.08;
  const yt = niceTicks(lo - (lo < 0 ? padY : 0), hi + padY);
  lo = yt.lo; hi = yt.hi;
  const x = (v) => M.l + v * (W - M.l - M.r);
  const y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img',
    'aria-label': 'Program speedup versus line speedup. Use “Show data table” for the values.' }, box);
  for (const t of yt.ticks) {
    el('line', { class: t === 0 ? 'zero' : 'grid', x1: M.l, x2: W - M.r, y1: y(t), y2: y(t) }, svg);
    el('text', { x: M.l - 8, y: y(t) + 4, 'text-anchor': 'end', text: tickLabel(t) }, svg);
  }
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    el('text', { x: x(t), y: H - M.b + 18, 'text-anchor': t === 0 ? 'start' : t === 1 ? 'end' : 'middle', text: `${t * 100}%` }, svg);
  }
  el('text', { class: 'axis-title term', 'data-hint': 'lineSpeedup', x: (M.l + W - M.r) / 2, y: H - 6, 'text-anchor': 'middle', text: 'Line speedup' }, svg);
  el('text', { class: 'axis-title term', 'data-hint': 'programSpeedup', x: -(M.t + H - M.b) / 2, y: 12, transform: 'rotate(-90)', 'text-anchor': 'middle', text: 'Program speedup' }, svg);

  for (const c of curves) {
    const d = c.series.measurements.map((m, j) => `${j ? 'L' : 'M'}${x(m.speedup).toFixed(1)},${y(m.programSpeedup).toFixed(1)}`).join('');
    el('path', { class: 'series' + (c.ghost ? ' ghost' : ''), d, stroke: c.color }, svg);
  }
  for (const c of curves) {
    if (c.ghost) continue;
    for (const m of c.series.measurements) {
      el('circle', { class: 'marker', cx: x(m.speedup), cy: y(m.programSpeedup), r: 4, fill: c.color }, svg);
    }
  }
  // Direct labels at the curve ends when there are few and they sit apart.
  if (curves.length > 1 && curves.length <= 4) {
    const ends = curves.map((c) => ({ c, y: y(c.series.measurements.at(-1).programSpeedup) })).sort((a, b) => a.y - b.y);
    if (ends.every((e, i) => i === 0 || e.y - ends[i - 1].y > 16)) {
      for (const e of ends) el('text', { class: 'end-label', x: W - M.r - 6, y: e.y - 10, 'text-anchor': 'end', text: e.c.label }, svg);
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
    curves.forEach((c, i) => {
      const m = c.series.measurements.find((m) => m.speedup === near);
      html += `<div class="r"><span><span class="key" data-i="${i}"></span>${esc(c.label)}</span>` +
        `<span class="v">${m ? pct(m.programSpeedup) : '—'}</span></div>`;
      if (m) html += `<div class="r"><span></span><span>${m.experiments} experiment${m.experiments === 1 ? '' : 's'}</span></div>`;
    });
    tip.innerHTML = html;
    tip.querySelectorAll('[data-i]').forEach((k) => { k.style.color = curves[+k.dataset.i].color; });
    tip.hidden = false;
    tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14) + 'px';
    tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + 'px';
  });
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}

// ---------- lifecycle ----------

function update() {
  buildRows();
  renderScopes();
  renderSummary();
  renderList();
  const all = [...state.rows, ...state.noisy];
  if (!all.some((r) => r.loc === state.selected)) state.selected = state.rows[0]?.loc ?? null;
  for (const r of $('rows').querySelectorAll('.row[data-loc]')) r.setAttribute('aria-selected', r.dataset.loc === state.selected ? 'true' : 'false');
  renderDetail();
}

async function load() {
  const r = await fetch('api/data');
  if (!r.ok) throw new Error(await r.text());
  state.data = await r.json();
  state.noisy = [];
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
  if (localStorage.getItem('cozgo-compact')) {
    document.body.classList.add('compact');
    $('compactBtn').setAttribute('aria-pressed', 'true');
    $('compactBtn').textContent = 'Full list';
  }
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
