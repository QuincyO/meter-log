// ── On-device road routing over a downloaded map pack ────────────────────────
// This module is what makes the PHONE able to measure roads. It does locally
// what a self-hosted OSRM does over HTTP: snap coordinates onto a drivable road
// graph, run shortest paths, and hand back a distance + duration matrix in the
// SAME { D, T } shape osrmMatrix() returns (js/route.js) — metres and minutes,
// Infinity for unreachable — so it drops into optimizeRoute's matrix ladder
// without anything downstream changing.
//
// Pure and DOM-free on purpose (like drive-track.js / route-constraints.js):
// no fetch, no IndexedDB, no globals. js/roadpack.js owns the download and
// storage side; this file only ever sees an ArrayBuffer and coordinates, which
// is what lets tests/roadgraph.test.mjs build a graph by hand.
//
// WHY A CUSTOM FORMAT rather than shipping OSM: an .osm.pbf for one district is
// hundreds of MB and needs a protobuf reader. tools/build-roadpack.mjs distils
// it to the few things routing actually needs — node positions, drivable
// segments with a speed and a oneway bit, and the shape points for drawing —
// which lands a ~150 km district at a few MB.
//
// THE PACK STORES ONLY RAW ARRAYS. The adjacency (CSR), the reach mask and the
// snapping grid are rebuilt at decode time, and leaving them out of the file
// keeps the format small and the writer simple. That rebuild is NOT free any
// more: the district grew from 41k nodes to 856k, and decoding it is about half
// a second on a PC and several on a phone, nearly all of it the grid's two
// passes over every segment. That is why decodePackAsync exists: anything that
// decodes without the user having tapped for it must use the yielding form.

// ── pack format ──────────────────────────────────────────────────────────────
// Little-endian throughout. Header is a fixed 64 bytes; every section after it
// starts 4-byte aligned, in the order listed in SECTIONS below. Coordinates are
// Int32 at 1e6 fixed point (≈11 cm), which is far finer than any GPS fix and
// halves the size of a Float64.
export const PACK_MAGIC   = 'MLRP';
// v2 added the address index (street/place dictionaries + house-number points).
// There is no v1 reader: no pack was ever published, so requiring a rebuild is
// simpler and more honest than carrying a compatibility branch forever. Bump
// this in BOTH this file and tools/build-roadpack.mjs — tests/roadgraph.test.mjs
// builds its fixtures through the real writer, so a one-sided change fails there.
// v3 adds the road-name table (`roadText`/`roadBlob`) and one name id per
// segment (`segName`), which is what turns a drawn path into instructions you
// can read out: without it the router knows the way but cannot name the road.
export const PACK_VERSION = 3;
export const HEADER_BYTES = 64;
export const COORD_SCALE  = 1e6;

// segFlags bits. Neither set = two-way. These are the ONLY directional
// information in the pack; a graph that ignored them would happily route the
// wrong way up a one-way street and return a symmetric matrix where the real
// one is not.
export const ONEWAY_FWD = 1;   // traversable from → to only
export const ONEWAY_REV = 2;   // traversable to → from only

const R_EARTH = 6371008.8;
const D2R     = Math.PI / 180;

// Snapping. A stop farther than this from any drivable road is treated as
// off-network (the caller prices it crow-flies instead of pretending).
export const SNAP_RADIUS_M = 250;
// Target cell size for the snapping grid. ~1 km keeps the candidate list per
// lookup short without making the grid itself large.
const GRID_CELL_M = 1000;
const GRID_MAX    = 512;
// Dijkstra gives up past this. A day's driving is never 4 hours between two
// stops; without a cap, one unreachable island would scan the whole graph once
// per source.
export const MAX_LEG_SECONDS = 4 * 3600;

// ── address normalization ────────────────────────────────────────────────────
// Both sides of the geocoder go through these: the builder normalizes OSM's
// `addr:street` before storing it, and a lookup normalizes what the installer
// typed. They MUST agree, which is why they live here rather than in the tool.

// Suffixes and directions, expanded to their long form so "Main St" and
// "Main Street" collide.
//
// Expansion is POSITIONAL, and the rule is subtler than "last word wins":
//   - A suffix is expanded anywhere EXCEPT the first word. Anchoring it to the
//     final token looks right until you meet rural Ontario, where "Concession
//     Rd 4" and "County Rd 12" put the suffix in the middle and would never
//     have matched the "concession road 4" the builder stored.
//   - Skipping the first word is what keeps "St Andrews Rd" (Saint) from
//     becoming "street andrews road".
//   - Directions expand at ANY position, including the first, so "N Main St"
//     and "North Main Street" collide.
const SUFFIXES = {
  st:'street', str:'street', rd:'road', ave:'avenue', av:'avenue', dr:'drive',
  blvd:'boulevard', blv:'boulevard', cres:'crescent', cr:'crescent', ln:'lane',
  hwy:'highway', ct:'court', crt:'court', pl:'place', ter:'terrace', terr:'terrace',
  trl:'trail', pkwy:'parkway', pky:'parkway', cir:'circle', sq:'square',
  gdns:'gardens', hts:'heights', pt:'point',
};
const DIRECTIONS = {
  n:'north', s:'south', e:'east', w:'west',
  ne:'northeast', nw:'northwest', se:'southeast', sw:'southwest',
  north:'north', south:'south', east:'east', west:'west',
  northeast:'northeast', northwest:'northwest', southeast:'southeast', southwest:'southwest',
};

// "123 Main St" → { num:'123', street:'Main St' }. Deliberately the same regex
// as splitAddr() in js/worklist-address-fill.js — duplicated rather than
// imported to keep this module free of any dependency; the test asserts the two
// stay in step.
export function splitAddress(address){
  const m = String(address || '').trim().match(/^(\d[\w-]*)\s+(.+)$/);
  return m ? { num: m[1], street: m[2] } : { num: '', street: String(address || '').trim() };
}

