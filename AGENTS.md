# AGENTS.md

Instructions for **any** coding agent working in this repository — Claude Code, Codex,
or anything else. This file is the single source of truth. `CLAUDE.md` is a short
pointer to it and contains no instructions of its own, so there is exactly one place to
read and exactly one place to edit.

## Working in this repo — read this first

Several different LLM agents work on this codebase, picked per session by whatever
token budget suits. **The work is expected to be interchangeable between them**, so a
change made by one agent should be indistinguishable from the same change made by
another. Two consequences that matter more than they sound:

- **Durable instructions belong in the repo, not in an agent's private memory.** Any
  agent-specific memory store, skill file, or settings file is invisible to the next
  agent that picks up the work. If you learn something that should outlive the session
  — a workflow rule, a landmine in the data, a decision and its reasoning — write it
  into this file, `ARCHITECTURE.md`, or `VERIFY.md`. Do not leave it somewhere only
  your own tool can see. (This file exists because that happened: `AGENTS.md` was a
  fork of `CLAUDE.md` that silently drifted several features out of date, and three
  standing rules lived only in one agent's private memory.)
- **Don't fork this file.** If you need a tool-specific note, keep it to a clearly
  labelled line in §"Tool-specific notes" rather than starting a parallel document.

### Standing workflow rules

- **Commit and push when work is complete — don't ask.** This repo's deploy model *is*
  git: GitHub Pages serves the repo root, and `.github/workflows/deploy-appsscript.yml`
  deploys `Code.gs`, both from `main`. An unpushed commit is work that has not shipped.
  Commit directly to `main` unless told otherwise; on a feature branch, push that
  branch. **Run the tests before pushing** — a push to `main` here is a production
  deploy, so "evidence before assertions" matters more, not less.
  **A commit on a feature branch has not shipped either, and that failure is disguised.**
  Both deploy paths read `main` only, so a branch commit changes nothing the crew can
  reach — while every signal you have says otherwise: tests green, branch pushed, phone
  refreshed. The bug is still there, which reads as *"the fix doesn't work"* rather than
  *"the fix isn't there"*, and the next move is to re-open working code. It cost a full
  round trip on 2026-08-13 (the pin-first Navigate change: the crew's phone drove 35 km to
  the wrong town off the address string with a correct pin on the route map two screens
  away, and Settings ▸ ⟳ Force update was doing its job perfectly — re-fetching the old
  bytes from `main`). **Before concluding a shipped change didn't work, check what
  `main` actually holds** — `git show origin/main:<file>` settles it in one command. If
  the branch needs to reach the field, say so and ask; merging is the user's call.
- **Write the changelog entry in the same commit as the change.** Not as a later sweep —
  reconstructing *why* a change was made from a diff, weeks on, is exactly the work it exists
  to prevent. Two files, both required:
  1. **`changelog/YYYY-MM-DD.md`** — the day's page. Create it if today has none (copy the
     shape of any existing one: frontmatter, `#` heading, a `##` per change, and the
     `[← all days]` footer). Append a `##` section if the page exists. Say what shipped, the
     problem it solves, and the trap worth remembering; cite the commit and the files.
     **Day pages carry no `previous:`/`next:` links** — the index is the only navigation, so
     adding a day never means editing another one. A link to another day belongs in the prose
     only when it earns it (a change that superseded or caused that one).
  2. **`CHANGELOG.md`** — one row in the month table, newest first: the date linking to the
     page, and a short phrase for the whole day.
  No version numbers — a merge to `main` is the release. Skip both for a pure docs edit or a
  nightly-export commit. The day pages are Obsidian notes (the vault root is the repo root),
  so keep links as relative markdown — they resolve on GitHub *and* in Obsidian.
- **Never bump the `sw.js` `CACHE` version. Don't do it, and don't propose it.** This is
  the owner's standing decision (2026-08-14), not a per-change judgement call to re-open:
  **updates to the field are performed manually, by the installer, via Settings ▸ ⟳ Force
  update from GitHub.** A bump makes every phone re-cache the whole shell at once on its
  next open, unasked, on whatever signal it happens to have — the owner wants that moment
  chosen by the person holding the phone. Leave the constant alone even when a change
  "obviously" wants to reach the fleet now; say what shipped and let them press the button.
  **The consequence you must design around:** a phone can sit on old bytes indefinitely and
  by choice, so a new `js/*.js` running against an older `index.html` is not a brief
  post-deploy window — it is an ordinary, long-lived state. That makes defensive binding of
  freshly-added ids a standing requirement rather than a one-release courtesy; see
  §"an element in a page's markup is a CROSS-FILE CONTRACT" below, and note that ⟳ Force
  update is itself a button on the capture page, so code that can unbind it takes the only
  rollout mechanism with it.
- **Never proceed on defaults when a question goes unanswered.** If you ask the user
  something and get no reply, stop and wait. Do not pick the recommended option and
  carry on. Restate the open question in plain text and end the turn.
- **Verify before claiming something works.** `node --test "tests/*.test.mjs"` runs the
  suite; `VERIFY.md` has the recipe for driving the real pages in a headless browser,
  including how to exercise write paths **without writing to the production Sheet**.
- **When a field report needs a guess, ask for the data instead.** The crew reports
  symptoms from a phone whose state you cannot see, and this codebase makes almost all
  of that state *exportable* — the `Worklist` tab as CSV, and the phone's own
  localStorage/IndexedDB via the dump in `VERIFY.md` §6. Reasoning from source about
  which of several plausible causes is live has cost this project real time: a
  "why is my day 20 stops" report burned three rounds of code-reading and two wrong
  fixes, and one `Worklist` export then settled it in minutes — the pending count and
  the `day`/`dayRoad` columns said "this route was built for a target of 20", which
  turned the question into "why does the box say 24" and named the actual bug (a
  `change`-only store write). Two rules follow:
  1. **One hypothesis, then ask.** Forming a theory from the code is fine and cheap.
     *Shipping* a fix for it without evidence that it is the live cause is not — a
     wrong fix costs a deploy, muddies the next report, and can look like a new bug.
     If the state that would confirm it is observable, ask for it and wait.
  2. **Ask for the smallest thing that discriminates**, and say what each answer would
     mean. "How many orders does the header say are remaining?" beats "send me
     everything"; `VERIFY.md` §6 has the ready-made dump for the phone-local half.
  Reproduce against the *shipped* commit before changing anything, so you know you are
  looking at the reported bug and not a different one — `git stash` is enough.

## What this is

A field data-capture app for a hydro meter installer crew working out of boats **and on
land routes**. Both modes are live. The capture app **defaults to land** and the
Boat/Land switch sits in **Settings ▸ Work mode** rather than the top bar — it was taken
off the bar in July 2026 because a mis-tap silently retags a whole day's writes, and it
stayed off when boat work came back. The teams admin page keeps its own boat/land *view*
switch on a separate key; see ARCHITECTURE.md §"Work modes (boat / land)". There is **no build step, no package manager, and no framework** — it is a set
of static files served as-is plus one Google Apps Script. There *is* a test suite, and
it needs no install: plain `node --test "tests/*.test.mjs"` over the pure modules
(`js/route*.js`, `js/compute/*`) plus assertions about doc, CSS and `Code.gs` schema
content. The frontend is split into native ES modules under `js/` and plain stylesheets
under `css/`; each HTML page is markup + `<link>`s + one `<script type="module">`.
Browsers load the modules natively, so there is still **nothing to compile** — deploy is
commit + push. Read `ARCHITECTURE.md` first; it is the authoritative design doc and is
kept current.

## Running locally

The pages are static HTML. Serve the repo root over HTTP (a `file://` open breaks the
service worker, the ES-module imports, and fetches).

**`python` on this machine is the Windows Store stub and never serves anything** — the
`python -m http.server 8731` line these docs used to carry does not work here. Use node,
and set `Content-Type` explicitly, because browsers refuse ES modules served as
`application/octet-stream`:

```js
// serve.mjs — run: node serve.mjs <repo-root>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const ROOT = process.argv[2];
const TYPES = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript',
  '.css':'text/css', '.json':'application/json', '.png':'image/png', '.md':'text/markdown' };
createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const rel = normalize(url === '/' ? '/index.html' : url).replace(/^[\\/]+/, '');
  try {
    const buf = await readFile(join(ROOT, rel));
    res.writeHead(200, { 'Content-Type': TYPES[extname(rel).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(8731);
```

