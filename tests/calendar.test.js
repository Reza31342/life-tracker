import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRepeat, formatRepeat, occursOn, expand, monthGrid, shiftMonth, weekday, describeRepeat,
  timeRange, cleanTime, monthTitle, byTime, addDays,
  monthDays, weekDays, weekTitle, firstWords, parseDayColors, serializeDayColors,
} from '../calendar.js';

test('weekday: 2026-12-01 is a Tuesday, Monday is 1 and Sunday 7', () => {
  assert.equal(weekday('2026-12-01'), 2);
  assert.equal(weekday('2026-12-06'), 7);
  assert.equal(weekday('2026-12-07'), 1);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-28', 1), '2027-03-29'); // daylight saving change doesn't matter
});

test('repeat rules read and write back', () => {
  const pr = (x) => { const r = parseRepeat(x); return { freq: r.freq, days: r.days }; };
  assert.deepEqual(pr('weekly:3,1,3'), { freq: 'weekly', days: [1, 3] });
  assert.deepEqual(pr(''), { freq: 'none', days: [] });
  assert.deepEqual(pr('every tuesday'), { freq: 'none', days: [] });
  assert.equal(formatRepeat({ freq: 'biweekly', days: [4, 2] }), 'biweekly:2,4');
  assert.equal(formatRepeat({ freq: 'none' }), '');
});

test('a one-time entry happens on its day only', () => {
  const e = { date: '2026-12-10', repeat: '' };
  assert.ok(occursOn(e, '2026-12-10'));
  assert.ok(!occursOn(e, '2026-12-17'));
  assert.ok(!occursOn({ ...e, deletedAt: '2026-12-01T00:00:00Z' }, '2026-12-10'));
});

test('a weekly class: its weekdays, from its first day until its last, minus skipped dates', () => {
  const lecture = { date: '2026-10-19', repeat: 'weekly:1,3', until: '2027-02-12', skip: '2026-12-23, 2026-12-28' };
  assert.ok(!occursOn(lecture, '2026-10-12')); // before it starts
  assert.ok(occursOn(lecture, '2026-12-07')); // Monday
  assert.ok(occursOn(lecture, '2026-12-09')); // Wednesday
  assert.ok(!occursOn(lecture, '2026-12-08')); // Tuesday
  assert.ok(!occursOn(lecture, '2026-12-23')); // skipped
  assert.ok(!occursOn(lecture, '2026-12-28')); // skipped
  assert.ok(occursOn(lecture, '2027-02-10'));
  assert.ok(!occursOn(lecture, '2027-02-15')); // after it ends
  assert.ok(occursOn({ date: '2026-12-01', repeat: 'weekly' }, '2026-12-08')); // plain weekly: same weekday
});

test('every second week counts from the week it starts', () => {
  const e = { date: '2026-12-02', repeat: 'biweekly:3' };
  assert.ok(occursOn(e, '2026-12-02'));
  assert.ok(!occursOn(e, '2026-12-09'));
  assert.ok(occursOn(e, '2026-12-16'));
  assert.ok(occursOn(e, '2027-01-13'));
});

test('monthly skips months without that day; daily every day', () => {
  const e = { date: '2026-10-31', repeat: 'monthly' };
  assert.ok(occursOn(e, '2026-12-31'));
  assert.ok(!occursOn(e, '2026-11-30'));
  assert.ok(occursOn({ date: '2026-12-01', repeat: 'daily', until: '2026-12-03' }, '2026-12-03'));
  assert.ok(!occursOn({ date: '2026-12-01', repeat: 'daily', until: '2026-12-03' }, '2026-12-04'));
});

test('expand puts entries on their days in a sensible order', () => {
  const entries = [
    { id: 'a', kind: 'class', title: 'Optics', date: '2026-12-01', start: '14:00', repeat: 'weekly' },
    { id: 'b', kind: 'class', title: 'Biophysics', date: '2026-12-01', start: '09:15', repeat: 'weekly' },
    { id: 'c', kind: 'deadline', title: 'Report', date: '2026-12-08' },
    { id: 'd', kind: 'note', title: 'Bring ID', date: '2026-12-08' },
    { id: 'e', kind: 'exam', title: 'Gone', date: '2026-12-08', deletedAt: '2026-12-01T00:00:00Z' },
  ];
  const m = expand(entries, '2026-12-01', '2026-12-31');
  assert.deepEqual(m.get('2026-12-01').map((e) => e.id), ['b', 'a']);
  assert.deepEqual(m.get('2026-12-08').map((e) => e.id), ['d', 'c', 'b', 'a']);
  assert.equal(m.get('2026-12-02'), undefined);
  assert.equal([...m.keys()].length, 5); // the five Tuesdays
  assert.ok(byTime({ kind: 'event', start: '' }, { kind: 'event', start: '08:00' }) < 0);
});

test('month grid starts on Monday and covers six weeks', () => {
  const g = monthGrid('2026-12');
  assert.equal(g.length, 42);
  assert.equal(g[0], '2026-11-30');
  assert.equal(weekday(g[0]), 1);
  assert.ok(g.includes('2026-12-31'));
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(monthTitle('2026-12'), 'December 2026');
});

