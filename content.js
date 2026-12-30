// UP Cebu — AMIS: GWA calculator (content script)
// Reads grades from the AMIS API into `termHistory`, and draws the window from what is stored there.

const E = globalThis.GwaEngine;
const EXCLUDED_KEY = 'gwaUserExcludedSubjects'; // term label → course codes the student left out
const EDITED_KEY = 'gwaEditedTerms'; // the student's own version of a term, see E.pastTerms
const STORED = ['termHistory', EXCLUDED_KEY, EDITED_KEY];
const MINIMIZED_KEY = 'gwaMinimized';
const NO_CHART_KEY = 'gwaChartHidden';

let terms = []; // stored terms in order: { label, subjects, units, points, gwa }
let stored = {};
let selected = ''; // label of the term whose subjects are shown

// ── Reading AMIS grade rows ──
function shouldSkipAmisGradeRow(v) {
  if (!v || typeof v !== 'object') return true;
  if (v.include_in_gwa === false || v.include_in_gwa === 0) return true;
  if (v.exclude_from_gwa === true || v.exclude_from_gwa === 1) return true;
  if (v.is_audit === true || v.audit === true) return true;
  return false;
}

function pickAmisRowUnits(v) {
  const u = v.unit_taken != null ? v.unit_taken : v.credited_unit != null ? v.credited_unit : v.credit_units != null ? v.credit_units : v.units;
  if (u == null || u === '') return null;
  const n = parseFloat(u);
  return isNaN(n) ? null : n;
}

function pickAmisRowGrade(v) {
  const g = v.final_grade != null ? v.final_grade
    : v.final_gwa != null ? v.final_gwa
    : v.grade;
  if (g == null || g === '') return null;
  if (typeof g === 'number') return isNaN(g) ? null : g;
  const t = String(g).trim();
  if (/^[\d.+\-eE]+$/.test(t)) return parseFloat(t);
  const n = parseFloat(t.replace(/[^\d.+\-eE]/g, ''));
  return isNaN(n) ? null : n;
}

// ── Grades API discovery and bulk import ──

function isXhrOrFetchType(entry) {
  const t = entry.initiatorType;
  if (t === 'script' || t === 'link' || t === 'img' || t === 'css' || t === 'beacon' || t === 'font') {
    return false;
  }
  return true;
}

function isGradesApiResourceUrl(n) {
  try {
    const u = new URL(n, location.origin);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname;
    if (h !== 'amis.upcebu.edu.ph' && h !== 'api-amis.upcebu.edu.ph') return false;
    if (!/summarize/i.test(u.search) && !/summarize/i.test(n)) return false;
    if (!/grades/i.test(u.pathname) && !/grades/i.test(u.search)) return false;
    if (/\/_nuxt\//.test(u.pathname) || /\.(js|mjs|css|map|ico|png|svg|woff2?)(\?|#|$)/i.test(u.pathname)) {
      return false;
    }
    // App shell / catch-all: root `/grades?…` on api host often returns HTML
    if (h === 'api-amis.upcebu.edu.ph' && u.pathname === '/grades') return false;
    if (h === 'amis.upcebu.edu.ph' && u.pathname === '/grades') return false;
    return u.pathname.includes('/api/') || /\/students\/grades/i.test(u.pathname);
  } catch (e) {
    return false;
  }
}

/** Amis may proxy `/api/...` same-origin; extension can hit either host with cookies. */
function toApiAmisUrl(n) {
  return n.replace(/^https:\/\/amis\.upcebu\.edu\.ph(?=\/)/, 'https://api-amis.upcebu.edu.ph');
}

function getPerformanceGradesApiUrls() {
  const out = [];
  const seen = new Set();
  const add = (u) => { if (u && !seen.has(u)) { seen.add(u); out.push(u); } };
  try {
    const list = performance.getEntriesByType('resource');
    const scored = [];
    for (const e of list) {
      const n = e.name;
      if (!isGradesApiResourceUrl(n) || !isXhrOrFetchType(e)) continue;
      const pri = (e.initiatorType === 'xmlhttprequest' || e.initiatorType === 'fetch') ? 0 : 1;
      scored.push({ n, pri });
    }
    scored.sort((a, b) => a.pri - b.pri);
    for (const { n } of scored) {
      const apiN = toApiAmisUrl(n);
      // Prefer same origin as the tab (amis) first — app XHRs there; api-amis may return Nuxt for some paths
      if (apiN !== n) {
        add(n);
        add(apiN);
      } else {
        add(n);
      }
    }
  } catch (_) {}
  return out;
}

const _SUMMARIZE_URL_FALLBACKS = [
  'https://amis.upcebu.edu.ph/api/students/grades?summarize=true',
  'https://api-amis.upcebu.edu.ph/api/students/grades?summarize=true',
  'https://amis.upcebu.edu.ph/api/grades?summarize=true',
  'https://api-amis.upcebu.edu.ph/api/grades?summarize=true',
  'https://amis.upcebu.edu.ph/api/v1/grades?summarize=true',
  'https://api-amis.upcebu.edu.ph/api/v1/grades?summarize=true',
  'https://api-amis.upcebu.edu.ph/grades?summarize=true',
];