export function normalizeStreet(street){
  const words = String(street || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  if(!words.length) return '';
  return words.map((w, i) => {
    if(DIRECTIONS[w]) return DIRECTIONS[w];
    if(i > 0 && SUFFIXES[w]) return SUFFIXES[w];
    return w;
  }).join(' ');
}

// House numbers are matched numerically: "123A" and "123" are the same civic
// address for our purposes, and "123-125" takes the low end.
export function houseNumber(raw){
  const m = String(raw || '').match(/\d+/);
  return m ? Number(m[0]) : 0;
}

// ── small helpers ────────────────────────────────────────────────────────────

// Equirectangular metres. Exact enough at district scale (sub-metre over tens
// of km) and much cheaper than haversine, which matters because snapping calls
// it once per candidate sub-segment.
function metresBetween(aLat, aLng, bLat, bLng){
  const midLat = (aLat + bLat) / 2 * D2R;
  const x = (bLng - aLng) * D2R * Math.cos(midLat);
  const y = (bLat - aLat) * D2R;
  return Math.sqrt(x * x + y * y) * R_EARTH;
}

function align4(n){ return (n + 3) & ~3; }

// Why this exists: decodePack and matrix are the two heaviest things the page
// does on the UI thread (a district decode is ~1M segments; a matrix is one
// Dijkstra per stop), and run synchronously they freeze the screen. The async
// twins below (decodePackAsync / matrixAsync) drain the SAME generator bodies
// in chunks; makePause is the chunker they share. A call resolves at once
// unless budgetMs has passed since it last yielded (or since it was made);
// then it yields one real task and restarts its clock. With a budget of 0 it
// yields on every call; with a huge budget it never does.
//
// HOW it yields matters, and scheduler.yield() is the WRONG tool here. Its
// continuation is queued AHEAD of ordinary tasks, so a decode that yields
// through it lets taps and frames in but starves every timer, IndexedDB
// callback and fetch response until the whole decode is over. Measured at 4x
// CPU throttle on the real district: taps handled in 13 ms, but no timer ran
// for 3.2 s. A background-priority task is the opposite: everything else the
// page has queued goes first and the road work takes what is left. setTimeout
// is the fallback where scheduler.postTask does not exist (and in node).
function nextTask(){
  const sch = globalThis.scheduler;
  if(sch && typeof sch.postTask === 'function')
    return sch.postTask(() => {}, { priority: 'background' });
  return new Promise(r => setTimeout(r, 0));
}
export function makePause(budgetMs = 12){
  let last = performance.now();
  return async function pause(){
    if(performance.now() - last < budgetMs) return;
    await nextTask();
    // Restart the clock AFTER the wait: whatever ran in between is not ours.
    last = performance.now();
  };
}

// ── binary min-heap over parallel typed arrays ───────────────────────────────
// Grows by doubling. Kept local rather than pulled from anywhere because the
// repo has no package manager and this is 40 lines.
function makeHeap(capacity){
  let keys = new Float64Array(capacity);
  let vals = new Uint32Array(capacity);
  let size = 0;
  return {
    get size(){ return size; },
    clear(){ size = 0; },
    push(key, val){
      if(size === keys.length){
        const nk = new Float64Array(size * 2); nk.set(keys); keys = nk;
        const nv = new Uint32Array(size * 2);  nv.set(vals); vals = nv;
      }
      let i = size++;
      keys[i] = key; vals[i] = val;
      while(i > 0){
        const p = (i - 1) >> 1;
        if(keys[p] <= keys[i]) break;
        const k = keys[p], v = vals[p];
        keys[p] = keys[i]; vals[p] = vals[i];
        keys[i] = k; vals[i] = v;
        i = p;
      }
    },
    // Returns the value; the caller reads .topKey BEFORE popping if it needs it.
    pop(){
      const top = vals[0];
      size--;
      if(size > 0){
        keys[0] = keys[size]; vals[0] = vals[size];
        let i = 0;
        for(;;){
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if(l < size && keys[l] < keys[m]) m = l;
          if(r < size && keys[r] < keys[m]) m = r;
          if(m === i) break;
          const k = keys[m], v = vals[m];
          keys[m] = keys[i]; vals[m] = vals[i];
          keys[i] = k; vals[i] = v;
          i = m;
        }
      }
      return top;
    },
    peekKey(){ return keys[0]; },
  };
}

// ── decode ───────────────────────────────────────────────────────────────────

function readHeader(view, bytes){
  if(bytes < HEADER_BYTES) throw new Error('road pack: truncated header');
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if(magic !== PACK_MAGIC) throw new Error('road pack: bad magic ' + JSON.stringify(magic));
  const version = view.getUint16(4, true);
  if(version !== PACK_VERSION) throw new Error(`road pack: unsupported version ${version}`);
  return {
    version,
    bbox: {
      minLat: view.getInt32(8,  true) / COORD_SCALE,
      minLng: view.getInt32(12, true) / COORD_SCALE,
      maxLat: view.getInt32(16, true) / COORD_SCALE,
      maxLng: view.getInt32(20, true) / COORD_SCALE,
    },
    nodeCount:  view.getUint32(24, true),
    segCount:   view.getUint32(28, true),
    shapeCount: view.getUint32(32, true),
    // v2 address index. All five may be 0 — a roads-only district is valid and
    // simply has no offline geocoding.
    streetCount: view.getUint32(36, true),
    placeCount:  view.getUint32(40, true),
    addrCount:   view.getUint32(44, true),
    strBytes:    view.getUint32(48, true),
    placeBytes:  view.getUint32(52, true),
    // v3 road names. Both 0 on a pack whose source had no `name` tags at all,
    // which stays perfectly routable — it just gives unnamed instructions.
    roadNameCount: view.getUint32(56, true),
    roadBytes:     view.getUint32(60, true),
  };
}

// Section layout, in file order. Keep this table and tools/build-roadpack.mjs's
// writer in lockstep — it is the single description of the format on this side.
function sectionPlan({ nodeCount, segCount, shapeCount, streetCount, placeCount, addrCount,
  strBytes, placeBytes, roadNameCount = 0, roadBytes = 0 }){
  return [
    ['nodeLat',  Int32Array,  nodeCount],
    ['nodeLng',  Int32Array,  nodeCount],
    ['segFrom',  Uint32Array, segCount],
    ['segTo',    Uint32Array, segCount],
    ['segLen',   Uint32Array, segCount],
    ['segSpeed', Uint8Array,  segCount],
    ['segFlags', Uint8Array,  segCount],
    ['shapeOff', Uint32Array, segCount + 1],
    ['shapeLat', Int32Array,  shapeCount],
    ['shapeLng', Int32Array,  shapeCount],
    // ── v2 address index ──
    // Street and place names are UTF-8 blobs with offset tables, the usual
    // trick for a string array in a flat buffer.
    ['streetText', Uint32Array, streetCount + 1],
    ['strBlob',    Uint8Array,  strBytes],
    ['placeText',  Uint32Array, placeCount + 1],
    ['placeBlob',  Uint8Array,  placeBytes],
    // Address points are sorted by (street, house number), so the street id of
    // any point is implied by streetOff and never needs storing.
    ['streetOff',  Uint32Array, streetCount + 1],
    ['addrPlace',  Uint32Array, addrCount],
    ['addrNum',    Uint32Array, addrCount],
    ['addrLat',    Int32Array,  addrCount],
    ['addrLng',    Int32Array,  addrCount],
    // ── v3 road names ──
    // APPENDED, never inserted — the same rule the Sheet's columns follow, and
    // for the same reason: every offset above would shift. `segName` is skipped
    // entirely when there are no names, so a nameless district pays nothing for
    // a feature it can't use.
    ['segName',  Uint32Array, roadNameCount ? segCount : 0],
    ['roadText', Uint32Array, roadNameCount ? roadNameCount + 1 : 0],
    ['roadBlob', Uint8Array,  roadBytes],
  ];
}

export function packByteLength(counts){
  let off = HEADER_BYTES;
  for(const [, Ctor, len] of sectionPlan(counts)) off = align4(off + Ctor.BYTES_PER_ELEMENT * len);
  return off;
}

// Rebuild the directed adjacency as CSR (offsets + parallel target/segment
// arrays). Two passes: count degrees, then fill. A two-way segment contributes
// one arc in each direction; a oneway contributes exactly one.
function buildAdjacency(g){
  const { nodeCount, segCount, segFrom, segTo, segFlags } = g;
  const deg = new Uint32Array(nodeCount + 1);
  let arcs = 0;
  for(let s = 0; s < segCount; s++){
    const f = segFlags[s];
    if(!(f & ONEWAY_REV)){ deg[segFrom[s]]++; arcs++; }
    if(!(f & ONEWAY_FWD)){ deg[segTo[s]]++;   arcs++; }
  }
  const adjOff = new Uint32Array(nodeCount + 1);
  for(let i = 0, run = 0; i <= nodeCount; i++){ adjOff[i] = run; run += deg[i] || 0; }
  const adjTo  = new Uint32Array(arcs);
  const adjSeg = new Uint32Array(arcs);
  const cursor = adjOff.slice(0, nodeCount);
  for(let s = 0; s < segCount; s++){
    const f = segFlags[s], a = segFrom[s], b = segTo[s];
    if(!(f & ONEWAY_REV)){ const i = cursor[a]++; adjTo[i] = b; adjSeg[i] = s; }
    if(!(f & ONEWAY_FWD)){ const i = cursor[b]++; adjTo[i] = a; adjSeg[i] = s; }
  }
  g.adjOff = adjOff; g.adjTo = adjTo; g.adjSeg = adjSeg;
}

// Which nodes can be driven INTO, as a reach mask: g.reach[node] === 1 when a
// forward search reaches it, 0 when no arc leads into it at all (a road end
// nothing can arrive at). Built once at decode by a breadth-first search over
// the same CSR adjacency dijkstra walks, from one seed node; four candidate
// seeds — node index Math.floor(nodeCount * k / 4), k = 0..3 — are tried in
// order and the first one whose search reaches MORE than half of all nodes
// wins. If none does, g.reach stays null and every search behaves exactly as
// it did before the mask existed.
//
// WHY dijkstra MAY TRUST THIS MASK: the marks are closed under reachability —
// if a source node is marked, everything reachable from it is marked too. So
// with trust, an unmarked wanted node can never be reached, and not waiting
// for it changes no result. That is what lets a search stop early even when a
// wanted node sits on a road end nothing can drive into.
//
// A generator, not a plain function: the async decode drains it chunk by
// chunk, yielding every 65536 dequeued nodes so a phone can keep the screen
// alive through the search. The sync path drains the same generator in a
// loop — one body of work, two ways to run it.
function* buildReach(g){
  const n = g.nodeCount;
  if(!n){ g.reach = null; return; }
  const marks = new Uint8Array(n);
  const queue = new Uint32Array(n);   // node queue with head/tail indices —
                                       // never an array with shift()
  const half = n / 2;
  for(let k = 0; k < 4; k++){
    const seed = Math.floor(n * k / 4);
    marks.fill(0);
    let head = 0, tail = 0, reached = 0, popped = 0;
    marks[seed] = 1; queue[tail++] = seed; reached++;
    while(head < tail){
      const node = queue[head++];
      if(++popped % 65536 === 0) yield;
      for(let i = g.adjOff[node]; i < g.adjOff[node + 1]; i++){
        const nxt = g.adjTo[i];
        if(!marks[nxt]){ marks[nxt] = 1; queue[tail++] = nxt; reached++; }
      }
    }
    if(reached > half){ g.reach = marks; return; }
  }
  g.reach = null;
}

// Bucket segments into a uniform lat/lng grid so snapping tests a handful of
// candidates instead of every road in the district. Segments are rasterized by
// SAMPLING along their shape rather than by bbox: a collapsed rural chain can
// be kilometres long and diagonal, and its bbox would touch hundreds of cells
// it never actually passes through.
//
// A generator like buildReach: yields every 2048 segments of each of its two
// passes so decodePackAsync can hand control back between chunks.
function* buildGrid(g){
  const { bbox, segCount } = g;
  const spanLatM = metresBetween(bbox.minLat, bbox.minLng, bbox.maxLat, bbox.minLng);
  const spanLngM = metresBetween(bbox.minLat, bbox.minLng, bbox.minLat, bbox.maxLng);
  const rows = Math.max(1, Math.min(GRID_MAX, Math.ceil(spanLatM / GRID_CELL_M)));
  const cols = Math.max(1, Math.min(GRID_MAX, Math.ceil(spanLngM / GRID_CELL_M)));
  const latSpan = (bbox.maxLat - bbox.minLat) || 1e-9;
  const lngSpan = (bbox.maxLng - bbox.minLng) || 1e-9;
  const cellOfLatLng = (lat, lng) => {
    let r = Math.floor((lat - bbox.minLat) / latSpan * rows);
    let c = Math.floor((lng - bbox.minLng) / lngSpan * cols);
    if(r < 0) r = 0; else if(r >= rows) r = rows - 1;
    if(c < 0) c = 0; else if(c >= cols) c = cols - 1;
    return r * cols + c;
  };
  // Step along a segment at roughly half a cell so no crossed cell is skipped.
  const stepM = GRID_CELL_M / 2;
  const visit = (seg, fn) => {
    const pts = segmentPoints(g, seg);
    const seen = new Set();
    for(let i = 0; i < pts.length; i++){
      const [aLat, aLng] = pts[i];
      const cell = cellOfLatLng(aLat, aLng);
      if(!seen.has(cell)){ seen.add(cell); fn(cell); }
      if(i + 1 >= pts.length) break;
      const [bLat, bLng] = pts[i + 1];
      const d = metresBetween(aLat, aLng, bLat, bLng);
      const steps = Math.floor(d / stepM);
      for(let k = 1; k <= steps; k++){
        const t = k / (steps + 1);
        const c2 = cellOfLatLng(aLat + (bLat - aLat) * t, aLng + (bLng - aLng) * t);
        if(!seen.has(c2)){ seen.add(c2); fn(c2); }
      }
    }
  };
  const cellCount = rows * cols;
  const counts = new Uint32Array(cellCount + 1);
  for(let s = 0; s < segCount; s++){
    visit(s, cell => { counts[cell]++; });
    if((s + 1) % 2048 === 0) yield;
  }
  const cellOff = new Uint32Array(cellCount + 1);
  for(let i = 0, run = 0; i <= cellCount; i++){ cellOff[i] = run; run += counts[i] || 0; }
  const cellSeg = new Uint32Array(cellOff[cellCount]);
  const cursor  = cellOff.slice(0, cellCount);
  for(let s = 0; s < segCount; s++){
    visit(s, cell => { cellSeg[cursor[cell]++] = s; });
    if((s + 1) % 2048 === 0) yield;
  }
  g.grid = { rows, cols, cellOff, cellSeg, cellOfLatLng };
}

// Decode an ArrayBuffer into a ready-to-route graph. Throws on a bad magic,
// an unknown version, or a buffer too short for its own declared counts —
// callers (js/roadpack.js) treat a throw as "this pack is unusable, delete it"
// rather than trying to route on half a district.
//
// The work lives in ONE generator, decodeSteps, drained two ways: decodePack
// loops it to completion in one go (the old synchronous behaviour), and
// decodePackAsync awaits pause() after every yield so the UI thread keeps
// breathing on a phone. Same graph either way — the body is written once.
function* decodeSteps(buffer){
  const bytes = buffer.byteLength;
  const view  = new DataView(buffer);
  const head  = readHeader(view, bytes);
  const g = { ...head };
  let off = HEADER_BYTES;
  for(const [name, Ctor, len] of sectionPlan(head)){
    const need = Ctor.BYTES_PER_ELEMENT * len;
    if(off + need > bytes) throw new Error(`road pack: truncated at ${name}`);
    // Sections are 4-byte aligned by construction, so a typed-array view over
    // the original buffer is safe and costs no copy.
    g[name] = new Ctor(buffer, off, len);
    off = align4(off + need);
  }
  if(g.shapeOff[head.segCount] !== head.shapeCount)
    throw new Error('road pack: shape index does not match shape count');
  buildAdjacency(g);
  yield;
  yield* buildReach(g);
  yield;
  yield* buildGrid(g);
  yield;
  buildStreetIndex(g);
  yield;
  // Scratch reused across every Dijkstra on this graph. The generation stamp
  // means a new source costs no clearing pass over 200k nodes.
  g._scratch = {
    dist: new Float64Array(head.nodeCount),
    metres: new Float64Array(head.nodeCount),
    prevSeg: new Int32Array(head.nodeCount),
    prevNode: new Int32Array(head.nodeCount),
    seen: new Uint32Array(head.nodeCount),
    gen: 0,
    settled: 0,
    heap: makeHeap(Math.max(16, Math.min(head.nodeCount, 1 << 14))),
  };
  return g;
}

export function decodePack(buffer){
  const it = decodeSteps(buffer);
  let r = it.next();
  while(!r.done) r = it.next();
  return r.value;
}

// The same decode, handing control back between chunks instead of freezing
// the thread. `pause` is optional and defaults to makePause()'s 12 ms budget.
export async function decodePackAsync(buffer, pause = makePause()){
  const it = decodeSteps(buffer);
  let r = it.next();
  while(!r.done){
    await pause();
    r = it.next();
  }
  return r.value;
}

// ── offline geocoding ────────────────────────────────────────────────────────
// The pack's second job. Forward geocoding is the ONE part of Optimize that
// still needed signal after on-device routing landed; an address index built
// from the same OSM extract closes it. A miss here is not an error — geocodeOne
// simply falls through to Nominatim/Google/ORS exactly as before.

function decodeStrings(blob, offsets, count){
  const dec = new TextDecoder();
  const out = new Array(count);
  for(let i = 0; i < count; i++) out[i] = dec.decode(blob.subarray(offsets[i], offsets[i + 1]));
  return out;
}

// Street names are stored ALREADY NORMALIZED, so the lookup is an exact map hit
// rather than a scan — a district can hold tens of thousands of streets and a
// route geocodes a whole worklist one address at a time.
function buildStreetIndex(g){
  g.streetNames = g.streetCount ? decodeStrings(g.strBlob, g.streetText, g.streetCount) : [];
  g.placeNames  = g.placeCount  ? decodeStrings(g.placeBlob, g.placeText, g.placeCount)  : [];
  g.streetIndex = new Map();
  for(let i = 0; i < g.streetNames.length; i++) g.streetIndex.set(g.streetNames[i], i);
}

export function hasAddresses(g){ return !!(g && g.addrCount > 0); }

// ── road names (v3) ──────────────────────────────────────────────────────────
// Kept as the RAW OSM name, not the normalized form the address index stores:
// this one is read aloud to a driver, so "Muskoka Road 3" has to stay
// "Muskoka Road 3" and not become "muskoka rd 3".

export function hasRoadNames(g){ return !!(g && g.roadNameCount > 0); }

// '' for an unnamed road — which is normal on rural laneways and is why the
// direction builder falls back to "continue" rather than naming nothing.
export function roadName(g, seg){
  if(!g || !g.roadNameCount || !g.segName) return '';
  if(!(seg >= 0 && seg < g.segCount)) return '';
  if(!g.roadNames) g.roadNames = decodeStrings(g.roadBlob, g.roadText, g.roadNameCount);
  return g.roadNames[g.segName[seg]] || '';
}

// ── address lookup ───────────────────────────────────────────────────────────
// Tuning for the rules below. Metres throughout.
const ROAD_JOIN_M   = 500;    // neighbouring civic numbers this close, in two towns, are one road
const ADDR_SNAP_M   = 250;    // an ESTIMATED pin moves onto its named road when one is this near
const EXTRAP_BASE_M = 300;    // shortest stretch trusted to give a numbering rate and a heading
const EXTRAP_MAX_M  = 5000;   // never guess further than this past the last known number
const JOIN_LOOKAHEAD = 4;     // how many numbers on to look for the neighbouring town's point
const BRACKET_MAX_M = 5000;   // neighbours further apart than this must be shown to be one road
const TOWN_NEAR_M   = 3000;   // a road this close to a typed town's own points is in that town
const TOWN_FAR_M    = 25000;  // a road further than this from a typed town is not that address

// Place a house number among one road's points, which are sorted by number.
// Returns { lat, lng, near, kind, gap }:
//   'exact'   — the number is in the map; the pin is the address point itself.
//   'between' — INTERPOLATED between the neighbours that bracket it, which is
//               what makes rural roads usable: OSM rarely has every civic
//               number, but "between 410 and 460" puts the pin on the right
//               stretch of road rather than at the wrong end of a 12 km concession.
//   'beyond'  — past the lowest or highest number known here; the pin is that
//               end point and `gap` is how many numbers past it. The caller
//               decides whether this road is a candidate at all (see
//               geocodeAddress) and tries to carry the pin on along the road.
//   'street'  — no number typed → the street itself.
// (geocodeAddress adds a fifth, 'loose', for a 'between' it cannot believe.)
// `near` is the index of the known point the pin leans on.
function placeOnStreet(g, lo, hi, want){
  if(hi <= lo) return null;
  const at = (i, kind, gap = 0) => ({
    lat: g.addrLat[i] / COORD_SCALE, lng: g.addrLng[i] / COORD_SCALE, near: i, kind, gap });
  if(!want) return at((lo + hi - 1) >> 1, 'street');
  let a = lo, b = hi - 1;
  while(a <= b){
    const m = (a + b) >> 1;
    if(g.addrNum[m] === want) return at(m, 'exact');
    if(g.addrNum[m] < want) a = m + 1; else b = m - 1;
  }
  // a is now the first index above `want`; b the last below it.
  const below = b >= lo ? b : -1, above = a < hi ? a : -1;
  if(below < 0 && above < 0) return null;
  if(below < 0) return at(above, 'beyond', g.addrNum[above] - want);
  if(above < 0) return at(below, 'beyond', want - g.addrNum[below]);
  const span = g.addrNum[above] - g.addrNum[below];
  const t = span > 0 ? (want - g.addrNum[below]) / span : 0.5;
  return {
    lat: (g.addrLat[below] + (g.addrLat[above] - g.addrLat[below]) * t) / COORD_SCALE,
    lng: (g.addrLng[below] + (g.addrLng[above] - g.addrLng[below]) * t) / COORD_SCALE,
    near: t < 0.5 ? below : above, kind: 'between', gap: 0,
    spanM: metresBetween(g.addrLat[below] / COORD_SCALE, g.addrLng[below] / COORD_SCALE,
      g.addrLat[above] / COORD_SCALE, g.addrLng[above] / COORD_SCALE),
  };
}

// "8583 Falconbridge Dr, Southwest Middlesex" → { num, name, town, sid }.
// The town is optional and arrives two ways: after a comma (which is also the
// exact text a town pick writes back onto the order, so the lookup has to read
// its own label), or just typed on the end. With no comma, words are peeled off
// the end until what is left is a street this district knows — never down to a
// single word, or "King Rd" would match a street called "King".
function parseAddress(g, address){
  const { num, street } = splitAddress(address);
  const comma = street.indexOf(',');
  let name = (comma < 0 ? street : street.slice(0, comma)).trim();
  let town = comma < 0 ? '' : street.slice(comma + 1);
  let sid = g.streetIndex.get(normalizeStreet(name));
  if(sid === undefined && comma < 0){
    const words = name.split(/\s+/);
    for(let k = words.length - 1; k >= 2; k--){
      const head = words.slice(0, k).join(' ');
      const s = g.streetIndex.get(normalizeStreet(head));
      if(s !== undefined){ sid = s; name = head; town = words.slice(k).join(' '); break; }
    }
  }
  return { num, name, town, sid };
}

// Whole-word town comparison, either way round: "Strathroy-Caradoc" matches
// "Township of Strathroy-Caradoc", while a stray "on" matches nothing.
const townWords = s => ' ' + String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
function sameTown(a, b){
  const x = townWords(a), y = townWords(b);
  return x.length > 2 && y.length > 2 && (x.includes(y) || y.includes(x));
}

// Every address point tagged with a typed town, on any street. Kept per town on
// the graph: finding them is one pass over all the district's points.
function townPoints(g, town){
  if(!g.townPoints) g.townPoints = new Map();
  const key = townWords(town);
  if(!g.townPoints.has(key)){
    const ids = new Set();
    g.placeNames.forEach((p, id) => { if(sameTown(p, town)) ids.add(id); });
    const pts = [];
    if(ids.size) for(let i = 0; i < g.addrCount; i++) if(ids.has(g.addrPlace[i])) pts.push(i);
    g.townPoints.set(key, pts);
  }
  return g.townPoints.get(key);
}

// The candidates within TOWN_NEAR_M of the typed town, for a town none of them
// is tagged with. A locality tag is whatever the mapper wrote on each point:
// York St in Delaware is tagged "Middlesex Centre", the municipality, while
// Gideon Dr two streets over is tagged "Delaware". Reading only York St's own
// tags, "6 York St, Delaware" named a town the lookup thought it had never
// heard of, the town was dropped, and the nearest York St to the phone won:
// the one in London (field report 2026-11-23). So the town's points on OTHER
// streets say where the town is, and a road beside them is the road meant.
//
// With no road that close, the town still rules out a road a long way from it.
// "33 Caverhill Cres, Middlesex Centre" is in Komoka; the map has no Caverhill
// Cres there, only one in Milton, 119 km from the nearest Middlesex Centre
// point. The town used to be ignored at that step, so the order was pinned in
// Milton with its town written on it (same report). A road further than
// TOWN_FAR_M from the town is dropped, and with none left the lookup MISSES:
// the order is set aside where a hold can look it up online, which a wrong pin
// 145 km away never allowed. The reach is wide on purpose: the crew names a
// rural address by its nearest community, and that can be a long concession away.
//
// A town the map has no point for is not this function's business: it returns
// the candidates untouched, and the typed town is ignored as it always has been
// (the crew types the community, the map may only know the municipality).
function besideTown(g, cands, town){
  const pts = townPoints(g, town);
  if(!pts.length) return cands;
  const far = cands.map(c => {
    let best = Infinity;
    for(const i of pts){
      const d = metresBetween(c.lat, c.lng, g.addrLat[i] / COORD_SCALE, g.addrLng[i] / COORD_SCALE);
      if(d < best) best = d;
    }
    return best;
  });
  const beside = cands.filter((c, i) => far[i] <= TOWN_NEAR_M);
  return beside.length ? beside : cands.filter((c, i) => far[i] <= TOWN_FAR_M);
}

// Split one street name's points into the physical ROADS they lie on, each a
// list of indices still sorted by number.
//
// A locality is one road, as it always was. But the locality tag is the
// MUNICIPALITY, and one rural road routinely runs through two or three of them
// — or along a boundary, with a different township on each side. Keeping those
// apart is the bug of 2026-11-18: 8583 Falconbridge Dr came back once per
// municipality, the wrong one clamped to its last number, and picking it put
// nine addresses on one point. So two localities are joined when points with
// NEIGHBOURING numbers sit within ROAD_JOIN_M of each other: the numbering runs
// straight on, so it is the same road. Two towns that each have a Main Street
// never join — their number 10s are kilometres apart.
// Points with no locality are left as their own road and never used as a
// bridge: that one bucket can hold every untagged "Main Street" in the district.
function roadsOf(g, lo, hi){
  const parent = new Map();
  const find = p => { while(parent.get(p) !== p) p = parent.get(p); return p; };
  for(let i = lo; i < hi; i++) parent.set(g.addrPlace[i], g.addrPlace[i]);
  if(parent.size > 1){
    for(let i = lo; i < hi; i++){
      const p = g.addrPlace[i];
      if(!g.placeNames[p]) continue;
      for(let j = i + 1; j < hi && j <= i + JOIN_LOOKAHEAD; j++){
        const q = g.addrPlace[j];
        if(q === p || !g.placeNames[q] || find(p) === find(q)) continue;
        if(metresBetween(g.addrLat[i] / COORD_SCALE, g.addrLng[i] / COORD_SCALE,
            g.addrLat[j] / COORD_SCALE, g.addrLng[j] / COORD_SCALE) <= ROAD_JOIN_M)
          parent.set(find(q), find(p));
      }
    }
  }
  const roads = new Map();
  for(let i = lo; i < hi; i++){
    const r = find(g.addrPlace[i]);
    if(!roads.has(r)) roads.set(r, []);
    roads.get(r).push(i);
  }
  return [...roads.values()];
}

// The road-name ids (v3) that normalize to this address-index street, or null.
// The two tables are separate — one is OSM's addr:street, the other the way's
// own name — and normalizeStreet is what lets them be compared at all.
function roadNameIds(g, key){
  if(!hasRoadNames(g) || !g.segName) return null;
  if(!g.roadNameIndex){
    if(!g.roadNames) g.roadNames = decodeStrings(g.roadBlob, g.roadText, g.roadNameCount);
    g.roadNameIndex = new Map();
    g.roadNames.forEach((raw, id) => {
      const k = normalizeStreet(raw);
      if(!k) return;
      if(!g.roadNameIndex.has(k)) g.roadNameIndex.set(k, new Set());
      g.roadNameIndex.get(k).add(id);
    });
  }
  return g.roadNameIndex.get(key) || null;
}

// The nearest point on the road OF THAT NAME, or null when it isn't within
// ADDR_SNAP_M. An estimated pin belongs on its street; the nearest road of any
// name is as likely to be the side road it happens to sit beside.
function onNamedRoad(g, pt, ids){
  if(!ids) return null;
  const s = snap(g, pt, ADDR_SNAP_M, seg => ids.has(g.segName[seg]));
  return s ? { lat: s.lat, lng: s.lng } : null;
}

// A number past the last one known on this road: carry on in the direction the
// numbering was heading, at the rate it was climbing, and stand the result on
// the named road. Without this every number past the end shares the end point —
// six different Inadale Dr addresses on one pin, 2026-11-18.
// Null means "don't guess" and the caller keeps the end point: no road names in
// the pack, no stretch long enough to read a rate from, a reach past
// EXTRAP_MAX_M, or — the check that matters — no road of that name where the
// number would be, i.e. the road has ended.
function pastTheEnd(g, view, n, hit, ids){
  if(!ids) return null;
  const e = hit.near, step = e === 0 ? 1 : -1;
  const eLat = view.addrLat[e] / COORD_SCALE, eLng = view.addrLng[e] / COORD_SCALE;
  for(let j = e + step; j >= 0 && j < n; j += step){
    const numbers = Math.abs(view.addrNum[e] - view.addrNum[j]);
    if(!numbers) continue;
    const jLat = view.addrLat[j] / COORD_SCALE, jLng = view.addrLng[j] / COORD_SCALE;
    const metres = metresBetween(jLat, jLng, eLat, eLng);
    if(metres < EXTRAP_BASE_M) continue;
    const reach = hit.gap * metres / numbers;
    if(reach > EXTRAP_MAX_M) return null;
    const k = reach / metres;
    return onNamedRoad(g, { lat: eLat + (eLat - jLat) * k, lng: eLng + (eLng - jLng) * k }, ids);
  }
  return null;
}

// "123 Main St" → hits in pickBest()'s shape: [{lat, lng, label, place}].
//
// One hit PER ROAD that could hold the number. The same street name recurs
// across a district, and returning them all is what lets route.js's pickBest
// settle or raise the "⚠ pick a town" ambiguity instead of silently choosing —
// the same protection GEO_RADIUS_KM gives the online providers. Three rules
// decide which roads are candidates, in this order:
//   1. a typed town keeps only the roads that run through it — by the tags on
//      the road's own points, else by lying beside that town's points on other
//      streets (besideTown), and a road a long way from a town the map can
//      place is dropped, which can leave nothing. A town the map doesn't know
//      is ignored rather than failing the lookup — the crew types the
//      community, OSM stores the municipality;
//   2. a road whose known numbers bracket the typed one beats any road where it
//      falls past the end — that road is only a candidate when nothing better
//      exists, and then only the one(s) whose numbering comes closest;
//   3. an exact civic match sorts ahead of an estimate.
export function geocodeAddress(g, address){
  if(!hasAddresses(g)) return [];
  const { num, name, town, sid } = parseAddress(g, address);
  if(sid === undefined) return [];
  const lo = g.streetOff[sid], hi = g.streetOff[sid + 1];
  if(hi <= lo) return [];

  const want = houseNumber(num);
  const ids = roadNameIds(g, g.streetNames[sid]);
  let cands = [];
  for(const idx of roadsOf(g, lo, hi)){
    // Re-project the road into a contiguous view placeOnStreet can bisect.
    const view = {
      addrNum: idx.map(i => g.addrNum[i]),
      addrLat: idx.map(i => g.addrLat[i]),
      addrLng: idx.map(i => g.addrLng[i]),
    };
    const hit = placeOnStreet(view, 0, idx.length, want);
    if(!hit) continue;
    // Only an ESTIMATE is moved: an exact match is the house itself.
    const moved = hit.kind === 'beyond' ? pastTheEnd(g, view, idx.length, hit, ids)
      : hit.kind === 'between' ? onNamedRoad(g, hit, ids) : null;
    // Neighbours a long way apart are either the two ends of one sparse rural
    // road — the case interpolation exists for — or two different roads that
    // share a name and a town tag (or no tag: the untagged bucket holds every
    // such street in the district), and then halfway between them is a field.
    // The road names tell the two apart: if no road of that name runs where the
    // estimate landed, it is 'loose' — the nearer neighbour, ranked with a
    // number off the end. A pack without road names can't check, and keeps the
    // estimate as it always did.
    if(hit.kind === 'between' && hit.spanM > BRACKET_MAX_M && hasRoadNames(g) && !moved){
      hit.kind = 'loose';
      hit.gap = Math.abs(want - view.addrNum[hit.near]);
      hit.lat = view.addrLat[hit.near] / COORD_SCALE;
      hit.lng = view.addrLng[hit.near] / COORD_SCALE;
    }
    cands.push({
      lat: (moved || hit).lat, lng: (moved || hit).lng, kind: hit.kind, gap: hit.gap,
      town: g.placeNames[g.addrPlace[idx[hit.near]]] || '',
      towns: [...new Set(idx.map(i => g.placeNames[g.addrPlace[i]] || ''))],
    });
  }
  if(String(town).trim()){
    const named = cands.filter(c => c.towns.some(t => sameTown(t, town)));
    if(named.length) cands = named;
    else cands = besideTown(g, cands, town);
  }
  const inRange = cands.filter(c => c.kind !== 'beyond' && c.kind !== 'loose');
  if(inRange.length) cands = inRange;
  else if(cands.length){
    const nearest = Math.min(...cands.map(c => c.gap));
    cands = cands.filter(c => c.gap <= nearest * 2 + 10);
  }
  const typed = [num, name].filter(Boolean).join(' ');
  return cands.map(c => ({
    lat: c.lat, lng: c.lng,
    label: [typed, c.town].filter(Boolean).join(', '),
    place: c.town || `street:${sid}`,
    exact: c.kind === 'exact',
  })).sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0));
}

