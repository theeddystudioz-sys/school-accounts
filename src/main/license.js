// Offline licensing: Ed25519-signed activation codes bound to a device code.
// The public key ships in the app; the private key stays with the seller
// (tools/license-private.pem, never committed).
const crypto = require('crypto');
const os = require('os');
const { execSync } = require('child_process');

const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAs4rd1Ptix2p113WIzDxDu67nHnXGWIRcGcVMIrot7UI=
-----END PUBLIC KEY-----`;

const PREFIX = 'SA1';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32 (no I, L, O, U)

function base32Encode(buf, length) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.slice(0, length);
}

function formatDeviceCode(raw) {
  return raw.match(/.{1,4}/g).join('-');
}

function deviceCodeFromParts(parts) {
  const digest = crypto.createHash('sha256').update(parts.join('|')).digest();
  return formatDeviceCode(base32Encode(digest, 12));
}

function machineId() {
  try {
    const out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', { timeout: 5000 }).toString();
    const m = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/);
    if (m) return m[1];
  } catch { /* fall through */ }
  return `${os.hostname()}-${os.platform()}`;
}

function getDeviceCode() {
  const cpu = (os.cpus()[0] || {}).model || process.env.PROCESSOR_IDENTIFIER || 'cpu';
  return deviceCodeFromParts([machineId(), cpu]);
}

function signActivation({ device, school = '', date = new Date().toISOString().slice(0, 10) }, privateKeyPem) {
  const payload = Buffer.from(JSON.stringify({ v: 1, d: String(device).toUpperCase(), s: school, i: date })).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(payload), crypto.createPrivateKey(privateKeyPem)).toString('base64url');
  return `${PREFIX}.${payload}.${sig}`;
}

function verifyActivation(code, deviceCode, publicKeyPem = PUBLIC_KEY_PEM) {
  try {
    const [prefix, payload, sig] = String(code || '').trim().split('.');
    if (prefix !== PREFIX || !payload || !sig) return { ok: false, error: 'Invalid activation code format' };
    const genuine = crypto.verify(null, Buffer.from(payload), crypto.createPublicKey(publicKeyPem), Buffer.from(sig, 'base64url'));
    if (!genuine) return { ok: false, error: 'Activation code is not genuine' };
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (String(data.d).toUpperCase() !== String(deviceCode).toUpperCase()) {
      return { ok: false, error: 'This code was issued for a different device' };
    }
    return { ok: true, school: data.s || '', issued: data.i || '' };
  } catch {
    return { ok: false, error: 'Invalid activation code' };
  }
}

module.exports = { getDeviceCode, deviceCodeFromParts, signActivation, verifyActivation, PUBLIC_KEY_PEM };
