# Meter Log — User Guide

Meter Log is the crew's tool for recording every meter stop, the day's downtime, and the end-of-day paperwork. It runs in the phone's browser, works with **no signal** (everything syncs later on its own), and replaces the paper daily log with a PDF the phone builds itself.

This guide covers the whole app: the capture page the installers use in the field, and the office pages (Map & Analytics, Crew & Boat Teams, Edit & Daily Log, Reports, Audits).

---

## The pages at a glance

- **Log** (`index.html`) — the capture page. Installers use it all day: log stops, log downtime, plan a worklist, close out the day. This is the page to keep open on the phone.
- **Map & Analytics** (`map.html`) — read-only map of every logged stop plus the numbers (installs, UTIs, downtime, averages). For the office and foremen.
- **Crew & Teams** (`teams.html`) — add crew members, captains and sub foremen, and set up the boat or land crews. For the office.
- **Edit & Daily Log** (`edit.html`) — the back-office editor: fix any stop, remove or restore stops, set day times, close or re-close a day, and generate the daily-log PDF for anyone. For the office.
- **Reports** (`reports.html`) — pick a sub foreman and a date, see the whole crew's totals for that day, and close out anyone who forgot. For sub foremen and the office.
- **Audits** (`audits.html`) — one installer's work over a period or on a single day: where the day goes, the delays they logged, and the pause time between meters that nothing was logged against. Read-only. For the office.
- **My audit** (`my-audit.html`) — the same audit of your own work, on your phone. Open it from the ☰ menu on the Log page. No password.

**The office pages are password-protected.** Opening any of them shows an **Office login** box first; type the admin password and the page loads. The phone remembers it, so the other office pages open without asking again, until you tap **🔒 Log out** (bottom-left corner). After 10 wrong tries, logins pause for 10 minutes. The capture page and this guide never ask for a password.

The office pages link to each other through the dropdown in the top bar (**Log / Map / Analytics / Crew & Teams / Edit & Daily Log / Reports / Route Planner / Audits / Help**). The capture page keeps things simple for the field: its ☰ menu has **📋 Worklist**, **🗓 Recent days**, **🎛 Route tuning**, **⚙︎ Settings**, **❓ Help**, and **📊 My audit**.

---

## Getting started (one-time setup)

Do this once per phone, with signal if possible:

1. Open the app link in the phone's browser. For quickest access, add it to the home screen (browser menu → "Add to Home Screen") — it then opens full-screen like an app, even offline.
2. Tap **☰** (top right) → **⚙︎ Settings**. The "Who are you?" card opens.
3. Enter your **First name**, **Last name**, and **Employee # (H)** — the H number is your unique ID; names can repeat, H numbers can't.
4. **Sub foreman**: pick yours if you are *not* already on a team (a team's sub always wins over this setting). Picking your sub here also **adds you to that sub's crew** — a land crew is just its sub's installers. Once you're on a crew, this field locks ("Assigned with your crew").
5. **Home address** is optional too: with it set, **🧭 Optimize route** on the worklist can bend the end of each day toward home — how hard is the **Commute pull** dial on the Route tuning screen (0 ignores Home, 100 ends as close to it as it can). The hint line under the field shows the exact spot it matched — if that's the wrong town, add the town to the address and Save again.
6. Tap **Save**.

That's it. Everything you log from now on is tagged with your name and H number. If you try to log a stop before doing this, the app stops you with an "Add your name first" message and opens Settings for you.

**Keeping the app up to date.** The bottom of Settings shows which version this phone is running and when it last updated. When the office ships a change, the phone usually picks it up on its own within a load or two — but if it doesn't, tap **⟳ Force update from GitHub**. It re-downloads the app (needs signal; takes a few seconds) and reopens. It does **not** touch your details or your work: your name, H number, sub, home address, work mode, your worklist, and anything still waiting to send all stay exactly as they are, so you never have to set yourself up again. If the download fails part-way, the app keeps the version it already had and tells you.

---

## Boat or Land mode

The app opens on **Land**. If you're working off a boat, switch it: **☰ → ⚙︎ Settings → Work mode**, tap **Boat**. It saves the moment you tap — there's no Save button for it — and stays that way on this phone until you change it back, so it's a once-in-the-morning thing, not an every-day thing.

It's in Settings rather than the top bar on purpose: a stray tap in a moving truck used to be enough to put a whole day on the wrong paperwork.

What changes:

- **The colour.** Blue screens are a boat day, green screens are a land day. That's your at-a-glance check that you're set right.
- **Your end-of-day times.** Boat asks for *Departure time (left dock)* and *Returned to land*; Land asks for a plain *Start time* and *End time*.
- **Which daily log prints.** Boat days print the boat template with the travel column; land days print the per-work-order delay sheet.
- **How the office sees the day**, and which crews show on the Crew & Teams page.

Set it before you start logging. Stops you've already logged today keep the mode they were logged under — flipping partway through gives you a day that's half one and half the other. If you catch it late, switch it and tell the office.

Nothing you've already logged is affected, and old boat days still print the boat daily log when the office reprints them. The setting is per phone: it doesn't change anything for anyone else on your crew.

---

## The status pill (is my stuff synced?)

The pill in the top-left corner tells you where your logs are:

- **All synced** — everything is saved to the sheet.
- **N sending…** — the app is pushing N saved items right now.
- **Offline** / **N waiting — offline** — no signal; N items are stored safely on the phone and will send by themselves when signal returns. You don't have to do anything.
- **N stuck — tap to review** — the server kept refusing N items, so they were set aside to let everything else send. They are still on the phone.

**Tap the pill** to see the sync activity:

- **Waiting to send** — every item that hasn't reached the sheet yet, in the order it will go, named by what it is (for example "Stop · WO# 40123 · J# J1234567 · INSTALLED").
- **Running now** — anything the app is busy with, like downloading the worklist or making the PDF.
- **Recent activity** — what was sent and what happened over the last two days, newest first.

Tap any row to see every field that was sent. If something is stuck, a **Review stuck uploads** button takes you to where you can retry or discard it.

---

## Logging a stop

Every stop follows the same rhythm: pick the status, fill the fields, check the address, tap **Log stop**.

1. On "Log a stop", pick the status: **INSTALLED**, **UTI**, or **OTHER**.
2. Enter the **Work order #**.
3. If you had to request this meter from dispatch, tap **Requested?** so it shows **Requested ✓**. That's all — the waiting time is worked out automatically at end of day.
4. Fill in the fields for your status (below).
5. Check the **Address / landmark** row (see "Address and GPS" below).
6. For an installation or UTI, answer **Is the meter near gas or propane?** Tap **Yes** or **No** using your crew's usual judgment. If you can't check on a UTI, tap **Unable to verify**. The question starts blank for each order.
7. Add a **Note** if anything is worth remembering.
8. Tap **Log stop**. You'll see "Install logged ✓" / "UTI logged ✓" — or "Saved — will sync when online" if you have no signal. Both mean the stop is safe.

### INSTALLED

- **New J#** — required; the app won't log without it.
- **Old J#** — the meter you took out.
- **Meter read** — the final read off the old meter.
- Solar meter? Tap **Solar meter** and enter the **Received read** as well.
- Can't read the meter? Tap **Unreadable**, pick **Why no read?** (Missing segments / Display blank / dead / Glass fogged / obstructed / Other), and enter the Old J#.

### UTI (unable to install)

- Pick the **Reason** from the dropdown — it starts blank on purpose, and the app won't log until you choose one (No Access, Denied Access, Could Not Locate, Key Required, Unsafe Conditions, and so on; **Other** asks for a short note).
- Add the **Old J#** if you can see the meter.
- **Electrical Repair** and **Emergency Electrical Repair** are two different reasons. Pick the emergency one only for an emergency repair — it is the one counted as **EER** on the end-of-day tally.
- When you log a UTI the app copies two things, one after the other: the **work order number**, then a short **note for your supervisor** — `Work order: 1022668` on the first line and the reason on the second, followed by whatever you typed in the stop's Note (`No Access - gate locked`). The note is what pastes. The number is one step back in your keyboard's clipboard history (Gboard keeps it for an hour), ready for the install app. Wait for the "UTI note copied" message before switching apps — leave sooner and only the number is copied.

### OTHER — "we were here"

Use OTHER when you visited a spot but it's neither an install nor a UTI:

- Saw or checked a meter? Enter the **Old J#** — it's logged as a **Visit**.
- Couldn't find or confirm a meter at all? Leave Old J# blank — it's logged as **Unaccounted**.
- Add a note explaining, then **Log stop**.

There's also the one-tap **Already installed here · mark spot** button: it drops a GPS marker meaning "a new meter is already in at this spot". It doesn't count in your tallies or your daily log — it just marks the map so nobody hunts for that meter again.

### Address and GPS

- Tap **↻ Refresh GPS** at the stop to record your position and fill the address. The address is editable — fix it or type your own (a landmark is fine), and use the small **Unit** box for unit numbers.
- No signal? The stop keeps its GPS position with a blank address, and the app fills the address in by itself once you're back online. Spots you've been to before resolve even offline.
- **No GPS at all?** If the phone can't get a fix (denied or no signal), tap **Log without GPS** below the location line, then log as usual — the stop saves with a blank position (type an address so it's still findable). The toggle resets after each log, so it only affects the one stop.

