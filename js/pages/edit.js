// ── Edit & Daily Log back-office (edit.html) ────────────────────────────────
// Pick an installer + date, correct any logged workorder, set the day's
// Departure/Returned bookends + travel deductions, then generate the PDF
// (previewDailyLog) or close the day (endOfDay). Read-mostly — no offline queue.
import { $, esc, attr, toast } from '../dom.js';
import { apiGet, apiPost } from '../api.js';
import { clockOf, hhmmMin, ordinal, parseLocalMs } from '../time.js';
import { buildLocalSummary } from '../compute/summary.js';
// New card helpers are optional when the cached dom.js predates gas capture.
import * as stopUI from '../dom.js';
import { downloadDailyLog } from '../dailylog.js';
import { UTI_REASONS, utiReasonOptionsHTML } from '../utiReasons.js';
import { requireAdmin } from '../admin-auth.js';

// Office page: nothing below runs until the admin password is accepted (the
// spine enforces it regardless — see js/admin-auth.js).
await requireAdmin();

let state = { employees:[], installer:'', installerId:'', date:'', stops:[], downtime:[], boatMeta:null, removed:[], dayNotes:{} };

const CAT_LABEL = {
  NEXT_GEN:'Next Gen', CELL_SIGNAL:'Cell Signal', BAD_WEATHER:'Bad Weather',
  WAREHOUSE:'Warehouse', TOOLS_MATERIAL:'Tools/Material', DISPATCH:'Dispatch',
  TRUCK_ISSUES:'Truck Issues', ASSIST:'Assist', URGENT_EER:'Urgent/EER',
  LUNCH:'Lunch', BREAK:'Break', MISC_TRAVEL:'Misc Travel', OTHER:'Other'
};
// Reasons offered for subtracting from a WO→WO gap. No "Travel Time" — whatever's
// left after subtractions IS the travel time.
const ALLOC_CATS = ['NEXT_GEN','CELL_SIGNAL','BAD_WEATHER','WAREHOUSE','TOOLS_MATERIAL',
  'DISPATCH','TRUCK_ISSUES','ASSIST','URGENT_EER','LUNCH','BREAK','MISC_TRAVEL','OTHER'];
let gapData = [];   // [{start,end,idleMin,toWO,toId, allocations:[{category,minutes}]}]

function setStatus(kind, text){
  const p=$('status'), t=$('statusText');
  p.classList.remove('wait','off');
  if(kind==='off') p.classList.add('off'); else if(kind==='wait') p.classList.add('wait');
  t.textContent=text;
}

const fullName = e => ((e.firstName||'')+' '+(e.lastName||'')).trim();
const empByH   = h => state.employees.find(e => e.hNumber===h) || null;

// Statuses that earn a row on the daily log (DONE markers are excluded).
function statusTagClass(st){
  return st==='UTI' ? 'tag-uti' : st==='VISITED' ? 'tag-visit' : st==='UNACCOUNTED' ? 'tag-unacc' : 'tag-ok';
}
function locLabel(s){
  // Coerce first: a purely-numeric unit (e.g. "20") is stored by Sheets as a
  // number and read back as one, so a bare .trim() throws. Matches the String()
  // guard already used in dailylog.js / capture.js / map.js.
  const unit = String(s.unit==null?'':s.unit).trim(), addr = String(s.address==null?'':s.address).trim();
  return unit ? (unit + ' ' + addr).trim() : addr;
}

