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
- **Database: SQLite** via built-in `node:sqlite` (file `data/team-status.db`, not in git).
  The Word plan (`Team-Status-App-Build-Plan.docx`) still describes MongoDB and a live
  Jira sync. That plan is **outdated** on those points: the user moved to SQLite and CSV first.
- **No Jira connection for now.** Data comes from fake data (`npm run load-fake`) and
  Jira CSV exports uploaded on the admin **Data** page (or `npm run import-csv`).
- **Jira is strictly read-only, always.** If Jira is connected later, all access goes through
  `server/jira/client.js` (only `get` + `searchJql`, endpoint allow-list). Never add any
  code that writes to Jira. `test/jira-client.test.js` must keep passing.
- **Jira API token is NOT entered per user.** One read-only token for the whole app, kept in
  `.env` for now. Later, if needed, an admin-only "Jira connection" page (token encrypted,
  never shown again, Test connection button). Not on the Users page.
- **Roles:** admin sees everything; user sees only tickets assigned to their "Jira person"
  (the assignee name linked on the Users page). The server filters; never trust the browser.
- **Different Jira sites are expected.** Projects from several sites may share a key
  (e.g. two sites with PROF). Today projects are keyed by key only, so a second PROF
  upload replaces the first. Plan: identify projects by site + key (step 6 or the Jira step).

## Working style the user wants
- One step at a time. Do not build several steps at once.
- After each step: run `npm test`, explain in plain, short words what changed and how to
  check it, then wait for the user. The user prefers short answers.
- Save to git only when the user confirms a step works.
  Steps 1–5 are committed on `main` (first commit, 2026-11-03). Not pushed to GitHub yet.
- When the user asks a question and says "do nothing", only answer.

## Status (see STEPS.md for the table)
- Steps 1–4 done: setup, data (fake + CSV), dashboard on real data, login + users.
- Step 5 (CSV upload in the browser) built; the user confirmed a real 84.5 MB export uploads.
  Big files work because `public/csv-trim.js` keeps only `CSV_COLUMNS` (in
  `server/sources/csv.js`) before upload (max 500 MB file, 50 MB after trimming).
- Next: step 6, admin screens (status groups, members/teams, settings), then step 7
  (harden + deploy). Live read-only Jira sync is "later, only if approved".

## Known issues to raise or fix next (user has not decided yet)
1. **Jira export cap:** the user's export had exactly 10,000 tickets, which means Jira cut it
   off. Advise exporting per project or by date (e.g. `updated >= -90d`). Proposed fix:
   warn on the Data page when a file has exactly 1,000 or 10,000 tickets.
2. **Stale preview:** after removing projects on the Data page, an open preview still says
   "Replaces N tickets". Proposed fix: refresh or clear the preview after a removal.
3. **Empty "Jira person" list:** it lists assignees from loaded tickets. It was empty because
   all projects had been removed and the real export was not imported yet. Not a bug.

## Commands
- `npm test`: all tests (no Jira or network needed)
- `npm run dev`: start on http://localhost:3000 (restarts on server file changes)
- `npm run create-admin`, `npm run load-fake`, `npm run import-csv -- file.csv`, `npm run show-data`
- Run commands from `C:\Users\shirish\team-status-app` (not the old `team-dashboard-demo` folder).
