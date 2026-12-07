// Folding a duplicated employee into one (Code.gs mergeEmployees) — Josue
// Vasquez was entered as both E57714 and H628215. History is keyed by display
// name, so only the number-keyed tabs need folding. Evaluated over an in-memory
// spreadsheet, like worklist-inbox.test.mjs.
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
    clearContent: () => { for(let i = 0; i < nr; i++) if(grid[row - 1 + i]) grid[row - 1 + i].fill('', col - 1, col - 1 + nc); },
    setNumberFormat(){}, setFontWeight(){},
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

function spine(tabs){
  const sheets = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet([])),
  };
  const metrics = [];
  const api = new Function('SpreadsheetApp', 'Utilities', 'Session', 'PropertiesService',
    'UrlFetchApp', 'LockService', 'ContentService', 'ScriptApp', 'CacheService', 'Logger', 'METRICS', `
    ${CODE}
    function refreshInstallerMetrics(h, name) { METRICS.push([h, name]); }
    return { mergeEmployees, mergeJosueVasquez, EMPLOYEES_HEADERS, TEAMS_HEADERS, WORKLIST_HEADERS,
      WORKLIST_PLANS_HEADERS, WORKLIST_INBOX_HEADERS, WORKLIST_REMOVED_HEADERS, SITEVISITS_HEADERS,
      INSTALLER_METRICS_HEADERS };
  `)(
    { getActiveSpreadsheet: () => ss, flush(){} },
    { formatDate: () => '2026-12-07 10:00:00' }, {}, {}, {},
    { getScriptLock: () => ({ tryLock: () => true, releaseLock(){} }) },
    {}, {}, { getScriptCache: () => null }, { log(){} }, metrics);
  const H = {
    Employees: api.EMPLOYEES_HEADERS, Teams: api.TEAMS_HEADERS, Worklist: api.WORKLIST_HEADERS,
    WorklistPlans: api.WORKLIST_PLANS_HEADERS, WorklistInbox: api.WORKLIST_INBOX_HEADERS,
    SiteVisits: api.SITEVISITS_HEADERS, InstallerMetrics: api.INSTALLER_METRICS_HEADERS,
  };
  for(const [name, headers] of Object.entries(H)){
    sheets[name] = fakeSheet([headers.slice(), ...(tabs[name] || []).map(rec => headers.map(h => rec[h] ?? ''))]);
  }
  const read = name => {
    if(!sheets[name]) return [];
    const [head, ...body] = sheets[name].grid;
    return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  };
  return { ...api, sheets, read, metrics };
}

const TABS = () => ({
  Employees: [
    { hNumber: 'E57714', firstName: 'Josue', lastName: 'Vasquez', active: true, subName: 'Darren', homeAddress: '1 Old Rd' },
    { hNumber: 'H100', firstName: 'Ann', lastName: 'Example', active: true },
    { hNumber: 'H628215', firstName: 'Josue', lastName: 'Vasquez', active: true, subName: 'Tweedy' },
  ],
  Teams: [
    { id: 't1', memberLetters: '{"E57714":"A","H628215":"A","H100":"A"}', subName: 'Tweedy', type: 'land' },
    { id: 't2', memberLetters: '{"E57714":"B"}', type: 'land' },
  ],
  Worklist: [
    { id: 'w1', installer: 'Josue Vasquez', hNumber: 'E57714', workOrderId: '904475', wlStatus: 'pending', order: 0 },
    { id: 'w2', installer: 'Josue Vasquez', hNumber: 'E57714', workOrderId: '904476', wlStatus: 'done', order: 10 },
    { id: 'w3', installer: 'Josue Vasquez', hNumber: 'H628215', workOrderId: '905000', wlStatus: 'pending', order: 0 },
    { id: 'w4', installer: 'Ann Example', hNumber: 'H100', workOrderId: '906000', wlStatus: 'pending', order: 0 },
  ],
  WorklistPlans: [{ hNumber: 'E57714', target: 25 }, { hNumber: 'H628215', target: 24 }],
  WorklistInbox: [{ id: 'i1', hNumber: 'E57714', workOrderId: '907000' }],
  SiteVisits: [{ id: 'v1', hNumber: 'E57714', installer: 'Josue Vasquez' }],
  InstallerMetrics: [{ hNumber: 'E57714', name: 'Josue Vasquez' }, { hNumber: 'H628215', name: 'Josue Vasquez' }],
});

test('the dropped number is gone from every number-keyed tab; the kept one carries on', () => {
  const s = spine(TABS());
  const res = s.mergeJosueVasquez();
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(res.worklistRemoved.sort(), ['904475', '904476']);
  assert.equal(res.employeeDeleted, true);

  const emps = s.read('Employees');
  assert.deepEqual(emps.map(e => e.hNumber), ['H100', 'H628215']);
  const jose = emps.find(e => e.hNumber === 'H628215');
  assert.equal(jose.subName, 'Tweedy', "the kept row's own values win");
  assert.equal(jose.homeAddress, '1 Old Rd', 'a blank on the kept row is filled from the dropped one');

  const teams = s.read('Teams').map(t => JSON.parse(t.memberLetters));
  assert.deepEqual(teams[0], { H628215: 'A', H100: 'A' });
  assert.deepEqual(teams[1], { H628215: 'B' }, 'a team only the dropped number was on keeps the person');

  assert.deepEqual(s.read('Worklist').map(r => r.id), ['w3', 'w4']);
  assert.deepEqual(s.read('WorklistPlans').map(r => r.hNumber), ['H628215']);
  assert.deepEqual(s.read('InstallerMetrics').map(r => r.hNumber), ['H628215']);
  assert.deepEqual(s.read('WorklistInbox').map(r => r.hNumber), ['H628215']);
  assert.deepEqual(s.read('SiteVisits').map(r => r.hNumber), ['H628215']);
  assert.deepEqual(s.metrics, [['H628215', 'Josue Vasquez']]);
});

test('the deleted pending order is tombstoned under the old number', () => {
  const s = spine(TABS());
  s.mergeJosueVasquez();
  const removed = s.read('WorklistRemoved');
  assert.equal(removed.length, 1, 'the done row needs no tombstone — it is swept nightly anyway');
  assert.equal(removed[0].hNumber, 'E57714');
  assert.equal(removed[0].worklistId, 'w1');
  assert.equal(String(removed[0].workOrderId), '904475');
});

test('different names are refused and nothing changes', () => {
  const tabs = TABS();
  tabs.Employees[0].firstName = 'Jose';
  const s = spine(tabs);
  const before = JSON.stringify(Object.fromEntries(Object.entries(s.sheets).map(([k, v]) => [k, v.grid])));
  const res = s.mergeEmployees('H628215', 'E57714');
  assert.equal(res.ok, false);
  assert.match(res.error, /names differ/);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(s.sheets).map(([k, v]) => [k, v.grid]))), before);
});

test('unknown or identical numbers are refused', () => {
  const s = spine(TABS());
  assert.equal(s.mergeEmployees('H628215', 'H999').ok, false);
  assert.equal(s.mergeEmployees('H628215', 'H628215').ok, false);
  assert.equal(s.mergeEmployees('', 'E57714').ok, false);
});

test('a second run is refused cleanly once the old number is gone', () => {
  const s = spine(TABS());
  assert.equal(s.mergeJosueVasquez().ok, true);
  const again = s.mergeJosueVasquez();
  assert.equal(again.ok, false);
  assert.match(again.error, /E57714 not found/);
});

test('merge is editor-run only — never a doPost action', () => {
  assert.doesNotMatch(CODE, /case 'mergeEmployees'/);
});
