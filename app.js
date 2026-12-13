import { Store, newId } from './store.js';
import {
  APP_TABS, PICK_STATUSES, SchemaError, ms, isDateKey, dayDiff, shiftDay,
  logicalDay, clockAt, minutesAt,
} from './schema.js';
import { createBridge, isBridgeUrl, BridgeError } from './bridge.js';
import { syncOnce } from './sync.js';
import { typed, longDate, weekdayOf } from './dates.js';
import { parseRanges, rangesTotal, parseDuration, fmtHM } from './time.js';
import { UndoHistory } from './undo.js';
import { parseChecks, parseTicks, formatTicks, slotState } from './checks.js';
import { parsePlanInput, layoutBlocks, nextFree, hourSpan, toMin, toHHMM, showClock, showRange, DAY_MIN } from './plan.js';
import {
  BOARD_KEY, INK_KEY, BOARD_MAX, PALETTE, SIZES, DEFAULTS, PEN_WIDTHS,
  parseBoard, serializeBoard, parseInk, serializeInk, mountBoard,
} from './board.js';
import {
  WEEKDAYS, WEEKDAY_NAMES, NTH, parseRepeat, formatRepeat, expand, monthTitle,
  describeRepeat, timeRange, cleanTime, weekday as calWeekday, skipList,
  addDays as calAddDays, mondayOf, monthDays, weekDays, weekTitle, firstWords,
  DAY_COLORS, parseDayColors, serializeDayColors,
} from './calendar.js';


const store = new Store(localStorage);
const undo = new UndoHistory();
// logDay: the day shown in the Today card ('' = today, follows the date when it changes).
const ui = { pickTab: 'current', pickKind: 'paper', openPick: null, taskTag: 'all', logSaved: '', logDay: '' };

// Look and task sort order: per device, not synced.
const PREFS_KEY = 'life-tracker.prefs';
const prefs = (() => {
  const base = { theme: 'light', accent: 'ink', sort: 'urgency', taskLayout: 'list', boardView: { x: 40, y: 40, z: 1 }, boardPen: { c: 'ink', w: 4 }, boardSide: null };
  try { return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return base; }
})();
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage full */ } };
const THEMES = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];
const ACCENTS = [['ink', 'Ink'], ['clay', 'Clay'], ['sage', 'Sage'], ['ocean', 'Ocean'], ['plum', 'Plum']];
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

// Same logic as the small script in index.html, which applies it before the first paint.
function applyLook() {
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && !!darkQuery?.matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.accent = ACCENTS.some(([v]) => v === prefs.accent) ? prefs.accent : 'ink';
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = dark ? '#16130F' : '#F3EEE3';
}
applyLook();
darkQuery?.addEventListener?.('change', () => { if (prefs.theme === 'system') applyLook(); });
const PROFILE_KEYS = ['profile_papers', 'profile_podcasts', 'profile_events', 'profile_jobs', 'profile_avoid'];
const PROFILE_LABELS = {
  profile_papers: 'Papers',
  profile_podcasts: 'Podcasts',
  profile_events: 'Events',
  profile_jobs: 'Jobs',
  profile_avoid: 'Avoid',
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pad = (n) => String(n).padStart(2, '0');
const nowIso = () => new Date().toISOString();
const today = () => logicalDay();
const fmtDur = (m) => `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const fmt = (v, d = 0) => (v == null ? '—' : v.toFixed(d));
const KINDS = [['paper', 'Papers'], ['podcast', 'Podcasts'], ['event', 'Events'], ['job', 'Jobs']];
const kindLabel = (k) => (KINDS.find((x) => x[0] === k) || [k, k])[1];
const IMP = ['MUST DO', 'High', 'Medium', 'Low'];
const IMP_RANK = { 'MUST DO': 0, High: 1, Medium: 2, Low: 3 };
const CLAUDE = 'claude'; // the importance choice "Let Claude decide"
const impRank = (t) => (t.claudeDecides ? 4 : IMP_RANK[t.importance] ?? 5);

const safeUrl = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
const parseDay = (s) => { if (!isDateKey(s)) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const daysTo = (s) => (isDateKey(s) ? dayDiff(today(), s) : null);
const parseTags = (s) => String(s || '').split(/[\s,]+/).map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean);
const weekOf = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 864e5 + 1) / 7);
};
const wholeNum = (v, min, max) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

// A short message. With { undo: true } it carries an Undo button for the last action, with
// { redo: true } a Redo button for the step just undone.
function toast(msg, { undo: withUndo = false, redo: withRedo = false } = {}) {
  const t = $('#toast');
  const act = withUndo ? 'undo' : withRedo ? 'redo' : '';
  t.innerHTML = `<span>${esc(msg)}</span>${act ? `<button type="button" data-act="${act}">${act === 'undo' ? 'Undo' : 'Redo'}</button>` : ''}`;
  t.classList.toggle('actionable', !!act);
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show', 'actionable'), act ? 5000 : 2200);
}

const keyField = (tab) => (tab === 'days' ? 'date' : tab === 'settings' ? 'key' : 'id');
const current = (tab, key) => store.rows(tab).find((r) => r[keyField(tab)] === key) || null;

// All writes go through here: remember the row as it was (for undo), stamp the change, queue it,
// and sync soon. label names the action in the undo history.
function write(tab, rec, label = 'Change') {
  const key = rec[keyField(tab)];
  const before = current(tab, key);
  undo.record(label, tab, key, before ? (({ _row, ...r }) => r)(before) : null);
  store.enqueue(tab, { ...rec, updatedAt: nowIso(), updatedBy: 'app' });
  scheduleSync();
  paintUndo();
}

// Puts rows back the way they were before the last action. A row that the action created is
// removed the way that tab allows: tasks are soft-deleted, picks dismissed, a day's values cleared.
const plain = (r) => (r ? (({ _row, ...rest }) => rest)(r) : null);
function undoLast() {
  const entry = undo.pop();
  if (!entry) return toast('Nothing to undo');
  // For Redo: each row as it is now, before the undo changes it.
  undo.pushRedo(entry.label, entry.items.map((it) => ({ tab: it.tab, key: it.key, after: plain(current(it.tab, it.key)) })));
  for (const it of entry.items.slice().reverse()) {
    const now = current(it.tab, it.key);
    let rec;
    if (it.before) rec = it.before;
    else if (!now) continue;
    else if (it.tab === 'tasks' || it.tab === 'cigs' || it.tab === 'calendar' || it.tab === 'plan') rec = { ...now, deletedAt: nowIso() };
    else if (it.tab === 'picks') rec = { ...now, status: 'dismissed' };
    else if (it.tab === 'settings') rec = { ...now, value: '' };
    else if (it.tab === 'days') rec = { date: now.date, gymType: now.gymType || '' };
    else continue;
    const { _row, ...clean } = rec;
    store.enqueue(it.tab, it.tab === 'cigs' ? clean : { ...clean, updatedAt: nowIso(), updatedBy: 'app' });
  }
  scheduleSync();
  ui.logSaved = '';
  render();
  paintUndo();
  toast(`Undone: ${entry.label}`, { redo: true });
}

// Puts back the step undone last. That step can then be undone again.
function redoLast() {
  const entry = undo.popRedo();
  if (!entry) return toast('Nothing to redo');
  const back = [];
  for (const it of entry.items) {
    back.push({ tab: it.tab, key: it.key, before: plain(current(it.tab, it.key)) });
    if (!it.after) continue;
    store.enqueue(it.tab, it.tab === 'cigs' ? it.after : { ...it.after, updatedAt: nowIso(), updatedBy: 'app' });
  }
  undo.pushRedone(entry.label, back);
  scheduleSync();
  ui.logSaved = '';
  render();
  paintUndo();
  toast(`Redone: ${entry.label}`);
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
function paintUndo() {
  const b = $('#undo');
  if (b) {
    const last = undo.last;
    b.disabled = !last;
    b.title = last ? `Undo: ${last.label} (${MAC ? '⌘Z' : 'Ctrl+Z'})` : 'Nothing to undo';
  }
  const r = $('#redo');
  if (r) {
    const next = undo.nextRedo;
    r.disabled = !next;
    r.title = next ? `Redo: ${next.label} (${MAC ? '⇧⌘Z' : 'Ctrl+Y'})` : 'Nothing to redo';
  }
}

const liveTasks = () => store.rows('tasks').filter((t) => !t.deletedAt);
const livePicks = () => store.rows('picks');
const dayMap = () => new Map(store.rows('days').map((d) => [d.date, d]));
const liveCigs = () => store.rows('cigs').filter((c) => !c.deletedAt);
// Daily checks at the top of Home (for example a supplement at noon and at night): listed in the
// settings value home_checks, ticked per day in days.checks (see checks.js).
const CHECKS_KEY = 'home_checks';
function checksBar() {
  const list = parseChecks(store.setting(CHECKS_KEY, ''));
  if (!list.length) return '';
  // The day of the Today card, like the cigarette counter.
  const key = logDay();
  const past = key < today();
  const ticks = parseTicks(dayMap().get(key)?.checks);
  const now = planNow();
  const states = list.map((c) => c.slots.map((sl) => slotState(sl, ticks, now, past)));
  return `<div class="checks${past ? ' past' : ''}" role="group" aria-label="Checks for ${esc(past ? calLongDate(key) : 'today')}" data-sig="${key}|${today()}|${states.flat().join(',')}">${list.map((c, i) => {
    const st = states[i];
    return `<div class="ck-item${st.every((x) => x === 'done') ? ' all-done' : ''}"><span class="ck-name">${esc(c.name)}</span>${past ? `<span class="ck-day">${esc(dayTitle(key))}</span>` : ''}${c.slots.map((sl, j) => {
      const at = ticks.get(sl.key);
      const what = sl.label || c.name;
      const title = st[j] === 'done' ? `${what}: done${at ? ` at ${at}` : ''}. Tap to undo.` : st[j] === 'due' ? `${what}: now` : st[j] === 'missed' ? `${what}: not ticked` : `${what}: from ${showClock(toHHMM(sl.at))}`;
      return `<button type="button" class="ck ${st[j]}${sl.label ? '' : ' solo'}" data-act="check-tick" data-k="${esc(sl.key)}" aria-pressed="${st[j] === 'done'}" title="${esc(title)}" aria-label="${esc(c.name)}${sl.label ? ` ${esc(sl.label)}` : ''}: ${st[j] === 'done' ? 'done' : st[j] === 'due' ? 'due now' : st[j] === 'missed' ? 'not ticked' : 'later'}"><span class="ck-box" aria-hidden="true"></span>${esc(sl.label)}</button>`;
    }).join('')}</div>`;
  }).join('')}</div>`;
}

// Pages that can be turned off in Settings (Home, Tasks and Settings always stay). Kept in the
// sheet (settings pages_off, e.g. "plan, board") so each person's sheet decides for all devices.
const PAGES_KEY = 'pages_off';
const OPTIONAL_PAGES = [['plan', 'Plan'], ['calendar', 'Calendar'], ['board', 'Whiteboard'], ['picks', 'Picks'], ['trends', 'Trends']];
const pagesOff = () => new Set(String(store.setting(PAGES_KEY, '')).split(',').map((x) => x.trim()).filter(Boolean));
const pageOn = (route) => !pagesOff().has(route);
// The phone's bottom bar: five pages, the first ones on this list that are on; the rest are on More.
const BAR_PRIORITY = ['home', 'tasks', 'plan', 'calendar', 'trends', 'board', 'picks'];
const barPages = () => BAR_PRIORITY.filter(pageOn).slice(0, 5);

function paintNav(route) {
  const bar = new Set(barPages());
  document.querySelectorAll('.nav a[data-route]').forEach((a) => { a.hidden = !pageOn(a.dataset.route); });
  document.querySelectorAll('.bottom a[data-route]').forEach((a) => { a.hidden = a.dataset.route !== 'settings' && !bar.has(a.dataset.route); });
  document.querySelectorAll('[data-route]').forEach((a) => {
    if (a.dataset.route === route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// The Time rows of the Today card can be turned off one by one (settings log_off, e.g. "gym").
// Values already logged stay in the sheet; a hidden row just isn't shown or changed.
const LOG_OFF_KEY = 'log_off';
const TIME_ROWS = [['work', 'work', 'Work'], ['study', 'studyMin', 'Study'], ['chores', 'choresMin', 'Chores'], ['walk', 'walkingMin', 'Walk'], ['gym', 'gymMin', 'Gym']];
const logOff = () => new Set(String(store.setting(LOG_OFF_KEY, '')).split(',').map((x) => x.trim()).filter(Boolean));
const rowOn = (field) => { const r = TIME_ROWS.find((x) => x[1] === field); return !r || !logOff().has(r[0]); };

// The cigarette counter on Home is off unless the sheet's settings tab says show_cigarettes = on.
// Off hides it only; the cigs tab and its data stay as they are.
const CIGS_KEY = 'show_cigarettes';
const cigsOnHome = () => /^(on|true|yes|1)$/i.test(store.setting(CIGS_KEY, 'off').trim());
const cigsOn = (key) => liveCigs().filter((c) => c.day === key).sort((a, b) => ms(a.at) - ms(b.at));
const lastDays = (n) => Array.from({ length: n }, (_, i) => shiftDay(today(), i - (n - 1)));

/* ---------- sleep ---------- */

// Sleep blocks, read leniently (time.js). The longest block is the main sleep.
const parseSleep = (text) => parseRanges(text).blocks;

function sleepSummary(text) {
  const blocks = parseSleep(text);
  if (!blocks.length) return null;
  const total = blocks.reduce((s, b) => s + b.dur, 0);
  const main = blocks.reduce((a, b) => (b.dur > a.dur ? b : a));
  return { total, main, naps: blocks.filter((b) => b !== main).length };
}

/* ---------- stats ---------- */

function weekStats() {
  const days = dayMap();
  const keys = lastDays(7);
  const recs = keys.map((k) => days.get(k)).filter(Boolean);
  const nums = (f) => recs.map((r) => r[f]).filter((v) => typeof v === 'number');
  const sleepMins = keys.map((k) => sleepSummary(days.get(k)?.sleep)?.total).filter((v) => typeof v === 'number');
  const cigs = keys.reduce((n, k) => n + cigsOn(k).length, 0);
  return {
    energy: mean(nums('energy')),
    walk: mean(nums('walkingMin')),
    sleepH: sleepMins.length ? (mean(sleepMins) / 60).toFixed(1) : '—',
    cigsPerDay: (cigs / 7).toFixed(1),
  };
}

/* ---------- tasks ---------- */

function urgency(t) {
  if (t.status === 'done') return 9;
  const n = daysTo(t.deadline);
  if (n !== null && n < 0) return 0; // overdue
  if (n === 0) return 1; // due today
  if (t.importance === 'MUST DO' && !t.claudeDecides) return 2;
  if (n !== null && n <= 3) return 3; // next three days
  return 4;
}

const byDeadline = (a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999');
const byCreated = (a, b) => (a.createdAt || '').localeCompare(b.createdAt || '');
const SORTS = {
  // Overdue, due today, MUST DO, next three days, then the rest.
  urgency: (a, b) => urgency(a) - urgency(b) || impRank(a) - impRank(b) || byDeadline(a, b) || byCreated(a, b),
  // MUST DO, High, Medium, Low, waiting for Claude, none; then the closest deadline.
  importance: (a, b) => impRank(a) - impRank(b) || byDeadline(a, b) || byCreated(a, b),
  // Closest deadline first, no deadline last; then importance.
  deadline: (a, b) => byDeadline(a, b) || impRank(a) - impRank(b) || byCreated(a, b),
};
const SORT_LABELS = [['urgency', 'Urgent'], ['importance', 'Importance'], ['deadline', 'Deadline']];
const sortTasks = (list, by = prefs.sort) => list.slice().sort(SORTS[by] || SORTS.urgency);

function sortControl() {
  return `<div class="sortby" role="group" aria-label="Sort tasks"><span>Sort</span>${SORT_LABELS.map(([k, l]) =>
    `<button type="button" data-act="sort" data-sort="${k}" aria-pressed="${prefs.sort === k}">${l}</button>`).join('')}</div>`;
}

// Tags used before, most used first, so they can be picked instead of typed.
function knownTags() {
  const count = new Map();
  for (const t of liveTasks()) for (const g of t.tags || []) count.set(g, (count.get(g) || 0) + 1);
  for (const e of store.rows('calendar')) if (!e.deletedAt) for (const g of e.tags || []) count.set(g, (count.get(g) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g]) => g);
}

function dueChip(s) {
  const n = daysTo(s);
  if (n === null) return '';
  const cls = n <= 0 ? 'hot' : n <= 3 ? 'warm' : '';
  const label = n < 0 ? `${-n}d overdue` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : n <= 6 ? `in ${n}d` : parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `<span class="due ${cls}">${label}</span>`;
}

const PENCIL = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.6 3.6a1.8 1.8 0 0 1 2.6 2.6L7.4 15 4 16l1-3.4z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12.2 5l2.8 2.8" stroke="currentColor" stroke-width="1.5"/></svg>';
const SPARKLE = '<svg class="spark" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l1.4 4.1L13.5 7 9.4 8.4 8 12.5 6.6 8.4 2.5 7l4.1-1.4z"/><path d="M13 11.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z"/></svg>';

function taskRow(t, opts) {
  const done = t.status === 'done';
  const must = !done && t.importance === 'MUST DO' && !t.claudeDecides;
  const overdue = !done && urgency(t) === 0;
  const hide = opts?.hideTag;
  const tags = (t.tags || []).filter((x) => x !== hide).map((x) => `<span class="tag">#${esc(x)}</span>`).join('');
  const imp = t.claudeDecides
    ? `<span class="imp pending" title="Waiting for Claude to decide">${SPARKLE}Claude decides</span>`
    : `<span class="imp">${esc(t.importance || '')}</span>`;
  return `<li class="task${done ? ' done' : ''}${must ? ' must' : ''}${overdue ? ' overdue' : ''}">
    <input type="checkbox" data-done="${esc(t.id)}"${done ? ' checked' : ''} aria-label="Done: ${esc(t.title)}">
    <div><div class="ttl" data-act="edit-task" data-id="${esc(t.id)}">${esc(t.title)}</div>
      <div class="tm">${done ? '' : dueChip(t.deadline)}${timeChip(t.timeMin)}${tags}</div></div>
    ${imp}
    <button class="ed" type="button" data-act="edit-task" data-id="${esc(t.id)}" aria-label="Edit task">${PENCIL}</button>
    <button class="x" type="button" data-del="${esc(t.id)}" aria-label="Delete task">×</button>
  </li>`;
}

const CAL_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 8.5h14M7 2.8v3.4M13 2.8v3.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

// Deadline: a button that opens a small month calendar (Monday first). Dates show day first,
// for example "Tue 24.11.2026". The hidden input holds the date the form submits (YYYY-MM-DD).
const WD_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dateLabel = (key) => (isDateKey(key) ? `${WD_SHORT[weekdayOf(key)]} ${typed(key)}` : 'No deadline');

