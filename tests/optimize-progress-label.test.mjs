// The phone's Optimize progress line must name the offline map's own step.
// Source-pinned: updateRouteProgress is DOM wiring inside worklist.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worklist = readFileSync(new URL('../js/worklist.js', import.meta.url), 'utf8');
const route = readFileSync(new URL('../js/route.js', import.meta.url), 'utf8');

test('route.js announces the offline map before it measures on it', () => {
  // The label below hangs off this event; route.js reports no 'matrix' phase on
  // the offline map path, so it is the only signal the step has started.
  const at = route.indexOf("providerEvent(onProgress, 'routing', 'roadgraph', 'attempted')");
  const measure = route.indexOf('await localGraphMatrix(coords)');
  assert.ok(at > 0 && measure > at, 'the event must fire before the measuring starts');
});

test('the progress line says it is measuring roads, not still looking up addresses', () => {
  const fn = worklist.slice(worklist.indexOf('function updateRouteProgress'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /p\.phase === 'provider' && p\.provider === 'roadgraph' && p\.status === 'attempted'/);
  assert.match(body, /Measuring roads on the offline map…/);
});