test('readable repeat and times', () => {
  assert.equal(describeRepeat({ date: '2026-10-19', repeat: 'weekly:1,3', until: '2027-02-12' }), 'Every Mon and Wed until 12 Feb');
  assert.equal(describeRepeat({ date: '2026-12-02', repeat: 'biweekly' }), 'Every 2 weeks on Wed');
  assert.equal(describeRepeat({ date: '2026-12-01', repeat: 'monthly' }), 'Every month on the 1st');
  assert.equal(describeRepeat({ date: '2026-12-22', repeat: 'monthly' }), 'Every month on the 22nd');
  assert.equal(describeRepeat({ date: '2026-12-11', repeat: 'monthly' }), 'Every month on the 11th');
  assert.equal(describeRepeat({ date: '2026-12-01', repeat: '' }), '');
  assert.equal(timeRange({ start: '09:15', end: '10:45' }), '9:15–10:45');
  assert.equal(timeRange({ start: '14:00' }), '14:00');
  assert.equal(timeRange({}), '');
  assert.equal(cleanTime('9'), '09:00');
  assert.equal(cleanTime('9.15'), '09:15');
  assert.equal(cleanTime('1415'), '14:15');
  assert.equal(cleanTime('2:30 pm'), '14:30');
  assert.equal(cleanTime('25:00'), '');
  assert.equal(cleanTime('soon'), '');
});

test('monthDays: only the weeks that touch the month', () => {
  const dec = monthDays('2026-12');
  assert.equal(dec.length, 35); // 30 Nov .. 3 Jan
  assert.equal(dec[0], '2026-11-30');
  assert.equal(dec[34], '2027-01-03');
  assert.equal(monthDays('2021-02').length, 28); // starts on a Monday, 28 days
  assert.equal(monthDays('2026-08').length, 42); // Sat 1st, 31 days
});

test('weekDays and weekTitle', () => {
  assert.deepEqual(weekDays('2026-12-03'), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.equal(weekDays('2026-12-06')[0], '2026-11-30');
  assert.equal(weekTitle('2026-11-30'), '30 Nov – 6 Dec 2026');
  assert.equal(weekTitle('2026-12-07'), '7 – 13 Dec 2026');
  assert.equal(weekTitle('2025-12-29'), '29 Dec 2025 – 4 Jan 2026');
});

test('firstWords: two words, no dangling punctuation', () => {
  assert.equal(firstWords('Prepare a post for the audio Julia sent'), 'Prepare a');
  assert.equal(firstWords('Apply: HU HiWi position'), 'Apply: HU');
  assert.equal(firstWords('Calendar: fix'), 'Calendar: fix');
  assert.equal(firstWords('Payment, rent, etc'), 'Payment, rent');
  assert.equal(firstWords('  Gym  '), 'Gym');
  assert.equal(firstWords(''), '');
});

test('day colours: read leniently, written sorted, empty map is empty', () => {
  assert.deepEqual(parseDayColors('{"2026-12-03":"blue","x":"blue","2026-12-04":"neon"}'), { '2026-12-03': 'blue' });
  assert.deepEqual(parseDayColors('not json'), {});
  assert.deepEqual(parseDayColors('[1]'), {});
  assert.equal(serializeDayColors({ '2026-12-05': 'green', '2026-12-01': 'pink' }), '{"2026-12-01":"pink","2026-12-05":"green"}');
  assert.equal(serializeDayColors({}), '');
});

test('monthly on a fixed day and on the nth weekday', () => {
  assert.deepEqual(parseRepeat('monthly:15'), { freq: 'monthly', days: [], mday: 15, nth: 0, wday: 0 });
  assert.deepEqual(parseRepeat('monthly:1fri'), { freq: 'monthly', days: [], mday: 0, nth: 1, wday: 5 });
  assert.deepEqual(parseRepeat('monthly:lastfri'), { freq: 'monthly', days: [], mday: 0, nth: -1, wday: 5 });
  assert.equal(parseRepeat('monthly:32').freq, 'none');
  assert.equal(parseRepeat('monthly:5fri').freq, 'none');
  assert.equal(formatRepeat({ freq: 'monthly', mday: 15 }), 'monthly:15');
  assert.equal(formatRepeat({ freq: 'monthly', nth: 3, wday: 2 }), 'monthly:3tue');
  assert.equal(formatRepeat({ freq: 'monthly', nth: -1, wday: 5 }), 'monthly:lastfri');
  const fifteenth = { kind: 'event', title: 'Rent', date: '2026-11-01', repeat: 'monthly:15' };
  assert.ok(occursOn(fifteenth, '2026-12-15') && occursOn(fifteenth, '2027-02-15'));
  assert.ok(!occursOn(fifteenth, '2026-12-14'));
  const firstFri = { kind: 'event', title: 'Lab meeting', date: '2026-11-01', repeat: 'monthly:1fri', until: '2027-02-28' };
  assert.ok(occursOn(firstFri, '2026-12-04')); // 4 Dec 2026 is the first Friday
  assert.ok(!occursOn(firstFri, '2026-12-11'));
  assert.ok(occursOn(firstFri, '2027-01-01'));
  assert.ok(!occursOn(firstFri, '2027-03-05')); // after until
  const lastFri = { kind: 'event', title: 'Seminar', date: '2026-11-01', repeat: 'monthly:lastfri' };
  assert.ok(occursOn(lastFri, '2026-12-25') && occursOn(lastFri, '2027-01-29'));
  assert.ok(!occursOn(lastFri, '2026-12-18'));
  assert.equal(describeRepeat(firstFri), 'Every month on the first Friday until 28 Feb');
  assert.equal(describeRepeat(fifteenth), 'Every month on the 15th');
  assert.equal(describeRepeat(lastFri), 'Every month on the last Friday');
});
