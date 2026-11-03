// For later, only if you decide to connect Jira: can we read Jira?
// Not needed for fake data or CSV import. Read-only: nothing in Jira is changed.
// Run with: npm run check-jira
const { loadConfig } = require("../server/config");
const { createJiraClient } = require("../server/jira/client");

async function main() {
  const config = loadConfig(process.env, { needJira: true });

  console.log(`\nJira: ${config.jira.baseUrl}`);
  try {
    const jira = createJiraClient(config.jira);
    const me = await jira.get("/rest/api/3/myself");
    console.log(`  OK  logged in as ${me.displayName} (${me.emailAddress || config.jira.email})`);
    const projects = await jira.getAllPages("/rest/api/3/project/search");
    console.log(`  OK  ${projects.length} projects visible:`);
    projects.sort((a, b) => a.key.localeCompare(b.key))
      .forEach(p => console.log(`      ${p.key.padEnd(12)} ${p.name}`));
  } catch (err) {
    console.log(`  FAIL ${err.message}\n`);
    process.exit(1);
  }
  console.log("\nAll checks passed. Nothing was changed in Jira.\n");
}

main().catch(err => { console.error(`\n${err.message}\n`); process.exit(1); });
