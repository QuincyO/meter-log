// ── Route optimization (land mode) ───────────────────────────────────────────
// Turns a worklist of pending orders into the most efficient open driving path.
// One entry point, optimizeRoute(), runs the whole pipeline ON THE PHONE:
//
//   1. geocode every order's text address → coords (Google Geocoding API),
//      biased AND hard-bounded to GEO_RADIUS_KM around the crew (wrong-town
//      matches park instead), re-geocoding previously stored pins that fall
//      outside the circle — a stored pin is only ever REPLACED by a successful
//      new match (or an explicit which-town pick), never blanked: a miss or an
//      ambiguity keeps the last good pin and parks the order by flag, so the
//      pin survives to the Worklist sheet for future runs; results cached ON
//      the order;
//   2. pull a road-distance matrix from the Google Routes API (tiled in
//      625-element requests), falling back to straight-line (haversine)
//      distances when the call fails OR the monthly element budget is spent —
//      Google bills the matrix per stop-PAIR (a 25-stop day ≈ 676 elements
//      against 10k free/month), so MATRIX_FREE_ELEMENTS below is the
//      per-device guard that keeps the key from billing past the free tier;
//   3. solve the open-path TSP locally (nearest-neighbour + 2-opt + Or-opt),
//      pinned so the route can start at the phone, end toward home, or retain
//      the list's first order as its start — milliseconds even for ~200 stops;
//      the network time above dominates.
//
// Google is hit with bare fetch() — NEVER apiGet/apiPost, which inject the Apps
// Script token + URL. This module deliberately does not import api.js: the
// Apps Script backend is not in this path (see CLAUDE.md — the whole point is
// to keep the heavy work off the Apps Script cloud). The key is API-restricted
// + quota-capped so it can't bill past the free tier (see DEPLOY.md — no
// referrer restriction: the Geocoding web service rejects those keys).
import { GMAPS_API_KEY, ORS_API_KEY } from './config.js';
import { idb } from './idb.js';
import { store } from './store.js';
import { stamp, localDate } from './time.js';
import { matrix as roadGraphMatrix, matrixRow, path as roadGraphPath, geocodeAddress, hasAddresses } from './roadgraph.js';
import * as roadGraphLib from './roadgraph.js';
import { loadGraph, coverage } from './roadpack.js';
import { directionsBetween, canGiveDirections } from './directions.js';

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const MATRIX_URL  = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';

// OpenRouteService — the free hosted BACKUP for both lookups (config.js
// ORS_API_KEY). Geocoding is Pelias (GeoJSON, lng/lat); the matrix is a single
// POST capped at ORS_MATRIX_MAX location-PAIRS (the free plan's 3,500 ≈ 59
// stops) — a bigger list skips ORS and solves straight-line. Only ever reached
// when the Google/OSRM primary returns nothing; see optimizeRoute.
const ORS_GEOCODE_URL = 'https://api.openrouteservice.org/geocode/search';
const ORS_MATRIX_URL  = 'https://api.openrouteservice.org/v2/matrix/driving-car';
const ORS_MATRIX_MAX  = 3500;

// Google allows ~50 geocodes/sec; the small gap just keeps a 189-address run
// polite and the progress line readable.
const GEOCODE_MS    = 120;
// One Google address lookup may take this long before it counts as "no signal".
// fetch() has no timeout of its own, and on thin signal a 30-order list would
// otherwise sit on each address in turn.
const GOOGLE_GEOCODE_TIMEOUT_MS = 8000;

// This module knows the Google-first address ladder (geocodeOne opts.googleFirst,
// optimizeRoute opts.geocodeGoogleFirst). worklist.js reads it by namespace before
// asking for that ladder: beside an OLDER cached route.js the new options would be
// ignored and every tap would fall through offline → Google → ORS, which is the
// quota burn of 2026-11-16. Without this flag it sends the old opts.offlineGeocode.
export const GEOCODE_GOOGLE_FIRST = true;

// Matrix guardrails. One computeRouteMatrix request caps at 625 elements
// (origins × destinations), so an N×N matrix is tiled from BLOCK×BLOCK chunks.
// MATRIX_FREE_ELEMENTS is THIS DEVICE's share of the 10k-elements/month free
// tier — spent elements are tracked in localStorage and a run that would blow
// the remainder solves on straight-line instead (see matrixBudget below).
// Several devices optimizing daily share one billing account: lower this (or
// rely on the DEPLOY.md budget alert) if that's your fleet.
const BLOCK                = 25;
const MATRIX_MS            = 200;
const MATRIX_FREE_ELEMENTS = 9000;
const GEO_RADIUS_KM = 240;    // only match addresses this close to the crew — a
                             // same-named street one region over must park, not
                             // match. Single tune knob; optimizing far from the
                             // route area gates on the list's own median instead
                             // (see optimizeRoute).
const AMBIG_KM      = 2;     // rival matches count as "different places" only in
                             // different localities AND farther apart than this
const LOCATE_MS     = 8000;  // GPS wait cap for the gate center (coarse is fine)

const sleep = ms => new Promise(r => setTimeout(r, ms));

// A worklist item counts as "located" only with two real numbers for coords.
// The null/'' guards matter: Number(null) and Number('') are both 0, so a
// missing item or blank cell would otherwise "locate" at 0,0 in the Atlantic.
// Exported: worklist.js uses it for the directions handoff and parked checks.
export function coordsOf(item){
  const lat = item && item.lat, lng = item && item.lng;
  if(lat == null || lat === '' || lng == null || lng === '') return null;
  return (isFinite(Number(lat)) && isFinite(Number(lng)))
    ? { lat: Number(lat), lng: Number(lng) } : null;
}

// Parked = excluded from routing: the address didn't map (geoFail), matched
// several towns (geoAmbig), or has no pin at all. A parked order can still
// CARRY coords — a stale pin whose re-geocode missed keeps its last good pin
// (never blanked) but must not be routed on it. Exported: planner.js keys the
// map's warning markers on it.
export function isParked(item){
  return !!(item && (item.geoFail || (item.geoAmbig && item.geoAmbig.length))) || !coordsOf(item);
}

// One position fix for the geocode gate and, when requested, the route start.
// An explicit start asks for a fresh high-accuracy fix; the normal geocode-only
// path accepts a recent coarse fix. Never rejects: denied/unanswered location
// prompts resolve null so optimization can fall back instead of hanging.
function currentPosition(maxMs, fresh=false){
  if(typeof navigator === 'undefined' || !('geolocation' in navigator)) return Promise.resolve(null);
  const fix = new Promise(res => navigator.geolocation.getCurrentPosition(
    p => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
    () => res(null),
    { enableHighAccuracy:fresh, timeout:maxMs, maximumAge:fresh ? 0 : 120000 }));
  const cap = new Promise(res => setTimeout(() => res(null), maxMs + 2000));
  return Promise.race([fix, cap]);
}

