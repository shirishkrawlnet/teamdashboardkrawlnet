// Login, logout, sessions and the users API (admin only).
const express = require("express");
const users = require("./users");
const { ah } = require("./async");

const COOKIE = "sid";

function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) {
      try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; }
    }
  }
  return null;
}

// Blocks an email + address pair after too many wrong passwords in a row
function createLimiter({ max = 5, minutes = 15 } = {}) {
  const fails = new Map();
  const id = (req, email) => `${req.ip}|${String(email || "").trim().toLowerCase()}`;
  return {
    blocked(req, email, now = Date.now()) {
      const f = fails.get(id(req, email));
      if (f && now - f.first > minutes * 60e3) { fails.delete(id(req, email)); return 0; }
      return f && f.count >= max ? Math.ceil((f.first + minutes * 60e3 - now) / 60e3) : 0;
    },
    fail(req, email, now = Date.now()) {
      const f = fails.get(id(req, email));
      if (f) f.count++;
      else fails.set(id(req, email), { count: 1, first: now });
    },
    reset(req, email) { fails.delete(id(req, email)); },
  };
}

// Forms on other websites cannot send JSON or a matching Origin, so changes must be JSON
// from this same site. Together with the SameSite cookie this stops cross-site requests.
function sameSiteOnly(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch {}
    if (host !== req.headers.host) return res.status(403).json({ error: "Request from another website was blocked" });
  }
  if (!req.is("application/json")) return res.status(415).json({ error: "Send JSON" });
  next();
}

function createAuth(conn, { sessionHours = 12, secureCookie = false } = {}) {
  const limiter = createLimiter();

  // Sets req.user (or null) from the session cookie on every request
  const loadUser = ah(async (req, res, next) => {
    req.sessionToken = readCookie(req, COOKIE);
    req.user = await users.sessionUser(conn, req.sessionToken);
    next();
  });
  const requireUser = (req, res, next) =>
    req.user ? next() : res.status(401).json({ error: "Please log in" });
  const requireAdmin = (req, res, next) =>
    !req.user ? res.status(401).json({ error: "Please log in" })
      : req.user.role !== "admin" ? res.status(403).json({ error: "Only admins can do this" }) : next();
  // For pages: send the browser to the login page instead of an error
  const pageFor = role => (req, res, next) => {
    if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (role === "admin" && req.user.role !== "admin") return res.redirect("/");
    next();
  };

  const api = express.Router();
  api.use(express.json({ limit: "20kb" }));

  api.post("/login", ah(async (req, res) => {
    const { email, password } = req.body || {};
    const wait = limiter.blocked(req, email);
    if (wait) return res.status(429).json({ error: `Too many wrong tries. Try again in ${wait} minute${wait === 1 ? "" : "s"}.` });
    const user = await users.checkLogin(conn, email, password);
    if (!user) {
      limiter.fail(req, email);
      return res.status(401).json({ error: "Wrong email or password" });
    }
    limiter.reset(req, email);
    const token = await users.createSession(conn, user.id, sessionHours);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/", maxAge: sessionHours * 3600e3 });
    res.json({ user });
  }));

  api.post("/logout", ah(async (req, res) => {
    if (req.sessionToken) await users.deleteSession(conn, req.sessionToken);
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  }));

  api.get("/me", requireUser, (req, res) => res.json({ user: req.user }));

  api.post("/me/password", requireUser, ah(async (req, res) => {
    const { current, password } = req.body || {};
    if (!(await users.checkLogin(conn, req.user.email, current))) return res.status(400).json({ error: "Current password is wrong" });
    await users.updateUser(conn, req.user.id, { password });
    // updateUser logged out every session; start a fresh one for this browser
    const token = await users.createSession(conn, req.user.id, sessionHours);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/", maxAge: sessionHours * 3600e3 });
    res.json({ ok: true });
  }));

  // ---- users (admin only)
  api.get("/users", requireAdmin, ah(async (req, res) => {
    const members = (await conn.memberRows()).map(m => m.name);
    res.json({ users: await users.listUsers(conn), members, roles: users.ROLES, minPassword: users.MIN_PASSWORD });
  }));

  api.post("/users", requireAdmin, ah(async (req, res) => {
    const { email, name, role, member, password } = req.body || {};
    res.status(201).json({ user: await users.createUser(conn, { email, name, role, member, password }) });
  }));

  api.patch("/users/:id", requireAdmin, ah(async (req, res) => {
    const { name, role, member, active, password } = req.body || {};
    const id = Number(req.params.id);
    if (id === req.user.id && (active === false || (role && role !== "admin"))) {
      return res.status(400).json({ error: "You cannot disable yourself or remove your own admin role" });
    }
    res.json({ user: await users.updateUser(conn, id, { name, role, member, active, password }) });
  }));

  // Clear messages for user mistakes, a generic one for anything else
  api.use((err, req, res, next) => {
    if (err instanceof users.UserError) return res.status(400).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    next(err);
  });

  return { loadUser, requireUser, requireAdmin, pageFor, api };
}

module.exports = { createAuth, sameSiteOnly, createLimiter, readCookie };
