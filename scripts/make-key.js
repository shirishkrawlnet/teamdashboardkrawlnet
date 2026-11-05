// Creates TOKEN_KEY in .env: the key that encrypts Jira API tokens in the database.
// Run once with: npm run make-key   (then restart the app)
// Keep .env safe: without this key the saved tokens cannot be read, and with it they can.
const fs = require("fs");
const path = require("path");
const { newKey } = require("../server/secret");

const file = path.join(__dirname, "..", ".env");
const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const line = text.split(/\r?\n/).find(l => /^\s*TOKEN_KEY\s*=/.test(l));

if (line && line.split("=")[1].trim()) {
  console.log("\nTOKEN_KEY already exists in .env. Nothing changed.");
  console.log("(Changing it would make all saved Jira tokens unreadable.)\n");
  process.exit(0);
}

const entry = `TOKEN_KEY=${newKey()}`;
const updated = line
  ? text.replace(line, entry)
  : text + (text && !text.endsWith("\n") ? "\n" : "") +
    "\n# Encrypts saved Jira API tokens. Do not change or share it.\n" + entry + "\n";
fs.writeFileSync(file, updated);
console.log("\nAdded TOKEN_KEY to .env. Restart the app (Ctrl+C, then npm run dev).\n");