// Independent medians of lat/lng over the located items — median, not mean, so
// the wrong-region outliers this run is about to heal can't drag the center.
function medianCenter(items){
  const pts = (items || []).map(coordsOf).filter(Boolean);
  if(!pts.length) return null;
  const mid = a => { a.sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  return { lat: mid(pts.map(p => p.lat)), lng: mid(pts.map(p => p.lng)) };
}

// ── forward geocoding ────────────────────────────────────────────────────────
// Fill lat/lng on every pending order that lacks them — and REVALIDATE the ones
// that have them: a stored pin farther than GEO_RADIUS_KM from the gate center
// is stale (the wrong-town matches this circle exists to prevent), so the
// address is re-geocoded inside the circle. A stored pin is NEVER blanked:
// only a successful new match replaces it — a miss (geoFail) or an ambiguity
// (geoAmbig) keeps the last good pin and parks the order by flag (isParked),
// so the pin still rides the next Worklist upload. Each result (or flag) is
// persisted to IndexedDB immediately — that persisted copy IS the cache, so a
// cancelled or retried run only re-hits the addresses still unresolved, and
// in-radius items cost zero network. An ambiguous match (same address in
// several places) deliberately gets no NEW coords — the route must not
// silently pick a town; the card shows the choices instead (worklist.js).
// The ", ON, Canada" text bias stays: the crew ranges province-wide, and the
// circle (not the text) is what pins the region.
//
// A TYPED pin (exactPin — the address was entered as coordinates, see
// coordsFromText) is the one pin that is never asked about again. Both re-checks
// below look the address TEXT up, and once the nearest house has been written
// over the coordinates (worklist.js confirmFoundAddresses) the text is no longer
// where the order is: a re-lookup would move roadside equipment onto a house.
//
// `mode` picks the ladder geocodeOne runs (see there): { offlineOnly } is the old
// fully-offline tap, { googleFirst, noOrs } the phone's two presses since
// 2026-12-01, and {} the planner's offline → Nominatim → Google → ORS.
// Returns the run's state: { googleDown, offlineCovered }.
async function geocodeAll(items, onProgress, center, geoUrl, mode = {}){
  let done = 0;
  const shared = sharedPinIds(items);
  // One object for the whole run. googleDown is set by the first lookup that
  // finds Google unreachable (no signal, a timeout, a refused or spent key), and
  // every address after it goes straight to the district index: one failure is
  // enough, or a dead-signal run waits out a timeout per order.
  const run = { googleDown: false, googleNone: false, offlineCovered: 0 };
  const today = localDate();
  for(const item of items){
    const c = coordsOf(item);
    const stale = !item.exactPin && !!(c && center && haversine(c, center) > GEO_RADIUS_KM * 1000);
    if(c && !stale && (item.geoFail || item.geoAmbig)){
      // In-radius pin with leftover parked flags (a previous run's miss, gate
      // has since moved into range) — heal, or the order stays parked forever:
      // only the !c || stale branch below ever re-processes an item.
      item.geoFail = false; item.geoAmbig = undefined;
      const stored = (await idb.get('worklist', item.id)) || item;
      await idb.put('worklist', Object.assign({}, stored, {
        geoFail: false, geoAmbig: undefined, updatedAt: stamp() }));
    }
    if(!c || stale){
      // Google said "no such address" for this exact text earlier today: don't
      // spend another lookup on it. An order nobody can place is asked about on
      // EVERY press, and that is what emptied the shared daily cap on 2026-11-16.
      // The key holds the text, so a corrected address is asked about again.
      const missKey = today + '|' + String(item.address || '').trim();
      run.googleNone = false;
      const hit = await geocodeOne(item.address, center, geoUrl, geoProvenance, onProgress,
        { offlineOnly: !!mode.offlineOnly, googleFirst: !!mode.googleFirst, noOrs: !!mode.noOrs,
          skipGoogle: item.geoGoogleMiss === missKey, run });
      if(run.googleNone) item.geoGoogleMiss = missKey;
      if(hit && !hit.ambig){
        item.lat = hit.lat; item.lng = hit.lng; item.geoSource = hit.source || '';
        item.geoFail = false; item.geoAmbig = undefined;
        // The geocoder's own wording of the address — the town it found. Kept
        // (phone-only, like geoSource) so the town can be written onto the
        // order when there is no signal to ask Google about the pin.
        item.geoLabel = hit.label || '';
        item.exactPin = hit.source === 'coords';
      } else if(hit){
        item.geoSource = hit.source || '';
        item.geoFail = false; item.geoAmbig = hit.ambig;
      } else {
        item.geoFail = true; item.geoAmbig = undefined;
      }
      // Persist coords (or the flags) back onto the stored order.
      const stored = (await idb.get('worklist', item.id)) || item;
      await idb.put('worklist', Object.assign({}, stored, {
        lat: item.lat, lng: item.lng, geoFail: item.geoFail, geoAmbig: item.geoAmbig,
        geoSource: item.geoSource, geoLabel: item.geoLabel, exactPin: item.exactPin,
        // Phone-only, like geoSource: worklist.js wireShape is an allow-list.
        ...(item.geoGoogleMiss ? { geoGoogleMiss: item.geoGoogleMiss } : {}),
        updatedAt: stamp() }));
      await sleep(GEOCODE_MS);
    } else {
      geoProvenance.cached++;
      if(shared.has(item.id) && !item.exactPin) await repinShared(item, c, center);
    }
    onProgress && onProgress({ phase:'geocode', done: ++done, total: items.length });
  }
  return run;
}

// A stored pin that another address also sits on (sharedPinIds) is asked about
// again, and ONLY of the district index: it is free and local, so no quota is
// spent second-guessing a pin (true on both presses, whatever ladder a NEW
// address takes). This is what repairs a
// list pinned before 2026-11-18, when every number past the end of a town's
// range landed on that town's last address point — otherwise the fix would
// reach new orders only, and the bad pins would have to be retyped one by one.
// Only a clean single answer moves the pin. A miss or a "pick a town" leaves
// the order exactly as it was: it was routable a moment ago and must stay so.
async function repinShared(item, c, center){
  const hit = await offlineGeocode(item.address, center);
  if(!hit || hit.ambig || haversine(hit, c) < 1) return;
  item.lat = hit.lat; item.lng = hit.lng; item.geoSource = 'offline';
  const stored = (await idb.get('worklist', item.id)) || item;
  await idb.put('worklist', Object.assign({}, stored, {
    lat: hit.lat, lng: hit.lng, geoSource: 'offline', updatedAt: stamp() }));
}

// One address → {lat, lng, label} — plus an `ambig` candidate list when it
// matches several distinct places — or null. Never throws: a network/parse
// failure is just a miss, and the caller parks the order for manual fixing.
// PROVIDERS: an optional self-hosted Nominatim FIRST when `geoUrl` is passed
// (the desktop planner's local, zero-API path), then Google, then
// OpenRouteService (config.js ORS_API_KEY, blank = disabled) — so a local miss
// or a rejected/over-quota Google key still resolves instead of parking every
// order. That is the DEFAULT ladder (the planner, the Settings home pin). The
// phone's Optimize presses ask for a different one, Google first with the
// district index as the backup: see opts.googleFirst below.
// With a center the search is biased to a
// GEO_RADIUS_KM box around it, but the provider bounds are a SOFT bias only
// (never a hard filter), so the local haversine gate in pickBest() is what
// actually gates: an out-of-circle result can only park an order, never keep a
// far-away wrong pin. Exported: capture.js pins the Settings home address and
// worklist.js retries it with this same call.

// The last KEY-level Google rejection seen (REQUEST_DENIED etc.), and whether
// the ORS backup produced any returned hit — both reset per optimizeRoute run.
// geoKeyError surfaces as geoReason ("the key is broken" ≠ "no match"), but is
// suppressed when orsGeoUsed carried the run — without route.js touching UI.
let geoKeyError = null;
let orsGeoUsed = false;
// Whether a local (Nominatim) URL was in play and a lookup still had to fall
// through to Google/ORS because the local geocoder came up empty — surfaced as
// a reassuring `note` so a thin local map is visible without alarming.
let geoFellBack = false;

function blankGeocodingProvenance(){
  return { cached:0,
    offline:{ attempted:0, resolved:0 },
    nominatim:{ attempted:0, resolved:0 }, google:{ attempted:0, resolved:0 },
    ors:{ attempted:0, resolved:0 }, parked:0 };
}
let geoProvenance = blankGeocodingProvenance();

function providerEvent(onProgress, activity, provider, status){
  onProgress && onProgress({ phase:'provider', activity, provider, status });
}

// opts.googleFirst: the PHONE's ladder on both Optimize presses (owner's decision,
// 2026-12-01, reversing the fully-offline tap of 2026-11-16). Google is asked
// first; the district index is the backup, and an order parks only when neither
// can place it:
//   1. Google — unless the phone is offline, this run already found Google
//      unreachable (opts.run.googleDown), or Google already said "no match" for
//      this text today (opts.skipGoogle; see geocodeAll);
//   2. a PRECISE Google answer, or its pick-a-town list, is the answer;
//   3. else the district index, whose answer wins — its pick-a-town question
//      included, because a tie between towns is the installer's to settle;
//   4. else Google's ROUGH pin, if it had one (a street centre or a town: the
//      answers Look up online marks "not this number");
//   5. else OpenRouteService, unless opts.noOrs. The TAP passes noOrs: it never
//      spent the ORS quota before and still does not. The hold does not.
// opts.run is geocodeAll's per-run state. A caller with one address to ask
// (worklist.js homePin / crewStartPin) passes none and gets a fresh one.
// opts.offlineLookup replaces the district lookup; the tests use it, because node
// has no IndexedDB to hold a pack.
//
// opts.offlineOnly: the district's address index and nothing else — a miss is a
// miss and the order parks. This was the phone's Optimize TAP from 2026-11-16 to
// 2026-12-01, and an older cached worklist.js still sends it, so it stays and it
// outranks googleFirst.
//
// With neither option the ladder is the one below, district index first: the
// desktop planner and the Settings home pin.
export async function geocodeOne(address, center, geoUrl, stats=null, onProgress=null, opts={}){
  const text = String(address || '').trim();
  if(!text) return null;
  // Coordinates typed as the address are the answer, not a question: no
  // provider, no quota, no radius gate (that gate is for a geocoder's guess).
  const typed = coordsFromText(text);
  if(typed) return { lat: typed.lat, lng: typed.lng, label: text, source: 'coords' };
  if(opts && opts.googleFirst && !opts.offlineOnly)
    return geocodeGoogleFirst(text, center, stats, onProgress, opts);
  const tryProvider = async (provider, lookup) => {
    if(stats) stats[provider].attempted++;
    providerEvent(onProgress, 'geocoding', provider, 'attempted');
    const hit = await lookup();
    if(hit){
      if(stats) stats[provider].resolved++;
      providerEvent(onProgress, 'geocoding', provider, 'resolved');
      return { ...hit, source:provider };
    }
    providerEvent(onProgress, 'geocoding', provider, 'missed');
    return null;
  };
  // Provider −1: the downloaded district's own address index. Tried before
  // anything on the network on THIS ladder — it is free, instant, and works with
  // the radio off. A miss just falls through to the providers below, so a thin
  // OSM area still geocodes when there's signal.
  const offline = await tryProvider('offline', () => offlineGeocode(text, center));
  if(offline) return offline;
  if(opts && opts.offlineOnly) return null;
  // Provider 0 (planner only): a self-hosted Nominatim, tried FIRST when its URL
  // is passed, so a normal planning run makes no external geocoding call.
  if(geoUrl){
    const n = await tryProvider('nominatim', () => nominatimGeocode(text, center, geoUrl));
    if(n) return n;
  }
  const g = await tryProvider('google', () => googleGeocode(text, center));
  if(g){ if(geoUrl) geoFellBack = true; return g; }
  if(ORS_API_KEY){
    const o = await tryProvider('ors', () => orsGeocode(text, center));
    if(o){ orsGeoUsed = true; if(geoUrl) geoFellBack = true; return o; }
  }
  return null;
}

// A Google error that means "Google cannot be asked right now", as opposed to
// "Google has no answer for this address": the request never came back (no
// signal, or the timeout in googleHits), the server refused it, or the key is
// rejected or out of quota. Any of these ends Google for the rest of the run.
function googleUnreachable(error){
  return error === 'network' || /^HTTP /.test(error)
    || /^(REQUEST_DENIED|OVER_QUERY_LIMIT|OVER_DAILY_LIMIT)$/.test(error);
}

// The opts.googleFirst ladder — see geocodeOne for the rule and its reasons.
// The Google step is counted by hand, not through a tryProvider: a rough Google
// answer that the district index then beats was asked but did not resolve the
// address, and the provenance must not say both did.
async function geocodeGoogleFirst(text, center, stats, onProgress, opts){
  const run = opts.run || {};
  const note = (provider, status) => {
    if(stats && stats[provider] && status !== 'missed') stats[provider][status]++;
    providerEvent(onProgress, 'geocoding', provider, status);
  };
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  // Did Google fail to be ASKED (as opposed to asked and beaten)? Then a pin from
  // the district index is the backup doing its job, and the run says so.
  let unasked = !online || !!run.googleDown;
  let rough = null;
  if(online && !run.googleDown && !opts.skipGoogle){
    note('google', 'attempted');
    const res = await googleHits(text, center);
    if(res.error){
      if(googleUnreachable(res.error)){ run.googleDown = true; unasked = true; }
    } else if(!res.hits.length){
      run.googleNone = true;                 // ZERO_RESULTS: remembered for the day
    } else {
      const hit = pickBest(res.hits, center);
      // pickBest keys on the first hit inside the circle; so does this.
      const first = res.hits.find(h => !(center && haversine(h, center) > GEO_RADIUS_KM * 1000));
      if(hit && !(first && /^(GEOMETRIC_CENTER|APPROXIMATE)$/.test(first.kind || ''))){
        note('google', 'resolved');
        return { ...hit, source: 'google' };
      }
      rough = hit;
    }
    // A rough answer is settled below: it resolves only if the district has nothing.
    if(!rough) note('google', 'missed');
  }
  note('offline', 'attempted');
  const offline = await (opts.offlineLookup || offlineGeocode)(text, center);
  if(offline){
    if(rough) note('google', 'missed');
    note('offline', 'resolved');
    if(unasked) run.offlineCovered = (run.offlineCovered || 0) + 1;
    return { ...offline, source: 'offline' };
  }
  note('offline', 'missed');
  if(rough){
    note('google', 'resolved');
    return { ...rough, source: 'google' };
  }
  if(!opts.noOrs && ORS_API_KEY && online){
    note('ors', 'attempted');
    const o = await orsGeocode(text, center);
    if(o){ orsGeoUsed = true; note('ors', 'resolved'); return { ...o, source: 'ors' }; }
    note('ors', 'missed');
  }
  return null;
}

// "42.933446,-81.486452" → { lat, lng }, else null. Some orders have no address
// — railway lights on the side of a road — so the Street box takes a position
// copied out of a maps app instead. The WHOLE text must be the pair and both
// numbers need a decimal point, so nothing that could be an address ("12, 34",
// "1234 Glendon Dr, Komoka") is ever read as one.
export function coordsFromText(text){
  const m = String(text == null ? '' : text).trim()
    .match(/^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/);
  if(!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

// Rank normalized hits [{lat,lng,label,place}] into the geocodeOne result:
// hard-gate to GEO_RADIUS_KM around center, then detect ambiguity (the same
// address in distinct places — different `place` AND > AMBIG_KM apart, so
// same-town rivals like an address point vs its street centroid don't count).
// Surfaced, NEVER auto-picked. Shared by all providers so the gate can't drift
// between them.
//
// With a center, every candidate carries `km` (its distance from the center, to
// 0.1 km) and the nearest of the ones returned carries `near: true` — the pin the
// town picker highlights and "Use nearest town for all" takes. Both are phone-only
// (geoAmbig never leaves the device; wireShape is an allow-list).
//
// opts.nearest (the district index only) lists the candidates nearest-first. Its
// candidates are already equals (geocodeAddress has dropped every road the number
// doesn't fit), so distance is the useful order. The online providers keep their
// own relevance order: a nearer partial match must not be listed above the exact
// one. From 2026-11-18 to 2026-11-27 opts.nearest also TOOK the nearest town
// without asking when it was twice as close as the runner-up; the owner reversed
// that on 2026-11-27 — a tie is the installer's to pick, on a map, with the
// nearest highlighted and a one-tap "nearest for all" on the worklist.
export function pickBest(hits, center, opts = {}){
  const inCircle = (hits || []).filter(h =>
    h && isFinite(h.lat) && isFinite(h.lng) &&
    !(center && haversine(h, center) > GEO_RADIUS_KM * 1000));
  if(!inCircle.length) return null;
  const best = inCircle[0];
  const rivals = inCircle.filter(hh =>
    hh.place !== best.place && haversine(hh, best) > AMBIG_KM * 1000);
  if(rivals.length){
    const seen = {}; const cands = [];
    for(const hh of [best, ...rivals]){
      if(seen[hh.place]) continue;
      seen[hh.place] = 1;
      cands.push({ label: hh.label, lat: hh.lat, lng: hh.lng });
    }
    if(center){
      const far = c => haversine(c, center);
      if(opts.nearest) cands.sort((a, b) => far(a) - far(b));
      for(const c of cands) c.km = Math.round(far(c) / 100) / 10;
    }
    const ambig = cands.slice(0, 3);
    if(center){
      const near = ambig.reduce((m, c) => (c.km < m.km ? c : m), ambig[0]);
      near.near = true;
    }
    return { lat: ambig[0].lat, lng: ambig[0].lng, label: ambig[0].label, ambig };
  }
  return { lat: best.lat, lng: best.lng, label: best.label };
}

// Orders that share one EXACT pin with an order at a different address. At most
// one of them can be right, so geocodeAll asks the district index about each
// again. The comparison is the number-and-street part only: "12 Elm St" and
// "12 Elm St, Glencoe" are one address, and two meters at one address belong on
// one pin.
export function sharedPinIds(items){
  const ids = new Set();
  for(const group of sharedPinGroups(items)) for(const x of group) ids.add(x.id);
  return ids;
}

// The same orders, kept together: one array per pin, in list order. This is what
// the route map names under its warning, so the installer can see WHICH orders
// are on one spot and not only how many (owner's request, 2026-11-23).
export function sharedPinGroups(items){
  const spot = a => String(a || '').split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ');
  const byPin = new Map();
  for(const item of items || []){
    const c = coordsOf(item);
    if(!c) continue;
    const key = c.lat + ',' + c.lng;
    if(!byPin.has(key)) byPin.set(key, []);
    byPin.get(key).push(item);
  }
  return [...byPin.values()].filter(group => new Set(group.map(x => spot(x.address))).size >= 2);
}

// Provider −1 — the offline district pack (js/roadgraph.js `geocodeAddress`).
// Returns pickBest()'s hit shape, so the SAME radius gate and "⚠ pick a town"
// ambiguity rules apply here as to every network provider — a street name that
// recurs in two localities must never be silently resolved to one of them.
// Null (not a throw) on a missing/roads-only/unreadable pack: this is an
// accelerator, never a hard dependency.
async function offlineGeocode(text, center){
  try {
    // One address, so the only hint available is the crew's centre — and often
    // there isn't one, which is the no-coords path `loadGraph` falls back on.
    const graph = await loadGraph(center ? [center] : null);
    if(!graph || !hasAddresses(graph)) return null;
    return pickBest(geocodeAddress(graph, text), center, { nearest:true });
  } catch(e){
    console.warn('offline geocode failed:', e);
    return null;
  }
}

// Provider 1 — Google Geocoding. Records geoKeyError on a key-level status so
// the toast can name a broken key vs a plain no-match. Null on any failure.
async function googleGeocode(text, center){
  const res = await googleHits(text, center);
  return res.error ? null : pickBest(res.hits, center);
}

// Google's answers for one address, before anything chooses between them:
// { hits, error }. `error` is '' on an answer (ZERO_RESULTS included, with no
// hits), 'network' when the request never came back, else the HTTP or API status.
// Each hit keeps what kind of match it is (`kind`, Google's location_type, and
// `partial`), which the automatic path has no use for and lookupOnline shows.
async function googleHits(text, center){
  let url = `${GEOCODE_URL}?address=${encodeURIComponent(text + ', ON, Canada')}`
    + `&components=country:CA&region=ca`
    + `&key=${encodeURIComponent(GMAPS_API_KEY)}`;
  if(center){
    const dLat = GEO_RADIUS_KM / 111.32;
    const dLng = GEO_RADIUS_KM / (111.32 * Math.cos(center.lat * Math.PI / 180));
    url += `&bounds=${encodeURIComponent(
      `${center.lat - dLat},${center.lng - dLng}|${center.lat + dLat},${center.lng + dLng}`)}`;
  }
  // A lookup that has not answered in GOOGLE_GEOCODE_TIMEOUT_MS is "no signal",
  // the same as one that failed outright: `error: 'network'`.
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), GOOGLE_GEOCODE_TIMEOUT_MS) : null;
  try {
    const res = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
    if(!res.ok){ console.warn('Geocode failed: HTTP', res.status); return { hits: [], error: 'HTTP ' + res.status }; }
    const data = await res.json();
    // status covers ZERO_RESULTS, OVER_QUERY_LIMIT (the daily quota cap that
    // guarantees $0 — see DEPLOY.md), REQUEST_DENIED (bad/missing key) — all
    // just a miss here; the order parks (or falls to ORS) and can be retried.
    if(!data || data.status !== 'OK'){
      if(data && data.status && data.status !== 'ZERO_RESULTS'){
        console.warn('Geocode failed:', data.status, data.error_message || '');
        if(/^(REQUEST_DENIED|OVER_QUERY_LIMIT|OVER_DAILY_LIMIT)$/.test(data.status))
          geoKeyError = data.status;
      }
      return { hits: [], error: (data && data.status === 'ZERO_RESULTS') ? '' : String((data && data.status) || 'no answer') };
    }
    const hits = (data.results || []).map(r => {
      const loc = r && r.geometry && r.geometry.location;
      if(!loc || !isFinite(loc.lat) || !isFinite(loc.lng)) return null;
      return { lat: loc.lat, lng: loc.lng, label: r.formatted_address || text, place: placeOf(r),
        kind: String((r.geometry && r.geometry.location_type) || ''), partial: !!r.partial_match };
    }).filter(Boolean);
    return { hits, error: '' };
  } catch { return { hits: [], error: 'network' }; }
  finally { if(timer) clearTimeout(timer); }
}

// ONE address, asked of Google and of nothing else, because the installer pressed
// a button for it (the address screen's "Look up online"; owner's request,
// 2026-11-23). It exists because the automatic path never asks again about an
// order that has a pin inside the radius, whichever map the pin came from.
// "8 Wellington St" and "95 Wellington St" sat on one offline point with no way
// off it but typed coordinates. (Until 2026-12-01 the automatic path also took
// the offline answer first; a NEW address now goes to Google first on both
// presses, so this button is for the pins that are already there.)
//
// Nothing is chosen here. Up to three answers come back, the nearest to `near`
// (the order's present pin) first, each with how far it is from that pin and what
// kind of match Google says it is. The installer picks, so a same-named street in
// another town is something they can see and refuse, not something a rule decided.
// Answers further than GEO_RADIUS_KM from `near` are dropped as they always are.
// An order with no pin has no `near`; then `others` (the rest of the list) gives the
// area to look in, through the same median the Optimize gate uses, and no distance
// is reported because there is no pin to measure from.
//
// Cost: one Geocoding request. No road matrix, so none of the phone's monthly
// road-distance allowance. `geoKeyError` is the run's own flag and is left as found.
//   → { hits:[{ lat, lng, label, kind, partial, metres }], reason }
//     reason: '' | 'none' | 'network' | 'refused'
export async function lookupOnline(address, near, others){
  const text = String(address || '').trim();
  if(!text || coordsFromText(text)) return { hits: [], reason: 'none' };
  const c = coordsOf(near);
  const area = c || medianCenter(others);
  const keep = geoKeyError;
  const res = await googleHits(text, area);
  geoKeyError = keep;
  if(res.error) return { hits: [], reason: res.error === 'network' ? 'network' : 'refused' };
  const seen = new Set();
  const hits = res.hits
    .filter(h => !(area && haversine(h, area) > GEO_RADIUS_KM * 1000))
    .map(h => ({ lat: h.lat, lng: h.lng, label: h.label, kind: h.kind, partial: h.partial,
      metres: c ? Math.round(haversine(h, c)) : null }))
    .filter(h => { const k = h.lat.toFixed(5) + ',' + h.lng.toFixed(5); if(seen.has(k)) return false; seen.add(k); return true; });
  if(c) hits.sort((a, b) => a.metres - b.metres);
  return { hits: hits.slice(0, 3), reason: hits.length ? '' : 'none' };
}

// Provider 2 — OpenRouteService geocoding (Pelias). GeoJSON, coordinates in
// [lng, lat] order (the one conversion point). focus.point biases, boundary.*
// bounds; pickBest re-gates locally regardless. Null on any failure.
async function orsGeocode(text, center){
  let url = `${ORS_GEOCODE_URL}?api_key=${encodeURIComponent(ORS_API_KEY)}`
    + `&text=${encodeURIComponent(text)}&boundary.country=CA&size=5`;
  if(center){
    url += `&focus.point.lon=${center.lng}&focus.point.lat=${center.lat}`
      + `&boundary.circle.lon=${center.lng}&boundary.circle.lat=${center.lat}`
      + `&boundary.circle.radius=${GEO_RADIUS_KM}`;   // km
  }
  try {
    const res = await fetch(url);
    if(!res.ok){ console.warn('ORS geocode failed: HTTP', res.status); return null; }
    const data = await res.json().catch(() => null);
    const hits = ((data && data.features) || []).map(f => {
      const c = f && f.geometry && f.geometry.coordinates;   // [lng, lat]
      const p = (f && f.properties) || {};
      if(!c || !isFinite(c[0]) || !isFinite(c[1])) return null;
      const place = String(p.locality || p.localadmin || p.county || p.region || '').toLowerCase();
      return { lat: c[1], lng: c[0], label: p.label || text, place };
    }).filter(Boolean);
    return pickBest(hits, center);
  } catch { return null; }
}

// Provider 0 (planner only) — a self-hosted Nominatim geocoder (OpenStreetMap),
// same OSM data as the local OSRM. Reached first when the planner passes its URL
// so a normal run makes NO external geocoding call. `/search` returns a JSON
// array [{lat, lon, display_name, address:{…}}]; the town for the ambiguity
// check comes from addressdetails, and pickBest re-gates locally like the other
// providers. viewbox is a SOFT bias (bounded=0). Null on any failure → Google.
async function nominatimGeocode(text, center, base){
  let url = `${String(base).replace(/\/+$/, '')}/search`
    + `?q=${encodeURIComponent(text + ', ON, Canada')}`
    + `&format=json&addressdetails=1&countrycodes=ca&limit=5`;
  if(center){
    const dLat = GEO_RADIUS_KM / 111.32;
    const dLng = GEO_RADIUS_KM / (111.32 * Math.cos(center.lat * Math.PI / 180));
    // viewbox is lon,lat,lon,lat (top-left, bottom-right); bounded=0 = soft bias.
    url += `&viewbox=${center.lng - dLng},${center.lat + dLat},`
      + `${center.lng + dLng},${center.lat - dLat}&bounded=0`;
  }
  try {
    const res = await fetch(url);
    if(!res.ok){ console.warn('Nominatim geocode failed: HTTP', res.status); return null; }
    const data = await res.json().catch(() => null);
    const hits = (Array.isArray(data) ? data : []).map(r => {
      const lat = parseFloat(r.lat), lng = parseFloat(r.lon);
      if(!isFinite(lat) || !isFinite(lng)) return null;
      const a = r.address || {};
      const place = String(a.town || a.city || a.village || a.hamlet
        || a.municipality || a.county || '').toLowerCase();
      return { lat, lng, label: r.display_name || text, place };
    }).filter(Boolean);
    return pickBest(hits, center);
  } catch { return null; }
}

// The "place" a Google result belongs to, for the ambiguity check — the town
// (or, rural, the township/county) from Google's address_components.
function placeOf(result){
  const comps = (result && result.address_components) || [];
  for(const type of ['locality', 'administrative_area_level_3', 'administrative_area_level_2'])
    for(const c of comps)
      if((c.types || []).includes(type)) return String(c.long_name || '').toLowerCase();
  return '';
}

// ── road-distance matrix (Google Routes API, tiled) ──────────────────────────
// Returns { D } — an N×N array of driving distances in metres — or { error }
// (a short human-readable reason) when the run must solve on straight-line
// instead: any chunk failing after a retry (offline, quota, bad key) or the
// monthly element budget not covering N². The reason rides optimizeRoute's
// fallbackReason into the toast, so "the key is rejected" stops looking like
// "offline". Road distance is asymmetric (one-way streets); solve()
// symmetrizes so the 2-opt segment-reversal math stays valid — the asymmetry
// is minor here.

// This device's spent-elements ledger, reset each calendar month. Spend is
// recorded per successful chunk — Google bills each request even if a later
// chunk fails — so a half-failed run still counts what it cost.
function matrixBudgetLeft(){
  const month = localDate().slice(0, 7);
  if(store.get('matrixMonth') !== month){
    store.set('matrixMonth', month);
    store.set('matrixUsed', '0');
  }
  return MATRIX_FREE_ELEMENTS - (Number(store.get('matrixUsed')) || 0);
}
function matrixBudgetSpend(elements){
  store.set('matrixUsed', String((Number(store.get('matrixUsed')) || 0) + elements));
}

// Google's duration is a string like "123s" (seconds). → minutes to match the
// osrmMatrix / T convention every downstream consumer expects; blank ⇒ Infinity.
export function parseGoogleDuration(s){
  if(s == null) return Infinity;
  const sec = Number(String(s).replace(/s$/, ''));
  return isFinite(sec) ? sec / 60 : Infinity;
}

async function buildMatrix(coords, onProgress){
  const n = coords.length;
  if(n * n > matrixBudgetLeft())                   // budget spent → straight-line
    return { error: 'monthly road-data budget spent' };
  const D = Array.from({ length: n }, () => new Float64Array(n));
  // Durations (minutes) ride alongside distances at no extra element cost — a
  // per-element `duration` in the FieldMask (matrixCall) is billed the same. They
  // drive the real per-stop ETAs; unknown/no-route cells stay Infinity.
  const T = Array.from({ length: n }, () => new Float64Array(n).fill(Infinity));
  const blocks = [];
  for(let s = 0; s < n; s += BLOCK) blocks.push([s, Math.min(s + BLOCK, n)]);
  const totalCalls = blocks.length * blocks.length;
  let done = 0;
  for(const [si, se] of blocks){
    for(const [di, de] of blocks){
      const r = await matrixCall(coords.slice(si, se), coords.slice(di, de));
      if(r.error) return { error: r.error };       // abort → haversine fallback
      matrixBudgetSpend((se - si) * (de - di));
      for(const el of r.els){
        if(el == null || el.originIndex == null || el.destinationIndex == null) continue;
        const exists = el.condition === 'ROUTE_EXISTS';
        D[si + el.originIndex][di + el.destinationIndex] = exists ? Number(el.distanceMeters || 0) : Infinity;
        T[si + el.originIndex][di + el.destinationIndex] = exists ? parseGoogleDuration(el.duration) : Infinity;
      }
      onProgress && onProgress({ phase:'matrix', done: ++done, total: totalCalls });
      await sleep(MATRIX_MS);
    }
  }
  for(let i = 0; i < n; i++){ D[i][i] = 0; T[i][i] = 0; }
  return { D, T };
}

// ── road-distance matrix (self-hosted OSRM — the desktop planner's source) ───
// One GET against a local/self-hosted OSRM `table` service: free, unmetered,
// and big enough that the whole day fits in a single call (no tiling, no
// budget). Returns { D } — the N×N metres array — or { error } (caller falls
// back to straight-line — deliberately NEVER into the billable Google path: a
// planner run with OSRM down should degrade free and visibly, not quietly
// spend). GOTCHA: OSRM speaks GeoJSON coordinate order — lng,lat — the reverse
// of the {lat,lng} we store; the join below is the one conversion point.
async function osrmMatrix(coords, osrmUrl){
  const pts = coords.map(c => `${c.lng},${c.lat}`).join(';');
  // Ask for durations alongside distances: distances solve the route (unchanged),
  // durations (T, seconds → minutes) drive the real per-stop ETAs. Only OSRM
  // returns them here — the straight-line/Google paths carry no T, which is what
  // keeps ETAs off a route with no road data.
  const url = `${String(osrmUrl).replace(/\/+$/, '')}/table/v1/driving/${pts}?annotations=distance,duration`;
  let reason = 'no response';
  for(let attempt = 0; attempt < 2; attempt++){
    try {
      const res = await fetch(url);
      const data = res.ok ? await res.json().catch(() => null) : null;
      if(data && data.code === 'Ok' && Array.isArray(data.distances))
        return { D: data.distances.map(row => row.map(v => v == null ? Infinity : Number(v))),
          T: Array.isArray(data.durations)
            ? data.durations.map(row => row.map(v => v == null ? Infinity : Number(v) / 60))
            : null };
      reason = res.ok ? ((data && data.code) || 'bad response') : `HTTP ${res.status}`;
      console.warn('OSRM table failed:', reason);
    } catch(e){
      reason = navigator.onLine ? 'network error' : 'offline';
      console.warn('OSRM table failed:', e);
    }
    if(attempt === 0) await sleep(MATRIX_MS);
  }
  return { error: 'OSRM ' + reason };
}

// ── road DIRECTIONS geometry (self-hosted OSRM `route` service) ──────────────
// One GET against the same local OSRM as the matrix, but the `route` service
// (not `table`): it returns the actual driven path between two points, encoded
// as a polyline5 string (overview=full = every shape point). Used by the desktop
// planner to save each variant's per-leg road geometry on the sheet and to draw
// the real roads on its map. Returns the encoded string, or '' on any failure —
// a missing leg just falls back to a straight line, never an error. Same lng,lat
// GOTCHA as the matrix: OSRM speaks GeoJSON order, the reverse of our {lat,lng}.
// Turn-by-turn for one drive, entirely on the phone, from the downloaded
// district pack. Returns [] — never throws — when there is no pack, the pack
// predates road names (v2), or the two ends don't connect on this graph; every
// caller already has the "hand off to a maps app" path for that.
//
// The stops themselves pick the district, the same way the matrix does, so a
// crew holding two districts gets directions from whichever covers the drive.
export async function offlineDirections(from, to){
  try {
    const graph = await loadGraph([from, to].filter(Boolean));
    if(!graph || !canGiveDirections(graph)) return [];
    return directionsBetween(graph, from, to);
  } catch(e){
    console.warn('offline directions failed:', e);
    return [];
  }
}

export async function osrmLegGeometry(from, to, osrmUrl){
  const a = coordsOf(from), b = coordsOf(to);
  if(!a || !b) return '';
  const pts = `${a.lng},${a.lat};${b.lng},${b.lat}`;
  const url = `${String(osrmUrl).replace(/\/+$/, '')}/route/v1/driving/${pts}`
    + '?overview=full&geometries=polyline&steps=false&alternatives=false';
  for(let attempt = 0; attempt < 2; attempt++){
    try {
      const res = await fetch(url);
      const data = res.ok ? await res.json().catch(() => null) : null;
      const geom = data && data.code === 'Ok' && data.routes && data.routes[0]
        && data.routes[0].geometry;
      if(geom) return String(geom);
      console.warn('OSRM route failed:', res.ok ? ((data && data.code) || 'bad response') : `HTTP ${res.status}`);
    } catch(e){
      console.warn('OSRM route failed:', e);
    }
    if(attempt === 0) await sleep(MATRIX_MS);
  }
  return '';
}

// Decode an OSRM/Google polyline5 string to [[lat,lng], …]. The inverse of the
// encoding osrmLegGeometry stores; the planner map uses it to draw the road path.
// Standard algorithm: 5-bit chunks, zig-zag sign, 1e5 fixed point, deltas.
export function decodePolyline(str, precision = 5){
  if(!str) return [];
  const factor = Math.pow(10, precision);
  const out = [];
  let index = 0, lat = 0, lng = 0;
  while(index < str.length){
    let shift = 0, result = 0, byte;
    do { byte = str.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; }
    while(byte >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { byte = str.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; }
    while(byte >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    out.push([lat / factor, lng / factor]);
  }
  return out;
}

// Encode [[lat,lng], …] to an OSRM/Google polyline5 string — the inverse of
// decodePolyline. Used to store a straight-line drive-out (crew start → first
// stop) as geometry when OSRM has no road path, so both maps draw it the same
// way they draw a real road leg.
export function encodePolyline(points, precision = 5){
  const factor = Math.pow(10, precision);
  const chunk = num => {
    let v = num < 0 ? ~(num << 1) : (num << 1);
    let s = '';
    while(v >= 0x20){ s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  let out = '', prevLat = 0, prevLng = 0;
  for(const [lat, lng] of (points || [])){
    const la = Math.round(lat * factor), ln = Math.round(lng * factor);
    out += chunk(la - prevLat) + chunk(ln - prevLng);
    prevLat = la; prevLng = ln;
  }
  return out;
}

// ── road-distance matrix (the ON-DEVICE road graph — the PREFERRED source) ───
// A downloaded district pack (js/roadpack.js) routed by js/roadgraph.js. This is
// the only matrix source that costs nothing, needs no signal, and belongs to the
// phone — so it sits ABOVE Google/ORS in the ladder rather than below them as a
// fallback. Returns the same { D, T } (metres + minutes) osrmMatrix does, or
// { error } describing why the pack couldn't carry the run.
//
// A run is accepted only when the pack covers at least this much of it. Below
// the line the crew is working outside the district they downloaded, and the
// honest answer is to decline to the next provider rather than route most of a
// day against a map that stops halfway.
const LOCAL_MIN_COVERAGE = 0.8;

// One helper measures a matrix, sync or yielding. A phone can run this file
// beside an OLDER cached roadgraph.js (the service worker caches each file on
// its own schedule), and a missing NAMED import of matrixAsync would be a link
// error that kills the whole page — so the yielding path is reached through the
// namespace object and a typeof guard, not through the named import above.
async function measureMatrix(graph, coords){
  if(typeof roadGraphLib.matrixAsync === 'function')
    return roadGraphLib.matrixAsync(graph, coords);
  return roadGraphMatrix(graph, coords);
}

// `opts` is forwarded to loadGraph — see its `switchActive` note; the ETA path
// measures without adopting a district.
async function localGraphMatrix(coords, opts){
  let graph = null;
  // The run's own stops choose the district: a phone holding several picks
  // whichever covers most of THIS day (js/districts.js `pickPack`), so a crew
  // that works two areas stops having to switch maps by hand in Settings.
  try { graph = await loadGraph(coords, opts); }
  catch(e){ console.warn('road pack load failed:', e); return { error: 'offline map unreadable' }; }
  if(!graph) return { error: 'no offline map' };
  const cov = coverage(graph, coords);
  if(cov.ratio < LOCAL_MIN_COVERAGE)
    return { error: `offline map covers only ${cov.covered}/${cov.total} stops` };

  const { D, T, snapped } = await measureMatrix(graph, coords);
  // REPAIR PASS — load-bearing. The solver (and every metre total downstream)
  // assumes finite distances; a single Infinity from a stop that snapped to no
  // road, or to a genuinely disconnected island, would poison the whole tour.
  // Those pairs fall back to the same crow-flies × detour estimate a matrix-less
  // run uses — per pair, so the rest of the day keeps its real road distances.
  const H = haversineMatrix(coords);
  let repaired = 0;
  for(let i = 0; i < D.length; i++){
    for(let j = 0; j < D.length; j++){
      if(i === j) continue;
      if(Number.isFinite(D[i][j]) && Number.isFinite(T[i][j])) continue;
      D[i][j] = H[i][j] * ROAD_DETOUR_FACTOR;
      T[i][j] = H[i][j] * CROW_MIN_PER_METRE;
      repaired++;
    }
  }
  const unsnapped = snapped.filter(s => !s).length;
  return { D, T, graph, repaired, unsnapped, coverage: cov };
}

// The driven path between two points, straight from the on-device graph, encoded
// like an OSRM one. This is what lets the PHONE fill legGeometryRoad — until now
// only the desktop planner could, because only it could reach an OSRM `route`
// service. Returns '' when either end is off-network or nothing connects them,
// which is exactly what a missing geometry already means to both maps: draw the
// leg straight.
export function localRoadGeometry(graph, from, to){
  if(!graph) return '';
  const a = coordsOf(from), b = coordsOf(to);
  if(!a || !b) return '';
  try {
    const pts = roadGraphPath(graph, a, b);
    return pts.length > 1 ? encodePolyline(pts) : '';
  } catch(e){
    console.warn('local road geometry failed:', e);
    return '';
  }
}

// Road paths for a set of point-to-point legs, measured on the phone from the
// downloaded district pack. This is the DRAW-TIME counterpart to
// localRoadGeometry: instead of trusting a polyline saved against some earlier
// sequence, a caller asks for the legs it is about to draw and gets paths for
// exactly those.
//
// That difference is the whole point. Saved geometry is keyed to the order it was
// fetched for, so anything that reorders the list afterwards — a drag, and more
// often the today anchor, which re-leads the pending list after every logged stop
// — leaves it describing a route that no longer exists. Both maps used to detect
// that (variantMatchesLive) and drop the geometry wholesale, which is why a phone
// holding a perfectly good district still drew straight lines all day.
//
// `legs` is [{ key, from, to }, …]; anything with coordinates on both ends is
// routed. Returns Map key → [[lat,lng], …], with a key simply ABSENT when the
// pack can't carry that leg (off-network end, nothing connecting them, no pack at
// all) — which every caller already handles by drawing the leg straight. One pack
// decode is shared by the whole call, and the run's own coordinates pick the
// district exactly as the matrix does.
export async function offlineRoutePaths(legs){
  const out = new Map();
  const list = (legs || []).filter(l => l && coordsOf(l.from) && coordsOf(l.to));
  if(!list.length) return out;
  let graph = null;
  try {
    const coords = [];
    for(const l of list) coords.push(coordsOf(l.from), coordsOf(l.to));
    graph = await loadGraph(coords);
  } catch(e){
    console.warn('offline route paths: pack unreadable:', e);
    return out;
  }
  if(!graph) return out;
  for(const l of list){
    try {
      const pts = roadGraphPath(graph, coordsOf(l.from), coordsOf(l.to));
      if(pts.length > 1) out.set(l.key, pts);
    } catch(e){
      console.warn('offline route path failed:', e);
    }
  }
  return out;
}

// ── road-distance matrix (OpenRouteService — the BACKUP source) ──────────────
// One POST to ORS's hosted matrix (config.js ORS_API_KEY): free, no tiling, but
// capped at ORS_MATRIX_MAX location-PAIRS — a list over the cap skips ORS so the
// run solves straight-line rather than erroring. Returns { D, T } (metres +
// durations in minutes) or { error } (caller falls to straight-line). Reached only when the primary
// (Google Routes / OSRM) failed. GOTCHA: ORS speaks GeoJSON order — lng,lat —
// the reverse of the {lat,lng} we store; the map below is the one conversion.
async function orsMatrix(coords){
  const n = coords.length;
  if(n * n > ORS_MATRIX_MAX) return { error: `ORS matrix too big (${n} stops)` };
  const body = JSON.stringify({
    locations: coords.map(c => [c.lng, c.lat]), metrics: ['distance', 'duration'], units: 'm' });
  let reason = 'no response';
  for(let attempt = 0; attempt < 2; attempt++){
    try {
      const res = await fetch(ORS_MATRIX_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': ORS_API_KEY },
        body });
      const data = await res.json().catch(() => null);
      if(res.ok && data && Array.isArray(data.distances))
        return { D: data.distances.map(row => row.map(v => v == null ? Infinity : Number(v))),
          T: Array.isArray(data.durations)   // seconds → minutes, like osrmMatrix
            ? data.durations.map(row => row.map(v => v == null ? Infinity : Number(v) / 60))
            : null };
      const err = data && data.error;
      reason = (err && (err.message || err)) || `HTTP ${res.status}`;
      console.warn('ORS matrix failed:', res.status, data);
    } catch(e){
      reason = navigator.onLine ? 'network error' : 'offline';
      console.warn('ORS matrix failed:', e);
    }
    if(attempt === 0) await sleep(MATRIX_MS);
  }
  return { error: 'ORS ' + reason };
}

// One matrix chunk, with a single retry. Returns { els } (each element
// {originIndex, destinationIndex, distanceMeters, duration, condition}) or { error } —
// the reason built from Google's error body ({error:{code,message,status}},
// or [{error:{…}}] on the streamed array form) so a rejected key reads as
// REQUEST_DENIED/PERMISSION_DENIED in the toast, not as generic "unavailable".
// The FieldMask header is mandatory — Google rejects the request without it.
async function matrixCall(origins, destinations){
  const wp = c => ({ waypoint: { location: { latLng: { latitude: c.lat, longitude: c.lng } } } });
  const body = JSON.stringify({
    origins: origins.map(wp), destinations: destinations.map(wp),
    travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' });
  let reason = 'no response';
  for(let attempt = 0; attempt < 2; attempt++){
    try {
      const res = await fetch(MATRIX_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': GMAPS_API_KEY,
          'X-Goog-FieldMask': 'originIndex,destinationIndex,distanceMeters,duration,condition' },
        body });
      const data = await res.json().catch(() => null);
      if(res.ok && Array.isArray(data)) return { els: data };
      const err = data && (Array.isArray(data) ? (data[0] && data[0].error) : data.error);
      reason = err ? `${err.status || ('HTTP ' + res.status)}${err.message ? ' — ' + err.message : ''}`
                   : `HTTP ${res.status}`;
      console.warn('Routes matrix chunk failed:', res.status, data);
    } catch(e){
      reason = navigator.onLine ? 'network error' : 'offline';
      console.warn('Routes matrix chunk failed:', e);
    }
    if(attempt === 0) await sleep(MATRIX_MS);
  }
  return { error: reason };
}

// Straight-line fallback matrix (metres). Symmetric by construction. A uniform
// road-detour factor wouldn't change which order is shortest, so none is applied.
function haversineMatrix(coords){
  const n = coords.length;
  const D = Array.from({ length: n }, () => new Float64Array(n));
  for(let i = 0; i < n; i++)
    for(let j = i + 1; j < n; j++){
      const d = haversine(coords[i], coords[j]);
      D[i][j] = d; D[j][i] = d;
    }
  return D;
}
// Rewrite one node's row and column of a matrix with straight-line values, leaving
// every other cell exactly as fetched. This is how a live "start from here" GPS fix
// is priced: the installer only needs to know which meter is NEAREST them, and
// crow-flies answers that well enough, while the distances BETWEEN stops keep
// whatever the run actually got — the road matrix on a two-second hold, straight-line
// on a normal tap. It also means the live fix never has to be in the fetched matrix,
// so anchoring the route where you stand costs no matrix elements.
// `perMetre` scales metres into the matrix's unit (1 for D, minutes/metre for T).
function straightLineNode(M, coords, idx, perMetre = 1){
  if(!M || !M[idx]) return;
  for(let j = 0; j < coords.length; j++){
    const v = j === idx ? 0 : haversine(coords[idx], coords[j]) * perMetre;
    M[idx][j] = v; M[j][idx] = v;
  }
}

// Exported for the on-device paths that price ONE pair rather than a whole matrix
// (worklist.js slotting a newly added order into today by cheapest insertion).
export function haversine(a, b){
  const R = 6371000, toRad = x => x * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat/2)**2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// ── estimated durations (when no road-time matrix is available) ──────────────
// The phone's free straight-line Optimize (and any fallback run) has distances but
// no road durations, so the ETAs would otherwise be flat-pace fiction. Convert a
// distance matrix to an estimated DURATION matrix (minutes) with a simple speed
// model — labeled "(est.)" in the UI, never presented as exact. `crowFlies` applies
// a road-detour factor because haversine underestimates real road length; a road
// distance matrix (Google/ORS) passes crowFlies:false. Both constants are tunable.
export const ESTIMATE_SPEED_KMH = 50;
// Exported so a caller pricing ONE crow-flies leg (worklist.js routeTravel, which
// re-measures the first pending leg from the truck's live GPS fix) uses the same
// detour allowance the matrix estimate does, instead of a second copy that can drift.
export const ROAD_DETOUR_FACTOR = 1.3;
// Minutes per metre of crow-flies distance. One definition, shared by the whole-matrix
// estimate below and the single-node rewrite in straightLineNode.
const CROW_MIN_PER_METRE = ROAD_DETOUR_FACTOR / 1000 / ESTIMATE_SPEED_KMH * 60;
// Minutes per metre of REAL ROAD distance — no detour allowance, because a road
// metre has already driven the detour. Exported for the same reason
// ROAD_DETOUR_FACTOR is: savedRoadTravelFromCoords prices saved road legs with it
// and a second copy is a constant that drifts from the one the matrix uses.
export const ROAD_MIN_PER_METRE = 1 / 1000 / ESTIMATE_SPEED_KMH * 60;
export function estimateDurations(D, { crowFlies = true } = {}){
  const perMetreMin = crowFlies ? CROW_MIN_PER_METRE : ROAD_MIN_PER_METRE;
  return (D || []).map(row =>
    Float64Array.from(row, v => isFinite(v) ? v * perMetreMin : Infinity));
}

// ── the on-device travel lookups (the three tiers the Drive screen prices on) ──
// One coord layout, three ways to measure it. Every ETA on the phone comes out of
// one of these, so they share their geometry rather than each building it: the
// node order [start?, …located, home?] and the id→index map are what make a
// lookup from one tier drop-in interchangeable with another's.
function travelFrame(items, startCoord, homeCoord){
  const located = (items || []).filter(x => coordsOf(x));
  if(!located.length) return null;
  const startC = coordsOf(startCoord) || null;
  const homeC = coordsOf(homeCoord) || null;
  const coords = [
    ...(startC ? [startC] : []),
    ...located.map(coordsOf),
    ...(homeC ? [homeC] : []),
  ];
  const offset = startC ? 1 : 0;
  const indexById = {};
  located.forEach((x, k) => { indexById[x.id] = k + offset; });
  // travelLookup's startNode falls back to homeIndex when startIndex is null.
  return { located, coords, indexById,
    startIndex: startC ? 0 : null,
    homeIndex: homeC ? coords.length - 1 : null };
}

// The stop×stop road matrix, cached — and the cache GROWS. The worklist asks for
// ALL pending orders while the pace card asks for today's orders plus the done
// ones: two callers with different stop sets. A cache that replaced itself on any
// miss would have the two evicting each other all day, one road search per stop,
// so a miss measures the UNION of what is cached and what is asked for, and both
// sets are served from one matrix — capped at STOP_MATRIX_MAX stops; past the cap,
// or on a different graph, the requested set alone is measured. Between two
// Optimizes the pending set only ever SHRINKS — a logged stop leaves pendingOf —
// so a day measured once stays a cache hit for the rest of the day.
//
// Keyed on the decoded graph OBJECT, not a pack id: roadpack.js drops `decoded`
// whenever the active district moves, so identity failing is exactly the signal
// that the map underneath these numbers changed.
let stopMatrixCache = null;
const STOP_MATRIX_MAX = 400;
const coordKey = c => `${c.lat.toFixed(6)},${c.lng.toFixed(6)}`;
// Test seams, like roadpack.js resetGraphCache — none are wired into the app, and
// they do not need to be: downloading or deleting a pack already drops roadpack.js's
// `decoded`, so the next loadGraph hands back a different object and the identity
// check above rebuilds. Anything that adds a way to change a graph IN PLACE has to
// call resetTravelCache, or a stale matrix outlives the map it was measured on.
let stopMatrixBuilds = 0;
// Builds are queued so two concurrent callers for the same stops measure once:
// each call chains its work behind the last, and the work re-checks for a hit
// before measuring. A failed build must not break the queue for the next call.
let stopMatrixQueue = Promise.resolve();
// The truck's origin row, memoized between re-anchors — see roadTravelFromCoords.
let originRowMemo = null;

export function resetTravelCache(){
  stopMatrixCache = null;
  stopMatrixBuilds = 0;
  originRowMemo = null;
}
// Test seam: how many matrices have actually been measured since the last reset,
// and how many stops the live cache holds.
export function travelCacheStats(){
  return { builds: stopMatrixBuilds,
    stops: stopMatrixCache ? stopMatrixCache.coords.length : 0 };
}

export async function stopMatrix(graph, stops){
  const next = stopMatrixQueue.then(async () => {
    const keys = stops.map(coordKey);
    const c = stopMatrixCache;
    // A hit is unchanged: the same graph object and every requested key measured.
    if(c && c.graph === graph && keys.every(k => c.index.has(k)))
      return { cache: c, at: keys.map(k => c.index.get(k)) };

    // What to measure. Same graph: the UNION of the cached coords and the
    // requested stops the cache has not seen — that is what stops the two callers
    // evicting each other. Different graph, no cache, or a union past the cap:
    // the requested stops alone, duplicates by key removed.
    let measuredSet = null;
    if(c && c.graph === graph){
      measuredSet = c.coords.slice();
      const added = new Set();
      for(let i = 0; i < stops.length; i++){
        if(c.index.has(keys[i]) || added.has(keys[i])) continue;
        added.add(keys[i]);
        measuredSet.push(stops[i]);
      }
    }
    if(!measuredSet || measuredSet.length > STOP_MATRIX_MAX){
      const seen = new Set();
      measuredSet = [];
      for(let i = 0; i < stops.length; i++){
        if(seen.has(keys[i])) continue;
        seen.add(keys[i]);
        measuredSet.push(stops[i]);
      }
    }

    const { T, snapped } = await measureMatrix(graph, measuredSet);
    stopMatrixBuilds++;
    // REPAIR PASS — load-bearing, and the same one localGraphMatrix runs: the
    // scheduler assumes finite times, and a single Infinity from a stop that snapped
    // to no road (or to a disconnected island) would poison the day. Repaired pairs
    // are remembered rather than counted, so a subset that no longer contains the
    // unroutable stop can still be reported as exact.
    const H = haversineMatrix(measuredSet);
    const est = measuredSet.map(() => measuredSet.map(() => false));
    for(let i = 0; i < T.length; i++){
      for(let j = 0; j < T.length; j++){
        if(i === j || Number.isFinite(T[i][j])) continue;
        T[i][j] = H[i][j] * CROW_MIN_PER_METRE;
        est[i][j] = true;
      }
    }
    const mkeys = measuredSet.map(coordKey);
    stopMatrixCache = { graph, index: new Map(mkeys.map((k, i) => [k, i])),
      T, est, snapped, coords: measuredSet };
    // `at` maps REQUESTED stops to measured indexes — same shape as the hit path.
    // Built from `keys`, not `mkeys`: the measured set can be a union larger than
    // the request, and the caller reads cache.T[at[i]][at[j]] per requested stop.
    return { cache: stopMatrixCache, at: keys.map(k => stopMatrixCache.index.get(k)) };
  });
  // A failed build must not break the queue: the queue keeps the swallowed copy,
  // the caller keeps the real one.
  stopMatrixQueue = next.catch(() => {});
  return next;
}

// TIER A — real road times from the downloaded district pack. The same measurement
// Optimize makes, so the times the driver reads on the Drive screen are the times
// the route was BUILT from. Before this, the re-anchor overwrote them with tier C
// within minutes of every solve.
//
// Coverage is judged on the STOPS ALONE, deliberately. The origin is usually the
// truck's live GPS fix, and a fix parked a field's width outside the pack bbox —
// on the way in, or at the edge of the district — must not veto a day the pack
// covers perfectly well. It gets its own row, and falls back per pair if the graph
// cannot reach it. It IS passed to loadGraph, so the district chosen is the one
// that covers the run the crew is actually driving.
//
// Null when no pack covers the run — the caller's cue to drop a tier.
// `.measured` is false when any pair the day actually uses had to be repaired
// crow-flies: still the best answer available, but not one to strip the "~" off.
export async function roadTravelFromCoords(items, startCoord, homeCoord){
  const f = travelFrame(items, startCoord, homeCoord);
  if(!f) return null;
  const stops = f.located.map(coordsOf);
  const originIndex = f.startIndex != null ? f.startIndex : f.homeIndex;
  const origin = originIndex == null ? null : f.coords[originIndex];

  let graph = null;
  try { graph = await loadGraph(origin ? [origin, ...stops] : stops, { switchActive: false }); }
  catch(e){ console.warn('road pack load failed:', e); return null; }
  if(!graph) return null;
  if(coverage(graph, stops).ratio < LOCAL_MIN_COVERAGE) return null;

  const { cache, at } = await stopMatrix(graph, stops);
  const n = f.coords.length, off = f.startIndex != null ? 1 : 0;
  const T = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  let measured = true;
  for(let i = 0; i < stops.length; i++){
    if(!cache.snapped[at[i]]) measured = false;
    for(let j = 0; j < stops.length; j++){
      if(i === j){ T[i + off][j + off] = 0; continue; }
      T[i + off][j + off] = cache.T[at[i]][at[j]];
      if(cache.est[at[i]][at[j]]) measured = false;
    }
  }
  if(origin){
    // One Dijkstra, memoized: the only node that moved since the last re-anchor is
    // the truck, and between re-anchors it usually has not moved at all. The memo
    // is keyed on the cache OBJECT and the origin's coord, so every measured rebuild
    // (which replaces the cache) and every new fix drops it; the row covers every
    // CACHED stop, read through `at`.
    const okey = coordKey(origin);
    if(!originRowMemo || originRowMemo.cache !== cache || originRowMemo.key !== okey)
      originRowMemo = { cache, key: okey, row: matrixRow(graph, origin, cache.coords) };
    const row = originRowMemo.row;
    for(let j = 0; j < stops.length; j++){
      const v = row.T[at[j]];
      if(Number.isFinite(v)){ T[originIndex][j + off] = v; continue; }
      T[originIndex][j + off] = haversine(origin, stops[j]) * CROW_MIN_PER_METRE;
      measured = false;
    }
  }

  const lookup = travelLookup({ T, indexById: f.indexById,
    startIndex: f.startIndex, homeIndex: f.homeIndex });
  if(!lookup) return null;
  lookup.measured = measured;
  return lookup;
}

// TIER B — the road metres the last solve already saved, for a phone with no pack
// covering today. `legMetersField` names the variant column (js/route-variants.js
// VARIANT_FIELDS) holding the drive INTO each stop from the one before it in route
// order; the caller is responsible for having checked those metres are road metres
// and that the saved sequence still matches the live one.
//
// Only the between-stop legs are replaced. A day's first stop carries 0 (legMetersFor
// charges the drive out to homeLegMeters*, which no total reads), and the drive from
// the ORIGIN is deliberately left alone: the origin is usually the truck's live GPS
// fix, and a metre figure measured from the crew start is not a measurement of that.
// Everything not replaced keeps the crow-flies estimate, which is what gives the
// scheduler a defined answer for the pairs it forms when it reorders.
export function savedRoadTravelFromCoords(items, startCoord, homeCoord, legMetersField){
  const f = travelFrame(items, startCoord, homeCoord);
  if(!f) return null;
  const T = estimateDurations(haversineMatrix(f.coords), { crowFlies: true });
  let replaced = 0;
  if(legMetersField) f.located.forEach((x, k) => {
    if(k === 0) return;
    const m = Number(x[legMetersField]);
    if(!(isFinite(m) && m > 0)) return;
    const a = f.indexById[f.located[k - 1].id], b = f.indexById[x.id];
    if(a == null || b == null) return;
    // Both directions: the solve symmetrizes D, and the scheduler can walk a pair
    // either way once an appointment reorders a day.
    T[a][b] = T[b][a] = m * ROAD_MIN_PER_METRE;
    replaced++;
  });
  if(!replaced) return null;
  const lookup = travelLookup({ T, indexById: f.indexById,
    startIndex: f.startIndex, homeIndex: f.homeIndex });
  if(!lookup) return null;
  lookup.measured = false;     // road LENGTHS at a nominal speed — still an estimate
  return lookup;
}

// TIER C — crow-flies × detour factor over the saved pins. The floor of the ladder,
// and still the right answer for a phone with no pack and no solved route: it needs
// nothing but the coordinates. Also used by the matrix-less paths (variant flip,
// incremental reschedule) that reorder stops without fetching a fresh matrix.
// Returns null when there aren't enough located stops to schedule.
export function estimateTravelFromCoords(items, startCoord, homeCoord){
  const f = travelFrame(items, startCoord, homeCoord);
  if(!f) return null;
  const T = estimateDurations(haversineMatrix(f.coords), { crowFlies: true });
  return travelLookup({ T, indexById: f.indexById,
    startIndex: f.startIndex, homeIndex: f.homeIndex });
}

// The one road leg the pace card needs: the drive from the truck's live GPS fix to
// the next pending stop, measured on the pack. `routeTravel` sums SAVED metres for
// every later leg and re-prices only this one, because only this one starts
// somewhere the solve never saw. Null when there is no pack or nothing connects the
// two — the caller then falls back to crow-flies, as it always did.
export async function roadLegMetres(from, to){
  const a = coordsOf(from), b = coordsOf(to);
  if(!a || !b) return null;
  let graph = null;
  try { graph = await loadGraph([a, b], { switchActive: false }); }
  catch(e){ console.warn('road pack load failed:', e); return null; }
  // Both ends, not 80%: there are only two, and half a leg is not a leg.
  if(!graph || coverage(graph, [a, b]).ratio < 1) return null;
  const m = matrixRow(graph, a, [b]).D[0];
  return Number.isFinite(m) ? m : null;
}

// ── open-path TSP solve (pinned start, or free-endpoint multi-start) ─────────
// D is symmetrized first so a 2-opt segment reversal (and an Or-opt relocation)
// only changes its boundary edges — interior edge costs are direction-independent
// — which is what makes the O(1) deltas below exact. The far end always floats
// free (open path — boundary term dropped at the tour ends).
//
// pinned=true keeps node 0 first through the whole solve (iMin/jMin = 1 in the
// passes below): NN from a fixed start is deterministic, so the multi-start
// seeds are meaningless and one construction + polish suffices. The caller pins
// the home node (then reads the tour backwards — on a symmetric matrix that IS
// the pinned-END path toward home) or the list's first order.
//
// pinned=false is the legacy free path: multi-start nearest-neighbour + 2-opt
// finds a good basin cheaply, then one 2-opt + Or-opt polish on the winner.
// Or-opt (relocating a run of 1–3 stops) is what kills the "drive out to #2,
// then backtrack to #3" detours that 2-opt alone — which can only reverse
// segments, never move a stranded stop — leaves behind. The polish runs once so
// the O(n²)-per-pass Or-opt stays fast even at ~200 stops.
function solve(D, pinned){
  const n = D.length;
  if(n <= 2) return range(0, n);
  if(pinned) return solveAnchoredPath(D);
  const S = symmetrize(D);
  const starts = spreadStarts(n, Math.min(12, n));
  let best = null, bestLen = Infinity;
  for(const s of starts){
    const tour = twoOptLoop(nearestNeighbour(S, s), S);
    const len = pathLength(tour, S);
    if(len < bestLen){ bestLen = len; best = tour; }
  }
  return polish(best, S);
}

// Solve an open path with node 0 fixed at the start. When pinEnd is true the
// final matrix node is also fixed, leaving only the middle nodes movable.
// Exported so the endpoint contract can be tested without browser/network IO.
export function solveAnchoredPath(D, { pinEnd=false }={}){
  const n = D.length;
  if(n <= 2) return range(0, n);
  const S = symmetrize(D);
  const kMax = pinEnd ? n - 2 : n - 1;
  const tour = nearestNeighbour(S, 0, pinEnd ? n - 1 : -1);
  return polish(twoOptLoop(tour, S, 1, kMax), S, true, pinEnd);
}

// Convert a matrix containing optional synthetic start/home anchors back into
// zero-based indices for the located work orders only.
export function routeOrderFromMatrix(D, locatedCount, { hasStart=false, hasHome=false }={}){
  if(hasStart){
    const tour = solveAnchoredPath(D, { pinEnd:hasHome });
    return tour.slice(1, hasHome ? -1 : undefined).map(i => i - 1);
  }
  if(hasHome)
    return solveAnchoredPath(D).slice().reverse().slice(0, -1).map(i => i - 1);
  return solveAnchoredPath(D).slice(0, locatedCount);
}

function symmetrize(D){
  const n = D.length;
  const S = Array.from({ length: n }, () => new Float64Array(n));
  for(let i = 0; i < n; i++)
    for(let j = i + 1; j < n; j++){
      const v = (D[i][j] + D[j][i]) / 2;
      S[i][j] = v; S[j][i] = v;
    }
  return S;
}

function nearestNeighbour(D, start, end=-1){
  const n = D.length;
  const seen = new Uint8Array(n);
  const tour = [start]; seen[start] = 1;
  let cur = start;
  for(let step = 1; step < n; step++){
    if(end >= 0 && step === n - 1){ tour.push(end); seen[end] = 1; break; }
    let next = -1, dist = Infinity;
    for(let j = 0; j < n; j++)
      if(j !== end && !seen[j] && D[cur][j] < dist){ dist = D[cur][j]; next = j; }
    if(next === -1) break;
    seen[next] = 1; tour.push(next); cur = next;
  }
  // A row of Infinities (an unroutable point in the road matrix) strands the
  // walk above. The tour must still be a full permutation — a dropped node
  // would silently keep its stale `order` downstream — so append whatever's
  // left.
  if(tour.length < n) for(let j = 0; j < n; j++) if(!seen[j]) tour.push(j);
  return tour;
}

// One 2-opt pass (reverse the segment [i..k] when it shortens the path); returns
// whether it improved. Boundary-edge-only delta, valid on a symmetric matrix.
// iMin=1 pins tour[0]: a reversal of [i..k] moves exactly positions i..k, so
// starting i at 1 never touches the anchor — and at i=1 the `a` sentinel is the
// anchor itself, charging the real anchor edge. The d=-1 sentinel still frees
// the far end.
function twoOptPass(tour, D, iMin = 0, kMax = tour.length - 1){
  const n = tour.length, eps = 1e-6;
  let improved = false;
  for(let i = iMin; i < kMax; i++){
    const a = i > 0 ? tour[i - 1] : -1;
    for(let k = i + 1; k <= kMax; k++){
      const b = tour[i], c = tour[k], d = k < n - 1 ? tour[k + 1] : -1;
      const removed = (a >= 0 ? D[a][b] : 0) + (d >= 0 ? D[c][d] : 0);
      const added   = (a >= 0 ? D[a][c] : 0) + (d >= 0 ? D[b][d] : 0);
      if(removed - added > eps){ reverse(tour, i, k); improved = true; }
    }
  }
  return improved;
}
function twoOptLoop(tour, D, iMin = 0, kMax = tour.length - 1){
  for(let pass = 0; pass < 60 && twoOptPass(tour, D, iMin, kMax); pass++);
  return tour;
}

// One Or-opt pass: try relocating each run of 1–3 consecutive stops to its best
// position (either orientation). A relocation is scored by rebuilding the
// candidate path and comparing total length — simple and obviously correct; the
// pass is O(n²·L) and runs only in the single polish, so it's cheap in practice.
// iMin/jMin=1 pin tour[0]: the lifted segment never contains the anchor
// (i ≥ 1 ⇒ rest[0] === tour[0]) and is never re-inserted ahead of it (j ≥ 1),
// so every candidate keeps the anchor first in either orientation.
// Returns whether anything moved.
function orOptPass(tour, D, iMin = 0, jMin = 0, pinEnd = false){
  const n = tour.length, eps = 1e-6;
  const movableEnd = pinEnd ? n - 1 : n;
  let improved = false;
  for(let L = 1; L <= 3; L++){
    for(let i = iMin; i + L <= movableEnd; i++){
      const seg  = tour.slice(i, i + L);
      const rest = tour.slice(0, i).concat(tour.slice(i + L));
      const base = pathLength(tour, D);
      let bestLen = base, best = null;
      const jMax = pinEnd ? rest.length - 1 : rest.length;
      for(let j = jMin; j <= jMax; j++){
        for(const s of [seg, seg.slice().reverse()]){
          const cand = rest.slice(0, j).concat(s, rest.slice(j));
          const len  = pathLength(cand, D);
          if(len < bestLen - eps){ bestLen = len; best = cand; }
        }
      }
      if(best){ for(let x = 0; x < n; x++) tour[x] = best[x]; improved = true; }
    }
  }
  return improved;
}
// Alternate 2-opt and Or-opt until neither improves (a local optimum for both).
function polish(tour, D, pinned = false, pinEnd = false){
  const iMin = pinned ? 1 : 0;
  const kMax = pinEnd ? tour.length - 2 : tour.length - 1;
  let go = true;
  while(go){
    go = false;
    if(twoOptPass(tour, D, iMin, kMax)) go = true;
    if(orOptPass(tour, D, iMin, iMin, pinEnd)) go = true;
  }
  return tour;
}

function reverse(arr, i, k){
  while(i < k){ const t = arr[i]; arr[i] = arr[k]; arr[k] = t; i++; k--; }
}
function pathLength(tour, D){
  let sum = 0;
  for(let i = 1; i < tour.length; i++) sum += D[tour[i - 1]][tour[i]];
  return sum;
}
// A handful of evenly spread start nodes for the multi-start construction.
function spreadStarts(n, count){
  const starts = [];
  const step = Math.max(1, Math.floor(n / count));
  for(let i = 0; i < n && starts.length < count; i += step) starts.push(i);
  return starts;
}
function range(a, b){ const r = []; for(let i = a; i < b; i++) r.push(i); return r; }

// ── multi-day split helpers ──────────────────────────────────────────────────
// A day is a set of located-indices ordered over its own sub-matrix of M, with the
// anchors it needs (its start, Home) pulled in alongside.
function subMatrix(D, nodes){
  const m = nodes.length;
  const S = [];
  for(let i = 0; i < m; i++){
    const row = new Float64Array(m);
    for(let j = 0; j < m; j++) row[j] = D[nodes[i]][nodes[j]];
    S.push(row);
  }
  return S;
}
// Scale one node's edges (both directions) by w in [0,1] — used to weight the
// home node in a day-cluster re-solve. w=1 leaves the matrix untouched (the full
// home pin); w=0 makes home equidistant from everything, so the solver stops
// bending the day's endpoint toward it and orders purely for production. The
// single home edge an open path actually uses is what w trades against internal
// driving, so intermediate w blends smoothly.
function withHomeWeight(S, homeNode, w){
  if(!(w < 1)) return S;
  const M = S.map(r => Float64Array.from(r));
  for(let i = 0; i < M.length; i++){
    if(i === homeNode) continue;
    M[homeNode][i] *= w; M[i][homeNode] *= w;
  }
  return M;
}
// The members of one day: the `count` stops that finish soonest from where the day
// starts. Two candidate sets are built and the one whose ORDERED day is shorter wins:
//
//   walkDay — a nearest-neighbour walk (each stop the nearest to the one before);
//   fitDay  — cheapest insertion (each stop added wherever it lengthens the path
//             least, which may be in the middle of it).
//
// The walk alone was the whole selection until 2026-11-10, and a walk never looks
// back. Field report, Sombra: two stops in, it had a near tie between the next house
// south (108 m) and three orders up a dead-end stub to the north (112 m). South won
// by 4 m, every later step found something closer ahead, the day filled at 19, and
// the three orders the crew was standing beside became tomorrow's first three stops.
// A pairwise swap search cannot repair that — trading ONE pocket stop for the day's
// last stop costs the whole detour and saves one leg, so no single swap improves and
// only the pocket as a group does (which is why the swap search measured on
// 2026-11-05 "changed Day 1 in no case"). Insertion sees it directly: a pocket beside
// the path is cheap to fit in on the way past.
//
// Insertion is NOT simply the better builder, so it does not replace the walk. Over
// random village / rural / scattered lists it made Day 1 longer about as often as
// shorter (worst cases +50–60%). Building both and keeping the shorter is the point:
// the walk's day is always a candidate, so a day can never come out longer than it
// did before this existed, and ties keep the walk.
//
// On-site time is a constant per stop and cannot change which set finishes soonest;
// the one exception — a second meter at an address the crew is already parked at —
// is won by the near-zero drive between them, in either builder.
function pickDay(S, remaining, count, shape){
  // A day of nothing (a locked Optimize whose target is already met) takes no stop —
  // not even the "first remaining order" the no-start fallback would grab.
  if(!(count > 0)) return [];
  if(count >= remaining.length) return remaining.slice();
  const walk = walkDay(S, remaining, count, shape);
  const fit = fitDay(S, remaining, count, shape);
  const inWalk = new Set(walk);
  if(fit.length === walk.length && fit.every(k => inWalk.has(k))) return walk;
  // Strictly shorter, by more than float noise — anything else keeps the walk.
  return dayLength(S, fit, shape) < dayLength(S, walk, shape) - 1e-6 ? fit : walk;
}

// What a candidate day costs, as orderDay will drive it: the leg out of the day's
// start, the path through its stops, and — when the dial bends the end toward Home —
// the weighted leg home, which is the same quantity orderDay itself minimises. Priced
// on the matrix the members were picked on, so both candidates are judged alike.
function dayLength(S, members, shape){
  const { pin, from, homeNode, w, node } = shape;
  const seq = orderDay(S, members, shape).map(node);
  let len = (pin == null && from != null) ? S[from][seq[0]] : 0;
  for(let i = 1; i < seq.length; i++) len += S[seq[i - 1]][seq[i]];
  if(homeNode != null && w > 0) len += w * S[seq[seq.length - 1]][homeNode];
  return len;
}

// Cheapest insertion. Grows a path from the day's anchor — the pinned lead, else
// `from`, else the first remaining order — and at each step takes the stop that
// lengthens it least, either appended to the end (the walk's own move, Home pull
// included) or slotted between two stops already on it. The anchor never moves:
// nothing is inserted ahead of position 0.
function fitDay(S, remaining, count, { pin, from, homeNode, w, node }){
  const left = new Set(remaining), members = [], path = [];
  const pull = (homeNode != null && w > 0)
    ? (a, b) => w * (S[b][homeNode] - S[a][homeNode]) : () => 0;
  const take = (k, at) => { members.push(k); left.delete(k); path.splice(at, 0, node(k)); };
  if(pin != null) take(pin, 0);
  else if(from != null) path.push(from);
  else take(remaining[0], 0);
  while(members.length < count){
    const end = path[path.length - 1];
    let best = -1, bestCost = Infinity, bestAt = -1;
    for(const k of left){
      const n = node(k);
      let c = S[end][n] + pull(end, n), at = path.length;
      for(let e = 0; e < path.length - 1; e++){
        const ins = S[path[e]][n] + S[n][path[e + 1]] - S[path[e]][path[e + 1]];
        if(ins < c){ c = ins; at = e + 1; }
      }
      if(c < bestCost){ bestCost = c; best = k; bestAt = at; }
    }
    if(best < 0) break;                 // nothing reachable — fill below
    take(best, bestAt);
  }
  // Same guarantee as the walk: the day holds `count` stops whatever the matrix says.
  for(const k of left){ if(members.length >= count) break; take(k, path.length); }
  return members;
}

// The nearest-neighbour walk. It begins at the pinned lead when there is one, else
// steps out of `from` (the run's start, or the meet), else from the first remaining
// order in list order — nothing is known about where that morning begins. Each step
// costs the drive plus, scaled by the dial, how much further from Home it lands: at
// 100 the day drifts homeward as it fills, at 0 Home is not consulted at all.
function walkDay(S, remaining, count, { pin, from, homeNode, w, node }){
  const left = new Set(remaining), members = [];
  const pull = (homeNode != null && w > 0)
    ? (a, b) => w * (S[b][homeNode] - S[a][homeNode]) : () => 0;
  let cur;
  const take = k => { members.push(k); left.delete(k); cur = node(k); };
  if(pin != null) take(pin);
  else if(from != null) cur = from;
  else take(remaining[0]);
  while(members.length < count){
    let best = -1, bestCost = Infinity;
    for(const k of left){
      const c = S[cur][node(k)] + pull(cur, node(k));
      if(c < bestCost){ bestCost = c; best = k; }
    }
    if(best < 0) break;                 // nothing reachable — fill below
    take(best);
  }
  // A row of Infinities (an unroutable stop) must not strand the walk: the day still
  // has to hold `count` stops or the split never terminates.
  for(const k of left){ if(members.length >= count) break; take(k); }
  return members;
}

// Order one day's members. With a pinned lead or a start to leave from, the day is
// an open path anchored there, and with a Home pin and a non-zero dial its end is
// bent toward Home at weight w (1 = pinned to Home, 0 = free end). A day with no
// start and a Home pin is solved pinned AT Home and read backwards, so it ends
// toward Home with a free start; with Home ignored (dial at 0) it is a free path;
// with no Home at all it starts at its first member (the list's first order — the
// "first" mode the no-Home route has always had).
function orderDay(M, members, { pin, from, homeNode, w, node }){
  if(members.length <= 1) return members.slice();
  const ks = pin != null ? [pin, ...members.filter(k => k !== pin)] : members.slice();
  const stops = ks.map(node);
  const homeEnd = homeNode != null && w > 0;
  const anchored = nodes => solveAnchoredPath(
    homeEnd ? withHomeWeight(subMatrix(M, nodes), nodes.length - 1, w) : subMatrix(M, nodes),
    { pinEnd: homeEnd });
  if(pin != null){
    const t = anchored(homeEnd ? [...stops, homeNode] : stops);
    return (homeEnd ? t.slice(0, -1) : t).map(p => ks[p]);
  }
  if(from != null){
    const t = anchored(homeEnd ? [from, ...stops, homeNode] : [from, ...stops]);
    return (homeEnd ? t.slice(1, -1) : t.slice(1)).map(p => ks[p - 1]);
  }
  if(homeEnd){
    const t = solve(withHomeWeight(subMatrix(M, [homeNode, ...stops]), 0, w), true);
    return t.slice().reverse().slice(0, -1).map(p => ks[p - 1]);
  }
  if(homeNode != null) return solve(subMatrix(M, stops), false).map(p => ks[p]);
  return solveAnchoredPath(subMatrix(M, stops)).map(p => ks[p]);
}

// ── one route variant (Day-1-first solve + day split) ────────────────────────
// Pulled out of optimizeRoute so the SAME construction can be run twice over
// the same geocoded stops: once on the road matrix and once on straight-line
// distances, yielding two candidate sequences to compare. M is the matrix to
// SOLVE on; measuring is a separate step (legMetersFor) so both variants can be
// priced with road distances.
//
// Days are chosen one at a time, TODAY FIRST. Each day takes the `target` stops
// that finish soonest from where that day starts (pickDay — a tight cluster wins
// over a scatter), then is ordered with that start pinned first and, by
// commutePull, its end bent toward Home (orderDay). Day 1 leaves the run's start:
// the GPS fix, or the team meet. Every later day leaves the team meet — `meetNode`
// when the start was a GPS fix, the start itself when the start IS the meet — and
// not today's GPS spot, which nobody drives from tomorrow.
//
// It used to be one long path through every stop, cut every `target` into days and
// re-ordered inside each. Which stops shared a day was an accident of where the
// cuts fell (field report 2026-11-05: Day 1 wandered side streets while Day 2 was
// one tidy street); the morning meet never shaped the order (it was "ETA-only" and
// the path ran furthest-from-Home first, so a meet-start Day 1 was the far stops);
// and the master path headed to Home at full strength whatever the dial said, so at
// 0 Home still decided which stops landed on which day. Measured on that list, the
// gain is a relocation: Day 1 finishes 17–52 min earlier on 1–8 km less, later days
// absorb it, and the total across all days is unchanged.
//
// M is laid out as optimizeRoute builds it: [start, …located, home?, meet?] with a
// start (the meet is appended only when the start is a GPS fix AND a team start is
// on file), else [home?, …located].
//
// `day1Count` is Day 1's size when it differs from the target: a LOCKED Optimize
// passes `target − installs logged today` (route-today.js remainingDay1), so a
// re-plan after six installs at 24 picks the 18 left, not 24 more. Days 2+ still take
// `target`. Same null-is-unset contract as scheduleRouteConstraints' opts.day1Count —
// 0 is a real value (the target is met: Day 1 holds nothing, the first group is Day
// 2), so it is tested against null and never truthiness. Only an Optimize press
// passes it; the one caller is the handler, and it hands the SAME number to the
// scheduler, which is what keeps the two models of the day agreeing.
export function solveVariant(M, located, { startC, homeC, target, commutePull, startIsCommute, leadId, meetNode, day1Count }){
  const N = located.length;
  const off = (startC || homeC) ? 1 : 0;
  const node = k => k + off;
  const startNode = startC ? 0 : null;
  const homeNode = homeC ? (startC ? N + 1 : 0) : null;
  const laterStart = startIsCommute ? startNode : (meetNode != null ? meetNode : null);
  const w = commutePull == null ? 1 : Math.max(0, Math.min(1, Number(commutePull) / 100));
  // A stop locked to the route's FIRST slot (route-constraints.js routeLeadId) is an
  // ordering input: Day 1 grows from it and it stays first (field report 2026-11-02,
  // 114 Brook St). The run's start still prices the drive to it (legMetersFor); it
  // just doesn't pick the stop.
  const leadK = leadId ? located.findIndex(x => x.id === leadId) : -1;
  const perDay = target > 0 ? Math.floor(target) : 0;
  const rawDay1 = Number(day1Count);
  // The lead holds its slot whatever the count: the scheduler keeps a slot for a
  // slot-1 lock even on a day of nothing, so the solver must too or the day is
  // modelled twice.
  const day1 = (day1Count == null || !isFinite(rawDay1)) ? null
    : Math.max(Math.max(0, Math.floor(rawDay1)), leadK >= 0 ? 1 : 0);
  const S = symmetrize(M);

  const orderedSeq = [], dayOf = {};
  let remaining = range(0, N);
  for(let dayNo = 1; remaining.length; dayNo++){
    const cap = (dayNo === 1 && day1 != null) ? day1 : perDay;
    const sized = (dayNo === 1 && day1 != null) || perDay > 0;
    const count = sized ? Math.min(cap, remaining.length) : remaining.length;
    const shape = { pin: (dayNo === 1 && leadK >= 0) ? leadK : null,
      from: dayNo === 1 ? startNode : laterStart, homeNode, w, node };
    const members = pickDay(S, remaining, count, shape);
    const seq = orderDay(M, members, shape);
    if(perDay > 0 || day1 != null) seq.forEach(k => { dayOf[located[k].id] = dayNo; });
    orderedSeq.push(...seq);
    const taken = new Set(members);
    remaining = remaining.filter(k => !taken.has(k));
  }
  return { orderedIds: orderedSeq.map(k => located[k].id), dayOf,
    dayFallback: perDay > 0 && homeNode == null };
}

// The reflow filler for scheduleRouteConstraints (opts.reflow): "the route carries
// on from this appointment/locked stop". Given the anchor `fromId`, the next anchor
// `toId` (or null at the end of the day), a slot count `k` and the orders still
// unplaced, it returns up to k of them:
//   - between two anchors: cheapest insertion into the path from → to, so the stops
//     chosen are the ones that cost least to fit on the way, then the anchored
//     2-opt/Or-opt orders them with both ends pinned;
//   - after the day's last anchor: nearest-neighbour from the anchor (each stop the
//     nearest to the one before), then ordered with the anchor pinned first and the
//     end bent toward home by commutePull, as every day's end already is.
// Priced on the run's DISTANCE matrix — the same one the solve used — so both saved
// variants carry on the same way. Pure over `measure`; null when there is none.
export function anchorFiller(measure, { commutePull } = {}){
  if(!measure || !measure.D) return null;
  const { D, indexById, homeIndex } = measure;
  const w = commutePull == null ? 1 : Math.max(0, Math.min(1, Number(commutePull) / 100));
  const cost = (i, j) => {
    const v = (D[i][j] + D[j][i]) / 2;
    return Number.isFinite(v) ? v : 1e12;
  };
  const memo = new Map();
  return function fill(fromId, toId, k, availIds){
    const a = indexById[fromId];
    if(a == null || !(k > 0)) return [];
    const b = toId != null ? indexById[toId] : null;
    const key = `${fromId}|${toId}|${k}|${availIds.join(',')}`;
    if(memo.has(key)) return memo.get(key);
    const idAt = new Map();
    for(const id of availIds){ const n = indexById[id]; if(n != null && n !== a && n !== b) idAt.set(n, id); }
    const left = [...idAt.keys()];
    let out = [];
    if(left.length){
      if(b != null){
        const path = [a, b];
        while(path.length - 2 < k && left.length){
          let best = null;
          for(let q = 0; q < left.length; q++)
            for(let e = 0; e < path.length - 1; e++){
              const c = cost(path[e], left[q]) + cost(left[q], path[e + 1]) - cost(path[e], path[e + 1]);
              if(!best || c < best.c) best = { c, q, e };
            }
          path.splice(best.e + 1, 0, left[best.q]);
          left.splice(best.q, 1);
        }
        const t = solveAnchoredPath(subMatrix(D, path), { pinEnd:true });
        out = t.slice(1, -1).map(p => idAt.get(path[p]));
      } else {
        const members = [];
        let cur = a;
        while(members.length < k && left.length){
          let bi = 0;
          for(let q = 1; q < left.length; q++) if(cost(cur, left[q]) < cost(cur, left[bi])) bi = q;
          cur = left[bi]; members.push(cur); left.splice(bi, 1);
        }
        const nodes = [a, ...members];
        if(homeIndex != null && homeIndex !== a){
          nodes.push(homeIndex);
          const t = solveAnchoredPath(withHomeWeight(subMatrix(D, nodes), nodes.length - 1, w), { pinEnd:true });
          out = t.slice(1, -1).map(p => idAt.get(nodes[p]));
        } else {
          out = solveAnchoredPath(subMatrix(D, nodes)).slice(1).map(p => idAt.get(nodes[p]));
        }
      }
    }
    memo.set(key, out);
    return out;
  };
}

// Price a finished sequence against the run's distance matrix: metres driven
// ARRIVING at each stop from the previous point. Each day's FIRST stop is charged
// 0 — the morning drive out is measured separately by homeLegMetersFor and kept
// out of every total, as a per-day reference number. (This comment used to say a
// day's total "includes the drive out", which the code five lines below has never
// done; it is the first thing anyone auditing these kilometres reads, and it sent
// one such audit straight past the real cause.) The one exception is a phone
// "start from here" GPS fix, whose first leg is a real driven leg mid-route.
// The drive BACK home at day's end is deliberately not charged to any stop —
// each day is already solved to end near home, so the omitted leg is small, and
// folding it into the last stop would make a per-stop number mean two different
// things.
//
// Called by the pages AFTER scheduleRouteConstraints, because appointment/lock
// placement can reorder the geographic sequence and that changes which legs are
// actually driven. `measure` comes back from optimizeRoute and is in-memory
// only (an N×N matrix) — only the resulting per-stop metres are persisted.
export function legMetersFor(measure, orderedIds, dayOf){
  const out = {};
  if(!measure || !measure.D) return out;
  const { D, indexById, startIndex, startIsCommute } = measure;
  // Where the morning drive-out starts: the crew's team muster point, when one is
  // set (a commute driven every day). Home is the end-of-day bias ONLY — it never
  // anchors the drive-out — so with no team start there is no drive-out leg. That
  // leg is measured separately (homeLegMetersFor) and kept OUT of the between-stop
  // total below.
  const commuteAnchor = startIsCommute ? startIndex : null;
  let prev = null, prevDay = null;
  (orderedIds || []).forEach((id, i) => {
    const idx = indexById[id];
    if(idx == null) return;                    // parked/unknown — no leg
    const day = (dayOf && dayOf[id]) || null;
    const dayStart = prev == null || (day && day !== prevDay);
    // A phone "start from here" GPS fix (not a muster point) makes the route's very
    // first leg a real driven leg mid-route, which IS charged. Every other day-start
    // leg is a drive-out — charged 0 here.
    const chargedGpsFirst = !startIsCommute && i === 0 && startIndex != null;
    const driveOut = dayStart && !chargedGpsFirst;
    let from = prev;
    if(dayStart) from = chargedGpsFirst ? startIndex : commuteAnchor;
    const m = (driveOut || from == null) ? 0 : D[from][idx];
    out[id] = isFinite(m) ? Math.round(m) : 0;
    prev = idx; prevDay = day;
  });
  return out;
}

// Metres driven OUT to each day's FIRST stop — the drive-out leg legMetersFor
// deliberately leaves out of the day total. The drive-out is measured from the
// crew's team muster point ONLY (every day the crew leaves it). Home is the
// end-of-day bias and is never a drive-out anchor, so a run with no team start
// records no drive-out (home is not shown as a "distance out"). Returns
// { id: metres } keyed on the day's first stop, one entry per day, so the
// planner/phone can show a per-day "distance out" readout without folding it into
// the driving total. Mirrors legMetersFor's day-start detection. The phone "start
// from here" first leg is a real driven leg, not a drive-out, so it is not
// recorded. Empty when the run had no team start.
// A GPS "start from here" run that also has a team start on file carries the meet as
// `meetIndex`: Day 1's first leg is the charged drive from the fix, and every later
// day's first stop is a drive-out from the meet — the same place solveVariant planned
// that day from and travelLookup times it from.
export function homeLegMetersFor(measure, orderedIds, dayOf){
  const out = {};
  if(!measure || !measure.D) return out;
  const { D, indexById, startIndex, startIsCommute, meetIndex } = measure;
  const commuteAnchor = startIsCommute ? startIndex : null;
  const laterAnchor = meetIndex != null ? meetIndex : commuteAnchor;
  if(commuteAnchor == null && laterAnchor == null) return out;
  let prev = null, prevDay = null;
  (orderedIds || []).forEach((id, i) => {
    const idx = indexById[id];
    if(idx == null) return;                    // parked/unknown — no leg
    const day = (dayOf && dayOf[id]) || null;
    const dayStart = prev == null || (day && day !== prevDay);
    const chargedGpsFirst = !startIsCommute && i === 0 && startIndex != null;
    const anchor = (day == null || day === 1) ? commuteAnchor : laterAnchor;
    if(dayStart && !chargedGpsFirst && anchor != null){
      const m = D[anchor][idx];
      out[id] = isFinite(m) ? Math.round(m) : 0;
    }
    prev = idx; prevDay = day;
  });
  return out;
}

// Travel-time lookup over the run's duration matrix (T), for the scheduler's real
// per-stop ETAs. `between(fromId,toId)` is the drive time between two stops; the
// scheduler uses it for any adjacency it forms (appointments can reorder within a
// day). `fromStart(toId, day)` is the morning drive out to a day's first stop: from
// the run's start (the team muster point, a GPS fix, or the home pin) on Day 1, and
// from `meetIndex` — the team meet a GPS run carries along — on every later day,
// because tomorrow leaves the meet, not the spot the crew optimized from today.
// Callers that pass no day get the start, as before. Returns null when the run
// carried no durations (straight-line / non-OSRM matrix) — which is what keeps ETAs
// off those routes.
export function travelLookup(measure){
  if(!measure || !measure.T) return null;
  const { T, indexById, startIndex, homeIndex, meetIndex } = measure;
  const startNode = startIndex != null ? startIndex : homeIndex;
  const laterNode = meetIndex != null ? meetIndex : startNode;
  const at = (a, b) => {
    if(a == null || b == null) return null;
    const v = T[a][b];
    return isFinite(v) ? v : null;
  };
  return {
    between: (fromId, toId) => at(indexById[fromId], indexById[toId]),
    fromStart: (toId, day) => at((day != null && day >= 2) ? laterNode : startNode, indexById[toId]),
  };
}

// ── entry point ──────────────────────────────────────────────────────────────
// pendingItems: the pending worklist orders in display order (each mutated in
// place with coords). onProgress({phase, done, total}): optional UI callback.
// home: {lat,lng} of the installer's home (the end-of-day bias anchor), or null.
// opts.start: {lat,lng} of the crew's shared morning muster point (Teams tab), or
// null. ETA-only, NOT an ordering anchor — the route still runs furthest-first
// toward home; the start only times/prices/draws the drive OUT to each day's first
// stop (solveVariant drops it from the ordering matrix, `startIsCommute`). Distinct
// from startFromCurrent (a one-run live GPS fix that DOES anchor the route's first
// stop); GPS wins when both are present.
// opts.target: how many stops a day holds — the ONLY day-sizing input, echoed back
// as `dayTarget` so the scheduler chunks days to the same size. There was once a
// second one, a per-installer "Finish by" clock that shrank the count to whatever
// landed before it; it made the target inert above the ceiling it implied and gave
// no sign it had done so, so it is gone. A clock survives for one unrelated
// decision — "is today over", config.js ROUTE_DAY_END — and never touches sizing.
// opts.departMin / opts.paceMin: the morning clock and cadence the ETAs run on.
// opts.osrmUrl: a self-hosted OSRM base URL (the desktop planner passes its
// local Docker instance) — the matrix primary is then OSRM instead of Google;
// omitted = the phone path (budget-guarded Google matrix). Both paths back up
// through OpenRouteService (config.js ORS_API_KEY) before straight-line, and
// geocoding backs up Google → ORS → park.
// opts.straightLine: skip the road-distance matrix entirely and solve on
// straight-line (haversine) distances — the phone's default Optimize button, so
// a normal tap costs nothing beyond geocoding. Not a fallback (usedFallback
// stays false). Note it does NOT skip the on-device road graph below, which is
// free and offline: a tap over a downloaded district is still road-accurate.
// opts.noLocalGraph: skip that on-device graph and go straight to the network
// ladder. Nothing sets it on the planner (opts.osrmUrl already excludes the
// graph); it is the PHONE's two-second hold on 🧭 Optimize — the deliberate
// second opinion, because the pack carries no turn restrictions and Google does.
// So the phone's two presses are: tap = {straightLine:true} (graph, else
// crow-flies) and hold = {noLocalGraph:true} (Google → ORS → straight-line).
// The press decides the ROAD source only. Addresses are looked up the same way on
// both since 2026-12-01:
// opts.geocodeGoogleFirst: Google first, the district's address index as the
// backup (geocodeOne's opts.googleFirst — the rule and its reasons are there).
// opts.geocodeNoOrs: with it, never fall through to OpenRouteService for an
// address. The tap sends it; the hold does not.
// opts.offlineGeocode: geocode from the district's address index only — an
// address it can't place parks instead of going to Google/ORS (geocodeOne's
// opts.offlineOnly). The tap sent this from 2026-11-16 to 2026-12-01; an older
// cached worklist.js still does, and it outranks geocodeGoogleFirst.
// opts.startFromCurrent: request a fresh phone fix as a one-run route start.
// With home it fixes both ends; without home the route end remains open. A
// missing/denied fix falls back to the legacy anchor and sets startFallback.
// opts.target: meters/day. When > 0 the route is split into day-clusters of that
// size, each re-solved home-pinned so the day ENDS near home (the master route is
// cut into contiguous farthest→nearest chunks; a lone near-home order lands in a
// late day, not an early far one). Returns dayOf {id: dayNumber}. With no home
// pin the split falls back to plain count-chunks (dayFallback:true) since "near
// home" is undefined.
// opts.compareVariants: also solve the SAME stops on straight-line distances and
// return it as a second candidate route (`variants.straight`). It costs one extra
// local solve and NO extra network — and it is only ever honoured on a run that
// actually pulled a road matrix. A straight-line run (opts.straightLine) or one
// whose matrix fell back still does exactly one solve: there is no road matrix to
// compare against, and this flag must never cause a matrix call of its own.
// Why an optimizeRoute result has no route to schedule, or null when it has one.
// Fewer than two orders on the map returns both variants null, and both Optimize
// handlers (worklist.js, planner.js) read computed[primary].orderedIds — so a list
// that is mostly "Needs address" (a bulk paste, the photo bot) crashed with
// "Cannot read properties of undefined (reading 'orderedIds')". Check this first.
export function unroutableReason(base, pendingCount){
  if(base.variants && (base.variants.road || base.variants.straight)) return null;
  const mapped = pendingCount - base.parkedIds.length;
  return `Only ${mapped} of ${pendingCount} orders can be put on the map — `
    + 'fill in the missing addresses, then optimize again';
}

// Returns { orderedIds, parkedIds, usedFallback, fallbackReason, mode,
// startFallback, geoReason, note, variants, measure, straightDistanceSource }
// — orderedIds is the optimized sequence;
// parkedIds are the ones flagged geoFail (wouldn't geocode) or geoAmbig
// (matched several towns) — they may still carry their last good pin — or
// with no coords at all; usedFallback means the solve ran on straight-line
// distances, and fallbackReason says why ('' otherwise); geoReason is a
// key-level geocoding failure note (bad/over-quota key with no ORS rescue) or
// null; note is a short "…via OpenRouteService backup" string when ORS carried
// geocoding and/or the matrix (else null); variants is
// { road:{orderedIds,dayOf,dayFallback}|null, straight:same|null } — the saved
// candidate routes (the top-level orderedIds/dayOf stay the primary one, so no
// existing caller changes); measure is the distance lookup for legMetersFor;
// straightDistanceSource is 'road' when the straight variant was priced on the
// road matrix (the comparable case) or 'straight-line' when its metres are
// crow-flies; mode is 'here-home' (phone start,
// Home end), 'here' (phone start, open end), 'home' (path ends moving toward
// Home), or 'first' (the list's first order stays the start, end open).
export async function optimizeRoute(pendingItems, onProgress, home, opts = {}){
  geoKeyError = null; orsGeoUsed = false; geoFellBack = false;
  geoProvenance = blankGeocodingProvenance();
  // The gate center for address MATCHING: the phone's own position — unless the
  // crew is optimizing far from the route area (planning from home for a
  // distant list), where the list's median gates instead so a far GPS fix
  // can't invalidate every good pin and re-match lookalike streets nearby.
  // The matching gate can differ from the requested phone route anchor.
  onProgress && onProgress({ phase:'locate' });
  const wantsCurrentStart = !!opts.startFromCurrent;
  const gps = await currentPosition(LOCATE_MS, wantsCurrentStart);
  const med = medianCenter(pendingItems);
  let gate = gps || med || home || null;
  if(gps && med && haversine(gps, med) > GEO_RADIUS_KM * 1000) gate = med;

  const geoRun = await geocodeAll(pendingItems, onProgress, gate, opts.geocodeUrl, {
    offlineOnly: !!opts.offlineGeocode,
    googleFirst: !!opts.geocodeGoogleFirst, noOrs: !!opts.geocodeNoOrs });

  // Post-geocodeAll invariant: every pending item is either located (coords,
  // no flags) or parked with exactly one of geoFail/geoAmbig set (geocodeAll
  // processes every coord-less item and heals stale flags on in-radius ones) —
  // which is what keeps the callers' failed/ambig toast arithmetic exact.
  const located = pendingItems.filter(x => !isParked(x));
  const parkedIds = pendingItems.filter(isParked).map(x => x.id);
  geoProvenance.parked = parkedIds.length;
  let routingProvenance = { method:'straight-line', provider:'haversine', fallbackReason:'' };
  // A Google key rejection only alarms the user when ORS didn't rescue the run;
  // if the backup carried it, that's reassuring `note` territory, not geoReason.
  const geoReason = (geoKeyError && !orsGeoUsed)
    ? geoKeyError + ' — check the Google API key setup (DEPLOY.md)' : null;
  const notes = [];
  if(orsGeoUsed) notes.push('addresses');
  // Local geocoder was set but couldn't cover every address (thin OSM map) — a
  // reassuring note, not an error: Google/ORS quietly caught the rest.
  // …and the phone's mirror image of it: Google could not be asked (no signal, a
  // timeout, a refused or spent key), so the district index placed these. Said so
  // the installer knows which map the new pins came from.
  const geoNote = geoFellBack ? 'some addresses used a fallback geocoder (local missed)'
    : geoRun.offlineCovered
      ? `Google not reachable — ${geoRun.offlineCovered} address${geoRun.offlineCovered === 1 ? '' : 'es'} from the offline map`
      : null;
  const homeC = coordsOf(home);
  // Two independent starts: a live "start from here" GPS fix (one run, an ordering
  // anchor) and the persistent team muster point (opts.start, ETA-only — measured
  // and drawn but never an ordering anchor). GPS wins when armed and available.
  const teamStartC = coordsOf(opts.start) || null;
  const startC = (wantsCurrentStart ? gps : null) || teamStartC;
  const usingTeamStart = startC != null && startC === teamStartC && !(wantsCurrentStart && gps);
  const startFallback = wantsCurrentStart && !gps && !teamStartC;
  // Handed back so the phone can show where this run really began. It is the one
  // thing here that must stay off the sheet: see the wlRouteStartFix write in
  // worklist.js, and never fold it into the synced homeLegGeometry* fields.
  const startFix = (wantsCurrentStart && gps) ? { lat:gps.lat, lng:gps.lng } : null;
  const mode = startC
    ? (homeC ? (usingTeamStart ? 'start-home' : 'here-home') : (usingTeamStart ? 'start' : 'here'))
    : (homeC ? 'home' : 'first');

  // Nothing to reorder — keep the located items in their current order.
  if(located.length < 2){
    const only = { orderedIds: located.map(x => x.id),
      dayOf: located.length ? { [located[0].id]: 1 } : {}, dayFallback:false };
    return { ...only, parkedIds, usedFallback:false,
      fallbackReason:'', mode, startFallback, startFix, geoReason, note: combineNotes(orsNote(notes), geoNote),
      variants:{ road:null, straight:null }, measure:null, straightDistanceSource:'',
      roadGraph:null, usedLocalGraph:false,
      provenance:{ geocoding:geoProvenance, routing:routingProvenance } };
  }

  // Route anchors: an available requested phone fix pins the start and Home,
  // when present, pins the end. Otherwise legacy mode ends toward Home or pins
  // the first display-sorted pending order with an open end.
  // A GPS fix as the start with a team start on file: the meet rides along as one
  // extra node at the END, so days 2+ can be planned (solveVariant), timed
  // (travelLookup) and priced (homeLegMetersFor) from it. Appended, never inserted,
  // so every order keeps its node (indexById) and Home keeps its place.
  const meetC = (startFix && teamStartC) ? teamStartC : null;
  const coords = startC
    ? [startC, ...located.map(coordsOf), ...(homeC ? [homeC] : []), ...(meetC ? [meetC] : [])]
    : homeC ? [homeC, ...located.map(coordsOf)] : located.map(coordsOf);
  const homeIndex = homeC ? (startC ? located.length + 1 : 0) : null;
  const meetIndex = meetC ? coords.length - 1 : null;

  // Matrix source. straightLine (the phone's default Optimize button) solves on
  // straight-line distances up front — no road-matrix/ORS call at all, so no API
  // cost beyond geocoding. Otherwise: primary (OSRM on the planner, else
  // budget-guarded Google) → OpenRouteService backup → straight-line fallback.
  // ORS is only reached when the primary returns nothing; a fallback straight-line
  // solve then means BOTH failed.
  let D, T = null, usedFallback = false, fallbackReason = '';
  // ── the on-device road graph goes first ────────────────────────────────────
  // It is free, needs no signal, and returns real durations, so it outranks
  // every network source — including on a plain straight-line tap, which is the
  // whole point: with a district downloaded, a normal press is road-accurate and
  // costs nothing. Two callers opt out, for opposite reasons:
  //   opts.osrmUrl    — the desktop planner. Its local OSRM has turn
  //                     restrictions and penalties this graph does not, so it
  //                     remains the better answer where it is available.
  //   opts.noLocalGraph — the phone's two-second hold. Same reason from the
  //                     other side: the pack can't know a left turn is illegal,
  //                     so the crew needs one press that asks a router which
  //                     does. Skipping the graph is the whole point of it —
  //                     without this the hold changed nothing inside coverage.
  let localGraph = null, usedLocalGraph = false, localNote = null;
  if(!opts.osrmUrl && !opts.noLocalGraph){
    providerEvent(onProgress, 'routing', 'roadgraph', 'attempted');
    const local = await localGraphMatrix(coords);
    providerEvent(onProgress, 'routing', 'roadgraph', local.D ? 'resolved' : 'failed');
    if(local.D){
      D = local.D; T = local.T; localGraph = local.graph; usedLocalGraph = true;
      routingProvenance = { method:'matrix', provider:'roadgraph', fallbackReason:'' };
      // Say so when part of the run wasn't measurable — a silent crow-flies
      // patch over a third of the day is the kind of thing that reads as "the
      // route is just wrong" three weeks later.
      if(local.unsnapped || local.repaired)
        localNote = local.unsnapped
          ? `${local.unsnapped} stop${local.unsnapped === 1 ? '' : 's'} off the road map (estimated)`
          : 'some legs estimated (no road connection)';
    }
  }

  if(usedLocalGraph){
    // measured already — skip the network ladder entirely
  } else if(opts.straightLine){
    // Deliberate choice, NOT a degraded fallback: leave usedFallback false so the
    // toast doesn't warn "straight-line (…)". No durations on straight-line, so
    // T stays null and no ETAs are shown for this run.
    D = haversineMatrix(coords);
    providerEvent(onProgress, 'routing', 'haversine', 'selected');
  } else {
    onProgress && onProgress({ phase:'matrix', done:0, total:0 });
    let primary = opts.osrmUrl ? 'osrm' : 'google-routes';
    let res;
    if(opts.osrmUrl && opts.osrmReady === false){
      providerEvent(onProgress, 'routing', 'osrm', 'offline');
      res = { error:'OSRM offline' };
    } else if(opts.osrmUrl){
      providerEvent(onProgress, 'routing', 'osrm', 'attempted');
      res = await osrmMatrix(coords, opts.osrmUrl);
      providerEvent(onProgress, 'routing', 'osrm', res.D ? 'resolved' : 'failed');
    } else {
      providerEvent(onProgress, 'routing', 'google-routes', 'attempted');
      res = await buildMatrix(coords, onProgress);
      providerEvent(onProgress, 'routing', 'google-routes', res.D ? 'resolved' : 'failed');
    }
    const primaryReason = res.error || '';
    if(!res.D && ORS_API_KEY){
      providerEvent(onProgress, 'routing', 'ors', 'attempted');
      const ors = await orsMatrix(coords);
      providerEvent(onProgress, 'routing', 'ors', ors.D ? 'resolved' : 'failed');
      if(ors.D){ notes.push('roads'); res = ors; primary = 'ors'; }
      else res = { error: (res.error || 'road data unavailable') + ' · ' + ors.error };
    }
    D = res.D;
    T = res.T || null;   // only OSRM populates durations; Google/ORS/fallback = null
    if(!D){
      D = haversineMatrix(coords);
      T = null;
      usedFallback = true;
      fallbackReason = res.error || 'road data unavailable';
      routingProvenance = { method:'straight-line', provider:'haversine', fallbackReason };
      providerEvent(onProgress, 'routing', 'haversine', 'selected');
    } else {
      routingProvenance = { method:'matrix', provider:primary,
        fallbackReason:primary === 'ors' ? primaryReason : '' };
    }
  }

  // A live "start from here" fix is priced straight-line, always — its row/column
  // only, so every between-stop distance keeps whatever this run fetched. The point
  // is which meter is NEAREST the installer, not the exact drive to it. A team muster
  // start is deliberately excluded: its drive-out IS shown, priced and drawn, so that
  // one keeps real road distance.
  // …EXCEPT when the on-device graph carried the run. That rewrite exists to
  // keep a live fix out of a matrix somebody has to pay for; the local graph
  // already measured the fix's real road distances at no cost, so overwriting
  // them with crow-flies would be a pure downgrade.
  if(startC && !usingTeamStart && !usedLocalGraph){
    straightLineNode(D, coords, 0);
    if(T) straightLineNode(T, coords, 0, CROW_MIN_PER_METRE);
  }

  // No road durations (the phone's free straight-line default, or a fallback run) →
  // ESTIMATE them from the distances so ETAs still include the crew-start drive and
  // the day still sizes to the workday, instead of collapsing to flat pace. Labeled
  // "(est.)" in the UI. D is crow-flies on those paths (haversine), so apply the
  // road-detour factor; a real road matrix that somehow lacked T would not.
  let estimatedTimes = false;
  if(!T){
    T = estimateDurations(D, { crowFlies: opts.straightLine || usedFallback });
    estimatedTimes = true;
  }

  onProgress && onProgress({ phase:'solve' });
  // Optional day-split. target > 0 cuts the master route into contiguous chunks
  // of `target`; with a home pin each chunk is re-solved to end near home.
  // The meters/day target is the ONLY thing that sizes a day. There used to be a
  // second, invisible one: a per-installer "Finish by" clock shrank the count to
  // whatever landed before it, so above that ceiling the typed target did nothing
  // at all — 16, 24 and 40 all produced the same day, and the installer had no way
  // to see why. The clock now answers one question only, and it is not this one:
  // "is today over" for the plan day (config.js ROUTE_DAY_END). If a day is too
  // long, the number to change is the target.
  const anchorOffset = (startC || homeC) ? 1 : 0;
  const target = Math.max(0, Math.floor(Number(opts.target) || 0));
  // opts.leadId: the order locked to Day 1 slot 1 (route-constraints.js
  // routeLeadId) — Day 1 is grown outward from it (solveVariant's lead pin).
  // opts.day1Count: Day 1's size when it is not the target — a LOCKED Optimize's
  // `target − installs today` (route-today.js). Null/absent = the target. Carried
  // into BOTH variants' solves below, so road and straight agree on the day.
  const shape = { startC, homeC, target, commutePull: opts.commutePull, startIsCommute: usingTeamStart,
    leadId: opts.leadId || null, meetNode: meetIndex,
    day1Count: opts.day1Count == null ? null : opts.day1Count };
  const primary = solveVariant(D, located, shape);

  // Did this run actually get road distances? Only then is there a road route to
  // save, and only then can a straight-line ORDER be priced in real driving
  // metres (the whole point of comparing the two).
  // The on-device graph IS road data, so a plain tap that it carried gets a real
  // road variant and a comparable straight-line one — same as a paid matrix.
  const onRoad = usedLocalGraph || (!opts.straightLine && !usedFallback);
  const variants = { road:null, straight:null };
  if(onRoad){
    variants.road = primary;
    // The extra solve is local and matrix-free — it can never trigger a call.
    if(opts.compareVariants) variants.straight = solveVariant(haversineMatrix(coords), located, shape);
  } else variants.straight = primary;

  // Index map from order id → its row/column in D, plus the anchor nodes, so
  // legMetersFor prices distances and travelLookup reads durations (T) over the
  // same stops. startIndex = the run's start (team muster point or GPS fix: Day 1's
  // drive-out + morning ETA anchor), homeIndex = the installer's home (end-of-day
  // bias), meetIndex = the team meet a GPS run carries for days 2+ (null otherwise).
  const offset = anchorOffset;
  const indexById = {};
  located.forEach((x, k) => { indexById[x.id] = k + offset; });
  const measure = { D, T, indexById,
    startIndex: startC ? 0 : null,
    homeIndex, meetIndex,
    startIsCommute: usingTeamStart };

  return { ...primary, parkedIds, usedFallback, fallbackReason, mode, startFallback, startFix, geoReason,
    note: combineNotes(orsNote(notes), geoNote, localNote),
    variants, measure, straightDistanceSource: onRoad ? 'road' : 'straight-line',
    dayTarget: target, estimatedTimes,
    // The decoded graph this run used, so the caller can draw real road geometry
    // from it without re-loading or re-deciding coverage. Null on every path that
    // didn't route locally.
    roadGraph: localGraph, usedLocalGraph,
    provenance:{ geocoding:geoProvenance, routing:routingProvenance } };
}

// "addresses"/"roads" → the reassuring toast line naming what the ORS backup
// carried this run (null when it didn't engage).
function orsNote(parts){
  return parts.length ? parts.join(' + ') + ' via OpenRouteService backup' : null;
}

// Join the non-null note fragments (ORS backup + local-geocoder fallback) into
// one toast line, or null when there's nothing to say.
function combineNotes(...parts){
  const p = parts.filter(Boolean);
  return p.length ? p.join(' · ') : null;
}
