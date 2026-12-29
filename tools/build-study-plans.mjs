// Rebuilds study-plans.js from the UP Cebu registrar's PDFs.
//   node tools/build-study-plans.mjs [pdf-cache-dir]     (needs `pdftotext`, from poppler)
// Every semester is checked against the unit total printed in its PDF; mismatches are listed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const INDEX = 'https://our.upcebu.edu.ph/information/collegesandprograms/';
const BASE = 'https://our.upcebu.edu.ph/wp-content/uploads/';
const COLLEGES = {
  'College of Science': ['bs-biology', 'bs-computer-science', 'bs-mathematics-2026', 'bs-mathematics-2018', 'bs-statistics'],
  'School of Management': ['bs-accountancy', 'bsm-marketing', 'bsm-finance'],
  'College of Social Sciences': ['ba-political-science', 'ba-psychology', 'bss-straight', 'bpe-ladderized', 'aa-sports-studies'],
  'College of Communication, Art, and Design': ['ba-communication', 'bfa-product-design', 'bfa-studio-arts', 'cfa-product-design', 'cfa-studio-arts'],
};
const PROGRAMS = [
  ['ba-communication', 'BA Communication', '2018', '2019/09/NEW-Bachelor-of-Arts-in-Communication-Study-Plan-2018.pdf'],
  ['bfa-product-design', 'BFA Product Design', '2018', '2019/07/NEW-Bachelor-of-Fine-Arts-Product-Design-Study-Plan-2018.pdf'],
  ['bfa-studio-arts', 'BFA Studio Arts', '2018', '2019/07/NEW-Bachelor-of-Fine-Arts-Studio-Arts-Study-Plan-2018.pdf'],
  ['cfa-product-design', 'Certificate in Fine Arts, Product Design', '2018', '2019/07/NEW-Certificate-in-Fine-Arts-Product-Design-Study-Plan-2018.pdf'],
  ['cfa-studio-arts', 'Certificate in Fine Arts, Studio Arts', '2018', '2019/07/NEW-Certificate-in-Fine-Arts-Studio-Arts-Study-Plan-2018.pdf'],
  ['bs-biology', 'BS Biology', '2018, revised 2025', '2025/11/NEW-Bachelor-of-Science-in-Biology-Study-Plan-2018_rev-stat-178.pdf'],
  ['bs-computer-science', 'BS Computer Science', '2018, revised 2025', '2025/11/NEW-Bachelor-of-Science-in-Computer-Science-Study-Plan-2018_rev-STAT-123.pdf'],
  ['bs-mathematics-2026', 'BS Mathematics', '2026', '2026/10/Bachelor-of-Science-in-Mathematics-Study-Plan_2026.pdf'],
  ['bs-mathematics-2018', 'BS Mathematics', '2018', '2019/04/NEW-Bachelor-of-Science-in-Mathematics-Study-Plan-2018.pdf'],
  ['bs-statistics', 'BS Statistics', '2021', '2023/11/Study-Plan-Bachelor-of-Science-in-Statistics-2021.pdf'],
  ['aa-sports-studies', 'AA Sports Studies', '2024', '2024/08/AASS-Study-Plan.pdf'],
  ['bpe-ladderized', 'Bachelor of Physical Education (Ladderized)', '2025', '2025/07/BPE-study-plan-Ladderized.pdf'],
  ['bss-straight', 'Bachelor of Sports Science (Straight)', '2025', '2025/08/BSS-study-plan-straight-bachelor-V2.pdf'],
  ['ba-political-science', 'BA Political Science', '2018', '2019/04/NEW-Bachelor-of-Arts-in-Political-Science-Study-Plan-2018.pdf'],
  ['ba-psychology', 'BA Psychology', '2024', '2024/11/PSYCH-Study-Plan-v2.pdf'],
  ['bs-accountancy', 'BS Accountancy', '2025', '2025/07/BSA-Study-Plan-rev-2025-color.pdf'],
  ['bsm-marketing', 'BS Management, Minor in Marketing', '2025', '2025/11/BSM-Minor-in-Marketing-STUDY-PLAN-as-of-2025-Mar-21_Incorporating-Approved-Stat-Service-Course-1.pdf'],
  ['bsm-finance', 'BS Management, Minor in Finance', '2025', '2025/11/BSM-Minor-in-Finance-STUDY-PLAN-as-of-2025-Mar-21_Incorporating-Approved-Stat-Service-Course.pdf'],
];

