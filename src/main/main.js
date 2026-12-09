const { app, BrowserWindow, ipcMain, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { initDatabase, getDb, getSetting, setSetting, logAudit, computeBalance, createPayment } = require('../db/database');
const { hashPin, checkPin } = require('./pin');
const { getDeviceCode, verifyActivation } = require('./license');

let mainWindow;

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MS = 5 * 60 * 1000; // 5 minutes, persisted in settings across restarts

// Settings the renderer may change. PIN, receipt counter, backup state etc. are main-process only.
const WRITABLE_SETTINGS = new Set([
  'school_name', 'school_address', 'school_phone', 'academic_year', 'current_term',
  'clerk_name', 'theme', 'expense_categories', 'capitation_rate_per_student',
]);
const HIDDEN_SETTINGS = new Set(['pin_hash', 'pin_failed_attempts', 'pin_locked_until', 'license_code']);

// Defense in depth: no navigation away from the app, no popups except the
// print windows the renderer opens (about:blank), no device permissions.
function hardenWebContents(contents) {
  contents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (url === '' || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    return { action: 'deny' };
  });
}

function createWindow() {
  const isDark = getSetting('theme', 'light') === 'dark';
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    title: 'School Accounts',
    icon: path.join(__dirname, '../../assets/icon.png'),
    autoHideMenuBar: true,
    backgroundColor: isDark ? '#0e141b' : '#f6f7fb',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
    show: false,
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('close', (e) => {
    // Auto-backup on close (best effort)
    try {
      autoBackup();
    } catch (err) {
      console.error('Auto backup failed:', err);
    }
  });
}

function autoBackup() {
  const db = getDb();
  const userDataDir = app.getPath('userData');
  const backupDir = path.join(userDataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `auto-backup-${ts}.db`);
  // Flush the WAL first so the copied file is complete and consistent.
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(db.name, backupPath);
  setSetting('last_backup_at', new Date().toISOString());
  // keep last 20 auto backups
  const files = fs.readdirSync(backupDir)
    .filter(f => f.startsWith('auto-backup-') && f.endsWith('.db'))
    .sort()
    .reverse();
  for (const f of files.slice(20)) {
    try { fs.unlinkSync(path.join(backupDir, f)); } catch { /* ignore */ }
  }
}

// Expected cash in the drawer for a day: cash payments received minus cash expenses paid.
function expectedCash(date) {
  const db = getDb();
  const day = date || new Date().toISOString().slice(0, 10);
  const cashIn = db.prepare(`SELECT COALESCE(SUM(amount),0) as t FROM payments WHERE date(paid_at)=date(?) AND is_void=0 AND payment_mode='Cash'`).get(day).t;
  const cashOut = db.prepare(`SELECT COALESCE(SUM(amount),0) as t FROM expenses WHERE date(expense_date)=date(?) AND is_void=0 AND payment_mode='Cash'`).get(day).t;
  return { date: day, expected: cashIn - cashOut, cashIn, cashOut };
}

// Only the main window's renderer may call IPC; popups (print windows) cannot.
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error(`Blocked IPC call on ${channel}: untrusted sender`);
    }
    return fn(event, ...args);
  });
}

