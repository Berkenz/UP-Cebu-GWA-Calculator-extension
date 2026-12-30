// GWA planner page: future semesters, honors targets, and per-subject grade calculators.
// State lives in chrome.storage.local under `gwaPlanner`; AMIS grades are read from what content.js imports.
const E = globalThis.GwaEngine;
const PLANS = globalThis.STUDY_PLANS;
const STORE_KEY = 'gwaPlanner';
const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];

// `own`: the student builds the semesters by hand instead of following the study plan
let state = { tab: 'plan', programId: '', own: false, startIndex: 0, target: '', manual: { gwa: '', units: '' }, terms: [], basis: '', courses: [], courseId: '', columns: false };
let stored = {}; // what the AMIS window saved, plus the student's edits to it
let history = []; // finished terms in order, from `E.pastTerms`
const ME = crypto.randomUUID(); // tells this page's own saves apart from other tabs'
const openPast = new Set(); // labels of finished terms opened for editing
const openDetails = new Set(); // ids of expanded <details>, which a re-render would otherwise close
let amis = null; // the student's program on AMIS: { label, text }
let choosing = false; // the course list was opened by hand
let pending = ''; // course picked, but not yet whether to follow its study plan
let notice = { at: '', text: '' }; // result of the last Fill, shown beside the control that caused it

// ── HTML helper: every interpolated value is escaped unless it is itself `h` output ──
class Html { constructor(text) { this.text = text; } }
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const out = (v) => v == null || v === false ? '' : v instanceof Html ? v.text : Array.isArray(v) ? v.map(out).join('') : esc(v);
const h = (parts, ...values) => new Html(parts.reduce((s, p, i) => s + out(values[i - 1]) + p));

const uid = () => crypto.randomUUID().slice(0, 8);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fixed = (n, digits = 4) => n == null ? '—' : n.toFixed(digits);
/** Needed averages round toward the stricter grade, so following them never falls short. */
const strict = (n) => (Math.floor(n * 100 + 1e-6) / 100).toFixed(2);
const termTitle = (t) => t.sem === 3 ? `${ORDINAL[t.year]} Year, Midyear` : `${ORDINAL[t.year]} Year, ${ORDINAL[t.sem]} Semester`;

// ── Reading the state ──
const program = () => PLANS.find((p) => p.id === state.programId);
const rows = (term) => term.subjects.map((s) => ({ ...s, units: E.num(s.units) || 0 }));
const planned = () => state.terms.flatMap(rows);
const locked = (list) => list.map((s) => (s.auto ? { ...s, grade: null } : s));
const openUnits = (list) => list.filter((s) => E.counts(s) && !s.grade).reduce((n, s) => n + s.units, 0);
const plus = (a, b) => ({ units: a.units + b.units, points: a.points + b.points });
const termLoad = (subjects) => subjects.filter(E.counts).reduce((n, s) => n + (E.num(s.units) || 0), 0);
const historyBasis = () => history.map((t) => t.label + ':' + t.subjects.length).join('|');

function earned() {
  if (history.length) return E.gwa(history.flatMap((t) => t.subjects));
  const gwa = E.num(state.manual.gwa);
  const units = E.num(state.manual.units);
  return gwa >= 1 && gwa <= 5 && units ? { units, points: gwa * units, gwa } : { units: 0, points: 0, gwa: null };
}

/** AMIS grades plus typed grades; suggested grades still count as open. */
const settled = () => plus(earned(), E.gwa(locked(planned())));

// ── Building the plan ──
function rebuild(startIndex) {
  const plan = program();
  const typed = state.terms.flatMap((t) => t.subjects).filter((s) => s.grade && !s.auto && !s.placeholder);
  state.startIndex = startIndex;
  state.basis = historyBasis();
  state.terms = !plan ? [] : E.remainingPlan(plan, startIndex, history).terms.map((t, i) => ({
    id: uid(), year: t.year, sem: t.sem, target: '', open: i === 0,
    prescribed: termLoad(plan.terms[startIndex + i].subjects),
    subjects: t.subjects.map((s) => {
      const kept = typed.findIndex((x) => x.code === s.code);
      return { ...s, id: uid(), grade: kept < 0 ? null : typed.splice(kept, 1)[0].grade };
    }),
  }));
}

/** Study plans that fit the program AMIS reports. */
function amisPlans() {
  const years = history.map((t) => E.parseTerm(t.label).year).filter((y) => y < 9999);
  return amis ? E.matchPrograms(amis.text, PLANS, years.length ? Math.min(...years) : undefined) : [];
}

function missingSubjects() {
  const plan = program();
  if (!plan || state.own || !history.length) return [];
  const inPlan = state.terms.flatMap((t) => t.subjects).filter((s) => s.backlog).map((s) => s.code);
  return E.remainingPlan(plan, state.startIndex, history).missing.filter((s) => {
    const i = inPlan.indexOf(s.code);
    if (i >= 0) inPlan.splice(i, 1);
    return i < 0;
  });
}

/** Study plan subjects the student removed from a planned term. */
function removedSubjects(term) {
  const plan = program();
  if (!plan || state.own) return [];
  const from = E.remainingPlan(plan, state.startIndex, history).terms.find((t) => t.year === term.year && t.sem === term.sem);
  return from ? E.removedFromPlan(from.subjects, term.subjects, state.terms.filter((t) => t !== term).flatMap((t) => t.subjects)) : [];
}

/** Semesters lighter than Latin honors allow (UP Code, Art. 414), from AMIS and from the plan. */
function lightSemesters() {
  const plan = program();
  const known = history.map((t) => ({ ...E.parseTerm(t.label), label: E.termName(t.label), load: termLoad(t.subjects.map((s) => ({ ...s, omit: false }))) }));
  const first = Math.min(...known.map((t) => t.year));
  const past = known.filter((t) => t.sem < 3).map((t) => {
    const match = plan && plan.terms.find((p) => p.year === t.year - first + 1 && p.sem === t.sem);
    return { ...t, min: Math.min(E.FULL_LOAD, (match && termLoad(match.subjects)) || E.FULL_LOAD) };
  });
  const future = state.terms.filter((t) => t.sem < 3).map((t) => ({ label: termTitle(t), load: termLoad(t.subjects), min: Math.min(E.FULL_LOAD, t.prescribed || E.FULL_LOAD) }));
  return [...past, ...future].filter((t) => t.load < t.min);
}

// ── Auto-fill ──
function fill(terms, target, done, at) {
  const goal = E.num(target);
  if (goal == null || goal < 1 || goal > 3) return say(at, 'Enter a target from 1.00 to 3.00.');
  const open = terms.flatMap((t) => t.subjects).filter((s) => E.counts(s) && (s.auto || !s.grade) && E.num(s.units));
  if (!open.length) return say(at, 'Every subject already has a grade you typed. Clear one to get suggestions.');
  const units = open.map((s) => ({ units: E.num(s.units) }));
  const grades = E.autofill(units, goal, done);
  if (!grades) {
    const { best } = E.outlook(done, units.reduce((n, s) => n + s.units, 0), goal);
    return say(at, `${goal.toFixed(2)} is out of reach. Straight 1.00s from here end at ${fixed(best)}.`);
  }
  open.forEach((s, i) => { s.grade = grades[i]; s.auto = true; });
  filled = open.map((s) => s.id);
  say(at, `Suggested grades filled in for ${plural(open.length, 'subject')}.`);
}
const say = (at, text) => { notice = { at, text }; };
const noticeFor = (at) => notice.at === at && h`<p class="notice" data-flip="notice">${notice.text}</p>`;

