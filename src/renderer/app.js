/* School Accounts - renderer */
const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  settings: {},
  students: [],
  selectedStudentId: null,
  selectedPaymentStudent: null,
  selectedAdjStudent: null,
  lastReceipt: null,
  templates: [],
  expenses: [],
  cashbookRows: [],
  importRows: [],
};

function money(n) {
  const v = Number(n || 0);
  return 'Ksh ' + v.toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function todayStr() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-KE', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: '2-digit' });
}
function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

let toastTimer;
function showToast(msg, type = 'success') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}
function showError(err) {
  console.error(err);
  showToast(err?.message || String(err), 'error');
}

/* Navigation */
function showScreen(name) {
  $$('.screen').forEach(s => s.classList.toggle('hidden', s.id !== `screen-${name}`));
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
  const titles = {
    dashboard: ['Dashboard', "Today's summary and quick actions"],
    students: ['Students', 'Find students, set fees, and view balances'],
    payment: ['Record Payment', 'Fast fee collection with receipt'],
    expenses: ['Expenses', 'Record money out and review recent expenses'],
    cashbook: ['Cashbook', 'Money in and money out by day'],
    reports: ['Reports', 'Arrears, collections, and expense summaries'],
    adjustments: ['Adjustments', 'Waivers, discounts and bursaries'],
    capitation: ['Capitation', 'Government funds expected vs received'],
    audit: ['Audit log', 'Every recorded action, newest first'],
    settings: ['Settings', 'School details, fee templates, and backups'],
  };
  const [title, sub] = titles[name] || [name, ''];
  $('page-title').textContent = title;
  $('page-subtitle').textContent = sub;
  // screen-specific refresh
  if (name === 'dashboard') loadDashboard();
  if (name === 'students') { loadStudents(); loadTemplatesIntoSelect(); }
  if (name === 'payment') { refreshPaymentDefaults(); loadTemplatesIntoSelect(); }
  if (name === 'expenses') { loadExpenseCategories(); loadExpenses(); }
  if (name === 'cashbook') loadCashbook();
  if (name === 'reports') { /* wait for run */ }
  if (name === 'adjustments') loadAdjustments();
  if (name === 'capitation') loadCapitation();
  if (name === 'audit') loadAudit();
  if (name === 'settings') loadSettingsScreen();
}

function setupNav() {
  $$('.nav-item').forEach(btn => btn.addEventListener('click', () => showScreen(btn.dataset.screen)));
  $('qa-payment').addEventListener('click', () => showScreen('payment'));
  $('qa-expense').addEventListener('click', () => showScreen('expenses'));
  $('qa-student').addEventListener('click', () => { showScreen('students'); $('student-search').focus(); });
  $('dash-refresh').addEventListener('click', loadDashboard);

  $('btn-theme-toggle').addEventListener('click', async () => {
    const next = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      await window.api.settings.set('theme', next);
      showToast(`Switched to ${next} theme`);
    } catch (err) { showError(err); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'p') { e.preventDefault(); showScreen('payment'); $('pay-student-search').focus(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'e') { e.preventDefault(); showScreen('expenses'); $('exp-amount').focus(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); showScreen('students'); $('student-search').focus(); }
  });
}

/* Settings */
async function loadSettings() {
  state.settings = await window.api.settings.getAll();
  applySettingsToUI();
}
function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  state.settings.theme = t;
  const btn = $('btn-theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '☀ Light mode' : '🌙 Dark mode';
}