function dateField(name = 'deadline', label = 'Deadline', value = '', { empty = 'No deadline', required = false } = {}) {
  const v = isDateKey(value) ? value : '';
  return `<div class="datef" data-datef data-empty="${esc(empty)}"${required ? ' data-required' : ''}>
    <span class="lbl">${label}</span>
    <div class="date-row">
      <button type="button" class="date-btn${v ? '' : ' empty'}" data-act="cal-toggle" aria-haspopup="dialog" aria-expanded="false">${CAL_ICON}<span class="date-val">${v ? dateLabel(v) : esc(empty)}</span></button>
      <button type="button" class="date-clear" data-act="cal-clear" aria-label="Remove the date"${v && !required ? '' : ' hidden'}>×</button>
    </div>
    <input type="hidden" name="${name}" value="${v}">
    <div class="cal-pop" role="dialog" aria-label="Choose a date" hidden></div>
  </div>`;
}

function setDate(field, key) {
  const v = isDateKey(key) ? key : '';
  if (!v && field.dataset.required !== undefined) return closeCal(field);
  field.querySelector('input[type=hidden]').value = v;
  field.querySelector('.date-val').textContent = v ? dateLabel(v) : (field.dataset.empty || 'No deadline');
  field.querySelector('.date-btn').classList.toggle('empty', !v);
  field.querySelector('.date-clear').hidden = !v || field.dataset.required !== undefined;
  const form = field.closest('#cal-form');
  if (v && form && field.querySelector('input[name=date]')) followFromDate(form, v);
  closeCal(field);
}

function calGrid(field) {
  const sel = field.querySelector('input[type=hidden]').value;
  const month = field.dataset.month;
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const lead = (weekdayOf(first) + 6) % 7; // Monday first
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const t = today();
  const cells = Array.from({ length: lead }, () => '<span></span>');
  for (let d = 1; d <= days; d += 1) {
    const key = `${month}-${pad(d)}`;
    const cls = [key === t && 'today', key === sel && 'sel', key < t && 'past'].filter(Boolean).join(' ');
    cells.push(`<button type="button" class="${cls}" data-act="cal-day" data-key="${key}" aria-label="${dateLabel(key)}"${key === sel ? ' aria-pressed="true"' : ''}>${d}</button>`);
  }
  return `<div class="cal-head">
      <button type="button" data-act="cal-prev" aria-label="Previous month">‹</button>
      <span>${MONTH_NAMES[m - 1]} ${y}</span>
      <button type="button" data-act="cal-next" aria-label="Next month">›</button>
    </div>
    <div class="cal-wd">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="cal-days">${cells.join('')}</div>
    <div class="cal-foot">
      <button type="button" data-act="cal-day" data-key="${t}">Today</button>
      <button type="button" data-act="cal-day" data-key="${shiftDay(t, 1)}">Tomorrow</button>
      ${field.dataset.required !== undefined ? '' : `<button type="button" data-act="cal-clear">${esc(field.dataset.empty || 'No deadline')}</button>`}
    </div>`;
}

function openCal(field) {
  closeAllCals();
  const sel = field.querySelector('input[type=hidden]').value;
  field.dataset.month = (sel || today()).slice(0, 7);
  const pop = field.querySelector('.cal-pop');
  pop.innerHTML = calGrid(field);
  pop.hidden = false;
  field.querySelector('.date-btn').setAttribute('aria-expanded', 'true');
  pop.scrollIntoView?.({ block: 'nearest' });
}

function moveCal(field, n) {
  const [y, m] = field.dataset.month.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  field.dataset.month = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`;
  field.querySelector('.cal-pop').innerHTML = calGrid(field);
}

function closeCal(field) {
  const pop = field.querySelector('.cal-pop');
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  pop.innerHTML = '';
  field.querySelector('.date-btn').setAttribute('aria-expanded', 'false');
}

const closeAllCals = () => document.querySelectorAll('[data-datef]').forEach(closeCal);

function importanceSelect(current = 'Medium') {
  return `<label class="impf"><span class="lbl">Importance</span><select name="importance">${IMP.map((i) =>
    `<option${i === current ? ' selected' : ''}>${i}</option>`).join('')}<option value="${CLAUDE}"${current === CLAUDE ? ' selected' : ''}>✨ Let Claude decide</option></select></label>`;
}

// Time a task takes (an estimate or a target): typed like 2h, 1:30, 45m or 1.5, kept in minutes.
const fmtTime = (min) => (!min ? '' : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`);
const CLOCK = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const timeChip = (min) => (min ? `<span class="tmin" title="Time it takes">${CLOCK}${fmtTime(min)}</span>` : '');
function timeField(min = null) {
  return `<label class="timef"><span class="lbl">Time</span><input name="time" value="${fmtTime(min)}" placeholder="e.g. 2h" autocomplete="off" spellcheck="false" aria-label="Time it takes, for example 2h or 1:30"></label>`;
}
// { ok: true, min } or { ok: false } when the box holds something that isn't a time.
function formTime(form) {
  const box = form.querySelector('input[name=time]');
  if (!box) return { ok: true, min: null };
  const r = parseDuration(box.value);
  if (r.error || r.min === 0) {
    if (r.min === 0) return { ok: true, min: null };
    box.classList.add('bad');
    box.focus();
    toast('Time: write it like 2h, 1:30 or 45m');
    return { ok: false };
  }
  return { ok: true, min: r.min };
}

// Tags: type a new one (Enter or comma adds it), or tap one you used before. All of them are
// listed under the box; typing narrows the list, which helps avoid spelling variants.
function tagField(selected = []) {
  const known = [...new Set([...knownTags(), ...selected])];
  return `<div class="tagf" data-tagf>
    <span class="lbl">Tags</span>
    <input class="tag-new" data-tag-new placeholder="${known.length ? 'type a new tag, or tap one below' : 'type a tag, e.g. study, then Enter'}" autocomplete="off" spellcheck="false" aria-label="New tag">
    <div class="tag-pick">${known.map((g) =>
      `<button type="button" class="tchip" data-act="tag-toggle" data-tag="${esc(g)}" aria-pressed="${selected.includes(g)}">#${esc(g)}</button>`).join('')}</div>
    <input type="hidden" name="tags" value="${esc(selected.join(', '))}">
  </div>`;
}

function syncTags(field) {
  const on = [...field.querySelectorAll('.tchip[aria-pressed=true]')].map((b) => b.dataset.tag);
  field.querySelector('input[name=tags]').value = on.join(', ');
}

// Adds what is typed in the new-tag box as a selected chip, or selects the matching existing one.
function commitTag(field) {
  const box = field.querySelector('[data-tag-new]');
  const list = field.querySelector('.tag-pick');
  for (const tag of parseTags(box.value)) {
    let chip = [...field.querySelectorAll('.tchip')].find((b) => b.dataset.tag === tag);
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tchip';
      chip.dataset.act = 'tag-toggle';
      chip.dataset.tag = tag;
      chip.textContent = `#${tag}`;
      list.append(chip);
    }
    chip.setAttribute('aria-pressed', 'true');
  }
  box.value = '';
  filterTags(field, '');
  syncTags(field);
}

function filterTags(field, text) {
  const q = parseTags(text)[0] || '';
  field.querySelectorAll('.tchip').forEach((b) => {
    b.hidden = !!q && !b.dataset.tag.includes(q) && b.getAttribute('aria-pressed') !== 'true';
  });
}

// open: the extra fields always show (Tasks page). On Home they show once you start a task.
function quickForm({ open = false } = {}) {
  return `<form class="quick${open ? ' open always' : ''}" data-form="quick" autocomplete="off">
    <div class="q-main">
      <input name="title" placeholder="New task…" required aria-label="New task" maxlength="300">
      <button type="submit" class="q-add">Add</button>
    </div>
    <div class="q-more">
      ${dateField()}
      ${timeField()}
      ${importanceSelect()}
      ${tagField()}
    </div>
  </form>`;
}

const formDeadline = (form) => {
  const v = form.querySelector('[data-datef] input[type=hidden]')?.value || '';
  return isDateKey(v) ? v : '';
};

function formImportance(form) {
  const v = String(new FormData(form).get('importance') || '');
  if (v === CLAUDE) return { importance: '', claudeDecides: true };
  return { importance: IMP.includes(v) ? v : 'Medium', claudeDecides: false };
}

function formTags(form) {
  const field = form.querySelector('[data-tagf]');
  if (!field) return [];
  commitTag(field);
  return parseTags(field.querySelector('input[name=tags]').value);
}

function newTaskFrom(form) {
  const f = new FormData(form);
  const title = String(f.get('title') || '').trim();
  if (!title) return null;
  const time = formTime(form);
  if (!time.ok) return null;
  return {
    id: newId(),
    title: title.slice(0, 300),
    description: String(f.get('description') || '').trim(),
    tags: formTags(form),
    ...formImportance(form),
    deadline: formDeadline(form),
    timeMin: time.min,
    status: 'open',
    sourcePick: '',
    createdAt: nowIso(),
    doneAt: '',
    deletedAt: '',
  };
}

function addTask(form) {
  const rec = newTaskFrom(form);
  if (!rec) return;
  const title = rec.title;
  write('tasks', rec, 'Added task');
  const keepOpen = form.classList.contains('always');
  render({ keepDrafts: false });
  toast(`Added “${title.slice(0, 40)}”`, { undo: true });
  const box = document.querySelector('form.quick input[name=title]');
  if (box && keepOpen) box.focus();
}

function viewTasks() {
  const all = liveTasks();
  const open = all.filter((t) => t.status !== 'done');
  const tags = [...new Set(open.flatMap((t) => t.tags || []))].sort();
  const filt = ui.taskTag;
  const list = sortTasks(open.filter((t) =>
    filt === 'all' ? true : filt === 'urgent' ? urgency(t) <= 1 : filt === '~claude' ? t.claudeDecides : (t.tags || []).includes(filt)));
  const waiting = open.filter((t) => t.claudeDecides).length;
  const done = all
    .filter((t) => t.status === 'done')
    .sort((a, b) => ms(b.doneAt || b.updatedAt) - ms(a.doneAt || a.updatedAt))
    .slice(0, 40);
  const chips = ['all', 'urgent', ...(waiting ? ['~claude'] : []), ...tags];
  const chipLabel = (f) => (f === 'all' ? 'All' : f === 'urgent' ? 'Urgent' : f === '~claude' ? `✨ For Claude (${waiting})` : `#${esc(f)}`);
  const byTag = prefs.taskLayout === 'tags';
  const layout = `<div class="seg-tabs layout-switch" role="group" aria-label="Layout">${[['list', 'List'], ['tags', 'By tag']].map(([v, l]) =>
    `<button type="button" data-act="task-layout" data-v="${v}" aria-pressed="${(byTag ? 'tags' : 'list') === v}">${l}</button>`).join('')}</div>`;
  const listHtml = byTag
    ? tagBoxes(list, filt)
    : `<section class="card" style="padding:6px 20px">
      <ul class="tasks">${list.map(taskRow).join('') || '<li class="empty">Nothing here.</li>'}</ul>
    </section>`;
  return `
  <div class="tasks-page${byTag ? ' by-tag' : ''}">
    <header class="page-head"><h1>Tasks</h1><div class="head-side"><span class="muted">${open.length} open</span>${layout}</div></header>
    <section class="card">
      ${quickForm({ open: true })}
    </section>
    <div class="list-bar">
      <div class="filters">${chips.map((f) =>
        `<button type="button" data-act="task-filter" data-tag="${esc(f)}" aria-pressed="${filt === f}">${chipLabel(f)}</button>`).join('')}</div>
      ${sortControl()}
    </div>
    ${listHtml}
    <details class="card" style="margin-top:16px">
      <summary style="cursor:pointer">Completed (${done.length})</summary>
      <ul class="tasks" style="margin-top:8px">${done.map(taskRow).join('')}</ul>
    </details>
  </div>`;
}

// "By tag" layout: one box per tag (a task with two tags shows in both), plus "No tag".
// Every box follows the page's sort and filter; its + opens a new task with that tag.
const TAG_HUES = [18, 38, 82, 142, 172, 198, 222, 256, 288, 332];
const tagHue = (tag) => {
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return TAG_HUES[h % TAG_HUES.length];
};

function tagBoxes(list, filt) {
  const groups = new Map();
  for (const t of list) {
    const own = t.tags?.length ? t.tags : [''];
    for (const g of own) {
      if (filt !== 'all' && filt !== 'urgent' && filt !== '~claude' && g !== filt) continue;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(t);
    }
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  if (!keys.length) return '<section class="card"><p class="empty" style="margin:0">Nothing here.</p></section>';
  return `<div class="tag-boxes">${keys.map((g, i) => {
    const items = groups.get(g);
    const name = g ? `#${esc(g)}` : 'No tag';
    const style = g ? ` style="--tint:hsl(${tagHue(g)} 55% 50%)"` : '';
    return `<section class="card tag-box${g ? '' : ' untagged'}" data-i="${i}"${style}>
      <div class="tb-head"><h3>${name}</h3><span class="tb-n">${items.length}</span>
        <button type="button" class="tb-add" data-act="new-in-tag" data-tag="${esc(g)}" aria-label="New task in ${name}" title="New task in ${name}">+</button></div>
      <ul class="tasks">${items.map((t) => taskRow(t, { hideTag: g })).join('')}</ul>
    </section>`;
  }).join('')}</div>`;
}

// Spreads the boxes over as many columns as fit (each at least 320px wide). In alphabetical order,
// each box goes under the column that is shortest so far, so there are no gaps and the columns
// end up close in height. Runs after every render and when the window size changes.
function layoutTagBoxes() {
  const wrap = document.querySelector('.tag-boxes');
  if (!wrap) return;
  const boxes = [...wrap.querySelectorAll('.tag-box')].sort((a, b) => a.dataset.i - b.dataset.i);
  const gap = 16;
  const n = Math.max(1, Math.floor((wrap.clientWidth + gap) / (320 + gap)));
  const cols = Array.from({ length: n }, () => Object.assign(document.createElement('div'), { className: 'tb-col' }));
  wrap.style.setProperty('--n', n);
  wrap.replaceChildren(...cols);
  const heights = new Array(n).fill(0);
  for (const box of boxes) {
    const i = heights.indexOf(Math.min(...heights));
    cols[i].append(box);
    heights[i] += box.offsetHeight + gap;
  }
}

/* ---------- home ---------- */

const DURATIONS = [['studyMin', 'Study'], ['choresMin', 'Chores'], ['walkingMin', 'Walk'], ['gymMin', 'Gym']];

// The total next to sleep or work. Parts that can't be read are still saved as typed, and get a
// small "?" that explains this on hover or tap.
function rangeTotalHtml(text, opts) {
  const { blocks, bad } = parseRanges(text, opts);
  const tot = blocks.reduce((sum, b) => sum + b.dur, 0);
  return `${blocks.length ? fmtDur(tot) : ''}${bad ? `<span class="warn" title="Part of this isn't a from-to time. It's saved as typed; Claude can tidy it later.">?</span>` : ''}`;
}

// The day the Today card shows and edits. Never later than today.
const logDay = () => (ui.logDay && ui.logDay < today() ? ui.logDay : today());

function dayTitle(key) {
  const t = today();
  if (key === t) return 'Today';
  if (key === shiftDay(t, -1)) return 'Yesterday';
  return `${WD_SHORT[weekdayOf(key)]} ${Number(key.slice(8, 10))}.${Number(key.slice(5, 7))}.${key.slice(0, 4) === t.slice(0, 4) ? '' : key.slice(0, 4)}`;
}

function logCard() {
  const key = logDay();
  const isToday = key === today();
  const r = dayMap().get(key) || {};
  const radios = (name, cur, max = 5) => Array.from({ length: max }, (_, i) => i + 1).map((n) =>
    `<label><input type="radio" name="${name}" value="${n}"${cur === n ? ' checked' : ''}><span>${n}</span></label>`).join('');
  const dur = ([name, label]) => `<div class="trow dur">
      <label for="f-${name}">${label}</label>
      <input id="f-${name}" name="${name}" inputmode="decimal" placeholder="h:mm" value="${fmtHM(r[name] ?? null)}" autocomplete="off" spellcheck="false">
      <button type="button" class="step" data-act="dur-add" data-name="${name}" data-add="15" aria-label="Add 15 minutes to ${label}">+15m</button>
      <button type="button" class="step" data-act="dur-add" data-name="${name}" data-add="60" aria-label="Add one hour to ${label}">+1h</button>
    </div>`;
  return `<form class="card log${isToday ? '' : ' past'}" id="log" autocomplete="off" data-day="${key}">
    <div class="card-head">
      <div class="day-nav">
        <button type="button" class="dn" data-act="day-prev" aria-label="Previous day">‹</button>
        <h2 title="${longDate(key)}">${dayTitle(key)}</h2>
        <button type="button" class="dn" data-act="day-next" aria-label="Next day"${isToday ? ' disabled' : ''}>›</button>
      </div>
      <span class="log-side">${isToday ? '' : '<button type="button" class="to-today" data-act="day-today">Back to today</button>'}<span class="muted small" id="log-state">${esc(ui.logSaved)}</span></span>
    </div>
    <section class="sec">
      <div class="sec-h"><h3>Sleep</h3><span class="tot" id="sleep-tot">${rangeTotalHtml(r.sleep)}</span></div>
      <input name="sleep" value="${esc(r.sleep)}" placeholder="23:30-7:15, 14-15" spellcheck="false" aria-label="Sleep, from-to">
      <div class="scale"><span>Quality</span><div class="dots">${radios('sleepQuality', r.sleepQuality)}</div></div>
    </section>
    ${TIME_ROWS.some(([, f]) => rowOn(f)) ? `<section class="sec">
      <div class="sec-h"><h3>Time</h3><span class="muted small">h:mm</span></div>
      ${rowOn('work') ? `<div class="trow work"><label for="f-work">Work</label><input id="f-work" name="work" value="${esc(r.work)}" placeholder="9-12:30, 13:30-18" spellcheck="false"><span class="tot" id="work-tot">${rangeTotalHtml(r.work, { daytime: true })}</span></div>` : ''}
      ${DURATIONS.filter(([name]) => rowOn(name)).map(dur).join('')}
    </section>` : ''}
    <section class="sec">
      <div class="sec-h"><h3>Feeling</h3></div>
      <div class="scale"><span>Energy</span><div class="dots">${radios('energy', r.energy)}</div></div>
      <div class="scale ten"><span>Mood</span><div class="dots ten">${radios('mood', r.mood, 10)}</div></div>
    </section>
    <section class="sec note">
      <div class="sec-h"><h3>Note</h3></div>
      <textarea name="note" rows="3" aria-label="Note" placeholder="Anything. Enter starts a new line.">${esc(r.note)}</textarea>
    </section>
  </form>`;
}

// Saves the whole day on every change. Sleep and work are saved exactly as typed; a duration
// that can't be read keeps its last value until it can.
const FIELD_NAMES = { sleep: 'sleep', sleepQuality: 'sleep quality', work: 'work', studyMin: 'study', choresMin: 'chores', walkingMin: 'walk', gymMin: 'gym', energy: 'energy', mood: 'mood', note: 'note' };

// field: the input that changed. Typing in one field merges into one undo step; another field
// or another day starts a new step.
function onLog(form, field = '') {
  const f = new FormData(form);
  const key = isDateKey(form.dataset.day) ? form.dataset.day : logDay();
  const prev = dayMap().get(key) || {};
  const sleep = String(f.get('sleep') || '').trim();
  // A row that is turned off isn't in the form: keep what the day already has.
  const work = form.elements.work ? String(f.get('work') || '').trim() : (prev.work || '');
  let unreadable = 0;
  const durations = Object.fromEntries(DURATIONS.map(([name]) => {
    if (!form.elements[name]) return [name, prev[name] ?? null];
    const r = parseDuration(f.get(name));
    form.querySelector(`[name=${name}]`)?.classList.toggle('bad', !!r.error);
    if (r.error) unreadable += 1;
    return [name, r.error ? (prev[name] ?? null) : r.min];
  }));
  write('days', {
    ...prev,
    date: key,
    sleep,
    sleepQuality: wholeNum(f.get('sleepQuality'), 1, 5),
    work,
    ...durations,
    gymType: prev.gymType || '',
    energy: wholeNum(f.get('energy'), 1, 5),
    mood: wholeNum(f.get('mood'), 1, 10),
    note: String(f.get('note') || '').replace(/\s+$/, ''),
  }, `${key === today() ? 'Edited Today' : `Edited ${dayTitle(key)}`}${FIELD_NAMES[field] ? ` (${FIELD_NAMES[field]})` : ''}`);
  ui.logSaved = unreadable ? 'times: use h:mm, e.g. 2:45' : `saved ${clockAt(new Date())}`;
  const st = document.getElementById('log-state');
  if (st) st.textContent = ui.logSaved;
  const s = document.getElementById('sleep-tot');
  if (s) s.innerHTML = rangeTotalHtml(sleep);
  const w = document.getElementById('work-tot');
  if (w) w.innerHTML = rangeTotalHtml(work, { daytime: true });
}

// Reserved space on Home: a sentence or a small picture, to be decided.
// The Home card shows a sentence and/or a small picture from the sheet's settings tab
// (home_sentence, home_image), so each person's own sheet decides what it says. The picture is
// a small data:image/…;base64 value kept in the cell itself (private, it travels with the sheet),
// or an https:// link. Anything else is ignored.
const HOME_IMG = /^(data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+=*|https:\/\/[^\s"'<>]+)$/i;
const homeImage = () => {
  const v = store.setting('home_image').replace(/\s+/g, '');
  return HOME_IMG.test(v) ? v : '';
};

function spotCard() {
  const text = store.setting('home_sentence').trim();
  const img = homeImage();
  if (!text && !img) {
    return `<section class="card spot" id="spot" aria-label="Home card">
    <p>A sentence or a small picture goes here.</p>
    <span class="muted small">set home_sentence and home_image in the sheet's settings tab</span>
  </section>`;
  }
  const kind = img && text ? '' : img ? ' img-only' : ' text-only';
  return `<section class="card home-note${kind}" id="spot">
    ${img ? `<button type="button" class="home-pic" data-act="photo-open" aria-label="Open the picture"><img src="${esc(img)}" alt="" decoding="async"></button>` : ''}
    ${text ? `<p>${esc(text)}</p>` : ''}
  </section>`;
}

// The Home card's picture, large, in a pop-up. Closes with ×, Esc, or a tap outside the picture.
function openPhoto() {
  const img = homeImage();
  if (!img) return;
  let dlg = $('#photo');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'photo';
    dlg.className = 'photo-dialog';
    dlg.setAttribute('aria-label', 'Picture');
    document.body.append(dlg);
  }
  const text = store.setting('home_sentence').trim();
  dlg.innerHTML = `<button type="button" class="photo-x" data-act="photo-close" aria-label="Close">×</button>
    <img src="${esc(img)}" alt="">
    ${text ? `<p>${esc(text)}</p>` : ''}`;
  if (!dlg.open) dlg.showModal();
}
function closePhoto() {
  const dlg = $('#photo');
  if (dlg?.open) dlg.close();
}

// The counter follows the day chosen in the Today card. A cigarette added later for a past day
// keeps the moment it was entered in `at`, so it has no real clock time: it is counted for that
// day but shown as "added later" and left out of the first-of-day time.
const addedLater = (c) => logicalDay(new Date(c.at)) > c.day;

function cigInner() {
  const key = logDay();
  const isToday = key === today();
  const list = cigsOn(key);
  const timed = list.filter((c) => !addedLater(c));
  const later = list.length - timed.length;
  const sl = sleepSummary(dayMap().get(key)?.sleep);
  const first = timed[0];
  let wake = '';
  if (first && sl) wake = ` · ${fmtDur((minutesAt(first.at) - sl.main.end + 1440) % 1440)} after waking`;
  const chips = timed.slice(-6).map((c) => `<span>${clockAt(c.at)}</span>`);
  if (later) chips.push(`<span>${later} added later</span>`);
  const times = chips.join('') || `<span>${isToday ? 'none yet' : 'none'}</span>`;
  const day = isToday ? '' : ` · <span class="cig-day">${esc(dayTitle(key))}</span>`;
  return `<div class="card-head cig-head"><h2>Cigarettes${day}</h2><span class="big-n">${list.length}</span>
      <button class="tap" type="button" data-act="cig-add" aria-label="Log one cigarette${isToday ? '' : ` for ${esc(dayTitle(key))}`}">+1</button></div>
    <div class="cig-row">
      <div class="times">${times}</div>
      <button class="ghost cig-undo" type="button" data-act="cig-undo"${list.length ? '' : ' disabled'}>undo</button>
    </div>
    <p class="muted small cig-stat">${first ? `first at ${clockAt(first.at)}${wake}` : 'first at —'} · week ${weekStats().cigsPerDay}/day</p>`;
}

const cigCard = () => `<section class="card cig${logDay() === today() ? '' : ' past'}" id="cigs">${cigInner()}</section>`;
function paintCigs() {
  const el = document.getElementById('cigs');
  if (el) el.outerHTML = cigCard();
}

function weekInner() {
  const w = weekStats();
  return `<div class="card-head"><h2>This week</h2><span class="muted small">7-day average</span></div>
    <dl class="week-kpi">
      <div><dt>energy</dt><dd>${fmt(w.energy, 1)}</dd></div>
      <div><dt>walk, min</dt><dd>${fmt(w.walk)}</dd></div>
      <div><dt>sleep</dt><dd>${w.sleepH}</dd></div>
      <div><dt>cig/day</dt><dd>${w.cigsPerDay}</dd></div>
    </dl>`;
}

// Picks: "Current" is not dismissed or done, and its event date or job deadline has not passed.
const isSaved = (p) => p.status === 'useful' || p.status === 'tasked';
const isCurrent = (p) => ['new', 'useful', 'tasked'].includes(p.status)
  && (!p.date || p.date >= today())
  && (!p.deadline || p.deadline >= today());
const byRank = (a, b) => (a.rank ?? 99) - (b.rank ?? 99);

const KIND_ONE = { paper: 'Paper', podcast: 'Podcast', event: 'Event', job: 'Job' };

function miniPick(p) {
  const url = safeUrl(p.url);
  const meta = [p.source, p.date && `on ${p.date}`, p.deadline && `apply by ${p.deadline}`].filter(Boolean).map(esc).join(' · ');
  const title = url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(p.title)}</a>` : esc(p.title);
  return `<li class="mp">
    <span class="kbadge k-${esc(p.kind)}">${esc(KIND_ONE[p.kind] || p.kind)}</span>
    <div class="mp-body"><div class="mp-title">${title}</div>${meta ? `<div class="mp-meta">${meta}</div>` : ''}</div>
  </li>`;
}