// ── Icons (24px stroke paths) ──
const ICONS = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M7 7l10 10M17 7L7 17',
  circle: 'M12 5a7 7 0 100 14 7 7 0 000-14z',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M9 6l6 6-6 6',
  list: 'M5 7h14M5 12h14M5 17h14',
  columns: 'M6 5v14M12 5v14M18 5v14',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 11v5M13.5 11v5',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  out: 'M8 16L17 7M9 7h8v8',
  warn: 'M12 8v5M12 16.5v.01M12 3.5l9 16H3z',
};
const icon = (name) => h`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

// ── Views: score card ──
function outlookText(o, units, max) {
  if (o.best == null) return 'No units yet';
  if (!units) return o.status === 'secured' ? 'What these grades get you' : `Missed by ${(Math.ceil((o.best - max) * 1e4 - 1e-6) / 1e4).toFixed(4)}`;
  if (o.status === 'secured') return 'Secured, even with straight 3.00s';
  if (o.status === 'impossible') return `Out of reach. Best possible is ${fixed(o.best)}`;
  return `Average ${strict(o.needed)} on ${plural(units, 'open unit')}`;
}

function goals(list, done, units, act) {
  const all = list.map((g) => ({ g, o: E.outlook(done, units, g.max) }));
  // Only the highest one is awarded, so anything below a secured one says nothing new.
  const top = all.findIndex((x) => x.o.status === 'secured');
  return h`<ul class="goals">${(top < 0 ? all : all.slice(0, top + 1)).map(({ g, o }) => {
    const { status } = o;
    return h`<li class="goal is-${status} ${g.cls}">
      <span class="goal-mark">${icon({ secured: 'check', impossible: 'close', possible: 'circle' }[status])}</span>
      <span class="goal-name">${g.title} <small>${g.max.toFixed(2)}</small></span>
      <span class="goal-text">${outlookText(o, units, g.max)}</span>
      ${status === 'possible' && units > 0 && h`<button type="button" class="pill" data-act="${act}" data-target="${g.max}" id="${act}-${g.max}" aria-label="Fill grades for ${g.title}">Fill</button>`}
    </li>`;
  })}</ul>`;
}

/** Half-circle gauge: the arc fills toward 1.00, and the thin inner arc is where the final GWA can still land. */
function gauge(done, units, now, projected) {
  const shown = projected || now;
  const end = Math.min(3, Math.max(2.25, ...[now, projected].filter(Boolean).map((g) => Math.ceil((g + 0.1) * 4) / 4)));
  const deg = (g) => +(Math.max(0, Math.min(1, (end - g) / (end - 1))) * 180).toFixed(2);
  const hasRange = done.units + units > 0;
  const o = E.outlook(done, units, 1);
  const from = hasRange ? deg(o.worst) : 0;
  const span = hasRange ? Math.max(1.5, deg(o.best) - from) : 0;
  const at = (g, r) => {
    const a = (deg(g) * Math.PI) / 180;
    return [160 - r * Math.cos(a), 166 - r * Math.sin(a)].map((n) => n.toFixed(1));
  };
  const outer = 'M32 166A128 128 0 0 1 288 166';
  const mark = (g, name) => g && h`<g class="gauge-${name}" data-tween="transform" data-key="mark-${name}" style="transform:rotate(${deg(g)}deg)"><circle cx="32" cy="166" r="8"/></g>`;
  const honor = E.latinHonors(shown || 0);
  return h`<div class="gauge ${honor ? honor.cls : 'honor-none'}">
    <svg viewBox="0 0 320 190" role="img" aria-label="${hasRange ? `Possible final GWA from ${fixed(o.best)} to ${fixed(o.worst)}.` : 'No units yet.'} Cutoffs: summa 1.20, magna 1.45, cum laude 1.75.">
      <path class="gauge-track" d="${outer}" pathLength="180"/>
      ${shown && h`<path class="gauge-value" d="${outer}" pathLength="180" data-tween="strokeDasharray" data-key="value" style="stroke-dasharray:${deg(shown)}px 999px"/>`}
      ${units > 0 && h`<path class="gauge-range" d="M48 166A112 112 0 0 1 272 166" pathLength="180" data-tween="strokeDasharray strokeDashoffset" data-key="range" style="stroke-dasharray:${span.toFixed(2)}px 999px;stroke-dashoffset:${-from}px"/>`}
      ${E.HONORS.map((g) => {
        const [x1, y1] = at(g.max, 119);
        const [x2, y2] = at(g.max, 137);
        const [x, y] = at(g.max, 149);
        return h`<line class="gauge-cut" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="${g.cls}" x="${x}" y="${y}">${g.max.toFixed(2)}</text>`;
      })}
      ${projected && mark(now, 'now')}${mark(shown, projected ? 'projected' : 'now')}
      <text x="32" y="187">${end.toFixed(2)}</text><text x="288" y="187">1.00</text>
    </svg>
  </div>`;
}

function scoreCard() {
  const now = earned();
  const all = planned();
  const done = settled();
  const units = openUnits(locked(all));
  const entered = E.gwa(all);
  const total = plus(now, entered);
  const projected = entered.units && total.units ? total.points / total.units : null;
  const shown = projected || now.gwa;
  const honor = E.latinHonors(shown || 0);
  const ready = termLoad(all) > 0; // with nothing planned there is nothing left to aim for
  return h`<aside class="score" aria-label="Your standing">
    <div class="score-top">
      ${gauge(done, units, now.gwa, projected)}
      <div class="score-figure">
        <span class="score-label">${projected ? 'Projected GWA' : 'GWA now'}</span>
        <strong data-count="${shown || ''}" data-key="gwa">${fixed(shown)}</strong>
        <span class="score-honor ${honor ? honor.cls : 'honor-none'}">${!shown ? 'Waiting for your grades' : honor ? honor.title : 'Below Latin honors'}</span>
      </div>
    </div>
    <dl class="stats">
      <div><dt>${projected ? h`<i class="dot"></i>Now` : 'Now'}</dt><dd>${fixed(now.gwa)}</dd></div>
      <div><dt>Units done</dt><dd>${now.units}</dd></div>
      <div><dt>${ready && h`<i class="line"></i>`}Units open</dt><dd>${units}</dd></div>
    </dl>
    ${ready ? h`<h2>Latin honors</h2>
      ${goals(E.HONORS, done, units, 'fill-all')}
      <div class="own-target">
        <label for="target">Your own target</label>
        <input id="target" inputmode="decimal" autocomplete="off" placeholder="1.60" value="${state.target}" data-bind="target">
        <button type="button" class="pill" id="fill-own" data-act="fill-all">Fill</button>
      </div>
      ${noticeFor('all')}
      ${all.some((s) => s.auto) && h`<button type="button" class="link" id="clear-auto" data-act="clear-auto">Clear suggested grades</button>`}`
    : h`<p class="score-hint">Once your semesters are in, this card shows which honors are still within reach.</p>`}
  </aside>`;
}

// ── Views: choosing a course ──
function standingCard() {
  if (history.length) {
    return h`<section class="card imported" data-flip="standing"><span class="badge-icon">${icon('check')}</span>
      <div><h3>${plural(history.length, 'term')} imported from AMIS</h3><p>Your GWA is up to date with your last import.</p></div></section>`;
  }
  return h`<section class="card standing-form" data-flip="standing">
    <div><h3>Bring in your grades</h3>
      <p>Log in to AMIS and press <b>Import grades</b> in the GWA window. They show up here on their own.</p>
      <a class="button" href="https://amis.upcebu.edu.ph" target="_blank" rel="noopener">Open AMIS ${icon('out')}</a></div>
    <div class="or"><span>or type them</span></div>
    <div class="fields">
      <label>GWA so far <input id="m-gwa" class="num" inputmode="decimal" placeholder="1.6250" value="${state.manual.gwa}" data-bind="manual.gwa"></label>
      <label>Units counted <input id="m-units" class="num" inputmode="decimal" placeholder="96" value="${state.manual.units}" data-bind="manual.units"></label>
    </div></section>`;
}

function courseCard(p) {
  return h`<li data-flip="p-${p.id}"><button type="button" class="course" id="p-${p.id}" data-act="choose" data-id="${p.id}" aria-pressed="${p.id === state.programId ? 'true' : 'false'}">
    <span><b>${p.name}</b><small>${p.curriculum} curriculum</small></span>${icon(p.id === state.programId ? 'check' : 'arrow')}</button></li>`;
}

function chooseView() {
  const started = state.programId || state.terms.length > 0;
  const colleges = [...new Set(PLANS.map((p) => p.college))];
  const mine = amisPlans();
  return h`<main class="choose">
    <header class="intro" data-flip="intro">
      <h2>${started ? 'Change your course' : 'Know the grades you need, before the semester starts'}</h2>
      <p>${started ? 'Your semesters rebuild from the new study plan.' : 'Pick your course and your study plan fills itself in, minus everything you already passed.'}</p>
      ${started && h`<button type="button" class="button" id="keep" data-act="keep">Keep ${program() ? program().name : 'my plan'}</button>`}
    </header>
    ${!started && standingCard()}
    ${mine.length > 0 && h`<section class="college"><h3>Your course on AMIS</h3><ul class="courses">${mine.map(courseCard)}</ul></section>`}
    ${amis && !mine.length && caution('c-amis', h`AMIS lists your program as <b>${amis.label}</b>, which has no study plan here yet. Pick the closest course or build your own plan.`)}
    ${colleges.map((college) => h`<section class="college"><h3>${college}</h3>
      <ul class="courses">${PLANS.filter((p) => p.college === college && !mine.includes(p)).map(courseCard)}</ul></section>`)}
    <p class="muted">Course not here? <button type="button" class="link" id="blank" data-act="own" data-id="">Build a plan from scratch</button></p>
  </main>`;
}

/** Irregular students no longer match the study plan, so nothing is filled in before they say so. */
function askView(p) {
  const start = E.nextTermIndex(p, history.map((t) => t.label));
  const { terms } = E.remainingPlan(p, start, history);
  const next = terms[0].subjects;
  const option = (act, title, text, preview) => h`<li data-flip="ask-${act}"><button type="button" class="course answer" id="ask-${act}" data-act="${act}" data-id="${p.id}"><span><b>${title}</b><small>${text}</small></span>${icon('arrow')}<span class="preview">${preview}</span></button></li>`;
  return h`<main class="choose">
    <header class="intro" data-flip="intro">
      <h2>How do you want to plan your semesters?</h2>
      <p>${amisPlans().includes(p) ? 'AMIS has you in' : 'You picked'} <b>${p.name}</b>. The plan here is the ${p.curriculum} curriculum. <button type="button" class="link" id="browse" data-act="browse">Not your course?</button></p>
    </header>
    <ul class="courses">
      ${option('follow', 'Use the study plan', `Adds your ${terms.length === 1 ? 'last semester' : `${terms.length} remaining terms`}, minus what you already passed. You can change any subject after.`,
        h`<em>${termTitle(terms[0])}</em>${next.slice(0, 6).map((s) => h`<i>${s.code}<u>${plural(s.units, 'unit')}</u></i>`)}${next.length > 6 && h`<i>and ${next.length - 6} more</i>`}`)}
      ${option('own', 'Choose my own subjects', 'Starts with an empty semester, so you can add exactly what you’re taking.',
        h`<em>${termTitle(terms[0])}</em>${[62, 44, 54].map((w) => h`<i class="is-empty"><s style="width:${w}%"></s><s></s></i>`)}<i class="is-add">${icon('plus')}Add subject</i>`)}
    </ul>
    ${!history.length && standingCard()}
  </main>`;
}

// ── Views: semesters ──
const gradeSelect = (s, at) => h`<select id="g-${s.id}" class="grade ${s.auto ? 'is-auto' : ''} ${s.grade ? '' : 'is-blank'}" data-grade="${at}" aria-label="Grade for ${s.code || 'new subject'}${s.auto ? ', suggested' : ''}">
  ${E.GRADES.map((g) => h`<option value="${g}" ${s.grade === g && 'selected'}>${g.toFixed(2)}</option>`)}
  <option value="" ${!s.grade && 'selected'}>—</option>