// ── geometry ─────────────────────────────────────────────────────────────────

// The full driven shape of a segment as [[lat,lng], …], endpoints included.
// Shape points are the intermediate vertices only — the endpoints live in the
// node table, which is why they are spliced back on here.
export function segmentPoints(g, seg){
  const out = [[g.nodeLat[g.segFrom[seg]] / COORD_SCALE, g.nodeLng[g.segFrom[seg]] / COORD_SCALE]];
  for(let i = g.shapeOff[seg]; i < g.shapeOff[seg + 1]; i++)
    out.push([g.shapeLat[i] / COORD_SCALE, g.shapeLng[i] / COORD_SCALE]);
  out.push([g.nodeLat[g.segTo[seg]] / COORD_SCALE, g.nodeLng[g.segTo[seg]] / COORD_SCALE]);
  return out;
}

export function packCovers(g, coord, marginDeg = 0){
  if(!g || !coord) return false;
  const { minLat, minLng, maxLat, maxLng } = g.bbox;
  return coord.lat >= minLat - marginDeg && coord.lat <= maxLat + marginDeg
      && coord.lng >= minLng - marginDeg && coord.lng <= maxLng + marginDeg;
}

// Project a point onto one sub-segment, in a local planar frame scaled by
// cos(lat) so degrees of longitude and latitude are comparable.
function projectOnto(pLat, pLng, aLat, aLng, bLat, bLng, cosLat){
  const ax = aLng * cosLat, ay = aLat;
  const bx = bLng * cosLat, by = bLat;
  const px = pLng * cosLat, py = pLat;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  if(t < 0) t = 0; else if(t > 1) t = 1;
  return { t, lat: aLat + (bLat - aLat) * t, lng: aLng + (bLng - aLng) * t };
}

