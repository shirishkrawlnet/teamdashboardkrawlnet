// Fake Jira-like data, so the app can be built and shown without Jira.
// All names, tickets and comments are invented. Same seed + same `now` = same data.

const H = 3600e3, D = 24 * H;

// Mirrors a Jira board's columns: [Jira status name, Jira status category]
const STATUSES = {
  todo: ["To Do", "new"],
  progress: ["In Progress", "indeterminate"],
  review: ["Code Review", "indeterminate"],
  qa: ["In QA", "indeterminate"],
  blocked: ["Blocked", "indeterminate"],
  done: ["Done", "done"],
};

const PROJECTS = [
  { key: "PROF", name: "Prof" },
  { key: "AMAZON", name: "Amazon" },
  { key: "FASHION", name: "Fashion" },
  { key: "SHOPEE", name: "Shopee" },
  { key: "FLIPKART", name: "Flipkart" },
  { key: "EBAY", name: "eBay" },
];
const MEMBERS = [
  { name: "Asha Patil", role: "Developer", team: "Developer" },
  { name: "Ravi Kumar", role: "Tech Lead", team: "Developer" },
  { name: "Meera Joshi", role: "Developer", team: "Developer" },
  { name: "Karan Shah", role: "Developer", team: "Developer" },
  { name: "Priya Nair", role: "QA Engineer", team: "QA" },
  { name: "Neha Rao", role: "QA Engineer", team: "QA" },
  { name: "Arjun Mehta", role: "Developer", team: "Developer" },
  { name: "Sneha Kulkarni", role: "QA Lead", team: "QA" },
  { name: "Vikram Desai", role: "Developer", team: "Developer" },
];
const LEAD = "Ravi Kumar";
const SUMMARIES = [
  "Fix pagination on listing page", "Add retry to export job", "Currency parser misses symbols",
  "Login redirect loop on Safari", "Normalise availability field", "Update review schema",
  "Speed up category sync", "Dark mode for settings page", "Add unit tests for date parser",
  "Deduplicate items across pages", "Image URLs missing on mobile", "Timeout on large sitemap",
  "Support multi-currency checkout", "Fix encoding in descriptions", "Alert on empty jobs",
  "Refactor middleware config", "Stock status wrong for bundles", "Breadcrumbs not rendering",
  "Add rate limiting to public API", "Onboarding screen copy update", "Push notification opt-in",
  "Crash on Android 12 resume", "Chart tooltip overlaps legend", "Migrate cron to scheduler",
  "Export CSV with filters", "Audit log for admin actions", "Slow query on reports page",
  "Password reset email delay", "Accessibility pass on forms", "Retry webhooks on 5xx",
];
const WEIGHTS = {
  "Developer":   { todo: 3, progress: 3, review: 1.6, qa: 1, blocked: 0.7, done: 5 },
  "Tech Lead":   { todo: 2, progress: 2, review: 4, qa: 0.4, blocked: 0.5, done: 4 },
  "QA Engineer": { todo: 1, progress: 0.6, review: 0.2, qa: 5, blocked: 0.8, done: 5 },
  "QA Lead":     { todo: 1.5, progress: 0.8, review: 0.6, qa: 4, blocked: 0.6, done: 4 },
};
const SAY = {
  start: ["Picked this up, starting with the parser changes.", "Looking into it now, reproduced locally.",
    "Starting on this today, will share an approach shortly.", "Investigated: root cause is in the pagination selector."],
  pr: ["PR is up for review.", "Fix pushed, ready for QA on staging.", "Deployed to staging, please test.",
    "Implementation done, added unit tests for the edge cases."],
  back: ["Tested on staging: fails for pages with no price, sending back.", "Regression on mobile layout, see screenshot. Moving back to dev.",
    "Only 40 of 52 sample URLs pass. Details in the attached sheet.", "Field mapping is wrong for variant SKUs, reopening.",
    "Works on desktop but breaks on the de/fr locales."],
  fix: ["Fixed the edge case QA reported, please recheck.", "Handled empty values and redeployed to staging.",
    "Updated the selector for the locale pages, ready again.", "Good catch, patched and added a test for it."],
  ok: ["Verified on 50 sample URLs, all good. Closing.", "Retested after the fix, passing now.", "QA passed on staging and prod."],
  block: ["Blocked on access to the staging proxy, raised with infra.", "Waiting on the client to confirm the expected field format.",
    "Site is returning captcha for all requests, blocked until unblocker is configured."],
  lead: ["Can we split this into two tickets?", "Priority bumped: client is waiting on this.", "Approved, please merge.",
    "Please add the estimate before starting."],
};

// Status steps a ticket went through; each QA -> In Progress is one round of rework
function statusPath(status, rework) {
  if (status === "todo") return [];
  const loops = Array.from({ length: rework }, () => ["progress", "review", "qa"]).flat();
  const tail = {
    progress: ["progress"], review: ["progress", "review"], qa: ["progress", "review", "qa"],
    done: ["progress", "review", "qa", "done"], blocked: ["progress", "blocked"],
  }[status];
  return [...loops, ...tail];
}

