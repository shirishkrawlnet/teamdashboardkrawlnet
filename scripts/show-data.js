// Shows what is in the database, per project.
// Run with: npm run show-data
const { loadConfig } = require("../server/config");
const { openRepo } = require("../server/repo");
const { summary } = require("../server/store");

function printSummary(rows) {
  if (!rows.length) {
    console.log("\nThe database is empty. Run: npm run load-fake  or  npm run import-csv -- <file.csv>\n");
    return;
  }
  const cols = ["key", "source", "issues", "open", "comments", "worklogs", "changes"];
  const width = c => Math.max(c.length, ...rows.map(r => String(r[c]).length));
  const line = r => cols.map(c => String(r[c]).padEnd(width(c))).join("  ");
  console.log("\n" + line(Object.fromEntries(cols.map(c => [c, c.toUpperCase()]))));
  rows.forEach(r => console.log(line(r)));
  console.log("");
}

if (require.main === module) {
  (async () => {
    const conn = await openRepo(loadConfig());
    printSummary(await summary(conn));
    await conn.close();
  })().catch(err => {
    console.error(`\n${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { printSummary };
