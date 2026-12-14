// Tests for the reach mask in js/roadgraph.js: g.reach, built by buildReach at
// decode time, and the early stop dijkstra takes with it. The point of the mask
// is that ONE wanted node no road leads into must not make a search scan every
// node in the district — without it, dijkstra waits for a node that can never
// be settled and runs to the MAX_LEG_SECONDS cap.
//
// The fixture is a 200-node chain along latitude 44 plus one stub node (200),
// joined to chain node 3 by a ONEWAY_REV segment — traversable stub → node 3
// only, so nothing can ever drive INTO node 200. Every "unreachable target"
// assertion below hangs off that stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePack, ONEWAY_REV } from '../tools/build-roadpack.mjs';
import { decodePack, matrix, matrixRow, path } from '../js/roadgraph.js';

const seg = (from, to, lengthM, opts = {}) => ({
  from, to, lengthM,
  speedKph: opts.speedKph ?? 50,
  flags: opts.flags ?? 0,
  shape: opts.shape ?? [],
});

// Node's Buffer is a view into a larger pool; roadgraph takes typed-array views
// over the buffer it is handed, so it must get an exact-size ArrayBuffer.
function toArrayBuffer(buf){
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

const CHAIN = 200;                       // chain nodes 0..199
const STUB  = 200;                        // the stub node's index
const chainPoint = i => ({ lat: 44.000, lng: -78.000 + i * 0.01 });
// The middle of the stub segment: halfway between chain node 3 (lat 44.000)
// and the stub node (lat 44.005), on the stub node's longitude.
const stubPoint = { lat: 44.0025, lng: -78.000 + 3 * 0.01 };

function buildChainGraph(){
  const nodes = [];
  for(let i = 0; i < CHAIN; i++) nodes.push([chainPoint(i).lat, chainPoint(i).lng]);
  nodes.push([44.005, -78.000 + 3 * 0.01]);              // the stub
  const segments = [];
  for(let i = 0; i < CHAIN - 1; i++) segments.push(seg(i, i + 1, 800));
  segments.push(seg(3, STUB, 556, { flags: ONEWAY_REV })); // stub → node 3 only
  return decodePack(toArrayBuffer(encodePack({
    bbox: { minLat: 43.999, minLng: -78.01, maxLat: 44.006, maxLng: -76.0 },
    nodes, segments,
  })));
}

test('decode marks the chain drivable and the stub not', () => {
  const g = buildChainGraph();
  assert.ok(g.reach instanceof Uint8Array, 'g.reach is a Uint8Array');
  assert.equal(g.reach.length, 201);
  assert.equal(g.reach[0], 1);
  assert.equal(g.reach[199], 1);
  assert.equal(g.reach[200], 0);
});

test('matrixRow prices the chain target, gives up on the stub, and stops early', () => {
  const g = buildChainGraph();
  const row = matrixRow(g, chainPoint(0), [chainPoint(5), stubPoint]);
  assert.equal(row.snapped, true);
  assert.ok(Number.isFinite(row.T[0]), 'chain target must be reachable');
  assert.ok(Number.isFinite(row.D[0]));
  assert.equal(row.T[1], Infinity, 'nothing can drive into the stub');
  assert.equal(row.D[1], Infinity);
  // Before the reach mask this was ~200: the search waited for node 200, which
  // is never settled, and ran the whole chain.
  assert.ok(g._scratch.settled < 20, `settled ${g._scratch.settled} nodes`);
});

test('matrix prices stub → chain but never chain → stub', () => {
  const g = buildChainGraph();
  const { D, T, snapped } = matrix(g, [stubPoint, chainPoint(5)]);
  assert.deepEqual(snapped, [true, true]);
  assert.ok(Number.isFinite(T[0][1]), 'stub → chain is drivable');
  assert.ok(Number.isFinite(D[0][1]));
  assert.equal(T[1][0], Infinity, 'chain → stub cannot be driven into');
  assert.equal(D[1][0], Infinity);
  assert.equal(T[0][0], 0);
  assert.equal(T[1][1], 0);
});

test('path to the stub is empty and the search stops early', () => {
  const g = buildChainGraph();
  assert.deepEqual(path(g, chainPoint(0), stubPoint), []);
  assert.ok(g._scratch.settled < 20, `settled ${g._scratch.settled} nodes`);
});

test('a graph no seed can take half of gets no mask, and still routes', () => {
  // Four separate two-way pairs: every candidate seed sees only its own pair
  // (2 of 8 nodes), so no seed reaches more than half and g.reach stays null.
  const nodes = [];
  const segments = [];
  for(let p = 0; p < 4; p++){
    const lat = 44.000 + p * 0.010;
    nodes.push([lat, -78.000], [lat, -77.990]);
    segments.push(seg(p * 2, p * 2 + 1, 800));
  }
  const g = decodePack(toArrayBuffer(encodePack({
    bbox: { minLat: 43.99, minLng: -78.01, maxLat: 44.04, maxLng: -77.98 },
    nodes, segments,
  })));
  assert.equal(g.reach, null);
  const m = matrix(g, [
    { lat: nodes[0][0], lng: nodes[0][1] },
    { lat: nodes[1][0], lng: nodes[1][1] },
  ]);
  assert.ok(Number.isFinite(m.T[0][1]), 'a pair still routes');
});