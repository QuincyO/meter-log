// Tests for the ASYNC side of js/roadgraph.js: decodePackAsync and
// matrixAsync must hand control back to the event loop while they work, yet
// produce byte-for-byte what the sync decodePack and matrix produce. The
// fixture is the same 2×3 lattice plus the marooned pair as
// tests/roadgraph.test.mjs, encoded through the real writer once and decoded
// many times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePack } from '../tools/build-roadpack.mjs';
import {
  decodePack, decodePackAsync, matrix, matrixAsync, makePause,
} from '../js/roadgraph.js';

//
//   3 ── 4 ── 5      lat 44.010
//   │    │    │
//   0 ── 1 ── 2      lat 44.000
//  -78.0 -77.99 -77.98
//
const LNG = [-78.000, -77.990, -77.980];
const LAT = [44.000, 44.010];
const STEP_LNG_M = 799.9;
const STEP_LAT_M = 1111.9;

const NODES = [
  [LAT[0], LNG[0]], [LAT[0], LNG[1]], [LAT[0], LNG[2]],
  [LAT[1], LNG[0]], [LAT[1], LNG[1]], [LAT[1], LNG[2]],
  [44.050, -77.900], [44.050, -77.890],           // the marooned pair
];

const seg = (from, to, lengthM, opts = {}) => ({
  from, to, lengthM,
  speedKph: opts.speedKph ?? 50,
  flags: opts.flags ?? 0,
  shape: opts.shape ?? [],
});

// One encoded pack for the whole file. Node's Buffer is a view into a larger
// pool; roadgraph takes typed-array views over the buffer it is handed, so it
// must get an exact-size ArrayBuffer — toArrayBuffer makes a fresh copy each
// call, so the two decodes below really are independent.
const PACK = encodePack({
  bbox: { minLat: 43.99, minLng: -78.01, maxLat: 44.06, maxLng: -77.88 },
  nodes: NODES,
  segments: [
    seg(0, 1, STEP_LNG_M),
    seg(1, 2, STEP_LNG_M),
    seg(3, 4, STEP_LNG_M),
    seg(4, 5, STEP_LNG_M),
    seg(0, 3, STEP_LAT_M),
    seg(1, 4, STEP_LAT_M),
    seg(2, 5, STEP_LAT_M),
    seg(6, 7, STEP_LNG_M),                           // unreachable island
  ],
});

function toArrayBuffer(buf){
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

// Five coordinates sitting exactly on lattice nodes 0..4.
const COORDS = [
  { lat: LAT[0], lng: LNG[0] },   // node 0
  { lat: LAT[0], lng: LNG[1] },   // node 1
  { lat: LAT[0], lng: LNG[2] },   // node 2
  { lat: LAT[1], lng: LNG[0] },   // node 3
  { lat: LAT[1], lng: LNG[1] },   // node 4
];

test('decodePackAsync gives the same graph as decodePack', async () => {
  const gSync = decodePack(toArrayBuffer(PACK));
  const gAsync = await decodePackAsync(toArrayBuffer(PACK));
  assert.equal(gAsync.nodeCount, gSync.nodeCount);
  assert.equal(gAsync.segCount, gSync.segCount);
  assert.deepEqual(gAsync.adjOff, gSync.adjOff);
  assert.deepEqual(gAsync.adjTo, gSync.adjTo);
  assert.deepEqual(gAsync.adjSeg, gSync.adjSeg);
  assert.deepEqual(gAsync.grid.cellOff, gSync.grid.cellOff);
  assert.deepEqual(gAsync.grid.cellSeg, gSync.grid.cellSeg);
  assert.deepEqual(gAsync.reach, gSync.reach);
});

test('matrixAsync deep-equals matrix', async () => {
  const g = decodePack(toArrayBuffer(PACK));
  const sync = matrix(g, COORDS);
  const async = await matrixAsync(g, COORDS);
  assert.deepEqual(async.snapped, sync.snapped);
  assert.deepEqual(async.D, sync.D);
  assert.deepEqual(async.T, sync.T);
});

test('the async paths call pause while they work', async () => {
  let n = 0;
  const pause = async () => { n++; };
  const g = decodePack(toArrayBuffer(PACK));
  await matrixAsync(g, COORDS, pause);
  assert.ok(n >= 5, `matrixAsync called pause ${n} times, wanted ≥ 5`);
  n = 0;
  await decodePackAsync(toArrayBuffer(PACK), pause);
  assert.ok(n >= 4, `decodePackAsync called pause ${n} times, wanted ≥ 4`);
});

test('makePause(0) yields a real task every call', async () => {
  const pause = makePause(0);
  let fired = false;
  setTimeout(() => { fired = true; }, 0);
  await pause();
  await pause();
  assert.ok(fired, 'pause never handed control to the event loop');
});

test('makePause(1e9) resolves without the timer firing first', async () => {
  const pause = makePause(1e9);
  let fired = false;
  setTimeout(() => { fired = true; }, 0);
  await pause();
  assert.equal(fired, false, 'pause yielded to the event loop despite the huge budget');
});

test('decodePackAsync rejects with the same error decodePack throws', async () => {
  const badMagic = Buffer.from(PACK);
  badMagic[0] = 0x58;                                  // 'X'
  await assert.rejects(() => decodePackAsync(toArrayBuffer(badMagic)), /bad magic/);
});
// HOW makePause yields is load-bearing. scheduler.yield() queues its
// continuation AHEAD of ordinary tasks: a decode yielding through it let taps
// in but ran no timer, IndexedDB callback or fetch response for the whole
// decode (3.2 s at 4x CPU throttle on the real district). A background-priority
// task lets everything else go first.
test('makePause yields through a background-priority task, never scheduler.yield', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  const priorities = [];
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, writable: true, value: {
    postTask(fn, opts){ priorities.push(opts && opts.priority); return Promise.resolve().then(fn); },
    yield(){ throw new Error('scheduler.yield starves timers and IndexedDB; do not use it here'); },
  } });
  try {
    const pause = makePause(0);
    await pause();
    await pause();
    assert.deepEqual(priorities, ['background', 'background']);
  } finally {
    if(had) Object.defineProperty(globalThis, 'scheduler', had);
    else delete globalThis.scheduler;
  }
});
