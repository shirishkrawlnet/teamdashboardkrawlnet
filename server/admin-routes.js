// Admin only: the Settings page. Status columns, people (team/role/hidden) and dashboard numbers.
const express = require("express");
const { GROUPS, groupFor, loadStatusMap } = require("./statuses");
const { getSettings, saveSettings, SettingsError, LIMITS, LABELS } = require("./settings");

const GROUP_IDS = GROUPS.map(g => g.id);

class AdminError extends Error {}

const text = (v, field, max = 60) => {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || v.trim().length > max) throw new AdminError(`${field} must be text up to ${max} characters`);
  return v.trim() || null;
};

function adminRoutes(conn) {
  const api = express.Router();
  api.use(express.json({ limit: "20kb" }));

  // Every status name seen in tickets or their history, with its column now and why
  api.get("/statuses", (req, res) => {
    const overrides = loadStatusMap(conn);
    const byName = new Map();
    for (const r of conn.prepare(`SELECT status AS name, status_category AS category, COUNT(*) AS tickets
      FROM issues GROUP BY status, status_category ORDER BY tickets DESC`).all()) {
      const k = r.name.toLowerCase();
      const s = byName.get(k);
      if (s) s.tickets += r.tickets;
      else byName.set(k, { name: r.name, category: r.category, tickets: r.tickets });
    }
    for (const { name } of conn.prepare(`SELECT from_status AS name FROM status_changes WHERE from_status IS NOT NULL
      UNION SELECT to_status FROM status_changes`).all()) {
      if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), { name, category: null, tickets: 0 });
    }
    const statuses = [...byName.values()].map(s => {
      const auto = groupFor(s.name, s.category);
      const override = overrides.get(s.name.toLowerCase()) || null;
      return { ...s, auto, override, group: override || auto };
    }).sort((a, b) => GROUP_IDS.indexOf(a.group) - GROUP_IDS.indexOf(b.group) || b.tickets - a.tickets);
    res.json({ statuses, groups: GROUPS });
  });

  // { name, group }: group null goes back to the automatic guess
  api.put("/statuses", (req, res) => {
    const name = text(req.body?.name, "Status name", 200);
    const group = req.body?.group ?? null;
    if (!name) throw new AdminError("Status name is required");
    if (group !== null && !GROUP_IDS.includes(group)) throw new AdminError("Unknown column");
    if (group === null) conn.prepare("DELETE FROM status_map WHERE name = ?").run(name);
    else conn.prepare(`INSERT INTO status_map (name, group_id) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET group_id = excluded.group_id`).run(name, group);
    res.json({ ok: true });
  });

  api.get("/members", (req, res) => {
    const members = conn.prepare(`
      SELECT m.name, m.role, m.team, m.hidden, m.edited,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee = m.name) AS tickets,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee = m.name AND i.status_category <> 'done') AS open,
        (SELECT group_concat(u.email, ', ') FROM users u WHERE u.member_name = m.name) AS logins
      FROM members m ORDER BY m.hidden, m.name`).all()
      .map(m => ({ ...m, hidden: !!m.hidden, edited: !!m.edited }));
    const used = col => [...new Set(members.map(m => m[col]).filter(Boolean))].sort();
    res.json({ members, teams: used("team"), roles: [...new Set(["Developer", "Tech Lead", "QA Engineer", "QA Lead", ...used("role")])] });
  });

  // { name, role?, team?, hidden? }: name is in the body because Jira names can contain any character
  api.patch("/members", (req, res) => {
    const name = req.body?.name;
    if (typeof name !== "string" || !conn.prepare("SELECT 1 FROM members WHERE name = ?").get(name)) {
      throw new AdminError("Person not found");
    }
    const role = text(req.body.role, "Role"), team = text(req.body.team, "Team");
    const hidden = req.body.hidden;
    if (hidden !== undefined && typeof hidden !== "boolean") throw new AdminError("Hidden must be true or false");
    const set = ["edited = 1"], args = [];
    if (role !== undefined) { set.push("role = ?"); args.push(role); }
    if (team !== undefined) { set.push("team = ?"); args.push(team); }
    if (hidden !== undefined) { set.push("hidden = ?"); args.push(hidden ? 1 : 0); }
    conn.prepare(`UPDATE members SET ${set.join(", ")} WHERE name = ?`).run(...args, name);
    res.json({ ok: true });
  });

  api.get("/settings", (req, res) => res.json({ settings: getSettings(conn), limits: LIMITS, labels: LABELS }));
  api.put("/settings", (req, res) => res.json({ settings: saveSettings(conn, req.body) }));

  api.use((err, req, res, next) => {
    if (err instanceof AdminError || err instanceof SettingsError) return res.status(400).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    next(err);
  });
  return api;
}

module.exports = { adminRoutes };
