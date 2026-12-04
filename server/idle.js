// The "Idle time" tab: for each person and working day (Mon to Fri) of one week, how many hours were
// logged against the normal working day, and whether the person had a ticket they were actively working.
//
// Jira has no "idle" time, so this is an estimate from what the app knows:
//   logged hours = work logs the person wrote that day (all tickets)
//   idle hours   = working day (Settings: workHours, 8) minus logged hours, never below 0
//   active       = a ticket assigned to them was In Progress, Code Review or In QA at some time that day
//                  (needs status and assignment history; tickets from a CSV have none, so they never count)
// What each day is called:
//   full      logged the whole working day or more
//   partial   logged something, less than the working day
//   unlogged  logged nothing but had an active ticket: probably forgot to log time
//   none      logged nothing and no active ticket: really nothing going on
// Today and future days: the day is not over, so today's idle hours are not added to the totals.
// Days are cut at midnight of the server's clock. Leave, holidays and part-time are not known.
const { getTimeline } = require("./timeline");

const D = 24 * 3600e3;
const ACTIVE = new Set(["progress", "review", "qa"]);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const round = n => Math.round(n * 10) / 10;

// Monday 00:00 (server clock) of the week that holds `now`, moved by `offset` weeks (0 = this week, -1 = last)
function weekStartOf(now, offset = 0) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
  return d;
}

const stateOf = (from, to, now) => (from > now ? "future" : to > now ? "today" : "past");
const dayStart =(weekStart, i) => { const d = new Date(weekStart); d.setDate(d.getDate() + i); return d.getTime(); };
const dateText = ts => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// Did a ticket assigned to them sit in an active status during [from, to)? (three time spans must overlap)
function hadActiveTicket(tickets, from, to) {
  return tickets.some(t => t.hasHistory && t.mine.some(m => t.statusBars.some(b => ACTIVE.has(b.group) &&
    Math.max(m.start, b.start, from) < Math.min(m.end, b.end, to))));
}

async function personWeek(repo, name, { now, weekStart, hoursPerDay }) {
  const span = Math.ceil((now - weekStart.getTime()) / D) + 1;
  const { tickets } = await getTimeline(repo, name, { now, days: Math.min(Math.max(span, 1), 365) });
  const logs = tickets.flatMap(t => t.myLogs);
  const sum = (from, to) => logs.filter(w => w.at >= from && w.at < to).reduce((a, w) => a + w.hours, 0);

  const days = WEEKDAYS.map((label, i) => {
    const from = dayStart(weekStart, i), to = dayStart(weekStart, i + 1);
    const state = stateOf(from, to, now);
    const logged = round(sum(from, to));
    if (state === "future") return { date: dateText(from), label, state, logged, idle: 0, kind: null, active: false };
    const active = hadActiveTicket(tickets, from, to);
    const kind = logged >= hoursPerDay ? "full" : logged > 0 ? "partial" : active ? "unlogged" : "none";
    return { date: dateText(from), label, state, logged, idle: round(Math.max(0, hoursPerDay - logged)), kind, active };
  });

  const done = days.filter(d => d.state === "past");     // finished working days only
  return {
    name, days,
    totals: {
      logged: round(days.reduce((a, d) => a + d.logged, 0)),
      weekendLogged: round(sum(dayStart(weekStart, 5), dayStart(weekStart, 7))),
      workingDays: done.length,
      capacity: done.length * hoursPerDay,
      loggedInDays: round(done.reduce((a, d) => a + d.logged, 0)),
      idle: round(done.reduce((a, d) => a + d.idle, 0)),
      unloggedDays: done.filter(d => d.kind === "unlogged").length,
      noWorkDays: done.filter(d => d.kind === "none").length,
    },
  };
}

// members: [{ name, team }]. weekOffset: 0 this week, -1 last week, ... Returns the table for the tab.
async function getIdleReport(repo, members, { now = Date.now(), weekOffset = 0, hoursPerDay = 8 } = {}) {
  const weekStart = weekStartOf(now, weekOffset);
  const people = await Promise.all(members.map(async m => ({ ...(await personWeek(repo, m.name, { now, weekStart, hoursPerDay })), team: m.team || "" })));
  people.sort((a, b) => (b.totals.idle - a.totals.idle) || a.name.localeCompare(b.name));
  const keys = ["logged", "weekendLogged", "workingDays", "capacity", "loggedInDays", "idle", "unloggedDays", "noWorkDays"];
  const totals = Object.fromEntries(keys.map(k => [k, round(people.reduce((a, p) => a + p.totals[k], 0))]));
  return {
    now, weekOffset, hoursPerDay, weekStart: weekStart.getTime(), weekEnd: dayStart(weekStart, 5) - 1,
    days: WEEKDAYS.map((label, i) => ({ label, date: dateText(dayStart(weekStart, i)), state: stateOf(dayStart(weekStart, i), dayStart(weekStart, i + 1), now) })),
    people, totals,
  };
}

module.exports = { getIdleReport, weekStartOf };
