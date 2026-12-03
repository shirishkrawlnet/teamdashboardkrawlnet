const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { openRepo } = require("../server/repo");
const { saveData } = require("../server/store");
const { parseCsv, parseJiraDate, parseJiraCsv, CsvError } = require("../server/sources/csv");

const SAMPLE = fs.readFileSync(path.join(__dirname, "..", "samples", "jira-export-sample.csv"), "utf8");

test("CSV parser handles quotes, commas, line breaks, CRLF and BOM", async () => {
  const rows = parseCsv('﻿a,b,c\r\n1,"x, y","say ""hi""\nthere"\r\n\r\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["1", "x, y", 'say "hi"\nthere']]);
});

test("broken CSV gives a clear error", async () => {
  assert.throws(() => parseCsv('a,"b\n1,2'), CsvError);
});

test("Jira date formats are read as local time", async () => {
  const expect = new Date(2026, 9, 28, 15, 45).getTime();
  assert.equal(parseJiraDate("28/Oct/26 3:45 PM"), expect);
  assert.equal(parseJiraDate("28/Oct/2026 15:45"), expect);
  assert.equal(parseJiraDate("2026-10-28 15:45"), expect);
  assert.equal(parseJiraDate("28/Oct/26 12:05 AM"), new Date(2026, 9, 28, 0, 5).getTime());
  assert.equal(parseJiraDate(""), null);
  assert.ok(Number.isNaN(parseJiraDate("yesterday")));
});

test("sample Jira export is read correctly", async () => {
  const data = parseJiraCsv(SAMPLE);
  assert.deepEqual(data.projects, [{ key: "DEMO", name: "Demo Project" }]);
  assert.equal(data.issues.length, 4);
  assert.deepEqual(data.warnings, []);

  const [a, b, c, d] = data.issues;
  assert.equal(a.key, "DEMO-101");
  assert.equal(a.statusCategory, "indeterminate");
  assert.equal(a.estimateHours, 8);
  assert.equal(a.loggedHours, 4);
  assert.equal(a.statusSince, new Date(2026, 9, 27, 11, 0).getTime());
  // ; inside comment text is kept, account ids become names
  assert.deepEqual(a.comments[0], { at: new Date(2026, 9, 21, 10, 2).getTime(), author: "Asha Patil",
    body: "Picked this up; starting with the selector." });
  assert.equal(a.worklogs.length, 2);
  assert.equal(a.worklogs[1].hours, 2);

  assert.match(b.comments[1].body, /"Tested on staging": fails for pages with\nno price/);
  assert.equal(b.comments[1].author, "Priya Nair");
  assert.equal(c.statusCategory, "done");
  assert.equal(c.worklogs[0].author, "Meera Joshi");
  assert.equal(d.assignee, null);
  assert.equal(d.estimateHours, null);
});

test("sample export saves into the database", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, parseJiraCsv(SAMPLE));
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n, 4);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM comments").get().n, 5);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM worklogs").get().n, 4);
});

test("status category is guessed when the export has no category column", async () => {
  const csv = "Issue key,Summary,Status,Created\nX-1,a,Closed,1/Nov/26 9:00 AM\nX-2,b,Backlog,1/Nov/26 9:00 AM\nX-3,c,In QA,1/Nov/26 9:00 AM\n";
  assert.deepEqual(parseJiraCsv(csv).issues.map(i => i.statusCategory), ["done", "new", "indeterminate"]);
});

test("a file that is not a Jira export is rejected with a helpful message", async () => {
  assert.throws(() => parseJiraCsv("name,age\nbob,3\n"), /Missing column\(s\): Issue key, Summary, Status/);
  assert.throws(() => parseJiraCsv("Issue key,Summary,Status,Created\nX-1,a,Done,someday\n"), /Row 2: cannot read the date/);
});