// ── server I/O ─────────────────────────────────────────────────────────────
// Fill the installer picker from a roster payload (shared by the cached paint
// and the fresh fetch — the fetch repaints in place).
function paintRoster(d){
  state.employees = (d.employees||[]).filter(e => e.active !== false);
  const sel = $('who');
  const keep = sel.value;
  while(sel.options.length > 1) sel.remove(1);   // keep the placeholder option
  state.employees.slice()
    .sort((a,b)=> (a.lastName+a.firstName).localeCompare(b.lastName+b.firstName))
    .forEach(e => { const o=document.createElement('option');
      o.value=e.hNumber; o.textContent=`${fullName(e)} (${e.hNumber})`; sel.appendChild(o); });
  if(keep) sel.value = keep;
}
async function loadRoster(){
  // Paint instantly from the last-fetched copy, then refresh from the Sheet.
  // sessionStorage on purpose (not IndexedDB): this is a per-tab convenience
  // cache, not durable offline state, so the IndexedDB storage policy in
  // CLAUDE.md doesn't apply to it.
  let painted = false;
  try{
    const cached = JSON.parse(sessionStorage.getItem('rosterCache') || 'null');
    if(cached && cached.ok){ paintRoster(cached); painted = true; setStatus('wait','Refreshing…'); }
  } catch {}
  if(!painted) setStatus('wait','Loading…');
  try{
    const d = await apiGet('roster');
    if(!d.ok) throw new Error(d.error||'load failed');
    try{ sessionStorage.setItem('rosterCache', JSON.stringify(d)); } catch {}
    paintRoster(d);
    setStatus('ok','Synced');
  } catch(e){
    if(painted){ setStatus('ok','Cached crew list'); return; }
    setStatus('off','Offline — can’t load'); toast('Couldn’t load crew — check the connection');
  }
}
async function post(payload){
  const d = await apiPost(payload);   // injects token; text/plain dodges CORS preflight
  if(!d.ok) throw new Error(d.error||'save failed');
  return d;
}

// ── load a day ─────────────────────────────────────────────────────────────
// Named (not just the click handler) so Remove / Restore can re-run it as the
// authoritative refresh — positions, merged gaps, the closed badge and the
// Removed-stops list all self-correct from the server.
async function loadDay(){
  const h = $('who').value, date = $('day').value;
  const emp = empByH(h);
  if(!emp){ toast('Pick an installer'); return; }
  if(!date){ toast('Pick a date'); return; }
  state.installer = fullName(emp); state.installerId = h; state.date = date;
  state.dayNotes = {}; noteEdits = {};   // a load that fails must not carry the last day's over
  setStatus('wait','Loading…');
  try{
    // All three reads depend only on installer+date, so they run in parallel —
    // the load used to pay the round-trips back to back.
    const [d, idata, adata] = await Promise.all([
      apiGet('day', { installer:state.installer, installerId:state.installerId, date }),
      // Travel review: every WO→WO gap (team-aware) plus any deductions already
      // saved. Non-blocking — the day still loads/generates if this call fails.
      apiGet('idle', { installerId:state.installerId, installer:state.installer, date })
        .catch(() => ({ gaps: [] })),
      // Removed (archived) stops for the day — non-blocking too.
      apiGet('archived', { installer:state.installer, date })
        .catch(() => ({ stops: [] }))
    ]);
    if(!d.ok) throw new Error(d.error||'load failed');
    setStatus('ok','Synced');
    // DONE markers are coordinates-only and never print on the log — leave them out.
    state.stops = (d.stops||[]).filter(s => s.status !== 'DONE');
    state.downtime = d.downtime || [];        // for the offline daily-log fallback
    state.boatMeta = d.boatMeta || null;       // team header + whole-boat dispatch
    state.removed = adata.stops || [];
    $('departure').value = (d.day && d.day.departure) || '';
    $('returned').value  = (d.day && d.day.returned)  || '';
    state.dayNotes = d.day || {};              // the notes on the two no-order cards
    renderClosed(d.closed);
    // Gap data is set BEFORE rendering stops so each work-order card can show
    // its incoming travel.
    setGapData(idata.gaps || []);
    renderStops();
    renderRemoved();
    $('daySection').classList.remove('hide');
  } catch(e){
    // Keep the on-screen message plain for the crew; the full error (network vs
    // server vs a rendering throw) goes to the console for debugging.
    setStatus('off','Couldn’t load');
    toast('Couldn’t load that day — check the connection and try again');
    console.error('[loadDay] failed for', state.installer, state.date, e);
  }
}
$('loadBtn').onclick = loadDay;

