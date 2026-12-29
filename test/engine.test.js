// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
require('../engine.js');
const E = globalThis.GwaEngine;

const load = (...grades) => grades.map((grade, i) => ({ code: 'CMSC ' + (100 + i), units: 3, grade }));

test('GWA weights grades by units and leaves out PE, NSTP, ungraded and omitted subjects', () => {
  const r = E.gwa([
    { code: 'MATH 53', units: 5, grade: 2 },
    { code: 'CMSC 11', units: 3, grade: 1 },
    { code: 'PE 2', units: 2, grade: 3 },
    { code: 'NSTP 1', units: 3, grade: 3 },
    { code: 'ARTS 1', units: 3, grade: null },
    { code: 'KAS 1', units: 3, grade: 3, omit: true },
  ]);
  assert.deepEqual(r, { units: 8, points: 13, gwa: 1.625 });
  assert.equal(E.gwa([]).gwa, null);
});

test('semester scholars need the average, the load, and no grade below 3.00', () => {
  assert.equal(E.scholar(load(1.5, 1.5, 1.25, 1.5, 1.5)).title, 'University Scholar'); // 1.45 exactly
  assert.equal(E.scholar(load(1.5, 1.5, 1.5, 1.5, 1.5)).title, 'College Scholar');
  assert.equal(E.scholar(load(1.75, 1.75, 1.75, 1.75, 2)).title, null); // 1.80
  assert.match(E.scholar(load(1, 1, 1, 1)).blocked, /15 units/);
  assert.match(E.scholar([...load(1, 1, 1, 1, 1), { code: 'PE 2', units: 2, grade: 5 }]).blocked, /below 3\.00/);
});

test('a lighter load still counts when the study plan itself prescribes it', () => {
  assert.equal(E.scholar(load(1, 1, 1, 1), 12).title, 'University Scholar');
  assert.match(E.scholar(load(1, 1, 1), 12).blocked, /12 units/);
});

test('Latin honors use absolute minimum averages, with no rounding', () => {
  assert.equal(E.latinHonors(1.2).title, 'Summa Cum Laude');
  assert.equal(E.latinHonors(1.2001).title, 'Magna Cum Laude');
  assert.equal(E.latinHonors(1.75).title, 'Cum Laude');
  assert.equal(E.latinHonors(1.7501), null);
  assert.equal(E.latinHonors(0), null); // no counted units yet
});

test('outlook says what average the remaining units need', () => {
  // 100 units at 1.50, 50 left. Best finish: (150 + 50) / 150 = 1.3333
  const done = { units: 100, points: 150 };
  const summa = E.outlook(done, 50, 1.2);
  assert.equal(summa.status, 'impossible');
  assert.equal(summa.best.toFixed(4), '1.3333');
  const magna = E.outlook(done, 50, 1.45); // (217.5 - 150) / 50
  assert.equal(magna.status, 'possible');
  assert.equal(magna.needed.toFixed(4), '1.3500');
  // 140 units at 1.50, 10 left: even straight 3.00 ends at 240 / 150 = 1.60
  assert.equal(E.outlook({ units: 140, points: 210 }, 10, 1.75).status, 'secured');
  assert.equal(E.outlook({ units: 150, points: 225 }, 0, 1.75).status, 'secured');
  assert.equal(E.outlook({ units: 150, points: 225 }, 0, 1.45).status, 'impossible');
});

test('term labels from AMIS sort in order and shorten for display', () => {
  const terms = ['Second Semester 2023-2024', 'Midyear 2023-2024', 'First Semester 2024-2025', 'First Semester 2023-2024'];
  assert.deepEqual([...terms].sort((a, b) => E.termSortKey(a) - E.termSortKey(b)).map(E.termName),
    ['1st Sem 2023-2024', '2nd Sem 2023-2024', 'Mid 2023-2024', '1st Sem 2024-2025']);
  assert.equal(E.termName('Term 1231'), '1st Sem 2023-2024');
});

// ── Auto-fill ──

