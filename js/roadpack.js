// ── Offline road map packs: download, storage, selection ─────────────────────
// The side-effect half of on-device routing. js/roadgraph.js is pure and only
// ever sees an ArrayBuffer; this module is what fetches that buffer, keeps it in
// IndexedDB, and decides which district is in play.
//
// WHY PACKS ARE NOT IN sw.js's SHELL: they are megabytes. The app shell is
// re-fetched wholesale by refreshShell() on every ⟳ Force update from GitHub,
// and adding packs there would turn a crew's routine "get the latest app" into
// a multi-megabyte download on boat signal. Packs are downloaded deliberately,
// once, from Settings — and they survive an app refresh precisely because they
// live in IndexedDB rather than Cache Storage.
import { idb } from './idb.js';
import { store } from './store.js';
import { decodePack, packCovers } from './roadgraph.js';
// Skew guard: a phone can run this file beside an older cached roadgraph.js for
// as long as it likes, and a missing NAMED import is a link error that kills the
// capture page. So the async decode is reached through the namespace import and
// a typeof check (decodeGraph below), never through a named import that could
// fail to link against the older file.
import * as rg from './roadgraph.js';
import { pickPack } from './districts.js';

const MANIFEST_URL = 'maps/index.json';
const STORE = 'roadPacks';

// localStorage mirrors only the small descriptors (name, size, bbox) so the
// Settings list can paint offline without pulling megabytes of ArrayBuffer out
// of IndexedDB. The buffers themselves are the durable state and live in
// IndexedDB per the storage policy in AGENTS.md; this mirror is rebuildable and
// is reconciled against the real keys on every read.
const MIRROR_KEY = 'roadPackMeta';
const ACTIVE_KEY = 'roadPackActive';

// One decoded graph at a time. Decoding a real district takes about half a
// second on a PC and several seconds on a phone — which is why the decode
// yields (decodeGraph below) — and allocating a second district's adjacency and
// grid is not free; only one can be in play: a phone may HOLD several districts,
// but it routes on one of them per run.
let decoded = null;                  // { id, graph }
// In-flight read+decode promises keyed by district id: every caller that asks
// while a pack is being read and decoded shares that one promise instead of
// paying for the tens-of-megabytes read and the decode again (shareInFlight).
const loading = new Map();
// Bumped whenever a district's row changes or disappears (download, delete,
// reset). A load notes it before it reads and only stores its decode if the
// counter has not moved by the time the decode lands — a load that finishes
// after its district was replaced still returns its graph to its own callers,
// it just does not cache it.
let loadGen = 0;
// Districts we already know are unusable, so we neither retry them every run nor
// let one corrupt pack stand in for the good ones beside it. A Set rather than a
// single id precisely because there can now be several installed.
const decodeFailed = new Set();

// Share one in-flight operation between every caller that asks while it is
// running: returns the promise already stored under `key`, else calls run(),
// stores its promise, and removes the entry when it settles — resolved OR
// rejected, so a failure is never cached and the next caller retries. A run
// that throws synchronously gives a rejected promise and leaves nothing in the
// map.
export function shareInFlight(map, key, run){
  const existing = map.get(key);
  if(existing) return existing;
  let p;
  try { p = Promise.resolve(run()); }
  catch(e){ return Promise.reject(e); }
  map.set(key, p);
  const done = () => { if(map.get(key) === p) map.delete(key); };
  p.then(done, done);
  return p;
}

// The one decode path: the yielding async twin when roadgraph.js exports one,
// the synchronous decodePack when it does not (see the import above for why the
// async form is reached through the namespace + typeof check).
async function decodeGraph(buf){
  return typeof rg.decodePackAsync === 'function' ? await rg.decodePackAsync(buf) : decodePack(buf);
}

