// Users, passwords and sessions (all stored in SQLite).
const crypto = require("crypto");

const ROLES = ["admin", "user"];
const MIN_PASSWORD = 10;
const SCRYPT = { N: 16384, r: 8, p: 1 };

class UserError extends Error {}

// ---- passwords: scrypt with a random salt, stored as "scrypt$N$r$p$salt$hash"
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function verifyPassword(password, stored) {
  const [kind, N, r, p, salt, hash] = String(stored).split("$");
  if (kind !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = crypto.scryptSync(String(password), Buffer.from(salt, "base64"), want.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(got, want);
}

// Checked against when the email is unknown, so a wrong email takes as long as a wrong password
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));

function passwordProblem(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`;
  if (password.length > 200) return "Password is too long";
  return null;
}

const normEmail = e => String(e || "").trim().toLowerCase();
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;

// What the rest of the app sees: never includes the password hash
const publicUser = u => u ? {
  id: u.id, email: u.email, name: u.name, role: u.role, member: u.member_name,
  active: !!u.active, created: u.created, lastLogin: u.last_login,
} : null;

function checkFields({ email, name, role, member }, { partial = false } = {}) {
  if (!partial || email !== undefined) if (!isEmail(normEmail(email))) throw new UserError("Enter a valid email address");
  if (!partial || name !== undefined) if (!String(name || "").trim()) throw new UserError("Name is required");
  if (!partial || role !== undefined) if (!ROLES.includes(role)) throw new UserError("Role must be admin or user");
  if (member !== undefined && member !== null && typeof member !== "string") throw new UserError("Jira person is invalid");
}

function createUser(db, { email, name, role, member = null, password }, now = Date.now()) {
  checkFields({ email, name, role, member });
  const problem = passwordProblem(password);
  if (problem) throw new UserError(problem);
  email = normEmail(email);
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) throw new UserError(`A user with email ${email} already exists`);
  const { lastInsertRowid } = db.prepare(`INSERT INTO users (email, name, role, member_name, password_hash, created)
    VALUES (?, ?, ?, ?, ?, ?)`).run(email, String(name).trim(), role, member || null, hashPassword(password), now);
  return getUser(db, Number(lastInsertRowid));
}

const getUser = (db, id) => publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id));
const findByEmail = (db, email) => publicUser(db.prepare("SELECT * FROM users WHERE email = ?").get(normEmail(email)));
const listUsers = db => db.prepare("SELECT * FROM users ORDER BY role, name").all().map(publicUser);
const activeAdmins = db => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;

// changes: any of name, role, member, active, password
function updateUser(db, id, changes) {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  if (!user) throw new UserError("User not found");
  checkFields(changes, { partial: true });

  const losesAdmin = user.role === "admin" && user.active &&
    ((changes.role !== undefined && changes.role !== "admin") || changes.active === false);
  if (losesAdmin && activeAdmins(db) <= 1) throw new UserError("There must always be at least one active admin");

  const set = [], args = [];
  if (changes.name !== undefined) { set.push("name = ?"); args.push(String(changes.name).trim()); }
  if (changes.role !== undefined) { set.push("role = ?"); args.push(changes.role); }
  if (changes.member !== undefined) { set.push("member_name = ?"); args.push(changes.member || null); }
  if (changes.active !== undefined) { set.push("active = ?"); args.push(changes.active ? 1 : 0); }
  if (changes.password !== undefined) {
    const problem = passwordProblem(changes.password);
    if (problem) throw new UserError(problem);
    set.push("password_hash = ?"); args.push(hashPassword(changes.password));
  }
  if (set.length) db.prepare(`UPDATE users SET ${set.join(", ")} WHERE id = ?`).run(...args, id);
  // A new password or a disabled account logs the user out everywhere
  if (changes.password !== undefined || changes.active === false) deleteUserSessions(db, id);
  return getUser(db, id);
}

// Returns the user for a correct email + password, otherwise null
function checkLogin(db, email, password, now = Date.now()) {
  const row = db.prepare("SELECT * FROM users WHERE email = ?").get(normEmail(email));
  const ok = verifyPassword(String(password || ""), row ? row.password_hash : DUMMY_HASH);
  if (!row || !ok || !row.active) return null;
  db.prepare("UPDATE users SET last_login = ? WHERE id = ?").run(now, row.id);
  return publicUser({ ...row, last_login: now });
}

// ---- sessions: the browser keeps a random token; the database keeps only its hash
const tokenHash = token => crypto.createHash("sha256").update(String(token)).digest("hex");

function createSession(db, userId, hours, now = Date.now()) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expires < ?").run(now);
  db.prepare("INSERT INTO sessions (token_hash, user_id, created, expires) VALUES (?, ?, ?, ?)")
    .run(tokenHash(token), userId, now, now + hours * 3600e3);
  return token;
}

function sessionUser(db, token, now = Date.now()) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1`).get(tokenHash(token), now);
  return publicUser(row);
}

const deleteSession = (db, token) => db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
const deleteUserSessions = (db, userId) => db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);

module.exports = {
  ROLES, MIN_PASSWORD, UserError, hashPassword, verifyPassword, passwordProblem,
  createUser, getUser, findByEmail, listUsers, updateUser, checkLogin,
  createSession, sessionUser, deleteSession, deleteUserSessions,
};
