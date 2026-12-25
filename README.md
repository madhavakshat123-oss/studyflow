# StudyFlow

An adaptive study planner for four Apna College SigmaX courses: Java DSA, DSA Problem Solving, English Aptitude and Full Stack Web Development. You log what you actually did, and StudyFlow re-plans the next 14 days. It keeps spaced revisions on schedule and never piles a missed day onto tomorrow.

It's a Progressive Web App: one codebase that installs on iPhone (Home Screen) and Mac (Dock), works fully offline, and syncs through your own Supabase project.

## What's real and what isn't

| Feature | Status |
| --- | --- |
| Adaptive scheduler, revisions (day 0/1/7/30), mastery tracking, analytics | Built and covered by automated tests |
| Offline use (IndexedDB + service worker) | Built; tested by reloading with the network off |
| Mac–iPhone sync (Supabase, RLS, last-write-wins, version history) | Built; the SQL is tested on Postgres. Needs your Supabase project |
| iPhone Home Screen widget | **Scriptable widget**, not native WidgetKit. Needs the free Scriptable app |
| Study + revision reminders | Scriptable local notifications on iPhone, and a calendar (.ics) export with alerts for iPhone and Mac |
| Mac app | Installed web app via Safari → File → Add to Dock |
| Native SwiftUI app, WidgetKit widget, menu-bar app | **Not built**. It would need Xcode and an Apple Developer account |

## How the planner decides

The plan is rebuilt from your current state every time something changes. Yesterday's list is never copied forward. The planner is pure TypeScript (`src/engine/`) and every rule below has a test.

1. **Capacity:** minutes for that weekday, minus commitments (**Busy**). Rest days get 0, and today also subtracts what you've already logged.
2. **Moved tasks** stay on the day you chose.
3. **Due revisions,** oldest first, at most 25% of the day. Overflow moves to later days; nothing is dropped.
4. **Deadline work** (GSoC milestones) gets the minutes a day that finish each milestone on time, at most half the day, never before a milestone's start date. Late milestones catch up first, within the same cap.
5. **Course time** is shared by weights (Java DSA 40, Problem Solving 30, Aptitude 15, Web Dev 15): each slot goes to the course furthest below its weekly share, with weekly minimums so every course moves. **Java DSA priority:** until its last syllabus lecture, Java DSA gets at least one lecture every study day and up to its 40% share of that day's non-GSoC time, whatever the week's balance says (its revisions count toward that share).
6. **Same-day revision** when the plan finishes a topic, within the 10% overload allowance.
7. Lectures split only if both pieces are at least 20 minutes. A missed task stays first in its course queue and returns at that course's next slot.
8. Every task carries a short reason; finish dates come from simulating forward.

**Revisions:** day 0 / 1 / 7 / 30, each counted from when the previous one was actually done. Topics rated 1–2/5 come back sooner (0 / 1 / 4 / 14). Topics done before StudyFlow start at the 7-day review. **Mastery** = watched + understanding ≥ 4 + 7-day revision + implement/practice where the course needs it.

**Java DSA, syllabus first (automatic):** lectures in Apna College order from your furthest finished lecture; implement/practice tasks and practice-session recordings wait. Light revision meanwhile: one 7-day review per finished topic, at least one short revision every study day (at most 10% of the day): an earlier topic (pre-StudyFlow first) or a 10-minute **Quick recap**; never the same topic twice within 3 days. 30-day reviews and pre-StudyFlow reviews wait for the final revision. After the last lecture, Java DSA's whole share goes to the **full revision** (every topic in syllabus order), then its implement/practice work.

## Update from Apna College

The **StudyFlow: copy progress** bookmark runs only on apnacollege.in, reads your course outlines and per-lecture progress (no name, email or password), shows how much you moved since your last copy, and copies the data to your clipboard. Nothing is sent anywhere. In StudyFlow: **Paste → preview → Apply** (with **Undo**). Apna College is the source of truth for SigmaX lectures: everything before your furthest finished Java lecture counts as done, and lectures after it that StudyFlow has ticked but Apna hasn't are un-ticked. Re-watching a finished topic on a later day counts as revising it.

