// The land daily log's optional Old J# column: it prints only when the summary
// opts in with showOldJ === true, and without it the sheet is exactly what it
// was before. The flag is a strict boolean check, so false / 'yes' / absent all
// mean "no column".
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLandDailyLog } from '../js/dailylog.js';

// A stand-in for jsPDF that keeps every string drawn, with its page and height.
function drawn(summary, pageH = 612){
  const out = []; let page = 1;
  class FakePdf {
    constructor(){ this.internal = { pageSize: { getWidth:() => 792, getHeight:() => pageH } }; }
    text(t, x, y){ out.push({ t, y, page }); }
    addPage(){ page++; }
    getTextWidth(t){ return String(t).length * 4; }
    splitTextToSize(t){ return [t]; }
    output(){ return 'blob'; }
    setLineWidth(){} setDrawColor(){} setFillColor(){} setFont(){} setFontSize(){} rect(){}
  }
  globalThis.window = { jspdf: { jsPDF: FakePdf } };
  try { renderLandDailyLog(summary); } finally { delete globalThis.window; }
  return out;
}

// One INSTALLED stop (with both J numbers) and one UTI stop (old J# only),
// both with a WO# and a timestamp, on a land summary.
const baseSummary = (extra = {}) => ({
  workType:'land', date:'2026-12-14', installer:'Pat Example',
  stops: [
    { id:'a', status:'INSTALLED', workOrderId:'100', timestamp:'2026-12-14 09:00:00',
      newJNumber:'J1234567', oldJNumber:'J7654321', unit:'U1', address:'1 Main St' },
    { id:'b', status:'UTI', workOrderId:'101', timestamp:'2026-12-14 10:00:00',
      oldJNumber:'J5550001', utiReason:'No Access', unit:'U2', address:'2 Oak Ave' },
  ],
  ...extra,
});

test('with showOldJ:true the Old J# column prints, right after New J#', () => {
  const texts = drawn(baseSummary({ showOldJ:true })).map(x => x.t);
  for(const s of ['Old J#', 'J7654321', 'J5550001', 'J1234567'])
    assert.ok(texts.includes(s), `"${s}" not drawn`);
  // The header row order puts Old J# between New J# and Meter Read / Notes.
  const at = s => texts.indexOf(s);
  assert.ok(at('Old J#') > at('New J#') && at('Old J#') < at('Meter Read / Notes'),
    JSON.stringify([at('New J#'), at('Old J#'), at('Meter Read / Notes')]));
});

test('without the flag (absent, false, or not the boolean true) nothing Old-J prints', () => {
  for(const extra of [{}, { showOldJ:false }, { showOldJ:'yes' }]){
    const texts = drawn(baseSummary(extra)).map(x => x.t);
    for(const s of ['Old J#', 'J7654321', 'J5550001'])
      assert.ok(!texts.includes(s), `"${s}" drawn with ${JSON.stringify(extra)}`);
    assert.ok(texts.includes('J1234567'), 'the New J# column still prints');
  }
});

test('without the flag the drawn strings are exactly the showOldJ:false ones', () => {
  assert.deepEqual(drawn(baseSummary()), drawn(baseSummary({ showOldJ:false })));
});

test('with the flag the totals row and the DELAYS (MIN) title still draw', () => {
  const texts = drawn(baseSummary({ showOldJ:true })).map(x => x.t);
  assert.ok(texts.some(t => t.startsWith('Totals ·')), 'no Totals · line');
  assert.ok(texts.includes('DELAYS (MIN)'), 'no DELAYS (MIN) title');
});