function viewHome() {
  const open = liveTasks().filter((t) => t.status !== 'done');
  const sorted = sortTasks(open);
  const part = minutesAt(new Date()) < 720 ? 'morning' : minutesAt(new Date()) < 1080 ? 'afternoon' : 'evening';
  const picks = livePicks().filter(isCurrent).sort(byRank).slice(0, 4);
  return `
  <header class="hero">
    <p class="eyebrow">${parseDay(today()).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
    <h1>Good ${part}<em>.</em></h1>
    ${checksBar()}
  </header>
  <div class="home">
    <div class="side${cigsOnHome() ? ' with-cigs' : ''}">
      ${logCard()}
      ${cigsOnHome() ? cigCard() : ''}
      ${spotCard()}
      ${pageOn('picks') ? `<section class="card picks-card">
        <div class="card-head"><h2>Picks</h2><a class="link" href="#picks">open →</a></div>
        <ol class="mini-picks">${picks.map(miniPick).join('') || '<li class="muted">No current picks.</li>'}</ol>
      </section>` : ''}
    </div>
    <section class="card focus">
      <div class="card-head"><h2>Tasks</h2>${sortControl()}<a class="link" href="#tasks">all →</a></div>
      <ul class="tasks">${sorted.slice(0, 12).map(taskRow).join('') || '<li class="empty">Nothing open.</li>'}</ul>
      ${sorted.length > 12 ? `<a class="more" href="#tasks">+${sorted.length - 12} more</a>` : ''}
      ${quickForm()}
    </section>
  </div>`;
}

// Overdue, due today and open, in the top bar on every page.
function paintCounts() {
  const el = $('#counts');
  if (!el) return;
  const open = liveTasks().filter((t) => t.status !== 'done');
  const overdue = open.filter((t) => urgency(t) === 0).length;
  const dueToday = open.filter((t) => urgency(t) === 1).length;
  el.innerHTML = `<span class="${overdue ? 'hot' : ''}"><b>${overdue}</b> overdue</span><span><b>${dueToday}</b> due today</span><span><b>${open.length}</b> open</span>`;
}

/* ---------- edit a task ---------- */

// A pop-up with every field of one task. It lives outside the page view, so a sync that
// redraws the page does not close it.
function openEdit(id) {
  const t = liveTasks().find((x) => x.id === id);
  const dlg = $('#edit');
  if (!t || !dlg) return;
  const imp = t.claudeDecides ? CLAUDE : (IMP.includes(t.importance) ? t.importance : 'Medium');
  dlg.innerHTML = `<form id="edit-form" class="quick open always edit-form" data-id="${esc(t.id)}" autocomplete="off">
    <div class="edit-head"><h2 id="edit-title">Edit task</h2><button type="button" class="x" data-act="edit-close" aria-label="Close">×</button></div>
    <label class="ef"><span class="lbl">Title</span><input name="title" required maxlength="300" value="${esc(t.title)}"></label>
    <label class="ef"><span class="lbl">Description</span><textarea name="description" rows="3" placeholder="Optional">${esc(t.description)}</textarea></label>
    <div class="q-more">${dateField('deadline', 'Deadline', t.deadline)}${timeField(t.timeMin)}${importanceSelect(imp)}${tagField(t.tags || [])}</div>
    <label class="ef done-check"><input type="checkbox" name="done"${t.status === 'done' ? ' checked' : ''}> Done</label>
    <div class="edit-foot">
      <button type="button" class="ghost danger" data-act="edit-delete">Delete</button>
      <span class="grow"></span>
      <button type="button" class="ghost" data-act="edit-close">Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>`;
  if (!dlg.open) dlg.showModal();
  if (window.matchMedia?.('(min-width: 901px)').matches) dlg.querySelector('input[name=title]').focus();
}

// From the calendar (cal: true) the pop-up starts with a Task / Recurring event switch and the
// deadline set to the day it was opened from.
function openNewTask(tag = '', { cal = false, deadline = '', title = '', tags = null } = {}) {
  const dlg = $('#edit');
  if (!dlg) return;
  const where = tag ? ` in #${esc(tag)}` : '';
  dlg.innerHTML = `<form id="edit-form" class="quick open always edit-form" data-new="1"${cal ? ' data-cal="1"' : ''} autocomplete="off">
    <div class="edit-head"><h2 id="edit-title">New task${where}</h2><button type="button" class="x" data-act="edit-close" aria-label="Close">×</button></div>
    ${cal ? calTypeSwitch('task') : ''}
    <label class="ef"><span class="lbl">Title</span><input name="title" required maxlength="300" value="${esc(title)}" placeholder="${cal ? 'e.g. Optics exam, Interview at Charité, Submit the report' : 'New task…'}"></label>
    <label class="ef"><span class="lbl">Description</span><textarea name="description" rows="2" placeholder="Optional"></textarea></label>
    <div class="q-more">${dateField('deadline', 'Deadline', deadline)}${timeField()}${importanceSelect()}${tagField(tags || (tag ? [tag] : []))}</div>
    <div class="edit-foot">
      <span class="grow"></span>
      <button type="button" class="ghost" data-act="edit-close">Cancel</button>
      <button type="submit" class="primary">Add</button>
    </div>
  </form>`;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('input[name=title]').focus();
}

function addFromDialog(form) {
  const rec = newTaskFrom(form);
  if (!rec) return;
  write('tasks', rec, 'Added task');
  if (form.dataset.cal && rec.deadline) { ui.calDay = rec.deadline; ui.calMonth = rec.deadline.slice(0, 7); ui.calWeek = mondayOf(rec.deadline); }
  if (form.dataset.cal) { prefs.calType = 'task'; savePrefs(); }
  closeEdit();
  render();
  toast(`Added “${rec.title.slice(0, 40)}”`, { undo: true });
}

function closeEdit() {
  const dlg = $('#edit');
  if (dlg?.open) dlg.close();
}

function saveEdit(form) {
  const t = store.rows('tasks').find((x) => x.id === form.dataset.id);
  if (!t) return closeEdit();
  const f = new FormData(form);
  const title = String(f.get('title') || '').trim();
  if (!title) return;
  const time = formTime(form);
  if (!time.ok) return;
  const done = f.get('done') === 'on';
  write('tasks', {
    ...t,
    timeMin: time.min,
    title: title.slice(0, 300),
    description: String(f.get('description') || '').trim(),
    deadline: formDeadline(form),
    ...formImportance(form),
    tags: formTags(form),
    status: done ? 'done' : 'open',
    doneAt: done ? (t.doneAt || nowIso()) : '',
  }, 'Edited task');
  undo.seal(); // each save from the pop-up is its own undo step
  closeEdit();
  render();
  toast('Task saved', { undo: true });
}

function deleteFromEdit() {
  const id = $('#edit-form')?.dataset.id;
  const t = store.rows('tasks').find((x) => x.id === id);
  closeEdit();
  if (!t) return;
  write('tasks', { ...t, deletedAt: nowIso() }, 'Deleted task');
  render();
  toast(`Deleted “${t.title.slice(0, 40)}”`, { undo: true });
}

/* ---------- picks ---------- */

const pickTaskForm = (p) => `<form class="inline quick open always" data-pick="${esc(p.id)}" autocomplete="off">
    <div class="q-more">${dateField()}${importanceSelect()}</div>
    <button class="primary" type="submit">Create task</button>
  </form>`;

function pickRow(p) {
  const saved = isSaved(p);
  const url = safeUrl(p.url);
  const meta = [p.source, p.meta, p.date && `on ${p.date}`, p.deadline && `deadline ${p.deadline}`].filter(Boolean).map(esc).join(' · ');
  return `<li class="pick">
    <div>
      <span class="kind">${esc(kindLabel(p.kind))}</span>
      <div class="ttl">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(p.title)}</a>` : esc(p.title)}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      ${p.why ? `<p class="why">${esc(p.why)}</p>` : ''}
      ${ui.openPick === p.id ? pickTaskForm(p) : ''}
    </div>
    <div class="pa">
      ${p.status === 'tasked'
        ? '<span class="muted small">in tasks</span>'
        : `<button class="ghost" type="button" data-act="pick-save" data-id="${esc(p.id)}">${saved ? 'Unsave' : 'Save'}</button>`}
      <button class="ghost" type="button" data-act="pick-task" data-id="${esc(p.id)}">+ Task</button>
      <button class="ghost" type="button" data-act="pick-dismiss" data-id="${esc(p.id)}">Dismiss</button>
    </div>
  </li>`;
}

function taskFromPick(form, id) {
  const p = livePicks().find((x) => x.id === id);
  if (!p) return;
  const deadline = formDeadline(form);
  undo.group('Task from pick', () => {
    write('tasks', {
      id: newId(),
      title: p.title.slice(0, 300),
      description: p.why || '',
      tags: p.kind ? [p.kind] : [],
      ...formImportance(form),
      deadline,
      status: 'open',
      sourcePick: p.id,
      createdAt: nowIso(),
      doneAt: '',
      deletedAt: '',
    });
    write('picks', { ...p, status: 'tasked' });
  });
  paintUndo();
  ui.openPick = null;
  render();
  toast('Task added', { undo: true });
}

function viewPicks() {
  const pool = livePicks().filter((p) => (ui.pickTab === 'saved' ? isSaved(p) : isCurrent(p)));
  const list = pool.filter((p) => p.kind === ui.pickKind).sort(byRank);
  return `
  <div class="tasks-page">
    <header class="page-head">
      <h1>Picks</h1>
      <div class="seg-tabs">
        <button type="button" data-act="pick-tab" data-tab="current" aria-pressed="${ui.pickTab === 'current'}">Current</button>
        <button type="button" data-act="pick-tab" data-tab="saved" aria-pressed="${ui.pickTab === 'saved'}">Saved</button>
      </div>
    </header>
    <div class="kind-tabs">${KINDS.map(([k, l]) => `<button type="button" data-act="pick-kind" data-kind="${k}" aria-pressed="${ui.pickKind === k}">${l}<span>${pool.filter((p) => p.kind === k).length}</span></button>`).join('')}</div>
    <section class="card" style="margin-top:14px;padding:4px 20px">
      <ul class="picks">${list.map(pickRow).join('') || '<li class="empty">Nothing here yet.</li>'}</ul>
    </section>
  </div>`;
}

function importPicks(form) {
  let data;
  try {
    data = JSON.parse(String(new FormData(form).get('json') || ''));
  } catch {
    return toast('That is not valid JSON');
  }
  const items = Array.isArray(data) ? data : (data && (data.feed || data.picks)) || [];
  if (!Array.isArray(items) || !items.length) return toast('No picks found');
  let count = 0;
  undo.group('Imported picks', () => { for (const raw of items) {
    if (!raw || !raw.title) continue;
    // "active" was the prototype's word for new.
    let status = raw.status === 'active' || !raw.status ? 'new' : raw.status === 'saved' ? 'useful' : raw.status;
    if (!PICK_STATUSES.includes(status)) status = 'new';
    write('picks', {
      id: raw.id ? String(raw.id) : newId(),
      kind: ['paper', 'podcast', 'event', 'job'].includes(raw.kind) ? raw.kind : 'paper',
      title: String(raw.title).slice(0, 300),
      source: String(raw.source || ''),
      meta: String(raw.meta || ''),
      url: safeUrl(raw.url),
      why: String(raw.why || ''),
      rank: Number.isFinite(Number(raw.rank)) ? Number(raw.rank) : null,
      week: String(raw.week || ''),
      status,
      date: isDateKey(raw.date) ? raw.date : '',
      deadline: isDateKey(raw.deadline) ? raw.deadline : '',
      createdAt: raw.createdAt || nowIso(),
    });
    count += 1;
  } });
  paintUndo();
  toast(count ? `${count} picks imported` : 'No picks found', { undo: count > 0 });
  render();
}

/* ---------- trends ---------- */

const avgNums = (arr) => { const v = arr.filter((x) => typeof x === 'number'); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

function bars(vals, max, color) {
  const W = 260, H = 70, n = vals.length, g = 3, bw = (W - g * (n - 1)) / n;
  const top = max || Math.max(1, ...vals.filter((v) => v != null));
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">`;
  vals.forEach((v, i) => {
    const x = (i * (bw + g)).toFixed(1);
    if (v == null) { s += `<rect x="${x}" y="${H - 2}" width="${bw.toFixed(1)}" height="2" fill="var(--line)"/>`; return; }
    const h = Math.max(3, (v / top) * (H - 6));
    s += `<rect x="${x}" y="${(H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${color}" opacity="${i === n - 1 ? 1 : 0.5}"/>`;
  });
  return s + '</svg>';
}

