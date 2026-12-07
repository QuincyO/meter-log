// The nightly auto-close (Code.gs autoCloseOpenDays): installers forget End of
// day, so every past day with printable stops and no Tracker row is closed —
// Tracker + Timing written, marked in the notes, metrics refreshed once per
// installer — without the boat side effects endOfDay has. Code.gs can't be
// imported, so — like worklist-inbox.test.mjs — the real source is evaluated
// over an in-memory spreadsheet with the Apps Script surface stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CODE = readFileSync(join(ROOT, 'Code.gs'), 'utf8');

function fakeSheet(grid){
  const width = () => Math.max(0, ...grid.map(r => r.length));
  const range = (row, col, nr = 1, nc = 1) => ({
    getValues: () => grid.slice(row - 1, row - 1 + nr)
      .map(r => Array.from({ length: nc }, (_, i) => r[col - 1 + i] ?? '')),
    setValues: vals => vals.forEach((v, i) => {
      const r = grid[row - 1 + i] || (grid[row - 1 + i] = []);
      v.forEach((cell, j) => { r[col - 1 + j] = cell; });
    }),
    setValue: v => { (grid[row - 1] || (grid[row - 1] = []))[col - 1] = v; },
    clearContent(){}, setNumberFormat(){}, setFontWeight(){},
  });
  return {
    grid,
    getLastRow: () => grid.length,
    getLastColumn: () => width(),
    getMaxRows: () => grid.length + 100,
    appendRow: r => { grid.push(r.slice()); },
    deleteRow: n => { grid.splice(n - 1, 1); },
    deleteRows: (start, n) => { grid.splice(start - 1, n); },
    setFrozenRows(){},
    getDataRange: () => range(1, 1, grid.length, width()),
    getRange: (a, b, c, d) => typeof a === 'string' ? range(2, 1) : range(a, b, c, d),
  };
}

// Dates relative to the real clock: the spine computes "today" itself.
const iso = d => new Date(d).toISOString();
const dayOffset = n => iso(Date.now() + n * 86400000).slice(0, 10);
const TODAY = dayOffset(0), YDAY = dayOffset(-1), D2 = dayOffset(-2), OLD = dayOffset(-40);

function spine(tabs){
  const sheets = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet([])),
  };
  const locks = { taken: 0 }, metrics = [];
  const api = new Function('SpreadsheetApp', 'Utilities', 'Session', 'PropertiesService',
    'UrlFetchApp', 'LockService', 'ContentService', 'ScriptApp', 'CacheService', 'Logger', 'METRICS', `
    ${CODE}
    // Lifetime metrics have their own tests; here only WHEN they're refreshed matters.
    function refreshInstallerMetrics(h, name) { METRICS.push([h, name]); }
    return { autoCloseOpenDays, AUTO_CLOSE_NOTE, STOPS_HEADERS, TRACKER_HEADERS, TIMING_HEADERS,
      DAYS_HEADERS, DOWNTIME_HEADERS, TEAMS_HEADERS, EMPLOYEES_HEADERS, BOATDAYS_HEADERS };
  `)(
    { getActiveSpreadsheet: () => ss, flush(){} },
    { formatDate: (d, tz, fmt) => fmt === 'yyyy-MM-dd' ? iso(d).slice(0, 10)
        : iso(d).slice(0, 10) + ' ' + iso(d).slice(11, 19) },
    {}, {}, {},
    { getScriptLock: () => ({ tryLock: () => { locks.taken++; return true; }, releaseLock(){} }) },
    {}, {}, { getScriptCache: () => null }, { log(){} }, metrics);
  const H = {
    Employees: api.EMPLOYEES_HEADERS, Teams: api.TEAMS_HEADERS, Stops: api.STOPS_HEADERS,
    Downtime: api.DOWNTIME_HEADERS, Tracker: api.TRACKER_HEADERS, Timing: api.TIMING_HEADERS,
    Days: api.DAYS_HEADERS, BoatDays: api.BOATDAYS_HEADERS,
  };
  for(const [name, headers] of Object.entries(H)){
    sheets[name] = fakeSheet([headers.slice(), ...(tabs[name] || []).map(rec => headers.map(h => rec[h] ?? ''))]);
  }
  const read = name => {
    const [head, ...body] = sheets[name].grid;
    return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  };
  return { ...api, sheets, read, locks, metrics };
}

const EMPS = [
  { hNumber: 'H100', firstName: 'Ann', lastName: 'Example' },
  { hNumber: 'H200', firstName: 'Bob', lastName: 'Other' },
];
let seq = 0;
const stop = (installer, date, time, status = 'INSTALLED', extra = {}) =>
  ({ id: 's' + (++seq), timestamp: `${date} ${time}`, installer, workOrderId: String(900000 + seq),
     status, workType: 'land', ...extra });

test('an open past day is closed once, with its counts and the auto-close note', () => {
  const s = spine({ Employees: EMPS, Stops: [
    stop('Ann Example', YDAY, '09:00:00'),
    stop('Ann Example', YDAY, '09:40:00', 'UTI'),
    stop('Ann Example', YDAY, '10:15:00'),
  ] });
  const res = s.autoCloseOpenDays();
  assert.deepEqual(res.closed, [`${YDAY} Ann Example`]);
  assert.equal(res.remaining, 0);
  const t = s.read('Tracker');
  assert.equal(t.length, 1);
  assert.equal(t[0].date, YDAY);
  assert.equal(t[0].installer, 'Ann Example');
  assert.equal(t[0].installed, 2);
  assert.equal(t[0].uti, 1);
  assert.equal(t[0].notes, s.AUTO_CLOSE_NOTE);
  assert.equal(t[0].workType, 'land');
  assert.ok(s.read('Timing').length >= 2, 'the WO→WO gaps are written like a real close');

  const again = s.autoCloseOpenDays();
  assert.deepEqual(again.closed, [], 'a closed day is never closed twice');
  assert.equal(s.read('Tracker').length, 1);
});

