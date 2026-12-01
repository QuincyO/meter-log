# VERIFY.md

How to actually run this thing and watch a change work. For **any** agent — nothing here
is tool-specific. See `AGENTS.md` §"Working in this repo" for why this lives in the repo
rather than in one agent's private skill store.

There is no build step. The surface is seven static pages served over HTTP, talking to
the **live production** Apps Script spine (URL + token in `js/config.js`). That last word
is why the safety section below exists.

## 1. Unit tests

```
node --test "tests/*.test.mjs"
```

No install, no package.json — `node:test` over the pure modules (`js/route.js`,
`js/route-variants.js`, `js/route-constraints.js`, `js/compute/*`) plus assertions about
doc, CSS, and `Code.gs` schema content. Run this before every push.

Note the glob is quoted. `node --test tests/` treats the directory as a CommonJS entry
and fails with `MODULE_NOT_FOUND`.

## 2. Serve the pages

A `file://` open breaks the service worker, the ES-module imports, and every fetch, so
it must be HTTP.

**`python` on this machine is the Windows Store stub and never serves anything** — don't
reach for `python -m http.server`. Use node, and set `Content-Type` explicitly: browsers
refuse to execute ES modules served as `application/octet-stream`.

```js
// serve.mjs — run: node serve.mjs <repo-root>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const ROOT = process.argv[2];
const TYPES = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript',
  '.css':'text/css', '.json':'application/json', '.png':'image/png', '.md':'text/markdown',
  '.svg':'image/svg+xml' };
createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const rel = normalize(url === '/' ? '/index.html' : url).replace(/^[\\/]+/, '');
  try {
    const buf = await readFile(join(ROOT, rel));
    res.writeHead(200, { 'Content-Type': TYPES[extname(rel).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(8731, () => console.log('serving on 8731'));
```

Remember to stop it when you're done — a backgrounded server runs until killed.

## 3. Drive a page (headless Edge + CDP)

No Playwright installed **on the Windows dev box**. Headless Edge works.

**In an agent's Linux cloud sandbox, use Playwright instead** — that environment ships
Chromium at `/opt/pw-browsers/chromium-*/chrome-linux/chrome` (`PLAYWRIGHT_BROWSERS_PATH`
is already set) and `npm i playwright-core` into a scratch dir is enough; do **not** run
`playwright install`. Three sessions in a row wrote "couldn't launch a browser, so this is
covered by source assertions only" — it launches fine. Two things that recipe needs:

- **Block the spine at the browser, not by being careful.** One line —
  `ctx.route('**/*', r => r.request().url().startsWith('http://localhost:8731')
  ? r.continue() : r.abort())` — makes it structurally impossible to touch the production
  Sheet, which beats §4's don't-click-Save discipline.
- **Pin the clock in an `addInitScript`, before any module runs**, or a pace/ETA screen is
  untestable. `stamp()` is Toronto-pinned while the container runs UTC, so a `Date` frozen
  at 18:00 reads as **14:00** in the app — set the fake wall clock in UTC and expect the
  readouts in Toronto time. Seed `dayCache` + `worklist` straight through `indexedDB.open
  ('meterlog', 5)` (the store shapes are in `js/idb.js`), then reload so the modules pick
  them up.

**Quick smoke** — post-JS DOM in one shot:

```
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new \
  --disable-gpu --user-data-dir=<tmp> --virtual-time-budget=20000 \
  --dump-dom http://localhost:8731/<page>.html
```

The budget lets the module + spine fetches finish. The `msedge` process lingers after the
dump — run it backgrounded and kill `msedge.exe` afterwards.

**Full drive** — launch Edge with `--remote-debugging-port=9333 --headless=new
--user-data-dir=<fresh tmp>`, then talk CDP over the global `WebSocket` (node ≥ 22):
`PUT /json/new?<url>` to open a target, then `Runtime.evaluate` to click/fill/read the
DOM and `Page.captureScreenshot` for evidence. `Emulation.setDeviceMetricsOverride` sets
a phone viewport — worth doing, since the capture page is phone-first and the worklist
card action row is tight at 320 px.

## 4. Safety — this is production data

- GET actions (`roster`, `pins`, `tracker`, `day`, …) are read-only → safe.
- **Never click Save / Close / log buttons against the real spine.** They write to the
  production Sheet: Close day posts `endOfDay`, Settings Save enqueues `saveEmployee`,
  the worklist Upload posts `saveWorklist`.
