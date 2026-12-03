// Users, passwords and sessions (stored through the repo).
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

async function createUser(repo, { email, name, role, member = null, password }, now = Date.now()) {
  checkFields({ email, name, role, member });
  const problem = passwordProblem(password);
  if (problem) throw new UserError(problem);
  email = normEmail(email);
  if (await repo.userByEmail(email)) throw new UserError(`A user with email ${email} already exists`);
  const id = await repo.insertUser({ email, name: String(name).trim(), role, member_name: member || null,
    password_hash: hashPassword(password), created: now });
  return getUser(repo, id);
}

const getUser = async (repo, id) => publicUser(await repo.userById(id));
const findByEmail = async (repo, email) => publicUser(await repo.userByEmail(normEmail(email)));
const listUsers = async repo => (await repo.userRows()).map(publicUser);

// changes: any of name, role, member, active, password
async function updateUser(repo, id, changes) {
  const user = await repo.userById(id);
  if (!user) throw new UserError("User not found");
  checkFields(changes, { partial: true });

  const losesAdmin = user.role === "admin" && user.active &&
    ((changes.role !== undefined && changes.role !== "admin") || changes.active === false);
  if (losesAdmin && await repo.countActiveAdmins() <= 1) throw new UserError("There must always be at least one active admin");

  const set = {};
  if (changes.name !== undefined) set.name = String(changes.name).trim();
  if (changes.role !== undefined) set.role = changes.role;
  if (changes.member !== undefined) set.member_name = changes.member || null;
  if (changes.active !== undefined) set.active = changes.active ? 1 : 0;
  if (changes.password !== undefined) {
    const problem = passwordProblem(changes.password);
    if (problem) throw new UserError(problem);
    set.password_hash = hashPassword(changes.password);
  }
  await repo.updateUser(id, set);
  // A new password or a disabled account logs the user out everywhere
  if (changes.password !== undefined || changes.active === false) await deleteUserSessions(repo, id);
  return getUser(repo, id);
}

// Returns the user for a correct email + password, otherwise null
async function checkLogin(repo, email, password, now = Date.now()) {
  const row = await repo.userByEmail(normEmail(email));
  const ok = verifyPassword(String(password || ""), row ? row.password_hash : DUMMY_HASH);
  if (!row || !ok || !row.active) return null;
  await repo.setLastLogin(row.id, now);
  return publicUser({ ...row, last_login: now });
}

// ---- sessions: the browser keeps a random token; the database keeps only its hash
const tokenHash = token => crypto.createHash("sha256").update(String(token)).digest("hex");

async function createSession(repo, userId, hours, now = Date.now()) {
  const token = crypto.randomBytes(32).toString("base64url");
  await repo.deleteExpiredSessions(now);
  await repo.insertSession(tokenHash(token), userId, now, now + hours * 3600e3);
  return token;
}

async function sessionUser(repo, token, now = Date.now()) {
  if (!token) return null;
  return publicUser(await repo.sessionUserRow(tokenHash(token), now));
}

const deleteSession = (repo, token) => repo.deleteSession(tokenHash(token));
const deleteUserSessions = (repo, userId) => repo.deleteUserSessions(userId);

module.exports = {
  ROLES, MIN_PASSWORD, UserError, hashPassword, verifyPassword, passwordProblem,
  createUser, getUser, findByEmail, listUsers, updateUser, checkLogin,
  createSession, sessionUser, deleteSession, deleteUserSessions,
};
