// Runs the whole test suite on MongoDB (a temporary server is started by the tests; nothing to install).
// Run with: npm run test:mongo
const { spawnSync } = require("child_process");
const r = spawnSync(process.execPath, ["--test", "test/**/*.test.js"], {
  stdio: "inherit", env: { ...process.env, TEST_DB: "mongodb" }, cwd: require("path").join(__dirname, ".."),
});
process.exit(r.status ?? 1);
