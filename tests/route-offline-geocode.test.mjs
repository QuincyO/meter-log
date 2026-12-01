// How an Optimize press looks an address up — the owner's decision, 2026-12-01:
// GOOGLE FIRST on both presses, the district's own address index as the backup.
// An order parks only when neither can place it.
//
// It reverses the 2026-11-16 rule ("a tap is fully offline, addresses
// included"). That rule existed because an order nobody could place was sent to
// Google and ORS on EVERY tap, and one afternoon spent the shared daily quota on
// both. Two guards keep that from coming back, and both are pinned here:
//   1. the first lookup that finds Google unreachable ends Google for the run;
//   2. a Google "no match" is remembered on the order for the day.
// The tap also still never reaches OpenRouteService.
//
// The old offline-only option is kept and tested too: an older cached
// worklist.js still sends it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as route from '../js/route.js';
import { ORS_API_KEY } from '../js/config.js';

const { geocodeOne, optimizeRoute } = route;

const CENTER = { lat:43.65, lng:-79.38 };
const GOOGLE_PIN = { lat:43.66, lng:-79.39 };
const OFFLINE_PIN = { lat:43.651, lng:-79.381, label:'12 Elm St, Offlineville' };

const stats = () => ({ cached:0,
  offline:{ attempted:0, resolved:0 }, nominatim:{ attempted:0, resolved:0 },
  google:{ attempted:0, resolved:0 }, ors:{ attempted:0, resolved:0 }, parked:0 });

const isGoogle = u => /maps\.googleapis\.com\/maps\/api\/geocode/.test(u);
const isOrs = u => /openrouteservice\.org\/geocode/.test(u);

// A Google answer of one kind (ROOFTOP is a house, GEOMETRIC_CENTER a street).
const googleOk = (kind = 'ROOFTOP') => ({ ok:true, status:200, json:async () => ({ status:'OK',
  results:[{ geometry:{ location:GOOGLE_PIN, location_type:kind },
    formatted_address:'12 Elm St, Googleton', address_components:[] }] }) });
const googleStatus = status => ({ ok:true, status:200, json:async () => ({ status, results:[] }) });
const orsOk = () => ({ ok:true, status:200, json:async () => ({ features:[{
  geometry:{ coordinates:[-79.40, 43.67] }, properties:{ label:'12 Elm St, Orsville', locality:'Orsville' } }] }) });
const orsNone = () => ({ ok:true, status:200, json:async () => ({ features:[] }) });

// Replace fetch for one test. `answer(url)` returns a response or throws.
async function withFetch(answer, body){
  const before = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url:String(url), init }); return answer(String(url)); };
  try { return await body(calls); } finally { globalThis.fetch = before; }
}

// The district index, stood in for: node has no IndexedDB to hold a pack.
function offlineSpy(answer){
  const spy = async () => { spy.calls++; return answer; };
  spy.calls = 0;
  return spy;
}

// ── the ladder ──────────────────────────────────────────────────────────────

test('a precise Google answer is the pin; the offline map and ORS are never asked', async () => {
  await withFetch(u => isGoogle(u) ? googleOk('ROOFTOP') : orsOk(), async calls => {
    const offline = offlineSpy(OFFLINE_PIN), s = stats();
    const hit = await geocodeOne('12 Elm St', CENTER, null, s, null,
      { googleFirst:true, offlineLookup:offline });
    assert.equal(hit.source, 'google');
    assert.equal(hit.lat, GOOGLE_PIN.lat);
    assert.equal(offline.calls, 0, 'Google answered: the district index is not consulted');
    assert.equal(calls.filter(c => isOrs(c.url)).length, 0);
    assert.deepEqual(s.google, { attempted:1, resolved:1 });
    assert.equal(s.offline.attempted, 0);
  });
});

test('a range-interpolated Google answer counts as precise', async () => {
  await withFetch(() => googleOk('RANGE_INTERPOLATED'), async () => {
    const offline = offlineSpy(OFFLINE_PIN);
    const hit = await geocodeOne('12 Elm St', CENTER, null, null, null,
      { googleFirst:true, offlineLookup:offline });
    assert.equal(hit.source, 'google');
    assert.equal(offline.calls, 0);
  });
});

