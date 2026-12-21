// "How it works": a page that explains causal profiling as a whole, using the
// open profile's own numbers where it can. The hover hints explain single
// terms; this explains the method and who decides what.

function h(tag, attrs = {}, parent, kids = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (v != null) e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  if (parent) parent.appendChild(e);
  return e;
}

// p appends a paragraph; **bold** runs become <b>.
function p(parent, text) {
  const e = h('p', {}, parent);
  text.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
    if (part.startsWith('**')) h('b', { text: part.slice(2, -2) }, e);
    else if (part) e.append(part);
  });
  return e;
}

function section(parent, id, title) {
  const s = h('section', { class: 'guide-section', id: `guide-${id}`, 'aria-labelledby': `guide-${id}-h` }, parent);
  h('h2', { id: `guide-${id}-h`, text: title }, s);
  return s;
}

// ctx: { point, kind, profiles: [{ name, experiments, runs }], lineCount,
//        top: { name, series, impact, max, experiments } | null,
//        flat: { name, series } | null, compare, drawChart, pct, num }
export function renderGuide(box, ctx, onClose) {
  box.innerHTML = '';
  const wrap = h('div', { class: 'guide-wrap' }, box);
  const head = h('div', { class: 'guide-head' }, wrap);
  h('h1', { text: 'How causal profiling works' }, head);
  const close = h('button', { type: 'button', class: 'ghost', text: 'Back to the profile', title: 'Esc' }, head);
  close.addEventListener('click', onClose);
  p(wrap, 'A regular profiler tells you where your program spends its time. Coz answers a different question: **if this line were faster, would the program be faster?** Often the hottest line is not the answer, because its work overlaps with something slower.').classList.add('guide-lede');

  const toc = h('nav', { class: 'guide-toc', 'aria-label': 'Sections' }, wrap);
  const sections = [
    ['who', 'Who decides what'],
    ['experiment', 'One experiment, step by step'],
    ['curve', 'From experiments to a curve'],
    ['reading', 'Reading a curve'],
    ['ranking', 'How lines are ranked'],
    ['compare', 'Comparing two runs'],
    ['data', 'Getting good data from a big program'],
  ];
  for (const [id, title] of sections) {
    const a = h('a', { href: `#guide-${id}`, text: title }, toc);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      box.querySelector(`#guide-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  const pt = ctx.point;
  const ptName = pt && pt !== '*' ? pt : 'your progress point';

  // Who decides what.
  let s = section(wrap, 'who', 'Who decides what');
  const grid = h('div', { class: 'guide-who' }, s);
  const you = h('div', { class: 'card' }, grid);
  h('h3', { text: 'You decide' }, you);
  const ul1 = h('ul', {}, you);
  for (const t of [
    'What “faster” means: where the progress points go in your code (cozgo.Begin/End for latency, NamedProgress for throughput).',
    'How long and how often the program runs under Coz, and with what workload.',
    'Which of the top-ranked lines to actually work on, and how.',
  ]) h('li', { text: t }, ul1);
  const coz = h('div', { class: 'card' }, grid);
  h('h3', { text: 'Coz decides' }, coz);
  const ul2 = h('ul', {}, coz);
  for (const t of [
    'Which line to test in each experiment. You never pick lines for Coz.',
    'How much faster to pretend that line is.',
    'How fast the progress point moved during the experiment.',
  ]) h('li', { text: t }, ul2);
  p(s, 'This viewer then ranks the lines Coz tested. **The ranking is a shortlist, not an instruction:** a line near the top is one where effort is likely to pay off, but only you know whether it can be made faster, and at what cost.');

  // One experiment.
  s = section(wrap, 'experiment', 'One experiment, step by step');
  const ol = h('ol', { class: 'guide-steps' }, s);
  for (const t of [
    '**Pick a line.** Coz samples the program constantly and picks a line that was running in a recent sample. Lines that run more often are picked more often; lines that never run are never tested.',
    '**Pick a speedup.** Coz chooses how much faster to pretend the line is: 0%, 5%, 10% … up to 100%. A good share of experiments use 0%, which gives the baseline to compare against.',
    '**Pretend the line is faster.** Coz cannot make your code faster, so it does the next best thing: every time the chosen line runs in one thread, it briefly pauses all the other threads. Relative to everything else, the line now finishes sooner. That is a virtual speedup.',
    `**Measure.** For a fraction of a second Coz counts how fast ${ptName} moves, then subtracts the pauses it added. The result is how much faster the program would have been with that line really sped up.`,
  ]) p(h('li', {}, ol), t);
  const totals = ctx.profiles.map((f) => `${ctx.num(f.experiments)} experiments in ${f.name}`).join(' and ');
  p(s, `Coz repeats this for as long as the program runs. This profile has ${totals}, spread over ${ctx.num(ctx.lineCount)} lines.`);

  // From experiments to a curve.
  s = section(wrap, 'curve', 'From experiments to a curve');
  p(s, 'Group a line’s experiments by the speedup Coz pretended, average each group, and you get one point per speedup. Join the points and you have that line’s **causal curve**: across, how much faster the line was made; up, how much faster the program got.');
  if (ctx.top) {
    const card = h('div', { class: 'card' }, s);
    h('h3', { text: `Example from this profile: ${ctx.top.name}` }, card);
    const chart = h('div', { class: 'chart' }, card);
    ctx.drawChart(chart, [{ label: ctx.top.name, color: 'var(--accent)', series: ctx.top.series }]);
    const ms = ctx.top.series.measurements;
    p(card, `Coz ran ${ctx.num(ctx.top.experiments)} experiments on this line, at ${ms.length} different speedups. Each dot is one speedup’s average. At 100% (the line taking no time at all) the program would get about ${ctx.pct(ctx.top.max, false)} faster.`).classList.add('note');
  }
  p(s, 'Each dot is an average of real, noisy measurements. A curve built from many experiments is trustworthy; one built from a handful is not, which is why lines with too few are set aside under “Not enough measurements”, and why **Min points** lets you hide curves with too few dots.');

  // Reading a curve.
  s = section(wrap, 'reading', 'Reading a curve');
  const shapes = h('div', { class: 'guide-shapes' }, s);
  for (const [title, path, text] of [
    ['Climbs steadily', 'M4,52 L116,8', 'The line is on the critical path. Every bit faster makes the program faster. A strong candidate.'],
    ['Climbs, then levels off', 'M4,52 C30,20 50,14 116,12', 'A modest improvement captures most of the gain; past that, something else becomes the bottleneck.'],
    ['Flat', 'M4,40 L116,40', 'Not on the critical path. Even making the line free would not help: its work overlaps with something slower. Often a line a regular profiler calls hot.'],
    ['Goes down', 'M4,32 C40,36 80,46 116,54', 'Speeding it up would hurt, usually contention: it competes for a lock or channel, and finishing sooner just makes others wait more.'],
  ]) {
    const c = h('div', { class: 'card shape' }, shapes);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 120 60');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `<line x1="4" x2="116" y1="40" y2="40" class="zero"/><path d="${path}" class="series" stroke="var(--accent)"/>`;
    h('div', { class: 'chart' }, c).append(svg);
    h('h3', { text: title }, c);
    p(c, text);
  }
  p(s, 'Turn on **Learning mode** to get this reading written out next to each line’s curve.');

  // Ranking.
  s = section(wrap, 'ranking', 'How lines are ranked');
  p(s, 'The list ranks lines by **Payoff**: the average height of the curve across the speedups Coz tried. +20% means that, averaged over small and large improvements to the line, the program got a fifth faster. **Best case** is the highest point, roughly the share of each unit of progress the line is responsible for.');
  p(s, 'Payoff favors lines where even a partial improvement helps, because in practice you rarely make a line 100% faster. A line with a high Best case but low Payoff only pays off if you can nearly eliminate it.');
  if (ctx.flat) p(s, `Compare with samples: ${ctx.flat.name} runs a lot, but its curve is flat, so it ranks low. A sampling profiler would have sent you there first.`);

  // Comparing two runs.
  s = section(wrap, 'compare', 'Comparing two runs');
  p(s, 'Open two profiles (before and after a change) and the viewer leads with **time**: how long each unit of progress took in each run, and which functions the time came from. Times are on one scale across runs, so they can be compared directly.');
  p(s, 'Coz’s curves cannot. Their percentages are relative to each run’s own speed, so after you optimize a line its curve drops, because there is less left to gain, even though the program got faster. That is why the curves live on the **Room left to improve** tab: they rank what to work on next, not what changed.');

  // Big programs.
  s = section(wrap, 'data', 'Getting good data from a big program');
  const ul3 = h('ul', {}, s);
  for (const t of [
    '**Run longer, or several times.** Coz spreads its experiments over every line that runs. A big program has many more lines, so each gets fewer experiments. Coz appends every run to the same profile, and the viewer pools them.',
    '**Use a realistic, steady workload.** Coz measures how fast the progress point moves; a workload that idles or changes shape mid-run adds noise.',
    '**Put progress points around what you care about.** One Begin/End pair around a request handler answers “what makes a request slow?”. A NamedProgress at the end of a batch answers “what limits throughput?”.',
    '**Expect totals, not a breakdown, in concurrent code.** Per-line time estimates only add up when the timed work is mostly sequential. When they don’t, the summary shows totals only, and the curves are still valid.',
    '**Filter by owner.** Lines in the Go runtime or a dependency are worth knowing about, but you change them indirectly (allocate less, block less, call less). The Show chips at the top separate them.',
  ]) p(h('li', {}, ul3), t);
}
