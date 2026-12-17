import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderDailyLog } from '../js/dailylog.js';
import { buildLocalSummary } from '../js/compute/summary.js';
import { overlayGas } from '../js/daycache.js';
import { gasSummary } from '../js/dom.js';

const code = readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');
const original = 'id timestamp installer workOrderId unit address lat lng newJNumber oldJNumber meterRead status utiReason notes noReadReason meterReadReceived requestedMeter workType'.split(' ');
const archived = original.concat('removedAt','removedBy','reason');

function sheet(headers){
  const data = [headers.slice()];
  return {
    data, getLastColumn:()=>data[0].length, getLastRow:()=>data.length,
    appendRow:row=>data.push(row), deleteRow:n=>data.splice(n-1,1),
    setFrozenRows(){}, getDataRange:()=>({getValues:()=>data.map(r=>data[0].map((_,i)=>r[i] ?? ''))}),
    getRange:(i,j,n=1,w=1)=>({
      getValues:()=>data.slice(i-1,i-1+n).map(row=>row.slice(j-1,j-1+w)),
      setValue:v=>{ data[i-1][j-1]=v; },
      setValues:([row])=>{ data[i-1]=row; }, setFontWeight(){}
    })
  };
}

function spine(){
  const tabs = {Stops:sheet(original), StopsArchive:sheet(archived)};
  const api = new Function('SpreadsheetApp', 'Utilities', code + `
    function dayClosed(){ return false; }
    function jConflictsFor(){ return []; }
    function bustRows(){}
    return {addStop, updateStop, archiveStop, restoreStop};
  `)({getActiveSpreadsheet:()=>({getSheetByName:name=>tabs[name]})},
     {formatDate:()=> '2026-12-16 10:00:00'});
  return {...api, live:tabs.Stops.data, archive:tabs.StopsArchive.data};
}

test('existing Sheet headers and removal metadata survive add, edit, archive and restore',()=>{
  const {live, archive, addStop, updateStop, archiveStop, restoreStop} = spine();
  const historical = archived.map(h=>({id:'old',removedBy:'Office',reason:'duplicate'}[h] || ''));
  archive.push(historical.slice());
  const b = {id:'a',installer:'Test',workType:'land',status:'INSTALLED',gasProximity:'Y'};
  addStop(b); addStop(b);
  assert.equal(live.length,2);
  assert.deepEqual(live[0], [...original,'gasProximity']);
  assert.deepEqual(live[1].slice(-2), ['land','Y']);
  updateStop({id:'a',gasProximity:'N'});
  updateStop({id:'a',notes:'other edit'});
  assert.equal(live[1].at(-1),'N');
  archiveStop({id:'a',removedBy:'Crew',reason:'revisit'});
  assert.deepEqual(archive[0], [...archived,'gasProximity']);
  assert.deepEqual(archive[1], historical);
  assert.deepEqual(archive[2].slice(-4), ['2026-12-16 10:00:00','Crew','revisit','N']);
  restoreStop({id:'a'}); restoreStop({id:'old'});
  assert.equal(live[1].at(-1),'N');
  assert.equal(live[2].at(-1),'');
});

test('older clients, UTI verification and changing status',()=>{
  const {live, addStop, updateStop} = spine();
  addStop({id:'old',status:'INSTALLED'});
  addStop({id:'uti',status:'UTI',gasProximity:'UNVERIFIED'});
  addStop({id:'other',status:'VISITED',gasProximity:'Y'});
  assert.deepEqual(live.slice(1).map(r=>r.at(-1)),['','UNVERIFIED','']);
  updateStop({id:'uti',status:'INSTALLED'});
  assert.equal(live[2].at(-1),'');
  assert.match(gasSummary({status:'UTI',gasProximity:'UNVERIFIED'}),/Unable to verify/);
  assert.match(gasSummary({status:'UTI'}),/Not recorded/);
  assert.equal(gasSummary({status:'DONE'}),'');
});

test('pending edits follow stop id and FIFO order even for repeat work orders',()=>{
  const stops = ['a','b'].map(id=>({id,workOrderId:'50',gasProximity:'Y'}));
  const edit = {action:'updateStop',id:'a'};
  overlayGas(stops,[{...edit,gasProximity:'UNVERIFIED'},{...edit,gasProximity:'N'},
    {...edit,notes:'typed later'},{...edit,gasProximity:'Y',_parked:true}]);
  assert.deepEqual(stops.map(s=>s.gasProximity),['N','Y']);
});

for(const [mode, showOldJ] of [['land',false],['land',true],['boat',false]]){
  test(mode+' PDF (old J option '+showOldJ+') prints compliance, the inverse of proximity, on both statuses',()=>{
    const stops = Array.from({length:40},(_,i)=>({
      id:String(i),workOrderId:'WO'+i,status:i<2?'INSTALLED':'UTI',
      gasProximity:['Y','N','N','Y','UNVERIFIED',''][i],timestamp:'2026-12-16 09:00:00'
    }));
    const summary = buildLocalSummary({stops,workType:mode,date:'2026-12-16'});
    const drawn = []; let page=1;
    class Pdf {
      internal={pageSize:{getWidth:()=>792,getHeight:()=>612}};
      addPage(){page++;}
      text(t,x,y){drawn.push({t,x,y,page});}
      getTextWidth(t){return String(t).length*3;}
      splitTextToSize(t){return [t];}
      output(){} setLineWidth(){} setDrawColor(){} setFillColor(){} setFont(){} setFontSize(){} rect(){}
    }
    globalThis.window={jspdf:{jsPDF:Pdf}};
    try { renderDailyLog({...summary,showOldJ}); } finally {delete globalThis.window;}
    const headers=drawn.filter(v=>v.t==='Gas/Propane');
    assert.deepEqual(headers.map(h=>h.page),[1,2]);
    assert.deepEqual(drawn.filter(v=>v.t==='Compliant?').map(v=>v.x),headers.map(h=>h.x));
    const answers=drawn.filter(v=>v.t==='Y'||v.t==='N');
    assert.deepEqual(answers.map(v=>v.t),['N','Y','Y','N']);
    assert.deepEqual(stops.slice(0,5).map(s=>s.gasProximity),['Y','N','N','Y','UNVERIFIED']);
    answers.forEach((v,i)=>{
      assert.equal(v.x,headers[0].x);
      assert.equal(v.y,drawn.find(w=>w.t==='WO'+i).y);
    });
  });
}
