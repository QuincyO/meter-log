// ── Capture page (index.html) ───────────────────────────────────────────────
// Wires the offline-first capture form: status toggle, location/address,
// logging a stop, downtime, lookup, the end-of-day travel review, Today's
// orders, and the local worklist. Durable state lives in IndexedDB (queue /
// dayCache / worklist); see the imported modules.
import { cfg, store } from '../store.js';
import { workMode, setWorkMode } from '../work-mode.js';
import { $, enc, esc, attr, toast, withActivity } from '../dom.js';
import { stamp, localDate, clockOf, hhmmMin, ordinal, parseLocalMs } from '../time.js';
import { idb } from '../idb.js';
import { apiGet, apiPost } from '../api.js';
import { enqueue, flush, paint, migrateLegacyQueue, setQueueHooks, retryParked, parkedItems, retryParkedOne, discardParkedOne } from '../queue.js';
import { pruneDayCache, cacheRecentDays, loadRecentDays } from '../daycache.js';
// The newer daycache helper (settleTravelCache) is reached through a namespace
// import + `typeof` check, never a named one: this file can run against an older
// daycache.js indefinitely, and a missing named export is a link error that takes
// Log stop and ⟳ Force update down with it (AGENTS.md §"cross-file contract").
import * as daycacheMod from '../daycache.js';
import { resolveAddress, cacheAddress, backfillAddresses } from '../geocode.js';
import { computeGapsLocal } from '../compute/gaps.js';
import { PRINTABLE, countDay, tallyText, tallyBlock } from '../compute/tally.js';
import { buildLocalSummary } from '../compute/summary.js';
// New card helpers are optional when the cached dom.js predates gas capture.
import * as stopUI from '../dom.js';
import { downloadDailyLog } from '../dailylog.js';
import { initWorklist, openWorklist, openTuning, markWorklistDone, resetWorklistOrder, planAdvance, syncWorklist, planActive, exitPlan, paintOptimizeGate, todayAppointmentCount } from '../worklist.js';
import {
  initDriveRecorder, finishAndUpload, isRecording, armedToday,
  startRecording, stopRecording, subscribe as subscribeDrive,
} from '../drive-recorder.js';
import { geocodeOne } from '../route.js';
// Namespace imports, both: `addressesAgree` and `coordsFromText` are newer than
// the modules they live in, and a phone can hold an older cached copy of either.
// A missing NAMED import is a link error that kills this whole page; a missing
// property is just the old behaviour.
import * as addressText from '../worklist-address-fill.js';
import * as routeLib from '../route.js';
import { installedPacks, activePackId, setActivePack, fetchManifest, downloadPack, deletePack } from '../roadpack.js';
import { UTI_REASONS, utiReasonOptionsHTML } from '../utiReasons.js';
// utiNoteText is newer than the two names above, so it is reached through a
// namespace import + `typeof` check (same skew rule as daycacheMod): against an
// older utiReasons.js the UTI copy falls back to the WO#-only one.
import * as utiLib from '../utiReasons.js';
// createHoldDetector — the hold-only recognizer behind the Finish day / Generate
// daily log hold — is newer than this file may run against: a phone can hold an
// older cached press-hold.js, and a missing NAMED export is a link error that
// unbinds every handler below it. Namespace import + typeof check instead, the
// same skew rule as daycacheMod and utiLib above.
import * as pressHoldLib from '../press-hold.js';
import { jConflicts, normalizeJ, J_LABEL } from '../jdup.js';
import { normalizeJScan } from '../jnumber.js';
import { DAY_START_DEFAULT, DAY_END_DEFAULT } from '../config.js';

// ── duplicate / J# conflict notice ──────────────────────────────────────────
// The queue calls this hook once the server acks a write, so a duplicate /
// conflict surfaces even for a stop that synced long after it was logged.
// The spine's check is the wider of the two: the phone only holds ~a week of its
// OWN stops, so a J# the crew logged from another device only turns up here.
// Nothing is ever discarded — every branch below describes a stop that IS saved.
setQueueHooks({ onResult: (body, item) => {
  if (body.parked) {
    showNotice('flag',
      `An upload couldn't be accepted and was set aside so the rest could sync${body.error ? ` (${body.error})` : ''}. Tap the sync pill to see it.`,
      []);
    return;
  }
  const jHits = body.jConflicts || [];
  const wo = item.workOrderId || '?';
  if (jHits.length) {
    // The chooser already asked about this exact entry and the installer chose
    // "Log anyway" — repeating it as a banner is nagging, not information. A hit
    // the phone's own week couldn't see (another device) still lands here.
    if (jAlreadyWarned(item)) return;
    const first = jHits[0];
    showNotice('dup',
      `Duplicate ${J_LABEL[first.field] || 'J#'} — ${first.value} is already on WO# ${first.stop.workOrderId || '?'}. `
      + `Both stops are saved; fix whichever is wrong from Today's orders.`,
      jHits.map(h => h.stop));
    return;
  }
  if (body.flagged) {
    showNotice('flag',
      `J# conflict — WO# ${wo} was previously logged with a different J#. New entry saved.`,
      body.history || []);
  }
}});

let noticeTimer;
function showNotice(type, msg, history) {
  const el = $('notice');
  el.className = 'notice show ' + type;
  $('noticeMsg').textContent = msg;
  $('noticeRows').innerHTML = history.map(r =>
    `<div class="notice-row">WO# ${esc(r.workOrderId)||'?'} · J# ${esc(r.newJNumber)||'—'} · ${esc(r.status)} · ${esc(r.installer)} · ${esc(r.timestamp)}</div>`
  ).join('');
  clearTimeout(noticeTimer);
  // A duplicate is something the installer has to ACT on, so it stays until it's
  // dismissed. Everything else is FYI and clears itself.
  noticeTimer = type === 'dup' ? undefined : setTimeout(() => el.classList.remove('show'), 15000);
}
$('noticeDismiss').onclick = () => { clearTimeout(noticeTimer); $('notice').classList.remove('show'); };

// ── the status pill's activity log (js/activity-log.js) ─────────────────────
// Loaded with a dynamic import() on purpose — NEVER make this a static import.
// It is not in sw.js SHELL (editing sw.js re-downloads the whole shell on every
// phone), so on a phone whose cache hasn't caught up it may fail to load; a static
// import would then take this whole module down with it — Log stop, End of day
// and ⟳ Force update included. This way a failure costs the log and nothing else.
const activityLog = import('../activity-log.js')
  .then(m => { m.initActivityLog({ setQueueHooks }); return m; })
  .catch(e => { console.error('Activity log unavailable', e); return null; });

// Tapping the sync pill nudges a flush (a manual "sync now") and opens the activity
// log: what's waiting to send, what's running, what recently happened — and a way
// into "Stuck uploads" when something is parked. With no log (it didn't load, or
// the cached index.html predates #activitySheet) it does what it always did.
const _statusPill = $('status');
if (_statusPill) _statusPill.onclick = async () => {
  flush();
  const log = await activityLog;
  if (log && await log.openActivitySheet({ openSheet, closeSheets, openStuckSheet })) return;
  const stuck = await parkedItems();
  if (stuck.length) openStuckSheet();
};
const activityClose = $('activityClose');
if (activityClose) activityClose.onclick = () => closeSheets();

// ── stuck uploads: review / retry / discard the parked (poison) queue items ──
function stuckLabel(it){
  switch(it.action){
    case 'addStop':      return `Stop · WO# ${it.workOrderId||'—'}${it.newJNumber?` · J# ${it.newJNumber}`:''} · ${it.status||'—'}`;
    case 'addDowntime':  return `Downtime · ${catLabel(it.category)} ${it.minutes||0}m${it.workOrderId?` · WO# ${it.workOrderId}`:''}`;
    case 'saveDriveTrack': return `Drive leg · ${it.date||''}${it.distanceM?` · ${(it.distanceM/1000).toFixed(1)} km`:''} · ${it.pointCount||0} pts`;
    case 'endOfDay':     return 'End-of-day close';
    case 'saveTravel':   return 'Travel review';
    case 'saveDay':      return 'Day start / end times';
    case 'saveDayNotes': return 'Day note';
    default:             return it.action || 'Upload';
  }
}
async function renderStuck(){
  const list = $('stuckList'); if(!list) return;
  const items = await parkedItems();
  if(!items.length){ list.innerHTML = '<p class="muted">Nothing stuck — all clear ✓</p>'; return; }
  list.innerHTML = items.map(it => `
    <div class="stuck-row">
      <div class="stuck-info">
        <div class="stuck-title">${esc(stuckLabel(it))}</div>
        <div class="stuck-sub">${it._tries||0} attempts${it._error?` · ${esc(String(it._error))}`:''}</div>
      </div>
      <div class="stuck-actions">
        <button class="ghost stuck-retry" data-seq="${it._seq}">Retry</button>
        <button class="ghost stuck-discard" data-seq="${it._seq}">Discard</button>
      </div>
    </div>`).join('');
}
function openStuckSheet(){ renderStuck(); openSheet('stuckSheet'); }
$('stuckList').onclick = async (e) => {
  const retry = e.target.closest('.stuck-retry');
  const discard = e.target.closest('.stuck-discard');
  if(retry){ await retryParkedOne(Number(retry.dataset.seq)); toast('Retrying…'); await renderStuck(); return; }
  if(discard){
    if(!confirm('Discard this upload? It will not be sent to the office and can’t be recovered.')) return;
    await discardParkedOne(Number(discard.dataset.seq)); await renderStuck(); return;
  }
};
$('stuckRetryAll').onclick = async () => { await retryParked(); toast('Retrying stuck uploads…'); closeSheets(); };
$('stuckClose').onclick = () => closeSheets();

// ── work mode (boat | land) ─────────────────────────────────────────────
// workMode()/setWorkMode() live in js/work-mode.js — read that header first, it
// owns the storage key and the reason land is the default. The switch is in the
// Settings sheet rather than the top bar (too easy to hit by accident there);
// the accent is already applied by an inline <head> snippet pre-paint, so this
// only has to keep it in sync after a change.
// Mode-dependent chrome: the land daily log always prints the delay columns, so
// the "include delays" choice only exists in boat mode. Land has no dock, so its
// end-of-day bookends are a plain Start / End time rather than Departure / Returned.
function applyModeUI(){
  const land = workMode()==='land';
  $('eodIncludeDelaysWrap').classList.toggle('hide', land);
  if(land) $('eodIncludeDelays').checked = true;
  $('lblDeparture').innerHTML = land ? 'Start time' : 'Departure time <span style="font-weight:500">(left dock)</span>';
  $('lblReturned').textContent = land ? 'End time' : 'Returned to land';
}
function paintModeSeg(){
  const boat = workMode()==='boat';
  $('modeBoat').classList.toggle('on', boat);
  $('modeLand').classList.toggle('on', !boat);
  $('modeBoat').setAttribute('aria-pressed', String(boat));
  $('modeLand').setAttribute('aria-pressed', String(!boat));
}
function setMode(m){
  setWorkMode(m);
  document.documentElement.dataset.mode = workMode();
  paintModeSeg();
  applyModeUI();
  // A prefetched end-of-day summary was built against the other mode's template
  // — drop it so the next Generate/Close rebuilds. eodStateKey() fingerprints
  // the mode too; this is the belt to that pair of braces.
  eodServerSummary = null;
  // Not repainted here: an end-of-day gap list already on screen. computeGapsLocal
  // prepends a zero-length lead gap in land only, so a list built under the other
  // mode has one row too many or too few — closing and reopening End of day
  // rebuilds it. Deliberately not automatic: re-running loadDay mid-review would
  // discard deductions the installer has already typed.
  toast(workMode()==='boat' ? 'Boat mode' : 'Land mode');
}
$('modeBoat').onclick = () => setMode('boat');
$('modeLand').onclick = () => setMode('land');
// Paint from the stored value — never setMode(workMode()) as the pre-2026-08
// code did. That wrote the key on every load, which is how the old default
// ended up baked into every phone in the field as a literal value.
applyModeUI();
paintModeSeg();

// ── status toggle ────────────────────────────────────────────────────────
let status = 'INSTALLED';
// Build the whole question here so a phone running the previous index.html
// still has a working control. A cached older script cannot show a fake input.
const gasQuestion = document.createElement('fieldset');
gasQuestion.className = 'gas-question';
gasQuestion.innerHTML = `
  <legend>Is the meter near gas or propane?</legend>
  <div class="gas-options">
    <label><input type="radio" name="gasProximity" value="Y" required>Yes</label>
    <label><input type="radio" name="gasProximity" value="N">No</label>
    <label class="hide"><input type="radio" name="gasProximity" value="UNVERIFIED" disabled>Unable to verify</label>
  </div>
  <div class="gas-error hide" role="alert">Choose an answer before logging this stop.</div>`;
const gasUnverified = gasQuestion.querySelector('[value="UNVERIFIED"]');
const gasError = gasQuestion.querySelector('.gas-error');
const notesLabel = document.querySelector('label[for="stopNotes"]') || $('stopNotes');
notesLabel.before(gasQuestion);
function clearGasError(){
  gasQuestion.removeAttribute('aria-invalid');
  gasError.classList.add('hide');
}
function resetGas(){
  for(const radio of gasQuestion.querySelectorAll('input')) radio.checked = false;
  clearGasError();
}
gasQuestion.onchange = clearGasError;
resetGas();
$('wo').addEventListener('input', resetGas);
$('btnInstall').onclick = () => setStatus('INSTALLED');
$('btnUti').onclick     = () => setStatus('UTI');
$('btnOther').onclick   = () => setStatus('OTHER');
function setStatus(s){
  if(s!==status) resetGas();
  status = s;
  gasQuestion.classList.toggle('hide', s==='OTHER');
  gasQuestion.disabled = s==='OTHER';
  gasUnverified.disabled = s!=='UTI';
  gasUnverified.parentElement.classList.toggle('hide', s!=='UTI');
  $('btnInstall').setAttribute('aria-pressed', String(s==='INSTALLED'));
  $('btnUti').setAttribute('aria-pressed', String(s==='UTI'));
  $('btnOther').setAttribute('aria-pressed', String(s==='OTHER'));
  $('btnInstall').className = s==='INSTALLED' ? 'on-install' : '';
  $('btnUti').className     = s==='UTI'       ? 'on-uti'     : '';
  // Retain seg-wide for phones that still have the old two-column CSS.
  $('btnOther').className   = 'seg-wide' + (s==='OTHER' ? ' on-other' : '');
  $('installFields').classList.toggle('hide', s!=='INSTALLED');
  $('utiFields').classList.toggle('hide', s!=='UTI');
  $('otherFields').classList.toggle('hide', s!=='OTHER');
  $('requestedMeter').classList.toggle('hide', !(s==='INSTALLED'||s==='UTI'));
  setNoRead(false); setSolar(false); setRequested(false); setNoGps(false);
}
$('utiReason').innerHTML = utiReasonOptionsHTML('');
$('utiReason').onchange = e => {
  const other = e.target.value === 'Other';
  $('utiOther').classList.toggle('hide', !other);
  $('utiOtherLabel').classList.toggle('hide', !other);
};

// ── meter unreadable → save the old J# instead of a read ───────────────────
// Primary case: the display has missing segments, so the consumption can't be
// read, but the J# nameplate is fine. We skip the read, capture the old J#
// (scan or type), and tag why. It still counts as an install.
let noRead = false;
$('noReadToggle').onclick = () => setNoRead(!noRead);
function setNoRead(on){
  noRead = on;
  $('noReadToggle').classList.toggle('toggle-on', on);
  $('noReadToggle').setAttribute('aria-pressed',String(on));
  $('noReadToggle').textContent = on ? 'Unreadable ✓ · use old J#' : 'Unreadable';
  $('solarToggle').classList.toggle('hide', on);
  $('readWrap').classList.toggle('hide', on);
  $('noReadFields').classList.toggle('hide', !on);
  if(on) $('read').value='';
}
$('nrReason').onchange = e => {
  const other = e.target.value === 'Other';
  $('nrOther').classList.toggle('hide', !other);
  $('nrOtherLabel').classList.toggle('hide', !other);
};

// ── requested-meter toggle (flags the WO; dispatch wait is pre-filled at EOD) ──
let requested = false;
$('requestedMeter').onclick = () => setRequested(!requested);
function setRequested(on){
  requested = on;
  $('requestedMeter').classList.toggle('toggle-on', on);
  $('requestedMeter').setAttribute('aria-pressed',String(on));
  $('requestedMeter').textContent = on ? 'Requested ✓' : 'Requested?';
}

// ── solar meter → two reads (delivered + received) ─────────────────────────
let solar = false;
$('solarToggle').onclick = () => setSolar(!solar);
function setSolar(on){
  solar = on;
  $('solarToggle').classList.toggle('toggle-on', on);
  $('solarToggle').setAttribute('aria-pressed',String(on));
  $('solarToggle').textContent = on ? 'Solar meter ✓' : 'Solar meter';
  $('readLabel').textContent = on ? 'Delivered read' : 'Meter read';
  $('receivedWrap').classList.toggle('hide', !on);
  if(!on) $('readRecv').value='';
}

// ── location + auto address ───────────────────────────────────────────────
let coords = { lat:null, lng:null };

// ── no-GPS override ────────────────────────────────────────────────────────
// GPS is required on a normal log so a row never lands without coordinates. When
// there's no signal / GPS is denied, the installer can flip this to log the stop
// anyway with blank coords (the address stays whatever they typed). Deliberate
// opt-in so an accidental missing fix is still caught. Reset after every log.
let noGps = false;
$('noGpsToggle').onclick = () => setNoGps(!noGps);
function setNoGps(on){
  noGps = on;
  $('noGpsToggle').classList.toggle('toggle-on', on);
  $('noGpsToggle').setAttribute('aria-pressed',String(on));
  $('noGpsToggle').textContent = on ? '✓ Logging without GPS' : 'Log without GPS';
  if(coords.lat==null) $('locText').textContent = on ? 'GPS skipped' : 'GPS not captured';
}

