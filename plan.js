// The daily plan: what to do on one day. One row per item in the sheet's "plan" tab.
// An item with a start and an end is a block on the timeline; without, it is a plain to-do.
// The to-do view shows every item of the day; the timeline shows the blocks, with the to-dos
// beside it, ready to be given a time. Pure functions only.

export const DAY_MIN = 1440;

// "09:30" -> 570, "24:00" -> 1440; anything else -> null.
export function toMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m || +m[2] > 59) return null;
  const v = +m[1] * 60 + +m[2];
  return v <= DAY_MIN ? v : null;
}
export const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
// "09:30" -> "9:30" for display.
export const showClock = (hhmm) => String(hhmm || '').replace(/^0(\d)/, '$1');
export const showRange = (it) => (it.start ? `${showClock(it.start)}–${showClock(it.end)}` : '');

function clock(h, mm, ap) {
  let hour = +h;
  const min = mm ? +mm : 0;
  if (min > 59) return null;
  if (ap) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 24 || (hour === 24 && min)) return null;
  return hour * 60 + min;
}

const T = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)?';
const RANGE = new RegExp(`^${T}\\s*(?:-|–|—|to|until|bis)\\s*${T}\\s+(.+)$`, 'i');
// A single time needs minutes, am/pm or an "h" so that "3 emails" stays a to-do.
const SINGLE = new RegExp('^(?:at\\s+|um\\s+)?(\\d{1,2})(?:[:.](\\d{2})\\s*(am|pm)?|\\s*(am|pm)|h)\\s+(.+)$', 'i');

// What was typed into the plan's input line:
//   "12-13 Lecture"     -> 12:00–13:00
//   "9:30–11 Gym"       -> 9:30–11:00
//   "14:00 Call mom"    -> 14:00–15:00 (one hour)
//   "3-4 Yoga"          -> 15:00–16:00 (1 to 5 without am/pm means the afternoon)
//   "11-1 Seminar"      -> 11:00–13:00
//   "Buy milk"          -> a to-do without a time
// Returns { title, start, end } with start/end "HH:MM" or both ''.
export function parsePlanInput(text) {
  const raw = String(text || '').trim().replace(/\s+/g, ' ');
  const plain = { title: raw, start: '', end: '' };
  let m = raw.match(RANGE);
  if (m) {
    const [, h1, m1, ap1, h2, m2, ap2, rest] = m;
    let a1 = ap1;
    if (!a1 && ap2 && +h1 <= +h2 && +h2 !== 12) a1 = ap2; // "3-4pm" -> both pm
    let s = clock(h1, m1, a1);
    let e = clock(h2, m2, ap2);
    if (s == null || e == null) return plain;
    if (!ap1 && !ap2 && s >= 60 && s < 360) { s += 720; if (e < 720) e += 720; } // "3-4" -> afternoon
    if (e <= s && !ap2 && e < 720 && e + 720 > s) e += 720;
    if (e <= s || e > DAY_MIN || s >= DAY_MIN) return plain;
    return { title: rest.trim(), start: toHHMM(s), end: toHHMM(e) };
  }
  m = raw.match(SINGLE);
  if (m) {
    const [, h, mm, ap1, ap2, rest] = m;
    const s = clock(h, mm, ap1 || ap2);
    if (s == null || s >= DAY_MIN) return plain;
    return { title: rest.trim(), start: toHHMM(s), end: toHHMM(Math.min(DAY_MIN, s + 60)) };
  }
  return plain;
}

// Side-by-side columns for blocks that overlap: [{ id, s, e }] -> Map id -> { col, cols }.
export function layoutBlocks(blocks) {
  const sorted = [...blocks].sort((a, b) => a.s - b.s || b.e - a.e);
  const out = new Map();
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((b) => out.get(b.id).col + 1));
    for (const b of cluster) out.get(b.id).cols = cols;
    cluster = [];
  };
  const colEnds = [];
  for (const b of sorted) {
    if (b.s >= clusterEnd && cluster.length) { flush(); colEnds.length = 0; }
    let col = colEnds.findIndex((end) => end <= b.s);
    if (col === -1) { col = colEnds.length; colEnds.push(b.e); } else colEnds[col] = b.e;
    out.set(b.id, { col, cols: 1 });
    cluster.push(b);
    clusterEnd = Math.max(clusterEnd, b.e);
  }
  if (cluster.length) flush();
  return out;
}

// The first free stretch of `len` minutes at or after `from` (rounded up to 15 minutes) that
// overlaps none of `blocks` ([{ s, e }]). Falls back to `from` when the day is full.
export function nextFree(blocks, from, len) {
  let t = Math.ceil(from / 15) * 15;
  const sorted = [...blocks].sort((a, b) => a.s - b.s);
  for (let guard = 0; guard < 200 && t + len <= DAY_MIN; guard++) {
    const clash = sorted.find((b) => b.s < t + len && b.e > t);
    if (!clash) return t;
    t = Math.ceil(clash.e / 15) * 15;
  }
  return Math.min(Math.ceil(from / 15) * 15, DAY_MIN - len);
}

// The hours a timeline shows: 7:00 to midnight, widened to fit early or late blocks.
export function hourSpan(blocks) {
  let from = 7 * 60;
  let to = DAY_MIN;
  for (const b of blocks) { from = Math.min(from, Math.floor(b.s / 60) * 60); to = Math.max(to, Math.ceil(b.e / 60) * 60); }
  return { from, to };
}