function makeFakeData({ now = Date.now(), seed = 20261028 } = {}) {
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const weighted = w => {
    let r = rnd() * Object.values(w).reduce((a, b) => a + b, 0);
    for (const [k, v] of Object.entries(w)) if ((r -= v) < 0) return k;
    return Object.keys(w)[0];
  };
  const devs = MEMBERS.filter(m => m.team === "Developer").map(m => m.name);
  const qas = MEMBERS.filter(m => m.team === "QA").map(m => m.name);
  const counters = Object.fromEntries(PROJECTS.map((p, i) => [p.key, 80 + i * 57]));
  const issues = [];

  function makeIssue(assignee, role) {
    const project = pick(PROJECTS).key;
    const status = weighted(WEIGHTS[role]);
    const since = Math.round(now - (0.05 + Math.pow(rnd(), 1.8) * (status === "done" ? 13 : 16)) * D);
    const updated = status === "done" ? since : Math.round(since + Math.pow(rnd(), 0.6) * (now - since));

    const reachedQA = status === "qa" || status === "done" || (status !== "todo" && rnd() < 0.35);
    let rework = reachedQA ? +weighted({ 0: 5, 1: 3, 2: 1.4, 3: 0.5 }) : 0;
    if (status === "progress" && reachedQA) rework = Math.max(1, rework);
    const created = Math.round(status === "todo" ? since : since - (0.5 + rnd() * 6 + rework * 1.5) * D);

    const estimate = pick([2, 4, 4, 6, 8, 8, 12, 16]);
    const f = { todo: 0, progress: 0.2 + rnd() * 0.6, review: 0.6 + rnd() * 0.5, qa: 0.7 + rnd() * 0.6,
      blocked: 0.3 + rnd() * 0.6, done: 0.7 + rnd() * 0.8 }[status];
    const logged = status === "todo" ? 0 : Math.round((estimate * f + rework * (1 + rnd() * 2)) * 2) / 2;

    const qa = role.startsWith("QA") ? assignee : pick(qas);
    const dev = assignee == null || role.startsWith("QA") ? pick(devs) : assignee;
    const span = Math.max(since - created, H);

    const steps = statusPath(status, rework);
    let from = STATUSES.todo[0];
    const history = steps.map((id, i) => {
      const to = STATUSES[id][0];
      const h = { at: Math.round(created + span * (i + 1) / steps.length), from, to, author: id === "qa" || id === "done" ? qa : dev };
      from = to;
      return h;
    });

    const thread = [];
    if (status !== "todo") thread.push([dev, pick(SAY.start)]);
    if (rnd() < 0.3) thread.push([LEAD, pick(SAY.lead)]);
    if (["review", "qa", "done"].includes(status) || rework) thread.push([dev, pick(SAY.pr)]);
    for (let i = 0; i < rework; i++) thread.push([qa, pick(SAY.back)], [dev, pick(SAY.fix)]);
    if (status === "blocked") thread.push([dev, pick(SAY.block)]);
    if (status === "done") thread.push([qa, pick(SAY.ok)]);
    const commentSpan = Math.max(updated - created, H);
    const comments = thread.map(([author, body], i) =>
      ({ author, body, at: Math.round(created + commentSpan * (i + 1) / (thread.length + 0.3)) }));

    // Who had the ticket over time: usually the developer first (sometimes another developer
    // who handed it over), then QA when it reached QA, ending with the current assignee
    const assignments = [];
    let owner = null;
    const give = (at, to) => { if (to !== owner) { assignments.push({ at: Math.round(at), from: owner, to }); owner = to; } };
    const qaAt = history.find(h => h.to === STATUSES.qa[0])?.at;
    if (status === "todo") {
      if (assignee) give(created, assignee);
    } else {
      const handover = rnd() < 0.25;
      give(created, handover ? pick(devs.filter(d => d !== dev)) : dev);
      give((created + history[0].at) / 2, dev);
      if (qaAt && assignee !== dev) give(qaAt, qa);
      give(since, assignee);
    }

    // Split the logged time into a few work entries: the developer before QA, QA after
    const worklogs = [];
    if (logged > 0) {
      const parts = Math.min(5, Math.ceil(logged / 2));
      let left = logged;
      for (let i = 0; i < parts; i++) {
        const hours = i === parts - 1 ? left : Math.round(logged / parts * 4) / 4;
        left = Math.round((left - hours) * 100) / 100;
        const at = Math.round(created + span * (i + 1) / (parts + 1));
        worklogs.push({ at, author: qaAt && at >= qaAt ? qa : dev, hours });
      }
    }

    const [statusName, statusCategory] = STATUSES[status];
    issues.push({
      key: `${project}-${++counters[project]}`, project, summary: pick(SUMMARIES),
      type: rnd() < 0.35 ? "Bug" : rnd() < 0.85 ? "Task" : "Story",
      priority: weighted({ High: 1, Medium: 3, Low: 1.4 }),
      status: statusName, statusCategory, assignee, created, updated, statusSince: since,
      estimateHours: estimate, loggedHours: logged, history, comments, worklogs, assignments,
    });
  }

  MEMBERS.forEach(m => { const count = 7 + Math.floor(rnd() * 10); for (let i = 0; i < count; i++) makeIssue(m.name, m.role); });
  for (let i = 0; i < 5; i++) makeIssue(null, "Developer");

  return { source: "fake", projects: PROJECTS.map(p => ({ ...p })), members: MEMBERS.map(m => ({ ...m })), issues };
}

module.exports = { makeFakeData };