// Stream GPS fixes and stop as soon as the position is confidently tight —
// when a fix reports `accuracy <= targetAccuracy` metres (the API gives accuracy
// as a 68%-confidence radius) — rather than after a fixed count. Returns one
// 1/accuracy²-weighted average { lat, lng, accuracy }. The first fix a phone
// hands back is usually a coarse/cached one with a big accuracy radius; it only
// refines as the chip settles. watchPosition streams those refining fixes
// (back-to-back getCurrentPosition calls just re-return the cached one), and the
// 1/accuracy² weighting lets the tight late fixes dominate. In good signal this
// finishes in a couple of fixes; in poor signal the chip may never reach the
// target, so `maxMs` is a hard cap that resolves with the best average so far.
// `maxSamples` is just a memory ceiling for a very long fix. onProgress(count,
// currentAccuracy) reports the latest individual fix's accuracy. Resolves with
// whatever arrived before the cap (≥1 sample); rejects only if no GPS or no
// sample at all.
function sampleLocation({ targetAccuracy = 5, maxMs = 15000, maxSamples = 30, onProgress } = {}){
  return new Promise((resolve, reject) => {
    if(!navigator.geolocation){ reject(new Error('no-gps')); return; }
    const pts = [];
    let done = false;
    const finish = () => {
      if(done) return; done = true;
      clearTimeout(timer); navigator.geolocation.clearWatch(id);
      if(!pts.length){ reject(new Error('no-fix')); return; }
      let sw = 0, slat = 0, slng = 0, sacc = 0;
      for(const c of pts){
        const w = 1 / Math.pow(Math.max(c.accuracy || 0, 1), 2);
        sw += w; slat += c.latitude * w; slng += c.longitude * w; sacc += (c.accuracy || 0) * w;
      }
      resolve({ lat:+(slat/sw).toFixed(6), lng:+(slng/sw).toFixed(6), accuracy: Math.round(sacc/sw) });
    };
    const id = navigator.geolocation.watchPosition(
      p => {
        pts.push(p.coords);
        const acc = p.coords.accuracy;
        if(onProgress) onProgress(pts.length, acc);
        // Early exit once a fix is tight enough — but require ≥2 fixes so a
        // single coarse/cached first fix can't end it on its own. maxSamples is
        // just a safety ceiling; the real fallback is the maxMs timer.
        if((acc != null && acc <= targetAccuracy && pts.length >= 2) || pts.length >= maxSamples) finish();
      },
      err => { if(!pts.length){ done = true; clearTimeout(timer); navigator.geolocation.clearWatch(id); reject(err); } },
      { enableHighAccuracy:true, maximumAge:0, timeout:maxMs });
    const timer = setTimeout(finish, maxMs);
  });
}

// force = true when the Refresh button is tapped: re-read GPS and overwrite the
// address even if one is already there. Auto calls (on load / after a stop)
// pass nothing, so they only fill the address when it's still empty.
async function getLocation(force){
  if(!navigator.geolocation){ $('locText').textContent = 'Location: no GPS on this device'; return; }
  const btn = $('refreshLoc'); if(btn) btn.disabled = true;
  $('locText').textContent = 'Location: sampling…';
  try {
    const c = await sampleLocation({ onProgress: (n, acc) => {
      $('locText').textContent = acc != null
        ? `Location: sampling… ±${Math.round(acc)} m`
        : 'Location: sampling…';
    }});
    coords = { lat:c.lat, lng:c.lng };
    setNoGps(false);
    $('noGpsToggle').classList.add('hide');
    $('locText').classList.add('gps-ready');
    $('locText').textContent = `Location: ${coords.lat}, ${coords.lng} (±${c.accuracy} m)`;
    // Force (Refresh tap) overwrites the field; the auto call fills only when
    // empty — and, plan-filled, compares the GPS address against the plan.
    await fetchAddress(coords.lat, coords.lng, !!force);
  } catch {
    $('locText').textContent = coords.lat==null ? 'GPS unavailable' : 'Refresh failed · keeping previous GPS fix';
  } finally {
    if(btn) btn.disabled = false;
  }
}
// ── plan-mode form fill + planned-vs-GPS address conflict ──────────────────
// worklist.js drives plan mode and hands us the order to load via fillCapture.
// planAddr remembers the planned address so fetchAddress can compare it against
// the GPS-resolved one and surface a chooser when they materially disagree.
let planAddr = null;          // address the plan filled (null = not plan-filled)
let lastPlanFill = null;      // the worklist item currently loaded by plan mode
let addrConflictPending = false;

const normAddr = a => String(a == null ? '' : a).toLowerCase().replace(/[^a-z0-9]+/g, '');

function hideAddrConflict(){ addrConflictPending = false; $('addrConflict').classList.add('hide'); }
function showAddrConflict(planned, gps){
  addrConflictPending = true;
  $('acPlanned').textContent = `Keep planned: ${planned}`;
  $('acGps').textContent     = `Use GPS: ${gps}`;
  $('acPlanned').onclick = () => { $('addr').value = planned; hideAddrConflict(); };
  $('acGps').onclick     = () => { $('addr').value = gps;     hideAddrConflict(); };
  $('addrConflict').classList.remove('hide');
}
// Hand-editing the field is itself a decision — drop the chooser.
$('addr').addEventListener('input', hideAddrConflict);

// ── duplicate J# chooser (pre-submit, offline) ──────────────────────────────
// The same meter serial logged twice is a mistype or a double-log, and the
// cheapest moment to fix it is before the stop is sent. The rule lives in
// js/jdup.js (shared with the spine's hand copy); this half is the screen.
//
// NOTHING here can discard a stop. The chooser blocks the tap, names the order
// the number is already on, and offers "Log anyway" — the installer decides.
//
// The index is PRELOADED rather than awaited inside the tap handler on purpose:
// $('logStop').onclick must stay synchronous or the clipboard copy loses its
// user gesture (see the note at the copy). loadRecentDays(7) is exactly the
// agreed scope — this installer's own stops, last 7 days — and reads only
// IndexedDB, so the check still fires with no signal.
let recentJStops = [];
async function refreshJIndex(){
  try { recentJStops = (await loadRecentDays(7)).flatMap(d => d.stops || []); }
  catch { /* keep the last good index — a stale check beats no check */ }
}

// Signature of the entry the installer said "Log anyway" to. Keyed on the three
// fields the question was about, so changing any of them asks again.
let jAckedSigs = [];
const jSignature = b => [b.workOrderId, b.newJNumber, b.oldJNumber].map(normalizeJ).join('|');
const jAlreadyWarned = b => jAckedSigs.indexOf(jSignature(b)) !== -1;
function ackJConflict(sig){ jAckedSigs = jAckedSigs.concat([sig]).slice(-8); }

function hideJConflict(){ $('jConflict').classList.add('hide'); }
function showJConflict(hits, sig){
  const first = hits[0];
  $('jcTitle').textContent =
    `${J_LABEL[first.field] || 'J#'} ${first.value} is already on another order`;
  $('jcRows').innerHTML = hits.map(h => {
    const s = h.stop;
    const bits = [
      `WO# ${esc(s.workOrderId) || '—'}`,
      `${J_LABEL[h.field]} ${esc(s[h.field]) || '—'}`,
      esc(s.status) || '—',
      esc(s.address) || '',
      esc(s.timestamp) || ''
    ].filter(Boolean);
    return `<div class="jc-row">${bits.join(' · ')}</div>`;
  }).join('');
  $('jcAnyway').onclick = () => { ackJConflict(sig); hideJConflict(); $('logStop').click(); };
  $('jcFix').onclick    = () => hideJConflict();
  $('jConflict').classList.remove('hide');
}
// Re-typing a J# is a new question — drop both the chooser and the ack — and,
// in the same handler, normalize the scan. The scanner is a keyboard wedge that
// types into the focused field, so a second scan appends to the first;
// normalizeJScan (js/jnumber.js) keeps a `J` or `HA` meter number after the
// newest prefix, so a wrong barcode wipes the field, a re-scan replaces (never
// appends), and casing/trailing-CR are absorbed — no button, no popup, just
// scan again.
// Prefill (fillCapture) sets .value directly and fires no input event, so
// planned-order fills are untouched.
for(const id of ['newJ','installOldJ','oldJ','otherOldJ']){
  const el = $(id);
  el.addEventListener('input', () => {
    hideJConflict(); jAckedSigs = [];
    el.value = normalizeJScan(el.value);
    const n = el.value.length;
    try { el.setSelectionRange(n, n); } catch(e){}   // caret at end for the next char/scan
  });
  el.addEventListener('focus', () => { try { el.select(); } catch(e){} }); // tap to overwrite
  // Swallow the scanner's trailing Enter so focus stays for back-to-back scans
  // (there is no <form> here to submit).
  el.addEventListener('keydown', e => { if(e.key === 'Enter') e.preventDefault(); });
}

function fillCapture(item){
  const changedOrder = item && (item.id!==lastPlanFill?.id || $('wo').value!==String(item.workOrderId||''));
  if(changedOrder || (!item && lastPlanFill)) resetGas();
  if(!item){
    // Plan turned off / list emptied: clear only the fields the plan filled
    // that the installer hasn't since changed.
    if(lastPlanFill){
      const filled = {
        wo: lastPlanFill.workOrderId || '', unit: lastPlanFill.unit || '',
        addr: lastPlanFill.address || '', newJ: lastPlanFill.newJNumber || '',
        installOldJ: lastPlanFill.oldJNumber || '', oldJ: lastPlanFill.oldJNumber || '',
        stopNotes: lastPlanFill.notes || ''
      };
      Object.keys(filled).forEach(id => {
        if($(id).value.trim() === String(filled[id]).trim()) $(id).value = '';
      });
    }
    lastPlanFill = null; planAddr = null; hideAddrConflict(); hideJConflict(); jAckedSigs = [];
    return;
  }
  $('wo').value          = item.workOrderId || '';
  $('unit').value        = item.unit || '';
  $('addr').value        = item.address || '';
  $('newJ').value        = item.newJNumber || '';
  $('installOldJ').value = item.oldJNumber || '';
  $('oldJ').value        = item.oldJNumber || '';
  $('stopNotes').value   = item.notes || '';
  planAddr = item.address || '';
  lastPlanFill = item;
  hideAddrConflict();
  // A new order's J#s are a new question — the plan fills them programmatically,
  // which fires no `input` event, so drop the chooser and the ack here too.
  hideJConflict(); jAckedSigs = [];
}
// The plan-mode banner's landing estimate now comes from the shared real-data
// model inside worklist.js (renderPlanEstimate → drivePace), the same one the
// Drive-screen on-pace line uses, so the two never disagree.
//
// ── Wrapped, and the wrapper is load-bearing ────────────────────────────────
// The worklist screen is a SIBLING of the capture form, not a dependency of it:
// Log stop, the downtime form, Today, the daily-log PDF and the entire
// end-of-day close-out are all wired BELOW this line. A module stops evaluating
// at its first uncaught exception, so a throw in here left ~40 later handlers
// simply never bound — a phone that looks completely alive with every button on
// it dead, and nothing on screen saying so.
//
// That is not hypothetical. On 2026-08-14 js/worklist-tuning.js bound the new
// #tuneNavByAddress unconditionally; sw.js is stale-while-revalidate **per
// file**, so a phone whose service worker still held the previous index.html ran
// the new module against markup with no such element, `$()` returned null, and
// the TypeError landed here. The crew reported it as "the End of day button does
// not work" — Log stop was dead too, which is the more expensive half.
//
// So: a broken worklist screen must cost the worklist screen and nothing else.
// The capture form and the close-out are the safety-critical path (this is field
// data capture — the record has to survive), and they are wired below. Degrade,
// never destroy — the same rule the duplicate-J warning follows.
try {
  initWorklist({ fillCapture });
} catch (err) {
  // Loud in the console for whoever debugs it, visible to the installer, and
  // survivable for the day: everything below this line still binds.
  console.error('[capture] worklist init failed — capture + end of day stay usable', err);
  showNotice('flag', 'Worklist screen unavailable — Settings ▸ ⟳ Force update from GitHub. '
    + 'Logging stops and End of day still work.', []);
}

// ── app-wide drive recorder ──────────────────────────────────────────────────
// The GPS leg recorder runs whenever this PWA is open (see js/drive-recorder.js),
// not just on the Drive screen. Arming is opt-in per day via the Drive screen's
// Start button; the top-bar 🛰 chip reflects state and offers a quick pause/resume
// once armed. Initial arming stays in Drive mode so a capture-only phone can't
// accidentally start and double-record.
function paintDriveChip(){
  const chip = $('driveChip');
  if(!chip) return;
  const on = isRecording();
  chip.textContent = on ? '🛰 Recording' : 'Location off';
  chip.classList.toggle('off', !on);
  chip.classList.toggle('armed', armedToday());
}
$('driveChip').onclick = async () => {
  if(isRecording()){ await stopRecording(); }
  else if(armedToday()){ startRecording(); }
  else { toast('Start tracking from Drive mode (worklist ▸ Drive)'); }
};
subscribeDrive(paintDriveChip);
initDriveRecorder().then(paintDriveChip);

// Reverse geocode via resolveAddress (geocode.js): a cached coord resolves
// instantly and OFFLINE; a new coord with signal hits the spine and is cached for
// next time; offline + uncached → leave it for manual entry. In auto mode it
// fills the address only when it's still empty (never clobbers what you typed) —
// except a plan-filled address, which is still compared against the GPS one so a
// wrong house surfaces the chooser. With force it always replaces the field.
async function fetchAddress(lat, lng, force){
  const cur = $('addr').value.trim();
  const planFilled = planAddr && cur && normAddr(cur) === normAddr(planAddr);
  if(!force && cur && !planFilled) return;
  // No force for a plan compare — a cached coord→address IS the GPS answer here.
  const addr = await resolveAddress(lat, lng, { force });
  const cur2 = $('addr').value.trim();
  // A plan address that is still raw coordinates (an order with no address,
  // not yet looked up) is not an address to defend: let GPS fill the field.
  if(addr && planFilled && typeof routeLib.coordsFromText === 'function'
    && routeLib.coordsFromText(cur2) && normAddr(cur2) === normAddr(planAddr)){
    $('addr').value = addr;
    $('locText').textContent = `Location: ${lat}, ${lng} · address filled — edit to override`;
    return;
  }
  if(addr && planFilled && cur2 && normAddr(cur2) === normAddr(planAddr)){
    const a = normAddr(addr), p = normAddr(cur2);
    // Same number and street is agreement, whatever the town: the offline map
    // names the municipality and Google names the community, and asking about
    // that on every stop (2026-11-19) teaches the crew to stop reading the box.
    const agree = typeof addressText.addressesAgree === 'function'
      && addressText.addressesAgree(addr, cur2);
    if(a && p && a !== p && !agree && a.indexOf(p) === -1 && p.indexOf(a) === -1){
      showAddrConflict(cur2, addr);
      $('locText').textContent = `Location: ${lat}, ${lng} · GPS address differs from plan`;
      return;   // real conflict — let the installer choose which address is right
    }
    // agreement (or one containing the other): fall through so a forced Refresh
    // replaces the placeholder plan text with the real GPS address.
  }
  if(addr && (force || !cur2)){
    $('addr').value = addr;
    $('locText').textContent = `Location: ${lat}, ${lng} · address filled — edit to override`;
  } else if(force){
    $('locText').textContent = navigator.onLine
      ? `Location: ${lat}, ${lng} · no address found — enter manually`
      : `Location: ${lat}, ${lng} · offline — enter address manually`;
  }
}

// GPS + address are captured manually only — the installer taps ↻ Refresh once
// they've actually arrived at the stop. No auto-fetch on load or after a log, so
// a fix from the previous order can't ride onto the next one.
$('refreshLoc').onclick = () => getLocation(true);

