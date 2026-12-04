// "Idle time" tab of the dashboard: for one week, each person's logged hours per working day against
// a normal working day (Settings), and whether they had a ticket in progress. Data: /api/idle (the
// server decides who this login may see; a user only gets their own row).

const fmtDay = ts => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const h = n => `${Math.round(n * 10) / 10}h`;

const KINDS = {
  full: { label: "full day", tip: "Logged a full working day or more" },
  partial: { label: "partial", tip: "Logged some time, less than a working day" },
  unlogged: { label: "not logged", tip: "No time logged, but a ticket was in progress: probably forgot to log" },
  none: { label: "no work", tip: "No time logged and no ticket in progress" },
};

// fixedMember: an admin's "View as" person; the tab then shows only them
export function initIdle({ root, fixedMember = null, esc }) {
  const state = { week: 0 };

  root.innerHTML = `<section class="card">
    <div class="tl-top">
      <h2>Idle time <small id="id-sub"></small></h2>
      <div class="tl-controls">
        <button class="btn-small" id="id-prev" aria-label="Previous week">&larr; Earlier</button>
        <button class="btn-small" id="id-now">This week</button>
        <button class="btn-small" id="id-next" aria-label="Next week">Later &rarr;</button>
      </div>
    </div>
    <div class="tl-legend" id="id-legend"></div>
    <div class="scroll"><table class="idle" id="id-table"></table></div>
    <p class="tl-note muted" id="id-note"></p>
  </section>`;
  const $ = id => root.querySelector("#" + id);

  async function load() {
    $("id-table").innerHTML = `<tbody><tr><td class="empty">Loading…</td></tr></tbody>`;
    const q = new URLSearchParams({ week: state.week, ...(fixedMember ? { as: fixedMember } : {}) });
    const res = await fetch("/api/idle?" + q);
    if (res.status === 401) { location.href = "/login"; return; }
    if (!res.ok) { $("id-table").innerHTML = `<tbody><tr><td class="empty">Could not load idle time (server answered ${res.status}).</td></tr></tbody>`; return; }
    draw(await res.json());
  }

  function cell(d) {
    if (d.state === "future") return `<td class="id-c future" title="Not yet">–</td>`;
    const kind = d.kind && KINDS[d.kind];
    const second = d.state === "today" ? "today, not over"
      : d.kind === "full" ? kind.label : `idle ${h(d.idle)} · ${kind.label}`;
    return `<td class="id-c ${d.state === "past" ? d.kind : "today"}" title="${esc(d.state === "today" ? "Today is not over: its idle hours are not counted yet" : kind.tip)}">
      <b>${h(d.logged)}</b><span>${esc(second)}</span></td>`;
  }

  function totalCell(t, hoursPerDay) {
    if (!t.workingDays) return `<td class="id-t muted">week not started</td>`;
    const flags = [t.unloggedDays ? `${t.unloggedDays} day${t.unloggedDays > 1 ? "s" : ""} not logged` : "",
      t.noWorkDays ? `${t.noWorkDays} day${t.noWorkDays > 1 ? "s" : ""} no work` : "",
      t.weekendLogged ? `+${h(t.weekendLogged)} weekend` : ""].filter(Boolean).join(" · ");
    return `<td class="id-t"><b>${h(t.idle)} idle</b><span>${h(t.loggedInDays)} logged of ${h(t.capacity)}</span>${flags ? `<span>${esc(flags)}</span>` : ""}</td>`;
  }

  function draw(r) {
    const range = `${fmtDay(r.weekStart)} to ${fmtDay(r.weekEnd)}`;
    $("id-sub").textContent = `${r.weekOffset === 0 ? "this week" : r.weekOffset === -1 ? "last week" : `${-r.weekOffset} weeks ago`}, ${range} · working day ${h(r.hoursPerDay)}`;
    $("id-next").disabled = state.week >= 0;
    $("id-now").disabled = state.week === 0;
    $("id-prev").disabled = state.week <= -50;
    $("id-legend").innerHTML = Object.values(KINDS).map(k => `<span>${esc(k.label)}: ${esc(k.tip.toLowerCase())}</span>`).join("");

    if (!r.people.length) {
      $("id-table").innerHTML = `<tbody><tr><td class="empty">${fixedMember ? "Nothing to show." : "No registered users yet, or your login is not linked to a Jira person."}</td></tr></tbody>`;
    } else {
      const head = `<thead><tr><th>Person</th>${r.days.map(d => `<th class="id-h">${esc(d.label)}<small>${fmtDay(new Date(d.date + "T12:00:00").getTime())}</small></th>`).join("")}<th class="id-h">Week</th></tr></thead>`;
      const rows = r.people.map(p => `<tr><td class="id-n"><b>${esc(p.name)}</b>${p.team ? `<small>${esc(p.team)}</small>` : ""}</td>${p.days.map(cell).join("")}${totalCell(p.totals, r.hoursPerDay)}</tr>`).join("");
      const team = r.people.length > 1 ? `<tr class="id-sum"><td class="id-n"><b>Team total</b><small>${r.people.length} people</small></td>${r.days.map(() => "<td></td>").join("")}${totalCell(r.totals, r.hoursPerDay)}</tr>` : "";
      $("id-table").innerHTML = `${head}<tbody>${rows}${team}</tbody>`;
    }
    $("id-note").textContent = "This is an estimate from the hours people log in Jira, so someone who does not log time looks idle. " +
      "Today is not counted until it is over. Weekends, leave and holidays are not known. Days end at midnight of the server's clock.";
  }

  $("id-prev").onclick = () => { state.week -= 1; load(); };
  $("id-next").onclick = () => { if (state.week < 0) { state.week += 1; load(); } };
  $("id-now").onclick = () => { state.week = 0; load(); };
  return { load };
}