const units = (...list) => list.map((u) => ({ units: u }));
const average = (list, grades, done = { units: 0, points: 0 }) =>
  (done.points + list.reduce((s, x, i) => s + x.units * grades[i], 0)) / (done.units + list.reduce((s, x) => s + x.units, 0));

test('auto-fill reaches the target with the easiest evenly spread grades', () => {
  // Five 3-unit subjects at 1.45: 21.75 points to spend. All 1.25 = 18.75, and 0.75 buys one step each: four at 1.50.
  assert.deepEqual(E.autofill(units(3, 3, 3, 3, 3), 1.45), [1.5, 1.5, 1.5, 1.5, 1.25]);
});

test('auto-fill takes locked grades into account', () => {
  // 100 units at 1.50, 50 units left, magna: the open ones must average 1.35 or better.
  const open = units(...Array(16).fill(3), 2);
  const done = { units: 100, points: 150 };
  const grades = E.autofill(open, 1.45, done);
  assert.ok(average(open, grades, done) <= 1.45 + 1e-9);
  assert.deepEqual([...new Set(grades)].sort(), [1.25, 1.5]);
});

test('auto-fill never leaves an easier grade on the table', () => {
  const open = units(5, 3, 3, 4, 2, 3);
  for (const target of [1.2, 1.45, 1.6, 1.75, 2.1]) {
    const grades = E.autofill(open, target);
    assert.ok(average(open, grades) <= target + 1e-9);
    const low = Math.min(...grades);
    grades.forEach((g, i) => {
      if (g > low) return;
      const easier = grades.with(i, g + 0.25);
      assert.ok(average(open, easier) > target, `${target}: subject ${i} could be easier`);
    });
  }
});

test('auto-fill stops at 3.00 and reports an unreachable target', () => {
  assert.deepEqual(E.autofill(units(3, 3), 3), [3, 3]);
  assert.deepEqual(E.autofill(units(3), 2, { units: 30, points: 30 }), [3]);
  assert.equal(E.autofill(units(3, 3), 1.2, { units: 100, points: 200 }), null);
  assert.equal(E.autofill([], 1.5), null);
});

// ── One subject, from its syllabus ──

const syllabus = () => ({
  parts: [
    { weight: '25', entries: [{ score: '18', total: '20' }, { score: '27', total: '30' }] }, // 45/50 = 90%
    { weight: '30', entries: [{ score: '80', total: '100' }] },
    { weight: '20', entries: [{ score: '', total: '10' }] }, // nothing scored yet
    { weight: '25', entries: [] },
  ],
});

test('subject grade weighs each part and tracks what is still open', () => {
  const r = E.subjectGrade(syllabus());
  assert.deepEqual(r.parts, [90, 80, null, null]);
  assert.equal(r.weight, 100);
  assert.equal(r.earned, 46.5); // 25 x 90% + 30 x 80%
  assert.equal(r.open, 45);
  assert.equal(r.current.toFixed(2), '84.55'); // 46.5 / 55
  assert.equal(r.highest, 91.5);
});

test('parts can average percentages instead of pooling points', () => {
  const parts = [{ weight: '100', entries: [{ score: '5', total: '10' }, { score: '90', total: '90' }] }];
  assert.equal(E.subjectGrade({ parts }).current, 95); // 95 of 100 points
  assert.equal(E.subjectGrade({ parts, average: true }).current, 75); // 50% and 100%
});

test('a scored zero counts, but blank or invalid entries do not', () => {
  const part = (entries) => E.subjectGrade({ parts: [{ weight: '100', entries }] }).current;
  assert.equal(part([{ score: '0', total: '10' }, { score: '10', total: '10' }]), 50);
  assert.equal(part([{ score: '9', total: '10' }, { score: 'abc', total: '10' }, { score: '5', total: '0' }, { score: '-5', total: '10' }]), 90);
  assert.equal(part([]), null);
});

test('percentages convert to UP grades through the cutoffs for that subject', () => {
  const scale = E.DEFAULT_SCALE;
  assert.equal(E.toUpGrade(60, scale), 3);
  assert.equal(E.toUpGrade(59.99, scale), 4);
  assert.equal(E.toUpGrade(100, scale), 1);
  assert.equal(E.toUpGrade(12, scale), 5);
  assert.equal(E.toUpGrade(72, { ...scale, 3: '72', 2.75: '78', 2.5: '80', 2.25: '83' }), 3);
});

