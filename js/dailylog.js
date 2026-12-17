// ── Client-side daily-log PDF renderer ───────────────────────────────────────
// Draws the daily log on the phone (offline-capable) — a close reproduction of
// the paper template that the spine used to build via a Sheet copy + export.
// Takes a `summary` (the server's previewDailyLog/endOfDay summary when online,
// or compute/summary.js buildLocalSummary when offline) and returns a PDF Blob.
//
// Layout mirrors Code.gs setupDailyLogTemplate(): an 8-row header grid of labeled
// boxes (row 1-8), the table header, body rows (one per INSTALLED/UTI stop), and
// a totals footer. The boat header keeps the original eight columns.
//
// jsPDF ships as a UMD bundle (its ESM build isn't self-contained — it
// bare-imports @babel/runtime) exposing `window.jspdf.jsPDF`. It is ~350KB the
// page only needs at PDF time, so it is NOT a <script> tag anymore: ensureJsPDF
// injects it on demand (downloadDailyLog awaits it). The file stays in the
// service-worker SHELL, so the injected script resolves from cache offline and
// the no-signal end-of-day PDF keeps working.
import { parseLocalMs } from './time.js';
import { CATEGORIES, BREAK_CATS, TRAVEL_ADJ_CATS, CAT_LABEL, downtimeSummary } from './compute/categories.js';
import { gapNoteTimes } from './compute/gaps.js';

function getJsPDF(){
  const ns = (typeof window !== 'undefined' && window.jspdf) || (typeof self !== 'undefined' && self.jspdf);
  if(!ns || !ns.jsPDF) throw new Error('jsPDF not loaded — include js/vendor/jspdf.umd.min.js');
  return ns.jsPDF;
}

let jspdfLoading = null;
function ensureJsPDF(){
  if(typeof window !== 'undefined' && window.jspdf && window.jspdf.jsPDF) return Promise.resolve();
  if(!jspdfLoading){
    jspdfLoading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'js/vendor/jspdf.umd.min.js';
      s.onload = res;
      s.onerror = () => { jspdfLoading = null; rej(new Error('couldn’t load the PDF library')); };
      document.head.appendChild(s);
    });
  }
  return jspdfLoading;
}

const MARGIN = 21.6;                 // 0.3" like the old export
const COLW_RAW = [34, 84, 96, 168, 168, 120, 104, 76];
const HEAD_ROWS = 8;
const HROW_H = 16;                   // header grid row height
const THEAD_H = 18;                  // table header row height
const BROW_H  = 16;                  // body row height
const FOOTER_H = 20;

const GAS_HEADER = 'Gas/Propane\nCompliant?';
const TABLE_COLS = ['#','WO#','Old J #','New J # (or UTI reason)','Address','Island Name','Meter Read',GAS_HEADER,'Travel (min)'];

// Capture asks "too close?" while the paper asks "compliant?". Invert only
// explicit observations here so missing and unverified answers stay blank.
function gasCell(stop){
  return stop.gasProximity==='Y' ? 'N' : stop.gasProximity==='N' ? 'Y' : '';
}

