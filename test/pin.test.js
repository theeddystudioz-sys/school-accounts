// PIN hashing tests.
const assert = require('node:assert');
const crypto = require('crypto');
const { test } = require('./harness');
const { hashPin, checkPin, PIN_ITERATIONS } = require('../src/main/pin');

test('hashPin produces a salted pbkdf2 hash at the current iteration count', () => {
  const h = hashPin('1234', 'aa'.repeat(16), 1000);
  assert.match(h, /^pbkdf2\$1000\$aaaa/);
  const h2 = hashPin('1234', 'bb'.repeat(16), 1000);
  assert.notEqual(h, h2); // different salt -> different hash
  assert.ok(hashPin('1234').startsWith(`pbkdf2$${PIN_ITERATIONS}$`));
});

test('checkPin accepts the right pin and rejects the wrong one', () => {
  const h = hashPin('4321', 'cc'.repeat(16), 2000);
  assert.deepEqual(checkPin('4321', h), { ok: true, needsRehash: true });
  assert.equal(checkPin('0000', h).ok, false);
});

test('checkPin flags outdated iteration counts for rehashing', () => {
  const old = hashPin('9999', undefined, 1000);
  assert.equal(checkPin('9999', old).needsRehash, true);
  const current = hashPin('9999');
  assert.equal(checkPin('9999', current).needsRehash, false);
});

test('checkPin upgrades legacy unsalted sha256 hashes', () => {
  const legacy = crypto.createHash('sha256').update('1111').digest('hex');
  assert.deepEqual(checkPin('1111', legacy), { ok: true, needsRehash: true });
  assert.equal(checkPin('2222', legacy).ok, false);
});

test('no pin set means access is open', () => {
  assert.deepEqual(checkPin('anything', ''), { ok: true, needsRehash: false });
});
