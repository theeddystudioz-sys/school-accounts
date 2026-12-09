// Offline license tests.
const assert = require('node:assert');
const crypto = require('crypto');
const { test } = require('./harness');
const { deviceCodeFromParts, signActivation, verifyActivation, PUBLIC_KEY_PEM } = require('../src/main/license');

// Test-only keypair (the real private key never ships).
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const testPub = publicKey.export({ type: 'spki', format: 'pem' });
const testPriv = privateKey.export({ type: 'pkcs8', format: 'pem' });

test('embedded public key is a valid Ed25519 key', () => {
  const key = crypto.createPublicKey(PUBLIC_KEY_PEM);
  assert.equal(key.asymmetricKeyType, 'ed25519');
});

test('device code is stable, well formed and differs per machine', () => {
  const a = deviceCodeFromParts(['machine-1', 'cpu-x']);
  const b = deviceCodeFromParts(['machine-1', 'cpu-x']);
  const c = deviceCodeFromParts(['machine-2', 'cpu-x']);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
});

test('signed activation verifies for the right device', () => {
  const device = deviceCodeFromParts(['m', 'c']);
  const code = signActivation({ device, school: 'Moi High' }, testPriv);
  const res = verifyActivation(code, device, testPub);
  assert.equal(res.ok, true);
  assert.equal(res.school, 'Moi High');
});

test('activation is rejected on another device', () => {
  const deviceA = deviceCodeFromParts(['m1', 'c']);
  const deviceB = deviceCodeFromParts(['m2', 'c']);
  const code = signActivation({ device: deviceA, school: 'X' }, testPriv);
  const res = verifyActivation(code, deviceB, testPub);
  assert.equal(res.ok, false);
  assert.match(res.error, /different device/);
});

test('tampered activation payload is rejected', () => {
  const device = deviceCodeFromParts(['m', 'c']);
  const parts = signActivation({ device, school: 'X' }, testPriv).split('.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  payload.s = 'Changed';
  parts[1] = Buffer.from(JSON.stringify(payload)).toString('base64url');
  assert.equal(verifyActivation(parts.join('.'), device, testPub).ok, false);
});

test('garbage activation codes are rejected', () => {
  const device = deviceCodeFromParts(['m', 'c']);
  assert.equal(verifyActivation('hello', device, testPub).ok, false);
  assert.equal(verifyActivation('SA1.abc.def', device, testPub).ok, false);
  assert.equal(verifyActivation('', device, testPub).ok, false);
});
