// Minimal test harness so the suite can run inside Electron's Node runtime
// (the native better-sqlite3 binary is built for Electron's ABI).
const tests = [];
const afterFns = [];

function test(name, fn) { tests.push({ name, fn }); }
function after(fn) { afterFns.push(fn); }

module.exports = { tests, afterFns, test, after };
