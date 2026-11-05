// Encrypts Jira API tokens before they go into the database (AES-256-GCM).
// The key is TOKEN_KEY in .env, so a copy of the database alone does not reveal any token.
// Create it once with: npm run make-key
const crypto = require("crypto");

class SecretError extends Error {}

function parseKey(text) {
  if (!text) return null;
  const key = Buffer.from(text, "base64");
  if (key.length !== 32) throw new SecretError("TOKEN_KEY in .env is not valid. Run: npm run make-key");
  return key;
}

const newKey = () => crypto.randomBytes(32).toString("base64");

// Result: "v1:<iv>:<tag>:<data>", all base64
function encrypt(text, key) {
  if (!key) throw new SecretError("No TOKEN_KEY in .env yet. Run: npm run make-key, then restart the app.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

function decrypt(stored, key) {
  if (!key) throw new SecretError("No TOKEN_KEY in .env. Run: npm run make-key, then restart the app.");
  const [v, iv, tag, data] = String(stored).split(":");
  if (v !== "v1" || !data) throw new SecretError("Stored token is damaged");
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
  } catch {
    throw new SecretError("Cannot read the stored token: TOKEN_KEY in .env was changed. Delete and add the token again.");
  }
}

module.exports = { parseKey, newKey, encrypt, decrypt, SecretError };
