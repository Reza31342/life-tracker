import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlanInput as p, layoutBlocks, nextFree, hourSpan, toMin, toHHMM, showRange } from '../plan.js';

const at = (r) => (r.start ? `${r.start}-${r.end} ${r.title}` : `todo ${r.title}`);

test('typed plan lines: ranges', () => {
  assert.equal(at(p('12-13 Lecture')), '12:00-13:00 Lecture');
  assert.equal(at(p('12 - 13 Lecture')), '12:00-13:00 Lecture');
  assert.equal(at(p('9:30–11 Gym')), '09:30-11:00 Gym');
  assert.equal(at(p('9.30-11.15 Gym')), '09:30-11:15 Gym');
  assert.equal(at(p('14:00-16:30 Write the intro')), '14:00-16:30 Write the intro');
  assert.equal(at(p('3-4 Yoga')), '15:00-16:00 Yoga');
  assert.equal(at(p('1-2:30 Lunch with Ali')), '13:00-14:30 Lunch with Ali');
  assert.equal(at(p('3-4am Feed the baby')), '03:00-04:00 Feed the baby');
  assert.equal(at(p('3-4pm Yoga')), '15:00-16:00 Yoga');
  assert.equal(at(p('11-1 Seminar')), '11:00-13:00 Seminar');
  assert.equal(at(p('11-1pm Seminar')), '11:00-13:00 Seminar');
  assert.equal(at(p('10am-12pm Lab')), '10:00-12:00 Lab');
  assert.equal(at(p('22-24 Read')), '22:00-24:00 Read');
  assert.equal(at(p('9 to 10 Standup')), '09:00-10:00 Standup');
  assert.equal(at(p('18-19 Dinner')), '18:00-19:00 Dinner');
});

test('typed plan lines: one time means one hour', () => {
  assert.equal(at(p('14:00 Call mom')), '14:00-15:00 Call mom');
  assert.equal(at(p('9am Gym')), '09:00-10:00 Gym');
  assert.equal(at(p('9 am Gym')), '09:00-10:00 Gym');
  assert.equal(at(p('16h Meeting')), '16:00-17:00 Meeting');
  assert.equal(at(p('at 7:30 Run')), '07:30-08:30 Run');
  assert.equal(at(p('23:30 Sleep')), '23:30-24:00 Sleep');
});

test('typed plan lines: plain to-dos stay plain', () => {
  assert.equal(at(p('Buy milk')), 'todo Buy milk');
  assert.equal(at(p('3 emails to answer')), 'todo 3 emails to answer');
  assert.equal(at(p('2 papers')), 'todo 2 papers');
  assert.equal(at(p('  Call   the bank  ')), 'todo Call the bank');
  assert.equal(at(p('25-26 nonsense')), 'todo 25-26 nonsense');
  assert.equal(at(p('13-12 backwards')), 'todo 13-12 backwards');
  assert.equal(at(p('12-13')), 'todo 12-13', 'a time alone is not a plan item with a title');
});

test('overlapping blocks get columns', () => {
  const L = layoutBlocks([
    { id: 'a', s: 540, e: 600 }, { id: 'b', s: 570, e: 660 }, { id: 'c', s: 600, e: 630 }, { id: 'd', s: 700, e: 760 },
  ]);
  assert.deepEqual(L.get('a'), { col: 0, cols: 2 });
  assert.deepEqual(L.get('b'), { col: 1, cols: 2 });
  assert.deepEqual(L.get('c'), { col: 0, cols: 2 }, 'c reuses the column a left');
  assert.deepEqual(L.get('d'), { col: 0, cols: 1 }, 'a later block on its own is full width');
});

test('next free slot, hours shown, clock helpers', () => {
  const busy = [{ s: 600, e: 660 }, { s: 660, e: 720 }];
  assert.equal(nextFree(busy, 590, 60), 720);
  assert.equal(nextFree(busy, 541, 30), 555);
  assert.equal(nextFree([], 1430, 60), 1380, 'never past midnight');
  assert.deepEqual(hourSpan([]), { from: 420, to: 1440 });
  assert.deepEqual(hourSpan([{ s: 330, e: 400 }]), { from: 300, to: 1440 });
  assert.equal(toMin('24:00'), 1440);
  assert.equal(toMin('9:75'), null);
  assert.equal(toHHMM(570), '09:30');
  assert.equal(showRange({ start: '09:00', end: '10:30' }), '9:00–10:30');
});