// ── log a stop ────────────────────────────────────────────────────────────
// How long after the WO# copy a UTI's note is copied (see the copy below). Long
// enough for the keyboard to record the WO# as its own clipboard entry, short
// enough to land before the installer has switched apps — a page that has lost
// focus is refused the write. If the WO# is missing from the keyboard's history
// on a real phone, this is the number to raise.
const UTI_NOTE_COPY_GAP_MS = 600;
$('logStop').onclick = () => {
  const c = cfg();
  if(!c.name){ openSheet('settingsSheet'); toast('Add your name first'); return; }
  // WO# is required for the two outcomes that finish a work order; the "we were
  // here" outcomes (Visited / Unaccounted) can be logged without one.
  if((status==='INSTALLED' || status==='UTI') && !$('wo').value.trim()){ toast('Work order # is required'); return; }
  // Safety rails (both modes): an install always has the new meter's J#, and a
  // UTI always has a picked reason (the dropdown starts blank on purpose).
  if(status==='INSTALLED' && !$('newJ').value.trim()){ toast('New J# is required'); return; }
  if(status==='UTI' && !$('utiReason').value){ toast('Pick a UTI reason'); return; }
  if(status==='INSTALLED' && noRead && !$('installOldJ').value.trim()){ toast('Scan or type the old J#'); return; }
  // GPS is required on every log — capture the fix at the stop (↻ Refresh) so no
  // row lands without coordinates. The "No GPS" override lets the installer log
  // without a fix when there's no signal (blank coords stored).
  if(!noGps && (coords.lat==null || coords.lng==null)){ toast('Tap Refresh GPS or choose Log without GPS'); return; }
  if(addrConflictPending){ toast('Choose which address is right first'); return; }
  const gas = gasQuestion.querySelector('input:checked:enabled');
  if(status!=='OTHER' && !gas){
    gasQuestion.setAttribute('aria-invalid','true');
    gasError.classList.remove('hide');
    gasQuestion.querySelector('input').focus({preventScroll:true});
    gasQuestion.scrollIntoView({block:'center'});
    return;
  }

  const num = v => v.trim()==='' ? null : Number(v.trim());
  // OTHER is one button: an Old J# means we saw a meter (VISITED); blank means we
  // couldn't find/confirm one (UNACCOUNTED). Other statuses pass through as-is.
  const otherJ = $('otherOldJ').value.trim();
  const outStatus = status==='OTHER' ? (otherJ ? 'VISITED' : 'UNACCOUNTED') : status;
  const base = {
    token:c.token, action:'addStop', installer:c.name, installerId:c.hNumber,
    timestamp:stamp(), workType:workMode(),
    workOrderId:$('wo').value.trim(), unit:$('unit').value.trim(),
    address:$('addr').value.trim(), lat:coords.lat, lng:coords.lng, status:outStatus,
    notes:$('stopNotes').value.trim(),
    ...(gas ? {gasProximity:gas.value} : {}),
    requestedMeter: (status==='INSTALLED'||status==='UTI') && requested
  };
  if(status==='INSTALLED' && noRead){
    const r = $('nrReason').value;
    Object.assign(base, {
      meterRead:null, meterReadReceived:null, newJNumber:$('newJ').value.trim(),
      oldJNumber:$('installOldJ').value.trim(),
      noReadReason: r==='Other' ? ('Other: '+$('nrOther').value.trim()) : r,
      utiReason:null });
  } else if(status==='INSTALLED'){
    Object.assign(base, {
      meterRead: num($('read').value),
      meterReadReceived: solar ? num($('readRecv').value) : null,
      newJNumber: $('newJ').value.trim(), oldJNumber:$('installOldJ').value.trim()||null, noReadReason:null, utiReason:null });
  } else if(status==='UTI'){
    const reason = $('utiReason').value;
    Object.assign(base, {
      meterRead:null, meterReadReceived:null, newJNumber:null, oldJNumber:$('oldJ').value.trim(), noReadReason:null,
      utiReason: reason==='Other' ? ('Other: '+$('utiOther').value.trim()) : reason });
  } else { // OTHER — VISITED (has an old J#) or UNACCOUNTED (blank); coords + note
    Object.assign(base, {
      meterRead:null, meterReadReceived:null, newJNumber:null,
      oldJNumber: otherJ || null, noReadReason:null, utiReason:null });
  }
  // Duplicate J# — check before sending, against this installer's own last 7
  // days held in IndexedDB (so it works with no signal). A hit blocks the tap and
  // names the order the number is already on; the entry stays in the form until
  // the installer chooses. "Log anyway" re-enters here with the signature acked.
  const jSig = jSignature(base);
  if(!jAlreadyWarned(base)){
    const hits = jConflicts(base, recentJStops)
      .sort((a, b2) => String(b2.stop.timestamp||'').localeCompare(String(a.stop.timestamp||'')));
    if(hits.length){ showJConflict(hits, jSig); return; }
  }
  hideJConflict();

  enqueue(base);
  // Fold the stop we just logged into the index — applyOptimisticCache has
  // written it to today's dayCache, so the very next tap can see it.
  refreshJIndex();
  // In plan mode the WO# came from the planned worklist — copy it to the
  // clipboard so it can be pasted straight into the meter-install app (no
  // re-typing → no typos). Fired synchronously inside the tap handler so the
  // Clipboard API keeps its user-gesture; failures (denied/offline context)
  // are swallowed so a log never blocks on the copy.
  //
  // A UTI copies TWICE, plan mode or not: the WO# first, then the note the
  // installer sends their supervisor (utiNoteText). The note ends up on the
  // clipboard and the WO# sits one entry back in the keyboard's clipboard
  // history, ready for the meter-install app. The order and the gap both matter:
  // the WO# write is the synchronous one (it is the copy that must survive if
  // the second is refused, which leaves exactly the old behaviour), and two
  // writes a few milliseconds apart can reach the keyboard as a single change,
  // so the WO# would never enter the history.
  let woCopied = false;
  const canCopy = !!(base.workOrderId && navigator.clipboard?.writeText);
  const utiNote = (canCopy && outStatus==='UTI' && typeof utiLib.utiNoteText === 'function')
    ? utiLib.utiNoteText(base) : '';
  if(utiNote){
    woCopied = true;
    navigator.clipboard.writeText(base.workOrderId)
      .catch(() => {})
      .then(() => new Promise(done => setTimeout(done, UTI_NOTE_COPY_GAP_MS)))
      .then(() => navigator.clipboard.writeText(utiNote))
      .then(() => toast('UTI note copied 📋 · WO# copied just before it'))
      .catch(() => {});
  } else if(canCopy && planActive()){
    woCopied = true;
    navigator.clipboard.writeText(base.workOrderId).catch(() => {});
  }
  // Remember this coord→address (even a hand-typed one) so the same spot resolves
  // offline next time and feeds the backfill cache.
  if(base.lat!=null && base.lng!=null && base.address) cacheAddress(base.lat, base.lng, base.address);
  // Dispatch downtime isn't written live — "Requested meter?" only sets the
  // requestedMeter flag on the stop. The spine matches the request to this install
  // at end of day and pre-fills the wait as an editable DISPATCH travel deduction
  // (?action=idle), so logging stays a cheap append.
  if(base.workOrderId) lastLoggedWO = base.workOrderId;   // downtime auto-link fallback
  // Complete the matching planned order, then let plan mode load the next one
  // (planAdvance no-ops when plan mode is off). Chained so the done-mark lands
  // before the next order is picked.
  // Mark the planned order done, advance plan mode, then silently push the whole
  // list so the sheet copy tracks this log (online-only; offline it no-ops).
  markWorklistDone(base.workOrderId).then(() => { planAdvance(); syncWorklist(); refreshTallyCache(); });
  toast(
    (status==='INSTALLED'  ? (noRead ? 'Install logged · no read ✓' : 'Install logged ✓') :
     status==='UTI'        ? 'UTI logged ✓' :
     outStatus==='VISITED' ? 'Visited logged ✓' :
                             'Unaccounted logged ✓')
    + (woCopied ? ' · WO# copied 📋' : ''));
  ['read','readRecv','newJ','installOldJ','wo','unit','addr','oldJ','utiOther','nrOther','otherOldJ','stopNotes'].forEach(id => $(id).value='');
  // Clearing the fields programmatically fires no `input` event, so drop the
  // "log anyway" ack by hand — it must never carry to the next order.
  jAckedSigs = [];
  resetGas();
  $('utiReason').value=''; $('utiOther').classList.add('hide'); $('utiOtherLabel').classList.add('hide');
  setNoRead(false); setSolar(false); setRequested(false); setNoGps(false);
  // Manual GPS: don't auto-fetch for the next order. Clear the last fix so it
  // can't be silently attached to the next stop — the installer taps ↻ Refresh
  // once they're at the next location.
  coords = { lat:null, lng:null };
  $('noGpsToggle').classList.remove('hide');
  $('locText').classList.remove('gps-ready');
  $('locText').textContent = 'GPS not captured';
};

// ── mark spot done (GPS only) ───────────────────────────────────────────
// One tap: capture coordinates and log a "meter's already installed here by
// someone else" marker. No work order / read / J#. Status DONE keeps it out of
// the install + UTI counts (it isn't your work), and it feeds the map's
// "already done?" check. Goes through the same offline queue, so no signal is
// fine.
$('markDone').onclick = async () => {
  const c = cfg();
  if(!c.name){ openSheet('settingsSheet'); toast('Add your name first'); return; }
  if(!navigator.geolocation){ toast('No GPS on this device'); return; }
  toast('Getting location…');
  try {
    const loc = await sampleLocation();
    enqueue({ token:c.token, action:'addStop', installer:c.name,
              timestamp:stamp(), lat:loc.lat, lng:loc.lng, status:'DONE',
              workType:workMode() });
    toast('Marked — already installed ✓');
  } catch {
    toast("Couldn't get GPS — try again");
  }
};

// ── downtime ────────────────────────────────────────────────────────────
// Auto-link: prefill the WO# with the order being worked (the capture form's
// current WO — plan-filled or typed), else the day's most recently logged one.
// Still editable/clearable, and the EOD gap review remains the second pass.
let lastLoggedWO = '';
$('openDowntime').onclick = async () => {
  let wo = $('wo').value.trim() || lastLoggedWO;
  if(!wo){
    const c = cfg();
    if(c.name){
      const cached = await idb.get('dayCache', `${c.name}|${localDate()}`);
      const logged = ((cached && cached.stops) || [])
        .filter(s => String(s.workOrderId||'').trim())
        .sort((a,b) => (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));
      if(logged.length) wo = String(logged[logged.length-1].workOrderId).trim();
    }
  }
  $('dtWo').value = wo;
  openSheet('downtimeSheet');
};
$('dtCat').onchange = e => {
  const other = e.target.value==='OTHER';
  $('dtNote').classList.toggle('hide', !other);
  $('dtNoteLabel').classList.toggle('hide', !other);
};
$('saveDowntime').onclick = () => {
  const c = cfg();
  if(!$('dtMin').value.trim()){ toast('Minutes required'); return; }
  if($('dtCat').value==='OTHER' && !$('dtNote').value.trim()){ toast('Describe what happened'); return; }
  enqueue({ token:c.token, action:'addDowntime', installer:c.name,
            timestamp:stamp(), category:$('dtCat').value, workType:workMode(),
            minutes:Number($('dtMin').value.trim()), workOrderId:$('dtWo').value.trim(),
            note:$('dtNote').value.trim() });
  toast('Downtime logged ✓');
  $('dtMin').value=''; $('dtWo').value=''; $('dtNote').value='';
  closeSheets();
};

// Location label for tables/summaries: the address, with the unit folded in
// front when both exist (e.g. "14-1 Long Rd"). Per the rule, a unit only shows
// when it's paired with an address.
function locLabel(s){
  const unit = String(s.unit==null?'':s.unit).trim();
  const addr = String(s.address==null?'':s.address).trim();
  if(!addr) return '';
  return unit ? (unit + ' ' + addr) : addr;
}

