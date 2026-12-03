// Admin only: the Settings page. Status columns, people (team/role/hidden) and dashboard numbers.
const express = require("express");
const { GROUPS, groupFor, loadStatusMap } = require("./statuses");
const { getSettings, saveSettings, SettingsError, LIMITS, LABELS } = require("./settings");
const { ah } = require("./async");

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
  api.get("/statuses", ah(async (req, res) => {
    const overrides = await loadStatusMap(conn);
    const byName = new Map();
    for (const r of await conn.statusCounts()) {
      const k = r.name.toLowerCase();
      const s = byName.get(k);
      if (s) s.tickets += r.tickets;
      else byName.set(k, { name: r.name, category: r.category, tickets: r.tickets });
    }
    for (const name of await conn.historyStatusNames()) {
      if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), { name, category: null, tickets: 0 });
    }
    const statuses = [...byName.values()].map(s => {
      const auto = groupFor(s.name, s.category);
      const override = overrides.get(s.name.toLowerCase()) || null;
      return { ...s, auto, override, group: override || auto };
    }).sort((a, b) => GROUP_IDS.indexOf(a.group) - GROUP_IDS.indexOf(b.group) || b.tickets - a.tickets);
    res.json({ statuses, groups: GROUPS });
  }));

  // { name, group }: group null goes back to the automatic guess
  api.put("/statuses", ah(async (req, res) => {
    const name = text(req.body?.name, "Status name", 200);
    const group = req.body?.group ?? null;
    if (!name) throw new AdminError("Status name is required");
    if (group !== null && !GROUP_IDS.includes(group)) throw new AdminError("Unknown column");
    if (group === null) await conn.clearStatusOverride(name);
    else await conn.setStatusOverride(name, group);
    res.json({ ok: true });
  }));

  api.get("/members", ah(async (req, res) => {
    const members = (await conn.adminMembers())
      .map(m => ({ ...m, hidden: !!m.hidden, edited: !!m.edited }));
    const used = col => [...new Set(members.map(m => m[col]).filter(Boolean))].sort();
    res.json({ members, teams: used("team"), roles: [...new Set(["Developer", "Tech Lead", "QA Engineer", "QA Lead", ...used("role")])] });
  }));

  // { name, role?, team?, hidden? }: name is in the body because Jira names can contain any character
  api.patch("/members", ah(async (req, res) => {
    const name = req.body?.name;
    if (typeof name !== "string" || !(await conn.memberExists(name))) {
      throw new AdminError("Person not found");
    }
    const role = text(req.body.role, "Role"), team = text(req.body.team, "Team");
    const hidden = req.body.hidden;
    if (hidden !== undefined && typeof hidden !== "boolean") throw new AdminError("Hidden must be true or false");
    await conn.updateMember(name, { role, team, hidden: hidden === undefined ? undefined : hidden ? 1 : 0 });
    res.json({ ok: true });
  }));

  api.get("/settings", ah(async (req, res) => res.json({ settings: await getSettings(conn), limits: LIMITS, labels: LABELS })));
  api.put("/settings", ah(async (req, res) => res.json({ settings: await saveSettings(conn, req.body) })));

  api.use((err, req, res, next) => {
    if (err instanceof AdminError || err instanceof SettingsError) return res.status(400).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    next(err);
  });
  return api;
}

module.exports = { adminRoutes };