### If a J number is already on another order

Tap **Log stop** and, if the **New J#** or **Old J#** you typed is already on one of your own stops from the last week, an amber card appears just above the button instead of logging. It names the number and lists the order it's already on — work order #, address, status and when it was logged — so you can see straight away which one to look at.

You get two buttons, and **nothing is thrown away either way**:

- **Go back and fix it** — closes the card and leaves everything you typed exactly where it was. Correct the J number and tap **Log stop** again.
- **Log it anyway — both stops are kept** — logs this stop as normal. Use it when the match is fine, or when you'd rather sort it out later.

The check works with no signal, and the app never deletes a stop because of a duplicate — if two really are wrong, you fix one yourself from **Today's orders** (tap the stop → **Edit** → **Save changes**).

Two things it deliberately stays quiet about, so the warning stays worth reading:

- The **same Old J#** on the **same work order** — that's a normal revisit (you logged a UTI, came back and installed the meter), so it never interrupts you.
- A **New J#** on one stop that matches an **Old J#** on another — that's just a meter you put in somewhere and later took out somewhere else.

The same warning can also turn up **after** a stop syncs, as a banner at the top of the screen — that's the office copy catching a match your phone couldn't see (a J# a crewmate logged on their own phone). The stop is already saved; the banner stays until you dismiss it with **✕**.

---

## Logging downtime

Whenever the crew loses working time, log it as it happens:

1. Tap **Add downtime** (under the Log stop button).
2. Pick the **Reason**: Next Gen, Cell Signal, Bad Weather, Warehouse, Tools / Material, Truck Issues, Assist, Urgent / EER, Lunch, Break, Misc Travel, Travel Time, or Other (Other asks what happened).
3. Enter the **Minutes**.
4. The **Work order #** is pre-filled with the order you're on (or the last one logged) — keep it if the downtime belongs to that stop, clear or change it if not. On land routes, keeping it right is what puts the delay on the correct line of the PDF.
5. Tap **Log downtime**.

You won't find "Dispatch" in the reason list — waiting on a requested meter is calculated automatically during the end-of-day review, so don't log it by hand.

Already logged the stop? You don't need this form. Open **Today's orders**, tap the order, and add the downtime (and a note) right on its card — see "Checking and fixing your logs" below.

---

## The worklist (planning your day)

Open it with **☰ → 📋 Worklist**. It's your planned route, saved on the phone — fully usable offline.

### Building the list

1. Tap **＋ Add order** and enter the **Work order #**, the address (house **No.** + **Street / landmark** — recent streets appear as tap-to-fill chips), and the **Old J#** if you know it.
2. Tap **Save order** and keep adding; **Done** closes the form.
3. **Have a whole list of work order numbers?** Hold **＋ Add order** for two seconds and a paste box opens: paste the numbers, one per line, and tap **Add orders**. Numbers already on your list are skipped, and the message tells you how many were added and how many skipped. The new orders land under **Needs address**, ready for 📝 Fill in missing addresses (below). **Or skip the typing:** photograph the work-order list on the handheld (take a few overlapping photos for a long list) and send them to the work-order bot on Telegram. It reads them and replies with the list. Check it against the handheld and tap **✅ Send**, then tap **⇩ Download** here and the orders appear under **Needs address**, lowest work-order number first. If a number is wrong, send **/remove** and the number, then type the right one to the bot. **Orders taken off your handheld:** photograph the whole list again and tap **✅ Send**. The bot lists the orders on your worklist that were not in the photos. Tap **🗑 Remove** to take them off, then **⇩ Download** here. To hold one back first, send **/keep** and its number. To put the last removal back, send **/undo**. The first time, send the bot **/link** and your employee number so it knows whose list to fill.
4. Drag the **⠿** handle to put the orders in driving order. Drag a card to the **top or bottom edge of the screen** and the list scrolls under your finger, so you can move an order all the way up a long list in one go — no more dropping it, scrolling, and picking it up again.
5. On each order: **Use →** loads it into the capture form, **🧭** opens directions in the phone's maps app — to the order's map pin or its address, whichever you've picked on the **Route tuning** screen (see *Which one does Navigate use?* below) — *and copies the address to the clipboard*, **Edit** changes it, **🚫** sets it aside, **✕** deletes it for good.

### Filling in missing addresses

When you plan from the work app's map you only get work order numbers, so a list
often starts with no addresses on it at all. Tap **📝 Fill in missing addresses**
— the button appears above the list with a count whenever something needs one —
and go through them one at a time instead of scrolling up and down:

- The **work order # is shown big at the top; tap it to copy**, so you can paste
  it straight into the work app's search to look the address up.
- Type the address (**No.** + **Street** — there's a chip for every street already
  on your list, newest first, just above the boxes; swipe inside the chips to see
  more. Pasting a whole address into the Street box works fine) and tap
  **Save & next** at the **top right**. Both stay in view with the keyboard up.
  With the keyboard down, the same **Save & next** is also under Back / Skip.
- **Units or meter details:** in the **No. / unit** box, type `14-a` for house 14,
  unit a, or `13-2` for house 13, unit 2. With `Whatever Lane` in Street, the card
  shows **14 Whatever Lane · Unit a**. Text such as `14-rear door` works too.
  The detail stays with that work order through syncing and **Use →**, so meters
  at the same address remain distinguishable. Directions and route address
  lookups use only the base address; the copied address includes the unit.
  This also works in **Add order / Edit**. Reopening restores `14-a`; remove
  `-a` to clear the unit. Put this shorthand in the number box, not Street.
- **No address at all** (equipment at the side of a road): copy the spot from your
  maps app and paste it into **Street**, like `42.933446,-81.486452`. In the
  **No. / unit** box type a dash and a name, like `-Railway Lights`. The order is
  pinned exactly there. After the next Optimize with signal the nearest address is
  filled in for you, and **Navigate still goes to the spot you typed**, not to that
  house. To remove the name, leave just `-` in the box.
- **‹ Back** and **Skip ›** move without saving. Back still reaches orders you
  already filled in, so a typo is one tap away. The last order says **Finish ✓**.
- Orders that wouldn't map (**📍 fix address**) or matched several towns
  (**⚠ pick a town**) are in the queue too — their address is filled in ready to
  edit, and the town buttons are right there, with **🗺 Map** to see them first.
- **‹ Worklist** at the top leaves whenever you want; nothing you saved is lost.

When you leave, any order **still without an address** drops to the bottom of the
list under a **Needs address** heading — it can't be routed, so it doesn't sit in
the middle of your day pretending it can. Fill it in later and it goes back into
the route on the next optimize.

### Setting an order aside

Can't do a house today — gate locked, dog out, nobody home all week? Tap **🚫** on
its card. The order drops to a greyed **Set aside** group at the bottom of the
list and is left out of the route, the day counts, the meters/day target, and
Plan mode — but it is **not deleted**. It stays on your list, uploads and
downloads with everything else, and survives the nightly clean-up (only completed
orders get cleared). Tap **↩** on the card to put it back in the route.

If you end up logging the meter anyway, the order checks itself off as normal.

For a timed visit, turn on **🔔 Timed appointment** while adding or editing the
order and choose its date and time. Use the **🔓** button on a card to lock its
current weekday and queue slot; it becomes **🔒** and cannot be dragged until
you unlock it.

An order checks itself off automatically when its work order # is actually logged.

### Optimize route

Tap **🧭 Optimize route** to put the pending orders in the best driving order for you:

- **You need your district downloaded first.** Go to Settings ▸ **Offline road map**,
  pick your district and Download it — once, on wifi. Until you do, the Optimize
  button is greyed out with a line under it telling you so, and a tap just repeats
  the message. This is deliberate: without the map the app can only measure
  straight-line distances, which puts your orders in an order that ignores rivers,
  dead ends and bridges and gives you no way of knowing it did.
- **A tap is the everyday press.** With the map downloaded it measures real roads
  on the phone — no signal needed for that part, and no cost.
- **New addresses are looked up on Google first, on a tap and on a hold.** When
  Google can't be reached (no signal, or the day's lookups are used up), has no
  match, or only finds the street and not the house, the downloaded map is asked
  instead. So a tap with no signal still works: it finds the addresses on the
  downloaded map. An order is set aside as **parked** only when neither can place
  it — fix the address (add the town, check the spelling) and optimize again. When
  the downloaded map had to stand in for Google, the message after the run says so.
  An order that already has a pin is not looked up again.