function readMirror(){
  try { const v = JSON.parse(store.get(MIRROR_KEY) || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function writeMirror(list){ store.set(MIRROR_KEY, JSON.stringify(list)); }

// The districts actually on this phone. Reads only the KEYS — pulling whole
// rows here would load every pack's bytes just to render a settings list.
export async function installedPacks(){
  const ids = (await idb.keys(STORE)) || [];
  const mirror = readMirror();
  const list = ids.map(id => mirror.find(m => m.id === id) || { id, name: id, bytes: 0, bbox: null });
  // Drop mirror entries whose pack is gone (a failed write, a cleared origin).
  if(mirror.length !== list.length) writeMirror(list);
  return list;
}

export function activePackId(){ return store.get(ACTIVE_KEY) || ''; }

export async function setActivePack(id){
  store.set(ACTIVE_KEY, id || '');
  if(decoded && decoded.id !== id) decoded = null;
}

// The district catalogue published with the app. Needs signal; the Settings
// screen falls back to installedPacks() when this throws.
export async function fetchManifest(){
  const res = await fetch(MANIFEST_URL, { cache: 'no-cache' });
  if(!res.ok) throw new Error(`manifest HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data && data.districts) ? data.districts : [];
}

// Download one district and store it. onProgress({received, total}) fires as the
// body streams so a several-MB pull on boat signal shows movement rather than
// looking hung. Rejects (and stores nothing) on any failure — a half-written
// pack that decoded into a partial district would silently misroute.
export async function downloadPack(entry, onProgress){
  const res = await fetch(entry.file, { cache: 'no-cache' });
  if(!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || entry.bytes || 0;

  let buf;
  if(res.body && typeof res.body.getReader === 'function'){
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for(;;){
      const { done, value } = await reader.read();
      if(done) break;
      chunks.push(value);
      received += value.length;
      onProgress && onProgress({ received, total });
    }
    const joined = new Uint8Array(received);
    let at = 0;
    for(const c of chunks){ joined.set(c, at); at += c.length; }
    buf = joined.buffer;
  } else {
    buf = await res.arrayBuffer();
    onProgress && onProgress({ received: buf.byteLength, total: total || buf.byteLength });
  }

  // Decode before storing: a pack that can't be read is a download to redo, not
  // a row to keep. Same yielding decode loadGraph uses.
  await decodeGraph(buf.slice(0));

  const row = {
    id: entry.id, name: entry.name, bbox: entry.bbox,
    bytes: buf.byteLength, builtAt: entry.builtAt || '', buf,
  };
  const ok = await idb.put(STORE, row);
  if(ok === null) throw new Error('could not save the map (storage full?)');

  const meta = { id: row.id, name: row.name, bbox: row.bbox, bytes: row.bytes, builtAt: row.builtAt };
  writeMirror([...readMirror().filter(m => m.id !== row.id), meta]);
  if(!activePackId()) await setActivePack(row.id);
  // The row for this district just changed under anyone mid-load: raise the
  // generation so a decode in flight from the OLD row returns its graph to its
  // callers but does not cache it over the fresh one.
  loadGen++;
  if(decoded && decoded.id === row.id) decoded = null;
  // A fresh download of a district that was unreadable deserves another go.
  decodeFailed.delete(row.id);
  return meta;
}

export async function deletePack(id){
  await idb.del(STORE, id);
  writeMirror(readMirror().filter(m => m.id !== id));
  loadGen++;   // any decode in flight for this district must not cache over the delete
  if(decoded && decoded.id === id) decoded = null;
  decodeFailed.delete(id);
  if(activePackId() === id){
    const left = await installedPacks();
    await setActivePack(left.length ? left[0].id : '');
  }
}

// The decoded graph to route on, or null. Decoding is lazy — the first Optimize
// pays it, not every page load, because most sessions never route at all.
//
// `coords` is the run being measured. A phone can hold several districts, so
// the one to use is whichever covers the most of THIS run — worked out from the
// descriptors alone (`pickPack`), because deciding by decoding each candidate
// would defeat the point of only ever holding one graph. The winner becomes the
// active district, so the Settings line keeps naming what is actually in use.
// Called without coords (the geocode path often has no centre) it behaves
// exactly as it always did: the active district, else the first installed.
//
// `opts.switchActive:false` picks the pack for this run WITHOUT persisting the
// pick. Unattended callers need it. The Drive screen re-prices its ETAs every
// three minutes and after every logged stop, and a background tick that silently
// re-points the crew's district — renaming the Settings line nobody asked it to
// touch — is the "an unattended refresh is not a Download with the prompts
// removed" rule from AGENTS.md, applied to the map instead of the worklist.
// There is a mechanical cost too: setActivePack drops the decoded graph whenever
// the id moves, so two callers disagreeing about the active district would throw
// away the decode on every tick and pay for it again on the next.
export async function loadGraph(coords, opts){
  const switchActive = !(opts && opts.switchActive === false);
  // Known-bad districts are dropped BEFORE the choice, not after it: a corrupt
  // pack that happened to cover the run would otherwise win the scoring and
  // return null, hiding a perfectly good district beside it.
  const installed = (await installedPacks()).filter(p => !decodeFailed.has(p.id));
  const id = pickPack(installed, coords, activePackId());
  if(!id) return null;
  if(switchActive && id !== activePackId()) await setActivePack(id);
  if(decoded && decoded.id === id) return decoded.graph;
  // One read + one decode per district, shared by every caller that arrives
  // while it is running: the pack is tens of megabytes and the decode takes
  // seconds on a phone, so unguarded callers arriving together used to pay for
  // the read and the decode once each.
  return shareInFlight(loading, id, async () => {
    const gen = loadGen;                 // noted BEFORE the read
    const row = await idb.get(STORE, id);
    if(!row || !row.buf) return null;
    try {
      const graph = await decodeGraph(row.buf);
      if(gen === loadGen) decoded = { id, graph };
      return graph;
    } catch(e){
      // A corrupt pack must not wedge every future run; remember and move on.
      console.warn('road pack unusable, ignoring:', e);
      decodeFailed.add(id);
      return null;
    }
  });
}

// How much of a run this graph can actually measure. Returns
// { covered, total, ratio, outside } — route.js uses it to decide between
// routing locally, pricing a few stray stops crow-flies, or declining to the
// next provider entirely.
export function coverage(graph, coords){
  const total = coords.length;
  if(!graph || !total) return { covered: 0, total, ratio: 0, outside: coords.map((_, i) => i) };
  const outside = [];
  for(let i = 0; i < total; i++) if(!packCovers(graph, coords[i])) outside.push(i);
  const covered = total - outside.length;
  return { covered, total, ratio: total ? covered / total : 0, outside };
}

// Test seam + a way for Settings to force a re-read after a delete/download.
export function resetGraphCache(){ decoded = null; decodeFailed.clear(); loadGen++; }
