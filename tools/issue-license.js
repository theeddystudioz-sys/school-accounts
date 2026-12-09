#!/usr/bin/env node
// Issue an activation code (run by the seller, never shipped).
// Usage: node tools/issue-license.js --device XXXX-XXXX-XXXX --school "Moi High School"
const fs = require('fs');
const path = require('path');
const { signActivation } = require('../src/main/license');

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const device = arg('device');
const school = arg('school') || '';
if (!device) {
  console.log('Usage: node tools/issue-license.js --device XXXX-XXXX-XXXX --school "School Name"');
  process.exit(1);
}

const keyPath = path.join(__dirname, 'license-private.pem');
if (!fs.existsSync(keyPath)) {
  console.error(`Private key not found at ${keyPath}`);
  process.exit(1);
}

const code = signActivation({ device, school }, fs.readFileSync(keyPath, 'utf8'));
console.log(code);