// Header grid boxes: [col, row, colspan, rowspan, label, valueKey]. Row/col are
// 0-based into the 8×8 grid; mirrors setupDailyLogTemplate()'s merges + anchors.
const HEADER_BOXES = [
  // A/B — name / partner / captain / AM-delays free area
  [0,0,1,1,'Name:'],        [1,0,1,1,null,'installer'],
  [0,1,1,1,'Partner:'],     [1,1,1,1,null,'partner'],
  [0,2,1,1,'Captain:'],     [1,2,1,1,null,'captain'],
  [0,3,2,1,'Describe AM Delays:'],
  [0,4,2,4,null],
  // C/D — boat / date / sub / delay / departure / lunch / travel
  [2,0,1,1,'Boat Team:'],   [3,0,1,1,null,'boatTeam'],
  [2,1,1,1,'Boat Name:'],   [3,1,1,1,null,'boatName'],
  [2,2,1,1,'Date:'],        [3,2,1,1,null,'date'],
  [2,3,1,1,'Sub:'],         [3,3,1,1,null,'sub'],
  [2,4,1,1,'Delay Time:'],  [3,4,1,1,null,'delayTime'],
  [2,5,1,1,'Departure Time:'], [3,5,1,1,null,'departure'],
  [2,6,1,1,'Lunch Time:'],  [3,6,1,1,null],
  [2,7,1,1,'Travel Time:'], [3,7,1,1,null,'travelTime'],
  // E/F — launch / safety / returned / boat dispatch
  [4,0,2,1,'Launch / Body of Water:'],
  [4,1,2,1,null],
  [4,2,2,1,'Safety Concerns:'],
  [4,3,2,2,null],
  [4,5,2,1,'Returned to Land:'],
  [4,6,2,1,null,'returned'],
  [4,7,2,1,'Boat Dispatch:'],
  // G/H — weather / needed-on-teams / ride to 1st WO / boat dispatch value
  [6,0,2,1,'Weather / Wind & Direction:'],
  [6,1,2,1,null,'weather'],
  [6,2,2,1,'Needed on Boat Teams:'],
  [6,3,2,2,null],
  [6,5,2,1,'Ride to 1st WO:'],
  [6,6,2,1,null],
  [6,7,2,1,null,'boatDispatch'],
];

function locLabel(s){
  const unit = String(s.unit==null?'':s.unit).trim(), addr = String(s.address==null?'':s.address).trim();
  if(!addr) return '';
  return unit ? (unit + ' ' + addr) : addr;
}

// Shorten a display name to first name + last initial ("Christopher Martin" →
// "Christopher M") so it fits the land sheet's Name cell. Single-token names pass
// through unchanged.
function shortName(name){
  const parts = String(name==null?'':name).trim().split(/\s+/).filter(Boolean);
  if(parts.length < 2) return parts[0] || '';
  return parts[0] + ' ' + parts[parts.length - 1].charAt(0);
}

// File-name-safe installer + date, matching the old server naming.
function pdfName(s){
  const who = String(s.installer||'').replace(/[^A-Za-z0-9]+/g,'') || 'Installer';
  return who + '_' + (s.date||'') + '_DailyLog.pdf';
}

