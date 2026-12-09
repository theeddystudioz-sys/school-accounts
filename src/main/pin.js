// PIN hashing. Kept free of Electron so it can be unit-tested directly.
const crypto = require('crypto');

const PIN_ITERATIONS = 600000; // OWASP-recommended range for PBKDF2-HMAC-SHA256
const SALT_BYTES = 16;
const KEY_LEN = 32;

// Salted PBKDF2 hash. Format: pbkdf2$<iterations>$<salt hex>$<hash hex>
function hashPin(pin, salt = crypto.randomBytes(SALT_BYTES).toString('hex'), iterations = PIN_ITERATIONS) {
  const hash = crypto.pbkdf2Sync(String(pin), salt, iterations, KEY_LEN, 'sha256').toString('hex');
  return `pbkdf2$${iterations}$${salt}$${hash}`;
}

// Checks a PIN against the stored value.
// Returns { ok, needsRehash }. Also accepts the legacy unsalted sha256 format.
function checkPin(pin, stored) {
  if (!stored) return { ok: true, needsRehash: false }; // no PIN set
  if (String(stored).startsWith('pbkdf2$')) {
    const [, iterations, salt, hash] = String(stored).split('$');
    const candidate = crypto.pbkdf2Sync(String(pin), salt, Number(iterations), KEY_LEN, 'sha256');
    const expected = Buffer.from(hash, 'hex');
    const ok = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    return { ok, needsRehash: ok && Number(iterations) < PIN_ITERATIONS };
  }
  // Legacy unsalted sha256 - constant-time compare too.
  const legacy = crypto.createHash('sha256').update(String(pin)).digest('hex');
  const a = Buffer.from(legacy, 'hex');
  let b;
  try { b = Buffer.from(String(stored), 'hex'); } catch { b = Buffer.alloc(0); }
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  return { ok, needsRehash: ok };
}

module.exports = { hashPin, checkPin, PIN_ITERATIONS };