function applySettingsToUI() {
  const s = state.settings;
  applyTheme(s.theme || 'light');
  $('sidebar-school-name').textContent = s.school_name || 'School Accounts';
  $('sidebar-term-label').textContent = `Term ${s.current_term || '1'} • ${s.academic_year || ''}`;
  $('sidebar-clerk').textContent = s.clerk_name ? `Clerk: ${s.clerk_name}` : '';
  $('sidebar-backup').textContent = s.last_backup_at ? `Last backup: ${fmtDateTime(s.last_backup_at)}` : 'Last backup: never';
  $('today-pill').textContent = new Date().toLocaleDateString('en-KE', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
}
async function loadSettingsScreen() {
  await loadSettings();
  const s = state.settings;
  $('set-school-name').value = s.school_name || '';
  $('set-school-address').value = s.school_address || '';
  $('set-school-phone').value = s.school_phone || '';
  $('set-year').value = s.academic_year || '';
  $('set-term').value = s.current_term || '1';
  $('set-clerk').value = s.clerk_name || '';
  $('backup-status').textContent = s.last_backup_at ? `Last backup: ${fmtDateTime(s.last_backup_at)}` : 'No backup recorded yet.';
  await loadTemplates();
}

async function saveSettings() {
  try {
    await window.api.settings.setMany({
      school_name: $('set-school-name').value.trim() || 'My School',
      school_address: $('set-school-address').value.trim(),
      school_phone: $('set-school-phone').value.trim(),
      academic_year: $('set-year').value.trim() || String(new Date().getFullYear()),
      current_term: $('set-term').value,
      clerk_name: $('set-clerk').value.trim() || 'Accounts Clerk',
    });
    await loadSettings();
    $('settings-msg').textContent = 'Settings saved.';
    showToast('Settings saved');
    setTimeout(() => $('settings-msg').textContent = '', 2000);
  } catch (err) { showError(err); }
}

/* Login */
async function initAuth() {
  const hasPin = await window.api.auth.hasPin();
  $('login-screen').classList.remove('hidden');
  $('login-setup').classList.toggle('hidden', hasPin);
  $('login-enter').classList.toggle('hidden', !hasPin);
  $('login-pin').focus();

  $('btn-set-pin').onclick = async () => {
    const a = $('setup-pin').value;
    const b = $('setup-pin-confirm').value;
    if (!a || a.length < 4) return $('login-error').textContent = 'PIN must be at least 4 digits.';
    if (a !== b) return $('login-error').textContent = 'PINs do not match.';
    try {
      await window.api.auth.setPin(a);
      $('login-screen').classList.add('hidden');
      showToast('PIN set');
    } catch (err) { $('login-error').textContent = err.message; }
  };

  const doLogin = async () => {
    try {
      const ok = await window.api.auth.verifyPin($('login-pin').value);
      if (!ok) { $('login-error').textContent = 'Wrong PIN.'; return; }
      $('login-screen').classList.add('hidden');
      $('login-pin').value = '';
      $('login-error').textContent = '';
    } catch (err) { $('login-error').textContent = err.message; }
  };
  $('btn-login').onclick = doLogin;
  $('login-pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
}
/* License */
async function initLicenseGate() {
  const st = await window.api.license.status();
  $('device-code').value = st.deviceCode;
  if (st.activated) return;
  $('activation-screen').classList.remove('hidden');
  await new Promise((resolve) => {
    $('btn-activate').onclick = async () => {
      try {
        $('activation-error').textContent = '';
        const res = await window.api.license.activate($('activation-code').value);
        $('activation-screen').classList.add('hidden');
        showToast(`Activated for ${res.school || 'this school'}`);
        resolve();
      } catch (err) {
        $('activation-error').textContent = err.message;
      }
    };
  });
}

/* Dashboard */
async function loadDashboard() {
  try {
    const data = await window.api.dashboard.today({ date: todayStr() });
    const collected = (data.payments || []).reduce((s, r) => s + Number(r.total || 0), 0);
    const spent = (data.expenses || []).reduce((s, r) => s + Number(r.total || 0), 0);
    $('dash-collected').textContent = money(collected);
    $('dash-spent').textContent = money(spent);
    $('dash-net').textContent = money(collected - spent);
    $('dash-voided').textContent = String(data.voidedCount || 0);

    const byMode = {};
    for (const m of ['Cash', 'M-Pesa', 'Bank']) byMode[m] = { collected: 0, spent: 0 };
    for (const r of data.payments || []) byMode[r.payment_mode] = { ...(byMode[r.payment_mode] || {collected:0,spent:0}), collected: Number(r.total||0), spent: (byMode[r.payment_mode]?.spent||0) };
    for (const r of data.expenses || []) byMode[r.payment_mode] = { ...(byMode[r.payment_mode] || {collected:0,spent:0}), spent: Number(r.total||0), collected: (byMode[r.payment_mode]?.collected||0) };
    // fix: rebuild properly
    const modes = {};
    for (const m of ['Cash','M-Pesa','Bank']) modes[m] = {collected:0,spent:0};
    for (const r of data.payments || []) { modes[r.payment_mode] = modes[r.payment_mode] || {collected:0,spent:0}; modes[r.payment_mode].collected = Number(r.total||0); }
    for (const r of data.expenses || []) { modes[r.payment_mode] = modes[r.payment_mode] || {collected:0,spent:0}; modes[r.payment_mode].spent = Number(r.total||0); }
    const tbody = $('dash-mode-table').querySelector('tbody');
    tbody.innerHTML = Object.entries(modes).map(([mode, v]) => `
      <tr><td>${escapeHtml(mode)}</td><td class="num">${money(v.collected)}</td><td class="num">${money(v.spent)}</td></tr>
    `).join('');

    const payCount = (data.payments||[]).reduce((s,r)=>s+Number(r.count||0),0);
    const expCount = (data.expenses||[]).reduce((s,r)=>s+Number(r.count||0),0);
    $('dash-collected-meta').textContent = `${payCount} payment(s)`;
    $('dash-spent-meta').textContent = `${expCount} expense(s)`;

    const recentTbody = $('dash-recent-table').querySelector('tbody');
    const rows = data.recentPayments || [];
    if (!rows.length) {
      recentTbody.innerHTML = `<tr><td colspan="7" class="muted">No payments recorded today.</td></tr>`;
    } else {
      recentTbody.innerHTML = rows.map(p => `
        <tr>
          <td>#${p.receipt_no}</td>
          <td>${escapeHtml(p.student_name)}</td>
          <td>${escapeHtml(p.class_name || '')}</td>
          <td class="num">${money(p.amount)}</td>
          <td>${escapeHtml(p.payment_mode)}</td>
          <td>${fmtDateTime(p.paid_at)}</td>
          <td>${p.is_void ? '<span class="status-void">VOIDED</span>' : '<span class="status-ok">OK</span>'}</td>
        </tr>
      `).join('');
    }
  } catch (err) { showError(err); }
}

/* Students */
async function loadStudents(query = '') {
  try {
    const students = await window.api.students.list({ query, includeInactive: false });
    state.students = students;
    const tbody = $('students-table').querySelector('tbody');
    if (!students.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="muted">No students found. Add one or import a CSV.</td></tr>`;
      return;
    }
    tbody.innerHTML = students.map(s => `
      <tr data-id="${s.id}" class="${state.selectedStudentId === s.id ? 'selected' : ''}">
        <td>${escapeHtml(s.admission_no)}</td>
        <td>${escapeHtml(s.name)}</td>
        <td>${escapeHtml(s.class_name || '')}</td>
        <td>${escapeHtml(s.boarding_type || '')}</td>
      </tr>
    `).join('');
    tbody.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', () => selectStudent(Number(tr.dataset.id))));
  } catch (err) { showError(err); }
}

function clearStudentForm() {
  $('st-id').value = '';
  $('st-adm').value = '';
  $('st-name').value = '';
  $('st-class').value = '';
  $('st-stream').value = '';
  $('st-boarding').value = 'Day';
  $('st-pathway').value = '';
  $('st-notes').value = '';
  $('st-active').checked = true;
  $('student-detail-title').textContent = 'New student';
  $('student-detail-empty').classList.add('hidden');
  $('student-detail').classList.remove('hidden');
  $('btn-student-pay').disabled = true;
  $('btn-student-statement').disabled = true;
  setBalanceUI({ charges:0, adjustments:0, paid:0, balance:0 });
}

async function selectStudent(id) {
  try {
    const s = await window.api.students.get(id);
    if (!s) return;
    state.selectedStudentId = id;
    $('student-detail-empty').classList.add('hidden');
    $('student-detail').classList.remove('hidden');
    $('student-detail-title').textContent = s.name;
    $('st-id').value = s.id;
    $('st-adm').value = s.admission_no || '';
    $('st-name').value = s.name || '';
    $('st-class').value = s.class_name || '';
    $('st-stream').value = s.stream || '';
    $('st-boarding').value = s.boarding_type || 'Day';
    $('st-pathway').value = s.pathway || '';
    $('st-notes').value = s.notes || '';
    $('st-active').checked = !!s.is_active;
    $('btn-student-pay').disabled = false;
    $('btn-student-statement').disabled = false;
    await refreshStudentBalance();
    // highlight row
    $$('#students-table tbody tr').forEach(tr => tr.classList.toggle('selected', Number(tr.dataset.id) === id));
  } catch (err) { showError(err); }
}

function setBalanceUI(b) {
  $('sb-billed').textContent = money(b.charges);
  $('sb-adjustments').textContent = money(b.adjustments);
  $('sb-paid').textContent = money(b.paid);
  $('sb-balance').textContent = money(b.balance);
}

async function refreshStudentBalance() {
  if (!state.selectedStudentId) return;
  const b = await window.api.students.balance({
    studentId: state.selectedStudentId,
    academicYear: state.settings.academic_year,
  });
  setBalanceUI(b);
}

async function saveStudent(e) {
  e.preventDefault();
  try {
    const payload = {
      id: $('st-id').value ? Number($('st-id').value) : undefined,
      admission_no: $('st-adm').value.trim(),
      name: $('st-name').value.trim(),
      class_name: $('st-class').value.trim(),
      stream: $('st-stream').value.trim(),
      boarding_type: $('st-boarding').value,
      pathway: $('st-pathway').value,
      notes: $('st-notes').value.trim(),
      is_active: $('st-active').checked,
    };
    if (!payload.admission_no || !payload.name) throw new Error('Admission number and name are required');
    if (payload.id) {
      await window.api.students.update(payload);
      showToast('Student updated');
    } else {
      const res = await window.api.students.create(payload);
      payload.id = res.id;
      state.selectedStudentId = res.id;
      $('st-id').value = res.id;
      showToast('Student added');
      $('btn-student-pay').disabled = false;
      $('btn-student-statement').disabled = false;
    }
    $('student-detail-title').textContent = payload.name;
    await loadStudents($('student-search').value);
    await selectStudent(payload.id);
  } catch (err) { showError(err); }
}

function setupStudents() {
  $('btn-new-student').addEventListener('click', clearStudentForm);
  $('student-form').addEventListener('submit', saveStudent);
  $('student-search').addEventListener('input', (e) => loadStudents(e.target.value));
  $('btn-student-pay').addEventListener('click', async () => {
    if (!state.selectedStudentId) return;
    const s = await window.api.students.get(state.selectedStudentId);
    showScreen('payment');
    setPaymentStudent(s);
  });
  $('btn-import-students').addEventListener('click', importStudentsCsv);
  $('btn-student-statement').addEventListener('click', printStudentStatement);
  $('btn-apply-template').addEventListener('click', applyTemplateToSelectedStudent);
  $('btn-import-cancel').addEventListener('click', () => $('import-modal').classList.add('hidden'));
  $('btn-import-confirm').addEventListener('click', confirmImport);
  $('btn-download-template').addEventListener('click', downloadCsvTemplate);
}

async function importStudentsCsv() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.csv,.tsv,.txt,text/csv,text/tab-separated-values';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      openImportPreview(await file.text());
    } catch (err) { showError(err); }
  };
  input.click();
}

// Parse CSV / TSV / semicolon text (an Excel copy-paste is tab-separated).
function detectDelimiter(line) {
  const candidates = [',', '\t', ';'];
  let best = ',', bestCount = -1;
  for (const d of candidates) {
    let count = 0, inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ && ch === d) count++;
    }
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

function parseDelimited(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { header: [], rows: [] };
  const delim = detectDelimiter(lines[0]);
  const parseLine = (line) => {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  return {
    header: parseLine(lines[0]).map(h => h.trim()),
    rows: lines.slice(1).map(parseLine),
  };
}

function normalizeHeader(h) {
  return String(h || '').toLowerCase().replace(/[\s_\-.]/g, '');
}

function mapImportRows(text) {
  const { header, rows } = parseDelimited(text);
  const idx = (names) => header.findIndex(h => names.includes(normalizeHeader(h)));
  const admI = idx(['admissionno', 'admno', 'admission', 'adm', 'admissionnumber']);
  const nameI = idx(['name', 'fullname', 'studentname', 'student']);
  const classI = idx(['classname', 'class', 'grade', 'form']);
  const streamI = idx(['stream']);
  const boardingI = idx(['boardingtype', 'boarding', 'type', 'dayboarding']);
  const pathwayI = idx(['pathway']);
  if (admI < 0 || nameI < 0) {
    throw new Error('Could not find admission number and name columns. Expected headers like: admission_no, name, class_name, stream, boarding_type, pathway');
  }
  return rows.map(cols => ({
    admission_no: (cols[admI] || '').trim(),
    name: (cols[nameI] || '').trim(),
    class_name: classI >= 0 ? (cols[classI] || '').trim() : '',
    stream: streamI >= 0 ? (cols[streamI] || '').trim() : '',
    boarding_type: boardingI >= 0 && (cols[boardingI] || '').trim().toLowerCase() === 'boarding' ? 'Boarding' : 'Day',
    pathway: pathwayI >= 0 ? (cols[pathwayI] || '').trim() : '',
  })).filter(r => r.admission_no || r.name);
}

function openImportPreview(text) {
  const rows = mapImportRows(text);
  if (!rows.length) { showToast('No data rows found in the file', 'error'); return; }
  const existing = new Set(state.students.map(s => s.admission_no));
  state.importRows = rows.map(r => {
    let status = 'new', reason = '';
    if (!r.admission_no || !r.name) { status = 'error'; reason = 'missing admission no or name'; }
    else if (existing.has(r.admission_no)) { status = 'dupe'; reason = 'duplicate admission no'; }
    return { ...r, status, reason };
  });
  const counts = state.importRows.reduce((acc, r) => { acc[r.status]++; return acc; }, { new: 0, dupe: 0, error: 0 });
  $('import-summary').textContent = `${rows.length} row(s): ${counts.new} new, ${counts.dupe} duplicate, ${counts.error} invalid. Only new rows are imported.`;
  const tbody = $('import-table').querySelector('tbody');
  tbody.innerHTML = state.importRows.map((r, i) => `
    <tr class="import-${r.status}">
      <td>${i + 1}</td>
      <td>${escapeHtml(r.admission_no)}</td>
      <td>${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.class_name)}</td>
      <td>${escapeHtml(r.boarding_type)}</td>
      <td>${escapeHtml(r.pathway)}</td>
      <td>${r.status === 'new' ? 'Will import' : escapeHtml(r.reason)}</td>
    </tr>`).join('');
  $('import-msg').textContent = '';
  $('import-modal').classList.remove('hidden');
}

async function confirmImport() {
  const rows = state.importRows
    .filter(r => r.status === 'new')
    .map(({ admission_no, name, class_name, stream, boarding_type, pathway }) => ({ admission_no, name, class_name, stream, boarding_type, pathway }));
  if (!rows.length) { $('import-msg').textContent = 'Nothing new to import.'; return; }
  try {
    $('btn-import-confirm').disabled = true;
    const res = await window.api.students.importMany(rows);
    $('import-msg').textContent = `Imported ${res.added}, skipped ${res.skipped.length}.`;
    showToast(`Import done: ${res.added} added`);
    await loadStudents($('student-search').value);
    if (res.skipped.length) {
      $('import-summary').textContent = 'Skipped: ' + res.skipped.map(s => `${s.admission_no} (${s.reason})`).join(', ');
    } else {
      setTimeout(() => $('import-modal').classList.add('hidden'), 800);
    }
  } catch (err) { showError(err); }
  finally { $('btn-import-confirm').disabled = false; }
}

function downloadCsvTemplate() {
  const csv = 'admission_no,name,class_name,stream,boarding_type,pathway\n1234,Jane Doe,Grade 10 A,East,Boarding,STEM\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'students-template.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* Fee templates */
async function loadTemplates() {
  state.templates = await window.api.feeTemplates.list();
  renderTemplatesTable();
  loadTemplatesIntoSelect();
}
function renderTemplatesTable() {
  const tbody = $('templates-table').querySelector('tbody');
  if (!state.templates.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No fee templates yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.templates.map(t => `
    <tr data-id="${t.id}">
      <td>${escapeHtml(t.name)}</td>
      <td>${escapeHtml(t.academic_year)}</td>
      <td class="num">${money(t.term1_amount)}</td>
      <td class="num">${money(t.term2_amount)}</td>
      <td class="num">${money(t.term3_amount)}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', () => {
    const t = state.templates.find(x => x.id === Number(tr.dataset.id));
    if (t) fillTemplateForm(t);
  }));
}
function fillTemplateForm(t) {
  $('ft-id').value = t.id || '';
  $('ft-name').value = t.name || '';
  $('ft-year').value = t.academic_year || state.settings.academic_year || '';
  $('ft-class').value = t.class_name || '';
  $('ft-boarding').value = t.boarding_type || '';
  $('ft-pathway').value = t.pathway || '';
  $('ft-annual').value = t.annual_amount || 0;
  $('ft-t1').value = t.term1_amount || 0;
  $('ft-t2').value = t.term2_amount || 0;
  $('ft-t3').value = t.term3_amount || 0;
}
function clearTemplateForm() {
  fillTemplateForm({ academic_year: state.settings.academic_year || String(new Date().getFullYear()) });
}
function loadTemplatesIntoSelect() {
  const sel = $('st-fee-template');
  const current = sel.value;
  const opts = ['<option value="">-- Select template --</option>']
    .concat(state.templates.filter(t => t.is_active).map(t => `<option value="${t.id}">${escapeHtml(t.name)} (${escapeHtml(t.academic_year)})</option>`));
  sel.innerHTML = opts.join('');
  if (current) sel.value = current;
}
function split503020() {
  const annual = Number($('ft-annual').value || 0);
  $('ft-t1').value = Math.round(annual * 0.5);
  $('ft-t2').value = Math.round(annual * 0.3);
  $('ft-t3').value = Math.round(annual - Math.round(annual * 0.5) - Math.round(annual * 0.3));
}
async function saveTemplate() {
  try {
    const payload = {
      id: $('ft-id').value ? Number($('ft-id').value) : undefined,
      name: $('ft-name').value.trim(),
      academic_year: $('ft-year').value.trim() || state.settings.academic_year,
      class_name: $('ft-class').value.trim(),
      boarding_type: $('ft-boarding').value,
      pathway: $('ft-pathway').value,
      annual_amount: Number($('ft-annual').value || 0),
      term1_amount: Number($('ft-t1').value || 0),
      term2_amount: Number($('ft-t2').value || 0),
      term3_amount: Number($('ft-t3').value || 0),
      is_active: 1,
    };
    if (!payload.name) throw new Error('Template name is required');
    const res = await window.api.feeTemplates.save(payload);
    $('ft-id').value = res.id;
    showToast('Fee template saved');
    await loadTemplates();
  } catch (err) { showError(err); }
}
async function applyTemplateToSelectedStudent() {
  try {
    if (!state.selectedStudentId) throw new Error('Select a student first');
    const templateId = Number($('st-fee-template').value);
    if (!templateId) throw new Error('Select a fee template');
    await window.api.feeTemplates.applyToStudent({
      templateId,
      studentId: state.selectedStudentId,
      academicYear: state.settings.academic_year,
    });
    showToast('Fee template applied to student');
    await refreshStudentBalance();
  } catch (err) { showError(err); }
}