## App updates

Settings → **App version** shows `Version <short git SHA> · <build time IST>`. The app checks `version.json` (fetched past every cache) when it opens, every 30 minutes and when it comes back into view, and shows **New version ready — Update now**. Update now asks the service worker for the new version, skips waiting and reloads; if no worker is ready it clears the old cache and reloads past it.

A Safari **Add to Dock** app has its own storage, separate from Safari tabs. Re-adding it creates an empty app: import your latest backup (Settings → Backup) or update from Apna College to get your data back.

## Run it on your Mac

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # planner rules, Apna import, GSoC, backup, acceptance checks, sync
npm run build    # production build in dist/
```

## Publish it (permanent HTTPS URL, free)

1. Create an empty GitHub repo named `studyflow` and push this folder to `main`.
2. In the repo, go to **Settings → Pages → Source: GitHub Actions**.
3. The workflow in `.github/workflows/deploy.yml` tests, builds and publishes to `https://<your-username>.github.io/studyflow/`.

## Turn on sync (free Supabase project)

1. Create a project at supabase.com.
2. In **SQL Editor**, paste [`supabase/schema.sql`](supabase/schema.sql) and click Run. It's safe to run again.
3. Under **Project Settings → API**, copy the Project URL and the **publishable / anon** key. Never use the service-role or secret key.
4. In StudyFlow, go to **Settings → Cloud sync**, paste both, then create an account. Do this on each device with the same email.
5. Optional: add the URL and key as repo *variables* `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` so new devices come pre-connected.

**Notes**

- Free projects pause after a week without activity. Daily use keeps yours awake; if it does pause, resume it in the dashboard.
- Every overwritten version is kept in `sf_record_history`.
- **Settings → Backup** exports a JSON file you control.

## iPhone widget (Scriptable)

1. Turn on sync and sign in.
2. Go to **Settings → iPhone widget → Create widget script**, then **Copy**.
3. In Scriptable, tap +, paste the script and name it StudyFlow. Run it once and allow notifications; this schedules reminders for 7 days.
4. Add a Scriptable widget to your Home Screen and pick StudyFlow.
5. Optional: create a Shortcuts automation that runs the script every morning, which refreshes your reminders daily.

The widget reads a read-only summary with a random token. To revoke the token, tap **Revoke and make a new token**. [`scriptable/StudyFlowWidget.js`](scriptable/StudyFlowWidget.js) is a template; the app generates a filled-in copy for you.

## GSoC 2027 sub-goal

