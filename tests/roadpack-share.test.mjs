// ── shareInFlight: one read + one decode per district ────────────────────────
// loadGraph used to have no guard: a pack is tens of megabytes, reading it from
// IndexedDB takes seconds on a phone and decoding takes about half a second on a
// PC and several on a phone, so every caller that arrived while a load was
// running paid for the read and the decode again. shareInFlight is the pure
// helper that fixes it — it shares one in-flight promise per key and clears the
// entry when that promise settles, resolved OR rejected, so a failure is never
// cached. These tests pin its contract; the source checks at the bottom pin the
// skew-guarded decode and the three loadGraph lines drive-eta-road-data.test.mjs
// matches by regex, so a well-meaning edit that breaks either fails here first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shareInFlight } from '../js/roadpack.js';

test('two callers for the same key while one is pending run it once', async () => {
  const map = new Map();
  let runs = 0;
  let release;
  const gate = new Promise(res => { release = res; });
  const run = () => { runs++; return gate; };
  const p1 = shareInFlight(map, 'k', run);
  const p2 = shareInFlight(map, 'k', run);
  assert.equal(p1, p2, 'the second caller gets the very same promise');
  assert.equal(runs, 1, 'run is called once, not twice');
  assert.equal(map.size, 1, 'one entry while in flight');
  release('value');
  assert.equal(await p1, 'value');
  assert.equal(await p2, 'value');
});

test('after it settles the entry is gone and the next call runs again', async () => {
  const map = new Map();
  let runs = 0;
  const run = async () => { runs++; return runs; };
  assert.equal(await shareInFlight(map, 'k', run), 1);
  assert.equal(map.size, 0, 'a resolved entry is removed');
  assert.equal(await shareInFlight(map, 'k', run), 2);
  assert.equal(runs, 2, 'the next caller runs again — success is not cached either');
});

test('a rejected run rejects every waiter and is not cached', async () => {
  const map = new Map();
  let runs = 0;
  const run = () => { runs++; return Promise.reject(new Error('boom')); };
  const [r1, r2] = await Promise.allSettled([
    shareInFlight(map, 'k', run),
    shareInFlight(map, 'k', run),
  ]);
  assert.equal(r1.status, 'rejected');
  assert.equal(r2.status, 'rejected');
  assert.equal(r1.reason.message, 'boom');
  assert.equal(r2.reason.message, 'boom', 'both waiters see the same failure');
  assert.equal(runs, 1, 'the failing run was shared, not run twice');
  assert.equal(map.size, 0, 'a failure leaves nothing in the map');
  // A failure is not cached: the next caller runs again, and this time succeeds.
  assert.equal(await shareInFlight(map, 'k', async () => 'fine'), 'fine');
});

test('two different keys run independently', async () => {
  const map = new Map();
  const order = [];
  let releaseA, releaseB;
  const gateA = new Promise(res => { releaseA = res; });
  const gateB = new Promise(res => { releaseB = res; });
  const pa = shareInFlight(map, 'a', () => { order.push('A'); return gateA; });
  const pb = shareInFlight(map, 'b', () => { order.push('B'); return gateB; });
  assert.equal(map.size, 2, 'each key has its own entry');
  releaseA('A done');
  releaseB('B done');
  assert.equal(await pa, 'A done');
  assert.equal(await pb, 'B done');
  assert.deepEqual(order, ['A', 'B'], 'neither key ran the other');
  assert.equal(map.size, 0);
});

test('a run that throws synchronously rejects and leaves the map empty', async () => {
  const map = new Map();
  const p = shareInFlight(map, 'k', () => { throw new Error('sync boom'); });
  assert.ok(p instanceof Promise, 'a throw becomes a rejection, not a synchronous throw');
  await assert.rejects(p, /sync boom/);
  assert.equal(map.size, 0, 'nothing is stored when run throws synchronously');
  // The map is still usable afterwards.
  assert.equal(await shareInFlight(map, 'k', async () => 'ok'), 'ok');
});

test('roadpack.js keeps the pinned decode and loadGraph lines', () => {
  const src = readFileSync(new URL('../js/roadpack.js', import.meta.url), 'utf8');
  // The skew guard: the async decode is reached through the namespace import +
  // typeof check, never through a named import that could fail to link against
  // an older cached roadgraph.js on a phone.
  assert.ok(src.includes("import * as rg from './roadgraph.js'"));
  assert.ok(src.includes("typeof rg.decodePackAsync === 'function'"));
  // The named import stays: decodePack is still the sync fallback.
  assert.ok(src.includes("import { decodePack, packCovers } from './roadgraph.js';"));
  // The shared load goes through the module-level map.
  assert.ok(src.includes('shareInFlight(loading, id,'));
  // The three lines drive-eta-road-data.test.mjs matches by regex, character
  // for character.
  assert.ok(src.includes('export async function loadGraph(coords, opts){'));
  assert.ok(src.includes('const switchActive = !(opts && opts.switchActive === false);'));
  assert.ok(src.includes('if(switchActive && id !== activePackId()) await setActivePack(id);'));
});