test('shows the score still needed on open parts for each grade', () => {
  const need = E.neededScores(E.subjectGrade(syllabus()), E.DEFAULT_SCALE);
  const at = (grade) => need.find((n) => n.grade === grade);
  assert.equal(at(3).needed.toFixed(2), '30.00'); // (60 - 46.5) / 45
  assert.equal(at(1).status, 'impossible'); // 96 needed, 91.5 is the ceiling
  const finished = E.subjectGrade({ parts: [{ weight: '100', entries: [{ score: '88', total: '100' }] }] });
  assert.equal(E.neededScores(finished, E.DEFAULT_SCALE).find((n) => n.grade === 1.5).status, 'secured');
});

test('a score still to come keeps its share of the part open', () => {
  const r = E.subjectGrade({ parts: [
    { weight: '20', entries: [{ score: '1', total: '3' }, { score: '', total: '30' }] },
    { weight: '30', entries: [{ score: '5', total: '6' }, { score: '', total: '' }] }, // no total yet, so taken as another 6
    { weight: '50', entries: [{ score: '44', total: '58' }, { score: '', total: '50' }] },
  ] });
  assert.equal(r.current.toFixed(2), '69.60'); // where the scores so far stand
  assert.equal(r.earned.toFixed(2), '33.48'); // 20 x 1/33 + 30 x 5/12 + 50 x 44/108
  assert.equal(r.open.toFixed(2), '56.33'); // 20 x 30/33 + 30 x 6/12 + 50 x 50/108
  assert.equal(r.highest.toFixed(2), '89.81');
  assert.deepEqual(r.waiting, [{ part: 0, entry: 1, total: 30, size: 30 }, { part: 1, entry: 1, total: null, size: 6 }, { part: 2, entry: 1, total: 50, size: 50 }]);
  const need = E.neededScores(r, E.DEFAULT_SCALE);
  assert.equal(need.find((n) => n.status !== 'impossible').grade, 1.5);
  assert.equal(need.find((n) => n.grade === 1.5).needed.toFixed(1), '96.8'); // (88 - 33.48) / 56.33
});

test('a score to come is one more equal share when a part averages percentages', () => {
  const r = E.subjectGrade({ average: true, parts: [{ weight: '100', entries: [{ score: '5', total: '10' }, { score: '', total: '90' }] }] });
  assert.deepEqual([r.earned, r.open, r.current], [25, 50, 50]);
});

test('a part with nothing in it is waited for as a whole, and mistyped rows are not waited for', () => {
  const r = E.subjectGrade({ parts: [{ weight: '40', entries: [] }, { weight: '60', entries: [{ score: '9', total: '10' }, { score: 'abc', total: '10' }, { score: '', total: '0' }] }, { weight: '', entries: [{ score: '', total: '10' }] }] });
  assert.deepEqual(r.waiting, [{ part: 0, entry: null, total: null, size: 100 }]);
  assert.equal(r.open, 40);
});

test('suggested scores are still waited for, and typed ones count', () => {
  const course = { parts: [{ weight: '100', entries: [{ score: '40', total: '50' }, { score: '30', total: '30', auto: true }, { score: '9', total: '20', auto: true, guess: true }] }] };
  assert.equal(E.subjectGrade(course).open, 0);
  const r = E.subjectGrade(E.received(course));
  assert.equal(r.current, 80);
  assert.deepEqual(r.waiting, [{ part: 0, entry: 1, total: 30, size: 30 }, { part: 0, entry: 2, total: null, size: 40 }]); // a guessed total is not a real one
  assert.equal(course.parts[0].entries[1].score, '30'); // the course itself is untouched
});