// Nearest point on the drivable network. Returns
//   { seg, lat, lng, distM, toFromM, toToM }
// where toFromM/toToM are the metres from the snapped point to each end of the
// segment — that split is what lets routing start and end PART WAY along a
// road without mutating the graph (see dijkstra() below). Null when nothing is
// within SNAP_RADIUS_M, which the caller must treat as off-network.
// `accept(seg)` narrows the search to some segments only — the address lookup
// passes the ones carrying a given road name.
export function snap(g, coord, radiusM = SNAP_RADIUS_M, accept = null){
  if(!g || !coord || !Number.isFinite(coord.lat) || !Number.isFinite(coord.lng)) return null;
  const { grid } = g;
  const cosLat = Math.cos(coord.lat * D2R);
  let best = null;
  // Widen the ring until something is found or the ring exceeds the radius —
  // a stop just outside the built-up area still snaps to the road that serves it.
  const maxRing = Math.max(1, Math.ceil(radiusM / GRID_CELL_M) + 1);
  const home = grid.cellOfLatLng(coord.lat, coord.lng);
  const homeRow = Math.floor(home / grid.cols), homeCol = home % grid.cols;
  const tried = new Set();
  for(let ring = 0; ring <= maxRing; ring++){
    for(let r = homeRow - ring; r <= homeRow + ring; r++){
      if(r < 0 || r >= grid.rows) continue;
      for(let c = homeCol - ring; c <= homeCol + ring; c++){
        if(c < 0 || c >= grid.cols) continue;
        // Only the newly-added perimeter of the ring.
        if(ring > 0 && Math.abs(r - homeRow) !== ring && Math.abs(c - homeCol) !== ring) continue;
        const cell = r * grid.cols + c;
        for(let i = grid.cellOff[cell]; i < grid.cellOff[cell + 1]; i++){
          const seg = grid.cellSeg[i];
          if(tried.has(seg)) continue;
          tried.add(seg);
          if(accept && !accept(seg)) continue;
          const pts = segmentPoints(g, seg);
          let run = 0;
          for(let k = 0; k + 1 < pts.length; k++){
            const [aLat, aLng] = pts[k], [bLat, bLng] = pts[k + 1];
            const subLen = metresBetween(aLat, aLng, bLat, bLng);
            const p = projectOnto(coord.lat, coord.lng, aLat, aLng, bLat, bLng, cosLat);
            const d = metresBetween(coord.lat, coord.lng, p.lat, p.lng);
            if(!best || d < best.distM)
              best = { seg, lat: p.lat, lng: p.lng, distM: d, along: run + subLen * p.t };
            run += subLen;
          }
        }
      }
    }
    // Found something comfortably inside the ring already scanned — stop early.
    if(best && best.distM <= ring * GRID_CELL_M) break;
  }
  if(!best || best.distM > radiusM) return null;
  // Scale the along-distance onto the pack's authoritative segment length: the
  // shape walk and segLen can disagree by a metre or two, and toFromM+toToM
  // must add up to segLen or the matrix picks up a small systematic bias.
  const total = g.segLen[best.seg];
  let shapeLen = 0;
  const pts = segmentPoints(g, best.seg);
  for(let k = 0; k + 1 < pts.length; k++)
    shapeLen += metresBetween(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
  const along = shapeLen > 0 ? (best.along / shapeLen) * total : 0;
  return {
    seg: best.seg, lat: best.lat, lng: best.lng, distM: best.distM,
    toFromM: along, toToM: Math.max(0, total - along),
  };
}

// Seconds to drive `metres` of segment `seg`. Speeds are stored in km/h; a
// zero/garbage speed falls back to 30 km/h rather than dividing by zero.
function secondsFor(g, seg, m){
  const kph = g.segSpeed[seg] || 30;
  return m / (kph / 3.6);
}

// The half-segment entry/exit costs for a snapped point, respecting oneway.
// Infinity means that end is not reachable from (or cannot reach) the snap.
function snapEnds(g, sn){
  const flags = g.segFlags[sn.seg];
  const fromNode = g.segFrom[sn.seg], toNode = g.segTo[sn.seg];
  // Leaving the snapped point: to `from` we drive backwards along the segment,
  // to `to` we drive forwards.
  return {
    fromNode, toNode,
    outToFrom: (flags & ONEWAY_FWD) ? Infinity : secondsFor(g, sn.seg, sn.toFromM),
    outToTo:   (flags & ONEWAY_REV) ? Infinity : secondsFor(g, sn.seg, sn.toToM),
    inFromFrom:(flags & ONEWAY_REV) ? Infinity : secondsFor(g, sn.seg, sn.toFromM),
    inFromTo:  (flags & ONEWAY_FWD) ? Infinity : secondsFor(g, sn.seg, sn.toToM),
    mFrom: sn.toFromM, mTo: sn.toToM,
  };
}

// One-to-many Dijkstra from a snapped source, costed in SECONDS while carrying
// metres along for free. Stops once every requested target node is settled (or
// the frontier passes MAX_LEG_SECONDS), so a 25-stop matrix does not scan the
// whole district 25 times.
//
// The snapped source is a VIRTUAL node: rather than splitting the segment (which
// would mean rebuilding the CSR per query) the search is simply seeded at both
// endpoints with the partial cost of driving out to them. Targets are evaluated
// the same way in reverse. This is exact except in one case — source and target
// on the same segment with no detour — which matrixFrom() handles directly.
function dijkstra(g, sn, wantNodes, needTrack){
  const s = g._scratch;
  const gen = ++s.gen;
  const { dist, metres, seen, heap, prevSeg, prevNode } = s;
  heap.clear();
  const ends = snapEnds(g, sn);
  const seed = (node, sec, m) => {
    if(!Number.isFinite(sec)) return;
    if(seen[node] === gen && dist[node] <= sec) return;
    seen[node] = gen; dist[node] = sec; metres[node] = m;
    if(needTrack){ prevSeg[node] = -1; prevNode[node] = -1; }
    heap.push(sec, node);
  };
  seed(ends.fromNode, ends.outToFrom, ends.mFrom);
  seed(ends.toNode,   ends.outToTo,   ends.mTo);
  s.settled = 0;

  // Reach-mask trust (see buildReach): every source node that was seeded with
  // a finite cost is marked, so everything reachable from it is marked too —
  // an unmarked wanted node can then never be reached, and not waiting for it
  // changes no result. That is what keeps one dead-end target from forcing a
  // search to burn MAX_LEG_SECONDS over every node in the district. With no
  // finite seed at all there is nothing to trust.
  let trust = false;
  if(g.reach && wantNodes){
    let finiteSeeds = 0, markedSeeds = 0;
    if(Number.isFinite(ends.outToFrom)){ finiteSeeds++; if(g.reach[ends.fromNode]) markedSeeds++; }
    if(Number.isFinite(ends.outToTo)){   finiteSeeds++; if(g.reach[ends.toNode])   markedSeeds++; }
    trust = finiteSeeds > 0 && markedSeeds === finiteSeeds;
  }

  // Early exit: a node popped off the heap is settled, so once every wanted
  // node has been popped there is nothing left to improve. Without this a
  // 25-stop matrix scans the whole district 25 times.
  const wanted = wantNodes;
  let outstanding = wanted ? wanted.size : -1;
  if(trust){
    // Only the wanted nodes the mask marks can ever be settled; the unmarked
    // ones are unreachable from every seed, so they are not counted.
    outstanding = 0;
    for(const node of wanted) if(g.reach[node] === 1) outstanding++;
  }
  // With trust and nothing wanted reachable, every answer is already Infinity
  // and the loop could only burn the cap — skip it entirely.
  if(!(trust && outstanding === 0)){
    while(heap.size){
      const cost = heap.peekKey();
      const node = heap.pop();
      if(seen[node] !== gen || cost > dist[node]) continue;   // stale heap entry
      s.settled++;
      if(cost > MAX_LEG_SECONDS) break;
      if(outstanding > 0 && wanted.has(node) && --outstanding === 0) break;
      for(let i = g.adjOff[node]; i < g.adjOff[node + 1]; i++){
        const nxt = g.adjTo[i], seg = g.adjSeg[i];
        const m = g.segLen[seg];
        const nc = cost + secondsFor(g, seg, m);
        if(nc > MAX_LEG_SECONDS) continue;
        if(seen[nxt] === gen && dist[nxt] <= nc) continue;
        seen[nxt] = gen; dist[nxt] = nc; metres[nxt] = metres[node] + m;
        if(needTrack){ prevSeg[nxt] = seg; prevNode[nxt] = node; }
        heap.push(nc, nxt);
      }
    }
  }
  return {
    gen,
    cost: node => (seen[node] === gen ? dist[node] : Infinity),
    dist: node => (seen[node] === gen ? metres[node] : Infinity),
  };
}

// Cumulative metres along a segment's drawn shape, plus the shape's own total.
// The pack's segLen is authoritative for routing, but the drawn shape can
// differ from it by a metre or two, so anything that converts BETWEEN the two
// (snap offsets ↔ shape positions) has to go through this scaling.
function shapeCum(g, seg){
  const pts = segmentPoints(g, seg);
  const cum = [0];
  for(let k = 0; k + 1 < pts.length; k++)
    cum.push(cum[k] + metresBetween(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]));
  return { pts, cum, shapeLen: cum[cum.length - 1] };
}

