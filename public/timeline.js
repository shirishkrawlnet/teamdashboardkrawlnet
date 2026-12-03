// "Timeline" tab of the dashboard: every ticket one person worked on, now or before, as bars
// over time. A ticket that moved to someone else still shows, with "Now with: ...".
// Data comes from /api/timeline (the server decides which tickets this login may see).

const D = 24 * 3600e3;
const fmtDay = ts => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const fmtDT = ts => new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const hrs = h => `${Math.round(h * 10) / 10}h`;

// fixedMember: an admin's "View as" person; the timeline then shows only them, with no picker
export function initTimeline({ root, isAdmin, fixedMember = null, byKey, esc, dot }) {
  const state = { member: fixedMember, days: 30, project: "all", data: null };
  const picker = isAdmin && !fixedMember;
  try { state.days = Number(localStorage.getItem("tl-days")) || 30; } catch {}

  root.innerHTML = `<section class="card">
    <div class="tl-top">
      <h2>Ticket timeline <small id="tl-sub"></small></h2>
      <div class="tl-controls">
        ${picker ? `<select id="tl-member" aria-label="Person"></select>` : ""}
        <select id="tl-days" aria-label="Period">
          ${[7, 14, 30, 90, 180, 365].map(d => `<option value="${d}"${d === state.days ? " selected" : ""}>Last ${d} days</option>`).join("")}
        </select>
        <select id="tl-project" aria-label="Project"></select>
      </div>
    </div>
    <div class="tl-summary" id="tl-summary"></div>
    <div class="tl-legend" id="tl-legend"></div>
    <div id="tl"></div>
  </section>`;
  const $ = id => root.querySelector("#" + id);

  async function load() {
    $("tl").innerHTML = `<div class="empty">Loading…</div>`;
    const q = new URLSearchParams({ days: state.days, ...(state.member ? { member: state.member } : {}) });
    const res = await fetch("/api/timeline?" + q);
    if (res.status === 401) { location.href = "/login"; return; }
    if (!res.ok) { $("tl").innerHTML = `<div class="empty">Could not load the timeline (server answered ${res.status}).</div>`; return; }
    state.data = await res.json();
    state.member = state.data.member;
    // Timeline tickets carry everything the Overview ones do, plus who had them over time
    for (const t of state.data.tickets) byKey.set(t.key, t);
    if (picker) {
      $("tl-member").innerHTML = state.data.people.map(p => `<option value="${esc(p.name)}"${p.name === state.member ? " selected" : ""}>${
        esc(p.name)}${p.hidden ? " (hidden)" : ` · ${esc(p.team)}`}</option>`).join("") || `<option>No registered users yet</option>`;
    }
    const projects = [...new Set(state.data.tickets.map(t => t.project))].sort();
    if (state.project !== "all" && !projects.includes(state.project)) state.project = "all";
    $("tl-project").innerHTML = `<option value="all">All projects</option>` +
      projects.map(p => `<option value="${esc(p)}"${p === state.project ? " selected" : ""}>${esc(p)}</option>`).join("");
    render();
  }

  function render() {
    const { data } = state;
    const who = data.member;
    if (!who) {
      $("tl").innerHTML = `<div class="empty">${isAdmin ? "No registered users with a Jira person yet. Add a user and link their Jira person on the <a href=\"/users\">Users</a> page." :
        "Your login is not linked to a Jira person yet. Ask your admin to set it on the Users page."}</div>`;
      $("tl-summary").innerHTML = $("tl-legend").innerHTML = "";
      return;
    }
    const first = who.split(" ")[0];
    const tix = data.tickets.filter(t => state.project === "all" || t.project === state.project);
    const from = data.from, to = data.now, span = to - from;
    const x = ts => Math.min(100, Math.max(0, (ts - from) / span * 100));
    const bar = (start, end) => {
      const l = x(start), r = x(end);
      return r - l > 0 ? `left:${l}%;width:${Math.max(r - l, 0.4)}%` : null;
    };

    // Date ticks: about 6 across the chart
    const step = data.days <= 7 ? 1 : data.days <= 14 ? 2 :data.days <= 30 ? 5 : data.days <= 90 ? 14 : data.days <= 180 ? 30 : 60;
    const ticks = [];
    for (let t = to; t > from; t -= step * D) ticks.unshift(t);
    const grid = ticks.map(t => `<i class="tl-grid" style="left:${x(t)}%"></i>`).join("");

    const moved = tix.filter(t => !t.isMineNow).length;
    const logged = tix.reduce((a, t) => a + t.myHours, 0);
    const moves = tix.reduce((a, t) => a + t.myMoves.length, 0);
    $("tl-sub").textContent = `${who}, last ${data.days} days`;
    $("tl-summary").innerHTML = tix.length
      ? `<b>${tix.length} tickets</b> worked on: <b>${tix.length - moved}</b> still with ${esc(first)}, ` +
        `<b>${moved}</b> now with someone else or unassigned. <b>${hrs(logged)}</b> logged by ${esc(first)}` +
        (moves ? `, <b>${moves}</b> status changes by ${esc(first)}.` : ".")
      : "";
    $("tl-legend").innerHTML = data.statuses.map(s => `<span>${dot(s.id)}${esc(s.name)}</span>`).join("") +
      `<span><i class="lg-own"></i>Assigned to ${esc(first)}</span><span><i class="lg-log"></i>Time logged by ${esc(first)}</span>` +
      `<span><i class="lg-move"></i>Status changed by ${esc(first)}</span><span><i class="lg-hand"></i>Reassigned</span>`;

    if (!tix.length) {
      $("tl").innerHTML = `<div class="empty">No tickets for ${esc(who)} in the last ${data.days} days. Try a longer period.</div>`;
      return;
    }
    const axis = `<div class="tl-row tl-axis"><div class="tl-label muted">Ticket</div><div class="tl-chart">${
      ticks.map(t => `<span style="left:${x(t)}%">${fmtDay(t)}</span>`).join("")}</div></div>`;

    $("tl").innerHTML = axis + tix.map(t => {
      const status = t.statusBars.map(s => {
        const pos = bar(s.start, s.end);
        return pos ? `<i class="tl-seg" style="${pos};background:var(--s-${s.group})" title="${esc(s.name)}: ${fmtDT(s.start)} – ${
          s.end >= to - 60e3 && !t.done ? "now" : fmtDT(s.end)}"></i>` : "";
      }).join("");
      const own = t.mine.map(m => {
        const pos = bar(m.start, m.end);
        return pos ? `<i class="tl-own${t.guessed ? " guess" : ""}" style="${pos}" title="${t.guessed
          ? `Assigned to ${esc(who)} now (a CSV export does not say since when)`
          : `Assigned to ${esc(who)}: ${fmtDT(m.start)} – ${m.end >= to - 60e3 && !t.done ? "now" : fmtDT(m.end)}`}"></i>` : "";
      }).join("");
      const logs = t.myLogs.filter(w => w.at >= from).map(w =>
        `<i class="tl-log" style="left:${x(w.at)}%" title="${hrs(w.hours)} logged by ${esc(who)} on ${fmtDT(w.at)}"></i>`).join("");
      const mv = t.myMoves.filter(m => m.at >= from).map(m =>
        `<i class="tl-move" style="left:${x(m.at)}%" title="${esc(who)} moved it ${esc(m.from || "")} → ${esc(m.to)} on ${fmtDT(m.at)}"></i>`).join("");
      const hand = t.handovers.filter(h => h.at >= from && h.from).map(h =>
        `<i class="tl-hand" style="left:${x(h.at)}%" title="Reassigned ${esc(h.from)} → ${esc(h.to || "unassigned")} on ${fmtDT(h.at)}"></i>`).join("");
      const now = t.isMineNow ? `<span class="tl-now mine">Still with ${esc(first)}</span>`
        : `<span class="tl-now">Now with: <b>${esc(t.assignee || "unassigned")}</b></span>`;
      return `<div class="tl-row" data-ticket="${esc(t.key)}" title="">
        <div class="tl-label">
          <div><b class="tk">${esc(t.key)}</b> <span class="pill">${dot(t.status)}${esc(t.statusName)}</span></div>
          <div class="tl-sum">${esc(t.summary)}</div>
          <div class="tl-meta">${now}${t.myHours ? ` · ${hrs(t.myHours)} logged` : ""}</div>
        </div>
        <div class="tl-chart">${grid}${status}${own}${hand}${mv}${logs}</div>
      </div>`;
    }).join("") + (tix.some(t => t.guessed)
      ? `<p class="muted tl-note">Dashed line: the ticket is assigned to ${esc(first)} now, but a CSV export has no
         assignment history, so the start is a guess (the ticket's creation date). Reassignments and status changes show
         once the data has history (fake data now, Jira later).</p>` : "");
  }

  root.addEventListener("change", e => {
    if (e.target.id === "tl-member") { state.member = e.target.value; load(); }
    if (e.target.id === "tl-days") {
      state.days = Number(e.target.value);
      try { localStorage.setItem("tl-days", state.days); } catch {}
      load();
    }
    if (e.target.id === "tl-project") { state.project = e.target.value; render(); }
  });

  return { load };
}
