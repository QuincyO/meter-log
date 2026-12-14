// The hidden hold on #finishDay / #genLog: holding either button for two seconds
// asks "Make the PDF with old J numbers?" — Yes runs that button's normal action
// with summary.showOldJ = true, No runs it normally, Cancel or a backdrop tap
// does nothing, and a plain tap behaves exactly as before. Source-scan style
// (uti-note-copy.test.mjs): the phone half is DOM and node cannot run it, so the
// wiring is pinned here — every string below is a decision the card fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const captureJs = read('js/pages/capture.js');
const indexHtml = read('index.html');

const between = (src, a, b) => {
  const i = src.indexOf(a), j = src.indexOf(b, i + 1);
  assert.ok(i > -1 && j > i, `${a} … ${b}`);
  return src.slice(i, j);
};

// The two handler slices, same boundaries as tests/edge-notes.test.mjs pins.
const finish = between(captureJs, "$('finishDay').onclick", '// weather (Open-Meteo');
const gen = between(captureJs, "$('genLog').onclick", '// ── hidden');
const hidden = between(captureJs, '// ── hidden: hold a PDF button', "// ── today's orders");
const binder = between(hidden, 'function bindPdfHold', "try { bindPdfHold('finishDay')");

test('the hold detector is reached through a namespace import, never a named one', () => {
  assert.match(captureJs, /import \* as pressHoldLib from '\.\.\/press-hold\.js';/);
  // A phone can hold an older cached press-hold.js: a missing NAMED export is a
  // link error that unbinds every handler below it (the skew rule, AGENTS.md).
  assert.doesNotMatch(captureJs, /import \{[^}]*createHoldDetector[^}]*\} from '\.\.\/press-hold\.js';/,
    'createHoldDetector is a NAMED import — an older cached press-hold.js would unbind the whole page');
  assert.match(captureJs, /typeof pressHoldLib\.createHoldDetector/,
    'the detector must be typeof-checked before use');
});

test('each handler eats the synthetic click before the clipboard copy, and stamps showOldJ', () => {
  for (const [id, slice, minAssigns] of [['finishDay', finish, 2], ['genLog', gen, 1]]) {
    assert.match(slice, new RegExp(`^\\$\\('${id}'\\)\\.onclick = async \\(e\\) => \\{`, 'm'),
      `#${id} is no longer bound at column 0 with an (e) signature`);
    assert.match(slice, /const pdfOpts = \(e && e\.pdfOpts\) \|\| null;/);
    assert.match(slice, new RegExp(`if\\(!pdfOpts && pdfHolds\\.${id} && pdfHolds\\.${id}\\.eatClick\\(\\)\\) return;`),
      `#${id} no longer eats the click the browser synthesizes after a fired hold`);
    // The eat check must come first, and copyDayTally() must still precede every
    // await (iOS only allows the clipboard write inside the tap — the handler's
    // own comment; tests/day-tally-block.test.mjs pins the same rule).
    const eatAt = slice.indexOf('eatClick()');
    const copyAt = slice.indexOf('copyDayTally()');
    assert.ok(eatAt > -1 && copyAt > -1 && eatAt < copyAt,
      `#${id}: eatClick() must appear before copyDayTally()`);
    const assigns = (slice.match(/showOldJ\s*=\s*oldJ/g) || []).length;
    assert.ok(assigns >= minAssigns,
      `#${id}: summary.showOldJ is assigned ${assigns}×, expected ≥${minAssigns} (every PDF path)`);
  }
});

test('both holds are bound inside a top-level try/catch', () => {
  // A throw at module top level unbinds every handler below it, including
  // Settings ▸ ⟳ Force update — the only way code reaches a phone (AGENTS.md).
  assert.match(captureJs,
    /try \{ bindPdfHold\('finishDay'\); bindPdfHold\('genLog'\); \} catch\s*\(err\)\{ console\.error\(err\); \}/);
});

test('pdfHolds is declared at top level above the finishDay binding', () => {
  const decl = captureJs.search(/^const pdfHolds = \{\};/m);
  const bind = captureJs.search(/^\$\('finishDay'\)\.onclick/m);
  assert.ok(decl > -1 && bind > -1 && decl < bind,
    'const pdfHolds = {} must be declared before the handler that reads it');
});

test('the hold is two seconds and the popup answers through the button handler', () => {
  assert.match(hidden, /createHoldDetector\(\{ holdMs: 2000, onHold: \(\) => askOldJ\(id\) \}/);
  // Yes/No call the button's own onclick synchronously in the click — which keeps
  // copyDayTally's clipboard write inside a real click gesture.
  assert.match(hidden, /btn\.onclick\(\{ pdfOpts:\{ oldJ:true \} \}\)/);
  assert.match(hidden, /btn\.onclick\(\{ pdfOpts:\{ oldJ:false \} \}\)/);
  // No click listener on the PDF buttons: the handler's eatClick() line does that
  // job, and a listener here would eat the tap's click too.
  assert.doesNotMatch(binder, /addEventListener\('click'/,
    'bindPdfHold must not add a click listener — it would eat the tap');
});

test('the popup is one lazily-built sheet with the decided copy, and no new ids', () => {
  assert.match(hidden, /box\.className = 'sheet hide';/);
  assert.match(hidden, /document\.body\.appendChild\(box\);/);
  assert.match(hidden, /Make the PDF with old J numbers\?/);
  assert.match(hidden, /'This also finishes the day\.' : 'Draft\. The day stays open\.'/);
  assert.match(hidden, /Yes, add Old J#/);
  assert.match(hidden, /Adds an Old J# column next to New J#/);
  assert.match(hidden, /No, regular PDF/);
  assert.match(hidden, /The usual PDF/);
  assert.match(hidden, /style="width:100%;margin-top:12px">Cancel<\/button>/);
  // Every popup button is type="button" — a form-less page, but the markup must
  // not change if it ever lands inside a form.
  assert.equal((hidden.match(/type="button"/g) || []).length, 3);
  // No new element ids (card rule 2): the buttons are found by data attribute.
  assert.doesNotMatch(hidden, /getElementById|\.id\s*=\s*'/);
});

test('a backdrop click whose target is the backdrop itself closes the popup', () => {
  assert.match(hidden, /box\.addEventListener\('click', e => \{ if\(e\.target === box\) box\.classList\.add\('hide'\); \}\)/);
});

test('the buttons the holds bind still exist in the markup', () => {
  assert.ok(indexHtml.includes('id="finishDay"'), 'index.html is missing #finishDay');
  assert.ok(indexHtml.includes('id="genLog"'), 'index.html is missing #genLog');
});