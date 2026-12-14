# Deploying

Two independent deploys, both triggered by pushing to `main`:

| What | How | Trigger |
|------|-----|---------|
| The three HTML pages (`index/map/teams`) | GitHub Pages serves the repo root | every push to `main` (nothing to build) |
| `Code.gs` (the Apps Script Web App) | `.github/workflows/deploy-appsscript.yml` via `clasp` | pushes to `main` that change `Code.gs` or `appsscript.json` |

The Apps Script workflow runs `clasp push` then **redeploys the existing
deployment in place** (`clasp deploy -i <deploymentId>`). That bumps the version
but keeps the same `/exec` URL the HTML pages are hard-coded against. It never
creates a *new* deployment (that would change the URL and break the frontend).

You can still deploy by hand at any time — paste `Code.gs` into the editor and
redeploy — the Action just automates it.

## One-time setup (do this once)

### 1. Add two GitHub repo secrets

Settings ▸ Secrets and variables ▸ Actions ▸ **New repository secret**:

- **`SCRIPT_ID`** — the Apps Script *project* ID. In the script editor open
  **Project Settings** (gear icon) ▸ "IDs", or copy it from the editor URL:
  `https://script.google.com/.../projects/`**`<SCRIPT_ID>`**`/edit`.
- **`CLASPRC_JSON`** — your clasp login credentials. Generate locally:

  ```bash
  npm install -g @google/clasp@2.4.2
  clasp login
  ```

  Then paste the **entire contents** of the file it created:
  - Windows: `C:\Users\Quincy\.clasprc.json`
  - macOS/Linux: `~/.clasprc.json`

  (This holds an OAuth refresh token for the Google account that owns the Sheet
  + script. Treat it like a password — it only lives in the GitHub secret.)

The deployment ID is **not** a secret — it is already public in the client HTML
(the segment between `/s/` and `/exec`) and is set as `DEPLOYMENT_ID` directly in
the workflow.

### 2. (Recommended) Replace `appsscript.json` with the real one

`appsscript.json` in this repo is a sensible default. To guarantee CI doesn't
drift from the project's actual manifest (timezone, web-app access, OAuth
scopes), pull the real one once — **clone into a throwaway folder so it can't
clobber your local `Code.gs`:**

```bash
clasp clone <SCRIPT_ID> --rootDir /tmp/gas
cp /tmp/gas/appsscript.json ./appsscript.json
git add appsscript.json && git commit -m "Use the project's real Apps Script manifest"
```

## Google Maps Platform key (one-time setup)

The 🧭 Optimize route feature (`js/route.js`) makes two kinds of Google Maps
Platform calls straight from the phone with the key in `js/config.js`
(`GMAPS_API_KEY`):

- **Geocoding API** — one forward geocode per *new* order (pins are cached on
  the order). Free tier: 10,000 calls/month.
- **Routes API `computeRouteMatrix`** — the road-distance matrix each optimize
  run solves on, billed per **element** (origins × destinations: a 25-stop day
  with a home pin ≈ 26² = 676 elements per run). Free tier: 10,000
  elements/month. When the matrix can't be fetched (offline, quota, budget
  spent) the solve falls back to straight-line distances and the toast says so
  — the route is still good, just blind to rivers/detours.

Setup, with the guardrails that keep it at $0:

