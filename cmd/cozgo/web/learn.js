// Learning aids for the cozgo viewer: hover hints, plain-language readings of
// curves, and a guided tour. Nothing here changes the data shown.

const pctAbs = (v) => `${+Math.abs(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`;

// ---------- hover hints ----------

export const HINTS = {
  point: {
    title: 'Progress point',
    body: 'What “faster” means for your program. Coz measures every experiment against it. You mark progress points in code with cozgo.NamedProgress, Progress, or Begin/End.',
  },
  throughput: {
    title: 'Throughput point',
    body: 'Marked with NamedProgress or Progress. A speedup means more units of work finished per second.',
  },
  latency: {
    title: 'Latency point',
    body: 'Marked with Begin and End. A speedup means less time between them, per transaction.',
  },
  scopes: {
    title: 'Who owns the code',
    body: '“Your code” is the program itself. Dependencies come from the module cache. Go runtime & stdlib lines are things like the allocator or the scheduler: often worth knowing about, but changed indirectly (allocate less, block less).',
  },
  sort: {
    title: 'Sort',
    body: 'Impact is how Coz ranks lines. Samples is how a regular sampling profiler would rank them: the gap between the two orders is what causal profiling adds.',
  },
  minPoints: {
    title: 'Min points',
    body: 'Hides curves measured at fewer distinct line speedups than this. Raise it to see only well-supported curves; lower it to see lines Coz barely tested.',
  },
  curve: {
    title: 'Speedup curve',
    body: 'A small version of the line’s causal curve. Every row uses the same vertical scale, so a taller curve really is a bigger payoff.',
  },
  impact: {
    title: 'Impact',
    body: 'The average program speedup across the line speedups Coz tried: the area under the curve divided by its width. It is Coz’s ranking metric. +20% means that, on average, speeding this line up sped the program up by a fifth.',
  },
  max: {
    title: 'Max speedup',
    body: 'The largest program speedup measured for this line, usually at or near 100% line speedup. Roughly the share of the work this line is responsible for.',
  },
  change: {
    title: 'Change',
    body: 'Impact in the newer run minus impact in the older run. A line that drops usually got faster (it now has less to give). A line that rises now accounts for a bigger share of what is left.',
  },
  experiments: {
    title: 'Experiments',
    body: 'How many times Coz virtually sped this line up and measured the result. More experiments means a more trustworthy curve; under about 30, treat its shape as rough.',
  },
  samples: {
    title: 'Samples',
    body: 'How often this line was running when Coz sampled the program: what a regular profiler shows. A hot line is not necessarily an important one; compare with Impact.',
  },
  lineSpeedup: {
    title: 'Line speedup (x axis)',
    body: 'How much faster Coz pretended this line was. Coz does not change the line: it slows everything else down by the same amount, which has the same relative effect.',
  },
  programSpeedup: {
    title: 'Program speedup (y axis)',
    body: 'How much faster the progress point got as a result. 0% means no effect; below 0% means the program got slower.',
  },
  runs: {
    title: 'Runs and experiments',
    body: 'Coz appends every run of the program to the same profile, and the viewer pools them. Longer and repeated runs give smoother curves.',
  },
  dep: {
    title: 'Dependency',
    body: 'This line is in a module from the module cache, not in your code. Speeding it up means changing how you call it, or the dependency itself.',
  },
  cost: {
    title: 'Costs',
    body: 'Estimated time this line accounts for in each unit of progress, in the newer run: its share of the time (fitted from its whole curve) times the time per unit. Roughly what you would save by making the line free.',
  },
  costChange: {
    title: 'Change in cost',
    body: 'How the line’s estimated time per unit of progress changed between runs. Unlike a change in percentages, this is on one scale: a line you made faster shows a drop in time.',
  },
  timeView: {
    title: 'Time view',
    body: 'Estimated time per unit of progress: the time Coz measured between progress points with nothing sped up, times (1 − program speedup). Unlike percentages it compares across runs, and lower is faster. Only meaningful if both runs did the same kind of work.',
  },
  percentView: {
    title: 'Speedup % view',
    body: 'Coz’s own view: program speedup relative to this run’s own speed. Good for ranking lines within one run, but two runs’ percentages have different baselines.',
  },
  baseline: {
    title: 'Time per unit of progress',
    body: 'Measured from Coz’s experiments where nothing was sped up: the time between visits of a throughput point, or the mean time between Begin and End. Coz’s own overhead is included, so read it as relative between runs.',
  },
  go: {
    title: 'Go runtime & standard library',
    body: 'Runtime lines usually stand for costs you cause indirectly: allocation (GC), channel and mutex waits, scheduling. Reduce what triggers them rather than the line itself.',
  },
};

