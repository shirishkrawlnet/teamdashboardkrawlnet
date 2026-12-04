# MongoDB migration: design (step M1)

Status: **M1 to M4 done** (design, config, data layer, MongoDB version, migration script; M4 tested on a temporary
MongoDB, not yet run on the company server). M5 (switch over and clean up) is still to do.

Decisions (user, 2026-12-03): MongoDB runs on the **company server**; the existing **SQLite data is
migrated**, not thrown away.

## How the code is organised now

All database work sits behind one object, the **repo** (`server/repo/`). Nothing else in the app
writes SQL or talks to a driver.

- `server/repo/index.js`: `openRepo(config)` picks the database from `DB_DRIVER` (`sqlite` | `mongodb`).
- `server/repo/sqlite.js`: the SQLite version (all the old SQL moved here, unchanged).
- `server/repo/mongodb.js`: the MongoDB version. It offers exactly the same methods and row shapes.
- Every repo method is `async`, so callers do not care which database is behind it.
- Routes use `ah(...)` from `server/async.js`, because Express 4 does not catch errors in async handlers.
- Tests open a database with `openTestRepo()` (`test/support.js`) and look at stored rows with its `rows()` / `count()`
  helpers, so the **same tests run on both databases**: `npm test` (SQLite) and `npm run test:mongo` (MongoDB, a
  temporary server is started by `mongodb-memory-server`, a dev-only package; nothing to install).

## The repo contract (what the MongoDB version must implement)

Row shapes stay as the SQLite column names (snake_case); `server/repo/sqlite.js` has a one-line comment
for each method.

| Area | Methods |
|---|---|
| Lifecycle | `ping`, `close` |
| Settings | `settingRows`, `setSettings` |
| Status overrides | `statusMapRows`, `setStatusOverride`, `clearStatusOverride`, `statusCounts`, `historyStatusNames` |
| People | `memberRows`, `memberExists`, `updateMember`, `adminMembers`, `registeredPeople` |
| Users + sessions | `userById`, `userByEmail`, `userRows`, `countActiveAdmins`, `insertUser`, `updateUser`, `setLastLogin`, `linkMemberIfMissing`, `insertSession`, `deleteExpiredSessions`, `sessionUserRow`, `deleteSession`, `deleteUserSessions` |
| Jira tokens | `connectionRows`, `connectionById`, `connectionIds`, `connectionSyncTimes`, `connectionsWithUser`, `insertConnection`, `deleteConnection`, `setConnectionTest`, `markSynced`, `markSyncFailed` |
| Projects + tickets | `projectRows`, `projectSummary`, `projectExisting`, `projectOnOtherSite`, `saveData`, `removeProjects` |
| Reading | `dashboardIssues`, `allStatusChanges`, `allComments`, `workedOnKeys`, `ticketDetails` |

## MongoDB collections

Times stay as numbers (milliseconds since 1970), as today. Numeric ids (`users.id`, `jira_connections.id`)
stay numbers, because the browser and `user_id` links use them; M3 keeps a small `counters` collection to
hand out the next id.

| Collection | One document is | Key / unique index |
|---|---|---|
| `projects` | a project: `key, name, source, loaded_at, site` | unique `key` |
| `issues` | a ticket **with its history embedded**: the ticket fields, plus arrays `status_changes[]`, `assignments[]`, `comments[]`, `worklogs[]` | unique `key`; indexes `project_key`, `assignee`, `status_changes.author`, `worklogs.author`, `assignments.to_name`, `assignments.from_name` |
| `members` | a person: `name, role, team, hidden, edited` (`hidden`, `edited` stay 0/1, as do `users.active`, `test_ok`, `sync_ok`) | unique `name` |
| `status_map` | an admin's column choice: `name` (stored lower-case), `group_id` | unique `name` |
| `settings` | one setting: `_id = key, value` | `_id` |
| `users` | a login: `id, email, name, role, member_name, password_hash, active, created, last_login` | unique `id`, unique `email` |
| `jira_connections` | a token: `id, user_id, label, base_url, email, token_enc, token_hint, projects, created, tested_at, test_ok, test_message, synced_at, sync_ok, sync_message, sync_from` | unique `id`; index `user_id` |
| `sessions` | `token_hash, user_id, created, expires` | unique `token_hash`, index `user_id` (expired ones are deleted on login, as in SQLite; no TTL index because `expires` is a number) |
| `counters` | `_id = "users" | "jira_connections", seq` | `_id` |

Why embed the history in the issue: the app always reads a ticket together with its history, a ticket
is always replaced as a whole on import or sync, and this removes the "delete children, insert children"
work and the join queries. The five SQLite tables `issues`, `status_changes`, `assignments`, `comments`,
`worklogs` become one collection.

How the SQL rules map over:

- `ON DELETE CASCADE` (project -> tickets, user -> tokens and sessions): done in the repo methods, in
  code, since MongoDB has no foreign keys. Same for pruning people who no longer have a ticket.
- Transactions: SQLite saved each import in one transaction. The MongoDB version has none (it works on a standalone
  server): `saveData` writes projects, then people, then tickets (each ticket replaced as a whole in one write), and the
  data is checked before anything is written. A crash half-way can leave a project partly loaded; loading it again fixes it.
  If the company server is a replica set, a transaction around these writes can be added.
- `workedOnKeys`: one query with `$or` over the indexed fields above.
- Dashboard counts (`projectSummary`, `adminMembers`): aggregation pipelines over `issues`.
- `COLLATE NOCASE` on status names: store the name lower-cased in `status_map`.

## Configuration

`.env` (see `.env.example`):

```
DB_DRIVER=mongodb                      # default is sqlite
MONGODB_URI=mongodb://user:pass@host:27017
MONGODB_DB=team_status
```

`DB_DRIVER=mongodb` is refused with a clear message until M3 is built. The `mongodb` npm package is installed.

## Open points for the company server (please confirm before M3/M4)

1. MongoDB version, and standalone or replica set (affects transactions).
2. A database user for the app with read and write on `team_status` only (no admin rights).
3. Is TLS required (`?tls=true` in the URI)? Which network or VPN can reach it from where the app runs?
4. Backups: who runs them (step 7 hardening needs this).

## Remaining steps

- **M4 (done)**: `npm run migrate-to-mongo` copies `data/team-status.db` into MongoDB (`MONGODB_URI`, `MONGODB_DB` in `.env`)
  and prints SQLite vs MongoDB counts per table. It only reads the SQLite file, refuses to write into a MongoDB database
  that already has data unless run with `--replace`, keeps tokens encrypted as they are (`TOKEN_KEY` must not change)
  and does not copy login sessions (everyone logs in again). `test/migrate.test.js` proves the app gives identical answers
  on the copy.
- **M5 part 1 (done, 2026-12-04)**: MongoDB is the default (`DB_DRIVER` defaults to `mongodb`); checked on a local MongoDB with the
  migrated data.
- **M5 part 2**: after the company-server copy, remove the SQLite code and update the docs.
