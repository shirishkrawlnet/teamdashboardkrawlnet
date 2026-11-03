// Fills the database with invented demo data (no Jira needed).
// Run with: npm run load-fake
const { loadConfig } = require("../server/config");
const db = require("../server/db");
const { saveData, summary } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { printSummary } = require("./show-data");

function main() {
  const config = loadConfig();
  const conn = db.open(config.dbFile);
  const data = makeFakeData();
  saveData(conn, data);
  console.log(`\nLoaded ${data.issues.length} fake tickets into ${config.dbFile}`);
  printSummary(summary(conn));
  conn.close();
}

try { main(); } catch (err) { console.error(`\n${err.message}\n`); process.exit(1); }