Then open `http://localhost:8731/index.html` (the capture form), `/map.html` (read-only
map + analytics), `/teams.html` (crew/boat admin), `/edit.html` (back-office editor),
`/reports.html` (pick a sub foreman + date → their crew's daily totals + quick close),
`/planner.html` (the desktop route planner — load/paste an installer's worklist,
optimize against a local OSRM server, upload the ordered list; see DEPLOY.md §"Desktop
planner + local OSRM"), or `/help.html` (the in-app user guide — renders `USER-GUIDE.md`
via `js/pages/help.js`'s markdown-subset renderer; keep the guide inside that subset and
in sync with UI changes), `/audits.html` (one installer's work audited over a period and on a
single day; office) or `/my-audit.html` (the same audit for the name in the phone's Settings;
no password). Nine pages in total. **The six office pages (map, teams,
edit, reports, planner, audits) sit behind the admin password** — see §"Security note";
locally they show the login box, and their gated reads need a real `ADMIN_KEY` or a
CDP-stubbed spine (VERIFY.md §4).

The production deploy is **GitHub Pages serving the repo root** — pushing to `main`
publishes. There is nothing to compile, so "deploy" = commit + push.

`Code.gs` runs in the Google Apps Script editor bound to the Sheet, deployed as a Web
App (Execute as: Me ▸ Anyone). **Pushing `Code.gs` to `main` auto-deploys it** via
`.github/workflows/deploy-appsscript.yml` (`clasp push` + redeploy the *existing*
deployment in place, so the `/exec` URL never changes) — see `DEPLOY.md` for the
one-time secret setup. You can still deploy by hand (paste into the editor ▸ redeploy)
if CI is unavailable. The Action only ships code: when tabs/columns change you may still
need to re-run `setupSheets()` once from the editor (it is additive and leaves existing
tabs/data alone — except a schema-changed `Teams` tab, which must be deleted first).
Tabs whose writers call `ensureTab()` on every write — `Worklist`, `WorklistPlans` —
fill new header cells themselves on the next upload, so those two migrate without it.
The manifest is `appsscript.json`; `.claspignore` keeps clasp from pushing the HTML
frontend into the script project.

## Architecture in one paragraph

Three layers (see `ARCHITECTURE.md` §"The three layers"). **Store:** one Google Sheet, twenty tabs (`Stops`, `StopsArchive`, `Downtime`, `Tracker`, `Employees`, `Teams`, `Captains`, `Subs`, `Timing`, `Days`, `BoatDays`, `Dispatch`, `Metrics`, `InstallerMetrics`, `Worklist`, `WorklistPlans`, `DriveTracks`, `WorklistInbox`, `WorklistRemoved`, `SiteVisits`) — the system of record. (`SiteVisits` is one row per **house timer** — the Drive screen's Parked / Leaving buttons, written by `saveSiteVisit`. It is collection only: nothing reads it yet. See §"The house timer" under "Things that are easy to get wrong".) (`WorklistInbox` is the photo bot's drop box — work-order numbers queued for an installer by `tools/wo-bot` via `queueWorklistOrders`, folded into `Worklist` by the next `?action=worklist` read; see §"The photo bot writes to an inbox, never to `Worklist`" below. `WorklistRemoved` is one row per order the owner took off a worklist from the bot (`removeWorklistOrders`) — both the archive an undo restores from and the tombstone that stops a stale phone pushing the order back; same section.) (`DriveTracks` is one row per Drive-mode driving leg — an encoded GPS+speed polyline plus JSON gap anchors, uploaded by `saveDriveTrack` and replayed on the map viewer; see ARCHITECTURE.md §"Drive mode".) (`StopsArchive` is the "remove from the log" archive — a Stops row moved there (never hard-deleted) by `archiveStop`, restorable via `restoreStop`; see ARCHITECTURE.md §"Removing a stop". `Timing` is the per-gap audit trail written at end-of-day; see ARCHITECTURE.md §"Travel vs delay". `Days` is one row per installer/day holding the persisted Departure/Returned bookend times. `BoatDays` is one row per boat/day — a snapshot of who crewed which boat, taken at end-of-day (the only historical record of daily boat membership, since `Teams` is current-state only); it backs the viewer's boat-wide "avg log→log (boat)" metric. `Dispatch` is one row per Apple-Shortcut meter request, completed in place when the matching stop is logged; see ARCHITECTURE.md §"Dispatch downtime". `Metrics` is a key/value summary tab (currently the `avgDispatchTime` average), refreshed by `avgDispatchTime()` — adding it means re-running `setupSheets()` once. `InstallerMetrics` is one row per installer keyed on the employee **H number** — lifetime analytics (days/hours worked, logs, installs, utis, avg/day, avg/hr, avg log time) rolled up from the installer's `Tracker`/`Days` rows (+ a lifetime `Stops` gap scan for `avgLogMin`) by `refreshInstallerMetrics()`; **every metric is stored three ways in its own column group** — combined (unprefixed), boat-only (`boat*`), land-only (`land*`) — with boat/land attribution from the `workType` column on `Tracker`/`Stops`/`Downtime` (a `Days`/hours row inherits its date's `Tracker` workType); refreshed **incrementally at end-of-day** (re-summed, so a re-close never double-counts) and in bulk via the editor-run `backfillInstallerMetrics()`; `avgPerDay`/`avgLogMin` feed the route planner's meters/day target. A further appended block — `onSiteMin`/`extraMeterMin`/`travelMinPerKm`/`onSiteSource`, again ×3 modes — holds the **measured on-site dwell model** behind route ETAs (`installerOnSiteFit` regresses consecutive-stop gaps, net of gap-tagged Downtime, against distance: intercept = on-site work, slope = real travel rate; `installerOnSiteFromTracks` beats it from GPS leg boundaries when there are enough — a between-leg parked hole counts only when a printable log landed inside it AND within ~300 m of the parked truck, so lunch never reads as an install; the recorder auto-splits a leg after ≥2 min parked (`stillCheck`), which is what creates those holes at all). Blank = no evidence, which the phone reads as "keep the old pace guess", so **nothing changes until `backfillInstallerMetrics()` runs**. A last appended block — `usualFirstLogMin` (the median first log of the installer's most recent 30 qualifying days, in minutes after midnight) and `delayPerStopMin` (per-stop delay beyond the work the ETA model prices — the same dwell model, next-door stops at `extraMeterMin` — **net of the installer's measured pause time** when it is inside 15–240 minutes — the window the phone's `measuredPause` uses, kept equal by a parity test, so the card never adds 60 on top of a delay netted against a smaller pause — else of `DAY_BREAK_MIN`'s 60), again ×3 modes, from `installerDayShape` — is blank under 10 qualifying days (a day qualifies at 5+ printable logs in that work mode). Appended after it, `pauseMinPerDay` ×3 modes is that **measured pause time**: per gap between logs, what is 10+ minutes over the median gap of its distance kind, less any delay logged against the gap (BREAK/LUNCH/MISC_TRAVEL rows are NOT taken off — a logged break is still break time), summed per day, median day; the phone's route map uses it as the break allowance. Its `Downtime` read is deliberately **not** work-mode filtered: `saveTravel` writes gap rows with a blank `workType`, which reads as boat, so a mode filter would drop every one of them from a land day. Reshaping it means re-running `setupSheets()` once (delete an old-schema copy first). `Worklist` is one row per planned order, keyed per installer on the employee **H number** (names can collide) — the manual multi-device sync copy of the phone's IndexedDB worklist, written only by the planning screen's explicit Upload (`saveWorklist`, a whole-list replace) and read only by Download (`?action=worklist&hNumber=…`); the phone stays the working copy. Its `day` column is the route planner's multi-day cluster number, synced so the phone worklist shows Day 1 / Day 2 dividers. An `ignored` column marks an order **set aside** — out of the route, day counts, meters/day target and plan mode, but still on the list and still synced (deliberately not a third `wlStatus` value, since `clearDoneWorklistJob` sweeps `'done'` rows nightly). Two further column groups — `orderRoad`/`dayRoad`/`legMetersRoad` and `orderStraight`/`dayStraight`/`legMetersStraight` — hold the **two saved route variants**: a road-matrix run solves the same stops twice (road and straight-line) and prices both against the same matrix, so their km totals are directly comparable (the driving **between stops** only — the drive out from the **crew start** to each day's first stop is measured per day into `homeLegMeters*` and kept **out of** the total, a `start` reference readout on the day headers; home is the end-of-day bias **only** and never a drive-out anchor, so a crew with no start location shows no drive-out — the `homeLegMeters*` field name is legacy); `order`/`day`/`scheduled*` remain the live sequence and switching variants just copies one in. Two more columns — `legGeometryRoad`/`legGeometryStraight` — hold each variant's per-leg **road directions polyline** (the desktop planner fetches it from the local OSRM's `route` service — distinct from the `table` matrix service — automatically after a road-matrix Optimize and on demand via its **Get directions** button; opaque text pinned to `@`, drawn as real roads on the planner map **and on the phone route view** (`worklist-route-view.js` decodes it on-device, no network — the phone never fetches geometry over the network, but it does *measure* its own from the district pack, both when optimizing and again at draw time; see §"Road lines survive a reorder"), rides the sync verbatim like `legMeters*`). The drive out from the crew start to a day's first stop **is** drawn, as a faint dashed line with a distinct start pin, on both the planner map and the phone route view — a per-variant `homeLegGeometryRoad`/`homeLegGeometryStraight` polyline stored on the day's first stop (the OSRM road path when the local server is up, else a straight two-point line `encodePolyline`'d from the crew start, else empty when the crew has no start on file). It rides the sync verbatim like `legGeometry*`, is blanked on any reorder, and is drawn only while `variantMatchesLive` holds. It is still kept **out of** every distance total (`homeLegMeters*` remains the reference-only number). A between-stops leg without saved geometry (an edit/quick change) still draws straight. **`legGeometry*` must never outlive the order it was fetched for:** every Optimize blanks it on the stops it reorders (the OSRM re-fetch refills it only when OSRM is up, so an OSRM-offline/ORS run leaves straight legs, not a stale home-ward line), and both maps only draw it while `variantMatchesLive` holds (a manual drag drops it). See ARCHITECTURE.md §"Route variants". `WorklistPlans` is one row per installer holding the route-plan settings (start date, first-stop time, pace, `routeVariant`/`straightDistanceSource`, plus the installer-owned tuning `commutePull`/`finishBy` and the meters/day `target`) so they don't repeat on every order row; the phone owns the tuning/target and pushes them up on Download via `savePlan`.) **Spine:** `Code.gs`, an Apps Script Web App that does all deterministic writes/reads via `doPost`/`doGet`. **Capture/view:** the static pages (`index.html` capture, `map.html` viewer, `teams.html` crew admin, `edit.html` back-office stop-editor + daily-log generator, `reports.html` sub-first crew daily totals + quick close-out, `planner.html` desktop route planner (office plans + uploads an installer's optimized worklist; road matrix from a local OSRM via `optimizeRoute`'s `opts.osrmUrl`), `help.html` user guide — the back-office ones are nav-only, not linked from the capture page), each a thin `js/pages/<page>.js` entry module over the shared modules in `js/` (see §"Frontend module layout" below). An LLM with a Drive connector (outside this repo, driven by the user) only *generates* the formatted daily-log deliverable and summaries; it never stores data and is not in the write path.

## Frontend module layout

No bundler — native ES modules + plain CSS, loaded as-is by the browser. Shared modules in `js/` (imported by the page entry points in `js/pages/`):
- `config.js` — `WEB_APP_URL` + `SHARED_TOKEN` (the single frontend copy).
- `dom.js` — `$`, `enc`, `esc`, `attr`, `toast`. `time.js` — `stamp`, `localDate`, `localDateOffset`, `clockOf`, `hhmmMin`, `ordinal`, `parseLocalMs`.
- `store.js` — `store` (localStorage) + `cfg()`. `idb.js` — the IndexedDB wrapper + `DB_VERSION`. `api.js` — `apiGet(action, params)` / `apiPost(body)` (inject token + URL). `work-mode.js` — `workMode()` + `setWorkMode()`, the capture app's boat/land mode, on the `captureWorkMode` key (**not** the abandoned legacy `workMode`) and defaulting to land; DOM-free so `node --test` can import it. A **hard import** of both `pages/capture.js` and `drive-recorder.js`, so it belongs in the `sw.js` SHELL. Its header carries the reason for the key rename — read it before touching the mode anywhere.
- `queue.js` — offline queue (`enqueue`/`flush`/`paint`/`migrateLegacyQueue`; page UI side-effects via `setQueueHooks`). `activity-log.js` — the status pill's **activity log**: tap the pill for the Sync activity sheet (what is waiting to send, what is running, ~2 days of history, every sent field on tap). Loaded lazily by `capture.js`, deliberately outside `sw.js` SHELL, in its own IndexedDB database — see §"The status pill's activity log" before touching any of that. `daycache.js` — optimistic/reconcile/merge + retention + recent-days. `geocode.js` — addrCache + `resolveAddress` + `backfillAddresses`.
- `compute/` — `gaps.js` (WO→WO gaps), `tally.js` (`PRINTABLE`/`countDay`/`tallyText`), `summary.js` (the offline daily-log summary), `categories.js`, `estimate.js`.
- `drive.js` — the `#drive` driving screen only (a hash-routed sibling screen like `worklist-route-view.js`, wired by `initWorklist`; shows the current order card + the ▶ Start/■ Stop drive-tracking button; no GPS code). `drive-recorder.js` — the **app-level** GPS-tracking runtime, initialized once by `capture.js` and running whenever the PWA is open (any screen); records the leg silently, holds it on the phone, and enqueues `saveDriveTrack` only at end of day (`finishAndUpload`). `drive-track.js` — the pure, DOM-free track model (segment state machine + `encodeTrack`/`decodeTrack` polyline + `segmentSummary`), unit-tested in `tests/drive-track.test.mjs`. See ARCHITECTURE.md §"Drive mode". `site-visit.js` — the pure rules of the Drive screen's **house timer** (Parked / Leaving → one `SiteVisits` row), unit-tested in `tests/site-visit.test.mjs`. `drive.js` loads it with a dynamic `import()` and it is **not** in the `sw.js` SHELL.
- `worklist.js` — the full-page worklist screen + plan mode on `index.html` (orders in the IndexedDB `worklist` store with a manual `order` field, ⠿ drag-to-reorder, recent-street chips, copy-street-forward; plan mode pre-fills the capture form from the next pending order via the `fillCapture` callback capture.js hands to `initWorklist`). The old popup sheet is gone. `worklist-route-view.js` — the phone's selected-day Leaflet route editor. `worklist-address-fill.js` — the `#worklist-address` walkthrough that fills in the addresses one order at a time (queue = blank / `geoFail` / `geoAmbig`, snapshotted on open so Back reaches an order already saved), plus the address text helpers (`splitAddr`/`joinAddr`/`recentStreets`) and the **sink**: on exit, orders still without any address are renumbered to the bottom of the pending group through the same `persistOrderIds` the drag uses. `drag-autoscroll.js` — drag-to-the-edge page scrolling shared by both touch-drag lists; each scrolled pixel is folded back into the drag anchor, or the card slides out from under the finger. `route.js` — the 🧭 Optimize pipeline (Google Geocoding API forward geocoding **biased + hard-bounded to `GEO_RADIUS_KM` of the crew** with stored pins revalidated each run — a stored pin is never blanked, only replaced by a fresh match — ambiguous matches parked with a "⚠ pick a town" pick-list, a **Google Routes API road-distance matrix** guarded by a per-device monthly element budget (`MATRIX_FREE_ELEMENTS`, tracked in localStorage) with a straight-line fallback when the call fails or the budget is spent — the key is quota-capped so neither API can bill past the free tier, see DEPLOY.md — and a pinned open-path TSP that ends toward the installer's Settings home pin or starts at the first order. **OpenRouteService (`config.js` `ORS_API_KEY`, blank = off) is a strict backup for both lookups** — geocoding Google→ORS→park, matrix Google→ORS→straight-line — reached only when the primary returns nothing; `optimizeRoute` surfaces a `note` when ORS carried the run. `optimizeRoute(..., {osrmUrl})` swaps the matrix primary to a self-hosted OSRM `table` call (free; then ORS, then straight-line, never Google) — the desktop planner's path; see ARCHITECTURE.md §"Work modes" ▸ "Route optimization"). `route-constraints.js` — pure appointment/lock → calendar-slot scheduling, shared by phone and planner (its `opts.day1Count` sizes Day 1 to the locked today set — see `route-today.js`; its `opts.dwell` prices each stop's on-site time — see `route-dwell.js`). `route-dwell.js` — the pure **on-site (dwell) model**: `siteKey` (a site's identity across a typed worklist address and a logged geocoder string) + `dwellLookup` returning `{base, forItem, average}`. The other half of every ETA, measured spine-side rather than guessed at `pace − 10`; see ARCHITECTURE.md §"On-site time (dwell)". `route-today.js` — the pure **work-list lock** helpers (`freshAnchorIds`/`taggedDay1Ids`/`anchorDay1Ids`/`day1Count`/`orderAnchorFirst`/`insertByProximity`) behind the 🔓/🔒 toggle that freezes Day 1 so nothing moves work between days until the installer unlocks; orchestrated by `worklist.js applyTodayAnchor()`, persisted phone-only in `localStorage['wlDayLock']` (the date) + `['wlTodayAnchor']` (the set), with the date alone syncing via `WorklistPlans.dayLockDate` (see ARCHITECTURE.md §"Multi-day split" ▸ "The work-list lock"). `route-variants.js` — the pure road/straight-line variant + distance helpers shared by the worklist screen and the planner (`applyVariant`, `variantMeters`, `routeTotalSummary`, `isPending`/`isIgnored`); `optimizeRoute(..., {compareVariants:true})` returns the second candidate route and `legMetersFor` prices any sequence against the run's matrix. **The two summary builders are scoped, and the two screens scope them differently on purpose:** the phone passes `{day:1}` (`worklist.js HEADLINE_DAY`) so its headline is the day the crew is driving and equals that day's divider by construction, while the planner stays unscoped and passes `{days:true}` so its whole-plan figure names its own span — see ARCHITECTURE.md §"Route variants" ▸ "The phone shows ONE DAY". **`compareVariants` is honoured only on a run that actually pulled a road matrix** — a straight-line optimize still does exactly one solve and makes no extra call.
- `roadgraph.js` — the **on-device road router** (pure, DOM-free, unit-tested like `drive-track.js`): decode a district pack, snap coordinates to the drivable network, one-to-many Dijkstra for the `{D, T}` matrix, path reconstruction for real drawn roads. `roadpack.js` — the side-effect half: download from `maps/index.json`, store in the IndexedDB `roadPacks` store, district selection, coverage checks, and the memoized decoded graph. Packs are built by `tools/build-roadpack.mjs` from an `osmium` export of the Ontario `.pbf` and committed under `maps/`. See ARCHITECTURE.md §"Offline road maps".
- `compute/audit.js` — every number on the Audits pages, pure and DOM-free (`prepareAudit` → `periodStats` / `dayDetail`, plus `driveStats`), tested in `tests/audit-compute.test.mjs`. `audit-charts.js` — the bar, histogram and timeline as HTML strings, and the number formats. `audit-render.js` — what each view says, as HTML strings (pure, so node tests the wording). `audit-view.js` — the shared wiring for both pages: controls, state in the address bar, one `audit` read per installer. `audit-map.js` — the day's route map (vendored Leaflet); it is handed the drive legs and never fetches. `audit-pdf.js` — "Download PDF": writes the same sections `audit-render.js` describes as a Letter-size document with the vendored jsPDF, loaded on demand. It also holds `auditPdfShare`, the system share sheet behind "Send PDF". `audit-roads.js` — the audit's only door to the device's offline road map: hands the view `{ name, km(a, b), path(a, b) }` or null, and never downloads a pack. **None of these is in the `sw.js` SHELL.** See §"The Audits pages" below.
- `pages/` — `capture.js`, `map.js`, `teams.js`, `edit.js`, `reports.js`, `planner.js`, `help.js`, `audits.js` (office), `my-audit.js` (the installer's own). CSS: `css/tokens.css` + `css/base.css` are shared by the capture page; `css/{capture,map,teams,edit,reports,planner,help}.css` are per-page, and `css/audits.css` serves both audit pages. `map.js` uses the Leaflet (`L`) + Chart globals loaded by classic `<script>`s before the module — both **vendored** (`js/vendor/leaflet.js`, `js/vendor/chart.umd.min.js`, `css/vendor/leaflet.css`), no CDN.

## Work modes in one paragraph

`js/work-mode.js` `workMode()` is the one source of truth. It reads `localStorage['captureWorkMode']` and **defaults to land** (anything but exactly `'boat'` is land); `setWorkMode()` persists it, and the switch lives in **Settings ▸ Work mode**, not the top bar. The key rename is load-bearing: boat was the *original* default under the old `workMode` key, so every phone in the field still holds a literal `workMode='boat'` — reading that key again, even with a land default, would put the whole fleet back on boat on the next load, because a default never fires on a key that is already set. The legacy key is abandoned (swept once on load), never read. `js/drive-recorder.js` reads the same function (it can't import `capture.js`, which imports *it* — that's why the mode is its own module). `teams.html` keeps a boat/land **view** switch on its own `teamsViewMode` key; never merge the two. The mode drives an accent-token theme via `data-mode` on `<html>` (inline `<head>` snippet pre-paint; blue = boat, green = land) and rides every write as a `workType` field → the `workType` columns on `Stops`/`Downtime`/`Tracker` (blank = boat, `normWorkType`). `buildDaySummary` returns `workType` (caller's value, else inferred from the day's stops) and `js/dailylog.js` branches on it: land renders the flat per-WO **DELAYS (MIN)** sheet (no travel column — travel is still reviewed at EOD and written to Timing/Tracker, it just doesn't print; delay minutes land on the row whose `workOrderId` matches, plus per-category totals). Land crews are `Teams` rows with `type='land'` (crew # in `boatNumber`, sub foreman in `subName`); a land `endOfDay` skips BoatDays/boat-dispatch bookkeeping. Validation in both modes: Install requires New J#, UTI requires a picked reason (dropdown starts blank). Both require a fresh gas/propane answer, with Unable to verify available on UTIs only. The downtime form pre-fills the current/last WO# so land downtime lands on its PDF row.

## The contract that ties it all together

The frontends and the spine communicate over a single JSON-over-HTTP protocol, and **changing one side requires changing the other**:

- Every request carries `token` which must equal `SHARED_TOKEN`. This lives in **two places** that must stay in sync: `Code.gs:42` and `js/config.js` (imported by every page). Same for `WEB_APP_URL` (the `/exec` URL) — the HTML files no longer carry their own copies.
- **Writes** go through `doPost` → a `switch` on `body.action`: `addStop`, `addDowntime`, `dispatchRequest`, `updateStop`, `archiveStop`, `restoreStop`, `endOfDay`, `previewDailyLog`, `saveTravel`, `saveDay`, `saveDayNotes`, `saveWorklist`, `savePlan`, `saveDriveTrack`, `saveSiteVisit`, `queueWorklistOrders`, `removeWorklistOrders`, `saveEmployee`, `deleteEmployee`, `saveTeam`, `deleteTeam`, `saveCaptain`, `deleteCaptain`, `saveSub`, `deleteSub`. (`saveSiteVisit` appends one house timer to `SiteVisits`. It rides the offline queue, is idempotent on a client-generated id like a drive leg, and never answers `{ok:false}`; see §"The house timer". `saveDriveTrack` appends one Drive-mode driving leg — a client-generated id makes a queue retry idempotent, like `addStop`; see ARCHITECTURE.md §"Drive mode". `archiveStop` moves a Stops row to `StopsArchive` (+ `removedAt`/`removedBy`/`reason`) — the "remove from the log" action on edit.html, the phone's Today list (offline, via the queue), and the map popup; archive-before-delete, idempotent on id, **every outcome terminal** (`{ok, alreadyArchived}` / `{ok, missing}`) so a queued retry always drains; a **closed** day auto-rebuilds its Tracker/Timing via `regenerateDayRows`. `restoreStop` is the reverse (edit.html's "Removed stops" list). See ARCHITECTURE.md §"Removing a stop". `previewDailyLog` returns the day `summary` on demand without writing a Tracker row — it shares `buildDaySummary` with `endOfDay`; the phone renders the PDF from that summary (see §"Daily-log PDF"). `addStop` also returns `boatMeta` (team header + whole-boat dispatch) when the payload carries `installerId`, so the phone's offline daily-log cache stays fresh as the crew logs. `endOfDay` is **idempotent** on (date, installer): it upserts the Tracker row and replaces that day's Timing rows, so regenerating from `edit.html` never duplicates. `saveTravel` **replaces** that day's per-gap travel deductions — the WO→WO travel-time subtractions, stored as gap-tagged `Downtime` rows only; idempotent, so re-reviewing never duplicates (see ARCHITECTURE.md §"Travel vs delay"). `saveDay` upserts the `Days` bookend-times row. `saveWorklist` is the planning screen's manual **Upload**: a batched whole-list replace of one installer's `Worklist` rows keyed on H number (the `installer` column is a roster-filled label, never a match key; idempotent; an empty `orders` array clears the saved copy) — called directly, never via the offline queue; it **renumbers the live `order` 0,10,20… by sorted position** on every upload (never written verbatim — old clients' duplicate/blank order values stop round-tripping) while writing each saved route variant's own positions verbatim, and the nightly `clearDoneWorklistJob` runs the same `normalizeWorklistOrders()` repair across all installers. `savePlan` is a **plan-only** write — it upserts one installer's `WorklistPlans` row (route tuning + `target`) via `saveWorklistPlan` **without touching their order rows**. The phone posts it on Download so the installer's latest tuning/target reaches the office without the whole-list replace `saveWorklist` would do (which would clobber the ordering the phone is about to pull). **The installer's phone is the source of truth for tuning + target** (`commutePull`/`finishBy`/`target`): Download pushes the local ones up and never overwrites them with the sheet's copy, so the next route built for that installer — on the phone or the planner — uses their latest weights. `dispatchRequest` is the Apple Shortcut endpoint that logs a pending `Dispatch` request (time + oldJ). **Dispatch downtime is matched & pre-filled at end of day, not live.** Ticking "Requested meter?" only sets the persisted `requestedMeter` flag on the stop — `addStop` is a cheap append with no dispatch work. When the EOD travel review opens, `?action=idle` (`dispatchSuggestMin`) computes the wait for each gap's arriving install from today's `Dispatch` rows and injects it as an editable, pre-filled `DISPATCH` travel deduction: same-day oldJ match → measured (install − request); cross-day → `avg × 1.25` (skip the overnight hours); flagged-but-no-request → the running average. Saved via `saveTravel` like any gap allocation, so it subtracts from that gap's travel time. `avgDispatchTime()` — which fills the matched `Dispatch` rows + refreshes the `Metrics` average (mean from same-day pairs only; cross-day pairs recorded at `avg × 1.25` and excluded from the mean) — runs from an **hourly time trigger** (`avgDispatchTimeJob`; install once via `createAvgDispatchTrigger()`, see DEPLOY.md), not inside `endOfDay`, so the O(Stops × Dispatch) match never holds the write lock during the quitting-time burst — see ARCHITECTURE.md §"Dispatch downtime". `updateStop` can also correct a stop's clock via `arrivalTime` — it keeps the row's calendar date. `saveTeam` accepts crew two ways: `memberLetters` (`{hNumber: letter}` for installers already in `Employees`) and `newMembers` (`[{name, letter}]` typed onto the boat card) — each new name is auto-created/linked via `ensureEmployeeByName` and folded into `memberLetters` by H number, so a boat can hold any number of crew without pre-adding them in the crew manager.)
- **Reads** go through `doGet` on `?action=`: `day`, `range`, `lookup`, `geocode`, `nearby`, `pins`, `tracker`, `downtime` (all installers' Downtime rows, windowed on the row `timestamp` — backs reports.html's open-day delay tallies), `timing`, `boatdays`, `dispatch`, `driveTracks` (Drive-mode legs, optional installer + `from`/`to` window on the leg date — backs the map viewer's route replay), `audit` (ONE named installer's printable logs, `Downtime` rows and `Days` start/end times for all dates — `{ ok, installer, stops:[{id,timestamp,status,workOrderId,address,lat,lng,notes,utiReason}], downtime:[{id,timestamp,category,minutes,workOrderId,note}], days:[{date,departure,returned}], comments:[{date,text}] }`; token-only and deliberately **not** in `ADMIN_GET` because the phone's My audit page calls it, and a blank installer is refused with `installer required` so it can never return the crew — backs audits.html and my-audit.html, which work out every figure in the browser), `avgDispatchTime`, `installerMetrics` (per-installer lifetime analytics from the `InstallerMetrics` tab; optional `hNumber` filters to one row, else all; optional `workType=boat|land` projects that mode's `boat*`/`land*` columns down to canonical field names, `all`/omitted returns the wide combined row — read by the planner (combined) + phone worklist (its current work mode) to show the installer's avg/day beside the meters/day target, **and to carry the measured on-site dwell block** `onSiteMin`/`extraMeterMin`/`travelMinPerKm`/`onSiteSource` into the route ETA model), `siteDwell` (crew-wide per-site dwell history — `{crewMedianMin, sites:[{key, factor, n}]}`, keyed by `siteKey`; the ETA model's site tier, gated hard on evidence so it ships almost nothing today), `roster`, `idle`, `archived` (one installer's removed stops for a date — edit.html's "Removed stops"/Restore list), `worklist` (one installer's saved `Worklist` planned orders, matched on `hNumber` and returned **sorted** — after first claiming that installer's waiting `WorklistInbox` rows into `Worklist` (`claimWorklistInbox`, the read's one write), plus their `WorklistPlans` row — the planning screen's manual **Download**, which replaces the phone's local list, renumbering `order` by array position as it lands; carries the `day` cluster number for the phone's Day dividers). (`day` also returns `day` = the persisted Departure/Returned bookends, `closed` = whether a Tracker row exists for that installer/date, and — when `installerId` is passed — `boatMeta` (team header + whole-boat dispatch) to seed the offline daily-log cache; `range` attaches the same `boatMeta` per day. `range` returns one installer's stops+downtime over a `from`/`to` date window grouped by day, in one call — it backs the phone's offline "recent days" cache (≤ ~a week). `idle` returns every WO→WO gap for an installer+date plus any saved deductions — and a pre-filled `DISPATCH` deduction on a requested install's gap (`dispatchSuggestMin`) — feeding the end-of-day travel-subtraction UI on both `index.html` and `edit.html`. The five viewer reads — `pins`, `tracker`, `timing`, `boatdays`, `dispatch` — accept an **optional `from`/`to`** date window (`yyyy-MM-dd`, Toronto, inclusive; omitted = the whole tab, so old callers keep working): `pins` windows on the stop `timestamp`, `tracker`/`timing`/`boatdays` on their `date` column, `dispatch` on `completedTime` (falling back to `requestTime` for still-pending rows — the same way `map.html` dates them). `timing` returns `Timing` rows; `map.html` averages the WO→WO gaps for the analytics "avg time between meters" metric. `boatdays` returns `BoatDays` rows; `js/pages/map.js` uses the daily crew snapshot to group stops by boat and compute the "avg log→log (boat)" tile (the boat-wide cadence — consecutive logs by anyone sharing the boat that day). `dispatch` returns `Dispatch` rows; `map.html` averages the matched ones for the "avg dispatch downtime" tile, and `?action=idle` reads them to compute a requested stop's measured wait. `avgDispatchTime` is a **pure read** of the stored `Metrics` avg dispatch time; the value is kept fresh by the hourly `avgDispatchTimeJob` trigger running `avgDispatchTime()` — the single source of truth for the global match — which pairs every requested meter to its completed install in `Stops`, fills the matched `Dispatch` rows, and writes the average to `Metrics`.)
- The exact field shapes per action live in `ARCHITECTURE.md` §"Data structures". If you add a column to a tab, update the corresponding `*_HEADERS` array in `Code.gs` and the read/write functions that build that row by positional order. **Append new columns at the end, never insert one in the middle** — `ensureTab()` only fills header cells that are *blank* at a given position, so a name slotted into the middle renames nothing on an existing sheet and duplicates the tail instead. **Exception:** `saveEmployee`/`saveTeam` write through `upsertByHeader()`, which maps `{header: value}` onto the sheet's *actual* column order — so reordered `Employees`/`Teams` columns can't scramble those writes (reads via `rows()` were already header-keyed). Other tabs' writes (`addStop`, `endOfDay`/Tracker, `saveWorklist`) are still positional appends; `tests/worklist-sheet-schema.test.mjs` guards the Worklist one against drift.

**Stop columns have different positions in the live log and archive.** Append new
fields to `STOP_EXTRA_COLUMNS` in `Code.gs` and the positional `addStop` row.
`gasProximity` follows `workType` in Stops but follows `reason` in StopsArchive.
Keep the three original removal columns in place. See ARCHITECTURE.md §"StopsArchive row".

## Things that are easy to get wrong

- **A new spine read that returns GPS, addresses, or other installers' data goes in
  `ADMIN_GET`.** The token is public (§"Security note"), so a read left out of the set is
  readable by anyone. The reverse also matters: an action the capture phone, the wo-bot
  (`queueWorklistOrders`, `removeWorklistOrders`, `roster`) or the Apple Shortcut (`dispatchRequest`) sends must
  **never** go in an admin set. It would answer "admin required" to every phone, and the
  queue would park real stops. `tests/admin-gate.test.mjs` scans the capture-side callers
  for exactly that. A new office page starts with `await requireAdmin()` after its imports.
- **The photo bot writes to an inbox, never to `Worklist`.** `tools/wo-bot/bot.mjs` is a
  Telegram bot that runs on the owner's PC: an installer photographs the handheld's
  work-order list, the PC reads it locally with an Ollama vision model (`qwen2.5vl:7b`),
  the user checks the listed numbers, and ✅ Send posts `queueWorklistOrders`, sorted
  lowest work-order number first (`sendOrder`; the batch and `/list` keep reading order
  so they still match the handheld's screen). That lands in `WorklistInbox`, not `Worklist`, because the
  phone **whole-list replaces** its `Worklist` slice silently after every logged stop
  (`syncWorklist`) — a row appended straight into `Worklist` is wiped by the next log,
  before the installer ever downloads. The inbox is folded in by `claimWorklistInbox`
  *inside* the `?action=worklist` read, so the claim and the read are one request and no
  push can land between them, and phones on old bytes get the orders with no client
  change. Three things to keep: (1) the claim takes the script lock only after a lockless
  peek finds work — the Drive screen polls that read all day; (2) a busy lock claims
  nothing, and a throw is caught at the call site, rather than failing the read — every
  Download goes through it, and the rows wait for the next one; (3) a *second*
  device that has not downloaded can still wipe claimed rows with its own push — the same
  hazard as any order added on another device, documented rather than fixed. It runs on
  Windows on purpose, switched on and off by a tray dot (`tools/wo-bot/tray.ps1`). The
  tray also keeps it to one copy, because Telegram gives a second poller 409 Conflict.
  Port 11434 on the owner's PC is a GPU router (scheduled task `Hermes-GpuRouter`) that
  serves the models through llama.cpp and answers in Ollama's API. Turning the bot on
  starts that task when the config's `ollamaUrl` is local and `/api/version` is silent;
  it never starts the Ollama app, which would take the port from the router. Turning the
  bot off leaves the router running, because other tools on this PC use it. `ocr.mjs`
  sends `X-Session-Id: wo-bot` so the router never mistakes a photo for a step of another
  chat; plain Ollama ignores the header. A Docker container was tried and dropped on 2026-10-08. **Don't put an OCR engine back
  beside the model.** Until 2026-10-26 Windows OCR read every photo too, and only numbers
  both readers reported were sent. Telegram shrinks a photo to ~1280 px on its long side,
  so a tall list photo arrives ~230 px wide. OCR then dropped or mangled the leading 9
  (`07955`, `106276`, `)06362`) while the model read all 30 numbers right. The agreement
  rule parked good orders as "unsure", and the user had to retype them. The check on a
  model misread is now the user reading the list before ✅ Send.
  **A work order is six OR seven digits** (`WO_MIN_DIGITS`/`WO_MAX_DIGITS` in
  `extract.mjs`). The handheld passed 999999 in November 2026 (1022668, …). Exactly-six
  parsing turned every photo into "0 read" while the model was reading all the rows
  (2026-11-16). When the bot says "0 read", check Ollama's `server.log` before blaming the
  model: output tokens on `/api/generate` mean the model read the numbers and
  `numbersIn` rejected them.
  **Who can use it is decided in Telegram, by the owner** (`tools/wo-bot/access.mjs`):
  `ownerUserId` in the config (else the first `allowedUserIds` entry), plus the config
  list, plus `state.local.json` `allowed`. A stranger's first message sends the owner an
  ✅ Allow button, and `/allow`, `/revoke` and `/users` are owner-only. Two things to
  keep: the bot never rewrites `config.local.json`, and letting someone in or out must
  not need a restart, because a restart drops every unsent batch.
  **The bot also takes orders OFF a worklist, and a removal has to outlive a stale
  phone.** Orders get reassigned off the handheld mid-day. A photo ✅ Send posts
  `compare: true`, and the spine answers with `missing` — the installer's pending orders
  that were not in the photos. One 🗑 tap posts `removeWorklistOrders` with those row
  ids (`/keep 902732` holds one back first; `/undo` puts the last removal back). Four
  things to keep:
  (1) **never delete a `Worklist` row without leaving a tombstone.** Any phone that has
  not downloaded still holds the order and whole-list replaces its slice after its next
  log, and the owner runs two phones. `removeWorklistOrders` writes a `WorklistRemoved`
  row first, and `saveWorklist` drops any incoming order whose **row id** is listed
  there. Take that filter out and every removal comes back within one logged stop;
  (2) **the tombstone is the row id, not the WO#** — a restore or a hand-typed re-add
  gets a fresh id, so an order somebody put back on purpose is never caught;
  (3) **a restore goes through the inbox like any add** (a direct `Worklist` append is
  wiped by the next log). `claimWorklistInbox` gives a returning WO# its archived
  address, pin and appointment back, which is all `/undo` is: `queueWorklistOrders`
  again. The same thing happens when the handheld hands an order back days later;
  (4) **only a batch with a photo in it compares** (`batch.photos`). Typed numbers are
  not a picture of the whole list, and comparing them would report every other order
  as removed. The 🗑 button carries a token, so a button from an earlier send or from
  before a restart answers "out of date" instead of removing against a list nobody is
  looking at; an order logged since the list was shown (`done`) is skipped.
  **The queue and the claim skip a WO# that is on the list in ANY state, done
  included.** The handheld keeps listing an order logged today (a UTI stays on it), so
  re-photographing the whole list mid-day used to add a pending copy of every finished
  order (field report 2026-11-13). This is deliberately stricter than the phone's own
  add and paste, which let a done number back in for a revisit: a person typing a
  number means it, a photo of the whole list does not. Done rows are swept nightly, so
  the order is queued again the next morning if it is still on the handheld.
  **Every reply goes through `say`, which splits at Telegram's 4096-character limit**
  (`splitMessage`, buttons on the last part). A long missing-orders list once made ✅
  Send answer "message is too long", and the 🗑 button never came (2026-11-17). Don't
  call `tg('sendMessage')` directly with text that can grow.
  Setup is DEPLOY.md §"Photo work-order bot"; tests are `tests/worklist-inbox.test.mjs`,
  `tests/wo-bot-extract.test.mjs` and `tests/wo-bot-access.test.mjs`.
- **Analytics splits boat from land by DATE + installer, not by the `workType` tag.**
  `map.html`'s Land / Boat / All switch classifies every row with
  `js/compute/installer-lifetime.js workTypeOn(date, installer)`: boat before
  `LAND_START` (2026-07-20) and on the installer/days listed in
  `BOAT_DAYS_AFTER_LAND_START`, land otherwise. Don't "simplify" it back to the tag.
  Timing and Dispatch have no tag, `pins()` drops it, gap-tagged Downtime rows are
  blank (which reads as boat), and Quincy's all-island 2026-08-06 has a `land`
  Tracker row. For the same reason, spine code that matches a gap-tagged Downtime row
  to a gap between two logs (`dwellSamples`, `dayShapePause`) must **not** filter those
  rows by `workType`: every one is blank, so a land measurement silently loses all of
  them. Filter the stops by mode and let the row's key find its gap. **When boat work resumes, add those days to the map**, or they'll
  count as land. The switch is on its own `analyticsWorkType` key, and `map.js`
  reaches the helpers through `import * as life`, so a stale cached module degrades
  to plain totals instead of a dead page. See ARCHITECTURE.md §"Analytics Land / Boat /
  All". `tests/analytics-work-type.test.mjs`.
- **A duplicate is a WARNING. It must never be a rejection.** `addStop` used to
  `return { ok:false, duplicate:true, history }` on an exact WO#+New J# match —
  *before* `sh.appendRow(row)` — and the phone rendered "Duplicate — … Entry
  discarded." That is a real stop destroyed, at the moment the crew is least able
  to notice it happened. The row is appended first now, always, and the warning
  rides back on an ordinary `{ok:true}` ack as `res.jConflicts`; the phone's
  pre-submit chooser blocks the tap but keeps every field and always offers
  **Log it anyway**. `tests/stop-never-discarded.test.mjs` fails the build if an
  early return reappears in `addStop` before the append. Three things that look
  optional and are not:
  (1) **same-field only, and a blank J# never matches** — a meter installed at
  one house and legitimately pulled from another later carries that serial in
  *both* the New and Old columns by design, and most rows have a blank Old J#
  while every UTI has a blank New J#. Cross-matching flags every ordinary swap;
  blank-vs-blank flags the whole week. Either one trains the crew to dismiss the
  warning, which costs more than not having it;
  (2) **an Old J# repeated on the SAME work order is deliberately not a
  conflict** — the UTI-then-revisit is the crew's most ordinary day, and without
  the carve-out every one of them would block the log. Nothing is lost: two real
  installs on one order still surface via the New J# rule or the WO#-keyed flag;
  (3) **`$('logStop').onclick` must stay synchronous.** The WO# clipboard copy
  (plan mode, and every UTI — see §"Daily-log PDF" ▸ the UTI note) depends on
  being inside the user gesture, so the duplicate check
  reads a preloaded `recentJStops` index rather than `await`ing
  `loadRecentDays(7)` in the handler. An `await` before `enqueue` breaks the copy
  silently.
  The rule lives in `js/jdup.js` **and** as a hand copy in `Code.gs` (Apps Script
  can't import an ES module), held together only by
  `tests/jdup-parity.test.mjs` — change one, change the other, or the feature
  starts behaving at random. See ARCHITECTURE.md §"Duplicate J numbers".
- **"Today" and "the day being planned" are two different dates.** The phone can
  plan a route for a day that isn't today (`js/route-planday.js`, the `#wlPlanDate`
  "Planning for" control), and `worklist.js` keys the whole planning path on that
  **plan day** rather than `localDate()`. Four traps:
  (1) **`weekdayOnOrAfter` is a weekend CLAMP, not a "tomorrow"** — it returns a
  weekday unchanged. It was called `nextWeekday`, and that misreading is the entire
  original bug: every phone route was permanently dated today, so an appointment for
  tomorrow landed on Day 2 forever. `nextWorkday` is the one that actually advances;
  (2) **the lock's date must be the plan day** — lock an evening-built plan under
  today's date and the date-equality releases it at midnight, destroying exactly the
  work this allows;
  (3) **the roll decision reads TODAY's state, the capacity tally reads the PLAN
  day's** — `dayClosed()`/`dayStarted()` answer "is the day I'm standing in spent?",
  while `tallyOn(planDay)` answers "how much room does the day I'm planning have?".
  Swapping either way is silent and wrong;
  (4) **the office owns `routeStartDate` on the sheet** — the phone's implicit pushes
  (`syncWorklist`, the `savePlan` on Download) omit it, and `Code.gs saveWorklistPlan`
  writes the column only when the payload carries one, because `upsertByHeader` leaves
  an unlisted header alone. Default it back to `|| ''` and every logged stop silently
  blanks the planner's date picker.
  Note `applyTodayAnchor` swallows a `scheduleRouteConstraints` throw by design; with
  a user-pickable date that is now reachable (pick Thursday, appointment on Wednesday),
  so the message is parked in `wlPlanIssue` and painted — don't restore the bare catch.
  See ARCHITECTURE.md §"The plan day".
- **The meters/day target is the ONLY thing that sizes a day. Don't add a second one.**
  There used to be a per-installer "Finish by" dial, and `js/route.js` sized a day as
  `min(target, timeCapacity(...))` — how many stops fit before that clock. It was
  reported as "I set the target and nothing changes", and it was right: above the
  ceiling the clock implied, 16, 24 and 40 all produced the same day, with nothing on
  screen saying so. `timeCapacity`, `dayFinishBy`, `breakMin`, `opts.onSiteMin`, the
  `wlFinishBy`/`plannerFinishBy` keys and the tuning dial are all gone. **One clock
  survives and it is a constant** — `config.js ROUTE_DAY_END` — answering exactly one
  question: is today over, so the plan day rolls (`js/route-planday.js`). It must never
  become a routing input again; if a day is too long, the number to change is the
  target. `WorklistPlans.finishBy` stays as a **blank column** because `ensureTab` only
  appends and removing a header would shift every one after it.
- **A field the route reads live must be persisted live — and storing it is only half
  the job; a settled value has to be *applied*.** `targetVal()` reads
  `$('wlTarget').value` straight from the DOM, but the store write hung off `onchange`,
  which fires only on **blur**. Type a new meters/day, background the app, and the
  route was built at the typed number while the box restored the old one — reported as
  "I set it to 20 and it isn't saving", with a route demonstrably built for 20. Any
  control whose value is read live needs its write on `input`. **`wlPace` had the
  identical shape and now matches** — it was left alone once on purpose, because its
  handler also sets `paceSource: 'override'` and firing that per keystroke tangles with
  `refreshAvgDay`'s don't-overwrite rule. The knot is untied by giving the override a
  way *out*: `oninput` persists (guarded to a finite positive number, so a mid-clear
  blank writes nothing over a real value) and a **blank box on `change` reverts** to the
  measured 30-workday pace and drops the override flag. That revert is what makes the
  `input` write safe — with `refreshAvgDay` refusing to overwrite an override, a
  half-typed number would otherwise pin one that nothing on the device ever heals.
  The second half is the target box, and it used to be **asymmetric**. Day 1 was sized
  `min(dayCapacity(target, installedToday) + anchor.extend, anchor.ids.length)`, so
  **lowering** the target clamped the day down immediately through `capacity`, while
  **raising** it did nothing at all: the frozen set was re-committed only when
  `needsCommit` saw an explicit re-plan *and* a changed target. "They get stuck on a
  different value and never got updated" was literally true for every increase.
  All of that machinery is gone with the work-list lock (see the lock bullets below),
  and what replaced it is simpler in both states. **Unlocked**, nothing is frozen, so
  the box only has to ask for a re-chunk: `applyTodayAnchor({ rechunk: true })`, which
  passes `day1Count: null` and sizes every day by the new number. It is the **only**
  caller that asks — Optimize rewrites every `day` tag at the new target moments before
  it calls, so holding the tags there *is* the fresh split, while the box has re-solved
  nothing and its tags still describe the old number. **Locked**, the box is read-only
  and the handler reverts a typed value to the number the day was settled at, with a
  toast saying to unlock. That third answer is the one the old control never had: it
  either worked or silently did nothing, and the installer could not tell which.
  Two things about the read-only half: `readOnly` is the *affordance* only — a number
  input's spinner and a date input's picker both ignore it on some browsers, so the
  `onchange` handlers are the actual guard — and it takes the **plan-date picker** with
  it, because changing the day would release the lock by the date-equality rule, which
  is right when the day rolls on its own and wrong when it happens under a finger.
  The box passes no `travel`, so the re-split falls back to `estimateTravel` and flags
  `wlTimesEstimated` (the route view's "(est.)"); only Optimize has a real matrix.
- **`havePack` has to mean what the router will do, not what a pointer says.** It was
  `!!activePackId()` — one localStorage id — while `loadGraph` scores every district in
  `installedPacks()` and picks whichever covers the run, *setting* the active id as a
  side effect. A phone holding a district with no active id therefore routed on the
  road graph while the sheet announced "straight-line algorithm", and — the part that
  actually cost something — the offline gate refused the run for want of a map it had.
  It reads `installedPacks()` now. Any new "do we have a map" test belongs there too.
  **It is a precondition, not just a message.** A phone Optimize **tap** with no
  district downloaded is refused outright — it used to fall back to straight-line
  distances, which is a route that looks solved and is blind to every river, dead end
  and bridge, with nothing on screen saying so. `paintOptimizeGate` greys `#wlOptimize`
  and explains why *before* it is pressed. Three things are load-bearing:
  (1) **the two-second HOLD is deliberately exempt** — it skips the pack by design
  (`opts.noLocalGraph`) and asks a router that has the turn restrictions the pack
  lacks, so it is the only second opinion there is; gate it too and a suspect
  on-device route has nothing to check it against;
  (2) **the paint must never set `btn.disabled`** — a disabled button fires no pointer
  events at all, which kills the hold *and* the tap's own explanatory toast. Greying is
  `#wlOptimize.gated` in `css/capture.css` (opacity only, never `pointer-events:none`)
  plus `aria-disabled`; `disabled` on that button belongs to the run in flight;
  (3) **the desktop planner is not gated** — it routes against a local OSRM and has no
  concept of a pack, so `js/pages/planner.js` must stay free of `installedPacks`.
  Pinned by `tests/worklist-optimize-gate.test.mjs`.
- **One stale pin must never cost the whole route.** `scheduleRouteConstraints`
  rejects an order dated before the route starts by **throwing**, and that throw takes
  the entire route with it, not just that order. In `optimizeRouteHandler` it lands
  *before* the writes for `order`/`day` **and** for `legGeometry*` — so the failure
  reads as two unrelated bugs: day sizes frozen at whatever the last good solve set
  (a raised meters/day target appears to do nothing) and a route map that has fallen
  back to straight lines. It shipped exactly that way when the plan day first moved
  off today, because `toggleOrderLock` stamps `lockedDate` from the order's
  `scheduledDate` — so **every existing lock carried the old plan day** and went
  unsatisfiable the moment the day rolled. Two guards, both required:
  (1) `resolvePlanDay` **clamps** back to `soonestAppointment` — the roll never jumps
  over a still-live commitment (an override is deliberately *not* clamped; that
  conflict surfaces as the warning);
  (2) `expireStaleLocks` clears any pending `lockedDate` before the plan day, at the
  top of `refreshPlanDay`, so both the anchor and Optimize see a solvable list. It runs
  **before** the items are read — an `allSorted()` from before the sweep is stale.
  A missed *appointment* (dated in the past) is deliberately still an error: it is a
  customer promise, not a routing hint, so it is surfaced rather than silently dropped.
- **`firstStopArrival` changes what `firstStopTime` means, and nothing else.**
  `scheduleRouteConstraints` takes an opt-in `opts.firstStopArrival`. Off (the
  default) `firstStopTime` is the clock the crew DEPARTS on and `travel.fromStart` is
  added; on, it is the time the crew ARRIVES at a day's first stop and no drive out is
  added (a measured usual first log already contains it). `day1FirstStopTime` stays a
  departure either way, so Day 1 running on it is not arrival-anchored. An
  arrival-anchored day starts 20 minutes before its earliest appointment only when
  that appointment is BEFORE the clock (otherwise the clock is unchanged: arriving on
  it is already inside the window), so an early appointment pulls only its own day
  earlier instead of arriving late, **and that appointment takes the day's first
  slot** (`pullingAppt`, fixed to slot 1 in `dayConstraints`, which both the normal
  and the reflow path use). Left to the search, a short dwell made slot 2 on time
  too, the zero-wait tie went to the later slot, and an ordinary stop took the pulled
  08:10 while the 08:30 appointment came second. An order LOCKED to slot 1 wins and
  the search runs as before; a second appointment that day is still searched; on the
  reflow path only a real lock is the slot-1 `keepAfter` lead, so the route carries
  on from a pulled appointment. The
  same clock and flag go to `placeAppointments` and `simulateDay` so the search and
  the final walk price one day. ETAs only: `counts[]`/`capFor` never read any of it.
- **Never schedule a late arrival, and never model the day twice.** Two rules that
  shipped together because one caused the other.
  (1) **The crew's rule is "never late, only early"** — a 30–45 minute wait in a
  driveway is the acceptable price of an out-of-the-way appointment, and being late
  is not. So `placeAppointments` ranks an on-time arrangement above a late one
  *whatever the wait it costs*, and only among on-time arrangements does the least
  waiting win (the latest non-late slot, so the day still stays productive). Invert
  that and a route quietly trades a customer promise for a few meters.
  (2) **Lateness is reported, not thrown.** `simulateDay` records `lateMin` on the
  stop that misses; `errors` is now *only* for input that cannot be scheduled at all
  (an unparseable appointment time). It used to carry late arrivals too, and every
  caller treated a non-empty `errors` as fatal — so one appointment nobody could
  reach took a whole 24-stop route down with it, in `optimizeRouteHandler` **before**
  any write. An unreachable appointment now takes the earliest slot there is and
  carries a ⚠ badge; the crew decides what to do about it, not the solver.
  (3) **`placeAppointments` must price the day the final simulation will walk.** It
  padded empty slots with `__free_k` placeholders, and `travelLookup` has no matrix
  row for a placeholder — so every free leg cost the nominal `pace − onSite` fallback
  and a placeholder in slot 1 cost **zero** drive-out (`simulateDay`'s `i === 0`
  branch). A day of 30-minute legs was searched as a day of 10-minute ones; the slot
  it picked then arrived an hour late for real, and an on-time arrangement was never
  even considered. It takes the day's real free ids now — the anchor set is exactly
  the constrained items, so the free list is known before the slots are picked. Any
  second model of a day is a model that can disagree with the first; this one
  disagreed *optimistically*, which is the direction that fails late instead of early.
  (4) **`wlPlanIssue` is the single staleness signal.** Every failure path leaves the
  last good `scheduled*` fields in place on purpose (a stale route beats no route in a
  truck) — so the flag is what stops them reading as current. It is set by
  `applyTodayAnchor`'s catch **and** by a failed solve inside `optimizeRouteHandler`,
  and it greys the ETA badges on the worklist cards *and* the route view, which is the
  screen the crew actually navigates by. A new surface that shows a `scheduled*` field
  must consult it; one that doesn't is how "the map says 09:55 but the warning says
  10:13" happens again.
  (5) **`wlTimesEstimated` describes the model, not the caller.** For a long time it
  was set by *whoever* re-anchored — "not Optimize, therefore an estimate" — which was
  true only while a re-anchor could not measure anything. Once `estimateTravel` grew
  its road-graph rung, that rule put a `~` on times measured off the same graph
  Optimize uses, and the two Download handlers were clearing the flag on the line
  before an `applyTodayAnchor` that immediately re-derived it. Derive the marker from
  the lookup that produced the numbers (`travel.measured`), never from the call site,
  and keep the writers down to the two that own a model: Optimize, and the re-anchor.
- **A slot-1 lock has to reach the SOLVER, not just the scheduler.** A stop locked to
  Day 1 slot 1 means "start the route here", and it only works because Optimize hands
  it to `optimizeRoute` as `opts.leadId` (`route-constraints.js routeLeadId`), so
  `route.js solveWithLead` grows Day 1 outward from it. `scheduleRouteConstraints`
  alone cannot do this: it only drops the lock into slot 1 and fills slots 2..N from
  the geographic sequence it was handed, and the solve of the time ran
  furthest-from-home first — so Day 1 became the lock plus stops from across town
  (field report 2026-11-02, 114 Brook St). A new Optimize caller that forgets
  `leadId` brings that back silently (the lead is `solveVariant`'s Day 1 pin now). Both pages reach `routeLeadId` through `import * as
  routeConstraints` with a `typeof` check, because a stale cached module must cost the
  lead, not the page. Pinned by `tests/route-lead.test.mjs`.
  **The same holds after a timed appointment or any other lock**: the route carries on
  from it only because Optimize passes `opts.reflow` (`route.js anchorFiller`) into
  `scheduleRouteConstraints` (field report 2026-11-03). Two rules: (1) **reflow is
  Optimize-only** — a drag (`persistOrderIds`) or the per-log `applyTodayAnchor` must
  never pass it, or the installer's hand order is re-shuffled under them; (2)
  **`placeAppointments` must search with the same `fillDay`** (its `fillSlots`
  argument) — that is the "never model the day twice" rule again, and filling the
  search one way and the final day another is how an on-time slot arrives late.
  Pinned by `tests/route-reflow.test.mjs`.
- **Days are picked TODAY FIRST, from where that day starts. Don't bring the master
  path back.** `route.js solveVariant` chooses Day 1 as the `target` stops that finish
  soonest from the run's start (`pickDay`: a nearest-neighbour walk and a
  cheapest-insertion build, the shorter day kept; drive + on-site),
  orders it from that start (`orderDay`), then plans each later day the same way from
  the **team meet** over what is left. Until 2026-11-05 it solved one long path through
  every stop — furthest-from-Home first, with the meet dropped from the ordering as
  "ETA-only" — and cut it every `target`, so which stops shared a day was an accident
  of where the cuts fell (field report: Day 1 wandered side streets while Day 2 was one
  tidy street). Measured on that list the change is a relocation (Day 1 finishes 17–52
  min earlier; totals across days unchanged), which is the point: today is the day
  being driven. Five things are load-bearing:
  (1) **days 2+ leave the meet, never today's GPS fix** — a GPS run with a team start
  on file carries the meet as one extra matrix node appended **last**
  (`measure.meetIndex`, `shape.meetNode`), after Home, so `indexById` and
  `homeIndex` do not move. Three readers must agree on it or the day is modelled
  twice: `solveVariant` (membership/order), `travelLookup.fromStart(id, day)` (the
  scheduler passes the 1-based day; day ≥ 2 reads the meet) and `homeLegMetersFor`
  (days 2+ record their drive-out from it);
  (2) **commute pull 0 means Home is not consulted at all** — a pull-0 run must equal a
  no-Home run exactly (`tests/route-day-first.test.mjs`). The old master path headed
  to Home at full strength whatever the dial said, so at 0 Home still decided which
  stops landed on which day;
  (3) **a day is the SHORTER of two builds, and the walk must stay one of them.**
  `pickDay` builds the day twice — `walkDay` (nearest-neighbour) and `fitDay`
  (cheapest insertion: each stop added wherever it lengthens the path least) — orders
  both (`dayLength` → `orderDay`) and keeps the shorter; ties keep the walk. The walk
  alone was the selection until 2026-11-10, and a walk never looks back: in Sombra it
  lost a 108 m / 112 m near tie, went south, found something closer ahead at every
  later step, and left three orders the crew was standing beside as tomorrow's first
  three stops. Two things not to "simplify": **don't replace the walk with insertion**
  — measured over random village/rural/scattered lists it made Day 1 longer about as
  often as shorter (worst +50–60%), so only the comparison is safe, and keeping the
  walk as a candidate is what guarantees no day comes out longer than it used to;
  and **don't reach for a pairwise swap search instead** — trading one pocket stop
  for the day's last stop costs the whole detour and saves one leg, so no single
  swap improves and only the pocket as a group does (that is why the swap search
  measured on 2026-11-05 "changed Day 1 in no case"). The objective is still *today
  finishes soonest*, not "no neighbour left behind": where the walk's day is the
  shorter one it stands, stragglers and all (on that same Sombra list the
  straight-line variant still leaves 108 Middle St for Day 2). Both builders end with
  a fill loop so an unroutable row can never strand them.
  `tests/route-day-pocket.test.mjs`;
  (4) **the lead is Day 1's pin, not a separate solver** — `leadId` makes `pickDay`
  grow from it and `orderDay` keep it first; the run's start still prices the drive
  to it. `solveWithLead` is gone;
  (5) **a run with no start and no lead grows each day from the first remaining order
  in list order** (the "first" mode's old meaning), with its end bent toward Home by
  the dial; with Home at 0 it is a free path.
  The target is still the only thing that sizes a day, and none of this reaches
  `scheduleRouteConstraints`' slot arithmetic.
- **The phone's ETAs start from the installer's usual start, as an ARRIVAL, and so do
  the desktop planner's.**
  `js/worklist.js planShape` sends `firstStopTime: usualStart()` with
  `firstStopArrival: true`: the time the crew usually REACHES its first stop, so no
  drive out is added. `usualStart()` is `route-constraints.js usualStartClock` over
  the stored `wlUsualFirstLogMin` (the land `installerMetrics` row's
  `usualFirstLogMin`, saved by `refreshAvgDay`) less one on-site time, falling back
  to `config.js ROUTE_USUAL_START` (09:30) when blank, implausible, or the export is
  missing on an older cached module. It used to be `ROUTE_DEPART_TIME` (08:15) plus
  the drive out, and real crews reach their first stop between 09:30 and 10:00, so
  every morning ETA was an hour or more early. Three traps: **`dwellShape` must not
  call `planShape`** (planShape → usualStart → dwellShape; both read the pace box
  through `paceVal`), **`firstStopArrival` is not a sheet field** (`savePlanLocal`
  strips it, so no plan push carries it; `firstStopTime` still rides along as the
  clock string), and **`wlDayEta` measures a morning day from that day's own
  earliest ETA**, because an early appointment pulls an arrival day before
  `firstStopTime`. The list is timed as the worklist opens, before the metrics read
  answers, so **`refreshAvgDay` re-times it once when the read changes
  `wlUsualFirstLogMin`** (`retimeList`, the same passive `applyTodayAnchor` + render a
  logged stop takes; skipped while an Optimize is running). Without it a phone showed
  09:30-based ETAs until the next open or logged stop, while the flat-out line already
  used the new start. **The desktop planner runs on the same clock**, so an
  office-planned list shows the phone's ETAs: `js/pages/planner.js planShape` sends
  `usualStart()` with `firstStopArrival: true`, over the picked installer's
  `usualFirstLogMin` from the same `installerMetrics` read as its cadence
  (`showAvgDay`), less its `dwellShape().base`. That figure is cleared on every pick, and a reply for an
  installer no longer picked is dropped, so a pending or failed read plans on 09:30,
  never on the previous installer's start. Two of the phone's traps apply there too:
  `dwellShape` reads `paceVal`, and `upload` strips `firstStopArrival`.
  `optimizeRoute`'s `departMin` still passes `ROUTE_DEPART_TIME` (the planner through
  its 08:00–08:30 `departMinutes` clamp), but route.js only documents that option and
  nothing there reads it, so the constant no longer schedules anything.
- **The day-1 clock is an ETA input and must never become a sizing input.**
  The usual start is where the day *starts*, not where every re-solve of it
  starts — `scheduleRouteConstraints` read `opts.firstStopTime` once and applied
  it to every day, so a route re-optimized at 11:40 arrived everywhere at
  breakfast and `placeAppointments` searched an afternoon against a morning
  clock (the optimistic direction, which fails late instead of early).
  `opts.day1FirstStopTime` overrides day 1 alone (a DEPARTURE from where the crew
  stands, never arrival-anchored), and `js/worklist.js day1DepartTime` decides when
  it applies. Four things to keep straight:
  (1) **the rule is about the ANCHOR, not the hour.** The muster point is a
  *morning* anchor, so an Optimize staged there keeps the usual start however late
  it is pressed — that press means "show me the day as planned from the depot".
  "Start from here" and every rolling in-day re-schedule are happening *now*, and
  for those Day 1 runs from now once **either** a stop has been logged today
  (`todayFirstLog()`, read from the dayCache by `refreshTodayFirstLog` at the top
  of every `applyTodayAnchor`, so after every logged stop) **or** now is past
  **Day 1's own clock**: `usualStart()`, or 20 minutes before the earliest pending
  appointment dated today when that is earlier (`day1OwnClock`, the same pull the
  scheduler gives the day). Testing the bare usual start left a day pulled to 08:10
  by an 08:30 appointment on its morning plan until 10:10, showing the appointment
  "on time" at 09:00. The appointments come from the last read of the list
  (`noteAppointments`, kept by `allSorted`), never from a stored first
  `scheduledEta`: once the day is live that ETA moves and the answer would
  flip-flop. After the first log the clock is real however early it was; before
  either, Day 1 keeps its morning clock rather than promising a 06:40 arrival.
  This is the installer's call, not an inference;
  (2) **it is `opts.day1Count`'s twin and shares its trap** — absent is unset,
  and `0` is midnight, a real value. Test against null, never truthiness;
  (3) **nothing about day SIZING may read it.** `counts[]`/`capFor` are deliberately
  untouched. A clock that reaches sizing is the finish-by dial coming back under a
  new name — see the meters/day bullet above. (Nothing sizes a day from meters
  installed any more; `dayCapacity` is gone entirely.);
  (4) **the day divider must use the same clock its badges did**
  (`wlDayEta` → `dayDurationMin`), or the header announces ~8h over a route the
  ETAs under it plainly show as four.
  The rolling half needs two more things, and each fails silently alone:
  `applyTodayAnchor`'s write guard now compares `scheduledEta` as well as
  position and date (a moving clock changes the ETA of a stop that has not
  moved, and the old guard skipped exactly that write); and `estimateTravel`
  anchors on `lastDonePin` — the pin of the most recently completed order —
  rather than the muster point, because after the first stop the next drive
  starts from the driveway the crew is parked in, not the depot. That one is
  gated on `planDay() === localDate()`: an evening plan for tomorrow starts at
  the depot like any morning does.
- **The pace gauge's denominator is the ROUTE. The target sizes the day; it does
  not judge it.** `js/compute/estimate.js paceFor` has `onPace: routeShort <= 0`,
  full stop — "will I finish the stops in front of me?" The caption's quiet second
  half is the one thing the route cannot say, and it reads **both ways**:
  `targetShort` ("· 6 under your 24") and `targetOver` ("· 4 over your 24"), at most
  one of them non-zero. `targetOver` exists because the target no longer trims the
  day — *"if I install extra this should just show that I'm ahead of pace"* — and
  without it the footnote simply vanished at the moment it had the best news to give.
  This is the same rule as the meters/day bullet above, applied to the gauge: the
  target's whole job is upstream, deciding how many orders sit on Day 1 when the day
  is **planned**.
  **It was briefly the other way round. Don't redo it — but the rebuttal below was
  also wrong, so don't reuse that either.** The argument for inverting was that Day 1
  "moves underneath the answer" because it is re-sized to `target − installed`. The
  rebuttal ran: Day 1 is `min(capacity + extend, |anchor.ids ∩ pending|)` and a
  completed install drops **both** terms by one, so their sum holds still all day.
  **That is only true at one meter per order.** A two-meter order, or any walk-up,
  drops `capacity` faster than membership — Day 1 really did move underneath the
  answer, and the same arithmetic is what shuffled a committed day's tail into
  tomorrow (see the today-anchor bullets). Day 1 no longer re-sizes at all now, so the
  sum genuinely does hold still and the conclusion stands on its own feet.
  `routeShort` reports being behind perfectly
  well. The two readings are also the *same number* whenever the list is long
  enough to fill the target (`target − done − willDo = pendingCount − willDo`), so
  the change bought nothing except in the one case where it actively hurt: a route
  **shorter** than the target, where it announced "16 short of 24" to a crew with
  four orders left in the world. The field report behind the detour — *"it always
  says I'm on pace"* — had a second and sufficient cause, the next bullet.
  Three traps: the meters/day number is returned **once, at the top level** —
  `paces.target` is already the finish-by *horizon*, and `paces.target.target`
  would be two meanings of the word one dot apart; `done` (PRINTABLE, so UTIs and
  walk-ups count) can exceed the stops the route ever held, which is a good day and
  a bar clamped at 100%; and **`todayPending` filters to `day === 1` strictly, not
  the lowest day present** — a day whose committed set is finished leaves Day 1 empty
  with days 2+ still full, so a min-day
  read hands the gauge *tomorrow's* chunk (today's installs captioned against a
  route nobody is driving, and a "Route done ~" clock for it). It used to arrive the
  other way too — target met ⇒ capacity 0 ⇒ everything stamped day 2+ ⇒ the card gone
  mid-afternoon with work still in front of the crew; that path is closed. Empty is correct
  there: `drivePace` returns null and the card hides.
- **A CONSTANT may be printed by `clockLabel`. Anything DERIVED may not.**
  `js/compute/estimate.js clockLabel` is a bare 12-hour readout — no meridiem, no
  day. That is fine for the two horizons it was written for (`3:45`, `4:45 OT`),
  which are compile-time constants that cannot leave the afternoon. It is wrong for
  `routeFinishMin` (`now + travel + stops × on-site`), which has **no ceiling**: it
  shipped that way and a real **23:29** printed as `11:29` on a card the crew was
  reading at 11:36 in the **morning**, reported as the finish clock running
  backwards. 24:15 printed `12:15`; 35:29 would print `11:29` again. Derived clocks
  go through **`finishLabel`** (am/pm always, `+Nd` past 24 h). Two things to keep
  straight: the rest of that card was **already honest** — `routeFinishMin >
  pace.horizonMin` fired and painted it amber against the true 23:29, so the styling
  is not a cross-check on the text and never was; and the clock is **reported, not
  clamped** (`tests/estimate.test.mjs`) — landing at 5:40 is the thing worth knowing,
  so a fix that hides a late number is the wrong fix.
- **Today's cadence is a MEDIAN, because a day is a handful of gaps and one of them
  is the hold-up.** `onsitePerStopReal` averaged the day's WO→WO gaps, so a morning
  of `[25, 25, 175]` — three installs, then a long wait, then the 4th at 10:30 —
  measured **75 min/stop** for a crew doing 25. It does not settle, either: every
  later projection re-reads the same day, so one wait wrecks the gauge until
  midnight. Reported as *"at 10:30 it said I'd only get 3 more done, when I'd already
  done 3 and had the whole day left."* The arithmetic lives in
  `js/compute/cadence.js` (pure, so it is unit-tested against a real day rather than
  regex'd out of `worklist.js`). Three things: **the median must not become a mean
  again with a trim bolted on** — the spine trims by *residual* against distance
  (`installerOnSiteFit`), which needs a regression this has no room for; **logged
  downtime is netted out first but is NOT the fix** — the call used to pass `[]`
  where `computeGapsLocal` takes the day's rows, which was a plain inconsistency with
  `capture.js`, but a hold-up is usually only written down at end of day if at all,
  so the median has to stand alone; and **today still beats history** — the fallback
  when there are no gaps yet is `dwellShape().base`, never a zero.
- **No day-average speed prices the route. There is no floor that makes one work.**
  `routeTravel` used to price the remaining legs at `liveMetrics().avgMovingSpeed`.
  That average is distance ÷ (elapsed − idle) with "idle" at or under
  `IDLE_SPEED_MS` = **1.8 km/h**, and the recorder runs whenever the PWA is open,
  *including while the crew is on foot at a meter* — so dooryard minutes and GPS
  jitter land in the numerator as "moving". A `speed > 1` m/s guard (3.6 km/h)
  caught only a phone that never moved; a rural day driven at 60–80 reported
  **18 km/h**. `MIN_BELIEVABLE_SPEED_MPS` was added at 25 km/h to catch that, **and
  it did not**, because the number that broke the 2026-07-31 route was **28**.
  That day is the whole argument and is pinned in `tests/estimate.test.mjs`. At 12:31
  with 13 done the card read *"~13 installs by 3:45 · 8 STOPS SHORT · Route done
  ~5:36 pm"* — projecting **zero** of the eight stops ahead over three and a quarter
  hours, beside a stop card reading *"Arrive 12:36 · in 5 min"*, while the route's own
  `scheduledEta` chain landed the last of them at **14:45**. The crew's 13th was an
  off-plan walk-up, so `done` rose while the route ahead did not change by a metre — a
  controlled experiment nobody meant to run — and remaining travel went **196 → 241
  min on an unchanged 110.8 km**, purely because the tile drifted 34 → 28 while they
  covered 0.2 km in ~21.6 "moving" minutes. **The feedback loop ran backwards: the
  longer the crew spent installing, the fewer installs the gauge promised.**
  Raising the floor would only move the number that defeats it. Effective
  door-to-door speed climbs steeply with leg length — that morning averaged 2.2 km a
  leg around a village, the afternoon 13.9 with a 58.7 km highway haul in it — so one
  number cannot be right at both ends, however it is chosen. Travel comes from
  `estimateTravel`'s per-leg duration ladder now, the same one every other ETA on the
  screen is built from. **Do not "fix" this in `avgMovingSpeed` itself** — raising
  `IDLE_SPEED_MS` or gating the recorder changes the leg summary uploaded to
  `DriveTracks`, which the map viewer and `installerOnSiteFromTracks` both read. It
  simply no longer prices anything on the pace card.
- **The count is a WALK of the chain, not a division of its travel.** `paceFor` used to
  be `floor((horizon − now − remainingTravelMin) / onsitePerStop)` — deduct the whole
  remaining route's driving, then see how many on-site slots fit in the remainder. That
  is exact only when the crew drives the entire route, which is the one case where the
  answer is already capped at `pendingCount` and the arithmetic is moot. Every other
  time it charges the stops the crew WILL reach for the drive out to the ones they
  won't, and it fails worst on the ordinary shape of a rural day: a tight cluster near
  town, one long run home at the end. The 2026-07-31 card at 14:38 had four stops left,
  legs of 20/8/2/23 minutes and 10.75 min on site; walking it, three complete by 15:09,
  15:28 and 15:40. Dividing gave `(945 − 878 − 53) / 10.75` = 14 ÷ 10.75 = **one**,
  because the 23-minute leg out to a stop the same calculation had just called
  unreachable was subtracted from the time available for the three that weren't. It
  printed "~19 · 3 STOPS SHORT" on a day worth 21. So `paceContext` carries
  `legTravelMin` (per leg, route order, from `routeTravel`) and `paceFor` adds leg +
  stop until the clock passes the horizon; `willDo` counts stops COMPLETED by H, and
  the old `min(…, pendingCount)` cap is now structural. Callers with only a total (the
  plan banner, the `#tuning` what-if) fall back to a uniform leg — still strictly
  better, since it charges an unreached stop the average leg rather than charging every
  earlier stop for it. **`routeFinishMin` deliberately keeps the closed form**
  (`now + travel + pend × onsite`): traversing the whole route is exactly where the two
  agree, which is why that clock could be right on the same card the count was wrong on.
  If a change ever makes those two disagree, the walk has drifted from the finish clock
  and one of them is lying.
- **The travel/on-site split is only honest while ONE model prices both halves.**
  The same 2026-07-31 card had a second bug pointing the *opposite* way, which is how
  it stayed plausible: on-site was the median WO→WO gap less a flat
  `NOMINAL_TRAVEL_MIN`, floored at `MIN_ONSITE_MIN` — ten minutes taken off morning
  legs really driven in two or three, then the floor putting it back. It arrived at 8
  by two mistakes cancelling when the truth was near 14 (and the crew's own fitted
  `InstallerMetrics.landOnSiteMin` said 11), so every remaining stop was credited with
  six minutes it did not have. A morning netted with one number and an afternoon
  priced with another is two models of one day, and the gauge reads the difference
  between them as pace. Both halves take the **same** lookup now: `paceContext` builds
  it once and hands it to `routeTravel` and `onsitePerStopReal` alike, and
  `nettedGapMin` subtracts each gap's own measured drive rather than a constant. Its
  frame (`paceRouteItems`) must carry the **done** orders as well as the pending ones —
  a `travelLookup` answers only for ids that were in the frame it was built from, so a
  pending-only frame cannot price the legs already behind the crew, and building a
  second lookup for those is how you arrive back at two models. `MIN_ONSITE_MIN`
  survives as a floor and nothing more: a pathological median (two stops logged a
  minute apart) must not divide the afternoon into hundreds of installs.
- **The end-of-day review is LIVE installer state. A late server read must never
  re-render it — and a summary is only as fresh as its fingerprint.** Three separate
  bugs, one field report: *"it kicks me out, and if I hit finish too quickly none of
  my downtime is on the PDF"*.
  (1) **The re-render.** `loadDay('eod')` paints twice — instantly from `dayCache`,
  then again when `day` + `idle` land, and `apiGet` has no timeout, so at quitting
  time the second paint can arrive ten seconds in. It calls `setGapData` (which
  **replaces `eodGaps` wholesale**, `_views` and all) and `renderEod` (`innerHTML=''`,
  every card rebuilt collapsed). Typing 20 minutes into a work order and having the
  response land is enough to lose it. The **`.sheet` is a bottom-anchored backdrop**
  (`css/base.css`, `align-items:flex-end`), so the rebuild also moves the card under
  the finger and the tap in flight lands on the dim area — which `closeSheets()` read
  as "dismiss every sheet". Hence *kicked out*. Two guards now: `eodTouched` skips the
  second render entirely once the installer has opened a card or typed anything (the
  cost is that this open keeps the local gaps rather than the spine's merged-boat
  ones — display-only, since the PDF's travel column is built spine-side at Finish),
  and the backdrop dismiss requires the **pointerdown** to have started on the
  backdrop, so no reflow can fake the gesture. **This was data loss, not just UI**:
  `saveTravel` REPLACES the day's gap-tagged rows, so a wiped `eodGaps` posted over
  deductions already on the Sheet.
  (2) **The PDF printed what it had netted but not what it had counted.**
  `buildLocalSummary` fed `pendingTravel` to `computeGapsLocal` (so Travel was right)
  and left it out of the `downtime` array — and every delay figure on both templates
  reads `summary.downtime`. So a Finish that outran the 2s-debounced prefetch fell
  back to the local builder and printed a **blank DELAYS grid**, while the same
  minutes reached the Sheet seconds later via the step-2 `saveTravel`. It now
  synthesizes the rows `saveTravel` would have written, **dropping the existing
  gap-tagged ones first** (whole-day replace ⇒ never double-count) and gated on a
  non-empty pending list, the same rule `computeGapsLocal` uses — the printed rows and
  the netting must always describe one set.
  (3) **`await flush()` was not a barrier.** The guard was `if(flushing) return;`,
  which resolves instantly, and `enqueue` fires an un-awaited flush — so every
  "drain, then read the Sheet" call site (`previewDailyLog`, `endOfDay`, the EOD open)
  could read a Sheet still missing rows the phone had just queued. It holds the
  in-flight **promise** now. Two consequences: it must never reject (the awaiting
  handlers have no try/catch), and End of day opens the sheet *before* draining, or a
  long queue leaves a dead button.
  Also here: `eodStateKey` fingerprints the day's rows now, not just the gap
  allocations — without that, a summary prefetched before a downtime existed still
  "matched" at Finish and was reused verbatim.
- **Two sheets edit one downtime list.** The work-order card carries a **Note** and a
  **Downtime** section in *both* Today's orders and End of day (`capture.js makeStopCard`
  `opts.quick`). The downtime is the End-of-day gap deductions — one `eodGaps` state, one
  `dayCache.eodTravel` stash, one `saveTravel` — so an entry made in either sheet shows in
  the other. The note is the stop's own `notes`, saved as a notes-only `updateStop`; the
  owner asked for **one note per work order and no comment per downtime line**
  (2026-11-13), so don't add one. Six things are load-bearing:
  (1) **Today's orders writes `saveTravel` itself, through the queue, with a `date`.**
  There is no Finish coming for hours. The save is debounced (~2 s) and **snapshots the
  allocations at the edit**, never when the timer fires: End of day empties `eodGaps` for
  its own load, and a `saveTravel` of `[]` *replaces* the day's deductions on the Sheet;
  (2) **Today never writes the bookends.** `persistEodReview` reads `#eodDeparture` /
  `#eodReturned`, which hold stale or default values while Today is the sheet on screen —
  `stashTravel` is the deductions only. `gapHost` says which sheet drew the editor and
  therefore which of the two an edit runs;
  (3) **the stash means "the Sheet has not confirmed this", and while it exists it wins**
  — over the cached rows *and* over the allocations `idle` sends back (`overlayStash`).
  `loadDay` used to take the `idle` gaps wholesale, so downtime entered offline vanished
  when the review next opened with signal, and the following `saveTravel` deleted it for
  real. An **emptied** stash wins too (`localGapsFor`): `computeGapsLocal` only honours a
  non-empty one, which handed a deleted entry straight back;
  (4) **an acked `saveTravel` settles the cache, it does not just clear the stash**
  (`compute/gaps.js settleTravel`). The cached gap rows are rebuilt from the acked set and
  the stash is dropped only if it *is* that set. Clearing it unconditionally threw away a
  newer edit queued behind the ack, and left the cache with neither the stash nor the rows
  until the next server pull;
  (5) **a late response must not rebuild an open card, and a response for the other sheet
  must not paint at all.** `todayTouched` is Today's twin of `eodTouched`; `dayLoadSeq`
  exists because the two sheets now share the gap state, so a stale paint re-points it
  under the sheet on screen and every minute typed afterwards goes nowhere;
  (6) **`s.notes` moves only when the `updateStop` is queued, never per keystroke**, and
  `eodStateKey` reads `eodNoteEdits` — or the summary prefetch builds a PDF without the
  note and then calls it current.
  Known limits, deliberately not solved: removing or resetting a stop changes the next
  stop's gap window, so that stop's saved downtime stops matching and is dropped at the
  next save; and `saveTravel` is a whole-day replace, so a second phone that is offline on
  a stale copy can overwrite the first one's entries. Both already applied to End of day.
  `settleTravel` / `settleTravelCache` are reached through `import * as` + `typeof`, per
  the skew rule below. Pinned by `tests/today-downtime.test.mjs`.
- **Downtime on no order is two more gaps, keyed on a fixed clock.** End of day (land
  days) has a **Before first order** and an **After last order** card (2026-11-20). They
  are gaps in the same `eodGaps` list, saved by the same `saveTravel`, keyed
  `gap 00:00–00:00` and `gap 23:59–23:59`, with a blank `toId` and `toWO`. Five things
  are load-bearing:
  (1) **the key is fixed, never the first or last log's time.** One more log, an edited
  arrival or a removed stop would re-key the slot, and `saveTravel` is a whole-day
  replace: the next save would drop its rows;
  (2) **a slot missing from `eodGaps` is deleted, not hidden.** So `capture.js
  withEdgeGaps` adds whichever the list lacks, on both paths (`localGapsFor` and the
  `idle` response), and lives in `capture.js` itself rather than `gaps.js`: the phone
  can run it beside an older sibling module or a spine that has not deployed. Never
  filter blank-`toId` gaps out of `setGapData` in either `capture.js` or `edit.js`;
  (3) **told apart by key (`edgeOf`), not a flag**, so a list from any spine version
  reads the same;
  (4) **Today's orders draws no card but carries both**, so a save from there keeps them;
  (5) **the first order's own slot (the lead gap) now means that order.** The audit
  splits by date, the owner's choice: from `AUDIT.FIRST_ORDER_FROM` (2026-11-21) a
  lead-gap entry is a delay at the first order and starts as the carry into the gap
  after its log; on earlier days it was the only place to enter the morning's delay and
  still reads as before the first meter. Do not move that date and do not re-read
  history. A crew member on older code keeps entering the morning there, and after the
  date the audit reads it as the first order's.
  Nothing on the spine matches the two keys to a gap, so no travel, dwell or pause
  figure moves. The land PDF reads the same two keys (`dailylog.js untiedLines`) to print
  "Before first work order" and "After last work order" apart from "Not tied to a WO#";
  change the keys and that changes too.
  **Each of the two cards has one note** (2026-11-25), and it is not in the `Downtime` row:
  that row's note is the gap key, and a note needs no minutes. It is
  `Days.beforeNote`/`afterNote`, written by `saveDayNotes`. Four things to keep:
  (a) **it is its own action, never part of `saveDay`**, which writes both bookends every
  time, so a note typed at noon would file the default 7:30–4:00 as the day's hours;
  (b) **only the edited key is sent**, or a card opened on an old copy blanks the other
  note; (c) **the queue is the record of what the Sheet has not confirmed**
  (`pendingDayNotes`), read over the day wherever it is loaded or printed, so
  `daycache.js` carries no stash for it; (d) **every PDF path overlays it** like the
  end-of-day note, because the prefetched summary can predate it. It shows on the daily
  log only: the audit read does not carry it. `tests/edge-notes.test.mjs`. Pinned by `tests/edge-downtime.test.mjs` and `tests/audit-compute.test.mjs`.
- **A second device logs nothing, so nothing on it invalidates the day cache.**
  The whole pace projection reads
  `dayCache[`name|today`]`, which only `cacheRecentDays` fills, and that ran at
  page load and on reconnect only. The crew logs on a work phone and drives by a
  second one; the drive phone believed all day that zero meters were installed,
  which is the other half of "0 of N · on pace". `wlDownload` now refreshes
  **before** `applyTodayAnchor` (a refresh after it would re-time the day off the
  stale copy), and `drivePace` refreshes on its own 3-minute throttle — drive.js
  repaints every 4s, and re-fetching that often is as wrong as never. **The cache
  key is `${cfg().name}|${date}`**, so the whole thing is inert if the two phones'
  Settings ▸ name differ by a space; check that before debugging anything else.
- **An ETA has two halves, and `opts.dwell` is as easy to forget as `opts.travel`.**
  `simulateDay` walks `arrival = previous departure + drive`, `departure = arrival +
  on-site`. `opts.travel` answers the drive; `opts.dwell` (`js/route-dwell.js`)
  answers the on-site — and like `travel`, a caller that omits it **silently** gets
  the old flat `pace − 10` guess with no error to notice. Every optimize path passes
  both, and `timeCapacity` must take the same model's `average()` as `opts.onSiteMin`,
  or the day target stops describing the ETAs it sized. Five traps:
  (1) **`extraMeterMin` is not floored at `MIN_ONSITE_MIN`** — a 2nd meter at an
  address the crew is already parked at really does take a couple of minutes, and
  flooring it re-introduces most of the error the tier exists to remove. **It is
  charged for a stop within `SAME_SITE_M` (60 m) of the one before, not only for the
  same address**, because that is how the spine measures it (`DWELL_SAME_SITE_M`,
  held equal by `tests/route-dwell-parity.test.mjs`). Charged by address alone, every
  next-door house cost a full stop, and 57% of the owner's stops are within 60 m of
  the one before: his days read 77 minutes late (field report 2026-11-18);
  (2) **`simulateDay` pads short days with `__free_k` placeholder ids that have no
  item** — those must price at `dwell.base`; zero makes a half-empty day look like it
  finishes early, and throwing breaks appointment placement;
  (3) **the spine's outlier trim is by RESIDUAL, not by gap minutes** — the slowest
  gaps are mostly the longest drives, so trimming those shaves the far end off the
  distance distribution and pushes the intercept (the shipped number) the wrong way;
  (4) **`Code.gs siteKeyOf` is a hand copy of `siteKey`** and a drift between them
  fails in the worst available way — the spine keys history one way, the phone looks
  it up another, no error and no wrong number, the feature just never fires.
  `tests/route-dwell-parity.test.mjs` evaluates the real Apps Script source to stop
  that. Adding a dwell column also means adding it to `installerMetricsRead`'s
  `boat*`/`land*` projection, which the phone reads *through*;
  (5) **a column appended to a live `InstallerMetrics` sheet arrives
  date-formatted**, because Sheets copies the format of the column it lands beside
  and on that tab the neighbour is `updated`, a datetime. This is not cosmetic —
  `getValues()` returns a **Date** for a date-formatted cell, so a stored `28` left
  `doGet` as `"1900-01-27T…"`, `Number()`'d to `NaN` in `route-dwell.js`, and the
  phone silently kept the pace guess. The entire measured-dwell block shipped that
  way, and the repair in `setupSheets()` had already been written *once* for the
  recent-30 block — as a literal list of three header names that nobody extended.
  It is a deny-list now (`INSTALLER_METRICS_DATE_HEADERS`: every column but the
  three real dates), so the next appended block is covered on arrival. Keep it that
  way; a number format on a text cell is a no-op, so over-reaching is the safe
  direction and naming the numeric columns is the direction that fails silently.
  Anything appended still needs `setupSheets()` run once to repair rows already
  there — the values are correct, only the format is wrong, so there is nothing to
  backfill.
  See ARCHITECTURE.md §"On-site time (dwell)".
- **The phone measures its own roads now — and the press picks the ladder.**
  There are three entry points into `optimizeRoute` and each has its own order:
  **phone tap** = road graph → straight-line (free, offline, never a network
  matrix); **phone hold** (2s) = Google Routes → ORS → straight-line, with the
  road graph **skipped outright** (`opts.noLocalGraph`); **planner** = local OSRM
  → ORS → straight-line (`opts.osrmUrl`, never Google). **The press picks the ROADS
  only. Addresses are looked up the same way on both presses, Google first** (the
  address paragraph below). `js/roadgraph.js` is a
  pure, DOM-free router over a downloaded district pack and returns the **same
  `{D, T}` shape `osrmMatrix` does**; keep that contract or every caller
  downstream breaks. Five traps:
  (1) **the repair pass in `localGraphMatrix` is load-bearing** — an unreachable or
  un-snappable stop comes back `Infinity` and would poison the solve, so those pairs
  fall back to crow-flies individually and the run reports it in `note`;
  (2) **`maps/*.pack` must never enter `sw.js`'s `SHELL`** (see the `sw.js` bullet);
  (3) **a new routing provider string must be added to `js/planner-services.js`** —
  both the display-name map and `createLastRunRecord`'s allow-list whitelist
  providers, so an unlisted one is silently recorded as `haversine` forever;
  (4) **two callers opt out of the graph, for the same underlying reason** — the
  pack has no turn restrictions. The planner (`opts.osrmUrl`) has a real OSRM that
  does; the phone's hold (`opts.noLocalGraph`) is how a crew reaches one. Both
  opt-outs are deliberate: fold either back in and the gesture stops meaning
  anything inside a downloaded district;
  (5) **the hold is refused offline** (`optimizeRouteHandler` in `js/worklist.js`)
  — it skips the pack by definition, so with no signal it can measure nothing at
  all. The toast has to point at the tap that would have worked. The pack also carries an **address
  index** (v2). On the planner and the Settings home pin it is provider −1 in
  `geocodeOne`, ahead of Nominatim/Google/ORS, and a miss falls through.
  **On the phone's Optimize, both presses ask GOOGLE FIRST and the index is the
  backup** (owner's decision, 2026-12-01; `geocodeOne` `opts.googleFirst`, sent as
  `optimizeRoute` `opts.geocodeGoogleFirst`; `homePin`/`crewStartPin` follow the
  press through `worklist.js pressLookup`). The ladder: Google → the district index
  → ORS on a hold only → park. Six things to keep:
  (1) **any Google non-answer goes to the index**: no signal, a timeout, a refused
  key, the daily cap spent, or no match. An order parks only when neither map has it;
  (2) **a ROUGH Google answer loses to the index.** Rough is `GEOMETRIC_CENTER` or
  `APPROXIMATE` on the first in-radius hit (the answers Look up online marks "not
  this number"). The index's answer wins, its pick-a-town question included, and
  Google's rough pin is kept only when the index has nothing;
  (3) **the first lookup that finds Google unreachable ends Google for the run**
  (`run.googleDown`, per-run state owned by `geocodeAll`, never module state).
  `googleHits` has an 8 s timeout for the same reason: `fetch` has none, and a
  dead-signal run would wait on every order;
  (4) **a Google "no match" is remembered on the order for the day**
  (`geoGoogleMiss`, `<date>|<address text>`, phone-only). This and (3) are what stop
  the quota burn below coming back: an order nobody can place is asked about on
  every press. Don't remove either without the owner;
  (5) **a tap never falls through to ORS** (`noOrs`); a hold may, last;
  (6) **`worklist.js` asks for this ladder only when `routeMod.GEOCODE_GOOGLE_FIRST`
  is there** (namespace + check). Beside an older cached `route.js` the new options
  mean nothing and its default ladder sends every index miss online, so there the
  tap sends the old `opts.offlineGeocode` and stays offline only. That option
  (`geocodeOne`'s `offlineOnly`) outranks `googleFirst` and must stay for the same
  reason in the other direction: an older `worklist.js` still sends it.
  **History.** From 2026-11-16 to 2026-12-01 the tap was fully offline, addresses
  included: taps that fell through on index misses had spent both the Google
  (300/day cap, shared by every phone) and ORS daily geocoding quotas, and the toast
  blamed the Google key. The cap is still shared. Once it is spent every press uses
  the index for the rest of the day, and the toast says "Google not reachable — N
  addresses from the offline map".
  `tests/route-offline-geocode.test.mjs`.
  **A locality tag is a municipality, not a road** (field report 2026-11-18). The index
  used to place a number once per locality and clamp it to that locality's last point
  when its numbers stopped short. Falconbridge Dr runs 3701–6580 in Southwest Middlesex
  and 6581–9152 in Strathroy-Caradoc, so 8583 came back twice, the tap asked "pick a
  town", and the town picked put nine different addresses on one point 10 km from
  where they are. Five rules in `geocodeAddress` now, and each one is there because
  the one before it is not enough:
  (1) **localities with neighbouring numbers within 500 m are one road** (`roadsOf`).
  Never join through the untagged bucket: it holds every untagged street of that name
  in the district, and one bridge through it merges them all;
  (2) **a road whose numbers bracket the typed one beats a road where it falls past
  the end.** The second is a candidate only when there is nothing better;
  (3) **a town typed on the address narrows which road, never where on it.** The app
  writes `…, Town` onto the order when a town is picked, so the lookup has to read
  its own label, and that label can name the wrong half of a boundary road. Rule (1)
  is what makes this safe. A town the map doesn't know is ignored: the crew types
  Glencoe, OSM stores Southwest Middlesex. **A town the road is not tagged with is
  looked for on the streets around it** (`besideTown`, field report 2026-11-23). The
  tag is whatever the mapper wrote on each point: York St in Delaware is tagged
  "Middlesex Centre" and Gideon Dr two streets over is tagged "Delaware". Reading
  only York St's own tags dropped the typed town, and the nearest York St to the
  phone won: six orders typed `… York St, Delaware, ON N0L 1E0` were pinned in
  London, 16 km away, by a phone optimizing from London. A candidate within
  `TOWN_NEAR_M` (3 km) of any point carrying the typed town is kept and the rest are
  dropped. It runs only when no candidate carries the tag itself. **With no candidate
  that close, a road more than `TOWN_FAR_M` (25 km) from the town is dropped too, and
  that can leave a miss.** "33 Caverhill Cres, Middlesex Centre" is in Komoka; the
  map has no Caverhill Cres there, only one in Milton, 119 km from the nearest
  Middlesex Centre point, and the order was pinned in Milton with any town typed. A
  miss is the better answer than a pin in the wrong town: the order is set aside,
  or since 2026-12-01 takes Google's rough pin when Google had one (a new address
  is asked of Google first on both presses, and the index is the backup). The reach is wide because the crew names a rural address by its nearest
  community. A town the map has no point for is still ignored. The postal code is
  not read: the pack holds none;
  (4) **only an estimate is moved onto the named road.** An exact match is the house.
  A number past the last one known carries on along the road (`pastTheEnd`) and is
  refused when no road of that name is there. Without it every number past the end
  shares one pin;
  (5) **a bracket wider than 5 km needs a road of that name under the estimate.** Don't
  make it a plain distance cap: one sparse rural road and two different roads with
  one town tag look the same by distance, and the first is the case interpolation
  exists for.
  **A real tie between towns is never settled for the installer** (owner's rule
  2026-11-27, reversing the 2026-11-18 rule that took the nearest town when it was
  twice as close). Every tie parks the order with `geoAmbig`. With a gate centre,
  `pickBest` gives each candidate `km` and marks the nearest `near: true`. The
  centre is the phone's GPS unless the phone is more than `GEO_RADIUS_KM` from the
  list. On the district index (`opts.nearest`) it also lists them nearest-first;
  Google/ORS keep relevance order. Four things to keep:
  (1) **nothing auto-picks.** The owner was told the cost: the rule had cut asking
  from 45% of offline lookups to 1.2% (crew 5 km out, published district). That is
  why (2) exists. `tests/route-nearest-town.test.mjs` fails if a margin comes back;
  (2) **"Use nearest town for all"** (the banner at the top of `#wlList`,
  `pickNearestAll`) pins every waiting order to its `near` town. It goes through the
  same `townPatch` as a single pick and does not upload. An order with no `near`
  (looked up before the mark existed, or with no centre) is left and counted;
  (3) **🗺 Map** on every chip row (card, Edit form, address screen) opens
  `js/town-picker.js`: a Leaflet sheet with a lettered pin per town, the `near` one
  highlighted, and a "You" dot from `livePin()` or one quick coarse fix. The
  highlight comes from `near`, not the live fix, so the chips, the map and the
  banner always agree. Only a list saved without `near` falls back to the live fix;
  (4) **`town-picker.js` is a dynamic `import()` and is NOT in `sw.js` SHELL**, for
  the same reason as the activity log. It builds its own DOM, so there is no markup
  contract. A phone that can't load it keeps the chips. The address screen shows the
  Map chip only when `opts.showTownMap` is a function (the skew rule).
  `tests/town-picker.test.mjs`.
  **Two different addresses on one exact pin are looked up again every Optimize**
  (`sharedPinIds` → `repinShared`). That is what repaired the lists pinned before the
  fix. It asks the district index only, and anything but a clean single answer leaves
  the order alone: it was routable a moment ago. `tests/roadgraph.test.mjs`,
  `tests/route-nearest-town.test.mjs`.
  **After every Optimize the found town is written onto the address, and that pass
  never moves a pin** (`confirmFoundAddresses` in `js/worklist.js`, field report
  2026-11-19). The offline map names the municipality ("Southwest Middlesex") and
  Google names the community ("Glencoe"). A pick-a-town chip wrote the first, the
  Log screen's Refresh answered with the second, and the Keep planned / Use GPS box
  fired on every such order with the number and street right. Five things to keep:
  (1) **the town is Google's, by reverse lookup of the order's own pin** — the keyless
  `Maps.newGeocoder()` in `Code.gs geocode`, the same call Refresh makes, reached
  through `geocode.js resolveAddress` so a pin is asked about once and is cached
  after. It is not the capped API key, and it is the owner's choice (2026-11-19) that
  a tap makes this one lookup per newly found order. With no answer the pass falls
  back to `geoLabel`, the label the geocoder gave when it found the pin;
  (2) **it writes `address` and nothing else.** Never route it through `wlSave` or
  `saveWorklistAddress`: their "address changed" rule blanks the pin it just read;
  (3) **the typed house number is kept and the street must match**
  (`worklist-address-fill.js foundAddress`). A pin on an estimate reverse-geocodes to
  the neighbour's number, and "King St W" against "King St" is not a match;
  (4) **it is started, not awaited**, and stops asking after two unanswered lookups
  with signal showing. A slow lookup must not hold the Optimize button;
  (5) **it does not upload.** The owner ruled on 2026-11-20 that an Optimize never
  pushes the list, so do not add `syncWorklist()` here. The new text goes up with
  the route, on the next log or ⇪ Upload. Until then the Drive screen's `autoSync`
  can put the sheet's older text back, and the next Optimize rewrites it.
  The Log screen chooser now asks only when number or street differ
  (`addressesAgree`, which is `siteKey` on both sides). Don't go back to comparing
  whole strings.
  **📍 Clear map pins drops every pin so the next Optimize looks each address up
  again, and it has to put the address back too** (`clearPins` in `js/worklist.js`,
  `clearedPin` in `js/worklist-address-fill.js`; owner's request 2026-11-23). An
  in-radius pin is never asked about again, so a pin in the wrong town could only be
  dropped by retyping the address, one order at a time. Five things to keep:
  (1) **clearing the pin alone fixes nothing.** The town-writing pass above has
  already written the wrong pin's town onto the address ("6 York St, Delaware" pinned
  in London reads "6 York St, London"), and the next lookup would read that town and
  find the same place. So the pass keeps the text it replaces in `typedAddress`, the
  first time only, and a clear writes it back;
  (2) **a clear never takes the town off an address.** With no `typedAddress` the
  address is left as it is, and a typed copy that is only the number and street is
  not put back. The first version dropped the town so the next lookup would take the
  street nearest the phone, and it was undone the same evening: the owner cleared 85
  pins from London, "95 Wellington St, Delaware" became "95 Wellington St" and was
  pinned in London, and "33 Caverhill Cres, Middlesex Centre" in Milton, 145 km away.
  Nearly every town on a list is right. The owner plans from London, so "nearest the
  phone" must not choose a town for an order that already names one. An order pinned
  in the wrong town with the wrong town written on it has to be retyped;
  (3) **`typedAddress` is phone-only** (`wireShape` is an allow-list), and
  `applyDownloadedList` carries it across its wipe for each order whose id and
  address come back unchanged. Drop that and the Drive screen's refresh throws every
  typed copy away within minutes. A new address from the installer (`wlSave`,
  `saveWorklistAddress`, a town chip) resets it;
  (4) **a logged order and an `exactPin` are never cleared.** A typed pin's address
  text is no longer where the order is, so it could not be found again;
  (5) **the town-writing pass re-checks the pin before it writes.** It runs behind
  Optimize, unawaited, and without the check a clear pressed while it is still
  asking gets the old pin's town written onto an order that no longer has a pin.
  It does not upload, like every other edit on that screen. The button ships hidden
  in `index.html` and `paintClearPins` shows it, so a phone on the new page and an
  older `worklist.js` never shows a button that does nothing.
  `tests/worklist-address-fill.test.mjs`.
  **Coordinates typed as the address are a pin, and `exactPin` marks it.** An order
  with no address (roadside equipment) takes `42.933446,-81.486452` in the Street box
  and `-Railway Lights` in the Number box (a unit with no house number).
  `route.js coordsFromText` is the one parser: `geocodeOne` returns the typed pin
  before any provider, and `wlSave`/`saveWorklistAddress` pin it at Save. The pass
  above then writes the nearest address over the coordinates, so from then on the
  address text is NOT where the order is. That is what `exactPin` (the last
  `Worklist` column, `'TRUE'`) is for: `geocodeAll` never re-geocodes such an order
  (neither the out-of-radius check nor `repinShared`), and `destOf` always navigates
  to its pin, whatever the Navigate switch says. A phone on older code uploads the
  column blank; the order then follows the switch like any other, and the flag comes
  back by itself only while the address is still the coordinates (`isExactPin`).
  `coordsFromText`, `foundAddress`, `nearestAddress` and `addressesAgree` are all
  reached through `import * as` + `typeof`. `tests/route-coords.test.mjs`,
  `tests/worklist-address-fill.test.mjs`.
  **`normalizeStreet` must behave identically on both sides** — the builder normalizes
  OSM's `addr:street`, the phone normalizes what was typed — and its positional rule
  is load-bearing: a suffix expands anywhere *except* the first word, so "Concession
  Rd 4" matches while "St Andrews Rd" (Saint) isn't mangled into "street andrews
  road". Pack format changes mean bumping `PACK_VERSION` in `js/roadgraph.js` (the
  tool imports it) — `tests/roadgraph.test.mjs` builds its fixtures through the real
  writer, so a one-sided change fails there rather than in the field. There is
  deliberately **no v1 reader**: nothing was ever published, so a rebuild beats a
  compatibility branch carried forever.
- **The planner builds districts through a local helper, not in the page.** A web
  page can't run Docker, so `tools/roadpack-server.mjs` does — probed like OSRM and
  Nominatim, and the Districts panel **hides entirely when it isn't running** (it is
  needed to make a district, never to plan a route). Three things there are security
  posture, not style: it binds to **127.0.0.1 only**, every child process is
  `spawn`ed with an **argument array** rather than a shell string, and the district
  id is validated against a strict slug before touching a filename or a git command.
  **Publishing is a separate, confirmed button** because it pushes to `main`, which
  deploys the whole app; it only ever stages `maps/`.
  Two things it got wrong the first time, both invisible until a real Build ran:
  **there is no official osmium container.** `osmcode` publishes none, so the
  `ghcr.io/osmcode/osmium-tool` the server named never existed and every build died
  on `denied` from the registry before osmium ran. It is `iboates/osmium:1.19.0`
  now (community-maintained, pinned, overridable with `--image`), and **that image's
  `ENTRYPOINT` is already `osmium`** — the argv starts at the subcommand, so a
  different image may need the word put back. And **`--data` is only checked when
  a build runs**: a folder that doesn't exist, or holds no `.osm.pbf`, used to look
  like a working panel until the job failed minutes later. `/build` now rejects it
  up front and the panel disables Build with the reason, but the flag is still the
  first thing to check when a district won't build — `curl localhost:8790/status`
  prints the resolved `data` and `pbf`. On this machine the extract lives in
  `D:\osrm`, the same folder mounted into the OSRM and Nominatim containers.
  **Launch this helper as the desktop user, outside the agent sandbox.** A helper
  launched as `CodexSandboxOffline` can serve `/status` and see the extract while
  being denied Docker's config and named pipe. This was reproduced on 2026-09-28:
  Docker worked as Quincy while that helper reported it was stopped. Restart the
  helper with the approved unsandboxed execution path; do not change Docker's
  permissions or restart healthy containers. `/status` must report `docker:true`
  and a populated `pbfBbox` (which exercises an actual osmium container), not merely
  HTTP 200. Keep Docker stderr in the reported reason so access/context failures
  cannot be mistaken for Desktop being closed.
  The panel also **extends** and **removes** districts, and three things there are
  easy to undo by accident: (1) **extend rebuilds the same id over
  `unionBbox(old, drawn)`** — a district is one rectangle, so the id input locks
  while extending, because a changed id builds a second district instead of
  growing the one on screen; (2) **`/remove` is local until Publish**, and a phone
  that already downloaded the district **keeps** it — unpublishing tidies the
  office catalogue, it does not reach into a crew's phone; (3) Publish is gated on
  `status.git` alone and **not** on the district list being non-empty — removing
  the last district leaves a deletion that still has to be published, and gating
  on the list disabled the very button that ships it.
  **Leaflet does not wrap longitude, and that broke builds.** Pan the planner map
  sideways onto the next copy of the world and every `latlng` comes back offset
  by ±360, so a rectangle over Parry Sound posts as −440 rather than −80. osmium
  rejects it (`wrong format for coordinate`) and the failure carried the CLIPPING
  step's label, which read as "outside the province" and only happened after a
  sideways pan. `normalizeBbox` wraps at both ends now — the planner where the
  box is made, the server on the way in — so keep any new source of a drawn box
  going through it. The rectangle is then **trimmed** to the extract's own header
  bbox (`/status` `pbfBbox`, one cached `osmium fileinfo`). Trimming is necessary
  but not sufficient: Geofabrik's bbox is a rectangle around a province that is
  not one, so a corner of it holds no Ontario roads and the build still fails —
  deliberately with a message about the rectangle, not `buildPack`'s "wrong input
  file?", which is the wrong diagnosis there. **The build's scratch files are
  deleted in a `finally`**: a failed build is the one that leaves the most behind,
  and on a real district that is hundreds of megabytes in the OSRM data folder.
  The progress bar is **weighted, not step/total** (`BUILD_PHASES`): the clip
  scans the whole extract and measured ~79% of a small district's build, so equal
  steps parked the bar on 1/9 for most of it — which looks exactly like the hang
  the bar exists to disprove. `pct` is work *behind* you, so it is honestly 0
  during the clip; the moving stripes on the track are what show it is alive.
  A phase renamed on one side only silently stalls the bar —
  `tests/districts.test.mjs` checks every `onPhase` name is in `BUILD_PHASES`.
- **Directions come from the pack, and the pack has no turn restrictions.**
  `js/directions.js` builds turn-by-turn from `pathDetail`'s segment list plus
  pack v3's road names. It can say the geometry turns left; it **cannot** say
  the left turn is legal — same reason the planner still uses a real OSRM. Any
  UI that shows these has to say so. Four traps: road names are stored **raw**,
  not through `normalizeStreet` (a driver reads them, so "Muskoka Road 3" must
  not become "muskoka rd 3" — the address index's normalization is the opposite
  requirement); **a road that bends is still one road**, so same-name legs merge
  through anything short of doubling back, or a curving concession becomes a
  stack of 30 m "bear right" steps; the three tidying passes in
  `buildDirections` each came from real output and each has a test, so don't
  drop one as redundant; and `pathDetail` must not push the arrival segment
  twice when the target sits on the segment the route arrived along, which
  produced a phantom U-turn onto the road just joined.
- **The route map's fit is opt-in, and its popup is not bound to a marker.** Two rules
  from the same redraw path in `js/worklist-route-view.js`:
  (1) only `open()` and the day tabs set `needsFit`. Don't turn this into a flag a reorder
  passes to skip the fit: a reorder reaches `refresh()` a second time through
  `persistOrder` → `planAdvance` → `renderWorklist`, and that render would zoom out;
  (2) pin lists use one shared `L.popup`. Markers are rebuilt on every redraw, and
  `bindPopup` on them put two lists on screen when a close and a reopen overlapped.
  See ARCHITECTURE.md §"Route variants".
  **The All tab is the same screen, read-only** (`ALL_ROUTES`, `renderOverviewMap`):
  every pending pin, labelled with its day and coloured by it, no route line, no
  reorder. It is offered only when there is more than one group, and it follows both
  rules above. Three things to keep: (1) it uses **no new markup and no new CSS** —
  the tab is a `.wl-route-day` button built in JS, the day rows are `.wl-route-card`s
  and the pin colours are inline — so it works against an older `index.html` and
  stylesheet; (2) `sharedPinIds` is reached through `import * as routeLib` with a
  `typeof` check, because a missing named import from an older cached `route.js`
  would take the whole route map down; (3) the yellow note counts orders **sharing a
  pin with a different address** on every tab, not just All. That count is the
  direct signal for the 2026-11-18 report, where nine addresses sat on one point and
  the map looked fine. **The note also names those orders, pin by pin, and its button
  opens them in the address screen** (`routeReview`, `sharedPinList`, `startReview`;
  owner's request, 2026-11-23: the note gave a count and the button led to a list
  that marked none of them). Five rules: (a) the rows are built in JS with inline
  styles inside `#wlRouteNotice`, for the same older-stylesheet reason as rule (1);
  (b) `sharedPinGroups`, `sharedPinReason` and `needsAddressFix` are reached by
  namespace with a `typeof` check, and without them the review is empty and the
  button is the old "back to the worklist"; (c) the queue is the shared pins plus the
  parked and blank orders on screen. **An order that only lacks a pin is not in it**:
  after a Clear map pins that would be the whole list, and looking it up is
  Optimize's job; (d) `addrFill.open(pick)` is the same screen as "Fill in missing
  addresses" with a picked queue, and **a review that changed nothing does not run
  `onDone`**. `afterAddressFill` re-writes the list order and, with a locked stop,
  the schedule; looking and leaving must not; (e) the note for a shared pin does not
  say "retype it". The same text gets the same pin back from the same lookup, and an
  order that has a pin inside the radius is never asked about again by Optimize,
  whichever map the pin came from. What moves such a pin is a
  corrected address, typed coordinates, or **🌐 Look up online** on that screen.
  (**Do not add a "finish the street you are passing" rule to `pickDay` without new
  evidence.** It was asked for and measured on 2026-11-23 over 28 real lists: every
  version left more orders passed-by than the shipped picker, at up to 6% more driving
  between stops. The table is in that day's changelog.)
  **Look up online is the one place a press asks Google about a single address**
  (`route.js` `lookupOnline`, `worklist.js` `pinOnline`; owner's request,
  2026-11-23). Rules: it asks Google only, never the offline index (that is the
  answer being doubted) and never a road matrix, so it costs one Geocoding request and
  none of the phone's road-distance allowance; **it chooses nothing**: up to three
  answers are shown, nearest the order's present pin first, each with its distance
  from that pin and Google's kind of match, and a street-only answer
  (`GEOMETRIC_CENTER`, `APPROXIMATE`) is marked ⚠ "not this number"; nothing is
  written until an answer is tapped; the address text stays the installer's, with
  Google's wording kept as `geoLabel`; the pin is **not** an `exactPin`, so Clear
  map pins drops it and the offline map answers it again as before; the button is
  built in JS with existing classes (no new markup), and `lookupOnline` is reached
  by namespace. It does not go through `geocodeOne`. (When it was added, a tap was
  offline and a hold took the offline answer first. Since 2026-12-01 both presses
  ask Google first about a NEW address, so the button is for pins already there.) (4) Each day row's end time and the flat-out line under the rows
  (`dayEndText`, `flatOutText`, fed by `opts.dayPlan` from `worklist.js`) are **display
  only; never a sizing input**: nothing from them reaches the target, `counts[]`/`capFor`
  or the Optimize solve. The view reaches `dayEndEstimate`/`flatOutPerDay` through
  `import * as sched` with a `typeof` check, and also requires
  `sched.breakMinutesLeft`: the first versions of those two ignored `breakMin`, so a
  phone pairing this view with that cached scheduler would drop the breaks silently.
  It never imports `config.js` (the constants ride in the plan). Without
  `opts.dayPlan` or those functions the rows keep the first-to-last ETA window and the
  line is hidden. **The flat-out line needs a list optimized at least once**: a pending
  order with a saved variant order (`VARIANT_FIELDS.road/straight.order`, finite).
  ETAs are no sign of it, because opening the worklist times every pending order
  whether or not it was ever optimized; the day rows' end times stay regardless, since
  they describe the days as ordered now. **ETAs are 'HH:MM' clocks that wrap at
  midnight**, and an evening re-plan of Day 1 runs 19:30 … 00:42: `dayEndEstimate`
  un-wraps a day whose ETAs spread more than 12 hours, and `flatOutPerDay` takes the
  MEDIAN day's work per stop, so one odd day cannot move it (pooled, that evening day
  read as 24 hours long and the line said 10 a day instead of 17). `dayEndText`
  returns `{ times, includes }` or null, and the card lays them out as three short
  lines with inline styles and the existing `wl-route-meta` class; null falls back to
  the arrival window and "tap to open". Breaks are a daily total;
  only Day 1 of a plan for today gets `breakMinutesLeft`, from the logged breaks and
  stops `refreshTodayFirstLog` keeps off its one `dayCache` read, and Day 1's pending
  count, which the view passes as `dayPlan`'s argument. **The total is the installer's
  measured pause time** (`breakAllowance()`: `InstallerMetrics.pauseMinPerDay`, stored
  as `wlPauseMinPerDay`, used only between 15 and 240, else `ROUTE_BREAK_MIN`'s 60), and
  `dayPlan().breakMeasured` makes the card say "breaks and pauses" instead of "breaks".
  It is display only like the rest of `dayPlan`: it must never reach `planShape`,
  `scheduleRouteConstraints`, `route.js` or `route-today.js`
  (`tests/route-day-end.test.mjs` and `tests/worklist-usual-start.test.mjs` pin that).
  The spine measures the delay per stop **net of that same pause**, so the card does
  not count the pause twice.
- **A "start from here" GPS fix must never go in `homeLegGeometry*`.** That field syncs to
  the `Worklist` tab, and the `worklist` read is deliberately not admin-gated, so drawing
  the fix into it would publish where the installer stood. The map's start comes from the
  phone-only `wlRouteStartFix` key instead (`liveStartFix`). Pinned by
  `tests/worklist-start-location.test.mjs`. **The ETAs must read the same spot** —
  `estimateTravel`'s `runStartPin` rung. When only the map read it, every passive re-time
  (back from the map, the Drive refresh) priced the day from the far-off muster point,
  and the least-late slot search pushed every timed appointment to the top
  (`tests/worklist-run-start-origin.test.mjs`).
- **Road lines survive a reorder because the phone re-measures them, not
  because the saved ones are trusted.** Saved `legGeometry*` is keyed to the
  sequence it was fetched for, and both maps refuse to draw it once the live
  order diverges (`variantMatchesLive`). That gate is right — drawing it anyway
  traces the *previous* route's roads — but it is all-or-nothing, and on the
  phone it fired constantly: `applyTodayAnchor` re-leads the pending list after
  **every logged stop** (`planAdvance`), not just on a drag, so a crew holding a
  perfectly good district watched their route collapse to straight lines by
  mid-morning while the correct polylines sat unused in IndexedDB. The fix is
  `offlineRoutePaths(legs)` in `js/route.js`: the route view calls it with the
  legs it is **about to draw** and gets paths measured for that exact sequence,
  so staleness is structurally impossible. Three things to keep:
  (1) **the precedence is measured → saved → straight**, and the saved tier still
  needs its `variantMatchesLive` gate (it is the planner's OSRM path on a phone
  with no pack of its own, and it can still be stale);
  (2) **`legKey()` is exported for both sides** — the caller building the leg
  list and `buildRouteMapModel` consuming it must agree, and a silent key
  mismatch degrades to straight lines rather than erroring;
  (3) **the drive-out's saved polyline is read even when the gate is shut**,
  because its first point is the only record of where the crew start *is* — the
  crew start is not an order and has no row of its own. Only its shape is
  re-measured; a first stop that carries no saved drive-out draws no start pin,
  which is deliberate (no pin beats a wrong one).
- **A pack format change means every district is rebuilt and republished.**
  `PACK_VERSION` is 3 and there is deliberately **no reader for older packs** —
  a v2 pack now throws on decode, which `roadpack.js` treats as unusable. Bump
  it only together with rebuilding and publishing every district in `maps/`, or
  crews lose offline routing until they re-download. The Settings picker's ↻
  marker is what tells them to.
- **A truncated road export used to build a smaller district silently.**
  `eachFeature` counts unparseable lines and `buildPack` threw that count away,
  so a geojsonseq cut short — suspected cause, a Docker bind mount on Windows
  not flushed to the host when the container exits — produced a pack missing
  roads with nothing said. It is fatal now. If a district's node count looks far
  too low for its area, that is the failure to suspect; rebuild and compare.
- **A phone can hold several districts and picks one per run.** `loadGraph(coords)`
  scores installed packs on bbox hits (`pickPack`, pure, in `js/districts.js`) and
  decodes only the winner. Three traps: it scores **descriptors, never decoded
  graphs** (decoding each candidate is the cost the one-graph rule exists to
  avoid); a run with no usable coords must still fall back to a real pack, or a
  phone with a perfectly good district declines to the next matrix provider; and
  a **known-bad pack is filtered out before the scoring**, or one corrupt district
  wins the run and hides the good one beside it. `js/districts.js` is in `SHELL`
  and its absence there means phones keep the old single-pack behaviour silently.
- **Road work on the pack must yield, and a "loading" label is not the thing that
  is slow.** The 2026-12-14 freeze was reported as "unresponsive while it says
  Loading recent days…". That label wraps a network call and blocks nothing. What
  ran beside it was the worklist's route timer (`applyTodayAnchor` →
  `estimateTravel` → `roadTravelFromCoords`): a 74 MB read, a decode and an N×N
  matrix, all synchronous, at boot, after every logged stop, on Download and on
  the Drive screen's 3-minute refresh. Four traps, all still live:
  (1) **Use `decodePackAsync` / `matrixAsync` on any path nobody tapped for.**
  The sync `decodePack` / `matrix` are for tests, tools and the audit page.
  `matrixRow`, `path` and `pathDetail` are still sync: one search each, fine for
  one, a freeze in a loop. `makePause` waits on a **background-priority task**,
  never `scheduler.yield()`: that one resumes ahead of ordinary tasks, so taps
  got in while every timer, IndexedDB callback and fetch response waited out the
  whole decode. A tap that "works" but whose save never lands is still a freeze.
  (2) **A district is not small.** It was 41k nodes when
  this code was written and is 856,735 now. Any "it's a few milliseconds" comment
  about the pack is from before; measure on `maps/owen-sound-meg.pack`, at 4× CPU
  throttle, before trusting one. (3) **One pin on a road end nothing can drive
  into used to make every search scan the whole district** (4.3 s vs 14 ms for 24
  stops). `g.reach` fixes that inside `dijkstra`; don't add a second early-exit
  rule beside it, and don't drop the "every seeded source is marked" condition,
  which is what makes skipping an unmarked target exact rather than a guess.
  (4) **Skew:** `route.js` and `roadpack.js` reach `matrixAsync`,
  `decodePackAsync` and `makePause` through `import * as` + `typeof`, falling back
  to the sync forms beside an older cached `roadgraph.js`. A named import of a new
  `roadgraph.js` export is a link error that takes the capture page down.
  Reproduce with real long tasks, not a hunch: headless Edge, 4× CPU throttle, the
  real pack in `roadPacks`, a seeded worklist with one pin on an unreachable road
  end (VERIFY.md §3 for the launch and the spine stub). Measure three things, not
  one: the longest gap between 50 ms timer ticks, the longest gap between frames,
  and the delay on taps sent through CDP. A `longtask` observer alone missed
  stalls, and timers alone would have missed that taps still worked. Launch Edge
  with `--disable-background-timer-throttling`, or a headless page reports fake
  1-second stalls. Left out on purpose: a Web Worker (a second decoded copy is
  ~190 MB, and the file would sit outside `SHELL`). It is the next step only if a
  far-spread list (60+ km) still stutters; a healthy row there is ~50 ms on a PC.

- **Spine reads are cached at two levels (`Code.gs` `rows()`).** Per-request memo (`ROWS_MEMO`) for every tab, plus a cross-request `CacheService` copy for the small slow-changing tabs (`Employees`/`Teams`/`Captains`/`Subs`/`Metrics` — `CACHED_TABS`). **Any code that writes a tab must call `bustRows(tab)`** (the shared helpers `upsertByHeader`/`upsertDayRow`/`deleteDayRows`/`setDayFields`/`ensureName`/`deleteName` already do) or a read later in the same request — or a roster read for up to 6h — sees stale data. Don't add big/hot tabs (`Stops`, `Downtime`, …) to `CACHED_TABS`: they exceed the 100KB/key limit and are written on every log.

- **Timestamps can have a single-digit hour.** Some `Stops` rows in the Sheet store `"2026-06-27 9:13:44"`, not `"09:13:44"` — the frontend `stamp()` emitted an unpadded hour in some engines (padded from 2026-06-28 onward, but existing rows stay unpadded forever). This silently broke morning data twice: (1) time parsers that required two digits (`secOfDay`, `parseLocal` in `Code.gs`; `clockOf`, `parseLocalMs` in `js/time.js`) returned null and dropped every pre-10:00 stop from the gap/travel math; (2) `localeCompare` on the raw timestamp sorted `"…8:52"` *after* `"…11:11"` because `'8' > '1'`, so morning work-order cards rendered near the end of the list. All hour parsers now use `\d{1,2}` and card sorts use `parseLocalMs()`. **Never lexicographically compare a timestamp, never `slice` fixed offsets out of the time part, and assume the hour may be one digit.**

- **Client-side storage is IndexedDB (`js/idb.js` + `js/daycache.js`).** **Storage policy: durable offline state lives in IndexedDB, not `localStorage`.** One DB `meterlog`, **six** stores: `queue` (un-synced writes — the system of record), `dayCache` (the storage-first local copy of the day's orders, key `"name|YYYY-MM-DD"`), `worklist` (the installer's locally-built planned orders), `addrCache` (coord→address cache, key rounded `"lat,lng"`, for offline geocoding), `driveTracks` (Drive-mode leg segments, keyPath `id` — checkpointed each fix (`active`/`queued` flags) and held on the phone; uploaded at end of day (`finishAndUpload`), with a previous un-closed day's leg shipped on next open by `recoverStale`; see ARCHITECTURE.md §"Drive mode"), `roadPacks` (downloaded offline road maps, keyPath `id`, one row per district holding the pack `ArrayBuffer` — megabytes, which is exactly why they are here and not in the `sw.js` shell; see ARCHITECTURE.md §"Offline road maps"). **Adding a store means bumping `DB_VERSION`** in `js/idb.js` (now 5) and adding it in `onupgradeneeded` guarded by `contains`. `localStorage` holds only trivial synchronous config (name, H#) read by `cfg()`/`store`. **Cached records are schema-agnostic:** `applyOptimisticCache`/`reconcileCache` store the whole `addStop`/`addDowntime` payload via spread (`dataOf` strips only `token`/`action`/`_seq`), so **adding a new datapoint to a stop caches automatically** — no per-field code to update. Logging is **storage-first**: `enqueue()` writes the IndexedDB `queue` *and* `applyOptimisticCache()` updates `dayCache` immediately (seeding an empty day copy if none exists), so a stop survives offline before it reaches the Sheet. A server pull (`loadDay`) **merges** instead of clobbering — server wins by `id`, still-pending local rows (`_tempId`) are overlaid. **Retention:** `pruneDayCache(keepDays=8)` runs on load, dropping `dayCache` entries older than ~a week. **Recent days:** `cacheRecentDays(7)` pulls the installer's own last week via the `range` GET into `dayCache`; the "Recent days" sheet reads it (offline-viewable). The **end-of-day travel review is offline-capable**: `computeGapsLocal` (`js/compute/gaps.js`) derives the WO→WO gaps from cached stop timestamps, with in-progress deductions + bookends stashed in `dayCache.eodTravel` (cleared once `saveTravel` syncs); an offline Finish queues `saveTravel`+`saveDay`+`endOfDay` and renders the PDF on the device from the cached day (no connection needed — see §"Daily-log PDF"). The `worklist` is fully editable offline; an order is marked done when its WO# is actually logged (`markWorklistDone`); it syncs across devices **only** via the screen's explicit ⇪ Upload / ⇩ Download buttons (whole-list replaces against the `Worklist` tab, direct `apiPost`/`apiGet` — never the offline queue; offline they just toast). A one-time `migrateLegacyQueue()` drains any old `localStorage['queue']` into the store on first load.
- **Removing a stop is a move, not a delete — and its failure modes are deliberate.** `archiveStop`/`restoreStop` append the copy **before** deleting the source (crash duplicates, never loses). `updateStop` and `archiveStop` return **terminal `{ok:true, archived|missing}`** for an id that's gone — do not "fix" that back to `{ok:false}`: it's what keeps a phone's FIFO queue from wedging forever on a stop the office removed. The closed-day rebuild (`regenerateDayRows`) intentionally **skips** `Days`/`BoatDays`/boat-dispatch and preserves the Tracker row's `weather`/`notes`/`workType` — calling `endOfDay` instead would clobber those and overwrite the historical BoatDays crew snapshot. Phone removals tombstone the id in `dayCache.removedIds` (cleared on server ack) so a racing pull can't resurrect the stop. Leftover gap-tagged travel deductions that straddled a removed stop stop matching any gap — re-open the travel review on a reviewed day; a boat partner's closed day is *not* regenerated (re-close it from edit.html if it matters).
- **Offline geocoding (`js/geocode.js`).** Reverse-geocoding can't be fully offline (would need bundled map data), so it's **cache + backfill**: `resolveAddress(lat,lng)` returns a cached coord→address instantly (works offline), else hits the spine `geocode` when online and caches the result — so a repeat island resolves offline after its first online visit. A stop captured offline keeps its GPS with a blank address; `backfillAddresses()` (run on reconnect) resolves those and posts an address-only `updateStop`. Hand-typed addresses are also cached on log.
- **Offline queue mechanics (`js/queue.js`).** Writes are appended to the IndexedDB `queue` store (`enqueue` → `flush`) and retried when `navigator.onLine`. The store's auto-increment `_seq` key gives FIFO order (head = `q[0]`); `_seq` is internal and stripped before the POST. The queue is page-agnostic — a page registers UI side-effects (the duplicate/conflict notice) via `setQueueHooks`. The service worker (`sw.js`) deliberately lets the POST to the Apps Script URL hit the network and fail when offline so the queue owns retry — do not add the endpoint to the SW cache. `flush()` is **re-entrancy-guarded** (`flushing`) and only deletes an item on a genuine success (`resp.ok` **and** a recognized `{ok|duplicate|flagged}` body); an HTTP error, quota/timeout page, or transient `{ok:false}` is **kept and retried**. **A permanently-rejected write no longer wedges the FIFO.** flush() used to stop at the first non-delivered item, so one write the spine *always* rejects (a non-transient `{ok:false}` — an unknown/legacy action, a validation like OTHER-downtime-needs-a-note, a malformed body) stalled every write queued behind it forever. `classifyFlush` (pure, in `js/queue-policy.js`, unit-tested) now sorts *transient* from *definitive*: a definitive reject is retried `MAX_FLUSH_TRIES` (6) times then **parked** (`_parked` flag) so the rest of the queue keeps draining. Parked items are never dropped — they stay in the durable queue, are surfaced (the pill's “N stuck”, plus a notice), and are un-parked + retried from the **Stuck uploads** sheet (`retryParked`) — tapping the status pill opens the activity log, whose Stuck banner leads there (or, when the log isn't loaded, the pill opens Stuck uploads directly). Lock contention (`busy, retry`) and HTTP/transport failures are transient and never counted toward parking. The pill now also tells a genuinely-offline phone from a spine that isn't answering — `navigator.onLine` for the *label only* (it's reliable when true, so a stuck-false reading only keeps the old “offline” wording, never a wrong “online”); the queue behaviour still runs off the real last-flush outcome, not `navigator.onLine`. Queued append writes (`addStop`/`addDowntime`) carry a **client-generated `id`**; the spine's `idExists()` skips a row whose id was already written, so a timed-out-but-succeeded retry no longer duplicates. (Other writes are upserts/replace and already idempotent.) Mutating `doPost` actions run under a `LockService` script lock so concurrent writes stay atomic; `previewDailyLog` (the one POST that writes nothing) deliberately skips the lock so EOD-prefetch traffic never queues behind the crew's real writes. Adding an IndexedDB store means bumping `DB_VERSION` in `js/idb.js` and adding it in `onupgradeneeded` (guarded by `contains`) — separate from the `sw.js` `CACHE` version.
- **The status pill's activity log is diagnostic, and it is built so it can never cost the capture page anything.** Tapping the pill opens the Sync activity sheet (`js/activity-log.js`): the offline queue's items in send order, the running pill jobs, and ~2 days of history (48 h / 500 rows), each row expanding to every field sent (never the token). Three choices are load-bearing, and each looks like something to "tidy up":
  (1) **It is loaded with a dynamic `import()` inside a `.catch`, and it is deliberately NOT in `sw.js` SHELL.** Any byte change to `sw.js` — adding one SHELL entry included — installs a new worker whose `addAll(SHELL)` re-downloads the whole shell on every phone at its next open, which is exactly the fleet-wide effect the owner rejected with the `CACHE` bump (standing rule above). The fetch handler runtime-caches the file on its first successful load and stale-while-revalidate keeps it current; ⟳ Force update does not re-fetch it. A phone that can't load it loses the log and nothing else — a *static* import that failed to resolve would take down the whole capture module, Log stop and ⟳ Force update included. If `sw.js` is ever edited for another reason, adding the file to SHELL then is free.
  (2) **Its hooks never add a named import to the critical path.** Per-file skew means a new `capture.js` can run against an old `queue.js`/`dom.js`/`api.js`, and a missing named export is a link error that kills the page. So the queue feed rides the long-standing `setQueueHooks` (`onLog`, handed in by `capture.js`), and the two newer hooks — `dom.js onActivityEvent`/`activeActivities` and `api.js setApiHook` — are reached through `import * as dom/api` with a `typeof` check, so a stale file costs one feed. `queue.js` never imports the log; every event goes through one fenced `log(ev)` that can't throw into the drain. `tests/activity-log.test.mjs` pins all of this.
  (3) **It has its own IndexedDB database (`meterlog-activity`), not a store in `meterlog`.** A new store means a `DB_VERSION` bump, and `idb.js` has no `onblocked`: a v5 connection held by a second tab or `planner.html` would hang every `idb.*` call — the write inside `enqueue` included — until it closed. The system-of-record database stays at 5.
  Row model: **one row per queued write, updated in place** (`'q:'+_seq`: queued → waiting / rejected / stuck → sent), so an hour offline changes one row's status and adds nothing; one row per pill job, written when it ends, with a POST made inside exactly one open job folded into it (the worklist sync after every logged stop is one row, not two); repeats within 2 min collapse to ×N. A queue row whose item left the queue with no recorded result reads "Left the queue" rather than guessing Sent.
- **`sw.js` caches the app shell** stale-while-revalidate. The `SHELL` list includes the `css/` + `js/` modules — **when you add a new module/stylesheet, add it to `SHELL` and bump `CACHE`** so phones fetch it. **`maps/*.pack` are the one deliberate exception**: offline road maps are megabytes, `refreshShell()` re-fetches everything in `SHELL` on every ⟳ Force update, and putting them there would turn a routine app update into a many-megabyte download on boat signal. They live in the IndexedDB `roadPacks` store instead (which is also why they survive an app refresh). The `js/roadgraph.js`/`js/roadpack.js` modules *are* in `SHELL`. (`map.html` + `js/pages/map.js` + the vendored Leaflet/Chart files are cached too, so the viewer shell opens offline; only the OSM tiles need a connection.) Normal edits to existing files need no bump. **This also bites during local verification:** a browser profile that loaded any page earlier keeps serving the *old* module and CSS from the SW cache, so a fix you just made can look like it did nothing. Unregister the service worker and clear `caches` before re-measuring — see VERIFY.md.
- **An element in a page's markup is a CROSS-FILE CONTRACT with the module that binds
  it — and `sw.js` can deliver the two halves one deploy apart.** The fetch handler is
  **stale-while-revalidate per FILE**: each shell file refreshes on its own schedule, so
  a phone legitimately runs a new `js/*.js` against the **previous** `index.html` for an
  open or two — indefinitely on a truck, where the background re-fetch just fails and
  keeps the old bytes. `$()` returns **null** for a missing id rather than throwing, so
  an unguarded `$('newThing').onclick = …` throws a TypeError, and **a module stops
  evaluating at its first uncaught exception**. And because the `CACHE` version is never
  bumped here (see the standing rule above — updates are manual, on the installer's tap),
  **there is no atomic-shell escape from this**: skew is not a brief window after a deploy,
  it is an ordinary long-lived state, and defensive binding is the whole defence rather
  than a stopgap. It cost a production day on **2026-08-14**:
  `js/worklist-tuning.js` bound the brand-new `#tuneNavByAddress` unconditionally, the
  commit reasoned "no new module or stylesheet, so no bump", and every phone that had
  taken the new JS but not the new HTML threw inside `initWorklist()` — which
  `js/pages/capture.js` calls at **module top level**, so ~40 handlers *below* that line
  were never bound. A headless repro measured **16 of 20 dead**, including `logStop`.
  The crew reported the one they happened to press: *"the End of day button does not
  work."* Worse, **`#refreshApp` — Settings ▸ ⟳ Force update, the only way code reaches
  these phones at all — is bound below that same line**, so an affected phone could not
  force its own repair: the documented recovery path was among the casualties. Three rules
  follow, and the first two are independent belts:
  (1) **bind a freshly-added id defensively** — `const el = $('x'); if(el) …`. Not for one
  release; for as long as any phone might still be on older markup, which with manual
  updates is indefinitely;
  (2) **`initWorklist()` in `capture.js` stays wrapped in try/catch.** The worklist screen
  is a *sibling* of the capture form, not a dependency of it: Log stop, the downtime form,
  Today, the PDF and the whole end-of-day close-out are wired below that call, and they are
  the safety-critical path. A broken worklist screen must cost the worklist screen only —
  degrade, never destroy, the same rule the duplicate-J warning follows. Contained is not
  hidden: it `console.error`s the real stack **and** shows the installer a notice;
  (3) **don't reason about the blast radius from the symptom.** One dead button and forty
  dead buttons look identical to a crew that only pressed one. `tests/shell-skew-survivable.test.mjs`
  pins all of this.
- **The crew's escape hatch for that is Settings ▸ ⟳ Force update from GitHub** (`#refreshApp` in `index.html`, `refreshAppShell()` in `js/pages/capture.js`). The page owns no copy of `SHELL` — it posts `{type:'REFRESH_SHELL'}` (and `{type:'VERSION'}` for the version line) to the worker over a `MessageChannel`, and `sw.js`'s `refreshShell()` re-fetches its own `SHELL` list, 6 at a time, then replies with progress + `{refreshed, failed}`. Three things there are load-bearing and easy to "simplify" wrongly: (1) each fetch is `new Request(url, {cache:'reload'})` — a plain `fetch`/`cache.addAll` goes through the **browser's HTTP cache**, and GitHub Pages serves a `max-age`, so the refresh would re-store the same stale bytes and appear to do nothing; (2) `cache.put` only on `res.ok` and **nothing is deleted first**, so a file that fails on a weak boat signal keeps its existing cached copy and the phone is never left without an offline shell; (3) it touches **Cache Storage only** — never `localStorage.clear()`, `indexedDB.deleteDatabase()`, or `registration.unregister()`, because that would make every installer re-enter their name/H number/sub/home and could drop un-synced queue writes. `tests/cache-refresh.test.mjs` asserts all three.
- **The GPS recorder runs app-wide while the PWA is open, but only while it's in front.** A web app gets **no GPS in the background** — there is no API for it — so the recorder (`js/drive-recorder.js`, an app-level singleton `capture.js` inits once) records on **any** screen but pauses whenever the PWA is backgrounded. During a Google-Maps hand-off the phone backgrounds the PWA and the leg pauses; `visibilitychange` brackets that as an **anchored gap** (pause point + resume point, in the leg's `gaps` array) rather than pretending to have the path. Don't "fix" this by trying to keep GPS alive in the background, and don't draw a gap as a straight driven line — the map viewer renders it dashed on purpose. **Recording is opt-in per day per phone** (stored `driveRecord = {on, date}`, a stale/absent date reads as **off** — inverted from the old opt-out): only the phone where the driver taps **Start drive tracking** records, which is the guard against two phones (capture + navigation) double-recording the same drive — don't make arming automatic or sticky across days. **Uploads are deferred to end of day:** `finishDay` calls `finishAndUpload()` (from `js/drive-recorder.js`) on **both** the online and offline paths before anything else — legs are held on the phone (`queued:false`) and enqueued only there, except a previous un-closed day's leg which `recoverStale()` ships on next open. Don't re-add mid-day `saveDriveTrack` enqueues. **One continuous leg per day, not one per drive.** iOS *kills* a backgrounded PWA during a Google-Maps hand-off (not just backgrounds it), and a cold reopen used to `startSegment()` a brand-new leg each time — a 17-stop day became ~23 fragment legs, all dumped into the queue at once at Finish. `checkpoint()` now also persists the live segment's **`raw`** state (points **with** their `gap` flags, `gaps`, `pendingPause` — which the encoded polyline drops), and `initDriveRecorder()` **rejoins** today's still-open leg (`resumeSegment`) instead of forking a fresh one; `recoverStale()` leaves today's legs for init to decide (it only ships/pruned *previous*-day legs). `raw` is phone-only — it's stripped (`const {active,queued,raw,...leg}`) from every upload path and never reaches the Sheet. `MAX_POINTS` still rolls a very long leg into a fresh one, so a heavy day is a handful of legs by point-count, not one per stop. **A GPS glitch above `MAX_SPEED_MS` (45 m/s ≈ 162 km/h) — a bad device `coords.speed` or a teleported fix — is dropped at ingestion (`addFix`/`markResume` in `js/drive-track.js`)** so it can't inflate `maxSpeed` (the field once saw 1207 km/h) or add phantom distance; `segmentSummary` also caps `maxSpeed` as a belt-and-suspenders guard for legacy/decoded legs.
- **Dates are Toronto-local.** `dateOf()` in `Code.gs` normalizes Date objects, UTC `…Z` strings, and plain local strings to the Toronto calendar date. This is load-bearing — the "end of day all zeros" bug was a date-comparison mismatch. Don't replace it with `String(ts).slice(0,10)`.
- **Identity is split.** Crew are keyed on the employee "H number" in `Employees`; the boat-team auto-fill (`endOfDay` → `teamHeader`) joins on H number and is collision-safe. But `Stops`/`Tracker` rows are still filtered by **display name** (`sameName`), so same-name installers can still collide there (`Worklist` is the exception — its sync is keyed on H number). Keep this distinction in mind before "fixing" attribution. **The same split is what makes a duplicated employee easy to merge.** A person entered under two numbers with one name already has one work history; only the number-keyed tabs need folding. `mergeEmployees(keepH, dropH)` (editor-run, never a doPost action) does that, and refuses two different names. It removes the old number's pending Worklist rows through `removeWorklistOrders` so they are tombstoned, and it leaves `WorklistRemoved` under the old number. Josue Vasquez's `E57714` was merged into `H628215` on 2026-12-07. `hOfName` returns the **first** Employees row with a name, so run a merge before anything that resolves names to numbers in bulk, such as the auto-close backfill.
- **Forgotten days close themselves at midnight — and the close is NOT `endOfDay`.** `autoCloseOpenDays()` (nightly via `autoCloseOpenDaysJob`, installed by `createAutoCloseTrigger()`; also the editor-run backfill) closes every past (date, installer) with a printable stop and no Tracker row, writing **only** Tracker + Timing (`autoCloseDay`) with `AUTO_CLOSE_NOTE` in the notes. Five things are load-bearing:
  (1) **don't swap `autoCloseDay` for `endOfDay`.** `endOfDay` snapshots the boat's *current* crew into `BoatDays` and recomputes boat dispatch, which on a backfilled old boat day overwrites the historical record (the same reason `regenerateDayRows` skips them). `tests/auto-close-days.test.mjs` pins this;
  (2) **the lock is taken per day**, and each day is re-checked under it (`bustRows('Tracker')` + `dayClosed`), so a backfill never holds a phone's write and never overwrites a close the phone made meanwhile;
  (3) **it is time-budgeted** (`AUTO_CLOSE_BUDGET_MS`, 4 minutes against Apps Script's 6) and resumable by construction: a re-run finds only what is still open;
  (4) **metrics are refreshed once per installer**, after the loop, not per day;
  (5) **a closed day in the last `AUTO_CLOSE_RECHECK_DAYS` (7) whose stop counts no longer match its Tracker row is rebuilt** via `regenerateDayRows`, which keeps its note. That catches stops a phone synced after the close, whoever closed the day.
  A phone's own `endOfDay` arriving later still wins, because it upserts the same row.
- **`status: "DONE"`** is a coordinates-only "already installed here" marker (the one-tap button). It is intentionally excluded from install/UTI tallies, the daily PDF, and the viewer counts — it only feeds the `nearby` proximity check. It is just `addStop` with `status:"DONE"`; do not add an endpoint for it.
- **`Teams.memberLetters`** is a JSON map `{hNumber: "A"}` stored as a string in one cell. People sharing a letter on a boat are partners; `boatTeam` renders as boat number + letter (e.g. `11A`). `parseMemberLetters` tolerates a legacy JSON-array form.
- **Captains/Subs are not employees** — free-text names, no H number, stored in their own list tabs and auto-remembered via `ensureName` whenever a team is saved. An installer with no team can pick their **own** sub in the capture page's Settings — stored as `Employees.subName` (rides `saveEmployee` only when the payload carries the key, so admin saves never blank it); a team's `subName` always wins over it (reports grouping + the daily-log "Sub:" fallback both follow that order).
- **Route timing has two sheet-backed references, and times are road-only.** The desktop planner (and the phone) plan each day **from the crew's team start** (`Teams.startAddress`, the 08:00–08:30 morning muster point) and bend its end toward the installer's **home** (`Employees.homeAddress`, the end-of-day bias) by commute pull. The team start is in the distance/duration matrix so the drive OUT to each day's first stop is timed (both the planner and the phone time each day's first stop at the installer's usual ARRIVAL, `usualStart()`, so the 08:00–08:30 muster departure, `ROUTE_DEPART_TIME`, no longer schedules anything; only the phone adds the drive out, and only on a Day 1 running from where the crew stands — see the usual-start bullet), priced (`homeLegMetersFor`), drawn (the faint dashed drive-out line + start pin) — **and it is where every day's stops are chosen from** (see the Day-1-first bullet below). A phone GPS "start from here" (`startFromCurrent`) replaces it as Day 1's start only; days 2+ still leave the meet (`measure.meetIndex`). Both are appended columns (`ensureTeamsColumns`/`ensureEmployeesColumns` create them on save; geocoded lazily by the planner/phone, not the admin page). ETAs are built from a **duration matrix `T`** (`measure.T`, `travelLookup`): `route-constraints.js` adds real travel + `onSiteMinutes(pace)` and `timeCapacity` sizes each day so the target lands by ~14:00 (fewer stops when travel is heavy). **Every source now carries `T`:** OSRM (planner) and — as of the durations work — **Google Routes** (`duration` in the FieldMask) and **ORS** (`metrics:['distance','duration']`) return real minutes, and when no road matrix is pulled (the phone's free straight-line default, or a fallback run) `optimizeRoute` **estimates `T` from the distances** (`estimateDurations`, crow-flies × `ROAD_DETOUR_FACTOR` ÷ `ESTIMATE_SPEED_KMH`) and flags `estimatedTimes`. So the phone finally shows crew-start ETAs + workday-sized days even offline — labeled "(est.)"/"~" in the route view. **The phone must pass `travel` (`travelLookup(measure)`, or `estimateTravelFromCoords` on the matrix-less flip/drag paths) into `scheduleRouteConstraints`** — without it the ETAs silently collapse to flat pace (`firstMin + i·pace`, the old "8:15 first stop, no drive-out" bug). (The `T`-in-minutes convention is uniform: OSRM/ORS ÷60 from seconds, Google via `parseGoogleDuration`.) The landing/"expected stops" projection is **one real-data model** (`js/compute/estimate.js` `projectDayReal` + `workHorizon`), shared by the **plan-mode banner** (`renderPlanEstimate`), the **Drive-screen on-pace line** (`drive.js paintPace`), and the **`#tuning` what-if** — so the three never disagree (the old blended-average `projectDay` is gone). It reprojects **today's remaining route** with travel and on-site split, both halves priced by **one** `estimateTravel` lookup built over today's whole route, done orders included (remaining travel = that ladder walked along the pending chain; on-site = today's observed WO→WO cadence with each gap's own measured drive netted out — *not* `legMetres ÷ avgMovingSpeed` and *not* `pace − 10`, see §"No day-average speed prices the route"), capped at the stops left, and returns **two paces** — the installer's **finish-by target** and **regular hours** (3:45, → 4:45 OT past 4:00 while the day is still open) — plus the top-level **route-finish clock** `routeFinishMin`/`routeFinishLabel` (`now + remaining travel + stops × on-site`, the same three terms `paceFor` inverts, read forward; horizon-independent, so it is deliberately *not* inside a pace). **Two paces in the model, but the Drive screen paints only the regular-hours card** — the target card's horizon is `ROUTE_DAY_END` (4:00), fifteen minutes from 3:45, and it read as the same card twice; `paces.target` stays for the plan banner and the tuning what-if. All three read `worklist.js paceContext`/`drivePace`. **Closing out the day** (`finishDay`) stamps `localStorage['dayClosedDate']` (kills the OT escalation) and exits plan mode (`exitPlan`). See ARCHITECTURE.md §"Drive mode".
- **Day 1 is frozen by the WORK-LIST LOCK — and don't day-chunk over raw `pending` on a passive path.** The multi-day split cuts the *pending* list into `target`-sized chunks, so finishing orders lets a re-chunk refill Day 1 from the front of what's left, pulling tomorrow's orders up into today. That is right while the installer is planning and wrong once they have decided what they are driving, so **they say which**: a 🔓/🔒 toggle above 🧭 Optimize (`#wlDayLock`) and in the planner's settings card (`#plDayLock`). `worklist.js applyTodayAnchor()` is still the single choke point (pure helpers in `route-today.js`); it now branches on `dayLocked()`. **The lock is ONE DATE** — `localStorage['wlDayLock']`, locked iff it equals the plan day — so a new plan day releases it for free, with nothing to expire. The frozen SET is `localStorage['wlTodayAnchor']` `{date, ids, target}`, written **at the press** by `freshAnchorIds` (the route's current lowest-`day` group, i.e. what is on the screen the installer is looking at) and **by a locked Optimize** (the next bullet). Only "Add to today" ever grows it. It runs at every point that stamps `day` — after optimize (pass the **real** `travel` so ETAs stay exact), after Download, after `markWorklistDone`, after `resetWorklistOrder`, on first view, and after **every** logged stop via `planAdvance` — and writes a pending order only when its `order`/`day`/date/ETA actually change (so an exact downloaded ETA survives an unchanged day). If you add a new writer of `day`, route it through `applyTodayAnchor` or Day 1 will drift again. See ARCHITECTURE.md §"The work-list lock".
- **A LOCKED Optimize plans what is LEFT of the day: `target − installs`. That is the one place an install count may size a day.** The meters/day target is a day's worth of *installs*, set in the morning. A mid-day re-plan (a break, "No, from where I am") used to hand back a whole fresh target — after 6 installs a locked Optimize to 24 planned 24 more instead of the 18 left (owner's decision, 2026-11-05). So: **🔓 unlocked**, Optimize plans a full target on Day 1 exactly as before and never consults installs. **🔒 locked**, Optimize plans Day 1 = target − installs logged on the plan day, chosen **fresh from ALL pending orders** (not the frozen set) under the Day-1-first rules, from where the crew starts; days 2+ fill at the full target; the new Day 1 **replaces** `wlTodayAnchor`; installs ≥ target ⇒ Day 1 empty and everything Day 2+, and unlocking is how the crew asks for more. The number is whatever the target box says at the press (unlock → type 20 → lock → Optimize gives 20 − 6 = 14). Six things are load-bearing:
  (1) **the count is `route-today.js installCount`** — the day's **INSTALLED** stops and only those, list orders and walk-ups alike (a meter is a meter whoever planned it; a UTI, a VISITED or an UNACCOUNTED stop installed nothing, and the DONE marker never counts — owner's call 2026-11-05, "I only want installs to count"; this is narrower than the gauge's `done`, which counts every PRINTABLE status) — read from the phone's `dayCache` like the pace gauge's `done`, **refreshed first** (`cacheRecentDays(1)` ahead of the count, the autoSync rule, or a second phone believes nothing was installed), and keyed on the **plan day** like `tallyOn` (an evening plan for tomorrow has no installs yet and gets the full target). The planner reads the same figure from the sheet (`?action=day` by display name, as `edit.html` does), and a failed read **fails the run** rather than quietly planning a full day;
  (2) **the same number reaches BOTH models** — `optimizeRoute(..., {day1Count})` → `solveVariant` picks that many from the start (`perDay` applies to days 2+), and `scheduleRouteConstraints` gets it as its existing `opts.day1Count`. One model sized differently from the other is the "never model the day twice" bug again. A slot-1 lead holds its slot on a day of nothing in both (`tests/route-day1-remaining.test.mjs` pins solver = scheduler for 0, 2, 3, 6);
  (3) **0 is a real value** at every hop — `!= null`, never truthiness — or a spent day silently refills to a whole target;
  (4) **the anchor is rewritten from the STRICT day-1 tags** (`strictDay1Ids`), not `taggedDay1Ids`' lowest day: an empty Day 1 must freeze EMPTY, or Day 2 is adopted as today the moment the target is met;
  (5) **NOTHING PASSIVE CHANGES.** Logged stops, the Drive 3-minute `autoSync`, Download and the per-log `applyTodayAnchor` never re-size; the three answers in `applyTodayAnchor` (locked ⇒ the set entire / unlocked + `rechunk` ⇒ null / unlocked + passive ⇒ as tagged) are untouched, and `remainingDay1(` has exactly one caller per page — `lockedDay1Size` inside `optimizeRouteHandler`, `plLockedDay1Size` inside the planner's `optimize`. This deliberately carves one case out of "nothing may re-size a locked day from meters installed" (next bullet); the rest of that rule stands, and the removed `dayCapacity` inference must not come back on any passive path;
  (6) **the meters/day box stays read-only while locked** — the lock's target is the number, and `paintDayLock` keeps the box showing it.
  Pinned by `tests/route-day1-remaining.test.mjs`.
- **"Unlocked" does NOT mean "no `day1Count`", and getting that wrong re-ships the worst bug this codebase has had.** `applyTodayAnchor` runs after every logged stop, on the Drive screen's 3-minute `autoSync`, on Download and at boot. If those re-chunked by target, an installer who had simply not pressed 🔒 would watch tomorrow's orders climb into today as they worked — *"the next day's work orders are shuffling up every time … I say that I'm going to do X, and I want it to stay at that"* — on a timer. So there are **three** answers: **locked** ⇒ the frozen set entire; **unlocked + `opts.rechunk`** ⇒ `null`, size every day by the target; **unlocked + passive** ⇒ hold the day as currently tagged (`taggedDay1Ids`). Four things are load-bearing: (1) **exactly one caller passes `rechunk`** — the meters/day box, which moved the number without re-solving, so its `day` tags still describe the old one. Optimize must NOT pass it: it rewrites every tag at the new target moments before it calls, so holding them *is* the fresh split; (2) **`day1Count` 0 is a real value, not "unset"** — `route-constraints.js` tests it against `null`, because a falsy check hands a finished locked day a whole fresh target; (3) **every path that re-schedules the pending list must pass the count**, not just this one — `switchVariant` and `persistOrderIds` call `scheduleRouteConstraints` themselves, and while they omitted it the lock leaked (flip road↔straight, or drag one card, and Day 1 silently went back to a full target). `currentDay1Count()` is the single answer all three read; (4) **the target sizes the day when the day is PLANNED, then lets go** — installing past it reads as ahead (`targetOver` on the gauge, a later `Route done ~`), never as a shorter list.
- **The inference the toggle replaced is gone. Don't rebuild it under a new name.** The freeze used to be automatic, and all its difficulty was guessing *when the installer meant to re-plan*: `needsCommit` with four reasons, `dayCapacity` bounding a mid-day raise, `freshAnchorIds`' `opts.max`/`opts.fromTags`, and a `freeReplan`/`midReplan`/`exhausted` triangle in `applyTodayAnchor`. Every piece was a correct fix to a real report and the installer still could not answer *"is my day settled right now, and what do I press to change it?"* Two of its lessons survive as rules, because they are about the domain and not the mechanism: (1) **the target counts METERS and the set counts ORDERS** — Day 1 was once `min(dayCapacity(target, installedToday) + anchor.extend, |set ∩ pending|)`, so a two-meter order or any walk-up (which `markWorklistDone` never sees) spent the day's room faster than it spent the list and stamped a committed day's tail Day 2 by mid-morning; once the target was *met* with orders still pending, capacity hit 0 and **every** remaining order went to day 2+, taking the pace card off the screen with the crew still working. Nothing **passive** may re-size a locked day from meters installed — the one exception is an explicit Optimize press while locked, which plans `target − installs` by the owner's decision (the bullet above), and it is an exception precisely because it is a press, not an inference; (2) **an exhausted locked day stays exhausted** — `needsCommit` used to re-commit the instant the set emptied, hauling the next chunk up. A finished day is finished; more work arrives by unlocking (or, locked, by an Optimize press when the target has room), or by hand through `#wlAddTo`. Two smaller rules ride along: **the toggle also takes the meters/day box and the plan-date picker read-only**, and `readOnly` is the *affordance* only — a number input's spinner and a date input's picker both ignore it on some browsers, so the `onchange` handlers are the actual guard; and **a phone mid-day when this shipped keeps its day** via `migrateLegacyLock()`, a one-shot keyed on its own marker rather than on "`wlDayLock` is blank" (blank is the real unlocked state, so migrating off it would re-lock on every reload after an unlock).
- **The route's start location is asked on every Optimize, not armed ahead of time.** The old persistent "Start from here" pill is gone (`askStartLocation` / `#wlStartAsk` replaces it) — a mode you had to remember to set was the wrong shape for a decision that changes with every mid-day re-optimize. It is a **`.sheet` popup**, the app's existing modal idiom, because Optimize blocks on the answer like the `confirm()` it replaced. *Yes, at the muster point* plans Day 1 from the meet; *No, from where I am* takes one GPS fix as Day 1's start so the **nearest** meter is next (the fix for "I hit my target and the next day's first stop is across the map"), with days 2+ still planned from the meet; Cancel aborts — **and so must a backdrop tap**: `capture.js` hides any `.sheet` on one, so the resolver listens for that click too, or the promise sits pending behind a hidden sheet and Optimize hangs forever. A live GPS start is priced **straight-line only on its own row/column** (`straightLineNode` over `D`, and `T` scaled by `CROW_MIN_PER_METRE`) — between-stop distances keep whatever matrix the run pulled, and the fix never needs to be in the fetched matrix, so it costs no matrix elements. Don't extend that rewrite to a **team** start: its drive-out is shown, priced and drawn, and must stay real road distance.
- **A GPS fix goes stale without ever going null, and that is the whole trap.**
  The day's remaining ETAs are anchored on the truck's live position
  (`js/worklist.js livePin` → `js/drive-recorder.js lastFix`), ahead of the old
  `lastDonePin` and the muster point in `estimateTravel`'s ladder. **A web app gets
  no GPS in the background** — so the moment the PWA is backgrounded, which is
  exactly what a Google-Maps hand-off does, `watchPosition` stops and `lastFix()`
  keeps returning the point where the driver *left*, indefinitely and with no error
  to notice. Unbounded, the "current location" origin is *most* wrong precisely
  while the driver is driving, which is the one moment it exists for.
  `LIVE_FIX_MAX_AGE_MS` (2 min) is what makes it decay back to `lastDonePin` instead;
  it is a correctness bound, not a tuning knob, and widening it buys nothing —
  ~3 km of error at highway speed already sits inside the ±30% `ROAD_DETOUR_FACTOR`
  carries, while five minutes would be ~7 km and would dominate the estimate. Four
  things ride along:
  (1) **`lastFix()` is a SIBLING of `liveMetrics()`, not a fifth field on it.** That
  return shape is a HUD contract `drive.js paintMetrics` and `worklist.js routeTravel`
  both destructure, and `tests/pace-live.test.mjs` pins. A position is not a metric;
  (2) **`routeTravel` must re-price the first pending leg from the same fix.** Its
  saved `legMeters` is the drive from the previous stop *in route order*, so anchoring
  the ETAs on the fix and leaving that alone puts an arrival time measured from the
  truck beside a "Route done ~" clock whose first leg starts somewhere else — see
  §"never model the day twice" above. Only the FIRST leg: the rest really are
  stop-to-stop and their saved road distance beats anything crow-flies offers. It
  re-prices through `roadLegMetres` — the same road graph the arrival clock uses —
  and crow-flies only when no pack covers both ends, because "measured from the same
  place" and "measured the same way" are two different claims and the cards need both;
  (3) **`ROAD_DETOUR_FACTOR` is imported from `js/route.js`, never re-declared.** A
  second copy is a constant that drifts from the one `estimateDurations` prices the
  matrix with;
  (4) **the fallback must stay silent.** A phone that never armed drive tracking
  reaches none of this and behaves exactly as it did before — no location prompt, no
  GPS wakeup of its own, nothing on screen. That was the explicit ask, and it is also
  what keeps `lastDonePin`'s original virtue (free, no permission, works with the
  radio off) available on the capture phone, which usually *is* standing in the
  driveway it last logged.
  The Drive card's arrival line reads the persisted `scheduledEta` rather than
  computing its own drive time, for the same one-model reason, and its "in N min" goes
  through `hhmmMin(clockOf(stamp()))` — `scheduledEta` is a **Toronto** clock string,
  so a bare `new Date().getHours()` compares two zones and fails invisibly on a phone
  set to Toronto (found only by driving the real screen in a UTC container). See
  ARCHITECTURE.md §"Drive mode".
- **An unattended refresh is not a Download with the prompts removed.** The Drive
  screen refreshes itself from the sheet every 3 minutes while the driver is
  recording, opted into driving stats, and on the screen (`js/drive.js`
  `tickAutoSync` owns the clock + gate, `js/worklist.js autoSync` owns the work —
  ARCHITECTURE.md §"Drive mode"). Everything hard about it is in what a *timer* may
  do that a *tap* may not. (1) **A locally-`done` order must never come back.**
  `syncWorklist()` pushes the phone's list up only right after a log and no-ops
  offline, and **nothing re-runs it on reconnect** — so a stop logged in a dead zone
  leaves the sheet's `Worklist` row saying `pending` long after the meter reached
  `Stops`. The manual Download resurrecting it is a visible mistake the installer
  asked for; a timer doing it silently sends the crew back to a house they already
  did. Hence `applyDownloadedList(..., {preserveDone:true})` on the automatic path
  only, and the done ids are collected **before** the local store is wiped. It also
  skips the pull outright while the offline queue is non-empty — an un-drained queue
  means the phone is *ahead* of the sheet. (2) **No `toast` and no `confirm`, ever.**
  Nobody can answer a modal at 80 km/h, and "Download failed — check signal" popping
  every few minutes through a dead zone is worse than the staleness it reports;
  every failure keeps the last good copy and says nothing. (3) **No `planAdvance()`**
  — it ends in `fillCapture`, and a background timer must not overwrite a half-typed
  capture form; plan mode re-advances on the next logged stop, which is when it
  matters. (4) **`applyTodayAnchor()` is the half that does the work.** "My route and
  times only get right after a Download" is literally true and has nothing to do with
  the payload: nothing in the pull rewrites `order`/`day`/`scheduledEta` —
  `applyTodayAnchor` does. A day-cache refresh alone (`refreshPaceCache`) moves the
  gauge's `done` count and nothing else, which is why pulling stops-only was tried
  first and read as "still stale". Keep `cacheRecentDays(1)` **before** the anchor
  (the projection and the re-plan bound both read that cache) and keep `PACE_REFRESH_MS`
  equal to `AUTO_SYNC_MS`, or the two pulls become two clocks disagreeing about how
  fresh "fresh" is. (5) **`driveShowMetrics` is now a consent gate, not just a HUD
  switch** — it gates network fetching too, so its label in `index.html` and
  USER-GUIDE.md must keep saying so; a gate the driver cannot read is not consent.
  (6) **The interval must not outlive the screen** (`stopAutoSync` in *both* `close()`
  and `teardown()`), and `refresh()` re-matches the card by `destKey` so a re-ordered
  route cannot swap the house under the driver mid-drive.
- **The house timer is collection only, and its row keeps the raw figure.** The Drive
  screen has two buttons either side of "2 of 14": **Parked** (left) starts a timer and
  **Leaving** (right) ends it. Each pair is one row on the `SiteVisits` tab
  (`saveSiteVisit`). The owner asked for it on 2026-11-27 to start measuring how long
  the crew is at a house, and said plainly that nothing is to use the numbers yet. The
  rules are in `js/site-visit.js` (pure); the buttons, storage and upload are in
  `js/drive.js`. Eight things to keep:
  (1) **nothing reads `SiteVisits`.** Don't feed it to an ETA, the dwell model, the
  audit or a report without the owner asking. There is no read endpoint. If one is
  added, it returns addresses and times per installer, so think about `ADMIN_GET`;
  (2) **`minutes` is always the raw end − start.** `driveMin` and `onSiteMin` sit beside
  it and never replace it, so the subtraction can be redone later. The drive is taken
  off **only when the timer ended on a different order than it started on** (the
  installer forgot Leaving and drove on), and it is **one leg**: a timer forgotten
  through several houses still loses only the drive from where it started to where it
  ended. The leg comes from `worklist.js legMinutes`, the same travel ladder as every
  ETA (road graph, else straight-line), and `driveSource` says which;
  (3) **which order a Parked press means is `pickOrder`**: the "Driving to" card when
  there is one, because Navigate moves the big card on to the next house. If that is
  the order the last timer was on, it is the big card instead (the house two doors
  down, where nobody presses Navigate);
  (4) **a Leaving press never reads the big card.** Once the order is logged and the
  list refreshes, the card moves on by itself while the truck is still in the
  driveway. The end order is the order Navigate was last pressed on, else the start
  order. **The order on a row is a hint**; the stops logged between `startTime` and
  `endTime` are on `Stops` and are the stronger record;
  (5) **a finished timer goes through the offline queue at the press, not the 3-minute
  refresh.** The refresh runs only while tracking is armed, driving stats are on and
  the Drive screen is in front. **`saveSiteVisit` must never answer `{ok:false}`**: a
  rejected item is parked in the queue, and `autoSync` skips its worklist pull while
  the queue is not empty;
  (6) **the row is built in JS with inline styles.** `index.html` and `drive.css`
  gained nothing, so a new `drive.js` works beside an older page and stylesheet (the
  skew rule). `site-visit.js` is a dynamic `import()` and is not in the `sw.js` SHELL,
  like the activity log. Without it there is no row and the screen is as it was;
  (7) **state changes at the press, before any await.** The running timer is the
  `siteVisitOpen` store key (it survives a reload and iOS killing the app), and
  `siteVisitClosing` holds an ended timer until its row is in the queue, because the
  drive lookup is awaited in between;
  (8) **three small rules, all the owner's to change**: a timer ended under 30 seconds
  is thrown away as a mis-tap, a second Parked press inside those 30 seconds is a
  double tap and does nothing, and a timer still running the next day is saved with no
  end time (`endedBy: notEnded`).
  `navTime` is the time Navigate was first pressed on another order while the timer
  ran, which is the best record of when the truck really left.
  Pinned by `tests/site-visit.test.mjs` and `tests/sitevisits-sheet-schema.test.mjs`.
  See ARCHITECTURE.md §"The house timer".
- **Never `preventDefault()` a `touchstart` to stop text selection.** It cancels *every* native default for that touch, panning included — on Optimize (a full-width 56px button) that made a strip of the worklist the crew could not scroll through: the only way past it was to start the swipe above or below the button. Selection is CSS's job (`user-select:none` + `-webkit-touch-callout:none`; the `#wlOptimize` rule in `css/capture.css`), and `touch-action:manipulation` still allows panning — it only drops double-tap zoom. If a loupe survives the CSS on iOS, guard **`touchmove`**, and only once the press is already judged stationary; a touchmove guard cannot kill a pan that has begun. **And any press-and-hold must abort on movement**, or a finger that lands on the control while scrolling fires the tap command on release: the recognizer for Optimize's tap-vs-hold is `js/press-hold.js` (pure, injectable timers, `tests/press-hold.test.mjs`) — reuse it rather than hand-rolling timers, and note it aborts past 10px of travel and eats the click that follows a pointer gesture so no command runs twice.
- **The Audits pages** (`audits.html` behind the office password, `my-audit.html` for the installer; design in `docs/superpowers/specs/2026-11-19-audits-page-design.md`). Read these before touching any of it:
  1. **Everything is computed in the browser from one read.** `?action=audit&installer=` returns one installer's logs, `Downtime` rows and `Days` bookends for all dates; `js/compute/audit.js` does the rest, so a change of range, mode or day makes no second request. Do not move the arithmetic to the spine and do not add a per-range read.
  2. **The usual time per distance kind is over EVERY day in the work mode, not the range on screen.** A short range or a single day then still has a stable "usual", and a full-range audit reproduces the report this page replaced. A kind with fewer than 5 gaps uses the median of every gap.
  3. **`pct()` is the value at `floor(n × p)` of the sorted list, and is deliberately not the spine's `dwellMedian`.** The page was checked figure by figure against the report it replaced, which used this definition. It also need not equal `InstallerMetrics.pauseMinPerDay`, which is the latest 30 days with 5+ logs.
  4. **Land or boat comes from the date** (`workTypeOn`), never a row's `workType` tag, and **`Downtime` rows are never filtered by mode**: a gap delay is written with a blank `workType`, which reads as boat. `auditRead` returns them unfiltered and the browser matches a row to its gap by its note (`date|floor(from)|floor(to)`).
  5. **The drive-log fetch lives in `js/pages/audits.js` and nowhere else.** `tests/admin-gate.test.mjs` scans every other script as capture-side code that must never name a gated read, and the phone runs `audit-view.js` and `audit-map.js`. `my-audit.js` passes `loadDriveLegs: null` and must never import `admin-auth.js`.
  6. **`audit` must stay out of `ADMIN_GET`** (the phone calls it) **and must keep refusing a blank installer** (that refusal is what stops it being a crew-wide read). "Only their own" on the phone is the name in Settings, not a lock; the owner accepted that on 2026-11-18. Do not build anything that assumes per-installer sign-in.
  7. **The audit files are not in the `sw.js` SHELL and `sw.js` was not touched to add them.** Any byte change to `sw.js` makes every phone re-download the whole shell, and the audit needs a connection anyway. `tests/audit-pages.test.mjs` fails if `sw.js` mentions them. `js/compute/audit.js` reaches `workTypeOn` (added to a shell module on 2026-10-14) through a namespace import and a `typeof` check.
  8. **The log page's "📊 My audit" menu entry carries its own `onclick` and has no id.** `capture.js` binds nothing for it, so a phone on new markup and old script (or the reverse) is unaffected. Keep it that way; a test checks it.
  9. **The wording is the owner's and is part of the contract**: "unlogged pause time, unlogged breaks included" (the data cannot tell an unlogged break from an unlogged delay; it read "breaks included" until item 19), "drive to the first order" for dispatch logged before the first meter (his word was "usually", so the label names what was logged), "close-out and drive home" for the time after the last meter. Nothing may say the crew drives anywhere but home at the end of the day; tests scan the audit files for it. The only flag is a gap whose **unlogged pause** is 45+ minutes (the time over the usual for the stop, less any logged delay or logged break; not the length of the gap); speeds are numbers only.
  10. **No real installer's figures in the repo.** GitHub Pages publishes the whole tree. The tests use made-up days and the name Pat Example. The figure-by-figure check against the original report is a script kept outside the repo (the owner's `Documents\audits-page-context\check-audit.mjs`, run from the repo root); re-run it after any change to `js/compute/audit.js`. Since item 17 the page and that report differ on purpose in the figures that rest on unlogged pause time; the script prints those as `RULE` and anything else that moves as `DIFF`, and `0 DIFF` is still the pass mark.
  11. `my-audit.html` and `audits.html` share one body: the same view ids in the same order (a test compares them). The view looks every element up once and guards it, so a missing one costs that control and not the page.
  12. **A view is described once and written twice.** `js/audit-render.js` builds each view as a list of sections made of plain blocks (tiles, a table, a caption, a chart). `sectionsHtml()` writes them as the page and `js/audit-pdf.js` writes the same list as the downloaded PDF. To change what the audit says, change the section builders, never a writer, or the page and the PDF drift apart, and the words are part of the contract (item 9). A new kind of block needs a case in both writers.
  13. **The PDF's route map has the street map behind it when the tiles can be fetched, and a plain box when they cannot.** It had no street background at first, by the owner's choice; he reversed that the same day (2026-11-19) after seeing it. `addMapImages()` in `js/audit-pdf.js` fetches the OpenStreetMap tiles the box covers (the same tiles the page's map shows; they allow a canvas to read them), draws them to one canvas and hands the drawer a JPEG on the map block (`block.image`). Three things to keep: (a) **the frame is Web Mercator (`mapFrame`), used by both the tile fetch and the drawer**, or the pins and the picture drift apart; (b) **every failure is the plain box, never a failed PDF**: no signal, a blocked tile, a tainted canvas, a picture that will not embed, and the wait is capped at a few seconds; (c) **the credit "© OpenStreetMap contributors" is drawn on the map**, which the tiles' licence requires. Every string still goes through `pdfText()` because jsPDF's built-in fonts draw Latin text and a little punctuation only, and an address from the sheet can hold anything. **The box is fitted to the orders alone** (owner, 2026-11-23): `mapParts().points` is the pinned orders, never the drive log or the road line. One drive further out used to zoom the map out until the orders bunched together. The lines are still drawn, so they are **clipped to the box**. Without the clip they run over the page's text, which is why the clip and the fit must stay together. The page's own map is not changed: ticking "Show drive log" there still zooms out to the drive.
  14. **The two buttons kept the ids they had as Print buttons** (`auPrint`, `auPrintDay`). A page whose markup and script are out of step then still has a working button (old script prints, new script downloads). The print stylesheet stays, so the browser's own print still gives a clean page. jsPDF is injected on demand as `js/dailylog.js` does; it is already in the shell for the daily log.
  15. **"Send PDF" hands the file to the system share sheet (`navigator.share`) and the page sends nothing itself.** There is no supervisor address in the app, no mail from the spine, and no upload; do not add one without the owner asking. Four things here are deliberate:
      - **The file alone is shared, no `title` or `text`.** Beside a file, some apps drop the file and others attach the text as a second item. A test pins the argument to `{ files }`.
      - **The built file is kept and reused for the same view.** A browser opens the share sheet only as the direct result of a tap, and building the first PDF (the library has to load) can outlast that. On `NotAllowedError` the person is asked to tap again, and the second tap shares the kept file with nothing awaited in between. Refused even then, the file is saved as a download. The kept file is keyed to the exact view (`current`, the drive legs, the "Show drive log" box), so it is never sent for a different day.
      - **`AbortError` is the person closing the share sheet, not a failure.** No toast. And no toast on success either: the browser cannot know the message was sent, so the page must not say so.
      - **`auSend` and `auSendDay` are hidden in the markup** and shown by the script only when `navigator.canShare` accepts a PDF file. New markup with an old cached script then shows no dead button (the skew rule), and a desktop browser with no share sheet shows none either.
  16. **"Pace on this route" (`dayPace` in `compute/audit.js`; since item 20 the result is a tile in the day's first card and the working out is the closed section "How the expected number was worked out") is the THIRD formula, and the first two were dropped on measurement, not taste.** The owner asked to see "how on pace I was" for a day, so that a low count on a hard day and a high count on an easy one both read as expected. The figure: own time (first to last meter, less delay logged against those gaps, capped at each gap's overrun) × the typical full day's share of that time spent at the usual pace ÷ that route's usual minutes per order, plus the first order.
      - **Don't use a fixed budget** (a typical day's route time, moved by that day's logged delay against the average). Against one installer's real history it missed the logged count badly on most days. Days differ far more in length than in logged delay.
      - **Don't use a minutes allowance that only scales down** (own time less a typical day's minutes over the usual pace, cut for a shorter day, never raised for a longer one). Half of all days are shorter than the middle one, so it expected too many orders on average. A share of the time scales both ways.
      - **It takes the first and last meter as given, on purpose.** It is a pace, not a verdict on the day; when the meters were logged is in the comparison card below it. It cannot see orders that were never given out: no tab keeps what a past day was assigned (`Worklist` is the live list, `WorklistPlans` one row per installer).
      - **It is a yardstick, and the card has to keep saying so.** On that same history a day is often several orders either side of expected, because a gap's usual time by distance says little about how hard the job at the stop was. `typical.miss` is under the day's tiles for that reason ("Half of full days land within N orders of it", beside "not a target"). Do not remove that line, show the figure without it, colour the difference red or green, or call expected a target.
      - **Check a change to it against real days, outside the repo.** The made-up fixtures in the tests cannot show a biased formula; the first two both passed theirs. No real figure goes in the repo (item 10), and that includes how far off a formula was: say which way and why, not by how much.
  17. **A logged delay belongs to an ORDER, and its time can fall on either side of that order's log.** The phone files a delay under the gap *before* the order it is entered on (`compute/gaps.js`: a gap is keyed to its arriving stop, and the note is `gap <previous log>–<this log>`). But the time is often lost *after* the log is saved: log the meter, then the truck will not start. Read strictly, that delay sits on a short gap that never ran over and the long gap after it reads "nothing logged". Field report 2026-11-19, from the owner's own day: a delay entered on the problem order, and a "long gap, nothing logged" of about the same length right after it. So in `prepareAudit`, what a gap's own entries did not use is carried **one gap on**, to the gap after the same order, and taken off the pause there (`carriedMin` on the gap that receives, `carriedOutMin` on the one that gives, `carriedTo` on the delay).
      - **The gap before takes what it ran over first**, so no minute is counted twice, and a gap's own entries count before anything carried into it.
      - **One gap and no further, only into a pause, never below zero.** A delay is not a credit to spend anywhere in the day.
      - **`loggedMin` still means "entered against this gap".** Don't fold the carried minutes into it: the gap detail shows both, and the delays table says "counted in the gap after it".
      - **Don't fix this on the phone by re-keying gaps to the stop they leave.** `saveTravel`, the daily log and the spine's `computeIdle` all hang allocations off the arriving stop, and the installer is right to enter the delay on the order it belongs to. The reading is what was wrong.
      - The period statistics move with it (fewer unlogged minutes on days where it applies). That is the intent, not drift.
  18. **Distance is by road when the device has an offline road map, and the audit must always say which it used.** The owner asked for it (2026-11-19): straight lines badly understate a drive round a lake or a river. `js/audit-roads.js` reads the pack already in this browser's IndexedDB (`roadpack.js loadGraph`, `switchActive: false`) and gives the view `km` and `path`; the view passes `road` into `prepareAudit`, which stays pure. A gap the map cannot reach (no road within the router's snap radius, or outside the district) falls back to the straight line, gap by gap.
      - **The same day reads differently on two devices**, because the pack lives in one browser. A phone that downloaded a district measures by road; an office PC usually does not. That is accepted, and it is why `prep.distance` (`{ road, straight, map }`) exists: the note at the top of a period, Method and limits, the pace section's distance row and caption, the gap detail and the map caption are all worded from it. (A day has no note at the top since item 20: the caption under its map says it, on the page and in the PDF.) Never add a distance figure that does not go through it.
      - **Never fetch the pack from the audit.** It is tens of megabytes and downloading it is the person's choice on the log page. No pack is `null`, and straight lines. A test fails if `audit-roads.js` gains a `fetch(` or `downloadPack`.
      - **`roadpack.js` and `roadgraph.js` are in the `sw.js` shell and `audit-roads.js` is not**, so an older copy of either can sit beside a new copy of it. They are imported at call time and their functions checked; any failure is "no road map".
      - **It is the shortest drive on the map, not the drive taken.** The caption and the method say so. The drive actually taken is the drive log, which is a different thing.
      - **Measured against real days (outside the repo) before shipping:** the usual time by distance kind becomes steadily longer with distance, which it was not quite with straight lines, and the pace card's expected number lands closer. The out-of-repo comparison script has no road map, so it still reads `0 DIFF`.
  19. **A logged break or lunch sits on its gap as a break: not a delay, and no longer unlogged (owner's choice, 2026-11-19, "option A").** He started logging breaks and wanted the gaps to show them. `BREAK` and `LUNCH` entries with a gap note are placed like delays (their own gap first, then one gap on), **after** the delays, into `breakMin` on the gap and `pauseBreakMin` on the day. They add to no delay total, ever.
      - **"Unlogged" now means nothing at all was logged against the time.** `unloggedMin`, the long-gap flag, the period's pause statistics and the histogram all exclude logged breaks. The other choice he was offered, keeping logged breaks inside "unlogged pause time, breaks included", was turned down. Don't fold them back in.
      - **So the unlogged figure drops when someone starts logging breaks, for the same work.** That is expected, and the page says it in three places (the pause section's caption, the histogram caption, the first limit). Keep those sentences: without them a before-and-after comparison reads as an improvement that did not happen.
      - **Logged breaks are compared with the 60-minute allowance on their own**: the pause section gives the average entered per day and the days over it, and the day's comparison table has a row. The allowance is not a deduction and nothing is "forgiven" up to it.
      - **`pauseLoggedMin` is the part of pause time logged as a DELAY** (`pauseAll − unlogged − break`). The average-day bar has a `pauseBreak` segment between unlogged and delay; a test checks the bar still adds up to the day.
      - **On the day view** the short form is "Nothing logged (may include breaks)" and "pauses with nothing logged (may include breaks)" (item 20).
      - **Where to enter one** (it is in the user guide): on the order logged right after the break, because the phone files an entry under the gap before the order it is entered on. A delay is the opposite: on the problem order (item 17).

  20. **The DAY view is for a supervisor to skim (owner, 2026-11-23). Detail goes in the closed sections, never back above them.** He asked for charts, headlines and a few numbers, with his notes on the gaps they explain, in place of a page that was "a lot to digest". The day is: six tiles and the End of day comment, the timeline, "Where the time went", the route map, "Every order". How anything is worked out (the pace arithmetic, the comparison table, the entries as filed, Method and limits) is four closed sections at the bottom of the page, marked `pageOnly`, which **the PDF and the print stylesheet leave out**. The period view was not changed.
      - **A 33-order day with notes is two PDF pages.** Check that before adding a block or a caption to the day.
      - **"Where the time went" (`timeRows`) is display only.** It lists each gap that ran long or had something entered on it, named by the order logged at its END, which is the order the phone files the entry on. `compute/audit.js` still decides every number; run the figure check in item 10 after touching either.
      - **A note is shown once** (`told`): on its order's own row, else on the gap AFTER its order when that gap ran long (item 17's case), else under the order in "Every order". The UTI reason is always in the order list's status.
      - **Every gap the audit names carries an order number**: that section, the gap detail, the closed delays section, and "Longest pause" on both views (`longestWo`).
      - **The PDF has no speeds** (`driveLineHtml(…, { speeds: false })`): it is handed to other people. The page keeps them.
      - **The comment is the Tracker row's `notes`, so it exists only once the day is closed.** A PDF made before End of day cannot have it.
      - **Two writers were taught two things**: a table row's `notes` (lines under the row) and `flex` (a column that wraps, so a long entry cannot squeeze the others). Notes are free text of any length; a test runs one past a page.
      - **No export was added to `audit-render.js`** on purpose: `dayLogsHtml(day, detail)` and `driveLineHtml(s, opts)` grew an optional argument, so a new `audit-view.js` beside an old cached render module still links (the skew rule).

## Daily-log PDF

**The PDF is rendered on the phone, not the spine.** `js/dailylog.js` (`renderDailyLog`) draws it with a vendored jsPDF (`js/vendor/jspdf.umd.min.js`, loaded as a classic `<script>` before the page module) — a close reproduction of the old paper template. It takes a `summary` object: online, the spine's `previewDailyLog`/`endOfDay` summary (high-fidelity merged-boat travel); offline, one built locally by `js/compute/summary.js` (`buildLocalSummary`) from the cached day. So **Generate / Close work with no signal**, and there's no Drive archive copy. **`previewDailyLog` must be POSTed the form's `departure`/`returned`.** `buildDaySummary` reads the bookends from the request body, falling back to the persisted `Days` row — but on the phone `saveDay` runs *after* the PDF is generated, so at preview time the `Days` row is still empty; a `previewDailyLog` call that omits the typed times prints a PDF with **blank Start/End** (the offline `buildLocalSummary` path reads the form directly and was never affected). Every caller — `prefetchEodSummary`/`genLog` in `capture.js` and `genLog` in `edit.js` — passes them; `tests/daily-log-bookends.test.mjs` guards it. The team header + whole-boat dispatch (the only inputs the phone can't derive from its own stops) come from `boatMeta`, which the spine returns on every `addStop` and the `day`/`range` reads and the client caches. The `endOfDay` Tracker/Timing/Days/BoatDays writes are unchanged; it just returns the summary instead of PDF bytes. If you change the layout, edit `dailylog.js` (the `HEADER_BOXES` grid + body/footer) — the old `DailyLog Template` tab / `ANCHORS` are gone. **Land days render a different template** (`renderLandDailyLog`, picked by `summary.workType`): header strip + per-WO delay columns + totals row, no travel column — edit `LAND_*` in the same file.

**Every PDF also puts the day's hand-off tally on the clipboard** — `Dispatched:` (empty
on purpose; that number lives in a system this app never sees, so the installer types it
on paste), `Installed`, `UTI`, `TR`, `EER`, one per line. `js/compute/tally.js
tallyBlock` is the shape; `EER` is the subset of UTIs whose reason is
`utiReasons.js EER_UTI_REASON` ('Emergency Electrical Repair') and is deliberately **also**
counted on the UTI line. **Plain 'Electrical Repair' is an ordinary UTI and not an EER** —
it was the EER reason until 2026-11-18, when the owner split the two, so a stop logged
under it before then no longer counts. `TR` is the day's timed appointments, which live only on the worklist
orders (`worklist.js todayAppointmentCount`), never on a logged stop — so a hand-typed
order that was never on the list can't be counted, and `edit.html` reprints get no tally.
**The copy must fire synchronously at the top of the handler**, like the plan-mode WO#
copy: both PDF buttons sit behind several `await`s (up to a 5s race on Finish) plus
jsPDF's lazy load, and a `writeText` down there is refused on iOS. That is why the numbers
come from a preloaded `tallyCache` rather than a read at tap time, and why the End-of-day
sheet also carries a **📋 Copy tally** button — an implicit copy can always be refused,
and the crew wants it again after the paste anyway.

**A logged UTI copies twice: the WO#, then the note for the supervisor**
(`utiReasons.js utiNoteText` — `Work order: 1022668` / `No Access - gate locked`, the
second line being the reason plus the stop's Note). It fires on every UTI, plan mode or
not; an install still copies the WO# alone and only in plan mode. The note is what ends up
on the clipboard, and the WO# sits one entry back in the keyboard's clipboard history
(Gboard keeps it an hour) for the meter-install app. Four things to keep:
(1) **the WO# is the synchronous write and the note is chained after it** — if the second
write is refused, the clipboard holds the WO#, which is exactly the old behaviour;
(2) **the gap between them is deliberate** (`capture.js UTI_NOTE_COPY_GAP_MS`) — two writes
a few milliseconds apart can reach the keyboard as one clipboard change, and the WO# never
enters the history. It is the one value here that was not measured on a phone; raise it if
the WO# goes missing, and keep it short, because a page that has lost focus to the next
app is refused the write;
(3) **"Work order" is two words** — `Workorder:` is one word and a colon, which is a URI
scheme, and that is the iPhone percent-encoding bug the tally's date line exists for;
(4) **`utiNoteText` is reached through `import * as utiLib` + `typeof`**, never a named
import — the skew rule, on the handler that logs a stop.
Pinned by `tests/uti-note-copy.test.mjs`.

**Hidden: hold either PDF button two seconds for a PDF with old J numbers.** Holding
**Finish day** or **Generate daily log** opens a popup: *Yes, add Old J#* runs the button's
normal action with `summary.showOldJ = true`, *No* runs it normally, and *Cancel* or a
backdrop tap does nothing. The hold never closes the day by itself. The flag adds an
**Old J#** column after New J# on the **land** sheet only (`renderLandDailyLog`; the boat
sheet has always printed Old J #). It is deliberately left out of `USER-GUIDE.md`, at the
owner's request. Four things to keep:
(1) **the tap stays the native `click`.** The hold uses `press-hold.js createHoldDetector`,
which never fires a tap, and not `createPressHold`, which fires its tap from `pointerup`.
iOS refuses the tally's clipboard write anywhere but inside a real click. After a fired
hold, each handler's first line (`eatClick()`) eats the click the browser synthesizes on
release, exactly once. A `click` listener doing that job would eat taps too;
(2) **the popup answers by calling the handler directly**, as
`$(id).onclick({ pdfOpts:{ oldJ } })`, synchronously inside the Yes/No click. That keeps
`copyDayTally()` inside a gesture, and a call carrying `pdfOpts` is never eaten;
(3) **skew:** `createHoldDetector` is reached through `import * as pressHoldLib` plus a
`typeof` check, the popup is built in JS (no new `index.html` ids, no CSS), and the binding
sits in a top-level try/catch. On old cached files the hold is simply missing and taps
still work. An old cached `dailylog.js` ignores `showOldJ` and prints the normal sheet;
(4) **the button takes pointer capture on `pointerdown`.** The popup opens under a finger
that is still down, and without capture the release would land on the popup.
Pinned by `tests/pdf-old-j-hold.test.mjs`, `tests/daily-log-old-j.test.mjs` and the
`createHoldDetector` cases in `tests/press-hold.test.mjs`.

## Security note

`SHARED_TOKEN` and the Web App URL sit in client-side source on GitHub Pages, which serves every file publicly. That holds **even from a private repo**. So the token proves only "this came from the app", and anyone can call the spine with it. Treat it as public. Two layers sit on top (2026-10-14):

- **Office actions need `ADMIN_KEY`.** `Code.gs` `ADMIN_GET`/`ADMIN_POST` (crew-wide and GPS reads such as `pins`/`driveTracks`/`archived`, `day`/`range` with a blank installer, and the roster/admin writes) require `adminKey` to equal the Script Property `ADMIN_KEY` (`isAdmin`).
  - It fails closed when the property is unset, and refuses everything for 10 minutes after 10 bad keys.
  - The six office pages (map, teams, edit, reports, planner, audits) `await requireAdmin()` (`js/admin-auth.js`) before anything else runs, and `js/api.js` attaches the stored key with no new named export (skew rule).
  - The box is the affordance; the spine is the lock.
- **The repo is private, and nothing sensitive may be committed anyway.** Pages still publishes the tree. The nightly export writes to `QuincyO/meter-log-data`, and `githubCommitFiles` refuses the app repo (`EXPORT_FORBIDDEN_REPOS`). Before that, ~100 nights of every stop's GPS and crew home addresses were public at `/data/`.

**Owner's decision, not an oversight:** the capture phone keeps editing and removing stops, so `updateStop`/`archiveStop`, the named-installer reads (`day`/`range`/`lookup`, GPS included) and `roster` stay token-only. So does `audit` (owner's decision, 2026-11-18): one named installer's logs, logged delays and close-out times, read by that installer's own My audit page. Since 2026-11-23 it also carries that installer's order notes, UTI reasons and End of day comments. The notes were already in the token-only `day` read. The comment was not: it was only in the gated `tracker` read, and the owner was told so before it was added. Only the comment leaves that tab; do not widen it to the rest of the Tracker row. It refuses a blank name. Drive logs are **not** included in it: `driveTracks` and `downtime` stay gated, and only `js/pages/audits.js` may ask for them. Closing those needs per-installer auth on the phone, which does not exist. Don't build anything that assumes it does.

**An installer's own drive log is the one exception (owner's decision, 2026-11-19, reversing 2026-11-18 for this case).** `myDriveTracks` is token-only and backs the route card on My audit. It wants the installer's name **and** the H number that belongs to it in `Employees`, and it answers for **one day per request**. Know what that is and is not: the token-only `roster` read hands out every H number, so the pair is a check that the asker knows which installer they are, **not a password**, and the owner was told so in those words. Three rules: (1) never widen it (a range, a blank name, no H number) without the owner; (2) never move `driveTracks` out of `ADMIN_GET` "to match", because that read takes a blank installer and returns the whole crew over any dates; (3) `js/pages/my-audit.js` may call `myDriveTracks` and must never call `driveTracks` (a test checks both). A PDF made on My audit carries the distance and time driven whenever the day has legs. Until 2026-11-23 it carried the top speed too; the page still shows it.

`tests/admin-gate.test.mjs` pins both directions: office reads stay gated, and **no capture-side action ever enters an admin set**. Gating one would return "admin required" to every phone, and the offline queue would park real stops.

## Knowledge graph (graphify)

Optional, and **only useful once a graph exists** — `graphify-out/` is gitignored, so a fresh
clone has none. Build it with `graphify .` from the repo root; that writes `graph.json`, a
plain-language `GRAPH_REPORT.md`, and an interactive HTML view. Code is parsed structurally
(tree-sitter AST, local, no API key, no token cost); the ~55 markdown files go through an LLM,
which means the *first* build spends real tokens unless `GEMINI_API_KEY` is set.

When a graph is present:

- Prefer `graphify query "<question>"` over grepping for orientation questions — it returns a
  scoped subgraph rather than whole files. `graphify path "<A>" "<B>"` traces how two things
  connect; `graphify explain "<concept>"` unpacks one node.
- Read raw files freely once oriented, and always for modifying or debugging specific lines.
  This repo is ~32k lines across 171 files; plenty of questions are answered faster by just
  opening the file, and the graph's matcher is literal substring + IDF, so it misses when your
  wording doesn't match the code's.
- Edges are tagged `EXTRACTED` / `INFERRED` / `AMBIGUOUS`. An `INFERRED` edge is a guess and
  reads as authoritative — verify it against the source before acting on it.
- Two git hooks keep it current: `post-commit` re-runs AST extraction on the code files that
  changed, and `post-checkout` rebuilds on a branch switch. Both skip during
  rebase/merge/cherry-pick, and both are code-only. **Doc changes are not covered** — run
  `graphify update .` after editing markdown, or the graph will confidently describe docs
  that no longer say that.

A stale graph is worse than no graph. If what it tells you contradicts the source, the source
wins — and rebuild.

## Tool-specific notes

Everything above applies to every agent. Only these lines don't:

- **Claude Code** reads `CLAUDE.md`, which points here. It may load plugins listed in
  `.claude/settings.json`, honours Bash permission rules in
  `.claude/settings.local.json` (a denied `git push` is that file, not anything in the
  repo), and has `.claude/launch.json` defining a static-server debug config. Its
  `verify` skill at `.claude/skills/verify/` is a pointer to `VERIFY.md`.
  `.claude/settings.json` also carries two graphify `PreToolUse` hooks that inject a
  "query the graph first" reminder before `Read`/`Glob`/`Grep`/`Bash`. They are nudges
  only — nothing is blocked — and they stay silent when no graph exists. They shell out
  to a bare `graphify` rather than an absolute path, so the tracked file stays portable;
  on a machine without the CLI the hook just errors harmlessly. The `/graphify` skill
  itself is **not** vendored here — it comes from the user-level install
  (`uv tool install graphifyy && graphify install`), same as the CLI it depends on.
- **Codex** reads this file directly. The graphify section above applies to it too, but
  the `PreToolUse` hooks are Claude-Code-only; nothing reminds Codex, so it has to
  remember on its own.

Neither tool's config directory should become the home of a project instruction — see
§"Working in this repo" above.
