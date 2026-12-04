# Team Status App

Dashboard showing the status of every team member and project.

For now it runs **without connecting to Jira**. Data comes from:

- **Fake data**: invented demo tickets (`npm run load-fake`)
- **Jira CSV export**: a file you download from Jira's website with the normal
  Export button (`npm run import-csv -- file.csv`)

The database is **MongoDB** (set `MONGODB_URI` in `.env`; a local install works). Old SQLite data can be copied in with
`npm run migrate-to-mongo`. SQLite still works with `DB_DRIVER=sqlite` until the SQLite code is removed.

If Jira is connected later, it is **read-only**: all Jira access goes through
`server/jira/client.js`, which can only read. Tests enforce this.

Build plan: `Team-Status-App-Build-Plan.docx`. The approved UI design is
`design/team-status.html`.

## Status: Step 5 of 7 (CSV upload in the browser)

Everyone must log in. **Admins** see the whole team and manage users.
**Users** see only the tickets assigned to their Jira person; the server never sends them anything else.

## Setup

Needs Node 22.13 or newer (you have Node 24).

1. Install packages: `npm install`
2. Copy `.env.example` to `.env` (you can leave everything empty)
3. Load demo data: `npm run load-fake`
4. Optional, load a Jira CSV: `npm run import-csv -- samples/jira-export-sample.csv`
5. See what is loaded: `npm run show-data`
6. Run the tests: `npm test`
7. Create your admin login: `npm run create-admin`
8. Start the server: `npm run dev`, then open http://localhost:3000 and log in

## Getting a CSV from Jira

1. In Jira, open **Filters > View all issues** (or any search).
2. Search for what you want, for example `project = PROF`.
3. Click **Export > Export CSV (all fields)**.
4. Log in as admin, open **Data**, upload the file, check the preview and click **Import**.
   (Or from the terminal: `npm run import-csv -- "C:\path\to\the\file.csv"`.)

Importing a project replaces that project's old data (for example, a real PROF
export replaces the fake PROF tickets). Other projects stay. To start again from
nothing, delete the `data` folder.

A CSV has no status history, so "rework" (QA sending a ticket back) is only
available from fake data, or later from Jira.

## Project layout

```
server/
  config.js          reads and checks .env
  db.js              old SQLite schema and connection (kept for the migration)
  repo/              the data layer: every database question is a method here (see docs/MONGODB-DESIGN.md)
  store.js           saves data from any source into the database
  sources/fake.js    invented demo data
  sources/csv.js     reads a Jira CSV export
  statuses.js        groups Jira status names into dashboard columns
  dashboard.js       builds the data for the dashboard page (/api/dashboard)
  users.js           users, hashed passwords, sessions
  auth.js            login/logout, who may see what, users API
  data-routes.js     admin CSV upload (preview + import), list and remove projects
  jira/client.js     READ-ONLY Jira client (for later, not used yet)
  index.js           web server
scripts/             npm run load-fake / import-csv / show-data / check-jira
samples/             a small made-up Jira CSV to try the import
test/                tests (no Jira needed)
public/              dashboard, login, account, users and data pages
design/              approved dashboard design (fake data, reference only)
data/                the database file (not saved in git)
```
