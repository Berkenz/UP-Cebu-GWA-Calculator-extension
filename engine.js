// Grade rules and math shared by the AMIS window (content.js) and the planner (planner.js).
// No DOM and no storage in here, so `node --test` can check it.
globalThis.GwaEngine = (() => {
  // UP grading system (Revised UP Code, Art. 369). 3.00 is the lowest passing grade.
  const PASSING = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];
  const GRADES = [...PASSING, 4, 5];
  const HONORS = [
    { title: 'Summa Cum Laude', max: 1.2, cls: 'honor-summa' },
    { title: 'Magna Cum Laude', max: 1.45, cls: 'honor-magna' },
    { title: 'Cum Laude', max: 1.75, cls: 'honor-laude' },
  ];
  const SCHOLARS = [
    { title: 'University Scholar', max: 1.45, cls: 'honor-univ' },
    { title: 'College Scholar', max: 1.75, cls: 'honor-college' },
  ];
  const FULL_LOAD = 15;
  // Unit-weighted sums such as 1.45 * 15 are not exact in floating point.
  const EPS = 1e-9;

  const courseKey = (code) => String(code || '').trim().toUpperCase().replace(/\s+/g, ' ');

  /** PE and NSTP do not count toward the GWA. */
  function isNonAcademic(code) {
    const c = courseKey(code);
    return /^PE($|[ \d-])/.test(c) || c.includes('NSTP');
  }

  const counts = (s) => !s.omit && !s.nonAcademic && !isNonAcademic(s.code);

  function gwa(subjects) {
    let units = 0;
    let points = 0;
    for (const s of subjects) {
      if (!counts(s) || !s.grade) continue;
      units += s.units;
      points += s.units * s.grade;
    }
    return { units, points, gwa: units ? points / units : null };
  }

  const under = (average, max) => average >= 1 && average <= max + EPS;
  const latinHonors = (average) => HONORS.find((h) => under(average, h.max)) || null;

  /**
   * Honorific scholarship for one semester (UP Code, Art. 381-383).
   * @param prescribed units the study plan sets for that semester, when known
   */
  function scholar(subjects, prescribed) {
    const load = subjects.filter(counts).reduce((sum, s) => sum + s.units, 0);
    const minLoad = Math.min(FULL_LOAD, prescribed || FULL_LOAD);
    const award = SCHOLARS.find((h) => under(gwa(subjects).gwa, h.max));
    if (!award) return { title: null };
    if (subjects.some((s) => s.grade > 3)) return { title: null, blocked: `No ${award.title}: a grade is below 3.00` };
    if (load < minLoad) return { title: null, blocked: `No ${award.title}: needs ${minLoad} units` };
    return award;
  }

  /** What the remaining units must average for the final GWA to reach `target`. */
  function outlook(done, remaining, target) {
    const total = done.units + remaining;
    const best = total ? (done.points + remaining) / total : null;
    const worst = total ? (done.points + remaining * 3) / total : null;
    const needed = remaining ? (target * total - done.points) / remaining : null;
    const status = !total ? 'possible' : worst <= target + EPS ? 'secured' : best <= target + EPS ? 'possible' : 'impossible';
    return { status, best, worst, needed };
  }

  /**
   * Easiest grades for the open subjects that still bring the average to `target`,
   * kept within one step (0.25) of each other.
   * @returns {number[] | null} grades in the order given, or null if even straight 1.00 is not enough
   */
  function autofill(open, target, done = { units: 0, points: 0 }) {
    const units = open.reduce((sum, s) => sum + s.units, 0);
    if (!units) return null;
    const budget = target * (done.units + units) - done.points;
    const base = Math.min(3, Math.floor(budget / units / 0.25 + EPS) * 0.25);
    if (base < 1) return null;
    let spare = budget - base * units;
    const grades = open.map(() => base);
    if (base === 3) return grades;
    // Spend what is left of the budget on the biggest subjects first.
    const bySize = open.map((_, i) => i).sort((a, b) => open[b].units - open[a].units);
    for (const i of bySize) {
      const cost = open[i].units * 0.25;
      if (cost > spare + EPS) continue;
      grades[i] += 0.25;
      spare -= cost;
    }
    return grades;
  }

  // ── One subject, from its syllabus ──

  // UP leaves percentage cutoffs to each instructor, so this is only a starting point the student edits.
  const DEFAULT_SCALE = { 1: '96', 1.25: '92', 1.5: '88', 1.75: '84', 2: '80', 2.25: '75', 2.5: '70', 2.75: '65', 3: '60', 4: '55' };

  /** Reads a typed number; null when blank, negative or not a number. */
  function num(raw) {
    const n = String(raw == null ? '' : raw).trim() === '' ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  /** `percent` is where the scored entries stand; `done` is the share of the part (0 to 1) they make up. */
  function partStanding(part, average) {
    const entries = part.entries.map((e, entry) => ({
      entry, score: num(e.score), total: num(e.total), blank: !String(e.score ?? '').trim(), sized: !!String(e.total ?? '').trim(),
    }));
    const sum = (list, key) => list.reduce((n, e) => n + e[key], 0);
    const scored = entries.filter((e) => e.score != null && e.total);
    const blank = entries.filter((e) => e.blank && (e.total || !e.sized));
    // A total not announced yet is taken to be the same size as the others in the part.
    const known = [...scored, ...blank].filter((e) => e.total);
    const usual = known.length ? Math.round((sum(known, 'total') / known.length) * 100) / 100 : 100;
    const waiting = blank.map(({ entry, total }) => ({ entry, total, size: total || usual }));
    if (!scored.length) return { percent: null, done: 0, waiting: waiting.length ? waiting : [{ entry: null, total: null, size: usual }] };
    if (average) {
      const percent = scored.reduce((sum, e) => sum + (e.score / e.total) * 100, 0) / scored.length;
      return { percent, done: scored.length / (scored.length + waiting.length), waiting };
    }
    const have = sum(scored, 'total');
    return { percent: (sum(scored, 'score') / have) * 100, done: have / (have + sum(waiting, 'size')), waiting };
  }

  /**
   * `parts` is where each part stands and `done` how much of it is scored (0 to 1).
   * `current` is the grade so far, `highest` the percentage if everything in `waiting` were perfect.
   * @param course {{ parts: { weight, entries: { score, total }[] }[], average?: boolean }}
   */
  function subjectGrade(course) {
    const standings = course.parts.map((p) => partStanding(p, course.average));
    const parts = standings.map((s) => s.percent);
    const waiting = [];
    let [weight, graded, points, earned, open] = [0, 0, 0, 0, 0];
    course.parts.forEach((p, part) => {
      const w = num(p.weight) || 0;
      const s = standings[part];
      weight += w;
      open += w * (1 - s.done);
      if (w) waiting.push(...s.waiting.map((e) => ({ part, ...e })));
      if (s.percent == null) return;
      graded += w;
      points += w * s.percent;
      earned += (w * s.done * s.percent) / 100;
    });
    return { parts, done: standings.map((s) => s.done), weight, earned, open, waiting, current: graded ? points / graded : null, highest: earned + open };
  }

  /** The course without suggested scores (`auto`) or totals (`guess`): only what the student is sure of. */
  function received(course) {
    const entries = (list) => list.map((e) => (e.auto ? { ...e, score: '', total: e.guess ? '' : e.total } : e));
    return { ...course, parts: course.parts.map((p) => ({ ...p, entries: entries(p.entries) })) };
  }

  /** `percent` of a total, rounded up to one decimal so that it is always enough. */
  const scoreFor = (total, percent) => Math.min(total, Math.ceil((total * Math.max(0, percent)) / 10 - 1e-6) / 10 || 0);

  function toUpGrade(percent, scale) {
    return GRADES.find((g) => num(scale[g]) != null && percent + EPS >= num(scale[g])) || 5;
  }

  /** For each passing grade: the average (in %) still needed on everything in `waiting`. */
  function neededScores(result, scale) {
    return PASSING.filter((g) => num(scale[g]) != null).map((grade) => {
      const cutoff = num(scale[grade]);
      const needed = result.open ? ((cutoff - result.earned) / result.open) * 100 : null;
      const status = result.earned + EPS >= cutoff ? 'secured' : result.highest + EPS >= cutoff ? 'possible' : 'impossible';
      return { grade, cutoff, needed, status };
    });
  }

  // ── Term labels ──

  /** AMIS term code: 1231 = First Semester 2023-2024; the last digit is the semester (3 = midyear). */
  function termFromCode(code) {
    const m = String(code).trim().match(/^(?:Term\s+)?1(\d\d)([123])$/i);
    if (!m) return null;
    const year = 2000 + Number(m[1]);
    return `${['First Semester', 'Second Semester', 'Midyear'][m[2] - 1]} ${year}-${year + 1}`;
  }

  /** @returns {{ year: number, sem: number }} starting calendar year; sem 1, 2, 3 (midyear), or 4 if unknown */
  function parseTerm(label) {
    const t = termFromCode(label) || String(label);
    const year = t.match(/(\d{4})\s*[-–]\s*\d{4}/);
    const sem = /first|1st/i.test(t) ? 1 : /second|2nd/i.test(t) ? 2 : /summer|mid|third/i.test(t) ? 3 : 4;
    return { year: year ? Number(year[1]) : 9999, sem };
  }

  const termSortKey = (label) => parseTerm(label).year * 10 + parseTerm(label).sem;

  function termName(label) {
    const { year, sem } = parseTerm(label);
    if (sem === 4) return String(label == null ? '' : label).trim();
    const name = ['1st Sem', '2nd Sem', 'Mid'][sem - 1];
    return year === 9999 ? name : `${name} ${year}-${year + 1}`;
  }

  // ── Finished terms ──
  // `termHistory` is what AMIS said and `gwaEditedTerms` holds the student's own version of a term, so an import
  // never overwrites an edit.

  const fingerprint = (subjects) => subjects.map((s) => [courseKey(s.code), +s.units, +s.grade].join()).sort().join('|');

  /**
   * Finished terms in order, as edited by the student. `typed` is the units as written in the box.
   * `stale` means AMIS has changed since the term was edited.
   */
  function pastTerms(stored) {
    const edits = (stored.gwaEditedTerms || {}).terms || {};
    return Object.entries(stored.termHistory || {}).map(([label, t]) => {
      const amis = t.subjects || [];
      const edit = edits[label];
      const out = ((stored.gwaUserExcludedSubjects || {})[label] || []).map(courseKey);
      const subjects = edit ? edit.subjects : amis.map((s, i) => ({ ...s, id: `${label}-${i}`, omit: out.includes(courseKey(s.code)) }));
      return {
        label,
        subjects: subjects.map((s) => ({ ...s, typed: s.units, units: num(s.units) || 0 })),
        edited: !!edit,
        stale: !!edit && edit.from !== fingerprint(amis),
      };
    }).sort((a, b) => termSortKey(a.label) - termSortKey(b.label));
  }

  /** A copy of all edited terms in which `label` is ready to change. */
  function editTerm(stored, label) {
    const terms = structuredClone((stored.gwaEditedTerms || {}).terms || {});
    if (!terms[label]) {
      const { subjects } = pastTerms(stored).find((t) => t.label === label);
      terms[label] = { from: fingerprint(stored.termHistory[label].subjects || []), subjects: subjects.map(({ typed, ...s }) => s) };
    }
    return terms;
  }

  // ── Study plans ──

  /** Index in `plan.terms` of the semester after the latest one with grades, counting years from the first. */
  function nextTermIndex(plan, labels) {
    const known = labels.map(parseTerm).filter((t) => t.sem < 4 && t.year < 9999);
    if (!known.length) return 0;
    const start = Math.min(...known.map((t) => t.year));
    const last = Math.max(...known.map((t) => (t.year - start + 1) * 10 + t.sem));
    const next = plan.terms.findIndex((t) => t.year * 10 + t.sem > last);
    return next < 0 ? plan.terms.length - 1 : next;
  }

  /**
   * The study plan from `startIndex` on, without what the student already passed.
   * `missing` lists academic subjects of earlier semesters that no passing grade covers.
   * Electives have no fixed code, so passed subjects that are not in the plan fill them in order.
   */
  function remainingPlan(plan, startIndex, history) {
    const passed = history.flatMap((t) => t.subjects)
      .filter((x) => x.grade && x.grade <= 3 && !isNonAcademic(x.code))
      .map((x) => courseKey(x.code));
    const take = (...codes) => {
      const i = passed.findIndex((code) => codes.includes(code));
      if (i >= 0) passed.splice(i, 1);
      return i >= 0;
    };
    const fixed = (x) => !x.placeholder && !isNonAcademic(x.code);
    const left = plan.terms.map((t) => ({
      ...t,
      subjects: t.subjects.filter((x) => !(fixed(x) && take(courseKey(x.code), x.alias && courseKey(x.alias)))),
    }));
    let extra = passed.length;
    const missing = left.slice(0, startIndex).flatMap((t) => t.subjects)
      .filter((x) => !isNonAcademic(x.code) && !(x.placeholder && extra-- > 0));
    return { terms: left.slice(startIndex), missing };
  }

  /**
   * Subjects of a study plan term that are gone from the student's version of it.
   * A renamed subject still fills its slot, an elective's first. Subjects typed into other terms count as moved.
   */
  function removedFromPlan(planned, current, elsewhere = []) {
    const here = [...current];
    const moved = elsewhere.filter((s) => s.custom).map((s) => courseKey(s.code));
    const gone = planned.filter((s) => {
      const i = here.findIndex((x) => courseKey(x.code) === courseKey(s.code));
      if (i >= 0) here.splice(i, 1);
      return i < 0 && (s.placeholder || !moved.includes(courseKey(s.code)));
    });
    const renamed = here.filter((s) => !s.custom && !s.backlog);
    for (let n = Math.min(renamed.length, gone.length); n > 0; n--) gone.splice(Math.max(0, gone.findIndex((s) => s.placeholder)), 1);
    return gone;
  }

  // ── The student's course on AMIS ──
  /**
   * The active program in AMIS's `/api/auth/user` response, as text only: no name, email or student number.
   * Which text fields a record fills varies, so all that describe the program are kept for matching.
   */
  function amisProgram(json) {
    const user = json && (json.user || json.data || json);
    const records = user && user.student && user.student.program_records;
    if (!Array.isArray(records) || !records.length) return null;
    const record = records.find((r) => r && r.status === 'ACTIVE') || records[0];
    const nested = (key) => { const v = record && record[key]; return v && typeof v === 'object' ? [v.title, v.name, v.description, v.code] : []; };
    const texts = record && [record.program_title, record.degree_program, record.program, record.academic_program_id,
      ...nested('program'), ...nested('academic_program'), ...nested('curriculum')].filter((v) => typeof v === 'string' && v.trim());
    return texts && texts.length ? { label: texts[0], text: [...new Set(texts)].join(' | ') } : null;
  }

  // How a degree reads on AMIS, as a full name or a short code. `major` separates plans that share a degree.
  const degree = (is, major) => ({ is, major });
  const DEGREES = {
    'ba-communication': degree(/(?<!mass )communication|\bba ?comm?(?![a-z])/),
    'ba-political-science': degree(/political science|\bba ?pol/),
    'ba-psychology': degree(/psychology|\bba ?psych/),
    'bfa-product-design': degree(/bachelor of fine arts|\bbfa/, /product/),
    'bfa-studio-arts': degree(/bachelor of fine arts|\bbfa/, /studio/),
    'cfa-product-design': degree(/certificate in fine arts|\bcfa/, /product/),
    'cfa-studio-arts': degree(/certificate in fine arts|\bcfa/, /studio/),
    'bs-biology': degree(/biology|\bbs ?bio/),
    'bs-computer-science': degree(/computer science|\bbs ?cs(?![a-z])/),
    'bs-mathematics-2026': degree(/mathematics|\bbs ?math/),
    'bs-mathematics-2018': degree(/mathematics|\bbs ?math/),
    'bs-statistics': degree(/statistics|\bbs ?stat/),
    'bs-accountancy': degree(/accountancy|\bbs ?a(cc[a-z]*)?(?![a-z])/),
    'bsm-marketing': degree(/science in management|bs management|\bbsm(?![a-z])/, /marketing/),
    'bsm-finance': degree(/science in management|bs management|\bbsm(?![a-z])/, /finance/),
    'aa-sports-studies': degree(/sports studies|\baa ?ss(?![a-z])/),
    'bpe-ladderized': degree(/physical education|\bbpe(?![a-z])/),
    'bss-straight': degree(/sports science|\bbss(?![a-z])/),
  };

  /**
   * Study plans that fit the program text from AMIS: one when it is clear, several when it is not, none when unknown.
   * @param entered school year the student started, to choose between curricula of the same degree
   */
  function matchPrograms(text, plans, entered) {
    const t = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    if (/\bmasters? |\bdoctor/.test(t) || /(^|\| )M[AS]([A-Z]|\b)/.test(text)) return [];
    const fits = plans.filter((p) => DEGREES[p.id] && DEGREES[p.id].is.test(t));
    const major = fits.filter((p) => DEGREES[p.id].major && DEGREES[p.id].major.test(t));
    const found = major.length ? major : fits;
    if (!entered) return found;
    const year = (p) => parseInt(p.curriculum, 10);
    return found.filter((p) => {
      const same = found.filter((q) => q.name === p.name).map(year);
      const open = same.filter((y) => y <= entered);
      return year(p) === (open.length ? Math.max(...open) : Math.min(...same));
    });
  }

  return {
    amisProgram, matchPrograms, nextTermIndex, remainingPlan, removedFromPlan,
    PASSING, GRADES, HONORS, SCHOLARS, FULL_LOAD,
    courseKey, isNonAcademic, counts, gwa, latinHonors, scholar, outlook, autofill,
    DEFAULT_SCALE, num, subjectGrade, received, scoreFor, toUpGrade, neededScores,
    termFromCode, parseTerm, termSortKey, termName, pastTerms, editTerm,
  };
})();
