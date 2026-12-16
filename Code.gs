/**
 * Meter Log — Apps Script Web App (the "spine")
 * ------------------------------------------------
 * Bind this to a Google Sheet (Extensions ▸ Apps Script), then deploy as a
 * Web App (Deploy ▸ New deployment ▸ Web app ▸ Execute as: Me ▸ Who has
 * access: Anyone). Copy the resulting /exec URL into your Shortcut and the
 * web form. Re-run setupSheets() once to create the tabs with headers.
 *
 * It does the deterministic work — appending stops, appending downtime,
 * editing a stop in place, and computing + appending the end-of-day total
 * row. Claude (via the Drive connector) does the formatted daily sheet and
 * summaries; it does NOT do this.
 *
 * v2 changes:
 *   • dateOf() now normalises any timestamp (Date object OR ISO string, UTC
 *     or local) to the Toronto calendar date — this is the fix for the
 *     "end of day is all zeros" bug.
 *   • New read action  ?action=lookup  — find a stop by WO# or J#.
 *   • New read action  ?action=geocode — reverse-geocode lat/lng to an
 *     address (no API key; uses the built-in Maps service).
 *   • New write action updateStop — edit a stored stop by its id.
 *   • endOfDay now stores an optional free-text note, and ?action=day also
 *     returns the day's downtime so the web form can preview totals.
 *   • New read action  ?action=pins    — every stop (with its coordinates)
 *     for the map + analytics viewer page.
 *   • New read action  ?action=tracker — all Tracker (end-of-day) rows for
 *     the viewer's trend charts.
 *
 * v3 changes (crew + boat teams):
 *   • Two new tabs: Employees (the crew, keyed on employee/"H" number) and
 *     Teams (boat teams — identifier, boat name/number, captain, members).
 *   • New read action  ?action=roster — the full crew + teams, for the
 *     teams.html admin page and the installer's name picker.
 *   • New write actions: saveEmployee / deleteEmployee / saveTeam /
 *     deleteTeam — managed entirely from teams.html.
 *   • endOfDay now accepts installerId (the H number). When present, the
 *     spine looks up the installer's boat team and auto-fills Partner,
 *     Captain, Boat Team (A/B/C…) and Boat Name on the daily-log PDF.
 */

// ── Config ───────────────────────────────────────────────────────────────
const SHARED_TOKEN = 'Bko1PP6sPFJMabph7ZF7TtZDLFqXuFOr'; // crude gate; must match the caller
const TIMEZONE     = 'America/Toronto';

// ── Admin gate ───────────────────────────────────────────────────────────
// SHARED_TOKEN is in public client source (js/config.js on GitHub Pages), so it
// only proves "this came from the app", never "this came from the owner". The
// actions below are the office pages' — crew-wide/GPS reads and roster/admin
// writes — and additionally require `adminKey` to equal the Script Property
// ADMIN_KEY, which is set by hand in the Apps Script editor and NEVER in source.
// Fails closed: no ADMIN_KEY set ⇒ nobody is admin. Everything the capture
// phone, the wo-bot and the Apple Shortcut call stays token-only — see the
// "Security note" in AGENTS.md. A NEW read that returns GPS, addresses across
// the crew, or another installer's data belongs in ADMIN_GET.
const ADMIN_GET = {
  pins: 1, tracker: 1, downtime: 1, timing: 1, boatdays: 1, dispatch: 1,
  driveTracks: 1, archived: 1, nearby: 1, avgDispatchTime: 1, adminCheck: 1
};
const ADMIN_POST = {
  restoreStop: 1, deleteEmployee: 1, saveTeam: 1, deleteTeam: 1,
  saveCaptain: 1, deleteCaptain: 1, saveSub: 1, deleteSub: 1
};
const ADMIN_MAX_FAILS = 10;     // bad keys allowed per window…
const ADMIN_LOCKOUT_S = 600;    // …before every admin key is refused for this long

function isAdmin(key) {
  const want = String(PropertiesService.getScriptProperties().getProperty('ADMIN_KEY') || '');
  if (!want) return false;                       // fail closed
  const given = String(key == null ? '' : key);
  if (!given) return false;                      // no key offered: not an attempt
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('adminFails') || 0);
  if (fails >= ADMIN_MAX_FAILS) return false;    // brute-force brake
  if (given === want) return true;
  cache.put('adminFails', String(fails + 1), ADMIN_LOCKOUT_S);
  return false;
}

// `day`/`range` with a blank installer return EVERY installer's stops (GPS
// included) — the phone always names itself, so only the office may ask blank.
function getNeedsAdmin(p) {
  if (ADMIN_GET[p.action]) return true;
  if (p.action === 'day' || p.action === 'range') return !String(p.installer || '').trim();
  return false;
}

// ── Travel / downtime tuning (field-tunable) ───────────────────────────────
// Timing is derived from the timestamps + GPS already on each stop. Walking the
// team's stops in time order, each gap between two consecutive stops is gated by
// TIME first:
//   • gap <  FLAG_GAP_MIN → travel (auto, silent; just driving between meters).
//   • gap >= FLAG_GAP_MIN → flagged at end-of-day for the installer to label.
// Distance only HINTS a flagged gap's default label: moved more than SAME_ISLAND_M
// pre-suggests "Travel Time" (a long ride); otherwise a real downtime reason.
const FLAG_GAP_MIN  = 20;   // gaps shorter than this are auto travel; ≥ this get flagged
const SAME_ISLAND_M = 500;  // a flagged gap that moved farther than this pre-suggests Travel Time

const CATEGORIES = [
  'NEXT_GEN', 'CELL_SIGNAL', 'BAD_WEATHER', 'WAREHOUSE', 'TOOLS_MATERIAL',
  'DISPATCH', 'TRUCK_ISSUES', 'ASSIST', 'URGENT_EER', 'OTHER'
];
// Allocation categories that are NOT delays — kept out of CATEGORIES so they never
// claim a Tracker per-category column. Both still subtract from a gap's WO→WO travel
// when entered at end-of-day review; they're summed onto their own daily-log lines.
const BREAK_CATS      = ['LUNCH', 'BREAK'];   // "Breaks" footer line
const TRAVEL_ADJ_CATS = ['MISC_TRAVEL'];      // "Misc Travel" footer line
// A gap allocation of any category EXCEPT legacy TRAVEL_TIME subtracts from that gap's
// travel. TRAVEL_TIME (old data) meant "the whole gap was still travel", so it must
// NOT be subtracted — this is what keeps already-closed days computing unchanged.
function isGapDeduction(cat) { return !!cat && cat !== 'TRAVEL_TIME'; }
// Maps a gap-allocation Downtime row's note (`gap HH:MM–HH:MM`, or the legacy
// `auto-detected gap …`) back to its two clock times, dash-char agnostic.
function gapNoteTimes(note) {
  return String(note == null ? '' : note).match(/gap\s+(\d{1,2}:\d{2}).+?(\d{1,2}:\d{2})/);
}

const ORIGINAL_STOP_COLUMNS = [
  'id','timestamp','installer','workOrderId','unit','address','lat','lng',
  'newJNumber','oldJNumber','meterRead','status','utiReason','notes','noReadReason','meterReadReceived',
  'requestedMeter',
  // 'boat' | 'land' — blank = boat. Last column shared before archive metadata.
  'workType'
];
// Both tabs are append-only. The archive's removal metadata predates gasProximity.
const STOP_EXTRA_COLUMNS = ['gasProximity'];
const STOPS_HEADERS = ORIGINAL_STOP_COLUMNS.concat(STOP_EXTRA_COLUMNS);
const STOPS_ARCHIVE_HEADERS = ORIGINAL_STOP_COLUMNS.concat(['removedAt','removedBy','reason'], STOP_EXTRA_COLUMNS);

function stopSheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const headers = name === 'Stops' ? STOPS_HEADERS : STOPS_ARCHIVE_HEADERS;
  const sheet = ss.getSheetByName(name);
  // First write upgrades the old tab under doPost's lock.
  return sheet && sheet.getLastColumn() >= headers.length ? sheet : ensureTab(ss, name, headers);
}

function stopGas(status, answer) {
  if (status !== 'INSTALLED' && status !== 'UTI') return '';
  if (answer === 'Y' || answer === 'N') return answer;
  return status === 'UTI' && answer === 'UNVERIFIED' ? answer : '';
}

const DOWNTIME_HEADERS = [
  'id','timestamp','installer','category','minutes','workOrderId','note',
  'workType'   // 'boat' | 'land' (appended last; blank = boat)
];
const TRACKER_HEADERS = [
  'date','installer','installed','uti','downtimeTotalMin',
  'nextGen','cellSignal','badWeather','warehouse','toolsMaterial',
  'dispatch','truckIssues','assist','urgentEer','other','weather','notes',
  // Appended after 'notes' so older sheets migrate cleanly (ensureTab fills the
  // new header cells) and existing header-keyed rows never shift. visited /
  // unaccounted are the attendance counts; autoIdleMin is the legacy derived idle
  // (kept for old rows). travelMin / delayMin are the new distance-split totals:
  // travelMin = this installer's own arrival gaps (the rides leading to their own
  // stops, incl. their own launch leg, excl. the return leg) — per-person, so it
  // reconciles with the daily-log "Travel Time" box; delayMin = same-island
  // meter-to-meter time.
  'visited','unaccounted','autoIdleMin','travelMin','delayMin',
  'workType'   // 'boat' | 'land' — the mode the day was closed in (blank = boat)
];
// Crew: one row per installer, keyed on the employee number ("H number"), so
// two people with the same name never collide. firstName/lastName are the
// display label; hNumber is the identity. subName is the installer's own
// sub-foreman pick (capture-page Settings) — used only when they're not on a
// team; a team's subName always wins.
// homeAddress + homeLat/homeLng: the installer's own home, the end-of-day
// route-bias anchor (each planned day is pulled to finish near it). Appended
// columns — geocoded lazily by the planner (see js/route.js), stored here so the
// anchor is sheet-backed and office-visible instead of a per-device pin.
const EMPLOYEES_HEADERS = ['hNumber','firstName','lastName','active','subName','homeAddress','homeLat','homeLng'];
// One row per BOAT (boatNumber, e.g. "11"). Each crew member on the boat is
// assigned a letter in memberLetters — a JSON map {hNumber: "A"} — and people
// who share a letter are partners, so member H100→"A" on boat 11 reads as team
// "11A". captainName + subName are free-text names shared across the whole boat
// (captains/subs aren't employees and move between boats); they're saved to the
// Captains/Subs lists for quick reuse.
// `type` ('boat' | 'land', blank = boat) splits boat teams from land crews: a
// land crew reuses the same shape — boatNumber holds the crew number, subName
// holds the sub foreman, captainName/boatName stay blank.
// startAddress + startLat/startLng: the crew's shared morning meet-up point. The
// route planner departs from here every day (08:00, no later than 08:30) and
// measures the drive-out to each day's first stop from it. Appended columns,
// geocoded lazily by the planner; ensureTeamsColumns() creates them on any save.
const TEAMS_HEADERS = ['id','boatNumber','boatName','captainName','subName','memberLetters','type','startAddress','startLat','startLng'];
// Quick-pick name lists that feed the team form's captain / sub dropdowns.
const CAPTAINS_HEADERS = ['name'];
const SUBS_HEADERS     = ['name'];
// Audit trail: one row per computed gap, written at end-of-day, so every Travel
// Time / Delay number on the daily log traces back to a row. `type` is Travel /
// Flagged / Launch / Return; `bucket` is travel, a downtime label, or unlabeled.
const TIMING_HEADERS = ['date','installer','fromTime','toTime','minutes','distanceM','type','bucket','workOrderId','fromStatus','toStatus'];
// One row per installer per day holding the day "bookend" clock times — Departure
// (left dock) and Returned (back to land). These anchor the daily log's Launch /
// Return legs; persisting them (the field form used to discard them) is what lets
// the back-office edit.html regenerate a correct daily log any time.
// beforeNote / afterNote are the notes on End of day's two no-order cards (saveDayNotes).
const DAYS_HEADERS = ['date','installer','departure','returned','dispatchMin','boatDispatchMin',
  'beforeNote','afterNote'];
const DAY_NOTE_KEYS = ['beforeNote', 'afterNote'];
// One row per BOAT per day — a snapshot of who crewed which boat that date, taken at
// end-of-day (Teams is otherwise current-state only, with no membership history). It's
// the historical record of daily boat teams AND the membership the viewer's boat-wide
// "log→log" metric groups by. memberLetters/memberNames are JSON copies of the team's
// {hNumber:"A"} map and the crew's display names at close time.
const BOATDAYS_HEADERS = ['date','boatNumber','boatName','captainName','subName','memberLetters','memberNames'];
// One row per dispatch request fired from the Apple Shortcut (action=dispatchRequest).
// `requestTime`+`oldJNumber` are written when the request fires; the rest are filled
// in place when a stop carrying the same oldJ is completed (see applyDispatchDowntime),
// so `matched`='Y' rows are the measured dispatch downtimes the average is built from.
const DISPATCH_HEADERS = ['id','requestTime','oldJNumber','installer','completedTime','minutes','matched'];

// Key/value summary metrics, one row per metric (keyed on `metric`). Currently
// just `avgDispatchTime` — the reconciled avg dispatch wait, refreshed by the
// hourly avgDispatchTimeJob trigger (and any editor run). Room for more later.
const METRICS_HEADERS = ['metric','value','updated'];

// Per-installer lifetime analytics, ONE row per installer keyed on the employee
// H number (name is a display label only, mirroring Worklist). Each metric is
// stored three ways in its own column group: combined (unprefixed), boat-only
// (boat* prefix), and land-only (land* prefix). Rolled up from the Tracker
// per-day rows + Days bookends (+ a lifetime Stops gap scan for avgLogMin) by
// refreshInstallerMetrics — incrementally at end-of-day and in bulk via
// backfillInstallerMetrics(). Boat/land attribution comes from the workType
// column on Tracker/Stops/Downtime; a Days (hours) row is attributed to the
// workType of that installer's Tracker row for the same date. avgPerDay/avgLogMin
// feed the route planner's target field (see js/route.js multi-day solve).
// Reshaping this tab means re-running setupSheets() once (delete an old-schema
// copy first).
const INSTALLER_METRIC_KEYS = ['daysWorked','hoursWorked','totalLogs','installs',
  'utis','visited','unaccounted','downtimeMin','avgLogMin','avgPerDay','avgPerHour'];
const INSTALLER_METRICS_HEADERS = ['hNumber','name','firstDay','lastDay']
  .concat(INSTALLER_METRIC_KEYS)                                            // combined
  .concat(INSTALLER_METRIC_KEYS.map(k => 'boat' + k[0].toUpperCase() + k.slice(1)))
  .concat(INSTALLER_METRIC_KEYS.map(k => 'land' + k[0].toUpperCase() + k.slice(1)))
  .concat(['updated'])
  // Appended as a block so an existing wide InstallerMetrics sheet upgrades
  // without shifting any of its established positional columns.
  .concat(['recent30AvgLogMin','boatRecent30AvgLogMin','landRecent30AvgLogMin'])
  // The MEASURED on-site (dwell) model behind route ETAs — a second appended
  // block, for the same reason. Until this existed the phone derived dwell as
  // `pace − 10`, where the 10 was a hardcoded guess at the typical drive between
  // stops (js/route-dwell.js). These are the same quantity measured instead:
  //   onSiteMin      hands-on minutes at a stop        (fit intercept)
  //   travelMinPerKm the installer's real travel rate  (fit slope)
  //   extraMeterMin  a 2nd/3rd meter at one address, which is far quicker
  //   onSiteSource   'gps' | 'fit' | 'pace' — how much to trust the above,
  //                  mirroring the existing paceSource convention. Blank/'pace'
  //                  means the phone falls back to exactly its old behaviour.
  .concat(['onSiteMin','boatOnSiteMin','landOnSiteMin',
           'extraMeterMin','boatExtraMeterMin','landExtraMeterMin',
           'travelMinPerKm','boatTravelMinPerKm','landTravelMinPerKm',
           'onSiteSource','boatOnSiteSource','landOnSiteSource'])
  // The day shape behind the phone's ETAs (installerDayShape): when the crew usually
  // starts and what each stop costs beyond travel and breaks. Appended last, in all
  // three mode groups, for the same reason as the blocks above.
  .concat(['usualFirstLogMin','boatUsualFirstLogMin','landUsualFirstLogMin',
           'delayPerStopMin','boatDelayPerStopMin','landDelayPerStopMin'])
  // The installer's measured pause time a day (installerDayShape): the time between
  // meters that is neither ordinary work nor a logged delay, breaks included. The
  // phone's day cards use it as the break allowance in place of a fixed 60. Appended
  // last for the same reason as the blocks above.
  .concat(['pauseMinPerDay','boatPauseMinPerDay','landPauseMinPerDay']);

// The only InstallerMetrics columns that hold a real date/time. Everything else is a
// plain number (or a short text tag), and must never carry a date format — see the
// repair in setupSheets() for what a date-formatted number actually costs.
const INSTALLER_METRICS_DATE_HEADERS = ['firstDay', 'lastDay', 'updated'];

/** 1-based InstallerMetrics columns that must NOT be date-formatted, read off the
 *  sheet's own header row. A deny-list on purpose: a number format on a text cell is
 *  a no-op, so over-reaching is harmless while a column left out is silent. */
function installerMetricsNumberCols(headers) {
  const out = [];
  headers.forEach((h, i) => {
    const name = String(h);
    if (name && INSTALLER_METRICS_DATE_HEADERS.indexOf(name) === -1) out.push(i + 1);
  });
  return out;
}

// One row per planned worklist order, keyed per installer on the employee
// H number (names can collide, H numbers can't; installer is a readable label
// filled from the roster at upload time). A flat copy of the phone's IndexedDB
// worklist record, written only by the explicit Upload button and read only by
// Download — the sheet copy is a transfer/backup medium, the phone's IndexedDB
// stays the working copy. `order` is the manual sort position, wlStatus
// 'pending'|'done', timestamps naive Toronto strings.
// `day` (appended last so older sheets migrate cleanly) is the route planner's
// multi-day cluster number (1-based; '' = unassigned) — carried through the sync
// so the phone worklist shows Day 1 / Day 2 dividers. Adding it means re-running
// setupSheets() once.
// `ignored` ('TRUE'/'') is an order the crew set aside — it stays on the list and
// on this tab (clearDoneWorklistJob only removes wlStatus 'done', so an ignored
// order is never swept) but drops out of routing, day counts and plan mode.
// The two `*Road`/`*Straight` column groups are the SAVED ROUTE VARIANTS: one
// optimize run over a road matrix produces both a road-matrix sequence and a
// straight-line sequence for the same stops, each priced in driving metres, so
// the office (and the installer) can switch between them. `order`/`day`/
// `scheduled*` remain the LIVE sequence — switching variants just copies one of
// these groups into them. legMeters* is metres driven arriving at that stop from
// the previous point in that variant (the home anchor for a day's first stop).
// legGeometry* is the OSRM-encoded polyline of that same arriving leg (the actual
// road path, fetched from OSRM /route by the desktop planner) — opaque text, so
// setupSheets pins its columns to '@' the way it does the DriveTracks polyline.
const WORKLIST_HEADERS = ['id','installer','hNumber','workOrderId','unit','address',
  'oldJNumber','wlStatus','order','createdAt','updatedAt','lat','lng','day',
  'appointmentDate','appointmentTime','lockedDate','lockedSlot',
  'scheduledDate','scheduledEta','scheduledSlot','scheduledWaitMin',
  'ignored','orderRoad','dayRoad','legMetersRoad',
  'orderStraight','dayStraight','legMetersStraight',
  'legGeometryRoad','legGeometryStraight',
  // The drive-out distance from home to each day's first stop, per variant —
  // measured on Optimize but deliberately NOT in legMeters* / the day total;
  // saved for reference (see route.js homeLegMetersFor). Appended AFTER the
  // geometry columns so the AD2:AE '@' pin above still lands on legGeometry*.
  'homeLegMetersRoad','homeLegMetersStraight',
  // The crew-start → first-stop drive-out path per variant (OSRM road polyline,
  // or a straight two-point line when OSRM has none). Drawn faintly on both maps;
  // never in any distance total. Opaque text → setupSheets pins these to '@'.
  'homeLegGeometryRoad','homeLegGeometryStraight',
  // 'TRUE' when the pin was TYPED as coordinates (an order with no address —
  // roadside equipment). The address on such a row is only the nearest house,
  // so the phone never re-geocodes it and always navigates to the pin.
  'exactPin'];
// One synchronized route-plan record per installer. Kept separate from the
// order rows so route settings do not repeat on every Worklist row.
// `routeVariant` ('road'|'straight') is which saved variant is currently live —
// the office sets it, the phone downloads it, and the installer's own switch
// rides back up on the next upload. `straightDistanceSource` says what the
// straight variant's legMeters MEAN: 'road' when it was priced against a road
// matrix (so its total is comparable with the road route's) or 'straight-line'
// when it is crow-flies, which the UI must label rather than compare.
// Appended after 'updated', not inserted: ensureTab() only fills BLANK header
// cells by position, so slotting a new name into the middle would rename nothing
// and duplicate the tail on every existing sheet.
// `dayLockDate` is the work-list lock: the date whose day 1 has been settled, blank
// when the list is open. It carries the DATE only — the membership up here is just
// the rows tagged day 1, so there is nothing else to store and no second source of
// truth for the same fact. Appended last, like every column before it.
const WORKLIST_PLANS_HEADERS = ['hNumber','routeStartDate','firstStopTime','paceMin','paceSource',
  'updated','routeVariant','straightDistanceSource','commutePull','finishBy','target','dayLockDate'];

// One row per Drive-mode driving LEG (the phone records a leg while the Drive
// screen is in front, then uploads it). `encoded` is the compressed polyline of
// {lat,lng,t,spd} points (js/drive-track.js encodeTrack); `gaps` is a JSON array
// of pause/resume anchors bracketing the background stretches the phone couldn't
// track (it loses GPS while the PWA is backgrounded, e.g. during a Google-Maps
// hand-off) — the desktop planner can OSRM-route between a pair to fill the gap.
// startTime/endTime are epoch ms; the speed columns are m/s. Appended after the
// existing tabs; see the append-not-insert rule for ensureTab().
const DRIVETRACKS_HEADERS = ['id','date','installer','workType','startTime','endTime',
  'pointCount','distanceM','driveMin','avgSpeed','maxSpeed','gaps','encoded'];

// One row per house timer — the Drive screen's Parked / Leaving buttons
// (js/site-visit.js, written by saveSiteVisit). COLLECTION ONLY: nothing reads this
// tab yet, and what the numbers mean is to be tuned once there is data (owner,
// 2026-11-27). So `minutes` is always the raw end − start, and the interpretation
// sits beside it: `driveMin` is one estimated drive leg, taken off only when the
// timer ended on a different order than it started on (the installer forgot to end
// it and drove on), and `onSiteMin` = minutes − driveMin, never below 0.
// `endedBy`: leave (the right button) | nextStart (Parked pressed at another house
// with the timer still running) | notEnded (still running the next day; endTime and
// minutes blank). `navTime` is when Navigate was first pressed on another order
// while the timer ran. The three time columns are Toronto stamps like Stops'.
// The order on a row is a hint; the stops logged inside the window are on `Stops`.
const SITEVISITS_HEADERS = ['id','date','installer','hNumber','workType','startTime','endTime',
  'minutes','startWO','startAddress','endWO','endAddress','endedBy','driveMin','driveSource',
  'onSiteMin','navTime'];

// Work orders waiting to join an installer's worklist — written by the photo bot
// (tools/wo-bot, via queueWorklistOrders), folded into `Worklist` by the
// `?action=worklist` read (claimWorklistInbox), which stamps `claimedAt`.
// A SEPARATE tab on purpose: the phone replaces its whole `Worklist` slice
// silently after every logged stop (js/worklist.js syncWorklist), so rows a bot
// appended there directly would be wiped before the installer ever downloaded.
const WORKLIST_INBOX_HEADERS = ['id','hNumber','workOrderId','source','receivedAt','claimedAt'];

// Orders the owner took off an installer's worklist from the photo bot
// (removeWorklistOrders) — one row per removed order, and it does two jobs:
//   ARCHIVE:   `row` is JSON of the details somebody typed (WORKLIST_REMOVED_DETAILS),
//              so an order that comes back gets them back (claimWorklistInbox).
//   TOMBSTONE: `worklistId` is the Worklist row id that was removed. saveWorklist
//              drops any incoming order carrying it, because a phone that has not
//              downloaded still holds the order and whole-list replaces its slice
//              after every log — without this, the next logged stop on ANY stale
//              phone puts the removed order straight back.
// Keyed on the row id, not the WO#: a restore or a hand-typed re-add gets a fresh
// id, so an old tombstone can never catch an order somebody put back on purpose.
// Route fields and polylines are deliberately not archived — they describe a
// sequence the order is no longer in, and could overflow a cell.
const WORKLIST_REMOVED_HEADERS = ['id','hNumber','worklistId','workOrderId','source',
  'removedAt','restoredAt','row'];
const WORKLIST_REMOVED_DETAILS = ['unit','address','oldJNumber','lat','lng',
  'appointmentDate','appointmentTime','ignored','exactPin'];
const WORKLIST_REMOVED_KEEP_DAYS = 30;   // swept nightly by clearDoneWorklistJob

// Fields the web form is allowed to change on an existing stop.
const STOP_EDITABLE = [
  'workOrderId','unit','address','newJNumber','oldJNumber','status','utiReason','notes','noReadReason'
];

// Run once from the editor to grant the external-request scope (weather lookup).
function grantPermissions() {
  UrlFetchApp.fetch('https://api.open-meteo.com/v1/forecast?latitude=0&longitude=0&current=temperature_2m');
}

// ── One-time setup: run this from the editor once ──────────────────────────
function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureTab(ss, 'Stops', STOPS_HEADERS);
  ensureTab(ss, 'StopsArchive', STOPS_ARCHIVE_HEADERS);
  ensureTab(ss, 'Downtime', DOWNTIME_HEADERS);
  ensureTab(ss, 'Tracker', TRACKER_HEADERS);
  ensureTab(ss, 'Employees', EMPLOYEES_HEADERS);
  ensureTab(ss, 'Teams', TEAMS_HEADERS);
  ensureTab(ss, 'Captains', CAPTAINS_HEADERS);
  ensureTab(ss, 'Subs', SUBS_HEADERS);
  ensureTab(ss, 'Timing', TIMING_HEADERS);
  ensureTab(ss, 'Days', DAYS_HEADERS);
  ensureTab(ss, 'BoatDays', BOATDAYS_HEADERS);
  ensureTab(ss, 'Dispatch', DISPATCH_HEADERS);
  ensureTab(ss, 'Metrics', METRICS_HEADERS);
  ensureTab(ss, 'InstallerMetrics', INSTALLER_METRICS_HEADERS);
  ensureTab(ss, 'Worklist', WORKLIST_HEADERS);
  ensureTab(ss, 'WorklistPlans', WORKLIST_PLANS_HEADERS);
  ensureTab(ss, 'DriveTracks', DRIVETRACKS_HEADERS);
  ensureTab(ss, 'SiteVisits', SITEVISITS_HEADERS);
  ensureWorklistInboxTab(ss);
  ensureWorklistRemovedTab(ss);
  // These values are minute counts and rates, not Sheets date serials — but a column
  // appended to a live sheet inherits the format of the one it lands beside, and the
  // one it lands beside is `updated`, a datetime. So every appended block arrives
  // date-formatted, and that is NOT cosmetic: getValues() hands back a Date for a
  // date-formatted cell (the same coercion the Days/Stops text pins below exist for),
  // so a stored 28 leaves doGet as "1900-01-27T…", Number()s to NaN in
  // js/route-dwell.js, and the phone silently keeps using the old pace guess.
  // Find the columns by header so schema additions/reordering cannot turn a fixed
  // column into one, and repair by EXCLUDING the real dates rather than by naming the
  // numeric ones: the old allow-list named the three recent-30 columns literally, was
  // never extended when the measured-dwell block was appended, and so that whole block
  // shipped broken. A number format on a text cell ('fit', an H number) is a no-op,
  // which makes over-reaching the safe direction and under-reaching the silent one.
  const installerMetrics = ss.getSheetByName('InstallerMetrics');
  const metricHeaders = installerMetrics.getRange(1, 1, 1, installerMetrics.getLastColumn())
    .getValues()[0].map(v => String(v));
  const metricDataRows = installerMetrics.getMaxRows() - 1;
  if (metricDataRows > 0) {
    // '0.##########', not '0': hoursWorked (142.5), avgPerHour (0.7) and
    // travelMinPerKm (7.2) are fractional, and an integer format displays them rounded.
    installerMetricsNumberCols(metricHeaders).forEach(col => {
      installerMetrics.getRange(2, col, metricDataRows, 1).setNumberFormat('0.##########');
    });
  }
  // Keep entered bookend times as literal text so Sheets can't coerce "08:30"
  // into a 1899-epoch time value (which then reads back as a Date and prints a
  // date instead of a clock time on the daily log).
  const days = ss.getSheetByName('Days');
  days.getRange('C2:D').setNumberFormat('@');   // departure, returned (cols 3-4)
  days.getRange('G2:H').setNumberFormat('@');   // beforeNote, afterNote (free text)
  // Same coercion bites the stop/downtime timestamps: a naive "2026-06-27 08:52:57"
  // string gets turned into a Date, which JSON serializes as UTC ("…Z"). Pin the
  // timestamp column to text so it stays the naive Toronto string it was written as.
  ss.getSheetByName('Stops').getRange('B2:B').setNumberFormat('@');     // timestamp
  ss.getSheetByName('StopsArchive').getRange('B2:B').setNumberFormat('@'); // timestamp
  ss.getSheetByName('Downtime').getRange('B2:B').setNumberFormat('@');  // timestamp
  ss.getSheetByName('Worklist').getRange('J2:K').setNumberFormat('@');  // createdAt, updatedAt
  ss.getSheetByName('Worklist').getRange('O2:Q').setNumberFormat('@');  // appointment/lock dates + time
  ss.getSheetByName('Worklist').getRange('S2:T').setNumberFormat('@');  // scheduled date + ETA
  ss.getSheetByName('Worklist').getRange('AD2:AE').setNumberFormat('@'); // legGeometry road/straight (encoded polyline)
  ss.getSheetByName('Worklist').getRange('AH2:AI').setNumberFormat('@'); // homeLegGeometry road/straight (encoded polyline)
  ss.getSheetByName('WorklistPlans').getRange('B2:C').setNumberFormat('@');
  ss.getSheetByName('WorklistPlans').getRange('J2:J').setNumberFormat('@'); // finishBy 'HH:MM' — keep as literal text
  // dayLockDate (col L) — the work-list lock. A date-formatted cell comes back from
  // getValues() as a Date, and the phone compares this string against its plan day:
  // it would fail with no error and no wrong number to notice, which is exactly the
  // silent shape AGENTS.md warns about. Text, always.
  ss.getSheetByName('WorklistPlans').getRange('L2:L').setNumberFormat('@');
  // The encoded polyline / gaps JSON are opaque text — keep Sheets from reading a
  // leading '@' or '[' as anything but a literal string. (gaps = col L, encoded = M.)
  ss.getSheetByName('DriveTracks').getRange('L2:M').setNumberFormat('@');
}