let hintEl;

export function initHints() {
  hintEl = document.getElementById('hint');
  const show = (target) => {
    const h = HINTS[target.dataset.hint];
    if (!h) return;
    hintEl.innerHTML = '';
    const t = document.createElement('div');
    t.className = 'hint-title';
    t.textContent = h.title;
    const b = document.createElement('div');
    b.textContent = h.body;
    hintEl.append(t, b);
    hintEl.hidden = false;
    const r = target.getBoundingClientRect();
    const w = hintEl.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    let top = r.bottom + 8;
    if (top + hintEl.offsetHeight > window.innerHeight - 8) top = r.top - hintEl.offsetHeight - 8;
    hintEl.style.left = left + 'px';
    hintEl.style.top = Math.max(8, top) + 'px';
    target.setAttribute('aria-describedby', 'hint');
  };
  const hide = (target) => {
    hintEl.hidden = true;
    target?.removeAttribute('aria-describedby');
  };
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t) show(t);
  });
  document.addEventListener('pointerout', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t && !t.contains(e.relatedTarget)) hide(t);
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t) show(t);
  });
  document.addEventListener('focusout', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t) hide(t);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', () => hide(), true);
}

// ---------- reading a curve ----------

// valueAt linearly interpolates a curve at line speedup x.
function valueAt(ms, x) {
  for (let i = 1; i < ms.length; i++) {
    if (ms[i].speedup >= x) {
      const a = ms[i - 1], b = ms[i];
      const t = (x - a.speedup) / (b.speedup - a.speedup || 1);
      return a.programSpeedup + t * (b.programSpeedup - a.programSpeedup);
    }
  }
  return ms[ms.length - 1].programSpeedup;
}

// readCurve returns a short, plain-language reading of one curve:
// { verdict, text: [paragraphs] }.
export function readCurve({ series, name, kind, rank, total, samples, experiments, samplesRank }) {
  const ms = series.measurements;
  const impact = series.impact;
  const max = series.max;
  const at50 = valueAt(ms, 0.5);
  const lastX = ms[ms.length - 1].speedup;
  const target = `“${series.point}”`;
  // Coz plots latency improvements as positive, like throughput ones.
  const effect = (v) => (kind === 'latency'
    ? `${v >= 0 ? 'cut' : 'raise'} the latency of ${target} by about ${pctAbs(v)}`
    : `${v >= 0 ? 'speed up' : 'slow down'} ${target} by about ${pctAbs(v)}`);
  const text = [];
  let verdict;
  const thin = experiments < 30 || ms.length < 6;
  const lo = Math.min(...ms.map((m) => m.programSpeedup));

  if (thin) {
    verdict = 'Too little data to judge';
    text.push(`Coz ran only ${experiments} experiment${experiments === 1 ? '' : 's'} on ${name}, at ${ms.length} line speedups. The curve moves between ${lo < 0 ? '−' : ''}${pctAbs(lo)} and ${pctAbs(max)}, which is within the noise you would expect from so few measurements.`);
    text.push('Coz picks lines in proportion to how often they run, so rarely-running lines get few experiments. If this line matters to you, run the program for longer.');
  } else if (impact < -0.01) {
    verdict = 'Speeding this up would hurt';
    text.push(`In Coz’s experiments, making ${name} faster would ${effect(lo)}.`);
    text.push('That usually means contention: this code competes for a lock, channel or shared resource, and finishing it sooner just makes others wait more. Look at what it contends with, not at the line itself.');
  } else if (Math.abs(impact) < 0.01 && max < 0.03) {
    verdict = 'Not on the critical path';
    text.push(`The curve is flat: even making ${name} much faster would barely change ${target}.`);
    if (samplesRank != null && samplesRank <= 3) {
      text.push(`It is still one of the hottest lines by samples (#${samplesRank}), so a sampling profiler would point you here. Coz is telling you that would be wasted effort: this work overlaps with something slower.`);
    } else {
      text.push('Something else determines how fast the program goes, so time spent here overlaps with work that is slower.');
    }
  } else {
    const x90 = ms.find((m) => m.programSpeedup >= 0.9 * max)?.speedup ?? lastX;
    const saturates = max >= 0.03 && x90 <= 0.4 && lastX >= 0.7;
    if (saturates) {
      verdict = 'Worth a modest optimization';
      text.push(`Gains level off once ${name} is about ${pctAbs(x90)} faster: from there on it would ${effect(max)} at most.`);
      text.push('Past that point another part of the program becomes the bottleneck, so a small improvement here captures most of the benefit and a heroic one does not pay off.');
    } else {
      verdict = impact >= 0.05 ? 'A strong candidate' : 'A small but real effect';
      text.push(`Making ${name} 50% faster would ${effect(at50)}.`);
      text.push(`The curve keeps climbing, so the line is directly on the critical path: it accounts for roughly ${pctAbs(max)} of the time per unit of progress.`);
    }
  }
  if (rank && total) text.push(`It ranks #${rank} of ${total} by impact.`);
  return { verdict, text };
}