/* Payments */
function refreshPaymentDefaults() {
  $('pay-year').value = state.settings.academic_year || String(new Date().getFullYear());
  $('pay-term').value = state.settings.current_term || '1';
  $('pay-date').value = todayStr();
  toggleMpesaField();
}
function toggleMpesaField() {
  const mode = $('pay-mode').value;
  $('pay-mpesa-wrap').style.display = mode === 'M-Pesa' ? 'block' : 'none';
}
function setPaymentStudent(student) {
  state.selectedPaymentStudent = student;
  if (!student) {
    $('pay-selected-student').innerHTML = 'No student selected.';
    $('pay-student-search').value = '';
    updatePaymentPreview();
    return;
  }
  $('pay-selected-student').innerHTML = `<strong>${escapeHtml(student.name)}</strong> <span class="muted">(${escapeHtml(student.admission_no)}) — ${escapeHtml(student.class_name || '')} ${escapeHtml(student.boarding_type || '')}</span>`;
  $('pay-student-search').value = `${student.name} (${student.admission_no})`;
  $('pay-student-results').classList.remove('show');
  updatePaymentPreview();
}
async function updatePaymentPreview() {
  const student = state.selectedPaymentStudent;
  const amount = Number($('pay-amount').value || 0);
  if (!student) {
    $('pay-before').textContent = money(0);
    $('pay-after').textContent = money(0);
    return;
  }
  try {
    const b = await window.api.students.balance({
      studentId: student.id,
      academicYear: $('pay-year').value || state.settings.academic_year,
      term: $('pay-term').value,
    });
    $('pay-before').textContent = money(b.balance);
    $('pay-after').textContent = money(b.balance - amount);
  } catch (err) {
    // ignore preview errors
  }
}
async function searchPaymentStudents(query) {
  const q = query.trim();
  if (!q) { $('pay-student-results').classList.remove('show'); return; }
  const students = await window.api.students.list({ query: q, includeInactive: false });
  const box = $('pay-student-results');
  if (!students.length) {
    box.innerHTML = `<div class="result-item"><div class="result-title">No student found</div><div class="result-sub">Check name/admission no. or add student first.</div></div>`;
    box.classList.add('show');
    return;
  }
  box.innerHTML = students.slice(0, 8).map(s => `
    <div class="result-item" data-id="${s.id}">
      <div class="result-title">${escapeHtml(s.name)} <span class="muted">(${escapeHtml(s.admission_no)})</span></div>
      <div class="result-sub">${escapeHtml(s.class_name || 'No class')} • ${escapeHtml(s.boarding_type || '')} ${s.pathway ? '• '+escapeHtml(s.pathway) : ''}</div>
    </div>
  `).join('');
  box.classList.add('show');
  box.querySelectorAll('.result-item[data-id]').forEach(el => el.addEventListener('click', async () => {
    const s = students.find(x => x.id === Number(el.dataset.id));
    if (s) setPaymentStudent(s);
  }));
}