function ensureTab(ss, name, headers) {
  bustRows(name);
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(headers);
  } else {
    // Fill in any header cells added to the schema since the sheet was made
    // (e.g. Tracker 'notes', Stops 'noReadReason') without touching existing
    // labels or data. Re-run setupSheets() once to upgrade an older sheet.
    const have = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(v => String(v));
    headers.forEach((h, i) => { if (have[i] === undefined || have[i] === '') sh.getRange(1, i + 1).setValue(h); });
  }
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}

// ── POST: capture layer sends JSON here ────────────────────────────────────
function doPost(e) {
  // Serialize all writes. Apps Script web apps can run concurrently, and several
  // actions read-modify-write the sheet (upsertDayRow, saveTravel, the addStop
  // dedup). A script lock keeps those atomic. If the lock can't be had quickly we
  // return a transient error so the client's offline queue keeps the item and
  // retries (it never drops it) — see js/queue.js flush().
  // previewDailyLog is the one POST that writes nothing (buildDaySummary is a
  // pure read), so it skips the lock entirely: the phones re-request it on every
  // settled EOD edit while prefetching the Finish summary, and at quitting time
  // that traffic must not queue behind the whole crew's real writes.
  let body;
  try { body = JSON.parse(e.postData.contents); }
  catch (err) { return json({ ok: false, error: String(err) }); }
  if (body.token !== SHARED_TOKEN) return json({ ok: false, error: 'bad token' });
  if (ADMIN_POST[body.action] && !isAdmin(body.adminKey))
    return json({ ok: false, error: 'admin required' });
  if (body.action === 'previewDailyLog') {
    try { return json(previewDailyLog(body)); }
    catch (err) { return json({ ok: false, error: String(err) }); }
  }

  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(25000)) return json({ ok: false, error: 'busy, retry' });
  } catch (e0) { /* lock service unavailable — proceed unlocked rather than block */ }
  try {
    switch (body.action) {
      case 'addStop':        return json(addStop(body));
      case 'addDowntime':    return json(addDowntime(body));
      case 'dispatchRequest':return json(dispatchRequest(body));
      case 'updateStop':     return json(updateStop(body));
      case 'archiveStop':    return json(archiveStop(body));
      case 'restoreStop':    return json(restoreStop(body));
      case 'endOfDay':       return json(endOfDay(body));
      case 'saveTravel':     return json(saveTravel(body));
      case 'saveDay':        return json(saveDay(body));
      case 'saveDayNotes':   return json(saveDayNotes(body));
      case 'saveWorklist':   return json(saveWorklist(body));
      case 'savePlan':       return json(savePlan(body));
      case 'saveDriveTrack': return json(saveDriveTrack(body));
      case 'saveSiteVisit':  return json(saveSiteVisit(body));
      case 'queueWorklistOrders': return json(queueWorklistOrders(body));
      case 'removeWorklistOrders': return json(removeWorklistOrders(body));
      case 'saveEmployee':   return json(saveEmployee(body));
      case 'deleteEmployee': return json(deleteEmployee(body));
      case 'saveTeam':       return json(saveTeam(body));
      case 'deleteTeam':     return json(deleteTeam(body));
      case 'saveCaptain':    return json(saveName('Captains', body.name));
      case 'deleteCaptain':  return json(deleteName('Captains', body.name));
      case 'saveSub':        return json(saveName('Subs', body.name));
      case 'deleteSub':      return json(deleteName('Subs', body.name));
      default:               return json({ ok: false, error: 'unknown action' });
    }
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e1) {}
  }
}

// ── GET: read-side for the map / lookup / "is this done?" check ───────────
function doGet(e) {
  const p = e.parameter || {};
  if (p.token !== SHARED_TOKEN) return json({ ok: false, error: 'bad token' });
  if (getNeedsAdmin(p) && !isAdmin(p.adminKey)) return json({ ok: false, error: 'admin required' });
  // The office pages' login box: reaching this line means the key was accepted.
  if (p.action === 'adminCheck') return json({ ok: true });

  if (p.action === 'nearby') {
    return json(nearby(parseFloat(p.lat), parseFloat(p.lng),
                        p.radiusM ? parseFloat(p.radiusM) : 150));
  }
  if (p.action === 'day') {
    const date = p.date || today();
    // `day` (bookend times) + `closed` (a Tracker row already exists) let edit.html
    // pre-fill the Departure/Returned inputs and show whether the day is closed.
    // `boatMeta` (team header + whole-boat dispatch) seeds the offline daily-log
    // cache on a fresh load, when installerId is supplied (collision-safe by H#).
    return json({ ok: true,
                  stops: stopsFor(p.installer, date),
                  downtime: downtimeFor(p.installer, date),
                  day: dayMeta(p.installer, date),
                  boatMeta: p.installerId ? boatMetaFor(p.installerId, date) : null,
                  closed: dayClosed(p.installer, date) });
  }
  if (p.action === 'range') {
    // One installer's stops + downtime across a date window, grouped by day, in a
    // single call — feeds the phone's offline "recent days" cache (≤ ~a week) so
    // it isn't N separate `day` requests. boatMeta (when installerId given) lets a
    // recent-days pull seed the daily-log cache for each day too.
    const from = p.from || today();
    const to   = p.to   || today();
    const days = rangeData(p.installer, from, to);
    if (p.installerId) days.forEach(d => { d.boatMeta = boatMetaFor(p.installerId, d.date); });
    return json({ ok: true, days: days });
  }
  if (p.action === 'archived') {
    // One installer's removed (archived) stops for a date — edit.html's
    // "Removed stops" list, so a removal can be inspected and restored.
    return json({ ok: true, stops: archivedFor(p.installer, p.date || today()) });
  }
  if (p.action === 'worklist') {
    // One installer's saved planned orders, matched on H number (names can
    // collide) — the worklist Download button. Orders the photo bot queued are
    // folded in first, in this same request, so no phone push can land between
    // the claim and the read — and phones on old bytes get them with no change.
    // A failed claim must never cost the read: every Download and the Drive
    // screen's refresh go through here, and the rows simply wait for next time.
    try { claimWorklistInbox(p.hNumber); } catch (err) { console.error('claimWorklistInbox: ' + err); }
    return json({ ok: true, orders: worklistFor(p.hNumber), plan: worklistPlanFor(p.hNumber) });
  }
  if (p.action === 'lookup')  return json(lookup(p));
  if (p.action === 'geocode') return json(geocode(parseFloat(p.lat), parseFloat(p.lng)));
  // The five viewer reads accept an OPTIONAL from/to date window (yyyy-MM-dd,
  // Toronto, inclusive) so the map can pull "the last 60 days" instead of the
  // whole history every open. No params → the full tab, exactly as before.
  if (p.action === 'pins')    return json(pins(p.from, p.to));
  if (p.action === 'tracker') return json(tracker(p.from, p.to));
  if (p.action === 'downtime')return json(downtimeRows(p.from, p.to));
  if (p.action === 'timing')  return json(timing(p.from, p.to));
  if (p.action === 'boatdays')return json(boatDays(p.from, p.to));
  if (p.action === 'dispatch')return json(dispatchRows(p.from, p.to));
  if (p.action === 'driveTracks') return json(driveTracksRead(p.installer, p.from, p.to));
  // One installer's logs, delays and day times for the Audits pages. Token-only
  // (the phone calls it); auditRead refuses a blank name.
  if (p.action === 'audit') return json(auditRead(p.installer));
  if (p.action === 'myDriveTracks') return json(myDriveTracksRead(p.installer, p.hNumber, p.from, p.to));
  if (p.action === 'avgDispatchTime') return json({ ok: true, avgDispatchTime: readMetric('avgDispatchTime') });
  if (p.action === 'installerMetrics') return json({ ok: true, metrics: installerMetricsRead(p.hNumber, p.workType) });
  // Crew-wide per-site dwell history for the route ETA model — sites the crew has
  // measurably lingered at or flown through. `days` omitted/0 = the whole history,
  // which is the sensible default at this data volume.
  if (p.action === 'siteDwell') return json(crewSiteDwell(p.days ? Number(p.days) : 0));
  if (p.action === 'roster')  return json(roster());
  if (p.action === 'idle') {
    const date = p.date || today();
    const id   = String(p.installerId == null ? '' : p.installerId).trim();
    const emp  = id ? employeeByH(id) : null;
    const installer = emp ? fullName(emp) : (p.installer || '');
    // Every meter-to-meter gap (short hops included) that arrives at one of THIS
    // installer's own stops is offered for review so a break can be subtracted from any
    // of them. Gaps run on the merged boat timeline — measured from the most recent boat
    // log — so a non-first installer's first gap (from a partner's prior log) is included
    // and labellable. (The boat-first stop has no incoming gap, so its dock launch '~'
    // isn't listed; Launch/Return legs need bookend times not known when this opens.)
    const gi = installerGapStops(id, installer, date);
    const ownIds = gi.ownIds;
    const gaps = computeIdle(gi.stops).gaps
      .filter(g => (g.type === 'Travel' || g.type === 'Flagged')
                && g.toId !== '' && g.toId != null && ownIds[g.toId]);
    // Attach any already-saved allocations (gap-tagged Downtime rows) so re-opening a
    // day from either surface pre-fills what was entered.
    const dt = downtimeFor(installer, date);
    const allocFor = (a, z) => dt
      .filter(d => { const m = gapNoteTimes(d.note); return m && m[1] === a && m[2] === z; })
      .map(d => ({ id: d.id, category: d.category, minutes: Number(d.minutes) || 0 }));
    // Pre-fill the dispatch wait as an editable DISPATCH deduction on the gap that
    // arrives at the requested install — unless one's already been saved for it.
    const avg = readMetric('avgDispatchTime');
    const dispatchRows = rows('Dispatch');
    const ownStops = stopsFor(installer, date);
    const stopById = {};
    ownStops.forEach(s => { stopById[String(s.id)] = s; });
    const mapped = gaps.map(g => {
      const allocs = allocFor(g.start, g.end);
      if (!allocs.some(a => String(a.category).toUpperCase() === 'DISPATCH')) {
        const dm = dispatchSuggestMin(stopById[String(g.toId)], dispatchRows, avg);
        if (dm != null && dm > 0) allocs.push({ category: 'DISPATCH', minutes: dm });
      }
      return { start: g.start, end: g.end, idleMin: g.idleMin, toWO: g.toWO, toId: g.toId,
        distM: g.distM, suggest: g.suggest, allocations: allocs };
    });
    // Land mode: the first WO is never a WO→WO gap's arriving stop, so prepend a
    // zero-length "lead" gap on it (anchored HH:MM–HH:MM on the first stop's own
    // clock) so its downtime can be entered/round-tripped at end of day. Boat days
    // keep the first log's dock-launch leg (non-editable) untouched. Client mirror:
    // computeGapsLocal(..., land). Land is the caller's workType, else inferred
    // from the day's stops like buildDaySummary.
    const typedStop = ownStops.find(s => String(s.workType || '').trim() !== '');
    const isLand = String(p.workType || '').trim().toLowerCase() === 'land'
                || (typedStop && normWorkType(typedStop.workType) === 'land');
    if (isLand) {
      const own = ownStops
        .map(s => ({ s: s, sec: secOfDay(s.timestamp) }))
        .filter(x => x.sec != null)
        .sort((a, b) => a.sec - b.sec);
      if (own.length) {
        const f = own[0].s, hh = secToHHMM(own[0].sec);
        mapped.unshift({ start: hh, end: hh, idleMin: 0, toWO: f.workOrderId || '',
          toId: f.id, distM: null, suggest: '', allocations: allocFor(hh, hh), lead: true });
      }
      // Downtime on NO order: before the first, after the last. Two more zero-length
      // gaps, keyed on a FIXED clock so no later log, edited arrival or removed stop
      // can re-key them (saveTravel is a whole-day replace: a slot that re-keys loses
      // its rows). They arrive at no stop, so the row is saved with a blank WO#. The
      // phone tells them apart by these two keys, not by a flag, and adds them itself
      // when this list has none (js/pages/capture.js withEdgeGaps). The audit reads
      // them as before the first meter and after the last.
      const noOrder = function (t) {
        return { start: t, end: t, idleMin: 0, toWO: '', toId: '', distM: null, suggest: '',
          allocations: allocFor(t, t) };
      };
      mapped.unshift(noOrder('00:00'));
      mapped.push(noOrder('23:59'));
    }
    return json({ ok: true, gaps: mapped });
  }
  return json({ ok: true, message: 'Meter Log spine is up.' });
}

// ── Actions ────────────────────────────────────────────────────────────────
function addStop(b) {
  const sh = stopSheet('Stops');
  const id = b.id || newId();
  // Idempotency: if the client sent an id we already appended, this is a retry of
  // a write that actually succeeded (the client just never saw the response). Ack
  // it without writing a second row. Dispatch downtime already ran the first time.
  if (b.id && idExists(sh, b.id)) {
    // Idempotent retry — still refresh the boat meta so a late re-send keeps the
    // phone's offline daily-log cache current.
    const r = { ok: true, id: b.id };
    if (b.installerId) r.boatMeta = boatMetaFor(b.installerId, dateOf(b.timestamp || now()));
    return r;
  }
  b.timestamp = b.timestamp || now();   // resolve once so the Stops row, the
  // reconciled Dispatch completedTime, and applyDispatchDowntime all agree.
  const row = [
    id, b.timestamp, b.installer || '', b.workOrderId || '',
    b.unit || '', b.address || '', numOrBlank(b.lat), numOrBlank(b.lng),
    b.newJNumber || '', b.oldJNumber || '', numOrBlank(b.meterRead),
    b.status || '', b.utiReason || '', b.notes || '', b.noReadReason || '',
    numOrBlank(b.meterReadReceived),
    b.requestedMeter ? 'Y' : '',   // "Requested meter?" flag → end-of-day dispatch deduction
    normWorkType(b.workType), stopGas(b.status, b.gasProximity)
  ];

  // Duplicate detection — WARN ONLY. Nothing below may return before the append:
  // a stop is never rejected for being a duplicate, because which of the two
  // entries is wrong is the installer's call, not ours. This used to return
  // { ok:false, duplicate:true } on an exact WO#+newJ match and the phone said
  // "Entry discarded" — real field work was thrown away by it.
  //
  // Two independent checks:
  //   1. J# conflict (the main one) — the same New J# or the same Old J# on any
  //      of this installer's stops in the last J_DUP_DAYS days. Same-field only;
  //      see jConflicts() below and js/jdup.js for why cross-matching is wrong.
  //   2. The older WO#-keyed flag — same WO#, different New J# — kept because
  //      it catches a different mistake (one order, two meters).
  const jHits = jConflictsFor(b);

  let flagged = false, hist = null;
  if (b.status === 'INSTALLED' && b.workOrderId && b.newJNumber) {
    const norm = v => String(v == null ? '' : v).trim().toUpperCase();
    const history = rows('Stops').filter(r =>
      norm(r.workOrderId) === norm(b.workOrderId) && r.status === 'INSTALLED'
      && norm(r.newJNumber) !== norm(b.newJNumber)
    );
    if (history.length > 0) { flagged = true; hist = history; }
  }

  sh.appendRow(row);
  bustRows('Stops');
  // No dispatch work here — the live write stays a cheap append. A "Requested
  // meter?" stop just carries the requestedMeter flag; the dispatch wait is
  // matched and pre-filled as an editable travel deduction at end of day
  // (?action=idle → dispatchSuggestMin), and the hourly avgDispatchTime trigger
  // keeps the running average + matched Dispatch rows fresh off the hot path.
  const res = { ok: true, id: id };
  if (jHits.length) {
    res.jConflicts = jHits;
    // Legacy shape for a phone still running cached pre-jConflicts modules: it
    // renders `flagged` + `history` as the amber "New entry saved" banner, which
    // is imprecise but true and in the right direction. A current phone reads
    // jConflicts first and never falls through to it.
    flagged = true;
    hist = (hist || []).concat(jHits.map(function (h) { return h.stop; }));
  }
  if (flagged) { res.flagged = true; res.history = hist; }
  // Whole-boat dispatch + team header for the phone's offline daily-log cache.
  // One team-scoped read per log — keeps a value in cache as the crew works.
  if (b.installerId) res.boatMeta = boatMetaFor(b.installerId, dateOf(b.timestamp));
  return res;
}

// ── Duplicate J numbers ──────────────────────────────────────────────────────
// A J number is a meter serial: New J# is the meter going in, Old J# the one
// coming out. The same serial twice means a mistype or a double-log — but which
// entry is wrong is a judgement call the installer makes on site, so this only
// ever FINDS conflicts. Nothing here rejects or merges a stop.
//
// The four functions below (normalizeJ / stopDate / inWindowFrom / jConflicts)
// are a hand copy of js/jdup.js — Apps Script cannot import an ES module, and
// the phone runs the same rule locally so it can warn offline. A silent drift
// between the two would be near-invisible in the field (the phone warns and the
// spine doesn't, or the reverse), so tests/jdup-parity.test.mjs evaluates this
// source and holds both to the same output. Change one, change the other.

/** How far back a J# is considered a duplicate — this installer's own stops. */
const J_DUP_DAYS = 7;

/** Match key for a J number: trimmed, upper-cased. Also used on installer names. */
function normalizeJ(v) {
  return String(v == null ? '' : v).trim().toUpperCase();
}

/** Calendar date of a stop timestamp string ("2026-07-29 14:02:11" →
 *  "2026-07-29"); '' when it isn't a recognisable stamp. Callers hand this
 *  already-stringified timestamps (see jConflictsFor) — a Sheets Date object
 *  would not match the regex. */
function stopDate(ts) {
  const m = String(ts == null ? '' : ts).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

/** On or after `fromDate` (inclusive, "YYYY-MM-DD")? Blank = no window. A row we
 *  can't date is treated as OUTSIDE — it could never be shown to the installer
 *  as "logged on …", and a match with no date beside it is worse than a miss. */
function inWindowFrom(ts, fromDate) {
  if (!fromDate) return true;
  const d = stopDate(ts);
  return d !== '' && d >= fromDate;
}

/** Every stop sharing a J number with `candidate`, one entry per matching
 *  (stop, field) pair, in the order given. SAME-FIELD ONLY: New J# against New
 *  J#, Old J# against Old J#, never across the two — a meter installed at one
 *  house and legitimately pulled from another later carries that serial in both
 *  columns by design, and cross-matching would flag every one of those.
 *  A blank J# never matches (or every UTI would collide with every other UTI),
 *  a stop never matches itself by id, and no status is excluded.
 *  ONE carve-out: an Old J# repeated on the SAME work order is not a conflict —
 *  a UTI records the old meter's serial, the crew comes back and installs, same
 *  site, same meter, correctly. Without it every revisit would false-alarm.
 *  Two real installs on one order still surface via the New J# rule or the
 *  WO#-keyed flag; an Old J# across two DIFFERENT orders still fires. */
function jConflicts(candidate, stops, opts) {
  const o = opts || {};
  const fields = ['newJNumber', 'oldJNumber'];
  const out = [];
  if (!candidate) return out;
  const selfId = candidate.id == null ? '' : String(candidate.id);
  const who = normalizeJ(o.installer);
  const wo = normalizeJ(candidate.workOrderId);
  (stops || []).forEach(function (stop) {
    if (!stop) return;
    if (selfId && String(stop.id) === selfId) return;
    if (who && normalizeJ(stop.installer) !== who) return;
    if (!inWindowFrom(stop.timestamp, o.from)) return;
    const sameOrder = wo !== '' && normalizeJ(stop.workOrderId) === wo;
    fields.forEach(function (field) {
      if (field === 'oldJNumber' && sameOrder) return;
      const key = normalizeJ(candidate[field]);
      if (!key) return;
      if (normalizeJ(stop[field]) !== key) return;
      out.push({ stop: stop, field: field, value: key });
    });
  });
  return out;
}

/** The J# conflicts for a stop being logged, newest first, ready to ride back on
 *  the addStop response. Scoped to the same installer and the last J_DUP_DAYS
 *  days, anchored on the STOP's own date rather than "today" so a leg logged
 *  offline and synced days later is still checked against the right week.
 *  Reuses the one cached `rows('Stops')` read the WO# flag already does. */
function jConflictsFor(b) {
  if (!normalizeJ(b.newJNumber) && !normalizeJ(b.oldJNumber)) return [];
  const anchor = dateOf(b.timestamp);
  const anchorMs = new Date(anchor + 'T12:00:00Z').getTime();
  if (isNaN(anchorMs)) return [];
  const from = Utilities.formatDate(
    new Date(anchorMs - (J_DUP_DAYS - 1) * 86400000), 'UTC', 'yyyy-MM-dd');
  // Project each row to a display-safe shape: the phone renders these rows
  // verbatim in the notice banner, and a Sheets Date object stringifies as
  // "Fri Jun 19 …", which neither stopDate() nor the installer can read.
  const stops = rows('Stops').map(function (r) {
    return {
      id: r.id, workOrderId: r.workOrderId, address: r.address,
      newJNumber: r.newJNumber, oldJNumber: r.oldJNumber,
      status: r.status, installer: r.installer,
      timestamp: (r.timestamp instanceof Date)
        ? Utilities.formatDate(r.timestamp, TIMEZONE, 'yyyy-MM-dd HH:mm:ss')
        : String(r.timestamp == null ? '' : r.timestamp)
    };
  });
  const hits = jConflicts(b, stops, { from: from, installer: b.installer });
  hits.sort(function (a, c) {
    return String(c.stop.timestamp).localeCompare(String(a.stop.timestamp));
  });
  return hits.slice(0, 5);   // the installer needs the offending order, not a report
}

/** Append one Drive-mode driving leg (see DRIVETRACKS_HEADERS). Client-generated
 *  `id` makes a timed-out-but-succeeded retry idempotent, exactly like addStop —
 *  the leg rides the offline queue, so it must ack terminally on a re-send. */
function saveDriveTrack(b) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('DriveTracks') || ensureTab(ss, 'DriveTracks', DRIVETRACKS_HEADERS);
  const id = b.id || newId();
  if (b.id && idExists(sh, b.id)) return { ok: true, id: b.id, duplicate: true };
  const row = [
    id, b.date || '', b.installer || '', normWorkType(b.workType),
    numOrBlank(b.startTime), numOrBlank(b.endTime),
    numOrBlank(b.pointCount), numOrBlank(b.distanceM), numOrBlank(b.driveMin),
    numOrBlank(b.avgSpeed), numOrBlank(b.maxSpeed),
    JSON.stringify(b.gaps || []), b.encoded || ''
  ];
  sh.appendRow(row);
  bustRows('DriveTracks');
  return { ok: true, id: id };
}

/** Append one house timer (see SITEVISITS_HEADERS). It rides the offline queue
 *  like a drive leg, so every outcome is terminal: a re-sent id acks as a
 *  duplicate, and a row with nothing on it is acked and skipped rather than
 *  rejected, because a rejection would sit in the phone's queue for good. The tab
 *  makes itself on the first write. Token-only — a phone sends it. */
function saveSiteVisit(b) {
  if (!b.id || !b.startTime) return { ok: true, skipped: true };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('SiteVisits') || ensureTab(ss, 'SiteVisits', SITEVISITS_HEADERS);
  if (idExists(sh, b.id)) return { ok: true, id: b.id, duplicate: true };
  const row = [
    b.id, b.date || '', b.installer || '', b.hNumber || '', normWorkType(b.workType),
    b.startTime, b.endTime || '', numOrBlank(b.minutes),
    String(b.startWO || ''), b.startAddress || '', String(b.endWO || ''), b.endAddress || '',
    b.endedBy || '', numOrBlank(b.driveMin), b.driveSource || '',
    numOrBlank(b.onSiteMin), b.navTime || ''
  ];
  sh.appendRow(row);
  bustRows('SiteVisits');
  return { ok: true, id: b.id };
}

/** End-of-day dispatch deduction suggested for a gap's arriving install — the
 *  wait between asking dispatch for a meter and getting on it. From today's
 *  Dispatch rows (keyed on oldJ) it takes the latest request at/before the stop
 *  carrying the same oldJ: same-day → the measured minutes (install − request);
 *  cross-day → avg×1.25 (don't count the overnight hours). A stop flagged
 *  "Requested meter?" with no logged request falls back to the running average.
 *  Returns null when there's nothing to suggest. Surfaced by ?action=idle so the
 *  EOD travel review pre-fills it as an editable DISPATCH deduction. */
function dispatchSuggestMin(stop, dispatchRows, avg) {
  if (!stop) return null;
  const norm = v => String(v == null ? '' : v).trim().toUpperCase();
  const st = norm(stop.status);
  if (st !== 'INSTALLED' && st !== 'UTI') return null;
  const key = norm(stop.oldJNumber);
  const sMs = localMs(stop.timestamp);
  let best = null;   // latest request at/before the stop carrying this oldJ
  if (key && sMs != null) {
    (dispatchRows || []).forEach(r => {
      if (norm(r.oldJNumber) !== key) return;
      const rMs = localMs(r.requestTime);
      if (rMs == null || rMs > sMs) return;
      if (!best || rMs > best.ms) best = { ms: rMs, ts: r.requestTime };
    });
  }
  if (best) {
    if (dateOf(best.ts) === dateOf(stop.timestamp))
      return Math.max(0, Math.round((sMs - best.ms) / 60000));   // measured, same day
    return avg == null ? null : Math.round(avg * 1.25);          // cross-day cap
  }
  const flagged = ['Y', 'TRUE', '1'].indexOf(
    String(stop.requestedMeter == null ? '' : stop.requestedMeter).trim().toUpperCase()) !== -1;
  return (flagged && avg != null) ? avg : null;
}

function addDowntime(b) {
  if (b.category === 'OTHER' && !(b.note || '').trim())
    return { ok: false, error: 'OTHER downtime needs a note' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Downtime');
  const id = b.id || newId();
  if (b.id && idExists(sh, b.id)) return { ok: true, id: b.id };   // idempotent retry — see addStop
  sh.appendRow([
    id, b.timestamp || now(), b.installer || '',
    (b.category || 'OTHER').toUpperCase(), parseInt(b.minutes, 10) || 0,
    b.workOrderId || '', b.note || '', normWorkType(b.workType)
  ]);
  bustRows('Downtime');
  return { ok: true, id: id };
}

/** Apple Shortcut endpoint: log a pending dispatch request keyed on oldJ. The
 *  request is closed out later by applyDispatchDowntime when the matching stop
 *  is completed. Sends only a time + oldJ (no installer — match is oldJ-only). */
function dispatchRequest(b) {
  if (!b.oldJ) return { ok: false, error: 'oldJ required' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Dispatch');
  if (!sh) return { ok: false, error: 'Dispatch tab missing' };
  sh.appendRow([ newId(), b.time || now(), String(b.oldJ).trim(), '', '', '', '' ]);
  bustRows('Dispatch');
  return { ok: true };
}

/** Edit a stored stop in place, found by its id. Only STOP_EDITABLE fields
 *  (plus the numeric meterRead/lat/lng) can change; id/installer are preserved
 *  so a correction never rewrites who logged it. The clock part of `timestamp`
 *  CAN be corrected via `arrivalTime` ("HH:mm") — the calendar date is kept, so
 *  the stop never jumps days — because that time drives the daily log's per-row
 *  Travel (min) column. */
function updateStop(b) {
  if (!b.id) return { ok: false, error: 'id required' };
  const sh = stopSheet('Stops');
  const data = sh.getDataRange().getValues();
  const headers = data[0];
  const idCol = headers.indexOf('id');

  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]) === String(b.id)) {
      const row = {};
      headers.forEach((h, j) => row[h] = data[i][j]);

      STOP_EDITABLE.forEach(k => { if (k in b) row[k] = b[k] == null ? '' : b[k]; });
      if ('gasProximity' in b || 'status' in b) {
        row.gasProximity = stopGas(row.status, 'gasProximity' in b ? b.gasProximity : row.gasProximity);
      }
      if ('meterRead' in b) row.meterRead = numOrBlank(b.meterRead);
      if ('meterReadReceived' in b) row.meterReadReceived = numOrBlank(b.meterReadReceived);
      if ('lat' in b)       row.lat       = numOrBlank(b.lat);
      if ('lng' in b)       row.lng       = numOrBlank(b.lng);
      // Swap only the clock, keeping the row's existing calendar date (fall back
      // to b.date if the stamp is somehow blank). Stored as a plain local string
      // so dateOf()/secOfDay() read it back the same way now() writes it.
      if (b.arrivalTime) {
        const datePart = dateOf(row.timestamp) || b.date || today();
        row.timestamp = datePart + ' ' + b.arrivalTime + ':00';
      }

      const out = headers.map(h => row[h]);
      sh.getRange(i + 1, 1, 1, headers.length).setValues([out]);   // i is 0=header, so sheet row = i+1
      bustRows('Stops');
      return { ok: true, id: b.id };
    }
  }
  // Not in Stops — if the back office archived it, ack the edit as TERMINAL so a
  // phone's queued offline update (or backfillAddresses patch) can't wedge its
  // FIFO queue forever retrying (flush() only dequeues on a recognized ok body).
  // The edit is deliberately dropped, not applied — the archive is a frozen record.
  const arch = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('StopsArchive');
  if (arch && idExists(arch, b.id)) return { ok: true, id: b.id, archived: true };
  return { ok: false, error: 'id not found' };
}

/** Move a Stops row to StopsArchive — the "remove from the log" action. Never a
 *  hard delete: the archive copy is appended BEFORE the source row is deleted, so
 *  a crash mid-way duplicates (converged by the idExists guard on retry) rather
 *  than loses data. Idempotent on id, and every outcome is TERMINAL ({ok:true})
 *  so a phone's offline queue always drains — an id found nowhere means the
 *  removal already happened (or there's nothing to remove), not "retry forever".
 *  If the stop's day was already closed, its Tracker/Timing rows are rebuilt
 *  from the surviving stops (regenerateDayRows). */