- **Holding it for two seconds** looks the road distances up over the internet
  instead of using your downloaded map. That is the one to use when the offline map
  routes you somewhere odd — it doesn't know about no-left-turns and one-way streets
  the way the online one does. It needs signal, and with none it says so and asks you
  to tap instead. It is the one press that still works before you've downloaded a
  district — but it needs signal every time, so download the map anyway. The message
  before the run always tells you which one you're about to get.

- **Each day's first ETA is when you usually reach your first stop.** The app
  takes your usual first log of the day from your last 30 workdays and subtracts
  the time that first job takes. Until it has enough of your history it uses
  **09:30**. An appointment earlier than that moves its own day earlier and is
  that day's first stop, so you arrive 20 minutes before it. Once you've logged
  your first stop today, or once that usual time has passed, today's ETAs run from
  the time it is now instead.
- **Pace (min/stop)** spaces the later ETAs. It times the route after its
  driving order is chosen; it does not tell it where you are. Pace uses your
  latest 30 land workdays when available and remains editable — it's kept as you
  type it, and **clearing the box puts your measured pace back**.
- **Time on site** is the other half of each ETA: an arrival time is the stop before
  it, plus the drive, plus however long you spend at that stop. The app works your
  on-site time out from your own history — the line under Pace tells you the number
  and where it came from — so you don't set it. Two things make it change from stop
  to stop: a **second or third meter at an address you're already parked at, or a
  house within 60 m of the stop before** is counted as the few minutes it really
  takes rather than a whole fresh stop, and a
  place the crew has repeatedly found slow gets a little longer. Each stop on the
  route view shows its own figure beside the ETA. If it's wrong for the work you're
  actually doing you can set it yourself on the **Route tuning** screen; leave that
  box empty to go back to the measured number.
- **Day 1 is picked first, and it is the day that finishes soonest from where you
  start.** Optimize takes your meters/day target's worth of stops that can be done
  quickest from your starting point — drive time and time at each meter — so a tight
  cluster goes on today and scattered stops wait. Day 2 is planned the same way from
  what's left, leaving the morning meeting location, and so on. One far-off stop can
  slide to a later day; it still gets a day.