Your SigmaX courses stay the main goal. GSoC 2027 sits beside them as a goal of 47 tasks in 9 milestones: Java first, with JabRef as the main organisation and OpenMRS as a light second one (one small fix by 17 Feb, as the session's "small fixes across different orgs" advises), so 18 Feb has a fallback with history. The milestones follow the SigmaX GSoC mentorship session, and each of its must-watch parts sits right before the step it explains.

| Milestone | Window | From the SigmaX session |
| --- | --- | --- |
| How to prepare: Mac set up, Git practised, org chosen | – 31 Dec | How to prepare + The PLAN (32:00–52:50, 2:09–2:14, 2:30–2:39) |
| How to prepare: Gradle and JUnit with your SigmaX DSA code | – 31 Dec | "Be strong in one language" |
| Explore your org like the session demo: JabRef on your Mac | – 10 Jan | Live demo of exploring an org (1:00:00–1:25:50) |
| First floor: join the JabRef and OpenMRS communities | – 24 Jan | "First floor" (Dec–Jan): explore orgs, join communities, ask "Can I work on this?" |
| First floor: small fixes in JabRef and OpenMRS | – 17 Feb | Small fixes across orgs, then a mid-level issue; a selected proposal (1:50–2:07) |
| Orgs announced 18 Feb: pick your 2027 project | 18 – 24 Feb | Keep contributing until orgs are announced |
| The apartment: a significant pull request and your proposal | – 14 Mar | "The apartment" (Feb–Mar): significant issue, discussions, proposal reviewed by mentors |
| Apply early in the window | 15 – 20 Mar (applications close 30 Mar, 11:30 pm IST) | |
| April exams: light touch until results | 21 Mar – 28 Apr (results 29 Apr) | |

Everything the application needs is due 14 Mar, the day before the form opens. The tasks finished in the 24 Dec setup session (tools installed, Git practised, first pull request merged, org chosen) are ticked when the plan arrives, with no study time counted. Daily time grows by what the goal's busiest stretch needs (45 minutes a study day), so course finish dates stay where they were; **Keep my old hours** on Today undoes that. Updating from the first version of the plan keeps any task you logged work on and doesn't add time again. Ticking a GSoC task asks for no rating and creates no revisions. Change a milestone's dates or a task's minutes in Courses → GSoC 2027; pause the goal with its switch in Settings → Course allocation. The SigmaX GSoC recording becomes the first watch task (its first 35 must-watch minutes) instead of 2 h 51 min of Java DSA; if you already watched all of it, its two later parts are ticked too.

## Update from Apna College: daily routine

1. **Once:** in StudyFlow, Courses → **Update from Apna College** → drag **StudyFlow: copy progress** to Safari's Favorites bar (or **Copy code** and paste it into an existing bookmark's address).
2. **Daily:** on apnacollege.in (logged in) click the bookmark, then in StudyFlow tap **Apna progress last updated … — Update now** on Today → **Paste → Apply**.

- **First import:** finished lectures count as *done before StudyFlow* (no time; revisions start at the 7-day review).
- **Later imports:** newly finished lectures are logged on the day Apna says, with your real minutes (capped at 3× the video length). A video counts as done when Apna marks it complete, or when you've watched 90% of it.
- **What's imported:** videos become lectures, tests/quizzes become problems; PDFs, embeds and certificates are skipped. Welcome, Telegram, certificate, feedback, mentorship-session, upcoming and installation sections are skipped by default; change any section's course in the preview.
- **Re-importing is safe:** nothing is duplicated, and topics you deleted stay deleted.

## Course data by hand

StudyFlow never invents lecture counts. Add topics in **Courses** (count + minutes each), or import a CSV:

```csv
track,module,topic,title,kind,duration_min,problems_target
Java DSA,<module>,<topic>,<lecture title>,lecture,30,
```

Then open your current lecture (e.g. Merge Sort) and tap **Done up to here** to mark earlier work as finished before StudyFlow.

## Security and privacy

- **No accounts or passwords are stored by StudyFlow.** Apna College is read only through the bookmark, in your own logged-in browser tab.
- **Data stays on your device** (IndexedDB) unless you turn on sync to **your own** Supabase project. There, Row Level Security limits every row to your user, and only the publishable key is used.
- **A strict Content Security Policy** lets the app run only its own code and connect only to itself and `*.supabase.co`.
- **The widget** reads a summary through a revocable random token. It never uses your password.
- **This repository contains code only**, never your course data or progress.

## Project layout

```
src/engine/      planner (scheduler, revisions, derive), Apna import, bookmark, GSoC goal, backup, analytics, CSV (pure TS, tested)
src/lib/         app updates, calendar export, widget script
src/db.ts        IndexedDB schema (Dexie)
src/store.ts     every write goes through here and is queued for sync
src/sync.ts      Supabase push/pull, auth, widget feed
src/views/       Today, Plan, Courses, Insights, Settings, Quick log
supabase/        schema.sql: tables, RLS, functions
scriptable/      widget script template
```

## Maintenance

- Run `npm outdated` every few months, then `npm update` and `npm test`.
- After each iOS release, check Add to Home Screen, offline use and the widget.
- Export a backup monthly.