function archiveStop(b) {
  if (!b.id) return { ok: false, error: 'id required' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Stops');
  const arch = stopSheet('StopsArchive');
  const data = sh.getDataRange().getValues();
  const headers = data[0];
  const idCol = headers.indexOf('id');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]) === String(b.id)) {
      const row = {};
      headers.forEach((h, j) => row[h] = data[i][j]);
      // Archive first (skip if a crashed prior attempt already appended it).
      if (!idExists(arch, b.id)) {
        Object.assign(row, { removedAt:now(), removedBy:b.removedBy || '', reason:b.reason || '' });
        arch.appendRow(STOPS_ARCHIVE_HEADERS.map(h => (h in row) ? row[h] : ''));
      }
      bustRows('StopsArchive');
      sh.deleteRow(i + 1);          // i is 0=header, so sheet row = i+1
      bustRows('Stops');

      // Closed day → rebuild its Tracker/Timing from what's left. Installer +
      // date come from the found row (authoritative), not the client.
      const installer = String(row.installer == null ? '' : row.installer).trim();
      const date = dateOf(row.timestamp) || b.date || today();
      let regenerated = false;
      if (installer && dayClosed(installer, date)) {
        regenerateDayRows(date, installer, b.installerId);
        regenerated = true;
      }
      return { ok: true, id: b.id, archived: true, regenerated: regenerated };
    }
  }
  // Not in Stops: a retry of a removal that already succeeded, or nothing to do.
  if (idExists(arch, b.id)) return { ok: true, id: b.id, archived: true, alreadyArchived: true };
  return { ok: true, id: b.id, missing: true };
}

/** Move a StopsArchive row back into Stops — undo of archiveStop, triggered from
 *  edit.html's "Removed stops" list. Only the STOPS_HEADERS portion returns (the
 *  removal metadata stays behind with the deleted archive row). Same append-
 *  before-delete ordering and id idempotency as archiveStop; a closed day gets
 *  its Tracker/Timing rebuilt so the counts go back up. Online-only UI, so an
 *  unknown id is a plain error (nothing can be wedged by it). */
function restoreStop(b) {
  if (!b.id) return { ok: false, error: 'id required' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = stopSheet('Stops');
  const arch = ss.getSheetByName('StopsArchive');
  if (!arch) return { ok: false, error: 'StopsArchive tab missing — run setupSheets()' };

  const data = arch.getDataRange().getValues();
  const headers = data[0];
  const idCol = headers.indexOf('id');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]) === String(b.id)) {
      const row = {};
      headers.forEach((h, j) => row[h] = data[i][j]);
      if (!idExists(sh, b.id)) {
        sh.appendRow(STOPS_HEADERS.map(h => (h in row) ? row[h] : ''));
      }
      bustRows('Stops');
      arch.deleteRow(i + 1);
      bustRows('StopsArchive');

      const installer = String(row.installer == null ? '' : row.installer).trim();
      const date = dateOf(row.timestamp) || b.date || today();
      let regenerated = false;
      if (installer && dayClosed(installer, date)) {
        regenerateDayRows(date, installer, b.installerId);
        regenerated = true;
      }
      return { ok: true, id: b.id, restored: true, regenerated: regenerated };
    }
  }
  if (idExists(sh, b.id)) return { ok: true, id: b.id, restored: true, alreadyRestored: true };
  return { ok: false, error: 'id not found' };
}

/** One installer's archived (removed) stops for a date — feeds edit.html's
 *  "Removed stops" list. Keyed the same way stopsFor is: display name + the
 *  stop timestamp's Toronto date. */
function archivedFor(installer, date) {
  // Tolerate a not-yet-created tab (code ships before setupSheets() is re-run).
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('StopsArchive')) return [];
  return rows('StopsArchive').filter(r =>
    sameName(r.installer, installer) && dateOf(r.timestamp) === date);
}

/** Find stops by work order # or J# (matches new or old J#). */
function lookup(p) {
  const norm = v => String(v == null ? '' : v).trim().toUpperCase();
  const wo = norm(p.wo), j = norm(p.j);
  if (!wo && !j) return { ok: false, error: 'provide wo or j' };

  const matches = rows('Stops').filter(r => {
    const woHit = wo && norm(r.workOrderId) === wo;
    const jHit  = j  && (norm(r.newJNumber) === j || norm(r.oldJNumber) === j);
    return woHit || jHit;
  });
  return { ok: true, matches: matches };
}

/** Reverse-geocode coordinates to a street address. Uses the built-in Maps
 *  service — no API key. The first run after adding this needs a re-auth so
 *  the Maps scope is granted; if it ever errors, the form just falls back to
 *  manual entry. */
function geocode(lat, lng) {
  try {
    if (isNaN(lat) || isNaN(lng)) return { ok: false, error: 'bad coords' };
    const res = Maps.newGeocoder().reverseGeocode(lat, lng);
    if (res && res.results && res.results.length) {
      return { ok: true, address: res.results[0].formatted_address };
    }
    return { ok: false, error: 'no result' };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Builds the full day summary for one installer (counts, team header, the
 *  distance-split travel / delay totals, the per-stop delay map, stops + the
 *  categorized downtime). Pure read — writes nothing. Shared by endOfDay (which
 *  then appends the Tracker row) and previewDailyLog (which doesn't). When an
 *  installerId (H number) is supplied, the boat team is looked up and Partner /
 *  Captain / Boat Team / Boat Name auto-fill the daily log. */
function buildDaySummary(b) {
  const installerId = String(b.installerId == null ? '' : b.installerId).trim();
  const emp  = installerId ? employeeByH(installerId) : null;
  // Prefer the crew record's canonical name so the sheet always reads the same
  // way; fall back to whatever the form sent.
  const installer = emp ? fullName(emp) : (b.installer || '');
  const date = b.date || today();
  // Bookend times come from the request, else the persisted Days row, so a daily
  // log rebuilt later (edit.html) still anchors its Launch / Return legs.
  const persisted = dayMeta(installer, date);
  const departure = b.departure || persisted.departure || '';
  const returned  = b.returned  || persisted.returned  || '';
  // The end-of-day note comes from the request. A rebuild/reprint that omits it
  // (edit.html's previewDailyLog) falls back to the persisted Tracker row so the
  // reprint carries the same note the original close saved. Guard on `!= null`,
  // not truthiness — an explicit '' during a live close (a note cleared on
  // purpose) must be respected, exactly like the bookend fallbacks above.
  const notes = b.notes != null ? b.notes
    : ((rows('Tracker').filter(r => sameName(r.installer, installer) && dateOf(r.date) === date)[0] || {}).notes || '');
  const stops = stopsFor(installer, date);
  // The installer's own printable stops (same statuses the PDF prints as rows). Travel
  // is attributed per-person: only the gaps that land on one of these count toward this
  // installer's total — so on the merged boat timeline each segment belongs to whoever
  // arrived at it (a partner who logs first "owns" the dock launch, shown as '~').
  const ownPrintableIds = {};
  stops.filter(x => x.status === 'INSTALLED' || x.status === 'UTI'
                 || x.status === 'VISITED'  || x.status === 'UNACCOUNTED')
       .forEach(x => { if (x.id != null) ownPrintableIds[x.id] = true; });
  const installed   = stops.filter(s => s.status === 'INSTALLED').length;
  const uti         = stops.filter(s => s.status === 'UTI').length;
  const visited     = stops.filter(s => s.status === 'VISITED').length;
  const unaccounted = stops.filter(s => s.status === 'UNACCOUNTED').length;

  // Downtime rows for the day, sorted into four non-overlapping buckets by category:
  //   • delays → the 10 CATEGORIES (Delay Time box + Tracker per-cat columns)
  //   • breaks → LUNCH / BREAK (own daily-log line, kept OUT of the delay total)
  //   • misc   → MISC_TRAVEL (own daily-log line)
  //   • legacy TRAVEL_TIME → counts as travel, not a delay (back-compat, no bucket)
  const dt = downtimeFor(installer, date);
  const byCat = {}; CATEGORIES.forEach(c => byCat[c] = 0);
  const byBreak = {}; BREAK_CATS.forEach(c => byBreak[c] = 0);
  let downtimeTotal = 0, breaksTotal = 0, miscTravelTotal = 0;
  dt.forEach(d => {
    const c = d.category, m = d.minutes;
    if (BREAK_CATS.indexOf(c) >= 0)            { byBreak[c] += m; breaksTotal += m; }
    else if (TRAVEL_ADJ_CATS.indexOf(c) >= 0)  { miscTravelTotal += m; }
    else if (c === 'TRAVEL_TIME')              { /* travel, not a delay */ }
    else { byCat[c] = (byCat[c] || 0) + m; downtimeTotal += m; }
  });

  // Which template the phone should render: the caller's explicit workType wins
  // (the device knows its mode); a rebuild without one (edit.html) infers it from
  // the day's stops; a day with no typed stops falls back to boat.
  const typedStop = stops.find(s => String(s.workType || '').trim() !== '');
  const workType = b.workType ? normWorkType(b.workType)
                              : (typedStop ? normWorkType(typedStop.workType) : 'boat');

  const team = installerId ? teamForEmployee(installerId) : null;
  const hdr  = teamHeader(team, installerId);
  // No team sub (un-teamed installer, or a team card without one): fall back to
  // the installer's own Settings pick so the PDF "Sub:" box still fills.
  if (!hdr.sub && emp && emp.subName) hdr.sub = String(emp.subName).trim();
  // Whole-boat dispatch downtime for the PDF (sum of every crew member's own
  // DISPATCH downtime that day). May be stale if a teammate hasn't closed yet —
  // the Days sheet (updateBoatDispatch) is the always-current source of truth.
  const boatDispatchMin = team ? boatDispatchSum(team, date) : 0;

  // Sum the per-gap deductions, keyed by the gap's two clock times (dash-char
  // agnostic), so each gap's net travel = its raw minutes minus what was subtracted
  // from it. TRAVEL_TIME is excluded (it never subtracts — see isGapDeduction).
  const gapKey = (a, z) => a + '|' + z;
  const dedByGap = {};
  dt.forEach(d => {
    if (!isGapDeduction(d.category)) return;
    const m = gapNoteTimes(d.note); if (!m) return;
    const k = gapKey(m[1], m[2]);
    dedByGap[k] = (dedByGap[k] || 0) + d.minutes;
  });

  // Per-stop Travel column + the "Travel Time:" box now show NET travel (the raw gap
  // minus the downtime subtracted from it — exactly the number saved). Gaps run on the
  // merged boat timeline: travel to a stop is measured from the most recent boat log
  // (any member, any status), so a partner's installs cap the gap — see installerGapStops.
  // `travelMinutes` (Tracker `travelMin`) is the per-person net total: only gaps that
  // land on this installer's OWN printable stops (the dock launch '~' and the row-less
  // Return leg are both excluded). This mirrors the PDF box,
  // which sums the same per-stop column. A gap with no deductions is full travel; a
  // fully-consumed gap nets to 0 (prints blank), which reproduces old whole-gap days.
  const gi = installerGapStops(installerId, installer, date);
  const timing = computeIdle(gi.stops, gi.isFirst ? departure : '', returned);
  const ownIds = gi.ownIds;
  const perStopTravel = {};
  let travelMinutes = 0;
  // Keep only the boat segments that arrive at THIS installer's own stops (plus their
  // row-less Return leg) so a partner's segments aren't written under this installer or
  // double-counted when the partner also closes their day.
  const timingRows = timing.gaps
    .filter(g => g.type === 'Return' || (g.toId !== '' && g.toId != null && ownIds[g.toId]))
    .map(g => {
      const ded = dedByGap[gapKey(g.fromHHMM, g.toHHMM)] || 0;
      const net = Math.max(0, g.minutes - ded);
      const bucket = (g.minutes > 0 && ded >= g.minutes) ? 'delay' : (ded > 0 ? 'mixed' : 'travel');
      // Launch is the dock ride → shown as '~' below, excluded from the per-stop number AND the total.
      if (g.type !== 'Launch' && g.toId !== '' && g.toId != null) perStopTravel[g.toId] = net;
      if (g.type !== 'Launch' && g.type !== 'Return' && g.toId != null && g.toId !== ''
          && ownPrintableIds[g.toId]) travelMinutes += net;
      return { fromTime: g.fromHHMM, toTime: g.toHHMM, minutes: g.minutes,
               distanceM: g.distM == null ? '' : g.distM, type: g.type, bucket: bucket, workOrderId: g.toWO,
               fromStatus: g.fromStatus, toStatus: g.toStatus };
    });
  // The boat's first log shows '~' in its Travel cell — the morning ride is tracked
  // (Timing/Days) but never a meter-to-meter number, even with no Departure time set.
  if (gi.isFirst && gi.firstId != null) perStopTravel[gi.firstId] = '~';

  return { date, installer, installerId, installed, uti, visited, unaccounted, workType,
    // PDF-only flag: when false, the phone renderer omits the delay/travel cells.
    // It never affects the Tracker/Timing writes — analytics always gets full data.
    includeDelays: b.includeDelays !== false,
    downtimeTotalMin: downtimeTotal, byCategory: byCat,
    breaksTotalMin: breaksTotal, byBreak: byBreak, miscTravelMin: miscTravelTotal,
    travelMinutes: travelMinutes, boatDispatchMin: boatDispatchMin,
    perStopTravel: perStopTravel, timingRows: timingRows, idleGaps: timing.gaps,
    notes: notes || '', weather: b.weather || '', stops, downtime: dt,
    departure: departure, returned: returned,
    beforeNote: persisted.beforeNote, afterNote: persisted.afterNote,
    partner: hdr.partner, captain: hdr.captain, sub: hdr.sub,
    boatTeam: hdr.boatTeam, boatName: hdr.boatName,
    team: team ? team.id : null };
}

/** Computes today's totals for one installer, records the Tracker + Timing rows,
 *  and returns the daily-log PDF. Idempotent on (date, installer): re-closing a
 *  day overwrites its Tracker row and replaces its Timing rows instead of
 *  duplicating, so back-office regenerates (edit.html) stay clean. The Tracker row
 *  is written before the PDF so a PDF hiccup can't block closing the day. */
function endOfDay(b) {
  // The global dispatch match (avgDispatchTime) is NOT run here — with the
  // whole crew closing near quitting time it was the single longest hold on
  // the write lock (O(Stops × Dispatch)). It now runs on an hourly time
  // trigger (avgDispatchTimeJob — install once via createAvgDispatchTrigger).
  // The dispatch wait itself was already pre-filled and saved as a gap-tagged
  // DISPATCH travel deduction during the EOD review (saveTravel), so
  // buildDaySummary tallies it like any other allocation.

  const eodId = String(b.installerId == null ? '' : b.installerId).trim();
  const s = buildDaySummary(b);

  // Persist the bookend clock times so the daily log can always be rebuilt with
  // them — the field form used to discard departure/returned after the PDF.
  if (s.departure || s.returned) {
    saveDay({ date: s.date, installer: s.installer,
              departure: s.departure, returned: s.returned });
  }

  // Snapshot this installer's boat team for the day (BoatDays). Idempotent per
  // (date, boatNumber): each crew member who closes re-upserts the same row, so it
  // ends up reflecting the whole boat. Gives the viewer's boat-wide log→log metric
  // its daily membership and a standing record of who crewed which boat.
  // A land close skips the boat bookkeeping — BoatDays snapshots and the shared
  // boat dispatch only mean something for boat crews (the viewer's boat-wide
  // metrics group by them).
  const eodTeam = (eodId && s.workType !== 'land') ? teamForEmployee(eodId) : null;
  if (eodTeam) recordBoatDay(s.date, eodTeam);

  // Recompute the boat's shared dispatch downtime and write it (+ each member's
  // own total) onto every crew member's Days row, so the backend stays in sync
  // even when teammates close at different times.
  if (eodTeam) updateBoatDispatch(s.date, eodTeam);

  writeTrackerAndTiming(s);

  // Roll this installer's lifetime metrics forward. Re-sums their Tracker/Days
  // rows (not a delta add), so a re-close never double-counts. Cheap: the tabs
  // are already memoized from buildDaySummary's reads.
  if (eodId) refreshInstallerMetrics(eodId, s.installer);

  // The PDF is rendered on the phone from this summary (offline-capable) — the
  // spine no longer builds it. Return the summary only.
  return { ok: true, summary: s };
}

/** The Tracker upsert + Timing replace for one built day summary — shared by
 *  endOfDay (closing a day) and regenerateDayRows (rebuilding a closed day after
 *  a stop is archived/restored). */
function writeTrackerAndTiming(s) {
  const byCat = s.byCategory;
  // Upsert one Tracker row per (date, installer) — overwrite in place if it's
  // already closed, else append.
  upsertDayRow('Tracker', s.date, s.installer, [
    s.date, s.installer, s.installed, s.uti, s.downtimeTotalMin,
    byCat.NEXT_GEN, byCat.CELL_SIGNAL, byCat.BAD_WEATHER, byCat.WAREHOUSE,
    byCat.TOOLS_MATERIAL, byCat.DISPATCH, byCat.TRUCK_ISSUES, byCat.ASSIST,
    byCat.URGENT_EER, byCat.OTHER, s.weather, s.notes,
    s.visited, s.unaccounted, '', s.travelMinutes, '',   // autoIdleMin + delayMin are legacy/blank
    s.workType
  ]);

  // Per-gap audit trail (one row each) so the Travel Time / Delay numbers trace.
  // Clear this day's prior rows first so a regenerate doesn't pile duplicates.
  const timingSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Timing');
  if (timingSh) {
    deleteDayRows('Timing', s.date, s.installer);
    if (s.timingRows && s.timingRows.length) {
      timingSh.getRange(timingSh.getLastRow() + 1, 1, s.timingRows.length, TIMING_HEADERS.length)
        .setValues(s.timingRows.map(r => [s.date, s.installer, r.fromTime, r.toTime,
          r.minutes, r.distanceM, r.type, r.bucket, r.workOrderId, r.fromStatus, r.toStatus]));
    }
  }
}

/** Rebuild a closed day's Tracker + Timing from the CURRENT Stops/Downtime (the
 *  same math endOfDay runs) WITHOUT the close-time side effects: no Days write,
 *  no BoatDays snapshot (that would replace the historical record of who crewed
 *  the boat that day with today's roster), no boat-dispatch recompute (archiving
 *  a stop touches no Downtime row). The existing Tracker row's weather / notes /
 *  workType are preserved — they only ride in on the original close request.
 *  installerId keeps the team-aware gap merge, but only if it actually names
 *  this installer (a mismatched/absent id falls back to solo gaps). */
function regenerateDayRows(date, installer, installerId) {
  const prev = rows('Tracker').filter(r =>
    sameName(r.installer, installer) && dateOf(r.date) === date)[0] || null;
  const id = String(installerId == null ? '' : installerId).trim();
  const emp = id ? employeeByH(id) : null;
  const idOk = (emp && sameName(fullName(emp), installer)) ? id : '';
  writeTrackerAndTiming(buildDaySummary({
    date: date, installer: installer, installerId: idOk,
    weather: prev ? prev.weather : '', notes: prev ? prev.notes : '',
    workType: prev ? prev.workType : ''
  }));
  // Keep the lifetime metrics in step with the rebuilt day (archive/restore
  // changed the counts). Resolve H from the passed id, else map the name.
  const mh = idOk || hOfName(installer);
  if (mh) refreshInstallerMetrics(mh, installer);
}

// ── Auto-closing forgotten days ────────────────────────────────────────────
// Installers forget End of day. A day with logged stops and no Tracker row has
// no totals, Timing rows or metrics, so it drops out of every report. This
// closes each such day the way reports.html's quick close does — no travel
// review — and marks it in the Tracker notes (printed on the daily-log PDF), so
// the office can see who didn't close. Run by hand once as the backfill, then
// nightly from autoCloseOpenDaysJob (install via createAutoCloseTrigger).

const AUTO_CLOSE_NOTE = 'Auto-closed (not closed out on the phone)';
// The statuses that print on the daily log (DONE is a coordinates-only marker).
const AUTO_CLOSE_STATUSES = ['INSTALLED', 'UTI', 'VISITED', 'UNACCOUNTED'];
// Apps Script kills a run at 6 minutes; stop starting new days well before.
const AUTO_CLOSE_BUDGET_MS = 4 * 60 * 1000;
// Closed days this recent are rebuilt when stops landed after the close.
const AUTO_CLOSE_RECHECK_DAYS = 7;

/** Every (date, installer) before `day` that has a printable stop and no
 *  Tracker row, oldest first. Names are trimmed and compared with sameName —
 *  the same key endOfDay writes (hOfName matches on the exact full name, so a
 *  resolved employee's canonical name IS the stop's name). */
function openDaysBefore(day) {
  const closed = {};
  rows('Tracker').forEach(r => {
    closed[dateOf(r.date) + '|' + String(r.installer == null ? '' : r.installer).trim()] = true;
  });
  const seen = {}, out = [];
  rows('Stops').forEach(r => {
    if (AUTO_CLOSE_STATUSES.indexOf(String(r.status == null ? '' : r.status).trim()) === -1) return;
    const installer = String(r.installer == null ? '' : r.installer).trim();
    const date = dateOf(r.timestamp);
    if (!installer || !/^\d{4}-\d\d-\d\d$/.test(date) || date >= day) return;
    const k = date + '|' + installer;
    if (closed[k] || seen[k]) return;
    seen[k] = true;
    out.push({ date: date, installer: installer });
  });
  return out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1
    : (a.installer < b.installer ? -1 : a.installer > b.installer ? 1 : 0));
}

/** Closed days in [since, day) whose Tracker counts no longer match their
 *  stops — a phone that was offline at the close synced its stops afterwards.
 *  Applies to hand-closed days as well as auto-closed ones. */
function staleClosedDays(day, since) {
  const out = [];
  rows('Tracker').forEach(r => {
    const date = dateOf(r.date);
    if (!(date >= since && date < day)) return;
    const installer = String(r.installer == null ? '' : r.installer).trim();
    if (!installer) return;   // stopsFor('') would match EVERY installer's stops
    const stops = stopsFor(installer, date);
    const n = st => stops.filter(s => s.status === st).length;
    const num = v => Number(v) || 0;
    if (n('INSTALLED') !== num(r.installed) || n('UTI') !== num(r.uti)
        || n('VISITED') !== num(r.visited) || n('UNACCOUNTED') !== num(r.unaccounted)) {
      out.push({ date: date, installer: installer });
    }
  });
  return out;
}

/** Close one forgotten day: the Tracker + Timing rows endOfDay writes, with the
 *  auto-close note. Deliberately NOT endOfDay itself — that also snapshots the
 *  boat's CURRENT crew into BoatDays and recomputes boat dispatch, which on a
 *  backfilled old boat day would overwrite the historical record (the same
 *  reason regenerateDayRows skips them). Bookend times come from the saved Days
 *  row and workType is inferred from the stops, both inside buildDaySummary.
 *  Metrics are refreshed by the caller, once per installer. Returns the H#. */
function autoCloseDay(date, installer) {
  const h = hOfName(installer);
  writeTrackerAndTiming(buildDaySummary({
    date: date, installer: installer, installerId: h, notes: AUTO_CLOSE_NOTE }));
  return h;
}

/** The backfill and the nightly job's body. Closes every open past day (oldest
 *  first), then rebuilds recent closed days whose stops changed after the
 *  close. Takes the script lock ONE DAY at a time so a phone's write never waits
 *  long. Stops starting new work after AUTO_CLOSE_BUDGET_MS; it is naturally
 *  resumable — a re-run finds only what is still open. A day that fails is
 *  logged and skipped (it stays open and is retried next run). Returns
 *  {closed, rebuilt, failed, remaining}. */
function autoCloseOpenDays() {
  const started = Date.now();
  const day = today();
  const since = Utilities.formatDate(
    new Date(Date.now() - AUTO_CLOSE_RECHECK_DAYS * 86400000), TIMEZONE, 'yyyy-MM-dd');
  const work = openDaysBefore(day).map(d => ({ kind: 'close', date: d.date, installer: d.installer }))
    .concat(staleClosedDays(day, since).map(d => ({ kind: 'rebuild', date: d.date, installer: d.installer })));
  const lock = LockService.getScriptLock();
  const touched = {};
  const out = { closed: [], rebuilt: [], failed: [], remaining: 0 };
  let i = 0;
  for (; i < work.length; i++) {
    if (Date.now() - started > AUTO_CLOSE_BUDGET_MS) break;
    if (!lock.tryLock(30000)) { Logger.log('autoCloseOpenDays: lock busy, stopping.'); break; }
    const w = work[i], label = w.date + ' ' + w.installer;
    try {
      if (w.kind === 'close') {
        // Re-check under the lock: a phone's own close may have landed since the scan.
        bustRows('Tracker');
        if (dayClosed(w.installer, w.date)) continue;
        const h = autoCloseDay(w.date, w.installer);
        if (h) touched[h] = w.installer;
        out.closed.push(label);
      } else {
        regenerateDayRows(w.date, w.installer, hOfName(w.installer));   // refreshes metrics itself
        out.rebuilt.push(label);
      }
    } catch (err) {
      Logger.log('autoCloseOpenDays: ' + w.kind + ' ' + label + ' failed: ' + err);
      out.failed.push(label);
    } finally { lock.releaseLock(); }
  }
  out.remaining = work.length - i;
  // Lifetime metrics once per installer, not once per day.
  Object.keys(touched).forEach(h => {
    if (!lock.tryLock(30000)) return;
    try { refreshInstallerMetrics(h, touched[h]); }
    catch (err) { Logger.log('autoCloseOpenDays: metrics for ' + h + ' failed: ' + err); }
    finally { lock.releaseLock(); }
  });
  Logger.log('autoCloseOpenDays: closed %s, rebuilt %s, failed %s, remaining %s. Closed: %s',
    out.closed.length, out.rebuilt.length, out.failed.length, out.remaining, out.closed.join('; '));
  return out;
}

/** Trigger entry point (nightly, ~midnight Toronto). */
function autoCloseOpenDaysJob() {
  try { autoCloseOpenDays(); }
  catch (err) { Logger.log('autoCloseOpenDaysJob: ' + err); }
}

/** Run once from the editor to install the nightly auto-close (fires between
 *  00:00 and 01:00 Toronto). Replaces any existing trigger for the same handler. */
function createAutoCloseTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'autoCloseOpenDaysJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('autoCloseOpenDaysJob')
    .timeBased().atHour(0).everyDays(1).inTimezone(TIMEZONE).create();
  Logger.log('Nightly autoCloseOpenDaysJob trigger installed (~midnight ' + TIMEZONE + ').');
}

/** Snapshot a boat's crew for one day into BoatDays — one row per (date, boatNumber),
 *  upserted in place so every member who closes (and any re-close) keeps it to a single
 *  current row. memberNames is the display-name list so the viewer can group stops by
 *  boat without the roster. Tolerates a not-yet-created tab (code can ship before
 *  setupSheets() adds BoatDays) so it never blocks closing the day. */
function recordBoatDay(date, team) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('BoatDays');
  if (!sh) return;
  const boatNumber = String(team.boatNumber == null ? '' : team.boatNumber).trim();
  if (!boatNumber) return;
  const names = Object.keys(team.memberLetters).map(nameOfH).filter(Boolean);
  const out = [date, boatNumber, team.boatName || '', team.captainName || '',
              team.subName || '', JSON.stringify(team.memberLetters), JSON.stringify(names)];
  const data = sh.getDataRange().getValues();
  const H = data[0]; const dCol = H.indexOf('date'), bCol = H.indexOf('boatNumber');
  for (let r = 1; r < data.length; r++) {
    if (dateOf(data[r][dCol]) === date && String(data[r][bCol]).trim() === boatNumber) {
      sh.getRange(r + 1, 1, 1, out.length).setValues([out]);
      bustRows('BoatDays');
      return;
    }
  }
  sh.appendRow(out);
  bustRows('BoatDays');
}

/** Overwrite the row matching (date, installer) in a date+installer-keyed tab
 *  (Tracker), else append. `out` is the full positional row array. */
function upsertDayRow(tab, date, installer, out) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  const data = sh.getDataRange().getValues();
  const H = data[0]; const dCol = H.indexOf('date'), iCol = H.indexOf('installer');
  for (let r = 1; r < data.length; r++) {
    if (dateOf(data[r][dCol]) === date && sameName(data[r][iCol], installer)) {
      sh.getRange(r + 1, 1, 1, out.length).setValues([out]);
      bustRows(tab);
      return;
    }
  }
  sh.appendRow(out);
  bustRows(tab);
}

/** Delete every row matching (date, installer) from a date+installer-keyed tab,
 *  bottom-up so indices stay valid. */
function deleteDayRows(tab, date, installer) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  const data = sh.getDataRange().getValues();
  const H = data[0]; const dCol = H.indexOf('date'), iCol = H.indexOf('installer');
  for (let r = data.length - 1; r >= 1; r--) {
    if (dateOf(data[r][dCol]) === date && sameName(data[r][iCol], installer)) sh.deleteRow(r + 1);
  }
  bustRows(tab);
}

/** Replaces a day's gap-allocation Downtime rows (the per-gap travel deductions —
 *  delays, breaks, misc travel a reviewer subtracted from a WO→WO gap) with the
 *  posted set, so re-reviewing a day from either surface is idempotent and never
 *  duplicates. Only gap-tagged rows (note `gap HH:MM–HH:MM`) are touched — manual
 *  downtime logged from the field form is left alone. Rows are stamped on the gap's
 *  own date so a past day edited from edit.html still reads them back. */
