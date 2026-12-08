const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

let db;

function getDb() {
  if (!db) throw new Error('Database not initialized');
  return db;
}

function initDatabase(app) {
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const dbPath = path.join(userDataDir, 'school-accounts.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate();
  seedDefaults();
  return db;
}

// Bump this when adding a new `if (version < N)` block in migrate().
const SCHEMA_VERSION = 1;

function migrate() {
  const version = db.pragma('user_version', { simple: true });
  if (version >= SCHEMA_VERSION) return;
  const run = db.transaction(() => {
    if (version < 1) {
      db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admission_no TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      class_name TEXT NOT NULL DEFAULT '',
      stream TEXT NOT NULL DEFAULT '',
      boarding_type TEXT NOT NULL DEFAULT 'Day', -- Day | Boarding
      pathway TEXT NOT NULL DEFAULT '', -- STEM | Social Sciences | Arts & Sports Science | ''
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_students_name ON students(name);
    CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_name);
    CREATE INDEX IF NOT EXISTS idx_students_admission ON students(admission_no);

    CREATE TABLE IF NOT EXISTS fee_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      class_name TEXT NOT NULL DEFAULT '',
      boarding_type TEXT NOT NULL DEFAULT '', -- Day | Boarding | '' (any)
      pathway TEXT NOT NULL DEFAULT '',
      annual_amount REAL NOT NULL DEFAULT 0,
      term1_amount REAL NOT NULL DEFAULT 0,
      term2_amount REAL NOT NULL DEFAULT 0,
      term3_amount REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS student_charges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      academic_year TEXT NOT NULL,
      term INTEGER NOT NULL, -- 1,2,3
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual', -- template | manual
      template_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk',
      FOREIGN KEY(student_id) REFERENCES students(id),
      FOREIGN KEY(template_id) REFERENCES fee_templates(id)
    );
    CREATE INDEX IF NOT EXISTS idx_charges_student ON student_charges(student_id, academic_year, term);

    CREATE TABLE IF NOT EXISTS adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      academic_year TEXT NOT NULL,
      term INTEGER NOT NULL,
      type TEXT NOT NULL, -- waiver | discount | bursary
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk',
      FOREIGN KEY(student_id) REFERENCES students(id)
    );
    CREATE INDEX IF NOT EXISTS idx_adjustments_student ON adjustments(student_id, academic_year, term);

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_no INTEGER NOT NULL UNIQUE,
      student_id INTEGER NOT NULL,
      academic_year TEXT NOT NULL,
      term INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_mode TEXT NOT NULL, -- Cash | M-Pesa | Bank
      mpesa_code TEXT NOT NULL DEFAULT '',
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL, -- ISO date/time
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk',
      is_void INTEGER NOT NULL DEFAULT 0,
      void_reason TEXT NOT NULL DEFAULT '',
      voided_at TEXT,
      voided_by TEXT NOT NULL DEFAULT '',
      FOREIGN KEY(student_id) REFERENCES students(id)
    );
    CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(paid_at);
    CREATE INDEX IF NOT EXISTS idx_payments_receipt ON payments(receipt_no);

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'Cash', -- Cash | M-Pesa | Bank
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk',
      is_void INTEGER NOT NULL DEFAULT 0,
      void_reason TEXT NOT NULL DEFAULT '',
      voided_at TEXT,
      voided_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      details_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk'
    );
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);

    CREATE TABLE IF NOT EXISTS capitation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      academic_year TEXT NOT NULL,
      term INTEGER NOT NULL, -- 1,2,3
      amount REAL NOT NULL,
      received_at TEXT NOT NULL, -- ISO date/time
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk'
    );
    CREATE INDEX IF NOT EXISTS idx_capitation_year ON capitation(academic_year, received_at);

    CREATE TABLE IF NOT EXISTS cash_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      count_date TEXT NOT NULL, -- YYYY-MM-DD
      expected_cash REAL NOT NULL DEFAULT 0,
      counted_cash REAL NOT NULL DEFAULT 0,
      variance REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT NOT NULL DEFAULT 'clerk'
    );
    CREATE INDEX IF NOT EXISTS idx_cash_counts_date ON cash_counts(count_date);
      `);
    }
    // Future migrations go here, e.g.:
    // if (version < 2) { db.exec(`ALTER TABLE students ADD COLUMN ...`); }
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  });
  run();
}

// Sum billed charges, adjustments and valid payments for a student.
// Optionally scoped to one term. Balance = charges - adjustments - paid.
function computeBalance({ studentId, academicYear, term = null }) {
  const year = academicYear || getSetting('academic_year');
  const termClause = term ? 'AND term = @term' : '';
  const params = { studentId, year, term: term ? Number(term) : undefined };
  const charges = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM student_charges WHERE student_id=@studentId AND academic_year=@year ${termClause}`).get(params).total;
  const adjustments = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM adjustments WHERE student_id=@studentId AND academic_year=@year ${termClause}`).get(params).total;
  const paid = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id=@studentId AND academic_year=@year ${termClause} AND is_void=0`).get(params).total;
  return { charges, adjustments, paid, balance: charges - adjustments - paid };
}

