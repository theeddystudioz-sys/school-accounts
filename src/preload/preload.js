const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

contextBridge.exposeInMainWorld('api', {
  app: {
    getInfo: () => invoke('app:getInfo'),
  },
  settings: {
    getAll: () => invoke('settings:getAll'),
    set: (key, value) => invoke('settings:set', { key, value }),
    setMany: (entries) => invoke('settings:setMany', entries),
  },
  auth: {
    hasPin: () => invoke('auth:hasPin'),
    setPin: (pin) => invoke('auth:setPin', { pin }),
    verifyPin: (pin) => invoke('auth:verifyPin', { pin }),
    changePin: (oldPin, newPin) => invoke('auth:changePin', { oldPin, newPin }),
  },
  license: {
    status: () => invoke('license:status'),
    activate: (code) => invoke('license:activate', { code }),
  },
  students: {
    list: (opts) => invoke('students:list', opts || {}),
    get: (id) => invoke('students:get', { id }),
    create: (student) => invoke('students:create', student),
    update: (student) => invoke('students:update', student),
    balance: (opts) => invoke('students:balance', opts),
    importMany: (rows) => invoke('students:importMany', rows),
  },
  feeTemplates: {
    list: () => invoke('feeTemplates:list'),
    save: (t) => invoke('feeTemplates:save', t),
    applyToStudent: (opts) => invoke('feeTemplates:applyToStudent', opts),
  },
  payments: {
    list: (opts) => invoke('payments:list', opts || {}),
    create: (payload) => invoke('payments:create', payload),
    void: (paymentId, reason) => invoke('payments:void', { paymentId, reason }),
  },
  expenses: {
    list: (opts) => invoke('expenses:list', opts || {}),
    create: (payload) => invoke('expenses:create', payload),
    void: (expenseId, reason) => invoke('expenses:void', { expenseId, reason }),
  },
  adjustments: {
    list: (opts) => invoke('adjustments:list', opts || {}),
    create: (payload) => invoke('adjustments:create', payload),
    remove: (adjustmentId, reason) => invoke('adjustments:remove', { adjustmentId, reason }),
  },
  capitation: {
    list: (opts) => invoke('capitation:list', opts || {}),
    create: (payload) => invoke('capitation:create', payload),
    remove: (capitationId, reason) => invoke('capitation:remove', { capitationId, reason }),
  },
  cashbook: {
    day: (opts) => invoke('cashbook:day', opts || {}),
  },
  cashCount: {
    expected: (opts) => invoke('cashCount:expected', opts || {}),
    save: (payload) => invoke('cashCount:save', payload),
    list: (opts) => invoke('cashCount:list', opts || {}),
  },
  audit: {
    list: (opts) => invoke('audit:list', opts || {}),
  },
  dashboard: {
    today: (opts) => invoke('dashboard:today', opts || {}),
  },
  reports: {
    arrears: (opts) => invoke('reports:arrears', opts || {}),
    collections: (opts) => invoke('reports:collections', opts || {}),
    expenses: (opts) => invoke('reports:expenses', opts || {}),
    studentStatement: (opts) => invoke('reports:studentStatement', opts || {}),
  },
  backup: {
    toFolder: () => invoke('backup:toFolder'),
    restore: () => invoke('backup:restore'),
  },
});