function saveTravel(b) {
  const date = b.date || today();
  const installerId = String(b.installerId == null ? '' : b.installerId).trim();
  const emp = installerId ? employeeByH(installerId) : null;
  const installer = emp ? fullName(emp) : (b.installer || '');
  if (!installer) return { ok: false, error: 'installer required' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Downtime');
  if (!sh) return { ok: false, error: 'Downtime tab missing' };

  // Drop this day's existing gap-tagged rows (bottom-up so indexes stay valid).
  const data = sh.getDataRange().getValues();
  const H = data[0];
  const iCol = H.indexOf('installer'), tsCol = H.indexOf('timestamp'), nCol = H.indexOf('note');
  for (let r = data.length - 1; r >= 1; r--) {
    if (sameName(data[r][iCol], installer) && dateOf(data[r][tsCol]) === date
        && gapNoteTimes(data[r][nCol])) sh.deleteRow(r + 1);
  }
  bustRows('Downtime');

  // Append the new allocations. Each carries the arriving WO + a `gap HH:MM–HH:MM`
  // note so buildDaySummary can attribute it back to the right gap.
  const allocs = (b.allocations || [])
    .filter(a => a && a.category && (parseInt(a.minutes, 10) || 0) > 0);
  if (allocs.length) {
    const ts = date + ' 12:00:00';   // anchored on the gap's date, not "now"
    sh.getRange(sh.getLastRow() + 1, 1, allocs.length, DOWNTIME_HEADERS.length).setValues(
      allocs.map(a => [ newId(), ts, installer, String(a.category).toUpperCase(),
        parseInt(a.minutes, 10) || 0, a.workOrderId || '',
        'gap ' + a.fromTime + '–' + a.toTime,
        // workType (8th col) — clients don't send it on saveTravel; blank = boat.
        b.workType ? normWorkType(b.workType) : '' ]));
    bustRows('Downtime');
  }
  return { ok: true, count: allocs.length };
}

/** Upsert the Days bookend row (one per date+installer). Reuses upsertDayRow's
 *  matching but writes only the four DAYS_HEADERS columns. */
function saveDay(b) {
  const date = b.date || today();
  const installer = b.installer || '';
  if (!installer) return { ok: false, error: 'installer required' };
  // Tolerate a not-yet-created Days tab (code can ship before setupSheets() runs)
  // so a missing tab never blocks closing the day from endOfDay.
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Days'))
    return { ok: false, error: 'Days tab missing — run setupSheets()' };
  upsertDayRow('Days', date, installer,
    [date, installer, b.departure || '', b.returned || '']);
  return { ok: true };
}

/** The notes on End of day's "Before first order" / "After last order" cards. Only the
 *  keys sent are written, so one note never blanks the other, and the bookend times
 *  are never touched: a note is saved as it is typed, hours before the day's times
 *  are, and a Days row with both times counts as hours worked. Adds its own columns to
 *  a sheet that predates them, so no setupSheets() run is needed. */
function saveDayNotes(b) {
  const installerId = String(b.installerId == null ? '' : b.installerId).trim();
  const emp = installerId ? employeeByH(installerId) : null;
  const installer = emp ? fullName(emp) : (b.installer || '');
  if (!installer) return { ok: false, error: 'installer required' };
  const fields = {};
  DAY_NOTE_KEYS.forEach(k => { if (b[k] != null) fields[k] = String(b[k]).trim(); });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const head = sh => sh ? sh.getDataRange().getValues()[0] : [];
  const missing = h => DAY_NOTE_KEYS.some(k => h.indexOf(k) < 0);
  if (missing(head(ss.getSheetByName('Days')))) {
    const sh = ensureTab(ss, 'Days', DAYS_HEADERS);
    // setDayFields drops a field whose column it cannot find: fail out loud instead,
    // so the phone keeps the note queued rather than losing it.
    if (missing(head(sh))) return { ok: false, error: 'Days note columns missing' };
    // Text, or a note like "8:30" is stored as a time.
    sh.getRange(2, DAYS_HEADERS.indexOf('beforeNote') + 1, sh.getMaxRows() - 1, DAY_NOTE_KEYS.length)
      .setNumberFormat('@');
  }
  setDayFields(b.date || today(), installer, fields);
  return { ok: true };
}

/** Worklist `order` comparator, shared by saveWorklist / worklistFor /
 *  normalizeWorklistOrders — must match the phone's sortItems() exactly.
 *  Blank/legacy order ('' from an empty cell, null from old clients) sorts
 *  last; Number('') is 0, so the blank check must be explicit. Ties break on
 *  createdAt so the sort is stable across runs (V8 Array.sort is stable). */
function wlOrd(v) { return (v === '' || v == null || isNaN(Number(v))) ? Infinity : Number(v); }
function wlCmp(a, b) {
  const d = wlOrd(a.order) - wlOrd(b.order);   // NaN when both blank → falsy → tie-break
  return d ? d : String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

/** Whole-list replace of one installer's Worklist rows — the planning page's
 *  explicit Upload button (manual only, never automatic). Keyed on the employee
 *  H number, NOT the display name — names can collide, H numbers can't (the
 *  installer column is a readable label only). Batched whole-list replace —
 *  the installer's old rows drop out of one body rewrite, so a re-upload or
 *  double-tap never duplicates and the cost stays flat regardless of list
 *  size. An empty orders array is a valid upload — it clears the installer's
 *  saved copy.
 *  `order` is renumbered 0,10,20… by sorted position on every upload (never
 *  written verbatim) — old app versions uploaded duplicate/blank order values
 *  and this is where they stop round-tripping. */
function saveWorklist(b) {
  const h = String(b.hNumber == null ? '' : b.hNumber).trim();
  if (!h) return { ok: false, error: 'hNumber required' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureTab(ss, 'Worklist', WORKLIST_HEADERS);
  const emp = employeeByH(h);
  const installer = emp ? fullName(emp) : String(b.installer || '').trim();

  const data = sh.getDataRange().getValues();
  const hCol = data[0].indexOf('hNumber');
  if (hCol === -1) return { ok: false, error: 'Worklist headers missing — run setupSheets()' };

  // One body rewrite instead of a per-row delete loop (each deleteRow is a
  // slow round-trip — a 40-order re-upload used to do 40 of them): every other
  // installer's rows as read (order preserved) + this upload's rows, one
  // setValues, then at most one trailing-row delete. All rows normalized to
  // one width so setValues is legal — kept rows come back at getDataRange
  // width, new rows at WORKLIST_HEADERS length; the new-row layout is still
  // positional on the canonical header order (same assumption the old append
  // made).
  const width = Math.max(data[0].length, WORKLIST_HEADERS.length);
  const pad = row => { const r = row.slice(0, width); while (r.length < width) r.push(''); return r; };
  const kept = data.slice(1).filter(r => String(r[hCol]).trim() !== h).map(pad);

  // Sorting before renumbering is an identity transform for current clients
  // (they upload allSorted() output, sorted by this same comparator) but keeps
  // the numbering sane for an old/hand-crafted sender.
  // An order the owner removed from the photo bot is dropped here: a phone that
  // has not downloaded since still holds it, and this whole-list replace would
  // otherwise put it straight back (see WORKLIST_REMOVED_HEADERS).
  const gone = removedWorklistIds(h);
  const orders = (b.orders || []).filter(o => o && o.id && !gone[String(o.id).trim()]).sort(wlCmp);
  const added = orders.map((o, i) => pad([ String(o.id), installer, h,
    o.workOrderId || '', o.unit || '', o.address || '', o.oldJNumber || '',
    o.wlStatus === 'done' ? 'done' : 'pending',
    i * 10,
    o.createdAt || '', o.updatedAt || '',
    o.lat == null ? '' : Number(o.lat), o.lng == null ? '' : Number(o.lng),
    (o.day == null || o.day === '') ? '' : Number(o.day),
    o.appointmentDate || '', o.appointmentTime || '', o.lockedDate || '',
    (o.lockedSlot == null || o.lockedSlot === '') ? '' : Number(o.lockedSlot),
    o.scheduledDate || '', o.scheduledEta || '',
    (o.scheduledSlot == null || o.scheduledSlot === '') ? '' : Number(o.scheduledSlot),
    (o.scheduledWaitMin == null || o.scheduledWaitMin === '') ? '' : Number(o.scheduledWaitMin),
    o.ignored ? 'TRUE' : '',
    // The saved route variants ride through verbatim (only `order` above is
    // renumbered): these are positions WITHIN their own variant, and rewriting
    // them here would desync them from the legMeters measured for that sequence.
    numOrBlank(o.orderRoad), numOrBlank(o.dayRoad), numOrBlank(o.legMetersRoad),
    numOrBlank(o.orderStraight), numOrBlank(o.dayStraight), numOrBlank(o.legMetersStraight),
    // Encoded road polylines — opaque text, ride through verbatim like the metres.
    String(o.legGeometryRoad || ''), String(o.legGeometryStraight || ''),
    // Per-day home→first-stop distance, kept out of the day total, saved for reference.
    numOrBlank(o.homeLegMetersRoad), numOrBlank(o.homeLegMetersStraight),
    // Encoded drive-out polylines (road or straight) — opaque text, ride through verbatim.
    String(o.homeLegGeometryRoad || ''), String(o.homeLegGeometryStraight || ''),
    o.exactPin ? 'TRUE' : '' ]));

  const body = kept.concat(added);
  const oldRows = data.length - 1;
  if (body.length) sh.getRange(2, 1, body.length, width).setValues(body);
  const excess = oldRows - body.length;
  if (excess > 0) {
    // deleteRows throws if it would remove every non-frozen physical row
    // (empty upload into a sheet trimmed to its data) — clear instead then.
    if (sh.getMaxRows() - excess >= 2) sh.deleteRows(2 + body.length, excess);
    else sh.getRange(2 + body.length, 1, excess, width).clearContent();
  }
  bustRows('Worklist');
  if (b.plan) saveWorklistPlan(h, b.plan);
  return { ok: true, count: orders.length };
}

/** One installer's saved planned orders (matched on H number) — the Download
 *  side of the manual worklist sync, returned sorted (order asc, blanks last,
 *  createdAt tie) so array position = display position even for legacy rows
 *  that were never renumbered. Tolerates a not-yet-created tab (code can
 *  ship before setupSheets() runs) by returning an empty list. */
function worklistFor(hNumber) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Worklist')) return [];
  return rows('Worklist').filter(r => String(r.hNumber).trim() === h).sort(wlCmp);
}

// ── Worklist inbox: the photo bot's drop box (tools/wo-bot) ─────────────────
// See WORKLIST_INBOX_HEADERS for why this is not a direct Worklist append.

function ensureWorklistInboxTab(ss) {
  const sh = ensureTab(ss || SpreadsheetApp.getActiveSpreadsheet(), 'WorklistInbox', WORKLIST_INBOX_HEADERS);
  // All text: a WO# must come back exactly as queued, and a timestamp string must
  // not be coerced into a Date (see the Stops/Days pins in setupSheets).
  sh.getRange('A2:F').setNumberFormat('@');
  return sh;
}

const normInboxWo = v => String(v == null ? '' : v).trim().toUpperCase();

/** The bot's write: queue WO numbers for one installer (H number). Skips any
 *  already on that installer's Worklist — pending OR done — or already waiting
 *  unclaimed in the inbox, so a re-sent batch never doubles. Done counts on
 *  purpose: the handheld keeps listing an order logged today (a UTI stays on
 *  it), so a mid-day re-photo of the whole list used to put a second, pending
 *  copy of every finished order on the phone. Done rows are swept nightly, so
 *  a UTI still on the handheld tomorrow is queued again then; a same-day
 *  revisit is added by hand on the phone. Runs under doPost's lock. */
function queueWorklistOrders(b) {
  const h = String(b.hNumber == null ? '' : b.hNumber).trim();
  if (!h) return { ok: false, error: 'hNumber required' };
  const emp = employeeByH(h);
  if (!emp) return { ok: false, error: 'unknown H number ' + h };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureWorklistInboxTab(ss);

  const have = {};
  if (ss.getSheetByName('Worklist')) rows('Worklist').forEach(r => {
    if (String(r.hNumber).trim() === h) have[normInboxWo(r.workOrderId)] = true;
  });
  rows('WorklistInbox').forEach(r => {
    if (String(r.hNumber).trim() === h && !String(r.claimedAt || '').trim())
      have[normInboxWo(r.workOrderId)] = true;
  });

  // Read BEFORE this batch is appended: "missing" is measured against the list
  // as it stood, so the orders queued just below are never part of the count.
  const diff = b.compare ? worklistMissing(h, b.orders) : null;

  const queued = [], skipped = [], ts = now(), source = String(b.source || 'bot');
  (b.orders || []).forEach(o => {
    const wo = String(o == null ? '' : o).trim(), key = normInboxWo(wo);
    if (!key) return;
    if (have[key]) { skipped.push(wo); return; }
    have[key] = true; queued.push(wo);
  });
  if (queued.length) {
    const start = sh.getLastRow() + 1;
    sh.getRange(start, 1, queued.length, WORKLIST_INBOX_HEADERS.length)
      .setValues(queued.map(wo => [newId(), h, wo, source, ts, '']));
    bustRows('WorklistInbox');
  }
  const out = { ok: true, queued: queued, skipped: skipped, installer: fullName(emp) };
  if (diff) { out.missing = diff.missing; out.pendingCount = diff.pendingCount; }
  return out;
}

/** What `compare` adds to queueWorklistOrders: this installer's pending orders
 *  that are NOT in the batch — the ones that left the handheld, when the batch
 *  is photos of its whole list. Counts both homes an order can be in: a
 *  non-done Worklist row, and an inbox row no phone has downloaded yet (given
 *  the id the claim would give it, so removeWorklistOrders finds it either
 *  side of a Download). A row with no WO# is never listed: it can't be matched
 *  to the handheld, so its absence from a photo says nothing. Read-only. */
function worklistMissing(h, orders) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const inBatch = {};
  (orders || []).forEach(o => { const k = normInboxWo(o); if (k) inBatch[k] = true; });
  const missing = [];
  let pendingCount = 0;
  if (ss.getSheetByName('Worklist')) worklistFor(h).forEach(r => {
    const key = normInboxWo(r.workOrderId);
    if (!key || String(r.wlStatus).trim().toLowerCase() === 'done') return;
    pendingCount++;
    if (!inBatch[key]) missing.push({ id: String(r.id), workOrderId: String(r.workOrderId).trim(),
      address: String(r.address || ''), appointmentDate: String(r.appointmentDate || ''),
      appointmentTime: String(r.appointmentTime || '') });
  });
  if (ss.getSheetByName('WorklistInbox')) rows('WorklistInbox').forEach(r => {
    const key = normInboxWo(r.workOrderId);
    if (!key || String(r.hNumber).trim() !== h || String(r.claimedAt || '').trim()) return;
    pendingCount++;
    if (!inBatch[key]) missing.push({ id: 'inbox-' + r.id, workOrderId: String(r.workOrderId).trim(),
      address: '', appointmentDate: '', appointmentTime: '', waiting: true });
  });
  return { missing: missing, pendingCount: pendingCount };
}

function ensureWorklistRemovedTab(ss) {
  const sh = ensureTab(ss || SpreadsheetApp.getActiveSpreadsheet(), 'WorklistRemoved', WORKLIST_REMOVED_HEADERS);
  // All text, like the inbox: ids, WO#s, stamps and the JSON must come back as written.
  sh.getRange('A2:H').setNumberFormat('@');
  return sh;
}

/** The Worklist row ids removed from one installer's list — saveWorklist's
 *  tombstones. Empty (and no tab read) until the first removal exists. */
function removedWorklistIds(h) {
  const out = {};
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('WorklistRemoved')) return out;
  rows('WorklistRemoved').forEach(r => {
    if (String(r.hNumber).trim() === h) out[String(r.worklistId).trim()] = true;
  });
  return out;
}

/** Replace a tab's body with `kept` (rows at `width`), given it held `oldRows`
 *  data rows: one setValues plus one trailing delete, the same shape
 *  saveWorklist and clearDoneWorklistJob use. */
function rewriteSheetBody(sh, kept, oldRows, width) {
  if (kept.length) sh.getRange(2, 1, kept.length, width).setValues(kept);
  const excess = oldRows - kept.length;
  if (excess <= 0) return;
  // deleteRows throws if it would remove every non-frozen physical row.
  if (sh.getMaxRows() - excess >= 2) sh.deleteRows(2 + kept.length, excess);
  else sh.getRange(2 + kept.length, 1, excess, width).clearContent();
}

/** The bot's removal: take the named rows (ids from a `compare` response) off
 *  one installer's worklist. A pending Worklist row is archived then deleted;
 *  an inbox row nobody has downloaded is cancelled. Anything else — another
 *  installer's row, an id already gone, an order logged since the list was
 *  shown (`done`, reported in `skipped`) — is left alone, so every outcome is
 *  terminal and a repeat call removes nothing. The archive row is written
 *  BEFORE the delete (a crash leaves a tombstoned row the next push drops,
 *  never a lost order). Runs under doPost's lock. Token-only on purpose: the
 *  bot has no admin key (tests/admin-gate.test.mjs). */
function removeWorklistOrders(b) {
  const h = String(b.hNumber == null ? '' : b.hNumber).trim();
  if (!h) return { ok: false, error: 'hNumber required' };
  const emp = employeeByH(h);
  if (!emp) return { ok: false, error: 'unknown H number ' + h };
  const want = {};
  (b.ids || []).forEach(id => { const k = String(id == null ? '' : id).trim(); if (k) want[k] = true; });

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ts = now(), source = String(b.source || 'bot');
  const removed = [], skipped = [], archive = [];
  const shelve = (id, wo, details) => {
    archive.push([newId(), h, id, wo, source, ts, '', JSON.stringify(details)]);
    removed.push(wo);
  };

  const wl = ss.getSheetByName('Worklist');
  let wlData = null, wlKept = null;
  if (wl && wl.getLastRow() > 1) {
    wlData = wl.getDataRange().getValues();
    const head = wlData[0].map(String), col = name => head.indexOf(name);
    wlKept = wlData.slice(1).filter(r => {
      const id = String(r[col('id')]).trim();
      if (String(r[col('hNumber')]).trim() !== h || !want[id]) return true;
      delete want[id];
      const wo = String(r[col('workOrderId')]).trim();
      if (String(r[col('wlStatus')]).trim().toLowerCase() === 'done') { skipped.push(wo); return true; }
      const details = {};
      WORKLIST_REMOVED_DETAILS.forEach(k => {
        const v = col(k) === -1 ? '' : r[col(k)];
        if (k === 'ignored' || k === 'exactPin') { if (v === true || String(v).trim().toUpperCase() === 'TRUE') details[k] = true; }
        else if (v !== '' && v != null) details[k] = v;
      });
      shelve(id, wo, details);
      return false;
    });
  }

  const inbox = ss.getSheetByName('WorklistInbox');
  let inboxData = null, cancelled = false;
  if (inbox && inbox.getLastRow() > 1 && Object.keys(want).length) {
    inboxData = inbox.getDataRange().getValues();
    for (let r = 1; r < inboxData.length; r++) {
      const id = 'inbox-' + String(inboxData[r][0]).trim();
      if (String(inboxData[r][1]).trim() !== h || !want[id] || String(inboxData[r][5]).trim()) continue;
      delete want[id];
      inboxData[r][5] = 'cancelled ' + ts;   // any non-blank claimedAt is never claimed
      cancelled = true;
      shelve(id, String(inboxData[r][2]).trim(), {});
    }
  }

  if (archive.length) {
    const sh = ensureWorklistRemovedTab(ss);
    sh.getRange(sh.getLastRow() + 1, 1, archive.length, WORKLIST_REMOVED_HEADERS.length).setValues(archive);
    bustRows('WorklistRemoved');
  }
  if (wlKept && wlKept.length < wlData.length - 1) {
    rewriteSheetBody(wl, wlKept, wlData.length - 1, wlData[0].length);
    bustRows('Worklist');
  }
  if (cancelled) {
    // claimedAt column only — never re-writes the other inbox cells.
    inbox.getRange(2, 6, inboxData.length - 1, 1).setValues(inboxData.slice(1).map(r => [r[5]]));
    bustRows('WorklistInbox');
  }
  return { ok: true, removed: removed, skipped: skipped, installer: fullName(emp) };
}

/** One installer's archived details still waiting to be given back, keyed by
 *  WO# (the newest removal wins): `{ sheetRow, details }`. claimWorklistInbox
 *  reads this under its lock, only once it has rows to claim. */
function unrestoredRemovals(ss, h) {
  const out = {};
  const sh = ss.getSheetByName('WorklistRemoved');
  if (!sh || sh.getLastRow() < 2) return out;
  const at = name => WORKLIST_REMOVED_HEADERS.indexOf(name);
  const data = sh.getDataRange().getValues();
  for (let r = 1; r < data.length; r++) {
    if (String(data[r][at('hNumber')]).trim() !== h || String(data[r][at('restoredAt')]).trim()) continue;
    const key = normInboxWo(data[r][at('workOrderId')]);
    if (!key) continue;
    let details = {};
    try { details = JSON.parse(String(data[r][at('row')] || '{}')) || {}; } catch (err) { details = {}; }
    out[key] = { sheetRow: r + 1, details: details };
  }
  return out;
}

/** Drop archive rows older than WORKLIST_REMOVED_KEEP_DAYS. That retires the
 *  tombstone too, which is the point: a WO# is not reused within a month, and
 *  a phone that has not downloaded in one has bigger problems. A row whose
 *  date can't be read is kept. Lockless — clearDoneWorklistJob holds the lock. */
function sweepWorklistRemovedCore() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('WorklistRemoved');
  if (!sh || sh.getLastRow() < 2) return 0;
  const data = sh.getDataRange().getValues();
  const at = WORKLIST_REMOVED_HEADERS.indexOf('removedAt');
  const cutoff = Date.now() - WORKLIST_REMOVED_KEEP_DAYS * 86400000;
  const kept = data.slice(1).filter(r => { const ms = localMs(r[at]); return ms == null || ms >= cutoff; });
  const swept = data.length - 1 - kept.length;
  if (swept) {
    rewriteSheetBody(sh, kept, data.length - 1, data[0].length);
    bustRows('WorklistRemoved');
  }
  return swept;
}

/** Fold one installer's unclaimed inbox rows into Worklist as pending,
 *  address-less orders after their last `order`, and stamp `claimedAt`. A WO
 *  already there (pending or done) is claimed without a new row. Called from the
 *  `worklist` read — doGet holds no lock, so this takes the script lock itself,
 *  but only once a lockless peek has found something to claim (the Drive
 *  screen polls that read all day). Lock busy → claim nothing; the rows wait
 *  for the next read. Returns the number of Worklist rows added. */
function claimWorklistInbox(hNumber) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const inbox = ss.getSheetByName('WorklistInbox');
  if (!h || !inbox || inbox.getLastRow() < 2) return 0;
  const waiting = data => data.slice(1).some(r => String(r[1]).trim() === h && !String(r[5]).trim());
  if (!waiting(inbox.getDataRange().getValues())) return 0;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return 0;
  try {
    const data = inbox.getDataRange().getValues();   // re-read under the lock
    const mine = [];
    for (let r = 1; r < data.length; r++)
      if (String(data[r][1]).trim() === h && !String(data[r][5]).trim()) mine.push(r);
    if (!mine.length) return 0;

    const wl = ensureTab(ss, 'Worklist', WORKLIST_HEADERS);
    const wlData = wl.getDataRange().getValues();
    const head = wlData[0].map(String);
    const col = name => head.indexOf(name);
    const pending = {};
    let maxOrder = -10;
    wlData.slice(1).forEach(r => {
      if (String(r[col('hNumber')]).trim() !== h) return;
      const o = Number(r[col('order')]);
      if (r[col('order')] !== '' && isFinite(o)) maxOrder = Math.max(maxOrder, o);
      // Any row, done included — the same rule as queueWorklistOrders, for an
      // order finished between the queue and this claim.
      pending[normInboxWo(r[col('workOrderId')])] = true;
    });

    // An order the owner removed and that is now coming back — /undo, or the
    // handheld giving it back — returns with the details it was archived with.
    const archived = unrestoredRemovals(ss, h), restored = [];
    const ts = now(), installer = nameOfH(h), add = [];
    mine.forEach(r => {
      const wo = String(data[r][2]).trim(), key = normInboxWo(wo);
      data[r][5] = ts;
      if (!key || pending[key]) return;
      pending[key] = true;
      const back = archived[key], d = back ? back.details : {};
      // Header-keyed, so the row lands right on a sheet whose columns drifted.
      const rec = { unit: d.unit, address: d.address, oldJNumber: d.oldJNumber, lat: d.lat, lng: d.lng,
        appointmentDate: d.appointmentDate, appointmentTime: d.appointmentTime,
        ignored: d.ignored ? 'TRUE' : '', exactPin: d.exactPin ? 'TRUE' : '',
        id: 'inbox-' + data[r][0], installer: installer, hNumber: h, workOrderId: wo,
        wlStatus: 'pending', order: maxOrder + (add.length + 1) * 10, createdAt: ts, updatedAt: ts };
      add.push(head.map(k => rec[k] === undefined ? '' : rec[k]));
      if (back) restored.push(back.sheetRow);
    });
    if (add.length) {
      wl.getRange(wl.getLastRow() + 1, 1, add.length, head.length).setValues(add);
      bustRows('Worklist');
    }
    if (restored.length) {
      const gone = ss.getSheetByName('WorklistRemoved');
      const c = WORKLIST_REMOVED_HEADERS.indexOf('restoredAt') + 1;
      restored.forEach(row => gone.getRange(row, c).setValue(ts));
      bustRows('WorklistRemoved');
    }
    // claimedAt column only — never re-writes the other inbox cells.
    inbox.getRange(2, 6, data.length - 1, 1).setValues(data.slice(1).map(r => [r[5]]));
    bustRows('WorklistInbox');
    return add.length;
  } finally { lock.releaseLock(); }
}

function ensureWorklistPlansTab() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureTab(ss, 'WorklistPlans', WORKLIST_PLANS_HEADERS);
}

function saveWorklistPlan(hNumber, plan) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  if (!h) return;
  ensureWorklistPlansTab();
  const pace = Number(plan.paceMin);
  const fields = {
    hNumber: h,
    firstStopTime: plan.firstStopTime || '',
    paceMin: isFinite(pace) && pace > 0 ? Math.round(pace) : '',
    paceSource: plan.paceSource || '',
    routeVariant: plan.routeVariant === 'straight' ? 'straight' : 'road',
    straightDistanceSource: plan.straightDistanceSource === 'road' ? 'road'
      : (plan.straightDistanceSource ? 'straight-line' : ''),
    commutePull: (() => {
      const n = Math.round(Number(plan.commutePull));
      return isFinite(n) ? Math.max(0, Math.min(100, n)) : '';
    })(),
    // finishBy is retired: the meters/day target alone sizes a day now, and the
    // one clock left (config.js ROUTE_DAY_END, "is today over") is a constant, not
    // per-installer. The COLUMN stays — ensureTab only ever appends, so removing a
    // header would shift every one after it — and is simply written blank.
    finishBy: '',
    target: (() => {
      const n = Math.round(Number(plan.target));
      return isFinite(n) && n > 0 ? n : '';
    })(),
    updated: now()
  };
  // The OFFICE owns the route's calendar date (planner.html's "Route starts"
  // picker); the phone owns tuning + target. A phone's IMPLICIT pushes — the
  // post-log worklist sync and the savePlan that rides Download — deliberately
  // omit routeStartDate so a logged stop can't silently re-date the planner's
  // route. upsertByHeader leaves any header it isn't handed exactly as it was,
  // so an absent field means "keep" and not "blank"; only the installer's
  // explicit ⇪ Upload carries the date and moves the row.
  if (plan.routeStartDate) fields.routeStartDate = String(plan.routeStartDate);
  // The work-list lock, and the guard is KEY PRESENCE rather than truthiness — the
  // one difference from routeStartDate above, and it matters. Blank is the unlocked
  // state here, so a truthiness guard on the value would make unlocking from the
  // phone a silent no-op on the sheet forever. Same trap as day1Count's "0 is a real
  // value": a falsy value that means something.
  if (Object.prototype.hasOwnProperty.call(plan, 'dayLockDate'))
    fields.dayLockDate = String(plan.dayLockDate || '').slice(0, 10);
  upsertByHeader('WorklistPlans', 'hNumber', h, fields);
}

/** Plan-only write: persist one installer's route-plan settings (tuning + target)
 *  to WorklistPlans WITHOUT touching their order rows. The phone calls this on
 *  Download so the installer's latest tuning/target reaches the office without the
 *  whole-list replace that saveWorklist would do (which would clobber the ordering
 *  the phone is about to pull). The installer is the source of truth for tuning. */
function savePlan(body) {
  saveWorklistPlan(body.hNumber, body.plan || {});
  return { ok: true };
}

function worklistPlanFor(hNumber) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  ensureWorklistPlansTab();
  const r = rows('WorklistPlans').find(x => String(x.hNumber).trim() === h) || null;
  // dayLockDate must reach the phone as a 'yyyy-MM-dd' STRING — it is compared for
  // equality against the plan day, so a Date object (which is what getValues() hands
  // back for a cell that ever picked up a date format) fails the compare silently.
  // setupSheets pins the column to text; this is the belt to that suspenders, and it
  // costs nothing on a row that is already correct.
  if (r && r.dayLockDate instanceof Date)
    r.dayLockDate = Utilities.formatDate(r.dayLockDate, TIMEZONE, 'yyyy-MM-dd');
  return r;
}

/** Nightly cleanup: remove every completed worklist row across all installers.
 *  Done orders matter only for the day they're logged, so a nightly time trigger
 *  runs this to clear them from the sheet (the phone prunes its own done cache on
 *  load). One batch body rewrite (kept rows + one trailing delete), not per-row
 *  deletes; header-driven so a reordered tab is safe. Runs from a time trigger
 *  OUTSIDE the doPost lock, and a stale-read whole-body rewrite could clobber a
 *  concurrent upload — so it takes the script lock itself (and calls the
 *  lockless normalize core: LockService locks are not reentrant). Returns the
 *  number of rows removed. Install the trigger once via
 *  createClearDoneWorklistTrigger(). */
function clearDoneWorklistJob() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('clearDoneWorklistJob: lock busy, skipped.'); return 0; }
  try {
    // First, and fenced: the early returns below would skip it, and a failed
    // sweep must never cost the done-row cleanup.
    try { Logger.log('clearDoneWorklistJob swept %s old removed-order rows.', sweepWorklistRemovedCore()); }
    catch (err) { Logger.log('sweepWorklistRemovedCore: ' + err); }
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Worklist');
    if (!sh) return 0;
    const data = sh.getDataRange().getValues();
    if (data.length < 2) return 0;
    const statusCol = data[0].indexOf('wlStatus');
    if (statusCol === -1) return 0;
    const width = data[0].length;
    const kept = data.slice(1).filter(r => String(r[statusCol]).trim().toLowerCase() !== 'done');
    const removed = data.length - 1 - kept.length;
    if (removed) {
      if (kept.length) sh.getRange(2, 1, kept.length, width).setValues(kept);
      if (sh.getMaxRows() - removed >= 2) sh.deleteRows(2 + kept.length, removed);
      else sh.getRange(2 + kept.length, 1, removed, width).clearContent();
      bustRows('Worklist');
    }
    Logger.log('clearDoneWorklistJob removed %s done worklist rows.', removed);
    // Renumber what's left so the deleted rows don't leave gapped order values —
    // and so installers who never re-upload still get their historical
    // duplicate/blank orders healed within a day.
    normalizeWorklistOrdersCore();
    return removed;
  } finally { lock.releaseLock(); }
}

