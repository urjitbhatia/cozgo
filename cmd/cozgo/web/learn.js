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
    body: 'Payoff is how Coz ranks lines. Samples is how a regular sampling profiler would rank them: the gap between the two orders is what causal profiling adds. When comparing runs, Time saved puts the code that improved most first.',
  },
  minPoints: {
    title: 'Min points: how much evidence a line needs',
    body: 'Coz tests each line at several speedups (0%, 5%, 10% … 100%). Every speedup it managed to test becomes one point on that line’s curve. A line tested at only two or three speedups gives a curve that is mostly guesswork, so lines with fewer points than this number are hidden from the list. The default, 3, shows nearly everything. Raise it (say to 6 or 10) to keep only lines Coz measured thoroughly; lower it to 2 to see every line Coz touched, however briefly.',
  },
  pointNameLatency: {
    title: 'Your progress point',
    body: 'This is the name you gave a transaction in your code, with cozgo.Begin("name") and cozgo.End("name"). Every time on this page is per one such transaction: from its Begin to its End. Pick a different one under Progress point.',
  },
  pointNameThroughput: {
    title: 'Your progress point',
    body: 'This is the name you gave a unit of work in your code, with cozgo.NamedProgress("name") or cozgo.Progress(). Every time on this page is per one unit: the time between two calls to it. Pick a different one under Progress point.',
  },
  notAttributed: {
    title: 'Not attributed',
    body: 'Time Coz measured in the whole transaction that it could not tie to any one line, for example lines it never tested or time spent waiting. It is part of the total, not an error.',
  },
  curve: {
    title: 'Speedup curve',
    body: 'A small version of the line’s causal curve. Every row uses the same vertical scale, so a taller curve really is a bigger payoff.',
  },
  impact: {
    title: 'Payoff',
    body: 'The average program speedup across the line speedups Coz tried: the area under the curve divided by its width (Coz calls it impact). +20% means that, on average, speeding this line up sped the program up by a fifth.',
  },
  max: {
    title: 'Best case',
    body: 'The largest program speedup measured for this line, usually at or near 100% line speedup. Roughly the share of the work this line is responsible for.',
  },
  experiments: {
    title: 'Experiments',
    body: 'How many times Coz virtually sped this line up and measured the result. More experiments means a more trustworthy curve; under about 30, treat its shape as rough.',
  },
  samples: {
    title: 'Samples',
    body: 'How often this line was running when Coz sampled the program: what a regular profiler shows. A hot line is not necessarily an important one; compare with Payoff.',
  },
  lineSpeedup: {
    title: 'Line speedup (x axis)',
    body: 'How much faster Coz pretended this line was. Coz does not change the line: it slows everything else down by the same amount, which has the same relative effect.',
  },
  programSpeedup: {
    title: 'Program speedup (y axis)',
    body: 'How much faster the progress point got as a result, relative to this run’s own speed. 0% means no effect; below 0% means the program got slower.',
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
    title: 'Time, before → after',
    body: 'Estimated time this line accounts for in each unit of progress: its share of the time (fitted from its whole Coz curve) times the time per unit. Roughly what you would save by making the line free.',
  },
  costChange: {
    title: 'Change',
    body: 'How the line’s estimated time per unit of progress changed. “≈ same” means the difference is within what Coz’s measurements can tell apart.',
  },
  estimated: {
    title: 'How the times are measured',
    body: 'The total comes from Coz’s experiments where nothing was sped up: the time between progress points (or between Begin and End). Each line’s part is its share of that, fitted from its causal curve. Coz’s own overhead is included, so compare runs with each other rather than with production timings.',
  },
  fewMeasurements: {
    title: 'Not enough measurements',
    body: 'Coz ran fewer than 30 experiments on these lines in at least one run, or measured them in only one run. Their numbers are mostly noise, so they are kept out of the ranking. Coz picks lines in proportion to how often they run; run the program longer to measure rare ones.',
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
  if (rank && total) text.push(`It ranks #${rank} of ${total} by payoff.`);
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

// readLineChange explains one line's time before and after, per unit of
// progress: { verdict, text: [paragraphs] }. Times, unlike Coz's percentages,
// are on one scale across runs.
export function readLineChange({ name, unit, unitShort, c0, c1, b0, b1, same, fmtTime }) {
  const s0 = c0 / b0, s1 = c1 / b1;
  const share = `Before, ${unit} took ${fmtTime(b0)} and ${name} accounted for about ${fmtTime(c0)} of it (${pctAbs(s0)}). After, ${unit} takes ${fmtTime(b1)} and this line about ${fmtTime(c1)} (${pctAbs(s1)}).`;
  if (same) {
    const text = [share];
    text.push(b1 < b0
      ? `The line costs about the same time as before, but the rest got faster, so it is now a bigger share of each ${unitShort}. If you want more speed, it is a candidate for the next optimization: see “Room left to improve”.`
      : 'The line costs about the same time as before: whatever changed between the runs did not touch it.');
    return { verdict: 'Unchanged', text };
  }
  if (c1 < c0) {
    return {
      verdict: `Got faster: saves ${fmtTime(c0 - c1)} ${'per ' + unitShort}`,
      text: [share, `Making the line free now would save about ${fmtTime(c1)} instead of ${fmtTime(c0)}. That is why Coz’s curve for it is lower in the After run: there is less left to gain, not because anything got worse.`],
    };
  }
  return {
    verdict: `Got slower: costs ${fmtTime(c1 - c0)} more ${'per ' + unitShort}`,
    text: [share, 'The line itself now takes longer. If that was not intended, look at what changed in or around it.'],
  };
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
