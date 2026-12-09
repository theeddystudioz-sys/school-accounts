# School Accounts

Offline desktop ledger for a Kenyan high school accounts clerk.

Built with **Electron + SQLite** (local `better-sqlite3` database).

## What it does (MVP)
- Student records (admission no, name, class/grade, day/boarding, pathway)
- Fee templates with Kenya term split support (**50:30:20**)
- Record fee payments (Cash / M-Pesa / Bank), auto balance, printable receipt
- Record expenses (cashbook money-out)
- Cashbook view (money in/out by day) with void support
- Adjustments (waivers, discounts, bursaries) per student/term
- Capitation tracking (government funds expected vs received)
- End-of-day cash count with variance
- Audit log viewer (every recorded action)
- Reports: arrears, cleared students, collections, expenses, student statement
- Local PIN lock (salted PBKDF2 hash)
- Backup to folder/flash drive and restore (auto-backup on close)

## Run (development)
```bash
npm install
npm start
```

> Note: `better-sqlite3` is a native module. If Electron fails to load it, rebuild it for Electron:
```bash
npx electron-builder install-app-deps
```

If `npm install` fails while compiling `better-sqlite3` (e.g. no C++ build tools), install without scripts and rebuild for Electron:
```bash
npm install --ignore-scripts
npx electron-builder install-app-deps
node node_modules/electron/install.js
```

## Run tests
```bash
npm test
```
Tests run inside Electron (`electron test/run.js`) because the native SQLite module is built for Electron's ABI.

## Build Windows .exe
On Windows (or a configured build environment):
```bash
npm run dist:win
```
This produces an installer in `dist/` (e.g. `School-Accounts-Setup-1.0.0.exe`).

## Install (Windows)
Run the installer from `dist/` and follow the wizard. It creates desktop and
start-menu shortcuts. Your data lives in Electron's app-data folder and is kept
across app updates; use **Settings → Backup** to move it to another machine.

## Licensing (offline activation)
This build is device-bound. On first launch the app shows a **device code**.
Send it to the seller after purchase; they return an **activation code**, which
is pasted once. Licenses are Ed25519-signed and verified fully offline.

Seller tooling (never shipped with the app):
- `tools/license-private.pem` - the signing key. Keep it safe and backed up; never commit or share it.
- `node tools/issue-license.js --device XXXX-XXXX-XXXX --school "School Name"` - prints the activation code.

## Data storage
- Database: Electron app data folder (`school-accounts.db`)
- Auto backups: app data `backups/` folder
- Manual backup: choose any folder (e.g. flash drive)

## Notes
- This is an MVP foundation. Next improvements: fee vote-head breakdown and Excel (.xlsx) import support.
