import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChecks, parseTicks, formatTicks, slotState } from '../checks.js';

test('daily checks from the settings text', () => {
  const c = parseChecks('Myo-inositol: noon, night\nVitamin D: Morning 8:30\n\nStretch\nPill: 9pm, 7:15');
  assert.deepEqual(c[0], { name: 'Myo-inositol', slots: [
    { key: 'myo-inositol.noon', label: 'Noon', at: 720 },
    { key: 'myo-inositol.night', label: 'Night', at: 1260 },
  ] });
  assert.deepEqual(c[1].slots, [{ key: 'vitamin-d.morning', label: 'Morning', at: 510 }]);
  assert.deepEqual(c[2], { name: 'Stretch', slots: [{ key: 'stretch', label: '', at: null }] });
  assert.deepEqual(c[3].slots.map((s) => [s.label, s.at]), [['21:00', 1260], ['7:15', 435]]);
  assert.deepEqual(parseChecks('Myo: Noon 12:30, Night 22').at(0).slots.map((s) => [s.key, s.at]), [['myo.noon', 750], ['myo.night', 1320]]);
  assert.deepEqual(parseChecks('Myo: noon, noon').at(0).slots.map((s) => s.key), ['myo.noon', 'myo.noon-2'], 'keys stay unique');
  assert.deepEqual(parseChecks(''), []);
  assert.equal(parseChecks('Omega 3: night')[0].slots[0].key, 'omega-3.night');
});

test('ticks round-trip and states', () => {
  const t = parseTicks('myo-inositol.noon@13:02, myo-inositol.night');
  assert.equal(t.get('myo-inositol.noon'), '13:02');
  assert.equal(t.get('myo-inositol.night'), '');
  assert.equal(formatTicks(t), 'myo-inositol.noon@13:02, myo-inositol.night');
  assert.equal(parseTicks('').size, 0);
  const noon = { key: 'm.noon', at: 720 };
  assert.equal(slotState(noon, new Map(), 700), 'later');
  assert.equal(slotState(noon, new Map(), 720), 'due');
  assert.equal(slotState(noon, new Map([['m.noon', '12:05']]), 800), 'done');
  assert.equal(slotState({ key: 's', at: null }, new Map(), 0), 'due', 'no time: due all day');
});

test('a past day: what was not ticked was missed', () => {
  const noon = { key: 'm.noon', at: 720 };
  assert.equal(slotState(noon, new Map(), 100, true), 'missed');
  assert.equal(slotState(noon, new Map([['m.noon', '']]), 100, true), 'done');
});