for(const kind of ['GEOMETRIC_CENTER', 'APPROXIMATE']){
  test(`a rough Google answer (${kind}) loses to the offline map's pin`, async () => {
    await withFetch(() => googleOk(kind), async () => {
      const offline = offlineSpy(OFFLINE_PIN), s = stats();
      const hit = await geocodeOne('12 Elm St', CENTER, null, s, null,
        { googleFirst:true, offlineLookup:offline });
      assert.equal(hit.source, 'offline');
      assert.equal(hit.lat, OFFLINE_PIN.lat);
      assert.deepEqual(s.google, { attempted:1, resolved:0 }, 'asked, but it did not place the order');
      assert.deepEqual(s.offline, { attempted:1, resolved:1 });
    });
  });

  test(`a rough Google answer (${kind}) is kept when the offline map has nothing`, async () => {
    await withFetch(u => isGoogle(u) ? googleOk(kind) : orsOk(), async calls => {
      const offline = offlineSpy(null), s = stats();
      const hit = await geocodeOne('12 Elm St', CENTER, null, s, null,
        { googleFirst:true, offlineLookup:offline });
      assert.equal(hit.source, 'google');
      assert.equal(hit.lat, GOOGLE_PIN.lat);
      assert.equal(offline.calls, 1);
      assert.equal(calls.filter(c => isOrs(c.url)).length, 0, 'a pin in hand never goes on to ORS');
      assert.deepEqual(s.google, { attempted:1, resolved:1 });
    });
  });
}

test("the offline map's pick-a-town question beats a rough Google pin", async () => {
  // A tie between towns is the installer's to settle (owner's rule, 2026-11-27).
  const ambig = { ...OFFLINE_PIN, ambig:[{ label:'A', lat:43.6, lng:-79.3 }, { label:'B', lat:43.7, lng:-79.5 }] };
  await withFetch(() => googleOk('GEOMETRIC_CENTER'), async () => {
    const hit = await geocodeOne('12 Elm St', CENTER, null, null, null,
      { googleFirst:true, offlineLookup:offlineSpy(ambig) });
    assert.equal(hit.source, 'offline');
    assert.equal(hit.ambig.length, 2);
  });
});

test('a Google "no match" goes to the offline map, and is reported for the day\'s memo', async () => {
  await withFetch(() => googleStatus('ZERO_RESULTS'), async () => {
    const run = {};
    const hit = await geocodeOne('12 Elm St', CENTER, null, null, null,
      { googleFirst:true, noOrs:true, offlineLookup:offlineSpy(OFFLINE_PIN), run });
    assert.equal(hit.source, 'offline');
    assert.equal(run.googleNone, true);
    assert.ok(!run.googleDown, 'no match is an answer: Google is still reachable');
    assert.ok(!run.offlineCovered, 'Google was asked, so this is not "Google not reachable"');
  });
});

// ── guard 1: one failure ends Google for the run ────────────────────────────

const unreachable = {
  'no signal (fetch throws)': () => { throw new Error('offline'); },
  'an HTTP error': () => ({ ok:false, status:503, json:async () => ({}) }),
  'the daily cap spent': () => googleStatus('OVER_QUERY_LIMIT'),
  'the key refused': () => googleStatus('REQUEST_DENIED'),
};
for(const [name, answer] of Object.entries(unreachable)){
  test(`Google unreachable — ${name}: the offline map answers and Google is not asked again`, async () => {
    await withFetch(answer, async calls => {
      const run = {}, offline = offlineSpy(OFFLINE_PIN);
      const opts = { googleFirst:true, noOrs:true, offlineLookup:offline, run };
      const first = await geocodeOne('12 Elm St', CENTER, null, null, null, opts);
      assert.equal(first.source, 'offline');
      assert.equal(run.googleDown, true);
      assert.equal(run.offlineCovered, 1);
      assert.equal(calls.length, 1);
      const second = await geocodeOne('14 Elm St', CENTER, null, null, null, opts);
      assert.equal(second.source, 'offline');
      assert.equal(calls.length, 1, 'the second address never left the phone');
      assert.equal(run.offlineCovered, 2);
    });
  });
}

test('an address Google merely cannot parse does not end Google for the run', async () => {
  await withFetch(() => googleStatus('INVALID_REQUEST'), async () => {
    const run = {};
    await geocodeOne('???', CENTER, null, null, null,
      { googleFirst:true, noOrs:true, offlineLookup:offlineSpy(null), run });
    assert.ok(!run.googleDown);
    assert.ok(!run.googleNone, 'and it is not a "no match" to remember either');
  });
});

test('with the phone offline no request is made at all', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value:{ onLine:false }, configurable:true });
  try {
    await withFetch(() => googleOk(), async calls => {
      const run = {};
      const hit = await geocodeOne('12 Elm St', CENTER, null, null, null,
        { googleFirst:true, offlineLookup:offlineSpy(OFFLINE_PIN), run });
      assert.equal(hit.source, 'offline');
      assert.deepEqual(calls, []);
      assert.equal(run.offlineCovered, 1);
    });
  } finally {
    if(had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator;
  }
});

