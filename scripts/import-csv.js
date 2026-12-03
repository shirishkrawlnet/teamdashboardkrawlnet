// Loads a Jira CSV export into the database. Jira itself is not contacted.
// Run with: npm run import-csv -- path/to/export.csv
const fs = require("fs");
const path = require("path");
const { loadConfig } = require("../server/config");
const { openRepo } = require("../server/repo");
const { saveData, summary } = require("../server/store");
const { parseJiraCsv } = require("../server/sources/csv");
const { printSummary } = require("./show-data");

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Say which file to import, for example:\n  npm run import-csv -- samples/jira-export-sample.csv");
  const full = path.resolve(file);
  if (!fs.existsSync(full)) throw new Error(`File not found: ${full}`);

  const config = loadConfig();
  const data = parseJiraCsv(fs.readFileSync(full, "utf8"));
  const conn = await openRepo(config);
  await saveData(conn, data);

  console.log(`\nImported ${data.issues.length} tickets from ${path.basename(full)} ` +
    `(projects: ${data.projects.map(p => p.key).join(", ")})`);
  if (data.warnings.length) {
    console.log(`\n${data.warnings.length} warning(s):`);
    data.warnings.slice(0, 20).forEach(w => console.log(`  - ${w}`));
    if (data.warnings.length > 20) console.log(`  ...and ${data.warnings.length - 20} more`);
  }
  printSummary(await summary(conn));
  await conn.close();
}

main().catch(err => { console.error(`\n${err.message}\n`); process.exit(1); });