function labelFromGradeTerm(gt) {
  if (gt == null) return null;
  if (typeof gt === 'number' && gt >= 1000 && gt <= 19999) {
    return E.termFromCode(String(Math.floor(gt))) || null;
  }
  if (typeof gt === 'string') {
    const raw = gt.trim();
    if (raw.length >= 4 && /^1\d{3}$/.test(raw.replace(/\D/g, '').slice(0, 4))) {
      const dig = raw.replace(/\D/g, '').slice(0, 4);
      if (/^1\d{3}$/.test(dig)) {
        const lab = E.termFromCode(dig);
        if (lab) return lab;
      }
    }
    if (raw.length > 2) return raw.replace(/\s+/g, ' ').trim();
  }
  if (typeof gt === 'object') {
    const pickCode = (v) => {
      if (v == null) return null;
      const s = String(v).replace(/\D/g, '');
      if (s.length >= 4) {
        const four = s.slice(-4);
        if (/^1\d{3}$/.test(four)) return E.termFromCode(four);
      }
      return null;
    };
    for (const k of ['name', 'semester_name', 'semester', 'label', 'title', 'description', 'academic_term', 'academicTerm', 'term']) {
      const v = gt[k];
      if (v != null && String(v).trim().length > 2) {
        const str = String(v).trim();
        if (/^1\d{3}$/.test(str.replace(/\D/g, '').slice(0, 4))) {
          const lab = pickCode(str);
          if (lab) return lab;
        }
        if (/(\d{4})\s*[-–]\s*(\d{4})/.test(str) || /20\d{2}/.test(str)) {
          return str.replace(/\s+/g, ' ').trim();
        }
      }
    }
    for (const k of ['code', 'id', 'academic_term_id', 'term_id', 'grade_term_id', 'academic_term_code']) {
      const v = gt[k];
      if (v != null) {
        const lab = pickCode(v) || (typeof v === 'number' ? E.termFromCode(String(Math.floor(v))) : null);
        if (lab) return lab;
      }
    }
    const name = (gt.name || gt.semester_name || gt.semester || gt.term || '').toString();
    // AMIS uses `ay` (e.g. "2023-2024") alongside `term` (e.g. "Second Semester")
    const ay   = (gt.academic_year || gt.academicYear || gt.school_year || gt.year || gt.ay || '').toString();
    if (name && ay) return `${name} ${ay}`.replace(/\s+/g, ' ').trim();
    if (name && /20\d{2}/.test(name)) return name.replace(/\s+/g, ' ').trim();
  }
  return null;
}

/** Terms with every graded subject, PE and NSTP included: `{ label, subjects: { code, title, units, grade }[] }[]`. */
function parseStudentGradesJson(json) {
  const root = json && (json.student_grades || (json.data && json.data.student_grades));
  if (!root || typeof root !== 'object') return [];

  const out = [];
  for (const key of Object.keys(root)) {
    const bucket = root[key];
    const meta   = !Array.isArray(bucket) && bucket && typeof bucket === 'object' ? bucket : null;
    const values = Array.isArray(bucket) ? bucket : (bucket && bucket.values);
    if (!Array.isArray(values) || !values.length) continue;

    const subjects = [];
    let label = null;
    if (meta && typeof meta.term === 'string' && meta.term.trim().length > 1) {
      label = meta.term.replace(/\s+/g, ' ').trim();
    }

    for (const v of values) {
      if (shouldSkipAmisGradeRow(v)) continue;
      const code = (v.course && (v.course.course_code || v.course.code)) || v.course_code || '';
      const title = (v.course && (v.course.title || v.course.name || v.course.course_title)) || '';

      const units = pickAmisRowUnits(v);
      const grade = pickAmisRowGrade(v);
      if (units == null || units <= 0 || grade == null || grade <= 0) continue;

      if (!label) label = labelFromGradeTerm(v.grade_term);

      subjects.push({ code: String(code).trim(), title: String(title).trim(), units, grade });
    }

    if (!subjects.some(E.counts)) continue;
    if (!label) {
      const kStr = String(key);
      const four = (kStr.replace(/\D/g, '').match(/1\d{3}/) || [])[0] || (kStr.length === 4 && /^1\d{3}$/.test(kStr) ? kStr : null);
      label = (four && E.termFromCode(four)) || `Term ${key}`;
    }

    out.push({ label, subjects });
  }
  return out;
}

let _bulkImportRunning = false;

/** True after Clear all in this tab (session): blocks automatic bulk re-import until the next manual Import all. */
function isBulkAmisBackfillDisabled() {
  try {
    return sessionStorage.getItem('gwaSkipApiSummarize') === '1';
  } catch (e) {
    return false;
  }
}