function viewTrends() {
  const days = lastDays(14);
  const dm = dayMap();
  const rec = days.map((k) => dm.get(k) || null);
  const sleepH = days.map((k) => { const s = sleepSummary(dm.get(k)?.sleep); return s ? +(s.total / 60).toFixed(1) : null; });
  const series = [
    { n: 'Energy', u: '/5', v: rec.map((r) => r?.energy ?? null), max: 5, c: 'var(--clay)', dec: 1, lowerBetter: false },
    { n: 'Walking', u: ' min', v: rec.map((r) => r?.walkingMin ?? null), max: null, c: 'var(--sage)', dec: 0, lowerBetter: false },
    { n: 'Study', u: ' h', v: rec.map((r) => (typeof r?.studyMin === 'number' ? +(r.studyMin / 60).toFixed(1) : null)), max: null, c: 'var(--ink)', dec: 1, lowerBetter: false },
    { n: 'Sleep', u: ' h', v: sleepH, max: 10, c: 'var(--gold)', dec: 1, lowerBetter: false },
  ].filter((x) => !((x.n === 'Walking' && !rowOn('walkingMin')) || (x.n === 'Study' && !rowOn('studyMin'))));
  const cards = series.map((s) => {
    const a = avgNums(s.v.slice(7));
    const b = avgNums(s.v.slice(0, 7));
    let delta = { txt: 'no earlier week yet', cls: '' };
    if (a != null && b != null) {
      const d = a - b;
      const good = s.lowerBetter ? d < 0 : d > 0;
      delta = { txt: `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(s.dec)} vs previous week`, cls: Math.abs(d) < 1e-9 ? '' : good ? 'good' : 'bad' };
    }
    return `<article class="card metric">
      <div class="card-head"><h2>${s.n}</h2><span class="big-n">${fmt(a, s.dec)}<small class="muted small"> ${s.u.trim()}</small></span></div>
      ${bars(s.v, s.max, s.c)}
      <p class="delta ${delta.cls}">${delta.txt}</p>
    </article>`;
  }).join('');
  const pairs = rec.filter((r) => r && typeof r.energy === 'number' && typeof r.walkingMin === 'number');
  const act = pairs.filter((r) => r.walkingMin >= 20);
  const rest = pairs.filter((r) => r.walkingMin < 20);
  const insight = rowOn('walkingMin') && act.length >= 3 && rest.length >= 3
    ? `On days with 20+ min walking, average energy is <b>${mean(act.map((r) => r.energy)).toFixed(1)}</b> vs <b>${mean(rest.map((r) => r.energy)).toFixed(1)}</b> on other days (${pairs.length} logged days). A pattern, not proof.`
    : `Once you have 3 active days (20+ min walking) and 3 quieter days in the last 14, this compares your energy on each. Logged so far: ${pairs.length}.`;
  return `
  <div class="tasks-page">
    <header class="page-head"><h1>Trends</h1><span class="muted">last 14 days</span></header>
    <div class="trends">${cards}</div>
    <section class="card insight-card" style="margin-top:16px"><p class="insight" style="margin:0">${insight}</p></section>
  </div>`;
}

/* ---------- settings and sync ---------- */

const connected = () => !!(store.data.device.bridgeUrl && store.data.device.bridgeKey);
const bridge = () => createBridge({ url: store.data.device.bridgeUrl, key: store.data.device.bridgeKey });

let pulledThisSession = false; // a sync has read the sheet since the app opened
function syncLabel() {
  const d = store.data.device;
  if (!connected()) return 'Not connected · saved on this device';
  // Calendar edits wait (without counting as pending) until the sheet script can take them.
  const blocked = store.data.outbox.filter((op) => !store.hasTab(op.tab)).length;
  const waiting = store.pendingCount() - blocked;
  const tail = waiting ? ` · ${waiting} waiting` : '';
  if (syncing) return 'Syncing…';
  if (!navigator.onLine) return `Offline${tail}`;
  if (connectionLost) return `Can't reach the sheet${tail}`;
  if (d.lastError) return d.lastError;
  if (waiting) return `${waiting} waiting to sync`;
  const base = d.lastSyncAt ? `Synced ${clockAt(d.lastSyncAt)}` : 'Not synced yet';
  const which = [...new Set(store.data.outbox.filter((op) => !store.hasTab(op.tab)).map((op) => op.tab))].join(' and ');
  return blocked ? `${base} · ${which} ${which.includes(' and ') ? 'wait' : 'waits'} for the script update` : base;
}

function paintSync() {
  paintCounts();
  const label = syncLabel();
  const el = $('#sync');
  if (el) el.textContent = label;
  const detail = $('#sync-detail');
  if (detail) detail.textContent = label;
}

function viewSettings() {
  const d = store.data.device;
  const pf = (key) => `<label>${PROFILE_LABELS[key]}<textarea name="${key}" rows="2">${esc(store.setting(key))}</textarea></label>`;
  return `
  <div class="tasks-page">
    <header class="page-head"><h1>Settings</h1><span class="muted" id="sync-detail">${esc(syncLabel())}</span></header>
    ${(() => {
      const more = OPTIONAL_PAGES.filter(([v]) => pageOn(v) && !barPages().includes(v));
      return more.length ? `<nav class="more-pages card" aria-label="More pages">${more.map(([v, l]) => `<a href="#${v}">${l}</a>`).join('')}</nav>` : '';
    })()}
    <div class="settings">
      <form class="card" id="connect-form" style="display:grid;gap:14px" autocomplete="off">
        <h2>Google Sheet</h2>
        <label>Sheet script link<input name="bridgeUrl" value="${esc(d.bridgeUrl)}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false"></label>
        <label>Key<input name="bridgeKey" type="password" value="" placeholder="${d.bridgeKey ? 'Saved on this device. Leave empty to keep it' : 'From the script’s log after you run setup'}" autocomplete="off" spellcheck="false"></label>
        <p class="muted small" style="margin:0">Both stay on this device only. You set them once per device; there is no sign-in to renew. Setup steps are in the <a href="https://github.com/Reza31342/life-tracker#connect-to-the-google-sheet" target="_blank" rel="noopener">README</a>.</p>
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <button class="primary" type="submit">Save and connect</button>
          <button class="ghost" type="button" data-act="sync-now">Sync now</button>
          <button class="ghost" type="button" data-act="forget-link">Remove link from this device</button>
        </div>
      </form>
      <section class="card appearance" style="display:grid;gap:14px">
        <h2>Appearance</h2>
        <div class="pref-row"><span class="lbl">Mode</span><div class="seg-tabs">${THEMES.map(([v, l]) =>
          `<button type="button" data-act="theme" data-v="${v}" aria-pressed="${prefs.theme === v}">${l}</button>`).join('')}</div></div>
        <div class="pref-row"><span class="lbl">Color</span><div class="swatches">${ACCENTS.map(([v, l]) =>
          `<button type="button" class="sw sw-${v}" data-act="accent" data-v="${v}" aria-pressed="${prefs.accent === v}" title="${l}"><span></span>${l}</button>`).join('')}</div></div>
        <p class="muted small" style="margin:0">Saved on this device only.</p>
      </section>
      <section class="card pages-prefs" style="display:grid;gap:14px">
        <h2>Pages</h2>
        <div class="pref-row"><span class="lbl wide">Shown</span><div class="toggles">${OPTIONAL_PAGES.map(([v, l]) =>
          `<button type="button" class="tg" data-act="page-toggle" data-v="${v}" aria-pressed="${pageOn(v)}">${l}</button>`).join('')}</div></div>
        <p class="muted small" style="margin:0">Home, Tasks and Settings always stay. A page you turn off leaves the menus; what it holds stays in the sheet. Saved in the sheet, so it's the same on all your devices.</p>
      </section>
      <section class="card home-prefs" style="display:grid;gap:14px">
        <h2>Home</h2>
        <div class="pref-row"><span class="lbl wide">Today card: time</span><div class="toggles">${TIME_ROWS.map(([v, , l]) =>
          `<button type="button" class="tg" data-act="log-row" data-v="${v}" aria-pressed="${!logOff().has(v)}">${l}</button>`).join('')}</div></div>
        <div class="pref-row"><span class="lbl wide">Cigarette counter</span><div class="seg-tabs">${[['off', 'Off'], ['on', 'On']].map(([v, l]) =>
          `<button type="button" data-act="cigs-home" data-v="${v}" aria-pressed="${(cigsOnHome() ? 'on' : 'off') === v}">${l}</button>`).join('')}</div></div>
        <p class="muted small" style="margin:0">Saved in the sheet, so it's the same on all your devices. Off only hides the counter; past counts stay in the sheet.</p>
        <p class="muted small" style="margin:0">The sentence and picture on Home come from the sheet's settings tab (home_sentence, home_image). Ask Claude to change them.</p>
        <label class="pref-checks"><span class="lbl wide">Daily checks</span>
          <textarea data-setting="${CHECKS_KEY}" rows="2" placeholder="Myo-inositol: noon, night" spellcheck="false">${esc(store.setting(CHECKS_KEY, ''))}</textarea></label>
        <p class="muted small" style="margin:0">One line per thing to tick at the top of Home, such as <b>Myo-inositol: noon, night</b> or <b>Vitamin D: Morning 8:30</b>. Noon means 12:00, night 21:00; when the time comes, its box lights up until you tick it.</p>
      </section>
      <form class="card" id="profile-form" style="display:grid;gap:14px">
        <h2>What Claude looks for</h2>
        <p class="muted small" style="margin:0">Stored in the sheet's settings tab. Last weekly run: ${esc(store.setting('last_run_at', 'never'))}</p>
        ${PROFILE_KEYS.map(pf).join('')}
        <div class="row"><button class="primary" type="submit">Save</button></div>
      </form>
      <form class="card" id="import-form" style="display:grid;gap:14px">
        <h2>Import picks</h2>
        <p class="muted small" style="margin:0">Paste the weekly picks JSON. Same ids are replaced.</p>
        <label>JSON<textarea name="json" rows="4"></textarea></label>
        <div class="row"><button class="primary" type="submit">Import</button></div>
      </form>
      <section class="card" style="display:grid;gap:12px">
        <h2>Backup</h2>
        <div class="row"><button class="ghost" type="button" data-act="export">Download everything (JSON)</button></div>
      </section>
    </div>
  </div>`;
}

const LINK_HELP = 'Check the link in Settings, and that the deployment’s access is set to Anyone.';

function friendlyError(err) {
  if (err instanceof SchemaError) return err.message;
  if (err instanceof BridgeError) {
    if (err.code === 'bad_key') return "The key doesn't match the sheet script. Paste the key again in Settings.";
    if (err.code === 'not_set_up') return 'The sheet script has no key yet. Run "setup" in Apps Script.';
    if (err.code === 'not_found') return 'Sheet script link not found. Check it in Settings (it ends with /exec).';
    if (err.code === 'not_json') return `The link isn't answering like the Life Tracker script. ${LINK_HELP}`;
    if (err.code === 'offline') return `Couldn't reach the sheet script. ${LINK_HELP}`;
    if (err.code === 'busy' || err.code === 'server') return 'The sheet script was busy. Sync will try again.';
    if (err.code === 'missing_tab') return err.message;
    return `Sheet script: ${err.message}`;
  }
  return String(err?.message || err);
}

let syncing = false;
let syncQueued = false;
let syncTimer = null;
let connectionLost = false;

function scheduleSync(delay = 1500) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(), delay);
}

async function runSync() {
  const d = store.data.device;
  if (!connected()) return paintSync();
  if (syncing) {
    syncQueued = true;
    return;
  }
  if (!navigator.onLine) return paintSync();
  syncing = true;
  paintSync();
  try {
    const result = await syncOnce(store, { api: bridge() });
    pulledThisSession = true;
    d.lastSyncAt = nowIso();
    d.lastError = '';
    connectionLost = false;
    if (result.superseded) {
      toast(`${result.superseded} older edit${result.superseded > 1 ? 's were' : ' was'} replaced by newer changes`);
    }
  } catch (err) {
    // No connection is not an error to show: the edits are safe in the outbox and sync retries.
    connectionLost = err instanceof BridgeError && err.code === 'offline';
    d.lastError = connectionLost ? '' : friendlyError(err);
    console.warn('Sync failed', err);
  } finally {
    syncing = false;
    store.save();
    paintSync();
    renderSoft();
    if (syncQueued) {
      syncQueued = false;
      runSync();
    }
  }
}

async function connect() {
  const d = store.data.device;
  if (!isBridgeUrl(d.bridgeUrl)) {
    d.lastError = 'The link should look like https://script.google.com/macros/s/…/exec';
    store.save();
    paintSync();
    return;
  }
  if (!d.bridgeKey) {
    toast('Paste the key from the sheet script');
    return;
  }
  try {
    const title = await bridge().ping();
    d.lastError = '';
    connectionLost = false;
    store.save();
    toast(`Connected to "${title}"`);
  } catch (err) {
    d.lastError = friendlyError(err);
    store.save();
    paintSync();
    return;
  }
  await runSync();
  render();
}

function saveConnection(form) {
  const f = new FormData(form);
  const d = store.data.device;
  d.bridgeUrl = String(f.get('bridgeUrl') || '').trim();
  const key = String(f.get('bridgeKey') || '').trim();
  if (key) d.bridgeKey = key;
  store.save();
  connect();
}

function saveProfile(form) {
  const f = new FormData(form);
  let changed = 0;
  undo.group('Saved what Claude looks for', () => {
    for (const key of PROFILE_KEYS) {
      const value = String(f.get(key) || '').trim();
      if (value === store.setting(key)) continue;
      write('settings', { key, value });
      changed += 1;
    }
  });
  paintUndo();
  toast(changed ? 'Saved' : 'Nothing changed', { undo: changed > 0 });
}

// Removes the link and key from this device only. Data and queued changes stay here.
function forgetLink() {
  const d = store.data.device;
  d.bridgeUrl = '';
  d.bridgeKey = '';
  d.lastError = '';
  connectionLost = false;
  store.save();
  render();
  toast('Link and key removed from this device. Your data stays here.');
}

