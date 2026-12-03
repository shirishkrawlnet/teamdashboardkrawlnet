// Chooses the database. Everything else in the app talks to the object this returns (the "repo"),
// never to a database driver. See docs/MONGODB-DESIGN.md.
const { createSqliteRepo } = require("./sqlite");
const { createMongoRepo } = require("./mongodb");

// config: the object from loadConfig(). For tests and scripts, openRepo({ dbDriver: "sqlite", dbFile: ":memory:" }).
async function openRepo(config) {
  if (config.dbDriver === "mongodb") return createMongoRepo({ uri: config.mongoUri, dbName: config.mongoDb || "team_status" });
  return createSqliteRepo(config.dbFile);
}

module.exports = { openRepo };