test('the scores to aim for round up, never past the total, and always reach the grade', () => {
  assert.equal(E.scoreFor(30, 96.793), 29.1);
  assert.equal(E.scoreFor(10.25, 100), 10.25);
  assert.equal(E.scoreFor(30, -5), 0);
  const course = { parts: [{ weight: '60', entries: [{ score: '7', total: '9' }, { score: '', total: '' }, { score: '11', total: '16' }] }, { weight: '40', entries: [{ score: '', total: '35' }, { score: '', total: '' }] }] };
  const r = E.subjectGrade(course);
  for (const goal of E.neededScores(r, E.DEFAULT_SCALE).filter((n) => n.status === 'possible')) {
    const parts = structuredClone(course.parts);
    for (const w of r.waiting) Object.assign(parts[w.part].entries[w.entry], { score: String(E.scoreFor(w.size, goal.needed)), total: String(w.size) });
    assert.ok(E.toUpGrade(E.subjectGrade({ parts }).current, E.DEFAULT_SCALE) <= goal.grade, `asked for ${goal.grade}`);
  }
});

// ── Matching AMIS grades to a study plan ──

const s = (code, unitCount = 3, extra = {}) => ({ code, title: '', units: unitCount, ...extra });
const elective = () => s('GE Elective', 3, { placeholder: true });
const plan = {
  terms: [
    { year: 1, sem: 1, subjects: [s('CMSC 11'), s('STAT 123', 3, { alias: 'STAT 111' }), s('PE 2', 2, { nonAcademic: true })] },
    { year: 1, sem: 2, subjects: [s('CMSC 21'), elective()] },
    { year: 2, sem: 1, subjects: [s('CMSC 123', 4), s('MATH 55')] },
    { year: 2, sem: 2, subjects: [s('CMSC 127'), elective()] },
  ],
};
const past = (label, ...rows) => ({ label, subjects: rows.map(([code, grade]) => ({ code, units: 3, grade })) });

test('guesses the next semester from the terms already on AMIS', () => {
  assert.equal(E.nextTermIndex(plan, []), 0);
  assert.equal(E.nextTermIndex(plan, ['First Semester 2024-2025']), 1);
  assert.equal(E.nextTermIndex(plan, ['Second Semester 2024-2025', 'First Semester 2024-2025']), 2);
  assert.equal(E.nextTermIndex(plan, ['First Semester 2024-2025', 'Second Semester 2024-2025', 'Midyear 2024-2025']), 2);
  assert.equal(E.nextTermIndex(plan, ['First Semester 2020-2021', 'Second Semester 2024-2025']), 3); // never past the last one
});

test('future semesters skip subjects already passed, including renumbered ones', () => {
  const r = E.remainingPlan(plan, 2, [
    past('First Semester 2024-2025', ['CMSC 11', 1.5], ['STAT 111', 2]),
    past('Second Semester 2024-2025', ['cmsc  21', 1.75], ['PHILO 1', 1], ['MATH 55', 2]),
  ]);
  assert.deepEqual(r.terms.map((t) => t.subjects.map((x) => x.code)), [['CMSC 123'], ['CMSC 127', 'GE Elective']]);
  assert.deepEqual(r.missing, []);
});

test('failed and never-taken subjects from earlier semesters are listed as still missing', () => {
  const r = E.remainingPlan(plan, 2, [past('First Semester 2024-2025', ['CMSC 11', 5], ['STAT 123', 2])]);
  assert.deepEqual(r.missing.map((x) => x.code), ['CMSC 11', 'CMSC 21', 'GE Elective']);
});

test('a repeated code such as a special-topics course needs passing once per listing', () => {
  const topics = { terms: [{ year: 4, sem: 1, subjects: [s('PSYCH 195')] }, { year: 4, sem: 2, subjects: [s('PSYCH 195')] }] };
  const r = E.remainingPlan(topics, 1, [past('First Semester 2024-2025', ['PSYCH 195', 1])]);
  assert.deepEqual(r.terms[0].subjects.map((x) => x.code), ['PSYCH 195']);
});