- To exercise a write path, intercept it. Enable CDP `Fetch.enable` on
  `*script.google.com*` **and** `*googleusercontent.com*` (GETs 302-redirect to the
  latter) and answer every request with `Fetch.fulfillRequest`:

  ```js
  await page.send('Fetch.enable', { patterns:[
    { urlPattern:'*script.google.com*' }, { urlPattern:'*googleusercontent.com*' } ] });
  // …on each Fetch.requestPaused: capture request.postData, then fulfill with
  // {ok:true} plus an Access-Control-Allow-Origin:* header.
  ```

  This also lets you stub *reads* to force UI states — `action=tracker` → empty makes a
  day render as "open", `action=worklist` → a fixture exercises the download normalizer.
  Capturing `request.postData` on the POST is how you check an upload payload without
  ever sending one.
- A fresh Edge profile has empty `localStorage`, so `index.html` auto-opens the settings
  sheet after ~400 ms. Seed `localStorage` (`name`, `hNumber`) via `Runtime.evaluate` to
  simulate a configured installer.

## 5. Gotchas that cost real time

- **`Page.captureScreenshot` can crash the tab in headless Edge, and it hides races.**
  Listen for `Inspector.targetCrashed` (after `Inspector.enable`): a crashed tab looks
  like a page hang, because `Runtime.evaluate` just never answers. Repeated captures at
  `deviceScaleFactor:2` crashed it in most runs, with none in runs without captures. So
  run the checks with no screenshots, and take each picture in its own fresh browser.
  Screenshots also change the result: with no capture, headless paints no frames, so a
  Leaflet pan finishes late, and the delay a capture adds can hide a timing bug. It hid a
  two-lists bug on the route map on 2026-11-05. Stopping node leaves Edge running on the
  debug port, and the next run then attaches to the old browser, so stop those processes
  between runs (match `--user-data-dir` so a real Edge window is left alone).
- **The service worker will serve you stale code.** Any profile that loaded a page
  earlier keeps returning the old module/CSS from the SW cache, so a fix you just made
  looks like it did nothing — and a bug you just fixed looks like it's still there. Clear
  it before re-measuring:

  ```js
  const regs = await navigator.serviceWorker.getRegistrations();
  await Promise.all(regs.map(r => r.unregister()));
  for(const k of await caches.keys()) await caches.delete(k);
  ```

  Then reload. A fresh `--user-data-dir` works too. (The crew's version of this is
  Settings ▸ **⟳ Force update from GitHub** — see below.)
- **Verifying the force update needs a server that sends `Cache-Control`.** The button's
  whole job is bypassing the *browser HTTP cache* with `cache: 'reload'`, and the bare
  `serve.mjs` above sends no cache headers — so the bypass is untestable against it and
  the button looks like it works even if the flag were dropped. Add
  `'Cache-Control': 'public, max-age=600'` to the response headers (that's roughly what
  GitHub Pages sends), then: load the page, change a served file, confirm a plain
  `fetch()` still returns the **old** bytes, press the button, and confirm
  `caches.open('meterlog-v27').match('./js/dom.js')` now holds the **new** ones. Check at
  the same time that `localStorage` still has `name`/`hNumber` and the IndexedDB
  `worklist` row survived — preserving those is the point of the in-place design.
