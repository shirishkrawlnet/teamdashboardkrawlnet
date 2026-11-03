// Admin only: upload a Jira CSV export from the browser, see what is loaded, remove projects.
// The browser reads the file, keeps only CSV_COLUMNS (public/csv-trim.js) and sends the
// smaller text as JSON: { filename, text }.
const express = require("express");
const { parseJiraCsv, CsvError, CSV_COLUMNS } = require("./sources/csv");
const { saveData, summary, previewData, removeProjects, DataError } = require("./store");

const MAX_MB = 50;        // upload size after unused columns are removed
const MAX_FILE_MB = 500;  // size of the file the admin picks, checked in the browser
// Jira stops a CSV export at 1,000 tickets (current fields) or 10,000 (all fields / some sites),
// so a file with exactly that many tickets is almost certainly missing some
const EXPORT_LIMITS = [1000, 10000];

function dataRoutes(conn) {
  const api = express.Router();
  api.use(express.json({ limit: `${MAX_MB + 1}mb` }));

  function parseUpload(req) {
    const { filename, text } = req.body || {};
    if (typeof text !== "string" || !text.trim()) throw new DataError("The file is empty");
    if (filename && !/\.csv$/i.test(filename)) throw new DataError("Please choose a .csv file (Jira: Export > Export CSV)");
    return parseJiraCsv(text);
  }

  api.get("/projects", (req, res) =>
    res.json({ projects: summary(conn), maxMb: MAX_MB, maxFileMb: MAX_FILE_MB, columns: CSV_COLUMNS }));

  // Shows what the file contains and what it would replace; saves nothing
  api.post("/import/preview", (req, res) => {
    const data = parseUpload(req);
    res.json({
      projects: previewData(conn, data),
      tickets: data.issues.length,
      exportLimit: EXPORT_LIMITS.includes(data.issues.length) ? data.issues.length : null,
      warnings: data.warnings.slice(0, 50),
      moreWarnings: Math.max(0, data.warnings.length - 50),
    });
  });

  api.post("/import", (req, res) => {
    const data = parseUpload(req);
    saveData(conn, data);
    console.log(`${new Date().toISOString()} ${req.user.email} imported ${data.issues.length} tickets ` +
      `(${data.projects.map(p => p.key).join(", ")}) from ${req.body.filename || "upload"}`);
    res.json({ imported: data.issues.length, projects: data.projects.map(p => p.key) });
  });

  api.delete("/projects/:key", (req, res) => {
    const removed = removeProjects(conn, [req.params.key]);
    if (!removed) return res.status(404).json({ error: `Project ${req.params.key} is not loaded` });
    console.log(`${new Date().toISOString()} ${req.user.email} removed project ${req.params.key}`);
    res.json({ removed: req.params.key });
  });

  api.use((err, req, res, next) => {
    if (err instanceof CsvError || err instanceof DataError) return res.status(400).json({ error: err.message });
    if (err.type === "entity.too.large") {
      return res.status(413).json({ error: `The file is too big even after removing unused columns (max ${MAX_MB} MB). ` +
        "Export fewer tickets, for example add AND updated >= -90d to the Jira search, or export one project at a time." });
    }
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    next(err);
  });
  return api;
}

module.exports = { dataRoutes, MAX_MB, MAX_FILE_MB, EXPORT_LIMITS };