async function savePayment() {
  try {
    const student = state.selectedPaymentStudent;
    if (!student) throw new Error('Select a student first');
    const amount = Number($('pay-amount').value);
    if (!(amount > 0)) throw new Error('Enter a valid amount');
    const mode = $('pay-mode').value;
    const mpesa = $('pay-mpesa').value.trim();
    if (mode === 'M-Pesa' && !mpesa) throw new Error('M-Pesa code is required');

    const payload = {
      student_id: student.id,
      amount,
      payment_mode: mode,
      mpesa_code: mode === 'M-Pesa' ? mpesa : '',
      reference: $('pay-ref').value.trim(),
      note: $('pay-note').value.trim(),
      term: Number($('pay-term').value),
      academic_year: $('pay-year').value.trim() || state.settings.academic_year,
      paid_at: new Date(($('pay-date').value || todayStr()) + 'T' + new Date().toTimeString().slice(0,8)).toISOString(),
      created_by: state.settings.clerk_name || 'Accounts Clerk',
    };

    const res = await window.api.payments.create(payload);
    const receipt = {
      ...res,
      ...payload,
      student,
      school_name: state.settings.school_name,
      school_address: state.settings.school_address,
      school_phone: state.settings.school_phone,
      clerk_name: state.settings.clerk_name,
      balance_before: null,
      balance_after: res.balance_after,
    };
    // compute before from after+amount for display
    receipt.balance_before = Number(res.balance_after) + Number(amount);
    state.lastReceipt = receipt;
    renderReceipt(receipt);
    $('btn-print-receipt').disabled = false;
    showToast(`Payment saved. Receipt #${res.receipt_no}`);
    $('pay-msg').textContent = `Saved receipt #${res.receipt_no}.`;
    // reset amount/code/note but keep student for queue flow? better clear amount only
    $('pay-amount').value = '';
    $('pay-mpesa').value = '';
    $('pay-ref').value = '';
    $('pay-note').value = '';
    await updatePaymentPreview();
    await loadDashboard();
  } catch (err) { showError(err); }
}

function renderReceipt(r) {
  const el = $('receipt-preview');
  el.innerHTML = `
    <div class="receipt-header">
      <h3>${escapeHtml(r.school_name || 'School')}</h3>
      <div class="muted tiny">${escapeHtml(r.school_address || '')} ${r.school_phone ? '• ' + escapeHtml(r.school_phone) : ''}</div>
      <div style="margin-top:8px;font-weight:700;">OFFICIAL FEE RECEIPT</div>
    </div>
    <div class="receipt-row"><span class="label">Receipt No.</span><span><strong>#${r.receipt_no}</strong></span></div>
    <div class="receipt-row"><span class="label">Date</span><span>${fmtDateTime(r.paid_at)}</span></div>
    <div class="receipt-row"><span class="label">Student</span><span>${escapeHtml(r.student.name)}</span></div>
    <div class="receipt-row"><span class="label">Admission No.</span><span>${escapeHtml(r.student.admission_no)}</span></div>
    <div class="receipt-row"><span class="label">Class</span><span>${escapeHtml(r.student.class_name || '-')}</span></div>
    <div class="receipt-row"><span class="label">Academic Year / Term</span><span>${escapeHtml(r.academic_year)} / Term ${escapeHtml(String(r.term))}</span></div>
    <div class="receipt-row"><span class="label">Payment mode</span><span>${escapeHtml(r.payment_mode)}</span></div>
    ${r.mpesa_code ? `<div class="receipt-row"><span class="label">M-Pesa code</span><span>${escapeHtml(r.mpesa_code)}</span></div>` : ''}
    ${r.reference ? `<div class="receipt-row"><span class="label">Reference</span><span>${escapeHtml(r.reference)}</span></div>` : ''}
    <div class="receipt-row receipt-total"><span>Amount paid</span><span>${money(r.amount)}</span></div>
    <div class="receipt-row"><span class="label">Balance before</span><span>${money(r.balance_before)}</span></div>
    <div class="receipt-row"><span class="label">Balance after</span><span><strong>${money(r.balance_after)}</strong></span></div>
    <div class="receipt-footer">
      Served by: ${escapeHtml(r.clerk_name || 'Accounts Clerk')}<br/>
      This is a system-generated receipt.
      <div style="margin-top:16px; display:flex; justify-content:space-between; gap:20px;">
        <span>Clerk signature: ____________________</span>
        <span>Stamp: __________</span>
      </div>
    </div>
  `;
}

