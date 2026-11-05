# Build steps

We build one step at a time. After each step: run the tests, try it yourself,
then save it in git before starting the next step.

For now there's **no Jira connection**. Data comes from fake data and Jira CSV exports.
The database is SQLite (built into Node, nothing to install).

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
| 6d. Jira history sync | Use each user's tokens to fetch their tickets + history (read-only) | Timeline shows real reassignments | Next |
| 7. Harden + deploy | Security, backups, README | Runs on a server for the team | To do |
| Later (optional) | Read-only Jira sync, only if approved | `npm run check-jira` | Not planned yet |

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
