// MongoDB implementation of the data layer ("repo"). It offers exactly the same methods, and returns
// rows of exactly the same shape, as server/repo/sqlite.js. Collections and the reasons for them:
// docs/MONGODB-DESIGN.md. Highlights:
//   - a ticket is ONE document in `issues`, with its status_changes, assignments, comments and
//     worklogs embedded as arrays
//   - flags stay 0/1 numbers (hidden, edited, active, test_ok, sync_ok), as in SQLite
//   - users and jira_connections keep their numeric `id` (handed out by the `counters` collection)
//   - there are no foreign keys: cascades (project -> tickets, pruning people) are done here, in code
const { MongoClient } = require("mongodb");

const n = v => (v === undefined ? null : v);
const NO_ID = { projection: { _id: 0 } };
const CHUNK = 500;
const byAt = (a, b) => (a.at - b.at) || (a.i - b.i);

async function createMongoRepo({ uri, dbName }) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const db = client.db(dbName);
  const c = name => db.collection(name);

  // Unique keys and the indexes the queries below rely on
  await Promise.all([
    c("projects").createIndex({ key: 1 }, { unique: true }),
    c("members").createIndex({ name: 1 }, { unique: true }),
    c("issues").createIndex({ key: 1 }, { unique: true }),
    c("issues").createIndex({ project_key: 1 }),
    c("issues").createIndex({ assignee: 1 }),
    c("issues").createIndex({ "status_changes.author": 1 }),
    c("issues").createIndex({ "worklogs.author": 1 }),
    c("issues").createIndex({ "assignments.to_name": 1 }),
    c("issues").createIndex({ "assignments.from_name": 1 }),
    c("users").createIndex({ id: 1 }, { unique: true }),
    c("users").createIndex({ email: 1 }, { unique: true }),
    c("jira_connections").createIndex({ id: 1 }, { unique: true }),
    c("jira_connections").createIndex({ user_id: 1 }),
    c("sessions").createIndex({ token_hash: 1 }, { unique: true }),
    c("sessions").createIndex({ user_id: 1 }),
  ]);

  // Next number for users and jira_connections
  const nextId = async name =>
    (await c("counters").findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" })).seq;

  const bulk = async (collection, ops) => {
    for (let i = 0; i < ops.length; i += CHUNK) await c(collection).bulkWrite(ops.slice(i, i + CHUNK), { ordered: true });
  };

  // People who no longer have any ticket, now or earlier, are dropped, unless a login is linked to
  // them or an admin edited them
  async function pruneMembers() {
    const [a, to, from, linked] = await Promise.all([
      c("issues").distinct("assignee"), c("issues").distinct("assignments.to_name"),
      c("issues").distinct("assignments.from_name"), c("users").distinct("member_name"),
    ]);
    const keep = [...new Set([...a, ...to, ...from, ...linked].filter(v => v != null))];
    await c("members").deleteMany({ edited: 0, name: { $nin: keep } });
  }

  // An issue row without the embedded arrays; src = the ticket's own source, else its project's
  const issueRow = (doc, projectSource) => {
    const { status_changes, assignments, comments, worklogs, _id, ...row } = doc;
    return { ...row, src: row.source ?? projectSource ?? null };
  };
  const projectSources = async () => new Map((await c("projects").find({}, NO_ID).toArray()).map(p => [p.key, p.source]));

  // One list per embedded array, with each item's ticket key: [{ issue_key, ...item }] sorted by time
  async function flatten(filter, field, keep) {
    const docs = await c("issues").find(filter, { projection: { _id: 0, key: 1, [field]: 1 } }).toArray();
    const rows = [];
    for (const d of docs) (d[field] || []).forEach((item, i) => rows.push({ issue_key: d.key, i, ...keep(item) }));
    return rows.sort(byAt).map(({ i, ...row }) => row);
  }
  const changeItem = h => ({ at: h.at, from_status: n(h.from_status), to_status: h.to_status, author: n(h.author) });

  return {
    kind: "mongodb",
    // Tests only: the MongoDB database handle
    raw: db,
    ping: async () => {
      try { return (await db.command({ ping: 1 })).ok === 1; } catch { return false; }
    },
    close: async () => { await client.close(); },

    // ---- settings
    settingRows: async () => (await c("settings").find().toArray()).map(s => ({ key: s._id, value: s.value })),
    setSettings: async pairs => {
      if (pairs.length) await bulk("settings", pairs.map(([k, v]) =>
        ({ updateOne: { filter: { _id: k }, update: { $set: { value: String(v) } }, upsert: true } })));
    },

    // ---- status overrides (names are case-insensitive: the lower-case name is the _id)
    statusMapRows: async () => (await c("status_map").find().toArray()).map(r => ({ name: r.name, group_id: r.group_id })),
    setStatusOverride: async (name, group) => {
      await c("status_map").updateOne({ _id: name.toLowerCase() }, { $set: { group_id: group }, $setOnInsert: { name } }, { upsert: true });
    },
    clearStatusOverride: async name => { await c("status_map").deleteOne({ _id: name.toLowerCase() }); },
    statusCounts: async () => (await c("issues").aggregate([
      { $group: { _id: { name: "$status", category: "$status_category" }, tickets: { $sum: 1 } } },
      { $sort: { tickets: -1 } },
    ]).toArray()).map(r => ({ name: r._id.name, category: r._id.category, tickets: r.tickets })),
    historyStatusNames: async () => {
      const [from, to] = await Promise.all([c("issues").distinct("status_changes.from_status"), c("issues").distinct("status_changes.to_status")]);
      return [...new Set([...from, ...to].filter(v => v != null))];
    },

    // ---- members
    memberRows: async () => (await c("members").find({}, NO_ID).sort({ name: 1 }).toArray())
      .map(m => ({ name: m.name, role: n(m.role), team: n(m.team), hidden: m.hidden ?? 0, edited: m.edited ?? 0 })),
    memberExists: async name => !!(await c("members").findOne({ name }, { projection: { _id: 1 } })),
    updateMember: async (name, changes) => {
      const set = { edited: 1 };
      for (const col of ["role", "team", "hidden"]) if (changes[col] !== undefined) set[col] = changes[col];
      await c("members").updateOne({ name }, { $set: set });
    },
    adminMembers: async () => {
      const [members, counts, logins] = await Promise.all([
        c("members").find({}, NO_ID).toArray(),
        c("issues").aggregate([{ $match: { assignee: { $ne: null } } }, { $group: { _id: "$assignee", tickets: { $sum: 1 },
          open: { $sum: { $cond: [{ $ne: ["$status_category", "done"] }, 1, 0] } } } }]).toArray(),
        c("users").find({ member_name: { $ne: null } }, { projection: { _id: 0, email: 1, member_name: 1, id: 1 } }).sort({ id: 1 }).toArray(),
      ]);
      const count = new Map(counts.map(r => [r._id, r]));
      const emails = new Map();
      for (const u of logins) emails.set(u.member_name, [...(emails.get(u.member_name) || []), u.email]);
      return members.map(m => ({
        name: m.name, role: n(m.role), team: n(m.team), hidden: m.hidden ?? 0, edited: m.edited ?? 0,
        tickets: count.get(m.name)?.tickets ?? 0, open: count.get(m.name)?.open ?? 0,
        logins: emails.has(m.name) ? emails.get(m.name).join(", ") : null,
      })).sort((a, b) => (a.hidden - b.hidden) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    registeredPeople: async () => {
      const names = await c("users").distinct("member_name", { active: 1, member_name: { $ne: null } });
      const members = new Map((await c("members").find({ name: { $in: names } }, NO_ID).toArray()).map(m => [m.name, m]));
      return names.map(name => {
        const m = members.get(name);
        return { name, role: n(m?.role), team: n(m?.team), hidden: m?.hidden ?? 0 };
      }).sort((a, b) => (a.hidden - b.hidden) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },

    // ---- users and sessions
    userById: async id => (await c("users").findOne({ id }, NO_ID)) || null,
    userByEmail: async email => (await c("users").findOne({ email }, NO_ID)) || null,
    userRows: async () => c("users").find({}, NO_ID).sort({ role: 1, name: 1 }).toArray(),
    countActiveAdmins: async () => c("users").countDocuments({ role: "admin", active: 1 }),
    insertUser: async u => {
      const id = await nextId("users");
      await c("users").insertOne({ id, email: u.email, name: u.name, role: u.role, member_name: n(u.member_name),
        password_hash: u.password_hash, active: 1, created: u.created, last_login: null });
      return id;
    },
    updateUser: async (id, fields) => {
      if (Object.keys(fields).length) await c("users").updateOne({ id }, { $set: fields });
    },
    setLastLogin: async (id, at) => { await c("users").updateOne({ id }, { $set: { last_login: at } }); },
    linkMemberIfMissing: async (userId, name) => {
      await c("users").updateOne({ id: userId, member_name: null }, { $set: { member_name: n(name) } });
    },
    insertSession: async (hash, userId, created, expires) => {
      await c("sessions").insertOne({ token_hash: hash, user_id: userId, created, expires });
    },
    deleteExpiredSessions: async now => { await c("sessions").deleteMany({ expires: { $lt: now } }); },
    sessionUserRow: async (hash, now) => {
      const s = await c("sessions").findOne({ token_hash: hash, expires: { $gt: now } });
      return s ? (await c("users").findOne({ id: s.user_id, active: 1 }, NO_ID)) || null : null;
    },
    deleteSession: async hash => { await c("sessions").deleteOne({ token_hash: hash }); },
    deleteUserSessions: async userId => { await c("sessions").deleteMany({ user_id: userId }); },

    // ---- Jira connections
    connectionRows: async () => c("jira_connections").find({}, NO_ID).sort({ user_id: 1, label: 1 }).toArray(),
    connectionById: async id => (await c("jira_connections").findOne({ id }, NO_ID)) || null,
    connectionIds: async () => (await c("jira_connections").find({}, { projection: { _id: 0, id: 1 } }).sort({ id: 1 }).toArray()).map(r => r.id),
    connectionSyncTimes: async () => c("jira_connections").find({}, { projection: { _id: 0, id: 1, synced_at: 1 } }).toArray()
      .then(rows => rows.map(r => ({ id: r.id, synced_at: n(r.synced_at) }))),
    connectionsWithUser: async () => {
      const [conns, users] = await Promise.all([c("jira_connections").find({}, NO_ID).toArray(), c("users").find({}, NO_ID).toArray()]);
      const byId = new Map(users.map(u => [u.id, u]));
      return conns.filter(x => byId.has(x.user_id)).map(x => ({
        id: x.id, label: x.label, site: x.base_url, projects: n(x.projects), syncedAt: n(x.synced_at),
        ok: n(x.sync_ok), message: n(x.sync_message), user: byId.get(x.user_id).name, member: n(byId.get(x.user_id).member_name),
      })).sort((a, b) => (a.user < b.user ? -1 : a.user > b.user ? 1 : 0) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    },
    insertConnection: async x => {
      const id = await nextId("jira_connections");
      await c("jira_connections").insertOne({ id, user_id: x.user_id, label: x.label, base_url: x.base_url, email: x.email,
        token_enc: x.token_enc, token_hint: x.token_hint, projects: n(x.projects), created: x.created,
        tested_at: null, test_ok: null, test_message: null, synced_at: null, sync_ok: null, sync_message: null, sync_from: null });
      return id;
    },
    deleteConnection: async id => { await c("jira_connections").deleteOne({ id }); },
    setConnectionTest: async (id, at, ok, message) => {
      await c("jira_connections").updateOne({ id }, { $set: { tested_at: at, test_ok: ok ? 1 : 0, test_message: message } });
    },
    markSynced: async (id, at, message) => {
      await c("jira_connections").updateOne({ id }, { $set: { synced_at: at, sync_ok: 1, sync_message: message } });
    },
    markSyncFailed: async (id, message) => {
      await c("jira_connections").updateOne({ id }, { $set: { sync_ok: 0, sync_message: message } });
    },

    // ---- projects and tickets
    projectRows: async () => (await c("projects").find({}, NO_ID).sort({ key: 1 }).toArray())
      .map(p => ({ key: p.key, name: p.name, source: p.source })),
    projectSummary: async () => {
      const [projects, stats] = await Promise.all([
        c("projects").find({}, NO_ID).sort({ key: 1 }).toArray(),
        c("issues").aggregate([{ $group: { _id: "$project_key", issues: { $sum: 1 },
          open: { $sum: { $cond: [{ $ne: ["$status_category", "done"] }, 1, 0] } },
          comments: { $sum: { $size: { $ifNull: ["$comments", []] } } },
          worklogs: { $sum: { $size: { $ifNull: ["$worklogs", []] } } },
          changes: { $sum: { $size: { $ifNull: ["$status_changes", []] } } } } }]).toArray(),
      ]);
      const by = new Map(stats.map(s => [s._id, s]));
      return projects.map(p => {
        const s = by.get(p.key) || {};
        return { key: p.key, name: p.name, source: p.source, loadedAt: n(p.loaded_at), issues: s.issues ?? 0, open: s.open ?? 0,
          comments: s.comments ?? 0, worklogs: s.worklogs ?? 0, changes: s.changes ?? 0 };
      });
    },
    projectExisting: async key => {
      const p = await c("projects").findOne({ key });
      return p ? { source: p.source, issues: await c("issues").countDocuments({ project_key: key }) } : null;
    },
    projectOnOtherSite: async (key, site) => !!(await c("projects").findOne({ key, site: { $nin: [null, site] } }, { projection: { _id: 1 } })),

    // Saves checked data (see server/store.js for the shape). merge: keep the project's other tickets;
    // site: the Jira site of these projects. Not one big transaction (a standalone MongoDB has none):
    // projects first, then people, then tickets (each ticket is replaced as a whole in one write).
    saveData: async (data, now, { merge = false, site = null } = {}) => {
      for (const p of data.projects) {
        if (!merge) {
          await c("projects").deleteOne({ key: p.key });
          await c("issues").deleteMany({ project_key: p.key });
        }
        const set = { name: p.name || p.key, source: data.source, loaded_at: now };
        if (site != null) set.site = site;
        await c("projects").updateOne({ key: p.key }, { $set: set, ...(site == null ? { $setOnInsert: { site: null } } : {}) }, { upsert: true });
      }

      // People: a role/team is only filled in where none is set yet, so an admin's edits are kept
      const people = new Map();
      const addPerson = (name, role = null, team = null) => {
        const p = people.get(name) || { role: null, team: null };
        people.set(name, { role: p.role ?? role, team: p.team ?? team });
      };
      for (const m of data.members || []) addPerson(m.name, n(m.role), n(m.team));
      for (const i of data.issues) {
        if (i.assignee) addPerson(i.assignee);
        // Earlier assignees are people too, even if they no longer have a ticket
        for (const a of i.assignments || []) for (const name of [a.from, a.to]) if (name) addPerson(name);
      }
      await bulk("members", [...people].map(([name, p]) => ({ updateOne: { filter: { name }, upsert: true, update: [{ $set: {
        role: { $ifNull: ["$role", { $literal: p.role }] }, team: { $ifNull: ["$team", { $literal: p.team }] },
        hidden: { $ifNull: ["$hidden", 0] }, edited: { $ifNull: ["$edited", 0] } } }] } })));

      await bulk("issues", data.issues.map(i => ({ replaceOne: { filter: { key: i.key }, upsert: true, replacement: {
        key: i.key, project_key: i.project, summary: i.summary, type: n(i.type), priority: n(i.priority), status: i.status,
        status_category: i.statusCategory, assignee: n(i.assignee), created: i.created, updated: i.updated,
        status_since: i.statusSince, estimate_hours: n(i.estimateHours), logged_hours: i.loggedHours || 0, source: data.source,
        status_changes: (i.history || []).map(h => ({ at: h.at, from_status: n(h.from), to_status: h.to, author: n(h.author) })),
        assignments: (i.assignments || []).map(a => ({ at: a.at, from_name: n(a.from), to_name: n(a.to) })),
        comments: (i.comments || []).map(x => ({ at: x.at, author: n(x.author), body: x.body })),
        worklogs: (i.worklogs || []).map(w => ({ at: w.at, author: n(w.author), hours: w.hours })),
      } } })));
      await pruneMembers();
    },

    // Removes projects and all their tickets (with comments, work logs and history); returns how many existed
    removeProjects: async keys => {
      let removed = 0;
      for (const key of keys) {
        removed += (await c("projects").deleteOne({ key })).deletedCount;
        await c("issues").deleteMany({ project_key: key });
      }
      await pruneMembers();
      return removed;
    },

    // ---- reading tickets for the dashboard and the timeline
    dashboardIssues: async cutoff => {
      const [docs, sources] = await Promise.all([
        c("issues").find({ $or: [{ status_category: { $ne: "done" } }, { status_since: { $gte: cutoff } }, { updated: { $gte: cutoff } }] },
          { projection: { status_changes: 0, assignments: 0, comments: 0, worklogs: 0 } }).sort({ key: 1 }).toArray(),
        projectSources(),
      ]);
      return docs.filter(d => sources.has(d.project_key)).map(d => {
        const { src, source, ...row } = issueRow(d, sources.get(d.project_key));
        return { ...row, source: src };
      });
    },
    allStatusChanges: async () => (await flatten({}, "status_changes", changeItem)).map(({ author, ...row }) => row),
    allComments: async () => flatten({}, "comments", x => ({ at: x.at, author: n(x.author), body: x.body })),

    workedOnKeys: async member => (await c("issues").find({ $or: [{ assignee: member }, { "worklogs.author": member },
      { "status_changes.author": member }, { "assignments.to_name": member }, { "assignments.from_name": member }] },
    { projection: { _id: 0, key: 1 } }).sort({ key: 1 }).toArray()).map(d => d.key),

    // Everything about the given tickets, for the timeline (each list sorted by time)
    ticketDetails: async keys => {
      const filter = { key: { $in: keys } };
      const [docs, sources, changes, assigns, logs, notes] = await Promise.all([
        c("issues").find(filter, { projection: { status_changes: 0, assignments: 0, comments: 0, worklogs: 0 } }).toArray(),
        projectSources(),
        flatten(filter, "status_changes", changeItem),
        flatten(filter, "assignments", a => ({ at: a.at, from_name: n(a.from_name), to_name: n(a.to_name) })),
        flatten(filter, "worklogs", w => ({ at: w.at, author: n(w.author), hours: w.hours })),
        flatten(filter, "comments", x => ({ at: x.at, author: n(x.author), body: x.body })),
      ]);
      return {
        issues: docs.filter(d => sources.has(d.project_key)).map(d => issueRow(d, sources.get(d.project_key))),
        changes, assigns, logs, notes,
      };
    },
  };
}

module.exports = { createMongoRepo };