function renderClosed(closed){
  $('closedBadge').innerHTML = closed
    ? '<span class="badge">Day closed ✓</span>'
    : '<span class="badge open">Not closed yet</span>';
  const cb = $('closeDay'); if(cb) cb.textContent = closed ? 'Re-close day' : 'Close day';
}

function renderStops(){
  const box = $('stopList');
  $('stopsHead').textContent = `Workorders — ${state.installer} · ${state.date}`;
  if(!state.stops.length){ box.innerHTML = '<div class="empty">No workorders logged for that installer on that date.</div>'; return; }
  box.innerHTML = '';
  updateLaunch = null;   // cleared each render; the 1st WO re-arms it if it has a launch leg
  // Position = order by arrival time across all logged WOs shown (1st, 2nd, …).
  // Sort by parsed time, not the raw string: a lexicographic compare puts an
  // unpadded-hour stamp ("…8:52") after "…11:11" because '8' > '1'.
  const ordered = state.stops.slice().sort((a,b)=> (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));
  const posById = {}; ordered.forEach((s,i)=> posById[s.id]=i+1);
  // Downtime on no order (land days): the spine's `idle` sends two extra gaps, keyed
  // `00:00–00:00` and `23:59–23:59`, that arrive at no stop. They are saved back with
  // the rest whether or not they are drawn; drawing them lets the office edit them.
  const before = gapData.find(g => edgeOf(g) === 'before'), after = gapData.find(g => edgeOf(g) === 'after');
  if(before) box.appendChild(edgeCard(before, 'Before first order'));
  ordered.forEach(s => box.appendChild(stopCard(s, posById[s.id])));
  if(after) box.appendChild(edgeCard(after, 'After last order'));
}

// Mirrors edgeOf / makeEdgeCard in js/pages/capture.js, where the keys are explained.
function edgeOf(g){
  if(!g || g.start !== g.end) return '';
  return g.start === '00:00' ? 'before' : g.start === '23:59' ? 'after' : '';
}
function edgeCard(g, title){
  const card = document.createElement('div');
  card.className = 'stopcard';
  card.innerHTML = `<div class="sc-head"><div class="sc-sum"><strong>${title}</strong>`
    + ' <span class="sc-meta">· downtime on no work order</span></div></div>';
  const key = edgeOf(g) === 'before' ? 'beforeNote' : 'afterNote';
  const ta = document.createElement('textarea');
  ta.value = state.dayNotes[key] || '';
  ta.placeholder = 'Note — including the reason for any downtime';
  ta.style.marginTop = '6px';
  ta.addEventListener('change', async () => {
    state.dayNotes[key] = noteEdits[key] = ta.value.trim();
    try{ await saveDayNotes(); toast('Note saved ✓'); } catch(err){ toast(err.message || 'Could not save'); }
  });
  card.appendChild(ta);
  const toggle = document.createElement('button'); toggle.className = 'mini'; toggle.type = 'button';
  toggle.style.marginTop = '6px';
  const body = document.createElement('div'); body.className = 'hide'; body.style.marginTop = '6px';
  const onNet = () => {
    const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
    toggle.innerHTML = `${body.classList.contains('hide') ? '▸' : '▾'} Downtime: <b style="color:#1a7f37">${used} min</b>`;
  };
  toggle.onclick = () => { body.classList.toggle('hide'); onNet(); };
  body.appendChild(allocEditor(g, onNet));
  card.appendChild(toggle); card.appendChild(body);
  onNet();
  return card;
}

// Saves the notes the Sheet has not confirmed. A failed save stays in noteEdits, and
// Generate / Close try it again (persistEdits).
let noteEdits = {};
async function saveDayNotes(){
  const sent = Object.assign({}, noteEdits), edits = noteEdits;
  if(!Object.keys(sent).length) return;
  await post(Object.assign({ action:'saveDayNotes', installer:state.installer,
                             installerId:state.installerId, date:state.date }, sent));
  Object.keys(sent).forEach(k => { if(edits[k] === sent[k]) delete edits[k]; });
}

