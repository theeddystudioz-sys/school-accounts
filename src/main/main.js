const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { initDatabase, getDb, getSetting, setSetting, logAudit } = require('../db/database');

let mainWindow;

function createWindow() {
  const isDark = getSetting('theme', 'light') === 'dark';
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: isDark ? '#0e141b' : '#f6f7fb',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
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

function hashPin(pin) {
  return crypto.createHash('sha256').update(String(pin)).digest('hex');
}

function autoBackup() {
  const db = getDb();
  const userDataDir = app.getPath('userData');
  const backupDir = path.join(userDataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `auto-backup-${ts}.db`);
  db.backup(backupPath)
    .then(() => {
      setSetting('last_backup_at', new Date().toISOString());
      // keep last 20 auto backups
      const files = fs.readdirSync(backupDir)
        .filter(f => f.startsWith('auto-backup-') && f.endsWith('.db'))
        .sort()
        .reverse();
      for (const f of files.slice(20)) {
        try { fs.unlinkSync(path.join(backupDir, f)); } catch {}
      }
    })
    .catch((err) => console.error('Backup error:', err));
}

function registerIpc() {
  ipcMain.handle('app:getInfo', () => {
    return {
      version: app.getVersion(),
      userDataDir: app.getPath('userData'),
      platform: process.platform,
    };
  });

  // Settings
  ipcMain.handle('settings:getAll', () => {
    const db = getDb();
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  });

  ipcMain.handle('settings:set', (_e, { key, value }) => {
    setSetting(key, value);
    logAudit({ action: 'settings.set', entityType: 'setting', details: { key } });
    return true;
  });

  ipcMain.handle('settings:setMany', (_e, entries) => {
    const db = getDb();
    const tx = db.transaction(() => {
      for (const [key, value] of Object.entries(entries)) setSetting(key, value);
    });
    tx();
    logAudit({ action: 'settings.setMany', entityType: 'setting', details: { keys: Object.keys(entries) } });
    return true;
  });

  // Auth (simple local PIN)
  ipcMain.handle('auth:hasPin', () => {
    return !!getSetting('pin_hash', '');
  });

  ipcMain.handle('auth:setPin', (_e, { pin }) => {
    if (!pin || String(pin).length < 4) throw new Error('PIN must be at least 4 digits');
    setSetting('pin_hash', hashPin(pin));
    logAudit({ action: 'auth.setPin', entityType: 'auth', details: {} });
    return true;
  });

  ipcMain.handle('auth:verifyPin', (_e, { pin }) => {
    const stored = getSetting('pin_hash', '');
    if (!stored) return true; // no pin set
    return stored === hashPin(pin);
  });

  ipcMain.handle('auth:changePin', (_e, { oldPin, newPin }) => {
    const stored = getSetting('pin_hash', '');
    if (stored && stored !== hashPin(oldPin)) throw new Error('Old PIN is incorrect');
    if (!newPin || String(newPin).length < 4) throw new Error('New PIN must be at least 4 digits');
    setSetting('pin_hash', hashPin(newPin));
    logAudit({ action: 'auth.changePin', entityType: 'auth', details: {} });
    return true;
  });

  // Students
  ipcMain.handle('students:list', (_e, { query = '', includeInactive = false } = {}) => {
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

  ipcMain.handle('students:get', (_e, { id }) => {
    const db = getDb();
    return db.prepare('SELECT * FROM students WHERE id = ?').get(id);
  });

  ipcMain.handle('students:create', (_e, student) => {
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

  ipcMain.handle('students:update', (_e, student) => {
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
  ipcMain.handle('students:balance', (_e, { studentId, academicYear, term }) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    const termVal = term || null;
    const termClause = termVal ? 'AND term = @term' : '';
    const params = { studentId, year, term: termVal ? Number(termVal) : undefined };

    const charges = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM student_charges WHERE student_id=@studentId AND academic_year=@year ${termClause}`).get(params).total;
    const adjustments = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM adjustments WHERE student_id=@studentId AND academic_year=@year ${termClause}`).get(params).total;
    const paid = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id=@studentId AND academic_year=@year ${termClause} AND is_void=0`).get(params).total;
    return { charges, adjustments, paid, balance: charges - adjustments - paid };
  });

  // Fee templates
  ipcMain.handle('feeTemplates:list', () => {
    const db = getDb();
    return db.prepare('SELECT * FROM fee_templates ORDER BY academic_year DESC, name COLLATE NOCASE').all();
  });

  ipcMain.handle('feeTemplates:save', (_e, t) => {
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

  ipcMain.handle('feeTemplates:applyToStudent', (_e, { templateId, studentId, academicYear }) => {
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
  ipcMain.handle('payments:list', (_e, { studentId, date, limit = 200 } = {}) => {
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

  ipcMain.handle('payments:create', (_e, payload) => {
    const db = getDb();
    const amount = Number(payload.amount);
    if (!payload.student_id) throw new Error('Student is required');
    if (!(amount > 0)) throw new Error('Amount must be greater than 0');
    if (!['Cash', 'M-Pesa', 'Bank'].includes(payload.payment_mode)) throw new Error('Invalid payment mode');
    if (payload.payment_mode === 'M-Pesa' && !String(payload.mpesa_code || '').trim()) {
      throw new Error('M-Pesa code is required for M-Pesa payments');
    }
    const year = payload.academic_year || getSetting('academic_year');
    const term = Number(payload.term || getSetting('current_term') || 1);
    const paidAt = payload.paid_at || new Date().toISOString();

    const tx = db.transaction(() => {
      const nextNo = Number(getSetting('next_receipt_no', '1'));
      const info = db.prepare(`
        INSERT INTO payments (receipt_no, student_id, academic_year, term, amount, payment_mode, mpesa_code, reference, note, paid_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextNo,
        payload.student_id,
        year,
        term,
        amount,
        payload.payment_mode,
        String(payload.mpesa_code || '').trim(),
        String(payload.reference || '').trim(),
        String(payload.note || '').trim(),
        paidAt,
        payload.created_by || getSetting('clerk_name', 'Accounts Clerk')
      );
      setSetting('next_receipt_no', String(nextNo + 1));

      // compute balance after
      const charges = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM student_charges WHERE student_id=? AND academic_year=? AND term=?`).get(payload.student_id, year, term).total;
      const adjustments = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM adjustments WHERE student_id=? AND academic_year=? AND term=?`).get(payload.student_id, year, term).total;
      const paid = db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM payments WHERE student_id=? AND academic_year=? AND term=? AND is_void=0`).get(payload.student_id, year, term).total;
      const balance = charges - adjustments - paid;

      logAudit({
        action: 'payment.create',
        entityType: 'payment',
        entityId: info.lastInsertRowid,
        details: { receipt_no: nextNo, student_id: payload.student_id, amount, payment_mode: payload.payment_mode, term, academic_year: year }
      });

      return { id: info.lastInsertRowid, receipt_no: nextNo, balance_after: balance };
    });

    return tx();
  });

  ipcMain.handle('payments:void', (_e, { paymentId, reason }) => {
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
  ipcMain.handle('expenses:list', (_e, { date, limit = 200 } = {}) => {
    const db = getDb();
    if (date) {
      return db.prepare('SELECT * FROM expenses WHERE date(expense_date)=date(?) ORDER BY datetime(expense_date) DESC, id DESC LIMIT ?').all(date, limit);
    }
    return db.prepare('SELECT * FROM expenses ORDER BY datetime(expense_date) DESC, id DESC LIMIT ?').all(limit);
  });

  ipcMain.handle('expenses:create', (_e, payload) => {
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

  ipcMain.handle('expenses:void', (_e, { expenseId, reason }) => {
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
  ipcMain.handle('dashboard:today', (_e, { date }) => {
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
  ipcMain.handle('reports:arrears', (_e, { academicYear, term } = {}) => {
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

  ipcMain.handle('reports:collections', (_e, { date, academicYear } = {}) => {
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

  ipcMain.handle('reports:expenses', (_e, { date, academicYear } = {}) => {
    const db = getDb();
    if (date) {
      return db.prepare(`SELECT * FROM expenses WHERE date(expense_date)=date(?) ORDER BY id DESC`).all(date);
    }
    // by year (rough: match created year)
    const year = academicYear || getSetting('academic_year');
    return db.prepare(`SELECT * FROM expenses WHERE strftime('%Y', expense_date)=? ORDER BY datetime(expense_date) DESC, id DESC LIMIT 1000`).all(String(year));
  });

  ipcMain.handle('reports:studentStatement', (_e, { studentId, academicYear } = {}) => {
    const db = getDb();
    const year = academicYear || getSetting('academic_year');
    const student = db.prepare('SELECT * FROM students WHERE id=?').get(studentId);
    const charges = db.prepare('SELECT * FROM student_charges WHERE student_id=? AND academic_year=? ORDER BY term, id').all(studentId, year);
    const adjustments = db.prepare('SELECT * FROM adjustments WHERE student_id=? AND academic_year=? ORDER BY term, id').all(studentId, year);
    const payments = db.prepare('SELECT * FROM payments WHERE student_id=? AND academic_year=? ORDER BY datetime(paid_at), id').all(studentId, year);
    return { student, year, charges, adjustments, payments };
  });

  // Backup / restore
  ipcMain.handle('backup:toFolder', async () => {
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

  ipcMain.handle('backup:restore', async () => {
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

  ipcMain.handle('shell:openPath', async (_e, targetPath) => {
    return shell.openPath(targetPath);
  });
}

app.whenReady().then(() => {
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