/** Renumber every installer's Worklist `order` column to a clean 0,10,20…
 *  (blanks-last, createdAt tie — wlCmp), healing the duplicate/blank order
 *  values old app versions uploaded. Values are rewritten logically; the
 *  physical row order is left alone (reads sort). Idempotent — safe to re-run.
 *  Runs nightly from clearDoneWorklistJob; can also be run once from the
 *  editor for an immediate heal. Takes the script lock so it can't race a
 *  phone's live upload. Returns the number of order cells rewritten. */
function normalizeWorklistOrders() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('normalizeWorklistOrders: lock busy, skipped.'); return 0; }
  try { return normalizeWorklistOrdersCore(); } finally { lock.releaseLock(); }
}

// Lockless core, split out because LockService locks are not reentrant — a
// caller already holding the script lock must use this directly.
function normalizeWorklistOrdersCore() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Worklist');
  if (!sh) return 0;
  const data = sh.getDataRange().getValues();
  if (data.length < 2) return 0;
  const hCol = data[0].indexOf('hNumber'), oCol = data[0].indexOf('order'), cCol = data[0].indexOf('createdAt');
  if (hCol === -1 || oCol === -1) return 0;
  const byH = {};
  for (let r = 1; r < data.length; r++) {
    const h = String(data[r][hCol]).trim();
    if (!h) continue;   // a blank-hNumber row keeps its value
    (byH[h] = byH[h] || []).push({ idx: r, order: data[r][oCol], createdAt: cCol === -1 ? '' : data[r][cCol] });
  }
  const colVals = data.slice(1).map(row => [row[oCol]]);
  let changed = 0;
  Object.keys(byH).forEach(h => {
    byH[h].sort(wlCmp).forEach((item, i) => {
      if (colVals[item.idx - 1][0] !== i * 10) { colVals[item.idx - 1][0] = i * 10; changed++; }
    });
  });
  if (changed) {
    // Column-only batch write — never re-coerces timestamp/number cells in
    // other columns.
    sh.getRange(2, oCol + 1, colVals.length, 1).setValues(colVals);
    bustRows('Worklist');
  }
  Logger.log('normalizeWorklistOrders: %s installers, %s order cells rewritten.', Object.keys(byH).length, changed);
  return changed;
}

/** Run once from the editor to install the nightly done-worklist cleanup
 *  (~2am Toronto). Replaces any existing trigger for the same handler. */
function createClearDoneWorklistTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'clearDoneWorklistJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('clearDoneWorklistJob')
    .timeBased().atHour(2).everyDays(1).inTimezone('America/Toronto').create();
  Logger.log('Nightly clearDoneWorklistJob trigger installed (2am Toronto).');
}

/** The persisted bookend times and no-order notes for an installer's day, or blanks
 *  (also when the Days tab doesn't exist yet). */
function dayMeta(installer, date) {
  const r = !SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Days') ? null
    : rows('Days').filter(x => sameName(x.installer, installer) && dateOf(x.date) === date)[0];
  const text = v => String(v == null ? '' : v);
  return { departure: r ? clockHHMM(r.departure) : '', returned: r ? clockHHMM(r.returned) : '',
           beforeNote: r ? text(r.beforeNote) : '', afterNote: r ? text(r.afterNote) : '' };
}

/** One installer's own dispatch downtime for a day = the sum of their
 *  DISPATCH-category Downtime rows (the editable gap deductions the EOD review
 *  writes via saveTravel). Mirrors buildDaySummary's byCategory.DISPATCH. */
function dispatchMinFor(installer, date) {
  return downtimeFor(installer, date)
    .filter(d => String(d.category).toUpperCase() === 'DISPATCH')
    .reduce((a, d) => a + (parseInt(d.minutes, 10) || 0), 0);
}

/** The whole-boat dispatch downtime for a day = the sum of every member's own
 *  dispatchMinFor. Dispatch waits stall the whole boat, so the crew share one
 *  number. Members are all H numbers on the boat that day (any letter). */
function boatDispatchSum(team, date) {
  if (!team) return 0;
  return Object.keys(team.memberLetters)
    .map(nameOfH).filter(Boolean)
    .reduce((a, name) => a + dispatchMinFor(name, date), 0);
}

/** The daily-log header block + whole-boat dispatch number for one installer's
 *  boat on a date — the bits the phone can't derive from its own cached stops.
 *  Returned on every addStop and the day/range reads so an offline daily-log PDF
 *  always has team names + the shared dispatch minutes already in cache. Returns
 *  null when no installerId is given (the caller leaves the cache untouched). */
function boatMetaFor(installerId, date) {
  const id = String(installerId == null ? '' : installerId).trim();
  if (!id) return null;
  const team = teamForEmployee(id);
  const hdr  = teamHeader(team, id);
  return { partner: hdr.partner, captain: hdr.captain, sub: hdr.sub,
           boatTeam: hdr.boatTeam, boatName: hdr.boatName,
           boatDispatchMin: team ? boatDispatchSum(team, date || today()) : 0 };
}

/** Header-aware partial upsert of a Days row: set only the named columns on the
 *  (date, installer) row, preserving everything else (bookends). Appends a fresh
 *  row if none exists yet — a teammate may not have closed their own day. */
function setDayFields(date, installer, fields) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Days');
  if (!sh) return;
  const data = sh.getDataRange().getValues();
  const H = data[0]; const dCol = H.indexOf('date'), iCol = H.indexOf('installer');
  for (let r = 1; r < data.length; r++) {
    if (dateOf(data[r][dCol]) === date && sameName(data[r][iCol], installer)) {
      Object.keys(fields).forEach(k => { const c = H.indexOf(k); if (c >= 0) data[r][c] = fields[k]; });
      sh.getRange(r + 1, 1, 1, H.length).setValues([data[r]]);
      bustRows('Days');
      return;
    }
  }
  const out = H.map(h => h === 'date' ? date : h === 'installer' ? installer
    : (k => k in fields ? fields[k] : '')(h));
  sh.appendRow(out);
  bustRows('Days');
}

/** Recompute the boat's shared dispatch downtime for a day and write it (plus
 *  each member's own total) onto every member's Days row. Called at endOfDay so
 *  the backend converges to the correct boat sum as each member closes — the
 *  last to close sees the most complete picture; earlier closers' PDFs may be
 *  stale, but the Days sheet always reflects the latest edit. */
function updateBoatDispatch(date, team) {
  if (!team) return;
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Days')) return;
  const members = Object.keys(team.memberLetters).map(nameOfH).filter(Boolean);
  const own = {}; let sum = 0;
  members.forEach(name => { const m = dispatchMinFor(name, date); own[name] = m; sum += m; });
  members.forEach(name => setDayFields(date, name, { dispatchMin: own[name], boatDispatchMin: sum }));
}

/** True when a Tracker row already exists for (installer, date) — the day is closed. */
function dayClosed(installer, date) {
  return rows('Tracker').some(r => sameName(r.installer, installer) && dateOf(r.date) === date);
}

/** Generates the daily-log PDF on demand WITHOUT closing the day: no Tracker row
 *  is written. Weather / notes stay blank unless the form sends them; departure /
 *  return fall back to the persisted Days row. The real endOfDay later fills the
 *  blanks. */
function previewDailyLog(b) {
  // Returns the summary the phone renders the PDF from — no Tracker/Timing write,
  // no server-side PDF. Weather / notes stay blank unless the form sends them;
  // departure / return fall back to the persisted Days row.
  return { ok: true, summary: buildDaySummary(b) };
}

/** The activity list for ONE installer's gap calc — the WHOLE boat's logs (every
 *  member, every status), merged into one timeline. Travel to any of this installer's
 *  stops is then measured from the most recent boat log, so a partner's installs cap
 *  the gap instead of inflating it. `ownIds` lets callers attribute each computed
 *  segment to the installer who arrived at it; `isFirst`/`firstId` mark whether this
 *  installer owns the boat's first log of the day (the dock launch → shown as '~'). */
function installerGapStops(installerId, installer, date) {
  const own = stopsFor(installer, date);
  const ownIds = {}; own.forEach(s => { if (s.id != null) ownIds[s.id] = true; });
  const team = installerId ? teamForEmployee(installerId) : null;
  const partners = teamPartnerNames(team, installerId);
  // Merge the whole boat's logs (all members, all statuses) so EVERY gap is measured
  // from the most recent boat log — a partner's installs cap the gap instead of
  // inflating it. No partners → just this installer's own stops.
  const merged = partners.length
    ? own.concat.apply(own, partners.map(n => stopsFor(n, date)))
    : own.slice();
  merged.sort((a, b) => (secOfDay(a.timestamp) || 0) - (secOfDay(b.timestamp) || 0));
  // This installer owns the boat's first log (ties → own) → they own the dock launch
  // ('~'); else their first gap runs from a partner's prior log.
  const firstSec = merged.length ? secOfDay(merged[0].timestamp) : null;
  const ownAtFirst = firstSec != null ? own.find(s => secOfDay(s.timestamp) === firstSec) : null;
  return { stops: merged, isFirst: !!ownAtFirst, ownIds: ownIds,
           firstId: ownAtFirst ? ownAtFirst.id : null };
}

/** The display names of the installer's same-letter boat-team partners (the
 *  array form of teamHeader().partner). Land crews share one sub but each works
 *  an independent route, so they have no partners — returning [] keeps every land
 *  installer's WO→WO gaps (and the dispatch pre-fill) measured off their own log
 *  only, never merged with a crewmate's timeline. */
function teamPartnerNames(team, selfH) {
  if (!team || String(team.type || '').trim().toLowerCase() === 'land') return [];
  selfH = String(selfH || '').trim();
  const letter = team.memberLetters[selfH] || '';
  return Object.keys(team.memberLetters)
    .filter(h => h !== selfH && letter && team.memberLetters[h] === letter)
    .map(nameOfH).filter(Boolean);
}

/** Walk a day's team activity and emit ONE structured row per gap — the single
 *  source the totals, the PDF column, and the Timing audit tab all derive from.
 *  Each stop (any status: install, UTI, visited, unaccounted, done) is a marker
 *  carrying a timestamp + optional GPS, "since we still take the time to go and
 *  check." Between two consecutive markers the gap is typed by TIME:
 *    • gap <  FLAG_GAP_MIN → 'Travel' (auto, just driving between meters).
 *    • gap >= FLAG_GAP_MIN → 'Flagged' (surfaced at end-of-day to label; the
 *      distance-based `suggest` pre-fills Travel Time for a long ride else a
 *      downtime reason).
 *  Plus the 'Launch' leg (dock → first stop) and 'Return' leg (last stop → dock)
 *  when departure / return clock times are supplied. Each gap carries `toId` (the
 *  arriving stop, for the PDF column) and `distM`. `start`/`end`/`idleMin` are
 *  aliases the end-of-day labeller (renderIdleGaps) reads. The travel total and
 *  per-stop column are derived in buildDaySummary, which knows the gap labels. */
function computeIdle(teamStops, departure, returned) {
  const acts = (teamStops || [])
    .map(s => ({ id: s.id, sec: secOfDay(s.timestamp), lat: numCoord(s.lat), lng: numCoord(s.lng), wo: s.workOrderId, status: s.status }))
    .filter(a => a.sec != null)
    .sort((a, b) => a.sec - b.sec);

  const gaps = [];
  // fromStatus / toStatus record the gap's endpoint stop statuses so the backend
  // can separate the two lenses: install-to-install vs any-log-to-any-log. Dock
  // ends (Launch's from, Return's to) carry '' since there's no stop there.
  const mk = (fromSec, toSec, type, toId, toWO, distM, suggest, fromStatus, toStatus) => {
    const from = secToHHMM(fromSec), to = secToHHMM(toSec), minutes = Math.round((toSec - fromSec) / 60);
    gaps.push({ fromHHMM: from, toHHMM: to, minutes: minutes, distM: distM,
                type: type, toId: toId != null ? toId : '', toWO: toWO || '',
                suggest: suggest || '', fromStatus: fromStatus || '', toStatus: toStatus || '',
                start: from, end: to, idleMin: minutes, kind: 'gap' });   // aliases for renderIdleGaps
  };

  for (let i = 1; i < acts.length; i++) {
    const prev = acts[i - 1], cur = acts[i];
    if (cur.sec - prev.sec <= 0) continue;
    const moved = (prev.lat != null && prev.lng != null && cur.lat != null && cur.lng != null)
      ? Math.round(haversine(prev.lat, prev.lng, cur.lat, cur.lng)) : null;
    const flagged = (cur.sec - prev.sec) / 60 >= FLAG_GAP_MIN;
    mk(prev.sec, cur.sec, flagged ? 'Flagged' : 'Travel', cur.id, cur.wo, moved,
       flagged ? (moved != null && moved > SAME_ISLAND_M ? 'TRAVEL_TIME' : 'OTHER') : '',
       prev.status, cur.status);
  }

  // Launch → first stop and last stop → dock are always travel (coming from /
  // returning to land), anchored on the times entered at end of day.
  if (acts.length) {
    const dep = clockSec(departure), ret = clockSec(returned);
    const first = acts[0], last = acts[acts.length - 1];
    if (dep != null && first.sec > dep) mk(dep, first.sec, 'Launch', first.id, first.wo, null, '', '', first.status);
    if (ret != null && ret > last.sec)  mk(last.sec, ret, 'Return', null, '', null, '', last.status, '');
  }

  gaps.sort((a, b) => a.fromHHMM < b.fromHHMM ? -1 : a.fromHHMM > b.fromHHMM ? 1 : 0);
  return { gaps: gaps };
}

// ── Crew + boat teams ──────────────────────────────────────────────────────
/** The whole crew + every team, in one call. teams.html and the installer's
 *  name picker both read this. */
function roster() {
  return { ok: true, employees: employeesList(), teams: teamsList(),
           captains: namesList('Captains'), subs: namesList('Subs') };
}

/** The de-duplicated names from a quick-pick list tab (Captains / Subs). */
function namesList(tab) {
  const seen = {}, out = [];
  rows(tab).forEach(r => {
    const n = String(r.name == null ? '' : r.name).trim();
    if (n && !seen[n.toLowerCase()]) { seen[n.toLowerCase()] = true; out.push(n); }
  });
  return out;
}
/** Add a name to a quick-pick list if it isn't there yet (case-insensitive). */
function ensureName(tab, name) {
  name = String(name == null ? '' : name).trim();
  if (!name) return;
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  const data = sh.getDataRange().getValues();
  const col = data[0].indexOf('name');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][col]).trim().toLowerCase() === name.toLowerCase()) return;
  }
  sh.appendRow([name]);
  bustRows(tab);
}
function saveName(tab, name) {
  name = String(name == null ? '' : name).trim();
  if (!name) return { ok: false, error: 'name required' };
  ensureName(tab, name);
  return { ok: true, name: name };
}
function deleteName(tab, name) {
  name = String(name == null ? '' : name).trim();
  if (!name) return { ok: false, error: 'name required' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  const data = sh.getDataRange().getValues();
  const col = data[0].indexOf('name');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][col]).trim().toLowerCase() === name.toLowerCase()) {
      sh.deleteRow(i + 1);
      bustRows(tab);
      return { ok: true, name: name, deleted: true };
    }
  }
  return { ok: false, error: 'name not found' };
}

function employeesList() {
  return rows('Employees').map(r => ({
    hNumber:   String(r.hNumber == null ? '' : r.hNumber).trim(),
    firstName: String(r.firstName == null ? '' : r.firstName).trim(),
    lastName:  String(r.lastName == null ? '' : r.lastName).trim(),
    active:    isTruthy(r.active, true),
    subName:   String(r.subName == null ? '' : r.subName).trim(),
    homeAddress: String(r.homeAddress == null ? '' : r.homeAddress).trim(),
    homeLat:   numOrNull(r.homeLat),
    homeLng:   numOrNull(r.homeLng)
  })).filter(e => e.hNumber);
}

function teamsList() {
  return rows('Teams').map(r => ({
    id:            String(r.id == null ? '' : r.id),
    boatNumber:    String(r.boatNumber == null ? '' : r.boatNumber).trim(),
    boatName:      String(r.boatName == null ? '' : r.boatName).trim(),
    captainName:   String(r.captainName == null ? '' : r.captainName).trim(),
    subName:       String(r.subName == null ? '' : r.subName).trim(),
    type:          normWorkType(r.type),
    startAddress:  String(r.startAddress == null ? '' : r.startAddress).trim(),
    startLat:      numOrNull(r.startLat),
    startLng:      numOrNull(r.startLng),
    memberLetters: normalizeLetters(parseMemberLetters(
      (r.memberLetters != null && r.memberLetters !== '') ? r.memberLetters : r.memberHs
    ))
  })).filter(t => t.id);
}

/** Sheet cell → a finite number, or null for blank/non-numeric. Used for the
 *  crew location lat/lng columns (a blank address means no pin yet). */
function numOrNull(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

/** Add a crew member, or update one in place when the H number already exists. */
function saveEmployee(b) {
  const h = String(b.hNumber == null ? '' : b.hNumber).trim();
  if (!h) return { ok: false, error: 'employee number (H#) required' };
  ensureEmployeesColumns();
  const first = String(b.firstName == null ? '' : b.firstName).trim();
  const last  = String(b.lastName  == null ? '' : b.lastName ).trim();
  if (!first || !last) return { ok: false, error: 'first and last name required' };
  const active = b.active === false ? false : true;

  const fields = { hNumber: h, firstName: first, lastName: last, active: active };
  // subName only rides when the request carries it (the capture-page Settings
  // pick) — an omitted key preserves the existing cell, so admin saves and old
  // phones can never blank it; an explicit '' clears it on purpose.
  if (b.subName != null) {
    fields.subName = String(b.subName).trim();
    if (fields.subName) ensureName('Subs', fields.subName);
  }
  // Home location rides only when the request carries it (the crew admin's home
  // field) — an omitted key preserves the existing cell, like subName above. Its
  // coords ride together with the address so a re-typed home never keeps a stale pin.
  if (b.homeAddress != null) {
    fields.homeAddress = String(b.homeAddress).trim();
    fields.homeLat = numOrNull(b.homeLat);
    fields.homeLng = numOrNull(b.homeLng);
  }
  const r = upsertByHeader('Employees', 'hNumber', h, fields);
  // Land self-join: picking a sub in capture Settings (land mode) also adds this
  // installer to that sub's land crew — a land crew is just its sub's people, not a
  // numbered boat. Gated to land + an explicit subName so boat/admin saves (which
  // don't send workType, or send boat) never touch team membership.
  if (b.subName != null && normWorkType(b.workType) === 'land') {
    joinLandCrewBySub(h, fields.subName);
  }
  const res = { ok: true, hNumber: h };
  res[r.created ? 'created' : 'updated'] = true;
  return res;
}

/** Land-crew self-join: move this installer onto the land crew whose sub foreman
 *  matches `subName` (land crews are keyed by sub, not a number), removing them
 *  from any other land crew first. An empty subName just removes them. Creates the
 *  crew if no land team carries that sub yet. Boat teams are never touched — boat
 *  membership stays admin-managed. The stored letter is cosmetic for land (partner
 *  merging is boat-only, see teamPartnerNames). */
function joinLandCrewBySub(hNumber, subName) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  if (!h) return;
  const target = String(subName == null ? '' : subName).trim();
  const norm = v => String(v == null ? '' : v).trim().toLowerCase();
  const landTeams = teamsList().filter(t => normWorkType(t.type) === 'land');

  let joined = false;
  landTeams.forEach(t => {
    const letters = normalizeLetters(parseMemberLetters(t.memberLetters));
    const isTarget = target && norm(t.subName) === norm(target);
    let changed = false;
    if (isTarget && !joined) {
      if (letters[h] == null) { letters[h] = 'A'; changed = true; }
      joined = true;
    } else if (letters[h] != null) {
      delete letters[h]; changed = true;   // moved off a different crew, or cleared
    }
    if (changed) upsertByHeader('Teams', 'id', t.id, { memberLetters: JSON.stringify(letters) });
  });

  // No land crew carries this sub yet → create one seeded with this installer.
  if (target && !joined) {
    const id = newId();
    ensureName('Subs', target);
    upsertByHeader('Teams', 'id', id, {
      id: id, boatNumber: '', boatName: '', captainName: '',
      subName: target, memberLetters: JSON.stringify({ [h]: 'A' }), type: 'land'
    });
  }
}

/** Remove a crew member and scrub them out of any team rosters / captaincies. */
function deleteEmployee(b) {
  const h = String(b.hNumber == null ? '' : b.hNumber).trim();
  if (!h) return { ok: false, error: 'employee number (H#) required' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Employees');
  const data = sh.getDataRange().getValues();
  const hCol = data[0].indexOf('hNumber');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][hCol]).trim() === h) {
      sh.deleteRow(i + 1);
      bustRows('Employees');
      removeEmployeeFromTeams(h);
      return { ok: true, hNumber: h, deleted: true };
    }
  }
  return { ok: false, error: 'employee number not found' };
}

// ── Merging a duplicated employee ──────────────────────────────────────────
// One person entered twice under two employee numbers (Josue Vasquez was both
// E57714 and H628215). Stops / Tracker / Days / Downtime / Timing are keyed by
// DISPLAY NAME, so when both rows carry the same name the work history is
// already one person; only the tabs keyed on the number still split them. This
// folds the dropped number into the kept one and deletes it. Editor-run only —
// never a doPost action.

/** Run once from the editor. H628215 is the number his phone uses now
 *  (WorklistPlans saved from it 2026-12-07); E57714 was last used 2026-10-21. */
function mergeJosueVasquez() { return mergeEmployees('H628215', 'E57714'); }

/** Fold employee `dropH` into `keepH`. Refuses unless both exist and share the
 *  exact display name — the name-keyed history would otherwise be orphaned.
 *  What it does, in order:
 *   1. the dropped number's pending Worklist orders go through
 *      removeWorklistOrders (archived + tombstoned, so a phone still holding
 *      them can't push them back); any done rows left over are deleted;
 *   2. blank Employees fields on the kept row are filled from the dropped one
 *      (the kept row's own values win);
 *   3. on any team that lists the dropped number but not the kept one, the kept
 *      number takes its letter;
 *   4. deleteEmployee(dropH) — removes the Employees row and strips the number
 *      off every team;
 *   5. the dropped number's InstallerMetrics and WorklistPlans rows are deleted
 *      (the kept number has its own, and metrics roll up by name anyway);
 *   6. WorklistInbox / SiteVisits rows under the dropped number move to the kept
 *      one. WorklistRemoved is left alone: those rows are the dropped number's
 *      tombstones and must keep matching it;
 *   7. the kept number's InstallerMetrics row is refreshed.
 *  Returns a summary; the same summary is logged. */
function mergeEmployees(keepH, dropH) {
  keepH = String(keepH == null ? '' : keepH).trim();
  dropH = String(dropH == null ? '' : dropH).trim();
  if (!keepH || !dropH || keepH === dropH) return { ok: false, error: 'two different employee numbers required' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'lock busy, run it again' };
  try {
    // The roster sits in CacheService across executions — read it fresh.
    bustRows('Employees'); bustRows('Teams');
    const keep = employeeByH(keepH), drop = employeeByH(dropH);
    if (!keep) return { ok: false, error: 'employee ' + keepH + ' not found' };
    if (!drop) return { ok: false, error: 'employee ' + dropH + ' not found' };
    const name = fullName(keep);
    if (!sameName(name, fullName(drop))) {
      return { ok: false, error: 'names differ (' + name + ' vs ' + fullName(drop) + ') — history is keyed by name, so these cannot be merged by number alone' };
    }
    const out = { ok: true, keep: keepH, drop: dropH, name: name };

    // 1. Worklist: pending orders through the tombstoning removal, then leftovers.
    out.worklistRemoved = [];
    if (SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Worklist')) {
      const pendingIds = rows('Worklist')
        .filter(r => String(r.hNumber).trim() === dropH)
        .map(r => String(r.id).trim()).filter(Boolean);
      if (pendingIds.length) {
        const res = removeWorklistOrders({ hNumber: dropH, ids: pendingIds, source: 'merge into ' + keepH });
        out.worklistRemoved = res.removed || [];
      }
      out.worklistRemoved = out.worklistRemoved.concat(
        deleteRowsWhere('Worklist', 'hNumber', dropH).map(r => String(r.workOrderId).trim()));
    }

    // 2. Fill the kept row's blanks from the dropped row.
    const blank = v => v == null || String(v).trim() === '';
    const fill = {};
    ['subName', 'homeAddress', 'homeLat', 'homeLng'].forEach(k => {
      if (blank(keep[k]) && !blank(drop[k])) fill[k] = drop[k];
    });
    if (Object.keys(fill).length) upsertByHeader('Employees', 'hNumber', keepH, fill);
    out.filledFields = Object.keys(fill);

    // 3. Hand the dropped number's team letter to the kept number where needed.
    out.teamsTakenOver = 0;
    const tsh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Teams');
    if (tsh && tsh.getLastRow() > 1) {
      const data = tsh.getDataRange().getValues();
      const memCol = data[0].indexOf('memberLetters');
      for (let i = 1; memCol !== -1 && i < data.length; i++) {
        const obj = parseMemberLetters(data[i][memCol]);
        if ((dropH in obj) && !(keepH in obj)) {
          obj[keepH] = obj[dropH];
          tsh.getRange(i + 1, memCol + 1).setValue(JSON.stringify(obj));
          out.teamsTakenOver++;
        }
      }
      if (out.teamsTakenOver) bustRows('Teams');
    }

    // 4. Employees row + every team membership.
    out.employeeDeleted = !!deleteEmployee({ hNumber: dropH }).ok;

    // 5. Per-number rows the kept number already has its own of.
    out.metricsRowsDeleted = deleteRowsWhere('InstallerMetrics', 'hNumber', dropH).length;
    out.planRowsDeleted    = deleteRowsWhere('WorklistPlans', 'hNumber', dropH).length;

    // 6. Rows that belong to the person, not the number.
    out.inboxRowsMoved     = renameHNumber('WorklistInbox', dropH, keepH);
    out.siteVisitRowsMoved = renameHNumber('SiteVisits', dropH, keepH);

    // 7. Lifetime metrics for the kept number (rolled up by name).
    refreshInstallerMetrics(keepH, name);

    Logger.log('mergeEmployees: ' + JSON.stringify(out));
    return out;
  } finally { lock.releaseLock(); }
}

/** Delete every data row of `tab` whose `col` cell equals `value` (trimmed),
 *  bottom-up so the indices stay valid. Returns the deleted rows as
 *  header-keyed objects. A missing tab or column deletes nothing. */
function deleteRowsWhere(tab, col, value) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  if (!sh || sh.getLastRow() < 2) return [];
  const data = sh.getDataRange().getValues();
  const H = data[0].map(String), c = H.indexOf(col);
  if (c === -1) return [];
  const want = String(value).trim(), gone = [];
  for (let r = data.length - 1; r >= 1; r--) {
    if (String(data[r][c]).trim() !== want) continue;
    const o = {}; H.forEach((h, j) => { o[h] = data[r][j]; });
    gone.unshift(o);
    sh.deleteRow(r + 1);
  }
  if (gone.length) bustRows(tab);
  return gone;
}

/** Rewrite the `hNumber` cell from `fromH` to `toH` on every row of `tab`.
 *  Column-only write. Returns the number of rows changed. */
function renameHNumber(tab, fromH, toH) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  if (!sh || sh.getLastRow() < 2) return 0;
  const data = sh.getDataRange().getValues();
  const c = data[0].map(String).indexOf('hNumber');
  if (c === -1) return 0;
  let n = 0;
  const col = data.slice(1).map(r => {
    if (String(r[c]).trim() === fromH) { n++; return [toH]; }
    return [r[c]];
  });
  if (n) { sh.getRange(2, c + 1, col.length, 1).setValues(col); bustRows(tab); }
  return n;
}

/** Ensures every required Teams column exists by name, appending any that are
 *  missing to the right. Handles any old schema variant (some sheets were
 *  created before captainName/subName/memberLetters existed). Safe on every
 *  save — it's a no-op once all columns are present. */
function ensureTeamsColumns() {
  ensureColumns('Teams', ['boatName', 'captainName', 'subName', 'memberLetters',
    'type', 'startAddress', 'startLat', 'startLng']);
}

/** Same auto-append for Employees, so the home-location columns exist before a
 *  crew admin save writes them even if setupSheets() hasn't been re-run yet. */
function ensureEmployeesColumns() {
  ensureColumns('Employees', ['subName', 'homeAddress', 'homeLat', 'homeLng']);
}

/** Append any of `cols` missing from the tab's header row, on the right. A no-op
 *  once all are present. Shared by the ensure*Columns helpers so a save never
 *  silently drops a field whose column doesn't exist yet (upsertByHeader only
 *  writes headers that are already columns). */
function ensureColumns(tabName, cols) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastColumn() === 0) return;
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  let next = sh.getLastColumn() + 1, appended = false;
  cols.forEach(col => {
    if (headers.indexOf(col) === -1) {
      sh.getRange(1, next).setValue(col).setFontWeight('bold');
      next++; appended = true;
    }
  });
  if (appended) bustRows(tabName);
}

/** Resolve a typed-in crew name to an employee H number, creating the Employees
 *  row when the name is new. Matches an existing employee by full name first
 *  (case-insensitive) so re-typing someone never makes a duplicate. Unlike
 *  saveEmployee this allows a single-word name (last name left blank). */
function ensureEmployeeByName(name) {
  name = String(name == null ? '' : name).trim();
  if (!name) return '';
  const match = employeesList().filter(e => fullName(e).toLowerCase() === name.toLowerCase())[0];
  if (match) return match.hNumber;
  const parts = name.split(/\s+/);
  const first = parts.shift();
  const last  = parts.join(' ');
  const h = newId();
  upsertByHeader('Employees', 'hNumber', h,
    { hNumber: h, firstName: first, lastName: last, active: true });
  return h;
}