function shapePosition(g, seg, sn){
  const { cum, shapeLen } = shapeCum(g, seg);
  const total = g.segLen[seg] || shapeLen || 1;
  return { at: shapeLen > 0 ? (sn.toFromM / total) * shapeLen : 0, cum, shapeLen };
}

// The drawn shape from a snapped position out to one end of its segment, in
// driving order. Trimming here is why a drawn leg stops AT the meter instead of
// overshooting to the end of the block.
function partialSegment(g, seg, sn, towardTo){
  const { pts } = shapeCum(g, seg);
  const { at, cum } = shapePosition(g, seg, sn);
  const out = [[sn.lat, sn.lng]];
  if(towardTo){
    for(let k = 0; k < pts.length; k++) if(cum[k] > at) out.push(pts[k]);
  } else {
    for(let k = pts.length - 1; k >= 0; k--) if(cum[k] < at) out.push(pts[k]);
  }
  return out;
}

// The drawn shape between two snaps that share a segment.
function betweenOnSegment(g, seg, a, b){
  const { pts } = shapeCum(g, seg);
  const aPos = shapePosition(g, seg, a).at;
  const bPos = shapePosition(g, seg, b).at;
  const { cum } = shapePosition(g, seg, a);
  const lo = Math.min(aPos, bPos), hi = Math.max(aPos, bPos);
  const mid = pts.filter((_, k) => cum[k] > lo && cum[k] < hi);
  const forward = bPos >= aPos;
  return [[a.lat, a.lng], ...(forward ? mid : mid.reverse()), [b.lat, b.lng]];
}

