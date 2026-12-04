# Build steps

We build one step at a time. After each step: run the tests, try it yourself,
then save it in git before starting the next step.

For now there's **no Jira connection**. Data comes from fake data and Jira CSV exports.
The database is MongoDB (default since M5). SQLite code is kept only until the company-server copy is done.

If Jira is connected later, it is **read-only**: the app never changes anything
in Jira, and the tests in `test/jira-client.test.js` must always pass.

| Step | What gets built | How you check it | Status |
|---|---|---|---|
| 1. Setup | Project skeleton, SQLite database, read-only Jira client (unused) | `npm test` passes | Done |
| 2. Data | Fake data + Jira CSV import into the database | `npm run show-data` shows projects and tickets | Done |
| 3. Real dashboard | Dashboard API + the approved design on database data | The page shows the loaded data | Done |
| 4. Login | Admin / user login; users see only their own tickets; Users page | Log in as admin and as a user | Done |
| 5. Upload in the app | Admin Data page: upload a CSV with preview, see and remove loaded projects | Upload a file, the dashboard updates | Done |
| 6. Admin screens | Settings page: status columns, people (team/role/hide), dashboard numbers | You can fix status groups and members without code | Done |
| 6b. Timeline tab | Dashboard gets 2 tabs: **Timeline** (each ticket a person worked on, now or before, as bars over time) and **Overview** (the old dashboard) | Pick a person, see their tickets including ones now with others | Done |
| 6c. Jira tokens per user | Admin adds one or more Jira API tokens per user (encrypted), with a Test button | Test says "Works: logged in to Jira as ..." | Done |
| 6d. Jira history sync | Use each user's tokens to fetch their tickets + history (read-only) | Timeline shows real reassignments | Done |
| M1. MongoDB design | Collections, config (`DB_DRIVER`, `MONGODB_URI`), driver installed: `docs/MONGODB-DESIGN.md` | Read the design; `npm test` passes | Done |
| M2. Data layer | All SQL moved behind one async repo (`server/repo/`); callers and tests use it; behavior unchanged | `npm test` passes, app works as before | Done |
| M3. MongoDB repo | `server/repo/mongodb.js` with the same methods; the same tests run on both databases | `npm test` and `npm run test:mongo` both pass | Done |
| M4. Migrate data | `npm run migrate-to-mongo` copies the SQLite data into MongoDB and compares counts (refuses to overwrite unless `--replace`) | Counts match | Done (tested on a temporary MongoDB; not yet run on the company server) |
| M5. Switch over | MongoDB becomes the default; docs updated; SQLite code removed | App runs on MongoDB | Part 1 done: MongoDB is the default, tested on a local MongoDB (user OK 2026-12-04). Part 2 (remove SQLite code) waits for the company-server copy |
| 6e. Idle time tab | Third dashboard tab: per person and weekday (Mon to Fri) hours logged vs a working day (Settings, 8h), idle hours, and whether a ticket was in progress; week total and week picker | Open the Idle time tab; try last week | Done |
| 7. Harden + deploy | Security, backups, README | Runs on a server for the team | To do |

## Step 6d checklist: Jira history sync

1. `npm run dev`, log in as admin, open **Data**. The new **Jira sync** box lists every saved token.
2. Click **Sync now**. The first sync goes back 90 days and can take a minute. The result says
   e.g. "42 tickets updated (last 90 days)".
3. Open the Dashboard → **Timeline**, pick the person (or log in as them): rows now show the real
   status steps (colors), ▲ status changes, red reassignment lines and ○ time logs. No dashed lines.
4. After that it syncs by itself every 30 minutes, fetching only what changed. Change this (or turn
   it off with 0) on **Settings** → "Jira sync every". "Full sync" fetches the whole period again.

Notes:
- Read-only: the app only reads from Jira (GET + search). Nothing in Jira is changed.
- Jira tickets are merged into projects you uploaded by CSV: same ticket = replaced by the Jira
  version (with history); other CSV tickets stay.
- If a login has no "Jira person" yet, the sync sets it to the token's Jira name.
- A project key that was already synced from a **different** Jira site is skipped (shown in the
  result), so two sites never mix.

## Step 6c checklist: Jira tokens per user

1. Stop the app (Ctrl+C) and run `npm run make-key` once (adds `TOKEN_KEY` to `.env`). Then `npm run dev`.
2. Log in as admin, open **Users**, click **Jira tokens** under a user.
3. Fill in a name (e.g. "Krawlnet Jira"), the Jira site, the Jira account email, the API token
   (made at id.atlassian.com → Security → API tokens) and, if you want, project keys. Click **Add token**.
4. Click **Test**: it should say "Works: logged in to Jira as ...". Nothing in Jira is changed.
5. Add a second token for the same user if they use another Jira site or project.

Keep `.env` safe and do not change `TOKEN_KEY`: without it the saved tokens cannot be read.

## Step 6b checklist: Timeline tab

1. `npm run load-fake` once (the fake data now has hand-overs between people), then `npm run dev`.
2. Log in as admin. The dashboard opens on **Timeline**. Pick a person in the dropdown.
3. Each row is one ticket: colored bar = its status over time, black line under it = when it was this
   person's, ○ = time they logged, ▲ = status change they made, red line = reassigned.
4. Rows saying **"Now with: ..."** are tickets this person worked on that belong to someone else now.
5. Click a row: the ticket opens with "Assigned to over time" and all comments.
6. Log in as a normal user: you only get your own timeline (no dropdown).

"Worked on" = logged time on it, changed its status, or it was assigned to them at any time.
A comment alone does not count. A Jira CSV has only time logs and the current assignee, so for
CSV data the reassignments and status changes are missing (they come with Jira later).

## Step 6 checklist (your side)

1. `npm test`: all tests should pass.
2. `npm run dev`, log in as admin, click **Settings** at the top.
3. **Status columns:** pick a different column for one status (e.g. a status of yours that landed in the
   wrong column). Open the Dashboard: those tickets moved. Set it back to "Automatic" to undo.
4. **People:** change someone's team, then check the Team filter on the Dashboard. Tick **Hide** for someone
   who is not on your team: they and their tickets disappear from the team dashboard.
5. **Dashboard numbers:** change "Stale after" to 5 and Save. The Dashboard now says "no update in 5+ days".
6. Log in as a normal user: there is no Settings link, and /settings sends you back to the dashboard.
7. If all good: say **"step 6 OK"** (save in git), then **"go step 7"**.

Notes:
- Team/role/hide changes are kept when you import new CSVs, and the person is kept even if all their tickets are removed.
- A hidden person still sees their own tickets when they log in.
- Not in this step: telling apart the same project key from different Jira sites (planned with the Jira step).

## Step 5 notes (CSV upload)

- Nothing is saved until you click **Import**. A broken file shows an error and changes nothing.
- Big "all fields" exports (up to 500 MB) are fine: the browser keeps only the ~20 columns the app reads
  before uploading. If it is still over 50 MB, export fewer tickets (e.g. add `AND updated >= -90d`).
- Removing a project only deletes it from this app. Nothing in Jira is changed.
- Every import and removal is written to the server window (who, when, which projects).
- `npm run import-csv` still works from the terminal if you prefer it.