</select>`;

/** @param list 'terms' for a planned term, 'past' for a finished one */
const courseFor = (code) => state.courses.find((x) => x.name && E.courseKey(x.name) === E.courseKey(code));

/** Opens a planned subject under Subject grades, with its percentage once there are scores. */
function breakdownLink(s, t, i) {
  const course = courseFor(s.code);
  const percent = course ? E.subjectGrade(E.received(course)).current : null;
  return h`<button type="button" class="breakdown ${course ? 'is-started' : ''}" id="bd-${s.id}" data-act="breakdown" data-t="${t}" data-i="${i}" aria-label="Grade breakdown for ${s.code}">Breakdown${percent != null && ` ${+percent.toFixed(1)}%`}${icon('chevron')}</button>`;
}

function subjectRow(s, t, i, list = 'terms') {
  const at = `${list}.${t}.subjects.${i}`;
  const note = !E.counts(s) ? 'Not in GWA' : s.backlog && 'From an earlier semester';
  const units = list === 'past' ? s.typed : s.units;
  return h`<li class="subject ${E.counts(s) ? '' : 'is-uncounted'}" data-flip="s-${s.id}">
    <div class="c-code"><input id="c-${s.id}" value="${s.code}" data-bind="${at}.code" autocomplete="off" aria-label="Subject code" placeholder="Subject code">${note && h`<span class="note">${note}</span>`}</div>
    <div class="c-title"><textarea id="n-${s.id}" rows="1" data-bind="${at}.title" aria-label="Title of ${s.code || 'new subject'}" placeholder="Add a title">${s.title}</textarea></div>
    <label class="c-units"><input id="u-${s.id}" inputmode="decimal" value="${units}" data-bind="${at}.units" aria-label="Units for ${s.code || 'new subject'}"><span aria-hidden="true">${E.num(units) === 1 ? 'unit' : 'units'}</span></label>
    <div class="c-grade">${gradeSelect(s, at)}</div>
    ${list === 'terms' && s.code.trim() && !s.placeholder && breakdownLink(s, t, i)}
    <button type="button" class="icon-button" id="r-${s.id}" data-act="${list === 'past' ? 'remove-past' : 'remove-subject'}" data-t="${t}" data-i="${i}" aria-label="Remove ${s.code || 'subject'}" title="Remove">${icon('close')}</button>
  </li>`;
}

/** The line that opens a term, the same for planned and finished ones. */
function termHead({ id, act, t, open, name, about, award, gwa, key }) {
  return h`<h3><button type="button" class="term-head" id="${id}" data-act="${act}" data-t="${t}" aria-expanded="${open ? 'true' : 'false'}">
    ${icon('chevron')}
    <span class="term-name">${name}<small>${about}</small></span>
    ${award && award.title && h`<span class="award ${award.cls}">${award.title}</span>`}
    <span class="term-gwa ${gwa ? '' : 'is-blank'}" data-count="${gwa || ''}" data-key="${key}">${fixed(gwa)}</span>
  </button></h3>`;
}

function termView(term, t) {
  const list = rows(term);
  const result = E.gwa(list);
  const blank = openUnits(list);
  const left = list.filter((s) => E.counts(s) && !s.grade).length;
  const award = result.gwa && !blank && term.sem < 3 && E.scholar(list, term.prescribed); // no scholars in midyear
  const gone = term.open ? removedSubjects(term) : [];
  return h`<section class="card term ${term.open ? 'is-open' : ''}" data-flip="t-${term.id}">
    ${termHead({
      id: 't-' + term.id, act: 'toggle-term', t, open: term.open, name: termTitle(term), award, gwa: result.gwa, key: 'gwa-' + term.id,
      about: `${plural(list.length, 'subject')}, ${plural(termLoad(list), 'unit')}${result.gwa && left ? `, ${plural(left, 'grade')} to go` : ''}`,
    })}
    ${term.open && h`<div class="term-body" data-flip="b-${term.id}">
      <ul class="subjects">${term.subjects.map((s, i) => subjectRow(s, t, i))}</ul>
      <div class="row-actions">
        <button type="button" class="link" id="add-${term.id}" data-act="add-subject" data-t="${t}">${icon('plus')}Add subject</button>
        ${gone.length > 0 && h`<button type="button" class="link" id="back-${term.id}" data-act="restore" data-t="${t}" title="${gone.map((s) => s.code).join(', ')}">${icon('undo')}Bring back ${plural(gone.length, 'subject')} from the study plan</button>`}
        <button type="button" class="link quiet" id="del-${term.id}" data-act="remove-term" data-t="${t}">Remove semester</button>
      </div>
      <div class="own-target">
        <label for="tt-${term.id}">Your own target for this ${term.sem === 3 ? 'term' : 'semester'}</label>
        <input id="tt-${term.id}" inputmode="decimal" autocomplete="off" placeholder="1.60" value="${term.target}" data-bind="terms.${t}.target">
        <button type="button" class="pill" id="ft-${term.id}" data-act="fill-term-${t}">Fill</button>
      </div>
      ${noticeFor(term.id)}
    </div>`}
  </section>`;
}

function pastView(term, t) {
  const open = openPast.has(term.label);
  const { units, gwa } = E.gwa(term.subjects);
  return h`<div class="card past-term ${open ? 'is-open' : ''}" data-flip="past-${term.label}">
    ${termHead({
      id: 'past-' + t, act: 'toggle-past', t, open, name: E.termName(term.label), gwa, key: 'gwa-' + term.label,
      award: E.parseTerm(term.label).sem < 3 && E.scholar(term.subjects), // no scholars in midyear
      about: `${plural(term.subjects.length, 'subject')}, ${plural(units, 'unit')}${term.edited ? ', edited by you' : ''}`,
    })}
    ${open && h`<div class="term-body past-editor" data-flip="pb-${term.label}">
      ${term.stale && caution('c-stale-' + t, h`<p>AMIS has changed this semester since you edited it. Your version is the one being used.</p>
        <button type="button" class="button" id="amis-${t}" data-act="reset-past" data-t="${t}">Use AMIS grades</button>`)}
      <ul class="subjects">${term.subjects.map((s, i) => subjectRow(s, t, i, 'past'))}</ul>
      <div class="row-actions">
        <button type="button" class="link" id="add-past-${t}" data-act="add-past" data-t="${t}">${icon('plus')}Add subject</button>
        ${term.edited && !term.stale && h`<button type="button" class="link quiet" id="reset-${t}" data-act="reset-past" data-t="${t}">Go back to AMIS grades</button>`}
      </div></div>`}
  </div>`;
}

/** School years with grades, in order. Counting these instead of the calendar skips a year on leave. */
const schoolYears = () => [...new Set(history.map((t) => E.parseTerm(t.label).year))];

const historyView = () => history.length > 0 && h`<h2 class="list-title">Finished semesters <small>Open one to edit it</small></h2>
  ${schoolYears().map((y, n) => h`<section class="past">
    <h3 class="year">${y === 9999 ? 'Other' : `${ORDINAL[n + 1] || `${n + 1}th`} Year`}</h3>
    ${history.map((t, i) => E.parseTerm(t.label).year === y && pastView(t, i))}</section>`)}`;

function nextTerms() {
  const done = history.map((t) => E.parseTerm(t.label)).filter((t) => t.sem < 4 && t.year < 9999);
  const latest = done.length && { year: done[done.length - 1].year - done[0].year + 1, sem: done[done.length - 1].sem };
  const last = state.terms[state.terms.length - 1] || latest || { year: 1, sem: 0 };
  const regular = last.sem < 2 ? { year: last.year, sem: last.sem + 1 } : { year: last.year + 1, sem: 1 };
  const has = (year) => state.terms.some((t) => t.year === year && t.sem === 3);
  const midyear = state.terms.filter((t) => t.sem === 2 && !has(t.year)).map((t) => ({ year: t.year, sem: 3 }));
  // Study plan semesters the student removed can come back too.
  const plan = !state.own && program();
  const removed = plan ? plan.terms.slice(state.startIndex).filter((p) => !state.terms.some((t) => t.year === p.year && t.sem === p.sem)) : [];
  const all = [...removed, regular, ...midyear].filter((t) => ORDINAL[t.year]);
  return all.filter((t, i) => all.findIndex((x) => x.year === t.year && x.sem === t.sem) === i);
}

/** Semesters an own plan can start in: anything before its second semester. */
function ownStarts() {
  const second = state.terms[1] ? state.terms[1].year * 10 + state.terms[1].sem : Infinity;
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((year) => [1, 2, 3].map((sem) => ({ year, sem }))).filter((t) => t.year * 10 + t.sem < second);
}

const caution = (key, body) => h`<div class="caution" data-flip="${key}">${icon('warn')}<div>${body}</div></div>`;

function planView() {
  const plan = program();
  const missing = missingSubjects();
  const light = lightSemesters();
  return h`<main>
    <header class="plan-head" data-flip="plan-head">
      <div><h2>${plan ? plan.name : 'My plan'}</h2>
        <p>${plan && h`${state.own ? 'Your own subjects' : `${plan.curriculum} curriculum`} <a href="${plan.source}" target="_blank" rel="noopener">Study plan PDF</a>`}
          <button type="button" class="link" id="change" data-act="change">${plan ? 'Change course' : 'Choose a course'}</button></p></div>
      ${state.own && state.terms.length > 0 && h`<label class="next">Next semester
        <select id="start" data-act-change="start">${ownStarts().map((t) => h`<option value="${t.year}.${t.sem}" ${t.year === state.terms[0].year && t.sem === state.terms[0].sem && 'selected'}>${termTitle(t)}</option>`)}</select></label>`}
      ${plan && !state.own && h`<label class="next">Next semester
        <select id="start" data-act-change="start">
          ${plan.terms.map((t, i) => h`<option value="${i}" ${i === state.startIndex && 'selected'}>${termTitle(t)}</option>`)}
        </select></label>`}
    </header>
    ${plan && !state.own && plan.warning && caution('c-plan', plan.warning)}
    ${plan && !state.own && state.basis !== historyBasis() && caution('c-basis', h`<p>Your finished subjects changed since this plan was made.</p>
      <button type="button" class="button" id="refresh-plan" data-act="refresh-plan">Update plan</button>`)}
    ${light.length > 0 && caution('c-light', h`<p><b>Check your load.</b> Latin honors need ${E.FULL_LOAD} units each semester, or the study plan’s normal load, unless a lighter load was excused.</p>
      <ul>${light.map((t) => h`<li>${t.label}: ${plural(t.load, 'unit')} of ${t.min}</li>`)}</ul>`)}
    ${missing.length > 0 && caution('c-missing', h`<p><b>Not yet passed from earlier semesters:</b> ${missing.map((s) => `${s.code} (${s.units})`).join(', ')}. Credited or substituted subjects can also show up here.</p>
      <button type="button" class="button" id="add-missing" data-act="add-missing" ${!state.terms.length && 'disabled'}>Add to ${state.terms.length ? termTitle(state.terms[0]) : 'the plan'}</button>`)}
    ${!history.length && standingCard()}
    ${state.terms.length > 0 && h`<h2 class="list-title">Semesters ahead</h2>`}
    ${state.terms.map(termView)}
    <div class="row-actions">${nextTerms().map((t) => h`<button type="button" class="link" id="add-t-${t.year}-${t.sem}" data-act="add-term" data-year="${t.year}" data-sem="${t.sem}">${icon('plus')}Add ${termTitle(t)}</button>`)}</div>
    ${historyView()}
    <details class="rules" id="rules" ${openDetails.has('rules') && 'open'}><summary>${icon('chevron')}What the honors rules also require</summary>
      <ul>
        <li>Averages are absolute minimums. 1.2001 is not summa.</li>
        <li>At least 75% of your units and your last two years must be in UP.</li>
        <li>University and College Scholars need ${E.FULL_LOAD} units (or the normal load), no grade below 3.00 including PE and NSTP, and INCs completed by the end of the semester.</li>
        <li>Honors use subjects in your curriculum only. Extra electives can make the registrar’s figure differ from this one.</li>
      </ul>
      <p>From the Revised UP Code, Art. 381–383 and 410–414, as published by UP Diliman’s registrar. Confirm with your college secretary.</p>
    </details>
  </main>`;
}

// ── Views: subject grades ──
const newPart = (name = '') => ({ id: uid(), name, weight: '', entries: [newEntry()] });
const newEntry = () => ({ id: uid(), label: '', score: '', total: '' });
const newCourse = (name) => ({ id: uid(), name, average: true, scale: { ...E.DEFAULT_SCALE }, parts: ['Quizzes', 'Project', 'Final exam'].map(newPart) });

/** "Quizzes" → "Quiz 2", but a lone "Final exam" stays as it is. */
function entryName(part, k) {
  const one = part.name.trim().replace(/zzes$/i, 'z').replace(/ies$/i, 'y').replace(/([^s])s$/i, '$1');
  return !one ? `Score ${k + 1}` : one === part.name.trim() && part.entries.length === 1 ? one : `${one} ${k + 1}`;
}

function entryView(e, p, i, k, at, waiting) {
  const [score, total] = [E.num(e.score), E.num(e.total)];
  const name = e.label || entryName(p, k);
  return h`<li class="entry" data-flip="e-${e.id}">
    <input id="el-${e.id}" class="entry-label" value="${e.label}" data-bind="${at}.label" aria-label="Label" placeholder="${entryName(p, k)}">
    <button type="button" class="icon-button" id="er-${e.id}" data-act="remove-entry" data-i="${i}" data-k="${k}" aria-label="Remove ${name}" title="Remove">${icon('close')}</button>
    <span class="entry-score ${e.auto ? 'is-auto' : ''}"><input id="es-${e.id}" inputmode="decimal" value="${e.score}" data-bind="${at}.score" aria-label="Score" placeholder="Score">
      <span aria-hidden="true">/</span>
      <input id="et-${e.id}" inputmode="decimal" value="${e.total}" data-bind="${at}.total" aria-label="Total" placeholder="Total"></span>
    <span class="entry-percent">${score != null && total ? `${+((score / total) * 100).toFixed(1)}%` : waiting ? 'Waiting' : ''}</span>
  </li>`;
}

function partView(p, c, i, r) {
  const at = `courses.${c}.parts.${i}`;
  const name = p.name || 'this part';
  const percent = r.parts[i];
  const waiting = (k) => r.current != null && r.waiting.some((w) => w.part === i && w.entry === k);
  return h`<section class="card part" data-flip="part-${p.id}">
    <div class="part-head">
      <input id="pn-${p.id}" class="part-name" value="${p.name}" data-bind="${at}.name" aria-label="Part name" placeholder="Part, e.g. Long exams">
      <label class="weight">Counts for <input id="pw-${p.id}" inputmode="decimal" value="${p.weight}" data-bind="${at}.weight" placeholder="0" aria-label="Weight of ${name}, in percent">% of the grade</label>
      <button type="button" class="icon-button" id="pr-${p.id}" data-act="remove-part" data-i="${i}" aria-label="Remove ${name}" title="Remove part">${icon('close')}</button>
      <span class="part-percent ${percent == null ? 'is-blank' : ''}">${percent == null ? '—' : fixed(percent, 2) + '%'}</span>
    </div>
    <ul class="entries">${p.entries.map((e, k) => entryView(e, p, i, k, `${at}.entries.${k}`, waiting(k)))}</ul>
    <div class="row-actions"><button type="button" class="link" id="ea-${p.id}" data-act="add-entry" data-i="${i}">${icon('plus')}Add score</button></div>
  </section>`;
}

/** What is off about the weights, or nothing once they total 100%. */
function weightGap(weight) {
  const gap = +(100 - weight).toFixed(2);
  return gap > 0 ? `${gap}% left to assign` : gap < 0 ? `${-gap}% too much` : '';
}

/** Each part as wide as its weight, filled by how well it is going. Suggested scores add their share in green. */
function splitView(course, r) {
  const gap = weightGap(r.weight);
  const all = E.subjectGrade(course);
  const bar = (percent) => `transform:scaleX(${Math.min(1, (percent || 0) / 100).toFixed(4)})`;
  return h`<section class="card split" data-flip="split">
    <div class="split-head"><h3>Grade breakdown</h3><span class="${gap ? (r.weight > 100 ? 'is-over' : '') : 'is-done'}">${gap ? gap : h`${icon('check')}Adds up to 100%`}</span></div>
    <ul>${course.parts.map((p, i) => {
      const w = E.num(p.weight);
      const auto = p.entries.some((e) => e.auto);
      return w > 0 && h`<li data-tween="flexGrow" data-key="split-${p.id}" style="flex-grow:${w}" title="${p.name || 'Unnamed part'}, ${w}%">
        <span class="split-bar"><i class="is-suggested" data-tween="transform" data-key="ms-${p.id}" style="${bar(auto && all.parts[i])}"></i><i data-tween="transform" data-key="m-${p.id}" style="${bar(auto ? (r.parts[i] * r.done[i]) / all.done[i] : r.parts[i])}"></i></span>
        <b>${p.name || 'Unnamed part'}</b><small>${w}%</small></li>`;
    })}${r.weight < 100 && h`<li class="is-left" data-tween="flexGrow" data-key="split-left-${course.id}" style="flex-grow:${100 - r.weight}"><span class="split-bar"></span></li>`}</ul>
    ${!r.weight && h`<p>Type how much each part below counts. Your syllabus lists these.</p>`}
  </section>`;
}

function cutoffsView(course, c, grade) {
  return h`<details class="card cutoffs" id="scale" ${openDetails.has('scale') && 'open'}>
    <summary class="term-head">${icon('chevron')}<span class="term-name">Percentage cutoffs<small>The lowest percentage that earns each grade</small></span></summary>
    <div class="term-body">
      <p>UP has no single conversion table, so these are only starting values. Replace them with the ones in your syllabus.</p>
      <div class="scale">${E.GRADES.filter((g) => g < 5).map((g) => h`<label class="${g === grade ? 'is-now' : ''}"><b>${g.toFixed(2)}${g === grade && h`<small>Now</small>`}</b>
        <span><input id="sc-${g}" inputmode="decimal" value="${course.scale[g]}" data-bind="courses.${c}.scale.${String(g).replace('.', '_')}" aria-label="Lowest percentage for ${g.toFixed(2)}">%</span></label>`)}</div>
      <p>Anything lower is a 5.00.</p>
    </div>
  </details>`;
}

/** Rounded up to one decimal, so meeting the number shown is always enough. */
const upTo = (n) => Math.ceil(n * 10 - 1e-6) / 10;

/** The score to aim for on everything still to come, to end up with `goal.grade`. */
function planTo(goal, course, r) {
  const rows = r.waiting.map(({ part, entry, total }) => {
    const p = course.parts[part];
    const name = entry == null ? p.name || 'Unnamed part' : p.entries[entry].label || entryName(p, entry);
    return h`<tr><th scope="row">${name}</th><td>${total ? h`${E.scoreFor(total, goal.needed)} <small>/ ${total}</small>` : `${upTo(goal.needed).toFixed(1)}%`}</td></tr>`;
  });
  const guessed = r.waiting.some((w) => w.entry != null && !w.total && r.parts[w.part] != null);
  return h`<h2>To get a ${goal.grade.toFixed(2)}, score at least</h2>
    <table class="need is-plan"><tbody>${rows}</tbody></table>
    ${guessed && h`<p class="score-note">A score with no total yet is counted as the same size as the others in its part.</p>`}`;
}

function courseScore(course) {
  const r = E.subjectGrade(E.received(course));
  const auto = course.parts.some((p) => p.entries.some((e) => e.auto));
  const all = auto && E.subjectGrade(course);
  const grade = r.current == null ? null : E.toUpGrade(r.current, course.scale);
  const match = state.terms.flatMap((t) => t.subjects).find((s) => course.name && E.courseKey(s.code) === E.courseKey(course.name));
  const lost = Math.max(0, r.weight - r.open - r.earned);
  const share = (n, key, label) => h`<span class="share-${key}" data-tween="flexGrow" data-key="share-${key}-${course.id}" style="flex-grow:${n.toFixed(3)}" title="${label} ${n.toFixed(2)}%"></span>`;
  const off = r.weight > 0 && r.weight !== 100;
  const grades = E.neededScores(r, course.scale);
  const best = r.open > 0 && !off ? E.toUpGrade(r.highest, course.scale) : null;
  const goal = !auto && grades.find((n) => n.grade === best);
  const right = all && all.current != null ? ['With these scores', E.toUpGrade(all.current, course.scale), all.current] : best && ['Best possible', best, r.highest];
  const step = (done, name, text, warn) => h`<li class="goal ${done ? 'is-secured' : ''} ${warn ? 'is-warning' : ''}"><span class="goal-mark">${icon(done ? 'check' : 'circle')}</span>
    <span class="goal-name">${name}</span><span class="goal-text">${text}</span></li>`;
  if (r.current == null && !auto) {
    return h`<aside class="score" aria-label="Result">
      <div class="score-start"><span class="score-label">Grade so far</span><h2>Two steps to see your grade</h2></div>
      <ul class="goals">
        ${step(r.weight === 100, 'Set what each part counts', r.weight === 100 ? 'Adds up to 100%' : off ? weightGap(r.weight) : 'Together they should make 100%', off)}
        ${step(r.parts.some((x) => x != null), 'Enter a score', 'For example, 18 out of 20')}
      </ul>
      <p class="score-note">Then you will see your grade so far and what you need on the rest.</p>
    </aside>`;
  }
  return h`<aside class="score" aria-label="Result">
    <div class="score-pair"><div class="score-figure is-flat">
      <span class="score-label">${r.open ? 'Grade so far' : 'Final grade'}</span>
      <strong>${grade ? grade.toFixed(2) : '—'}</strong>
      <span class="score-honor">${grade ? `${fixed(r.current, 2)}%` : 'No scores yet'}</span>
    </div>
    ${right && h`<div class="score-figure is-flat is-best">
      <span class="score-label">${right[0]}</span>
      <strong>${right[1].toFixed(2)}</strong>
      <span class="score-honor">${fixed(right[2], 2)}%</span>
    </div>`}</div>
    ${r.weight > 0 && h`<div class="shares" role="img" aria-label="Of the whole grade: ${r.earned.toFixed(2)}% earned, ${lost.toFixed(2)}% lost, ${r.open.toFixed(2)}% still open.">
      ${share(r.earned, 'earned', 'Earned')}${share(lost, 'lost', 'Lost')}${share(r.open, 'open', 'Open')}</div>
    <dl class="stats">
      <div><dt><i class="dot is-earned"></i>Earned</dt><dd>${+r.earned.toFixed(2)}%</dd></div>
      <div><dt><i class="dot is-lost"></i>Lost</dt><dd>${+lost.toFixed(2)}%</dd></div>
      <div><dt><i class="dot is-open"></i>Open</dt><dd>${+r.open.toFixed(2)}%</dd></div>
    </dl>`}
    ${off && h`<p class="score-hint is-warning">${icon('warn')}Weights add up to ${+r.weight.toFixed(2)}%, so this can still change. ${weightGap(r.weight)}.</p>`}
    ${match && grade && h`<button type="button" class="pill is-wide" id="use-grade" data-act="use-grade" data-grade="${grade}">Use ${grade.toFixed(2)} for ${match.code} in the planner</button>`}
    ${noticeFor('course')}
    ${goal && (goal.status === 'secured' ? h`<p class="score-hint">${icon('check')}You keep the ${best.toFixed(2)} whatever you get on the rest.</p>` : planTo(goal, course, r))}
    <h2>${r.open ? 'What each grade needs' : 'Where you landed'}</h2>
      ${r.open > 0 && h`<p class="score-note">${off ? 'Your average across everything you are still waiting for.' : 'Your average across everything you are still waiting for. Fill puts those scores in the blanks.'}</p>`}
      <table class="need"><tbody>${grades.map((n) => h`<tr class="is-${n.status}">
        <th scope="row">${n.grade.toFixed(2)}</th>
        <td>${n.status === 'secured' ? h`${icon('check')}Secured` : n.status === 'impossible' ? 'Out of reach' : h`${upTo(n.needed).toFixed(1)}%${!off && h`<button type="button" class="pill" id="fs-${n.grade}" data-act="fill-scores" data-grade="${n.grade}" aria-label="Fill the scores for a ${n.grade.toFixed(2)}">Fill</button>`}`}</td></tr>`)}</tbody></table>
    ${noticeFor('scores')}
    ${auto && h`<button type="button" class="link" id="clear-scores" data-act="clear-scores">Clear suggested scores</button>`}
  </aside>`;
}

function coursesView() {
  const c = state.courses.findIndex((x) => x.id === state.courseId);
  const course = state.courses[c];
  const have = state.courses.map((x) => E.courseKey(x.name));
  const planned = state.terms.flatMap((t) => t.subjects).filter((s) => !s.placeholder && s.code && E.counts(s) && !have.includes(E.courseKey(s.code)));
  const open = planned.filter((s, i) => planned.findIndex((x) => E.courseKey(x.code) === E.courseKey(s.code)) === i);
  const add = h`<form class="add-course" data-form="add-course">
    <label class="sr" for="new-course">New subject</label>
    <input id="new-course" name="name" autocomplete="off" placeholder="${course ? 'Add a subject' : 'Subject, e.g. CMSC 134'}" required>
    ${course ? h`<button type="submit" class="icon-button" aria-label="Add subject" title="Add subject">${icon('plus')}</button>` : h`<button type="submit" class="button is-primary">Add subject</button>`}
    ${open.length > 0 && h`<ul class="suggest" aria-label="From your semesters">${open.map((s) => h`<li><button type="button" data-act="start-course" data-name="${s.code}"><b>${s.code}</b>${s.title && h` <span>${s.title}</span>`}</button></li>`)}</ul>`}</form>`;
  if (!course) {
    return h`<main class="empty" data-flip="empty">
      <h2>Work out one subject</h2>
      <p>Enter how the syllabus splits the grade, then your scores. You get your grade so far and what you need on whatever is left.</p>
      ${add}
      ${open.length > 0 && h`<div class="chips"><span>From your plan</span>${open.slice(0, 8).map((s) => h`<button type="button" class="chip" data-act="start-course" data-name="${s.code}">${s.code}</button>`)}</div>`}
    </main>`;
  }
  const r = E.subjectGrade(E.received(course));
  const layout = (key, label, on) => h`<button type="button" class="chip" id="parts-${key}" data-act="layout" data-layout="${key}" aria-pressed="${on ? 'true' : 'false'}">${icon(key)}${label}</button>`;
  const same = state.terms.flatMap((t) => t.subjects).find((x) => course.name && E.courseKey(x.code) === E.courseKey(course.name));
  return h`<div class="layout"><main>
      <div class="course-bar" data-flip="course-bar"><nav class="chips" aria-label="Subjects">${state.courses.map((x) => h`<button type="button" class="chip" id="ct-${x.id}" data-act="open-course" data-id="${x.id}" aria-current="${x.id === state.courseId ? 'true' : 'false'}">${x.name || 'Untitled'}</button>`)}</nav>${add}</div>
      <header class="plan-head" data-flip="course-head">
        <div class="course-name"><input id="cn-${course.id}" value="${course.name}" data-bind="courses.${c}.name" aria-label="Subject name" placeholder="Subject name">
          <p>${same && same.title && h`<span>${same.title}</span>`}
            <button type="button" class="link quiet" id="remove-course" data-act="remove-course">${icon('trash')}Delete subject</button></p></div>
        <label class="next">Combine scores by <select id="avg-${course.id}" data-act-change="average" aria-describedby="avg-note">
          <option value="" ${!course.average && 'selected'}>Adding up all points</option>
          <option value="1" ${course.average && 'selected'}>Averaging percentages</option></select></label>
        <p class="combine-note" id="avg-note">${course.average
          ? 'Every score counts the same, whatever its total. For example, 5/10 and 40/40 are 50% and 100%, so the part is 75%.'
          : 'Scores with bigger totals count more. For example, 5/10 and 40/40 add up to 45/50, so the part is 90%.'}</p>
      </header>
      ${splitView(course, r)}
      <header class="list-title parts-title" data-flip="parts-title"><h2>Scores</h2>
        <div class="chips" role="group" aria-label="Show the parts as">${layout('list', 'List', !state.columns)}${layout('columns', 'Columns', state.columns)}</div></header>
      <div class="parts ${state.columns && 'is-columns'}">${course.parts.map((p, i) => partView(p, c, i, r))}</div>
      <div class="row-actions">
        <button type="button" class="link" id="add-part" data-act="add-part">${icon('plus')}Add part</button>
      </div>
      ${cutoffsView(course, c, r.current == null ? null : E.toUpGrade(r.current, course.scale))}
    </main>${courseScore(course)}</div>`;
}

// ── Motion ──
// The page is rebuilt on every change, so motion compares what was on screen with what is there now.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const each = (selector, fn) => document.querySelectorAll(selector).forEach(fn);
const counts = new Map(); // number currently shown, by data-key
let filled = []; // subjects or scores the last Fill changed

function snapshot() {
  const shot = { flip: new Map(), tween: new Map() };
  each('[data-flip]', (el) => shot.flip.set(el.dataset.flip, el.getBoundingClientRect()));
  each('[data-tween]', (el) => {
    const style = getComputedStyle(el); // mid-flight value, so an interrupted move continues from where it is
    shot.tween.set(el.dataset.key, el.dataset.tween.split(' ').map((p) => [p, style[p]]));
  });
  return shot;
}

function animate(before, moved) {
  const REST = { strokeDasharray: '0px, 999px', strokeDashoffset: '0px', flexGrow: '0' };
  each('[data-tween]', (el) => {
    // The projected marker first sets off from where the GWA is now.
    const props = before.tween.get(el.dataset.key) || (el.dataset.key === 'mark-projected' && before.tween.get('mark-now')) || el.dataset.tween.split(' ').map((p) => [p, REST[p] || (el.closest('.split-bar') ? 'scaleX(0)' : 'none')]);
    const style = getComputedStyle(el);
    const change = props.filter(([p, old]) => old !== style[p]);
    if (change.length) el.animate(change.reduce((k, [p, old]) => ({ ...k, [p]: [old, style[p]] }), {}), { duration: 600, easing: EASE });
  });
  each('[data-count]', countTo);
  if (moved) {
    const rects = new Map(); // all measured before anything moves, since a moving parent shifts its children
    each('[data-flip]', (el) => rects.set(el, el.getBoundingClientRect()));
    const shift = new Map();
    let fresh = 0;
    rects.forEach((now, el) => {
      const old = before.flip.get(el.dataset.flip);
      const parent = el.parentElement.closest('[data-flip]');
      if (!old) {
        // A new block fades in as one piece; only its outermost element moves.
        if (parent && !before.flip.has(parent.dataset.flip)) return;
        el.animate({ opacity: [0, 1], transform: ['translateY(10px)', 'none'] }, { duration: 320, delay: Math.min(fresh++, 8) * 30, easing: EASE, fill: 'backwards' });
        return;
      }
      const own = [old.left - now.left, old.top - now.top];
      shift.set(el, own);
      const up = shift.get(parent) || [0, 0];
      const [dx, dy] = [own[0] - up[0], own[1] - up[1]];
      if (Math.abs(dx) + Math.abs(dy) > 1) el.animate({ transform: [`translate(${dx}px,${dy}px)`, 'none'] }, { duration: 320, easing: EASE });
    });
  }
  filled.forEach((id, i) => {
    const el = document.getElementById('g-' + id) || document.getElementById('es-' + id);
    if (el) el.animate({ opacity: [0, 1], transform: ['scale(.86)', 'none'] }, { duration: 280, delay: Math.min(i, 14) * 25, easing: EASE, fill: 'backwards' });
  });
}

/** Rolls a figure from the number last shown to the new one. */
function countTo(el) {
  const key = el.dataset.key;
  const to = Number(el.dataset.count);
  const from = counts.get(key);
  if (!to || !from || from === to) { counts.set(key, to); return; }
  const start = performance.now();
  const step = (time) => {
    if (!el.isConnected) return;
    const p = Math.min(1, Math.max(0, (time - start) / 500));
    const value = p === 1 ? to : from + (to - from) * (1 - (1 - p) ** 3);
    counts.set(key, value);
    el.textContent = value.toFixed(4);
    if (p < 1) requestAnimationFrame(step);
  };
  el.textContent = from.toFixed(4);
  requestAnimationFrame(step);
}

// ── Rendering: rebuild the page, then put focus and caret back ──
function render(moved = false) {
  const before = !calm.matches && snapshot();
  const active = document.activeElement;
  const id = active && active.id;
  const caret = active && /^(INPUT|TEXTAREA)$/.test(active.tagName) ? [active.selectionStart, active.selectionEnd] : null;
  const tab = (key, label) => h`<button type="button" id="tab-${key}" data-act="tab" data-tab="${key}" aria-current="${state.tab === key ? 'page' : 'false'}">${state.tab === key && h`<i data-flip="thumb"></i>`}<span>${label}</span></button>`;
  const fresh = !state.programId && !state.terms.length;
  const mine = fresh && !choosing ? amisPlans() : [];
  const asked = pending ? PLANS.find((p) => p.id === pending) : mine.length === 1 && mine[0];
  const main = () => asked ? askView(asked) : choosing || fresh ? chooseView() : planView();
  document.getElementById('app').innerHTML = h`
    <header class="top"><div>
      <h1><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16a8 8 0 0 1 16 0"/><circle cx="17.7" cy="10.4" r="2.6"/></svg>GWA Planner</h1>
      <nav aria-label="Sections">${tab('plan', 'Semesters')}${tab('courses', 'Subject grades')}</nav></div></header>
    ${state.tab === 'courses' ? coursesView() : h`<div class="layout">${main()}${scoreCard()}</div>`}`.text;
  document.getElementById('status').textContent = notice.text;
  if (before) animate(before, moved);
  filled = [];
  const again = id && document.getElementById(id);
  if (again) {
    again.focus({ preventScroll: true });
    if (caret) again.setSelectionRange(...caret);
  }
}

function commit(moved) {
  chrome.storage.local.set({ [STORE_KEY]: state });
  render(moved);
}

// ── Actions ──
/** The student typed this score, so Fill leaves it alone. */
const sureOf = (e) => { delete e.auto; delete e.guess; };
const currentCourse = () => state.courses.find((x) => x.id === state.courseId);
const focusOn = (id) => { const el = document.getElementById(id); if (el) el.focus(); };
/** Asks in a modal. Resolves to true only when the student presses `yes`. */
function ask(title, text, yes) {
  const dialog = document.getElementById('confirm');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-text').textContent = text;
  document.getElementById('confirm-yes').textContent = yes;
  dialog.returnValue = ''; // Escape leaves the last answer in place
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener('close', () => done(dialog.returnValue === 'yes'), { once: true }));
}
/** Typed grades or hand edits a rebuild would throw away. */
const hasEdits = () => state.terms.some((t) => t.edited || t.subjects.some((s) => (s.grade && !s.auto) || s.custom));
const okToRebuild = async () => !hasEdits() || ask('Rebuild your semesters?', 'Subjects you added, removed or renamed will reset. Grades stay on subjects that are still in the study plan.', 'Rebuild');

/** Changes a finished term's subjects. The grades from AMIS stay as they were, so the edit can be undone. */
function editPast(t, change) {
  const { label } = history[t];
  const terms = E.editTerm(stored, label);
  change(terms[label].subjects);
  savePast(terms);
}
function savePast(terms) {
  stored.gwaEditedTerms = { by: ME, terms };
  chrome.storage.local.set({ gwaEditedTerms: stored.gwaEditedTerms });
  history = E.pastTerms(stored);
}

const actions = {
  'toggle-past': (d) => { const { label } = history[d.t]; if (!openPast.delete(label)) openPast.add(label); },
  'remove-past': (d) => editPast(d.t, (subjects) => subjects.splice(d.i, 1)),
  'add-past': (d) => {
    const s = { id: uid(), code: '', title: '', units: '3', grade: null };
    editPast(d.t, (subjects) => subjects.push(s));
    return 'c-' + s.id;
  },
  'reset-past': async (d) => {
    const { label } = history[d.t];
    if (!await ask('Go back to AMIS grades?', `Your changes to ${E.termName(label)} will be replaced with the grades from AMIS.`, 'Use AMIS grades')) return;
    const terms = { ...stored.gwaEditedTerms.terms };
    delete terms[label];
    savePast(terms);
    return 'past-' + d.t;
  },
  tab: (d) => { state.tab = d.tab; choosing = false; pending = ''; scrollTo(0, 0); },
  change: () => { choosing = true; scrollTo(0, 0); },
  browse: () => { choosing = true; pending = ''; scrollTo(0, 0); },
  keep: () => { choosing = false; },
  choose: (d) => { pending = d.id; scrollTo(0, 0); return 'ask-follow'; },
  follow: async (d) => {
    if (!await okToRebuild()) return;
    Object.assign(state, { programId: d.id, own: false });
    rebuild(E.nextTermIndex(program(), history.map((t) => t.label)));
    choosing = false;
    pending = '';
    scrollTo(0, 0);
    return 'start';
  },
  own: async (d) => {
    if (hasEdits() && !await ask('Start with an empty semester?', 'The subjects and grades in your current plan will be removed.', 'Start over')) return;
    Object.assign(state, { programId: d.id, own: true, terms: [] });
    choosing = false;
    pending = '';
    scrollTo(0, 0);
    actions['add-term'](nextTerms()[0]);
    return actions['add-subject']({ t: 0 });
  },
  'toggle-term': (d) => { state.terms[d.t].open = !state.terms[d.t].open; },
  'remove-subject': (d) => { state.terms[d.t].subjects.splice(d.i, 1); state.terms[d.t].edited = true; },
  'add-subject': (d) => {
    const s = { id: uid(), code: '', title: '', units: '3', grade: null, custom: true };
    state.terms[d.t].subjects.push(s);
    return 'c-' + s.id;
  },
  restore: (d) => {
    const term = state.terms[d.t];
    term.subjects.push(...removedSubjects(term).map((s) => ({ ...s, id: uid(), grade: null })));
    return 'add-' + term.id;
  },
  'remove-term': async (d) => {
    const term = state.terms[d.t];
    if (!await ask(`Remove ${termTitle(term)}?`, term.subjects.length ? `This takes ${plural(term.subjects.length, 'subject')} out of your plan, along with any grades you entered for the semester.` : 'It has no subjects yet.', 'Remove')) return;
    state.terms.splice(d.t, 1);
    state.terms.forEach((t) => { t.edited = true; });
  },
  'add-term': (d) => {
    const plan = !state.own && program();
    const from = plan && plan.terms.find((t) => t.year === +d.year && t.sem === +d.sem);
    const term = { id: uid(), year: +d.year, sem: +d.sem, target: '', open: true, edited: true, prescribed: from ? termLoad(from.subjects) : undefined, subjects: [] };
    state.terms.push(term);
    state.terms.sort((a, b) => a.year * 10 + a.sem - b.year * 10 - b.sem);
    return 't-' + term.id;
  },
  'add-missing': () => {
    state.terms[0].subjects.push(...missingSubjects().map((s) => ({ ...s, id: uid(), grade: null, backlog: true })));
    state.terms[0].open = true;
    state.terms[0].edited = true;
  },
  'refresh-plan': async () => { if (await okToRebuild()) rebuild(E.nextTermIndex(program(), history.map((t) => t.label))); },
  'fill-all': (d) => { if (d.target) state.target = d.target; fill(state.terms, state.target, settled(), 'all'); },
  'clear-auto': () => { state.terms.forEach((t) => t.subjects.forEach((s) => { if (s.auto) { s.grade = null; s.auto = false; } })); },
  breakdown: (d) => {
    const { code } = state.terms[d.t].subjects[d.i];
    const course = courseFor(code);
    state.tab = 'courses';
    scrollTo(0, 0);
    if (!course) return startCourse(code.trim());
    state.courseId = course.id;
    return 'ct-' + course.id;
  },
  'start-course': (d) => startCourse(d.name),
  'open-course': (d) => { state.courseId = d.id; },
  layout: (d) => { state.columns = d.layout === 'columns'; },
  'add-part': () => { const p = newPart(); currentCourse().parts.push(p); return 'pn-' + p.id; },
  'remove-part': async (d) => {
    const { parts } = currentCourse();
    if (parts[d.i].entries.some((e) => e.score) && !await ask(`Delete ${parts[d.i].name || 'this part'}?`, 'Its scores will be deleted for good.', 'Delete')) return;
    parts.splice(d.i, 1);
  },
  'add-entry': (d) => { const e = newEntry(); currentCourse().parts[d.i].entries.push(e); return 'es-' + e.id; },
  'fill-scores': (d) => {
    const course = currentCourse();
    const r = E.subjectGrade(E.received(course));
    const { needed } = E.neededScores(r, course.scale).find((n) => n.grade === +d.grade);
    filled = r.waiting.map(({ part, entry, total, size }) => {
      const { entries } = course.parts[part];
      const e = entry == null ? entries[entries.push(newEntry()) - 1] : entries[entry];
      Object.assign(e, { score: String(E.scoreFor(size, needed)), total: total ? e.total : String(size), auto: true, guess: !total });
      return e.id;
    });
    say('scores', `${plural(filled.length, 'score')} filled in for a ${(+d.grade).toFixed(2)}.`);
  },
  'clear-scores': () => currentCourse().parts.forEach((p) => p.entries.forEach((e) => {
    if (!e.auto) return;
    Object.assign(e, { score: '', total: e.guess ? '' : e.total });
    sureOf(e);
  })),
  'remove-entry': (d) => { currentCourse().parts[d.i].entries.splice(d.k, 1); },
  'remove-course': async () => {
    const course = currentCourse();
    const planned = state.terms.some((t) => t.subjects.some((s) => course.name && E.courseKey(s.code) === E.courseKey(course.name)));
    if (!await ask(`Delete ${course.name || 'this subject'}?`, `Its weights and scores will be deleted for good.${planned ? ' The subject stays in your semesters.' : ''}`, 'Delete')) return;
    state.courses = state.courses.filter((x) => x !== course);
    state.courseId = state.courses.length ? state.courses[0].id : '';
  },
  'use-grade': (d) => {
    const key = E.courseKey(currentCourse().name);
    const s = state.terms.flatMap((t) => t.subjects).find((x) => E.courseKey(x.code) === key);
    s.grade = +d.grade;
    s.auto = false;
    say('course', `${s.code} is now ${s.grade.toFixed(2)} in the planner.`);
  },
};

function startCourse(name) {
  const course = newCourse(name);
  state.courses.push(course);
  state.courseId = course.id;
  return 'pw-' + course.parts[0].id;
}

const app = document.getElementById('app');

app.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  notice = { at: '', text: '' };
  const d = b.dataset;
  const termFill = d.act.match(/^fill-term-(\d+)$/);
  let focus;
  if (termFill) {
    const term = state.terms[termFill[1]];
    fill([term], term.target, E.gwa(locked(rows(term))), term.id);
  } else focus = await actions[d.act](d);
  commit(true);
  if (focus) focusOn(focus);
});

// The list under "Add a subject" shows while the box is in use (see .suggest). Typing narrows it, arrow keys move through it.
app.addEventListener('input', ({ target }) => {
  if (target.id !== 'new-course') return;
  const plain = (text) => text.toLowerCase().replace(/\s+/g, ''); // "cmsc198" finds CMSC 198
  target.form.querySelectorAll('.suggest li').forEach((li) => { li.hidden = !plain(li.textContent).includes(plain(target.value)); });
});
app.addEventListener('keydown', (e) => {
  const form = e.target.closest('.add-course');
  if (!form) return;
  if (e.key === 'Escape') e.target.blur();
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const stops = [form.elements.name, ...form.querySelectorAll('.suggest li:not([hidden]) button')];
  stops[(stops.indexOf(e.target) + step + stops.length) % stops.length].focus();
});

// Subject grades fill in like a spreadsheet: Enter and the arrow keys move between the number boxes.
app.addEventListener('keydown', (e) => {
  const el = e.target;
  if (state.tab !== 'courses' || !el.dataset.bind || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
  const boxes = (q) => [...app.querySelectorAll(q)];
  const kind = ['.weight input', '.entry-score input', '.scale input'].find((q) => el.matches(q));
  let next;
  if (kind) {
    const across = kind === '.entry-score input' ? 2 : kind === '.scale input' ? getComputedStyle(el.closest('.scale')).gridTemplateColumns.split(' ').length : 1;
    const step = { Enter: 1, ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across }[e.key];
    if (!step) return;
    const [from, to, end] = [el.selectionStart, el.selectionEnd, el.value.length];
    const inside = to - from < end && (from !== to || from !== (step < 0 ? 0 : end));
    if (inside && /Left|Right/.test(e.key)) return; // still moving through the number itself
    const list = boxes(kind);
    next = list[list.indexOf(el) + step] || (kind === '.weight input' && step > 0 && boxes('.entry-score input')[0]);
  } else if (e.key === 'Enter') {
    next = boxes('.weight input, .entry-score input').find((x) => el.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
  } else return;
  e.preventDefault();
  if (!next) return;
  next.focus();
  next.select(); // typing replaces what is there
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = new FormData(e.target).get('name').trim();
  if (!name) return;
  const focus = startCourse(name);
  commit(true);
  focusOn(focus);
});

function onInput(e) {
  const path = e.target.dataset.bind;
  if (!path || e.isComposing) return;
  const keys = path.split('.');
  const last = keys.pop();
  const value = e.target.value.replace(/\s*\n\s*/g, ' ');
  if (keys[0] === 'past') {
    editPast(keys[1], (subjects) => { subjects[keys[3]][last] = value; });
    return commit();
  }
  const at = keys.reduce((o, k) => o[k], state);
  at[last.replace('_', '.')] = value;
  if (last === 'score') sureOf(at);
  if (last === 'total') delete at.guess;
  if (path.startsWith('terms.') && path.includes('.subjects.')) state.terms[keys[1]].edited = true;
  // A renamed subject is a real one now, no longer the plan's elective slot or PE.
  if (last === 'code') Object.assign(at, { placeholder: false, nonAcademic: false });
  commit();
}
app.addEventListener('input', onInput);
app.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA') e.preventDefault(); }); // titles wrap but stay one line
app.addEventListener('compositionend', onInput); // accented letters such as ñ typed with a dead key

app.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.dataset.grade && el.tagName === 'SELECT') {
    const [list, t, , i] = el.dataset.grade.split('.');
    const grade = el.value ? +el.value : null;
    if (list === 'past') editPast(t, (subjects) => { subjects[i].grade = grade; });
    else Object.assign(state.terms[t].subjects[i], { grade, auto: false });
  } else if (el.dataset.actChange === 'start' && state.own) {
    const [year, sem] = el.value.split('.').map(Number);
    Object.assign(state.terms[0], { year, sem });
  } else if (el.dataset.actChange === 'start') {
    if (await okToRebuild()) rebuild(+el.value);
  } else if (el.dataset.actChange === 'average') currentCourse().average = !!el.value;
  else return;
  commit(true);
});

// `toggle` does not bubble, so listen while it travels down.
app.addEventListener('toggle', (e) => openDetails[e.target.open ? 'add' : 'delete'](e.target.id), true);

// ── Start ──
const HISTORY_KEYS = ['termHistory', 'gwaUserExcludedSubjects', 'gwaEditedTerms', 'gwaAmisProgram'];
function readHistory(found) {
  stored = found;
  amis = found.gwaAmisProgram || null;
  history = E.pastTerms(found);
}

chrome.storage.local.get([...HISTORY_KEYS, STORE_KEY], (found) => {
  readHistory(found);
  if (found[STORE_KEY]) state = { ...state, ...found[STORE_KEY] };
  render();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const changed = HISTORY_KEYS.filter((k) => changes[k]);
  // Rereading after every key typed here could bring back a value one letter old.
  const own = changed.length === 1 && changes.gwaEditedTerms && (changes.gwaEditedTerms.newValue || {}).by === ME;
  if (!changed.length || own) return;
  chrome.storage.local.get(HISTORY_KEYS, (found) => { readHistory(found); render(true); });
});