1. **Create a project** at [console.cloud.google.com](https://console.cloud.google.com)
   (e.g. `meter-log`) — use the same Google account that owns the Sheet.
2. **Enable billing** on the project (Google requires a card on file even for
   free-tier use; the steps below guarantee it's never charged).
3. **APIs & Services ▸ Library** — enable the **Geocoding API** and the
   **Routes API**. Enable *nothing else* (no Maps JavaScript or Places): an
   API that isn't enabled can't bill.
4. **APIs & Services ▸ Credentials ▸ Create credentials ▸ API key**, then
   click the new key and restrict it:
   - **Application restrictions — leave on "None".** Counter-intuitive but
     load-bearing: the Geocoding **web service** endpoint the app calls
     categorically rejects referrer-restricted keys — every lookup returns
     `REQUEST_DENIED — API keys with referer restrictions cannot be used with
     this API`, no matter what referrer is sent — so a Websites restriction
     bricks all geocoding (the Routes API would accept it; the geocoder
     won't). The API restriction below plus the quota caps are what actually
     bound the spend. (The stricter alternative is two keys — a
     website-restricted one for Routes and an unrestricted one for Geocoding —
     but with both APIs capped it buys little.)
   - **API restrictions ▸ Restrict key** — tick only **Geocoding API** and
     **Routes API**.
5. **Cap the geocoding quota:** APIs & Services ▸ Geocoding API ▸
   **Quotas & System Limits** — edit *Requests per day* down to **300**
   (300 × 31 = 9,300 < the 10,000 free calls/month). Past the cap, lookups
   return `OVER_QUERY_LIMIT`; the app treats that as a miss, the order parks
   with 📍?, and re-optimizing the next day picks it up — degraded, never
   billed.
6. **The matrix budget lives in the app**, not the console (the Routes API has
   no daily element cap to set): `MATRIX_FREE_ELEMENTS` in `js/route.js`
   (9,000) is each device's monthly element allowance, tracked in
   localStorage; a run that would exceed it solves on straight-line instead.
   **This is per device** — if several installers optimize daily on one
   billing account, lower the constant to (10,000 ÷ devices) or accept that
   heavy months bill ~US$5 per extra 1,000 elements.
7. **Billing ▸ Budgets & alerts** — create a **$1 budget** with an email alert
   as a belt-and-suspenders tripwire (with several devices this, not the
   client budget, is the real account-wide guard).
8. Paste the key into `js/config.js` as `GMAPS_API_KEY` and push.

For a free, hosted fallback when this key is rejected/over-quota or the matrix
is unavailable, also set up ORS — see §"OpenRouteService backup".

Costs scale with *new orders* (geocoding) and *optimize runs* (matrix
elements) — re-optimizing an already-pinned list re-bills only the matrix,
never the geocodes.

If every optimize run still ends in a straight-line toast after the key is in
place, see "the optimize toast says straight-line" under Troubleshooting — the
toast names the concrete cause.

## Desktop planner + local OSRM (one-time setup)

`planner.html` is the office-side planning app: pick an installer, load/paste
their orders, optimize, review the numbered route on the map, ⇪ Upload — the
installer then just taps ⇩ Download on the phone and drives the finished
route. Its road distances come from **OSRM running on your own PC** — free and
unmetered — so the only Google spend from planning is one geocode per *new*
address (pins upload with the list and are never re-billed). The planner
automatically tries local Nominatim at `http://localhost:8080`; a custom
Geocoder server URL is saved per browser. If OSRM is down the planner uses the
ORS matrix backup, then straight-line, and says which source actually ran — it
never silently falls into the billable Google road matrix.

Install the planner as a Windows app: open `planner.html` on the deployed
site in Chrome/Edge ▸ ⋮ menu ▸ **Cast, save and share ▸ Install page as
app** (or *More tools ▸ Create shortcut… ▸ Open as window*) — own window,
Start-menu icon, auto-updates on every push.

Set up OSRM once (Windows, ~20 minutes, mostly download time):

1. Install **Docker Desktop** (WSL2 backend, the default).
2. Make a data folder and download the Ontario road network into it:
   <https://download.geofabrik.de/north-america/canada/ontario-latest.osm.pbf>
   **On this machine that folder is `D:\osrm`** — the rest of this document, the
   OSRM and Nominatim mounts, and `roadpack-server.mjs --data` all assume it.
   Pick a different one and change it everywhere; a `--data` pointing at a folder
   that doesn't exist is silent until a district build fails.
   (~1.5 GB; re-download every few months if you want new roads).
3. Preprocess it (one-time per download; a few minutes on a fast machine):

   ```powershell
   cd D:\osrm
   docker run -t -v ${PWD}:/data osrm/osrm-backend osrm-extract -p /opt/car.lua /data/ontario-latest.osm.pbf
   docker run -t -v ${PWD}:/data osrm/osrm-backend osrm-contract /data/ontario-latest.osrm
   ```

4. Serve it (survives reboots via `--restart`):

   ```powershell
   docker run -d --restart unless-stopped -p 5000:5000 -v ${PWD}:/data osrm/osrm-backend osrm-routed --algorithm ch --max-table-size 1000 /data/ontario-latest.osrm
   ```

   **The run flag must match how you preprocessed**, and OSRM has two pipelines:
   `osrm-contract` (step 3 above) writes `<base>.osrm.hsgr` and pairs with
   `--algorithm ch`; `osrm-partition` + `osrm-customize` writes `.partition`,
   `.cells`, `.cell_metrics` and `.mldgr`, and pairs with `--algorithm mld`.
   Mismatch them and the container starts, fails to load the graph and exits
   seconds later — `docker ps` shows nothing, and the reason is only in
   `docker logs osrm-ontario`. The data currently in `D:\osrm` on this machine is
   **MLD** (there is no `.hsgr`), so it is served with `--algorithm mld`.

5. Smoke test — should print a `distances` matrix:

   ```powershell
   curl "http://localhost:5000/table/v1/driving/-79.37,45.05;-79.31,45.11?annotations=distance"
   ```

The planner's OSRM field defaults to `http://localhost:5000` (Chrome/Edge
allow an HTTPS page to call localhost, so no TLS setup is needed). If the
browser console ever shows a CORS error from OSRM, front it with a one-line
proxy (e.g. Caddy: `caddy reverse-proxy --from :5001 --to :5000` plus a CORS
header) — recent osrm-backend builds send `Access-Control-Allow-Origin: *`
out of the box, so this is unlikely.

The planner's Geocoder server defaults automatically to
`http://localhost:8080`; replace it only to save a custom local Nominatim URL.
Fresh lookups use Nominatim first, then Google (`GMAPS_API_KEY`), then ORS;
saved pins are reused without lookup.

The **OSRM** and **Nominatim** badges are readiness checks, not Docker-status
lights. They probe the OSRM `table/v1/driving/...` endpoint and Nominatim
`/status?format=json` endpoint with a 4-second timeout. A badge is online only
after a usable HTTP response with the expected JSON; a running container that
cannot answer the browser probe remains offline. Before Optimize, the
confirmation describes cached versus new addresses and the available fallback
chain. Afterward, the Last optimization card persists the actual geocoder
counts plus Matrix/straight-line provider and fallback reason in that browser.

## Local geocoding — Nominatim (automatic, zero-API planning)

With OSRM the road matrix is free, but each *new* address still costs one Google
geocode. Run **Nominatim** — a self-hosted geocoder over the **same Ontario
`.pbf`** you already downloaded for OSRM — and a normal planning run makes **no
external API call at all** (Google/ORS stay wired up as an automatic fallback
for the rural addresses OSM's map doesn't cover). OSRM can't geocode; Nominatim
is a separate container.

Set it up once (Docker, ~1–2 h — mostly the one-time import; several GB DB):

1. Import the same `.pbf` (`IMPORT_STYLE=address` keeps it geocoder-only → a
   smaller DB and a faster import). This runs the import, then serves on 8080:

   ```powershell
   # -v mounts the SAME folder that holds your OSRM .pbf (D:\osrm here).
   docker run -it --shm-size=1g `
     -e PBF_PATH=/nominatim/data/ontario-latest.osm.pbf `
     -e IMPORT_STYLE=address `
     -e NOMINATIM_PASSWORD=changeme `
     -v D:\osrm:/nominatim/data `
     -p 8080:8080 --name nominatim mediagis/nominatim:4.4
   ```

   (Re-running `docker start nominatim` after a reboot reuses the imported DB —
   no re-import. Add `--restart unless-stopped` on first run to auto-start.)

2. Smoke test — should return a JSON array with `lat`/`lon`:

   ```powershell
   curl "http://localhost:8080/search?q=120+Depot+Rd,+Bracebridge,+ON&format=json"
   ```

3. The planner uses `http://localhost:8080` automatically. Change the
   **Geocoder server** field only for a custom saved URL. Optimize — lookups now
   hit localhost, not
   `maps.googleapis.com`. If a run couldn't resolve some addresses locally the
   toast notes "some addresses used a fallback geocoder"; a genuinely bad
   address still parks (📍?) for a manual fix.

The mediagis image sends `Access-Control-Allow-Origin: *`, so the HTTPS→
localhost call works like OSRM's; if the console ever shows a CORS error, front
it with the same one-line Caddy proxy noted for OSRM above.

## Cloning the local servers to another PC (SSD bundle)

Setting OSRM + Nominatim up from scratch means a big map download and a
~hour-long Nominatim import. To stand a **second** PC up in minutes instead,
copy the already-built data on an SSD. Two `scripts/` helpers do it:

- **`scripts/export-geo-bundle.ps1`** (run on the working PC) writes a
  self-contained bundle folder:
  - OSRM's preprocessed `*.osrm*` files — the finished graph, portable as-is —
    plus the `osrm/osrm-backend` image saved to a tar.
  - Nominatim's imported DB lives *inside* its container, so the script
    `docker commit`s the (cleanly stopped) container into a `nominatim-ontario`
    image and `docker save`s it. That image carries the `import-finished`
    marker, so on the target it **skips the import and just serves**.

  ```powershell
  cd <repo>\scripts
  .\export-geo-bundle.ps1 -Dest Q:\geo-bundle   # Q: = the SSD
  ```

  (Defaults assume the data is `D:\osrm\ontario-260721.osrm*`; override with
  `-OsrmData` / `-OsrmBase`.) Copy the whole `geo-bundle` folder to the SSD.

- **`scripts/setup-geo-on-new-pc.ps1`** (run from the bundle folder on the SSD,
  in an **Admin** PowerShell) installs Docker Desktop via `winget` if missing,
  `docker load`s both images, copies the OSRM files to a local disk, and starts
  both containers on 5000 / 8080 — no download, no import.

  ```powershell
  Set-ExecutionPolicy -Scope Process Bypass -Force   # if scripts are blocked
  .\setup-geo-on-new-pc.ps1
  ```

  If Docker wasn't installed it installs it and stops — launch Docker Desktop
  once (accept the WSL2 update / reboot if asked), then re-run. The images load
  from local Docker storage (Postgres won't run off an exFAT SSD), so the copy
  is a one-time few-minute local read, not a re-import.

  It picks the OSRM algorithm by testing for `<base>.osrm.hsgr` rather than
  assuming `ch` (see the pairing rule above), names the containers
  `osrm-ontario` and `nominatim` so a re-run can replace them, and polls both
  endpoints before reporting success instead of trusting `docker run`. On an
  ARM64 host it first builds `arm64-patch\` into a variant image, because the
  amd64 Nominatim's apache2 dies under QEMU emulation.

Re-run the export whenever you refresh the Ontario map (new `.pbf` → re-run the
OSRM preprocess + the Nominatim import once on the primary PC, then re-export).

**The same bundle is the recovery path when Docker is wiped on the PC that
already worked.** A `docker system prune -a`, a Docker Desktop *Reset to factory
defaults*, or deleting the `docker-desktop` WSL distro takes both images with it,
and Nominatim's imported DB lives *inside* its image — so it does not survive and
cannot be restarted, only reloaded. The planner's own files are never involved;
the symptom is both readiness badges going offline while `git status` is clean.
`D:\osrm` is untouched by any of that, so point the script at the graph already
there instead of copying a second set to `C:\osrm`:

```powershell
F:\geo-bundle\setup-geo-on-new-pc.ps1 -Bundle F:\geo-bundle -OsrmData D:\osrm
```

With Docker already installed and its engine running, this needs no elevation.
Check `netstat -ano | findstr :5000` first if OSRM comes back unreachable — an
unrelated app holding that port answers the probe with a bare 404, which reads as
"offline" on the badge and blocks the container from binding.

**A `did not answer within … s` warning at the end is not proof of failure.** On a
restore the 5.3 GB `docker load` and the OSRM data copy saturate the disk, and
loading the MLD graph can outrun the script's 180 s / 600 s waits while both
containers are in fact healthy. `docker ps` showing them `Up`, plus OSRM's log
line `running and waiting for requests`, is the real signal — re-probe both
endpoints by hand before concluding anything is broken.

## Offline road maps for the phone (district packs)

Everything above puts road distances on the **desktop planner**. This puts them on
the **phone**, with no signal and no API spend: a district's drivable road network
*and its addresses* are distilled into a few-MB binary the crew downloads once from
Settings ▸ **Offline road map**. `js/roadgraph.js` then both routes and geocodes on
it directly. See ARCHITECTURE.md §"Offline road maps" for what's inside a pack.

### The easy way: build it from the planner

Run the helper service on the planning PC and the planner page grows a **Districts**
panel — draw a rectangle over the crew's work area, name it, Build, Publish. No
coordinates to type.

```powershell
node tools/roadpack-server.mjs --data D:\osrm
```

`--data` is the folder holding your `ontario-latest.osm.pbf` — the same one already
mounted into the OSRM and Nominatim containers. The `.pbf` is auto-detected.

Run the helper from your normal Windows account. An agent sandbox can reach the
helper's web port but deny its access to Docker, even while Docker Desktop is open
and healthy. If the panel reports a permission error, stop that helper and rerun
the command above in your own PowerShell window (agents must use their approved
unsandboxed launch). Check `http://127.0.0.1:8790/status`: `docker` should be `true`
and `pbfBbox` should contain coordinates. The latter confirms osmium can actually
read the extract through Docker. Refresh the planner after restarting the helper.

Leave it running and open `planner.html`. The panel appears only while the service
is up, and **Build** stays disabled — with the reason both on hover and spelled out
under the district list — unless Docker Desktop is running (Docker is what runs
`osmium`) *and* `--data` names a folder that actually holds an `.osm.pbf`.

A build takes minutes, so it shows a **progress bar** with the phase it is on and the
time elapsed. The first phase — clipping the district out of the province — is most of
that wait whatever size the district is, because it scans the whole extract; the bar
sits at 0% through it on purpose (it counts finished work) while the moving stripes
show it is running.

Draw wherever you like: the rectangle is **trimmed to where the extract actually has
data**, and one dragged completely off the province is refused before any work starts
rather than after a minute of clipping.

Each district in the list carries two more actions:

- **⊕ Extend** — draw another rectangle and the district is rebuilt over both, keeping
  its id and name. Use it when a crew's area grew. If the two areas are far apart the
  panel warns: a district is a single rectangle, so joining opposite corners clips all
  the empty land between them. Build a second district instead — phones hold several
  and pick whichever covers the day being routed.
- **✕** — deletes the district from `maps/`. Phones stop being offered it once you
  Publish; a phone that already downloaded it **keeps working with the copy it has**.

**Publish is a separate button on purpose.** Build writes `maps/` locally; Publish
commits and pushes it to `main` — which redeploys the whole app — so it asks first.
Publish also ships **removals** and **extends**, not just new districts. Phones can
only download a district after it is published, because they fetch it from GitHub
Pages, not from the office PC. An extended district keeps its id, so the phone's
Settings list marks it **↻** instead of ✓ — that is the crew's cue to download it
again and pick up the bigger map.

The service binds to `127.0.0.1` only. Don't expose it: it runs Docker and git.

### The manual way

Same result, from PowerShell. Build from the **same Ontario `.pbf`** already
downloaded for OSRM — `osmium` in Docker, then one Node script:

```powershell
# 1. Clip to the district. --bbox is minLng,minLat,maxLng,maxLat.
docker run --rm -v D:\osrm:/data iboates/osmium:1.19.0 `
  extract -b -79.4,44.2,-78.0,45.0 /data/ontario-latest.osm.pbf `
  -o /data/district.osm.pbf --overwrite

# 2. Keep only ways that could be roads (drops ~90% of the file).
docker run --rm -v D:\osrm:/data iboates/osmium:1.19.0 `
  tags-filter /data/district.osm.pbf w/highway `
  -o /data/district-roads.osm.pbf --overwrite

# 3. Export one GeoJSON Feature per line — what lets the builder stream it.
docker run --rm -v D:\osrm:/data iboates/osmium:1.19.0 `
  export /data/district-roads.osm.pbf -f geojsonseq `
  -o /data/district-roads.geojsonseq --overwrite

# 4. The same two steps again for addresses (this is what gives the phone
#    offline geocoding). Skip these for a roads-only pack.
docker run --rm -v D:\osrm:/data iboates/osmium:1.19.0 `
  tags-filter /data/district.osm.pbf n/addr:housenumber w/addr:housenumber `
  -o /data/district-addr.osm.pbf --overwrite
docker run --rm -v D:\osrm:/data iboates/osmium:1.19.0 `
  export /data/district-addr.osm.pbf -f geojsonseq `
  -o /data/district-addr.geojsonseq --overwrite
```

**There is no official osmium container.** `osmcode` publishes none, so the
`ghcr.io/osmcode/osmium-tool` these commands used to name never existed and every
build failed with `denied` from the registry before osmium ran. `iboates/osmium`
is the maintained community build; **its `ENTRYPOINT` is already `osmium`**, which
is why the commands above start at the subcommand (`extract`, not `osmium
extract`). Swapping in another image means checking that first.

```powershell
node tools/build-roadpack.mjs --in D:\osrm\district-roads.geojsonseq `
  --addr D:\osrm\district-addr.geojsonseq `
  --id kawartha --name "Kawartha Lakes" --bbox -79.4,44.2,-78.0,45.0
```

`--addr` is optional. Without it you get a valid pack that routes but does not
geocode, and new addresses keep needing signal.

**Pass the same `--bbox` to the builder as to `osmium extract`** — it becomes the
pack's coverage box, and `optimizeRoute` only routes locally when the pack covers
≥80% of a run's stops.

The script writes `maps/<id>.pack` and updates `maps/index.json` (the catalogue the
phone's district picker reads). **Commit and push both** — GitHub Pages serves them
like every other file, so that's the whole deploy. Expect a few MB for a ~150 km
district; the builder warns past 30 MB, which is the point to use a tighter bbox.

Two things worth knowing before you rebuild casually:

- Every rebuild adds another multi-megabyte blob to git history, permanently.
  Rebuild when the roads actually change, not on a schedule.
- Packs are deliberately **not** in `sw.js`'s `SHELL`. ⟳ Force update from GitHub
  re-fetches the entire shell, and packs there would make a routine app update a
  many-megabyte download on boat signal. They live in IndexedDB and survive it.

Accuracy: distances land within a few percent of OSRM. The graph has no turn
restrictions or turn penalties, so durations drift a little more — the planner's
real OSRM stays the better source where it's available, and `optimizeRoute` keeps
using it there (a pack never overrides `osrmUrl`).

## OpenRouteService backup (optional)

`js/route.js` falls back to **OpenRouteService** (ORS) — a free, hosted OSM
service — whenever a Google/OSRM primary comes up empty, so a rejected Google
key or a matrix outage still produces a real route instead of parked orders and
straight lines. It backs up **both** lookups:

- **Geocoding:** **offline district pack (phone, when it has the street)** →
  (local Nominatim, planner only, if configured →) Google →
  **ORS** → park. A `REQUEST_DENIED`/over-quota Google key (or a plain miss)
  retries the address on ORS before parking it. A pack that doesn't know the
  street falls through to the rest of the ladder. That is the planner and the
  Settings home pin. **The phone's Optimize asks Google first on both presses**
  (since 2026-12-01): Google → offline district pack → ORS (**hold only**; a tap
  never reaches ORS) → park. Google's daily geocoding cap is shared by every
  phone; once it is spent, or with no signal, the pack answers and the toast says
  so. A Google "no match" is remembered on the order for the day, so an address
  nobody can place costs one lookup a day, not one per press.
- **Road matrix:** **offline district pack (phone, when one covers the run)** →
  Google Routes (phone) / local OSRM (planner) → **ORS** →
  straight-line. ORS's hosted matrix is one free call, capped at ~3,500
  location-pairs (≈ **59 stops**) — a bigger list skips ORS and solves
  straight-line. With a pack downloaded the phone never reaches the billable
  Google rung at all.

When ORS carries a run, the optimize toast says so (e.g. "roads via
OpenRouteService backup"); a Google-key rejection that ORS rescued no longer
raises the "check the Google key" warning.

Setup (2 minutes, free, no card):

1. Sign up at [openrouteservice.org](https://openrouteservice.org/dev/#/signup)
   (HeiGIT account) and request a **free token** (the "standard" plan).
2. Paste it into `js/config.js` as `ORS_API_KEY` and push. Leave it `''` to
   disable the fallback entirely.

ORS is **backup-only**, so its volume is a small fraction of the generous free
quota even on a heavy day — it's only hit when Google/OSRM already failed. Same
public-client-key tradeoff as the keys above (client source on a public Pages
site — a private repo still serves its Pages files to anyone; the key's quota cap
is the real protection).

## After a schema change

When tabs/columns change you still need to run `setupSheets()` once from the
editor (see CLAUDE.md). The Action only pushes code + redeploys; it does not run
functions.

**Per-installer metrics (`InstallerMetrics` tab + `Worklist.day` column).**
After deploying this change: (1) **if an `InstallerMetrics` tab already exists
from an earlier build, delete it first** — the tab's columns changed (each metric
is now stored three ways: combined + `boat*` + `land*`), and `setupSheets()` is
additive so it won't reshape an existing tab. The `Worklist` `day` column is
additive and unaffected. (2) run `setupSheets()` once — it (re)creates the
`InstallerMetrics` tab and ensures the `Worklist` `day` column (existing data
untouched); (3) run `backfillInstallerMetrics()` once to populate every active
installer's row from all past `Tracker`/`Days`/`Stops`. From then on each
end-of-day close refreshes that installer's row automatically (idempotent — a
re-close never double-counts), so no trigger is needed.

**Timed appointments + locked route slots.** After deploying this change, run
`setupSheets()` once. It appends the appointment/lock/scheduled fields to
`Worklist`, appends the recent-30-workday pace fields to `InstallerMetrics`, and
creates `WorklistPlans`. It also repairs those recent-30 minute columns, so
existing numeric values no longer render as 1900 dates. Existing rows remain
intact: this repair needs no deletion and no backfill.

**`InstallerMetrics` numbers showing as dates (the measured-dwell block).** If any
metric column reads as a 1900-something date instead of a number — `onSiteMin`,
`extraMeterMin` and `travelMinPerKm` all shipped that way — **run `setupSheets()`
once and the whole tab is repaired.** No deletion, no backfill: the stored values
were always correct numbers, only the number format was wrong. A column appended
to a live sheet inherits the format of the one it lands beside, and on this tab
that neighbour is `updated`, a datetime. The repair now covers **every** column
except the three real dates (`firstDay`, `lastDay`, `updated`), so the next
appended block is fixed on arrival rather than shipping broken.

Worth knowing why it mattered: `getValues()` returns a **Date** for a
date-formatted cell, so `?action=installerMetrics` was serving
`"1900-01-27T05:00:00.000Z"` where the phone expected `28`. `js/route-dwell.js`
does `Number(opts.onSiteMin)`, got `NaN`, and fell back to the old `pace − 10`
guess — no error, no wrong number on screen, just a measured model that never
applied. Check it with
`?action=installerMetrics&hNumber=<H…>&workType=land`: `onSiteMin` must come back
as a bare number.

## Troubleshooting

- **Workflow fails at "Write clasp auth"** — a secret is missing/empty.
- **`clasp push` fails with an auth error** — the `CLASPRC_JSON` token expired;
  re-run `clasp login` locally and update the secret.
- **The `/exec` URL changed** — someone created a new deployment instead of
  redeploying. Put the old deployment's ID back, or update `DEPLOYMENT_ID` in the
  workflow **and** `WEB_APP_URL` in all three HTML files to match.
- **Every phone says it can't reach the server, and `/exec` returns Google's
  HTML "Access Denied — You need access" page (HTTP 403)** — the wall is
  upstream of `doGet`, so the token and `Code.gs` are not suspects. If nothing
  changed in git, suspect a **revoked authorization**: the web app runs
  `executeAs: USER_DEPLOYING`, and Google can silently revoke that grant (it
  happened overnight on 2026-08-14 — no email, no console warning, and the
  same revocation kills the 3am export trigger, so a missing
  `Nightly sheet export` commit brackets the outage window). **Test and fix in
  one step:** the owner opens the `/exec` URL in a signed-in browser — a
  consent screen confirms it; granting restores service instantly. A redeploy
  does *not* fix this (proven: a successful `clasp deploy` with the manifest's
  `ANYONE_ANONYMOUS` left the 403 in place). During the outage the phones'
  queues hold all field work — tell the crew to keep logging and **never**
  clear site data. See `changelog/2026-08-14.md`.
- **The optimize toast says "straight-line (…)" or "lookups failed: …" even
  though the key is set** — the toast names the cause; the full Google
  response is in the browser console (`console.warn`).
  - `REQUEST_DENIED` on lookups, and the console says *"API keys with referer
    restrictions cannot be used with this API"*: the key has a **Websites**
    application restriction, which the Geocoding web service categorically
    rejects (every address lookup fails, all orders park). Fix: key ▸
    **Application restrictions ▸ None** — the API restriction + quota caps
    are the guard (see §"Google Maps Platform key" step 4).
  - `REQUEST_DENIED` / `PERMISSION_DENIED` otherwise: check that **both** the
    Geocoding API *and* the Routes API are enabled on the key's project
    **and** ticked in the key's **API restrictions**. A key with only
    Geocoding enabled geocodes fine but every matrix call is rejected —
    permanent straight-line routes that look like the key "isn't helping".
    Seen 2026-11-23: every Routes call answered `403 PERMISSION_DENIED —
    Permission denied on the service.` (reason `ACCESS_DENIED`, service
    `routes.googleapis.com`) while a geocode on the same key returned `OK`.
    The cause was the first one: the Routes API was not enabled on the project
    (Library ▸ Routes API ▸ Enable fixed it). A valid key gets this same answer
    from any API the project has not enabled, so it says nothing about billing.
  - `OVER_QUERY_LIMIT` / `monthly road-data budget spent`: the $0 guardrails
    (daily geocode cap, `MATRIX_FREE_ELEMENTS`) working as designed — routes
    go straight-line until the quota/month resets.
  - `network error` / `offline`: no path to Google at all (signal, firewall).
  - No straight-line note at all, just "N parked": geocoding failed before
    routing ever started — with fewer than two pinned orders there is no
    route to solve, straight-line or otherwise. Fix the lookups first.
  - **Setting `ORS_API_KEY`** (§"OpenRouteService backup") sidesteps most of the
    above: a rejected Google key then falls to ORS instead of parking, and the
    toast reads "…via OpenRouteService backup". If ORS is *also* failing, the
    reason after `· ORS` names it (e.g. 403 = bad ORS token).

## Hourly dispatch-average refresh (one-time setup)

`avgDispatchTime()` (the global dispatch request↔install match + the `Metrics`
average) no longer runs inside `endOfDay` — with the whole crew closing at
quitting time it was the longest hold on the write lock. It now runs from an
hourly time trigger:

- **Install the trigger:** in the editor, run `createAvgDispatchTrigger()` once.
  Safe to re-run (it de-dupes its own trigger). Without it, matched `Dispatch`
  rows and the `Metrics` average simply stop refreshing — same-day dispatch
  suggestions at end-of-day still work (they're computed live from raw
  `Dispatch` rows), but the map's "avg dispatch downtime" tile and the
  cross-day/fallback estimates go stale.

## Nightly auto-close of forgotten days (one-time setup)

`autoCloseOpenDays()` closes every past day that has logged stops and no `Tracker`
row. The Tracker note reads "Auto-closed (not closed out on the phone)". The same run
rebuilds a closed day from the last 7 days whose stops synced after the close. See
AGENTS.md §"Forgotten days close themselves".

- **Backfill:** in the editor, run `autoCloseOpenDays()`. It stops starting new days
  after 4 minutes, so re-run it until the execution log says `remaining 0`.
- **Install the trigger:** run `createAutoCloseTrigger()` once. It fires
  `autoCloseOpenDaysJob` between 00:00 and 01:00 Toronto every night, and is safe to re-run
  (it de-dupes its own trigger).

**Merging a duplicated employee** is also editor-run: `mergeEmployees(keepH, dropH)`,
or a no-argument wrapper like `mergeJosueVasquez()` (the editor can't pass arguments).
Run a merge **before** the backfill. `hOfName` picks the first Employees row with the
name, so backfilled days would otherwise be tied to the number being dropped.

## Nightly Sheet → Markdown export (one-time setup)

`exportSheetToGithub()` (in `Code.gs`) snapshots every sheet tab into `data/*.md`
on `main` of a **separate private repo**, `QuincyO/meter-log-data`, nightly.

**Never point it at `QuincyO/meter-log`.** GitHub Pages publishes that repo's tree
to the world, private or not. Until 2026-10-14 it did exactly that: ~100 nights of
every stop's GPS and the crew's home addresses sat at
`quincyo.github.io/meter-log/data/`. `githubCommitFiles` now throws if
`GITHUB_REPO` names the app repo (`EXPORT_FORBIDDEN_REPOS`), and `data/*.md` is
gitignored there.

It needs one-time manual steps in the bound Apps Script project. The code can't do
these for you:

1. **Create the private repo** `QuincyO/meter-log-data` (empty is fine; give it a
   README so `main` exists).
2. **Create a GitHub fine-grained PAT** scoped to `QuincyO/meter-log-data` with
   **Contents: Read and write**. Copy the token. Editing the old PAT's repository
   access works too.
3. **Apps Script ▸ Project Settings ▸ Script Properties**, set:
   - `GITHUB_TOKEN` = the PAT from step 2
   - `GITHUB_REPO` = `QuincyO/meter-log-data`
4. **Install the trigger:** in the editor, run `createDailyExportTrigger()` once
   (authorize when prompted). It installs a ~3am America/Toronto daily trigger
   and is safe to re-run (it de-dupes its own trigger).

To take a snapshot on demand, run `exportSheetToGithub()` from the editor — the
execution log prints the new commit SHA. The PAT is a real secret and lives only
in Script Properties, never in `Code.gs`.

## Office admin password (one-time setup)

The office pages (map/analytics, edit, teams, reports, planner) and the spine
actions behind them need an admin password. See ARCHITECTURE.md §"Auth / config".

1. **Apps Script ▸ Project Settings ▸ Script Properties**, add `ADMIN_KEY` = a long
   passphrase. It lives only there, never in `Code.gs` or `js/`, because both are
   public.
2. That's it. No redeploy is needed: `isAdmin` reads the property on every call.
   **Changing it logs every device out**: the next refused call clears the stored
   key and shows the login box again.

With `ADMIN_KEY` unset the gate **fails closed**: every office page shows the login
box and no password works. The capture page is unaffected either way. After 10
wrong passwords in 10 minutes, every admin login is refused for 10 minutes,
including the right one.

## Photo work-order bot (one-time setup)

`tools/wo-bot/bot.mjs` turns photos of the handheld's work-order list into worklist
orders: send photos to a Telegram bot, tap ✅ Send, and the installer's next
**Worklist ▸ ⇩ Download** has them (via the `WorklistInbox` tab — see AGENTS.md).
It runs on the PC with Ollama, uses long polling (nothing is exposed to the
internet), and needs no `npm install`.

1. **Create the bot:** in Telegram, message **@BotFather** ▸ `/newbot` ▸ pick a name.
   Copy the token it gives you.
2. **Configure:** copy `tools/wo-bot/config.example.json` to
   `tools/wo-bot/config.local.json` (gitignored) and set `botToken`. Leave
   `ownerUserId` as the placeholder for now.
3. **Make yourself the owner:** turn the bot on (step 7) and message it. It replies
   with your Telegram id, and its log shows the id with your name. Put that id in
   `ownerUserId`, then turn the bot off and on. This is the only time you need the
   config file. If `ownerUserId` is missing, the first `allowedUserIds` entry is
   the owner.
4. **Let people in, from Telegram:** someone who isn't allowed yet messages the bot.
   The bot tells them it has asked you, and sends you a message with an **✅ Allow**
   button. Tap it and they can use the bot straight away. The bot doesn't restart, so
   nobody's unsent batch is lost. The bot then tells them to `/link`. Only the owner
   can use these commands:
   - `/users` lists who can use the bot and whose worklist each person is linked to.
   - `/allow 123456789` lets a Telegram id in without waiting for them to message.
   - `/revoke 123456789` takes someone back out, and drops their link.

   People let in this way are saved in `tools/wo-bot/state.local.json` (gitignored).
   Ids typed into `allowedUserIds` by hand also work, but they can only be removed by
   editing the file. (Anyone can find a bot by name; this allowlist is what keeps
   strangers out.)
5. **Link:** each person sends `/link H12345` once — their employee number, checked
   against the roster. Links live in `tools/wo-bot/state.local.json` (gitignored).
6. **Reader:** the bot reads photos with Ollama's `qwen2.5vl:7b`
   (`ollama pull qwen2.5vl:7b`); change `model`/`ollamaUrl` in the config to use
   another. Ollama must be running: with it down, each photo is answered with
   "the AI reader (Ollama) didn't answer". On the owner's PC, port 11434 is the GPU
   router (scheduled task `Hermes-GpuRouter`, llama.cpp behind Ollama's API), not
   Ollama itself. The tray (step 7) starts that task when it turns the bot on, if
   `ollamaUrl` points at this PC and `/api/version` doesn't answer. It never starts
   the Ollama app, which would take the port. Turning the bot off leaves it running.
7. **Turn it on and off:** run
   `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\wo-bot\tray.ps1 -Install`
   once. It adds **Work-order bot** to the Start menu.
   - Opening the shortcut turns the bot on and puts a dot in the tray by the clock:
     green means on, grey means off. Click the dot to switch.
   - Windows 11 may tuck a new tray icon under **^**. Drag it onto the taskbar to keep
     it in view.
   - Right-click the dot for **Open log** (the bot's console, `tools/wo-bot/bot.local.log`),
     **Start with Windows** and **Quit**.
   - Don't also run `node tools/wo-bot/bot.mjs` while the dot is green. Telegram
     allows one poller per bot, and the tray stops any other copy when it turns on.

Check a photo without Telegram or the Sheet:
`node tools/wo-bot/bot.mjs --dry-run photo1.jpg photo2.jpg`.

**Orders that left the handheld.** After a ✅ Send of photos, the bot also lists the
orders on the worklist that were not in the photos. Photograph the whole list, or
everything you left out will be listed. Nothing is removed until you tap **🗑 Remove**.
- `/keep 902732` holds an order back from the removal before you tap.
- `/undo` puts back the orders you last removed, with their address and appointment.
- Removed orders leave the phone on its next **Worklist ▸ ⇩ Download**.
- A batch of typed numbers only is never compared.

The Apps Script side needs nothing: `WorklistInbox` and `WorklistRemoved` are created
on first use. (Running `setupSheets()` also creates them, with every column pinned to
text.) After a bot update, turn the tray dot off and on to load the new code.