function exportBackup() {
  const data = Object.fromEntries(APP_TABS.map((t) => [t, store.rows(t).map(({ _row, ...r }) => r)]));
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `life-tracker-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- calendar ---------- */

const calEntries = () => store.rows('calendar').filter((e) => !e.deletedAt);
const dayNoteOf = (key) => calEntries().find((e) => e.kind === 'note' && e.date === key && !e.repeat);
const calLongDate = (key) => `${WD_SHORT[weekdayOf(key)]} ${+key.slice(8)} ${MONTH_NAMES[+key.slice(5, 7) - 1]}`;
const shiftMonth = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};

function calSetupCard() {
  if (store.hasTab('calendar')) return '';
  return `<section class="card cal-setup">
    <h2>One step to finish the calendar</h2>
    <p>Your sheet's script needs its new version so the sheet can hold calendar entries. Until then, what you add here stays on this device and syncs after the update. Everything else keeps syncing as usual.</p>
    <ol>
      <li>Open the <a href="https://raw.githubusercontent.com/Reza31342/life-tracker/main/apps-script/Code.gs" target="_blank" rel="noopener">new script</a>, select all of it and copy it.</li>
      <li>In your Google Sheet: <b>Extensions → Apps Script</b>. Replace all the code there with the copy and save.</li>
      <li><b>Deploy → Manage deployments</b> → the pencil → <b>Version: New version</b> → <b>Deploy</b>.</li>
    </ol>
    <p class="muted small">Your link and key stay the same. The script then adds a "calendar" tab to your sheet by itself. Press Sync now (Settings) or reopen the app.</p>
  </section>`;
}

const DAY_COLOR_KEY = 'cal_colors';
const readDayColors = () => parseDayColors(store.setting(DAY_COLOR_KEY, ''));
const tint = (c) => (c ? ` style="--dc:${PALETTE[c]}"` : '');
// The day the month view has selected: the picked day if it is in that month, else today, else the 1st.
const calSel = (month, t = today()) => (ui.calDay && ui.calDay.slice(0, 7) === month ? ui.calDay : month === t.slice(0, 7) ? t : `${month}-01`);

function dueByDay() {
  const due = new Map();
  for (const task of liveTasks()) {
    if (task.status === 'done' || !isDateKey(task.deadline)) continue;
    if (!due.has(task.deadline)) due.set(task.deadline, []);
    due.get(task.deadline).push(task);
  }
  return due;
}

// A recurring event takes the colour of its first tag (the same colours as the task boxes).
const evColor = (e) => (e.tags?.length ? `hsl(${tagHue(e.tags[0])} 55% 50%)` : 'hsl(222 42% 55%)');
const evStyle = (e) => ` style="--k:${evColor(e)}"`;
const tagText = (tags) => (tags || []).map((g) => `#${g}`).join(' ');

function calChip(e) {
  const t = timeRange(e);
  return `<span class="ce ev"${evStyle(e)} title="${esc(e.title)}">${t ? `<i>${esc(t.split('–')[0])}</i>` : ''}${esc(firstWords(e.title))}</span>`;
}
// The month grid shows the first two words of each title; the day panel and the week show all of it.
const taskChip = (x) => `<span class="ce k-task" title="${esc(x.title)}"><b class="ce-box"></b>${esc(firstWords(x.title))}</span>`;
const taskItem = (x, cls) => {
  const meta = ['Task', fmtTime(x.timeMin), x.importance && !x.claudeDecides ? x.importance : '', tagText(x.tags)].filter(Boolean).map(esc).join(' · ');
  return `<li class="${cls}"><input type="checkbox" data-done="${esc(x.id)}" aria-label="Done: ${esc(x.title)}">
    <button type="button" data-act="edit-task" data-id="${esc(x.id)}"><span class="t-title">${esc(x.title)}</span><span class="t-meta">${meta}</span></button></li>`;
};

function viewCalendar() {
  const t = today();
  const week = prefs.calView === 'week';
  const colors = readDayColors();
  const due = dueByDay();
  return `<div class="cal-page${ui.calPaint ? ' painting' : ''}${week ? ' is-week' : ''}">
    ${calSetupCard()}
    ${week ? calWeekView(t, colors, due) : calMonthView(t, colors, due)}
  </div>`;
}

function calHeader(title, sub, addKey, week) {
  const unit = week ? 'week' : 'month';
  return `<header class="cal-top">
      <h1>${esc(title)}${sub ? ` <small>${esc(sub)}</small>` : ''}</h1>
      <div class="cal-nav">
        <button type="button" data-act="cal-month" data-n="-1" aria-label="Previous ${unit}">‹</button>
        <button type="button" data-act="cal-month" data-n="0">Today</button>
        <button type="button" data-act="cal-month" data-n="1" aria-label="Next ${unit}">›</button>
      </div>
      <button type="button" class="primary" data-act="cal-add" data-key="${addKey}">+ Add</button>
    </header>
    <div class="cal-tools">
      <div class="seg-tabs cal-views" role="group" aria-label="View">${[['month', 'Month'], ['week', 'Week']].map(([v, l]) =>
        `<button type="button" data-act="cal-view" data-v="${v}" aria-pressed="${(week ? 'week' : 'month') === v}">${l}</button>`).join('')}</div>
      <div class="cal-paint" role="group" aria-label="Colour days">
        <span class="lbl">Colour days</span>
        ${DAY_COLORS.map((c) => `<button type="button" class="dsw" data-act="cal-paint" data-c="${c}" style="--c:${PALETTE[c]}" aria-pressed="${ui.calPaint === c}" title="${COLOR_NAMES[c]}" aria-label="${COLOR_NAMES[c]}"></button>`).join('')}
        <button type="button" class="dsw-clear" data-act="cal-paint" data-c="clear" aria-pressed="${ui.calPaint === 'clear'}" title="Remove colours">Clear</button>
      </div>
      ${ui.calPaint ? `<span class="cal-hint">${ui.calPaint === 'clear' ? 'Click or drag over days to remove their colour.' : 'Click or drag across days. Click a day of the same colour to remove it.'} <button type="button" data-act="cal-paint" data-c="">Done</button></span>` : ''}
    </div>`;
}

function calMonthView(t, colors, due) {
  const month = ui.calMonth || t.slice(0, 7);
  const sel = calSel(month, t);
  const days = monthDays(month);
  const byDay = expand(calEntries(), days[0], days[days.length - 1]);
  const cells = days.map((k) => {
    const list = byDay.get(k) || [];
    const note = list.find((e) => e.kind === 'note');
    const items = list.filter((e) => e.kind !== 'note');
    const tasks = due.get(k) || [];
    const chips = [...items.map(calChip), ...tasks.map(taskChip)];
    const dots = [...items.map((e) => `<i${evStyle(e)}></i>`), ...tasks.map(() => '<i class="k-task"></i>')].slice(0, 5).join('');
    const count = items.length + tasks.length;
    const cls = ['cd', k.slice(0, 7) !== month && 'out', k === t && 'today', k === sel && 'sel', k < t && 'past', note && 'has-note', colors[k] && 'dc'].filter(Boolean).join(' ');
    return `<button type="button" class="${cls}" data-act="cal-pick" data-key="${k}" data-day="${k}"${tint(colors[k])} aria-label="${esc(calLongDate(k))}${count ? `, ${count} ${count === 1 ? 'entry' : 'entries'}` : ''}${note ? ', with a note' : ''}">
      <span class="cd-n">${+k.slice(8)}</span>
      ${note ? `<span class="cd-note">${esc(note.title)}</span>` : ''}
      <span class="cd-list">${chips.slice(0, 3).join('')}${chips.length > 3 ? `<span class="cd-more">+${chips.length - 3} more</span>` : ''}</span>
      <span class="cd-dots">${dots}</span>
    </button>`;
  }).join('');
  return `<div class="cal-main">
      <section class="card cal-month">
        ${calHeader(monthTitle(month), '', sel, false)}
        <div class="cal-wdays">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
      </section>
      ${calAgenda(sel, byDay.get(sel) || [], due.get(sel) || [])}
    </div>`;
}

// The week: one tall column per day with everything written out, the day note editable in place.
function calWeekView(t, colors, due) {
  const mon = ui.calWeek || mondayOf(t);
  const days = weekDays(mon);
  const byDay = expand(calEntries(), days[0], days[6]);
  const cols = days.map((k, i) => {
    const list = byDay.get(k) || [];
    const note = list.find((e) => e.kind === 'note');
    const items = list.filter((e) => e.kind !== 'note');
    const tasks = due.get(k) || [];
    const cls = ['cw', k === t && 'today', k < t && 'past', colors[k] && 'dc'].filter(Boolean).join(' ');
    const rows = items.map((e) => `<li><button type="button" class="cwe"${evStyle(e)} data-act="cal-open" data-id="${esc(e.id)}" data-key="${k}">
        <span class="cwe-time">${esc(timeRange(e) || 'All day')}</span>
        <span class="cwe-title">${esc(e.title)}</span>${e.place ? `<span class="cwe-place">${esc(e.place)}</span>` : ''}${e.tags?.length ? `<span class="cwe-place">${esc(tagText(e.tags))}</span>` : ''}
      </button></li>`);
    const showMonth = i === 0 || k.endsWith('-01');
    return `<section class="${cls}" data-day="${k}"${tint(colors[k])} aria-label="${esc(calLongDate(k))}">
      <header class="cw-head">
        <span class="cw-wd">${WD_SHORT[weekdayOf(k)]}</span>
        <span class="cw-n">${+k.slice(8)}</span>${showMonth ? `<span class="cw-m">${MONTH_NAMES[+k.slice(5, 7) - 1].slice(0, 3)}</span>` : ''}
        <button type="button" class="cw-add" data-act="cal-add" data-key="${k}" aria-label="Add on ${esc(calLongDate(k))}">+</button>
      </header>
      <textarea class="cw-note" data-cal-note="${k}" rows="1" placeholder="Note" aria-label="Note for ${esc(calLongDate(k))}">${esc(note?.title || '')}</textarea>
      <ul class="cw-list">${[...rows, ...tasks.map((x) => taskItem(x, 'cwt'))].join('')}</ul>
    </section>`;
  }).join('');
  return `<section class="card cal-month cal-weekcard">
      ${calHeader(weekTitle(mon), `Week ${weekOf(mon)}`, days.includes(t) ? t : mon, true)}
      <div class="cal-week">${cols}</div>
    </section>`;
}

function calAgenda(key, list, tasks) {
  const items = list.filter((e) => e.kind !== 'note');
  const note = list.find((e) => e.kind === 'note');
  const rows = items.map((e) => {
    const meta = [describeRepeat(e), e.place, tagText(e.tags)].filter(Boolean).map(esc).join(' · ');
    return `<li><button type="button" class="ca-item"${evStyle(e)} data-act="cal-open" data-id="${esc(e.id)}" data-key="${key}">
      <span class="ca-time">${esc(timeRange(e) || 'All day')}</span>
      <span class="ca-main"><span class="ca-title">${esc(e.title)}</span><span class="ca-meta">${meta}</span>${e.note ? `<span class="ca-desc">${esc(e.note)}</span>` : ''}</span>
    </button></li>`;
  });
  return `<aside class="card cal-agenda" aria-label="${esc(calLongDate(key))}">
    <div class="ca-head"><h2>${key === today() ? 'Today · ' : ''}${esc(calLongDate(key))}</h2>
      <button type="button" class="ghost" data-act="cal-add" data-key="${key}">+ Add</button></div>
    <label class="ca-note"><span class="lbl">Note for this day</span>
      <textarea data-cal-note="${key}" rows="2" placeholder="Anything to remember on this day">${esc(note?.title || '')}</textarea></label>
    <ul class="ca-list">${[...rows, ...tasks.map((x) => taskItem(x, 'ca-task'))].join('') || '<li class="empty">Nothing on this day.</li>'}</ul>
  </aside>`;
}

// Colouring days: pick a colour in the toolbar, then click or drag across days (month cells or
// week columns). A stroke that starts on a day already in that colour removes the colour instead.
// The whole stroke is one change (one undo step).
let paintStroke = null;
function paintCell(cell) {
  const s = paintStroke;
  const k = cell?.dataset.day;
  if (!s || !k || s.done.has(k)) return;
  s.done.add(k);
  if (s.value) s.colors[k] = s.value; else delete s.colors[k];
  cell.classList.toggle('dc', !!s.value);
  if (s.value) cell.style.setProperty('--dc', PALETTE[s.value]); else cell.style.removeProperty('--dc');
}
function endPaint() {
  const s = paintStroke;
  paintStroke = null;
  if (!s) return;
  const json = serializeDayColors(s.colors);
  if (json === serializeDayColors(readDayColors())) return;
  if (json.length > BOARD_MAX) { toast('Too many coloured days. Clear some old ones first.'); return render(); }
  write('settings', { key: DAY_COLOR_KEY, value: json }, s.value ? 'Coloured days' : 'Removed day colours');
  undo.seal();
}
document.addEventListener('pointerdown', (e) => {
  if (!ui.calPaint || e.button > 0) return;
  const cell = e.target.closest?.('.cal-page.painting [data-day]');
  if (!cell) return;
  e.preventDefault();
  const colors = readDayColors();
  const value = ui.calPaint === 'clear' || colors[cell.dataset.day] === ui.calPaint ? '' : ui.calPaint;
  paintStroke = { value, colors, done: new Set() };
  paintCell(cell);
});
document.addEventListener('pointermove', (e) => {
  if (!paintStroke) return;
  paintCell(document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cal-page.painting [data-day]'));
});
document.addEventListener('pointerup', endPaint);
document.addEventListener('pointercancel', endPaint);

const growNote = (ta) => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
function mountCalendar() {
  document.querySelectorAll('.cw-note').forEach(growNote);
}

// One note per day: a calendar row of kind "note" on that date. Emptying it deletes the row.
function saveDayNote(key, text) {
  const value = text.replace(/\s+$/, '');
  const cur = dayNoteOf(key);
  if ((!cur && !value) || (cur && cur.title === value)) return;
  const now = nowIso();
  if (cur && !value) write('calendar', { ...cur, deletedAt: now }, 'Removed day note');
  else if (cur) write('calendar', { ...cur, title: value }, 'Edited day note');
  else {
    write('calendar', {
      id: newId(), kind: 'note', title: value, date: key, start: '', end: '', repeat: '', until: '', skip: '',
      place: '', note: '', createdAt: now, deletedAt: '',
    }, 'Added day note');
  }
}

// Shows a changed day note in its grid cell without redrawing the page (a redraw could swallow
// the click that moved the focus away from the note).
function paintDayNote(key) {
  const cell = document.querySelector(`.cd[data-key="${key}"]`);
  if (!cell) return;
  const note = dayNoteOf(key);
  cell.classList.toggle('has-note', !!note);
  let n = cell.querySelector('.cd-note');
  if (note) {
    if (!n) { n = document.createElement('span'); n.className = 'cd-note'; cell.querySelector('.cd-n').after(n); }
    n.textContent = note.title;
  } else n?.remove();
}

const REPEATS = [['daily', 'Every day'], ['weekly', 'Every week'], ['biweekly', 'Every 2 weeks'], ['monthly', 'Every month']];

const calTypeSwitch = (cur) => `<div class="seg-tabs cf-type" role="group" aria-label="What to add">${[['task', 'Task'], ['event', 'Recurring event']].map(([v, l]) =>
  `<button type="button" data-act="cal-type" data-v="${v}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div>`;

// "+ Add" on the calendar: a task due that day, or a recurring event, whichever was used last.
function openCalAdd(date) {
  if (prefs.calType === 'event') openCalEntry('', { date });
  else openNewTask('', { cal: true, deadline: date });
}

// The pop-up for adding or changing a recurring event. `day` is the day it was opened from (for "Skip").
function openCalEntry(id, { date, day, title = '', tags = null } = {}) {
  const dlg = $('#edit');
  if (!dlg) return;
  const e = id ? calEntries().find((x) => x.id === id) : null;
  const d = e?.date || date || today();
  const r = parseRepeat(e?.repeat);
  const freq = e ? r.freq : 'weekly';
  const days = r.days.length ? r.days : [calWeekday(d)];
  const dom = +d.slice(8);
  const nth = r.nth || (dom > 28 ? -1 : Math.ceil(dom / 7));
  const wday = r.wday || calWeekday(d);
  const once = e && freq === 'none'; // an entry from the first version of the calendar
  const opts = [...(once ? [['none', "Doesn't repeat"]] : []), ...REPEATS];
  dlg.innerHTML = `<form id="cal-form" class="quick open always edit-form cal-form" data-id="${esc(e?.id || '')}" data-day="${esc(day || '')}" autocomplete="off">
    <div class="edit-head"><h2 id="edit-title" tabindex="-1">${e ? 'Edit recurring event' : 'New recurring event'}</h2><button type="button" class="x" data-act="edit-close" aria-label="Close">×</button></div>
    ${e ? '' : calTypeSwitch('event')}
    <label class="ef"><span class="lbl">Name</span><input name="title" required maxlength="200" value="${esc(e?.title || title)}" placeholder="e.g. Biophysics lecture, Lab meeting"></label>
    ${tagField(e?.tags || tags || [])}
    <div class="cf-row">
      ${dateField('date', 'From', d, { required: true })}
      ${dateField('until', 'Until', e?.until || '', { empty: 'No end' })}
    </div>
    <div class="cf-row">
      <label class="ef cf-time"><span class="lbl">Start</span><input name="start" type="time" value="${esc(e?.start || '')}"></label>
      <label class="ef cf-time"><span class="lbl">End</span><input name="end" type="time" value="${esc(e?.end || '')}"></label>
      <label class="ef cf-freq"><span class="lbl">Repeat</span><select name="freq">${opts.map(([v, l]) => `<option value="${v}"${v === freq ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="cf-wd"${freq === 'weekly' || freq === 'biweekly' ? '' : ' hidden'} role="group" aria-label="On these days">${WEEKDAYS.map((w, i) => `<label><input type="checkbox" name="wd" value="${i + 1}"${days.includes(i + 1) ? ' checked' : ''}><span>${w}</span></label>`).join('')}</div>
    <div class="cf-month"${freq === 'monthly' ? '' : ' hidden'} role="radiogroup" aria-label="Which day of the month">
      <label class="cf-opt"><input type="radio" name="mmode" value="day"${r.nth ? '' : ' checked'}><span>On day</span>
        <input type="number" name="mday" min="1" max="31" value="${r.mday || dom}" aria-label="Day of the month"></label>
      <label class="cf-opt"><input type="radio" name="mmode" value="nth"${r.nth ? ' checked' : ''}><span>On the</span>
        <select name="mnth" aria-label="Which one">${NTH.map(([n, l]) => `<option value="${n}"${n === nth ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <select name="mwd" aria-label="Weekday">${WEEKDAY_NAMES.map((w, i) => `<option value="${i + 1}"${i + 1 === wday ? ' selected' : ''}>${w}</option>`).join('')}</select></label>
    </div>
    <label class="ef"><span class="lbl">Place</span><input name="place" maxlength="200" value="${esc(e?.place || '')}" placeholder="Optional, e.g. Room 1.201 or Zoom"></label>
    <div class="edit-foot">
      ${e ? `<button type="button" class="ghost danger" data-act="cal-delete">${once ? 'Delete' : 'Delete all'}</button>` : ''}
      ${e && !once && day ? `<button type="button" class="ghost" data-act="cal-skip">Skip ${esc(calLongDate(day))}</button>` : ''}
      <span class="grow"></span>
      <button type="button" class="ghost" data-act="edit-close">Cancel</button>
      <button type="submit" class="primary">${e ? 'Save' : 'Add'}</button>
    </div>
  </form>`;
  if (!dlg.open) dlg.showModal();
  // New: straight to the name. Existing: the heading, so no field or keyboard pops up by itself.
  dlg.querySelector(e ? '#edit-title' : 'input[name=title]').focus();
}

// Picking a From date moves the weekday and the day of the month with it, until you set them yourself.
function followFromDate(form, key) {
  if (!form.dataset.wdTouched) form.querySelectorAll('.cf-wd input').forEach((b) => { b.checked = +b.value === calWeekday(key); });
  if (!form.dataset.mTouched) {
    const dom = +key.slice(8);
    form.querySelector('input[name=mday]').value = dom;
    form.querySelector('select[name=mnth]').value = String(dom > 28 ? -1 : Math.ceil(dom / 7));
    form.querySelector('select[name=mwd]').value = String(calWeekday(key));
  }
}

function saveCalEntry(form) {
  const f = new FormData(form);
  const title = String(f.get('title') || '').trim();
  let date = String(f.get('date') || '');
  if (!title || !isDateKey(date)) return;
  const e = form.dataset.id ? calEntries().find((x) => x.id === form.dataset.id) : null;
  const freq = String(f.get('freq') || 'weekly');
  const wd = f.getAll('wd').map(Number).filter((n) => n >= 1 && n <= 7);
  const weekly = freq === 'weekly' || freq === 'biweekly';
  let monthly = {};
  if (freq === 'monthly') {
    const nth = +f.get('mnth');
    const wday = +f.get('mwd');
    if (f.get('mmode') === 'nth' && NTH.some(([n]) => n === nth) && wday >= 1 && wday <= 7) monthly = { nth, wday };
    else monthly = { mday: Math.min(31, Math.max(1, Math.round(+f.get('mday')) || +date.slice(8))) };
  }
  let start = cleanTime(f.get('start'));
  let end = cleanTime(f.get('end'));
  if (start && end && end < start) [start, end] = [end, start];
  let until = freq !== 'none' && isDateKey(String(f.get('until') || '')) ? String(f.get('until')) : '';
  if (until && until < date) [date, until] = [until, date];
  const rec = {
    id: e?.id || newId(),
    kind: 'event',
    title: title.slice(0, 200),
    date,
    start,
    end: start ? end : '',
    repeat: formatRepeat({ freq, days: weekly ? (wd.length ? wd : [calWeekday(date)]) : [], ...monthly }),
    until,
    skip: freq === 'none' ? '' : (e?.skip || ''),
    place: String(f.get('place') || '').trim().slice(0, 200),
    note: e?.note || '',
    tags: formTags(form),
    createdAt: e?.createdAt || nowIso(),
    deletedAt: '',
  };
  write('calendar', rec, e ? 'Edited calendar entry' : 'Added calendar entry');
  undo.seal();
  if (!e) { prefs.calType = 'event'; savePrefs(); ui.calDay = date; ui.calMonth = date.slice(0, 7); ui.calWeek = mondayOf(date); }
  closeEdit();
  render();
  toast(e ? 'Saved' : `Added “${rec.title.slice(0, 40)}”`, { undo: true });
}

/* ---------- daily plan ---------- */
// One list of items per day, seen two ways: a to-do list, or a timeline of time blocks with the
// day's to-dos beside it. Items live in the sheet's "plan" tab (see plan.js).
const HOUR_PX = 52;
const planOf = (day) => store.rows('plan').filter((p) => !p.deletedAt && p.date === day)
  .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
const taskById = (id) => (id ? store.rows('tasks').find((t) => t.id === id && !t.deletedAt) : null);
const planDone = (p) => !!p.done || taskById(p.task)?.status === 'done';
const isBlock = (p) => toMin(p.start) != null && toMin(p.end) != null;
// Minutes since midnight now; after midnight but before the day rolls over, past 24:00.
const planNow = () => { const n = minutesAt(new Date()); return n < (store.setting('day_rollover_hour', 4) * 60) ? n + DAY_MIN : n; };
const CLOCK_BTN = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function planSetupCard() {
  if (store.hasTab('plan') || !pulledThisSession) return '';
  return `<section class="card cal-setup">
    <h2>One step to finish the plan</h2>
    <p>Your sheet's script needs its newer version so the sheet can hold your plan. Until then, what you add here stays on this device and syncs after the update.</p>
    <ol>
      <li>Open the <a href="https://raw.githubusercontent.com/Reza31342/life-tracker/main/apps-script/Code.gs" target="_blank" rel="noopener">new script</a>, select all of it and copy it.</li>
      <li>In your Google Sheet: <b>Extensions → Apps Script</b>. Replace all the code there with the copy and save.</li>
      <li><b>Deploy → Manage deployments</b> → the pencil → <b>Version: New version</b> → <b>Deploy</b>.</li>
    </ol>
    <p class="muted small">Your link and key stay the same. The script then adds a "plan" tab to your sheet by itself.</p>
  </section>`;
}

function viewPlan() {
  const t = today();
  const day = ui.planDay || t;
  const items = planOf(day);
  const time = prefs.planView === 'time';
  const prev = shiftDay(day, -1);
  const left = planOf(prev).filter((p) => !planDone(p));
  const rel = day === t ? 'Today' : day === shiftDay(t, 1) ? 'Tomorrow' : day === shiftDay(t, -1) ? 'Yesterday' : '';
  const carry = left.length ? `<button type="button" class="ghost plan-carry" data-act="plan-carry">Bring over ${left.length} unfinished from ${prev === shiftDay(t, -1) ? 'yesterday' : esc(calLongDate(prev))}</button>` : '';
  return `<div class="plan-page${time ? ' is-time' : ''}">
    ${planSetupCard()}
    <header class="plan-head">
      <h1>Plan</h1>
      <div class="plan-nav">
        <button type="button" data-act="plan-day" data-n="-1" aria-label="Day before">‹</button>
        <span class="plan-date">${rel ? `<b>${rel}</b> · ` : ''}${esc(calLongDate(day))}</span>
        <button type="button" data-act="plan-day" data-n="1" aria-label="Day after">›</button>
        ${day !== t ? '<button type="button" class="plan-today" data-act="plan-day" data-n="0">Today</button>' : ''}
      </div>
      <div class="seg-tabs" role="group" aria-label="View">${[['list', 'To-do'], ['time', 'Timeline']].map(([v, l]) =>
        `<button type="button" data-act="plan-view" data-v="${v}" aria-pressed="${(time ? 'time' : 'list') === v}">${l}</button>`).join('')}</div>
    </header>
    <form id="plan-add" class="card plan-add" autocomplete="off">
      <input name="text" maxlength="200" placeholder="${time ? 'e.g. 12-13 Lecture' : 'Add a to-do… or 12-13 Lecture'}" aria-label="Add to the plan: a to-do, or a time and what to do" enterkeyhint="done" autocomplete="off">
      <button type="submit" class="primary">Add</button>
      <p class="plan-hint" aria-live="polite"></p>
    </form>
    ${time ? planTimeline(day, items, carry) : planList(day, items, carry)}
  </div>`;
}

function planRow(p, { sched = false } = {}) {
  const done = planDone(p);
  const task = taskById(p.task);
  return `<li class="pl${done ? ' done' : ''}" data-id="${esc(p.id)}">
    <span class="pl-grip" data-grip title="Drag to move" aria-hidden="true"></span>
    <input type="checkbox" data-plan-done="${esc(p.id)}"${done ? ' checked' : ''} aria-label="Done: ${esc(p.title)}">
    <button type="button" class="pl-title" data-act="plan-edit" data-id="${esc(p.id)}">${p.start ? `<span class="pl-time">${esc(showRange(p))}</span>` : ''}<span class="pl-text">${esc(p.title)}</span>${task ? `<span class="pl-task" title="One of your tasks">${task.timeMin ? `${CLOCK}${fmtTime(task.timeMin)}` : 'task'}</span>` : ''}</button>
    ${sched ? `<button type="button" class="pl-sched" data-act="plan-sched" data-id="${esc(p.id)}" title="Give it a time" aria-label="Give “${esc(p.title)}” a time">${CLOCK_BTN}</button>` : ''}
    <button type="button" class="x" data-act="plan-del" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.title)}">×</button>
  </li>`;
}

function planList(day, items, carry) {
  const open = items.filter((p) => !planDone(p));
  const done = items.filter(planDone);
  return `<div class="plan-main">
    <section class="card plan-list-card">
      ${carry}
      <ul class="plan-list" data-day="${day}">${open.map((p) => planRow(p)).join('')}</ul>
      ${open.length ? '' : `<p class="muted plan-empty">${items.length ? 'All done for this day.' : 'Nothing planned yet. Type above and press Enter.'}</p>`}
      ${done.length ? `<ul class="plan-list done-list">${done.map((p) => planRow(p)).join('')}</ul>` : ''}
    </section>
    <aside class="plan-side">${planTaskSuggest(items)}</aside>
  </div>`;
}

function planTaskSuggest(items) {
  const inPlan = new Set(items.map((p) => p.task).filter(Boolean));
  const list = sortTasks(liveTasks().filter((x) => x.status !== 'done' && !inPlan.has(x.id)), 'urgency').slice(0, 8);
  if (!list.length) return '';
  return `<section class="card plan-from">
    <h2>From your tasks</h2>
    <ul>${list.map((x) => `<li><button type="button" data-act="plan-from-task" data-id="${esc(x.id)}" title="${prefs.planView === 'time' ? 'Put it in the next free time' : 'Add to this day'}"><span class="pf-plus" aria-hidden="true">+</span><span class="pf-title">${esc(x.title)}</span><span class="pf-meta">${x.deadline ? dueChip(x.deadline) : ''}${timeChip(x.timeMin)}</span></button></li>`).join('')}</ul>
  </section>`;
}

function planTimeline(day, items, carry) {
  const blocks = items.filter(isBlock);
  const todos = items.filter((p) => !isBlock(p) && !planDone(p));
  const cal = (expand(calEntries(), day, day).get(day) || []).filter((e) => e.kind !== 'note');
  const calTimed = cal.filter((e) => toMin(e.start) != null);
  const calAllDay = cal.filter((e) => toMin(e.start) == null);
  const calEnd = (e) => (toMin(e.end) > toMin(e.start) ? toMin(e.end) : Math.min(DAY_MIN, toMin(e.start) + 60));
  const all = [
    ...blocks.map((p) => ({ id: p.id, s: toMin(p.start), e: toMin(p.end) })),
    ...calTimed.map((e) => ({ id: `cal:${e.id}`, s: toMin(e.start), e: calEnd(e) })),
  ];
  const { from, to } = hourSpan(all);
  const L = layoutBlocks(all);
  const y = (m) => ((m - from) / 60) * HOUR_PX;
  const place = (id, s, e) => { const l = L.get(id); return `top:${y(s)}px;height:${Math.max(16, y(e) - y(s))}px;--col:${l.col};--cols:${l.cols}`; };
  const hours = [];
  for (let h = from; h < to; h += 60) hours.push(`<div class="tl-hour" style="top:${y(h)}px"><span>${showClock(toHHMM(h))}</span></div>`);
  const blockHtml = blocks.map((p) => {
    const s = toMin(p.start);
    const e = toMin(p.end);
    return `<div class="tl-b${planDone(p) ? ' done' : ''}${e - s <= 30 ? ' short' : ''}" data-id="${esc(p.id)}" style="${place(p.id, s, e)}" tabindex="0" role="button" aria-label="${esc(showRange(p))}, ${esc(p.title)}">
      <span class="tl-t">${esc(p.title)}</span><span class="tl-r">${esc(showRange(p))}</span><span class="tl-resize" data-resize aria-hidden="true"></span></div>`;
  }).join('');
  const calHtml = calTimed.map((e) => `<div class="tl-cal${calEnd(e) - toMin(e.start) <= 30 ? ' short' : ''}" style="${place(`cal:${e.id}`, toMin(e.start), calEnd(e))};--k:${evColor(e)}"><span class="tl-t">${esc(e.title)}</span><span class="tl-r">${showClock(e.start)}${e.end ? `–${showClock(e.end)}` : ''}${e.place ? ` · ${esc(e.place)}` : ''}</span></div>`).join('');
  const n = planNow();
  const now = day === today() && n >= from && n <= to ? `<div class="tl-now" style="top:${y(n)}px" aria-hidden="true"></div>` : '';
  return `<div class="plan-main">
    <section class="card tl-card">
      ${calAllDay.length ? `<div class="tl-allday">${calAllDay.map((e) => `<span class="tl-ad" style="--k:${evColor(e)}">${esc(e.title)}</span>`).join('')}</div>` : ''}
      <div class="tl-scroll">
        <div class="tl" data-day="${day}" data-from="${from}" data-to="${to}" style="height:${y(to)}px">
          ${hours.join('')}
          <div class="tl-lane">${calHtml}${blockHtml}${now}</div>
        </div>
      </div>
      <p class="muted small tl-help">${matchMedia('(hover: none)').matches ? 'Tap the timeline to add something there. Hold a block, then drag to move it.' : 'Click or drag on the timeline to add. Drag a block to move it, its lower edge to change when it ends.'}</p>
    </section>
    <aside class="plan-side">
      <section class="card plan-todos">
        <h2>To-dos without a time</h2>
        ${carry}
        <ul class="plan-list" data-day="${day}">${todos.map((p) => planRow(p, { sched: true })).join('') || '<li class="muted plan-empty">None. A line without a time goes here.</li>'}</ul>
      </section>
      ${planTaskSuggest(items)}
    </aside>
  </div>`;
}

function addPlanItem(day, { title, start = '', end = '', task = '' }, label = 'Added to the plan') {
  const items = planOf(day);
  const sort = items.length ? Math.max(...items.map((p) => p.sort ?? 0)) + 1 : 1;
  const rec = { id: newId(), date: day, title: String(title).slice(0, 200), start, end, done: false, sort, task, createdAt: nowIso(), deletedAt: '' };
  write('plan', rec, label);
  return rec;
}

// Ticking a plan item that came from a task ticks the task too (one undo step).
function setPlanDone(p, done) {
  const task = taskById(p.task);
  undo.group(done ? 'Done in the plan' : 'Not done in the plan', () => {
    write('plan', { ...p, done }, done ? 'Done in the plan' : 'Not done in the plan');
    if (task && (task.status === 'done') !== done) write('tasks', { ...task, status: done ? 'done' : 'open', doneAt: done ? nowIso() : '' });
  });
}

// The first free stretch for something `len` minutes long: from now (today) or 9:00.
function planFreeSlot(day, len, exceptId = '') {
  const busy = planOf(day).filter((p) => isBlock(p) && p.id !== exceptId).map((p) => ({ s: toMin(p.start), e: toMin(p.end) }));
  for (const e of (expand(calEntries(), day, day).get(day) || [])) if (toMin(e.start) != null) busy.push({ s: toMin(e.start), e: toMin(e.end) > toMin(e.start) ? toMin(e.end) : toMin(e.start) + 60 });
  const from = day === today() ? Math.min(planNow(), DAY_MIN - len) : 9 * 60;
  const s = nextFree(busy, Math.max(0, from), len);
  return { start: toHHMM(s), end: toHHMM(Math.min(DAY_MIN, s + len)) };
}

function openPlanItem(id, preset = null) {
  const dlg = $('#edit');
  const p = store.rows('plan').find((x) => x.id === id);
  if (!dlg || !p) return;
  const task = taskById(p.task);
  const start = preset ? preset.start : p.start;
  const end = preset ? preset.end : p.end;
  const inTime = (v) => (v === '24:00' ? '00:00' : v || '');
  dlg.innerHTML = `<form id="plan-form" class="quick open always edit-form plan-form" data-id="${esc(p.id)}" autocomplete="off">
    <div class="edit-head"><h2 id="edit-title" tabindex="-1">${preset ? 'Give it a time' : 'Plan item'}</h2><button type="button" class="x" data-act="edit-close" aria-label="Close">×</button></div>
    <label class="ef"><span class="lbl">What</span><input name="title" required maxlength="200" value="${esc(p.title)}"></label>
    <div class="cf-row">
      <label class="ef cf-time"><span class="lbl">From</span><input name="start" type="time" step="300" value="${esc(inTime(start))}"></label>
      <label class="ef cf-time"><span class="lbl">To</span><input name="end" type="time" step="300" value="${esc(inTime(end))}"></label>
      <label class="pf-done"><input type="checkbox" name="done"${planDone(p) ? ' checked' : ''}><span>Done</span></label>
    </div>
    <p class="muted small">Without times it is a to-do for the day.${task ? ` It is your task “${esc(task.title)}”${task.timeMin ? ` (${fmtTime(task.timeMin)})` : ''}; ticking it here ticks the task too.` : ''}</p>
    <div class="edit-foot">
      <button type="button" class="ghost danger" data-act="plan-del" data-id="${esc(p.id)}">Remove</button>
      ${p.start && !preset ? `<button type="button" class="ghost" data-act="plan-untime" data-id="${esc(p.id)}">Remove the time</button>` : ''}
      <span class="grow"></span>
      <button type="button" class="ghost" data-act="edit-close">Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>`;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector(preset ? 'input[name=start]' : '#edit-title').focus();
}

function savePlanItem(form) {
  const p = store.rows('plan').find((x) => x.id === form.dataset.id);
  if (!p) return closeEdit();
  const f = new FormData(form);
  const title = String(f.get('title') || '').trim();
  if (!title) return;
  let start = cleanTime(f.get('start'));
  let end = cleanTime(f.get('end'));
  if (!start) end = '';
  else {
    if (end === '00:00') end = '24:00';
    if (!end || toMin(end) <= toMin(start)) end = toHHMM(Math.min(DAY_MIN, toMin(start) + 60));
  }
  const done = f.get('done') === 'on';
  undo.group('Edited plan item', () => {
    write('plan', { ...p, title: title.slice(0, 200), start, end, done }, 'Edited plan item');
    const task = taskById(p.task);
    if (task && (task.status === 'done') !== done) write('tasks', { ...task, status: done ? 'done' : 'open', doneAt: done ? nowIso() : '' });
  });
  undo.seal();
  closeEdit();
  render();
}

// Live preview under the input line: how the app reads what you typed.
function paintPlanHint(input) {
  const hint = input.form?.querySelector('.plan-hint');
  if (!hint) return;
  const v = input.value.trim();
  if (!v) { hint.textContent = ''; return; }
  const r = parsePlanInput(v);
  hint.textContent = r.start ? `${showRange(r)} · ${r.title}` : `To-do: ${r.title}`;
  hint.classList.toggle('timed', !!r.start);
}

/* Timeline and list gestures. Mouse: drag on empty time to add, drag a block to move it, its
   lower edge to resize. Touch: tap empty time to add, hold a block to move it. Lists: drag the
   grip to reorder, or (with the timeline open) onto the timeline to give a to-do a time. */
let planDrag = null;
const snap = (m, step = 15) => Math.round(m / step) * step;
function tlInfo() {
  const tl = $('.tl');
  if (!tl) return null;
  const from = +tl.dataset.from;
  const to = +tl.dataset.to;
  const r = tl.getBoundingClientRect();
  return { tl, day: tl.dataset.day, from, to, top: r.top, left: r.left, right: r.right, bottom: r.bottom, minAt: (clientY) => from + ((clientY - r.top) / HOUR_PX) * 60 };
}
const pxOf = (info, m) => ((m - info.from) / 60) * HOUR_PX;

function newBlockEditor(s, e) {
  const info = tlInfo();
  if (!info) return;
  $('.tl-new')?.remove();
  const box = document.createElement('div');
  box.className = 'tl-new';
  box.style.top = `${pxOf(info, s)}px`;
  box.style.height = `${Math.max(28, pxOf(info, e) - pxOf(info, s))}px`;
  box.innerHTML = `<span class="tl-r">${showClock(toHHMM(s))}–${showClock(toHHMM(e))}</span><input maxlength="200" placeholder="What?" aria-label="What to do from ${showClock(toHHMM(s))} to ${showClock(toHHMM(e))}" enterkeyhint="done">`;
  info.tl.querySelector('.tl-lane').append(box);
  const input = box.querySelector('input');
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const title = input.value.trim();
    box.remove();
    if (save && title) { addPlanItem(info.day, { title, start: toHHMM(s), end: toHHMM(e) }); render(); } else render();
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
  });
  // A tap's follow-up click lands on the box: keep the typing focus in the field.
  box.addEventListener('mousedown', (ev) => { if (ev.target !== input) { ev.preventDefault(); input.focus({ preventScroll: true }); } });
  input.addEventListener('blur', () => setTimeout(() => finish(true), 0));
  input.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'nearest' });
}

function startTimelineDrag(e, info) {
  const block = e.target.closest('.tl-b');
  const touch = e.pointerType === 'touch';
  if (block) {
    const p = store.rows('plan').find((x) => x.id === block.dataset.id);
    if (!p) return;
    planDrag = { kind: 'block', mode: e.target.closest('[data-resize]') && !touch ? 'resize' : 'move', el: block, p, info,
      y0: e.clientY, x0: e.clientX, s0: toMin(p.start), e0: toMin(p.end), moved: false, armed: !touch, id: e.pointerId };
    if (touch) planDrag.timer = setTimeout(() => { if (planDrag && !planDrag.moved) { planDrag.armed = true; block.classList.add('lifted'); navigator.vibrate?.(15); } }, 350);
    else e.preventDefault();
    return;
  }
  if (e.target.closest('.tl-new')) return;
  const m = info.minAt(e.clientY);
  if (m < info.from || m > info.to) return;
  if (touch) { planDrag = { kind: 'tap', info, y0: e.clientY, x0: e.clientX, m, moved: false, id: e.pointerId }; return; }
  e.preventDefault();
  const s = Math.max(info.from, Math.floor(m / 15) * 15);
  const ghost = document.createElement('div');
  ghost.className = 'tl-ghost';
  info.tl.querySelector('.tl-lane').append(ghost);
  planDrag = { kind: 'range', info, s, e: s + 15, ghost, y0: e.clientY, moved: false, id: e.pointerId };
  paintGhost();
}
function paintGhost() {
  const d = planDrag;
  const a = Math.min(d.s, d.e);
  const b = Math.max(d.s, d.e);
  d.ghost.style.top = `${pxOf(d.info, a)}px`;
  d.ghost.style.height = `${pxOf(d.info, b) - pxOf(d.info, a)}px`;
  d.ghost.textContent = `${showClock(toHHMM(a))}–${showClock(toHHMM(b))}`;
}

function startRowDrag(e, row) {
  const p = store.rows('plan').find((x) => x.id === row.dataset.id);
  if (!p) return;
  e.preventDefault();
  const list = row.parentElement;
  const r = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  ghost.classList.add('pl-ghost');
  ghost.style.width = `${r.width}px`;
  ghost.style.left = `${r.left}px`;
  ghost.style.top = `${r.top}px`;
  document.body.append(ghost);
  row.classList.add('pl-placeholder');
  planDrag = { kind: 'row', p, row, list, ghost, dy: e.clientY - r.top, moved: false, id: e.pointerId, overTl: null };
}

document.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || planDrag) return;
  const page = e.target.closest?.('.plan-page');
  if (!page) return;
  const grip = e.target.closest('[data-grip]');
  if (grip) return startRowDrag(e, grip.closest('.pl'));
  const info = e.target.closest('.tl') ? tlInfo() : null;
  if (info) startTimelineDrag(e, info);
});

