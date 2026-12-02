// Calendar entries: recurring events (classes, lectures, a monthly meeting) and a note per day.
// One row per entry in the sheet's "calendar" tab. One-time things (a deadline, an exam, an
// interview) are tasks with a deadline, kept in the tasks tab. Pure functions only.
// kind: 'event' (recurring) or 'note' (the day's note). Rows from the first version may carry
// class, deadline, exam, interview; they are shown as events.
//
// repeat: ''           once, on `date`
//         'daily'      every day from `date`
//         'weekly:1,3' every week on those weekdays (1 = Monday ... 7 = Sunday); 'weekly' alone
//                      means the weekday of `date`
//         'biweekly:2' every second week (counted from the week of `date`), same weekday rules
//         'monthly'    on the day of the month of `date` (skipped in months that are too short)
//         'monthly:15' on the 15th of each month (same rule for short months)
//         'monthly:1fri', 'monthly:3tue', 'monthly:lastfri'
//                      on the first Friday, third Tuesday, last Friday of each month
// until: last day it can happen (empty: no end). skip: dates it doesn't happen, comma-separated.

export const KINDS = ['event', 'note'];
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const NTH = [[1, 'first'], [2, 'second'], [3, 'third'], [4, 'fourth'], [-1, 'last']];
const WD3 = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const isKey = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const utc = (key) => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const keyOfUtc = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (key, n) => keyOfUtc(utc(key) + n * 86400000);
export const weekday = (key) => ((new Date(utc(key)).getUTCDay() + 6) % 7) + 1; // 1 = Monday
export const mondayOf = (key) => addDays(key, 1 - weekday(key));
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);

const NONE = { freq: 'none', days: [], mday: 0, nth: 0, wday: 0 };
export function parseRepeat(s) {
  const t = String(s || '').trim().toLowerCase();
  let m = t.match(/^(daily|weekly|biweekly|monthly)$/);
  if (m) return { ...NONE, freq: m[1] };
  m = t.match(/^(weekly|biweekly):\s*([1-7](?:\s*,\s*[1-7])*)$/);
  if (m) return { ...NONE, freq: m[1], days: [...new Set(m[2].split(',').map((d) => +d.trim()))].sort() };
  m = t.match(/^monthly:\s*(\d{1,2})$/);
  if (m && +m[1] >= 1 && +m[1] <= 31) return { ...NONE, freq: 'monthly', mday: +m[1] };
  m = t.match(/^monthly:\s*([1-4]|last)\s*(mon|tue|wed|thu|fri|sat|sun)$/);
  if (m) return { ...NONE, freq: 'monthly', nth: m[1] === 'last' ? -1 : +m[1], wday: WD3.indexOf(m[2]) + 1 };
  return { ...NONE };
}

export function formatRepeat({ freq, days = [], mday = 0, nth = 0, wday = 0 }) {
  if (!freq || freq === 'none') return '';
  if ((freq === 'weekly' || freq === 'biweekly') && days.length) return `${freq}:${[...new Set(days)].sort().join(',')}`;
  if (freq === 'monthly' && nth && wday >= 1 && wday <= 7) return `monthly:${nth === -1 ? 'last' : nth}${WD3[wday - 1]}`;
  if (freq === 'monthly' && mday >= 1 && mday <= 31) return `monthly:${mday}`;
  return freq;
}
const daysInMonth = (key) => new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7), 0)).getUTCDate();

export const skipList = (s) => String(s || '').split(/[\s,;]+/).filter(isKey);

// Does this entry happen on `key`?
export function occursOn(e, key) {
  if (!e || e.deletedAt || !isKey(e.date) || !isKey(key)) return false;
  if (key < e.date) return false;
  if (isKey(e.until) && key > e.until) return false;
  const r = parseRepeat(e.repeat);
  if (r.freq === 'none') return key === e.date;
  if (skipList(e.skip).includes(key)) return false;
  if (r.freq === 'daily') return true;
  if (r.freq === 'monthly') {
    const d = +key.slice(8);
    if (r.nth) return weekday(key) === r.wday && (r.nth > 0 ? Math.ceil(d / 7) === r.nth : d + 7 > daysInMonth(key));
    return d === (r.mday || +e.date.slice(8));
  }
  const days = r.days.length ? r.days : [weekday(e.date)];
  if (!days.includes(weekday(key))) return false;
  if (r.freq === 'biweekly') return (daysBetween(mondayOf(e.date), mondayOf(key)) / 7) % 2 === 0;
  return true;
}

// Order within a day: the day note first, then all-day entries, then timed entries by start time.
export function byTime(a, b) {
  const an = a.kind === 'note' ? 0 : a.start ? 2 : 1;
  const bn = b.kind === 'note' ? 0 : b.start ? 2 : 1;
  if (an !== bn) return an - bn;
  if (an === 2 && a.start !== b.start) return a.start < b.start ? -1 : 1;
  return String(a.title).localeCompare(String(b.title));
}