// ── travel review: every WO→WO gap, subtract downtime/breaks ─────────────────
// Each gap is shown as an inline "Travel in" dropdown on the work-order card it
// arrives at. gapByToId maps a gap to its arriving stop (g.toId === stop.id).
let gapByToId = {};
function setGapData(gaps){
  gapData = (gaps||[]).map(g => ({
    start:g.start, end:g.end, idleMin:g.idleMin, toWO:g.toWO||'', toId:g.toId, lead:!!g.lead,
    allocations:(g.allocations||[]).map(a => ({ category:a.category, minutes:Number(a.minutes)||0 })),
    _views:[]   // every rendered editor for this gap, so edits stay in sync
  }));
  gapByToId = {};
  gapData.forEach(g => { if(g.toId!=null && g.toId!=='') gapByToId[g.toId]=g; });
}

// Net travel = gap minutes − subtracted minutes.
function gapNet(g){
  const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
  const net = g.idleMin - used;
  return { used, net, over: used > g.idleMin,
           text: used > g.idleMin ? `⚠ ${used} over ${g.idleMin}` : `Travel ${net} min` };
}
// Re-sync every place this gap is shown. syncNet on minutes typing (keeps focus);
// syncDraw rebuilds the rows on add/delete.
function syncNet(g){ (g._views||[]).forEach(v => v.onNet && v.onNet()); }
function syncDraw(g){ (g._views||[]).forEach(v => { v.drawRows && v.drawRows(); v.onNet && v.onNet(); }); }

