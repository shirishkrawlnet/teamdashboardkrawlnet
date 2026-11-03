// Sorts Jira status names into the dashboard's columns.
// Jira teams name statuses freely ("Ready for QA", "Peer Review", "On Hold"...), so we use
// Jira's status category first and then the name. Step 6 adds manual fixes in the admin screen.

const GROUPS = [
  { id: "todo", name: "To Do" },
  { id: "progress", name: "In Progress" },
  { id: "review", name: "Code Review" },
  { id: "qa", name: "In QA" },
  { id: "blocked", name: "Blocked" },
  { id: "done", name: "Done" },
];

const DONE = /\b(done|closed|resolved|complete|completed|released|deployed|cancel+ed|won't do|rejected)\b/;
const TODO = /\b(to ?do|open|backlog|new|selected for development|ready for dev(elopment)?)\b/;
const BLOCKED = /block|on hold|\bhold\b|waiting|impediment|stuck|paused/;
const REVIEW = /review|\bpr\b|pull request|merge/;
const QA = /\bqa\b|test|verif|\buat\b|quality|acceptance/;

// category is Jira's: new, indeterminate, done; or null when unknown (status history)
function groupFor(name, category = null) {
  const n = String(name || "").toLowerCase();
  if (category === "done" || (!category && DONE.test(n))) return "done";
  if (BLOCKED.test(n)) return "blocked";
  if (category === "new" || (!category && TODO.test(n))) return "todo";
  if (REVIEW.test(n)) return "review";
  if (QA.test(n)) return "qa";
  return "progress";
}

// Rework: how many times a ticket moved from QA back to development
function countRework(history) {
  return history.filter(h => groupFor(h.from) === "qa" && ["progress", "todo"].includes(groupFor(h.to))).length;
}

module.exports = { GROUPS, groupFor, countRework };