/** Replaces the stored terms with what AMIS returned. */
function storeTerms(found) {
  chrome.storage.local.set({ termHistory: Object.fromEntries(found.map((t) => [t.label, { subjects: t.subjects }])) });
}

function isUnauthenticatedPayload(j) {
  if (j == null || typeof j !== 'object') return false;
  const m = j.message;
  return typeof m === 'string' && /unauthenticated|unauthor/i.test(m);
}

/** Message for a failed or unusable grades API response. */
function describeGradesApiFailure(res, j) {
  if (j && j._gwaNotJson) {
    return `Not JSON (HTTP ${res.status}): ${String(j.raw || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)}`;
  }
  if (j != null && typeof j === 'object' && isUnauthenticatedPayload(j)) {
    return `Not logged in (HTTP ${res.status}): ${j.message || 'Unauthenticated'}`;
  }
  if (!res.ok) {
    const m = j && (j.message || (typeof j.error === 'string' ? j.error : ''));
    return 'HTTP ' + res.status + (m ? ' — ' + m : '');
  }
  if (j == null || typeof j !== 'object') {
    return 'Empty or invalid body (HTTP ' + res.status + ')';
  }
  if (j.student_grades || (j.data && j.data.student_grades)) {
    return 'No usable term rows in student_grades (empty or invalid shape)';
  }
  const keys = Object.keys(j)
    .slice(0, 12)
    .join(', ');
  return 'Missing student_grades (HTTP ' + res.status + (keys ? '). Response keys: ' + keys : ')');
}

let _pageBearerInjectPromise = null;

/** Injects the bearer helper script; CSP only allows this extension’s scripts in the page. */
function ensurePageBearerScript() {
  if (_pageBearerInjectPromise) return _pageBearerInjectPromise;
  const existing = document.getElementById('gwa-upcebu-bearer-hook');
  if (existing) {
    if (existing.getAttribute('data-gwa-ready') === '1') {
      return (_pageBearerInjectPromise = Promise.resolve());
    }
    return (_pageBearerInjectPromise = new Promise((resolve, reject) => {
      const tryReady = () => existing.getAttribute('data-gwa-ready') === '1';
      if (tryReady()) {
        resolve();
        return;
      }
      const onError = () => {
        _pageBearerInjectPromise = null;
        reject(new Error('gwa: page-bearer.js failed to load'));
      };
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', onError, { once: true });
      const t0 = performance.now();
      const poll = setInterval(() => {
        if (tryReady()) {
          clearInterval(poll);
          resolve();
        } else if (performance.now() - t0 > 15000) {
          clearInterval(poll);
          onError();
        }
      }, 25);
    }));
  }
  _pageBearerInjectPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.id = 'gwa-upcebu-bearer-hook';
    s.src = chrome.runtime.getURL('page-bearer.js');
    s.onload = () => resolve();
    s.onerror = () => {
      _pageBearerInjectPromise = null;
      reject(new Error('gwa: page-bearer.js failed to load'));
    };
    (document.documentElement || document.head).appendChild(s);
  });
  return _pageBearerInjectPromise;
}

/** Ask page context for a Bearer value (for background fetch). */
function getBearerFromPage() {
  return new Promise((resolve) => {
    const id = 'gwaB' + Date.now() + Math.random().toString(36).slice(2);
    const t = setTimeout(() => resolve(null), 4000);
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      if (!e.data || e.data.gwaType !== 'GWA_BEARER' || e.data.gwaBearerId !== id) return;
      clearTimeout(t);
      window.removeEventListener('message', onMessage, true);
      resolve(e.data.bearerValue || null);
    };
    window.addEventListener('message', onMessage, true);
    void (async () => {
      try {
        await ensurePageBearerScript();
      } catch (e) {
        clearTimeout(t);
        window.removeEventListener('message', onMessage, true);
        resolve(null);
        return;
      }
      window.postMessage({ gwaType: 'GWA_GET_BEARER', gwaBearerId: id }, '*');
    })();
  });
}

/** Grades API via service worker: bypasses page CORS; uses chrome.cookies + optional Bearer. */
function apiFetchViaBackground(url, authorization) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: 'GWA_API_FETCH', url, authorization: authorization || undefined },
      res => {
        if (chrome.runtime.lastError) {
          resolve({
            error: true,
            lastError: chrome.runtime.lastError.message
          });
          return;
        }
        resolve(res);
      }
    );
  });
}

function candidateSummarizeUrls() {
  const out = [];
  const seen = new Set();
  const add = (u) => { if (u && !seen.has(u)) { seen.add(u); out.push(u); } };
  // API JSON paths first — Performance entries are hints only; wrong/missing route returns Nuxt HTML.
  _SUMMARIZE_URL_FALLBACKS.forEach(add);
  getPerformanceGradesApiUrls().forEach(add);
  return out;
}