// The shared subtract-downtime editor (rows + "add" button) bound to gap `g`.
// `onNet` lets the host update its own net display; registers itself in g._views.
function allocEditor(g, onNet){
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div data-f="allocs"></div>
    <button class="mini" data-act="add" style="margin-top:8px">+ Subtract downtime / break</button>`;
  const allocBox = wrap.querySelector('[data-f="allocs"]');
  const opts = sel => ALLOC_CATS.map(k => `<option value="${k}"${k===sel?' selected':''}>${CAT_LABEL[k]}</option>`).join('');
  const drawRows = () => {
    allocBox.innerHTML = '';
    g.allocations.forEach((a, ai) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:6px;align-items:center;margin:6px 0';
      row.innerHTML = `
        <input class="mono" inputmode="numeric" data-f="min" value="${a.minutes||''}" placeholder="min" style="width:72px">
        <select class="mono" data-f="cat" style="flex:1">${opts(a.category)}</select>
        <button class="mini" data-act="del" style="min-width:44px">✕</button>`;
      row.querySelector('[data-f="min"]').oninput = e => { a.minutes = parseInt(e.target.value,10)||0; syncNet(g); };
      row.querySelector('[data-f="cat"]').onchange = e => { a.category = e.target.value; };
      row.querySelector('[data-act="del"]').onclick = () => { g.allocations.splice(ai,1); syncDraw(g); };
      allocBox.appendChild(row);
    });
  };
  wrap.querySelector('[data-act="add"]').onclick = () => { g.allocations.push({ category:'BREAK', minutes:0 }); syncDraw(g); };
  g._views.push({ drawRows, onNet });
  drawRows();
  return wrap;
}

// Set while rendering the 1st WO so the Departure input can refresh its launch leg live.
let updateLaunch = null;

// Inline "Travel in" dropdown shown on a work-order card. `box` is the card's
// .sc-travel slot; binds to the gap that arrives at this stop (if any). The
// chronologically-first WO (pos 1) has no WO→WO gap — its travel is the launch
// leg from the Departure bookend, shown read-only and refreshed live.
function renderStopTravel(box, s, pos){
  const g = gapByToId[s.id];
  if(!g){
    if(pos === 1){
      const render = () => {
        const dep = $('departure').value, arr = clockOf(s.timestamp);
        const dm = hhmmMin(dep), am = hhmmMin(arr);
        box.innerHTML = (dm == null || am == null)
          ? '<div class="sc-meta">Travel in: — (set Departure time)</div>'
          : `<div class="sc-meta">Travel in: <b style="color:#1a7f37">${Math.max(0, am-dm)} min</b> · from Departure</div>`;
      };
      updateLaunch = render; render();
    } else {
      box.innerHTML = '<div class="sc-meta">Travel in: —</div>';
    }
    return;
  }
  box.innerHTML = '';
  const toggle = document.createElement('button'); toggle.className = 'mini'; toggle.type = 'button';
  const body = document.createElement('div'); body.className = 'hide'; body.style.marginTop = '6px';
  const arrow = () => body.classList.contains('hide') ? '▸' : '▾';
  // The land-mode lead gap has no travel to net against — it's just a slot to
  // attribute downtime to the first WO, so it shows the running total, not net.
  const onNet = g.lead
    ? () => { const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
        toggle.innerHTML = `${arrow()} Downtime: <b style="color:#1a7f37">${used} min</b>`; }
    : () => { const n = gapNet(g);
        toggle.innerHTML = `${arrow()} Travel in: <b style="color:${n.over?'#c0392b':'#1a7f37'}">${n.over ? esc(n.text) : (n.net+' min')}</b>`; };
  toggle.onclick = () => { body.classList.toggle('hide'); onNet(); };
  const meta = document.createElement('div'); meta.className = 'sc-meta'; meta.style.marginBottom = '4px';
  meta.textContent = g.lead ? 'First stop · downtime on this WO' : `${g.start}–${g.end} · ${g.idleMin} min gap`;
  body.appendChild(meta);
  body.appendChild(allocEditor(g, onNet));
  box.appendChild(toggle); box.appendChild(body);
  onNet();
}

function collectGapAllocations(gaps){
  const out = [];
  (gaps||[]).forEach(g => (g.allocations||[]).forEach(a => {
    if((parseInt(a.minutes,10)||0) > 0)
      out.push({ fromTime:g.start, toTime:g.end, workOrderId:g.toWO||'', category:a.category, minutes:parseInt(a.minutes,10) });
  }));
  return out;
}

function summaryHTML(s, pos){
  const t = esc(clockOf(s.timestamp)) || '--:--';
  return (pos ? `<strong>${ordinal(pos)}</strong> · ` : '')
       + `<strong>WO ${esc(s.workOrderId)||'—'}</strong> `
       + `<span class="sc-meta">(${t}) · ${esc(locLabel(s))||'no address'} · `
       + `<b class="${statusTagClass(s.status)}">${esc(s.status)||'—'}</b>`
       + `${s.newJNumber?(' · '+esc(s.newJNumber)):''}`
       + `${(s.meterRead||s.meterRead===0)?(' · read '+esc(s.meterRead)):''}`
       + `${(s.meterReadReceived||s.meterReadReceived===0)?(' / '+esc(s.meterReadReceived)):''}</span>`
       + (stopUI.gasSummary?.(s) || '');
}

function stopCard(s, pos){
  const card = document.createElement('div');
  card.className = 'stopcard';
  // A stored reason that isn't one of the known picks is an "Other" free-text
  // (usually "Other: …") — preselect Other and reveal its box with the text.
  const reasonVal = s.utiReason == null ? '' : String(s.utiReason);
  const reasonIsOther = reasonVal !== '' && !UTI_REASONS.includes(reasonVal);
  const otherText = reasonIsOther ? reasonVal.replace(/^Other:\s*/, '') : '';
  card.innerHTML = `
    <div class="sc-head">
      <div class="sc-sum">${summaryHTML(s, pos)}</div>
      <button class="mini" data-act="toggle">Edit</button>
    </div>
    <div class="sc-travel" style="margin-top:6px"></div>
    <div class="sc-edit hide">
      <label>Arrival time <span style="font-weight:500">(drives Travel min)</span></label><input type="time" data-f="arr" value="${attr(clockOf(s.timestamp))}">
      <label>Work order #</label><input class="mono" data-f="wo" value="${attr(s.workOrderId)}">
      <label>Unit</label><input class="mono" data-f="unit" value="${attr(s.unit)}">
      <label>Address</label><input data-f="addr" value="${attr(s.address)}">
      <label>Status</label>
      <select class="mono" data-f="status">
        <option ${s.status==='INSTALLED'?'selected':''}>INSTALLED</option>
        <option ${s.status==='UTI'?'selected':''}>UTI</option>
        <option ${s.status==='VISITED'?'selected':''}>VISITED</option>
        <option ${s.status==='UNACCOUNTED'?'selected':''}>UNACCOUNTED</option>
      </select>
      <label>New J#</label><input class="mono" data-f="newJ" value="${attr(s.newJNumber)}">
      <label>Old J#</label><input class="mono" data-f="oldJ" value="${attr(s.oldJNumber)}">
      <label>Meter read</label><input class="mono" inputmode="numeric" data-f="read" value="${attr(s.meterRead)}">
      <label>Received read (solar)</label><input class="mono" inputmode="numeric" data-f="readRecv" value="${attr(s.meterReadReceived)}">
      <label>UTI reason</label>
      <select class="mono" data-f="utiReason">${utiReasonOptionsHTML(s.utiReason)}</select>
      <label data-f="utiOtherLabel" class="${reasonIsOther?'':'hide'}">What happened?</label>
      <textarea data-f="utiOther" class="${reasonIsOther?'':'hide'}">${esc(otherText)}</textarea>
      <label>Notes</label><textarea data-f="notes">${esc(s.notes)}</textarea>
      <button class="primary" data-act="save">Save changes</button>
      <button class="danger" data-act="remove">Remove from log…</button>
    </div>`;

  renderStopTravel(card.querySelector('.sc-travel'), s, pos);

  const editBlock = card.querySelector('.sc-edit');
  const toggleBtn = card.querySelector('[data-act="toggle"]');
  toggleBtn.onclick = () => {
    editBlock.classList.toggle('hide');
    toggleBtn.textContent = editBlock.classList.contains('hide') ? 'Edit' : 'Close';
  };

  // A UTI never installs a new meter, so switching to UTI drops the New J#.
  const statusSel = card.querySelector('[data-f="status"]');
  const gasEdit = stopUI.bindGasEditor?.(statusSel, s);
  const newJInput = card.querySelector('[data-f="newJ"]');
  statusSel.onchange = () => { if(statusSel.value === 'UTI') newJInput.value = ''; };

  // "Other" reveals a free-text box (mirrors the capture form).
  const reasonSel = card.querySelector('[data-f="utiReason"]');
  const otherBox  = card.querySelector('[data-f="utiOther"]');
  const otherLbl  = card.querySelector('[data-f="utiOtherLabel"]');
  reasonSel.onchange = () => {
    const isOther = reasonSel.value === 'Other';
    otherBox.classList.toggle('hide', !isOther);
    otherLbl.classList.toggle('hide', !isOther);
  };

  card.querySelector('[data-act="save"]').onclick = async () => {
    const g = f => card.querySelector(`[data-f="${f}"]`).value.trim();
    const statusVal = g('status');
    if(gasEdit && !gasEdit.reportValidity()) return;
    // "Other" stores as "Other: <text>", matching the capture form's convention.
    const reasonPick = g('utiReason');
    const utiReason = reasonPick === 'Other' ? ('Other: ' + g('utiOther')) : reasonPick;
    const payload = {
      action:'updateStop', id:s.id, date:state.date,
      arrivalTime: g('arr'),
      workOrderId:g('wo'), unit:g('unit'), address:g('addr'),
      ...(gasEdit && gasEdit.value !== (s.gasProximity || '') ? {gasProximity:gasEdit.value} : {}),
      // A UTI can't carry a New J# — enforce it even if the field wasn't cleared.
      status:statusVal, newJNumber: statusVal==='UTI' ? '' : g('newJ'), oldJNumber:g('oldJ'),
      meterRead: g('read')===''? null : Number(g('read')),
      meterReadReceived: g('readRecv')===''? null : Number(g('readRecv')),
      utiReason, notes:g('notes')
    };
    try{
      await post(payload);
      // Reflect the edit locally: rebuild the stamp's clock so the summary updates.
      if(payload.arrivalTime) s.timestamp = state.date + ' ' + payload.arrivalTime + ':00';
      Object.assign(s, payload);
      card.querySelector('.sc-sum').innerHTML = summaryHTML(s, pos);
      editBlock.classList.add('hide'); toggleBtn.textContent = 'Edit';
      toast('Saved ✓');
    } catch(err){ toast(err.message || 'Could not save'); }
  };

  // Remove = move the row to the StopsArchive tab (never a hard delete). Lives
  // inside the expanded edit panel on purpose — two taps from the summary, so a
  // stray tap can't remove a stop. archiveStop is idempotent, so a "busy, retry"
  // error just means tap again.
  card.querySelector('[data-act="remove"]').onclick = async () => {
    const label = `WO ${s.workOrderId || '—'} · ${clockOf(s.timestamp) || '--:--'} · ${s.status || ''}`;
    if(!confirm(`Remove this stop from the log?\n\n${label}\n\nIt moves to the StopsArchive tab (not deleted) and can be restored from the Removed stops list below.`)) return;
    const reason = prompt('Reason for removal (optional — leave blank to skip):', '');
    if(reason === null) return;                       // Cancel on the prompt aborts too
    setStatus('wait','Removing…');
    try{
      const d = await post({ action:'archiveStop', id:s.id,
                             installerId:state.installerId, date:state.date,
                             removedBy:'', reason:reason.trim() });
      toast(d.regenerated ? 'Removed ✓ — closed day re-generated' : 'Removed & archived ✓');
      await loadDay();                                // authoritative re-render
    } catch(err){ setStatus('off','Error'); toast(err.message || 'Could not remove'); }
  };
  return card;
}

// ── removed stops (the StopsArchive rows for this installer+day) ────────────
function renderRemoved(){
  const sec = $('removedSection'), box = $('removedList');
  const rem = state.removed || [];
  sec.classList.toggle('hide', !rem.length);
  box.innerHTML = '';
  rem.forEach(s => box.appendChild(removedCard(s)));
}

function removedCard(s){
  const card = document.createElement('div');
  card.className = 'stopcard removedcard';
  const meta = [];
  if(s.removedAt) meta.push('removed ' + esc(String(s.removedAt)));
  if(s.removedBy) meta.push('by ' + esc(String(s.removedBy)));
  if((s.reason||'').trim()) meta.push('“' + esc(String(s.reason).trim()) + '”');
  card.innerHTML = `
    <div class="sc-head">
      <div class="sc-sum">${summaryHTML(s)}
        ${meta.length ? `<span class="sc-meta">${meta.join(' · ')}</span>` : ''}
      </div>
      <button class="mini" data-act="restore">Restore</button>
    </div>`;
  card.querySelector('[data-act="restore"]').onclick = async () => {
    if(!confirm(`Restore WO ${s.workOrderId || '—'} back into the day's log?`)) return;
    setStatus('wait','Restoring…');
    try{
      const d = await post({ action:'restoreStop', id:s.id,
                             installerId:state.installerId, date:state.date });
      toast(d.regenerated ? 'Restored ✓ — closed day re-generated' : 'Restored ✓');
      await loadDay();
    } catch(err){ setStatus('off','Error'); toast(err.message || 'Could not restore'); }
  };
  return card;
}