- **A green push is not a deployed page — check the "pages build and deployment" run.**
  GitHub Pages deploys from `main` through GitHub's built-in workflow, and its *deploy*
  job can stall on GitHub's side: the log reaches `Current status: syncing_files`, never
  leaves it, and `deploy-pages` gives up at its fixed 10-minute timeout ("Timeout
  reached, aborting!"). The site then keeps serving the previous commit, so a phone
  that pressed ⟳ Force update gets old bytes and a shipped fix looks broken. Happened
  three times running on 2026-11-09 (run 42632197937, commit `4c24a5a`) while the
  identical inputs — same `deploy-pages@v5`, same runner image, a site package within
  5 KB of the last good one — had gone live in 5 seconds on 2026-11-05. Nothing in the
  repo causes it. What to try, cheapest first: (1) a NEW commit, not a re-run — a
  re-run reuses the commit SHA as the deployment id, so a deployment GitHub has stuck
  stays stuck; (2) Settings ▸ Pages, switch the source to GitHub Actions and back to
  "Deploy from a branch" (`main`, root) to reset the site's Pages state; (3) GitHub
  Support, with the run link. Check githubstatus.com's **Pages** row, not the banner.
- **Spine changes in `Code.gs` are not live until pushed** (CI deploys from `main`). New
  GET actions error against prod during verification — check the frontend degrades
  sensibly rather than assuming the code is wrong. (`driveTracks` is gentle here: the
  spine's `doGet` fallback returns `{ok:true}` for an unknown action, so `map.js` reads
  it as an empty list and the viewer keeps working before the deploy.)
- **GPS recording is app-wide now (`js/drive-recorder.js`), not tied to the Drive screen.**
  Recording is **opt-in per day per phone**: OFF until the driver taps **▶ Start drive
  tracking** on the Drive screen (`#drive`, reached via the worklist's 🚗 Drive button —
  `document.getElementById('wlDrive').click()`; then `driveTrackBtn`). Tapping Start writes
  `localStorage['driveRecord']` = `{on, date}` (absent/stale date reads as OFF) and lights
  the top-bar **`driveChip`** on the capture page — it reads "🛰 Recording" and is tappable
  to pause/resume once armed. A phone that never taps Start records nothing (the
  two-phone double-record guard). Headless has **no geolocation**, so the leg records no
  points and is dropped on finalize — nothing is written, which is what you want against
  prod. Verify the driver-facing behavior: the card shows only the current order and
  **Advance/Back move the display without changing an order's `wlStatus`** (read the
  `worklist` IndexedDB store before/after to confirm).
- **Uploads are deferred to end of day.** Legs sit in the `driveTracks` IndexedDB store
  with `queued:false` all day; **no `saveDriveTrack` is enqueued mid-day**, only when
  **Finish day** runs (`finishAndUpload`), which enqueues every un-queued leg dated today.
  A leftover leg dated a **previous** day ships on the next app open (`recoverStale`). To
  exercise `saveDriveTrack`/`driveTracks` end-to-end, intercept the spine (§4) and either
  inject fixes via `Emulation.setGeolocationOverride` or seed the `driveTracks` IndexedDB
  store directly (a row dated yesterday should ship on reload; one dated today should not
  until Finish).
- **The house timer (Drive screen, Parked / Leaving) is driven through `localStorage`.**
  The buttons are `#driveVisitPark` and `#driveVisitLeave`, built by `js/drive.js`, not
  in `index.html`. Intercept the spine (§4) first: Leaving queues a `saveSiteVisit`.
  Three things save time. (1) A timer ended inside 30 seconds is cancelled, so to get a
  row without waiting, press Parked, then move `startMs` back in the `siteVisitOpen`
  key (`v.startMs -= 23 * 60000`) and press Leaving. (2) A second Parked press inside
  those 30 seconds does nothing, so move `startMs` back before testing "Parked at the
  next house". (3) To check the screen without the timer module, failing
  `*site-visit.js*` with CDP `Fetch` is not enough once the service worker is
  registered, because the worker fetches the file itself: also send
  `Network.setBypassServiceWorker { bypass: true }`. The row must then be absent and
  `#drivePos` still in place.
- **Driving 🧭 Optimize needs a district, a stubbed Google, and a real press.** Five
  things save time. (1) Put the district in the browser through the app's own code:
  `import('/js/roadpack.js')`, then `downloadPack((await fetchManifest())[0])`. It is
  ~74 MB from localhost and takes a few seconds. (2) Intercept with `Fetch.enable`
  pattern `*` and continue only `http://localhost:8731`, so `maps.googleapis.com`,
  `routes.googleapis.com` and `openrouteservice.org` are answered by the script and
  counted. A fulfilled answer needs `Access-Control-Allow-Origin: *`. Send
  `Network.setBypassServiceWorker { bypass: true }` first. (3) A hold is
  `Input.dispatchMouseEvent` `mousePressed`, a 2.4 s wait, then `mouseReleased` on the
  button's centre; a tap is the same with no wait. Then click `#wlStartMuster` on the
  sheet. `#wlStartAskTitle` holds the line that says which sources the run will use.
  (4) Headless has no GPS: `Browser.grantPermissions` + `Emulation.setGeolocationOverride`
  gives the gate a centre, else the run waits ~10 s on the fix. (5) "No signal" is
  `Network.emulateNetworkConditions { offline: true }`, which also sets
  `navigator.onLine`; seed two pinned orders or the offline gate refuses the tap. Find
  real addresses for the district with
  `route.geocodeOne(text, centre, null, null, null, { offlineOnly: true })` in the page.