// share estimates the fraction of each unit of progress a line accounts for:
// the least-squares slope of program speedup against line speedup, through
// the origin. For a line on the critical path the curve is close to
// share × speedup, and fitting all points is far steadier than taking the
// noisiest one (the max).
export function share(series) {
  let sxy = 0, sxx = 0;
  for (const m of series.measurements) {
    sxy += m.speedup * m.programSpeedup;
    sxx += m.speedup * m.speedup;
  }
  return sxx ? Math.max(0, sxy / sxx) : 0;
}

// readChange explains a before/after difference in impact. Percentages are
// relative to each run's own speed, so when the time per unit of progress is
// known it is spelled out in time, which is what people expect to compare.
export function readChange({ name, before, after, unit, baselines = [], fmtTime, timeShown }) {
  if (!before) {
    return { verdict: 'New in the newer run', text: [`${name} had too few experiments in the older run to draw a curve. Lower “Min points” to compare rough curves.`] };
  }
  if (!after) {
    return { verdict: 'Missing from the newer run', text: [`${name} had too few experiments in the newer run to draw a curve. If you optimized it away, that is the expected result.`] };
  }
  const d = after.impact - before.impact;
  const [b0, b1] = baselines;
  const haveTime = fmtTime && b0 > 0 && b1 > 0;
  const share0 = share(before.series[0]);
  const share1 = share(after.series[0]);
  const cost0 = haveTime ? b0 * share0 : 0;
  const cost1 = haveTime ? b1 * share1 : 0;
  const numbers = haveTime && share0 > 0 && share1 > 0
    ? `Before, ${unit} took about ${fmtTime(b0)}, and this line accounted for about ${fmtTime(cost0)} of it (${pctAbs(share0)}). After, ${unit} takes about ${fmtTime(b1)}, and this line about ${fmtTime(cost1)} (${pctAbs(share1)}).`
    : null;
  const pointer = haveTime && !timeShown ? ' Switch the chart to Time to see both runs on one scale.' : '';

  if (Math.abs(d) < 0.01) {
    return { verdict: 'About the same', text: [`Impact moved from ${pctAbs(before.impact)} to ${pctAbs(after.impact)}, within noise. This line matters as much as before.`, numbers].filter(Boolean) };
  }
  if (d < 0) {
    const text = [`Impact fell from ${pctAbs(before.impact)} to ${pctAbs(after.impact)}.`];
    if (numbers) {
      text.push(numbers);
      text.push(`So removing this line entirely would now save about ${fmtTime(cost1)} instead of ${fmtTime(cost0)}. ${b1 < b0 ? 'The program got faster; ' : ''}there is simply less left to gain here. Coz’s percentages are measured against each run’s own speed, so the curve drops even though nothing got worse.${pointer}`);
    } else {
      text.push('Usually this means the line, or the code around it, got faster: it is now a smaller share of each unit of progress, so speeding it up further pays off less (Amdahl’s law). If you just optimized it, this is what success looks like.');
    }
    return { verdict: 'Less to gain than before', text };
  }
  const text = [`Impact rose from ${pctAbs(before.impact)} to ${pctAbs(after.impact)}.`];
  if (numbers) {
    text.push(numbers);
    text.push(Math.abs(cost1 - cost0) <= 0.15 * cost0
      ? `The line itself costs about the same time as before, but ${unit} got shorter, so it is now a bigger share of what is left. That makes it a candidate for the next optimization.${pointer}`
      : `It now accounts for a bigger share of the remaining time. That makes it a candidate for the next optimization.${pointer}`);
  } else {
    text.push('The line now accounts for a bigger share of the remaining time, often because other code got faster. That can make it the next thing to optimize.');
  }
  return { verdict: 'More to gain than before', text };
}

