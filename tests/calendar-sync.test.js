import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncOnce } from '../sync.js';
import { Store } from '../store.js';
import { TABS } from '../schema.js';
import { MemStorage, buildRaw, fakeApi } from './helpers.js';
import { TEST_KEY } from './gas.js';

const newStore = () => new Store(new MemStorage());
const run = (store, api) => syncOnce(store, { api });
const entry = (over = {}) => ({
  id: 'e1', kind: 'class', title: 'Biophysics lecture', date: '2026-12-01', start: '09:15', end: '10:45',
  repeat: 'weekly:2', until: '2027-02-12', skip: '', place: 'Room 1.201', note: '',
  createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-01T08:00:00Z', updatedBy: 'app', deletedAt: '', ...over,
});
const withoutCalendar = () => { const raw = buildRaw({}); delete raw.calendar; return raw; };
const header = TABS.calendar.cols.map((c) => c[0]);

test('the updated script adds a missing calendar tab with the right column names, then entries sync into it', async () => {
  const { api, sheets } = fakeApi(withoutCalendar());
  const store = newStore();
  store.enqueue('calendar', entry());
  const res = await run(store, api);
  assert.ok(sheets.calendar, 'tab added');
  assert.deepEqual(sheets.calendar.rows()[0], header);
  assert.equal(sheets.calendar.frozen, 1);
  assert.ok(sheets.calendar.bold);
  assert.equal(res.pushed, 1);
  assert.equal(sheets.calendar.rows()[1][2], 'Biophysics lecture');
  assert.equal(sheets.calendar.rows()[1][4], '09:15', 'times stay text');
  assert.ok(store.hasTab('calendar'));
  assert.equal(store.data.outbox.length, 0);
});

test('with a sheet script from before the calendar, everything else syncs and calendar edits wait on the device', async () => {
  const { api, sheets } = fakeApi(withoutCalendar());
  // An older script only knows its five tabs: it never sends (or adds) the calendar tab.
  const old = { ...api, pull: async () => { const tabs = await api.pull(); delete tabs.calendar; return tabs; } };
  delete sheets.calendar;
  const store = newStore();
  store.enqueue('calendar', entry());
  store.enqueue('tasks', {
    id: 't1', title: 'Task', description: '', tags: [], importance: 'Medium', deadline: '', status: 'open',
    claudeDecides: false, sourcePick: '', createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-01T08:00:00Z',
    updatedBy: 'app', doneAt: '', deletedAt: '',
  });
  const res = await run(store, old);
  assert.equal(res.pushed, 1, 'only the task is written');
  assert.equal(sheets.tasks.rows()[1][1], 'Task');
  assert.equal(store.hasTab('calendar'), false);
  assert.equal(store.data.outbox.length, 1, 'the calendar entry waits');
  assert.equal(store.rows('calendar')[0].title, 'Biophysics lecture', 'and is still shown');
  // After the script is updated, the next sync adds the tab and writes the waiting entry.
  const res2 = await run(store, api);
  assert.equal(res2.pushed, 1);
  assert.equal(sheets.calendar.rows()[1][0], 'e1');
  assert.ok(store.hasTab('calendar'));
  assert.equal(store.data.outbox.length, 0);
});

test('a device that never synced on this version shows the calendar as available', () => {
  const store = newStore();
  assert.ok(store.hasTab('calendar'));
});

test('the script refuses tabs starting with "_" and bad column names, and reports its version', () => {
  const { script, sheets } = fakeApi(withoutCalendar());
  const widths = { tasks: 14, _schema: 3 };
  assert.equal(script.post({ key: TEST_KEY, action: 'pull', widths }).ok, false);
  const bad = script.post({ key: TEST_KEY, action: 'pull', widths: { tasks: 14, extra: 2 }, headers: { extra: ['ok', 'Not OK!'] } });
  assert.equal(bad.ok, false);
  assert.equal(sheets.extra, undefined);
  const ping = script.post({ key: TEST_KEY, action: 'ping' });
  assert.equal(ping.version, 2);
  const noHead = script.post({ key: TEST_KEY, action: 'pull', widths: { tasks: 14, later: 3 } });
  assert.equal(noHead.ok, true);
  assert.equal(noHead.tabs.later, undefined, 'a missing tab without column names is just left out');
  assert.equal(sheets.later, undefined);
});

test('a calendar tab made before the tags column still syncs; tags go under the empty header', async () => {
  const raw = buildRaw({});
  raw.calendar = [header.slice(0, -1)]; // the first version of the tab: no "tags" header
  const { api, sheets } = fakeApi(raw);
  const store = newStore();
  store.enqueue('calendar', entry({ kind: 'event', tags: ['uni', 'biophysics'] }));
  const res = await run(store, api);
  assert.equal(res.pushed, 1);
  assert.equal(sheets.calendar.rows()[1][15], 'uni, biophysics');
  const store2 = newStore();
  await run(store2, api);
  assert.deepEqual(store2.rows('calendar')[0].tags, ['uni', 'biophysics'], 'read back');
});

test('a calendar tab with a wrong column name still stops sync', async () => {
  const raw = buildRaw({});
  raw.calendar = [[...header.slice(0, -1), 'labels']];
  const { api } = fakeApi(raw);
  const store = newStore();
  await assert.rejects(() => run(store, api), /column 16 should be "tags"/);
});

test('tasks: the time column is optional in older sheets and round-trips in minutes', async () => {
  const raw = buildRaw({});
  raw.tasks = [TABS.tasks.cols.map((c) => c[0]).slice(0, -1)]; // a sheet from before time_min
  const { api, sheets } = fakeApi(raw);
  const store = newStore();
  store.enqueue('tasks', {
    id: 't9', title: 'Write the intro', description: '', tags: ['thesis'], importance: 'High', deadline: '2026-12-04',
    status: 'open', claudeDecides: false, sourcePick: '', createdAt: '2026-12-02T20:00:00Z', updatedAt: '2026-12-02T20:00:00Z',
    updatedBy: 'app', doneAt: '', deletedAt: '', timeMin: 120,
  });
  await run(store, api);
  assert.equal(sheets.tasks.rows()[1][14], 120, 'a number in the 15th column');
  const store2 = newStore();
  await run(store2, api);
  assert.equal(store2.rows('tasks')[0].timeMin, 120);
});