- Find dates that actually have data via `action=pins&from=&to=` before driving date
  pickers.
- `status:"DONE"` stops never render anywhere — a day holding only DONE markers
  legitimately shows empty.
- IndexedDB is easy to seed directly for worklist work: `indexedDB.open('meterlog')`,
  then `put` into the `worklist` store. Faster and more controllable than driving the UI
  to build a list.

## 6. Getting real state off a real phone

Most reports come from a crew phone whose state you cannot see, and guessing which of
several plausible causes is live has cost this project more time than any bug in it
(see `AGENTS.md` §"Standing workflow rules"). Nearly all of that state is exportable,
so ask for it.

**The sheet — the office half.** File ▸ Download ▸ CSV on the `Worklist` tab (or the
whole workbook as `.xlsx`; the tabs are readable with `unzip` + a little XML). It gives
you every order with `wlStatus`, `order`, `day`, the saved `dayRoad`/`orderRoad`
variant, `scheduledDate`, appointments and locks. Read it **per installer** — the tab
holds everyone, keyed on `hNumber`, and mixing two crews' rows invents problems.

What it answers immediately, without a single line of code being read:

- **pending vs pinned vs done vs set-aside** — the day count is often just the list size
- `day` vs `dayRoad` — `dayRoad` is the optimizer's own output, so if the two agree the
  anchor is not the cause and the router really did produce that split
- **`scheduledDate` disagreeing with itself inside one `day` group** — always a bug;
  a day group has exactly one date
- `WorklistPlans` — the installer's saved pace/target/variant. **Confirm it wasn't
  deleted by hand before chasing a sync bug**; that has already been a red herring once.

**The phone — the local half.** The locked set, the meters/day target and the plan date
live in `localStorage`/IndexedDB and are **never synced** (only the lock's *date* rides
up, on the `WorklistPlans` row), so the sheet cannot show them. This dump is the fastest
way to get them; it needs a browser console, so it is a desktop/laptop job unless the
phone is attached to one:

```js
(async () => {
  const db  = await new Promise(r => { const q = indexedDB.open('meterlog',5); q.onsuccess = e => r(e.target.result); });
  const all = await new Promise(r => { const q = db.transaction('worklist','readonly').objectStore('worklist').getAll(); q.onsuccess = e => r(e.target.result); });
  const pend = all.filter(x => x.wlStatus !== 'done' && !x.ignored);
  console.log(JSON.stringify({
    target:   localStorage.wlTarget,
    dayLock:  localStorage.wlDayLock,          // '' = unlocked; a date = locked FOR that day
    anchor:   JSON.parse(localStorage.wlTodayAnchor || 'null'),
    planDate: localStorage.wlPlanDate,
    issue:    localStorage.wlPlanIssue,
    pack:     localStorage.roadPackActive,
    counts:   { all: all.length, pending: pend.length },
    days:     pend.reduce((m,x) => { const d = x.day || '-'; m[d] = (m[d]||0)+1; return m; }, {}),
  }, null, 2));
})()
```

**Read `dayLock` first — it decides which of two behaviours you are debugging.**

- `dayLock` equal to the plan day ⇒ **locked**, and Day 1 is `anchor.ids` intersected
  with pending, entire. `anchor.ids.length` against `days["1"]` is then the whole
  answer, and `anchor.target` says what the day was settled at whatever the box shows.
- `dayLock` blank or naming another day ⇒ **unlocked**, and Day 1 is simply whatever
  carries the lowest `day` tag. Nothing is frozen; the target re-chunks the days on the
  next Optimize or meters/day change, and a passive re-schedule holds the tags it finds.

A `dayLock` naming a day that has passed reads as unlocked and is cleared on the next
re-schedule — so a report of "my lock disappeared overnight" is the feature.

**Then reproduce against the shipped commit before changing anything** — `git stash`,
run the repro, confirm you see the reported symptom, `git stash pop`. Without that you
cannot tell a fix from a coincidence, and the two rounds where that step was skipped
both shipped a fix for the wrong cause.