/** Create a boat, or update one in place when its id is supplied. memberLetters
 *  is stored as a JSON map of employee number → team letter ({"H100":"A"}).
 *  newMembers ([{name, letter}]) are typed-in crew not yet in Employees; each is
 *  auto-created (or linked by name) and folded into memberLetters by H number. */
function saveTeam(b) {
  ensureTeamsColumns();
  const memberLetters = normalizeLetters(parseMemberLetters(b.memberLetters));
  (Array.isArray(b.newMembers) ? b.newMembers : []).forEach(m => {
    const h = ensureEmployeeByName(m && m.name);
    const L = String(m && m.letter == null ? '' : m.letter).trim().toUpperCase();
    if (h && L) memberLetters[h] = L;
  });
  const captainName   = String(b.captainName == null ? '' : b.captainName).trim();
  const subName       = String(b.subName == null ? '' : b.subName).trim();

  // Remember any new captain / sub names so they're in next time's dropdowns.
  ensureName('Captains', captainName);
  ensureName('Subs', subName);

  const id = b.id ? String(b.id) : newId();
  const teamFields = {
    id: id,
    boatNumber:    String(b.boatNumber == null ? '' : b.boatNumber).trim(),
    boatName:      String(b.boatName == null ? '' : b.boatName).trim(),
    captainName:   captainName,
    subName:       subName,
    memberLetters: JSON.stringify(memberLetters),
    type:          normWorkType(b.type)
  };
  // Start (meet-up) location rides only when the request carries it, so a save
  // from an old client without the field never blanks it. Coords ride with the address.
  if (b.startAddress != null) {
    teamFields.startAddress = String(b.startAddress).trim();
    teamFields.startLat = numOrNull(b.startLat);
    teamFields.startLng = numOrNull(b.startLng);
  }
  const r = upsertByHeader('Teams', 'id', b.id ? id : null, teamFields);
  const res = { ok: true, id: id };
  res[r.created ? 'created' : 'updated'] = true;
  return res;
}

function deleteTeam(b) {
  if (!b.id) return { ok: false, error: 'id required' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Teams');
  const data = sh.getDataRange().getValues();
  const idCol = data[0].indexOf('id');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]) === String(b.id)) {
      sh.deleteRow(i + 1);
      bustRows('Teams');
      return { ok: true, id: b.id, deleted: true };
    }
  }
  return { ok: false, error: 'id not found' };
}

/** Strip a departed employee off every boat. Captains/subs aren't employees,
 *  so those slots are left alone. */
function removeEmployeeFromTeams(h) {
  h = String(h).trim();
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Teams');
  const data = sh.getDataRange().getValues();
  const memCol = data[0].indexOf('memberLetters');
  for (let i = 1; i < data.length; i++) {
    const obj = parseMemberLetters(data[i][memCol]);
    if (h in obj) {
      delete obj[h];
      sh.getRange(i + 1, memCol + 1).setValue(JSON.stringify(obj));
      SpreadsheetApp.flush();
      bustRows('Teams');
    }
  }
}

// Crew/team lookups used by endOfDay's auto-fill.
function fullName(e) { return e ? (e.firstName + ' ' + e.lastName).trim() : ''; }
// hNumber → employee index, built once per request (bustRows('Employees')
// clears it). nameOfH/employeeByH get called inside per-member loops
// (teamHeader, boatDispatchSum, recordBoatDay), so an O(1) lookup here keeps
// those loops from re-scanning the Employees tab every iteration.
function empIndex() {
  if (!EMP_IDX) {
    EMP_IDX = {};
    employeesList().forEach(e => { EMP_IDX[e.hNumber] = e; });
  }
  return EMP_IDX;
}
function employeeByH(h) { return empIndex()[String(h).trim()] || null; }
function nameOfH(h) { return fullName(employeeByH(h)); }
function teamForEmployee(h) {
  h = String(h).trim();
  return teamsList().filter(t => h in t.memberLetters)[0] || null;
}
/** The header block the daily log auto-fills for this installer's boat:
 *  partner = the others on the boat who share this installer's letter; captain +
 *  sub (free-text names, shared across the boat); boatTeam = boat number + the
 *  installer's letter ("11A"); and the boat name. */
function teamHeader(team, selfH) {
  if (!team) return { partner: '', captain: '', sub: '', boatTeam: '', boatName: '' };
  selfH = String(selfH || '').trim();
  const letter = team.memberLetters[selfH] || '';
  const partners = Object.keys(team.memberLetters)
    .filter(h => h !== selfH && letter && team.memberLetters[h] === letter)
    .map(nameOfH).filter(Boolean);
  return { partner: partners.join(', '), captain: team.captainName, sub: team.subName,
           boatTeam: (team.boatNumber + letter),   // e.g. "11A"
           boatName: team.boatName };
}

/** Parse a stored member→letter map (JSON object {hNumber:"A"}) into an object.
 *  Tolerates a blank cell or a legacy JSON array of H numbers (those members
 *  come back with no letter assigned). */
function parseMemberLetters(v) {
  if (v == null || v === '') return {};
  if (typeof v === 'object' && !Array.isArray(v)) return v;
  const s = String(v).trim();
  if (s.charAt(0) === '{') {
    try { const o = JSON.parse(s); if (o && typeof o === 'object') return o; } catch (e) {}
  }
  if (s.charAt(0) === '[') {   // legacy memberHs array → assign default letter 'A' so members survive migration
    try { const a = JSON.parse(s); if (Array.isArray(a)) { const o = {}; a.forEach(h => { const hh = String(h).trim(); if (hh) o[hh] = 'A'; }); return o; } } catch (e) {}
  }
  return {};
}
/** Trim/upper-case the letters and drop any blank H number or blank letter. */
function normalizeLetters(obj) {
  const out = {};
  Object.keys(obj || {}).forEach(h => {
    const hh = String(h).trim(), L = String(obj[h] == null ? '' : obj[h]).trim().toUpperCase();
    if (hh && L) out[hh] = L;
  });
  return out;
}

// ── Reads ──────────────────────────────────────────────────────────────────
function stopsFor(installer, date) {
  return rows('Stops').filter(r =>
    (!installer || sameName(r.installer, installer)) && dateOf(r.timestamp) === date);
}
function downtimeFor(installer, date) {
  return rows('Downtime').filter(r =>
    (!installer || sameName(r.installer, installer)) && dateOf(r.timestamp) === date);
}

/** One installer's stops + downtime over [from, to] (inclusive, Toronto dates),
 *  grouped by day and sorted oldest→newest. Each `rows()` read is scanned once,
 *  so this is one pass instead of a `day` call per date. Returns the same shape
 *  the phone's dayCache stores. */
function rangeData(installer, from, to) {
  const inRange = ts => { const d = dateOf(ts); return d && d >= from && d <= to; };
  const byDate = {};
  const bucket = d => byDate[d] || (byDate[d] = { date: d, stops: [], downtime: [] });
  rows('Stops').forEach(r => {
    if ((!installer || sameName(r.installer, installer)) && inRange(r.timestamp))
      bucket(dateOf(r.timestamp)).stops.push(r);
  });
  rows('Downtime').forEach(r => {
    if ((!installer || sameName(r.installer, installer)) && inRange(r.timestamp))
      bucket(dateOf(r.timestamp)).downtime.push(r);
  });
  return Object.keys(byDate).sort().map(d => byDate[d]);
}

function nearby(lat, lng, radiusM) {
  const done = rows('Stops').filter(r => r.lat !== '' && r.lng !== '');
  const hits = done
    .map(r => Object.assign(r, { distanceM: haversine(lat, lng, +r.lat, +r.lng) }))
    .filter(r => r.distanceM <= radiusM)
    .sort((a, b) => a.distanceM - b.distanceM);
  return { ok: true, alreadyDone: hits.length > 0, matches: hits };
}

/** Every stop, for the map + analytics viewer. The map plots the ones that
 *  have coordinates; the analytics view counts them all (a stop logged without
 *  GPS still counts toward installs/UTIs, it just can't be pinned). DONE
 *  markers are included so the map can show "already installed" spots — the
 *  viewer leaves them out of the install/UTI tallies. */
// True when a row's Toronto date lands inside the optional [from, to] window.
// Blank/missing bounds are open-ended, so windowless calls keep returning
// everything. Always compare via dateOf() — never a raw string slice.
function inWindow(d, from, to) {
  return !!d && (!from || d >= from) && (!to || d <= to);
}

function pins(from, to) {
  return { ok: true, pins: rows('Stops')
    .filter(r => (!from && !to) || inWindow(dateOf(r.timestamp), from, to))
    .map(r => ({
    id: r.id, timestamp: r.timestamp, installer: r.installer,
    workOrderId: r.workOrderId, unit: r.unit, address: r.address,
    lat: (r.lat === '' || r.lat == null) ? null : Number(r.lat),
    lng: (r.lng === '' || r.lng == null) ? null : Number(r.lng),
    newJNumber: r.newJNumber, oldJNumber: r.oldJNumber,
    meterRead: r.meterRead, status: r.status, utiReason: r.utiReason,
    notes: r.notes
  })) };
}

/** Tracker rows (the end-of-day running totals), for the viewer's trend
 *  charts, optionally windowed by [from, to]. The viewer still filters by
 *  installer + narrows the date range on its side. */
function tracker(from, to) {
  return { ok: true, tracker: rows('Tracker')
    .filter(r => (!from && !to) || inWindow(dateOf(r.date), from, to)) };
}

/** Downtime rows across ALL installers, optionally windowed by [from, to] on
 *  the row's Toronto date. Backs the reports page's open-day delay tallies —
 *  one call for the whole crew instead of a ?action=day per installer. */
function downtimeRows(from, to) {
  return { ok: true, downtime: rows('Downtime')
    .filter(r => (!from && !to) || inWindow(dateOf(r.timestamp), from, to)) };
}

/** Per-gap audit rows (the Timing tab), optionally windowed by [from, to].
 *  Feeds the analytics "avg time between meters" metric — the viewer filters
 *  by installer and averages the WO→WO gaps (type Travel / Flagged) on its side. */
function timing(from, to) {
  return { ok: true, timing: rows('Timing')
    .filter(r => (!from && !to) || inWindow(dateOf(r.date), from, to)) };
}

/** The daily boat-team snapshots (the BoatDays tab), optionally windowed by
 *  [from, to]. Feeds the viewer's boat-wide "log→log" metric (it groups stops by
 *  the boat each installer crewed that day) and is the historical record of who
 *  crewed which boat. Empty array if the tab doesn't exist yet (setupSheets()
 *  hasn't been re-run). */
function boatDays(from, to) {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('BoatDays')) return { ok: true, boatDays: [] };
  return { ok: true, boatDays: rows('BoatDays')
    .filter(r => (!from && !to) || inWindow(dateOf(r.date), from, to)) };
}

/** Dispatch rows, optionally windowed by [from, to]. A matched row is dated by
 *  its completedTime, an unmatched (still-pending) one by its requestTime —
 *  the same way map.html dates them for the "avg dispatch downtime" tile. */
function dispatchRows(from, to) {
  return { ok: true, dispatch: rows('Dispatch')
    .filter(r => (!from && !to)
      || inWindow(dateOf(r.completedTime || r.requestTime), from, to)) };
}

/** Drive-mode leg segments, optionally filtered to one installer (display name,
 *  like the other stop-derived reads) and windowed by [from, to] on the leg's
 *  date. Backs the map viewer's route replay. `gaps` is parsed back to an array;
 *  `encoded` is handed through for decodeTrack() on the client. */
function driveTracksRead(installer, from, to) {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DriveTracks')) {
    return { ok: true, driveTracks: [] };
  }
  const num = v => (v === '' || v == null) ? 0 : Number(v);
  return { ok: true, driveTracks: rows('DriveTracks')
    .filter(r => !installer || sameName(r.installer, installer))
    .filter(r => (!from && !to) || inWindow(dateOf(r.date), from, to))
    .map(r => {
      let gaps = [];
      try { gaps = JSON.parse(r.gaps || '[]'); } catch (e) { gaps = []; }
      return { id: r.id, date: r.date, installer: r.installer, workType: r.workType,
        startTime: num(r.startTime), endTime: num(r.endTime),
        pointCount: num(r.pointCount), distanceM: num(r.distanceM), driveMin: num(r.driveMin),
        avgSpeed: num(r.avgSpeed), maxSpeed: num(r.maxSpeed), gaps: gaps, encoded: r.encoded };
    }) };
}

/** An installer's OWN drive log for one day, for the "My audit" page on the phone.
 *
 *  Token-only, and NOT in ADMIN_GET. Owner's decision (2026-11-19), reversing
 *  2026-11-18 for this one case: an installer may see their own drive log. The
 *  office read of anyone's legs over any dates (`driveTracks`) stays gated.
 *
 *  What stands between the public token and a drive log here:
 *    - the name AND the H number that belongs to it (Employees). This is a check
 *      that the asker knows which installer they are, NOT a password: the
 *      token-only `roster` read hands out every H number. The owner was told.
 *    - one day per request, so a history cannot be pulled in one call.
 *  Do not widen either without the owner. Do not move `driveTracks` out of
 *  ADMIN_GET "to match": that read takes a blank installer and returns the crew. */
function myDriveTracksRead(installer, hNumber, from, to) {
  const who = String(installer == null ? '' : installer).trim();
  const h = String(hNumber == null ? '' : hNumber).trim();
  const owner = h ? fullName(employeeByH(h)) : '';
  if (!who || !owner || owner.toLowerCase() !== who.toLowerCase()) {
    return { ok: false, error: 'name and H number do not match' };
  }
  const day = String(from == null ? '' : from).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || String(to == null ? '' : to).trim() !== day) {
    return { ok: false, error: 'one day at a time' };
  }
  // The legs are stored under the name the phone logged with; ask for the roster's
  // spelling of it so a stray capital in Settings does not hide the log.
  return driveTracksRead(owner, day, day);
}

/** Everything the Audits pages need for ONE installer, for all dates: their
 *  printable logs, their Downtime rows and their Days bookends. The browser works
 *  out every figure from this (js/compute/audit.js), so a change of range, work
 *  mode or day costs no second request and the 6-minute limit is not in play.
 *
 *  Token-only, and NOT in ADMIN_GET: the installer's own "My audit" page calls it
 *  from the phone. Owner's decision (2026-11-18): a named installer's logged
 *  delays and close-out times are readable with the public token, as their stops
 *  already are through `day`/`range`. Drive logs are not: `driveTracks` stays
 *  gated. A blank name is refused outright so this can never return the crew.
 *
 *  Downtime rows are NOT filtered by workType. A gap delay is written with a
 *  blank workType, which reads as boat, so a mode filter would drop every one of
 *  them from a land audit. The browser matches a row to its gap by its note. */
function auditRead(installer) {
  const who = String(installer == null ? '' : installer).trim();
  if (!who) return { ok: false, error: 'installer required' };
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const has = n => !!SpreadsheetApp.getActiveSpreadsheet().getSheetByName(n);
  const stops = rows('Stops')
    .filter(r => sameName(r.installer, who) && printable[String(r.status || '').toUpperCase()])
    .map(r => ({ id: r.id, timestamp: r.timestamp, status: r.status,
      workOrderId: r.workOrderId, address: r.address,
      lat: numCoord(r.lat), lng: numCoord(r.lng),
      notes: r.notes == null ? '' : r.notes, utiReason: r.utiReason == null ? '' : r.utiReason }));
  const downtime = !has('Downtime') ? [] : rows('Downtime')
    .filter(r => sameName(r.installer, who))
    .map(r => ({ id: r.id, timestamp: r.timestamp, category: r.category,
      minutes: r.minutes, workOrderId: r.workOrderId, note: r.note }));
  const days = !has('Days') ? [] : rows('Days')
    .filter(r => sameName(r.installer, who))
    .map(r => ({ date: dateOf(r.date), departure: clockHHMM(r.departure),
      returned: clockHHMM(r.returned) }));
  // The comment typed at End of day. It is on the Tracker row, so a day that was
  // never closed has none. Only the comment leaves that tab here: the `tracker` read
  // itself stays in ADMIN_GET.
  const comments = !has('Tracker') ? [] : rows('Tracker')
    .filter(r => sameName(r.installer, who) && String(r.notes == null ? '' : r.notes).trim())
    .map(r => ({ date: dateOf(r.date), text: String(r.notes) }));
  return { ok: true, installer: who, stops: stops, downtime: downtime, days: days, comments: comments };
}

// ── Helpers ──────────────────────────────────────────────────────────────
// True if a row with this id already exists. Reads only the id column (column A,
// the first header for every id-bearing tab) so the idempotency check stays cheap
// versus a full rows() load on the per-stop write path.
function idExists(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return false;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  const want = String(id);
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === want) return true;
  return false;
}

// Request-scoped memo for rows(): Apps Script re-initializes globals on every
// execution, so this caches within ONE doGet/doPost only — a `day` read that
// touches Stops six times scans the sheet once. Every write site must call
// bustRows(tab) so a read-after-write inside the same request stays fresh.
const ROWS_MEMO = {};
let EMP_IDX = null;   // hNumber → employee, rebuilt lazily (see empIndex)

// On top of the per-request memo, the small slow-changing tabs also sit in
// CacheService ACROSS requests (6h TTL, ~90KB guard vs the 100KB/key limit —
// 75 employees is ~6KB). Roster data is read by nearly every action (name
// lookups, team joins, the roster GET) but only changes when an admin saves,
// so the write sites' bustRows() also evicts the CacheService copy. A
// cross-instance race can serve a roster a few seconds stale right after an
// admin edit — accepted: teams.html re-fetches after each save anyway, and no
// field write depends on second-level roster freshness. The big/hot tabs
// (Stops, Downtime, …) are deliberately NOT here: too large for the 100KB cap
// and written on every log.
const CACHED_TABS = { Employees: 1, Teams: 1, Captains: 1, Subs: 1, Metrics: 1 };
const CACHED_TABS_TTL_S = 21600;   // 6h, the CacheService max
function scriptCache() {
  try { return CacheService.getScriptCache(); } catch (e) { return null; }
}

function bustRows(tabName) {
  delete ROWS_MEMO[tabName];
  if (tabName === 'Employees') EMP_IDX = null;
  if (CACHED_TABS[tabName]) {
    const c = scriptCache();
    if (c) try { c.remove('rows:' + tabName); } catch (e) {}
  }
}

function rows(tabName) {
  if (ROWS_MEMO[tabName]) return ROWS_MEMO[tabName];
  const cacheable = !!CACHED_TABS[tabName];
  if (cacheable) {
    const c = scriptCache();
    const hit = c && c.get('rows:' + tabName);
    if (hit) {
      try { return (ROWS_MEMO[tabName] = JSON.parse(hit)); } catch (e) {}
    }
  }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  const data = sh.getDataRange().getValues();
  const headers = data.shift();
  const mapped = data.map(row => {
    const o = {};
    // Sheets silently coerces a naive timestamp string into a Date in the cell;
    // JSON.stringify would then serialize it as UTC ("…Z"), leaking the Toronto↔UTC
    // offset into every reader. Normalize any Date back to the app's naive
    // Toronto-local string contract here, at the single read boundary.
    headers.forEach((h, i) => o[h] = (row[i] instanceof Date)
      ? Utilities.formatDate(row[i], TIMEZONE, 'yyyy-MM-dd HH:mm:ss') : row[i]);
    return o;
  });
  if (cacheable) {
    const c = scriptCache();
    if (c) {
      const s = JSON.stringify(mapped);
      if (s.length < 90000) try { c.put('rows:' + tabName, s, CACHED_TABS_TTL_S); } catch (e) {}
    }
  }
  return (ROWS_MEMO[tabName] = mapped);
}

/** Write a record keyed by header NAME, not column position, so a reordered
 *  sheet can't scramble data (rows() already reads by name; this keeps writes
 *  symmetric). `fields` is a {header: value} map. The row whose keyField cell
 *  equals keyValue is overwritten in place — cells whose header isn't in
 *  `fields` keep their current value; if no match (or keyValue is blank/null) a
 *  new row is appended with only the named cells filled. Returns {created}. */
function upsertByHeader(tabName, keyField, keyValue, fields) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  const data = sh.getDataRange().getValues();
  const headers = data[0];
  const build = existing => headers.map((h, j) =>
    (h in fields) ? fields[h] : (existing ? existing[j] : ''));

  const keyCol = headers.indexOf(keyField);
  if (keyCol !== -1 && keyValue !== '' && keyValue != null) {
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][keyCol]).trim() === String(keyValue).trim()) {
        sh.getRange(i + 1, 1, 1, headers.length).setValues([build(data[i])]);
        bustRows(tabName);
        return { created: false };
      }
    }
  }
  sh.appendRow(build(null));
  bustRows(tabName);
  return { created: true };
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function json(obj)      { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function now()          { return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss'); }
function today()        { return Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd'); }
function newId()        { return Date.now() + '-' + Math.random().toString(36).slice(2, 8); }
// Parse a Toronto-local "yyyy-MM-dd HH:mm[:ss]" (or ISO 'T' form) into a Date.
// Any trailing zone marker is ignored — both the request time and the stop
// timestamp are naive Toronto strings, so a component-wise Date keeps the diff exact.
function parseLocal(s) {
  const m = String(s == null ? '' : s).replace('T', ' ')
    .match(/(\d{4})-(\d\d)-(\d\d)[ ](\d{1,2}):(\d\d)(?::(\d\d))?/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6] || 0) : null;
}
// Epoch ms from a Date or a Toronto-local string; null if unparseable. A Sheets
// datetime cell can read back as a Date, so the dispatch matcher accepts both.
function localMs(v) {
  if (v instanceof Date) return v.getTime();
  const d = parseLocal(v);
  return d ? d.getTime() : null;
}
// Canonical Toronto 'yyyy-MM-dd HH:mm:ss' from a Date or local string (echoes the
// raw value back if unparseable) — so completedTime can be compared exactly.
function localStamp(v) {
  const ms = localMs(v);
  return ms == null ? String(v == null ? '' : v)
                    : Utilities.formatDate(new Date(ms), TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}
/** The single source of truth for dispatch matching. Pairs every requested
 *  meter (Dispatch) to the completed install (Stops, status INSTALLED/UTI)
 *  carrying the same oldJ — each request taking the earliest still-unused
 *  install at/after its requestTime, so two requests for one meter can't both
 *  claim a single install. For each pair it FILLS that Dispatch row
 *  (installer/completedTime/minutes/matched='Y'), then persists the rounded mean
 *  wait to the Metrics tab (`avgDispatchTime`) and returns it (null if nothing
 *  pairs). Retroactive and idempotent — re-runs converge; unmatched rows are
 *  left untouched. */
function avgDispatchTime() {
  const norm = v => String(v == null ? '' : v).trim().toUpperCase();
  const installs = rows('Stops')
    .filter(r => { const s = norm(r.status); return s === 'INSTALLED' || s === 'UTI'; })
    .map(r => ({ oldJ: norm(r.oldJNumber), t: localMs(r.timestamp),
                 ts: localStamp(r.timestamp), installer: r.installer || '', used: false }))
    .filter(r => r.oldJ && r.t != null);

  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Dispatch');
  const data = sh.getDataRange().getValues();
  const H = data[0]; const c = n => H.indexOf(n);
  // Row indices sorted by requestTime so earliest requests claim installs first.
  const reqIdx = [];
  for (let r = 1; r < data.length; r++) {
    const t = localMs(data[r][c('requestTime')]);
    if (norm(data[r][c('oldJNumber')]) && t != null)
      reqIdx.push({ r: r, t: t, reqDate: dateOf(data[r][c('requestTime')]) });
  }
  reqIdx.sort((a, b) => a.t - b.t);

  // First pass: pair each request to its earliest unused install. A pair whose
  // install lands on a later day than the request is "cross-day" — its raw wait is
  // many overnight hours, so it's kept out of the mean (and recorded below as
  // avg×1.25, not the raw gap) so it can't inflate the running average.
  const pairs = [];
  reqIdx.forEach(({ r, t, reqDate }) => {
    const oldJ = norm(data[r][c('oldJNumber')]);
    let best = null;
    installs.forEach(inst => {
      if (inst.used || inst.oldJ !== oldJ || inst.t < t) return;
      if (!best || inst.t < best.t) best = inst;
    });
    if (!best) return;
    best.used = true;
    pairs.push({ r: r, best: best, rawMin: Math.max(0, Math.round((best.t - t) / 60000)),
                 sameDay: dateOf(best.ts) === reqDate });
  });

  // Mean from same-day pairs only; cross-day pairs are recorded at avg×1.25.
  const ok = pairs.filter(p => p.sameDay && !isNaN(p.rawMin) && p.rawMin > 0).map(p => p.rawMin);
  const avg = ok.length ? Math.round(ok.reduce((a, x) => a + x, 0) / ok.length) : null;
  const crossMin = avg == null ? null : Math.round(avg * 1.25);

  // Second pass: fill each matched row. Only writes a row whose value changes.
  pairs.forEach(({ r, best, rawMin, sameDay }) => {
    const minutes = sameDay ? rawMin : (crossMin == null ? rawMin : crossMin);
    if (String(data[r][c('matched')]).trim().toUpperCase() !== 'Y'
        || Number(data[r][c('minutes')]) !== minutes
        || localStamp(data[r][c('completedTime')]) !== best.ts
        || !sameName(data[r][c('installer')], best.installer)) {
      data[r][c('installer')]     = best.installer;
      data[r][c('completedTime')] = best.ts;
      data[r][c('minutes')]       = minutes;
      data[r][c('matched')]       = 'Y';
      sh.getRange(r + 1, 1, 1, H.length).setValues([data[r]]);
      bustRows('Dispatch');
    }
  });

  ensureMetricsTab();
  upsertByHeader('Metrics', 'metric', 'avgDispatchTime',
    { metric: 'avgDispatchTime', value: avg == null ? '' : avg, updated: now() });
  return avg;
}

// Read a stored Metrics value by name as a Number, or null if absent/blank.
function readMetric(name) {
  ensureMetricsTab();
  const hit = rows('Metrics').find(r => String(r.metric).trim() === name);
  if (!hit || hit.value === '' || hit.value == null) return null;
  const n = Number(hit.value);
  return isNaN(n) ? null : n;
}

// Create the Metrics tab (with headers) on the fly if setupSheets() hasn't been
// re-run yet, so the dispatch code can't throw on an older sheet.
function ensureMetricsTab() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName('Metrics')) ensureTab(ss, 'Metrics', METRICS_HEADERS);
}

// ── Per-installer lifetime metrics (InstallerMetrics tab) ───────────────────
// Lazy tab creator, mirroring ensureMetricsTab, so a refresh can't throw on a
// sheet where setupSheets() hasn't been re-run yet.
function ensureInstallerMetricsTab() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureTab(ss, 'InstallerMetrics', INSTALLER_METRICS_HEADERS);
}

/** Roll up ONE installer's lifetime metrics and upsert their InstallerMetrics
 *  row (keyed on H number). Computes each metric three ways — combined, boat-only,
 *  land-only (rollupInstallerMode) — into one wide row (boat-/land-prefixed
 *  column groups). Re-sums the Tracker per-day rows + Days bookends (name-keyed,
 *  sameName — same-name installers merge, the app's standing limitation) rather
 *  than adding a delta, so re-closing or regenerating a day is naturally
 *  idempotent. avgLogMin comes from a lifetime Stops gap scan (installerAvgLogMin).
 *  Cheap when called inside a request that already read Stops/Downtime/Tracker
 *  (all memoized). Called at end-of-day, on a closed-day rebuild, and for every
 *  installer by backfillInstallerMetrics(). */
function refreshInstallerMetrics(hNumber, name) {
  const h = String(hNumber == null ? '' : hNumber).trim();
  if (!h) return;
  const nm = String(name == null ? '' : name).trim();
  ensureInstallerMetricsTab();

  // Attribute each Days (hours) row to the work mode of that installer's Tracker
  // row for the same date — Days itself carries no workType. Built once, reused
  // by all three mode roll-ups below.
  const dayType = {};
  rows('Tracker').filter(r => sameName(r.installer, nm)).forEach(r => {
    const d = dateOf(r.date);
    if (d) dayType[d] = normWorkType(r.workType);
  });

  const all  = rollupInstallerMode(nm, 'all',  dayType);
  const boat = rollupInstallerMode(nm, 'boat', dayType);
  const land = rollupInstallerMode(nm, 'land', dayType);

  const row = {
    hNumber: h, name: nm, firstDay: all.firstDay, lastDay: all.lastDay, updated: now()
  };
  INSTALLER_METRIC_KEYS.forEach(k => {
    const cap = k[0].toUpperCase() + k.slice(1);
    row[k]          = all[k];      // combined (unprefixed)
    row['boat' + cap] = boat[k];
    row['land' + cap] = land[k];
  });
  row.recent30AvgLogMin = installerRecentAvgLogMin(nm, 'all', 30);
  row.boatRecent30AvgLogMin = installerRecentAvgLogMin(nm, 'boat', 30);
  row.landRecent30AvgLogMin = installerRecentAvgLogMin(nm, 'land', 30);
  applyOnSiteMetrics(row, nm);   // the measured dwell model behind route ETAs
  applyDayShapeMetrics(row, nm); // the usual first log and delay per stop
  upsertByHeader('InstallerMetrics', 'hNumber', h, row);
}

/** Roll up one installer's metrics scoped to a work mode ('all' | 'boat' | 'land').
 *  Filters Tracker/Stops/Downtime by their workType column; a Days row counts when
 *  the day's Tracker workType matches (via the prebuilt dayType map). Returns the
 *  metric fields (no key/identity/updated — the caller adds those). */
