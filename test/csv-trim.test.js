const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { trimCsv, CsvTrimError } = require("../public/csv-trim");
const { parseCsv, parseJiraCsv, CSV_COLUMNS } = require("../server/sources/csv");

const SAMPLE = fs.readFileSync(path.join(__dirname, "..", "samples", "jira-export-sample.csv"), "utf8");

const q = v => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const toCsv = rows => rows.map(r => r.map(q).join(",")).join("\r\n");

// Adds the kind of columns a real "all fields" export has: long descriptions with
// commas, quotes and line breaks, many custom fields, repeated Sprint/Attachment columns
function bloat(text, extraCols = 40) {
  const [head, ...rows] = parseCsv(text);
  const custom = Array.from({ length: extraCols }, (_, i) => `Custom field (Thing ${i})`);
  const junkHead = ["Description", "Environment", ...custom, "Sprint", "Sprint", "Attachment", "Attachment"];
  const junk = n => ["Line one, with comma\nline \"two\"\r\nline three", "prod; eu",
    ...junkHead.slice(2).map((_, i) => `v${i}-${n}`)];
  return "﻿" + toCsv([[...junkHead, ...head], ...rows.map((r, n) => [...junk(n), ...r])]) + "\r\n";
}

test("trimmed sample imports exactly like the full sample", () => {
  const t = trimCsv(SAMPLE, CSV_COLUMNS);
  assert.deepEqual(parseJiraCsv(t.text), parseJiraCsv(SAMPLE));
  assert.ok(t.kept < t.total, "drops Issue id, which the app does not read");
});

test("big all-fields export: junk columns are dropped, tickets, comments and work logs are kept", () => {
  const full = bloat(SAMPLE);
  const t = trimCsv(full, CSV_COLUMNS);
  assert.deepEqual(parseJiraCsv(t.text), parseJiraCsv(full));
  const header = parseCsv(t.text)[0];
  assert.ok(!header.includes("Description") && !header.includes("Sprint") && !header.includes("Attachment"));
  assert.equal(header.filter(h => h === "Comment").length, 2, "repeated Comment columns are all kept");
  assert.equal(header.filter(h => h === "Log Work").length, 2);
  assert.ok(t.text.length < full.length / 2);
});

test("trimming keeping every column round-trips quotes, commas, line breaks, CRLF and BOM", () => {
  const tricky = '﻿a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n1,,3\n';
  const t = trimCsv(tricky, ["a", "b", "c"]);
  assert.deepEqual(parseCsv(t.text), parseCsv(tricky));
  assert.equal(t.rows, 2);
});

test("column names match case-insensitively and with spaces around them", () => {
  const t = trimCsv(" ISSUE KEY ,junk,Summary\nP-1,x,Hello\n", ["Issue key", "Summary"]);
  assert.deepEqual(parseCsv(t.text), [[" ISSUE KEY ", "Summary"], ["P-1", "Hello"]]);
});

test("a file without any Jira columns keeps nothing", () => {
  assert.equal(trimCsv("name,age\nBob,3\n", CSV_COLUMNS).kept, 0);
  assert.equal(trimCsv("", CSV_COLUMNS).kept, 0);
});

test("a cut-off file gives a clear error", () => {
  assert.throws(() => trimCsv('Issue key,Summary\nP-1,"never closed\n', CSV_COLUMNS), CsvTrimError);
});

test("an 80 MB export is trimmed quickly", () => {
  const [head, ...rows] = parseCsv(SAMPLE);
  const filler = Array.from({ length: 300 }, (_, i) => `some custom value ${i}, with text`);
  const header = toCsv([[...head, ...filler.map((_, i) => `Custom field (F${i})`)]]);
  const chunk = "\r\n" + toCsv(rows.map(r => [...r, ...filler]));
  const text = header + chunk.repeat(Math.ceil(80 * 1048576 / chunk.length));

  const started = Date.now();
  const t = trimCsv(text, CSV_COLUMNS);
  const ms = Date.now() - started;
  assert.ok(ms < 15000, `took ${ms} ms`);
  assert.ok(t.text.length < text.length / 10, `${(t.text.length / 1048576).toFixed(1)} MB left`);
});