function printReceipt() {
  if (!state.lastReceipt) return;
  const r = state.lastReceipt;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Receipt #${r.receipt_no}</title>
  <style>
    body{font-family:Arial,sans-serif;padding:24px;color:#111;max-width:720px;margin:0 auto;}
    .header{text-align:center;border-bottom:1px solid #ccc;padding-bottom:10px;margin-bottom:12px;}
    .row{display:flex;justify-content:space-between;padding:4px 0;font-size:14px;}
    .label{color:#555;}
    .total{border-top:1px solid #ccc;margin-top:10px;padding-top:10px;font-weight:bold;font-size:16px;}
    .footer{margin-top:24px;border-top:1px dashed #999;padding-top:10px;font-size:12px;color:#555;text-align:center;}
    @media print{body{padding:0}}
  </style></head><body>
    <div class="header">
      <h2 style="margin:0 0 4px 0;">${escapeHtml(r.school_name || 'School')}</h2>
      <div style="color:#555;font-size:12px;">${escapeHtml(r.school_address || '')} ${r.school_phone ? '• '+escapeHtml(r.school_phone):''}</div>
      <div style="margin-top:8px;font-weight:bold;">OFFICIAL FEE RECEIPT</div>
    </div>
    <div class="row"><span class="label">Receipt No.</span><span><strong>#${r.receipt_no}</strong></span></div>
    <div class="row"><span class="label">Date</span><span>${fmtDateTime(r.paid_at)}</span></div>
    <div class="row"><span class="label">Student</span><span>${escapeHtml(r.student.name)}</span></div>
    <div class="row"><span class="label">Admission No.</span><span>${escapeHtml(r.student.admission_no)}</span></div>
    <div class="row"><span class="label">Class</span><span>${escapeHtml(r.student.class_name || '-')}</span></div>
    <div class="row"><span class="label">Academic Year / Term</span><span>${escapeHtml(r.academic_year)} / Term ${escapeHtml(String(r.term))}</span></div>
    <div class="row"><span class="label">Payment mode</span><span>${escapeHtml(r.payment_mode)}</span></div>
    ${r.mpesa_code ? `<div class="row"><span class="label">M-Pesa code</span><span>${escapeHtml(r.mpesa_code)}</span></div>` : ''}
    ${r.reference ? `<div class="row"><span class="label">Reference</span><span>${escapeHtml(r.reference)}</span></div>` : ''}
    <div class="row total"><span>Amount paid</span><span>${money(r.amount)}</span></div>
    <div class="row"><span class="label">Balance before</span><span>${money(r.balance_before)}</span></div>
    <div class="row"><span class="label">Balance after</span><span><strong>${money(r.balance_after)}</strong></span></div>
    <div class="footer">
      Served by: ${escapeHtml(r.clerk_name || 'Accounts Clerk')}<br/>This is a system-generated receipt.
      <div style="margin-top:20px;display:flex;justify-content:space-between;"><span>Clerk signature: ____________________</span><span>Stamp: __________</span></div>
    </div>
    <script>window.onload=()=>{window.print();}</script>
  </body></html>`;
  const w = window.open('', '_blank', 'width=800,height=700');
  w.document.write(html);
  w.document.close();
}

/* Expenses */
function loadExpenseCategories() {
  let cats = [];
  try { cats = JSON.parse(state.settings.expense_categories || '[]'); } catch { cats = []; }
  if (!cats.length) cats = ['Food','Transport','Repairs & Maintenance','Stationery','Utilities','Salaries','Exam Materials','Cleaning','Other'];
  const sel = $('exp-category');
  sel.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
}
async function loadExpenses() {
  try {
    const rows = await window.api.expenses.list({ limit: 100 });
    state.expenses = rows;
    const tbody = $('expenses-table').querySelector('tbody');
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No expenses recorded yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(e => `
      <tr>
        <td>${fmtDate(e.expense_date)}</td>
        <td>${escapeHtml(e.category)}</td>
        <td class="num">${money(e.amount)}</td>
        <td>${escapeHtml(e.payment_mode)}</td>
        <td>${e.is_void ? '<span class="status-void">VOIDED</span>' : '<span class="status-ok">OK</span>'}</td>
        <td>${!e.is_void ? `<button class="btn ghost small" data-void-exp="${e.id}">Void</button>` : ''}</td>
      </tr>
    `).join('');
    tbody.querySelectorAll('[data-void-exp]').forEach(btn => btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = Number(btn.dataset.voidExp);
      const reason = prompt('Reason for voiding this expense? (required)');
      if (!reason) return;
      try {
        await window.api.expenses.void(id, reason);
        showToast('Expense voided');
        await loadExpenses();
        await loadDashboard();
      } catch (err) { showError(err); }
    }));
  } catch (err) { showError(err); }
}
async function saveExpense() {
  try {
    const amount = Number($('exp-amount').value);
    if (!(amount > 0)) throw new Error('Enter a valid amount');
    const category = $('exp-category').value;
    if (!category) throw new Error('Select a category');
    await window.api.expenses.create({
      amount,
      category,
      payment_mode: $('exp-mode').value,
      expense_date: new Date(($('exp-date').value || todayStr()) + 'T' + new Date().toTimeString().slice(0,8)).toISOString(),
      reference: $('exp-ref').value.trim(),
      note: $('exp-note').value.trim(),
      created_by: state.settings.clerk_name || 'Accounts Clerk',
    });
    showToast('Expense saved');
    $('exp-amount').value = '';
    $('exp-ref').value = '';
    $('exp-note').value = '';
    await loadExpenses();
    await loadDashboard();
  } catch (err) { showError(err); }
}

/* Cashbook */
async function loadCashbook() {
  try {
    const date = $('cb-date').value || todayStr();
    $('cb-date').value = date;
    const data = await window.api.cashbook.day({ date });
    const rows = data.rows;
    state.cashbookRows = rows;

    const moneyIn = data.moneyIn;
    const moneyOut = data.moneyOut;
    const voided = data.voided;
    $('cb-in').textContent = money(moneyIn);
    $('cb-out').textContent = money(moneyOut);
    $('cb-net').textContent = money(moneyIn - moneyOut);
    $('cb-voided').textContent = String(voided);

    const tbody = $('cashbook-table').querySelector('tbody');
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="muted">No entries for this date.</td></tr>`;
      await loadCashCounts();
      await refreshCashCountExpected();
      return;
    }
    tbody.innerHTML = rows.map(r => `
      <tr style="${r.is_void ? 'opacity:0.65;text-decoration:line-through;' : ''}">
        <td>${fmtDateTime(r.time)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td>${escapeHtml(r.details)}</td>
        <td>${escapeHtml(r.mode)}</td>
        <td class="num">${r.in ? money(r.in) : ''}</td>
        <td class="num">${r.out ? money(r.out) : ''}</td>
        <td>${r.is_void ? `<span class="status-void">VOIDED</span>` : '<span class="status-ok">OK</span>'}</td>
        <td>${(r.kind === 'payment' || r.kind === 'expense')
          ? (!r.is_void
            ? `<button class="btn ghost small" data-void-kind="${r.kind}" data-void-id="${r.id}">Void</button>`
            : `<span class="tiny muted" title="${escapeHtml(r.void_reason || '')}">${escapeHtml(r.void_reason || '')}</span>`)
          : ''}</td>
      </tr>
    `).join('');
    tbody.querySelectorAll('[data-void-kind]').forEach(btn => btn.addEventListener('click', async () => {
      const kind = btn.dataset.voidKind;
      const id = Number(btn.dataset.voidId);
      const reason = prompt(`Reason for voiding this ${kind}? (required)`);
      if (!reason) return;
      try {
        if (kind === 'payment') await window.api.payments.void(id, reason);
        else await window.api.expenses.void(id, reason);
        showToast('Entry voided');
        await loadCashbook();
        await loadDashboard();
      } catch (err) { showError(err); }
    }));
    await loadCashCounts();
    await refreshCashCountExpected();
  } catch (err) { showError(err); }
}

/* Cash count */
async function refreshCashCountExpected() {
  const date = $('cb-date').value || todayStr();
  const exp = await window.api.cashCount.expected({ date });
  $('cc-expected').textContent = money(exp.expected);
  $('cc-date-label').textContent = `Date: ${date}`;
}

async function loadCashCounts() {
  try {
    const rows = await window.api.cashCount.list({ limit: 30 });
    const tbody = $('cash-counts-table').querySelector('tbody');
    tbody.innerHTML = rows.length ? rows.map(r => `
      <tr>
        <td>${escapeHtml(r.count_date)}</td>
        <td class="num">${money(r.expected_cash)}</td>
        <td class="num">${money(r.counted_cash)}</td>
        <td class="num" style="color:${Number(r.variance) === 0 ? 'inherit' : 'var(--danger)'};">${money(r.variance)}</td>
        <td>${escapeHtml(r.note || '')}</td>
      </tr>`).join('') : `<tr><td colspan="5" class="muted">No cash counts recorded yet.</td></tr>`;
  } catch (err) { showError(err); }
}

async function saveCashCount() {
  try {
    const counted = $('cc-counted').value;
    if (counted === '') throw new Error('Enter the counted cash');
    const res = await window.api.cashCount.save({
      date: $('cb-date').value || todayStr(),
      counted_cash: Number(counted),
      note: $('cc-note').value.trim(),
    });
    $('cc-msg').textContent = `Saved. Variance: ${money(res.variance)}`;
    $('cc-counted').value = '';
    $('cc-note').value = '';
    await loadCashCounts();
    showToast('Cash count saved');
  } catch (err) { showError(err); }
}

function printCashbook() {
  const date = $('cb-date').value || todayStr();
  const rows = state.cashbookRows;
  const moneyIn = rows.filter(r=>!r.is_void).reduce((s,r)=>s+r.in,0);
  const moneyOut = rows.filter(r=>!r.is_void).reduce((s,r)=>s+r.out,0);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Cashbook ${date}</title>
  <style>body{font-family:Arial,sans-serif;padding:20px;color:#111} table{width:100%;border-collapse:collapse;font-size:12px} th,td{border:1px solid #ccc;padding:6px;text-align:left} th{background:#f5f5f5} .num{text-align:right} h2,h3{margin:0 0 6px 0}</style></head>
  <body>
    <h2>${escapeHtml(state.settings.school_name || 'School')}</h2>
    <h3>Cashbook — ${escapeHtml(date)}</h3>
    <p>Money in: <strong>${money(moneyIn)}</strong> &nbsp; Money out: <strong>${money(moneyOut)}</strong> &nbsp; Net: <strong>${money(moneyIn-moneyOut)}</strong></p>
    <table><thead><tr><th>Time</th><th>Type</th><th>Details</th><th>Mode</th><th>In</th><th>Out</th><th>Status</th></tr></thead>
    <tbody>${rows.map(r=>`<tr style="${r.is_void?'color:#999;text-decoration:line-through':''}"><td>${fmtDateTime(r.time)}</td><td>${escapeHtml(r.type)}</td><td>${escapeHtml(r.details)}</td><td>${escapeHtml(r.mode)}</td><td class="num">${r.in?money(r.in):''}</td><td class="num">${r.out?money(r.out):''}</td><td>${r.is_void?'VOIDED':'OK'}</td></tr>`).join('')}</tbody></table>
    <script>window.onload=()=>window.print()</script>
  </body></html>`;
  const w = window.open('', '_blank', 'width=1000,height=700');
  w.document.write(html); w.document.close();
}

/* Reports */
async function runReport() {
  const type = $('report-type').value;
  const date = $('report-date').value || todayStr();
  const year = state.settings.academic_year || String(new Date().getFullYear());
  const thead = $('report-table').querySelector('thead');
  const tbody = $('report-table').querySelector('tbody');
  $('report-summary').textContent = 'Loading...';
  try {
    if (type === 'arrears' || type === 'cleared') {
      const rows = await window.api.reports.arrears({ academicYear: year });
      const filtered = rows.filter(r => type === 'arrears' ? Number(r.balance) > 0 : Number(r.balance) <= 0 && (Number(r.charges) > 0 || Number(r.paid) > 0));
      thead.innerHTML = `<tr><th>Adm No</th><th>Name</th><th>Class</th><th>Boarding</th><th>Pathway</th><th class="num">Billed</th><th class="num">Adjustments</th><th class="num">Paid</th><th class="num">Balance</th></tr>`;
      tbody.innerHTML = filtered.length ? filtered.map(r => `
        <tr>
          <td>${escapeHtml(r.admission_no)}</td>
          <td>${escapeHtml(r.name)}</td>
          <td>${escapeHtml(r.class_name||'')}</td>
          <td>${escapeHtml(r.boarding_type||'')}</td>
          <td>${escapeHtml(r.pathway||'')}</td>
          <td class="num">${money(r.charges)}</td>
          <td class="num">${money(r.adjustments)}</td>
          <td class="num">${money(r.paid)}</td>
          <td class="num"><strong>${money(r.balance)}</strong></td>
        </tr>`).join('') : `<tr><td colspan="9" class="muted">No records found.</td></tr>`;
      const total = filtered.reduce((s,r)=>s+Number(r.balance||0),0);
      $('report-summary').textContent = `${filtered.length} student(s). Total balance: ${money(total)}. Year: ${year}.`;
    } else if (type === 'collections') {
      const rows = await window.api.reports.collections({ date });
      thead.innerHTML = `<tr><th>Receipt</th><th>Date</th><th>Student</th><th>Class</th><th>Mode</th><th class="num">Amount</th><th>Status</th></tr>`;
      tbody.innerHTML = rows.length ? rows.map(r => `
        <tr>
          <td>#${r.receipt_no}</td><td>${fmtDateTime(r.paid_at)}</td><td>${escapeHtml(r.student_name)}</td>
          <td>${escapeHtml(r.class_name||'')}</td><td>${escapeHtml(r.payment_mode)}</td>
          <td class="num">${money(r.amount)}</td><td>${r.is_void ? '<span class="status-void">VOIDED</span>' : 'OK'}</td>
        </tr>`).join('') : `<tr><td colspan="7" class="muted">No collections for this date.</td></tr>`;
      const total = rows.filter(r=>!r.is_void).reduce((s,r)=>s+Number(r.amount||0),0);
      $('report-summary').textContent = `${rows.length} record(s). Total collected (excluding voided): ${money(total)}. Date: ${date}.`;
    } else if (type === 'expenses') {
      const rows = await window.api.reports.expenses({ date });
      thead.innerHTML = `<tr><th>Date</th><th>Category</th><th>Note</th><th>Mode</th><th class="num">Amount</th><th>Status</th></tr>`;
      tbody.innerHTML = rows.length ? rows.map(r => `
        <tr>
          <td>${fmtDate(r.expense_date)}</td><td>${escapeHtml(r.category)}</td><td>${escapeHtml(r.note||'')}</td>
          <td>${escapeHtml(r.payment_mode)}</td><td class="num">${money(r.amount)}</td>
          <td>${r.is_void ? '<span class="status-void">VOIDED</span>' : 'OK'}</td>
        </tr>`).join('') : `<tr><td colspan="6" class="muted">No expenses for this date.</td></tr>`;
      const total = rows.filter(r=>!r.is_void).reduce((s,r)=>s+Number(r.amount||0),0);
      $('report-summary').textContent = `${rows.length} record(s). Total spent (excluding voided): ${money(total)}. Date: ${date}.`;
    }
  } catch (err) { showError(err); $('report-summary').textContent = 'Error loading report.'; }
}

function printReport() {
  const title = $('report-type').selectedOptions[0]?.textContent || 'Report';
  const summary = $('report-summary').textContent;
  const table = $('report-table').outerHTML;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
  <style>body{font-family:Arial,sans-serif;padding:20px;color:#111} table{width:100%;border-collapse:collapse;font-size:12px} th,td{border:1px solid #ccc;padding:6px;text-align:left} th{background:#f5f5f5} .num{text-align:right} h2,h3{margin:0 0 6px 0} p{color:#444}</style></head>
  <body>
    <h2>${escapeHtml(state.settings.school_name || 'School')}</h2>
    <h3>${escapeHtml(title)}</h3>
    <p>${escapeHtml(summary)}</p>
    ${table}
    <script>window.onload=()=>window.print()</script>
  </body></html>`;
  const w = window.open('', '_blank', 'width=1000,height=700');
  w.document.write(html); w.document.close();
}

async function printStudentStatement() {
  if (!state.selectedStudentId) return;
  try {
    const data = await window.api.reports.studentStatement({ studentId: state.selectedStudentId, academicYear: state.settings.academic_year });
    const s = data.student;
    if (!s) throw new Error('Student not found');
    const charges = data.charges || [];
    const adjustments = data.adjustments || [];
    const payments = data.payments || [];
    const totalCharges = charges.reduce((a,r)=>a+Number(r.amount),0);
    const totalAdj = adjustments.reduce((a,r)=>a+Number(r.amount),0);
    const totalPaid = payments.filter(p=>!p.is_void).reduce((a,r)=>a+Number(r.amount),0);
    const balance = totalCharges - totalAdj - totalPaid;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Statement - ${escapeHtml(s.name)}</title>
    <style>body{font-family:Arial,sans-serif;padding:20px;color:#111;max-width:900px;margin:0 auto} table{width:100%;border-collapse:collapse;font-size:12px;margin:10px 0} th,td{border:1px solid #ccc;padding:6px;text-align:left} th{background:#f5f5f5} .num{text-align:right} .summary{display:flex;gap:20px;margin:10px 0;flex-wrap:wrap} .box{padding:8px 12px;border:1px solid #ddd;background:#fafafa}</style></head>
    <body>
      <h2 style="margin:0">${escapeHtml(state.settings.school_name || 'School')}</h2>
      <div style="color:#555;margin-bottom:10px;">Student Fee Statement</div>
      <p><strong>${escapeHtml(s.name)}</strong> (${escapeHtml(s.admission_no)}) &nbsp; Class: ${escapeHtml(s.class_name||'-')} &nbsp; ${escapeHtml(s.boarding_type||'')} ${s.pathway? '• '+escapeHtml(s.pathway):''}<br/>Academic year: ${escapeHtml(data.year)}</p>
      <div class="summary">
        <div class="box">Billed: <strong>${money(totalCharges)}</strong></div>
        <div class="box">Adjustments: <strong>${money(totalAdj)}</strong></div>
        <div class="box">Paid: <strong>${money(totalPaid)}</strong></div>
        <div class="box">Balance: <strong>${money(balance)}</strong></div>
      </div>
      <h3>Charges</h3>
      <table><thead><tr><th>Term</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>
        ${charges.length ? charges.map(c=>`<tr><td>Term ${c.term}</td><td>${escapeHtml(c.description)}</td><td class="num">${money(c.amount)}</td></tr>`).join('') : '<tr><td colspan="3">No charges recorded.</td></tr>'}
      </tbody></table>
      <h3>Payments</h3>
      <table><thead><tr><th>Date</th><th>Receipt</th><th>Term</th><th>Mode</th><th class="num">Amount</th><th>Status</th></tr></thead><tbody>
        ${payments.length ? payments.map(p=>`<tr style="${p.is_void?'color:#999;text-decoration:line-through':''}"><td>${fmtDateTime(p.paid_at)}</td><td>#${p.receipt_no}</td><td>Term ${p.term}</td><td>${escapeHtml(p.payment_mode)}</td><td class="num">${money(p.amount)}</td><td>${p.is_void?'VOIDED':'OK'}</td></tr>`).join('') : '<tr><td colspan="6">No payments recorded.</td></tr>'}
      </tbody></table>
      <script>window.onload=()=>window.print()</script>
    </body></html>`;
    const w = window.open('', '_blank', 'width=900,height=700');
    w.document.write(html); w.document.close();
  } catch (err) { showError(err); }
}

/* Adjustments */
async function loadAdjustments() {
  try {
    const year = state.settings.academic_year || String(new Date().getFullYear());
    $('adj-year').value = year;
    const rows = await window.api.adjustments.list({ academicYear: year });
    const tbody = $('adjustments-table').querySelector('tbody');
    tbody.innerHTML = rows.length ? rows.map(a => `
      <tr>
        <td>${escapeHtml(a.student_name)} <span class="muted tiny">(${escapeHtml(a.admission_no)})</span></td>
        <td>Term ${a.term}</td>
        <td>${escapeHtml(a.type)}</td>
        <td class="num">${money(a.amount)}</td>
        <td>${escapeHtml(a.reason)}</td>
        <td><button class="btn ghost small" data-remove-adj="${a.id}">Remove</button></td>
      </tr>`).join('') : `<tr><td colspan="6" class="muted">No adjustments for ${escapeHtml(year)}.</td></tr>`;
    tbody.querySelectorAll('[data-remove-adj]').forEach(btn => btn.addEventListener('click', async () => {
      const reason = prompt('Reason for removing this adjustment? (required, kept in audit log)');
      if (!reason) return;
      try {
        await window.api.adjustments.remove(Number(btn.dataset.removeAdj), reason);
        showToast('Adjustment removed');
        await loadAdjustments();
      } catch (err) { showError(err); }
    }));
  } catch (err) { showError(err); }
}

async function searchAdjStudents(query) {
  const q = query.trim();
  const box = $('adj-student-results');
  if (!q) { box.classList.remove('show'); return; }
  try {
    const students = await window.api.students.list({ query: q, includeInactive: false });
    box.innerHTML = students.slice(0, 8).map(s => `
      <div class="result-item" data-id="${s.id}">
        <div class="result-title">${escapeHtml(s.name)} <span class="muted">(${escapeHtml(s.admission_no)})</span></div>
        <div class="result-sub">${escapeHtml(s.class_name || 'No class')}</div>
      </div>`).join('') || `<div class="result-item"><div class="result-title">No student found</div></div>`;
    box.classList.add('show');
    box.querySelectorAll('.result-item[data-id]').forEach(el => el.addEventListener('click', () => {
      const s = students.find(x => x.id === Number(el.dataset.id));
      if (!s) return;
      state.selectedAdjStudent = s;
      $('adj-selected-student').classList.remove('muted');
      $('adj-selected-student').innerHTML = `<strong>${escapeHtml(s.name)}</strong> <span class="muted">(${escapeHtml(s.admission_no)}) - ${escapeHtml(s.class_name || '')}</span>`;
      $('adj-student-search').value = `${s.name} (${s.admission_no})`;
      box.classList.remove('show');
    }));
  } catch (err) { showError(err); }
}

async function saveAdjustment() {
  try {
    if (!state.selectedAdjStudent) throw new Error('Select a student first');
    const amount = Number($('adj-amount').value);
    if (!(amount > 0)) throw new Error('Enter a valid amount');
    const reason = $('adj-reason').value.trim();
    if (!reason) throw new Error('Reason is required');
    await window.api.adjustments.create({
      student_id: state.selectedAdjStudent.id,
      academic_year: $('adj-year').value.trim() || state.settings.academic_year,
      term: Number($('adj-term').value),
      type: $('adj-type').value,
      amount,
      reason,
      created_by: state.settings.clerk_name || 'Accounts Clerk',
    });
    $('adj-amount').value = '';
    $('adj-reason').value = '';
    showToast('Adjustment saved');
    await loadAdjustments();
    if (state.selectedStudentId) refreshStudentBalance();
  } catch (err) { showError(err); }
}

function setupAdjustments() {
  $('adj-student-search').addEventListener('input', (e) => searchAdjStudents(e.target.value));
  $('btn-save-adjustment').addEventListener('click', saveAdjustment);
  $('btn-refresh-adjustments').addEventListener('click', loadAdjustments);
}

/* Capitation */
async function loadCapitation() {
  try {
    const year = state.settings.academic_year || String(new Date().getFullYear());
    $('cap-year').value = year;
    if (!$('cap-date').value) $('cap-date').value = todayStr();
    const data = await window.api.capitation.list({ academicYear: year });
    $('cap-expected').textContent = money(data.expected);
    $('cap-expected-meta').textContent = `${data.students} active student(s) x ${money(data.rate)}`;
    $('cap-received').textContent = money(data.received);
    $('cap-outstanding').textContent = money(Math.max(0, data.expected - data.received));
    $('cap-rate').textContent = money(data.rate);
    $('cap-rate-input').value = data.rate;
    const tbody = $('capitation-table').querySelector('tbody');
    tbody.innerHTML = data.rows.length ? data.rows.map(c => `
      <tr>
        <td>${fmtDate(c.received_at)}</td>
        <td>Term ${c.term}</td>
        <td class="num">${money(c.amount)}</td>
        <td>${escapeHtml(c.reference || '')}</td>
        <td><button class="btn ghost small" data-remove-cap="${c.id}">Remove</button></td>
      </tr>`).join('') : `<tr><td colspan="5" class="muted">No capitation recorded for ${escapeHtml(year)}.</td></tr>`;
    tbody.querySelectorAll('[data-remove-cap]').forEach(btn => btn.addEventListener('click', async () => {
      const reason = prompt('Reason for removing this capitation entry? (required, kept in audit log)');
      if (!reason) return;
      try {
        await window.api.capitation.remove(Number(btn.dataset.removeCap), reason);
        showToast('Capitation entry removed');
        await loadCapitation();
      } catch (err) { showError(err); }
    }));
  } catch (err) { showError(err); }
}

async function saveCapitation() {
  try {
    const amount = Number($('cap-amount').value);
    if (!(amount > 0)) throw new Error('Enter a valid amount');
    const dateVal = $('cap-date').value || todayStr();
    await window.api.capitation.create({
      academic_year: $('cap-year').value.trim() || state.settings.academic_year,
      term: Number($('cap-term').value),
      amount,
      received_at: new Date(dateVal + 'T' + new Date().toTimeString().slice(0, 8)).toISOString(),
      reference: $('cap-ref').value.trim(),
      note: $('cap-note').value.trim(),
      created_by: state.settings.clerk_name || 'Accounts Clerk',
    });
    $('cap-amount').value = '';
    $('cap-ref').value = '';
    $('cap-note').value = '';
    showToast('Capitation saved');
    await loadCapitation();
  } catch (err) { showError(err); }
}

async function saveCapitationRate() {
  try {
    const rate = Number($('cap-rate-input').value);
    if (!(rate >= 0)) throw new Error('Enter a valid rate');
    await window.api.settings.set('capitation_rate_per_student', String(rate));
    await loadSettings();
    await loadCapitation();
    showToast('Capitation rate saved');
  } catch (err) { showError(err); }
}

function setupCapitation() {
  $('btn-save-capitation').addEventListener('click', saveCapitation);
  $('btn-refresh-capitation').addEventListener('click', loadCapitation);
  $('btn-save-cap-rate').addEventListener('click', saveCapitationRate);
}

/* Audit log */
async function loadAudit() {
  try {
    const rows = await window.api.audit.list({
      limit: 300,
      action: $('audit-action').value.trim(),
      entityType: $('audit-entity').value,
      date: $('audit-date').value,
    });
    const tbody = $('audit-table').querySelector('tbody');
    tbody.innerHTML = rows.length ? rows.map(a => `
      <tr>
        <td>${fmtDateTime(a.created_at)}</td>
        <td>${escapeHtml(a.action)}</td>
        <td>${escapeHtml(a.entity_type)}</td>
        <td>${a.entity_id ?? ''}</td>
        <td>${escapeHtml(a.reason || '')}</td>
        <td class="tiny" title="${escapeHtml(a.details_json || '')}">${escapeHtml((a.details_json || '').slice(0, 80))}</td>
      </tr>`).join('') : `<tr><td colspan="6" class="muted">No audit entries match.</td></tr>`;
  } catch (err) { showError(err); }
}

function setupAudit() {
  $('btn-run-audit').addEventListener('click', loadAudit);
}

/* Settings actions */
function setupSettings() {
  $('btn-save-settings').addEventListener('click', saveSettings);
  $('btn-change-pin').addEventListener('click', async () => {
    try {
      await window.api.auth.changePin($('set-old-pin').value, $('set-new-pin').value);
      $('set-old-pin').value = ''; $('set-new-pin').value = '';
      $('pin-msg').textContent = 'PIN changed.';
      showToast('PIN changed');
    } catch (err) { $('pin-msg').textContent = err.message; showError(err); }
  });
  $('btn-ft-split').addEventListener('click', split503020);
  $('btn-save-template').addEventListener('click', saveTemplate);
  $('btn-new-template').addEventListener('click', clearTemplateForm);
  $('btn-backup-now').addEventListener('click', async () => {
    try {
      const res = await window.api.backup.toFolder();
      if (!res.canceled) { showToast('Backup saved'); $('backup-status').textContent = `Last backup: ${fmtDateTime(new Date().toISOString())} (${res.path})`; await loadSettings(); }
    } catch (err) { showError(err); }
  });
  $('btn-restore-backup').addEventListener('click', async () => {
    try { await window.api.backup.restore(); } catch (err) { showError(err); }
  });
}

/* Wire up */
function setupPayments() {
  $('pay-mode').addEventListener('change', () => { toggleMpesaField(); });
  $('pay-student-search').addEventListener('input', (e) => searchPaymentStudents(e.target.value));
  $('pay-amount').addEventListener('input', updatePaymentPreview);
  $('pay-term').addEventListener('change', updatePaymentPreview);
  $('pay-year').addEventListener('input', updatePaymentPreview);
  $('btn-save-payment').addEventListener('click', savePayment);
  $('btn-clear-payment').addEventListener('click', () => {
    setPaymentStudent(null);
    $('pay-amount').value = ''; $('pay-mpesa').value=''; $('pay-ref').value=''; $('pay-note').value=''; $('pay-msg').textContent='';
  });
  $('btn-print-receipt').addEventListener('click', printReceipt);
}

function setupExpenses() {
  $('btn-save-expense').addEventListener('click', saveExpense);
  $('btn-refresh-expenses').addEventListener('click', loadExpenses);
  $('exp-date').value = todayStr();
}

function setupCashbook() {
  $('cb-date').value = todayStr();
  $('btn-cb-load').addEventListener('click', loadCashbook);
  $('btn-cb-print').addEventListener('click', printCashbook);
  $('btn-save-cash-count').addEventListener('click', saveCashCount);
}

function setupReports() {
  $('report-date').value = todayStr();
  $('btn-run-report').addEventListener('click', runReport);
  $('btn-print-report').addEventListener('click', printReport);
}

async function init() {
  setupNav();
  setupStudents();
  setupPayments();
  setupExpenses();
  setupCashbook();
  setupReports();
  setupAdjustments();
  setupCapitation();
  setupAudit();
  setupSettings();

  await loadSettings();
  await initLicenseGate();
  await initAuth();
  await loadTemplates();
  refreshPaymentDefaults();
  loadExpenseCategories();
  $('exp-date').value = todayStr();
  $('report-date').value = todayStr();
  $('cb-date').value = todayStr();
  await loadDashboard();
}

window.addEventListener('DOMContentLoaded', () => {
  init().catch(showError);
});