// ---------- guided tour ----------

let tour = null;

export function startTour(steps) {
  endTour();
  const overlay = document.createElement('div');
  overlay.className = 'tour-spot';
  const card = document.createElement('div');
  card.className = 'tour-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'false');
  card.setAttribute('aria-labelledby', 'tour-title');
  document.body.append(overlay, card);
  const onKey = (e) => {
    if (e.key === 'Escape') endTour();
    else if (e.key === 'ArrowRight') go(tour.i + 1);
    else if (e.key === 'ArrowLeft') go(tour.i - 1);
  };
  const onResize = () => go(tour.i);
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  tour = { steps, i: 0, overlay, card, onKey, onResize };

  function go(i) {
    if (i < 0) return;
    if (i >= steps.length) return endTour();
    tour.i = i;
    const step = steps[i];
    const target = step.target();
    if (!target) return go(i + 1);
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = target.getBoundingClientRect();
    const pad = 6;
    Object.assign(overlay.style, {
      left: r.left - pad + 'px', top: r.top - pad + 'px',
      width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px',
    });
    card.innerHTML = '';
    const count = document.createElement('div');
    count.className = 'tour-count';
    count.textContent = `${i + 1} of ${steps.length}`;
    const h = document.createElement('h2');
    h.id = 'tour-title';
    h.textContent = step.title;
    card.append(count, h);
    for (const t of step.text) {
      const p = document.createElement('p');
      p.textContent = t;
      card.append(p);
    }
    const nav = document.createElement('div');
    nav.className = 'tour-nav';
    const skip = button('Close', 'ghost', endTour);
    const back = button('Back', 'ghost', () => go(i - 1));
    back.disabled = i === 0;
    const next = button(i === steps.length - 1 ? 'Done' : 'Next', 'primary', () => go(i + 1));
    nav.append(skip, back, next);
    card.append(nav);
    // Place the card beside the target, where there is room.
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let left = r.right + 16, top = r.top;
    if (left + cw > window.innerWidth - 8) left = r.left - cw - 16;
    if (left < 8) { left = Math.min(window.innerWidth - cw - 8, Math.max(8, r.left)); top = r.bottom + 16; }
    if (top + ch > window.innerHeight - 8) top = Math.max(8, r.top - ch - 16);
    if (top < 8 || top + ch > window.innerHeight - 8) top = Math.max(8, window.innerHeight - ch - 8);
    card.style.left = left + 'px';
    card.style.top = top + 'px';
    next.focus();
  }
  go(0);
}

function button(text, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

export function endTour() {
  if (!tour) return;
  tour.overlay.remove();
  tour.card.remove();
  document.removeEventListener('keydown', tour.onKey);
  window.removeEventListener('resize', tour.onResize);
  tour = null;
  document.getElementById('tourBtn')?.focus();
}