// Insert a fee payment: allocates the next receipt number, keeps the counter
// moving and returns the balance after the payment. All in one transaction.
function createPayment(payload) {
  const tx = db.transaction(() => {
    const year = payload.academic_year || getSetting('academic_year');
    const term = Number(payload.term || getSetting('current_term') || 1);
    const nextNo = Number(getSetting('next_receipt_no', '1'));
    const info = db.prepare(`
      INSERT INTO payments (receipt_no, student_id, academic_year, term, amount, payment_mode, mpesa_code, reference, note, paid_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nextNo,
      payload.student_id,
      year,
      term,
      Number(payload.amount),
      payload.payment_mode,
      String(payload.mpesa_code || '').trim(),
      String(payload.reference || '').trim(),
      String(payload.note || '').trim(),
      payload.paid_at || new Date().toISOString(),
      payload.created_by || getSetting('clerk_name', 'Accounts Clerk')
    );
    setSetting('next_receipt_no', String(nextNo + 1));
    const { balance } = computeBalance({ studentId: payload.student_id, academicYear: year, term });
    logAudit({
      action: 'payment.create',
      entityType: 'payment',
      entityId: info.lastInsertRowid,
      details: { receipt_no: nextNo, student_id: payload.student_id, amount: Number(payload.amount), payment_mode: payload.payment_mode, term, academic_year: year },
    });
    return { id: info.lastInsertRowid, receipt_no: nextNo, balance_after: balance };
  });
  return tx();
}

function getSetting(key, defaultValue = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : defaultValue;
}

function setSetting(key, value) {
  db.prepare(`INSERT INTO settings(key, value) VALUES(?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
}

function seedDefaults() {
  const defaults = {
    school_name: 'My School',
    school_address: '',
    school_phone: '',
    school_logo_path: '',
    academic_year: String(new Date().getFullYear()),
    current_term: '1',
    clerk_name: 'Accounts Clerk',
    theme: 'light', // light | dark
    pin_hash: '', // empty means no PIN set yet
    next_receipt_no: '1',
    capitation_rate_per_student: '0', // government capitation expected per student per year
    expense_categories: JSON.stringify([
      'Food', 'Transport', 'Repairs & Maintenance', 'Stationery', 'Utilities',
      'Salaries', 'Exam Materials', 'Cleaning', 'Other'
    ]),
    last_backup_at: ''
  };
  const insert = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)');
  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(defaults)) insert.run(k, v);
  });
  tx();
}

function logAudit({ action, entityType, entityId = null, details = {}, reason = '', createdBy = 'clerk' }) {
  db.prepare(`
    INSERT INTO audit_log(action, entity_type, entity_id, details_json, reason, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(action, entityType, entityId, JSON.stringify(details), reason, createdBy);
}

module.exports = {
  initDatabase,
  getDb,
  getSetting,
  setSetting,
  logAudit,
  computeBalance,
  createPayment,
};
