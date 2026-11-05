// Dashboard settings an admin can change on the Settings page (stored in SQLite).
const DEFAULTS = { staleDays: 3, wipLimit: 4, days: 14, syncMinutes: 30, syncDays: 90 };
const LIMITS = { staleDays: [1, 60], wipLimit: [1, 50], days: [1, 365], syncMinutes: [0, 1440], syncDays: [7, 365] };
const LABELS = {
  staleDays: "Stale after (days)", wipLimit: "WIP limit (active tickets)", days: "Dashboard period (days)",
  syncMinutes: "Jira sync every (minutes, 0 = off)", syncDays: "Jira history: days back on first sync",
};

class SettingsError extends Error {}

function getSettings(db) {
  const stored = Object.fromEntries(db.prepare("SELECT key, value FROM settings").all().map(r => [r.key, Number(r.value)]));
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, Number.isInteger(stored[k]) ? stored[k] : d]));
}

// Saves only known keys; every value must be a whole number within its limits
function saveSettings(db, changes) {
  const set = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const valid = Object.entries(changes || {}).filter(([k]) => k in DEFAULTS).map(([k, v]) => {
    const n = Number(v), [min, max] = LIMITS[k];
    if (!Number.isInteger(n) || n < min || n > max) throw new SettingsError(`${LABELS[k]} must be a whole number from ${min} to ${max}`);
    return [k, n];
  });
  for (const [k, n] of valid) set.run(k, String(n));
  return getSettings(db);
}

module.exports = { DEFAULTS, LIMITS, LABELS, getSettings, saveSettings, SettingsError };
