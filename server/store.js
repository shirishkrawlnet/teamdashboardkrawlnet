// Checks data from any source (fake, CSV, Jira) and saves it through the repo.
//
// Every source returns the same shape:
//   { source, projects: [{ key, name }], members: [{ name, role, team }],
//     issues: [{ key, project, summary, type, priority, status, statusCategory,
//                assignee, created, updated, statusSince, estimateHours, loggedHours,
//                history: [{ at, from, to, author }], comments: [{ at, author, body }],
//                worklogs: [{ at, author, hours }], assignments: [{ at, from, to }] }] }
//
// Saving replaces every project in the data (old issues of that project are removed),
// so loading the same file twice is safe. Projects not in the data are left alone.

const CATEGORIES = new Set(["new", "indeterminate", "done"]);

// A problem with the data itself (shown to the person importing it)
class DataError extends Error {}

function check(data) {
  const keys = new Set(data.projects.map(p => p.key));
  const seen = new Set();
  for (const i of data.issues) {
    if (!keys.has(i.project)) throw new DataError(`${i.key}: project ${i.project} is not in the project list`);
    if (seen.has(i.key)) throw new DataError(`${i.key} appears twice`);
    seen.add(i.key);
    if (!CATEGORIES.has(i.statusCategory)) throw new DataError(`${i.key}: unknown status category "${i.statusCategory}"`);
    for (const f of ["created", "updated", "statusSince"]) {
      if (!Number.isFinite(i[f])) throw new DataError(`${i.key}: ${f} is not a valid date`);
    }
  }
}

// merge: keep the project's other tickets and only replace the tickets in `data`
// (the Jira sync fetches one person's tickets at a time). site: the Jira site of these projects.
// The database work (one transaction) is repo.saveData; this checks the data first.
async function saveData(repo, data, now = Date.now(), opts = {}) {
  check(data);
  await repo.saveData(data, now, opts);
}

// Removes projects and all their tickets, comments, work logs and history
const removeProjects = (repo, keys) => repo.removeProjects(keys);

// What saving `data` would change, without saving anything (for the upload preview)
async function previewData(repo, data) {
  check(data);
  const out = [];
  for (const p of data.projects) {
    const mine = data.issues.filter(i => i.project === p.key);
    const old = await repo.projectExisting(p.key);
    out.push({
      key: p.key, name: p.name || p.key, tickets: mine.length,
      open: mine.filter(i => i.statusCategory !== "done").length,
      people: new Set(mine.map(i => i.assignee).filter(Boolean)).size,
      comments: mine.reduce((a, i) => a + (i.comments || []).length, 0),
      worklogs: mine.reduce((a, i) => a + (i.worklogs || []).length, 0),
      replaces: old ? { source: old.source, tickets: old.issues } : null,
    });
  }
  return out;
}

// One row per project with counts, for checking what is loaded
const summary = repo => repo.projectSummary();

module.exports = { saveData, summary, previewData, removeProjects, DataError };
