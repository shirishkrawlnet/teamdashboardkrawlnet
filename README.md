# Team Status App

Internal dashboard: the ticket status of every team member and project, taken from Jira.
**Admins** see the whole team and manage users. **Users** see only the tickets their Jira person worked on;
the server never sends them anything else.

The dashboard has three tabs:

- **Timeline**: one person's tickets as bars over time (status, who had it, time logged, hand-overs).
- **Overview**: open work by status, rework, time logged vs estimate, comments, blockers, per team, member and project.
- **Idle time**: per person and weekday (Mon to Fri), hours logged against a working day (Settings, 8h by default),
  idle hours, and whether a ticket was in progress. It is an estimate: people who do not log time in Jira look idle.

Jira is **read-only**: the app never changes anything in Jira. All Jira access goes through
`server/jira/client.js`, which can only read (endpoint allow-list). Tests enforce this.
Both normal and scoped API tokens work (a scoped token needs the scopes `read:jira-work` and `read:jira-user`).

The database is **MongoDB**. The approved UI design is `design/team-status.html` (fake data, reference only).
Plan, collections and migration notes: `docs/MONGODB-DESIGN.md`. Build progress: `STEPS.md`.

## Setup

Needs **Node 22.13 or newer** and a **MongoDB** server (a local install is fine, for example
`winget install MongoDB.Server` on Windows, which runs as a service on port 27017).

1. Install packages: `npm install`
2. Copy `.env.example` to `.env` and set at least:
   - `MONGODB_URI` (for a local MongoDB: `mongodb://127.0.0.1:27017`) and `MONGODB_DB` (default `team_status`)
   - `TOKEN_KEY`: create it with `npm run make-key`. It encrypts the saved Jira tokens. **Never change or share it.**
3. Create your admin login: `npm run create-admin`
4. Start the server: `npm run dev`, then open http://localhost:3000 and log in

### Getting data in

Pick one (or both), as admin:

- **Jira sync (normal way).** Users page: add the users, open "Jira tokens" under each one and add their Jira API token
  (site like `https://your-company.atlassian.net`, the account email, the token), then click **Test**.
  Data page: **Jira sync**. It fetches each user's tickets and history (first the last 90 days, then only what changed).
  Afterwards, on the Users page, link each user to their **Jira person** (the list fills from loaded tickets).
- **CSV export.** Jira: Filters > View all issues > Export > Export CSV (all fields). Data page: upload it, check the
  preview, click **Import**. Importing a project replaces that project's old data; other projects stay.
  A CSV has no status history, so rework and the Idle time "active ticket" check need Jira sync data.
- **Fake data** for trying things out: `npm run load-fake` (do not use it on a real server).

Settings page (admin): dashboard numbers (stale days, WIP limit, period, sync interval, working day), status columns
(fix a wrong automatic grouping), and people (team, role, hide people who are not on your team).

### Start again from nothing

Set a new `MONGODB_DB` name in `.env` (an empty database), then repeat steps 3 and 4. Nothing else needs deleting.
Your old data stays in the old database.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start on http://localhost:3000 (restarts when server files change) |
| `npm start` | Start without the auto-restart (for a server) |
| `npm test` | All tests; no Jira or network needed |
| `npm run test:mongo` | The same tests on a temporary MongoDB (the first run downloads it) |
| `npm run create-admin` | Create an admin login |
| `npm run make-key` | Make a `TOKEN_KEY` |
| `npm run import-csv -- file.csv` | Load a Jira CSV from the terminal |
| `npm run show-data` | Show what is loaded |
| `npm run load-fake` | Load invented demo tickets |
| `npm run check-jira` | Check the Jira connection from `.env` (read-only) |
| `npm run migrate-to-mongo` | Copy an old SQLite file (`data/team-status.db`) into MongoDB; refuses to overwrite unless `-- --replace` |

## Old SQLite database

The app used SQLite (a file in `data/`) before MongoDB. That code is still there, only for `npm run migrate-to-mongo`
and `DB_DRIVER=sqlite`; it is planned to be removed (step M5 part 2 in `STEPS.md`).

## Project layout

```
server/
  config.js            reads and checks .env
  repo/                the data layer: every database question is a method here (index, mongodb, sqlite)
  db.js                old SQLite schema and connection (kept for the migration)
  store.js             saves data from any source into the database
  sources/fake.js      invented demo data
  sources/csv.js       reads a Jira CSV export
  statuses.js          groups Jira status names into dashboard columns
  settings.js          dashboard numbers an admin can change
  dashboard.js         data for the Overview tab (/api/dashboard)
  timeline.js          data for the Timeline tab (/api/timeline); who "worked on" a ticket
  idle.js              data for the Idle time tab (/api/idle)
  users.js, auth.js    users, hashed passwords, sessions, login/logout, who may see what
  admin-routes.js      Settings page API (numbers, status columns, people)
  data-routes.js       admin CSV upload and Jira sync API, list and remove projects
  jira-connections.js  Jira tokens per user (encrypted), Test button
  secret.js            encryption of the Jira tokens (TOKEN_KEY)
  jira/client.js       READ-ONLY Jira client (normal and scoped tokens)
  jira/sync.js         read-only Jira sync with the saved tokens
  index.js             web server
scripts/               the npm run commands above
samples/               a small made-up Jira CSV to try the import
test/                  tests (no Jira needed)
public/                dashboard (index, timeline.js, idle.js), login, account, users, data and settings pages
design/                approved dashboard design (reference only)
docs/                  MONGODB-DESIGN.md
data/                  old SQLite file (not saved in git)
```