// Build the PDF and return { blob, name }. Two templates: the boat daily log
// (the original 8×8 header grid + travel column) and the land sheet (flat table
// with per-category DELAYS (MIN) columns, no travel) — picked by the summary's
// workType, which the spine and buildLocalSummary both set.
export function renderDailyLog(summary){
  const s = summary || {};
  if(s.workType === 'land') return renderLandDailyLog(s);
  const showDT = s.includeDelays !== false;

  const JsPDF = getJsPDF();
  const doc = new JsPDF({ orientation:'landscape', unit:'pt', format:'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const contentW = pageW - 2*MARGIN;
  const scale = contentW / COLW_RAW.reduce((a,b)=>a+b, 0);
  const colW = COLW_RAW.map(w => w*scale);
  const colX = []; let acc = MARGIN; colW.forEach(w => { colX.push(acc); acc += w; });
  const gridX = c => colX[c];
  const gridW = (c, cs) => { let w=0; for(let i=0;i<cs;i++) w += colW[c+i]; return w; };

  doc.setLineWidth(0.5);
  doc.setDrawColor(120);

  // Fit a string into maxW at the current font, truncating with an ellipsis.
  const fit = (txt, maxW) => {
    txt = String(txt==null?'':txt);
    if(doc.getTextWidth(txt) <= maxW) return txt;
    let t = txt;
    while(t.length > 1 && doc.getTextWidth(t+'…') > maxW) t = t.slice(0, -1);
    return t + '…';
  };
  // Draw text inside a box with padding + alignment + vertical centering.
  const put = (x, y, w, h, txt, opt) => {
    opt = opt || {};
    if(txt==null || txt==='') return;
    doc.setFont('helvetica', opt.bold ? 'bold' : 'normal');
    doc.setFontSize(opt.size || 9);
    const pad = opt.pad==null ? 3 : opt.pad;
    const t = fit(txt, w - 2*pad);
    const ty = y + h/2 + (opt.size||9)*0.34;   // rough vertical centre
    if(opt.align === 'center') doc.text(t, x + w/2, ty, { align:'center' });
    else doc.text(t, x + pad, ty);
  };

  // ── header grid ────────────────────────────────────────────────────────────
  const headTop = MARGIN;
  const values = {
    installer: s.installer || '', partner: s.partner || '', captain: s.captain || '',
    boatTeam: s.boatTeam || '', boatName: s.boatName || '', date: s.date || '', sub: s.sub || '',
    departure: s.departure || '', returned: s.returned || '', weather: s.weather || '',
    delayTime:    showDT ? num(s.downtimeTotalMin) : '',
    travelTime:   showDT ? num(travelColSum(s)) : '',
    boatDispatch: showDT ? num(s.boatDispatchMin) : '',
  };
  HEADER_BOXES.forEach(b => {
    const [c, r, cs, rs, label, vkey] = b;
    const x = gridX(c), y = headTop + r*HROW_H, w = gridW(c, cs), h = rs*HROW_H;
    doc.rect(x, y, w, h);
    if(label) put(x, y, w, HROW_H, label, { bold:true, size:7, pad:3 });
    if(vkey)  put(x, y, w, h, values[vkey], { size:9, pad:4 });
  });

  // Split the spare width of Island Name in the body only. The paper header
  // grid and footer still use the original eight columns.
  const bodyW = [...colW.slice(0,5), colW[5]-55, colW[6], 55, colW[7]];
  const bodyX = [];
  let bx = MARGIN;
  for(const width of bodyW){ bodyX.push(bx); bx += width; }

  // ── table header ─────────────────────────────────────────────────────────
  let y = headTop + HEAD_ROWS*HROW_H;
  const drawTableHead = (yy) => {
    TABLE_COLS.forEach((t, i) => {
      // Re-set the fill before EVERY cell: drawing text emits `0 g` (black) which
      // becomes the current fill colour, so a single set-before-loop would leave
      // every cell after the first filled black.
      doc.setFillColor(238, 241, 245);
      doc.rect(bodyX[i], yy, bodyW[i], THEAD_H, 'FD');
      const lines = t.split('\n'), lineH = THEAD_H / lines.length;
      lines.forEach((line,j) => put(bodyX[i], yy+j*lineH, bodyW[i], lineH, line,
        { bold:true, size:7.5, align:'center' }));
    });
    return yy + THEAD_H;
  };
  y = drawTableHead(y);

  // ── body rows (installs + UTIs, like the old export) ───────────────────────
  const stops = s.stops || [];
  const editable = stops.filter(x => x.status==='INSTALLED' || x.status==='UTI');
  // Order by arrival time so the position numbers read 1..n.
  editable.sort((a, b) => (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));

  editable.forEach((x, i) => {
    if(y + BROW_H > pageH - MARGIN){            // new page → repeat the table head
      doc.addPage();
      y = drawTableHead(MARGIN);
    }
    const reads = (x.meterRead!=null && x.meterRead!=='')
      ? (String(x.meterRead) + ((x.meterReadReceived!=null && x.meterReadReceived!=='') ? (' / '+x.meterReadReceived) : ''))
      : (x.noReadReason ? 'no read' : '');
    const note4 = x.status==='UTI' ? (x.utiReason || 'UTI') : (x.newJNumber || '');
    const t = showDT && s.perStopTravel ? s.perStopTravel[x.id] : undefined;
    const travel = t==='~' ? '~' : (t==null || t===0 ? '' : String(t));
    const cells = [
      String(i+1), x.workOrderId||'', x.oldJNumber||'', note4,
      locLabel(x), '', (x.status==='INSTALLED' ? reads : ''), gasCell(x), travel
    ];
    cells.forEach((cval, ci) => {
      doc.rect(bodyX[ci], y, bodyW[ci], BROW_H);
      const center = ci===0 || ci>=6;
      put(bodyX[ci], y, bodyW[ci], BROW_H, cval, { size:8.5, align: center?'center':undefined });
    });
    y += BROW_H;
  });

  // ── footer (totals + visited / delay summary) ──────────────────────────────
  if(y + FOOTER_H > pageH - MARGIN){ doc.addPage(); y = MARGIN; }
  const installed   = stops.filter(x => x.status==='INSTALLED').length;
  const uti         = stops.filter(x => x.status==='UTI').length;
  const visited     = stops.filter(x => x.status==='VISITED').length;
  const unaccounted = stops.filter(x => x.status==='UNACCOUNTED').length;
  const done        = stops.filter(x => x.status==='DONE').length;
  const visitedTotal = visited + unaccounted + done;
  const extraCounts = visitedTotal ? ('Visited ' + visitedTotal + '  ·  ') : '';
  const dt = s.downtime || [];
  const delays = dt.filter(d => CATEGORIES.indexOf(d.category) >= 0);
  const breaks = dt.filter(d => BREAK_CATS.indexOf(d.category) >= 0);
  const misc   = dt.filter(d => TRAVEL_ADJ_CATS.indexOf(d.category) >= 0);
  const segs = ['Delays:  ' + downtimeSummary(delays)];
  if(breaks.length) segs.push('Breaks:  ' + downtimeSummary(breaks));
  if(misc.length)   segs.push('Misc Travel:  ' + downtimeSummary(misc));
  const footerText = showDT ? (extraCounts + segs.join('   ·   ')) : extraCounts.replace(/\s*·\s*$/, '');

  // Total Installed: | n | Total UTI's: | n | summary spanning the rest
  doc.rect(colX[0], y, colW[0]+colW[1], FOOTER_H);
  put(colX[0], y, colW[0]+colW[1], FOOTER_H, 'Total Installed:', { bold:true, size:7.5 });
  doc.rect(colX[2], y, colW[2], FOOTER_H);
  put(colX[2], y, colW[2], FOOTER_H, String(installed), { size:9, align:'center' });
  doc.rect(colX[3], y, colW[3], FOOTER_H);
  put(colX[3], y, colW[3], FOOTER_H, "Total UTI's:  " + uti, { bold:true, size:7.5 });
  const sx = colX[4], sw = gridW(4, 4);
  doc.rect(sx, y, sw, FOOTER_H);
  put(sx, y, sw, FOOTER_H, footerText, { size:7.5 });
  y += FOOTER_H;

  // ── notes (fills the blank space below the table) ──────────────────────────
  drawNotesBlock(doc, MARGIN, y, contentW, pageH, collectNotes(s));

  return { blob: doc.output('blob'), name: pdfName(s) };
}

// ── land daily log ───────────────────────────────────────────────────────────
// Reproduces the land crew's paper sheet: a header strip (Name / Date / Sign /
// Weather), one row per INSTALLED/UTI work order with its delay minutes spread
// across per-category DELAYS (MIN) columns, and a totals row summing each
// category. Travel time never prints here — it's tracked on the backend
// (Timing/Tracker) only. The delay columns are the 10 delay CATEGORIES in the
// paper sheet's order (the sheet's unlabeled spare column carries Other).
const LAND_DELAY_COLS = [
  'NEXT_GEN','CELL_SIGNAL','BAD_WEATHER','WAREHOUSE','TOOLS_MATERIAL',
  'DISPATCH','TRUCK_ISSUES','ASSIST','OTHER','URGENT_EER'
];
const LAND_DELAY_LABELS = {
  NEXT_GEN:'Next\nGen', CELL_SIGNAL:'Cell\nSignal', BAD_WEATHER:'Bad\nWeather',
  WAREHOUSE:'Ware-\nhouse', TOOLS_MATERIAL:'Tools\nMat.', DISPATCH:'Dis-\npatch',
  TRUCK_ISSUES:'Truck\nIssues', ASSIST:'Assist.', OTHER:'Other', URGENT_EER:'Urgent\nEER'
};
// Width proportions: 7 identity columns + 10 delay columns (scaled to the page).
const LAND_COLW_RAW = [52, 35, 122, 72, 96, 50, 34].concat(LAND_DELAY_COLS.map(() => 33));
// Same, when summary.showOldJ === true adds the optional Old J# identity column:
// House / Address and Meter Read / Notes give up width to make room for it.
const LAND_OLDJ_COLW_RAW = [52, 35, 96, 70, 68, 86, 50, 34].concat(LAND_DELAY_COLS.map(() => 33));
const LAND_HEAD_H  = 24;   // Name/Date/Sign/Weather strip + DELAYS (MIN) title
const LAND_THEAD_H = 24;   // column-label row (two-line delay labels)
const LAND_ROW_H   = 16;
const LAND_TOTAL_H = 18;

const isDelay = c => CATEGORIES.indexOf(c) >= 0;
const catOf = d => String(d.category||'OTHER').toUpperCase();
const normWO = v => String(v==null?'':v).trim().toUpperCase();

// The lines under the totals row: delay minutes on no WO#, split by where they were
// entered. End of day's two no-order cards save under a fixed gap key (EDGE_BEFORE /
// EDGE_AFTER in pages/capture.js); anything else with no WO# was added on its own.
// A line with nothing on it is left out. Exported for unit testing.
export function untiedLines(downtime){
  const groups = [['Before first work order', {}], ['After last work order', {}], ['Not tied to a WO#', {}]];
  (downtime || []).forEach(d => {
    const c = catOf(d), m = Number(d.minutes)||0;
    if(!isDelay(c) || !m || normWO(d.workOrderId)) return;
    const t = gapNoteTimes(d.note);
    const key = t && t[1] === t[2] ? t[1] : '';
    const sum = groups[key === '00:00' ? 0 : key === '23:59' ? 1 : 2][1];
    sum[c] = (sum[c]||0) + m;
  });
  return groups.map(([label, sum]) => {
    const parts = LAND_DELAY_COLS.filter(c => sum[c]).map(c => (CAT_LABEL[c]||c) + ' ' + sum[c]);
    return parts.length ? label + ': ' + parts.join(' · ') + ' min' : '';
  }).filter(Boolean);
}

export function renderLandDailyLog(summary){
  const s = summary || {};
  const showOldJ = s.showOldJ === true;   // print the extra Old J# column
  const JsPDF = getJsPDF();
  const doc = new JsPDF({ orientation:'landscape', unit:'pt', format:'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const contentW = pageW - 2*MARGIN;
  const colwRaw = showOldJ ? LAND_OLDJ_COLW_RAW : LAND_COLW_RAW;
  const scale = contentW / colwRaw.reduce((a,b)=>a+b, 0);
  const colW = colwRaw.map(w => w*scale);
  const colX = []; let acc = MARGIN; colW.forEach(w => { colX.push(acc); acc += w; });
  const spanW = (c, n) => { let w=0; for(let i=0;i<n;i++) w += colW[c+i]; return w; };
  const DELAY0 = colwRaw.length - LAND_DELAY_COLS.length;   // first delay column index

  doc.setLineWidth(0.5);
  doc.setDrawColor(120);

  const fit = (txt, maxW) => {
    txt = String(txt==null?'':txt);
    if(doc.getTextWidth(txt) <= maxW) return txt;
    let t = txt;
    while(t.length > 1 && doc.getTextWidth(t+'…') > maxW) t = t.slice(0, -1);
    return t + '…';
  };
  const put = (x, y, w, h, txt, opt) => {
    opt = opt || {};
    if(txt==null || txt==='') return;
    doc.setFont('helvetica', opt.bold ? 'bold' : 'normal');
    doc.setFontSize(opt.size || 9);
    const pad = opt.pad==null ? 3 : opt.pad;
    const lines = String(txt).split('\n');
    const lh = (opt.size||9) * 1.08;
    const ty0 = y + h/2 + (opt.size||9)*0.34 - (lines.length-1)*lh/2;
    lines.forEach((ln, i) => {
      const t = fit(ln, w - 2*pad);
      if(opt.align === 'center') doc.text(t, x + w/2, ty0 + i*lh, { align:'center' });
      else doc.text(t, x + pad, ty0 + i*lh);
    });
  };

  // ── header strip: Name / Date / Start / End / Sign / Weather + DELAYS (MIN) ─
  // Land has no dock: the bookend clocks read as a plain Start / End of day.
  let y = MARGIN;
  const leftW = spanW(0, DELAY0);
  const idFields = [
    ['Name:',    shortName(s.installer)],
    ['Date:',    s.date || ''],
    ['Start:',   s.departure || ''],
    ['End:',     s.returned || ''],
    ['Sign:',    ''],
    ['Weather:', s.weather || ''],
  ];
  // Give Name and Date wider cells (they truncate at equal thirds) and let the
  // short bookend/sign/weather fields give up the room. Weights subdivide leftW.
  const idWeights = [1.5, 1.3, 0.85, 0.85, 0.7, 0.8];
  const idWSum = idWeights.reduce((a, b) => a + b, 0);
  let idX = MARGIN;
  idFields.forEach((f, i) => {
    const cw = leftW * idWeights[i] / idWSum;
    const x = idX; idX += cw;
    doc.setFillColor(238, 241, 245);
    doc.rect(x, y, cw, LAND_HEAD_H, 'FD');
    put(x, y, cw, LAND_HEAD_H, f[0], { bold:true, size:8, pad:4 });
    doc.setFont('helvetica','normal'); doc.setFontSize(8.5);
    if(f[1]) doc.text(fit(f[1], cw - doc.getTextWidth(f[0]) - 14),
                      x + 6 + doc.getTextWidth(f[0]) + 3, y + LAND_HEAD_H/2 + 3);
  });
  doc.setFillColor(238, 241, 245);
  doc.rect(colX[DELAY0], y, spanW(DELAY0, LAND_DELAY_COLS.length), LAND_HEAD_H, 'FD');
  put(colX[DELAY0], y, spanW(DELAY0, LAND_DELAY_COLS.length), LAND_HEAD_H,
      'DELAYS (MIN)', { bold:true, size:9, align:'center' });
  y += LAND_HEAD_H;

  // ── column-label row (repeated on page breaks) ─────────────────────────────
  const HEAD_LABELS = ['WO#','Unit','House / Address','New J#']
    .concat(showOldJ ? ['Old J#'] : [])
    .concat(['Meter Read / Notes',GAS_HEADER,'C /\nUTI'])
    .concat(LAND_DELAY_COLS.map(c => LAND_DELAY_LABELS[c]));
  const drawTableHead = (yy) => {
    HEAD_LABELS.forEach((t, i) => {
      doc.setFillColor(238, 241, 245);   // re-set per cell — see boat renderer note
      doc.rect(colX[i], yy, colW[i], LAND_THEAD_H, 'FD');
      put(colX[i], yy, colW[i], LAND_THEAD_H, t, { bold:true, size:7, align:'center', pad:1 });
    });
    return yy + LAND_THEAD_H;
  };
  y = drawTableHead(y);

  // ── per-WO delay attribution ───────────────────────────────────────────────
  // Delay-category downtime keyed by WO#; breaks / misc travel / legacy
  // TRAVEL_TIME never print on this sheet. Rows without a WO# count in the column
  // totals and are listed under them (untiedLines).
  const byWO = {}; const colTotal = {};
  (s.downtime || []).forEach(d => {
    const c = catOf(d), m = Number(d.minutes)||0;
    if(!isDelay(c) || !m) return;
    colTotal[c] = (colTotal[c]||0) + m;
    const wo = normWO(d.workOrderId);
    if(wo){ byWO[wo] = byWO[wo] || {}; byWO[wo][c] = (byWO[wo][c]||0) + m; }
  });

  // ── body rows ──────────────────────────────────────────────────────────────
  const stops = s.stops || [];
  const editable = stops.filter(x => x.status==='INSTALLED' || x.status==='UTI');
  editable.sort((a, b) => (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0));
  const woUsed = {};   // attribute a WO's delays to its first printed row only

  editable.forEach(x => {
    if(y + LAND_ROW_H > pageH - MARGIN){
      doc.addPage();
      y = drawTableHead(MARGIN);
    }
    const reads = (x.meterRead!=null && x.meterRead!=='')
      ? (String(x.meterRead) + ((x.meterReadReceived!=null && x.meterReadReceived!=='') ? (' / '+x.meterReadReceived) : ''))
      : '';
    // Meter Read / Notes doubles as the reason cell: a UTI prints its reason,
    // an unreadable install prints why there's no read.
    const readNotes = x.status==='UTI' ? (x.utiReason || 'UTI')
                    : (reads || x.noReadReason || '');
    const wo = normWO(x.workOrderId);
    const delays = (wo && !woUsed[wo]) ? (byWO[wo] || {}) : {};
    if(wo) woUsed[wo] = true;
    const cells = [
      x.workOrderId || '', x.unit || '', x.address || '',
      x.status==='INSTALLED' ? (x.newJNumber || '') : '',
      ...(showOldJ ? [x.oldJNumber || ''] : []),
      readNotes, gasCell(x), x.status==='UTI' ? 'UTI' : 'C'
    ].concat(LAND_DELAY_COLS.map(c => delays[c] ? String(delays[c]) : ''));
    cells.forEach((cval, ci) => {
      doc.rect(colX[ci], y, colW[ci], LAND_ROW_H);
      const center = ci===1 || ci>=DELAY0-2;   // Unit, Gas/Propane, C / UTI and every delay column
      put(colX[ci], y, colW[ci], LAND_ROW_H, cval, { size:8.5, align: center?'center':undefined, pad:2 });
    });
    y += LAND_ROW_H;
  });

  // ── totals row: each delay column sums the whole day's minutes ─────────────
  if(y + LAND_TOTAL_H > pageH - MARGIN){ doc.addPage(); y = MARGIN; }
  const installed = stops.filter(x => x.status==='INSTALLED').length;
  const uti       = stops.filter(x => x.status==='UTI').length;
  // Visited count matches the boat sheet's footer: VISITED + UNACCOUNTED + DONE.
  // These stops never earn a land body row (only INSTALLED/UTI print), so the
  // totals line is where they surface.
  const visited   = stops.filter(x =>
    x.status==='VISITED' || x.status==='UNACCOUNTED' || x.status==='DONE').length;
  doc.setFillColor(238, 241, 245);
  doc.rect(colX[0], y, spanW(0, DELAY0), LAND_TOTAL_H, 'FD');
  put(colX[0], y, spanW(0, DELAY0), LAND_TOTAL_H,
      `Totals · ${installed} Install · ${uti} UTI` + (visited ? ` · ${visited} Visited` : ''),
      { bold:true, size:8.5 });
  LAND_DELAY_COLS.forEach((c, i) => {
    const ci = DELAY0 + i;
    doc.rect(colX[ci], y, colW[ci], LAND_TOTAL_H);
    put(colX[ci], y, colW[ci], LAND_TOTAL_H, colTotal[c] ? String(colTotal[c]) : '', { bold:true, size:8.5, align:'center' });
  });
  y += LAND_TOTAL_H;

  // Delay minutes that aren't attached to a WO# still count in the column
  // totals — say where they came from so the sheet reconciles at a glance.
  untiedLines(s.downtime).forEach(line => {
    if(y + 14 > pageH - MARGIN){ doc.addPage(); y = MARGIN; }
    doc.setFont('helvetica','normal'); doc.setFontSize(7.5);
    doc.text(fit(line, contentW), MARGIN + 2, y + 10);
    y += 12;
  });

  // ── notes (fills the blank space below the table) ──────────────────────────
  drawNotesBlock(doc, MARGIN, y, contentW, pageH, collectNotes(s));

  return { blob: doc.output('blob'), name: pdfName(s) };
}

// Render + trigger a download (loading jsPDF on demand first). Returns the
// file name.
export async function downloadDailyLog(summary){
  await ensureJsPDF();
  const { blob, name } = renderDailyLog(summary);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return name;
}

// ── notes block ──────────────────────────────────────────────────────────────
// Both templates draw top-down and stop after the totals row, leaving the bottom
// of the page blank. collectNotes gathers the day's free-text remarks into
// labelled lines and drawNotesBlock paints them into that blank space.
//
// The downtime `note` column is OVERLOADED: the EOD travel review writes
// `gap HH:MM–HH:MM` machine tags into it (Code.gs saveTravel) to attribute a
// deduction to a WO→WO gap. Those are not human notes, so they're skipped here.
const GAP_NOTE = /^\s*gap\s+\d/i;

// Ordered [{ label, text }] of the day's notes: end-of-day first, then the notes on the
// two no-order cards, downtime remarks, and per-stop notes (in arrival order). Exported
// for unit testing.
export function collectNotes(summary){
  const s = summary || {};
  const out = [];
  const eod = String(s.notes==null?'':s.notes).trim();
  if(eod) out.push({ label:'End of day', text: eod });
  [['Before first work order', s.beforeNote], ['After last work order', s.afterNote]].forEach(([label, v]) => {
    const text = String(v==null?'':v).trim();
    if(text) out.push({ label, text });
  });
  (s.downtime || []).forEach(d => {
    const note = String(d.note==null?'':d.note).trim();
    if(!note || GAP_NOTE.test(note)) return;      // skip gap machine-tags
    const cat = String(d.category==null?'':d.category).toUpperCase();
    const bits = [CAT_LABEL[cat] || cat || 'Downtime'];
    const wo = String(d.workOrderId==null?'':d.workOrderId).trim();
    if(wo) bits.push('WO ' + wo);
    const min = Number(d.minutes)||0; if(min) bits.push(min + ' min');
    out.push({ label: bits.join(' · '), text: note });
  });
  (s.stops || []).slice()
    .sort((a,b) => (parseLocalMs(a.timestamp)||0) - (parseLocalMs(b.timestamp)||0))
    .forEach(x => {
      const note = String(x.notes==null?'':x.notes).trim();
      if(!note) return;
      const parts = [];
      const wo = String(x.workOrderId==null?'':x.workOrderId).trim();
      if(wo) parts.push(wo);
      const loc = locLabel(x); if(loc) parts.push(loc);
      out.push({ label: parts.length ? parts.join(' · ') : 'Stop', text: note });
    });
  return out;
}

// Paint the notes starting at `y`, wrapping each remark to width `w`. A bold
// "Label: " prefix leads the first wrapped line; continuation lines hang under
// it. Page-breaks like the row loops. No-op when there are no notes.
function drawNotesBlock(doc, x, y, w, pageH, notes){
  if(!notes || !notes.length) return y;
  const HEAD_H = 16, LINE_H = 11;
  y += 10;                                          // gap under the totals row
  if(y + HEAD_H > pageH - MARGIN){ doc.addPage(); y = MARGIN; }
  doc.setFont('helvetica','bold'); doc.setFontSize(9);
  doc.text('Notes', x, y + 9);
  y += HEAD_H;
  notes.forEach(n => {
    const label = n.label ? (n.label + ':  ') : '';
    doc.setFont('helvetica','bold'); doc.setFontSize(8);
    const labelW = label ? doc.getTextWidth(label) : 0;
    doc.setFont('helvetica','normal'); doc.setFontSize(8);
    const lines = doc.splitTextToSize(String(n.text==null?'':n.text), Math.max(40, w - labelW));
    lines.forEach((ln, i) => {
      if(y + LINE_H > pageH - MARGIN){ doc.addPage(); y = MARGIN; }
      if(i === 0 && label){
        doc.setFont('helvetica','bold'); doc.setFontSize(8);
        doc.text(label, x, y + 8);
      }
      doc.setFont('helvetica','normal'); doc.setFontSize(8);
      doc.text(ln, x + labelW, y + 8);
      y += LINE_H;
    });
  });
  return y;
}

// ── small helpers ────────────────────────────────────────────────────────────
function num(v){ return (v==null || v==='') ? '' : String(v); }
// Travel Time box = sum of the per-stop Travel column actually printed — i.e. only
// the INSTALLED/UTI body rows, excluding the '~' launch — so the box reconciles
// with the column, exactly like the old Sheet export.
function travelColSum(s){
  const p = s.perStopTravel || {};
  let sum = 0;
  (s.stops || [])
    .filter(x => x.status==='INSTALLED' || x.status==='UTI')
    .forEach(x => { const v = p[x.id]; if(typeof v === 'number') sum += v; });
  return sum;
}
