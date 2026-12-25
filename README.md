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

## How the scheduler decides

The plan is rebuilt from your current state every time you log. Yesterday's list is never copied forward.

1. **Capacity:** minutes for that weekday, minus commitments. Rest days get 0, and today also subtracts what you've already logged.
2. **Moved tasks first:** tasks you dragged or moved stay on the day you chose.
3. **Due revisions:** oldest first, using at most 25% of the day. Overflow moves to the next day, so revisions are delayed but never dropped.
4. **Deadline work:** a goal milestone with a due date (GSoC 2027), or a course with a target date, gets the minutes a day that finish it on time, using at most half the day. A milestone with a start date isn't planned before it.
5. **Course time:** shared by weights (Java DSA 40, Problem Solving 30, Aptitude 15, Web Dev 15). Each slot goes to the course furthest below its weekly share. Each course also has a weekly minimum, so all four keep moving.
6. **Same-day revision:** when the plan finishes a topic, its same-day revision is added, within a 10% overload allowance.
7. **Splitting:** lectures split across days only if both pieces are at least 20 minutes.

A missed lecture stays first in its course queue and returns at that course's next slot, so tomorrow never gets a whole missed day. Each task shows a plain-language reason. Completion dates come from simulating forward until each course is finished.

**Mastery:** a topic counts as mastered when you've watched it, rated your understanding at least 4/5 and done the 7-day revision. Depending on the course, you must also have implemented it without help and/or solved its target number of problems unaided. Topics you mark as done from before StudyFlow get 7- and 30-day revisions only, so a big back-fill doesn't block new lectures.

**Syllabus first (Java DSA, automatic):** you continue from your furthest finished lecture (Update from Apna College counts any skipped lecture before it as done) and lectures come before everything else in that course. You revise a little every study day: one short review about a week after each topic, or on a day with none due an older topic (pre-StudyFlow first) or a 10-minute recap of the topic you finished last, using at most 10% of the day. Implement and practice tasks, practice-session recordings and 30-day reviews wait. When the last lecture is done, the course's whole share of the day switches to the full revision by itself, every topic in syllabus order, then its practice. It is switched on automatically; the switch in Courses → Java DSA is only for turning it off.

All of these settings can be changed in the app.

## Run it on your Mac

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 27 tests: scheduler guarantees, Apna import, sync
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

## Update from Apna College (recommended)

**Courses → Update from Apna College** brings in your lecture lists and progress, and you repeat it each day:

1. **Once:** drag **StudyFlow: copy progress** from that screen to Safari's Favorites bar.
2. **Daily:** open apnacollege.in in Safari while logged in, click the bookmark, then in StudyFlow tap **Paste → Apply**.

The bookmark reads the same course outline the Apna College course player uses: section and lecture titles, video lengths, and for each lecture whether it's completed, the seconds you spent and when. It reads no name, email or password, and sends nothing anywhere: the data goes to your clipboard and then into StudyFlow on your device.

- **First import:** lectures you already finished count as *done before StudyFlow*. They get 7- and 30-day revisions, and no time is logged.
- **Later imports:** lectures you finish are logged on the day you finished them, with your real minutes, and the plan is rebuilt.
- **What's imported:** videos become lectures, and tests/quizzes become problems. PDFs, embeds and certificates are skipped.
- **Sections:** welcome, live-session, feedback and "upcoming" sections are skipped by default. You can change which StudyFlow course each section feeds in the preview.
- **Re-importing is safe:** nothing is duplicated, and lectures you deleted in StudyFlow stay deleted.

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
src/engine/      scheduler, derived state, analytics, CSV, Apna import (pure TS, tested)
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
