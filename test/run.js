// Test runner executed with Electron: npm test -> electron test/run.js
// Uses Electron's Node runtime so the native better-sqlite3 module loads.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { tests, afterFns } = require('./harness');

for (const file of fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js'))) {
  require(path.join(__dirname, file));
}

(async () => {
  let passed = 0;
  const failures = [];
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`ok - ${t.name}`);
    } catch (err) {
      failures.push({ name: t.name, err });
      console.error(`not ok - ${t.name}`);
      console.error(String((err && err.stack) || err).split('\n').map(l => '    ' + l).join('\n'));
    }
  }
  for (const fn of afterFns) {
    try { await fn(); } catch (err) { console.error('cleanup failed:', err); }
  }
  console.log(`\n${passed} passed, ${failures.length} failed, ${tests.length} total`);
  app.exit(failures.length ? 1 : 0);
})();