/** @returns { { data: any, firstFailure?: string } } data = parsed JSON with student_grades, or null */
async function fetchGradesSummarizeJson() {
  const urls = candidateSummarizeUrls();
  const bearer  = await getBearerFromPage();
  let firstFailure = null;
  for (const u of urls) {
    if (!u) continue;
    const res = await apiFetchViaBackground(u, bearer);
    if (res && res.lastError) {
      firstFailure = 'Extension: ' + res.lastError;
      continue;
    }
    if (!res || res.error) {
      firstFailure = (res && res.error) ? String(res.error) : 'No response from extension';
      continue;
    }
    const j = res.json;
    if (
      j &&
      (j.student_grades || (j.data && j.data.student_grades)) &&
      !isUnauthenticatedPayload(j)
    ) {
      return { data: j, firstFailure: null };
    }
    firstFailure = describeGradesApiFailure(res, j);
  }
  return { data: null, firstFailure };
}

/** Saves the student's course (program text only) for the planner. Grades import fine without it. */
async function importProgram() {
  const res = await apiFetchViaBackground('https://api-amis.upcebu.edu.ph/api/auth/user', await getBearerFromPage());
  const program = res && res.ok ? E.amisProgram(res.json) : null;
  if (program) chrome.storage.local.set({ gwaAmisProgram: program });
}

/** Fetches all terms from the API, updates storage and UI; includes retries and state cleanup. */
async function runAmisBulkImport() {
  if (_bulkImportRunning) {
    showMsg('Import already running, please wait…', 'success');
    return;
  }
  try {
    sessionStorage.removeItem('gwaSkipApiSummarize');
  } catch (e) { /* ignore */ }
  _bulkImportRunning = true;
  $('overlay').classList.add('gwa-busy');
  showMsg('Importing from AMIS…', 'success');

  try {
    for (let i = 0; i < 10; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, 1000));
      if (isBulkAmisBackfillDisabled()) {
        showMsg('Import cancelled (storage flag).', 'error');
        return;
      }
      const { data, firstFailure } = await fetchGradesSummarizeJson();
      if (!data) {
        if (i === 0 && firstFailure) {
          showMsg('Import: ' + firstFailure, 'error');
        }
        if (i === 9) {
          const detail = firstFailure
            ? 'Extension: ' + firstFailure
            : 'API returned no grades. Log in to AMIS, then import again.';
          showMsg('Import failed. ' + detail, 'error');
        }
        continue;
      }
      const found = parseStudentGradesJson(data);
      if (!found.length) {
        showMsg('Import failed: no term data in the response.', 'error');
        return;
      }
      if (isBulkAmisBackfillDisabled()) {
        showMsg('Import cancelled.', 'error');
        return;
      }
      void importProgram();
      storeTerms(found);
      showMsg('Grades are up to date', 'success');
      return;
    }
  } finally {
    _bulkImportRunning = false;
    $('overlay').classList.remove('gwa-busy');
  }
}

// ── Stored grades ──
function readStored(found) {
  stored = found;
  terms = E.pastTerms(found).map((t) => {
    // Terms saved by early versions have totals but no subjects.
    const old = found.termHistory[t.label];
    const sum = t.subjects.length ? E.gwa(t.subjects) : { units: old.totalUnits || 0, points: old.gwa * old.totalUnits || 0, gwa: +old.gwa || null };
    return { ...t, ...sum };
  });
  if (!terms.some((t) => t.label === selected)) selected = terms.length ? terms[terms.length - 1].label : '';
}

function editSelected(change) {
  const edits = E.editTerm(stored, selected);
  change(edits[selected].subjects);
  chrome.storage.local.set({ [EDITED_KEY]: { terms: edits } });
}

function toggleSubject(code) {
  const key = E.courseKey(code);
  if (terms.find((t) => t.label === selected).edited) {
    return editSelected((subjects) => subjects.filter((s) => E.courseKey(s.code) === key).forEach((s) => { s.omit = !s.omit; }));
  }
  const excluded = stored[EXCLUDED_KEY] || {};
  const list = (excluded[selected] || []).map(E.courseKey);
  const next = { ...excluded, [selected]: list.includes(key) ? list.filter((c) => c !== key) : [...list, key] };
  if (!next[selected].length) delete next[selected];
  chrome.storage.local.set({ [EXCLUDED_KEY]: next });
}

const without = (o, key) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== key));

/** Asks in a modal. Resolves to true only when the student presses `yes`. */
function ask(title, text, yes) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  dialog.returnValue = ''; // Escape leaves the last answer in place
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener('close', () => done(dialog.returnValue === 'yes'), { once: true }));
}

