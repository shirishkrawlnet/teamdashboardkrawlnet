// READ-ONLY Jira Cloud client.
//
// This app must never change anything in Jira. This module is the only place
// that talks to Jira, and it can only:
//   - send GET requests to the read endpoints in READ_PATHS
//   - send one POST, to /rest/api/3/search/jql (a read-only search)
// Anything else throws ReadOnlyViolation before a network call is made.
//
// Two kinds of API token work. A normal ("unscoped") token logs in on the site address
// (https://acme.atlassian.net). A "scoped" token is only accepted by Atlassian's gateway
// (https://api.atlassian.com/ex/jira/<cloudId>). The client tries the site first; if Jira answers 401 it
// looks up the site's cloudId (a public GET, no login sent) and retries once through the gateway.
// Same paths, same read-only allow-list, same credentials in both cases.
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

const SCOPED_401 = "Jira rejected the login on both the site address and the scoped-token address. Check that the email " +
  "is the one of the account that created the token and that the whole token was pasted. A scoped token also needs " +
  "the scopes read:jira-work and read:jira-user (add read:board-scope:jira-software for boards); it may be revoked or expired";

function isAllowed(method, path) {
  if (typeof path !== "string" || path.includes("?") || path.includes("..")) return false;
  if (method === "GET") return READ_PATHS.some(re => re.test(path));
  if (method === "POST") return path === SEARCH_PATH;
  return false;
}

function createJiraClient({ baseUrl, email, apiToken, fetchImpl = globalThis.fetch, maxRetries = 3,
  sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {} }) {
  const siteRoot = String(baseUrl).replace(/\/+$/, "");
  let root = siteRoot;
  let gatewayTried = false, usingGateway = false;
  const auth = "Basic " + Buffer.from(`${email}:${apiToken}`).toString("base64");

  // The site's cloudId, from the public tenant_info page (no login is sent). null if it cannot be found.
  async function findCloudId() {
    try {
      const res = await fetchImpl(new URL(siteRoot + "/_edge/tenant_info"), { method: "GET", headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      const id = (await res.json())?.cloudId;
      return typeof id === "string" && /^[0-9a-f-]{8,64}$/i.test(id) ? id : null;
    } catch { return null; }
  }

  // Internal only: never exported, so callers cannot choose a method
  async function send(method, path, { query, body } = {}) {
    if (!isAllowed(method, path)) {
      log(`READ-ONLY VIOLATION: ${method} ${path}`);
      throw new ReadOnlyViolation(method, path);
    }
    for (let attempt = 0; ; attempt++) {
      const url = new URL(root + path);
      for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));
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
      if (res.status === 401 && !gatewayTried) {
        gatewayTried = true;
        const cloudId = await findCloudId();
        if (cloudId) {
          root = `https://api.atlassian.com/ex/jira/${cloudId}`;
          usingGateway = true;
          log("Jira rejected the login on the site address; trying the scoped-token address");
          attempt--;
          continue;
        }
      } else if (res.status === 401 && usingGateway) {
        root = siteRoot;
        usingGateway = false;
        throw new JiraError(401, SCOPED_401, "");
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
