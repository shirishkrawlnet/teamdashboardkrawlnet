// Fills the database with invented demo data (no Jira needed).
// Run with: npm run load-fake
const { loadConfig } = require("../server/config");
const { openRepo } = require("../server/repo");
const { saveData, summary } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { printSummary } = require("./show-data");

async function main() {
  const config = loadConfig();
  const conn = await openRepo(config);
  const data = makeFakeData();
  await saveData(conn, data);
  console.log(`\nLoaded ${data.issues.length} fake tickets into ${config.dbFile}`);
  printSummary(await summary(conn));
  await conn.close();
}

main().catch(err => { console.error(`\n${err.message}\n`); process.exit(1); });
