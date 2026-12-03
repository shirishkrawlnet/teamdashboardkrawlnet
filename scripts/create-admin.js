// Creates an admin login, or resets the password of an existing user and makes them admin
// (use this if you forget your password).
// Run with: npm run create-admin
const readline = require("readline");
const { loadConfig } = require("../server/config");
const { openRepo } = require("../server/repo");
const users = require("../server/users");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
// While muted, what is typed is not shown (for passwords)
let muted = false;
rl._writeToOutput = s => { if (!muted) rl.output.write(s); };
const lines = rl[Symbol.asyncIterator]();

async function ask(question, { hidden = false } = {}) {
  process.stdout.write(question);
  muted = hidden;
  const { value = "" } = await lines.next();
  muted = false;
  if (hidden) process.stdout.write("\n");
  return value.trim();
}

async function main() {
  const config = loadConfig();
  const conn = await openRepo(config);

  console.log("\nCreate an admin login (or reset a forgotten password)\n");
  const email = await ask("Email: ");
  const existing = await users.findByEmail(conn, email);
  const name = existing ? existing.name : await ask("Your name: ");
  if (existing) console.log(`${existing.email} already exists: its password will be reset and it will be an admin.`);

  const password = await ask(`Password (at least ${users.MIN_PASSWORD} characters, hidden): `, { hidden: true });
  const problem = users.passwordProblem(password);
  if (problem) throw new Error(problem);
  if (await ask("Type it again: ", { hidden: true }) !== password) throw new Error("The two passwords do not match");

  if (existing) await users.updateUser(conn, existing.id, { password, role: "admin", active: true });
  else await users.createUser(conn, { email, name, role: "admin", password });
  await conn.close();
  rl.close();
  console.log(`\nDone. Start the app with: npm run dev\nThen log in at http://localhost:${config.port} as ${email.trim().toLowerCase()}\n`);
}

main().catch(err => { rl.close(); console.error(`\n${err.message}\n`); process.exit(1); });