async function removeTerm(term) {
  // AMIS can bring its grades back, but not the student's own changes.
  if (term.edited && !await ask(`Remove ${E.termName(term.label)}?`, 'The changes you made to it will be lost.', 'Remove')) return;
  if (!connected()) return askToRefresh();
  chrome.storage.local.set({
    termHistory: without(stored.termHistory, term.label),
    [EXCLUDED_KEY]: without(stored[EXCLUDED_KEY], term.label),
    [EDITED_KEY]: { terms: without((stored[EDITED_KEY] || {}).terms, term.label) },
  });
}

async function clearAll() {
  if (terms.some((t) => t.edited) && !await ask('Clear all grades?', 'The changes you made to them will be lost.', 'Clear all')) return;
  if (!connected()) return askToRefresh();
  try {
    sessionStorage.setItem('gwaSkipApiSummarize', '1');
  } catch (e) { /* ignore */ }
  chrome.storage.local.remove('gwaAmisProgram');
  chrome.storage.local.set({ termHistory: {}, [EXCLUDED_KEY]: {}, [EDITED_KEY]: {} });
}

// ── Window ──
const $ = (id) => document.getElementById('gwa-' + id);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const icon = (path) => `<svg class="gwa-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const LOGO = '<svg class="gwa-logo" viewBox="2 2 20 20" aria-hidden="true"><path d="M4 16a8 8 0 0 1 16 0"/><circle cx="17.7" cy="10.4" r="2.6"/></svg>';
// Woven like UP's sablay. Drawn from the middle out, so it stays centered at any height or zoom.
const SASH = `<svg class="gwa-sash" aria-hidden="true"><defs><pattern id="gwa-weave" width="26" height="52" patternUnits="userSpaceOnUse" patternTransform="translate(-13 0)">
  <path fill="none" stroke="#e9b44c" stroke-width="1.6" d="M13 3l10 23-10 23L3 26z"/><path fill="#1c6b45" d="M13 13l5.5 13L13 39 7.5 26z"/><path fill="#fcf8ef" d="M13 20.5l2.6 5.5-2.6 5.5-2.6-5.5z"/>
  <path fill="none" stroke="#fcf8ef" stroke-width="1.3" d="M3-8l4 8-4 8M23-8l-4 8 4 8M3 44l4 8-4 8M23 44l-4 8 4 8"/><path fill="#e9b44c" d="M13-4l3 4-3 4-3-4zM13 48l3 4-3 4-3-4z"/></pattern></defs>
  <svg x="50%" y="50%" overflow="visible"><rect x="-13" y="-1000" width="26" height="2000" fill="url(#gwa-weave)"/></svg></svg>`;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

function showMsg(text, type) {
  const el = $('msg');
  if (!el) return;
  el.textContent = text;
  el.className = type;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.textContent = ''; }, type === 'error' ? 8000 : 3000);
}

/** False once the extension was reloaded or updated: this tab's window is then cut off until the page is refreshed. */
const connected = () => !!(chrome.runtime && chrome.runtime.id);
const askToRefresh = () => showMsg('The extension was updated. Refresh this page to keep using it.', 'error');
const remember = (setting) => { if (connected()) chrome.storage.local.set(setting); };

const PLOT = { width: 248, height: 62, pad: 9 };

/** GWA per term, best at the top, against the University (1.45) and College (1.75) Scholar cutoffs. */
function chartHTML() {
  const worst = Math.max(1.85, ...terms.map((t) => (t.gwa || 1) + 0.1));
  const best = Math.max(1, Math.min(1.35, ...terms.map((t) => (t.gwa || 3) - 0.1)));
  const col = PLOT.width / terms.length;
  const x = (i) => (i + 0.5) * col;
  const y = (g) => PLOT.pad + ((g - best) / (worst - best)) * (PLOT.height - 2 * PLOT.pad);
  const points = terms.map((t, i) => ({ ...t, i })).filter((t) => t.gwa);
  const line = points.map((t, n) => {
    if (!n) return `M${x(t.i)} ${y(t.gwa)}`;
    const p = points[n - 1];
    const mid = (x(p.i) + x(t.i)) / 2;
    return `C${mid} ${y(p.gwa)} ${mid} ${y(t.gwa)} ${x(t.i)} ${y(t.gwa)}`;
  }).join('');
  const year = (t) => E.parseTerm(t.label).year;
  return `<div class="gwa-chart" style="--n:${terms.length}">
    <i class="gwa-band"></i>
    <svg viewBox="0 0 282 ${PLOT.height}" aria-hidden="true">
      ${E.SCHOLARS.filter((s, i) => !i || y(s.max) - y(E.SCHOLARS[0].max) >= 12).map((s) => `<line x1="0" x2="${PLOT.width}" y1="${y(s.max)}" y2="${y(s.max)}"/><text class="${s.cls}" x="282" y="${y(s.max)}">${s.max.toFixed(2)}</text>`).join('')}
      <path d="${line}" pathLength="1"/>
      ${points.map((t) => `<rect data-term="${esc(t.label)}" x="${x(t.i) - 3.25}" y="${y(t.gwa) - 3.25}" width="6.5" height="6.5" style="--i:${t.i}"/>`).join('')}
    </svg>
    <div class="gwa-columns">${terms.map((t, i) => {
      const name = esc(E.termName(t.label));
      const starts = year(t) < 9999 && (!i || year(terms[i - 1]) !== year(t));
      return `<button type="button" data-term="${esc(t.label)}" title="${name}" aria-label="${name}, GWA ${t.gwa ? t.gwa.toFixed(4) : 'none'}"><span>${starts ? year(t) : ''}</span></button>`;
    }).join('')}</div>
  </div>`;
}

function termHTML(t) {
  const award = t.subjects.length && E.parseTerm(t.label).sem < 3 ? E.scholar(t.subjects) : {}; // no scholars in midyear
  // Sized for the longest term, so choosing another one never resizes the window.
  const rows = Math.max(...terms.map((x) => x.subjects.length));
  return `<p class="${award.title ? `gwa-award ${award.cls}` : ''}">${esc(award.title || award.blocked || `${t.units} units`)}${t.edited ? '<em>Edited</em>' : ''}</p>
    <ul style="--rows:${rows}">${t.subjects.map((s, i) => {
      const never = E.isNonAcademic(s.code);
      const about = never ? 'not part of the GWA' : s.title || '';
      return `<li class="${E.counts(s) ? '' : 'gwa-out'}"><label title="${esc(about)}">
        <input type="checkbox" id="gwa-s-${i}" data-code="${esc(s.code)}" ${E.counts(s) ? 'checked' : ''} ${never ? 'disabled' : ''}>
        <span class="gwa-subject"><b>${esc(s.code)}</b> <small>${esc(about)}</small></span>
        <span class="gwa-units">${s.units}u</span></label>
        <select id="gwa-g-${i}" class="gwa-grade" data-grade="${i}" title="Change grade" aria-label="Grade for ${esc(s.code)}">
          ${[...new Set([...E.GRADES, s.grade || ''])].map((g) => `<option value="${g}" ${g === (s.grade || '') ? 'selected' : ''}>${g ? g.toFixed(2) : '—'}</option>`).join('')}</select></li>`;
    }).join('')}</ul>`;
}

/** Shows the chosen term without redrawing the chart, so the highlight can slide to it. */
function showTerm() {
  const i = terms.findIndex((t) => t.label === selected);
  $('body').querySelectorAll('[data-term]').forEach((el) => {
    el.classList.toggle('gwa-on', el.dataset.term === selected);
    if (el.tagName === 'BUTTON') el.setAttribute('aria-pressed', String(el.dataset.term === selected));
  });
  $('body').querySelector('.gwa-chart').style.setProperty('--at', i);
  $('pick').value = selected;
  $('term-gwa').textContent = terms[i].gwa ? terms[i].gwa.toFixed(4) : '—';
  $('term').innerHTML = termHTML(terms[i]);
}

function setChart(open) {
  $('overlay').classList.toggle('gwa-nochart', !open);
  const b = $('fold');
  b.setAttribute('aria-expanded', String(open));
  b.title = open ? 'Hide chart' : 'Show chart';
}

function render() {
  const body = $('body');
  if (!body) return;
  const total = terms.reduce((s, t) => ({ units: s.units + t.units, points: s.points + t.points }), { units: 0, points: 0 });
  const gwa = total.units ? total.points / total.units : null;
  const honor = E.latinHonors(gwa || 0);
  const chart = terms.map((t) => t.label + t.gwa).join();
  $('import').hidden = $('fold').hidden = $('more').hidden = !terms.length;
  if (!terms.length) {
    body.dataset.chart = '';
    body.innerHTML = `<div class="gwa-empty"><h2>See where you stand</h2>
      <p>Bring in your grades to see your GWA, your honors and every semester in one place.</p>
      <button type="button" class="gwa-main" data-do="import">Import my grades</button></div>`;
    return;
  }
  // Changing a subject redraws everything around its controls, so put focus and scroll back after.
  const focused = document.activeElement && body.contains(document.activeElement) && document.activeElement.id;
  const scroll = body.scrollTop;
  const list = body.querySelector('#gwa-term ul');
  const listScroll = list && list.scrollTop;
  const drawn = body.dataset.chart;
  if (drawn !== chart) {
    body.dataset.chart = chart;
    body.innerHTML = `<div class="gwa-total ${drawn ? '' : 'gwa-first'}">
        <p>Overall GWA</p><strong>${gwa ? gwa.toFixed(4) : '—'}</strong>
        <div>${honor ? `<b class="${honor.cls}" title="On track for ${honor.title}">${honor.title}</b>` : ''}</div></div>
      <div class="gwa-folding"><div>${chartHTML()}</div></div>
      <div class="gwa-term-top"><span class="gwa-select"><select id="gwa-pick" aria-label="Semester">${terms.map((t) => `<option value="${esc(t.label)}">${esc(E.termName(t.label))}</option>`).join('')}</select>${icon('M7 10l5 5 5-5')}</span>
        <strong id="gwa-term-gwa"></strong></div>
      <section id="gwa-term" aria-live="polite"></section>`;
    if (!drawn && !calm.matches) body.querySelector('.gwa-chart').classList.add('gwa-draw');
  }
  showTerm();
  body.scrollTop = scroll;
  if (listScroll) body.querySelector('#gwa-term ul').scrollTop = listScroll;
  const again = focused && document.getElementById(focused);
  if (again) again.focus({ preventScroll: true });
  keepInView();
}

const act = {
  import: () => runAmisBulkImport().catch((e) => showMsg('Import error: ' + (e && e.message ? e.message : e), 'error')),
  planner: () => { void importProgram(); chrome.runtime.sendMessage({ type: 'GWA_OPEN_PLANNER' }); },
  remove: () => removeTerm(terms.find((t) => t.label === selected)),
  clear: clearAll,
  chart: () => {
    const open = $('overlay').classList.contains('gwa-nochart');
    setChart(open);
    remember({ [NO_CHART_KEY]: !open });
  },
  minimize: () => setMinimized(true),
  open: () => setMinimized(false),
};

function setMinimized(on) {
  $('overlay').classList.toggle('gwa-min', on);
  $(on ? 'launcher' : 'minimize').focus({ preventScroll: true });
  keepInView();
  remember({ [MINIMIZED_KEY]: on });
}

// The overlay sits where the small button is. The window is shifted from there only as far as it needs to fit the
// screen, so minimizing always goes back to the button's own spot.
const shift = { right: 0, bottom: 0 };
const EDGES = [['right', 'offsetWidth', 'innerWidth'], ['bottom', 'offsetHeight', 'innerHeight']];
const fit = (at, size, screen) => Math.max(16, Math.min(at, screen - size - 16));
const isMinimized = () => $('overlay').classList.contains('gwa-min');

/** Moves the button and the window together, keeping the visible one on screen. */
function place(at) {
  const min = isMinimized();
  const box = $(min ? 'launcher' : 'card');
  for (const [edge, size, screen] of EDGES) {
    const by = min ? 0 : shift[edge];
    $('overlay').style[edge] = fit(at[edge] + by, box[size], window[screen]) - by + 'px';
  }
}
function position() {
  const s = getComputedStyle($('overlay'));
  return { right: parseFloat(s.right), bottom: parseFloat(s.bottom) };
}
function keepInView() {
  const at = position();
  if (isMinimized()) return place(at);
  for (const [edge, size, screen] of EDGES) {
    shift[edge] = fit(at[edge] + shift[edge], $('card')[size], window[screen]) - at[edge];
    $('card').style.setProperty('--' + edge, shift[edge] + 'px');
  }
}

/** Lifts `el` and lets it swing from the grabbed point as it moves. Returns the function that lets go. */
function swing(el, grab) {
  if (calm.matches) return () => {};
  const overlay = $('overlay');
  const wasMin = overlay.classList.contains('gwa-min');
  const box = el.getBoundingClientRect();
  const round = el.id === 'gwa-launcher';
  const max = round ? 32 : 6; // degrees
  const tilt = { at: 0, speed: 0 };
  const lift = { at: 0, speed: 0 };
  const spring = (s, target, dt) => {
    s.speed += ((target - s.at) * 190 - s.speed * 15) * dt;
    s.at += s.speed * dt;
  };
  let held = true;
  let left = overlay.offsetLeft;
  let pace = 0; // smoothed sideways speed, px per second
  let last = performance.now();
  if (!round) el.style.transformOrigin = `${grab.x - box.left}px ${grab.y - box.top}px`;
  overlay.classList.add('gwa-held');

  const frame = (now) => {
    const dt = Math.min(Math.max(now - last, 1), 32) / 1000;
    last = now;
    pace += ((overlay.offsetLeft - left) / dt - pace) * 0.25;
    left = overlay.offsetLeft;
    spring(tilt, held ? max * Math.tanh(pace / 900) : 0, dt);
    spring(lift, held ? 1 : 0, dt);
    const still = [tilt, lift].every((s) => Math.abs(s.at) < 0.01 && Math.abs(s.speed) < 0.1);
    // A new grab, or minimizing, takes over from a window that is still settling.
    if (el._swing !== frame) return;
    if ((!held && still) || overlay.classList.contains('gwa-min') !== wasMin) {
      el.style.rotate = el.style.scale = el.style.transformOrigin = '';
      return;
    }
    el.style.rotate = tilt.at.toFixed(3) + 'deg';
    el.style.scale = (1 + lift.at * (round ? 0.12 : 0.025)).toFixed(4);
    requestAnimationFrame(frame);
  };
  el._swing = frame;
  requestAnimationFrame(frame);
  return () => { held = false; overlay.classList.remove('gwa-held'); };
}

function makeDraggable(handle) {
  let moved = false;
  // The click that ends a drag must not open the window. The next press clears `moved`, and keyboard clicks have no detail.
  handle.addEventListener('click', (c) => { if (moved && c.detail) c.stopImmediatePropagation(); }, true);
  handle.addEventListener('pointerdown', (e) => {
    moved = false;
    if (e.button || (e.target.closest('button') && e.target.closest('button') !== handle)) return;
    const from = { x: e.clientX, y: e.clientY, ...position() };
    let drop;
    const move = (m) => {
      if (!moved && Math.hypot(m.clientX - from.x, m.clientY - from.y) < 5) return;
      if (!moved) drop = swing(handle.id === 'gwa-launcher' ? handle : $('card'), from);
      moved = true;
      place({ right: from.right - m.clientX + from.x, bottom: from.bottom - m.clientY + from.y });
    };
    const end = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      if (moved) drop();
    };
    // On the window, since a quick flick leaves a small handle before the first move arrives.
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });
}

function createOverlay(minimized, noChart) {
  if ($('overlay')) return;
  const overlay = document.createElement('div');
  overlay.id = 'gwa-overlay';
  overlay.classList.toggle('gwa-min', !!minimized);
  overlay.innerHTML = `
    <div id="gwa-card" role="region" aria-label="GWA Calculator">
      ${SASH}
      <div id="gwa-header"><span>GWA Calculator</span>
        <button type="button" id="gwa-fold" class="gwa-tool" data-do="chart" aria-label="Chart" hidden>${icon('M4 4v16h16M8 14l4-4 3 3 5-6')}</button>
        <button type="button" id="gwa-import" class="gwa-tool" data-do="import" title="Update grades from AMIS" aria-label="Update grades from AMIS" hidden>${icon('M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6')}</button>
        <button type="button" id="gwa-minimize" class="gwa-tool" data-do="minimize" title="Minimize" aria-label="Minimize">${icon('M6 12h12')}</button>
      </div>
      <div id="gwa-body"></div>
      <div id="gwa-footer"><div id="gwa-msg" role="status"></div>
        <button type="button" id="gwa-planner" class="gwa-main" data-do="planner">Open planner ${icon('M5 12h14M13 6l6 6-6 6')}</button>
        <button type="button" id="gwa-more" popovertarget="gwa-menu" title="More" aria-label="More" hidden>${icon('M5 12h.01M12 12h.01M19 12h.01')}</button></div>
    </div>
    <div id="gwa-menu" popover>
      <button type="button" data-do="remove" popovertarget="gwa-menu" popovertargetaction="hide">Remove this term</button>
      <button type="button" data-do="clear" popovertarget="gwa-menu" popovertargetaction="hide">Clear all grades</button></div>
    <button type="button" id="gwa-launcher" data-do="open" title="Open GWA Calculator" aria-label="Open GWA Calculator">${LOGO}</button>
    <dialog id="gwa-confirm" closedby="any" aria-labelledby="gwa-confirm-title" aria-describedby="gwa-confirm-text"><form method="dialog">
      <h2 id="gwa-confirm-title"></h2>
      <p id="gwa-confirm-text"></p>
      <div><button value="" autofocus>Cancel</button><button id="gwa-confirm-yes" value="yes"></button></div></form></dialog>`;
  document.body.appendChild(overlay);
  setChart(!noChart);
  makeDraggable($('header'));
  makeDraggable($('launcher'));
  overlay.addEventListener('click', (e) => {
    const b = e.target.closest('[data-do], .gwa-columns button');
    if (!b) return;
    const name = b.dataset.do;
    if (name && !connected() && !['chart', 'minimize', 'open'].includes(name)) return askToRefresh();
    if (name) return act[name]();
    selected = b.dataset.term;
    showTerm();
  });
  overlay.addEventListener('change', (e) => {
    const { code, grade } = e.target.dataset;
    if ((code != null || grade) && !connected()) {
      showTerm(); // puts back the value that could not be saved
      return askToRefresh();
    }
    if (code != null) toggleSubject(code);
    if (grade) editSelected((subjects) => { subjects[grade].grade = +e.target.value || null; });
    if (e.target.id === 'gwa-pick') {
      selected = e.target.value;
      showTerm();
    }
  });
  // Opening the chart makes the window taller, which could push its top off the screen.
  overlay.addEventListener('transitionend', (e) => { if (e.target.className === 'gwa-folding') keepInView(); });
  addEventListener('resize', keepInView);
}

// ── Init ──

function init() {
  chrome.storage.local.get([...STORED, MINIMIZED_KEY, NO_CHART_KEY], (stored) => {
    readStored(stored);
    createOverlay(stored[MINIMIZED_KEY], stored[NO_CHART_KEY]);
    render();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !STORED.some((k) => changes[k])) return;
    chrome.storage.local.get(STORED, (stored) => { readStored(stored); render(); });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  setTimeout(init, 1500);
}