const YEARS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const TERM = /^\*?\s*(first|second|third|fourth|fifth)\s+year\s*,?\s*(?:(first|second)\s+semester|(mid-?\s?year))/i;
// Units are the first small number followed by nothing or by something shaped like a prerequisite.
const ROW = /^(.*?\S)\s+(\(\d\)|\d(?:\s?-\s?\d| or \d)?)(?:\s+(?:none|None|co\b|COI|\(?[A-Z][A-Za-z]* ?\d|\d{3}\b|Elective \(?[AB]|Junior|Senior|Consent|has earned|CMSC \().*)?$/;
const CODE = /(?<![\w.])((?:Soc Sci|Phil Arts|MGT ECON|(?!Elective|ELECTIVE|Core)[A-Z][A-Za-z]{0,8}) ?\d{1,3}(?:\.\d{1,2})?[ab]?)(?=[*]{0,2}(?:\s|$))/;

// Rows whose cells wrap over several lines in the PDF, so the text layer splits them apart.
const FIXES = {
  'bs-computer-science': [[/(CMSC 133) +(3 )/, '$1   Computer Organization, Architecture, and Machine-level Programming   $2']],
  'bsm-marketing': [[/Major Marketing {2,}/, 'Major Marketing Elective   ']],
  'bsm-finance': [[/Major Finance Elective\*\* +Special Topics in Finance/, 'MGT 146   Special Topics in Finance']],
};

function parseRow(left, units) {
  const c = left.match(CODE);
  const nonAcademic = /^\(/.test(units) || (c && /^(PE|NSTP) /.test(c[1]));
  const subject = { code: '', title: '', units: parseInt(units.replace('(', ''), 10) };
  if (c) {
    subject.code = c[1].replace(/([A-Za-z])(\d)/, '$1 $2').replace(/^[A-Za-z ]+/, (w) => w.toUpperCase());
    let rest = left.slice(c.index + c[0].length).replace(/^\*+/, '').trim();
    const old = rest.match(/^\*\s?([A-Z]+ [\d.]+)\s*/);
    if (old) { subject.alias = old[1]; rest = rest.slice(old[0].length); }
    subject.title = rest.replace(/\s+/g, ' ');
  } else {
    const cols = left.replace(/\*+/g, '').split(/\s{2,}/);
    let name = cols[cols.length - 1].replace(/^(Free Elective|GE Elective) \1$/, '$1');
    if (/^GE\b/.test(left) || /^ELECTIVE \d$/.test(name)) name = 'GE Elective';
    else if (/^Elective ?\d?$/.test(name)) name = 'Elective';
    else if (/^(Major|Major Elective) (Major|Qualified) Elective/.test(name)) name = name.replace(/^Major (Elective )?/, '');
    subject.code = name;
    subject.placeholder = true;
  }
  if (nonAcademic) subject.nonAcademic = true;
  return subject;
}

export function parsePlan(text, fixes = []) {
  const terms = [];
  const notes = [];
  let term = null;
  const sum = (t) => t.subjects.reduce((s, x) => s + (x.nonAcademic ? 0 : x.units), 0);
  const close = (why) => {
    if (term) { notes.push(`${term.year}-${term.sem} sums to ${sum(term)}, ${why}`); term = null; }
  };
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\f/g, '').trim();
    for (const [from, to] of fixes) line = line.replace(from, to);
    line = line.replace(/^(GE Core|GE Elective|Elective) \d:?\s+(?=[A-Z])/, (m, kind) => kind + '   ');
    if (!line || /^Course Code/.test(line)) continue;
    const head = line.match(TERM);
    if (head) {
      close('no matching total in the PDF');
      term = { year: YEARS[head[1].toLowerCase()], sem: head[3] ? 3 : head[2].toLowerCase() === 'first' ? 1 : 2, subjects: [] };
      terms.push(term);
      continue;
    }
    if (!term) continue;
    if (/^Page \d/.test(line)) { close('PDF prints no total'); continue; }
    const total = line.match(/^(?:Total\s+)?(\d{1,2})(?:\s*(?:or|-)\s*\d+)?$/);
    if (total) {
      if (+total[1] === sum(term)) term = null;
      else notes.push(`${term.year}-${term.sem} stray or wrong total ${total[1]} (rows so far: ${sum(term)})`);
      continue;
    }
    const row = line.match(ROW);
    if (!row) { notes.push(`${term.year}-${term.sem} skipped: ${line}`); continue; }
    const subject = parseRow(row[1].trim(), row[2]);
    const series = subject.code === 'Elective' && line.match(/\d\s+(PS \d+)$/);
    // The PS 190 series is the one whose prerequisite is not its own series number.
    if (series) subject.code = `Major Elective (${series[1].replace('PS 101', 'PS 190')} series)`;
    term.subjects.push(subject);
  }
  close('no matching total in the PDF');
  return { terms, notes };
}

// Shown in the planner when the registrar's own PDF does not add up.
const WARNINGS = {
  'bs-mathematics-2026': 'The registrar’s PDF lists 15 units for 3rd Year, 2nd Semester but prints a total of 18. One 3-unit subject may be missing.',
};

const dir = process.argv[2] || join(tmpdir(), 'upcebu-study-plans');
mkdirSync(dir, { recursive: true });
const out = [];
for (const [id, name, curriculum, path] of PROGRAMS) {
  const pdf = join(dir, id + '.pdf');
  if (!existsSync(pdf)) {
    const res = await fetch(BASE + path);
    if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
    writeFileSync(pdf, Buffer.from(await res.arrayBuffer()));
  }
  const { terms, notes } = parsePlan(execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' }), FIXES[id]);
  console.log(`${id}: ${terms.length} terms, ${terms.reduce((s, t) => s + t.subjects.length, 0)} subjects`);
  notes.forEach((n) => console.log('   ! ' + n));
  out.push({ id, name, college: Object.keys(COLLEGES).find((c) => COLLEGES[c].includes(id)), curriculum, source: BASE + path, warning: WARNINGS[id], terms });
}
writeFileSync(new URL('../study-plans.js', import.meta.url),
  '// Generated by tools/build-study-plans.mjs from ' + INDEX + ' - do not edit by hand.\n' +
  'globalThis.STUDY_PLANS = ' + JSON.stringify(out).replace(/\{"id"/g, '\n{"id"').replace(/\{"year"/g, '\n  {"year"') + ';\n');