function rollupInstallerMode(nm, mode, dayType) {
  const gv = v => Number(v) || 0;
  const inMode = wt => mode === 'all' || normWorkType(wt) === mode;

  const trk = rows('Tracker').filter(r => sameName(r.installer, nm) && inMode(r.workType));
  let installs = 0, utis = 0, visited = 0, unacc = 0, dtMin = 0, firstDay = '', lastDay = '';
  trk.forEach(r => {
    installs += gv(r.installed); utis += gv(r.uti);
    visited += gv(r.visited); unacc += gv(r.unaccounted);
    dtMin += gv(r.downtimeTotalMin);
    const d = dateOf(r.date);
    if (d) { if (!firstDay || d < firstDay) firstDay = d; if (!lastDay || d > lastDay) lastDay = d; }
  });
  const daysWorked = trk.length;
  const totalLogs = installs + utis + visited + unacc;

  let hoursWorked = 0;
  rows('Days').filter(r => sameName(r.installer, nm)).forEach(r => {
    if (!(mode === 'all' || dayType[dateOf(r.date)] === mode)) return;
    const dep = clockSec(r.departure), ret = clockSec(r.returned);
    if (dep != null && ret != null && ret > dep) hoursWorked += (ret - dep) / 3600;
  });
  hoursWorked = Math.round(hoursWorked * 10) / 10;

  const avgLogMin = installerAvgLogMin(nm, 0, mode);   // 0 = lifetime
  const meters = installs + utis;   // the "meter" work the target field counts
  const avgPerDay  = daysWorked ? Math.round(meters / daysWorked) : '';
  const avgPerHour = hoursWorked > 0 ? Math.round((meters / hoursWorked) * 10) / 10 : '';

  return {
    firstDay: firstDay, lastDay: lastDay, daysWorked: daysWorked,
    hoursWorked: hoursWorked, totalLogs: totalLogs, installs: installs, utis: utis,
    visited: visited, unaccounted: unacc, downtimeMin: dtMin,
    avgLogMin: avgLogMin == null ? '' : avgLogMin,
    avgPerDay: avgPerDay, avgPerHour: avgPerHour
  };
}

/** Mean minutes between consecutive logged stops for an installer — the "avg log
 *  time" the planner sizes days with. Lifetime by default (windowDays <= 0 or
 *  omitted); pass a positive windowDays for a trailing-window pace. Optional
 *  workType ('boat' | 'land') scopes it to one mode. Same-day consecutive
 *  printable-stop gaps summed, minus that scope's LUNCH/BREAK minutes (so lunch/
 *  break, which the planner adds back explicitly, don't inflate the per-meter
 *  cadence), divided by the gap count. Returns null with no gaps. */
function installerAvgLogMin(name, windowDays, workType) {
  const nm = String(name == null ? '' : name).trim();
  if (!nm) return null;
  const mode = workType || 'all';                 // 'all' | 'boat' | 'land'
  const inMode = wt => mode === 'all' || normWorkType(wt) === mode;
  // windowDays <= 0 (or omitted) => lifetime, no date window.
  const days = windowDays > 0 ? windowDays : 0;
  const to = days ? today() : null;
  const from = days ? Utilities.formatDate(new Date(Date.now() - days * 86400000), TIMEZONE, 'yyyy-MM-dd') : null;
  const inWindow = d => !days || (d >= from && d <= to);
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const byDate = {};
  rows('Stops').forEach(r => {
    if (!sameName(r.installer, nm)) return;
    if (!inMode(r.workType)) return;
    if (!printable[String(r.status || '').trim().toUpperCase()]) return;
    const d = dateOf(r.timestamp);
    if (!d || !inWindow(d)) return;
    const sec = secOfDay(r.timestamp);
    if (sec == null) return;
    (byDate[d] = byDate[d] || []).push(sec);
  });
  let breakMin = 0;
  rows('Downtime').forEach(r => {
    const c = String(r.category || '').trim().toUpperCase();
    if (c !== 'LUNCH' && c !== 'BREAK') return;
    if (!sameName(r.installer, nm)) return;
    if (!inMode(r.workType)) return;
    const d = dateOf(r.timestamp);
    if (!d || !inWindow(d)) return;
    breakMin += Number(r.minutes) || 0;
  });
  let sum = 0, cnt = 0;
  Object.keys(byDate).forEach(d => {
    const secs = byDate[d].sort((a, b) => a - b);
    for (let i = 1; i < secs.length; i++) {
      const g = (secs[i] - secs[i - 1]) / 60;
      if (g > 0) { sum += g; cnt++; }
    }
  });
  if (!cnt) return null;
  return Math.round(Math.max(0, sum - breakMin) / cnt);
}

/** Current planning pace from the latest N distinct worked days, rather than a
 * calendar window. This keeps a seasonal or part-time installer at 30 actual
 * route days of evidence. The gap/break rules intentionally match
 * installerAvgLogMin(). */
function installerRecentAvgLogMin(name, workType, workdays) {
  const nm = String(name == null ? '' : name).trim();
  if (!nm) return '';
  const mode = workType || 'all';
  const inMode = wt => mode === 'all' || normWorkType(wt) === mode;
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const byDate = {};
  rows('Stops').forEach(r => {
    if (!sameName(r.installer, nm) || !inMode(r.workType)) return;
    if (!printable[String(r.status || '').trim().toUpperCase()]) return;
    const d = dateOf(r.timestamp), sec = secOfDay(r.timestamp);
    if (!d || sec == null) return;
    (byDate[d] = byDate[d] || []).push(sec);
  });
  const selected = Object.keys(byDate).sort().reverse().slice(0, Math.max(1, Number(workdays) || 30));
  const selectedSet = {}; selected.forEach(d => { selectedSet[d] = 1; });
  let sum = 0, cnt = 0, breakMin = 0;
  selected.forEach(d => {
    const secs = byDate[d].sort((a, b) => a - b);
    for (let i = 1; i < secs.length; i++) {
      const gap = (secs[i] - secs[i - 1]) / 60;
      if (gap > 0) { sum += gap; cnt++; }
    }
  });
  rows('Downtime').forEach(r => {
    const c = String(r.category || '').trim().toUpperCase();
    if ((c !== 'LUNCH' && c !== 'BREAK') || !sameName(r.installer, nm) || !inMode(r.workType)) return;
    if (selectedSet[dateOf(r.timestamp)]) breakMin += Number(r.minutes) || 0;
  });
  return cnt ? Math.round(Math.max(0, sum - breakMin) / cnt) : '';
}

// ── Measured on-site (dwell) time ────────────────────────────────────────────
//
// A route ETA is built as  arrival = previous departure + drive,  departure =
// arrival + DWELL (js/route-constraints.js simulateDay). Real road durations have
// always answered the drive half. The dwell half was one flat number for every
// stop on every route: the installer's log-to-log pace minus a HARDCODED ten-minute
// guess at the drive that pace already contains. These functions measure it
// instead, from data the crew already produces at end of day — no new taps, no new
// order fields, nothing to backfill by hand.
//
// Everything below rests on one sample. For two consecutive logged stops:
//
//   gap = log(i) − log(i−1) = drive to stop i + work at stop i + interruptions
//
// The interruptions are exactly the gap-tagged Downtime rows the crew allocates in
// the end-of-day travel review, so subtracting them leaves drive + work. Regressing
// the remainder against the distance moved splits those two: the INTERCEPT is the
// work (on-site minutes) and the SLOPE is the installer's real travel rate — which
// is the same quantity the hardcoded ten minutes was guessing at. The sample is
// attributed to the ARRIVING stop, matching how computeIdle() attributes Timing rows.
//
// Note this nets out every gap-tagged category (isGapDeduction), where
// installerRecentAvgLogMin only nets out LUNCH/BREAK. DISPATCH alone is about half
// the Downtime rows, and it is waiting for a meter, not installing one.

const DWELL_SAME_SITE_M       = 60;    // moved less than this ⇒ another meter, one site
const DWELL_MAX_GAP_MIN       = 240;   // longer than this is a broken day, not a stop
const DWELL_MIN_FIT_SAMPLES   = 20;
const DWELL_MIN_EXTRA_SAMPLES = 5;
// Four visits, not two. Measured against the real export: 266 sites had been
// visited once, 22 twice, and the n=2 factors spanned 0.34–4.03 — that is noise
// wearing a number, and it would have driven real ETAs. At this bar almost no site
// qualifies today and the tier simply does nothing, which is the correct amount to
// do with no evidence; it starts contributing on its own as repeat visits
// accumulate, with no code change.
const DWELL_MIN_SITE_SAMPLES  = 4;
// Shrink a factor toward 1 by how much evidence stands behind it, so a site that
// just cleared the bar nudges an ETA instead of doubling it.
const DWELL_SITE_SHRINK_K     = 4;
const DWELL_MIN_TRACK_SAMPLES = 15;
const DWELL_TRACK_MIN_MIN     = 2;     // a shorter stop-and-go is traffic, not a stop
const DWELL_TRACK_MAX_MIN     = 120;
// A parked hole only counts as on-site evidence when one of the installer's own
// logs landed inside it — otherwise a lunch, a coffee stop or a supply run is
// measured as an install, and at 15 samples a handful of those move the median.
// The grace covers the ordinary tap-after-pulling-away: a log a beat into the
// next leg still validates the hole it describes.
const DWELL_TRACK_LOG_GRACE_MIN = 2;
// …and the validating log must also be NEAR the parked truck (the previous
// leg's last recorded point vs the stop's own logged pin) — time alone can't
// tell "parked at the job" from "parked at the depot while the partner logged
// across town". Generous on purpose: rural driveways run long and the recorder
// phone sits in the car while the installer walks to the meter. The check is a
// tightener, never a sample-killer — a leg with no polyline or a stop with no
// pin skips it rather than losing the sample.
const DWELL_TRACK_NEAR_M = 300;
const DWELL_ONSITE_FLOOR      = 5;
const DWELL_ONSITE_CEIL       = 90;
// A site factor within this band changes no ETA worth shipping over a truck's
// connection, so those sites are dropped from the payload entirely.
const DWELL_SITE_FLAT_LO      = 0.85;
const DWELL_SITE_FLAT_HI      = 1.15;

// Street-address suffix/direction expansion. A VERBATIM copy of js/roadgraph.js's
// tables — Apps Script cannot import the module, and tests/route-dwell-parity.test.mjs
// evaluates this function against the real siteKey() so the two cannot drift.
const DWELL_SUFFIXES = {
  st:'street', str:'street', rd:'road', ave:'avenue', av:'avenue', dr:'drive',
  blvd:'boulevard', blv:'boulevard', cres:'crescent', cr:'crescent', ln:'lane',
  hwy:'highway', ct:'court', crt:'court', pl:'place', ter:'terrace', terr:'terrace',
  trl:'trail', pkwy:'parkway', pky:'parkway', cir:'circle', sq:'square',
  gdns:'gardens', hts:'heights', pt:'point',
};
const DWELL_DIRECTIONS = {
  n:'north', s:'south', e:'east', w:'west',
  ne:'northeast', nw:'northwest', se:'southeast', sw:'southwest',
  north:'north', south:'south', east:'east', west:'west',
  northeast:'northeast', northwest:'northwest', southeast:'southeast', southwest:'southwest',
};

/** A site's identity: civic number + normalized street, mirroring siteKey() in
 *  js/route-dwell.js. The office TYPES a worklist address and the field LOGGED this
 *  one months earlier, so they must land on the same key.
 *  NOT keyed on coordinates — a Stops pin is a phone GPS fix and jitters tens of
 *  metres between visits to one property, while a worklist pin is geocoder output.
 *  The locality tail is dropped: a logged Stops address is usually a full geocoder
 *  string ("10 Island 19c, Carling, ON P0G 1G0, Canada") and a worklist order
 *  carries what the office typed ("10 Island 19c"). Take the first comma-segment
 *  that STARTS WITH A CIVIC NUMBER — some logged addresses are label-prefixed
 *  ("Town of, 14 Maple Heights Dr, Huntsville, …") and taking segment zero merged
 *  34 distinct Huntsville houses onto one key. */
function siteKeyOf(address) {
  const parts = String(address == null ? '' : address).split(',');
  let head = parts[0];
  for (let i = 0; i < parts.length; i++) {
    if (/^\s*\d/.test(parts[i])) { head = parts[i]; break; }
  }
  const s = String(head).trim();
  const m = s.match(/^(\d[\w-]*)\s+(.+)$/);
  const numRaw = m ? m[1] : '';
  const street = m ? m[2] : s;
  const words = String(street).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(String);
  if (!words.length) return '';
  // Suffixes expand anywhere EXCEPT the first word, so "St Andrews Rd" (Saint) is
  // not mangled into "street andrews road"; directions expand at any position.
  const road = words.map(function (w, i) {
    if (DWELL_DIRECTIONS[w]) return DWELL_DIRECTIONS[w];
    if (i > 0 && DWELL_SUFFIXES[w]) return DWELL_SUFFIXES[w];
    return w;
  }).join(' ');
  if (!road) return '';
  const nm = String(numRaw).match(/\d+/);
  const n = nm ? Number(nm[0]) : 0;
  return n ? (n + ' ' + road) : road;
}

function dwellClamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function dwellMedian(list) {
  const a = list.slice().sort(function (x, y) { return x - y; });
  if (!a.length) return null;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
/** Drop the worst outliers before the real fit. An unlogged delay is
 *  indistinguishable from a slow install in this data, and ordinary least squares
 *  would let a handful of them set the intercept for every stop the installer ever
 *  visits.
 *  Trimmed by RESIDUAL against a first-pass fit, NOT by raw gap minutes. Trimming
 *  the slowest gaps outright looks equivalent and is not: the slowest gaps are
 *  mostly the longest drives, so it would shave the far end off the distance
 *  distribution, drag the slope down and push the intercept — the number actually
 *  shipped — up. A residual trim trims "surprisingly slow for this distance", which
 *  is what an unlogged delay actually looks like. */
function dwellTrimTail(samples, keepFraction) {
  if (samples.length < 3) return samples.slice();
  const first = dwellLeastSquares(
    samples.map(function (s) { return s.distanceM / 1000; }),
    samples.map(function (s) { return s.gapMin; }));
  if (!first) return samples.slice();
  const scored = samples.map(function (s) {
    return { s: s, r: Math.abs(s.gapMin - (first.intercept + first.slope * s.distanceM / 1000)) };
  }).sort(function (a, b) { return a.r - b.r; });
  return scored.slice(0, Math.max(2, Math.floor(scored.length * keepFraction)))
    .map(function (x) { return x.s; });
}
function dwellLeastSquares(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
  const denom = n * sxx - sx * sx;
  if (!denom) return null;                       // every stop at one distance
  const slope = (n * sxy - sx * sy) / denom;
  return { slope: slope, intercept: (sy - slope * sx) / n };
}
function hhmmToMinutes(text) {
  const m = String(text == null ? '' : text).match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Every usable consecutive-stop sample: { who, date, gapMin, distanceM, site }.
 *  `name` blank/null ⇒ the whole crew (what the site history needs — 463 stops split
 *  three ways is too thin to key by installer). `workdays` > 0 keeps only that many
 *  of each installer's most recent worked days, matching installerRecentAvgLogMin's
 *  "N actual route days" rule rather than a calendar window. */
function dwellSamples(name, workType, workdays) {
  const nm = String(name == null ? '' : name).trim();
  const mode = workType || 'all';
  const inMode = function (wt) { return mode === 'all' || normWorkType(wt) === mode; };
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const days = Math.max(0, Math.floor(Number(workdays) || 0));

  const byWho = {};
  rows('Stops').forEach(function (r) {
    const who = String(r.installer == null ? '' : r.installer).trim();
    if (!who || (nm && !sameName(who, nm))) return;
    if (!inMode(r.workType)) return;
    if (!printable[String(r.status || '').trim().toUpperCase()]) return;
    const d = dateOf(r.timestamp), sec = secOfDay(r.timestamp);
    if (!d || sec == null) return;
    const byDate = byWho[who] = byWho[who] || {};
    (byDate[d] = byDate[d] || []).push({
      sec: sec, address: r.address, lat: numCoord(r.lat), lng: numCoord(r.lng)
    });
  });

  // The crew's own end-of-day allocation of what each long gap actually was. This
  // is what separates "the install took an hour" from "dispatch took 40 of it".
  // Keyed on the gap's clock window, which is how gapNoteTimes() records it.
  // NOT filtered by work mode, as in dayShapePause: saveTravel writes these rows with
  // a blank workType, which reads as boat, so a mode filter dropped every one of them
  // from a land fit and the waiting was priced as installing. The key already names
  // one gap between two of this installer's logs in this mode, which is filter enough.
  const ded = {};
  rows('Downtime').forEach(function (r) {
    if (!isGapDeduction(String(r.category || '').trim().toUpperCase())) return;
    const who = String(r.installer == null ? '' : r.installer).trim();
    if (!who || (nm && !sameName(who, nm))) return;
    const m = gapNoteTimes(r.note), d = dateOf(r.timestamp);
    if (!m || !d) return;
    const k = who + '|' + d + '|' + hhmmToMinutes(m[1]) + '|' + hhmmToMinutes(m[2]);
    ded[k] = (ded[k] || 0) + (Number(r.minutes) || 0);
  });

  const out = [];
  Object.keys(byWho).forEach(function (who) {
    const byDate = byWho[who];
    let dates = Object.keys(byDate).sort();
    if (days) dates = dates.slice(-days);
    dates.forEach(function (d) {
      const list = byDate[d].sort(function (a, b) { return a.sec - b.sec; });
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1], cur = list[i];
        const rawMin = (cur.sec - prev.sec) / 60;
        if (!(rawMin > 0) || rawMin > DWELL_MAX_GAP_MIN) continue;
        // FLOOR, not round: a gap note is written from HH:mm-formatted clock times,
        // which truncate. Rounding 08:59:43 up to 09:00 would miss its deduction.
        const k = who + '|' + d + '|' + Math.floor(prev.sec / 60) + '|' + Math.floor(cur.sec / 60);
        const gapMin = rawMin - (ded[k] || 0);
        if (!(gapMin > 0)) continue;
        if (prev.lat == null || prev.lng == null || cur.lat == null || cur.lng == null) continue;
        out.push({
          who: who, date: d, gapMin: gapMin,
          distanceM: haversine(prev.lat, prev.lng, cur.lat, cur.lng),
          site: siteKeyOf(cur.address)
        });
      }
    });
  });
  return out;
}

// Break minutes taken out of a day's overhead before the rest is called delay, when
// the installer has no measured pause time: the three planned breaks (15 + 30 + 15)
// are not the crew being held up.
const DAY_BREAK_MIN = 60;
const DAY_SHAPE_MIN_DAYS = 10;   // fewer qualifying days is no evidence
const DAY_SHAPE_MIN_LOGS = 5;    // a day thinner than this is not a route day

// The measured pause time (installerDayShape's pauseMinPerDay). Each gap between
// logs is measured against the usual time for its KIND, the median gap at that
// crow-flies distance, and only an overrun of PAUSE_OVER_MIN or more is a pause: a
// smaller one is the ordinary spread of the job. The kinds' upper bounds are in km,
// and the first is DWELL_SAME_SITE_M, so "next door" means what it means everywhere
// else in the dwell model.
const PAUSE_OVER_MIN = 10;
const PAUSE_KIND_KM = [DWELL_SAME_SITE_M / 1000, 0.5, 1, 2, 5, 10, Infinity];
const PAUSE_MIN_KIND_GAPS = 5;   // a kind thinner than this is measured against every gap
// Gap allocations that are NOT taken off a pause. A logged break or lunch is still
// break time, and this number is the break allowance. MISC_TRAVEL is travel, not a
// hold-up (legacy TRAVEL_TIME is already no deduction at all, per isGapDeduction).
const PAUSE_KEEP_CATS = { BREAK: 1, LUNCH: 1, MISC_TRAVEL: 1 };
// The window a measured pause is USED in, mirroring measuredPause in js/worklist.js:
// outside it the phone adds the fixed 60, so the delay must be netted against 60 too,
// or the card counts those minutes twice. tests/worklist-usual-start.test.mjs fails if
// the two drift. The stored pauseMinPerDay is what was measured, whatever the window.
const PAUSE_USABLE_MIN = 15;
const PAUSE_USABLE_MAX = 240;

/** One installer's day shape for a work mode, read off Stops:
 *    { usualFirstLogMin, delayPerStopMin, pauseMinPerDay, days }
 *  usualFirstLogMin is the median first log, in minutes after midnight (a plain
 *  number, never 'HH:mm', so the sheet cell stays numeric). pauseMinPerDay is the
 *  median day's pause time (dayShapePause). delayPerStopMin is what each stop costs
 *  beyond the work the ETA model prices and that pause time (DAY_BREAK_MIN when it
 *  is blank or outside PAUSE_USABLE_MIN..MAX, as on the phone): per day, the span
 *  less that modelled work and the pause, spread over
 *  the stops. Measuring the delay against the same pause the phone adds is what keeps
 *  the phone from counting the pause twice. All three are '' below DAY_SHAPE_MIN_DAYS
 *  qualifying days, which the phone reads as "no evidence, use the fallback";
 *  delayPerStopMin is also '' with no on-site fit, since there is then no model to
 *  measure it against. `workdays` keeps only the most recent qualifying days, as
 *  dwellSamples does.
 *
 *  It used to be measured against the day's MEDIAN gap, which is mostly quick
 *  next-door stops, so it understated the work and overstated the delay: 1.5 minutes
 *  a stop for the owner, 37 minutes on a 25-stop day his history does not contain.
 *
 *  `model` ({ onSiteMin, extraMeterMin, travelMinPerKm }) is the dwell model the
 *  caller already has; without one it is measured here the way applyOnSiteMetrics
 *  measures it. */
function installerDayShape(name, workType, workdays, model) {
  const nm = String(name == null ? '' : name).trim();
  const mode = workType || 'all';
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const keep = Math.max(0, Math.floor(Number(workdays) || 0));

  const byDate = {};
  rows('Stops').forEach(function (r) {
    const who = String(r.installer == null ? '' : r.installer).trim();
    if (!who || !sameName(who, nm)) return;
    if (mode !== 'all' && normWorkType(r.workType) !== mode) return;
    if (!printable[String(r.status || '').trim().toUpperCase()]) return;
    const d = dateOf(r.timestamp), sec = secOfDay(r.timestamp);
    if (!d || sec == null) return;
    (byDate[d] = byDate[d] || []).push({ sec: sec, lat: numCoord(r.lat), lng: numCoord(r.lng) });
  });

  let dates = Object.keys(byDate).filter(function (d) {
    return byDate[d].length >= DAY_SHAPE_MIN_LOGS;
  }).sort();
  if (keep) dates = dates.slice(-keep);

  if (dates.length < DAY_SHAPE_MIN_DAYS) {
    return { usualFirstLogMin: '', delayPerStopMin: '', pauseMinPerDay: '', days: dates.length };
  }

  const pause = dayShapePause(nm, byDate, dates);
  const breakMin = (pause !== '' && pause >= PAUSE_USABLE_MIN && pause <= PAUSE_USABLE_MAX) ? pause : DAY_BREAK_MIN;

  if (!model) {
    const fit = installerOnSiteFit(nm, mode, 30);
    const gps = installerOnSiteFromTracks(nm, mode, 30);
    model = { onSiteMin: gps !== '' ? gps : fit.onSiteMin,
              extraMeterMin: fit.extraMeterMin, travelMinPerKm: fit.travelMinPerKm };
  }
  const blank = function (v) { return v === '' || v == null || !isFinite(Number(v)); };
  const onSite = blank(model.onSiteMin) ? null : Number(model.onSiteMin);
  const extra = blank(model.extraMeterMin) ? null : Number(model.extraMeterMin);
  const rate = blank(model.travelMinPerKm) ? 0 : Number(model.travelMinPerKm);

  // Each log after the first, priced the way the ETAs price it: a log within
  // DWELL_SAME_SITE_M of the one before is another meter at a site already parked at,
  // anything else is a fresh site plus the crow-flies drive the fit was measured on.
  // A log or a previous log with no pin cannot be placed, so it costs the on-site time.
  const firsts = [], delays = [];
  dates.forEach(function (d) {
    const logs = byDate[d].sort(function (a, b) { return a.sec - b.sec; });
    const n = logs.length;
    firsts.push(Math.floor(logs[0].sec / 60));
    if (onSite == null) return;
    let work = 0;
    for (let i = 1; i < n; i++) {
      const prev = logs[i - 1], cur = logs[i];
      if (prev.lat == null || prev.lng == null || cur.lat == null || cur.lng == null) {
        work += onSite;
        continue;
      }
      const m = haversine(prev.lat, prev.lng, cur.lat, cur.lng);
      work += (m < DWELL_SAME_SITE_M && extra != null) ? extra : onSite + rate * m / 1000;
    }
    const spanMin = (logs[n - 1].sec - logs[0].sec) / 60;
    delays.push(Math.max(0, spanMin - work - breakMin) / n);
  });

  return {
    usualFirstLogMin: Math.round(dwellMedian(firsts)),
    delayPerStopMin: delays.length ? Math.round(dwellMedian(delays) * 10) / 10 : '',
    pauseMinPerDay: pause,
    days: dates.length
  };
}

/** The median day's pause time over `dates`, in whole minutes, or '' with no gaps:
 *  the time between meters that is neither ordinary work nor a logged delay, breaks
 *  included. `byDate` is installerDayShape's own logs ({ sec, lat, lng } per date),
 *  so Stops is not read a second time.
 *  Each log after the first is a gap of some KIND (its PAUSE_KIND_KM distance bin;
 *  none when either pin is missing). A kind's usual time is its median gap across the
 *  window; an unpinned gap, or one of a kind with fewer than PAUSE_MIN_KIND_GAPS, is
 *  measured against the median of every gap. A median on purpose: the long gaps
 *  cannot pull it up, so the breaks being measured do not leak into "usual". An
 *  overrun of PAUSE_OVER_MIN or more is pause time, less any delay the crew logged
 *  against that same gap (never below 0); the day's pauses are summed. */
function dayShapePause(nm, byDate, dates) {
  // The crew's end-of-day allocations, keyed on the gap's clock window the way
  // dwellSamples keys them. NOT filtered by work mode, as in dwellSamples: saveTravel
  // writes these rows with a blank workType, which reads as boat, so a mode filter
  // would drop every one of them from a land day. The key already names one of this
  // installer's gaps in this mode (date and both log minutes), which is filter enough.
  const ded = {};
  rows('Downtime').forEach(function (r) {
    const cat = String(r.category || '').trim().toUpperCase();
    if (!isGapDeduction(cat) || PAUSE_KEEP_CATS[cat]) return;
    if (!sameName(r.installer, nm)) return;
    const m = gapNoteTimes(r.note), d = dateOf(r.timestamp);
    if (!m || !d) return;
    const k = d + '|' + hhmmToMinutes(m[1]) + '|' + hhmmToMinutes(m[2]);
    ded[k] = (ded[k] || 0) + (Number(r.minutes) || 0);
  });

  const gaps = [];
  dates.forEach(function (d) {
    const logs = byDate[d].sort(function (a, b) { return a.sec - b.sec; });
    for (let i = 1; i < logs.length; i++) {
      const prev = logs[i - 1], cur = logs[i];
      let kind = -1;
      if (prev.lat != null && prev.lng != null && cur.lat != null && cur.lng != null) {
        const km = haversine(prev.lat, prev.lng, cur.lat, cur.lng) / 1000;
        kind = PAUSE_KIND_KM.findIndex(function (b) { return km < b; });
      }
      gaps.push({
        date: d, min: (cur.sec - prev.sec) / 60, kind: kind,
        // FLOOR, as in dwellSamples: the gap note is written from HH:mm clock times.
        key: d + '|' + Math.floor(prev.sec / 60) + '|' + Math.floor(cur.sec / 60)
      });
    }
  });
  if (!gaps.length) return '';

  const usualAll = dwellMedian(gaps.map(function (g) { return g.min; }));
  const usual = PAUSE_KIND_KM.map(function (_, i) {
    const list = gaps.filter(function (g) { return g.kind === i; })
      .map(function (g) { return g.min; });
    return list.length >= PAUSE_MIN_KIND_GAPS ? dwellMedian(list) : usualAll;
  });

  const perDay = {};
  dates.forEach(function (d) { perDay[d] = 0; });
  gaps.forEach(function (g) {
    const over = g.min - (g.kind < 0 ? usualAll : usual[g.kind]);
    if (over < PAUSE_OVER_MIN) return;
    perDay[g.date] += Math.max(0, over - (ded[g.key] || 0));
  });
  return Math.round(dwellMedian(dates.map(function (d) { return perDay[d]; })));
}

/** One installer's measured dwell model for a work mode:
 *    { onSiteMin, travelMinPerKm, extraMeterMin, samples }
 *  Any field is '' when there is not enough evidence for it, which the phone reads
 *  as "fall back to the pace guess" — the safe default, and what every installer
 *  shows until backfillInstallerMetrics() has run. */
function installerOnSiteFit(name, workType, workdays) {
  const samples = dwellSamples(name, workType, workdays);
  const near = [], far = [];
  samples.forEach(function (s) {
    (s.distanceM < DWELL_SAME_SITE_M ? near : far).push(s);
  });
  const out = { onSiteMin: '', travelMinPerKm: '', extraMeterMin: '', samples: far.length };

  const kept = dwellTrimTail(far, 0.9);
  if (kept.length >= DWELL_MIN_FIT_SAMPLES) {
    const fit = dwellLeastSquares(
      kept.map(function (s) { return s.distanceM / 1000; }),
      kept.map(function (s) { return s.gapMin; }));
    if (fit && isFinite(fit.intercept)) {
      out.onSiteMin = Math.round(dwellClamp(fit.intercept, DWELL_ONSITE_FLOOR, DWELL_ONSITE_CEIL));
      // A negative slope is a fit that failed, not an installer who drives backwards.
      // Guard the ROUNDED value: a slope that rounds to 0.0 is no rate at all, and
      // storing a literal 0 would read as "measured, and it's zero" downstream —
      // crewSiteDwell in particular must see blank so it withholds site factors.
      const rate = Math.round(fit.slope * 10) / 10;
      if (isFinite(rate) && rate > 0) out.travelMinPerKm = rate;
    }
  }
  // The repeat-meter number, taken as a median rather than from the fit: a 2nd meter
  // at an address the crew is already parked at is a different job, not the same job
  // with the drive removed, and the logs show them a minute or two apart.
  if (near.length >= DWELL_MIN_EXTRA_SAMPLES) {
    const cap = out.onSiteMin === '' ? DWELL_ONSITE_CEIL : out.onSiteMin;
    out.extraMeterMin = Math.round(dwellClamp(dwellMedian(near.map(function (s) { return s.gapMin; })), 1, cap));
  }
  return out;
}

/** On-site minutes measured from GPS instead of inferred: the hole between one
 *  DriveTracks leg ENDING and the next STARTING is literally time parked at a stop —
 *  true arrive/depart, which a Stops log timestamp can never be (the app records one
 *  moment per stop, never an arrival). A hole only counts when one of the installer's
 *  own logs landed inside it (plus a short pull-away grace): "parked" alone is also
 *  what lunch looks like, and at the 15-sample bar a few of those move the median.
 *  The log is deliberately NOT mode-filtered — the leg pair already fixes the mode,
 *  and a mis-tagged log is still proof the parked time was a job. Returns '' unless
 *  there is enough of it; recording is opt-in per phone per day, so most installers
 *  land on the fit. */