test('every bundled study plan is well formed', () => {
  require('../study-plans.js');
  assert.equal(STUDY_PLANS.length, 18);
  for (const p of STUDY_PLANS) {
    for (const t of p.terms) {
      const where = `${p.id} ${t.year}-${t.sem}`;
      assert.ok(t.subjects.length, where);
      for (const x of t.subjects) assert.ok(x.code && x.units >= 1 && x.units <= 6, `${where} ${JSON.stringify(x)}`);
    }
  }
  const cs = STUDY_PLANS.find((p) => p.id === 'bs-computer-science').terms.find((t) => t.year === 4 && t.sem === 2);
  assert.deepEqual(cs.subjects.map((x) => x.code), ['GE Elective', 'CMSC 134', 'CMSC 196', 'CMSC 198.2', 'Elective', 'Free Elective']);
});

// ── The student's course, as AMIS reports it ──
require('../study-plans.js');
const PLANS = globalThis.STUDY_PLANS;
const ids = (text, year) => E.matchPrograms(text, PLANS, year).map((p) => p.id);

test('reads the active program from the AMIS user and leaves personal details out', () => {
  const user = { first_name: 'Juan', email: 'juan@example.com', student: { campus_id: '202300000', program_records: [
    { academic_program_id: 'BSBIO', status: 'NOT ACTIVE' },
    { academic_program_id: 'BSCS', status: 'ACTIVE', acad_group: 'College of Science', curriculum: { title: 'BS Computer Science 2018', curriculum_courses: [{ title: 'Psychology' }] } },
  ] } };
  const expected = { label: 'BSCS', text: 'BSCS | BS Computer Science 2018' };
  assert.deepEqual(E.amisProgram(user), expected);
  assert.deepEqual(E.amisProgram({ user }), expected);
  assert.deepEqual(E.amisProgram({ data: user }), expected);
});

test('prefers a readable program title for the label', () => {
  const record = { academic_program_id: 'BSCS', program_title: 'Bachelor of Science in Computer Science' };
  assert.equal(E.amisProgram({ student: { program_records: [record] } }).label, 'Bachelor of Science in Computer Science');
});

test('has no program for staff accounts, errors and empty records', () => {
  for (const json of [null, {}, { message: 'Unauthenticated.' }, { student: null }, { student: { program_records: [] } }]) {
    assert.equal(E.amisProgram(json), null);
  }
});

test('matches full degree names and short codes to a study plan', () => {
  assert.deepEqual(ids('Bachelor of Science in Computer Science'), ['bs-computer-science']);
  assert.deepEqual(ids('BSCS'), ['bs-computer-science']);
  assert.deepEqual(ids('BS-CS_2018'), ['bs-computer-science']);
  assert.deepEqual(ids('Bachelor of Arts in Political Science'), ['ba-political-science']);
  assert.deepEqual(ids('Bachelor of Fine Arts (Studio Arts)'), ['bfa-studio-arts']);
  assert.deepEqual(ids('Certificate in Fine Arts (Product Design)'), ['cfa-product-design']);
  assert.deepEqual(ids('Bachelor of Science in Management, Minor in Finance'), ['bsm-finance']);
  assert.deepEqual(ids('BS Management major in Marketing'), ['bsm-marketing']);
});

test('every study plan is found by its own name', () => {
  for (const p of PLANS) assert.ok(ids(p.name).includes(p.id), p.name);
});

test('keeps every plan that fits when AMIS is not specific', () => {
  assert.deepEqual(ids('Bachelor of Science in Management'), ['bsm-marketing', 'bsm-finance']);
});

test('picks the curriculum by the year the student entered', () => {
  assert.deepEqual(ids('BS Mathematics', 2023), ['bs-mathematics-2018']);
  assert.deepEqual(ids('BS Mathematics', 2026), ['bs-mathematics-2026']);
  assert.equal(ids('BS Mathematics').length, 2);
});

test('does not match programs without a study plan', () => {
  for (const name of ['Master of Science in Computer Science', 'MSCS', 'Bachelor of Arts (Mass Communication)', 'BSXYZ', '']) assert.deepEqual(ids(name), [], name);
});

