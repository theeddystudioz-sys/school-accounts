// Database layer tests. Run with: npm test   (electron test/run.js)
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, after } = require('./harness');

const dbm = require('../src/db/database');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'school-accounts-test-'));
dbm.initDatabase({ getPath: () => dataDir });
const db = dbm.getDb();

after(() => {
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function addStudent(admissionNo, name = 'Test Student') {
  return db.prepare('INSERT INTO students (admission_no, name) VALUES (?, ?)').run(admissionNo, name).lastInsertRowid;
}

test('schema creates all tables', () => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['students', 'fee_templates', 'student_charges', 'adjustments', 'payments', 'expenses', 'audit_log', 'settings', 'capitation', 'cash_counts']) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
});

test('seeds default settings', () => {
  assert.equal(dbm.getSetting('school_name'), 'My School');
  assert.equal(dbm.getSetting('next_receipt_no'), '1');
  assert.equal(dbm.getSetting('current_term'), '1');
});

test('setSetting upserts', () => {
  dbm.setSetting('school_name', 'Moi High');
  assert.equal(dbm.getSetting('school_name'), 'Moi High');
  dbm.setSetting('school_name', 'My School');
  assert.equal(dbm.getSetting('school_name'), 'My School');
});

test('computeBalance: charges - adjustments - paid, voided payments excluded', () => {
  const id = addStudent('A001');
  db.prepare("INSERT INTO student_charges (student_id, academic_year, term, description, amount) VALUES (?, '2026', 1, 'Term 1 fees', 50000)").run(id);
  db.prepare("INSERT INTO adjustments (student_id, academic_year, term, type, amount, reason) VALUES (?, '2026', 1, 'bursary', 5000, 'County bursary')").run(id);
  const p = dbm.createPayment({ student_id: id, academic_year: '2026', term: 1, amount: 20000, payment_mode: 'Cash' });
  assert.equal(p.balance_after, 25000);

  let b = dbm.computeBalance({ studentId: id, academicYear: '2026', term: 1 });
  assert.deepEqual(
    { charges: b.charges, adjustments: b.adjustments, paid: b.paid, balance: b.balance },
    { charges: 50000, adjustments: 5000, paid: 20000, balance: 25000 }
  );

  db.prepare('UPDATE payments SET is_void=1 WHERE id=?').run(p.id);
  b = dbm.computeBalance({ studentId: id, academicYear: '2026', term: 1 });
  assert.equal(b.paid, 0);
  assert.equal(b.balance, 45000);
});

test('createPayment increments the receipt counter and logs audit', () => {
  const id = addStudent('A002');
  const start = Number(dbm.getSetting('next_receipt_no', '1'));
  const auditBefore = db.prepare('SELECT COUNT(*) as c FROM audit_log').get().c;

  const p = dbm.createPayment({ student_id: id, amount: 1000, payment_mode: 'M-Pesa', mpesa_code: 'QAB123' });

  assert.equal(p.receipt_no, start);
  assert.equal(dbm.getSetting('next_receipt_no'), String(start + 1));
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM audit_log').get().c, auditBefore + 1);
});

test('receipt numbers are unique', () => {
  const id = addStudent('A003');
  const p = dbm.createPayment({ student_id: id, amount: 500, payment_mode: 'Bank' });
  assert.throws(
    () => db.prepare("INSERT INTO payments (receipt_no, student_id, academic_year, term, amount, payment_mode, paid_at) VALUES (?, ?, '2026', 1, 1, 'Cash', datetime('now'))").run(p.receipt_no, id),
    /UNIQUE/
  );
});

test('foreign keys are enforced', () => {
  assert.throws(
    () => db.prepare("INSERT INTO student_charges (student_id, academic_year, term, description, amount) VALUES (99999, '2026', 1, 'x', 1)").run(),
    /FOREIGN KEY/
  );
});

test('schema version is recorded for future migrations', () => {
  assert.ok(Number(db.pragma('user_version', { simple: true })) >= 1);
});

test('capitation and cash_counts accept rows', () => {
  db.prepare("INSERT INTO capitation (academic_year, term, amount, received_at) VALUES ('2026', 1, 100000, datetime('now'))").run();
  db.prepare("INSERT INTO cash_counts (count_date, expected_cash, counted_cash, variance) VALUES ('2026-12-08', 1000, 950, -50)").run();
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM capitation').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM cash_counts').get().c, 1);
});