- Every Optimize asks **"are you starting from the morning meeting location?"**
  Answer **Yes** for the usual plan — Day 1 leaves the meeting spot for the nearest
  stop and works outward. Answer **No** when you are already out in the
  field (most often after you've hit your target and want to keep going): that run
  gets one fresh phone location and makes the **nearest** meter your next stop. Later
  days still start from the meeting location, not from where you were standing.
  **Cancel** leaves the route alone. The route map shows
  that spot as your start on Day 1 until you log your next stop. Your location stays
  on this phone and is never uploaded. If location is unavailable the message says so
  and normal routing is used.
- Appointment stops are placed no later than their entered time, allowing arrival
  up to 20 minutes early. Earlier arrival is shown as waiting time, and that wait
  shifts the ETAs after it. Weekends are not route days.
- **Early and waiting always beats late.** If the only way to make an appointment is
  to drive out of your way and then sit for half an hour, that's what the route does
  — the wait is shown on the card so you can see it coming. Where the day *can* make
  the appointment comfortably it still picks the latest stop that does, so you're not
  waiting for no reason.
- If a promised time genuinely can't be reached — it's an hour's drive and the
  appointment is before you'd even get there — the stop is put as early in the day as
  possible and marked **⚠ 39m late** (or whatever the shortfall is) on its card and on
  the route view. The rest of the route still plans normally. That badge is your cue
  to call the customer or move the appointment; the app won't quietly plan you late.
- **Lock a stop to slot 1 of Day 1 to start the route there.** Optimize then builds
  Day 1 outward from it — the next stop is the one nearest to it, then the one nearest
  to that, and so on — on both the road and straight-line routes. Later days are
  planned as usual. This works even if you picked "start from where I am": the route
  still begins at the locked stop.
- **After a timed appointment or a locked stop, the route carries on from there.**
  The stops right after it are the ones nearest to it, even if they were planned for a
  later day, instead of driving you back to where you were before. The day still holds
  your Meters/day number — or, with **🔒 Work list locked** on, what's left of it after
  the meters you've already installed today.
- Locked stops keep their exact date and slot while the remaining stops optimize
  around them. If two constraints conflict, the route is left unchanged and the
  message names the affected work order.
- **When a route can't be worked out, the times you're looking at go grey and struck
  through**, and the route view says *"Times below are from an earlier route —
  re-optimize"* with the reason. They're the times from the last route that worked, so
  they're still a rough guide — but they are not what the app would plan now, and it
  will always tell you which you're looking at.

- Each address is looked up and matched **near where you are** (within the app's search radius), so "Main St" means *your* Main St, not one in another city.
- With a **Home address** in Settings and **Commute pull** above 0, each day's end bends toward home — at 100 the day ends as close to home as it can, at 0 Home is ignored and the day simply finishes where the stops run out. With no meeting location on your crew and no "start from here", whatever order is first in your list is where Day 1 grows from.
- Every card shows its state next to the WO#: a **📍 fix address** pill (couldn't be matched), a **⚠ pick a town** pill (matched more than one place), or a small **no pin** pill (not looked up yet). No pill means the order is pinned and routed. Cards show the **full address** — long ones wrap onto extra lines.
- **📍 fix address**: the order drops to the bottom — fix the address (Edit) and optimize again. If it was pinned before, it **keeps its old pin** — it just sits out of the route until fixed.
- **⚠ pick a town**: the same street and number exist in more than one town, and the app never guesses which. The possible towns appear as buttons **right on the card** (they're in Edit too). The one nearest you is marked **★ nearest**. Tap a town to pin it, and the next optimize routes it.
- **🗺 Map** (first button in the town row) shows the towns as lettered pins on a map, with the nearest one highlighted in orange and a blue dot for you. Tap a pin or its button to choose it.
- **Use nearest town for all**: when orders are waiting on a town, a box at the top of the list pins each one to its ★ nearest town in one tap. An order with no ★ is left for you to pick.
- **Typing the town is optional.** `8583 Falconbridge Dr`, `8583 Falconbridge Dr, Glencoe` and `8583 Falconbridge Dr Glencoe` all work. The house number decides where on the road the pin goes; the town only helps when two different roads share the name. Do type it when the same street is also in a bigger town nearby: `6 York St, Delaware` goes to Delaware, and without the town it can go to York St in London if that is nearer your phone. A postal code on the end does no harm, but the downloaded map does not read it. If the downloaded map has that street only in a town far from the one you typed, the order is set aside as **not on the offline map**; hold Optimize to look it up online.
- **📍 Clear map pins** (near the bottom of the worklist) is for when orders have been put in the wrong town. It removes the map pin from every order still to do, and the next **Optimize** looks each address up again. The town on each address stays. If you typed a town and the app wrote a different one over it, yours is put back. An order that says the wrong town still has to be retyped with the right one. Pins you typed as coordinates and orders already logged are left alone. With signal, the next Optimize looks every cleared address up on Google again, one lookup each out of the 300 a day all the phones share; with no signal it uses the downloaded map.
- **The app fills in the town for you.** A moment after Optimize, each order it found gets its town added, like `8583 Falconbridge Dr, Mount Brydges`, and a toast says how many addresses were updated. Your house number is never changed and the pin does not move. With no signal it uses the town from the downloaded map and corrects it the next time you optimize with signal. On the Log screen, the **Keep planned / Use GPS** box now only appears when the house number or street is different, not when only the town is.
- **A number the map doesn't have** is placed between the numbers it does have, on the road. Two different addresses never share a pin unless the map has run out of road. If two do, optimize once more — the app looks those up again by itself.
- If the road distances couldn't be fetched, the finished message says **why** (for example the map key was rejected) and the route is planned on straight-line distances instead — still usable, just blind to rivers and detours.
- The directions button (🧭) sends your maps app to the order's **map pin** — the same spot you see on the route map — rather than to the address text, so the maps app doesn't get to make its own guess about which road or which town you meant. If the order has **no pin**, or its card is flagged **📍 fix address** or **⚠ pick a town** (those keep an old pin that's known to be in the wrong place), it navigates by the written address instead. On iPhone it opens **Google Maps** (or Apple Maps if Google Maps isn't installed); on Android it uses whichever maps app you've set as your default. Either way it **copies the address to your clipboard** on the way out, ready to paste wherever you need it.

Re-running it any time is safe — completed orders stay done, and only what's left is re-planned.

### How far is the day?

Once a route has been worked out, the day dividers show the driving distance
alongside the meter count (**Day 1 · 2026-07-27 · 24 meters · 138 km · ~7h 10m**),
and the line under the buttons gives the whole route's total. The distance covers
the drive out and between stops; it doesn't add the drive home at the end.

The time beside it is that day's route: from the first stop's ETA, the driving
between the stops, and your own measured time on site at each one. It's the same
arithmetic as the **ETA** on the cards, so the day's length and the last ETA
always agree — reach the first stop at 09:30, finish the last meter at 16:40, and
the divider says ~7h 10m. When today's route is running from where you are now,
the drive to the next stop is counted in it too.
It counts no lunch and no breaks, so allow for those on top. Until a route has
been worked out there are no ETAs to add up, and the divider falls back to your
average time per meter plus an hour for lunch and a break.

If you drag orders around afterwards the total is marked **· edited**, and if you
add or remove orders it's marked **· out of date** — in both cases the figure was
worked out for a different run. Optimize again for a fresh number.

### Planning for a day that isn't today

**Planning for** at the top of the worklist says which day the route is being built
for. Day 1 is that day, Day 2 the working day after it, and an appointment is placed
on the day its date falls on — so planning tomorrow's route this evening puts
tomorrow's 10:00 appointment in **Day 1** where it belongs.

It usually looks after itself. The date moves on to the next working day once today
is done — either you've closed the day out, or nothing was logged and it's gone
4pm — and the line underneath says so
(**Tue · tomorrow — today is done**). A day you're still working never jumps to
tomorrow on you, however late it gets.

To plan further ahead, just pick the day. Weekends aren't routed, so choosing one
moves you to the Monday. Clear the box and it goes back to deciding for itself.

If an order's appointment falls **before** the day you picked, the route can't be
worked out and the line turns into a warning naming the work order — either move the
appointment or plan for the earlier day.

### Locking your day — 🔓 and 🔒

Above **🧭 Optimize route** there's one button with two states, and it decides whether
your day can move.

**🔓 Work list unlocked** is planning. Set your **Meters/day**, set the day you're
planning for, and tap **🧭 Optimize route** — every day comes out at your target. Set 6
and you get days of six. Change it to 8 and optimize again and you get days of eight.
Nothing is fixed yet, so try the number until the day looks right.

**🔒 Work list locked** is *this is the day I'm driving.* Tap it and today's list is
settled exactly as it stands. It gets shorter as you finish orders and it changes in no
other way on its own — not when you log a stop, not when you download a fresh plan from
the office, not on the Drive screen's refresh. If you set out to do 20, your Day 1 stays
**the 20 you picked**, and as you work it counts down: 20, 19, 18. No houses of
tomorrow's tacked on the end, none of yours pushed off the bottom.

While it's locked the **Meters/day** box and the **Planning for** date grey out. That's
deliberate — the lock is a statement about a target on a day, so those two are what you
unlock to change. Tap 🔒 again and everything is live once more; optimize and the days
re-split at whatever number is in the box.

**A new day unlocks it for you.** A lock is about one day's work, so tomorrow starts
open and you plan it fresh.

**Optimizing while locked plans what's left of your day.** Your Meters/day is a day's
worth of installs, so a re-plan at lunch, or after a "No, from where I am", gives you
Day 1 = **your target minus the meters you've installed today** — every install counts,
planned or walk-up; a UTI or a visit with no meter put in doesn't — picked fresh from
everything still on your list,
nearest your start first. Set out to do 24, install 6, optimize: Day 1 is the best 18
from where you are, and tomorrow and after fill up at 24 again. The finished message
says so (*🔒 Day 1: 18 left of 24 (6 installed)*). Want a different number? Unlock, type
20, lock, optimize: 20 − 6 = 14. Already at or past your target? Day 1 comes out empty
and everything waits for tomorrow — unlock if you want more today.

**Install extra and you're just ahead.** Meters you find in the field that were never
on the plan don't eat into your list. Say your target is 20, you finish 5 planned
orders and install 5 more you came across: your remaining 15 all stay on today. The
pace card says **"· 10 over your 20"** and the *Route done ~* time moves later to
account for the extra work. Meters/day decides how big the day is when the day is
**planned**, and then it leaves the list alone.

**When today's list is done, it's done.** Clear the last order and Day 1 goes empty —
tomorrow's orders stay tomorrow's. If you want more work today, that's your call: tap
🔓 to unlock and optimize for the next batch, or add the orders by hand (below).

**Meters/day is the whole answer.** It is the only thing that decides how many stops a
day holds — set 24 and you get days of 24. There used to be a **Finish by** time as
well, and it quietly overruled you: it worked out how many stops fitted before that
clock and shortened the day to match, so above that number your target did nothing at
all. It has been removed. If a day is coming out too long, lower Meters/day.

**Unlocked, changing Meters/day re-splits on the spot.** Type the new number, tap out
of the box, and the day dividers move straight away — bigger *or* smaller. You don't
have to press anything after it. 🧭 Optimize is for re-working the driving **order**;
Meters/day is what sets the size of the day.

The arrival times shift with it. With an **offline map downloaded** for the area you're
working, they're measured on real roads every time they're re-worked out — after each
meter you log, and on the Drive screen's own refresh — so they're exact and carry no
marker. Without one they're straight-line estimates and show as **(est.)** with a `~`.

### Adding orders partway through the day

Add an order while your day is **locked** and the app asks where it goes:

- **Add to today** — it joins today's run and the day goes a bit longer. The app slots
  it in next to its nearest neighbours rather than tacking it on the end, and **nothing
  comes off** to make room. Optimize afterwards and it settles into the right place in
  the drive without moving the end of your day.
- **Leave for later** — it stays on the list, after today's work.

Add several in a row and you're asked once for the lot. This works on a day you've
already finished, too — it's how you put more work on a cleared list.

(There used to be a third answer, *Add to today, keep the day's size*, which pushed the
last stop or two off the bottom to make room. It's gone: nothing takes work off your day
now except you.)

While you're **unlocked** you aren't asked — nothing is settled yet, so a new order
just takes its place on the list and the next Optimize routes it with everything else.

When the **office** sends you a plan that starts on the day you're planning, orders they
put on their Day 1 that aren't already on yours come through the same **Add to today /
Leave for later** question — your lock wins over their plan. A plan for a later date
leaves today alone. (If you're unlocked, their plan simply becomes your days.)

### Two routes: road matrix and straight-line

Whenever a route is worked out with road distances — the office planning your day,
a **🧭 Optimize route** tap with an offline map downloaded, or a two-second hold —
**two** routes get worked out for the same stops: one
that follows the roads and one that goes in straight-line order. Both are
measured in real driving kilometres, so the smaller number really is the shorter
drive — sometimes the simple straight-line order wins.

Two buttons under Optimize show them side by side:

**ROAD MATRIX** 234 km (road)  ·  **STRAIGHT-LINE** 261 km (road)

Tap either one to make it your route — the list, the day dividers, the route map,
and Plan mode all follow it immediately, and it works with no signal. The office
picks one for you, but you can always switch from the truck.

A button is greyed out when there's nothing to switch to: either that route was
never worked out (the office sent the list down without optimizing it), or your
orders have changed since, so the saved route no longer matches the work in hand.
Optimize again and both come back.

### View and adjust the route

Tap **View route map** to check the selected day's route before or during the shift. The map uses the pins already saved on your worklist, so it opens immediately and does not spend route or geocoding quota.

- **All** (the first button, when the route has more than one day) puts every order still to do on one map, so you can see where your work is and catch a pin in the wrong place before you drive to it. Each pin shows its day number in that day's colour, and there is no route line. Tap a pin to see the orders on it. A pin marked like **×4** holds several orders: if they are different addresses the list says so, and the yellow note under the map counts them. The rows under the map are the colour key — tap one to open that day.
- **Each day row on All says when that day should end.** Under **Day 2 · 25 orders** it reads **10:09 → about 15:40**, and a smaller line under that says what the end time includes, like **includes 70 min of breaks and pauses and 12 min of delays**. The **›** on the right means the row opens that day. The first time is when you reach the first stop. The end time counts the route's own driving and on-site time, your breaks and pauses, and your usual delay per stop, all measured from your own days. **Breaks and pauses** is the time you usually spend between meters that is neither the job nor a delay you logged: breaks, lunch and every other stop in the day, taken whenever you like. Until there are 10 of your own working days of that kind (land or boat) to measure it from, it is an hour and the line says **includes 60 min of breaks**. An hour is also used when the measured figure is under 15 minutes or over 4 hours. On today's Day 1 the breaks are only the ones still to come, and once you have logged a stop today it says **started 08:50** with your real first log.
- **Flat out**, under the rows, says how many orders a day could hold if you worked straight through from your usual start to 15:30 with the same breaks and delays, and how many days the whole list would take at that rate, next to your meters/day target. It only shows once the list has been optimized at least once, on your phone or by the office: a list nobody has optimized has times on it, but they follow the order the orders were added in, so a flat-out figure from them would mean nothing. The end time on each day row shows either way, because it describes the days as they are ordered now.
- The end time and the flat-out number are for reading only. They never change how many orders go on a day: your meters/day target does that.
- Use the **Day** buttons above the map to inspect each remaining planned day. Orders without a day appear under **Other**; a one-day unassigned list is simply **Route**.
- Numbered pins and the line match the compact order list below the map. Drag the **⠿** handle (or focus it and press the up/down arrow keys) to change the visiting order within that day. The change saves on this phone immediately — use **⇪ Upload list** later if another device needs the new order.
- **Stops at the same address share one pin.** The circle splits into a section for each stop, and each section shows that stop's number in the route, like **1 | 2**. An address with 5 or more stops shows the count instead, like **×8**. Next-door houses keep their own pins.
- **Tap any pin** for a list of its stops, with the work order, unit and arrival time. On a shared pin, use **▲ ▼** to change which unit comes first. This only swaps the stops at that pin, and every other stop stays where it is. A stop with a 🔒 stays in its slot.
- The map zooms out to fit the whole day when you open it or switch days. After that it stays where you put it, so you can zoom in and reorder without losing your place.
- **No pin** orders stay in the list but cannot appear on the map. A muted **!** pin is parked and deliberately left out of the route line. Tap **Fix pins or optimize** to return to the worklist, correct the address, or run Optimize.
- **Orders sharing a pin are listed under the map.** When two different addresses sit on one pin, the yellow note names them, with the work order, day and stop number. At most one of them is really there. Tap one, or tap **Check these addresses**, to go through them one at a time. Correct the number or street if it is wrong. If the address is right and the map simply does not know that number, tap **🌐 Look up online**. Retyping the same address will not move the pin.
- **🌐 Look up online** asks Google about the address in the boxes. It needs signal. It shows what Google found, how far that is from the pin the order has now, and whether Google knows the building itself or only the street. Tap the answer to move the pin there; if it is the wrong place, do not tap it. It is one small lookup and uses none of your road-distance allowance. The same button is on **Fill in missing addresses**, for an address the downloaded map does not have. **Clear map pins** removes a pin set this way, and it has to be looked up again. **‹ Route** takes you back to the map, and nothing changes if you only look.
- The saved pins, line, and reordering work offline. Without signal the street-map background may be blank, but your route data is still available.

The phone's Back button returns to the worklist; Back again returns to the capture form.

### Plan mode

Tap **Plan mode: off** to switch it on. The capture form now follows the list: it pre-fills the next pending order, and a banner shows where you are ("Plan: WO 12345 · 2 of 8") with **Skip** (push this order to the back) and **Exit**. Each time you log a stop, the next order loads by itself.

If the GPS address disagrees with the planned one, the form asks "GPS found a different address — which one is right?" — tap **Keep planned: …** or **Use GPS: …**.

### Drive mode

Tap **🚗 Drive** on the worklist to open a clean, one-card driving screen. It shows just the current order — work order number, address, Old J# — with a big **Navigate** button that hands off to Google Maps, and **‹ Back** / **Next ›** to flip through your orders.

- **Back and Next only change what you're looking at.** They do not mark anything done and do not change your list. An order is still completed the normal way — when you log its meter.
- **Navigate** opens Google Maps for the current order — its map pin or its address, whichever you've picked on the **Route tuning** screen (below) — and copies the address, exactly like the 🧭 button on the worklist. It's one setting for both buttons. When you're done, switch back to the app and your card is still there.

**"Arrive ~10:42 · in 12 min"** under the address is when you're due at that order — the same arrival time the worklist and the route map show, so you don't have to go back to read it. Once you've tapped **▶ Start drive tracking**, it's measured **from where the truck actually is**, not from the last house you finished, so it sharpens as you drive and it's right after a walk-up or anything else you did off the list. Without tracking on it still works, measured from your last completed stop instead. Two things it will tell you rather than hide: the "in N min" disappears once the arrival time has gone by (the route hasn't re-timed yet), and the whole line greys out and says **(stale)** if the route couldn't be solved — those times are from an earlier plan and want a re-optimize.

**The pace card** under the order tells you where the day is heading. It projects how many meters you'll have installed by **Day · 3:45** (or **4:45 OT** once it's past four and the day is still open), read against **today's route**: "12 of 18 stops" with **on pace**, or **4 stops short** if the hours left won't get you to the end of the list. Your meters/day target isn't the yardstick here — it already did its job when it decided how many orders went on today's route. It shows up only as a quiet note at the end of the line — "· 6 under your 24" when the route you've got won't add up to it, or "· 4 over your 24" on a day you've run ahead of it.

**"Route done ~4:20 pm"** at the bottom of the card is the other question: what time you actually finish the route, on the pace you're going. It's the drive still ahead of you plus your own on-site time for the stops that are left, added to the clock right now. It always shows the real time — if the day is landing at 5:40 it says 5:40 pm, in amber, rather than pretending it stops at knock-off. It carries **am or pm** for a reason: it used to show a bare "11:29" for a route that was really landing at 11:29 *at night*, which read like a time that had already gone by. If the route is so far behind that it runs past midnight, you'll see the next day marked on it too ("~1:10 am +1d"). There used to be a second **Target** card here; it sat fifteen minutes from the Day one and told you the same thing twice, so it's gone.

The projection uses real numbers off your day: how long your stops have actually been taking today, and how far the rest of the route still has to drive at the speed you've actually been driving. **A long hold-up doesn't wreck it.** It reads your *typical* stop today, not your average one, so a morning where you waited three hours for a meter costs you that one gap instead of making every remaining stop look like it takes an hour and a quarter. If you logged the wait as downtime it's taken off as well, but you don't have to — it works either way. The driving speed gets the same treatment: walking around at a meter used to count as "driving" and drag your speed down to something no truck does, which made the rest of the route look hours longer than it is. It also refreshes what's been logged from the sheet every few minutes, so it stays right on a phone you're only driving by while someone else logs the meters.

**Parked and Leaving** are the two buttons either side of "2 of 14". They time how long you are at a house. Tap **Parked** when you stop at a house and are about to get out. Tap **Leaving** when you pull out for the next one. The line under the buttons shows which order is being timed and for how long, and after Leaving it shows what was saved. Each timer is sent to the office sheet by itself, with or without signal (it waits and retries like a logged stop). Nothing uses these times yet; they are being collected.

- **Which order it times:** the "Driving to" order at the top when there is one, otherwise the order on the big card. If you just timed the "Driving to" order and tap Parked again, it times the order on the big card, for the house a couple of doors down.
- **If you forget Leaving:** tap **Parked** at the next house as usual. The old timer is ended and saved, the new one starts, and the line shows both orders, for example "started 1024739 → ended 1026328 · 47 min − 6 min drive = 41 min". The drive between the two orders is an estimate, and it is one drive only: if you went through several houses before ending the timer, the saved time still includes them.
- **A long stop is fine.** If you finish the order and then do your boxes before leaving, the timer covers all of it.
- **A mis-tap:** tap **Leaving** within 30 seconds of Parked and the timer is cancelled, with nothing saved. A second tap on Parked in those 30 seconds does nothing.
- **A timer left running overnight** is saved the next day with no end time.

While the Drive screen is open, the app records your driving route and speed for the office. A small **🛰 Location on** chip shows when it's recording. You can turn it off with the **Record this drive** switch — it turns back on the next day. **Keep screen awake** stops the phone from locking while you drive (it uses more battery, so it's off unless you turn it on).

Recording only happens while the Drive screen is in front. When you open Google Maps to navigate, recording pauses and picks back up when you return — the office sees those as gaps, not missing data. **Ending your day (Finish/Close) turns Drive mode off automatically.**

**Want to see your own numbers?** Turn on **Show driving stats in Drive mode** on the **Route tuning** screen (this switch stays on your phone and isn't sent to the office). While you're recording, the Drive screen then shows your current speed, total distance, average moving speed (idle time excluded so it reflects how fast you actually drive), top speed, and idle time. Because the phone can't track while you're in Google Maps, these count only what it recorded on the app — so they read low if you navigate on the same phone; the card says "Maps gaps not counted" as a reminder.

That same switch also keeps the Drive screen **up to date on its own**. With it on, while you're recording and sitting on the Drive screen, the app re-checks the sheet **every 3 minutes** — your saved list, and the meters logged today — and re-times the rest of your route from where you are now. So the card, the arrival times and the "Route done ~" clock stay right without you going back to tap **⇩ Download**, which matters most when someone else on the crew is logging the meters. It needs signal; with no bars it quietly keeps the last good copy and tries again. An order you've already logged never comes back, even if the sheet hasn't caught up yet.

### Which one does Navigate use?

**Route tuning ▸ Navigate by address instead of map pin.** Both the worklist's 🧭 and the Drive screen's **Navigate** send Maps to the same place most days, and this switch decides which one they hand over when they don't agree.

- **Map pin** (the switch off — how it comes) is the exact spot your route was planned around, so Maps takes you where the route view says. That's usually the right one on a rural address or a road name that repeats in a few townships, because your route already worked out which one is yours.
- **Address** hands Maps the typed address and lets it look the place up itself. That can land better on a new build or a landmark, where Maps knows something our lookup didn't.

If Navigate has been putting you in the wrong spot, flip it and try the other one — there's no wrong answer, it varies by day and by address. Two things it won't do: an order flagged **📍 fix address** or **⚠ pick a town** always goes by its address either way (its pin is the one you already know is wrong), and whichever you pick, Navigate falls back to the other if the order hasn't got one — so the button always does something.

The switch saves the moment you tap it — no need to press **Save** — and stays on this phone. It isn't sent to the office and it changes nothing about how your route is planned, only where Maps takes you.

### Moving the list between devices

**⇪ Upload list** saves your list to the sheet; **⇩ Download list** replaces the phone's list with the saved copy (matched on your H number, so set up Settings first). Use it to plan on one device and run the route on another. Both need signal, both replace the whole list, and both confirm before doing it.

**Logging on one phone and driving by another?** Download also pulls down the meters already logged today, so the driving phone's pace cards and day sizes know what the other phone has done. For that to work both phones need the **same name in Settings** — the day's work is filed under it, and a different spelling reads as a different person.

If the office plans your day on the computer, your Download may already arrive **in optimized driving order** with every address pinned — just start at #1 and work down; no need to tap 🧭 Optimize yourself.

### Desktop planner (office)

On the desktop planner, the OSRM and Nominatim indicators show whether each
local endpoint answered the browser probe; a running Docker container alone is
not enough. Click Optimize, review the confirmation, then continue: it tells
you how many addresses are cached or need lookup and which fallbacks are ready.

- **Matrix** means a road-distance solve; **Straight-line** is the clearly shown
  final fallback if road matrices are unavailable.
- **Local** means local Nominatim/OSRM answered. Fresh geocoding falls back to
  Google then ORS; desktop road routing falls back from local OSRM to ORS, never
  Google road matrix.
- The persistent **Last optimization** card shows the actual providers and
  fallback used for the most recent desktop run in that browser.
- **🔓 / 🔒 Day 1** is the same lock the installer has on their phone. Open, Optimize
  sizes every day by the Meters/day target. Locked, Optimize plans day 1 as the target
  **minus the meters that installer has already logged on the route date** (read from
  the sheet; UTIs don't count), picked fresh from their whole list, and the target box
  greys out — the same thing their phone does. ⇪ Upload sends the lock with the
  route, so the installer's phone picks it up on their next ⇩ Download — and a day the
  *installer* locked shows here on ⇩ Load. Don't confuse it with the 🔒 on an individual
  order row, which pins that one stop to a date and slot.
- **Start and home addresses drive the times.** Set the crew's **start location**
  on the boat/crew card in Crew & Teams (the morning meet-up spot — every day leaves
  it at 08:00, no later than 08:30, and each day is the stops that finish soonest
  from it) and each installer's **home address** on their crew row (their Commute
  pull bends each day's end toward it). With a road (Matrix) run the
  planner then shows a real **ETA** per stop and a start→finish **time window** on
  each day header, and sizes the day so the target lands by about **2:00 PM** —
  leaving room to keep going or knock off early. A **Straight-line** route has no
  road times, so it shows distances only — switch to the road route to see the clock.

---

## Checking and fixing your logs

- **Today's orders** — the day's tally and every stop so far. Check the gas/propane answer on the order and tap **Edit** inside the order to correct it. **Not recorded** means there is no answer on file. Tap an order to add a **Note** or **Downtime** directly. Tap **All orders** to return to the list.
- **Note** (on the card) — one note for the work order. Put anything about the order here, including why there was downtime if you want to say. It saves by itself as you type.
- **Downtime** (on the card) — tap **+ Add downtime**, enter the minutes and pick the reason. Add as many rows as you need; **✕** removes one. It saves by itself and sends when there's signal.
- The note and the downtime list are the same ones **End of day** shows on that order. Add or change them in either place and the other follows, so there's no need to do the note in one screen and the downtime in the other.
- Downtime you logged earlier with the **Add downtime** button shows under the list as "Also logged with Add downtime". It's already counted — don't enter it again.
- The first stop of a boat day has no downtime slot (there's nothing logged before it to measure from). On a land day every order has one.
- Still in **Today's orders**: tap **Edit** on the card to fix a field → **Save changes**. A stop that shouldn't be there at all: **Remove from log…** (it's archived, never deleted — the office can restore it). Logged the wrong thing and want a clean slate for that house? **↺ Reset order…** does both at once — it removes the logged meter (archived, restorable) **and** puts the work order back on your list to redo, keeping its WO#, address and old J#.
- **Look up · WO# / J#** — type a work order # or J# and **Search** to find any past stop and **Edit** it.
- **☰ → 🗓 Recent days** — your last week of orders, stored on the phone. Works with no signal, so you can review or fix yesterday from the middle of the lake.

---

## My audit

**☰ → 📊 My audit** shows where your days go, worked out from your own logs. It is the same audit the office sees for you. It changes nothing, and it needs signal.

It shows whoever's name is in **Settings** on that phone. There is no password and no sign-in.

It opens on all your land work to date. **Land / Boat / All** switches the work it covers, **From** and **To** narrow the dates, and **All to date** clears them. Boat and All carry a note that the pause figures were only checked against land work.

What the numbers mean:

- **The shift starts at 07:30**, every day, for everyone. The day ends at the time set at close-out, at 16:00 if the day was never closed out, or at your last meter if that is later.
- **Unlogged pause time.** The time from one log to the next is compared with what that kind of stop usually takes you, by how far apart the two pins are. When a gap runs 10 minutes or more over, the extra is a pause. Any delay you logged against that gap is taken off, and so is any break or lunch you logged against it. What is left is the unlogged pause time: nothing was logged against it.
- It includes any break or lunch you did not log, delays that were not logged, and stops that simply took longer than usual. **The data cannot tell these apart**, and the page does not try to.
- **Logging your breaks and lunch.** Enter a **Break** or **Lunch** on **the order you log right after the break**. That files it under the gap the break was in, and that gap then reads "logged as a break or lunch" (teal on the timeline) and is no longer a long gap. This is the opposite of a delay, which goes on the order the problem belongs to. If you put it on the last order before the break instead, the audit moves what that gap did not use to the gap after, which usually comes to the same thing.
- **The break allowance is 60 minutes a day** (two 15-minute breaks and a 30-minute lunch). Breaks and lunch you log are compared with it, and the pause chart marks it with a dashed line. A break is never a delay.
- **Before and after.** Days from before you logged breaks have the breaks inside their unlogged pause time. Days where you log them do not. So the unlogged figure drops once you start, for the same work; compare like with like.
- **Drive to the first order** is the dispatch time you logged before your first meter. **Before the first meter, not logged** is the rest of the time before your first log. A log is written when a job is finished, so your first installation is inside it.
- **Close-out and drive home** is the time from your last meter to the end of the day.
- **Statistics use only days with 8 or more orders.** Shorter days are still listed and can be opened, marked "under 8 orders".
- **A long gap** is a gap between two logs with 45 minutes or more of unlogged pause: the time over what that stop usually takes you, less any delay you logged against it. So a 45-minute gap is not by itself a long gap. It is the only thing the page flags.
- The comparison is with **your own usual pace**, not a company standard and not another installer.

Tap a date in **Day by day** to open that day. It is laid out so someone else can read it in a minute:

- **The day at a glance** — your orders, how that compares with the number expected, first and last meter, delays logged, breaks logged, and pauses with nothing logged. Under them is the comment you typed at **End of day**. The comment is saved when you finish the day, so a day that is not closed yet has none.
- **Timeline of the day** — one block per gap between your logs.
- **Where the time went** — every gap that ran long or has something logged on it, with the work order number, how far over usual it ran, what you logged, and **your note on that order** (and the reason, for a UTI). A note you write on the order is what explains the gap to whoever reads this.
- **Route worked** — a map of your orders, numbered in the order you did them.
- **Every order** — the full list.

The closed lines at the bottom hold how it was all worked out. They are on the page only and not in the PDF. Tap a block or a row for that gap's details. **‹** and **›** step to the day before and after, and **← Back to the period** returns.

**Over or under expected**, at the top of a day, answers "how on pace was I?" It sets the number of orders you logged beside the number **expected** for that day. Expected is your own usual pace applied to that day: the time between your first and last meter (less any delay you logged against a gap in between), the share of that time you usually spend at your working pace, and how far apart that day's orders were. A day with the orders spread out, or a short day, expects fewer orders; a tight route or a long day expects more. So a low number on a spread-out day can still read as **Level**, and so can a high number on a tight one.

- It is a yardstick, not a measurement. The line under the tiles says how close it has been on your own full days ("Half of full days land within" a number of orders). A day that close to expected is an ordinary day.
- It does not judge when your first and last meters were. Those have their own tile.
- It cannot see orders you were never given, and a job that took longer at a stop counts against the pace like any other long gap. A delay only counts in your favour if you logged it against its gap.
- **How the expected number was worked out**, at the bottom of the page, shows the arithmetic with that day's numbers.

**Download PDF** saves what is on screen as a PDF file on your phone, the period or the open day. It needs no signal once the audit is showing. A day's PDF is the same as the page without the closed lines at the bottom, and your notes are in it as you typed them, so read it over before you send it. The file is named for you and the dates. In the PDF the route is drawn over the street map when the phone has signal as the PDF is made, and on a plain background when it does not. The map in the PDF is zoomed to your orders, so a line that goes further out, such as the drive from your start, is cut off at the edge of the map.

**Your drive log.** When Drive tracking recorded the day, the route card gives a line with the top speed, average speed, distance and time driving, and a **Show drive log** box that lays the track over the map in purple. A PDF made from this page carries the distance and time driving whenever the day has a drive log, and the track only if the box is ticked. The speeds are on the page only, never in the PDF. It shows only your own, for the name and H number in Settings.

**By road.** If the phone has an offline road map (**Settings ▸ Offline road map** on the log page), the audit measures the distance between your orders by road instead of in a straight line, and the line on the map follows the roads. It is the shortest drive on that map, which is not always the one you took. An order the road map cannot reach is still measured in a straight line, and the note at the top says how many. A phone or PC without the road map measures everything in a straight line, so the same day can show slightly different figures there; the audit always says which way it measured.

**Send PDF** makes the same file and opens your phone's share sheet with it attached, so you can text or email it, to your supervisor for example. Open the day first to send that day, or stay on the period to send the period. You choose the app and the person; the page itself sends nothing, and nothing goes until you send it there. If you see **Ready. Tap Send PDF again**, tap it once more: some phones only open the share sheet on a fresh tap. If the phone cannot share after all, the file is saved instead and you can attach it yourself. The button is not shown in a browser that cannot share a file; use **Download PDF** there.

Logging a delay is what takes it out of the unlogged pause time. Do that from **Today's orders** or at **End of day**, on the order the problem belongs to. It does not matter whether the time was lost before you logged that order or after: the audit takes the delay off the gap before that order's log first, and whatever that gap did not run over comes off the gap after it. So if you log a meter and then the truck will not start, enter the delay on that same order, not on the next one. In **Delays logged this day** such an entry reads "counted in the gap after it". Downtime from the **Before first order** and **After last order** cards reads "before the first meter" and "after the last meter". From 2026-11-21 a delay entered on the first order counts at that order; on earlier days, when that was the only place to enter the morning's delay, it still reads as before the first meter.

---

## End of day

When the day's done, close it out — this files the day's record and produces the daily-log PDF. It works fully offline.

1. Tap **End of day**.
2. Check the tally at the top. Each order shows the gas/propane answer. Tap **Edit** to correct it before you finish.
3. Check the day's bookend times: **Departure time (left dock)** and **Returned to land** on a boat day; **Start time** and **End time** on a land day. They start filled in at **7:30 AM** and **4:00 PM** — type over either one on a day that ran differently. (If times were already saved for the day, those show instead.)
4. Do the **travel review**. Each order's card has two fold-out rows: **▸ Note** (the note for that work order) and **▸ Downtime: … · travel in …**. Open the Downtime row: the app shows the gap since the order before, and the untouched part counts as travel. Tap **+ Add downtime** and enter minutes + a reason to carve out anything that wasn't travel (a lunch on the water, a wait). If you flagged a stop **Requested ✓**, a **Dispatch** row is already filled in with the calculated wait — adjust it if it's off. Anything you added from **Today's orders** during the day is already here, so you only fill in what's missing.
   - On a land day there is a **Before first order** card at the top of the list and an **After last order** card at the bottom. Use them for downtime that belongs to no work order: the morning before you reached the first order, or anything after the last one. Open **▸ Downtime**, tap **+ Add downtime**, enter minutes and a reason. On the PDF these minutes count in the delay totals and print under them on their own "Before first work order" and "After last work order" lines, not on any order's row. Downtime you added with no work order prints on a "Not tied to a WO#" line.
   - Each of those two cards also has its own **▸ Add a note**, for the reason behind the downtime or anything else about that part of the day. It saves by itself, it works with no signal, and it doesn't need any downtime entered. On the PDF it prints under **Notes** as "Before first work order" or "After last work order".
   - The first order's own Downtime row is now for downtime at that order only. Put the morning's delay in **Before first order** instead.
5. Add day **Notes** if you have any (this one is for the whole day; the note on a card is for that order, or for that part of the day).
6. Leave **Include delays & travel time on PDF** checked unless told otherwise.
7. Tap **Finish day** — "Day closed ✓ · PDF downloaded". Offline it's "Day closed offline ✓ · PDF downloaded — will sync when online": the PDF still appears, and the close syncs itself later.

The PDF is built on the phone (no signal needed) and lands in the phone's downloads. Boat days print the boat template with the travel column; Land days print the land template with per-work-order delay columns.

Both daily logs ask **Gas/Propane Compliant?** If you answered **No** at capture, the meter isn't too close and the PDF shows **Y** (compliant). If you answered **Yes**, the meter is too close and the PDF shows **N** (noncompliant). The cell stays blank for **Unable to verify** or a missing answer.

Need the paper before the day's over? **Generate daily log (draft)** builds the same PDF without closing anything.

### The tally on your clipboard

Every time a daily log is generated — draft or Finish day — the day's numbers are copied to the clipboard, ready to paste. Six lines, one per row — **the date first**, then `Dispatched:` on its own, then `Installed: 14`, `UTI: 3`, `TR: 1`, `EER: 0` with that day's counts.

The date line is there for two reasons: it says which day the numbers are for, and it stops iPhones garbling the paste. Without it the block began `Dispatched:`, which iOS reads as a web link rather than text — Messages then pasted `Dispatched:%0AInstalled%3A%2017…` instead of the tally. If you ever see a paste full of `%` codes like that, the date line has gone missing.

**Dispatched is left blank on purpose** — the app never sees that number, so type it in after you paste. **TR** counts the timed appointments on your worklist for the day (an appointment you couldn't get to still counts; a work order you typed in by hand that was never on the list can't be). **EER** counts the UTIs whose reason was **Emergency Electrical Repair** — those are still counted on the UTI line too, so the two overlap. A plain **Electrical Repair** is an ordinary UTI and is not an EER.

If the paste comes up empty (some phones only allow a copy you asked for), tap **📋 Copy tally** at the bottom of the End of day screen — it copies the same block, and it's there any time you want it again.

Closed the day and then found a mistake? Fix the stop, then close again — closing twice is safe and just replaces the day's record. The office can also do it from Edit & Daily Log.

---

## Working offline

The app is built for zero bars — the honest rule is: **keep logging, ignore the signal.**

- The app itself opens offline once it's been loaded on the phone one time.
- Stops, downtime, edits, removals, the worklist, the end-of-day close, and the PDF all work offline. Saves say "— will sync when online" and the status pill counts what's waiting.
- Syncing is automatic when signal returns; nothing is lost if the phone stays offline all day.
- The only things that genuinely need signal: worklist **⇪ Upload / ⇩ Download**, looking up stops older than your cached week, fresh map tiles on the Map page, and **holding** 🧭 Optimize route (a tap works offline, finding addresses on the downloaded map). They just toast "Offline" and wait — nothing breaks.

### Offline road map

**Settings ▸ Offline road map** is what makes **Optimize route** measure real roads with no signal. Pick your district, tap **Download** while you're on wifi (it's a few MB — don't do it on boat signal), and that's it.

- A **✓** means that district is already on this phone.
- A **↻** means the office published a newer or bigger version of a district you already have — download it again to pick it up.
- You can keep **more than one** district on the phone. Optimize works out which one covers the day you're routing and uses it, so there's nothing to switch when you move between areas.
- **Drop** deletes the district you're using. Routes fall back to straight-line estimates until you download one again.
- Holding **🧭 Optimize route** deliberately **ignores** your downloaded map for the roads and looks them up online instead — that's the second opinion for when the offline map sends you a strange way round. Addresses are looked up the same way on a tap and a hold: Google first, the downloaded map when Google can't be reached or can't find the house.
- A district the office removes stays on your phone and keeps working; it just won't be in the list to download any more.

---

## Crew & Boat Teams (office)

`teams.html` — where the roster and the crews live. The **Boat / Land** switch here picks which set of teams you're editing. It opens on **Land**, and it stays on this page — it doesn't change anything on a crew's phone, so flipping it to Boat to look up an old team is safe.

### Crew

Everyone who logs meters, keyed by their H number.

- Use the search box ("Search crew by name or H#…") to find someone, edit their fields in place, and hit the ✓ save. The ✕ removes them (and takes them off any boat).
- **Add a crew member**: First name, Last name, **Employee # (H)**, then **Add**. (Installers who fill in their own Settings on the phone appear here automatically.)

### Captains & Subforemen

Two simple name lists with **Add** and ✕ — no H numbers. Names typed on a team card are remembered here automatically.

### Land Crews (or "Boat Teams" in the Boat view)

**Boat view** — one card per boat:

1. Tap **+ New boat**.
2. Fill the **Boat number**, optional **Boat name**, **Captain**, and **Sub / subforeman**.
3. Add the crew: type a name — someone already in the crew list links by H number, a brand-new name is created on the spot.
4. Give each member a **team letter**. Same letter = partners: Boat 11's two A's are team **11A**. The letters are what fill in the daily-log header automatically at end of day.
5. Tap **Save boat**. **Delete** removes the whole card.

**Land view** — one card per **sub foreman's crew** (no crew numbers — a land crew is just that sub's people):

1. Tap **+ New crew**.
2. Pick the **Sub foreman** — that's the crew's identity.
3. Add installers by name here, or let them add themselves by picking that sub in the capture app's **Settings** (either way they join the same crew).
4. Tap **Save crew**. **Delete** removes the whole card.

Land installers each run their own route, so they aren't paired as partners and their travel times are measured independently.

---

## Edit & Daily Log (office)

`edit.html` — the full editor for any installer's day.

1. Pick the **Installer** and **Date**, tap **Load workorders**.
2. The **Day times & daily log** card shows whether the day is closed ("Day closed ✓" / "Not closed yet") and holds the **Departure / Returned** times (**Save times**), the **Include delays & travel time on PDF** checkbox, **Generate daily log** (build the PDF), and **Close day** / **Re-close day**. Closing includes the same travel review the phone runs; re-closing is always safe — it replaces the day's record rather than duplicating it.
3. **Workorders**: every stop that day, fully editable — any field, the status, even the arrival time. **Save changes** per stop.
4. **Remove from log…** takes a stop out of the day. It's moved to an archive, never deleted, and if the day was already closed the day's record is rebuilt automatically.
5. **Removed stops** appears when the day has archived stops — **Restore** puts one back.

---

## Reports (sub foremen & office)

`reports.html` — one crew's day on one screen.

1. Pick the **Sub foreman** (there's a "No sub foreman" entry for unassigned installers) and the **Date**.
2. Each crew member shows their installed / UTI / delay totals and a **Closed** or **Open** badge; members with nothing that day show "No logs".
3. An open day has a **Close day** button right there — a quick close with no travel review, for chasing down stragglers at day's end. When the travel review matters, close from Edit & Daily Log instead.

---

## Map & Analytics (office)

`map.html` — read-only view of everything logged. The top dropdown flips between **Map** and **Analytics**; both share the filter bar:

- **Find WO# or J#…** + **Find** jumps to a specific stop.
- The installer box filters to one or more installers (type a name; active ones become chips).
- The date range (**From → To**) has **7d / 30d / 60d / All** presets.
- The status chips (**Installed / UTI / Visited / Unaccounted / Already in**) toggle each kind on and off.

**Map** shows a colour-coded pin per stop (legend in the corner). A pin's popup shows the stop's details and has its own **Remove from log…** (archived, restorable from Edit & Daily Log — needs signal).

**Land / Boat / All** at the top of Analytics picks which work the numbers cover. It opens on **Land**, and the page remembers your last pick on that computer. Boat means every day before **2026-07-20** (the first land day), plus the two later island days (Quincy, Aug 4 and Aug 6). Land is everything else, and All is both together. The switch only changes Analytics: the Map still shows every pin in the date range. In Land, the two boat-only tiles (log→log per boat, boat dispatch) are hidden.

**Analytics** shows the tiles — Installed, UTI, install rate, downtime minutes, and the pace averages (install→install, between completed WOs, log→log with partner, log→log per boat, dispatch waits) — plus charts: **Installs vs UTI by day**, **Downtime by category (min)**, **UTI reasons**, and the per-installer table. Below those, **Installer lifetime metrics** shows each installer's all-time rollups — days, hours, logs, installs, UTI rate, pace per day/hour, average minutes per log with a recent-30-workday trend arrow (▼ faster / ▲ slower than lifetime), downtime per day — plus an **Avg minutes per log — land vs boat** chart and the **dwell model** the route planner uses for ETAs (on-site minutes, extra time per second meter, travel minutes per km, and how it was measured: gps, fit, or pace). These are lifetime numbers rebuilt at end of day, so the date range doesn't apply to them; the installer chips and the Land / Boat / All switch do. Each card has an ⓘ — tap it for a plain-language explanation of the numbers, including how the dwell sources are measured (gps = parked time between recorded drives with a log inside it, fit = a line fitted through stop-to-stop gaps, pace = not measured yet).

---

## Audits (office)

`audits.html` — one installer's work, audited. Pick the **Installer**, then:

- **Land / Boat / All** picks the work it covers. It opens on Land. Boat and All show the same audit under a note that the pause figures were only checked against land work.
- **From** and **To** set the period. Left alone, it is all work to date. **All to date** clears them.
- **Open a day** jumps to one date. So does any date in the Day by day table.
- **Download PDF** saves the period, or the open day, as a PDF file named for the installer and the dates. Nothing is sent anywhere; the file is made on your computer. In the PDF the route is drawn over the street map when the computer is online as the PDF is made (a plain background otherwise), and the drive log is drawn only if **Show drive log** is switched on. Distances are by road only on a device that holds the offline road map; a PC without it measures in straight lines, and the note at the top of the audit says which. The browser's own print (Ctrl+P) still prints a clean page if you want paper straight away.
- **Send PDF** makes the same file and hands it to the share sheet of your computer or phone, so it can go by email or message. You choose where it goes; the page sends nothing itself. It is shown only in a browser that can share a file. Elsewhere, download the PDF and attach it.

The period shows, in order: the headline numbers; **Where an average day goes** (one bar from the 07:30 start to the end of the day); **Unlogged pause time per day** (how many days fell in each range, against the 60-minute break allowance); **By month**; **Logged delays by category**; **Output**, with the usual time between two logs for each distance; **Day by day**; and **Method and limits**, which explains every number and what the data cannot show.

A single day shows its timeline, **Pace on this route** (the orders logged beside the number expected for that day's time and route at the installer's own usual pace; the My audit section above explains it and its limits), the day beside the installer's 30 worked days before it and all their work to date, the delays logged that day, the route worked on a map, and every log in order. When a drive log was recorded that day, **Show drive log** lays it over the map and gives the top speed, average speed, distance, driving time and number of legs. Speeds are shown as numbers only; nothing flags them.

The rules are the same for every installer: the shift starts at 07:30, statistics use days with 8 or more orders, a long gap is one with 45 minutes or more of unlogged pause, and the break allowance is 60 minutes a day. See **My audit** above for what each number means.

An unlogged pause is not a finding against anyone. It is time between meters that is neither the usual time for the stop nor a logged delay, and it includes breaks.

Installers see the same audit of their own work from **☰ → 📊 My audit** on the Log page, including their own drive log for a day when one was recorded (it needs the H number in Settings on the phone). That page shows whoever's name is in Settings on the phone; there is no per-installer sign-in.

---

## Troubleshooting

- **"Add your name first"** — Settings isn't filled in. ☰ → ⚙︎ Settings, enter name + H number, Save.
- **"Work order # is required" / "New J# is required" / "Pick a UTI reason"** — a required field is empty; fill it and log again.
- **An amber card says a J# is already on another order** — the number you typed matches one of your own stops from the last week. Fix it, or tap **Log it anyway** — the stop is never thrown away. See "If a J number is already on another order".
- **The pill says "N waiting — offline" for a long time** — normal with no signal; the phone is holding the logs and sends them the moment it can. If it stays stuck *with* good signal, open the app fresh and give it a minute.
- **The address is blank on a stop I logged offline** — expected; it fills itself in after you're back online. The GPS position was captured either way.
- **Wrong address or a typo on a logged stop** — Today's orders (or Look up) → tap the stop → Edit → Save changes. The office can do the same from Edit & Daily Log.
- **A stop was removed by mistake** — nothing is ever deleted. Edit & Daily Log → load that installer + day → **Removed stops** → **Restore**.
- **The daily log shows zeros or is missing stops** — fix or restore the stops first, then close the day again (from the phone or Edit & Daily Log). Re-closing replaces the old record; it never doubles up.
- **Upload/Download list says "Offline"** — worklist sync is the one field feature that needs signal; try again when you have bars.
- **The PDF didn't appear** — check the phone's downloads folder; then tap **Generate daily log (draft)** to build it again.
- **The app is missing a change the office says went out** — ☰ → ⚙︎ Settings → **⟳ Force update from GitHub**, with signal. It re-downloads the app and reopens; your name, settings, worklist and anything waiting to send are untouched.