document.addEventListener('pointermove', (e) => {
  const d = planDrag;
  if (!d || e.pointerId !== d.id) return;
  if (d.kind === 'tap' || (d.kind === 'block' && !d.armed)) {
    if (Math.abs(e.clientY - d.y0) > 8 || Math.abs(e.clientX - d.x0) > 8) { clearTimeout(d.timer); planDrag = null; } // a scroll
    return;
  }
  d.moved = d.moved || Math.abs(e.clientY - (d.y0 ?? e.clientY)) > 3 || d.kind === 'row';
  autoScrollTimeline(e.clientY);
  if (d.kind === 'range') {
    const info = tlInfo();
    d.e = Math.min(info.to, Math.max(info.from, snap(info.minAt(e.clientY))));
    if (d.e === d.s) d.e = d.s + 15;
    return paintGhost();
  }
  if (d.kind === 'block') {
    const info = tlInfo();
    // Pixels moved within the timeline (it may have scrolled since the drag began).
    const delta = snap((((e.clientY - d.y0) - (info.top - d.info.top)) / HOUR_PX) * 60);
    const len = d.e0 - d.s0;
    if (d.mode === 'move') { d.s = Math.min(Math.max(0, d.s0 + delta), DAY_MIN - len); d.e = d.s + len; } else { d.s = d.s0; d.e = Math.min(DAY_MIN, Math.max(d.s0 + 15, d.e0 + delta)); }
    d.el.style.top = `${pxOf(info, d.s)}px`;
    d.el.style.height = `${Math.max(16, pxOf(info, d.e) - pxOf(info, d.s))}px`;
    d.el.querySelector('.tl-r').textContent = `${showClock(toHHMM(d.s))}–${showClock(toHHMM(d.e))}`;
    d.el.classList.add('dragging');
    return;
  }
  if (d.kind === 'row') {
    d.ghost.style.top = `${e.clientY - d.dy}px`;
    const info = tlInfo();
    const overTl = info && e.clientX >= info.left && e.clientX <= info.right && e.clientY >= Math.max(info.top, $('.tl-scroll').getBoundingClientRect().top) && e.clientY <= $('.tl-scroll').getBoundingClientRect().bottom;
    d.overTl = overTl ? Math.max(info.from, Math.min(info.to - 15, snap(info.minAt(e.clientY - d.dy + 10)))) : null;
    d.ghost.classList.toggle('to-time', d.overTl != null);
    if (d.overTl != null) {
      const len = taskById(d.p.task)?.timeMin || 60;
      d.ghost.querySelector('.pl-title').dataset.at = `${showClock(toHHMM(d.overTl))}–${showClock(toHHMM(Math.min(DAY_MIN, d.overTl + len)))}`;
      return;
    }
    const rows = [...d.list.querySelectorAll('.pl:not(.pl-placeholder)')];
    const after = rows.find((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (after) d.list.insertBefore(d.row, after); else d.list.append(d.row);
  }
});

function autoScrollTimeline(clientY) {
  const sc = $('.tl-scroll');
  if (!sc || !planDrag || planDrag.kind === 'row') return;
  const r = sc.getBoundingClientRect();
  if (clientY < r.top + 28) sc.scrollTop -= 10;
  else if (clientY > r.bottom - 28) sc.scrollTop += 10;
}

function endPlanDrag(e, cancelled = false) {
  const d = planDrag;
  if (!d || (e && e.pointerId !== d.id)) return;
  planDrag = null;
  clearTimeout(d.timer);
  if (d.kind === 'tap') {
    if (cancelled) return;
    const s = Math.max(d.info.from, Math.floor(d.m / 30) * 30);
    return newBlockEditor(s, Math.min(DAY_MIN, s + 60));
  }
  if (d.kind === 'range') {
    d.ghost.remove();
    if (cancelled) return;
    let a = Math.min(d.s, d.e);
    let b = Math.max(d.s, d.e);
    if (!d.moved || b - a < 15) { a = Math.max(d.info.from, Math.floor(d.s / 30) * 30); b = Math.min(DAY_MIN, a + 60); }
    return newBlockEditor(a, b);
  }
  if (d.kind === 'block') {
    d.el.classList.remove('lifted', 'dragging');
    if (cancelled) return render();
    if (!d.moved || d.s === undefined || (d.s === d.s0 && d.e === d.e0)) {
      if (!d.moved) openPlanItem(d.p.id);
      return render();
    }
    write('plan', { ...d.p, start: toHHMM(d.s), end: toHHMM(d.e) }, d.mode === 'move' ? 'Moved in the plan' : 'Changed the end');
    undo.seal();
    return render();
  }
  if (d.kind === 'row') {
    d.ghost.remove();
    d.row.classList.remove('pl-placeholder');
    if (cancelled) return render();
    if (d.overTl != null) {
      const len = taskById(d.p.task)?.timeMin || 60;
      write('plan', { ...d.p, start: toHHMM(d.overTl), end: toHHMM(Math.min(DAY_MIN, d.overTl + len)) }, 'Gave a time');
      undo.seal();
      return render();
    }
    // New place in the list: between the rows now above and below it.
    const ids = [...d.list.querySelectorAll('.pl')].map((r) => r.dataset.id);
    const i = ids.indexOf(d.p.id);
    const all = planOf(d.p.date);
    const sortOf = (id) => all.find((x) => x.id === id)?.sort ?? 0;
    const prev = i > 0 ? sortOf(ids[i - 1]) : null;
    const next = i < ids.length - 1 ? sortOf(ids[i + 1]) : null;
    const sort = prev == null && next == null ? d.p.sort : prev == null ? next - 1 : next == null ? prev + 1 : (prev + next) / 2;
    if (sort !== d.p.sort) { write('plan', { ...d.p, sort }, 'Reordered the plan'); undo.seal(); }
    return render();
  }
}
document.addEventListener('pointerup', (e) => endPlanDrag(e));
document.addEventListener('pointercancel', (e) => endPlanDrag(e, true));
// Once a block is held on a touch screen, the finger moves the block, not the page.
document.addEventListener('touchmove', (e) => { if (planDrag && (planDrag.kind === 'row' || (planDrag.kind === 'block' && planDrag.armed))) e.preventDefault(); }, { passive: false });
document.addEventListener('keydown', (e) => {
  const b = e.target.closest?.('.tl-b');
  if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPlanItem(b.dataset.id); }
});

// Keeps the timeline where it was across redraws; the first time a day opens, near now or the
// first block.
function mountPlan() {
  const sc = $('.tl-scroll');
  if (!sc) return;
  const tl = sc.querySelector('.tl');
  const key = tl.dataset.day;
  if (ui.planScroll?.key === key) sc.scrollTop = ui.planScroll.top;
  else {
    const from = +tl.dataset.from;
    const first = planOf(key).filter(isBlock).map((p) => toMin(p.start)).sort((a, b) => a - b)[0];
    const target = key === today() ? planNow() - 60 : first != null ? first - 30 : 8 * 60;
    sc.scrollTop = Math.max(0, ((target - from) / 60) * HOUR_PX);
  }
  sc.onscroll = () => { ui.planScroll = { key, top: sc.scrollTop }; };
  ui.planScroll = { key, top: sc.scrollTop };
}
// Redraws the checks strip when its day or a state changed (not on every call).
function paintChecks(force = true) {
  const bar = $('.checks');
  if (!bar) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = checksBar();
  const next = tmp.firstElementChild;
  if (next && (force || next.dataset.sig !== bar.dataset.sig)) bar.replaceWith(next);
}
setInterval(() => {
  // A daily check whose time has come lights up even if nothing else redraws the page.
  if (!paintStroke && !planDrag) paintChecks(false);
  const line = $('.tl-now');
  const tl = $('.tl');
  if (line && tl) line.style.top = `${((planNow() - +tl.dataset.from) / 60) * HOUR_PX}px`;
}, 60000);

/* ---------- task whiteboard ---------- */

const readBoard = () => parseBoard(store.setting(BOARD_KEY, ''));
const readInk = () => parseInk(store.setting(INK_KEY, ''));
const COLOR_NAMES = { ink: 'Plain', yellow: 'Yellow', orange: 'Orange', pink: 'Pink', blue: 'Blue', green: 'Green', purple: 'Purple', gray: 'Gray' };
const swatches = (attr) => Object.keys(PALETTE).map((k) =>
  `<button type="button" class="sw${k === 'ink' ? ' sw-plain' : ''}" data-${attr}="${k}" style="--c:${PALETTE[k] || 'var(--ink)'}" title="${COLOR_NAMES[k]}" aria-label="${COLOR_NAMES[k]}"></button>`).join('');
let boardCtl = null;

function boardItemHtml(it, tasks = taskMap()) {
  const pos = `left:${it.x}px;top:${it.y}px`;
  const bar = (btns) => `<div class="bi-bar">${btns.map(([a, l, t]) => `<button type="button" data-bact="${a}" title="${t}">${l}</button>`).join('')}</div>`;
  const handle = '<span class="bi-handle" title="Drag onto another card to draw an arrow"></span>';
  if (it.type === 'task') {
    const t = tasks.get(it.task);
    if (!t) return ''; // deleted task: its card (and arrows) stay saved but hidden
    const done = t.status === 'done';
    const tint = t.tags?.length ? ` style="${pos};--tint:hsl(${tagHue(t.tags[0])} 55% 50%)"` : ` style="${pos}"`;
    const imp = t.claudeDecides ? 'Claude decides' : t.importance === 'MUST DO' ? 'MUST DO' : '';
    return `<div class="bi bi-task${done ? ' done' : ''}${!done && urgency(t) === 0 ? ' overdue' : ''}" data-id="${esc(it.id)}"${tint}>
      ${bar([['edit', it.note ? 'Edit note' : 'Note', 'Write a note on this card'], ['open', 'Open', 'Open the task'], ['delete', 'Remove', 'Take it off the board (the task stays)']])}
      <input type="checkbox" data-done="${esc(t.id)}"${done ? ' checked' : ''} aria-label="Done: ${esc(t.title)}">
      <div class="bi-body"><div class="bi-title">${esc(t.title)}</div>
        <div class="bi-meta">${done ? '' : dueChip(t.deadline)}${timeChip(t.timeMin)}${imp ? `<span class="bi-imp">${esc(imp)}</span>` : ''}</div>
        ${it.note ? `<div class="bi-note">${esc(it.note)}</div>` : ''}</div>
      ${handle}
    </div>`;
  }
  const d = DEFAULTS[it.type];
  const color = it.color || d.color;
  const cls = `${it.type === 'note' ? 'bi-sticky' : 'bi-label'}${color === 'ink' ? ' plain' : ''}`;
  const look = `${PALETTE[color] ? `;--c:${PALETTE[color]}` : ''};--fs:${it.size || d.size}px`;
  return `<div class="bi ${cls}" data-id="${esc(it.id)}" style="${pos}${look}">
    ${bar([['edit', 'Edit', 'Edit the text'], ['delete', 'Delete', 'Delete']])}
    <div class="bi-body"><div class="bi-text">${esc(it.text || '')}</div></div>
    ${handle}
  </div>`;
}

const taskMap = () => new Map(liveTasks().map((t) => [t.id, t]));

function viewBoard() {
  const tasks = taskMap();
  const board = readBoard();
  const placed = new Set(board.items.filter((it) => it.type === 'task').map((it) => it.task));
  const open = sortTasks(liveTasks().filter((t) => t.status !== 'done'));
  const groups = new Map();
  for (const t of open) for (const g of (t.tags?.length ? t.tags : [''])) {
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  const side = keys.map((g) => `<section class="bs-group"${g ? ` style="--tint:hsl(${tagHue(g)} 55% 50%)"` : ''}>
      <h3>${g ? `#${esc(g)}` : 'No tag'}</h3>
      <ul>${groups.get(g).map((t) => `<li class="bs-chip" data-task="${esc(t.id)}"${placed.has(t.id) ? ' data-placed' : ''} title="${esc(t.title)}">
        <span class="bs-t">${esc(t.title)}</span>${dueChip(t.deadline)}</li>`).join('')}</ul>
    </section>`).join('') || '<p class="muted small">No open tasks.</p>';
  const sideOpen = ui.boardSide ?? true;
  const sz = prefs.boardSide || {};
  const sideVars = `${sz.w ? `--side-w:${sz.w}px;` : ''}${sz.h ? `--side-h:${sz.h}px;` : ''}`;
  return `<div class="board-page"${sideVars ? ` style="${sideVars}"` : ''}>
    <details class="bs"${sideOpen ? ' open' : ''}>
      <summary><span>Tasks</span><span class="bs-n">${open.length}</span></summary>
      <div class="bs-groups">${side}</div>
      <p class="bs-hint">Drag a task onto the board, or tap it to drop it in the middle.</p>
    </details>
    <div class="bs-split" role="separator" aria-label="Resize the task list (double-click to reset)" tabindex="0"></div>
    <div class="board-wrap">
      <div class="board-top">
      <div class="board-tools" role="toolbar" aria-label="Board">
        <button type="button" data-btool="note">+ Note</button>
        <button type="button" data-btool="text">+ Text</button>
        <button type="button" data-btool="pen" aria-pressed="false">✎ Pen</button>
        <span class="bt-sep"></span>
        <button type="button" data-btool="zoom-out" aria-label="Zoom out">−</button>
        <span class="bt-zoom" data-bzoom-label>100%</span>
        <button type="button" data-btool="zoom-in" aria-label="Zoom in">+</button>
        <button type="button" data-btool="fit">Fit</button>
      </div>
      <div class="pen-panel" hidden role="toolbar" aria-label="Pen">
        <div class="sws">${swatches('pen-color')}</div>
        <span class="bt-sep"></span>
        ${PEN_WIDTHS.map((w) => `<button type="button" class="pw" data-pen-w="${w}" aria-label="Line ${w}" title="Line ${w}"><i style="width:${w + 3}px;height:${w + 3}px"></i></button>`).join('')}
        <span class="bt-sep"></span>
        <button type="button" data-btool="eraser" aria-pressed="false">Eraser</button>
        <button type="button" class="pen-done" data-btool="select">Done</button>
      </div>
      </div>
      <div class="b-style" hidden role="toolbar" aria-label="Note style">
        <div class="sws">${swatches('style-color')}</div>
        <div class="szs">${SIZES.map((n) => `<button type="button" data-style-size="${n}" title="${n} px">${n}</button>`).join('')}</div>
      </div>
      <div class="board" id="board">
        <div class="board-world">
          <svg class="board-links" aria-hidden="true"><defs>
            <marker id="bArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker>
            <marker id="bArrowSel" class="sel" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker>
          </defs><g data-links></g></svg>
          ${board.items.map((it) => boardItemHtml(it, tasks)).join('')}
          <svg class="board-ink" aria-hidden="true"><g data-inks></g><path class="ink-v ink-live" d=""/></svg>
          <button type="button" class="bl-del" hidden aria-label="Delete arrow">×</button>
        </div>
        ${board.items.length || readInk().strokes.length ? '' : `<div class="board-empty"><p>Drag tasks here from the list.</p><p class="muted small">Move them around, add notes and text, draw arrows from a card's dot to another card, or write with the pen. Drag the background to move, pinch or Ctrl + scroll to zoom.</p></div>`}
      </div>
    </div>
  </div>`;
}

let viewSaveTimer = 0;
function mountBoardPage() {
  const root = document.querySelector('.board-page');
  if (!root) { boardCtl = null; return; }
  root.querySelector('details.bs')?.addEventListener('toggle', (e) => { ui.boardSide = e.target.open; });
  const store1 = (key, json, label, full) => {
    if (json.length > BOARD_MAX) { toast(full); return false; }
    write('settings', { key, value: json }, label);
    undo.seal();
    root.querySelector('.board-empty')?.remove();
    return true;
  };
  boardCtl = mountBoard(root, {
    board: readBoard(),
    ink: readInk(),
    view: prefs.boardView || { x: 40, y: 40, z: 1 },
    pen: prefs.boardPen || { c: 'ink', w: 4 },
    side: prefs.boardSide || null,
    save: (next, label) => store1(BOARD_KEY, serializeBoard(next), label, 'The board is full. Remove a few notes or cards to add more.'),
    saveInk: (next, label) => store1(INK_KEY, serializeInk(next), label, 'There is no room for more drawing. Erase some first.'),
    savePen(p) { prefs.boardPen = p; savePrefs(); },
    saveSide(sz) { prefs.boardSide = sz; savePrefs(); },
    saveView(v) {
      prefs.boardView = { x: Math.round(v.x), y: Math.round(v.y), z: +v.z.toFixed(3) };
      clearTimeout(viewSaveTimer);
      viewSaveTimer = setTimeout(savePrefs, 400);
    },
    openTask: (id) => openEdit(id),
    renderItem: (it) => boardItemHtml(it),
    markPlaced(set) {
      root.querySelectorAll('.bs-chip').forEach((c) => c.toggleAttribute('data-placed', set.has(c.dataset.task)));
    },
    idle() {
      if (deferredRender) setTimeout(() => { if (!editingInView()) render(); }, 60);
    },
  });
}

/* ---------- shell ---------- */

const VIEWS = { home: viewHome, tasks: viewTasks, plan: viewPlan, calendar: viewCalendar, board: viewBoard, picks: viewPicks, trends: viewTrends, settings: viewSettings };

function currentRoute() {
  const h = location.hash.slice(1);
  return VIEWS[h] && pageOn(h) ? h : 'home';
}

// Background syncs must not wipe a half-typed form, so they wait until focus leaves the view,
// and while a new task has a title typed in.
const hasDraft = () => [...document.querySelectorAll('#view form.quick input[name=title]')].some((i) => i.value.trim());
const editingInView = () => {
  const a = document.activeElement;
  const inForm = !!a && !!a.closest?.('#view') && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || !!a.closest('form'));
  return inForm || hasDraft() || !!boardCtl?.busy() || !!paintStroke || !!planDrag;
};
let deferredRender = false;

// A new task's fields survive a re-render of the same page (sort change, filter, sync).
function saveDrafts() {
  return [...document.querySelectorAll('#view form.quick[data-form=quick]')].map((f) => ({
    open: f.classList.contains('open'),
    title: f.querySelector('input[name=title]')?.value || '',
    date: f.querySelector('[data-datef] input[type=hidden]')?.value || '',
    imp: f.querySelector('select[name=importance]')?.value || '',
    time: f.querySelector('input[name=time]')?.value || '',
    tags: [...f.querySelectorAll('.tchip[aria-pressed=true]')].map((b) => b.dataset.tag),
    newTag: f.querySelector('[data-tag-new]')?.value || '',
  }));
}

function restoreDrafts(drafts) {
  document.querySelectorAll('#view form.quick[data-form=quick]').forEach((f, i) => {
    const d = drafts[i];
    if (!d || !(d.title || d.date || d.time || d.tags.length || d.newTag)) return;
    if (d.open) f.classList.add('open');
    f.querySelector('input[name=title]').value = d.title;
    const field = f.querySelector('[data-datef]');
    if (field && d.date) setDate(field, d.date);
    if (d.imp) f.querySelector('select[name=importance]').value = d.imp;
    if (d.time && f.querySelector('input[name=time]')) f.querySelector('input[name=time]').value = d.time;
    const tf = f.querySelector('[data-tagf]');
    if (tf) {
      tf.querySelector('[data-tag-new]').value = d.newTag;
      if (d.tags.length) {
        tf.querySelector('[data-tag-new]').value = d.tags.join(', ');
        commitTag(tf);
        tf.querySelector('[data-tag-new]').value = d.newTag;
      }
    }
  });
}

let lastRoute = '';
function render({ keepDrafts = true } = {}) {
  const r = currentRoute();
  document.body.dataset.route = r;
  paintNav(r);
  deferredRender = false;
  const drafts = keepDrafts && r === lastRoute ? saveDrafts() : [];
  lastRoute = r;
  $('#view').innerHTML = VIEWS[r]();
  restoreDrafts(drafts);
  paintSync();
  paintUndo();
  paintCounts();
  fitHomeNote();
  layoutTagBoxes();
  mountBoardPage();
  mountCalendar();
  mountPlan();
}

// Keeps the Home card's sentence on the lines it was written in: the font shrinks (down to 11px)
// until the longest line fits beside the picture. Only a line too long even then wraps.
function fitHomeNote() {
  const p = document.querySelector('.home-note:not(.text-only) p');
  if (!p) return;
  p.style.fontSize = '';
  p.classList.add('fit');
  let size = parseFloat(getComputedStyle(p).fontSize);
  while (p.scrollWidth > p.clientWidth + 0.5 && size > 11) {
    size -= 0.5;
    p.style.fontSize = `${size}px`;
  }
  if (p.scrollWidth > p.clientWidth + 0.5) p.classList.remove('fit');
}
let fitFrame = 0;
const refit = () => {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => { fitHomeNote(); layoutTagBoxes(); });
};
window.addEventListener('resize', refit);
if (document.fonts) {
  document.fonts.ready.then(refit);
  document.fonts.addEventListener?.('loadingdone', refit);
}

function renderSoft() {
  if (editingInView()) {
    deferredRender = true;
    return;
  }
  render();
}

document.addEventListener('focusout', () => {
  if (!deferredRender) return;
  setTimeout(() => { if (!editingInView()) render(); }, 60);
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.cal-pop') && !e.target.closest('[data-act=cal-toggle]')) closeAllCals();
  if (e.target.id === 'edit') return closeEdit(); // a click on the dimmed backdrop
  if (e.target.id === 'photo') return closePhoto();
  const del = e.target.closest('[data-del]');
  if (del) {
    const t = store.rows('tasks').find((x) => x.id === del.dataset.del);
    if (!t) return;
    write('tasks', { ...t, deletedAt: nowIso() }, 'Deleted task');
    render();
    return toast(`Deleted “${t.title.slice(0, 40)}”`, { undo: true });
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  if (act === 'undo') return undoLast();
  if (act === 'redo') return redoLast();
  if (act === 'sort') { prefs.sort = el.dataset.sort; savePrefs(); return render(); }
  if (act === 'cal-month') {
    const n = +el.dataset.n;
    if (prefs.calView === 'week') {
      ui.calWeek = n === 0 ? mondayOf(today()) : calAddDays(ui.calWeek || mondayOf(today()), 7 * n);
      return render();
    }
    const base = ui.calMonth || today().slice(0, 7);
    if (n === 0) { ui.calMonth = today().slice(0, 7); ui.calDay = today(); } else { ui.calMonth = shiftMonth(base, n); ui.calDay = ''; }
    return render();
  }
  if (act === 'cal-view') {
    const v = el.dataset.v === 'week' ? 'week' : 'month';
    if (v === (prefs.calView === 'week' ? 'week' : 'month')) return;
    const t = today();
    if (v === 'week') ui.calWeek = mondayOf(calSel(ui.calMonth || t.slice(0, 7), t));
    else {
      const days = weekDays(ui.calWeek || t);
      ui.calMonth = days[3].slice(0, 7); // the month that holds most of the week
      ui.calDay = days.includes(t) ? t : days.includes(ui.calDay) ? ui.calDay : '';
    }
    prefs.calView = v;
    savePrefs();
    return render();
  }
  if (act === 'cal-paint') { const c = el.dataset.c || ''; ui.calPaint = ui.calPaint === c ? '' : c; return render(); }
  if (act === 'cal-pick') {
    if (ui.calPaint) return;
    const k = el.dataset.key;
    ui.calDay = k;
    if (k.slice(0, 7) !== (ui.calMonth || today().slice(0, 7))) ui.calMonth = k.slice(0, 7);
    render();
    if (window.matchMedia('(max-width: 900px)').matches) $('.cal-agenda')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (act === 'cal-add') return openCalAdd(el.dataset.key);
  if (act === 'plan-day') {
    const n = +el.dataset.n;
    ui.planDay = n === 0 ? today() : shiftDay(ui.planDay || today(), n);
    return render();
  }
  if (act === 'plan-view') { prefs.planView = el.dataset.v === 'time' ? 'time' : 'list'; savePrefs(); return render(); }
  if (act === 'plan-edit') return openPlanItem(id);
  if (act === 'plan-del' || act === 'plan-untime') {
    const p = store.rows('plan').find((x) => x.id === id);
    if (!p) return;
    if (act === 'plan-del') write('plan', { ...p, deletedAt: nowIso() }, 'Removed from the plan');
    else write('plan', { ...p, start: '', end: '' }, 'Removed the time');
    undo.seal();
    if ($('#edit')?.open) closeEdit();
    render();
    if (act === 'plan-del') toast(`Removed “${p.title.slice(0, 40)}”`, { undo: true });
    return;
  }
  if (act === 'plan-from-task') {
    const task = taskById(id);
    if (!task) return;
    const day = ui.planDay || today();
    // On the timeline it goes into the next free time, as long as the task's time (or an hour).
    const slot = prefs.planView === 'time' ? planFreeSlot(day, task.timeMin || 60) : { start: '', end: '' };
    addPlanItem(day, { title: task.title, task: task.id, ...slot }, 'Added a task to the plan');
    undo.seal();
    render();
    toast(slot.start ? `Planned ${showRange(slot)}: “${task.title.slice(0, 30)}”` : `Added “${task.title.slice(0, 40)}”`, { undo: true });
    return;
  }
  if (act === 'plan-sched') {
    const p = store.rows('plan').find((x) => x.id === id);
    if (p) openPlanItem(p.id, planFreeSlot(p.date, taskById(p.task)?.timeMin || 60, p.id));
    return;
  }
  if (act === 'plan-carry') {
    const day = ui.planDay || today();
    const left = planOf(shiftDay(day, -1)).filter((p) => !planDone(p));
    let sort = Math.max(0, ...planOf(day).map((p) => p.sort ?? 0));
    undo.group('Brought over unfinished', () => {
      for (const p of left) write('plan', { ...p, date: day, start: '', end: '', sort: (sort += 1) }, 'Brought over unfinished');
    });
    undo.seal();
    render();
    toast(`Brought over ${left.length}`, { undo: true });
    return;
  }
  if (act === 'cal-type') {
    const form = el.closest('form');
    const v = el.dataset.v === 'event' ? 'event' : 'task';
    if (!form || (form.id === 'cal-form') === (v === 'event')) return;
    const carry = {
      title: form.querySelector('input[name=title]')?.value || '',
      tags: formTags(form),
    };
    const date = form.querySelector('input[name=deadline]')?.value || form.querySelector('input[name=date]')?.value || '';
    if (v === 'event') return openCalEntry('', { date: date || today(), ...carry });
    return openNewTask('', { cal: true, deadline: date, ...carry });
  }
  if (act === 'cal-open') return openCalEntry(el.dataset.id, { day: el.dataset.key });
  if (act === 'cal-delete' || act === 'cal-skip') {
    const form = el.closest('form');
    const ent = calEntries().find((x) => x.id === form?.dataset.id);
    if (!ent) return closeEdit();
    if (act === 'cal-delete') write('calendar', { ...ent, deletedAt: nowIso() }, 'Deleted calendar entry');
    else write('calendar', { ...ent, skip: [...new Set([...skipList(ent.skip), form.dataset.day])].sort().join(', ') }, 'Skipped one day');
    closeEdit();
    render();
    return toast(act === 'cal-delete' ? `Deleted “${ent.title.slice(0, 40)}”` : 'Skipped that day', { undo: true });
  }
  if (act === 'task-layout') { prefs.taskLayout = el.dataset.v === 'tags' ? 'tags' : 'list'; savePrefs(); return render(); }
  if (act === 'new-in-tag') return openNewTask(el.dataset.tag || '');
  if (act === 'photo-open') return openPhoto();
  if (act === 'photo-close') return closePhoto();
  if (act === 'check-tick') {
    const k = el.dataset.k;
    const c = parseChecks(store.setting(CHECKS_KEY, '')).find((x) => x.slots.some((sl) => sl.key === k));
    if (!c) return;
    const sl = c.slots.find((x) => x.key === k);
    const day = logDay(); // the Today card's day
    const past = day < today();
    const row = dayMap().get(day);
    const ticks = parseTicks(row?.checks);
    const had = ticks.has(k);
    // Ticked on the day itself: with the time. Ticked for a past day: the time isn't known.
    if (had) ticks.delete(k); else ticks.set(k, past ? '' : toHHMM(minutesAt(new Date())));
    const what = `${c.name}${sl.label ? ` (${sl.label.toLowerCase()})` : ''}`;
    write('days', { ...(row || {}), date: day, checks: formatTicks(ticks) }, had ? `Unticked ${what}` : `Ticked ${what}`);
    undo.seal();
    render();
    if (!had) toast(`${what} ✓${past ? ` for ${dayTitle(day)}` : ''}`, { undo: true });
    return;
  }
  if (act === 'page-toggle' || act === 'log-row') {
    const v = el.dataset.v;
    const set = act === 'page-toggle' ? pagesOff() : logOff();
    const off = !set.has(v);
    if (off) set.add(v); else set.delete(v);
    const list = act === 'page-toggle' ? OPTIONAL_PAGES : TIME_ROWS;
    const name = list.find((x) => x[0] === v)?.[act === 'page-toggle' ? 1 : 2] || v;
    write('settings', { key: act === 'page-toggle' ? PAGES_KEY : LOG_OFF_KEY, value: list.map((x) => x[0]).filter((x) => set.has(x)).join(', ') },
      `${off ? 'Turned off' : 'Turned on'} ${name}`);
    undo.seal();
    render();
    return toast(`${name}: ${off ? 'off' : 'on'}`, { undo: true });
  }
  if (act === 'cigs-home') {
    const on = el.dataset.v === 'on';
    if (on === cigsOnHome()) return;
    write('settings', { key: CIGS_KEY, value: on ? 'on' : 'off' }, on ? 'Showed cigarettes on Home' : 'Hid cigarettes from Home');
    render();
    return toast(on ? 'Cigarette counter is on Home' : 'Cigarette counter hidden', { undo: true });
  }
  if (act === 'theme' || act === 'accent') {
    prefs[act] = el.dataset.v;
    savePrefs();
    applyLook();
    return render();
  }
  if (act.startsWith('cal-')) {
    const field = el.closest('[data-datef]');
    if (act === 'cal-toggle') return field.querySelector('.cal-pop').hidden ? openCal(field) : closeCal(field);
    if (act === 'cal-prev') return moveCal(field, -1);
    if (act === 'cal-next') return moveCal(field, 1);
    if (act === 'cal-day') return setDate(field, el.dataset.key);
    if (act === 'cal-clear') return setDate(field, '');
  }
  if (act === 'day-prev' || act === 'day-next' || act === 'day-today') {
    const next = act === 'day-today' ? '' : shiftDay(logDay(), act === 'day-prev' ? -1 : 1);
    ui.logDay = next && next < today() ? next : '';
    ui.logSaved = '';
    undo.seal();
    const card = $('#log');
    if (card) card.outerHTML = logCard();
    paintCigs();
    paintChecks();
    return;
  }
  if (act === 'dur-add') {
    const form = el.closest('form');
    const box = form.querySelector(`[name=${el.dataset.name}]`);
    const cur = parseDuration(box.value).min || 0;
    box.value = fmtHM(Math.min(1440, cur + Number(el.dataset.add)));
    return onLog(form, el.dataset.name);
  }
  if (act === 'edit-task') return openEdit(id);
  if (act === 'edit-close') return closeEdit();
  if (act === 'edit-delete') return deleteFromEdit();
  if (act === 'tag-toggle') {
    el.setAttribute('aria-pressed', String(el.getAttribute('aria-pressed') !== 'true'));
    return syncTags(el.closest('[data-tagf]'));
  }
  if (act === 'cig-add') {
    // day: the day shown in the Today card (today, or a past day being filled in)
    store.enqueue('cigs', { id: newId(), at: nowIso(), day: logDay(), deletedAt: '' });
    scheduleSync();
    return paintCigs();
  }
  if (act === 'cig-undo') {
    const last = cigsOn(logDay()).pop();
    if (!last) return;
    store.enqueue('cigs', { ...last, deletedAt: nowIso() });
    scheduleSync();
    return paintCigs();
  }
  if (act === 'task-filter') { ui.taskTag = el.dataset.tag; return render(); }
  if (act === 'pick-tab') { ui.pickTab = el.dataset.tab; return render(); }
  if (act === 'pick-kind') { ui.pickKind = el.dataset.kind; return render(); }
  if (act === 'pick-save') {
    const p = livePicks().find((x) => x.id === id);
    if (!p || p.status === 'tasked') return;
    write('picks', { ...p, status: isSaved(p) ? 'new' : 'useful' }, isSaved(p) ? 'Unsaved pick' : 'Saved pick');
    return render();
  }
  if (act === 'pick-dismiss') {
    const p = livePicks().find((x) => x.id === id);
    if (!p) return;
    write('picks', { ...p, status: 'dismissed' }, 'Dismissed pick');
    render();
    return toast('Pick dismissed', { undo: true });
  }
  if (act === 'pick-task') { ui.openPick = ui.openPick === id ? null : id; return render(); }
  if (act === 'sync-now') return runSync();
  if (act === 'forget-link') return forgetLink();
  if (act === 'export') return exportBackup();
});

document.addEventListener('change', (e) => {
  const t = e.target;
  // A duration is shown back as h:mm once you leave the box, so "2.5h" becomes "2:30".
  if (t.form?.id === 'log' && DURATIONS.some(([n]) => n === t.name)) {
    const r = parseDuration(t.value);
    if (!r.error) t.value = fmtHM(r.min);
  }
  if (t.dataset && t.dataset.done) {
    const task = store.rows('tasks').find((x) => x.id === t.dataset.done);
    if (task) {
      write('tasks', { ...task, status: t.checked ? 'done' : 'open', doneAt: t.checked ? nowIso() : '' }, t.checked ? 'Completed task' : 'Reopened task');
      render();
      if (t.checked) toast(`Done: “${task.title.slice(0, 40)}”`, { undo: true });
    }
    return;
  }
  if (t.form && t.form.id === 'log') onLog(t.form, t.name);
  // The time box is shown back the way the app writes it ("90m" becomes "1h 30m").
  if (t.name === 'time' && t.form?.matches('form.quick')) {
    const r = parseDuration(t.value);
    t.classList.toggle('bad', !!r.error);
    if (!r.error) t.value = fmtTime(r.min);
  }
  if (t.dataset && t.dataset.calNote) { saveDayNote(t.dataset.calNote, t.value); paintDayNote(t.dataset.calNote); }
  if (t.dataset && t.dataset.setting === CHECKS_KEY) {
    const value = t.value.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    if (value !== store.setting(CHECKS_KEY, '')) {
      write('settings', { key: CHECKS_KEY, value }, 'Changed the daily checks');
      undo.seal();
      toast(value ? 'Saved. The checks are at the top of Home.' : 'Daily checks removed from Home', { undo: true });
    }
    return;
  }
  if (t.dataset && t.dataset.planDone) {
    const p = store.rows('plan').find((x) => x.id === t.dataset.planDone);
    if (p) { setPlanDone(p, t.checked); undo.seal(); render(); }
    return;
  }
  // Repeat: show the weekdays and "Until" only when they apply.
  if (t.form?.id === 'cal-form' && t.name === 'wd') t.form.dataset.wdTouched = '1';
  if (t.form?.id === 'cal-form' && t.name === 'freq') {
    t.form.querySelector('.cf-wd').hidden = !(t.value === 'weekly' || t.value === 'biweekly');
    t.form.querySelector('.cf-month').hidden = t.value !== 'monthly';
  }
  if (t.form?.id === 'cal-form' && ['mmode', 'mday', 'mnth', 'mwd'].includes(t.name)) {
    t.form.dataset.mTouched = '1';
    if (t.name !== 'mmode') t.form.querySelector(`input[name=mmode][value=${t.name === 'mday' ? 'day' : 'nth'}]`).checked = true;
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.matches?.('[data-tag-new]')) {
    const field = t.closest('[data-tagf]');
    if (/[,;]/.test(t.value)) return commitTag(field);
    return filterTags(field, t.value);
  }
  if (t.name === 'title' && t.form?.matches('form.quick')) t.form.classList.add('open');
  if (t.classList?.contains('cw-note')) growNote(t);
  if (t.form?.id === 'plan-add') paintPlanHint(t);
  if (t.form && t.form.id === 'log') onLog(t.form, t.name);
});

// On Home the date, importance and tag fields appear once you start a task.
document.addEventListener('focusin', (e) => {
  const f = e.target.closest?.('form.quick');
  if (f && e.target.name === 'title') f.classList.add('open');
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    return undoLast();
  }
  // Redo: Ctrl+Y, or Ctrl+Shift+Z / Cmd+Shift+Z.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing
    && ((e.shiftKey && e.key.toLowerCase() === 'z') || (!e.shiftKey && e.key.toLowerCase() === 'y'))) {
    e.preventDefault();
    return redoLast();
  }
  if (t.matches?.('[data-tag-new]') && e.key === 'Enter' && t.value.trim()) {
    e.preventDefault();
    return commitTag(t.closest('[data-tagf]'));
  }
  if (e.key === 'Escape' && ui.calPaint && !document.querySelector('dialog[open]')) {
    ui.calPaint = '';
    return render();
  }
  if (e.key === 'Escape' && document.querySelector('.cal-pop:not([hidden])')) {
    e.preventDefault();
    return closeAllCals();
  }
  if (e.key === 'Escape' && t.closest?.('form.quick:not(.always)') && !hasDraft()) {
    t.closest('form.quick').classList.remove('open');
    t.blur();
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.pick) return taskFromPick(form, form.dataset.pick);
  if (form.dataset.form === 'quick') return addTask(form);
  if (form.id === 'edit-form') return form.dataset.new ? addFromDialog(form) : saveEdit(form);
  if (form.id === 'cal-form') return saveCalEntry(form);
  if (form.id === 'plan-form') return savePlanItem(form);
  if (form.id === 'plan-add') {
    const input = form.querySelector('input[name=text]');
    const r = parsePlanInput(input.value);
    if (!r.title) return;
    addPlanItem(ui.planDay || today(), r);
    undo.seal();
    render();
    $('#plan-add input[name=text]')?.focus(); // ready for the next line
    return;
  }
  if (form.id === 'connect-form') return saveConnection(form);
  if (form.id === 'profile-form') return saveProfile(form);
  if (form.id === 'import-form') return importPicks(form);
});

function boot() {
  paintSync();
  paintUndo();
  if (connected()) runSync();
  window.addEventListener('online', () => runSync());
  window.addEventListener('offline', () => paintSync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) runSync(); });
  setInterval(() => runSync(), 5 * 60 * 1000);
}

$('#edit')?.addEventListener('close', () => { $('#edit').innerHTML = ''; });

// The header's height, for things that stick under it (the calendar's day panel).
const topBar = $('.top');
if (topBar && 'ResizeObserver' in window) {
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${topBar.offsetHeight}px`)).observe(topBar);
}

if (!location.hash) location.hash = '#home';
window.addEventListener('hashchange', render);
render();
boot();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
