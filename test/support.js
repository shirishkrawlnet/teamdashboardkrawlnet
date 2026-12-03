// Test helpers. The tests run on SQLite by default (npm test) and on MongoDB with TEST_DB=mongodb
// (npm run test:mongo). For MongoDB a temporary server is started (mongodb-memory-server): nothing to install.
const { after } = require("node:test");
const { openRepo } = require("../server/repo");

const MONGO = process.env.TEST_DB === "mongodb";
const EMBEDDED = ["status_changes", "assignments", "comments", "worklogs"];
let server = null, counter = 0;
const opened = [];

// A fresh, empty database
async function openTestRepo() {
  let repo;
  if (!MONGO) {
    repo = await openRepo({ dbFile: ":memory:" });
  } else {
    if (!server) {
      const { MongoMemoryServer } = require("mongodb-memory-server");
      server = await MongoMemoryServer.create();
    }
    repo = await openRepo({ dbDriver: "mongodb", mongoUri: server.getUri(), mongoDb: `t${process.pid}_${++counter}` });
  }
  opened.push(repo);
  return repo;
}

after(async () => {
  for (const repo of opened) { try { await repo.close(); } catch {} }
  if (server) await server.stop();
});

// Looks at what is stored, whatever the database: every row of a logical table
// (projects, members, issues, status_changes, assignments, comments, worklogs, users, sessions, jira_connections)
async function rows(repo, table) {
  if (repo.kind === "sqlite") return repo.raw.prepare(`SELECT * FROM ${table}`).all().map(r => ({ ...r }));
  if (EMBEDDED.includes(table)) {
    const docs = await repo.raw.collection("issues").find({}, { projection: { _id: 0, key: 1, [table]: 1 } }).toArray();
    return docs.flatMap(d => (d[table] || []).map(item => ({ issue_key: d.key, ...item })));
  }
  const docs = await repo.raw.collection(table).find({}, { projection: { _id: 0 } }).toArray();
  return table === "issues" ? docs.map(({ status_changes, assignments, comments, worklogs, ...row }) => row) : docs;
}
// A fresh, empty MongoDB database name on the temporary server (for the migration test)
async function mongoTarget() {
  await openTestRepo().then(r => r.close());   // makes sure the temporary server is running
  return { uri: server.getUri(), db: `m${process.pid}_${++counter}` };
}

const count = async (repo, table) => (await rows(repo, table)).length;

module.exports = { openTestRepo, mongoTarget, rows, count, MONGO };