// ── bookend times + daily log ──────────────────────────────────────────────
async function saveTimes(){
  await post({ action:'saveDay', date:state.date, installer:state.installer,
               departure:$('departure').value, returned:$('returned').value });
}
$('saveTimes').onclick = async () => {
  try{ await saveTimes(); toast('Times saved ✓'); } catch(err){ toast(err.message); }
};
// Re-draw the 1st WO's launch leg as the Departure time is typed.
$('departure').addEventListener('input', () => { if(updateLaunch) updateLaunch(); });

// Build the daily-log summary from the loaded day for the offline render path —
// uses the on-screen bookends + travel deductions + the cached team/boat meta.
function localSummary(){
  return buildLocalSummary({
    installer:state.installer, installerId:state.installerId, date:state.date,
    stops:state.stops, downtime:state.downtime,
    day:{ departure:$('departure').value, returned:$('returned').value,
          beforeNote:state.dayNotes.beforeNote, afterNote:state.dayNotes.afterNote },
    boatMeta:state.boatMeta, includeDelays:$('includeDelays').checked,
    pendingTravel: collectGapAllocations(gapData)
  });
}

// Save the on-screen bookends + travel deductions (so the PDF / close reflect them)
// without writing the Tracker row. Shared by Generate and Close.
async function persistEdits(){
  await saveTimes();   // persist the bookends first so the log always has them
  await saveDayNotes();
  await post({ action:'saveTravel', installer:state.installer, installerId:state.installerId,
               date:state.date, allocations: collectGapAllocations(gapData) });
}

