// Reads a file from Jira's own "Export > Export CSV (all fields)" button.
// No Jira API and no token: the file is made by hand in the Jira website.
//
// What a CSV export does NOT have: status history (only the current status and
// "Status Category Changed"), so rework counts are not available from CSV.

class CsvError extends Error {}

// Every column parseJiraCsv reads. The upload page keeps only these before sending a
// file, so a big "all fields" export shrinks to a fraction of its size.
const CSV_COLUMNS = [
  "Issue key", "Summary", "Status", "Status Category", "Status Category Changed",
  "Project key", "Project name", "Issue Type", "Priority",
  "Assignee", "Assignee Id", "Reporter", "Reporter Id", "Creator", "Creator Id",
  "Created", "Updated", "Original Estimate", "Time Spent", "Comment", "Log Work",
];
const COLUMN_SET = new Set(CSV_COLUMNS.map(c => c.toLowerCase()));

// Standard CSV: quoted fields, "" inside quotes, line breaks inside quotes, CRLF, BOM
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw new CsvError("The CSV file ends inside a quoted value (file is cut off or broken)");
  row.push(field);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Jira's export date formats, read as local time: "28/Oct/26 3:45 PM" (default),
// "28/Oct/2026 15:45", "2026-10-28 15:45" and ISO. Returns null for empty, NaN if unreadable.
function parseJiraDate(s) {
  s = (s || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})\/([A-Za-z]{3})\/(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (month === undefined) return NaN;
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    let hour = Number(m[4]);
    if (m[7]) hour = (hour % 12) + (m[7].toUpperCase() === "PM" ? 12 : 0);
    return new Date(year, month, Number(m[1]), hour, Number(m[5]), Number(m[6] || 0)).getTime();
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  return Date.parse(s);
}

// Jira status categories as exported, plus a guess from the status name for old exports
const CATEGORY = { "to do": "new", "new": "new", "in progress": "indeterminate", "indeterminate": "indeterminate", "done": "done", "complete": "done" };
function guessCategory(status) {
  const s = status.toLowerCase();
  if (/\b(done|closed|resolved|complete|completed|released|cancel+ed|won't do)\b/.test(s)) return "done";
  if (/\b(to do|todo|open|backlog|new|selected for development)\b/.test(s)) return "new";
  return "indeterminate";
}

function parseJiraCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvError("The CSV file has no tickets in it");
  const header = rows[0].map(h => h.trim());
  // Jira repeats some columns (Comment, Log Work, Sprint...), so look up every match
  const all = name => {
    // A column missing from CSV_COLUMNS would be dropped by the upload page before it got here
    if (!COLUMN_SET.has(name.toLowerCase())) throw new Error(`Add "${name}" to CSV_COLUMNS`);
    return header.reduce((a, h, i) => (h.toLowerCase() === name.toLowerCase() ? [...a, i] : a), []);
  };
  const one = name => all(name)[0];

  const missing = ["Issue key", "Summary", "Status"].filter(c => one(c) === undefined);
  if (missing.length) {
    throw new CsvError(`This does not look like a Jira CSV export. Missing column(s): ${missing.join(", ")}.\n` +
      "  In Jira: Filters > search > Export > Export CSV (all fields).");
  }

  const warnings = [];
  const projects = new Map();
  const issues = [];

  // Comments and work logs name people by account id; learn names from the person columns
  const names = new Map();
  for (const [nameCol, idCol] of [["Assignee", "Assignee Id"], ["Reporter", "Reporter Id"], ["Creator", "Creator Id"]]) {
    const ni = one(nameCol), ii = one(idCol);
    if (ni === undefined || ii === undefined) continue;
    for (const r of rows.slice(1)) if (r[ii] && r[ni]) names.set(r[ii].trim(), r[ni].trim());
  }
  const person = id => (id ? names.get(id.trim()) || id.trim() : null);

  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const get = name => { const i = one(name); return i === undefined ? "" : (r[i] || "").trim(); };
    const date = name => {
      const v = parseJiraDate(get(name));
      if (Number.isNaN(v)) throw new CsvError(`Row ${line}: cannot read the date in "${name}": "${get(name)}"`);
      return v;
    };

    const key = get("Issue key");
    if (!key) { warnings.push(`Row ${line}: no issue key, skipped`); return; }
    const project = get("Project key") || key.replace(/-\d+$/, "");
    if (!projects.has(project)) projects.set(project, { key: project, name: get("Project name") || project });

    const status = get("Status");
    const exported = CATEGORY[get("Status Category").toLowerCase()];
    const created = date("Created");
    const updated = date("Updated") ?? created;
    if (created == null) throw new CsvError(`Row ${line} (${key}): the "Created" date is empty`);

    const comments = all("Comment").map(i => r[i]).filter(v => v && v.trim()).map(v => {
      // "28/Oct/26 3:45 PM;accountId;text" (the text may itself contain ;)
      const [at, author, ...body] = v.split(";");
      const when = parseJiraDate(at);
      if (!Number.isFinite(when) || !body.length) return { at: updated, author: null, body: v.trim() };
      return { at: when, author: person(author), body: body.join(";").trim() };
    });

    const worklogs = all("Log Work").map(i => r[i]).filter(v => v && v.trim()).flatMap(v => {
      // "comment;28/Oct/26 3:45 PM;accountId;seconds" (the comment may itself contain ;)
      const parts = v.split(";");
      const seconds = Number(parts.at(-1)), when = parseJiraDate(parts.at(-3));
      if (parts.length < 4 || !Number.isFinite(seconds) || !Number.isFinite(when)) {
        warnings.push(`${key}: could not read a work log entry, skipped`);
        return [];
      }
      return [{ at: when, author: person(parts.at(-2)), hours: seconds / 3600 }];
    });

    const seconds = name => (get(name) === "" ? null : Number(get(name)));
    const spent = seconds("Time Spent");
    const estimate = seconds("Original Estimate");

    issues.push({
      key, project, summary: get("Summary"),
      type: get("Issue Type") || null, priority: get("Priority") || null,
      status, statusCategory: exported || guessCategory(status),
      assignee: get("Assignee") || null,
      created, updated, statusSince: date("Status Category Changed") ?? updated,
      estimateHours: Number.isFinite(estimate) ? estimate / 3600 : null,
      loggedHours: Number.isFinite(spent) ? spent / 3600 : worklogs.reduce((a, w) => a + w.hours, 0),
      history: [], comments, worklogs,
    });
  });

  if (!issues.length) throw new CsvError("The CSV file has no tickets with an issue key");
  return { source: "csv", projects: [...projects.values()], members: [], issues, warnings };
}

module.exports = { parseCsv, parseJiraDate, parseJiraCsv, CsvError, CSV_COLUMNS };