// Metres/seconds between two snaps that landed on the SAME segment, driving
// directly along it. Infinity when the oneway forbids that direction — the
// caller then falls back to the routed answer, which will go around the block.
function sameSegmentDirect(g, a, b){
  if(a.seg !== b.seg) return { m: Infinity, sec: Infinity };
  const flags = g.segFlags[a.seg];
  const forward = b.toFromM >= a.toFromM;
  if(forward && (flags & ONEWAY_REV)) return { m: Infinity, sec: Infinity };
  if(!forward && (flags & ONEWAY_FWD)) return { m: Infinity, sec: Infinity };
  const m = Math.abs(b.toFromM - a.toFromM);
  return { m, sec: secondsFor(g, a.seg, m) };
}

// ── public routing API ───────────────────────────────────────────────────────

// Distance + duration matrix over `coords` ([{lat,lng}, …]).
//
// Returns { D, T, snapped } where D is metres, T is MINUTES, both N×N with
// zeroed diagonals and Infinity where no drivable path exists — exactly what
// osrmMatrix() returns, so js/route.js can treat this as one more provider.
// `snapped` is a per-coordinate boolean: false means that stop was off-network
// (nothing within SNAP_RADIUS_M) and its whole row/column is Infinity, which is
// the caller's cue to price it crow-flies via straightLineNode().
//
// Like decodePack, the work lives in ONE generator (matrixSteps) drained two
// ways: matrix() loops it to completion, matrixAsync() awaits pause() after
// every row. A yield sits after each fillRow and never inside one — every
// search shares g._scratch, and a pause mid-row would let another search
// overwrite it.
function* matrixSteps(g, coords){
  const n = coords.length;
  const snaps = coords.map(c => snap(g, c));
  const D = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  const T = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  for(let i = 0; i < n; i++){ D[i][i] = 0; T[i][i] = 0; }
  for(let i = 0; i < n; i++){
    if(snaps[i]) fillRow(g, snaps[i], snaps, D[i], T[i], i);
    yield;
  }
  return { D, T, snapped: snaps.map(Boolean) };
}