test('a Google lookup is given a way to time out', async () => {
  await withFetch(() => googleOk(), async calls => {
    await geocodeOne('12 Elm St', CENTER, null, null, null, { googleFirst:true, offlineLookup:offlineSpy(null) });
    assert.ok(calls[0].init && calls[0].init.signal, 'fetch has no timeout of its own');
  });
  const src = readFileSync(new URL('../js/route.js', import.meta.url), 'utf8');
  assert.match(src, /setTimeout\(\(\) => ctl\.abort\(\), GOOGLE_GEOCODE_TIMEOUT_MS\)/);
});

// ── ORS: the hold may, the tap may not ──────────────────────────────────────

test('a tap never falls through to OpenRouteService', async () => {
  await withFetch(u => isGoogle(u) ? googleStatus('ZERO_RESULTS') : orsOk(), async calls => {
    const s = stats();
    const hit = await geocodeOne('12 Elm St', CENTER, null, s, null,
      { googleFirst:true, noOrs:true, offlineLookup:offlineSpy(null) });
    assert.equal(hit, null, 'neither map has it: the order parks');
    assert.equal(calls.filter(c => isOrs(c.url)).length, 0);
    assert.equal(s.ors.attempted, 0);
  });
});

test('a hold asks OpenRouteService last, after Google and the offline map both miss', { skip: !ORS_API_KEY }, async () => {
  await withFetch(u => isGoogle(u) ? googleStatus('ZERO_RESULTS') : orsOk(), async calls => {
    const offline = offlineSpy(null);
    const hit = await geocodeOne('12 Elm St', CENTER, null, null, null,
      { googleFirst:true, offlineLookup:offline });
    assert.equal(hit.source, 'ors');
    assert.equal(offline.calls, 1);
    assert.deepEqual(calls.map(c => isGoogle(c.url) ? 'google' : 'ors'), ['google', 'ors']);
  });
});

// ── guard 2: a "no match" is remembered for the day ─────────────────────────

test('an order Google has no match for is not sent to Google again that day', async () => {
  const items = () => [
    { id:'a', address:'1 Main', lat:43.65, lng:-79.38 },
    { id:'b', address:'2 Main', lat:43.66, lng:-79.37 },
    { id:'c', address:'99 Unknown Rd' },
  ];
  const tap = { straightLine:true, geocodeGoogleFirst:true, geocodeNoOrs:true };
  await withFetch(u => isGoogle(u) ? googleStatus('ZERO_RESULTS') : orsNone(), async calls => {
    const list = items();
    const r1 = await optimizeRoute(list, null, null, tap);
    assert.deepEqual(r1.parkedIds, ['c']);
    assert.equal(calls.filter(c => isGoogle(c.url)).length, 1, 'asked once');
    assert.match(String(list[2].geoGoogleMiss), /^\d{4}-\d{2}-\d{2}\|99 Unknown Rd$/);

    const r2 = await optimizeRoute(list, null, null, tap);
    assert.deepEqual(r2.parkedIds, ['c']);
    assert.equal(calls.filter(c => isGoogle(c.url)).length, 1, 'the second press spends nothing on it');
    assert.equal(r2.provenance.geocoding.google.attempted, 0);

    // A corrected address is a new question.
    list[2].address = '99 Known Rd';
    await optimizeRoute(list, null, null, tap);
    assert.equal(calls.filter(c => isGoogle(c.url)).length, 2);

    // …and so is the same address on another day.
    list[2].geoGoogleMiss = '2000-01-01|99 Known Rd';
    await optimizeRoute(list, null, null, tap);
    assert.equal(calls.filter(c => isGoogle(c.url)).length, 3);
    assert.equal(calls.filter(c => isOrs(c.url)).length, 0, 'four taps, and ORS was never asked');
  });
});

test('an unreachable Google is asked once per press, however long the list', async () => {
  await withFetch(() => { throw new Error('offline'); }, async calls => {
    const r = await optimizeRoute([
      { id:'a', address:'1 Main', lat:43.65, lng:-79.38 },
      { id:'b', address:'2 Main', lat:43.66, lng:-79.37 },
      { id:'c', address:'3 Unknown Rd' }, { id:'d', address:'4 Unknown Rd' }, { id:'e', address:'5 Unknown Rd' },
    ], null, null, { straightLine:true, geocodeGoogleFirst:true, geocodeNoOrs:true });
    assert.equal(calls.length, 1);
    assert.deepEqual(r.parkedIds, ['c', 'd', 'e'], 'no district in node, so they park');
    assert.equal(r.geoReason, null, 'no signal is not a broken key');
  });
});