// Generate = PDF only, rendered on the device. previewDailyLog returns the summary
// (no Tracker / Timing rows) which we draw; falls back to a local summary if the
// save/preview can't reach the Sheet. Use "Close day" to finalize.
$('genLog').onclick = async () => {
  if(!state.installer){ toast('Load a day first'); return; }
  setStatus('wait','Generating PDF…');
  try{
    let summary = null;
    try{
      await persistEdits();
      const d = await post({ action:'previewDailyLog', installer:state.installer, installerId:state.installerId,
                             date:state.date, departure:$('departure').value, returned:$('returned').value,
                             includeDelays:$('includeDelays').checked });
      summary = d.summary || null;
      setStatus('ok','Synced');
    } catch { summary = localSummary(); setStatus('off','Offline — local draft'); }
    if(!summary) summary = localSummary();
    await downloadDailyLog(summary);
    toast('Daily log ready ✓ · day not closed');
  } catch(err){ setStatus('off','Error'); toast(err.message || 'Could not generate'); }
};

// Close day = finalize only. endOfDay upserts the Tracker + Timing rows (idempotent
// on date+installer, so re-closing just updates). No PDF download here.
$('closeDay').onclick = async () => {
  if(!state.installer){ toast('Load a day first'); return; }
  setStatus('wait','Closing…');
  try{
    await persistEdits();
    await post({ action:'endOfDay', installer:state.installer, installerId:state.installerId,
                 date:state.date, departure:$('departure').value, returned:$('returned').value,
                 includeDelays:$('includeDelays').checked });
    setStatus('ok','Synced');
    renderClosed(true);
    toast('Day closed ✓');
  } catch(err){ setStatus('off','Error'); toast(err.message || 'Could not close'); }
};

// top-bar navigation
$('navSel').onchange = e => {
  const v = e.target.value;
  if(v==='log')            window.location.href = 'index.html';
  else if(v==='map')       window.location.href = 'map.html';
  else if(v==='analytics') window.location.href = 'map.html#analytics';
  else if(v==='teams')     window.location.href = 'teams.html';
  else if(v==='reports')   window.location.href = 'reports.html';
  else if(v==='planner')   window.location.href = 'planner.html';
  else if(v==='audits')    window.location.href = 'audits.html';
  else if(v==='help')      window.location.href = 'help.html';
};
window.addEventListener('pageshow', () => { $('navSel').value = 'edit'; });

// default the date to today (local) and load the crew picker
(function(){ const n=new Date(); const p=x=>('0'+x).slice(-2);
  $('day').value = `${n.getFullYear()}-${p(n.getMonth()+1)}-${p(n.getDate())}`; })();
loadRoster();