export function matrix(g, coords){
  const it = matrixSteps(g, coords);
  let r = it.next();
  while(!r.done) r = it.next();
  return r.value;
}

// The same matrix, handing control back between rows instead of freezing the
// thread. `pause` is optional and defaults to makePause()'s 12 ms budget.
export async function matrixAsync(g, coords, pause = makePause()){
  const it = matrixSteps(g, coords);
  let r = it.next();
  while(!r.done){
    await pause();
    r = it.next();
  }
  return r.value;
}

// One origin's row of the matrix, written into the caller's `dRow`/`tRow`. `self`
// is the origin's own index among `snaps` (−1 when the origin is not one of them).
// Factored out of `matrix` so a MOVING origin costs one Dijkstra instead of a whole
// re-matrix — see matrixRow.
function fillRow(g, from, snaps, dRow, tRow, self){
  // Every node that any target's snap could be entered from.
  const want = new Set();
  for(let j = 0; j < snaps.length; j++){
    if(j === self || !snaps[j]) continue;
    want.add(g.segFrom[snaps[j].seg]);
    want.add(g.segTo[snaps[j].seg]);
  }
  if(!want.size) return;
  const res = dijkstra(g, from, want, false);
  for(let j = 0; j < snaps.length; j++){
    if(j === self) continue;
    const to = snaps[j];
    if(!to) continue;
    const ends = snapEnds(g, to);
    // Arrive at either end of the target segment, then drive the remaining
    // part-segment inwards to the snapped point.
    let bestSec = Infinity, bestM = Infinity;
    const viaFrom = res.cost(ends.fromNode) + ends.inFromFrom;
    if(viaFrom < bestSec){ bestSec = viaFrom; bestM = res.dist(ends.fromNode) + ends.mFrom; }
    const viaTo = res.cost(ends.toNode) + ends.inFromTo;
    if(viaTo < bestSec){ bestSec = viaTo; bestM = res.dist(ends.toNode) + ends.mTo; }
    const direct = sameSegmentDirect(g, from, to);
    if(direct.sec < bestSec){ bestSec = direct.sec; bestM = direct.m; }
    dRow[j] = Number.isFinite(bestM) ? bestM : Infinity;
    tRow[j] = Number.isFinite(bestSec) ? bestSec / 60 : Infinity;
  }
}

