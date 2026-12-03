// Chooses the database. Everything else in the app talks to the object this returns (the "repo"),
// never to a database driver. See docs/MONGODB-DESIGN.md.
const { createSqliteRepo } = require("./sqlite");

// config: the object from loadConfig(). For tests and scripts, openRepo({ dbDriver: "sqlite", dbFile: ":memory:" }).
async function openRepo(config) {
  if (config.dbDriver === "mongodb") {
    throw new Error("MongoDB is not built yet (migration step M3). Set DB_DRIVER=sqlite (or leave it empty).");
  }
  return createSqliteRepo(config.dbFile);
}

module.exports = { openRepo };
