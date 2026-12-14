// ── The stop matrix cache GROWS: two callers, one matrix ────────────────────
// js/route.js stopMatrix used to replace its whole cache on any miss. The
// worklist asks for ALL pending orders and the pace card asks for today's orders
// plus the done ones, so each call threw away the other's matrix and measured
// again — one road search per stop, all day. The cache now keeps every stop it
// has measured on the current graph: a miss measures the UNION of the cached
// coords and the requested ones (capped at STOP_MATRIX_MAX), builds are queued so
// concurrent callers for the same stops measure once, and the truck's origin row
// is memoized between re-anchors.
//
// The lattice is the same 2×3 grid tests/drive-eta-road-data.test.mjs uses,
// built through the REAL writer so a format change breaks these tests rather
// than the field:
//
//   3 ── 4 ── 5      lat 44.010
//   │    │    │
//   0 ── 1 ── 2      lat 44.000
//  -78.0 -77.99 -77.98
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodePack } from '../tools/build-roadpack.mjs';
import { decodePack, matrix } from '../js/roadgraph.js';
import { stopMatrix, travelCacheStats, resetTravelCache } from '../js/route.js';

const LNG = [-78.000, -77.990, -77.980];
const LAT = [44.000, 44.010];
const STEP_LNG_M = 799.9, STEP_LAT_M = 1111.9;
const NODES = [
  [LAT[0], LNG[0]], [LAT[0], LNG[1]], [LAT[0], LNG[2]],
  [LAT[1], LNG[0]], [LAT[1], LNG[1]], [LAT[1], LNG[2]],
];
const seg = (from, to, lengthM, opts = {}) => ({
  from, to, lengthM, speedKph: opts.speedKph ?? 50, flags: opts.flags ?? 0, shape: [],
});
const toArrayBuffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

function buildGraph({ s0Flags = 0 } = {}){
  return decodePack(toArrayBuffer(encodePack({
    bbox: { minLat: 43.99, minLng: -78.01, maxLat: 44.02, maxLng: -77.97 },
    nodes: NODES,
    segments: [
      seg(0, 1, STEP_LNG_M, { flags: s0Flags }),
      seg(1, 2, STEP_LNG_M),
      seg(3, 4, STEP_LNG_M),
      seg(4, 5, STEP_LNG_M),
      seg(0, 3, STEP_LAT_M),
      seg(1, 4, STEP_LAT_M),
      seg(2, 5, STEP_LAT_M),
    ],
  })));
}
const at = i => ({ lat: NODES[i][0], lng: NODES[i][1] });

// The two callers' stop sets: A is the south row, B overlaps it at node 1 and
// reaches across to the north-east corner.
const A = [at(0), at(1), at(2)];
const B = [at(1), at(5)];

test('the cache grows: a second caller adds stops instead of evicting them', async () => {
  resetTravelCache();
  const g = buildGraph();

  await stopMatrix(g, A);
  assert.equal(travelCacheStats().builds, 1, 'the first ask measures');
  await stopMatrix(g, B);
  assert.equal(travelCacheStats().builds, 2, 'only the new stop is measured');
  assert.equal(travelCacheStats().stops, 4, 'A three plus node 5; node 1 is shared');
  await stopMatrix(g, A);
  await stopMatrix(g, B);
  await stopMatrix(g, A);
  assert.equal(travelCacheStats().builds, 2, 'hits measure nothing');
});

test('cached times equal matrix times, for every set asked', async () => {
  resetTravelCache();
  const g = buildGraph();
  await stopMatrix(g, A);
  await stopMatrix(g, B);
  await stopMatrix(g, A);
  await stopMatrix(g, B);
  await stopMatrix(g, A);

  // The whole licence for a growing cache: whatever set is asked, the cached
  // times are the times matrix() would give, read through the returned index
  // mapping. If these ever disagreed, the ETAs would depend on which caller
  // measured last — the worst kind of bug to read a field report about.
  for(const X of [A, B]){
    const { cache, at: where } = await stopMatrix(g, X);
    const full = matrix(g, X);
    for(let i = 0; i < X.length; i++){
      for(let j = 0; j < X.length; j++){
        assert.equal(cache.T[where[i]][where[j]], full.T[i][j],
          `pair ${i},${j} of an ${X.length}-stop set`);
      }
    }
  }
});

test('the miss call itself returns `at` for the requested stops, not the union', async () => {
  resetTravelCache();
  const g = buildGraph();
  const a = await stopMatrix(g, A);
  const b = await stopMatrix(g, B); // a MISS: measures the union A ∪ B
  assert.equal(a.at.length, A.length, 'the first ask maps its own stops');
  assert.equal(b.at.length, B.length,
    'the miss maps the REQUESTED stops, not the whole measured set');
  // Read every cell through each call's OWN returned `at`: if the miss path ever
  // hands back union-sized indexes again, the caller prices ETAs with another
  // stop's time and these cells disagree with matrix() immediately.
  for(const [X, r] of [[A, a], [B, b]]){
    const full = matrix(g, X);
    for(let i = 0; i < X.length; i++){
      for(let j = 0; j < X.length; j++){
        assert.equal(r.cache.T[r.at[i]][r.at[j]], full.T[i][j],
          `pair ${i},${j} read through the miss call's own at`);
      }
    }
  }
});

test('duplicate requested stops map to the one measured index', async () => {
  resetTravelCache();
  const g = buildGraph();
  const d = await stopMatrix(g, [at(0), at(2), at(0)]);
  assert.equal(d.at.length, 3, 'one entry per REQUESTED stop');
  assert.equal(d.at[0], d.at[2], 'the duplicate maps to the same measured index');
  assert.equal(travelCacheStats().stops, 2, 'the duplicate is not measured twice');
});

test('two concurrent callers for the same stops measure once', async () => {
  resetTravelCache();
  const g = buildGraph();
  const [r1, r2] = await Promise.all([stopMatrix(g, A), stopMatrix(g, A)]);
  assert.equal(travelCacheStats().builds, 1, 'the queue serializes, the second is a hit');
  assert.equal(r1.cache, r2.cache, 'one cache, shared');
});

test('a different graph object gets a fresh matrix, not a union', async () => {
  resetTravelCache();
  const g = buildGraph();
  const g2 = buildGraph();
  await stopMatrix(g, A);
  const { cache } = await stopMatrix(g2, B);
  assert.equal(travelCacheStats().stops, 2, 'B alone: a new map rebuilds, it does not grow');
  assert.equal(cache.graph, g2, 'the cache now belongs to the new graph');
});

test('resetTravelCache zeroes the stats', () => {
  resetTravelCache();
  assert.deepEqual(travelCacheStats(), { builds: 0, stops: 0 });
});

test('route.js reaches matrixAsync through the namespace, and awaits the cache', () => {
  resetTravelCache();
  const routeJs = readFileSync(new URL('../js/route.js', import.meta.url), 'utf8');
  assert.ok(routeJs.includes("import * as roadGraphLib from './roadgraph.js'"),
    'the namespace import guards the named one');
  assert.ok(routeJs.includes("typeof roadGraphLib.matrixAsync === 'function'"),
    'the yielding path is a typeof check, not a named import');
  assert.ok(routeJs.includes('await stopMatrix(graph, stops)'),
    'the cache is awaited where it is read');
});