// ── Finished terms and the student's own edits ──
const amisGrades = () => ({
  termHistory: {
    '2nd Sem 2023-2024': { subjects: [{ code: 'CMSC 21', title: 'Programming', units: 3, grade: 2 }] },
    '1st Sem 2023-2024': { subjects: [{ code: 'CMSC 11', title: 'Intro', units: 3, grade: 1.5 }, { code: 'KAS 1', title: 'History', units: 3, grade: 1 }] },
  },
  gwaUserExcludedSubjects: { '1st Sem 2023-2024': ['kas 1'] },
});
const withEdit = (stored, label, change) => {
  const terms = E.editTerm(stored, label);
  change(terms[label].subjects);
  return { ...stored, gwaEditedTerms: { terms } };
};

test('finished terms come in order, with the subjects the student left out', () => {
  const terms = E.pastTerms(amisGrades());
  assert.deepEqual(terms.map((t) => t.label), ['1st Sem 2023-2024', '2nd Sem 2023-2024']);
  assert.deepEqual(terms[0].subjects.map((s) => s.omit), [false, true]);
  assert.equal(terms[0].edited, false);
  assert.deepEqual(E.pastTerms({}), []);
});

test('an edited term keeps its edits and left-out subjects, and leaves the AMIS copy alone', () => {
  const before = amisGrades();
  const stored = withEdit(before, '1st Sem 2023-2024', (s) => { s[0].grade = 1.25; s[1].code = 'KAS 2'; s.push({ id: 'x', code: 'ARTS 1', title: '', units: '3.', grade: 2 }); });
  const [first, second] = E.pastTerms(stored);
  assert.deepEqual(first.subjects.map((s) => [s.code, s.units, s.grade, !!s.omit]), [['CMSC 11', 3, 1.25, false], ['KAS 2', 3, 1, true], ['ARTS 1', 3, 2, false]]);
  assert.equal(first.subjects[2].typed, '3.'); // what is in the box while typing
  assert.deepEqual([first.edited, first.stale, second.edited], [true, false, false]);
  assert.deepEqual(before, amisGrades());
});

test('a new import keeps edits, and only flags the term when AMIS itself changed', () => {
  const stored = withEdit(amisGrades(), '1st Sem 2023-2024', (s) => { s[0].grade = 1.25; });
  stored.termHistory['1st Sem 2023-2024'].subjects.reverse();
  assert.equal(E.pastTerms(stored)[0].stale, false);
  stored.termHistory['1st Sem 2023-2024'].subjects[0].grade = 1.75;
  const [first] = E.pastTerms(stored);
  assert.deepEqual([first.stale, first.subjects[0].grade], [true, 1.25]);
});

test('editing a term again builds on the earlier edit', () => {
  const once = withEdit(amisGrades(), '2nd Sem 2023-2024', (s) => { s[0].grade = 1; });
  const twice = withEdit(once, '2nd Sem 2023-2024', (s) => { s[0].units = '4'; });
  assert.deepEqual(E.pastTerms(twice)[1].subjects.map((s) => [s.grade, s.units]), [[1, 4]]);
  assert.equal(E.pastTerms(once)[1].subjects[0].units, 3);
});

test('restoring a term brings back only the study plan subjects the student removed', () => {
  const plan = [{ code: 'CMSC 137' }, { code: 'CMSC 173' }, { code: 'Elective', placeholder: true }, { code: 'Elective', placeholder: true }, { code: 'PE 2' }];
  const codes = (now, elsewhere) => E.removedFromPlan(plan, now, elsewhere).map((s) => s.code);
  assert.deepEqual(codes(plan), []);
  assert.deepEqual(codes([]), ['CMSC 137', 'CMSC 173', 'Elective', 'Elective', 'PE 2']);
  // one elective was renamed to a real subject and another subject was added by hand
  const now = [{ code: 'cmsc 137' }, { code: 'ARTS 1' }, { code: 'Elective', placeholder: true }, { code: 'HIST 1', custom: true }];
  assert.deepEqual(codes(now), ['CMSC 173', 'PE 2']);
  // moved to another semester by hand
  assert.deepEqual(codes(now, [{ code: 'CMSC 173', custom: true }]), ['PE 2']);
});
