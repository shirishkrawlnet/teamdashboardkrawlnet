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
| 5. Upload in the app | Admin Data page: upload a CSV with preview, see and remove loaded projects | Upload a file, the dashboard updates | Built, waiting for your check |
| 6. Admin screens | Status groups, members/teams, settings | You can fix status groups and members without code | To do |
| 7. Harden + deploy | Security, backups, README | Runs on a server for the team | To do |
| Later (optional) | Read-only Jira sync, only if approved | `npm run check-jira` | Not planned yet |

## Step 5 checklist (your side)

1. `npm test`: all tests should pass.
2. `npm run dev`, log in as admin, click **Data** at the top.
3. Upload `samples/jira-export-sample.csv` (or a real Jira export): check the preview, then click **Import**.
4. Open the **Dashboard**: the DEMO project (or your real projects) shows up.
5. Optional: when your real data is in, **Remove** the fake projects (AMAZON, EBAY, FASHION, FLIPKART, PROF, SHOPEE).
   If a real export has the same project key (e.g. PROF), importing it replaces the fake one automatically.
6. Log in as a normal user: there is no Data link, and /data sends you back to the dashboard.
7. If all good: save in git, then say **"go step 6"**.

Notes:
- Nothing is saved until you click **Import**. A broken file shows an error and changes nothing.
- Big "all fields" exports (up to 500 MB) are fine: the browser keeps only the ~20 columns the app reads
  before uploading. If it is still over 50 MB, export fewer tickets (e.g. add `AND updated >= -90d`).
- Removing a project only deletes it from this app. Nothing in Jira is changed.
- Every import and removal is written to the server window (who, when, which projects).
- `npm run import-csv` still works from the terminal if you prefer it.