// Every day from `from` to `to` (inclusive) with the entries that happen on it.
export function expand(entries, from, to) {
  const out = new Map();
  const live = entries.filter((e) => !e.deletedAt && isKey(e.date) && e.date <= to && (!isKey(e.until) || e.until >= from));
  for (let k = from; k <= to; k = addDays(k, 1)) {
    const list = live.filter((e) => occursOn(e, k)).sort(byTime);
    if (list.length) out.set(k, list);
  }
  return out;
}

// The 6 x 7 days shown for a month (YYYY-MM), starting on the Monday on or before the 1st.
export function monthGrid(month) {
  const first = `${month}-01`;
  const start = mondayOf(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

// The weeks a month touches (28 to 42 days), Monday first: weeks that lie wholly in the next
// month are left out.
export function monthDays(month) {
  const g = monthGrid(month);
  const out = [];
  for (let w = 0; w < 6; w++) {
    const week = g.slice(w * 7, w * 7 + 7);
    if (week.some((k) => k.slice(0, 7) === month)) out.push(...week);
  }
  return out;
}

// The seven days of the week that holds `key`, Monday first.
export const weekDays = (key) => { const m = mondayOf(key); return Array.from({ length: 7 }, (_, i) => addDays(m, i)); };

// "1 – 7 Dec 2026", "30 Nov – 6 Dec 2026", "29 Dec 2025 – 4 Jan 2026".
export function weekTitle(monday) {
  const sun = addDays(monday, 6);
  const mon3 = (k) => MONTHS[+k.slice(5, 7) - 1].slice(0, 3);
  const y1 = monday.slice(0, 4);
  const y2 = sun.slice(0, 4);
  if (y1 !== y2) return `${+monday.slice(8)} ${mon3(monday)} ${y1} – ${+sun.slice(8)} ${mon3(sun)} ${y2}`;
  if (monday.slice(5, 7) !== sun.slice(5, 7)) return `${+monday.slice(8)} ${mon3(monday)} – ${+sun.slice(8)} ${mon3(sun)} ${y2}`;
  return `${+monday.slice(8)} – ${+sun.slice(8)} ${mon3(sun)} ${y2}`;
}

// The first `n` words of a title, without punctuation dangling at the end ("Apply: HU HiWi" -> "Apply: HU").
export function firstWords(s, n = 2) {
  const words = String(s || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, n).join(' ').replace(/[\s:;,.\-–—/|]+$/, '') || words.slice(0, n).join(' ');
}

// Day colours: one settings value, JSON {"2026-12-03": "blue", ...}. Unknown colours and
// malformed dates are dropped when read.
export const DAY_COLORS = ['yellow', 'orange', 'pink', 'blue', 'green', 'purple', 'gray'];
export function parseDayColors(json) {
  let raw;
  try { raw = JSON.parse(json || '{}'); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) if (isKey(k) && DAY_COLORS.includes(v)) out[k] = v;
  return out;
}
export function serializeDayColors(map) {
  const keys = Object.keys(map || {}).filter((k) => isKey(k) && DAY_COLORS.includes(map[k])).sort();
  return keys.length ? JSON.stringify(Object.fromEntries(keys.map((k) => [k, map[k]]))) : '';
}

export const shiftMonth = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export const monthTitle = (month) => `${MONTHS[+month.slice(5) - 1]} ${month.slice(0, 4)}`;
export const shortDate = (key) => `${+key.slice(8)} ${MONTHS[+key.slice(5, 7) - 1].slice(0, 3)}`;

const ordinal = (n) => { const sfx = ['th', 'st', 'nd', 'rd']; const v = n % 100; return n + (sfx[(v - 20) % 10] || sfx[v] || sfx[0]); };

// "Every Mon and Wed until 13 Feb", "Every 2 weeks on Tue", "Every day", "Every month on the 5th",
// "Every month on the first Friday".
export function describeRepeat(e) {
  const r = parseRepeat(e.repeat);
  if (r.freq === 'none') return '';
  const days = (r.days.length ? r.days : [weekday(e.date)]).map((d) => WEEKDAYS[d - 1]);
  const list = days.length > 1 ? `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}` : days[0];
  let s = r.freq === 'daily' ? 'Every day'
    : r.freq === 'weekly' ? `Every ${list}`
      : r.freq === 'biweekly' ? `Every 2 weeks on ${list}`
        : r.nth ? `Every month on the ${NTH.find(([n]) => n === r.nth)[1]} ${WEEKDAY_NAMES[r.wday - 1]}`
          : `Every month on the ${ordinal(r.mday || +e.date.slice(8))}`;
  if (isKey(e.until)) s += ` until ${shortDate(e.until)}`;
  return s;
}

// "9:15–10:45", "from 14:00", or '' for all day.
export function timeRange(e) {
  const t = (s) => String(s || '').replace(/^0(\d)/, '$1');
  if (e.start && e.end) return `${t(e.start)}–${t(e.end)}`;
  if (e.start) return t(e.start);
  return '';
}

// Lenient time reading for typed times: "9", "9.15", "915", "09:15", "9:15 pm" -> "09:15", or '' if not a time.
export function cleanTime(s) {
  const m = String(s || '').trim().toLowerCase().match(/^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm)?$/);
  if (!m) return '';
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}