function registerIpc() {
  handle('app:getInfo', () => {
    return {
      version: app.getVersion(),
      userDataDir: app.getPath('userData'),
      platform: process.platform,
    };
  });

  // Settings
  handle('settings:getAll', () => {
    const db = getDb();
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    for (const r of rows) if (!HIDDEN_SETTINGS.has(r.key)) out[r.key] = r.value;
    return out;
  });

  handle('settings:set', (_e, { key, value }) => {
    if (!WRITABLE_SETTINGS.has(key)) throw new Error(`Setting is not writable from the app: ${key}`);
    setSetting(key, value);
    logAudit({ action: 'settings.set', entityType: 'setting', details: { key } });
    return true;
  });

  handle('settings:setMany', (_e, entries) => {
    const db = getDb();
    for (const key of Object.keys(entries)) {
      if (!WRITABLE_SETTINGS.has(key)) throw new Error(`Setting is not writable from the app: ${key}`);
    }
    const tx = db.transaction(() => {
      for (const [key, value] of Object.entries(entries)) setSetting(key, value);
    });
    tx();
    logAudit({ action: 'settings.setMany', entityType: 'setting', details: { keys: Object.keys(entries) } });
    return true;
  });

  // Auth (local PIN with persistent lockout)
  handle('auth:hasPin', () => {
    return !!getSetting('pin_hash', '');
  });

  handle('auth:setPin', (_e, { pin }) => {
    if (!pin || String(pin).length < 4) throw new Error('PIN must be at least 4 digits');
    setSetting('pin_hash', hashPin(pin));
    setSetting('pin_failed_attempts', '0');
    setSetting('pin_locked_until', '0');
    logAudit({ action: 'auth.setPin', entityType: 'auth', details: {} });
    return true;
  });

  handle('auth:verifyPin', (_e, { pin }) => {
    const lockedUntil = Number(getSetting('pin_locked_until', '0') || 0);
    if (Date.now() < lockedUntil) {
      const secs = Math.ceil((lockedUntil - Date.now()) / 1000);
      throw new Error(`Too many wrong attempts. Try again in ${secs}s.`);
    }
    const stored = getSetting('pin_hash', '');
    const { ok, needsRehash } = checkPin(pin, stored);
    if (!ok) {
      const fails = Number(getSetting('pin_failed_attempts', '0') || 0) + 1;
      if (fails >= PIN_MAX_ATTEMPTS) {
        setSetting('pin_failed_attempts', '0');
        setSetting('pin_locked_until', String(Date.now() + PIN_LOCK_MS));
        throw new Error(`Too many wrong attempts. Locked for ${PIN_LOCK_MS / 60000} minutes.`);
      }
      setSetting('pin_failed_attempts', String(fails));
      throw new Error(`Wrong PIN. ${PIN_MAX_ATTEMPTS - fails} attempt(s) left.`);
    }
    setSetting('pin_failed_attempts', '0');
    setSetting('pin_locked_until', '0');
    if (needsRehash) setSetting('pin_hash', hashPin(pin));
    return true;
  });

  handle('auth:changePin', (_e, { oldPin, newPin }) => {
    const stored = getSetting('pin_hash', '');
    if (stored && !checkPin(oldPin, stored).ok) throw new Error('Old PIN is incorrect');
    if (!newPin || String(newPin).length < 4) throw new Error('New PIN must be at least 4 digits');
    setSetting('pin_hash', hashPin(newPin));
    setSetting('pin_failed_attempts', '0');
    setSetting('pin_locked_until', '0');
    logAudit({ action: 'auth.changePin', entityType: 'auth', details: {} });
    return true;
  });

  // Licensing (offline activation bound to this device)
  handle('license:status', () => {
    const deviceCode = getDeviceCode();
    const stored = getSetting('license_code', '');
    if (!stored) return { activated: false, deviceCode };
    const res = verifyActivation(stored, deviceCode);
    return { activated: res.ok, deviceCode, school: res.school || '', error: res.error };
  });

  handle('license:activate', (_e, { code } = {}) => {
    const deviceCode = getDeviceCode();
    const res = verifyActivation(code, deviceCode);
    if (!res.ok) throw new Error(res.error);
    setSetting('license_code', String(code).trim());
    logAudit({ action: 'license.activate', entityType: 'license', details: { school: res.school } });
    return { ok: true, school: res.school };
  });

  // Students
  handle('students:list', (_e, { query = '', includeInactive = false } = {}) => {
    const db = getDb();
    const q = `%${query.trim()}%`;
    const activeClause = includeInactive ? '' : 'AND is_active = 1';
    return db.prepare(`
      SELECT * FROM students
      WHERE (name LIKE ? OR admission_no LIKE ? OR class_name LIKE ?)
      ${activeClause}
      ORDER BY name COLLATE NOCASE
      LIMIT 500
    `).all(q, q, q);
  });

  handle('students:get', (_e, { id }) => {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE id = ?').get(id);
  });

  handle('students:create', (_e, student) => {
    const db = getDb();
    const stmt = db.prepare(`
      INSERT INTO students (admission_no, name, class_name, stream, boarding_type, pathway, notes)
      VALUES (@admission_no, @name, @class_name, @stream, @boarding_type, @pathway, @notes)
    `);
    const info = stmt.run({
      admission_no: student.admission_no?.trim(),
      name: student.name?.trim(),
      class_name: student.class_name?.trim() || '',
      stream: student.stream?.trim() || '',
      boarding_type: student.boarding_type || 'Day',
      pathway: student.pathway || '',
      notes: student.notes || '',
    });
    logAudit({ action: 'student.create', entityType: 'student', entityId: info.lastInsertRowid, details: { admission_no: student.admission_no, name: student.name } });
    return { id: info.lastInsertRowid };
  });

  handle('students:update', (_e, student) => {
    const db = getDb();
    db.prepare(`
      UPDATE students SET admission_no=@admission_no, name=@name, class_name=@class_name, stream=@stream,
        boarding_type=@boarding_type, pathway=@pathway, notes=@notes, is_active=@is_active, updated_at=datetime('now')
      WHERE id=@id
    `).run({
      id: student.id,
      admission_no: student.admission_no?.trim(),
      name: student.name?.trim(),
      class_name: student.class_name?.trim() || '',
      stream: student.stream?.trim() || '',
      boarding_type: student.boarding_type || 'Day',
      pathway: student.pathway || '',
      notes: student.notes || '',
      is_active: student.is_active ? 1 : 0,
    });
    logAudit({ action: 'student.update', entityType: 'student', entityId: student.id, details: { name: student.name } });
    return true;
  });

  // Balance summary for a student
  handle('students:balance', (_e, { studentId, academicYear, term }) => {
    return computeBalance({ studentId, academicYear, term });
  });

  // Fee templates
  handle('feeTemplates:list', () => {
    const db = getDb();
    return db.prepare('SELECT * FROM fee_templates ORDER BY academic_year DESC, name COLLATE NOCASE').all();
  });

  handle('feeTemplates:save', (_e, t) => {
    const db = getDb();
    if (t.id) {
      db.prepare(`
        UPDATE fee_templates SET name=@name, academic_year=@academic_year, class_name=@class_name, boarding_type=@boarding_type,
          pathway=@pathway, annual_amount=@annual_amount, term1_amount=@term1_amount, term2_amount=@term2_amount, term3_amount=@term3_amount,
          is_active=@is_active WHERE id=@id
      `).run({ ...t, is_active: t.is_active ? 1 : 0 });
      logAudit({ action: 'feeTemplate.update', entityType: 'fee_template', entityId: t.id, details: { name: t.name } });
      return { id: t.id };
    } else {
      const info = db.prepare(`
        INSERT INTO fee_templates (name, academic_year, class_name, boarding_type, pathway, annual_amount, term1_amount, term2_amount, term3_amount)
        VALUES (@name, @academic_year, @class_name, @boarding_type, @pathway, @annual_amount, @term1_amount, @term2_amount, @term3_amount)
      `).run(t);
      logAudit({ action: 'feeTemplate.create', entityType: 'fee_template', entityId: info.lastInsertRowid, details: { name: t.name } });
      return { id: info.lastInsertRowid };
    }
  });

  handle('feeTemplates:applyToStudent', (_e, { templateId, studentId, academicYear }) => {
    const db = getDb();
    const t = db.prepare('SELECT * FROM fee_templates WHERE id=?').get(templateId);
    if (!t) throw new Error('Fee template not found');
    const year = academicYear || t.academic_year || getSetting('academic_year');
    const tx = db.transaction(() => {
      // remove previous template charges for this student/year (only template-sourced) to avoid duplicates
      db.prepare("DELETE FROM student_charges WHERE student_id=? AND academic_year=? AND source='template'").run(studentId, year);
      const ins = db.prepare(`
        INSERT INTO student_charges (student_id, academic_year, term, description, amount, source, template_id)
        VALUES (?, ?, ?, ?, ?, 'template', ?)
      `);
      const terms = [
        [1, t.term1_amount],
        [2, t.term2_amount],
        [3, t.term3_amount],
      ];
      for (const [term, amount] of terms) {
        if (Number(amount) > 0) {
          ins.run(studentId, year, term, `${t.name} - Term ${term}`, Number(amount), t.id);
        }
      }
    });
    tx();
    logAudit({ action: 'feeTemplate.apply', entityType: 'student', entityId: studentId, details: { templateId, academicYear: year } });
    return true;
  });

  // Payments
  handle('payments:list', (_e, { studentId, date, limit = 200 } = {}) => {
    const db = getDb();
    if (studentId) {
      return db.prepare(`
        SELECT p.*, s.name as student_name, s.admission_no, s.class_name
        FROM payments p JOIN students s ON s.id = p.student_id
        WHERE p.student_id = ?
        ORDER BY datetime(p.paid_at) DESC, p.id DESC LIMIT ?
      `).all(studentId, limit);
    }
    if (date) {
      return db.prepare(`
        SELECT p.*, s.name as student_name, s.admission_no, s.class_name
        FROM payments p JOIN students s ON s.id = p.student_id
        WHERE date(p.paid_at) = date(?)
        ORDER BY datetime(p.paid_at) DESC, p.id DESC LIMIT ?
      `).all(date, limit);
    }
    return db.prepare(`
      SELECT p.*, s.name as student_name, s.admission_no, s.class_name
      FROM payments p JOIN students s ON s.id = p.student_id
      ORDER BY datetime(p.paid_at) DESC, p.id DESC LIMIT ?
    `).all(limit);
  });

  handle('payments:create', (_e, payload) => {
    const amount = Number(payload.amount);
    if (!payload.student_id) throw new Error('Student is required');
    if (!(amount > 0)) throw new Error('Amount must be greater than 0');
    if (!['Cash', 'M-Pesa', 'Bank'].includes(payload.payment_mode)) throw new Error('Invalid payment mode');
    if (payload.payment_mode === 'M-Pesa' && !String(payload.mpesa_code || '').trim()) {
      throw new Error('M-Pesa code is required for M-Pesa payments');
    }
    return createPayment({ ...payload, amount });
  });

  handle('payments:void', (_e, { paymentId, reason }) => {
    const db = getDb();
    if (!reason || !String(reason).trim()) throw new Error('Void reason is required');
    const tx = db.transaction(() => {
      const p = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
      if (!p) throw new Error('Payment not found');
      if (p.is_void) throw new Error('Payment is already voided');
      db.prepare(`
        UPDATE payments SET is_void=1, void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?
      `).run(String(reason).trim(), getSetting('clerk_name', 'Accounts Clerk'), paymentId);
      logAudit({ action: 'payment.void', entityType: 'payment', entityId: paymentId, reason: String(reason).trim(), details: { receipt_no: p.receipt_no, amount: p.amount } });
      return true;
    });
    return tx();
  });

  // Expenses
  handle('expenses:list', (_e, { date, limit = 200 } = {}) => {
    const db = getDb();
    if (date) {
      return db.prepare('SELECT * FROM expenses WHERE date(expense_date)=date(?) ORDER BY datetime(expense_date) DESC, id DESC LIMIT ?').all(date, limit);
    }
    return db.prepare('SELECT * FROM expenses ORDER BY datetime(expense_date) DESC, id DESC LIMIT ?').all(limit);
  });

  handle('expenses:create', (_e, payload) => {
    const db = getDb();
    const amount = Number(payload.amount);
    if (!(amount > 0)) throw new Error('Amount must be greater than 0');
    if (!String(payload.category || '').trim()) throw new Error('Category is required');
    const info = db.prepare(`
      INSERT INTO expenses (expense_date, category, amount, payment_mode, reference, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      payload.expense_date || new Date().toISOString(),
      String(payload.category).trim(),
      amount,
      payload.payment_mode || 'Cash',
      String(payload.reference || '').trim(),
      String(payload.note || '').trim(),
      payload.created_by || getSetting('clerk_name', 'Accounts Clerk')
    );
    logAudit({ action: 'expense.create', entityType: 'expense', entityId: info.lastInsertRowid, details: { amount, category: payload.category } });
    return { id: info.lastInsertRowid };
  });

  handle('expenses:void', (_e, { expenseId, reason }) => {
    const db = getDb();
    if (!reason || !String(reason).trim()) throw new Error('Void reason is required');
    const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(expenseId);
    if (!e) throw new Error('Expense not found');
    if (e.is_void) throw new Error('Expense is already voided');
    db.prepare(`UPDATE expenses SET is_void=1, void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?`)
      .run(String(reason).trim(), getSetting('clerk_name', 'Accounts Clerk'), expenseId);
    logAudit({ action: 'expense.void', entityType: 'expense', entityId: expenseId, reason: String(reason).trim(), details: { amount: e.amount, category: e.category } });
    return true;
  });

  // Dashboard / summaries
  handle('dashboard:today', (_e, { date }) => {
    const db = getDb();
    const day = date || new Date().toISOString().slice(0, 10);
    const payments = db.prepare(`
      SELECT payment_mode, COALESCE(SUM(amount),0) as total, COUNT(*) as count
      FROM payments WHERE date(paid_at)=date(?) AND is_void=0
      GROUP BY payment_mode
    `).all(day);
    const expenses = db.prepare(`
      SELECT payment_mode, COALESCE(SUM(amount),0) as total, COUNT(*) as count
      FROM expenses WHERE date(expense_date)=date(?) AND is_void=0
      GROUP BY payment_mode
    `).all(day);
    const recentPayments = db.prepare(`
      SELECT p.*, s.name as student_name, s.admission_no, s.class_name
      FROM payments p JOIN students s ON s.id=p.student_id
      WHERE date(p.paid_at)=date(?) ORDER BY p.id DESC LIMIT 10
    `).all(day);
    const voidedCount = db.prepare(`
      SELECT (SELECT COUNT(*) FROM payments WHERE date(paid_at)=date(?) AND is_void=1)
           + (SELECT COUNT(*) FROM expenses WHERE date(expense_date)=date(?) AND is_void=1) as c
    `).get(day, day).c;
    return { day, payments, expenses, recentPayments, voidedCount };
  });

  // Reports
  handle('reports:arrears', (_e, { academicYear, term } = {}) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    const termFilter = term ? 'AND term = @term' : '';
    const params = { year, term: term ? Number(term) : undefined };
    // Aggregate per student
    const rows = db.prepare(`
      SELECT s.id, s.admission_no, s.name, s.class_name, s.stream, s.boarding_type, s.pathway,
        COALESCE(c.charges,0) as charges,
        COALESCE(a.adjustments,0) as adjustments,
        COALESCE(p.paid,0) as paid,
        (COALESCE(c.charges,0) - COALESCE(a.adjustments,0) - COALESCE(p.paid,0)) as balance
      FROM students s
      LEFT JOIN (
        SELECT student_id, SUM(amount) as charges FROM student_charges
        WHERE academic_year=@year ${termFilter} GROUP BY student_id
      ) c ON c.student_id=s.id
      LEFT JOIN (
        SELECT student_id, SUM(amount) as adjustments FROM adjustments
        WHERE academic_year=@year ${termFilter} GROUP BY student_id
      ) a ON a.student_id=s.id
      LEFT JOIN (
        SELECT student_id, SUM(amount) as paid FROM payments
        WHERE academic_year=@year ${termFilter} AND is_void=0 GROUP BY student_id
      ) p ON p.student_id=s.id
      WHERE s.is_active=1
      ORDER BY balance DESC, s.class_name, s.name
    `).all(params);
    return rows;
  });

  handle('reports:collections', (_e, { date, academicYear } = {}) => {
    const db = getDb();
    if (date) {
      return db.prepare(`
        SELECT p.*, s.name as student_name, s.admission_no, s.class_name
        FROM payments p JOIN students s ON s.id=p.student_id
        WHERE date(p.paid_at)=date(?) ORDER BY p.id DESC
      `).all(date);
    }
    const year = academicYear || getSetting('academic_year');
    return db.prepare(`
      SELECT p.*, s.name as student_name, s.admission_no, s.class_name
      FROM payments p JOIN students s ON s.id=p.student_id
      WHERE p.academic_year=? ORDER BY datetime(p.paid_at) DESC, p.id DESC LIMIT 1000
    `).all(year);
  });

  handle('reports:expenses', (_e, { date, academicYear } = {}) => {
    const db = getDb();
    if (date) {
      return db.prepare(`SELECT * FROM expenses WHERE date(expense_date)=date(?) ORDER BY id DESC`).all(date);
    }
    // by year (rough: match created year)
    const year = academicYear || getSetting('academic_year');
    return db.prepare(`SELECT * FROM expenses WHERE strftime('%Y', expense_date)=? ORDER BY datetime(expense_date) DESC, id DESC LIMIT 1000`).all(String(year));
  });

  handle('reports:studentStatement', (_e, { studentId, academicYear } = {}) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    const student = db.prepare('SELECT * FROM students WHERE id=?').get(studentId);
    const charges = db.prepare('SELECT * FROM student_charges WHERE student_id=? AND academic_year=? ORDER BY term, id').all(studentId, year);
    const adjustments = db.prepare('SELECT * FROM adjustments WHERE student_id=? AND academic_year=? ORDER BY term, id').all(studentId, year);
    const payments = db.prepare('SELECT * FROM payments WHERE student_id=? AND academic_year=? ORDER BY datetime(paid_at), id').all(studentId, year);
    return { student, year, charges, adjustments, payments };
  });

  // Bulk student import (CSV / Excel paste) - single transaction
  handle('students:importMany', (_e, rows) => {
    const db = getDb();
    if (!Array.isArray(rows) || !rows.length) throw new Error('No rows to import');
    const ins = db.prepare(`
      INSERT INTO students (admission_no, name, class_name, stream, boarding_type, pathway, notes)
      VALUES (@admission_no, @name, @class_name, @stream, @boarding_type, @pathway, @notes)
    `);
    let added = 0;
    const skipped = [];
    const tx = db.transaction(() => {
      for (const r of rows) {
        const admission_no = String(r.admission_no || '').trim();
        const name = String(r.name || '').trim();
        if (!admission_no || !name) { skipped.push({ admission_no, name, reason: 'missing admission no or name' }); continue; }
        try {
          ins.run({
            admission_no, name,
            class_name: String(r.class_name || '').trim(),
            stream: String(r.stream || '').trim(),
            boarding_type: r.boarding_type === 'Boarding' ? 'Boarding' : 'Day',
            pathway: String(r.pathway || '').trim(),
            notes: String(r.notes || '').trim(),
          });
          added++;
        } catch (err) {
          skipped.push({ admission_no, name, reason: String(err.message || err) });
        }
      }
    });
    tx();
    logAudit({ action: 'student.import', entityType: 'student', details: { added, skipped: skipped.length } });
    return { added, skipped };
  });

  // Adjustments (waivers / discounts / bursaries)
  handle('adjustments:list', (_e, { studentId, academicYear, limit = 200 } = {}) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    if (studentId) {
      return db.prepare(`
        SELECT a.*, s.name as student_name, s.admission_no
        FROM adjustments a JOIN students s ON s.id=a.student_id
        WHERE a.student_id=? AND a.academic_year=?
        ORDER BY a.term, a.id DESC LIMIT ?
      `).all(studentId, year, limit);
    }
    return db.prepare(`
      SELECT a.*, s.name as student_name, s.admission_no
      FROM adjustments a JOIN students s ON s.id=a.student_id
      WHERE a.academic_year=?
      ORDER BY a.id DESC LIMIT ?
    `).all(year, limit);
  });

  handle('adjustments:create', (_e, payload) => {
    const db = getDb();
    const amount = Number(payload.amount);
    if (!payload.student_id) throw new Error('Student is required');
    if (!(amount > 0)) throw new Error('Amount must be greater than 0');
    if (!['waiver', 'discount', 'bursary'].includes(payload.type)) throw new Error('Type must be waiver, discount or bursary');
    const term = Number(payload.term || 1);
    if (![1, 2, 3].includes(term)) throw new Error('Term must be 1, 2 or 3');
    if (!String(payload.reason || '').trim()) throw new Error('Reason is required');
    const year = payload.academic_year || getSetting('academic_year');
    const info = db.prepare(`
      INSERT INTO adjustments (student_id, academic_year, term, type, amount, reason, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(payload.student_id, year, term, payload.type, amount, String(payload.reason).trim(), payload.created_by || getSetting('clerk_name', 'Accounts Clerk'));
    logAudit({ action: 'adjustment.create', entityType: 'adjustment', entityId: info.lastInsertRowid, details: { student_id: payload.student_id, amount, type: payload.type, term, academic_year: year } });
    return { id: info.lastInsertRowid };
  });

  handle('adjustments:remove', (_e, { adjustmentId, reason } = {}) => {
    const db = getDb();
    if (!String(reason || '').trim()) throw new Error('Removal reason is required');
    const a = db.prepare('SELECT * FROM adjustments WHERE id=?').get(adjustmentId);
    if (!a) throw new Error('Adjustment not found');
    db.prepare('DELETE FROM adjustments WHERE id=?').run(adjustmentId);
    logAudit({ action: 'adjustment.remove', entityType: 'adjustment', entityId: adjustmentId, reason: String(reason).trim(), details: { student_id: a.student_id, amount: a.amount, type: a.type } });
    return true;
  });

  // Capitation (government funds)
  handle('capitation:list', (_e, { academicYear } = {}) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    const rows = db.prepare('SELECT * FROM capitation WHERE academic_year=? ORDER BY received_at DESC, id DESC').all(year);
    const received = rows.reduce((s, r) => s + Number(r.amount), 0);
    const students = db.prepare('SELECT COUNT(*) as c FROM students WHERE is_active=1').get().c;
    const rate = Number(getSetting('capitation_rate_per_student', '0')) || 0;
    return { year, rows, received, expected: students * rate, students, rate };
  });

  handle('capitation:create', (_e, payload) => {
    const db = getDb();
    const amount = Number(payload.amount);
    if (!(amount > 0)) throw new Error('Amount must be greater than 0');
    const term = Number(payload.term || 1);
    if (![1, 2, 3].includes(term)) throw new Error('Term must be 1, 2 or 3');
    const year = payload.academic_year || getSetting('academic_year');
    const info = db.prepare(`
      INSERT INTO capitation (academic_year, term, amount, received_at, reference, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(year, term, amount, payload.received_at || new Date().toISOString(), String(payload.reference || '').trim(), String(payload.note || '').trim(), payload.created_by || getSetting('clerk_name', 'Accounts Clerk'));
    logAudit({ action: 'capitation.create', entityType: 'capitation', entityId: info.lastInsertRowid, details: { amount, term, academic_year: year } });
    return { id: info.lastInsertRowid };
  });

  handle('capitation:remove', (_e, { capitationId, reason } = {}) => {
    const db = getDb();
    if (!String(reason || '').trim()) throw new Error('Removal reason is required');
    const c = db.prepare('SELECT * FROM capitation WHERE id=?').get(capitationId);
    if (!c) throw new Error('Capitation entry not found');
    db.prepare('DELETE FROM capitation WHERE id=?').run(capitationId);
    logAudit({ action: 'capitation.remove', entityType: 'capitation', entityId: capitationId, reason: String(reason).trim(), details: { amount: c.amount } });
    return true;
  });

  // Cashbook for one day, merged server-side so nothing is lost to row limits
  handle('cashbook:day', (_e, { date } = {}) => {
    const db = getDb();
    const day = date || new Date().toISOString().slice(0, 10);
    const payments = db.prepare(`
      SELECT p.id, p.paid_at as time, p.payment_mode as mode, p.amount, p.is_void, p.void_reason,
             p.term, p.receipt_no, s.name as student_name, s.admission_no
      FROM payments p JOIN students s ON s.id=p.student_id
      WHERE date(p.paid_at)=date(?)
    `).all(day);
    const expenses = db.prepare(`
      SELECT id, expense_date as time, payment_mode as mode, amount, is_void, void_reason, category, note
      FROM expenses WHERE date(expense_date)=date(?)
    `).all(day);
    const capitation = db.prepare(`
      SELECT id, received_at as time, amount, reference, note FROM capitation WHERE date(received_at)=date(?)
    `).all(day);
    const rows = [
      ...payments.map(p => ({
        time: p.time, type: 'Fee Payment',
        details: `${p.student_name} (${p.admission_no}) - Term ${p.term} - Receipt #${p.receipt_no}`,
        mode: p.mode, in: Number(p.amount), out: 0,
        is_void: !!p.is_void, void_reason: p.void_reason || '', kind: 'payment', id: p.id,
      })),
      ...expenses.map(e => ({
        time: e.time, type: 'Expense',
        details: `${e.category}${e.note ? ' - ' + e.note : ''}`,
        mode: e.mode, in: 0, out: Number(e.amount),
        is_void: !!e.is_void, void_reason: e.void_reason || '', kind: 'expense', id: e.id,
      })),
      ...capitation.map(c => ({
        time: c.time, type: 'Capitation',
        details: `${c.reference || 'Government capitation'}${c.note ? ' - ' + c.note : ''}`,
        mode: 'Bank', in: Number(c.amount), out: 0,
        is_void: false, void_reason: '', kind: 'capitation', id: c.id,
      })),
    ].sort((a, b) => new Date(a.time) - new Date(b.time));
    const moneyIn = rows.filter(r => !r.is_void).reduce((s, r) => s + r.in, 0);
    const moneyOut = rows.filter(r => !r.is_void).reduce((s, r) => s + r.out, 0);
    return { day, rows, moneyIn, moneyOut, voided: rows.filter(r => r.is_void).length };
  });

  // End-of-day cash count
  handle('cashCount:expected', (_e, { date } = {}) => expectedCash(date));

  handle('cashCount:save', (_e, payload) => {
    const db = getDb();
    const counted = Number(payload.counted_cash);
    if (!(counted >= 0) || payload.counted_cash === '' || payload.counted_cash == null) throw new Error('Enter the counted cash amount');
    const day = payload.date || new Date().toISOString().slice(0, 10);
    const { expected } = expectedCash(day);
    const variance = counted - expected;
    const info = db.prepare(`
      INSERT INTO cash_counts (count_date, expected_cash, counted_cash, variance, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(day, expected, counted, variance, String(payload.note || '').trim(), getSetting('clerk_name', 'Accounts Clerk'));
    logAudit({ action: 'cashCount.save', entityType: 'cash_count', entityId: info.lastInsertRowid, details: { date: day, expected, counted, variance } });
    return { id: info.lastInsertRowid, expected, counted, variance };
  });

  handle('cashCount:list', (_e, { limit = 30 } = {}) => {
    return getDb().prepare('SELECT * FROM cash_counts ORDER BY count_date DESC, id DESC LIMIT ?').all(limit);
  });

  // Audit log viewer
  handle('audit:list', (_e, { limit = 200, action = '', entityType = '', date = '' } = {}) => {
    const db = getDb();
    const clauses = [];
    const params = { limit };
    if (action) { clauses.push('action LIKE @action'); params.action = `%${action}%`; }
    if (entityType) { clauses.push('entity_type = @entityType'); params.entityType = entityType; }
    if (date) { clauses.push('date(created_at) = date(@date)'); params.date = date; }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    return db.prepare(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT @limit`).all(params);
  });

  // Backup / restore
  handle('backup:toFolder', async () => {
    const db = getDb();
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose backup folder (e.g. flash drive)',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    const folder = filePaths[0];
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(folder, `school-accounts-backup-${ts}.db`);
    await db.backup(dest);
    setSetting('last_backup_at', new Date().toISOString());
    logAudit({ action: 'backup.create', entityType: 'backup', details: { dest } });
    return { canceled: false, path: dest };
  });

  handle('backup:restore', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select backup file to restore',
      properties: ['openFile'],
      filters: [{ name: 'Database', extensions: ['db'] }],
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    const src = filePaths[0];
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'Restore Backup'],
      defaultId: 0,
      cancelId: 0,
      title: 'Restore backup',
      message: 'Restoring will replace current data with the selected backup.',
      detail: 'A safety backup of the current data will be created first. The app will reload after restore.',
    });
    if (confirm.response !== 1) return { canceled: true };

    // safety backup
    const userDataDir = app.getPath('userData');
    const safetyDir = path.join(userDataDir, 'backups');
    fs.mkdirSync(safetyDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyPath = path.join(safetyDir, `before-restore-${ts}.db`);
    await getDb().backup(safetyPath);

    // close db and replace
    const dbPath = path.join(userDataDir, 'school-accounts.db');
    getDb().close();
    fs.copyFileSync(src, dbPath);
    // remove wal/shm if present
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(dbPath + suffix); } catch {}
    }
    app.relaunch();
    app.exit(0);
    return { canceled: false };
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

app.on('web-contents-created', (_e, contents) => hardenWebContents(contents));

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('ke.school.accounts');
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    initDatabase(app);
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