// ── editable stop card (shared by Look up + End of day) ────────────────────
const statusTagClass = st =>
  st==='UTI' ? 'tag-uti' : st==='VISITED' ? 'tag-visit' : st==='UNACCOUNTED' ? 'tag-unacc' : 'tag-ok';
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
function makeStopCard(s, onSaved, opts){
  const pos = opts && opts.pos;
  // The Note + Downtime block that sits straight on the card, so neither needs the
  // full Edit form or a trip to another sheet: 'open' (Today's orders — one card,
  // both showing), 'fold' (End of day — every order is listed, so both sit behind a
  // fold), absent (Look up — the plain card).
  const quick = opts && opts.quick;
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
    ${quick ? '<div class="sc-quick" style="margin-top:8px"></div>'
            : (opts && opts.travel ? '<div class="sc-travel" style="margin-top:6px"></div>' : '')}
    <div class="sc-edit hide">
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
      ${quick ? '' : `<label>Notes</label><textarea data-f="notes">${esc(s.notes)}</textarea>`}
      <button class="primary sc-save" data-act="save">Save changes</button>
      ${opts && opts.resettable ? '<button class="ghost sc-reset" data-act="reset">↺ Reset order…</button>' : ''}
      ${opts && opts.removable ? '<button class="danger sc-remove" data-act="remove">Remove from log…</button>' : ''}
    </div>`;

  // With the quick block the note lives there and ONLY there: the Edit form drops
  // its own Notes box and Save reads this one, so a stale copy in a form opened
  // earlier can never be written back over a note typed since.
  let quickNote = null;
  if(quick) quickNote = renderQuick(card.querySelector('.sc-quick'), s, pos, quick);
  else if(opts && opts.travel) renderStopTravel(card.querySelector('.sc-travel'), s, pos);

  const editBlock = card.querySelector('.sc-edit');
  const toggleBtn = card.querySelector('[data-act="toggle"]');
  toggleBtn.onclick = () => {
    // `opts.travel` marks the End-of-day render (only it shows the travel slot):
    // opening a card there means the installer is working in the review, which
    // freezes it against a late re-render. Look up / Today don't re-render.
    if(opts && opts.travel) touchEod();
    editBlock.classList.toggle('hide');
    toggleBtn.textContent = editBlock.classList.contains('hide') ? 'Edit' : 'Close';
  };

  // A UTI never installs a new meter, so switching to UTI drops the New J#.
  const statusSel = card.querySelector('[data-f="status"]');
  const gasEdit = stopUI.bindGasEditor?.(statusSel, s);
  const newJInput = card.querySelector('[data-f="newJ"]');
  statusSel.onchange = () => { if(statusSel.value === 'UTI') newJInput.value = ''; };

  // "Other" reveals a free-text box (mirrors the main capture form).
  const reasonSel = card.querySelector('[data-f="utiReason"]');
  const otherBox  = card.querySelector('[data-f="utiOther"]');
  const otherLbl  = card.querySelector('[data-f="utiOtherLabel"]');
  reasonSel.onchange = () => {
    const isOther = reasonSel.value === 'Other';
    otherBox.classList.toggle('hide', !isOther);
    otherLbl.classList.toggle('hide', !isOther);
  };

  card.querySelector('[data-act="save"]').onclick = () => {
    const c = cfg();
    if(!c.url || !c.token){ toast('Add your URL first'); return; }
    // A still-pending stop (logged offline, not yet acked) is editable: the
    // queue is FIFO so its addStop reaches the server before this updateStop,
    // and both carry the same client id, so the edit applies to the right row.
    const g = f => card.querySelector(`[data-f="${f}"]`).value.trim();
    const statusVal = g('status');
    if(gasEdit && !gasEdit.reportValidity()) return;
    // "Other" stores as "Other: <text>", matching the main capture form.
    const reasonPick = g('utiReason');
    const utiReason = reasonPick === 'Other' ? ('Other: ' + g('utiOther')) : reasonPick;
    const payload = {
      token:c.token, action:'updateStop', id:s.id,
      workOrderId:g('wo'), unit:g('unit'), address:g('addr'),
      ...(gasEdit && gasEdit.value !== (s.gasProximity || '') ? {gasProximity:gasEdit.value} : {}),
      // A UTI can't carry a New J# — enforce it even if the field wasn't cleared.
      status:statusVal, newJNumber: statusVal==='UTI' ? '' : g('newJ'), oldJNumber:g('oldJ'),
      meterRead: g('read')===''? null : Number(g('read')),
      meterReadReceived: g('readRecv')===''? null : Number(g('readRecv')),
      utiReason, notes: quickNote ? quickNote.value.trim() : g('notes')
    };
    // Optimistic DOM update — matches what the server will persist
    Object.assign(s, payload);
    card.querySelector('.sc-sum').innerHTML = summaryHTML(s, pos);
    editBlock.classList.add('hide'); toggleBtn.textContent = 'Edit';
    // Route through the offline queue so edits survive with no signal
    enqueue(payload);
    if(opts?.travel && 'gasProximity' in payload){
      eodGasEdits[s.id] = payload.gasProximity;
      schedulePersistEod();
    }
    toast(navigator.onLine ? 'Saving…' : 'Saved — will sync when online');
    if(typeof onSaved === 'function') onSaved();
  };

  // Remove = move the row to the Sheet's StopsArchive tab (never a hard delete;
  // the back office can restore it from edit.html). Offline-safe: the archive
  // rides the queue like any write, and applyOptimisticCache drops the stop from
  // dayCache + tombstones its id so a server pull can't resurrect it meanwhile.
  // A never-synced stop works too — its queued addStop flushes first (FIFO),
  // then the archive moves it.
  const removeBtn = card.querySelector('[data-act="remove"]');
  if(removeBtn) removeBtn.onclick = async () => {
    const c = cfg();
    if(!c.url || !c.token){ toast('Add your URL first'); return; }
    const label = `WO ${s.workOrderId || '—'} (${clockOf(s.timestamp) || '--:--'}) · ${s.status || ''}`;
    if(!confirm(`Remove this stop from the log?\n\n${label}\n\nIt moves to the archive (not deleted) — the office can restore it.`)) return;
    const reason = prompt('Reason for removal (optional — leave blank to skip):', '');
    if(reason === null) return;                     // Cancel on the prompt aborts too
    // Awaited so the dayCache drop + tombstone are in place before onRemoved re-renders.
    await enqueue({ token:c.token, action:'archiveStop', id:s.id,
                    installerId:c.hNumber, removedBy:c.name, reason:reason.trim() });
    toast(navigator.onLine ? 'Removing…' : 'Removed — will sync when online');
    if(opts && typeof opts.onRemoved === 'function') opts.onRemoved();
  };

  // Reset = start this work order over: pull the logged meter back out of the log
  // (same archive path as Remove) AND flip the matching worklist order back to a
  // fresh pending state (keeping the WO#/address/old J#), so it's on the list to
  // redo. Reachable only from the Today's-orders sheet (opts.resettable).
  const resetBtn = card.querySelector('[data-act="reset"]');
  if(resetBtn) resetBtn.onclick = async () => {
    const c = cfg();
    if(!c.url || !c.token){ toast('Add your URL first'); return; }
    const label = `WO ${s.workOrderId || '—'} (${clockOf(s.timestamp) || '--:--'})`;
    if(!confirm(`Start this order over?\n\n${label}\n\nThe logged meter is removed (archived — the office can restore it) and the order goes back on your list to redo.`)) return;
    // Awaited so the dayCache drop + tombstone are in place before onRemoved re-renders.
    await enqueue({ token:c.token, action:'archiveStop', id:s.id,
                    installerId:c.hNumber, removedBy:c.name, reason:'reset order' });
    await resetWorklistOrder(s.workOrderId);   // keeps the typed details; re-adds to today
    syncWorklist();
    toast(navigator.onLine ? 'Order reset — back on your list' : 'Reset — will sync when online');
    if(opts && typeof opts.onRemoved === 'function') opts.onRemoved();
  };
  return card;
}

// The folded note on an End-of-day card: a one-line button that shows the note, or
// "Add a note", and opens the box. Returns the repaint, for typing to call.
function foldNote(box, ta){
  const toggle = document.createElement('button'); toggle.className = 'mini'; toggle.type = 'button';
  toggle.style.cssText = 'display:block;max-width:100%;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const body = document.createElement('div'); body.className = 'hide'; body.style.marginTop = '6px';
  const paint = () => {
    const v = ta.value.trim();
    toggle.textContent = (body.classList.contains('hide') ? '▸ ' : '▾ ') + (v ? 'Note: ' + v : 'Add a note');
  };
  toggle.onclick = () => {
    touchEod(); body.classList.toggle('hide'); paint();
    if(!body.classList.contains('hide')) ta.focus();
  };
  body.appendChild(ta);
  box.appendChild(toggle); box.appendChild(body);
  paint();
  return paint;
}

// ── Note + Downtime, straight on the work-order card ───────────────────────
// One note per work order (the stop's own `notes` — anything about the order,
// including why there was downtime) and one downtime list (the same gap deductions
// the End-of-day review edits, so an entry made in either sheet shows in both).
// Returns the note textarea, which the card's Edit form reads on Save.
//
// The note saves ITSELF — a debounce while typing, and on `change`, which fires on
// blur and so runs before the click of whatever was tapped next (Finish day
// included). `s.notes` moves only at the moment the write is queued, never per
// keystroke: eodStateKey reads the saved notes, and a key that changed before the
// updateStop existed would let the summary prefetch build a PDF without the note
// and then call it current.
function renderQuick(box, s, pos, mode){
  const open = mode === 'open';
  box.innerHTML = '';

  const ta = document.createElement('textarea');
  ta.setAttribute('data-f', 'quickNote');
  ta.value = s.notes == null ? '' : String(s.notes);
  ta.placeholder = 'Anything about this order — including the reason for any downtime';
  let paintFold = null;
  if(open){
    const lbl = document.createElement('label'); lbl.textContent = 'Note';
    box.appendChild(lbl); box.appendChild(ta);
  } else {
    paintFold = foldNote(box, ta);
  }

  let timer;
  const save = () => {
    clearTimeout(timer);
    const c = cfg(); if(!c.url || !c.token) return;
    const v = ta.value.trim();
    if(v === String(s.notes == null ? '' : s.notes).trim()) return;
    s.notes = v;
    // Notes only: updateStop touches just the keys it is sent, so this can never
    // write a stale status or J# back over a fix made elsewhere.
    enqueue({ token:c.token, action:'updateStop', id:s.id, notes:v });
    if(!open){ eodNoteEdits[s.id] = v; schedulePersistEod(); }
  };
  ta.addEventListener('input', () => {
    if(open) todayTouched = true; else touchEod();
    if(paintFold) paintFold();
    clearTimeout(timer); timer = setTimeout(save, 800);
  });
  ta.addEventListener('change', save);

  const dt = document.createElement('div'); dt.className = 'sc-travel'; dt.style.marginTop = '8px';
  box.appendChild(dt);
  const drawDt = () => renderStopTravel(dt, s, pos, open);
  box._redrawDt = drawDt;   // Today's orders swaps in the spine's gaps when they land
  drawDt();
  return ta;
}

// ── look up ────────────────────────────────────────────────────────────────
$('openLookup').onclick = () => { $('lookupQ').value=''; $('lookupResults').innerHTML=''; openSheet('lookupSheet'); };
$('doLookup').onclick = async () => {
  const c = cfg();
  if(!c.url || !c.token){ openSheet('settingsSheet'); toast('Add your URL first'); return; }
  const q = $('lookupQ').value.trim();
  if(!q){ toast('Enter a WO# or J#'); return; }
  $('lookupResults').innerHTML = '<p class="muted">Searching…</p>';
  try{
    // send the query as both — the spine matches WO# OR J#, so either kind finds it
    const d = await apiGet('lookup', { wo:q, j:q });
    const box = $('lookupResults'); box.innerHTML='';
    const matches = d.matches || [];
    if(!matches.length){ box.innerHTML = '<p class="muted">No match found.</p>'; return; }
    matches.forEach(s => box.appendChild(makeStopCard(s)));
  } catch { $('lookupResults').innerHTML = "<p class=\"muted\">Couldn't search — check the connection.</p>"; }
};

// ── end of day: review, edit, then finish ──────────────────────────────────
// Re-draw the 1st WO's launch leg as the Departure time is typed.
$('eodDeparture').addEventListener('input', () => { if(updateLaunch) updateLaunch(); touchEod(); schedulePersistEod(); });
$('eodReturned').addEventListener('input', () => { touchEod(); schedulePersistEod(); });

$('endDay').onclick = async () => {
  const c = cfg();
  if(!c.name){ openSheet('settingsSheet'); toast('Add your name first'); return; }
  $('eodNotes').value=''; $('eodTally').textContent='Loading…'; $('eodList').innerHTML='';
  // The bookends open on the crew's normal shift; a time already saved for the day
  // overwrites it in renderDayData, and either can be typed over.
  $('eodDeparture').value=DAY_START_DEFAULT; $('eodReturned').value=DAY_END_DEFAULT;
  // A downtime edit from Today's orders may still be inside its debounce — get it
  // queued before the review below reloads the gap state it was made against.
  await flushTravelSave();
  $('eodIdle').innerHTML=''; eodGaps=[]; eodTouched=false;
  eodNoteEdits = {};
  eodGasEdits = {};
  eodDayNoteEdits = {};
  // Fresh review → drop any prior day's prefetched high-fidelity summary.
  eodServerSummary = null; eodSummaryJob = null;
  // Open first, THEN drain: flush() is a real barrier now, so a long queue would
  // otherwise leave the button dead for the length of the drain with nothing on
  // screen. The sheet shows "Loading…" while it runs.
  openSheet('eodSheet');
  refreshTallyCache();
  await flush();
  await loadDay('eod');
};

// Every WO→WO gap → an editable card. The installer subtracts any downtime, lunch
// or break that happened during the drive; whatever's left is the travel time. The
// allocations are stashed in `eodGaps` and saved (saveTravel) at Finish, so the
// math is idempotent and editable up to the last moment.
let eodGaps = [];

// Set the moment the installer starts working inside the review — expanding a card,
// typing minutes, editing a bookend. While it is true, a late `day`/`idle` response
// must NOT re-render: `setGapData` replaces eodGaps wholesale and `renderEod` rebuilds
// every card collapsed, so a slow spine used to throw away minutes already typed and
// (because saveTravel REPLACES the day's gap-tagged rows) could then post the emptied
// review over deductions already on the Sheet. Cleared on each End-of-day open.
let eodTouched = false;
function touchEod(){ eodTouched = true; }

// Notes saved from an End-of-day card during THIS open, id → text. eodStateKey reads
// it so a note typed after the summary prefetch forces a rebuild. It is its own map,
// not a read of eodData.stops: a late `day` response swaps those objects for the
// server's copies, which do not have the note yet.
let eodNoteEdits = {};
let eodGasEdits = {};

// ── the two no-order notes ──────────────────────────────────────────────────
// One note on "Before first order" and one on "After last order", kept on the day's
// Days row. Each saves itself through the queue, and the queue is also the record of
// what the Sheet has not confirmed: there is no second stash to drift from it.
const DAY_NOTE_KEYS = ['beforeNote', 'afterNote'];
let eodDayNotes = {};       // as the day was loaded, what the cards open with
let eodDayNoteEdits = {};   // saved from a card during THIS open
async function pendingDayNotes(){
  const out = {}, name = cfg().name, date = localDate();
  ((await idb.all('queue')) || []).forEach(q => {
    if(q.action !== 'saveDayNotes' || q.installer !== name || q.date !== date) return;
    DAY_NOTE_KEYS.forEach(k => { if(q[k] != null) out[k] = q[k]; });
  });
  return out;
}
// ── end: the two no-order notes ─────────────────────────────────────────────

// gapByToId maps a gap to its arriving stop (g.toId === stop.id), so each gap shows
// as an inline "Travel in" dropdown on its work-order card.
let gapByToId = {};
function setGapData(gaps){
  eodGaps = (gaps||[]).map(g => ({
    start:g.start, end:g.end, idleMin:g.idleMin, toWO:g.toWO||'', toId:g.toId, lead:!!g.lead,
    allocations:(g.allocations||[]).map(a => ({ category:a.category, minutes:Number(a.minutes)||0 })),
    _views:[]   // every rendered editor for this gap, so edits stay in sync
  }));
  gapByToId = {};
  eodGaps.forEach(g => { if(g.toId!=null && g.toId!=='') gapByToId[g.toId]=g; });
}

// Net travel = gap minutes − subtracted minutes.
function gapNet(g){
  const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
  const net = g.idleMin - used;
  return { used, net, over: used > g.idleMin,
           text: used > g.idleMin ? `⚠ ${used} over ${g.idleMin}` : `Travel ${net} min` };
}
// Re-sync every place a gap is shown. syncNet on minutes typing (keeps focus);
// syncDraw rebuilds rows on add/delete.
function syncNet(g){ touchEod(); (g._views||[]).forEach(v => v.onNet && v.onNet()); afterGapEdit(); }
function syncDraw(g){ touchEod(); (g._views||[]).forEach(v => { v.drawRows && v.drawRows(); v.onNet && v.onNet(); }); afterGapEdit(); }

// ── the gap state is shared by two sheets ──────────────────────────────────
// End of day and Today's orders both draw the downtime editor over `eodGaps`. They
// are never open together and each open reloads it, so one copy is enough — but
// what an edit must DO afterwards differs, and `gapHost` says which sheet drew it.
//   End of day → schedulePersistEod: stash + bookends, and prefetch the summary.
//   Today's orders → stash the deductions and queue a saveTravel. There is no
//     Finish coming for hours, so waiting for one would leave the entry on this
//     phone only; and it must NOT write the Departure/Returned bookends, which
//     persistEodReview reads from End-of-day inputs that hold whatever they last
//     held while Today is the sheet on screen.
let gapHost = 'eod';
let todayDay = { stops:[], downtime:[] };   // the rows Today's orders is showing
// Today's twin of eodTouched: once a row is open, a late `day`/`idle` response may
// refresh the table but never rebuild the card under the installer's finger.
let todayTouched = false;
let todayDtEdited = false;       // downtime changed since this open — keep these gaps
let todayCardRedraw = null;      // redraws the open card's downtime section only
let travelPending = null;        // { snap, date } — an edit still inside its debounce
let travelQueuedKey = '';        // the set last loaded or queued; skips a no-op write
let _travelStashTimer, _travelSaveTimer;
const travelKey = (snap, date) => date + JSON.stringify(snap || []);

function afterGapEdit(){
  if(gapHost !== 'today'){ schedulePersistEod(); return; }
  todayTouched = true; todayDtEdited = true;
  paintTodayDowntime();
  // Snapshot NOW. The timers below fire up to two seconds later, by which time
  // End of day may have been opened and emptied `eodGaps` for its own load — and a
  // saveTravel of an empty set REPLACES the day's deductions on the Sheet.
  travelPending = { snap: collectGapAllocations(eodGaps), date: localDate() };
  clearTimeout(_travelStashTimer); _travelStashTimer = setTimeout(stashTravel, 300);
  clearTimeout(_travelSaveTimer);  _travelSaveTimer  = setTimeout(queueTravelSave, 2000);
}
// Storage-first: the deductions only, into the same `eodTravel` stash the
// End-of-day review uses, so the entry survives a reload and shows in both sheets.
async function stashTravel(){
  clearTimeout(_travelStashTimer);
  const p = travelPending, c = cfg();
  if(!p || !c.name) return;
  const key = `${c.name}|${p.date}`;
  const cached = (await idb.get('dayCache', key))
    || { stops:[], downtime:[], day:{}, closed:false, cachedAt:stamp() };
  cached.eodTravel = p.snap;
  await idb.put('dayCache', cached, key);
}
// Through the offline queue, so it survives no signal. `date` rides along because
// the spine otherwise stamps "today" at whatever moment the queue drains — a save
// made at 16:00 and delivered after midnight would replace tomorrow's rows.
//
// It CLEARS travelPending: this is the last thing a Today edit does, and a snapshot
// left behind would be re-stashed by the next flushTravelSave — over whatever the
// End-of-day review had saved since.
function queueTravelSave(){
  clearTimeout(_travelSaveTimer);
  const p = travelPending, c = cfg();
  travelPending = null;
  if(!p || !c.name || !c.token) return;
  const k = travelKey(p.snap, p.date);
  if(k === travelQueuedKey) return;
  travelQueuedKey = k;
  return enqueue({ token:c.token, action:'saveTravel', installer:c.name, installerId:c.hNumber,
                   date:p.date, allocations:p.snap });
}
// Run a pending Today edit now rather than at the end of its debounce, and resolve
// once it is both stashed and in the queue — so a caller that reloads the day, or
// drains the queue, next is guaranteed to see it.
async function flushTravelSave(){
  if(!travelPending) return;
  const stashed = stashTravel();   // reads travelPending before queueTravelSave clears it
  const queued = queueTravelSave();
  try{ await stashed; await queued; } catch {/* the timers' own paths are equally silent */}
}

// Shared subtract-downtime editor (rows + "add"), bound to gap `g`. `onNet` lets the
// host update its own net display; registers itself in g._views.
function allocEditor(g, onNet){
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div data-f="allocs"></div>
    <button class="mini" data-act="add" style="margin-top:8px">+ Add downtime</button>`;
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
      // Through syncNet like the minutes box: a category change is a real edit, and
      // hanging it off nothing left it out of the dayCache stash and out of the
      // summary prefetch's trigger.
      row.querySelector('[data-f="cat"]').onchange = e => { a.category = e.target.value; syncNet(g); };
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
//
// `open` (Today's orders) draws the same editor with no fold: a "Downtime" heading
// carrying the running total, the rows showing. Either way the entries are the gap's
// own allocations, so both sheets are editing one list.
function renderStopTravel(box, s, pos, open){
  const g = gapByToId[s.id];
  const logged = loggedDowntimeLine(s);
  if(!g){
    if(open){
      box.innerHTML = '<label>Downtime</label>'
        + '<div class="sc-meta">No downtime slot on this order — nothing was logged before it to measure from.</div>'
        + logged;
      return;
    }
    if(pos === 1){
      const render = () => {
        const dep = $('eodDeparture').value, arr = clockOf(s.timestamp);
        const dm = hhmmMin(dep), am = hhmmMin(arr);
        box.innerHTML = (dm == null || am == null)
          ? '<div class="sc-meta">Travel in: — (set Departure time)</div>'
          : `<div class="sc-meta">Travel in: <b style="color:var(--install)">${Math.max(0, am-dm)} min</b> · from Departure</div>`;
      };
      updateLaunch = render; render();
    } else {
      box.innerHTML = '<div class="sc-meta">Travel in: —</div>';
    }
    if(logged) box.insertAdjacentHTML('beforeend', logged);
    return;
  }
  box.innerHTML = '';
  const body = document.createElement('div'); body.style.marginTop = '6px';
  let onNet;
  if(open){
    const head = document.createElement('label');
    onNet = () => {
      const n = gapNet(g);
      head.innerHTML = `Downtime <span style="font-weight:500">· ${n.used} min</span>`
        + (!g.lead && n.over ? ` <span style="font-weight:500;color:#c0392b">· ⚠ over the ${g.idleMin} min gap</span>` : '');
    };
    box.appendChild(head);
  } else {
    const toggle = document.createElement('button'); toggle.className = 'mini'; toggle.type = 'button';
    body.className = 'hide';
    const arrow = () => body.classList.contains('hide') ? '▸' : '▾';
    // The land-mode lead gap has no travel to net against — it's just a slot to
    // attribute downtime to the first WO, so it shows the running total alone.
    onNet = g.lead
      ? () => { const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
          toggle.innerHTML = `${arrow()} Downtime: <b style="color:var(--install)">${used} min</b>`; }
      : () => { const n = gapNet(g);
          toggle.innerHTML = `${arrow()} Downtime: <b style="color:var(--install)">${n.used} min</b>`
            + ` · travel in <b style="color:${n.over?'#c0392b':'var(--install)'}">${n.over ? esc(n.text) : (n.net+' min')}</b>`; };
    toggle.onclick = () => { touchEod(); body.classList.toggle('hide'); onNet(); };
    box.appendChild(toggle);
  }
  const meta = document.createElement('div'); meta.className = 'sc-meta'; meta.style.marginBottom = '4px';
  meta.textContent = g.lead ? 'First stop · downtime on this WO' : `${g.start}–${g.end} · ${g.idleMin} min gap`;
  body.appendChild(meta);
  body.appendChild(allocEditor(g, onNet));
  if(logged) body.insertAdjacentHTML('beforeend', logged);
  box.appendChild(body);
  onNet();
}

// A gap-tagged Downtime row is one the review wrote (note `gap HH:MM–HH:MM`); every
// other row came from the main form's "Add downtime". Local on purpose — importing
// gapNoteTimes here would be a new named import on the capture path.
const isGapRow = d => /gap\s+\d{1,2}:\d{2}.+?\d{1,2}:\d{2}/.test(String((d && d.note) == null ? '' : d.note));

// Downtime already logged against this WO# from the main form. Those rows are not
// part of the gap list and cannot be edited here, so they are shown read-only under
// it — otherwise the card looks empty and the same delay gets entered twice.
function loggedDowntimeLine(s){
  const rows = (gapHost === 'today' ? todayDay.downtime : eodData.downtime) || [];
  const txt = dtForWO(s.workOrderId, rows.filter(d => !isGapRow(d)));
  return txt ? `<div class="sc-meta" style="margin-top:6px">Also logged with Add downtime: ${esc(txt)}</div>` : '';
}

// The day's downtime as the sheet on screen should count it: the manual rows as
// cached, plus the gap deductions as they stand in the editor right now (which may
// be ahead of both the cache and the Sheet).
function liveDowntime(rows){
  return (rows || []).filter(d => !isGapRow(d)).concat(collectGapAllocations(eodGaps));
}

// ── downtime on no order: before the first, after the last ──────────────────
// The first order's own slot (the land-mode lead gap) used to be the only place to
// enter the morning's delay, which printed it on that order's row of the daily log.
// These two slots are gaps like any other (same list, same stash, same saveTravel)
// but they arrive at no stop: `toId` and `toWO` are blank, so the row is saved with
// no WO# and the land PDF gives each card its own line under the totals
// (dailylog.js untiedLines, which reads the same two keys).
//
// The key is a FIXED clock, zero-length like the lead gap: `gap 00:00–00:00` and
// `gap 23:59–23:59`. Not the first or last log's time: one more log, an edited
// arrival or a removed stop would re-key the slot, and the next save (a whole-day
// replace) would drop what was in it. The audit reads the two keys as before the
// first meter and after the last (compute/audit.js).
//
// Kept in THIS file on purpose, and told apart by key rather than by a flag. The
// spine's `idle` adds the same two gaps (Code.gs), but a phone can run this file
// beside an older gaps.js, or against a spine that has not deployed, and a slot
// missing from `eodGaps` is not just a missing card: the next save deletes its rows.
const EDGE_BEFORE = '00:00', EDGE_AFTER = '23:59';
function edgeOf(g){
  if(!g || g.start !== g.end) return '';
  return g.start === EDGE_BEFORE ? 'before' : g.start === EDGE_AFTER ? 'after' : '';
}
function withEdgeGaps(gaps, rows, stash, land){
  const list = (gaps || []).slice();
  if(!land) return list;
  const noteTimes = d => /gap\s+(\d{1,2}:\d{2}).+?(\d{1,2}:\d{2})/.exec(String((d && d.note) == null ? '' : d.note));
  // The precedence every other gap has: a stash the Sheet has not confirmed wins,
  // emptied or not (see localGapsFor); otherwise the saved rows.
  const saved = t => Array.isArray(stash)
    ? stash.filter(a => a.fromTime === t && a.toTime === t)
    : (rows || []).filter(d => { const m = noteTimes(d); return m && m[1] === t && m[2] === t; });
  const make = t => ({ start:t, end:t, idleMin:0, toWO:'', toId:'',
    allocations: saved(t).map(a => ({ category:a.category, minutes:Number(a.minutes)||0 })) });
  if(!list.some(g => edgeOf(g) === 'before')) list.unshift(make(EDGE_BEFORE));
  if(!list.some(g => edgeOf(g) === 'after')) list.push(make(EDGE_AFTER));
  return list;
}

// The End-of-day card for one of those two slots. Folded like an order's Downtime
// section, and with no travel to net against, so it shows its total alone.
function makeEdgeCard(g, title){
  const card = document.createElement('div');
  card.className = 'stopcard edge-card';
  card.innerHTML = `<div class="sc-head"><div class="sc-sum"><strong>${title}</strong>`
    + ' <span class="sc-meta">Downtime without a work order</span></div></div>';
  const key = edgeOf(g) === 'before' ? 'beforeNote' : 'afterNote';
  const ta = document.createElement('textarea');
  ta.value = eodDayNotes[key] || '';
  ta.placeholder = 'Anything about this time — including the reason for any downtime';
  const noteBox = document.createElement('div'); noteBox.style.marginTop = '6px';
  const paintNote = foldNote(noteBox, ta);
  let timer, saved = ta.value.trim();
  const save = () => {
    clearTimeout(timer);
    const c = cfg(), v = ta.value.trim();
    if(!c.url || !c.token || v === saved) return;
    saved = v;
    // The one note that changed, for the day it was typed on (a queued write can
    // drain after midnight).
    enqueue({ token:c.token, action:'saveDayNotes', installer:c.name, installerId:c.hNumber,
              date:localDate(), [key]:v });
    eodDayNoteEdits[key] = v; schedulePersistEod();
  };
  ta.addEventListener('input', () => { touchEod(); paintNote(); clearTimeout(timer); timer = setTimeout(save, 800); });
  ta.addEventListener('change', save);
  card.appendChild(noteBox);

  const toggle = document.createElement('button'); toggle.className = 'mini'; toggle.type = 'button';
  toggle.style.marginTop = '6px';
  const body = document.createElement('div'); body.className = 'hide'; body.style.marginTop = '6px';
  const onNet = () => {
    const used = (g.allocations||[]).reduce((s,a)=>s+(Number(a.minutes)||0),0);
    toggle.innerHTML = `${body.classList.contains('hide') ? '▸' : '▾'} Downtime: <b style="color:var(--install)">${used} min</b>`;
  };
  toggle.onclick = () => { touchEod(); body.classList.toggle('hide'); onNet(); };
  body.appendChild(allocEditor(g, onNet));
  card.appendChild(toggle); card.appendChild(body);
  onNet();
  return card;
}
// ── end: downtime on no order ───────────────────────────────────────────────

// Local gaps for a cached day. `eodTravel` is "edits the Sheet has not confirmed"
// and wins while it exists — but computeGapsLocal only lets a NON-EMPTY stash win,
// so a stash emptied by deleting the last entry would hand the saved rows straight
// back. Dropping the gap-tagged rows first is what makes an empty stash mean empty.
function localGapsFor(stops, downtime, stash){
  const emptied = Array.isArray(stash) && !stash.length;
  const land = workMode()==='land';
  return withEdgeGaps(computeGapsLocal(stops || [],
    emptied ? (downtime || []).filter(d => !isGapRow(d)) : (downtime || []),
    stash, land), downtime, stash, land);
}

// The spine's `idle` gaps carry the allocations the SHEET holds. While a stash
// exists the phone is ahead of the Sheet, so the stash supplies the allocations and
// the spine supplies only the gaps' shape (its merged-boat windows). Replacing the
// gaps wholesale is how downtime entered offline — or from Today's orders minutes
// earlier — used to vanish the moment the review opened with signal, and was then
// deleted for real by the saveTravel that followed. One thing is kept from the
// spine: its pre-filled DISPATCH suggestion (an allocation with no row id), unless
// the stash already has a DISPATCH entry on that gap.
function overlayStash(gaps, stash){
  if(!Array.isArray(stash)) return gaps;
  const isDispatch = a => String((a && a.category) || '').toUpperCase() === 'DISPATCH';
  return (gaps || []).map(g => {
    const mine = stash.filter(a => a.fromTime === g.start && a.toTime === g.end)
                      .map(a => ({ category:a.category, minutes:Number(a.minutes)||0 }));
    const suggested = mine.some(isDispatch) ? [] : (g.allocations || []).filter(a => !a.id && isDispatch(a));
    return Object.assign({}, g, { allocations: mine.concat(suggested) });
  });
}

// Flattens the per-gap allocation state into the saveTravel payload (positive only).
function collectGapAllocations(gaps){
  const out = [];
  (gaps||[]).forEach(g => (g.allocations||[]).forEach(a => {
    if((parseInt(a.minutes,10)||0) > 0)
      out.push({ fromTime:g.start, toTime:g.end, workOrderId:g.toWO||'', category:a.category, minutes:parseInt(a.minutes,10) });
  }));
  return out;
}

// Storage-first end-of-day review: stash the current travel deductions and the
// Departure/Returned bookends into dayCache so an offline review survives a
// reload and re-renders via computeGapsLocal. Cleared once saveTravel syncs
// (reconcileCache). Debounced so live typing doesn't thrash IndexedDB.
async function persistEodReview(){
  const c = cfg(); if(!c.name) return;
  const key = `${c.name}|${localDate()}`;
  const cached = (await idb.get('dayCache', key))
    || { stops:[], downtime:[], day:{}, closed:false, cachedAt:stamp() };
  cached.eodTravel = collectGapAllocations(eodGaps);
  cached.day = Object.assign({}, cached.day,
    { departure:$('eodDeparture').value, returned:$('eodReturned').value }, eodDayNoteEdits);
  await idb.put('dayCache', cached, key);
}
let _eodPersistTimer, _eodPrefetchTimer;
function schedulePersistEod(){
  // Two debounces on purpose: the local IndexedDB stash is cheap and
  // safety-critical (an offline review must survive a reload), so it fires
  // quickly; the server prefetch costs a saveTravel write (which takes the
  // spine's global lock) + a previewDailyLog round-trip, so it waits for a
  // longer lull — with the whole crew editing deductions at quitting time,
  // per-keystroke lock traffic is what melts the spine. Finish still awaits
  // the in-flight build (or falls back to the local summary), so the longer
  // debounce never loses an edit.
  clearTimeout(_eodPersistTimer);
  _eodPersistTimer = setTimeout(() => { persistEodReview(); }, 700);
  clearTimeout(_eodPrefetchTimer);
  _eodPrefetchTimer = setTimeout(() => { prefetchEodSummary(); }, 2000);
}

// ── high-fidelity summary prefetch (so the close PDF is instant) ────────────
// The online daily-log PDF is drawn from the spine's summary (merged-boat travel,
// which the local builder can't reproduce). Building it needs a saveTravel +
// previewDailyLog round-trip, so we run it in the background while the installer
// reviews — by the time they tap Finish it's usually ready. eodServerSummary holds
// the last good result; eodSummaryJob is the in-flight build (for the submit race).
let eodServerSummary = null;   // { key, summary }
let eodSummaryJob = null;      // { key, promise }

// Stable fingerprint of everything the summary depends on — lets us know whether a
// prefetched summary still matches the installer's current edits. The work mode is
// part of it: it picks the PDF template, and Settings can change it between the
// prefetch and the submit, which would otherwise reuse the other mode's summary.
// The day's own rows are in it too. They used to be left out, so a summary prefetched
// before a downtime row was added still "matched" at Finish and was reused verbatim —
// the PDF printed a day that no longer existed, with nothing forcing a rebuild.
function eodStateKey(){
  const rows = (eodData.downtime||[]).map(d =>
    `${d.id||''}:${d.category||''}:${d.minutes||0}:${d.workOrderId||''}`).join(',');
  return JSON.stringify(collectGapAllocations(eodGaps))
       + '|' + ($('eodDeparture').value||'') + '|' + ($('eodReturned').value||'')
       + '|' + ($('eodNotes').value||'') + '|' + (!!$('eodIncludeDelays').checked)
       + '|' + workMode()
       + '|' + (eodData.stops||[]).length + '|' + rows
       // …and the notes saved from the cards this open. The summary's stops come off
       // the Sheet as they stood at prefetch time, so without this a note typed
       // afterwards still "matched" and the PDF printed without it.
       + '|' + JSON.stringify(eodNoteEdits) + '|' + JSON.stringify(eodGasEdits);
}

// A saveTravel POSTed directly (not queued) never reaches reconcileCache, so tell
// the day cache what the Sheet now holds here — see settleTravel in compute/gaps.js.
// Best-effort: an older daycache.js simply has no such helper.
async function settlePosted(allocations){
  try{
    if(typeof daycacheMod.settleTravelCache === 'function')
      await daycacheMod.settleTravelCache(allocations, localDate());
  } catch {/* the next server pull corrects the cache anyway */}
}

// Best-effort background build of the spine summary for the current edit state.
// Returns the in-flight Promise (or undefined when offline). Dedupes against an
// already-cached or already-running build for the same key. A failure is swallowed
// — the submit path just falls back to the local cache summary.
function prefetchEodSummary(){
  const c = cfg();
  if(!navigator.onLine || !c.name || !c.url || !c.token) return;
  const key = eodStateKey();
  if(eodServerSummary && eodServerSummary.key === key) return;       // already have it
  if(eodSummaryJob && eodSummaryJob.key === key) return eodSummaryJob.promise;  // already building
  const job = { key, promise: (async () => {
    try{
      await withActivity('Preparing daily log…', async () => {
      await flush();
      const allocations = collectGapAllocations(eodGaps);
      const rt = await apiPost({ action:'saveTravel', installer:c.name, installerId:c.hNumber, allocations });
      if(rt && rt.ok) await settlePosted(allocations);
      // Pass the typed bookends: saveDay hasn't run yet, so without them the spine
      // would read a still-empty Days row and the PDF would print blank Start/End.
      const d = await apiPost({ action:'previewDailyLog', installer:c.name, installerId:c.hNumber,
                                includeDelays:$('eodIncludeDelays').checked, workType:workMode(),
                                departure:$('eodDeparture').value, returned:$('eodReturned').value });
      // Only adopt the result if a newer edit hasn't superseded this build, so a
      // slow stale job can't clobber a fresher summary.
      if(d && d.summary && eodSummaryJob === job) eodServerSummary = { key, summary:d.summary };
      });
    } catch {/* fall back to cache at submit */}
    finally { if(eodSummaryJob === job) eodSummaryJob = null; }  // only clear if still current
  })() };
  eodSummaryJob = job;
  return job.promise;
}

// Finish can use a preview prepared before Edit, while a draft can reach
// the server before a queued add. Include today's unsent rows in either case.
async function prepareLogStops(summary, edits = {}){
  const c = cfg();
  const cached = await idb.get('dayCache', `${c.name}|${localDate()}`);
  summary.stops = mergePending(summary.stops, cached?.stops, cached?.removedIds);
  daycacheMod.overlayGas?.(summary.stops, await idb.all('queue'));
  for(const s of summary.stops){
    if(Object.hasOwn(edits, s.id)) s.gasProximity = edits[s.id];
  }
}

// Offline fallback for the server summary with merged-boat travel.
async function buildSummaryFromCache(includeDelays, weather){
  const c = cfg();
  const key = `${c.name}|${localDate()}`;
  const cached = (await idb.get('dayCache', key)) || { stops:[], downtime:[], day:{}, boatMeta:null };
  const cd = Object.assign({}, cached.day, await pendingDayNotes());
  // The deductions the Sheet has not confirmed are the cache's own `eodTravel`
  // stash, NOT `eodGaps`: Finish stashes the review a line before calling this, so
  // there they are the same thing — but Generate PDF runs from the main page, where
  // `eodGaps` is whatever sheet was last open (or empty) and the stash may hold
  // downtime entered from Today's orders that has not reached the Sheet yet. An
  // EMPTIED stash means the last entry was deleted, so the saved gap rows go too.
  const stash = Array.isArray(cached.eodTravel) ? cached.eodTravel : null;
  const rows = cached.downtime || [];
  return buildLocalSummary({
    installer:c.name, installerId:c.hNumber, date:localDate(),
    stops:cached.stops||[], downtime: (stash && !stash.length) ? rows.filter(d => !isGapRow(d)) : rows,
    day:{ departure: $('eodDeparture').value || cd.departure || '',
          returned:  $('eodReturned').value  || cd.returned  || '',
          beforeNote: cd.beforeNote, afterNote: cd.afterNote },
    boatMeta:cached.boatMeta,
    includeDelays, weather:weather||'', notes:$('eodNotes').value.trim(),
    workType:workMode(),
    pendingTravel: stash || []
  });
}

// ── cached day loader (stale-while-revalidate) ─────────────────────────────
// Merge a fresh server list with locally-pending entries. The server is
// authoritative for anything it already knows about (matched by id); any cached
// row still flagged _tempId (logged on the phone, not yet acked) is overlaid so
// a refresh never drops un-synced work. Once a row syncs, reconcileCache clears
// its _tempId and the server copy naturally wins. Rows whose id is tombstoned
// (removed locally, archiveStop still queued) are dropped — the server hasn't
// heard about the removal yet, so its copy must not resurrect the stop.
// Mirrors mergePendingRows in daycache.js.
function mergePending(serverArr, cachedArr, removedIds){
  const dead = new Set((removedIds || []).map(String));
  const out = (serverArr || []).filter(r => !dead.has(String(r.id)));
  const ids = new Set(out.map(r => String(r.id)));
  (cachedArr || []).forEach(r => { if(r._tempId && !ids.has(String(r.id)) && !dead.has(String(r.id))) out.push(r); });
  return out;
}

// Opens Today or EOD: renders from IDB cache immediately (instant), then
// re-fetches from Sheets in the background and re-renders with fresh data.
// Offline → shows cached data (or a "nothing cached" message).
//
// `dayLoadSeq`: the two sheets share one gap state now, so a response that lands
// after the OTHER sheet was opened must not paint. It would re-point `gapHost` and
// replace `eodGaps` under the sheet on screen, leaving its editors bound to dead
// gap objects — every minute typed after that would go nowhere. apiGet has no
// timeout, so "open End of day, back out, open Today's orders" is enough to race it.
let dayLoadSeq = 0;
async function loadDay(mode){
  const c = cfg(); if(!c.name) return;
  const seq = ++dayLoadSeq;
  const key = `${c.name}|${localDate()}`;
  const cached = await idb.get('dayCache', key);
  let renderedFromCache = false;

  if(cached && seq === dayLoadSeq){
    // Both sheets carry the downtime editor now, so both need the gaps.
    const localGaps = localGapsFor(cached.stops, cached.downtime, cached.eodTravel);
    const day = Object.assign({}, cached.day, await pendingDayNotes());
    if(seq === dayLoadSeq) renderDayData(mode, cached.stops||[], cached.downtime||[], day, localGaps);
    renderedFromCache = true;
  }

  if(!navigator.onLine || !c.url || !c.token){
    if(!renderedFromCache){
      const msg = '<p class="muted">Offline — nothing cached yet for today.</p>';
      if(mode==='today'){ $('todayTally').textContent=''; $('todayTable').innerHTML=msg; }
      else              { $('eodTally').textContent='';   $('eodList').innerHTML=msg; }
    } else {
      // Show a subtle offline banner above the cached content
      const note = document.createElement('p');
      note.className='muted'; note.style.cssText='text-align:center;font-size:13px;margin:0 0 8px';
      note.textContent='Offline — showing last saved data';
      if(mode==='today') $('todayTable').prepend(note);
      else               $('eodList').prepend(note);
    }
    return;
  }

  try{
    // Fire `idle` alongside `day` (not after it) — the EOD open used to pay the
    // two round-trips back to back. The day render lands first with local gaps;
    // the authoritative `idle` gaps re-render when they arrive.
    // Today's orders asks for it too: downtime entered there is keyed to a gap's
    // window, and it has to be the SAME window the End-of-day review will be handed
    // (the spine's can differ from the local one when a partner logged in between).
    const idleP = apiGet('idle', { installerId:c.hNumber, installer:c.name, workType:workMode() }).catch(() => null);
    const d = await apiGet('day', { installer:c.name, installerId:c.hNumber });
    // Re-read the cache (an enqueue may have run since the top of this fn) and
    // merge, so locally-pending stops/downtime survive the server pull.
    const local = await idb.get('dayCache', key);
    const stops    = mergePending(d.stops,    local && local.stops, local && local.removedIds);
    daycacheMod.overlayGas?.(stops, await idb.all('queue'));
    const downtime = mergePending(d.downtime, local && local.downtime);
    const pendingTravel = local && local.eodTravel;   // offline review not yet synced
    await idb.put('dayCache', {
      stops, downtime,
      day:d.day||{}, boatMeta: d.boatMeta || (local && local.boatMeta) || null,
      closed:!!d.closed, cachedAt:stamp(),
      eodTravel: pendingTravel,  // preserved so a brief reconnect can't wipe an un-synced review
      removedIds: (local && local.removedIds) || []   // tombstones live until the archive syncs
    }, key);
    // Local gaps render instantly; the authoritative `idle` overrides them when it lands.
    let gaps = localGapsFor(stops, downtime, pendingTravel);
    const idata = await idleP;
    const day = Object.assign({}, d.day, await pendingDayNotes());
    // Never the spine's allocations over an un-synced stash — see overlayStash.
    // …and never without the two no-order slots, whatever the spine sent back.
    if(idata && idata.gaps)
      gaps = withEdgeGaps(overlayStash(idata.gaps, pendingTravel), downtime, pendingTravel, workMode()==='land');
    // A newer load owns the screen (see dayLoadSeq). The day is cached above either way.
    if(seq !== dayLoadSeq) return;
    // Never re-render a review the installer has already started working in — the
    // rebuild would collapse the open card, drop the typed deductions and (because a
    // `.sheet` is a bottom-anchored backdrop) re-aim their tap at the dismiss area.
    // The day is still cached above and the tally still refreshes; what the review
    // keeps for this open is the locally-computed gaps rather than the spine's
    // merged-boat ones. That is display-only — the PDF's travel column is built
    // spine-side at Finish — and a re-open with nothing touched renders them again.
    if(mode==='eod' && eodTouched){
      eodData = { stops, downtime };   // the rows the close + the summary key read
      $('eodTally').textContent = tallyText(countDay(stops, downtime));
    }
    // Same rule for Today's orders once a row is open: refresh the table and the
    // tally, leave the card alone. Its downtime section takes the spine's gaps only
    // while nothing has been entered against the local ones.
    else if(mode==='today' && todayTouched){
      todayDay = { stops, downtime };
      if(!todayDtEdited){
        setGapData(gaps);
        travelQueuedKey = travelKey(collectGapAllocations(eodGaps), localDate());
        if(todayCardRedraw) todayCardRedraw();
      }
      paintTodayTable();
    }
    else renderDayData(mode, stops, downtime, day, gaps);
    // Gaps/bookends are now authoritative — start building the high-fidelity
    // close summary in the background so the Finish PDF is instant, and re-read the
    // clipboard tally off the day we just merged (a stop logged on another device
    // lands here and nowhere else).
    if(mode==='eod'){ prefetchEodSummary(); refreshTallyCache(); }
  } catch {
    if(!renderedFromCache){
      const msg = '<p class="muted">Couldn\'t load — check the connection.</p>';
      if(mode==='today'){ $('todayTally').textContent=''; $('todayTable').innerHTML=msg; }
      else              { $('eodTally').textContent='';   $('eodList').innerHTML=msg; }
    }
    // If cached render is already showing, just leave it — no error shown
  }
}

function renderDayData(mode, stops, downtime, day, gaps){
  if(mode==='today'){
    gapHost = 'today';
    setGapData(gaps);
    // What was just loaded is the baseline: adding an empty row, or typing a
    // number and taking it back, must not queue a whole-day replace of nothing.
    travelQueuedKey = travelKey(collectGapAllocations(eodGaps), localDate());
    renderToday(stops, downtime);
  } else {
    gapHost = 'eod';
    setGapData(gaps);
    eodDayNotes = day;
    renderEod(stops, downtime);
    if(day.departure) $('eodDeparture').value = day.departure;
    if(day.returned)  $('eodReturned').value  = day.returned;
  }
}

function renderEod(stops, downtime){
  eodData = { stops, downtime };
  const editable = stops.filter(s => PRINTABLE[s.status]);
  $('eodTally').textContent = tallyText(countDay(stops, downtime));

  const list = $('eodList'); list.innerHTML='';
  updateLaunch = null;   // cleared each render; the 1st WO re-arms it if it has a launch leg
  if(!editable.length){ list.innerHTML = '<p class="muted">Nothing logged today yet.</p>'; return; }
  // Position = order by arrival time across all logged WOs shown (1st, 2nd, …).
  const ordered = editable.slice().sort((a,b)=> (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));
  const posById = {}; ordered.forEach((s,i)=> posById[s.id]=i+1);
  // Downtime on no order sits where it happened: above the first order, below the last.
  const before = eodGaps.find(g => edgeOf(g) === 'before'), after = eodGaps.find(g => edgeOf(g) === 'after');
  if(before) list.appendChild(makeEdgeCard(before, 'Before first order'));
  ordered.forEach(s => list.appendChild(makeStopCard(s, null, { pos: posById[s.id], travel: true, quick: 'fold' })));
  if(after) list.appendChild(makeEdgeCard(after, 'After last order'));
}

let eodData = { stops:[], downtime:[] };   // stash for weather + PDF

// ── the day's clipboard tally ───────────────────────────────────────────────
// Every daily-log PDF also puts the hand-off numbers on the clipboard, ready to
// paste into the report the office wants: Dispatched (blank, filled in by hand),
// Installed, UTI, TR (the day's timed appointments), EER (the emergency
// electrical-repair UTIs — a subset of UTI, counted on both lines). Shape lives in compute/tally.js.
//
// The whole design is dictated by ONE constraint: `navigator.clipboard.writeText`
// needs the user gesture, and both PDF buttons sit behind several awaits (up to a
// 5s network race on Finish) plus jsPDF's lazy load — a write down there is refused
// on iOS. So the copy fires synchronously at the top of each handler, and every
// number it needs must already be in memory. `tallyCache` is that pre-read, the
// same trick `recentJStops` uses for the synchronous duplicate check: refreshed on
// load, after each log, and when the End-of-day sheet opens.
let tallyCache = { stops:[], appt:0, date:'' };
async function refreshTallyCache(){
  const c = cfg(); if(!c.name) return;
  try{
    // The date is captured HERE, alongside the stops it describes, rather than read
    // again at tap time — on a phone left running past midnight the two would
    // otherwise disagree, and the tally would date yesterday's counts as today.
    const date = localDate();
    const cached = await idb.get('dayCache', `${c.name}|${date}`);
    tallyCache = { stops:(cached && cached.stops) || [], appt: await todayAppointmentCount(), date };
  } catch {/* a tally is never worth breaking a screen over */}
}
// Best-effort, gesture-synchronous. Reads only the cache — deliberately not
// `eodData`, which holds whatever review was last opened and would still be
// yesterday's on a phone left running past midnight. Returns whether the write was
// attempted, for the toast suffix — the same shape as the plan-mode WO# copy.
function copyDayTally(){
  if(!navigator.clipboard?.writeText) return false;
  navigator.clipboard.writeText(tallyBlock(tallyCache.stops, tallyCache.appt, tallyCache.date)).catch(() => {});
  return true;
}
// GUARDED, and for a reason this file paid for the same morning this merged:
// #copyTally is the NEWEST element in index.html, and sw.js is
// stale-while-revalidate **per file** — so a phone can run this capture.js against
// the index.html it had yesterday, where the element does not exist. `$()` returns
// null rather than throwing, and an unguarded assignment here would throw a
// TypeError at module top level, unbinding every handler BELOW this line:
// finishDay, genLog, openToday, the whole nav, saveSettings — and #refreshApp,
// which is Settings ▸ ⟳ Force update, the only way code reaches these phones.
// That is exactly the 2026-08-14 outage (#tuneNavByAddress, reported as "the End
// of day button does not work") reappearing one element later, and it would have
// read as "the Finish day button does not work". Never bind a freshly-added id
// bare here — see AGENTS.md §"an element in a page's markup is a CROSS-FILE
// CONTRACT" and tests/shell-skew-survivable.test.mjs.
const tallyBtn = $('copyTally');
if(tallyBtn) tallyBtn.onclick = () => {
  toast(copyDayTally() ? 'Tally copied 📋' : "This browser won't let the app copy");
};

// Hand the day's close writes (travel deductions + bookends + endOfDay) to the
// offline queue. All three are idempotent and the queue now drains via flush()
// regardless of navigator.onLine, so this is the safe fallback whenever an
// online close can't be confirmed — the Sheet catches up on the next trigger
// instead of the close being silently dropped. Used by the offline Finish path
// and by the online path when a live close throws or returns not-ok.
function queueClose(c, weather){
  enqueue({ token:c.token, action:'saveTravel', installer:c.name, installerId:c.hNumber,
            allocations: collectGapAllocations(eodGaps) });
  if($('eodDeparture').value || $('eodReturned').value)
    enqueue({ token:c.token, action:'saveDay', installer:c.name,
              departure:$('eodDeparture').value, returned:$('eodReturned').value });
  enqueue({ token:c.token, action:'endOfDay', installer:c.name, installerId:c.hNumber,
            notes:$('eodNotes').value.trim(), includeDelays:$('eodIncludeDelays').checked,
            workType:workMode(), weather:weather||'',
            departure:$('eodDeparture').value, returned:$('eodReturned').value });
}

// Hold detectors for #finishDay/#genLog, keyed by id; bindPdfHold (the hidden section below the genLog handler) fills this in.
const pdfHolds = {};

$('finishDay').onclick = async (e) => {
  // The click the browser synthesizes after a fired hold must not also close the
  // day. eatClick() is true exactly once per fired hold; the popup's answer
  // arrives as { pdfOpts } and is never eaten. See the hidden section below.
  const pdfOpts = (e && e.pdfOpts) || null;
  if(!pdfOpts && pdfHolds.finishDay && pdfHolds.finishDay.eatClick()) return;
  // FIRST, before any await: the clipboard write only counts as user-initiated while
  // we're still inside the tap. See copyDayTally.
  const tallyCopied = copyDayTally();
  const oldJ = !!(pdfOpts && pdfOpts.oldJ);
  const c = cfg();
  const btn = $('finishDay');
  // Ending the day turns the drive recorder off and ships the day's track: stop
  // the GPS watch, finalize the active leg, and enqueue every un-queued leg dated
  // today (uploads are deferred to here — the whole day is held on the phone until
  // now). Runs before the online/offline branch so both paths upload; enqueue
  // works offline and flushes when signal returns.
  await finishAndUpload();
  // The day is closed out: stamp it (drops the on-pace 4:45 OT escalation — there's
  // nothing left to project into overtime) and leave plan mode so the capture form
  // stops following a list that's now spent.
  store.set('dayClosedDate', localDate());
  await exitPlan();
  // Storage-first: never lose the travel/downtime review or the bookend times.
  await persistEodReview();

  // No signal → render the PDF on the phone from the cached day and queue the
  // close (travel deductions + bookends + endOfDay) so the Sheet catches up when
  // online. The PDF no longer needs a connection.
  if(!navigator.onLine){
    // Queue the close (idempotent on date+installer) so the Tracker/Timing rows
    // get written once the queue drains — weather backfills on the re-send.
    queueClose(c, '');
    try{ await withActivity('Generating PDF…', async () => {
      const summary = await buildSummaryFromCache($('eodIncludeDelays').checked, '');
      summary.showOldJ = oldJ;
      await prepareLogStops(summary, eodGasEdits);
      await downloadDailyLog(summary);
    }); }catch{}
    closeSheets();
    toast('Day closed offline ✓ · PDF downloaded' + (tallyCopied ? ' · tally copied 📋' : '')
          + ' — will sync when online');
    return;
  }

  btn.classList.add('loading'); btn.disabled = true;
  let synced = false, weather = '';   // visible to the outer catch so it can fall back too
  try{
    // 1. Get the PDF out instantly. Prefer the high-fidelity summary the review
    // already prefetched (merged-boat travel); if it isn't ready for the current
    // edits yet, wait up to 5s; only then fall back to the local cache summary.
    const stateKey = eodStateKey();
    let summary = null;
    const fromServer = await withActivity('Generating PDF…', async () => {
      if(eodServerSummary && eodServerSummary.key === stateKey){
        summary = eodServerSummary.summary;
      } else {
        const job = prefetchEodSummary();
        if(job) await Promise.race([ job, new Promise(r => setTimeout(r, 5000)) ]);
        if(eodServerSummary && eodServerSummary.key === stateKey) summary = eodServerSummary.summary;
      }
      const server = !!summary;
      if(!summary) summary = await buildSummaryFromCache($('eodIncludeDelays').checked, '');
      summary.showOldJ = oldJ;   // the hold popup's answer, set before the notes overlay
      // The prefetched server summary was built before this note was typed (and
      // previewDailyLog never carries notes) — overlay the freshest typed value so
      // the PDF's Notes block prints it. See dailylog.js collectNotes.
      summary.notes = $('eodNotes').value.trim();
      // …and the same for a no-order note saved after the prefetch, or not sent yet.
      await prepareLogStops(summary, eodGasEdits);
      Object.assign(summary, await pendingDayNotes(), eodDayNoteEdits);
      await downloadDailyLog(summary);
      return server;
    });
    closeSheets();
    toast('Day closed ✓ · PDF downloaded' + (tallyCopied ? ' · tally copied 📋' : ''));

    // 2. Finalize the close on the Sheet (the PDF is already delivered). Weather is
    // recorded on the Sheet but intentionally left off the instant PDF.
    const withCoord = (eodData.stops||[]).find(s =>
      s.lat!=null && s.lng!=null && !isNaN(Number(s.lat)) && !isNaN(Number(s.lng)));
    if (withCoord) weather = await fetchWeather(Number(withCoord.lat), Number(withCoord.lng));
    await flush();
    // Attempt the close live (instant confirmation + weather); on ANY failure — a
    // thrown non-JSON/timeout response OR a server {ok:false} — hand the exact
    // writes to the offline queue, which now drains regardless of navigator.onLine.
    // The old bare toast promised a retry it never queued, so a flaky phone
    // response could silently drop the close.
    try{
      // The prefetch already saved these allocations when its summary matched;
      // otherwise write them now so endOfDay tallies the subtracted travel.
      if(!fromServer){
        const rt = await apiPost({ action:'saveTravel', installer:c.name, installerId:c.hNumber,
                                   allocations: collectGapAllocations(eodGaps) });
        if(!rt || !rt.ok) throw new Error('saveTravel not ok');
      }
      const re = await apiPost({ action:'endOfDay', installer:c.name, installerId:c.hNumber,
                                 notes:$('eodNotes').value.trim(), weather,
                                 includeDelays:$('eodIncludeDelays').checked, workType:workMode(),
                                 departure:$('eodDeparture').value, returned:$('eodReturned').value });
      if(!re || !re.ok) throw new Error('endOfDay not ok');
      synced = true;
    } catch { queueClose(c, weather); }
    if(synced){
      // The review reached the Sheet — make the cached rows say so, then drop the
      // local pending copy so the next load reads the authoritative gap rows back.
      // If it didn't sync, keep it: the queued endOfDay still carries the review and
      // a re-open can re-check.
      await settlePosted(collectGapAllocations(eodGaps));
      const key = `${c.name}|${localDate()}`;
      const cc = await idb.get('dayCache', key);
      if(cc && cc.eodTravel){ delete cc.eodTravel; await idb.put('dayCache', cc, key); }
    }
    if(!synced) toast('Day closed · finishing sync in background');
  } catch {
    if(!synced){ queueClose(c, weather); toast('Day closed · finishing sync in background'); }
  }
  finally { btn.classList.remove('loading'); btn.disabled = false; }
};

// weather (Open-Meteo, keyless) ------------------------------------------------
const WMO = {0:'Clear',1:'Mainly clear',2:'Partly cloudy',3:'Overcast',45:'Fog',48:'Rime fog',
  51:'Light drizzle',53:'Drizzle',55:'Heavy drizzle',56:'Freezing drizzle',57:'Freezing drizzle',
  61:'Light rain',63:'Rain',65:'Heavy rain',66:'Freezing rain',67:'Freezing rain',
  71:'Light snow',73:'Snow',75:'Heavy snow',77:'Snow grains',80:'Light showers',81:'Showers',
  82:'Heavy showers',85:'Snow showers',86:'Snow showers',95:'Thunderstorm',96:'Thunderstorm w/ hail',99:'Thunderstorm w/ hail'};
function wmoText(c){ return WMO[c] || 'Weather'; }
function compass(d){ if(d==null||isNaN(d)) return ''; return ['N','NE','E','SE','S','SW','W','NW'][Math.round(((d%360)/45))%8]; }
async function fetchWeather(lat,lng){
  try{
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}`
            + `&current=weather_code,wind_speed_10m,wind_direction_10m,temperature_2m`
            + `&wind_speed_unit=kmh&timezone=America%2FToronto`;
    const c = (await (await fetch(u)).json()).current; if(!c) return '';
    const parts = [ wmoText(c.weather_code) ];
    if (c.wind_speed_10m!=null) parts.push((compass(c.wind_direction_10m)+' ').trimStart() + Math.round(c.wind_speed_10m) + ' km/h');
    if (c.temperature_2m!=null) parts.push(Math.round(c.temperature_2m) + '°C');
    return parts.join(' · ');
  } catch { return ''; }
}
// ── generate a draft daily log WITHOUT closing the day ─────────────────────
// Renders + downloads the PDF on the phone from today's stops only. Writes nothing
// (no Tracker row); weather stays blank — the real End of day fills it. Online we
// use the spine's summary (merged-boat travel); offline we build it from cache.
$('genLog').onclick = async (e) => {
  // Same eat rule as Finish day — the synthetic click after a fired hold must
  // not also build a log. See the hidden section below.
  const pdfOpts = (e && e.pdfOpts) || null;
  if(!pdfOpts && pdfHolds.genLog && pdfHolds.genLog.eatClick()) return;
  // Same gesture rule as Finish day — fire the clipboard write before any await.
  const tallyCopied = copyDayTally();
  const oldJ = !!(pdfOpts && pdfOpts.oldJ);
  const c = cfg();
  if(!c.name){ openSheet('settingsSheet'); toast('Add your name first'); return; }
  const btn = $('genLog');
  toast('Building daily log…');
  btn.classList.add('loading'); btn.disabled = true;
  try{
    await withActivity('Generating daily log…', async () => {
      let summary = null;
      if(navigator.onLine){
        await flush();
        try{
          const d = await apiPost({ action:'previewDailyLog', installer:c.name, installerId:c.hNumber,
                                    includeDelays:$('eodIncludeDelays').checked, workType:workMode(),
                                    departure:$('eodDeparture').value, returned:$('eodReturned').value });
          summary = d.summary || null;
        } catch {}
      }
      if(!summary) summary = await buildSummaryFromCache($('eodIncludeDelays').checked, '');
      if(summary) await prepareLogStops(summary);
      if(summary && (summary.stops||[]).some(s => s.status==='INSTALLED' || s.status==='UTI')){
        summary.showOldJ = oldJ;   // the hold popup's answer, set before the notes overlay
        // previewDailyLog doesn't carry the typed note — overlay it before render.
        summary.notes = $('eodNotes').value.trim();
        Object.assign(summary, await pendingDayNotes());
        await downloadDailyLog(summary);
        toast('Daily log downloaded — draft (day not closed)' + (tallyCopied ? ' · tally copied 📋' : ''));
      } else {
        toast('No stops logged today yet');
      }
    });
  } catch { toast('Could not build the daily log'); }
  finally { btn.classList.remove('loading'); btn.disabled = false; }
};

// ── hidden: hold a PDF button for old J numbers ─────────────────────────────
// Holding #finishDay or #genLog for two seconds asks "Make the PDF with old J
// numbers?" before that button's normal action runs. Taps stay the browser's
// own click → the existing onclick, unchanged: iOS only allows the clipboard
// write inside a real click handler (copyDayTally), and a pointerup-fired tap
// is not one, so the hold is recognized by createHoldDetector (js/press-hold.js,
// reached through the namespace import above) and the click that follows a fired
// hold is eaten exactly once — by the handler's eatClick() line, NOT a click
// listener here (one would eat the tap's click too, and the tap is the one thing
// this gesture must never break). Nothing is bound bare: bindPdfHold returns
// early when the button or the detector is missing (an older cached
// press-hold.js), and the top-level call below sits in a try/catch so nothing
// new can throw at module top level and unbind the handlers underneath it.

let pdfAskBox = null;   // the popup, built once on first use and appended to body

// The popup: one .sheet card, built the first time it is asked for. Only the <p>
// differs between the two buttons, so it is rewritten on every open, and the
// Yes/No/Cancel wiring is re-pointed at the current id each time. No new element
// ids: the buttons are found by data attributes inside the box.
function askOldJ(id){
  if(!pdfAskBox){
    const box = document.createElement('div');
    box.className = 'sheet hide';
    box.innerHTML =
      '<div class="card">' +
        '<h2>Make the PDF with old J numbers?</h2>' +
        '<p data-pdf-ask-why></p>' +
        '<button class="wl-ask-opt" type="button" data-pdf-ask="old">Yes, add Old J#' +
          '<span class="wl-ask-sub">Adds an Old J# column next to New J#</span></button>' +
        '<button class="wl-ask-opt" type="button" data-pdf-ask="plain">No, regular PDF' +
          '<span class="wl-ask-sub">The usual PDF</span></button>' +
        '<button class="ghost" type="button" data-pdf-ask="cancel" ' +
          'style="width:100%;margin-top:12px">Cancel</button>' +
      '</div>';
    document.body.appendChild(box);
    pdfAskBox = box;
    // A click whose target is the backdrop div itself closes it. Card and button
    // clicks bubble up here too; the target test lets them through.
    box.addEventListener('click', e => { if(e.target === box) box.classList.add('hide'); });
  }
  const box = pdfAskBox;
  box.querySelector('[data-pdf-ask-why]').textContent =
    id === 'finishDay' ? 'This also finishes the day.' : 'Draft. The day stays open.';
  // Yes/No answer by calling the button's own handler directly, synchronously in
  // this click — which keeps copyDayTally's clipboard write inside a real click
  // gesture. Cancel just hides.
  box.querySelector('[data-pdf-ask="old"]').onclick = () => {
    box.classList.add('hide');
    const btn = $(id);
    if(btn && typeof btn.onclick === 'function') btn.onclick({ pdfOpts:{ oldJ:true } });
  };
  box.querySelector('[data-pdf-ask="plain"]').onclick = () => {
    box.classList.add('hide');
    const btn = $(id);
    if(btn && typeof btn.onclick === 'function') btn.onclick({ pdfOpts:{ oldJ:false } });
  };
  box.querySelector('[data-pdf-ask="cancel"]').onclick = () => box.classList.add('hide');
  box.classList.remove('hide');
}

// The DOM wiring for one button, mirroring worklist.js's bindOptimizeGesture:
// pointerdown on the button takes capture (the hold opens the popup under the
// still-down finger; without capture the release would hit-test into the freshly
// drawn popup and answer the question for the installer); move/up/cancel are on
// window, so a finger that slides off the button still aborts the press;
// selectstart/contextmenu are the usual hold companions.
function bindPdfHold(id){
  const btn = $(id);
  if(!btn) return;
  if(typeof pressHoldLib.createHoldDetector !== 'function') return;   // older cached press-hold.js
  const det = pressHoldLib.createHoldDetector({ holdMs: 2000, onHold: () => askOldJ(id) });
  pdfHolds[id] = det;
  // Selection/callout suppression is inline because css/ is off limits for this
  // card; css/capture.css's #wlOptimize rule does the same job in the worklist.
  btn.style.userSelect = btn.style.webkitUserSelect = 'none';
  btn.style.webkitTouchCallout = 'none';
  const release = pid => { try { btn.releasePointerCapture(pid); } catch { /* already released */ } };
  btn.addEventListener('selectstart', e => e.preventDefault());
  btn.addEventListener('pointerdown', e => {
    if(!det.down(e)) return;
    try { btn.setPointerCapture(e.pointerId); } catch { /* best-effort */ }
  });
  window.addEventListener('pointermove', e => { if(det.move(e)) release(e.pointerId); });
  window.addEventListener('pointerup', e => { if(det.up(e)) release(e.pointerId); });
  window.addEventListener('pointercancel', e => { if(det.cancel(e)) release(e.pointerId); });
  btn.addEventListener('contextmenu', e => { if(det.active) e.preventDefault(); });
}

try { bindPdfHold('finishDay'); bindPdfHold('genLog'); } catch(err){ console.error(err); }

// ── today's orders: a quick table of what's logged today ───────────────────
$('openToday').onclick = async () => {
  const c = cfg();
  if(!c.name){ openSheet('settingsSheet'); toast('Add your name first'); return; }
  // A downtime edit from the last open may still be inside its debounce: get it
  // stashed and queued first, so the drain below sends it and the load reads it.
  await flushTravelSave();
  await flush();
  $('todayTable').classList.remove('hide');
  $('todayTally').textContent = 'Loading…'; $('todayTable').innerHTML=''; $('todayEdit').innerHTML='';
  todayTouched = false; todayDtEdited = false; todayCardRedraw = null;
  openSheet('todaySheet');
  await loadDay('today');
};

const CAT_LABEL = {
  NEXT_GEN:'Next Gen', CELL_SIGNAL:'Cell Signal', BAD_WEATHER:'Bad Weather',
  WAREHOUSE:'Warehouse', TOOLS_MATERIAL:'Tools/Material', DISPATCH:'Dispatch',
  TRUCK_ISSUES:'Truck Issues', ASSIST:'Assist', URGENT_EER:'Urgent/EER',
  LUNCH:'Lunch', BREAK:'Break', MISC_TRAVEL:'Misc Travel',
  TRAVEL_TIME:'Travel Time', OTHER:'Other'
};
// Reasons offered for subtracting from a WO→WO gap. No "Travel Time" — whatever's
// left after subtractions IS the travel time, so it never needs picking.
const ALLOC_CATS = ['NEXT_GEN','CELL_SIGNAL','BAD_WEATHER','WAREHOUSE','TOOLS_MATERIAL',
  'DISPATCH','TRUCK_ISSUES','ASSIST','URGENT_EER','LUNCH','BREAK','MISC_TRAVEL','OTHER'];
const catLabel = c => CAT_LABEL[c] || c || 'Other';

// Meter-read cell: the read (+ received for solar) for an install; the reason
// for a UTI (coloured so UTIs stand out); "no read" for an unreadable install.
function readCell(s){
  if(s.status==='UTI') return `<span class="tag-uti">${esc(s.utiReason)||'UTI'}</span>`;
  if(s.status==='VISITED') return `<span class="tag-visit">Visited</span>`;
  if(s.status==='UNACCOUNTED') return `<span class="tag-unacc">Unaccounted</span>`;
  if(s.meterRead || s.meterRead===0){
    return 'Read ' + esc(s.meterRead) + ((s.meterReadReceived||s.meterReadReceived===0) ? (' / '+esc(s.meterReadReceived)) : '');
  }
  return s.noReadReason ? 'No read · ' + esc(s.noReadReason) : 'Read —';
}

// Downtime booked against this WO#, summed per category: "20 Tools/Material".
// (Downtime logged without a work order isn't attributed to a row, but still
// counts in the day total shown above.)
function dtForWO(wo, downtime){
  const w = String(wo==null?'':wo).trim();
  if(!w) return '';
  const byCat = {};
  (downtime||[]).forEach(d => {
    if(String(d.workOrderId==null?'':d.workOrderId).trim() === w){
      const cat = d.category || 'OTHER';
      byCat[cat] = (byCat[cat]||0) + (Number(d.minutes)||0);
    }
  });
  return Object.keys(byCat).map(cat => `${byCat[cat]} ${catLabel(cat)}`).join(', ');
}

// One stop's downtime for the table: what was logged against its WO# from the main
// form, plus the gap deductions on the stop's own gap as they stand in the editor
// right now — so the cell follows the card as minutes are typed.
function dtForStop(s, downtime){
  const byCat = {};
  const add = (cat, min) => { const k = cat || 'OTHER'; byCat[k] = (byCat[k]||0) + (Number(min)||0); };
  const w = String(s.workOrderId==null?'':s.workOrderId).trim();
  if(w) (downtime||[]).forEach(d => {
    if(!isGapRow(d) && String(d.workOrderId==null?'':d.workOrderId).trim() === w) add(d.category, d.minutes);
  });
  const g = gapByToId[s.id];
  ((g && g.allocations) || []).forEach(a => add(a.category, a.minutes));
  return Object.keys(byCat).filter(cat => byCat[cat] > 0).map(cat => `${byCat[cat]} ${catLabel(cat)}`).join(', ');
}

// A full render closes the open card; paintTodayTable redraws the table and tally
// alone, which is what a late server response is allowed to do once a card is open.
function renderToday(stops, downtime){
  todayDay = { stops, downtime };
  $('todayEdit').innerHTML='';
  $('todayTable').classList.remove('hide');
  todayCardRedraw = null;
  paintTodayTable();
}

function paintTodayTable(){
  const stops = todayDay.stops || [], downtime = todayDay.downtime || [];
  const editable = stops.filter(s => PRINTABLE[s.status]);
  $('todayTally').textContent = tallyText(countDay(stops, liveDowntime(downtime)));

  if(!editable.length){ $('todayTable').innerHTML = '<p class="muted">Nothing logged today yet.</p>'; return; }

  const html = editable.map((s,i) => `
    <button type="button" class="today-order" data-i="${i}">
      <span class="order-head"><strong>WO ${esc(s.workOrderId)||'—'}</strong>
        <span class="${statusTagClass(s.status)}">${esc(s.status)}</span>
        <time>${esc(clockOf(s.timestamp))}</time></span>
      <span class="order-location">${esc(locLabel(s))||'No address'}</span>
      <span class="sc-meta">${s.newJNumber ? esc(s.newJNumber)+' · ' : ''}${readCell(s)}</span>
      ${stopUI.gasSummary?.(s) || ''}
      <span class="sc-meta">Downtime (min) · <b data-dt>${esc(dtForStop(s,downtime))||'—'}</b></span>
    </button>`).join('');
  $('todayTable').innerHTML = html;

  $('todayTable').querySelectorAll('button[data-i]').forEach(tr => {
    tr.onclick = () => {
      const s = editable[+tr.dataset.i];
      const box = $('todayEdit'); box.innerHTML='';
      const table = $('todayTable');
      const returnToOrder = (saved = false) => {
        // A late server refresh may have replaced the list while the editor
        // was open. Return to the same stop by id, not its former row number.
        const current = todayDay.stops.find(row => row.id===s.id);
        if(saved && current && current!==s) Object.assign(current,s);
        renderToday(todayDay.stops,todayDay.downtime);
        const i = todayDay.stops.filter(row=>PRINTABLE[row.status]).indexOf(current);
        table.querySelector(`[data-i="${i}"]`)?.focus();
      };
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'mini'; back.textContent = '‹ All orders';
      back.onclick = () => returnToOrder();
      box.appendChild(back);
      table.classList.add('hide');
      // From here on a late `day`/`idle` response must not rebuild this card.
      todayTouched = true;
      box.appendChild(makeStopCard(s, () => returnToOrder(true), {
        quick:'open',
        removable:true,
        resettable:true,
        // Re-render from the (already updated) dayCache so the row vanishes
        // immediately, online or offline. The card is gone, so the freeze goes too
        // — but a downtime edit still inside its debounce is queued first.
        onRemoved: async () => {
          box.innerHTML='';
          await flushTravelSave();
          todayTouched = false; todayDtEdited = false; todayCardRedraw = null;
          loadDay('today');
        }
      }));
      todayCardRedraw = () => { const q = box.querySelector('.sc-quick'); if(q && q._redrawDt) q._redrawDt(); };
      back.focus({preventScroll:true});
      box.closest('.card').scrollTop = 0;
    };
  });
}

// Follow the editor: the open card's downtime just changed, so the table cells and
// the tally line are re-read from the live gap state (never the card rebuilt).
function paintTodayDowntime(){
  const editable = (todayDay.stops || []).filter(s => PRINTABLE[s.status]);
  $('todayTable').querySelectorAll('button[data-i]').forEach(tr => {
    const s = editable[+tr.dataset.i], td = tr.querySelector('[data-dt]');
    if(s && td) td.textContent = dtForStop(s, todayDay.downtime) || '—';
  });
  $('todayTally').textContent = tallyText(countDay(todayDay.stops, liveDowntime(todayDay.downtime)));
}

// ── recent days (offline-viewable history) ─────────────────────────────────
// The installer's own last week, cached on the phone. Online open refreshes the
// cache (cacheRecentDays); offline it reads whatever's stored. Editing a stop
// from here routes through updateStop like Today/EOD do.
async function openRecent(){
  openSheet('recentSheet');
  $('recentList').innerHTML = '<p class="muted">Loading…</p>';
  $('recentDay').innerHTML = '';
  // Cache-first: paint whatever's stored immediately, then refresh from the
  // Sheet in the background and repaint — opening the sheet never waits on the
  // `range` round-trip.
  await renderRecent();
  if(navigator.onLine) cacheRecentDays(7).then(() => { renderRecent(); refreshJIndex(); }).catch(()=>{});
}

async function renderRecent(){
  const days = await loadRecentDays(7);
  const list = $('recentList'); list.innerHTML='';
  if(!days.some(d => d.stops.length || d.downtime.length)){
    list.innerHTML = '<p class="muted">No recent days cached yet. Open this online once to download your week.</p>';
    return;
  }
  days.forEach(d => {
    const installed = d.stops.filter(s=>s.status==='INSTALLED').length;
    const uti       = d.stops.filter(s=>s.status==='UTI').length;
    const editable  = d.stops.filter(s=>PRINTABLE[s.status]).length;
    const btn = document.createElement('button');
    btn.className = 'ghost';
    btn.style.cssText = 'width:100%;text-align:left;margin-top:8px;height:auto;padding:12px 14px';
    const label = d.date===localDate() ? `${d.date} · Today` : d.date;
    btn.innerHTML = `<strong>${esc(label)}</strong><br>`
      + `<span class="sc-meta">Installed ${installed} · UTI ${uti}`
      + `${d.closed?' · closed':''}${editable?'':' · nothing logged'}</span>`;
    btn.onclick = () => renderRecentDay(d);
    list.appendChild(btn);
  });
}

function renderRecentDay(d){
  const box = $('recentDay'); box.innerHTML='';
  const head = document.createElement('div');
  head.className='eod-tally'; head.style.marginTop='14px';
  head.textContent = `${d.date} — ` + tallyText(countDay(d.stops, d.downtime));
  box.appendChild(head);
  const editable = d.stops.filter(s=>PRINTABLE[s.status])
    .sort((a,b)=> (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));
  if(!editable.length){
    const p=document.createElement('p'); p.className='muted'; p.textContent='Nothing logged this day.';
    box.appendChild(p); return;
  }
  editable.forEach(s => box.appendChild(makeStopCard(s, () => renderRecentDay(d))));
  box.scrollIntoView({ behavior:'smooth', block:'start' });
}

// ── settings + sheets plumbing ──────────────────────────────────────────────
// Sub foreman in Settings: a team's subName is authoritative (shown locked);
// an un-teamed installer picks their own, saved to their Employees row via the
// same queued saveEmployee. Last-known state cached in localStorage (subName /
// subLocked / subsList) so the sheet paints offline; roster refetched every
// online open so a later team assignment re-locks it.
let subEditable = false;
function paintSubField(){
  const sel = $('cfgSub'), hint = $('cfgSubHint');
  const sub = store.get('subName')||'', locked = store.get('subLocked')==='1';
  let subs = [];
  try { subs = JSON.parse(store.get('subsList')||'[]'); } catch(e){}
  if (sub && subs.indexOf(sub) < 0) subs.unshift(sub);
  sel.innerHTML = '<option value="">— pick your sub —</option>' +
    subs.map(s => `<option value="${attr(s)}"${s===sub?' selected':''}>${esc(s)}</option>`).join('');
  if (locked) {
    sel.disabled = true; subEditable = false;
    hint.textContent = 'Assigned with your crew — change it in Crew & Teams.';
  } else if (!subs.length && !navigator.onLine) {
    sel.disabled = true; subEditable = false;
    hint.textContent = 'Connect once to load the sub list.';
  } else {
    sel.disabled = false; subEditable = true;
    hint.textContent = '';
  }
}
async function loadSubInfo(){
  paintSubField();                       // last-known state, works offline
  if (!navigator.onLine) return;
  try {
    const d = await apiGet('roster');
    if (!d || !d.ok) return;
    const h = String(store.get('hNumber')||'').trim();
    const team = h ? (d.teams||[]).find(t => t.memberLetters && (h in t.memberLetters)) : null;
    const emp  = h ? (d.employees||[]).find(e => e.hNumber === h) : null;
    if (team && team.subName) {
      store.set('subName', team.subName); store.set('subLocked', '1');
    } else {
      store.set('subLocked', '');
      // Prefer the server's copy so a pick made on another device shows here.
      if (emp && emp.subName != null && emp.subName !== '') store.set('subName', emp.subName);
    }
    store.set('subsList', JSON.stringify(d.subs||[]));
    // Cache the crew's shared starting location for the read-only Settings field.
    store.set('crewStartAddress', (team && team.startAddress) || '');
    paintSubField();
    paintStartField();
  } catch(e){ /* offline blip — cached paint stands */ }
}
function openSheet(id){
  if(id==='settingsSheet'){
    $('cfgFirst').value = store.get('firstName')||'';
    $('cfgLast').value  = store.get('lastName')||'';
    $('cfgH').value     = store.get('hNumber')||'';
    $('cfgHome').value  = store.get('homeAddress')||'';
    paintHomeHint();
    paintStartField();
    paintModeSeg();
    paintVersionHint();
    paintRoadPacks();
    loadSubInfo();
  }
  $(id).classList.remove('hide');
  if(id==='todaySheet' || id==='eodSheet') $(id).querySelector('.card').scrollTop = 0;
}

// The home-address hint doubles as pin feedback: it shows the geocoder's
// matched label so a wrong-town home is visible right in Settings.
function paintHomeHint(){
  const el = $('cfgHomeHint'); if(!el) return;
  const addr = store.get('homeAddress'), lbl = store.get('homeLabel');
  el.textContent = addr && lbl ? 'Home pin set ✓ — ' + lbl
    : addr ? 'Home not pinned yet — it’ll be looked up when you’re online'
    : 'With a home set, Optimize route ends your day heading toward home.';
}
// The crew's shared starting location — read-only, pulled from the sheet by
// loadSubInfo() and cached so it also shows offline. The office owns it (set on
// the crew in Teams); the installer only sees where their route starts.
function paintStartField(){
  const el = $('cfgStart'); if(!el) return;
  const start = store.get('crewStartAddress') || '';
  el.value = start;
  const hint = $('cfgStartHint');
  if(hint) hint.textContent = start
    ? 'Set by the office for your crew — your route starts here.'
    : 'No crew start set yet — the office sets this on your crew in Teams.';
}
// ── Force update from GitHub (Settings) ─────────────────────────────────────
// sw.js serves the app shell stale-while-revalidate, so a phone runs one load
// behind whatever the office pushed — and its background re-fetch can be
// answered by the browser's own HTTP cache, which leaves it behind for good.
// This asks the service worker to re-download every SHELL file with
// `cache: 'reload'` (the part that actually reaches the origin).
//
// It replaces CACHED CODE ONLY. localStorage (name, H number, sub, home, work
// mode) and IndexedDB (queue, dayCache, worklist, addrCache) are never touched,
// so nobody re-enters their details — and nothing waiting to send is lost.

// Ask the active worker something over a MessageChannel; `onProgress` sees the
// interim messages, the promise resolves with the final one.
function swAsk(reg, message, { onProgress, timeoutMs = 90000 } = {}){
  return new Promise((resolve, reject) => {
    const worker = reg && reg.active;
    if(!worker){ reject(new Error('no active worker')); return; }
    const ch = new MessageChannel();
    const timer = setTimeout(() => { ch.port1.close(); reject(new Error('timeout')); }, timeoutMs);
    ch.port1.onmessage = e => {
      const msg = e.data || {};
      if(msg.type === 'progress'){ if(onProgress) onProgress(msg); return; }
      clearTimeout(timer); ch.port1.close(); resolve(msg);
    };
    worker.postMessage(message, [ch.port2]);
  });
}

// Give a freshly-installed worker a moment to take over. sw.js calls
// skipWaiting()/clients.claim(), so this normally settles in well under a second.
async function swSettled(reg, ms = 5000){
  const started = Date.now();
  while((reg.installing || reg.waiting) && Date.now() - started < ms){
    await new Promise(r => setTimeout(r, 150));
  }
  return reg;
}

function paintVersionHint(){
  const el = $('appVersionHint'); if(!el) return;
  const when = Number(store.get('shellRefreshed') || 0);
  const last = when ? ' · updated ' + new Date(when).toLocaleString([],
    { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : '';
  if(!('serviceWorker' in navigator) || !navigator.serviceWorker.controller){
    el.textContent = 'Not installed on this device — the page already loads fresh.';
    return;
  }
  el.textContent = 'Checking…';
  navigator.serviceWorker.ready
    .then(reg => swAsk(reg, { type:'VERSION' }, { timeoutMs: 5000 }))
    .then(res => { el.textContent = 'Version ' + (res.version || '?') + last; })
    .catch(() => { el.textContent = 'Version unknown' + last; });
}

// ── offline road map (Settings) ───────────────────────────────────────────────
// The district picker for on-device routing. Packs are megabytes and live in
// IndexedDB, NOT the service-worker shell — see js/roadpack.js for why. This
// paints from what's already installed first, so the block is useful offline,
// then folds in the published catalogue when there's signal.
const mb = bytes => (Number(bytes) || 0) >= 1048576
  ? (bytes / 1048576).toFixed(1) + ' MB'
  : Math.max(1, Math.round((Number(bytes) || 0) / 1024)) + ' KB';

async function paintRoadPacks(){
  const sel = $('packPick'), cur = $('packCurrent'), hint = $('packHint');
  if(!sel) return;
  const installed = await installedPacks();
  const active = activePackId();
  const mine = installed.find(p => p.id === active) || installed[0] || null;
  cur.textContent = mine
    ? `Using ${mine.name} — ${mb(mine.bytes)}${mine.builtAt ? ', built ' + mine.builtAt : ''}`
    : 'No map downloaded.';
  $('packDrop').disabled = !mine;
  // Optimize is gated on having a district, and the ☰ nav lives outside
  // captureMain — so Settings can be opened OVER the worklist screen and closed
  // again without that screen ever re-rendering. Repaint the gate from here (the
  // one place both download and delete funnel through) or a crew that just
  // downloaded a map goes back to a button still greyed out and telling them to.
  paintOptimizeGate();

  // Installed districts always appear, even with no signal; the catalogue adds
  // the ones not yet downloaded.
  let catalogue = [];
  try { catalogue = await fetchManifest(); }
  catch { hint.textContent = navigator.onLine ? 'Could not read the district list.' : ''; }
  const byId = new Map();
  for(const p of installed) byId.set(p.id, { ...p, installed:true });
  for(const d of catalogue){
    const mine = byId.get(d.id);
    // The catalogue's numbers win for display — they describe what a download
    // would fetch — but the comparison against what is actually on the phone
    // has to happen BEFORE that spread. A district that was extended keeps its
    // id and its name, so a plain ✓ would read "already installed" forever and
    // the crew would never pick up the bigger map.
    const stale = !!mine && (String(mine.builtAt || '') !== String(d.builtAt || '')
      || Number(mine.bytes || 0) !== Number(d.bytes || 0));
    byId.set(d.id, { ...(mine || {}), ...d, installed: !!mine, stale });
  }
  const all = [...byId.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));

  sel.innerHTML = all.length
    ? all.map(d => `<option value="${attr(d.id)}"${d.id === active ? ' selected' : ''}>`
        + `${esc(d.name)} — ${mb(d.bytes)}${d.installed ? (d.stale ? ' ↻' : ' ✓') : ''}</option>`).join('')
    : '<option value="">— none published —</option>';
  if(!hint.textContent)
    hint.textContent = all.some(d => d.stale)
      ? 'A ↻ means a newer version of that district was published — download it again to get it.'
      : all.some(d => d.installed)
        ? 'A ✓ means it is already on this phone. Downloading again replaces it.'
        : 'Pick your district and download it while you have wifi.';
}

async function downloadRoadPack(){
  const sel = $('packPick'), btn = $('packGet'), hint = $('packHint');
  const id = sel && sel.value;
  if(!id){ toast('Pick a district first'); return; }
  if(!navigator.onLine){ toast('No signal — connect to wifi first'); return; }
  let entry = null;
  try { entry = (await fetchManifest()).find(d => d.id === id) || null; }
  catch { toast('Could not reach the district list'); return; }
  if(!entry){ toast('That district is no longer published'); return; }
  const label = btn.textContent;
  btn.disabled = true;
  try {
    await downloadPack(entry, ({ received, total }) => {
      btn.textContent = total
        ? `Downloading… ${Math.round(received / total * 100)}%`
        : `Downloading… ${mb(received)}`;
    });
    await setActivePack(id);
    toast(`${entry.name} ready — routes now work offline`);
  } catch(e){
    // Nothing was stored, so whatever was already installed still works.
    hint.textContent = 'Download failed — ' + (e && e.message ? e.message : 'try again on better signal') + '.';
    toast('Map download failed');
  } finally {
    btn.disabled = false; btn.textContent = label;
    paintRoadPacks();
  }
}

async function deleteRoadPack(){
  const installed = await installedPacks();
  const mine = installed.find(p => p.id === activePackId()) || installed[0];
  if(!mine) return;
  if(!confirm(`Delete the ${mine.name} map (${mb(mine.bytes)})?\n\n🧭 Optimize stops working on this phone until you download one again.`)) return;
  await deletePack(mine.id);
  toast('Map deleted');
  paintRoadPacks();
}

async function refreshAppShell(){
  const btn = $('refreshApp'), el = $('appVersionHint');
  if(!('serviceWorker' in navigator) || !navigator.serviceWorker.controller){
    toast('Update only works in the installed app'); return;
  }
  if(!navigator.onLine){ toast('No signal — connect first'); return; }
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Updating…';
  try {
    const reg = await navigator.serviceWorker.ready;
    // Pull a fresh sw.js first, so a SHELL that gained files is picked up.
    await reg.update().catch(()=>{});
    await swSettled(reg);
    const res = await swAsk(reg, { type:'REFRESH_SHELL' }, {
      onProgress: m => { if(el) el.textContent = `Updating… ${m.done}/${m.total}`; }
    });
    const failed = (res.failed || []).length;
    store.set('shellRefreshed', Date.now());
    toast(failed
      ? `Updated ${res.refreshed}/${res.total} — kept the old copy for ${failed}`
      : `Updated ✓ — ${res.refreshed} files`);
    setTimeout(() => location.reload(), failed ? 1800 : 900);
  } catch(e) {
    // Nothing was deleted, so the previous shell is still cached and working.
    btn.disabled = false; btn.textContent = label;
    paintVersionHint();
    toast('Update failed — nothing changed');
  }
}

function closeSheets(){ document.querySelectorAll('.sheet').forEach(s=>s.classList.add('hide')); }
for(const title of document.querySelectorAll('#eodSheet h2,#todaySheet h2')){
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'mini'; close.textContent = 'Close';
  close.onclick = closeSheets;
  title.appendChild(close);
}
// Tap the dimmed area around the card to dismiss — but only when the gesture STARTED
// there. A `.sheet` is a full-viewport, bottom-anchored backdrop with the card floating
// on it, so anything that changes the card's height re-aims a tap already in flight at
// the backdrop, and the click-target test alone read that as "dismiss". That is how the
// End-of-day sheet closed itself the moment a slow `day`/`idle` response rebuilt the
// list under the installer's finger — every sheet at once, mid-review, with no
// confirmation. Requiring the pointerdown makes a reflow unable to fake the gesture.
document.querySelectorAll('.sheet').forEach(s => {
  let downOnBackdrop = false;
  s.addEventListener('pointerdown', e => { downOnBackdrop = (e.target === s); });
  s.addEventListener('click', e => {
    const started = downOnBackdrop;
    downOnBackdrop = false;                   // one click per press, never a stale true
    if(e.target === s && started) closeSheets();
  });
});

// ── nav dropdown ──────────────────────────────────────────────────────────────
$('navBtn').onclick = e => { e.stopPropagation(); $('navMenu').classList.toggle('hide'); };
document.addEventListener('click', () => { const m=$('navMenu'); if(m) m.classList.add('hide'); });
$('navWorklist').onclick = () => { $('navMenu').classList.add('hide'); openWorklist(); };
$('navRecent').onclick    = () => { $('navMenu').classList.add('hide'); openRecent(); };
$('navTuning').onclick    = () => { $('navMenu').classList.add('hide'); openTuning(); };
$('navSettings').onclick  = () => { $('navMenu').classList.add('hide'); openSheet('settingsSheet'); };
$('navHelp').onclick      = () => { window.location.href = 'help.html'; };

$('refreshApp').onclick = refreshAppShell;
$('packGet').onclick    = downloadRoadPack;
$('packDrop').onclick   = deleteRoadPack;
// Picking a district that is already downloaded switches to it (and repaints so the
// "Using…" line, Delete button and Optimize gate follow). Picking one that isn't
// downloaded must NOT repaint: setActivePack is deliberately skipped for it (activating
// a map the app can't load is wrong), so a repaint would re-derive the selected <option>
// from the unchanged active id and snap the dropdown back — looking frozen. Leaving the
// native <select> alone keeps the crew's choice visible, which is what arms Download.
$('packPick').onchange  = async e => {
  const id = e.target.value;
  if((await installedPacks()).some(p => p.id === id)){
    await setActivePack(id);
    paintRoadPacks();
  }
};

$('saveSettings').onclick = () => {
  const c = cfg();
  const first = $('cfgFirst').value.trim();
  const last  = $('cfgLast').value.trim();
  const h     = $('cfgH').value.trim();
  if(!first || !last){ toast('Enter your first and last name'); return; }
  if(!h){ toast('Enter your employee # (H)'); return; }
  store.set('firstName', first); store.set('lastName', last);
  store.set('name', (first + ' ' + last).trim()); store.set('hNumber', h);
  // Register (or refresh) this person in the crew so an admin can add them to a
  // boat team. Routed through the offline queue, so a first run with no signal
  // still saves the identity locally now and registers when back online.
  const payload = { token:c.token, action:'saveEmployee', hNumber:h, firstName:first, lastName:last };
  // Only ride subName when the pick was actually editable — a locked (team) or
  // never-loaded select must not clobber the server's copy.
  if (subEditable) {
    const sub = $('cfgSub').value.trim();
    store.set('subName', sub);
    payload.subName = sub;
    // In land mode, picking a sub also joins that sub's crew server-side
    // (joinLandCrewBySub). workType tells the spine which mode this save is for.
    payload.workType = workMode();
  }
  // Home address (optional, this device only) — pin it now so Optimize route
  // can end the day heading toward home. Saved offline (or a miss): the text
  // is kept and the worklist screen re-tries the lookup at optimize time.
  const homeAddr = $('cfgHome').value.trim();
  if (homeAddr !== (store.get('homeAddress') || '')) {
    store.set('homeAddress', homeAddr);
    store.set('homeLat', ''); store.set('homeLng', ''); store.set('homeLabel', '');
    if (homeAddr && navigator.onLine) {
      geocodeOne(homeAddr, null).then(hit => {
        if (hit && !hit.ambig) {
          store.set('homeLat', String(hit.lat)); store.set('homeLng', String(hit.lng));
          store.set('homeLabel', hit.label || homeAddr);
          toast('Home pin set ✓');
        } else {
          toast(hit ? 'Home matches several places — add the town to the address'
                    : 'Couldn’t place home — routes will start at your first order');
        }
        paintHomeHint();
      });
    }
  }
  enqueue(payload);
  closeSheets(); toast('Saved ✓');
};

// When signal returns: flush the queue, backfill any addresses captured offline,
// and refresh the recent-days cache.
function onReconnect(){
  flush(); backfillAddresses(enqueue);
  cacheRecentDays(7).then(refreshJIndex).catch(refreshJIndex);
}
window.addEventListener('online', onReconnect);
window.addEventListener('offline', paint);
// also try to sync whenever the app comes back to the foreground
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
window.addEventListener('focus', flush);
// Drain any pre-IDB localStorage queue into the durable store, then paint + sync,
// prune cache to ~a week, and (when online with a name set) backfill offline
// addresses + pre-cache the recent days so they're viewable with no signal.
migrateLegacyQueue().then(() => {
  paint(); flush(); pruneDayCache();
  // Seed the duplicate-J# index from whatever is already stored, so the check
  // works on a cold offline start; a successful pull refreshes it below.
  refreshJIndex();
  refreshTallyCache();   // so a draft log copied before any log today still has numbers
  if(store.get('name') && navigator.onLine){
    backfillAddresses(enqueue);
    cacheRecentDays(7).then(refreshJIndex).catch(()=>{});
  }
});
if(!store.get('name')) setTimeout(()=>openSheet('settingsSheet'), 400);

// Register the service worker so the app opens even with no signal.
// This only takes effect once the page is served over HTTPS (GitHub Pages,
// Netlify, Cloudflare Pages, etc.). Opened as a local file or over plain
// http it simply does nothing — the offline save-and-sync queue still works
// as long as the app is already open.
if('serviceWorker' in navigator){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