/** Last decoded point of a DriveTracks polyline — where the truck parked. A
 *  hand port of js/drive-track.js decodeTrack's delta walk (Apps Script cannot
 *  import the module); only lat/lng are accumulated since only the final
 *  position is needed. Returns {lat, lng} or null. */
function driveTrackLastPoint(encoded) {
  const str = String(encoded == null ? '' : encoded);
  if (!str) return null;
  const nums = [];
  let i = 0;
  while (i < str.length) {
    let shift = 0, result = 0, b;
    do { b = str.charCodeAt(i++) - 63; result += (b & 0x1f) * Math.pow(2, shift); shift += 5; }
    while (b >= 0x20 && i < str.length);
    nums.push((result % 2) ? -(result + 1) / 2 : result / 2);
  }
  let lat = 0, lng = 0, found = false;
  for (let k = 0; k + 3 < nums.length; k += 4) { lat += nums[k]; lng += nums[k + 1]; found = true; }
  return found ? { lat: lat / 1e5, lng: lng / 1e5 } : null;
}

function installerOnSiteFromTracks(name, workType, workdays) {
  const nm = String(name == null ? '' : name).trim();
  if (!nm) return '';
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('DriveTracks')) return '';
  const mode = workType || 'all';
  const inMode = function (wt) { return mode === 'all' || normWorkType(wt) === mode; };
  const byDate = {};
  rows('DriveTracks').forEach(function (r) {
    if (!sameName(r.installer, nm) || !inMode(r.workType)) return;
    const d = dateOf(r.date), s = secOfDay(r.startTime), e = secOfDay(r.endTime);
    if (!d || s == null || e == null) return;
    (byDate[d] = byDate[d] || []).push({ start: s, end: e, encoded: r.encoded });
  });
  const printable = { INSTALLED: 1, UTI: 1, VISITED: 1, UNACCOUNTED: 1 };
  const logsByDate = {};
  rows('Stops').forEach(function (r) {
    if (!sameName(r.installer, nm)) return;
    if (!printable[String(r.status || '').trim().toUpperCase()]) return;
    const d = dateOf(r.timestamp), sec = secOfDay(r.timestamp);
    if (!d || sec == null) return;
    (logsByDate[d] = logsByDate[d] || []).push({
      sec: sec, lat: numCoord(r.lat), lng: numCoord(r.lng)
    });
  });
  let dates = Object.keys(byDate).sort();
  const days = Math.max(0, Math.floor(Number(workdays) || 0));
  if (days) dates = dates.slice(-days);
  // Decode a leg's parked point at most once (legs recur across gaps).
  const parkOf = function (leg) {
    if (leg.park === undefined) leg.park = driveTrackLastPoint(leg.encoded);
    return leg.park;
  };
  const gaps = [];
  dates.forEach(function (d) {
    const legs = byDate[d].sort(function (a, b) { return a.start - b.start; });
    const logs = logsByDate[d] || [];
    for (let i = 1; i < legs.length; i++) {
      const from = legs[i - 1].end, to = legs[i].start;
      const min = (to - from) / 60;
      if (min < DWELL_TRACK_MIN_MIN || min > DWELL_TRACK_MAX_MIN) continue;
      const hi = to + DWELL_TRACK_LOG_GRACE_MIN * 60;
      const park = parkOf(legs[i - 1]);
      let logged = false;
      for (let j = 0; j < logs.length && !logged; j++) {
        const L = logs[j];
        if (L.sec < from || L.sec > hi) continue;
        if (park && L.lat != null && L.lng != null
            && haversine(L.lat, L.lng, park.lat, park.lng) > DWELL_TRACK_NEAR_M) continue;
        logged = true;
      }
      if (logged) gaps.push(min);
    }
  });
  if (gaps.length < DWELL_MIN_TRACK_SAMPLES) return '';
  return Math.round(dwellClamp(dwellMedian(gaps), DWELL_ONSITE_FLOOR, DWELL_ONSITE_CEIL));
}

/** Crew-wide per-site dwell history — the siteDwell GET. A factor is a site's median
 *  WORK time against the crew's, where work = gap − (crew travel rate × distance):
 *  without removing the drive, a site far from everything else would score "slow"
 *  purely for being remote, which is the opposite of useful.
 *  Crew-wide on purpose (one installer's history per site is far too thin), and
 *  same-site repeat meters are excluded because the repeat-meter tier already prices
 *  those — counting them here would mark every multi-meter address "fast" twice. */
function crewSiteDwell(workdays) {
  const rate = Number(installerOnSiteFit('', 'all', workdays).travelMinPerKm) || 0;
  // No usable travel rate ⇒ no site factors at all. Without one, "work" is just the
  // raw gap, so a site 5 km from its neighbours scores slow purely for being remote
  // and the factor measures geography rather than the job. That is exactly what
  // happens on boat routes, where the distance/time slope is dominated by docking
  // and comes out unusable — so this is the live case, not a theoretical one.
  if (!(rate > 0)) return { ok: true, crewMedianMin: '', sites: [], note: 'no travel rate' };
  const usable = dwellSamples('', 'all', workdays).filter(function (s) {
    return s.site && s.distanceM >= DWELL_SAME_SITE_M;
  }).map(function (s) {
    return { site: s.site, work: Math.max(1, s.gapMin - rate * (s.distanceM / 1000)) };
  });
  if (usable.length < DWELL_MIN_FIT_SAMPLES) return { ok: true, crewMedianMin: '', sites: [] };
  const crewMed = dwellMedian(usable.map(function (x) { return x.work; }));
  if (!(crewMed > 0)) return { ok: true, crewMedianMin: '', sites: [] };

  const bySite = {};
  usable.forEach(function (x) { (bySite[x.site] = bySite[x.site] || []).push(x.work); });
  const sites = [];
  Object.keys(bySite).forEach(function (k) {
    const list = bySite[k];
    if (list.length < DWELL_MIN_SITE_SAMPLES) return;
    const raw = dwellMedian(list) / crewMed;
    const n = list.length;
    const f = 1 + (raw - 1) * (n / (n + DWELL_SITE_SHRINK_K));
    if (f >= DWELL_SITE_FLAT_LO && f <= DWELL_SITE_FLAT_HI) return;
    sites.push({ key: k, factor: Math.round(f * 100) / 100, n: n });
  });
  return { ok: true, crewMedianMin: Math.round(crewMed), sites: sites };
}

/** Fill one InstallerMetrics row's dwell columns for all three work modes. */
function applyOnSiteMetrics(row, nm) {
  [['', 'all'], ['boat', 'boat'], ['land', 'land']].forEach(function (pair) {
    const prefix = pair[0], mode = pair[1];
    const col = function (k) { return prefix ? prefix + k[0].toUpperCase() + k.slice(1) : k; };
    const fit = installerOnSiteFit(nm, mode, 30);
    const gps = installerOnSiteFromTracks(nm, mode, 30);
    // GPS wins when there is enough of it — a leg boundary is literal arrive/depart.
    // Neither available ⇒ every column blank and the phone keeps its pace guess,
    // which is exactly the behaviour that shipped before this existed.
    row[col('onSiteMin')]      = gps !== '' ? gps : fit.onSiteMin;
    row[col('extraMeterMin')]  = fit.extraMeterMin;
    row[col('travelMinPerKm')] = fit.travelMinPerKm;
    row[col('onSiteSource')]   = gps !== '' ? 'gps' : (fit.onSiteMin !== '' ? 'fit' : 'pace');
  });
}

/** Fill one InstallerMetrics row's day-shape columns for all three work modes.
 *  The delay is measured against the dwell model applyOnSiteMetrics has just put on
 *  this row, when it has (its onSiteSource is always filled), so the model is not
 *  measured over again. */
function applyDayShapeMetrics(row, nm) {
  [['', 'all'], ['boat', 'boat'], ['land', 'land']].forEach(function (pair) {
    const prefix = pair[0];
    const col = function (k) { return prefix ? prefix + k[0].toUpperCase() + k.slice(1) : k; };
    const model = row[col('onSiteSource')] === undefined ? null : {
      onSiteMin: row[col('onSiteMin')], extraMeterMin: row[col('extraMeterMin')],
      travelMinPerKm: row[col('travelMinPerKm')]
    };
    const shape = installerDayShape(nm, pair[1], 30, model);
    row[col('usualFirstLogMin')] = shape.usualFirstLogMin;
    row[col('delayPerStopMin')]  = shape.delayPerStopMin;
    row[col('pauseMinPerDay')]   = shape.pauseMinPerDay;
  });
}

/** InstallerMetrics rows — the installerMetrics GET. Optionally filtered by
 *  H number. workType 'boat'|'land' projects that mode's prefixed columns down
 *  to canonical field names (so a reader always sees `avgPerDay`, `avgLogMin`,
 *  …); 'all' or blank returns the full wide row (its combined columns are already
 *  canonical). Tolerates a not-yet-created tab. */
function installerMetricsRead(hNumber, workType) {
  if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName('InstallerMetrics')) return [];
  const h = String(hNumber == null ? '' : hNumber).trim();
  const wt = String(workType == null ? '' : workType).trim().toLowerCase();
  let out = rows('InstallerMetrics');
  if (h) out = out.filter(r => String(r.hNumber).trim() === h);
  if (wt === 'boat' || wt === 'land') {
    out = out.map(r => {
      const o = { hNumber: r.hNumber, name: r.name, workType: wt,
                  firstDay: r.firstDay, lastDay: r.lastDay, updated: r.updated };
      INSTALLER_METRIC_KEYS.forEach(k => o[k] = r[wt + k[0].toUpperCase() + k.slice(1)]);
      o.recent30AvgLogMin = r[wt + 'Recent30AvgLogMin'];
      // The dwell block projects the same way. Easy to forget when adding a column
      // here: the phone reads THROUGH this projection, so a field left out of it
      // simply never reaches the route model and the guess silently stays in use.
      ['onSiteMin','extraMeterMin','travelMinPerKm','onSiteSource',
       'usualFirstLogMin','delayPerStopMin','pauseMinPerDay'].forEach(k => {
        o[k] = r[wt + k[0].toUpperCase() + k.slice(1)];
      });
      return o;
    });
  }
  return out;
}

/** Employee H number for a display name (first exact fullName match), or ''.
 *  Used to attribute a name-keyed rebuild to a metrics row. Same-name employees
 *  resolve to the first — the app's standing name-collision limitation. */
function hOfName(name) {
  const hit = employeesList().find(e => sameName(fullName(e), name));
  return hit ? hit.hNumber : '';
}

/** One-time (editor-run) backfill: recompute every active installer's metrics
 *  from all past Tracker/Days/Stops. Idempotent. Returns the installer count. */
function backfillInstallerMetrics() {
  ensureInstallerMetricsTab();
  const emps = employeesList();
  emps.forEach(e => refreshInstallerMetrics(e.hNumber, fullName(e)));
  return emps.length;
}
function numOrBlank(v)  { return (v === null || v === undefined || v === '') ? '' : Number(v); }
// Work type is binary; anything that isn't explicitly 'land' (incl. legacy blank
// rows written before the column existed) is boat work.
function normWorkType(v) { return String(v == null ? '' : v).trim().toLowerCase() === 'land' ? 'land' : 'boat'; }
function sameName(a, b) { return String(a == null ? '' : a).trim() === String(b == null ? '' : b).trim(); }
function numCoord(v)    { return (v === '' || v == null || isNaN(Number(v))) ? null : Number(v); }

/** Seconds-since-midnight (Toronto) for a stop timestamp. Mirrors dateOf(): a
 *  real Date or a UTC/offset ISO string is read in Toronto; a plain local stamp
 *  ("2026-06-19 10:58:04") has its time part taken as-is. Returns null if no
 *  time can be found. All idle math is same-day, so a seconds-of-day diff sidesteps
 *  epoch/timezone parsing entirely. */
function secOfDay(ts) {
  let hms;
  if (ts instanceof Date) {
    hms = Utilities.formatDate(ts, TIMEZONE, 'HH:mm:ss');
  } else {
    const s = String(ts);
    if (/T.*(Z|[+\-]\d\d:?\d\d)$/.test(s)) {
      const d = new Date(s);
      if (!isNaN(d.getTime())) hms = Utilities.formatDate(d, TIMEZONE, 'HH:mm:ss');
    }
    if (!hms) { const m = s.match(/[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/); if (m) hms = m[1] + ':' + m[2] + ':' + (m[3] || '00'); }
  }
  if (!hms) return null;
  const p = hms.split(':');
  return (+p[0]) * 3600 + (+p[1]) * 60 + (+(p[2] || 0));
}
/** Seconds-since-midnight for an "HH:mm" clock string (a <input type=time>). */
function clockSec(v) { const m = String(v == null ? '' : v).match(/(\d{1,2}):(\d{2})/); return m ? ((+m[1]) * 3600 + (+m[2]) * 60) : null; }
/** Normalize any Days-cell bookend value to an "HH:mm" clock string (or '').
 *  Handles a literal "HH:mm" string, a full timestamp, and a Date object that
 *  Sheets produced by coercing an entered time. Mirrors secOfDay's Date path. */
function clockHHMM(v) {
  if (v === '' || v == null) return '';
  if (v instanceof Date) return Utilities.formatDate(v, TIMEZONE, 'HH:mm');
  const m = String(v).match(/(\d{1,2}):(\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}
/** Seconds-since-midnight back to "HH:mm" for display. */
function secToHHMM(sec) { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return ('0' + h).slice(-2) + ':' + ('0' + m).slice(-2); }
/** Coerce a sheet cell to a boolean. Blank cells fall back to `dflt` so an
 *  Employees row written before the 'active' column existed reads as active. */
function isTruthy(v, dflt) {
  if (v === '' || v == null) return dflt;
  if (v === true || v === false) return v;
  const s = String(v).trim().toLowerCase();
  return !(s === 'false' || s === 'no' || s === '0' || s === 'n');
}

/**
 * Normalise a timestamp to its Toronto calendar date (yyyy-MM-dd).
 *
 * Why this exists: when a stop is read back from the Sheet, the timestamp
 * cell can come back as a real Date object (Sheets often coerces an
 * ISO-looking string on the way in). The old code did String(ts).slice(0,10),
 * which on a Date gives "Fri Jun 19 …" — never equal to "2026-06-19", so
 * every row was filtered out and end-of-day totals came back all zeros.
 * It also fixes the web form's UTC stamps (…Z): an evening stop in Toronto
 * carries the NEXT day's UTC date, which used to land in the wrong day.
 */
function dateOf(ts) {
  if (ts instanceof Date) {
    return Utilities.formatDate(ts, TIMEZONE, 'yyyy-MM-dd');
  }
  const s = String(ts);
  // Has an explicit UTC 'Z' or numeric offset → it's an absolute instant; convert to Toronto.
  if (/T.*(Z|[+\-]\d\d:?\d\d)$/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
  }
  // Otherwise it's already a local string (now() output) or a plain date → first 10 chars.
  return s.slice(0, 10);
}

// ── GitHub markdown export ─────────────────────────────────────────────────
// Nightly snapshot of every data tab to data/*.md, committed to `main` in one
// atomic commit via the GitHub Git Data API. Trigger-driven — see
// createDailyExportTrigger(). Auth is a fine-grained PAT in Script Properties
// (GITHUB_TOKEN + GITHUB_REPO); a real secret, never hardcoded here.

// Escape one cell value for a GitHub-flavored-markdown table. Date cells (some
// columns hold real Date objects) render as Toronto 'yyyy-MM-dd HH:mm:ss'.
function mdEscapeCell(value) {
  let s;
  if (value == null) s = '';
  else if (Object.prototype.toString.call(value) === '[object Date]')
    s = Utilities.formatDate(value, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  else s = String(value);
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

// Render one tab as: H1 + "_<n> rows · exported <ts> <tz>_" + GFM table (or
// "_(no rows)_" when there is no data). Trailing newline so files end clean.
function tabToMarkdown(name, headers, dataRows, exportedAt) {
  const meta = '_' + dataRows.length + ' row' + (dataRows.length === 1 ? '' : 's') +
    ' · exported ' + exportedAt + ' ' + TIMEZONE + '_';
  let body;
  if (!dataRows.length) {
    body = '_(no rows)_';
  } else {
    const head = '| ' + headers.map(mdEscapeCell).join(' | ') + ' |';
    const sep  = '| ' + headers.map(function () { return '---'; }).join(' | ') + ' |';
    const lines = dataRows.map(function (r) {
      return '| ' + headers.map(function (_, i) { return mdEscapeCell(r[i]); }).join(' | ') + ' |';
    });
    body = [head, sep].concat(lines).join('\n');
  }
  return '# ' + name + '\n\n' + meta + '\n\n' + body + '\n';
}

// The data/README.md index: timestamp + a bullet per tab linking its file.
function buildIndexMarkdown(index, exportedAt) {
  const lines = index.map(function (t) {
    return '- [' + t.name + '](' + t.name + '.md) — ' +
      t.count + ' row' + (t.count === 1 ? '' : 's');
  });
  return '# Sheet export\n\n_Exported ' + exportedAt + ' ' + TIMEZONE + '_\n\n' +
    'Nightly Markdown snapshot of the meter-log Google Sheet.\n\n' +
    lines.join('\n') + '\n';
}

// Tabs exported, in order. Explicit (NOT ss.getSheets()) so the "DailyLog
// Template" tab is never exported. Headers still come live from each sheet, so
// a column reorder needs no change here — only adding a brand-new tab does.
const EXPORT_TABS = [
  'Stops', 'StopsArchive', 'Downtime', 'Tracker', 'Employees', 'Teams', 'Captains', 'Subs',
  'Timing', 'Days', 'BoatDays', 'Dispatch', 'Metrics'
];
// Repos the export must never write to — the app repo is served by GitHub Pages.
const EXPORT_FORBIDDEN_REPOS = ['quincyo/meter-log'];

// Read every EXPORT_TABS tab into [{path, content}] markdown files, plus the
// data/README.md index. A missing tab is skipped (run setupSheets() to create
// it). Header row + raw cell values come straight from the live sheet.
function buildExportFiles() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const exportedAt = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm');
  const files = [];
  const index = [];
  EXPORT_TABS.forEach(function (name) {
    const sh = ss.getSheetByName(name);
    if (!sh) return;
    const values = sh.getDataRange().getValues();
    const headers = values.length ? values[0] : [];
    const dataRows = values.slice(1);
    files.push({
      path: 'data/' + name + '.md',
      content: tabToMarkdown(name, headers, dataRows, exportedAt)
    });
    index.push({ name: name, count: dataRows.length });
  });
  files.push({ path: 'data/README.md', content: buildIndexMarkdown(index, exportedAt) });
  return files;
}

// Push every file in `files` to `main` in ONE atomic commit via the Git Data
// API (ref → base commit → new tree → new commit → move ref). Returns the new
// commit SHA. Throws (with the response body) on any non-2xx, so a partial push
// can never happen — the ref only moves after every blob/tree/commit succeeds.
function githubCommitFiles(files, message) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('GITHUB_TOKEN');
  const repo  = props.getProperty('GITHUB_REPO');
  if (!token || !repo)
    throw new Error('Set GITHUB_TOKEN and GITHUB_REPO in Script Properties (Project Settings ▸ Script Properties).');
  // GitHub Pages serves the app repo's tree publicly (even from a private repo),
  // so an export landing there publishes every stop's GPS + crew home addresses.
  // That happened for ~100 nights; the export now goes to its own private repo.
  if (EXPORT_FORBIDDEN_REPOS.indexOf(String(repo).trim().toLowerCase()) !== -1)
    throw new Error('GITHUB_REPO=' + repo + ' is the app repo, which GitHub Pages publishes. ' +
      'Point it at the private export repo (e.g. QuincyO/meter-log-data).');

  const api = 'https://api.github.com/repos/' + repo + '/git';
  function gh(path, method, payload) {
    const opt = {
      method: method,
      muteHttpExceptions: true,
      headers: {
        Authorization: 'token ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    };
    if (payload) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload); }
    const res = UrlFetchApp.fetch(api + path, opt);
    const code = res.getResponseCode();
    if (code < 200 || code >= 300)
      throw new Error('GitHub ' + method + ' ' + path + ' → ' + code + ': ' + res.getContentText());
    return JSON.parse(res.getContentText());
  }

  const ref        = gh('/ref/heads/main', 'get');
  const baseSha    = ref.object.sha;
  const baseCommit = gh('/commits/' + baseSha, 'get');
  const tree = gh('/trees', 'post', {
    base_tree: baseCommit.tree.sha,
    tree: files.map(function (f) {
      return { path: f.path, mode: '100644', type: 'blob', content: f.content };
    })
  });
  const commit = gh('/commits', 'post', {
    message: message, tree: tree.sha, parents: [baseSha]
  });
  gh('/refs/heads/main', 'patch', { sha: commit.sha });
  return commit.sha;
}

// Diagnostic — run from the editor when exportSheetToGithub() 404s. It probes,
// in order: the GITHUB_REPO/token props, who the token authenticates as, whether
// the token can see the repo, and what the repo's default branch ref is. Each
// line in the log isolates one cause (bad repo string / token lacks repo access /
// default branch isn't 'main'). Never writes anything.
function githubDiag() {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('GITHUB_TOKEN');
  const repo  = props.getProperty('GITHUB_REPO');
  Logger.log('GITHUB_REPO  = ' + JSON.stringify(repo) + (repo && repo.trim() !== repo ? '  ⚠ has surrounding whitespace' : ''));
  Logger.log('GITHUB_TOKEN = ' + (token ? (token.slice(0, 7) + '… (' + token.length + ' chars)') : 'MISSING'));
  if (!token || !repo) { Logger.log('→ set both in Project Settings ▸ Script Properties'); return; }

  function probe(label, url) {
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { Authorization: 'token ' + token, Accept: 'application/vnd.github+json',
                 'X-GitHub-Api-Version': '2022-11-28' }
    });
    const code = res.getResponseCode();
    let note = '';
    try { const b = JSON.parse(res.getContentText());
          note = b.login || b.full_name || b.default_branch || b.message || ''; } catch (e) {}
    Logger.log(label + ' → ' + code + (note ? '  ' + note : ''));
    return code === 200 ? JSON.parse(res.getContentText()) : null;
  }

  probe('GET /user (who the token is)        ', 'https://api.github.com/user');
  const r = probe('GET /repos/' + repo + ' (can token see repo)', 'https://api.github.com/repos/' + repo.trim());
  if (r) {
    Logger.log('repo default_branch = ' + r.default_branch +
      (r.default_branch !== 'main' ? "  ⚠ NOT 'main' — the export targets main; rename the branch or change the code" : ''));
    Logger.log('repo permissions    = ' + JSON.stringify(r.permissions || {}) +
      ((r.permissions && r.permissions.push) ? '' : '  ⚠ no push/write — PAT needs Contents: Read AND write'));
  } else {
    Logger.log("→ 404/403 on the repo means the fine-grained PAT wasn't granted access to THIS repo. " +
      "Fix: the PAT's Resource owner = QuincyO, Repository access = select the export repo (meter-log-data — NEVER meter-log, which Pages publishes), Permissions ▸ Contents = Read and write.");
  }
}

// Trigger entry point: snapshot every tab and push it to main in one commit.
function exportSheetToGithub() {
  const files = buildExportFiles();
  const sha = githubCommitFiles(files, 'Nightly sheet export — ' + today());
  Logger.log('Pushed export commit ' + sha + ' (' + files.length + ' files).');
  return sha;
}

// Trigger entry point: refresh the dispatch request↔install match + the Metrics
// average. Runs hourly (see createAvgDispatchTrigger) instead of inside
// endOfDay, so the O(Stops × Dispatch) pairing never sits in the write lock
// while the whole crew is closing. Skips quietly if a write holds the lock —
// the next hourly run catches up (avgDispatchTime is idempotent/retroactive).
function avgDispatchTimeJob() {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(5000)) { Logger.log('avgDispatchTimeJob: lock busy, skipped'); return; }
  } catch (e0) { /* lock service unavailable — proceed unlocked */ }
  try { avgDispatchTime(); } finally { try { lock.releaseLock(); } catch (e1) {} }
}

// Run ONCE by hand from the editor to install the hourly dispatch-average
// trigger. Idempotent: deletes any existing avgDispatchTimeJob trigger first,
// so re-running doesn't stack duplicates.
function createAvgDispatchTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'avgDispatchTimeJob') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('avgDispatchTimeJob')
    .timeBased().everyHours(1).create();
  Logger.log('Hourly avgDispatchTime trigger installed.');
}

// Run ONCE by hand from the editor to install the nightly (~3am Toronto)
// trigger. Idempotent: deletes any existing exportSheetToGithub trigger first,
// so re-running doesn't stack duplicates.
function createDailyExportTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'exportSheetToGithub') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('exportSheetToGithub')
    .timeBased().atHour(3).everyDays(1).inTimezone(TIMEZONE).create();
  Logger.log('Daily export trigger installed (~3am ' + TIMEZONE + ').');
}

// ── GitHub markdown export — self-tests (run from the editor) ───────────────
function test_markdownFormatting() {
  if (mdEscapeCell('a|b') !== 'a\\|b')   throw new Error('pipe not escaped');
  if (mdEscapeCell('a\nb') !== 'a<br>b') throw new Error('newline not escaped');
  if (mdEscapeCell('a\\b') !== 'a\\\\b') throw new Error('backslash not escaped');
  if (mdEscapeCell(null) !== '')         throw new Error('null should be empty string');
  if (mdEscapeCell(0) !== '0')           throw new Error('0 should stringify');

  const md = tabToMarkdown('T', ['x', 'y'], [[1, 2]], '2026-06-28 03:00');
  if (md.indexOf('# T') !== 0)            throw new Error('missing H1');
  if (md.indexOf('1 row ') === -1)       throw new Error('singular row count');
  if (md.indexOf('| x | y |') === -1)    throw new Error('missing header row');
  if (md.indexOf('| --- | --- |') === -1) throw new Error('missing separator row');
  if (md.indexOf('| 1 | 2 |') === -1)    throw new Error('missing data row');

  const empty = tabToMarkdown('E', ['x'], [], '2026-06-28 03:00');
  if (empty.indexOf('0 rows') === -1)    throw new Error('plural row count');
  if (empty.indexOf('_(no rows)_') === -1) throw new Error('empty tab body');

  const idx = buildIndexMarkdown([{ name: 'Stops', count: 3 }], '2026-06-28 03:00');
  if (idx.indexOf('[Stops](Stops.md)') === -1) throw new Error('index link');
  if (idx.indexOf('3 rows') === -1)      throw new Error('index row count');

  Logger.log('test_markdownFormatting OK');
}

function test_buildExportFiles() {
  const files = buildExportFiles();
  // The EXPORT_TABS tabs that actually exist + the index. setupSheets() must have run.
  if (!files.length) throw new Error('no files produced');
  const paths = files.map(function (f) { return f.path; });
  if (paths.indexOf('data/README.md') === -1) throw new Error('missing index file');
  if (paths.indexOf('data/Stops.md') === -1)  throw new Error('missing Stops file');
  files.forEach(function (f) {
    if (f.path.indexOf('data/') !== 0) throw new Error('bad path: ' + f.path);
    if (typeof f.content !== 'string' || !f.content.length)
      throw new Error('empty content: ' + f.path);
  });
  Logger.log('test_buildExportFiles OK — ' + files.length + ' files: ' + paths.join(', '));
}

// Verifies the missing-config guard WITHOUT hitting GitHub. Safe to run anytime.
function test_githubConfigGuard() {
  const props = PropertiesService.getScriptProperties();
  const savedToken = props.getProperty('GITHUB_TOKEN');
  const savedRepo  = props.getProperty('GITHUB_REPO');
  props.deleteProperty('GITHUB_TOKEN');
  props.deleteProperty('GITHUB_REPO');
  let threw = false;
  try { githubCommitFiles([{ path: 'data/x.md', content: 'x' }], 'msg'); }
  catch (e) { threw = (e.message.indexOf('Script Properties') !== -1); }
  // restore whatever was there so we don't clobber real config
  if (savedToken != null) props.setProperty('GITHUB_TOKEN', savedToken);
  if (savedRepo  != null) props.setProperty('GITHUB_REPO', savedRepo);
  if (!threw) throw new Error('expected a clear Script Properties error');
  Logger.log('test_githubConfigGuard OK');
}

// Verifies the request-scoped rows() memo: repeat reads hit the memo, and a
// write (via upsertByHeader → bustRows) makes the next read see fresh data.
// Writes one throwaway Metrics row and deletes it after. Run from the editor.
function test_rowsMemo() {
  ensureMetricsTab();
  const a = rows('Metrics');
  if (rows('Metrics') !== a) throw new Error('rows() not memoized within a request');
  upsertByHeader('Metrics', 'metric', '_memoTest',
    { metric: '_memoTest', value: '1', updated: now() });
  const b = rows('Metrics');
  if (b === a) throw new Error('write did not bust the memo');
  if (!b.some(r => String(r.metric) === '_memoTest'))
    throw new Error('read-after-write missed the new row');
  // cleanup the throwaway row
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Metrics');
  const data = sh.getDataRange().getValues();
  const mCol = data[0].indexOf('metric');
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][mCol]) === '_memoTest') sh.deleteRow(i + 1);
  }
  bustRows('Metrics');
  Logger.log('test_rowsMemo OK');
}

// Verifies the viewer reads' optional from/to window: no params returns the
// full tab, a window returns only in-range rows, and the two partitions add
// back up. Pure reads — safe to run anytime from the editor.
function test_dateWindow() {
  const all = pins().pins;
  const from = '2000-01-01', mid = today();
  const windowed = pins(from, mid).pins;
  windowed.forEach(r => {
    const d = dateOf(r.timestamp);
    if (!d || d < from || d > mid) throw new Error('out-of-window pin: ' + r.id);
  });
  const dateless = all.filter(r => !dateOf(r.timestamp)).length;
  if (windowed.length + dateless !== all.length)
    throw new Error('window [2000-01-01, today] should cover every dated pin: '
      + windowed.length + ' + ' + dateless + ' dateless ≠ ' + all.length);
  if (tracker().tracker.length < tracker(mid, mid).tracker.length)
    throw new Error('windowed tracker larger than full tracker');
  Logger.log('test_dateWindow OK — ' + all.length + ' pins, '
    + windowed.length + ' in window, ' + dateless + ' dateless');
}
