# School Accounts

Offline desktop ledger for a Kenyan high school accounts clerk.

Built with **Electron + SQLite** (local `better-sqlite3` database).

## What it does (MVP)
- Student records (admission no, name, class/grade, day/boarding, pathway)
- Fee templates with Kenya term split support (**50:30:20**)
- Record fee payments (Cash / M-Pesa / Bank), auto balance, printable receipt
- Record expenses (cashbook money-out)
- Cashbook view (money in/out by day) with void support
- Reports: arrears, cleared students, collections, expenses, student statement
- Local PIN lock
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

## Build Windows .exe
On Windows (or a configured build environment):
```bash
npm run dist:win
```
This produces an installer in `dist/`.

## Data storage
- Database: Electron app data folder (`school-accounts.db`)
- Auto backups: app data `backups/` folder
- Manual backup: choose any folder (e.g. flash drive)

## Notes
- This is an MVP foundation. Next improvements: Excel import UI polish, fee vote-head breakdown, government capitation tracking, end-of-day cash count, richer audit log screen.
