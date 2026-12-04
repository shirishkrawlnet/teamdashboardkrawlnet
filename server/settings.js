// Dashboard settings an admin can change on the Settings page (stored through the repo).
const DEFAULTS = { staleDays: 3, wipLimit: 4, days: 14, syncMinutes: 30, syncDays: 90, workHours: 8 };
const LIMITS = { staleDays: [1, 60], wipLimit: [1, 50], days: [1, 365], syncMinutes: [0, 1440], syncDays: [7, 365], workHours: [1, 24] };
const LABELS = {
  staleDays: "Stale after (days)", wipLimit: "WIP limit (active tickets)", days: "Dashboard period (days)",
  syncMinutes: "Jira sync every (minutes, 0 = off)", syncDays: "Jira history: days back on first sync", workHours: "Working day (hours, for idle time)",
};

class SettingsError extends Error {}

async function getSettings(repo) {
  const stored = Object.fromEntries((await repo.settingRows()).map(r => [r.key, Number(r.value)]));
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, Number.isInteger(stored[k]) ? stored[k] : d]));
}

// Saves only known keys; every value must be a whole number within its limits
async function saveSettings(repo, changes) {
  const valid = Object.entries(changes || {}).filter(([k]) => k in DEFAULTS).map(([k, v]) => {
    const n = Number(v), [min, max] = LIMITS[k];
    if (!Number.isInteger(n) || n < min || n > max) throw new SettingsError(`${LABELS[k]} must be a whole number from ${min} to ${max}`);
    return [k, n];
  });
  await repo.setSettings(valid);
  return getSettings(repo);
}

module.exports = { DEFAULTS, LIMITS, LABELS, getSettings, saveSettings, SettingsError };