test('the toast is told when the offline map stood in for an unreachable Google', () => {
  const src = readFileSync(new URL('../js/route.js', import.meta.url), 'utf8');
  assert.match(src, /geoRun\.offlineCovered\s*\n?\s*\? `Google not reachable — \$\{geoRun\.offlineCovered\} address/);
});

// ── the other ladders are untouched ─────────────────────────────────────────

test('the old offline-only option still reaches nothing online, and outranks googleFirst', async () => {
  await withFetch(() => googleOk(), async calls => {
    const s = stats();
    const hit = await geocodeOne('12 Nowhere St', CENTER, null, s, null, { offlineOnly:true, googleFirst:true });
    assert.equal(hit, null, 'no district here, so the order parks');
    assert.deepEqual(calls, []);
    assert.equal(s.offline.attempted, 1);
    assert.equal(s.google.attempted, 0);

    // An older cached worklist.js: { straightLine, offlineGeocode }.
    const r = await optimizeRoute([
      { id:'a', address:'1 Main', lat:43.65, lng:-79.38 },
      { id:'b', address:'2 Main', lat:43.66, lng:-79.37 },
      { id:'c', address:'99 Unknown Rd' },
    ], null, null, { straightLine:true, offlineGeocode:true });
    assert.deepEqual(calls, []);
    assert.deepEqual(r.parkedIds, ['c']);
    assert.equal(r.geoReason, null);
  });
});

test('with no option the district index is still asked first (the planner, the Settings home pin)', async () => {
  await withFetch(() => googleOk(), async calls => {
    const s = stats();
    const hit = await geocodeOne('12 Nowhere St', CENTER, null, s);
    assert.ok(hit, 'Google answered after the district missed');
    assert.equal(hit.source, 'google');
    assert.equal(s.offline.attempted, 1);
    assert.ok(isGoogle(calls[0].url));
  });
  const src = readFileSync(new URL('../js/route.js', import.meta.url), 'utf8');
  const one = src.slice(src.indexOf('export async function geocodeOne('), src.indexOf('function googleUnreachable('));
  assert.ok(one.indexOf("tryProvider('offline'") < one.indexOf("tryProvider('google'"));
  assert.match(one, /if\(opts && opts\.offlineOnly\) return null;/);
});

// ── the phone asks for it, and survives an older route.js ───────────────────

test('route.js says it knows the Google-first ladder', () => {
  assert.equal(route.GEOCODE_GOOGLE_FIRST, true);
});

test('both presses ask for Google first; the tap alone rules ORS out', () => {
  const js = readFileSync(new URL('../js/worklist.js', import.meta.url), 'utf8');
  assert.match(js, /\{ geocodeGoogleFirst: true, geocodeNoOrs: !useNetwork \}/);
  assert.match(js, /\? \{ googleFirst: true, noOrs: !useNetwork \}/);
  // The press still reaches every lookup the handler makes.
  assert.match(js, /await homePin\(useNetwork\)/);
  assert.match(js, /await crewStartPin\(useNetwork\)/);
  assert.match(js, /async function homePin\(useNetwork\s*=\s*true\)/);
  assert.match(js, /async function crewStartPin\(useNetwork\s*=\s*true\)/);
  assert.equal(js.match(/pressLookup\(useNetwork\)\)/g).length, 2, 'home pin and crew start');
});

test('beside an older route.js the tap stays offline only', () => {
  // Per-file skew is an ordinary, long-lived state here (AGENTS.md). An older
  // route.js ignores the new options, and its default ladder sends every index
  // miss to Google and ORS on every tap.
  const js = readFileSync(new URL('../js/worklist.js', import.meta.url), 'utf8');
  assert.match(js, /const googleFirstLookups = \(\) => routeMod\.GEOCODE_GOOGLE_FIRST === true;/);
  assert.match(js, /: \{ offlineGeocode: !useNetwork \};/);
  assert.match(js, /: \{ offlineOnly: !useNetwork \};/);
  // Reached by namespace: a named import missing from an old module is a link
  // error, and that takes the whole capture page with it.
  const named = js.match(/import \{([^}]*)\} from '\.\/route\.js'/)[1];
  assert.doesNotMatch(named, /GEOCODE_GOOGLE_FIRST/);
});

test('the roads still follow the press, and only the press', () => {
  const js = readFileSync(new URL('../js/worklist.js', import.meta.url), 'utf8');
  assert.match(js, /straightLine: !useNetwork, noLocalGraph: useNetwork, \.\.\.lookup,/);
});