test('today, DONE-only days and already-closed days are left alone', () => {
  const s = spine({ Employees: EMPS,
    Stops: [
      stop('Ann Example', TODAY, '09:00:00'),                 // still being worked
      stop('Bob Other', YDAY, '09:00:00', 'DONE'),            // coordinates-only marker
      stop('Ann Example', D2, '09:00:00'),                    // closed by hand
    ],
    Tracker: [{ date: D2, installer: 'Ann Example', installed: 1, uti: 0, visited: 0,
                unaccounted: 0, notes: 'closed on the phone' }],
  });
  const res = s.autoCloseOpenDays();
  assert.deepEqual(res.closed, []);
  assert.deepEqual(res.rebuilt, [], 'the hand-closed day still matches its stops');
  const t = s.read('Tracker');
  assert.equal(t.length, 1);
  assert.equal(t[0].notes, 'closed on the phone');
});

test('oldest first, every installer, and metrics refreshed once per installer', () => {
  const s = spine({ Employees: EMPS, Stops: [
    stop('Bob Other', YDAY, '09:00:00'),
    stop('Ann Example', YDAY, '09:00:00'),
    stop('Ann Example', OLD, '09:00:00'),
    stop('Ann Example', D2, '11:00:00', 'VISITED'),
  ] });
  const res = s.autoCloseOpenDays();
  assert.deepEqual(res.closed, [`${OLD} Ann Example`, `${D2} Ann Example`,
    `${YDAY} Ann Example`, `${YDAY} Bob Other`]);
  assert.deepEqual(s.metrics.sort(), [['H100', 'Ann Example'], ['H200', 'Bob Other']]);
  assert.ok(s.locks.taken >= 4, 'the lock is taken per day, not once for the whole run');
});

test('a stop name with stray spaces closes once, not every night', () => {
  const s = spine({ Employees: EMPS, Stops: [stop('Ann Example ', YDAY, '09:00:00')] });
  assert.equal(s.autoCloseOpenDays().closed.length, 1);
  assert.equal(s.autoCloseOpenDays().closed.length, 0);
});

test('an installer who is not on the roster is still closed, by the logged name', () => {
  const s = spine({ Employees: EMPS, Stops: [stop('Walk In', YDAY, '09:00:00')] });
  assert.deepEqual(s.autoCloseOpenDays().closed, [`${YDAY} Walk In`]);
  assert.equal(s.read('Tracker')[0].installer, 'Walk In');
  assert.deepEqual(s.metrics, [], 'no H number, no metrics row');
});

test('a boat day closes without touching BoatDays or the Days dispatch numbers', () => {
  const s = spine({ Employees: EMPS,
    Teams: [{ id: 't1', boatNumber: '11', memberLetters: '{"H100":"A","H200":"A"}', type: 'boat' }],
    Stops: [stop('Ann Example', OLD, '09:00:00', 'INSTALLED', { workType: '' })],
  });
  assert.equal(s.autoCloseOpenDays().closed.length, 1);
  assert.equal(s.read('Tracker')[0].workType, 'boat');
  assert.deepEqual(s.read('BoatDays'), [], "today's crew must never overwrite an old day's record");
  assert.deepEqual(s.read('Days'), []);
});

test('a recent closed day whose stops arrived late is rebuilt, keeping its note', () => {
  const s = spine({ Employees: EMPS,
    Stops: [stop('Ann Example', YDAY, '09:00:00'), stop('Ann Example', YDAY, '10:00:00')],
    Tracker: [{ date: YDAY, installer: 'Ann Example', installed: 1, uti: 0, visited: 0,
                unaccounted: 0, notes: 'closed on the phone', workType: 'land' }],
  });
  const res = s.autoCloseOpenDays();
  assert.deepEqual(res.closed, []);
  assert.deepEqual(res.rebuilt, [`${YDAY} Ann Example`]);
  const t = s.read('Tracker');
  assert.equal(t.length, 1);
  assert.equal(t[0].installed, 2);
  assert.equal(t[0].notes, 'closed on the phone');
});

test('an old closed day is not re-checked', () => {
  const s = spine({ Employees: EMPS,
    Stops: [stop('Ann Example', OLD, '09:00:00'), stop('Ann Example', OLD, '10:00:00')],
    Tracker: [{ date: OLD, installer: 'Ann Example', installed: 1, notes: 'x' }],
  });
  const res = s.autoCloseOpenDays();
  assert.deepEqual(res.rebuilt, []);
  assert.equal(s.read('Tracker')[0].installed, 1);
});

test('the nightly trigger is wired to the job at midnight Toronto', () => {
  const fn = CODE.match(/function createAutoCloseTrigger\(\) \{[\s\S]*?\n\}/)[0];
  assert.match(fn, /getHandlerFunction\(\) === 'autoCloseOpenDaysJob'\) ScriptApp\.deleteTrigger/);
  assert.match(fn, /newTrigger\('autoCloseOpenDaysJob'\)\s*\.timeBased\(\)\.atHour\(0\)\.everyDays\(1\)\.inTimezone\(TIMEZONE\)/);
  assert.doesNotMatch(CODE, /case 'autoCloseOpenDays'/, 'editor/trigger only — never a doPost action');
});

test('auto-close never calls endOfDay (which would snapshot BoatDays)', () => {
  const body = CODE.match(/function autoCloseDay\([\s\S]*?\n\}/)[0];
  assert.doesNotMatch(body, /endOfDay\(|recordBoatDay|updateBoatDispatch/);
});
