# Team Status App: notes for Claude

Read this first. Also read `STEPS.md` (progress) and `README.md` (setup, layout).
This file carries over the decisions from the first chat, where the app was planned and built.

## What the app is
An internal dashboard where an admin sees the ticket status of every team member and
project: tickets worked, open work by status (To Do / In Progress / Code Review / In QA /
Blocked / Done), rework, time logged vs estimate, comments, blockers, and short written
summaries per team, member and project. Normal users see only their own tickets.

The approved look is `design/team-status.html` (fake data, reference only). Keep the real
pages consistent with it: sober, light/dark tokens, no frameworks.

## Decisions (do not change without asking)
- **Keep it simple, CRUD style.** Node + Express, plain HTML/JS pages in `public/`, no build step.
- **Database: MongoDB (user's choice, 2026-12-03; default since M5 on 2026-12-04).** The app runs on a
  **local MongoDB** now (service on this PC, `MONGODB_URI` in `.env`, database `team_status`); the SQLite data was
  migrated into it with `npm run migrate-to-mongo` (all counts matched) and the user checked the pages. The
  **company server** copy is postponed (user, 2026-12-04). Design: `docs/MONGODB-DESIGN.md`. M1 to M4 and M5 part 1
  (MongoDB is the default) are done. All database work is behind the async **repo** (`server/repo/`; callers never
  write SQL; `npm run test:mongo` runs the same tests on a temporary MongoDB). `DB_DRIVER=sqlite` still works.
  **Next (M5 part 2):** after the company-server copy, remove the SQLite code (`server/repo/sqlite.js`, `server/db.js`,
  the migration script). Do not remove it before: the migration script needs it.
- **SQLite (old)** via built-in `node:sqlite` (file `data/team-status.db`, not in git, kept as a backup).
  The Word plan (`Team-Status-App-Build-Plan.docx`) still describes MongoDB and a live
  Jira sync. That plan is **outdated** on those points: the user moved to CSV first, then SQLite, now MongoDB.
- **Jira connection: starting now (user's choice, 2026-11-03).** Until the sync is built, data
  comes from fake data (`npm run load-fake`) and Jira CSV exports on the admin **Data** page.
  The user accepts that Jira will see API use once tokens are used.
- **Jira is strictly read-only, always.** If Jira is connected later, all access goes through
  `server/jira/client.js` (only `get` + `searchJql`, endpoint allow-list). Never add any
  code that writes to Jira. `test/jira-client.test.js` must keep passing.
- **Jira API tokens are per user (changed by the user on 2026-11-03).** The user wants to fetch
  each user's own Jira ticket history, so the **admin** adds Jira tokens **per user** on the
  Users page ("Jira tokens" under each user), and a user can have **several** (different sites
  or projects). Table `jira_connections`, encrypted with AES-256-GCM using `TOKEN_KEY` in `.env`
  (`npm run make-key`), never sent back to the browser, Test button reads only `/myself`.
  Both normal and **scoped** tokens work (user's request 2026-12-04): the client tries the site address, and on a 401 looks
  up the cloudId (public `/_edge/tenant_info`, no login) and retries once via `api.atlassian.com/ex/jira/<cloudId>`.
  A scoped token needs the scopes `read:jira-work` and `read:jira-user`.
  Users do not enter tokens themselves (not asked for). The read-only sync (step 6d) uses them.
- **Roles:** admin sees everything; user sees only tickets their "Jira person" (linked on the
  Users page) **worked on**: assigned now or before, logged time, or changed the status
  (`workedOnKeys` in `server/timeline.js`, used by both tabs; user's choice 2026-11-05, so a
  ticket that moved to someone else still shows, marked "now with ..."). The server filters;
  never trust the browser. Admins have **"View as"** (header dropdown, `?as=<Jira person>`):
  both tabs then show exactly what that user sees; `as=` is ignored for normal users.
  The admin's person pickers list only **registered users** (active login with a Jira person
  linked), not every Jira assignee (user's choice, `timelinePeople`). The admin's whole-team
  Overview also counts only registered users (`getDashboard(..., { onlyRegistered })`):
  tickets of non-registered assignees are left out; unassigned tickets stay.
- **Different Jira sites are expected.** Projects from several sites may share a key
  (e.g. two sites with PROF). Today projects are keyed by key only, so a second PROF
  upload replaces the first. Plan: identify projects by site + key (step 6 or the Jira step).

## Working style the user wants
- One step at a time. Do not build several steps at once.
- After each step: run `npm test`, explain in plain, short words what changed and how to
  check it, then wait for the user. The user prefers short answers.
- Save to git only when the user confirms a step works.
  Everything up to step 6c is committed on `main` and pushed to GitHub
  (`origin` = github.com/shirishkrawlnet/teamdashboardkrawlnet, private).
- When the user asks a question and says "do nothing", only answer.

## Status (see STEPS.md for the table)
- Steps 1–4 done: setup, data (fake + CSV), dashboard on real data, login + users.
- Step 5 (CSV upload in the browser) built; the user confirmed a real 84.5 MB export uploads.
  Big files work because `public/csv-trim.js` keeps only `CSV_COLUMNS` (in
  `server/sources/csv.js`) before upload (max 500 MB file, 50 MB after trimming).
- Step 6 (admin Settings page: status overrides `status_map`, people team/role/hidden
  `members.edited/hidden`, dashboard numbers `settings`) done (user OK 2026-11-05).
  Site + key project identity was deliberately left out of step 6 (needs a schema change of
  issue keys); planned with the Jira step.
- Step 6b (user request): dashboard has 2 tabs. **Timeline** (first): one person's tickets as
  bars over time (`server/timeline.js`, `public/timeline.js`, `/api/timeline`; admin picks a
  person, a user always gets their own). "Worked on" = logged time OR changed status OR
  assigned at any time (table `assignments`); a comment alone does NOT count (user's rule).
  **Overview** (second): the old dashboard. Done (user OK 2026-11-05).
- Step 6c: Jira tokens per user on the Users page. Done (user OK 2026-11-05).
- Step 6d: read-only Jira sync (`server/jira/sync.js`, Data page "Jira sync" box,
  `/api/data/jira-sync`). Per token: JQL `assignee = / WAS currentUser() OR worklogAuthor =
  currentUser() OR status CHANGED BY currentUser()`, first `syncDays` (90) then incremental
  `updated >= -Nm`; changelog/comments/worklogs fetched in full when the search truncates them.
  Saved with `saveData(..., { merge: true, site })` (issues.source = 'jira', projects.site).
  Same key from another site is skipped (full site+key identity not done). Timer every
  `syncMinutes` (Settings, 0 = off). Done (user OK 2026-11-05); the user ran it against the
  real Jira (zyte.atlassian.net) successfully.
- Step 6e (user request 2026-12-04): **Idle time** tab (`server/idle.js`, `public/idle.js`, `/api/idle?week=0|-1..-50`). Option C chosen:
  logged hours per weekday vs a working day (setting `workHours`, default 8) plus "had an active ticket" (In Progress / Code Review / In QA,
  assigned to them, from history; CSV tickets have no history so never count). Day kinds: full / partial / unlogged / none. Today and future
  days are not added to totals. Admin sees registered, non-hidden people (or `?as=`); a user only their own row. It is an estimate: people who
  do not log time look idle; leave and holidays are not known.
- Next: step 7 (harden + deploy).

## Known issues to raise or fix next (user has not decided yet)
1. **Jira export cap:** FIXED (committed). The preview warns when a file has exactly
   1,000 or 10,000 tickets (`EXPORT_LIMITS` in `server/data-routes.js`).
2. **Stale preview:** FIXED (committed). An open preview re-runs after a project is removed.
3. **Empty "Jira person" list:** it lists assignees from loaded tickets. It was empty because
   all projects had been removed and the real export was not imported yet. Not a bug.

## Commands
- `npm test`: all tests (no Jira or network needed)
- `npm run dev`: start on http://localhost:3000 (restarts on server file changes)
- `npm run create-admin`, `npm run load-fake`, `npm run import-csv -- file.csv`, `npm run show-data`
- Run commands from `C:\Users\shirish\team-status-app` (not the old `team-dashboard-demo` folder).