// The drive from ONE origin to each of `coords` — `matrix`'s row without the
// matrix. The Drive screen re-prices its ETAs after every logged stop and every
// three minutes, and between those the stops do not move: only the truck does. So
// the stop×stop block is measured once and cached, and this pays a single Dijkstra
// for the origin row that actually changed. `snapped` false means the origin itself
// is off-network and the row is all Infinity.
export function matrixRow(g, fromCoord, coords){
  const n = coords.length;
  const D = new Array(n).fill(Infinity), T = new Array(n).fill(Infinity);
  const from = snap(g, fromCoord);
  if(!from) return { D, T, snapped: false };
  fillRow(g, from, coords.map(c => snap(g, c)), D, T, -1);
  return { D, T, snapped: true };
}

// The driven path between two coordinates as [[lat,lng], …], ready for
// encodePolyline() in js/route.js. Empty array when either end is off-network
// or nothing connects them — callers draw a straight line in that case, which
// is the behaviour a missing legGeometry already produces today.
export function path(g, fromCoord, toCoord){
  return pathDetail(g, fromCoord, toCoord).points;
}

// The same drive, with the SEGMENTS it ran over and the direction each was
// driven in — everything js/directions.js needs to name the roads and measure
// the turns. `path()` is the thin wrapper, so there is one routing code path
// rather than two that can disagree.
//   { points: [[lat,lng], …], legs: [{ seg, forward }, …] }
// `forward` means driven from the segment's `from` node toward its `to` node,
// which is what decides where its shape starts and which way it is pointing.
export function pathDetail(g, fromCoord, toCoord){
  const none = { points: [], legs: [] };
  const a = snap(g, fromCoord), b = snap(g, toCoord);
  if(!a || !b) return none;
  const ends = snapEnds(g, b);
  const want = new Set([ends.fromNode, ends.toNode]);
  const res = dijkstra(g, a, want, true);
  const viaFrom = res.cost(ends.fromNode) + ends.inFromFrom;
  const viaTo   = res.cost(ends.toNode)   + ends.inFromTo;
  const direct  = sameSegmentDirect(g, a, b);
  if(!Number.isFinite(Math.min(viaFrom, viaTo, direct.sec))) return none;

  // A straight run along one segment never touches the node graph.
  if(direct.sec <= viaFrom && direct.sec <= viaTo){
    const pts = betweenOnSegment(g, a.seg, a, b);
    const forward = shapePosition(g, a.seg, b).at >= shapePosition(g, a.seg, a).at;
    return { points: dedupe(pts), legs: [{ seg: a.seg, forward }] };
  }

  const endNode = viaFrom <= viaTo ? ends.fromNode : ends.toNode;
  // Walk the predecessor chain back to the source, collecting whole segments.
  const chain = [];
  const s = g._scratch;
  let cur = endNode;
  let guard = 0;
  while(cur >= 0 && s.prevSeg[cur] >= 0 && guard++ < g.segCount + 4){
    chain.push({ seg: s.prevSeg[cur], to: cur });
    cur = s.prevNode[cur];
  }
  chain.reverse();

  // The part-segment out of the source, trimmed at the snap: `cur` is whichever
  // end of the source segment the path actually left by, so driving order is
  // "toward to" only when that end IS the segment's to-node.
  const out = partialSegment(g, a.seg, a, cur === g.segTo[a.seg]);
  const legs = [{ seg: a.seg, forward: cur === g.segTo[a.seg] }];
  for(const { seg, to } of chain){
    const pts = segmentPoints(g, seg);
    const ordered = to === g.segTo[seg] ? pts : pts.slice().reverse();
    for(const p of ordered) out.push(p);
    legs.push({ seg, forward: to === g.segTo[seg] });
  }
  // The part-segment into the target, walked from the arrival node inwards and
  // then reversed so the whole polyline stays in driving order.
  const tail = partialSegment(g, b.seg, b, endNode === g.segTo[b.seg]);
  for(let i = tail.length - 1; i >= 0; i--) out.push(tail[i]);
  // partialSegment walks OUTWARD from the snap toward endNode and the result is
  // reversed above, so arriving at the segment's `to` node means the last leg is
  // driven backwards along it.
  //
  // Unless the target sits on the segment we ARRIVED along, in which case the
  // tail is the same segment again — and adding it produced a phantom "make a
  // U-turn" at the end of a route that never turned round. The polyline is
  // fine either way; only the leg list would double up.
  if(legs[legs.length - 1].seg !== b.seg)
    legs.push({ seg: b.seg, forward: endNode !== g.segTo[b.seg] });
  return { points: dedupe(out), legs };
}

// Consecutive identical points make for a fatter polyline and nothing else;
// the joins above always repeat a node.
function dedupe(points){
  const out = [];
  for(const p of points){
    const last = out[out.length - 1];
    if(last && Math.abs(last[0] - p[0]) < 1e-7 && Math.abs(last[1] - p[1]) < 1e-7) continue;
    out.push(p);
  }
  return out;
}
