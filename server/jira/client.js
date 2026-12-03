// READ-ONLY Jira Cloud client.
//
// This app must never change anything in Jira. This module is the only place
// that talks to Jira, and it can only:
//   - send GET requests to the read endpoints in READ_PATHS
//   - send one POST, to /rest/api/3/search/jql (a read-only search)
// Anything else throws ReadOnlyViolation before a network call is made.
// There is deliberately no generic request() export.

const SEARCH_PATH = "/rest/api/3/search/jql";
const KEY = "[A-Z][A-Z0-9_]*";

const READ_PATHS = [
  /^\/rest\/api\/3\/myself$/,
  /^\/rest\/api\/3\/project\/search$/,
  new RegExp(`^/rest/api/3/project/${KEY}/statuses$`),
  /^\/rest\/api\/3\/user\/search$/,
  new RegExp(`^/rest/api/3/issue/${KEY}-\\d+/(changelog|comment|worklog)$`),
  /^\/rest\/agile\/1\.0\/board$/,
  /^\/rest\/agile\/1\.0\/board\/\d+\/configuration$/,
];

class ReadOnlyViolation extends Error {
  constructor(method, path) {
    super(`Blocked ${method} ${path}: the Jira client is read-only`);
    this.name = "ReadOnlyViolation";
  }
}

class JiraError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = "JiraError";
    this.status = status;
    this.details = details;
  }
}

const FRIENDLY = {
  401: "Jira rejected the login: the email and API token do not match. Use the email of the Atlassian account " +
    "that created the token, and paste the whole token (it may also be revoked or expired)",
  403: "The Jira account has no permission for this (it needs Browse Projects)",
  404: "Not found in Jira: check JIRA_BASE_URL or the project/issue key",
};

function isAllowed(method, path) {
  if (typeof path !== "string" || path.includes("?") || path.includes("..")) return false;
  if (method === "GET") return READ_PATHS.some(re => re.test(path));
  if (method === "POST") return path === SEARCH_PATH;
  return false;
}

function createJiraClient({ baseUrl, email, apiToken, fetchImpl = globalThis.fetch, maxRetries = 3,
  sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {} }) {
  const root = String(baseUrl).replace(/\/+$/, "");
  const auth = "Basic " + Buffer.from(`${email}:${apiToken}`).toString("base64");

  // Internal only: never exported, so callers cannot choose a method
  async function send(method, path, { query, body } = {}) {
    if (!isAllowed(method, path)) {
      log(`READ-ONLY VIOLATION: ${method} ${path}`);
      throw new ReadOnlyViolation(method, path);
    }
    const url = new URL(root + path);
    for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));

    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(url, {
          method,
          headers: { Authorization: auth, Accept: "application/json",
            ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt < maxRetries) { await sleep(1000 * 2 ** attempt); continue; }
        throw new JiraError(0, `Cannot reach Jira at ${root} (${err.message})`);
      }

      if (res.status === 429 || res.status >= 500) {
        if (attempt < maxRetries) {
          const retryAfter = Number(res.headers.get("retry-after"));
          await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt);
          continue;
        }
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new JiraError(res.status, FRIENDLY[res.status] || `Jira returned HTTP ${res.status}`, text.slice(0, 500));
      }
      return res.status === 204 ? null : res.json();
    }
  }

  const get = (path, query) => send("GET", path, { query });
  const searchJql = body => send("POST", SEARCH_PATH, { body });

  // Pages through startAt-style endpoints (project/search, changelog, comment, worklog)
  async function getAllPages(path, query = {}, itemsKey = "values", pageSize = 100) {
    const all = [];
    for (let startAt = 0; ;) {
      const data = await get(path, { ...query, startAt, maxResults: pageSize });
      const items = data[itemsKey] || [];
      all.push(...items);
      startAt += items.length;
      if (data.isLast === true || !items.length || (data.total != null && startAt >= data.total)) return all;
    }
  }

  // Pages through /search/jql using nextPageToken
  async function searchAll(body) {
    const all = [];
    let nextPageToken;
    do {
      const data = await searchJql({ maxResults: 100, ...body, ...(nextPageToken ? { nextPageToken } : {}) });
      all.push(...(data.issues || []));
      nextPageToken = data.isLast ? undefined : data.nextPageToken;
    } while (nextPageToken);
    return all;
  }

  return Object.freeze({ get, searchJql, getAllPages, searchAll });
}

module.exports = { createJiraClient, ReadOnlyViolation, JiraError };
