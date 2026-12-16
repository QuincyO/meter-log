// ── Tiny DOM helpers shared across pages ────────────────────────────────────
export const $   = id => document.getElementById(id);
export const enc = encodeURIComponent;

// escape helpers for building result cards from stored values
export const esc  = v => String(v??'').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
export const attr = v => String(v??'').replace(/[&"<>]/g, c => ({'&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;'}[c]));

// Shared by phone review and office corrections. Missing legacy answers are
// distinct from an installer explicitly saying they couldn't verify a UTI.
export function gasSummary(s){
  if(s.status!=='INSTALLED' && s.status!=='UTI') return '';
  const answer = s.gasProximity==='Y' ? 'Yes' : s.gasProximity==='N' ? 'No'
    : s.gasProximity==='UNVERIFIED' ? 'Unable to verify' : 'Not recorded';
  return '<span class="sc-meta gas-summary">Gas/propane · <b>'+answer+'</b></span>';
}

export function bindGasEditor(status, stop){
  const label = document.createElement('label');
  label.textContent = 'Is the meter near gas or propane?';
  const select = document.createElement('select');
  select.dataset.f = 'gasProximity';
  select.innerHTML = '<option value="">Not recorded</option><option value="Y">Yes</option>'
    + '<option value="N">No</option><option value="UNVERIFIED">Unable to verify</option>';
  select.value = stop.gasProximity || '';
  label.appendChild(select);
  status.after(label);
  function sync(){
    const uti = status.value==='UTI';
    label.hidden = !uti && status.value!=='INSTALLED';
    label.classList.toggle('hide', label.hidden);
    select.options[3].disabled = select.options[3].hidden = !uti;
    if(label.hidden || (!uti && select.value==='UNVERIFIED')) select.value = '';
    // Editing an unrelated field on an old log must never force a guess.
    select.required = !label.hidden && (!!stop.gasProximity || status.value!==stop.status);
    select.options[0].textContent = select.required ? 'Choose an answer' : 'Not recorded';
  }
  status.addEventListener('change', sync);
  sync();
  return select;
}

// Toast: looks up the page's #toast element (a no-op if the page has none).
let toastTimer;
export function toast(msg){
  const t = $('toast'); if(!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ── Activity registry: transient "what the app is doing" labels ─────────────
// Silent background jobs (geocoding, PDF build, worklist sync…) push a label
// here while in flight; the status pill's paint() shows the newest one over its
// normal queue text and reverts when the job ends. Kept in this dependency-free
// leaf so any module can import begin/end without an import cycle back into
// queue.js (which owns paint and registers the change hook via onActivityChange).
let _actSeq = 0;
const _activities = new Map();   // id → label (a stack; newest wins)
const _started = new Map();      // id → start ms, for the activity log's durations
let _onActivityChange = null;
export function onActivityChange(fn){ _onActivityChange = fn; }
// A second, optional listener for the status pill's activity log
// (js/activity-log.js): {phase:'begin'|'end', id, label, ms, ok}. Fenced, so a
// logging failure can never break the job it describes.
let _onActivityEvent = null;
export function onActivityEvent(fn){ _onActivityEvent = fn; }
function emitActivity(ev){ if(_onActivityEvent) try { _onActivityEvent(ev); } catch {} }
export function activeActivity(){
  if(!_activities.size) return null;
  return [..._activities.values()].pop();   // most recently started
}
export function activeActivities(){ return [..._activities.values()]; }   // oldest first
export function beginActivity(label){
  const id = ++_actSeq;
  _activities.set(id, label);
  _started.set(id, Date.now());
  emitActivity({ phase:'begin', id, label });
  if(_onActivityChange) _onActivityChange();
  return id;
}
// `ok` is optional: withActivity passes it, direct begin/end callers may not.
export function endActivity(id, ok){
  if(id == null || !_activities.has(id)) return;
  const label = _activities.get(id);
  const ms = Date.now() - (_started.get(id) || Date.now());
  _activities.delete(id); _started.delete(id);
  emitActivity({ phase:'end', id, label, ms, ok });
  if(_onActivityChange) _onActivityChange();
}
// Ergonomic wrapper: show `label` for the lifetime of the async `fn`.
export async function withActivity(label, fn){
  const id = beginActivity(label);
  let ok = false;
  try { const r = await fn(); ok = true; return r; } finally { endActivity(id, ok); }
}
