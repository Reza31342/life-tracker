// Daily checks on Home: something to tick at set times of the day, such as a supplement at noon
// and at night. Pure functions only.
//
// The list comes from the settings value home_checks, one line per check:
//   Myo-inositol: noon, night            (noon = 12:00, night = 21:00)
//   Vitamin D: Morning 8:30
//   Stretch                              (once a day, no time)
// Word times: morning 8:00, noon 12:00, afternoon 15:00, evening 18:00, night 21:00.
//
// What was ticked on a day is kept in that day's row, days.checks:
//   "myo-inositol.noon@13:02, myo-inositol.night@22:41" (slot key @ time it was ticked).

const WORD_TIMES = { morning: 480, noon: 720, midday: 720, lunch: 720, afternoon: 900, evening: 1080, night: 1260, bedtime: 1320 };

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';

function slotFrom(text) {
  const t = String(text).trim();
  const m = t.match(/^(.*?)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i);
  let label = t;
  let at = null;
  if (m && (m[3] || m[4] || /^\s*$/.test(m[1]) || /\D$/.test(m[1]))) {
    let h = +m[2];
    const min = m[3] ? +m[3] : 0;
    if (m[4]) h = (h % 12) + (m[4].toLowerCase() === 'pm' ? 12 : 0);
    if (h <= 23 && min <= 59) {
      at = h * 60 + min;
      label = m[1].trim() || `${h}:${String(min).padStart(2, '0')}`;
    }
  }
  if (at == null) at = WORD_TIMES[label.toLowerCase()] ?? null;
  return { label: label.charAt(0).toUpperCase() + label.slice(1), at };
}

// The settings text -> [{ name, slots: [{ key, label, at }] }] (at: minutes after midnight or null).
export function parseChecks(text) {
  const out = [];
  const used = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    const i = l.indexOf(':');
    const name = (i === -1 ? l : l.slice(0, i)).trim();
    if (!name) continue;
    const parts = i === -1 ? [''] : l.slice(i + 1).split(',').map((s) => s.trim()).filter(Boolean);
    const slots = (parts.length ? parts : ['']).map((p) => {
      const s = p ? slotFrom(p) : { label: '', at: null };
      let key = `${slug(name)}${s.label ? `.${slug(s.label)}` : ''}`;
      for (let n = 2; used.has(key); n++) key = `${slug(name)}.${slug(s.label || 'x')}-${n}`;
      used.add(key);
      return { key, ...s };
    });
    out.push({ name, slots });
  }
  return out;
}

// days.checks -> Map key -> "HH:MM" (when it was ticked; may be '').
export function parseTicks(s) {
  const m = new Map();
  for (const part of String(s || '').split(',')) {
    const [key, at = ''] = part.trim().split('@');
    if (key) m.set(key.trim(), at.trim());
  }
  return m;
}
export const formatTicks = (m) => [...m].map(([k, at]) => (at ? `${k}@${at}` : k)).join(', ');

// done, due (its time has come and it isn't ticked) or later. `now` in minutes after midnight.
// On a past day, what isn't ticked was missed.
export function slotState(slot, ticks, now, past = false) {
  if (ticks.has(slot.key)) return 'done';
  if (past) return 'missed';
  return slot.at == null || now >= slot.at ? 'due' : 'later';
}
