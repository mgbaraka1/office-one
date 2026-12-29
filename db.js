// ─────────────────────────────────────────────────────────────────────────────
// Data layer — embedded SQLite (zero-config, self-contained)
//
// Uses Node's built-in `node:sqlite` module, which ships *inside* Electron
// (Electron 45 bundles Node 24). That means:
//   • no external database engine to install (no Postgres/MySQL/etc.)
//   • no native module to compile or rebuild — nothing to `npm install` beyond
//     Electron itself
//   • the database file is created automatically on first run
//   • schema + seed data are applied in code at startup
// So a fresh clone "just works": install dependencies, run, done.
//
// One SQLite file holds everything: `cooperation-tools.db` in the app's
// userData folder. On the very first run we transparently import any pre-existing
// JSON data files (from older versions of the app) into the database, WITHOUT
// touching or deleting them — they stay on disk as an untouched safety backup.
// ─────────────────────────────────────────────────────────────────────────────

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs   = require('node:fs');
const crypto = require('node:crypto');
// Lifecycle rules shared with the renderer — see renderer/workflows.js.
const WORKFLOWS = require('./renderer/workflows');
const { OUTS_STATEMENT: OUTS_ST, PFM_ITEM, KNOWLEDGE_ITEM } = WORKFLOWS;
const outsCan = (s, action) => WORKFLOWS.can(OUTS_ST, s.status, action);

// ── Lookup catalog categories (see migration 003) ────────────────────────────
// Every bounded category/type/status field is normalized into the `lookup_codes`
// table under one of these category discriminators. The renderer fetches options
// per-category and stores a stable `code` (logic fields) or display `label`
// (company/system/activity) — never a hardcoded string.
const LOOKUP_CATEGORIES = ['COMPANY', 'SYSTEM', 'ACTIVITY_TYPE', 'TIME_TYPE', 'ENTRY_STATUS', 'CURRENCY', 'BILLING_CYCLE', 'PROJECT_STATUS', 'COMPANY_DOCUMENT_CATEGORY', 'TEMPLATE_CATEGORY', 'KNOWLEDGE_TYPE', 'DEPARTMENT', 'TASK_SOURCE_TYPE', 'SERVER_ROLE', 'PFM_STATUS', 'INFRA_TYPE'];

let db;          // DatabaseSync instance
let userDataDir; // resolved userData folder (backups, db file)
let dbWasNew = false; // true when openConnection created the file this run

// Run a set of writes inside a single transaction (atomic + crash-safe).
// Reentrant: nested tx() calls join the outermost transaction (SQLite has no
// nested BEGIN), so e.g. migration can wrap several saveX() calls as one unit.
// Returns fn()'s value, so a write helper can hand back the row it created.
let txDepth = 0;
function tx(fn) {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { txDepth--; }
}

// Parse JSON text read out of a TEXT column, returning `fallback` (never throwing)
// on any malformed/empty value. Every JSON column read funnels through here.
function safeParse(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// Resolve a path and prove it stays inside the expected root. Renderer-controlled
// lookup codes and database metadata must never escape userData.
function resolveInside(root, ...parts) {
  const base = path.resolve(root);
  const candidate = path.resolve(base, ...parts.map(p => String(p ?? '')));
  const rel = path.relative(base, candidate);
  if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) {
    throw new Error('Resolved path is outside the allowed data directory');
  }
  return candidate;
}

function resolveStoredPath(relativePath) {
  if (!relativePath || path.isAbsolute(String(relativePath))) throw new Error('Invalid stored file path');
  return resolveInside(userDataDir, relativePath);
}

// ── Typed key/value stores (replaced the single generic `meta` table) ─────────
//   app_settings  — shared application config that should travel with the data
//                   (lookups, default subscription currency)
//   machine_prefs — state tied to THIS machine, never to the data (window bounds)
function kvGet(table, key) {
  const row = db.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key);
  return row ? row.value : undefined;
}
function kvSet(table, key, value) {
  db.prepare(`INSERT INTO ${table}(key, value) VALUES(?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}
// `app_settings` has no app-layer caller today — the migrations that seed it
// read and write the table directly. This pair stays so all three K/V scopes
// (app / machine / user) are reachable the same way; see CONTRIBUTING.md.
// eslint-disable-next-line no-unused-vars
const appGet = (key) => kvGet('app_settings', key);
// eslint-disable-next-line no-unused-vars
const appSet = (key, value) => kvSet('app_settings', key, value);
const machineGet = (key) => kvGet('machine_prefs', key);
const machineSet = (key, value) => kvSet('machine_prefs', key, value);
function userGet(userId, key) {
  const row = db.prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?').get(userId, key);
  return row ? row.value : undefined;
}
function userSet(userId, key, value) {
  db.prepare(`INSERT INTO user_settings(user_id, key, value) VALUES(?, ?, ?)
              ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value`).run(userId, key, value);
}

// ── Lookup catalog cache (normalized categories) ──────────────────────────────
// An in-memory snapshot of `lookup_codes`, rebuilt lazily and invalidated on edit.
// Used to resolve a category value → its id on WRITE (accepting either the stable
// `code` or the display `label`), and an id → its code/label on READ.
let lkCache = null;
function lkBuild() {
  const rows = db.prepare(
    'SELECT id, category, code, label, name_en, name_ar, sort_order, is_active FROM lookup_codes ORDER BY category, sort_order, id'
  ).all();
  const byCat = {}, idTo = new Map(), valToId = new Map();
  for (const r of rows) {
    if (!byCat[r.category]) byCat[r.category] = [];
    byCat[r.category].push(r);
    idTo.set(r.id, r);
    valToId.set(r.category + '|' + r.code, r.id);
    // a display label resolves too (company/system rows round-trip by label)
    if (!valToId.has(r.category + '|' + r.label)) valToId.set(r.category + '|' + r.label, r.id);
    if (r.name_en && !valToId.has(r.category + '|' + r.name_en)) valToId.set(r.category + '|' + r.name_en, r.id);
    if (r.name_ar && !valToId.has(r.category + '|' + r.name_ar)) valToId.set(r.category + '|' + r.name_ar, r.id);
  }
  lkCache = { byCat, idTo, valToId };
}
function lk() {
  if (!lkCache) lkBuild();
  return lkCache;
}
function lkInvalidate() { lkCache = null; }
// value may be a stable code OR a display label; '' / null → null (unset).
function lkId(category, value) {
  if (value == null || value === '') return null;
  return lk().valToId.get(category + '|' + value) ?? null;
}
function lkCode(id)  { const r = id == null ? null : lk().idTo.get(id); return r ? r.code  : ''; }
function lkLabel(id) { const r = id == null ? null : lk().idTo.get(id); return r ? r.label : ''; }
function companyProfileFields(id) {
  const r = id == null ? null : lk().idTo.get(Number(id));
  if (r?.category !== 'COMPANY') return { companyCode: '', companyNameEn: '', companyNameAr: '' };
  return { companyCode: r.code || '', companyNameEn: r.name_en || r.label || '', companyNameAr: r.name_ar || '' };
}
// True if `id` is a real lookup row in the given category — used to validate FK ids
// arriving from the renderer (companies multi-select, project system) before storing.
function isLookupId(category, id) {
  if (id == null || id === '') return false;
  const r = lk().idTo.get(Number(id));
  return !!(r && r.category === category);
}
// True if `id` is a lookup row that is still active (not soft-disabled). Lets a
// mapper tell a live value from a retired one — e.g. client_servers.role_id
// pointing at one of migration 038's soft-disabled nullN placeholders.
function isLookupActive(id) {
  if (id == null || id === '') return false;
  const r = lk().idTo.get(Number(id));
  return !!r?.is_active;
}
function slugCode(s) {
  const normalized = String(s).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return normalized.replace(/^_/, '').replace(/_$/, '') || 'NA';
}
function uniqueCode(category, base) {
  const exists = db.prepare('SELECT 1 FROM lookup_codes WHERE category = ? AND code = ?');
  let code = base, i = 2;
  while (exists.get(category, code)) code = base + '_' + (i++);
  return code;
}

// ── Boot sequence ─────────────────────────────────────────────────────────────
// Boot is three explicit, sequential steps (called in order from main.js):
//   1. openConnection(dir) — open/create the file, apply connection PRAGMAs
//   2. applyMigrations()   — bring the schema up to the latest version
//   3. runMaintenance()    — best-effort upkeep (backup rotation, dead-table sweep)
// They are deliberately separate so each can fail/log independently and so the
// boot order is obvious at the call site rather than buried inside one function.

// A function, not a snapshot: `db` is reassigned by openConnection()/close(),
// and callers must always re-resolve through here rather than caching the
// returned value.
function getConnection() { return db; }

// The database filename is frozen at `cooperation-tools.db` and must stay that
// way through the Office ONE rebrand — it is the file every existing install,
// every rotating snapshot and every Full Backup manifest already names.
const DB_FILENAME = 'cooperation-tools.db';

// Everything under the userData directory that belongs to the APP rather than
// to Chromium. Chromium's own Cache/, GPUCache/, Local Storage/ and friends are
// disposable and must never be carried between installs — copying a stale cache
// across is how a rebranded build inherits a corrupt one. The one-time rename
// carry-over below copies exactly this list, so a new upload root is declared
// right next to the code that creates it.
const USER_DATA_ENTRIES = [
  DB_FILENAME, DB_FILENAME + '-wal', DB_FILENAME + '-shm',
  'backups', 'projects', 'company_documents', 'knowledge_hub', 'project_finance',
  'pre-migration-backup', 'pre-restore-backup', 'pre-full-restore-backup',
  'pre-encryption-backup',
];

// Chromium's own file, and the one exception to "we carry only our own entries".
//
// `safeStorage` does not encrypt with DPAPI directly: it encrypts with an
// AES-256-GCM key that Chromium keeps, DPAPI-wrapped, in `Local State` INSIDE
// the userData folder. So this file is not a disposable cache — it is the only
// key that can open every `enc:v1:` credential in the database sitting beside
// it. Leave it behind and Electron mints a fresh key on first launch, and every
// stored VPN, server and internal-system password becomes undecryptable while
// looking perfectly intact.
//
// That is not hypothetical: it is exactly what the 2026-08-25 rename did to the
// first install that took it, and it cost 73 credentials until the old file was
// copied over by hand.
//
// Carried only onto a destination that has no `Local State` of its own — see
// carryOverLegacyUserData(), which refuses outright once the destination holds a
// database. Overwriting a key that is already in use would cause the very
// failure this exists to prevent.
const USER_DATA_KEY_ENTRY = 'Local State';

// One-time carry-over for the 2026-08-25 rename of package.json's `name` from
// `timesheet` to `office-one`. Electron derives the per-user data folder from
// that name, so the rename moves the directory it hands us — without this an
// existing install boots into an empty folder and looks like a fresh one, while
// its real database sits untouched next door.
//
// Lives here rather than in main.js so it is exercisable under plain Node (see
// test/userdata-carryover-smoke.js) and so it sits beside USER_DATA_ENTRIES and
// the code that creates those directories. main.js owns only the Electron half
// — resolving the two paths and deciding whether an override suppresses it.
//
// COPIES, never moves: the legacy folder is left exactly as it was, so it is
// both an automatic pre-rebrand recovery point and a working rollback target for
// an older build. Refuses rather than merges when the destination already holds
// a database, which is what makes it idempotent and safe to call on every boot.
function carryOverLegacyUserData(currentDir, legacyDir) {
  if (!currentDir || !legacyDir) return { ok: false, reason: 'missing-path', copied: [] };
  const same = path.resolve(currentDir).toLowerCase() === path.resolve(legacyDir).toLowerCase();
  if (same)                                                    return { ok: false, reason: 'same-directory',       copied: [] };
  if (!fs.existsSync(path.join(legacyDir, DB_FILENAME)))       return { ok: false, reason: 'no-legacy-data',      copied: [] };
  if (fs.existsSync(path.join(currentDir, DB_FILENAME)))       return { ok: false, reason: 'already-carried-over', copied: [] };

  fs.mkdirSync(currentDir, { recursive: true });
  const copied = [];
  for (const entry of USER_DATA_ENTRIES) {
    const from = path.join(legacyDir, entry);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(currentDir, entry), { recursive: true, force: false, errorOnExist: false });
    copied.push(entry);
  }

  // The credential key travels with the credentials it opens — see
  // USER_DATA_KEY_ENTRY. Never overwrites: if this profile already has a
  // `Local State`, Electron has already minted a key here and something may
  // already be encrypted under it, so the legacy one is left alone and the
  // mismatch is reported instead of silently swapped.
  const keyFrom = path.join(legacyDir, USER_DATA_KEY_ENTRY);
  const keyTo = path.join(currentDir, USER_DATA_KEY_ENTRY);
  if (fs.existsSync(keyFrom) && !fs.existsSync(keyTo)) {
    fs.copyFileSync(keyFrom, keyTo);
    copied.push(USER_DATA_KEY_ENTRY);
  }
  return { ok: true, reason: 'copied', copied, carriedKey: copied.includes(USER_DATA_KEY_ENTRY) };
}

// Step 1 — open (or create) the database file and apply connection-level PRAGMAs.
function openConnection(dir) {
  userDataDir = dir;
  const file = path.join(dir, DB_FILENAME);
  dbWasNew = !fs.existsSync(file);

  db = new DatabaseSync(file);            // auto-creates the file if missing
  db.exec('PRAGMA journal_mode = WAL');   // crash-safe writes
  db.exec('PRAGMA synchronous = NORMAL'); // WAL-recommended: durable + fast (only the
                                          //   last txn is at risk on power loss, never corruption)
  db.exec('PRAGMA busy_timeout = 5000');  // wait up to 5s on a lock (backup/PDF window) instead
                                          //   of throwing SQLITE_BUSY
  db.exec('PRAGMA foreign_keys = ON');    // enforce FK constraints on every connection
}

// Step 2 — run every pending versioned migration, in order, exactly once.
// Each migration file in ./migrations exports { version, name, up(db) } and is
// recorded in `schema_migrations` once applied. By default a migration runs
// inside a single transaction; a migration may set `manualTransaction: true` to
// manage its own transaction/PRAGMA sequencing (needed for table rebuilds where
// `PRAGMA foreign_keys` must toggle outside a transaction). A migration marked
// `destructive: true` receives a full snapshot before it runs on an existing DB.
function applyMigrations() {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
             version    INTEGER PRIMARY KEY,
             name       TEXT NOT NULL,
             applied_at TEXT NOT NULL
           );`);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version)
  );

  const dir = path.join(__dirname, 'migrations');
  const migrations = fs.readdirSync(dir)
    .filter(f => /^\d{3}_.*\.js$/.test(f))
    .map(f => require(path.join(dir, f)))
    .sort((a, b) => a.version - b.version);

  const record = db.prepare(
    'INSERT INTO schema_migrations(version, name, applied_at) VALUES(?, ?, ?)'
  );

  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    if (m.destructive && !dbWasNew) {
      const dir = path.join(userDataDir, 'pre-migration-backup');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backup(path.join(dir, `cooperation-tools-PRE-MIGRATION-${m.version}-${stamp}.db`));
    }
    // A migration that moves stored files (074) needs the data folder; the
    // rest ignore the second argument.
    const run = () => { m.up(db, { userDataDir }); record.run(m.version, m.name, new Date().toISOString()); };
    if (m.manualTransaction) run();   // migration owns its own tx/PRAGMA sequencing
    else tx(run);
  }
}

// Step 3 — best-effort housekeeping. Never throws; never blocks boot.
function runMaintenance() {
  // Security maintenance must precede every automatic snapshot. A database
  // that first gained safeStorage after migration 032 may still contain
  // pending plaintext values; rotating before this pass would preserve them.
  try {
    encryptAllPendingCredentials();
    sanitizeLegacyCredentialBackups();
  }
  catch (err) { console.error('[security] credential maintenance failed:', String(err?.message || err)); }
  const backup = !dbWasNew ? rotateBackups() : { ok: true, skipped: true };
  const projectIds = sweepOrphanProjectFiles();        // drop file folders for projects that no longer exist
  const companyDocumentIds = sweepOrphanCompanyDocumentFiles(); // same, for company_documents/{id}/ folders
  const knowledgeItemIds = sweepOrphanKnowledgeFiles();
  let pfmPurged = null;
  try { pfmPurged = purgeDeletedPfmRecords(); }
  catch (err) { console.error('[maintenance] pfm purge failed:', String(err?.message || err)); }
  const pfmFiles = sweepOrphanPfmFiles(); // after the purge, so purged rows' bytes go too
  let infrastructurePurged = null;
  try { infrastructurePurged = purgeDeletedInfrastructureEntries(); }
  catch (err) { console.error('[maintenance] infrastructure purge failed:', String(err?.message || err)); }
  let outsPurged = null;
  try { outsPurged = purgeDeletedOutsRecords(); }
  catch (err) { console.error('[maintenance] outsource purge failed:', String(err?.message || err)); }
  _lastOrphanSweepReport = { projectIds, companyDocumentIds, knowledgeItemIds, pfmPurged, pfmFiles, outsPurged, infrastructurePurged, backup, ranAt: new Date().toISOString() };
  return _lastOrphanSweepReport;
}
// A lookup with no access rows is global. Once any access row exists it is
// private and only the listed users may resolve or select it.
function canAccessLookup(userId, id) {
  if (id == null || id === '') return false;
  const restricted = db.prepare('SELECT 1 FROM lookup_code_user_access WHERE lookup_id = ? LIMIT 1').get(Number(id));
  if (!restricted) return true;
  if (userId == null) return false;
  return !!db.prepare('SELECT 1 FROM lookup_code_user_access WHERE lookup_id = ? AND user_id = ?').get(Number(id), Number(userId));
}
function lkIdForUser(userId, category, value) {
  const id = lkId(category, value);
  return id != null && canAccessLookup(userId, id) ? id : null;
}

// Safety net for the deferred file purge: remove any projects/{id}/ folder whose
// project row no longer exists (e.g. a delete whose undo window lapsed while the
// app was closed). Runs once at boot, after backups. Best-effort; never throws.
// Milestone 6 — the sweeps below used to run silently (no return value, no
// record of what they found). Each now returns the list of removed folder
// names, and runMaintenance() stashes both lists here so the Settings ->
// Maintenance tab can show what the most recent boot's sweep actually did,
// instead of it only ever happening invisibly. In-memory only (resets each
// process launch) — a sweep's result is only meaningful for "what happened
// this boot", and by the time it's viewed the orphans are already gone, so
// there's nothing left to persist or re-scan.
let _lastOrphanSweepReport = { projectIds: [], companyDocumentIds: [], knowledgeItemIds: [], backup: null, ranAt: null };
function getOrphanSweepReport() { return _lastOrphanSweepReport; }

function sweepOrphanProjectFiles() {
  const removed = [];
  try {
    const root = projectsRootDir();
    if (!fs.existsSync(root)) return removed;
    const live = new Set(db.prepare('SELECT id FROM projects').all().map(r => String(r.id)));
    for (const name of fs.readdirSync(root)) {
      if (/^\d+$/.test(name) && !live.has(name)) {
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        removed.push(name);
      }
    }
  } catch { /* non-critical */ }
  return removed;
}

// Same safety net as sweepOrphanProjectFiles, for company_documents/{id}/ folders.
function sweepOrphanCompanyDocumentFiles() {
  const removed = [];
  try {
    const root = companyDocumentsRootDir();
    if (!fs.existsSync(root)) return removed;
    const live = new Set(db.prepare('SELECT id FROM company_documents').all().map(r => String(r.id)));
    for (const name of fs.readdirSync(root)) {
      if (/^\d+$/.test(name) && !live.has(name)) {
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        removed.push(name);
      }
    }
  } catch { /* non-critical */ }
  return removed;
}

// Snapshot the current DB into <userData>/backups/, keeping the newest `keep`.
// Best-effort: never blocks startup if it fails.
function rotateBackups(keep = 5) {
  try {
    const dir = path.join(userDataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(dbPath(), path.join(dir, `cooperation-tools-${stamp}.db`));
    const files = fs.readdirSync(dir)
      .filter(f => /^cooperation-tools-.*\.db$/.test(f))
      .map(f => ({ name: f, mtimeMs: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => a.mtimeMs - b.mtimeMs)   // oldest first, by actual mtime — not filename text
      .map(f => f.name);
    while (files.length > keep) fs.rmSync(path.join(dir, files.shift()), { force: true });
    return { ok: true };
  } catch (err) {
    const error = String(err?.message || err);
    console.error('[backup] automatic rotation failed:', error);
    return { ok: false, error };
  }
}

// Project & Finance is two folder levels deep, so a live item can still hold
// a dead version folder or a stray file. Removes, in order: item folders with
// no item row, version folders with no version row under that item, and files
// no pfm_version_files row points at. Returns the removed relative names.
function sweepOrphanPfmFiles() {
  const removed = [];
  try {
    const root = pfmRootDir();
    if (!fs.existsSync(root)) return removed;
    const items = new Set(db.prepare('SELECT id FROM pfm_items').all().map(r => String(r.id)));
    const versionItem = new Map(db.prepare('SELECT id, item_id FROM pfm_versions').all().map(r => [String(r.id), String(r.item_id)]));
    const known = new Set(db.prepare('SELECT file_path FROM pfm_version_files').all().map(r => path.normalize(r.file_path)));
    const stageKnown = new Set(db.prepare('SELECT file_path FROM pfm_stage_files').all().map(r => path.normalize(r.file_path)));
    for (const itemName of fs.readdirSync(root)) {
      if (!/^\d+$/.test(itemName)) continue;
      const itemDir = path.join(root, itemName);
      if (!items.has(itemName)) { fs.rmSync(itemDir, { recursive: true, force: true }); removed.push(itemName); continue; }
      for (const versionName of fs.readdirSync(itemDir)) {
        if (versionName === 'stages') { removed.push(...sweepOrphanPfmStageFiles(root, itemName, stageKnown)); continue; }
        if (!/^\d+$/.test(versionName)) continue;
        const versionDir = path.join(itemDir, versionName);
        if (versionItem.get(versionName) !== itemName) {
          fs.rmSync(versionDir, { recursive: true, force: true }); removed.push(`${itemName}/${versionName}`); continue;
        }
        for (const fileName of fs.readdirSync(versionDir)) {
          if (known.has(path.normalize(path.join('project_finance', itemName, versionName, fileName)))) continue;
          fs.rmSync(path.join(versionDir, fileName), { recursive: true, force: true });
          removed.push(`${itemName}/${versionName}/${fileName}`);
        }
      }
    }
  } catch { /* non-critical */ }
  return removed;
}
// A live item's stages/{statusId}/ folder: drops every file no
// pfm_stage_files row points at (a status folder left empty goes too).
function sweepOrphanPfmStageFiles(root, itemName, known) {
  const removed = [];
  const stagesDir = path.join(root, itemName, 'stages');
  for (const statusName of fs.readdirSync(stagesDir)) {
    const statusDir = path.join(stagesDir, statusName);
    for (const fileName of fs.readdirSync(statusDir)) {
      if (known.has(path.normalize(path.join('project_finance', itemName, 'stages', statusName, fileName)))) continue;
      fs.rmSync(path.join(statusDir, fileName), { recursive: true, force: true });
      removed.push(`${itemName}/stages/${statusName}/${fileName}`);
    }
    if (!fs.readdirSync(statusDir).length) fs.rmSync(statusDir, { recursive: true, force: true });
  }
  return removed;
}
function sweepOrphanKnowledgeFiles() {
  const removed = [];
  try {
    const root = knowledgeRootDir();
    if (!fs.existsSync(root)) return removed;
    const live = new Set(db.prepare('SELECT id FROM knowledge_items').all().map(r => String(r.id)));
    for (const name of fs.readdirSync(root)) {
      if (/^\d+$/.test(name) && !live.has(name)) {
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        removed.push(name);
      }
    }
  } catch { /* non-critical */ }
  return removed;
}


// ── Users (authentication) ──────────────────────────────────────────────────
// Row shape: { id, username, password_hash, created_at, is_active }. Password
// hashing/verification lives in auth.js — this layer only stores/reads the hash.
// Counts only ACTIVE accounts: an inactive '__unclaimed__' placeholder (created
// by migration 002 to own pre-existing data) must not count as "a user exists",
// so first-run setup still appears and claims it.
function countUsers() {
  return db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_active = 1').get().n;
}

// The inactive placeholder that owns pre-existing data on a database that had
// data before any account was created (see migration 002). null if none.
function getUnclaimedUser() {
  return db.prepare(
    "SELECT id FROM users WHERE is_active = 0 AND username = '__unclaimed__' LIMIT 1"
  ).get() || null;
}

// Turn the placeholder into the real first account, in place, so it keeps owning
// all the data migration 002 assigned to it.
function claimUser(id, username, passwordHash) {
  db.prepare('UPDATE users SET username = ?, password_hash = ?, is_active = 1, is_admin = 1 WHERE id = ?')
    .run(username, passwordHash, id);
}

function getUserByUsername(username) {
  return db.prepare(
    'SELECT id, username, password_hash, created_at, is_active, is_admin, must_change_password FROM users WHERE username = ?'
  ).get(username) || null;
}

function getUserById(id) {
  return db.prepare(
    'SELECT id, username, password_hash, created_at, is_active, is_admin, must_change_password FROM users WHERE id = ?'
  ).get(id) || null;
}

function listUsers() {
  return db.prepare(
    `SELECT id, username, created_at AS createdAt, is_active AS isActive, is_admin AS isAdmin,
            must_change_password AS mustChangePassword
       FROM users
      WHERE username != '__unclaimed__'
      ORDER BY is_active DESC, LOWER(username), id`
  ).all().map(row => ({
    ...row,
    isActive: !!row.isActive,
    isAdmin: !!row.isAdmin,
    mustChangePassword: !!row.mustChangePassword,
  }));
}

function countActiveAdmins() {
  return db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND is_admin = 1').get().n;
}

// The last-account invariant. With roles removed there is no "last administrator"
// left to count, but there is still a last usable account — and this app has no
// network password reset, so deactivating it would mean editing password_hash by
// hand with bcryptjs and node:sqlite to get back in. Treated as an integrity
// rule, not a permission check: it is the one thing here that survives the
// removal of the admin concept.
function countActiveUsers() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND username != '__unclaimed__'").get().n;
}

// Insert a new account and return its generated id. Caller supplies an already
// hashed password. Throws on a duplicate username (UNIQUE constraint).
function createUser(username, passwordHash, isAdmin = false, nameEn = '', nameAr = '', mustChangePassword = false) {
  let id;
  tx(() => {
    const info = db.prepare(
      'INSERT INTO users(username, password_hash, created_at, is_active, is_admin, must_change_password) VALUES(?, ?, ?, 1, ?, ?)'
    ).run(username, passwordHash, new Date().toISOString(), isAdmin ? 1 : 0, mustChangePassword ? 1 : 0);
    id = Number(info.lastInsertRowid);
    // Set inside the same transaction as the insert so the UI never has to
    // handle "the account exists but its display name failed to save" as a
    // separate, half-succeeded outcome from a second IPC round-trip.
    if (nameEn || nameAr) setUserDisplayName(id, nameEn, nameAr);
  });
  return id;
}

function updateUserAccount(id, data) {
  const current = getUserById(id);
  if (!current || current.username === '__unclaimed__') return false;
  const passwordHash = data?.passwordHash || current.password_hash;
  let mustChangePassword = current.must_change_password;
  if (data?.mustChangePassword != null) {
    mustChangePassword = data.mustChangePassword ? 1 : 0;
  }
  let isAdmin = current.is_admin;
  if (data?.isAdmin != null) isAdmin = data.isAdmin ? 1 : 0;
  let isActive = current.is_active;
  if (data?.isActive != null) isActive = data.isActive ? 1 : 0;
  return db.prepare(
    'UPDATE users SET username = ?, is_admin = ?, is_active = ?, password_hash = ?, must_change_password = ? WHERE id = ?'
  ).run(
    data?.username ?? current.username,
    isAdmin,
    isActive,
    passwordHash,
    mustChangePassword,
    id
  ).changes > 0;
}

// ── Tasks + work logs (renderer sees the legacy "day rows" shape) ─────────────
// Since migration 012 the unit of work is a date-INDEPENDENT `tasks` row with
// child `work_logs` (one work session each). The `days` table survives only as
// per-date metadata (employee_name for reports). The renderer still works with the
// legacy shape { name, rows[] } where each row is one work session flattened with
// its task: { company, system, natural, time, description, source, status, minutes }.
// These helpers translate between that shape and the two tables and scope every
// query to the authenticated user (`userId`).
//
// Column split: task-level = name/status/company/system/source/project;
// work-log-level = date/description/minutes/time_type/activity_type. Display
// fields (company/system/natural) round-trip as their LABEL; logic fields
// (time/status) round-trip as their stable CODE, so the renderer compares
// codes, never strings.
//
// A per-task summary (count + first entry) cheap enough to inline as correlated
// subqueries into any existing task-joined query (aliased `t`) that today shows
// the legacy `t.source` text — Timesheet rows, Browse/Reports' day-entry rows,
// and the All Tasks/picker/palette task lists. Full per-entry detail is only
// ever fetched via getTaskSources()/getTask() (Task Detail). Declared before
// LOG_COLS below since it's inlined into that template literal.
const TASK_SOURCE_SUMMARY_COLS = `,
  (SELECT COUNT(*) FROM task_sources ts WHERE ts.task_id = t.id) AS source_count,
  (SELECT ts.source_ref FROM task_sources ts WHERE ts.task_id = t.id ORDER BY ts.sort_order, ts.id LIMIT 1) AS source_ref_first,
  (SELECT ts.source_url FROM task_sources ts WHERE ts.task_id = t.id ORDER BY ts.sort_order, ts.id LIMIT 1) AS source_url_first,
  (SELECT lc.code FROM task_sources ts JOIN lookup_codes lc ON lc.id = ts.source_type_id
     WHERE ts.task_id = t.id ORDER BY ts.sort_order, ts.id LIMIT 1) AS source_type_first,
  (SELECT GROUP_CONCAT(ts.source_ref || char(10) || ts.source_url, char(10)) FROM task_sources ts WHERE ts.task_id = t.id) AS source_text_all`;

// Reads TASK_SOURCE_SUMMARY_COLS's five aliases back into the flat fields every
// summary-level API shape (Task, DayEntryRow) exposes alongside its rollups.
// allSourceText (newline-joined) exists purely for search matching against every
// source on a task, ref and url alike, not just the first — a Jira entry is
// url-only, so matching refs alone would never find it. The UI still only
// displays the first.
function taskSourceSummaryFields(r) {
  return {
    sourceCount: r.source_count || 0,
    firstSourceRef: r.source_ref_first || '',
    firstSourceUrl: r.source_url_first || '',
    firstSourceType: r.source_type_first || '',
    allSourceText: r.source_text_all || '',
  };
}

// A joined work_log(wl) + its parent task(t), aliased so one SELECT yields a flat
// row. Phase A is 1:1 (one work_log per task), so `eid` = the work_log id and a
// renderer row maps to exactly one (task, work_log) pair.
const LOG_JOIN = 'FROM work_logs wl JOIN tasks t ON t.id = wl.task_id';
const LOG_COLS = `wl.id AS wl_id, wl.task_id AS task_id, wl.date AS date,
  wl.description AS description, wl.minutes AS minutes, wl.time_type_id AS time_type_id,
  wl.activity_type_id AS activity_type_id, wl.sort_order AS sort_order,
  t.name AS task_name,
  t.company_id AS company_id, t.system_id AS system_id, t.department_id AS department_id,
  t.status_id AS status_id, t.source AS source, t.project_id AS project_id
  ${TASK_SOURCE_SUMMARY_COLS}`;

// Joined work_log+task row → renderer row shape (minutes null → '' for the UI).
// Named to match the *ToApi convention used elsewhere (taskToApi, workLogToApi,
// etc.) — this is the mapper for the DayEntryRow shape (see ipc-types.js).
function dayEntryRowToApi(r) {
  return {
    eid: r.wl_id,
    taskId: r.task_id, taskName: r.task_name || '',
    company: lkLabel(r.company_id), system: lkLabel(r.system_id),
    natural: lkLabel(r.activity_type_id), time: lkCode(r.time_type_id),
    description: r.description || '', source: r.source || '',
    status: lkCode(r.status_id) || 'IN_PROGRESS',
    minutes: (r.minutes === null || r.minutes === undefined) ? '' : r.minutes,
    projectId: r.project_id ?? null,   // linked Project (nullable); rendered as a pill
    departmentId: r.department_id ?? null,
    kind: isInternalTaskRow(r) ? 'INTERNAL' : 'CLIENT',
    ...companyProfileFields(r.company_id),
    ...taskSourceSummaryFields(r),
  };
}

function getDayRow(userId, dateStr) {
  return db.prepare('SELECT id, employee_name FROM days WHERE user_id = ? AND date = ?')
    .get(userId, dateStr) || null;
}

// Distinct dates that actually have work sessions, newest first. Driven by
// work_logs (the source of truth for activity) — NOT the `days` table, which is
// now metadata-only and may lack a row for a date that has sessions.
function listDays(userId) {
  return db.prepare(
    'SELECT DISTINCT date FROM work_logs WHERE user_id = ? ORDER BY date DESC'
  ).all(userId).map(r => r.date);
}

// All dates in [from, to] inclusive that have work sessions, oldest first, each as
// {date, name, rows[]}. Driven by work_logs (so a date with sessions but no `days`
// metadata row is still included); the employee name is looked up from `days`
// (or '' when absent). Two queries total.
function loadDaysRange(userId, from, to) {
  const logs = db.prepare(
    `SELECT ${LOG_COLS} ${LOG_JOIN} WHERE wl.user_id = ? AND wl.date >= ? AND wl.date <= ? ORDER BY wl.date ASC, wl.sort_order, wl.id`
  ).all(userId, from, to);
  if (logs.length === 0) return [];

  const names = new Map(
    db.prepare('SELECT date, employee_name FROM days WHERE user_id = ? AND date >= ? AND date <= ?')
      .all(userId, from, to).map(d => [d.date, d.employee_name])
  );
  const byDate = new Map();
  const order = [];
  for (const l of logs) {
    let g = byDate.get(l.date);
    if (!g) { g = { date: l.date, name: names.get(l.date) || '', rows: [] }; byDate.set(l.date, g); order.push(l.date); }
    g.rows.push(dayEntryRowToApi(l));
  }
  return order.map(dt => byDate.get(dt));
}

// ── Companies / Systems views (read-only rollups over tasks + work_logs) ──────
// Each dimension derives its data from a category FK column — company/system on
// `tasks`, work nature on the session itself (`work_logs`) — counting the work
// sessions that reference it. Grouped by the display LABEL (the same value shown
// everywhere else). `fkCol` is a fixed, internal, table-qualified column name
// (never user input), so interpolating it is injection-safe. Every query is
// scoped to the authenticated `userId`.
function distinctCategory(userId, fkCol) {
  return db.prepare(
    `SELECT lc.label AS name, COUNT(*) AS count
       ${LOG_JOIN}
       JOIN lookup_codes lc ON lc.id = ${fkCol}
      WHERE wl.user_id = ?
      GROUP BY lc.label
      ORDER BY lc.label COLLATE NOCASE`
  ).all(userId);
}
function categoryEntries(userId, fkCol, name) {
  return db.prepare(
    `SELECT ${LOG_COLS}
       ${LOG_JOIN}
       JOIN lookup_codes lc ON lc.id = ${fkCol}
      WHERE wl.user_id = ? AND lc.label = ?
      ORDER BY wl.date ASC, wl.sort_order, wl.id`
  ).all(userId, name).map(r => ({ date: r.date, ...dayEntryRowToApi(r) }));
}
function listCompanies(userId)        { return distinctCategory(userId, 't.company_id'); }
function listSystems(userId)          { return distinctCategory(userId, 't.system_id'); }
function listNatures(userId)          { return distinctCategory(userId, 'wl.activity_type_id'); }
function companyEntries(userId, name) { return categoryEntries(userId, 't.company_id', name); }
function systemEntries(userId, name)  { return categoryEntries(userId, 't.system_id', name); }
function natureEntries(userId, name)  { return categoryEntries(userId, 'wl.activity_type_id', name); }

// Custom date-range report (Milestone 4): work sessions in [from,to], optionally
// further narrowed by company/system label or a specific project id. A separate
// function rather than overloading loadDaysRange/days:range (Monthly Over-Time's
// own backing query), which has no filter params and is already relied on as-is.
// Filters are ANDed; any omitted filter is simply not applied. Company/System
// match by label (same convention categoryEntries already uses), Project by id.
function getFilteredWorkLogs(userId, filters) {
  const f = filters || {};
  const clauses = ['wl.user_id = ?'];
  const params = [userId];
  if (f.from) { clauses.push('wl.date >= ?'); params.push(f.from); }
  if (f.to)   { clauses.push('wl.date <= ?'); params.push(f.to); }
  if (f.company) {
    clauses.push("t.company_id = (SELECT id FROM lookup_codes WHERE category = 'COMPANY' AND label = ?)");
    params.push(f.company);
  }
  if (f.system) {
    clauses.push("t.system_id = (SELECT id FROM lookup_codes WHERE category = 'SYSTEM' AND label = ?)");
    params.push(f.system);
  }
  if (f.projectId != null) { clauses.push('t.project_id = ?'); params.push(Number(f.projectId)); }
  const rows = db.prepare(
    `SELECT ${LOG_COLS} ${LOG_JOIN} WHERE ${clauses.join(' AND ')} ORDER BY wl.date, wl.sort_order, wl.id`
  ).all(...params);
  return rows.map(r => ({ date: r.date, ...dayEntryRowToApi(r) }));
}

// ── Analytics aggregation (computed in SQL, not by shipping rows to the UI) ────
// All rollups the Analytics view needs, scoped to the user:
//   • period [from, to]  → totals + group-by-{company, system, time_type,
//                          activity_type} maps used for KPIs / bars / donuts
//   • span [spanFrom, spanTo] → per-day minute totals (all + Over-Time only) for
//                          the trend line and the activity heatmap
// Returns plain numbers + { key: minutes } maps; the renderer only draws them.
function getAnalytics(userId, from, to, spanFrom, spanTo) {
  const period = [userId, from, to];
  const FROM  = `FROM work_logs wl JOIN tasks t ON t.id = wl.task_id`;
  const WHERE = `WHERE wl.user_id = ? AND wl.date >= ? AND wl.date <= ?`;
  const doneId = lkId('ENTRY_STATUS', 'DONE');
  const otId   = lkId('TIME_TYPE', 'OVERTIME');

  const totals = db.prepare(
    `SELECT COALESCE(SUM(wl.minutes),0) AS totalMin,
            COUNT(*) AS recordCount,
            SUM(CASE WHEN t.status_id = ? THEN 1 ELSE 0 END) AS doneCount ${FROM} ${WHERE}`
  ).get(doneId, ...period);

  const activeDays = db.prepare(
    `SELECT COUNT(*) AS n FROM (
       SELECT wl.date ${FROM} ${WHERE} GROUP BY wl.date HAVING COALESCE(SUM(wl.minutes),0) > 0
     )`
  ).get(...period).n;

  const mapOf = (sql) => {
    const m = {};
    for (const r of db.prepare(sql).all(...period)) m[r.k] = r.v;
    return m;
  };
  // company/system/natural keyed by display LABEL (INNER JOIN drops unset FKs).
  const byCompany = mapOf(`SELECT lc.label AS k, COALESCE(SUM(wl.minutes),0) AS v ${FROM} JOIN lookup_codes lc ON lc.id = t.company_id ${WHERE} GROUP BY lc.label`);
  const bySystem  = mapOf(`SELECT lc.label AS k, COALESCE(SUM(wl.minutes),0) AS v ${FROM} JOIN lookup_codes lc ON lc.id = t.system_id ${WHERE} GROUP BY lc.label`);
  // donuts only count sessions with logged minutes.
  const byNatural = mapOf(`SELECT lc.label AS k, SUM(wl.minutes) AS v ${FROM} JOIN lookup_codes lc ON lc.id = wl.activity_type_id ${WHERE} AND wl.minutes > 0 GROUP BY lc.label`);
  // time-type keyed by stable CODE; unset time_type buckets under 'OTHER'.
  const byType    = mapOf(`SELECT COALESCE(lc.code, 'OTHER') AS k, SUM(wl.minutes) AS v ${FROM} LEFT JOIN lookup_codes lc ON lc.id = wl.time_type_id ${WHERE} AND wl.minutes > 0 GROUP BY k`);
  // Department is keyed by its display label (INNER JOIN drops unset FKs).
  const byDepartment = mapOf(`SELECT lc.label AS k, COALESCE(SUM(wl.minutes),0) AS v ${FROM} JOIN lookup_codes lc ON lc.id = t.department_id ${WHERE} GROUP BY lc.label`);

  const perDay = (otOnly) => {
    const m = {};
    const sql = `SELECT wl.date AS date, COALESCE(SUM(wl.minutes),0) AS mins
                 ${FROM} ${WHERE} ${otOnly ? 'AND wl.time_type_id = ?' : ''}
                 GROUP BY wl.date`;
    const args = otOnly ? [userId, spanFrom, spanTo, otId] : [userId, spanFrom, spanTo];
    for (const r of db.prepare(sql).all(...args)) m[r.date] = r.mins;
    return m;
  };

  // Client work vs internal (department) work — the one place these two
  // otherwise-separate domains are meant to sit side by side (see
  // Once a task is internal it never carries a
  // company, so this is equivalent to summing byCompany/byDepartment, but a
  // single scalar query is cheaper than re-deriving it from those maps.
  const domainSplit = db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN t.department_id IS NULL THEN wl.minutes ELSE 0 END),0) AS clientMin,
            COALESCE(SUM(CASE WHEN t.department_id IS NOT NULL THEN wl.minutes ELSE 0 END),0) AS internalMin
       ${FROM} ${WHERE}`
  ).get(...period);

  // Over-Time income for the period: (salary / divisor) × multiplier gives the
  // OT hourly rate, applied to the Over-Time minutes already summed in byType.
  // Zero (no card shown) when the user has no salary configured.
  const salarySettings = getUserSalarySettings(userId);
  const otMinForIncome = byType['OVERTIME'] || 0;
  const otHourlyMinor = salarySettings.salaryMinor > 0
    ? (salarySettings.salaryMinor / salarySettings.otRateDivisor) * salarySettings.otRateMultiplier
    : 0;
  const otIncomeMinor = Math.round((otMinForIncome / 60) * otHourlyMinor);

  return {
    totalMin: totals.totalMin, recordCount: totals.recordCount, doneCount: totals.doneCount || 0,
    activeDays, byCompany, bySystem, byNatural, byType, byDepartment,
    clientMin: domainSplit.clientMin, internalMin: domainSplit.internalMin,
    dayMin: perDay(false), dayOtMin: perDay(true),
    otHourlyMinor: Math.round(otHourlyMinor), otIncomeMinor, currencyCode: salarySettings.currencyCode,
  };
}

// Overview "now" numbers (today + month-to-date), computed in SQL.
function getOverviewStats(userId, today, monthStart) {
  const t = db.prepare(
    `SELECT COALESCE(SUM(wl.minutes),0) AS mins, COUNT(*) AS recs
     FROM work_logs wl
     WHERE wl.user_id = ? AND wl.date = ?`
  ).get(userId, today);
  const m = db.prepare(
    `SELECT COALESCE(SUM(wl.minutes),0) AS mins, COUNT(DISTINCT wl.date) AS days
     FROM work_logs wl
     WHERE wl.user_id = ? AND wl.date >= ? AND wl.date <= ?`
  ).get(userId, monthStart, today);
  return { todayMin: t.mins, todayRecs: t.recs, monthMin: m.mins, daysLogged: m.days };
}

// ── Attention center (Milestone 3) ──────────────────────────────────────────
// One aggregated read across every date-urgent source in the app: subscription
// renewals, Company Document renewals, and the two client_* tables that carry
// an expiry_date AND still have a UI (Auth/VPN, Internal Systems —
// client_servers has no expiry_date column, and the External Services section
// was retired, so its own expiry_date no longer feeds this). Deliberately
// returns raw dates + a deep-link target, not a computed urgency tier — the
// renderer already has daysUntil()/renewClass()/renewLabel() (Subscriptions'
// own helpers, already generic) and reuses them here instead of duplicating
// the same day-math server-side. `companyId` is set only for the three
// Clients-sourced types, letting the renderer deep-link into that specific
// client's detail view (openClientDetail(companyId, title)) instead of just
// the Clients list.
function getAttentionItems(userId) {
  const items = [];
  db.prepare('SELECT id, name, renewal_date FROM subscriptions WHERE user_id = ?').all(userId).forEach(s => {
    if (s.renewal_date) items.push({ type: 'subscription', id: s.id, title: s.name || 'Subscription', date: s.renewal_date, module: 'subscriptions' });
  });
  db.prepare('SELECT id, name, renewal_date FROM company_documents WHERE user_id = ?').all(userId).forEach(d => {
    if (d.renewal_date) items.push({ type: 'companyDocument', id: d.id, title: d.name || 'Document', date: d.renewal_date, module: 'companydocs' });
  });
  db.prepare('SELECT id, connection_name, expiry_date, company_id FROM client_vpn_connections WHERE user_id = ?').all(userId).forEach(v => {
    if (v.expiry_date) items.push({ type: 'clientVpn', id: v.id, title: v.connection_name || 'Auth', date: v.expiry_date, module: 'clients', companyId: v.company_id });
  });
  db.prepare('SELECT id, name, expiry_date, company_id FROM client_internal_systems WHERE user_id = ?').all(userId).forEach(i => {
    if (i.expiry_date) items.push({ type: 'clientInternal', id: i.id, title: i.name || 'Internal System', date: i.expiry_date, module: 'clients', companyId: i.company_id });
  });
  pfmAttentionItems(userId).forEach(a => items.push(a));
  return items;
}

// Project & Finance (plan E2 + E3). Unlike the sources above, these are
// filtered here rather than by the renderer's 30-day window, because each has
// its own trigger point:
//  - E2 follow-up: still SENT, PFM_FOLLOW_UP_DAYS after the Sent stage's date.
//    `date` is that follow-up day, so the badge reads "Today" / "Nd overdue".
//  - E3 validity: `valid_until` is PFM_EXPIRY_WARN_DAYS away or already past,
//    and the item is not yet Accepted (or further) / Rejected.
// Archived items and items inside their delete-undo window are left out.
const PFM_FOLLOW_UP_DAYS = 7;
const PFM_EXPIRY_WARN_DAYS = 3;
function pfmDayDiff(fromDate, toDate) {
  const utc = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((utc(toDate) - utc(fromDate)) / 86400000);
}
function pfmAddDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function pfmAttentionItems(userId, today = pfmLocalToday()) {
  const items = [];
  db.prepare(
    `SELECT i.id, i.reference, i.title, i.status_id, i.valid_until, s.done_on AS stage_on
       FROM pfm_items i
       LEFT JOIN pfm_stages s ON s.item_id = i.id AND s.status_id = i.status_id
      WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.archived_at IS NULL`
  ).all(userId).forEach(r => {
    const status = lkCode(r.status_id);
    const title = `${r.reference} · ${r.title}`;
    if (status === 'SENT' && isValidDateStr(r.stage_on || '')) {
      const due = pfmAddDays(r.stage_on, PFM_FOLLOW_UP_DAYS);
      if (pfmDayDiff(due, today) >= 0) items.push({ type: 'pfmFollowUp', id: r.id, title, date: due, module: 'pfm' });
    }
    if (!pfmIsDecided(r.status_id) && isValidDateStr(r.valid_until || '')
        && pfmDayDiff(today, r.valid_until) <= PFM_EXPIRY_WARN_DAYS) {
      items.push({ type: 'pfmExpiry', id: r.id, title, date: r.valid_until, module: 'pfm' });
    }
  });
  return items;
}

// Compact cross-module activity stream for the Overview. Append-only task and
// session histories provide precise changes; document-oriented modules
// contribute their latest update. Credential values and article content never
// enter this payload.
function getRecentActivity(userId, requestedLimit = 16) {
  const limit = Math.max(1, Math.min(50, Number(requestedLimit) || 16));
  return db.prepare(
    `SELECT kind, entityId, parentId, title, detail, changedAt, module FROM (
       SELECT 'task' AS kind, h.task_id AS entityId, NULL AS parentId,
              COALESCE(t.name, 'Deleted task #' || h.task_id) AS title,
              h.field_name || ' changed' AS detail, h.changed_at AS changedAt, 'all-tasks' AS module
         FROM task_field_history h
         LEFT JOIN tasks t ON t.id = h.task_id AND t.user_id = h.user_id
        WHERE h.user_id = ?
       UNION ALL
       SELECT 'session', h.work_log_id, wl.task_id,
              COALESCE(t.name, 'Deleted session #' || h.work_log_id),
              h.field_name || ' changed', h.changed_at, 'all-tasks'
         FROM work_log_history h
         LEFT JOIN work_logs wl ON wl.id = h.work_log_id AND wl.user_id = h.user_id
         LEFT JOIN tasks t ON t.id = wl.task_id AND t.user_id = h.user_id
        WHERE h.user_id = ?
       UNION ALL
       SELECT 'project', p.id, NULL, p.name, 'Project updated', p.updated_at, 'clients'
         FROM projects p WHERE p.user_id = ?
       UNION ALL
       SELECT 'knowledge', k.id, NULL, k.title, 'Knowledge item updated', k.updated_at, 'knowledge'
         FROM knowledge_items k WHERE k.user_id = ?
       UNION ALL
       SELECT CASE d.kind WHEN 'TEMPLATE' THEN 'template' ELSE 'company-document' END, d.id, NULL, d.name,
              CASE d.kind WHEN 'TEMPLATE' THEN 'Template updated' ELSE 'Company document updated' END, d.updated_at,
              CASE d.kind WHEN 'TEMPLATE' THEN 'templates' ELSE 'companydocs' END
         FROM company_documents d WHERE d.user_id = ?
     ) ORDER BY changedAt DESC LIMIT ?`
  ).all(userId, userId, userId, userId, userId, limit).map(row => ({
    kind: row.kind,
    id: row.entityId,
    parentId: row.parentId ?? null,
    title: row.title || '',
    detail: row.detail || '',
    changedAt: row.changedAt || '',
    module: row.module,
  }));
}

// ── Lookups (normalized catalog — shared app config, not per-user) ────────────
// Options for one category, ordered for dropdowns. Active-only by default; the
// Settings editor passes includeInactive to manage soft-disabled entries.
function getLookupsByCategory(category, includeInactive = false, userId = null) {
  return (lk().byCat[category] || [])
    .filter(r => (includeInactive || r.is_active) && (userId == null || canAccessLookup(userId, r.id)))
    .map(r => ({
      id: r.id, code: r.code, label: r.label,
      nameEn: r.name_en || r.label,
      nameAr: r.name_ar || '',
      sortOrder: r.sort_order, isActive: !!r.is_active,
    }));
}
// Bilingual display name (Settings → Users) — decoupled from the login
// username so it can be shown untranslated-key-free in either UI language
// (e.g. the Overview greeting). Stored in user_settings, no schema change.
function getUserDisplayName(userId) {
  return {
    nameEn: userGet(userId, 'display_name_en') || '',
    nameAr: userGet(userId, 'display_name_ar') || '',
  };
}
function setUserDisplayName(userId, nameEn, nameAr) {
  userSet(userId, 'display_name_en', String(nameEn || '').trim());
  userSet(userId, 'display_name_ar', String(nameAr || '').trim());
}

// Salary + Over-Time hourly-rate formula (Settings → Users) — same
// user_settings pattern as display name, no schema change. Salary is stored
// in minor currency units (integer halalas/cents, avoiding float rounding on
// money). The OT hourly rate is (salary / divisor) ×
// multiplier — the standard "monthly salary ÷ 240 × 1.5" formula, but the
// divisor/multiplier are per-user so a different labor rule can be entered.
const OT_RATE_DEFAULT_DIVISOR = 240;
const OT_RATE_DEFAULT_MULTIPLIER = 1.5;
function getUserSalarySettings(userId) {
  return {
    salaryMinor: Number(userGet(userId, 'salary_minor')) || 0,
    currencyCode: userGet(userId, 'salary_currency') || '',
    otRateDivisor: Number(userGet(userId, 'ot_rate_divisor')) || OT_RATE_DEFAULT_DIVISOR,
    otRateMultiplier: Number(userGet(userId, 'ot_rate_multiplier')) || OT_RATE_DEFAULT_MULTIPLIER,
  };
}
function setUserSalarySettings(userId, { salaryMinor, currencyCode, otRateDivisor, otRateMultiplier } = {}) {
  userSet(userId, 'salary_minor', String(Math.max(0, Math.round(Number(salaryMinor) || 0))));
  userSet(userId, 'salary_currency', String(currencyCode || '').trim());
  userSet(userId, 'ot_rate_divisor', String(Number(otRateDivisor) > 0 ? Number(otRateDivisor) : OT_RATE_DEFAULT_DIVISOR));
  userSet(userId, 'ot_rate_multiplier', String(Number(otRateMultiplier) > 0 ? Number(otRateMultiplier) : OT_RATE_DEFAULT_MULTIPLIER));
}

// Full catalog (every category, incl. inactive) + the default employee name —
// what the renderer loads once at boot to build all dropdowns.
function loadLookups(userId) {
  const categories = {};
  // inUse drives the Settings editor's delete button: an entry can be deleted
  // for good only while nothing uses it (saveLookups re-checks on save). uses
  // is the same count, which sizes each entry on Settings' Catalog Map.
  const usage = lookupUsageCounts();
  for (const cat of LOOKUP_CATEGORIES) {
    categories[cat] = getLookupsByCategory(cat, true, userId).map(o => ({ ...o, inUse: !!usage.get(o.id), uses: usage.get(o.id) || 0 }));
  }
  return {
    categories,
    defaultName: userGet(userId, 'default_employee_name') || '',
    // The employer's display name — replaces the
    // pre-053 misuse of a COMPANY lookup row for the employer. Used only by
    // Daily/Monthly report headers for internal groups and the Internal Work
    // page subtitle; never a lookup row, so it can never leak into the Clients
    // page, Browse, Analytics by-company, or a project's company pills.
    orgName: userGet(userId, 'org_name') || '',
  };
}
// Persist edits from the Settings catalog editor. Existing rows are updated in
// place; an entry in use is never hard-deleted — disable via isActive:false —
// and only the explicit `deleted` id list removes an unused one (see above). No
// update path here touches `code` for ANY category: a code is set once, at
// insert, and is then unreachable. That used to be false for COMPANY, whose
// business code was editable after the fact; it is the stable business identity
// (it appears on cards, exports and reports, and migration 056 once matched
// Finance clients on it before Finance was retired), so it is now write-once. lookup_codes.id remains the immutable FK identity, so linked
// tasks/projects/infrastructure cannot be detached by a rename either way.
// Append-only audit for the shared catalog (migration 058). Written on both
// update and insert; a soft-disable shows up as is_active 1 -> 0 like any other
// field change. `userId` is the ACTOR, not an owner — lookup_codes is global.
const LOOKUP_HISTORY_FIELDS = [
  ['code',      'Code'],
  ['label',     'Label'],
  ['name_en',   'English Name'],
  ['name_ar',   'Arabic Name'],
  ['is_active', 'Active'],
];
const LOOKUP_SNAPSHOT_SQL = 'SELECT code, label, name_en, name_ar, is_active FROM lookup_codes WHERE id = ?';

// The one definition of "these two labels are the same label". Deliberately a
// JS fold rather than SQL's COLLATE NOCASE, which is ASCII-only and so would
// disagree with itself the moment a label carries a non-ASCII character.
// Shared by saveLookups' batch map and lookupLabelCollides so the Settings
// catalog editor and the Clients page cannot drift into two different rules.
const lookupLabelKey = s => String(s ?? '').trim().toLowerCase();

// Does `label` already belong to another row in this category? `exceptId` is
// the row being edited, which never collides with itself.
function lookupLabelCollides(category, label, exceptId = null) {
  const key = lookupLabelKey(label);
  if (!key) return false;
  return db.prepare('SELECT id, label FROM lookup_codes WHERE category = ?').all(category)
    .some(r => r.id !== exceptId && lookupLabelKey(r.label) === key);
}

function recordLookupHistory(userId, lookupId, category, before, after) {
  const now = new Date().toISOString();
  const ins = db.prepare(
    `INSERT INTO lookup_code_history(user_id, lookup_id, category, field_name, old_value, new_value, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const [column, label] of LOOKUP_HISTORY_FIELDS) {
    // Booleans read far better as Yes/No than 1/0 in an audit view.
    const fmt = v => (column === 'is_active' ? (Number(v) ? 'Yes' : 'No') : String(v ?? ''));
    const oldVal = before ? fmt(before[column]) : '';
    const newVal = fmt(after[column]);
    if (oldVal === newVal) continue;
    ins.run(userId, lookupId, category, label, oldVal, newVal, now);
  }
}

// Read-only, newest first. NOT user-scoped: the catalog is shared, so seeing
// who changed it is the whole purpose. Joins the acting account's username.
function getLookupCodeHistory(lookupId) {
  return db.prepare(
    `SELECT h.id, h.field_name AS fieldName, h.old_value AS oldValue, h.new_value AS newValue,
            h.changed_at AS changedAt, COALESCE(u.username, 'unknown') AS changedBy
       FROM lookup_code_history h
       LEFT JOIN users u ON u.id = h.user_id
      WHERE h.lookup_id = ?
      ORDER BY h.changed_at DESC, h.id DESC`
  ).all(Number(lookupId));
}

// ── Permanent delete of an unused catalog entry ───────────────────────────────
// A lookup row may be hard-deleted only while nothing points at it; once a
// record or setting uses it, the only way to retire it is the soft-disable.
// "Unused" is the ONLY condition, by the owner's decision: a seeded code the
// app's own logic names (DONE, OVERTIME, USD, …) is deletable too once nothing
// references it, and the feature keyed on that code then simply stops matching.

// References that are not foreign keys: columns and settings that store a
// lookup's CODE as text, so the schema cannot report them.
const LOOKUP_TEXT_REFERENCES = {
  PROJECT_STATUS:            ['SELECT status AS v, COUNT(*) AS n FROM projects GROUP BY status'],
  COMPANY_DOCUMENT_CATEGORY: ["SELECT category AS v, COUNT(*) AS n FROM company_documents WHERE kind = 'DOCUMENT' AND category IS NOT NULL GROUP BY category"],
  TEMPLATE_CATEGORY:         ["SELECT category AS v, COUNT(*) AS n FROM company_documents WHERE kind = 'TEMPLATE' AND category IS NOT NULL GROUP BY category"],
  INFRA_TYPE:                ["SELECT type AS v, COUNT(*) AS n FROM infrastructure_entries WHERE type != '' GROUP BY type"],
  CURRENCY:                  ["SELECT value AS v, COUNT(*) AS n FROM user_settings WHERE key IN ('subscriptions_default_currency', 'salary_currency') GROUP BY value"],
};

// How many rows use each lookup, as Map(lookup id -> count); an id that is
// absent is unused. NOT user-scoped: the catalog is shared, so one other
// account's record is enough to keep an entry. Foreign keys are read from the
// schema itself rather than a hand-kept list, so a table added by a later
// migration is counted without anyone remembering to register it here. A
// CASCADE reference is skipped: those rows (per-user access, company profile)
// belong to the lookup and are meant to go with it.
function lookupUsageCounts() {
  const counts = new Map();
  const add = (id, n) => { if (id != null) counts.set(Number(id), (counts.get(Number(id)) || 0) + Number(n)); };
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const { name } of tables) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) {
      if (fk.table !== 'lookup_codes' || fk.on_delete === 'CASCADE') continue;
      db.prepare(`SELECT "${fk.from}" AS id, COUNT(*) AS n FROM "${name}" WHERE "${fk.from}" IS NOT NULL GROUP BY "${fk.from}"`)
        .all().forEach(r => add(r.id, r.n));
    }
  }
  for (const [category, queries] of Object.entries(LOOKUP_TEXT_REFERENCES)) {
    for (const sql of queries) {
      // lkId resolves a code or a label, so an older row stored by label counts too.
      db.prepare(sql).all().forEach(r => add(lkId(category, r.v) ?? lkId(category, String(r.v || '').toUpperCase()), r.n));
    }
  }
  return counts;
}

// Why this lookup cannot be hard-deleted, or null when it can.
function lookupDeleteBlocker(userId, row, usage) {
  if (!row || !LOOKUP_CATEGORIES.includes(row.category)) return 'not-found';
  // Clients are archived from the Clients page; their profile, files and
  // infrastructure records make a hard delete a different operation entirely.
  if (row.category === 'COMPANY') return 'not-deletable';
  if (!canAccessLookup(userId, row.id)) return 'no-access';
  if (usage.get(row.id)) return 'in-use';
  return null;
}

function saveLookups(userId, data) {
  const skipped = [];
  tx(() => {
    // Deletes run first, so a label freed here can be reused by an entry added
    // in the same save. Each one is re-checked against live usage — the editor's
    // greyed-out button is a hint, never the guard.
    if (Array.isArray(data?.deleted) && data.deleted.length) {
      const usage = lookupUsageCounts();
      const now = new Date().toISOString();
      for (const rawId of new Set(data.deleted.map(Number))) {
        const row = Number.isInteger(rawId)
          ? db.prepare('SELECT id, category, code, label FROM lookup_codes WHERE id = ?').get(rawId) : null;
        const blocker = lookupDeleteBlocker(userId, row, usage);
        if (blocker) {
          if (blocker !== 'not-found') skipped.push({ category: row.category, label: row.label, reason: blocker });
          continue;
        }
        db.prepare('DELETE FROM lookup_codes WHERE id = ?').run(row.id);
        // The audit trail outlives the row it describes (lookup_id is not an FK).
        db.prepare(
          `INSERT INTO lookup_code_history(user_id, lookup_id, category, field_name, old_value, new_value, changed_at)
           VALUES (?, ?, ?, 'Deleted', ?, '', ?)`
        ).run(userId, row.id, row.category, `${row.code} — ${row.label}`, now);
      }
      lkInvalidate();
    }
    if (data?.categories) {
      const now = new Date().toISOString();
      const upd = db.prepare('UPDATE lookup_codes SET label = ?, name_en = ?, name_ar = ?, sort_order = ?, is_active = ? WHERE id = ?');
      const ins = db.prepare('INSERT INTO lookup_codes(category, code, label, name_en, name_ar, sort_order, is_active, created_at) VALUES(?,?,?,?,?,?,?,?)');
      for (const [cat, list] of Object.entries(data.categories)) {
        if (!LOOKUP_CATEGORIES.includes(cat) || !Array.isArray(list)) continue;
        // Existing case-insensitive labels in this category, keyed by
        // lowercased-trimmed label -> the row id that currently owns it. Updated
        // as the batch is processed so two new items in the same save can't
        // collide with each other either. Prevents ever re-creating the kind of
        // case-only duplicate (e.g. "Acme" / "ACME") migration 003 could
        // historically seed — a relabel/add that would collide is skipped
        // rather than silently producing a second code for the same value.
        const usedLabels = new Map(
          db.prepare('SELECT id, label FROM lookup_codes WHERE category = ?').all(cat)
            .map(r => [lookupLabelKey(r.label), r.id])
        );
        list.forEach((item, i) => {
          const nameEn = String(item.nameEn ?? item.label ?? '').trim();
          const nameAr = String(item.nameAr ?? '').trim();
          const label = nameEn;
          if (!label) { skipped.push({ category: cat, label: nameAr || `row ${i + 1}`, reason: 'blank-label' }); return; }
          // Coerce once so a stringified id (e.g. from a JSON round-trip) still
          // matches the numeric ids lk().idTo/usedLabels are keyed by, instead of
          // silently falling through to the insert branch and creating a duplicate row.
          const itemId = (item.id != null && Number.isFinite(Number(item.id))) ? Number(item.id) : null;
          const key = lookupLabelKey(label);
          const owner = usedLabels.get(key);
          if (owner != null && owner !== itemId) { skipped.push({ category: cat, label, reason: 'duplicate-label' }); return; }
          if (itemId != null && !canAccessLookup(userId, itemId)) { skipped.push({ category: cat, label, reason: 'no-access' }); return; }
          const sort   = Number.isInteger(item.sortOrder) ? item.sortOrder : i;
          const active = item.isActive === false ? 0 : 1;
          if (itemId != null && lk().idTo.has(itemId)) {
            const beforeRow = db.prepare(LOOKUP_SNAPSHOT_SQL).get(itemId);
            // `item.code` is deliberately ignored on an existing row, for every
            // category including COMPANY. Codes are write-once (see the header
            // comment); a caller that sends a changed one is not an error, it
            // just has no effect.
            upd.run(label, nameEn, nameAr, sort, active, itemId);
            // sort_order is deliberately not audited — reordering a dropdown is
            // presentation, not a change to what the value means.
            recordLookupHistory(userId, itemId, cat, beforeRow, db.prepare(LOOKUP_SNAPSHOT_SQL).get(itemId));
            usedLabels.set(key, itemId);
          } else {
            const requestedCode = String(item.code || '').trim().toUpperCase();
            const baseCode = requestedCode || slugCode(label);
            const validCode = cat === 'COMPANY' ? /^[A-Z0-9][A-Z0-9_-]{0,63}$/ : /^[A-Z][A-Z0-9_]{0,63}$/;
            if (!validCode.test(baseCode)) {
              throw new Error(`Invalid lookup code for ${cat}`);
            }
            if (cat === 'COMPANY' && db.prepare('SELECT 1 FROM lookup_codes WHERE category = \'COMPANY\' AND code = ? COLLATE NOCASE').get(baseCode)) {
              throw new Error(`Company code ${baseCode} is already in use`);
            }
            const code = cat === 'COMPANY' ? baseCode : uniqueCode(cat, baseCode);
            const newId = Number(ins.run(cat, code, label, nameEn, nameAr, sort, active, now).lastInsertRowid);
            recordLookupHistory(userId, newId, cat, null, db.prepare(LOOKUP_SNAPSHOT_SQL).get(newId));
            usedLabels.set(key, newId);
          }
        });
      }
    }
    if (data && typeof data.defaultName === 'string') userSet(userId, 'default_employee_name', data.defaultName.trim());
    if (data && typeof data.orgName === 'string') userSet(userId, 'org_name', data.orgName.trim());
  });
  lkInvalidate();
  return { ok: true, skipped };
}

// ── Subscriptions ───────────────────────────────────────────────────────────────
// Columns are snake_case in storage; aliased back to the camelCase shape the
// renderer expects. `cost` is a REAL number.
function loadSubscriptions(userId) {
  const subscriptions = db.prepare(
    `SELECT id, name, cost, currency_id, billing_cycle_id,
            end_date AS endDate, renewal_date AS renewalDate
     FROM subscriptions WHERE user_id = ? ORDER BY sort_order`
  ).all(userId).map(s => ({
    id: s.id, name: s.name, cost: s.cost,
    currency: lkCode(s.currency_id) || 'USD',
    billingCycle: lkCode(s.billing_cycle_id) || 'MONTHLY',
    endDate: s.endDate, renewalDate: s.renewalDate,
  }));
  const defaultCurrency = userGet(userId, 'subscriptions_default_currency') || 'USD';
  return { subscriptions, defaultCurrency };
}
function saveSubscriptions(userId, data) {
  const list = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
  const currency = data?.defaultCurrency || 'USD';
  const now = new Date().toISOString();
  tx(() => {
    const ownerStmt = db.prepare('SELECT user_id FROM subscriptions WHERE id = ?');
    for (const s of list) {
      const id = String(s?.id ?? '');
      if (!id || id.length > 128) throw new Error('Invalid subscription id');
      const existing = ownerStmt.get(id);
      if (existing && Number(existing.user_id) !== Number(userId)) {
        throw new Error('Subscription id belongs to another account');
      }
    }
    const keep = new Set(list.map(s => s.id));
    const del = db.prepare('DELETE FROM subscriptions WHERE id = ? AND user_id = ?');
    for (const row of db.prepare('SELECT id FROM subscriptions WHERE user_id = ?').all(userId)) {
      if (!keep.has(row.id)) del.run(row.id, userId);
    }
    const up = db.prepare(`INSERT INTO subscriptions(id, user_id, name, cost, currency_id, billing_cycle_id, end_date, renewal_date, sort_order, updated_at)
                           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(id) DO UPDATE SET
                             name=excluded.name, cost=excluded.cost, currency_id=excluded.currency_id,
                             billing_cycle_id=excluded.billing_cycle_id, end_date=excluded.end_date,
                             renewal_date=excluded.renewal_date, sort_order=excluded.sort_order, updated_at=excluded.updated_at
                           WHERE subscriptions.user_id = excluded.user_id`);
    list.forEach((s, i) => {
      const cost = Number.parseFloat(String(s.cost ?? '').replace(/[^0-9.]/g, '')) || 0;
      const currencyId = lkId('CURRENCY', s.currency) ?? lkId('CURRENCY', 'USD');
      const cycleId    = lkId('BILLING_CYCLE', s.billingCycle) ?? lkId('BILLING_CYCLE', 'MONTHLY');
      up.run(
        s.id, userId, s.name ?? '', cost, currencyId, cycleId,
        s.endDate || null, s.renewalDate || null, i, now
      );
    });
    userSet(userId, 'subscriptions_default_currency', currency);
  });
  return { ok: true };
}

// ── Projects ──────────────────────────────────────────────────────────────────
// A Project is a container for a client/system engagement. It links to existing tasks — both
// timesheet tasks (the `tasks` table, surfaced per work session) and "Not Yet"
// backlog tasks — via a nullable project_id FK. A project also belongs to ONE
// COMPANY lookup (its client, via the project_companies junction, set on create
// and never changed — see setProjectClient), one or more SYSTEM lookups (via
// the project_systems junction), and a PROJECT_STATUS lookup code (status). Every
// query is scoped to the authenticated owner (`userId`). Its quotation, approvals
// and invoices live on Offers and CRs (migration 074); the old project_documents
// table was dropped by migration 081.
const DEFAULT_PROJECT_STATUS = 'ACTIVE';

// Allowed upload types for company documents → mime, keyed by lowercase extension
// (no leading dot). Enforced server-side on every upload; the renderer/dialog also
// filters by these. PDF + Word + common web image formats only.
const DOC_TYPES = {
  pdf:  'application/pdf',
  doc:  'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png:  'image/png',
  jpg:  'image/jpeg',
  jpeg: 'image/jpeg',
  gif:  'image/gif',
  webp: 'image/webp',
};
const KNOWLEDGE_DOC_TYPES = {
  ...DOC_TYPES,
  xls:  'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt:  'text/plain',
  json: 'application/json',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const KNOWLEDGE_DOC_EXTENSIONS = Object.keys(KNOWLEDGE_DOC_TYPES);
// Templates take everything the Knowledge Hub does, plus the old .ppt format.
const TEMPLATE_DOC_TYPES = {
  ...KNOWLEDGE_DOC_TYPES,
  ppt:  'application/vnd.ms-powerpoint',
};
const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

function uploadHeaderMatches(srcPath, ext) {
  const fd = fs.openSync(srcPath, 'r');
  try {
    const b = Buffer.alloc(16);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    const h = b.subarray(0, n);
    const starts = (...bytes) => bytes.every((v, i) => h[i] === v);
    if (ext === 'pdf') return h.subarray(0, 5).toString('ascii') === '%PDF-';
    if (ext === 'doc') return starts(0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1);
    if (ext === 'docx') return starts(0x50, 0x4B, 0x03, 0x04) || starts(0x50, 0x4B, 0x05, 0x06);
    if (ext === 'png') return starts(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A);
    if (ext === 'jpg' || ext === 'jpeg') return starts(0xFF, 0xD8, 0xFF);
    if (ext === 'gif') return ['GIF87a', 'GIF89a'].includes(h.subarray(0, 6).toString('ascii'));
    if (ext === 'webp') return h.subarray(0, 4).toString('ascii') === 'RIFF' && h.subarray(8, 12).toString('ascii') === 'WEBP';
    return false;
  } finally {
    fs.closeSync(fd);
  }
}
function knowledgeUploadHeaderMatches(srcPath, ext) {
  if (ext === 'xls') return uploadHeaderMatches(srcPath, 'doc');
  if (ext === 'xlsx' || ext === 'pptx') return uploadHeaderMatches(srcPath, 'docx');
  if (ext === 'txt' || ext === 'json') {
    const fd = fs.openSync(srcPath, 'r');
    try {
      const sample = Buffer.alloc(4096); const n = fs.readSync(fd, sample, 0, sample.length, 0);
      const head = sample.subarray(0, n);
      if (head.includes(0)) return false;
      if (ext === 'txt') return true;
      // JSON: text whose first real character (after any BOM/whitespace) opens
      // an object or array.
      const first = head.toString('utf8').replace(/^\uFEFF/, '').trimStart()[0];
      return first === '{' || first === '[';
    }
    finally { fs.closeSync(fd); }
  }
  return uploadHeaderMatches(srcPath, ext);
}

// Lowercase extension (no dot) of a path, '' if none.
function fileExt(p) {
  return path.extname(String(p || '')).replace(/^\./, '').toLowerCase();
}

// Resolve a project the caller owns, or null. Used to gate document/link writes.
function ownsProject(userId, projectId) {
  return !!db.prepare('SELECT 1 FROM projects WHERE id = ? AND user_id = ?').get(projectId, userId);
}

// Return `projectId` when it is a real project the user owns, else null. Used when
// a task carries an inline `projectId` (set from the timesheet/backlog views) to
// never persist a link to a missing or someone else's project.
function ownedProjectId(userId, projectId) {
  if (projectId == null || !Number.isFinite(Number(projectId))) return null;
  return ownsProject(userId, Number(projectId)) ? Number(projectId) : null;
}

// ─── Migration 035 (Sub-Projects / Annual Support) — RETIRED ────────────────
//
// 035 added a project hierarchy (`projects.parent_project_id`) and an Annual
// Support model (`project_support_years`, `tasks.support_year_id`). The whole
// feature was retired on 2026-07-09: nothing creates a sub-project or a support
// year, and no write path sets either link.
//
// The SCHEMA could not follow, and that is deliberate:
//   • migrations are append-only, so the columns and the table stay;
//   • migration 048's trg_tasks_link_exclusive_* triggers still name
//     `support_year_id`, so the task write paths further down MUST keep passing
//     that column through. Dropping it from an INSERT/UPDATE would put the app
//     out of step with a constraint SQLite is still enforcing.
//
// So the two resolvers below still validate a link nothing supplies, and
// `support_year_id` still travels through every task write. That is residue,
// not a live feature. Treat anything naming `parent_project_id`,
// `project_support_years` or `support_year_id` as frozen: don't extend it, and
// don't tidy it away either. See "Retired surfaces" in CONTRIBUTING.md.

// Validate a Sub-Project's parent link (migration 035): must belong to the user,
// cannot point at itself, and — nesting is capped at one level deep — the parent
// itself must be a top-level project (its own parent_project_id must be NULL), so
// a sub-project can never itself gain sub-projects. Retired — nothing calls
// this with a non-null parentProjectId any more, so it always returns null.
function resolveParentProjectId(userId, parentProjectId, excludeId = null) {
  if (parentProjectId == null) return null;
  const pid = Number(parentProjectId);
  if (!Number.isInteger(pid) || (excludeId != null && pid === Number(excludeId))) return null;
  const parent = db.prepare('SELECT parent_project_id FROM projects WHERE id = ? AND user_id = ?').get(pid, userId);
  if (!parent || parent.parent_project_id != null) return null;
  return pid;
}

// Resolve a support-year record the caller owns (via its parent project), or
// null. Retired (migration 035): no UI produces a supportYearId, so in practice
// this only ever returns null — but see the note above, the column stays.
function ownedSupportYearId(userId, supportYearId) {
  if (supportYearId == null || !Number.isFinite(Number(supportYearId))) return null;
  const row = db.prepare(
    `SELECT sy.id FROM project_support_years sy JOIN projects p ON p.id = sy.project_id
      WHERE sy.id = ? AND p.user_id = ?`
  ).get(Number(supportYearId), userId);
  return row ? Number(row.id) : null;
}

// A project belongs to ONE client, set when it is created and never changed
// (the project lives under that client's page). project_companies stays a
// junction table, but holds at most one row per project. Invalid / non-COMPANY
// ids are skipped; more than one distinct client is refused. Caller wraps this in a tx.
const PROJECT_ONE_CLIENT = 'A project belongs to one client';
function setProjectClient(projectId, companyIds) {
  const ids = [...new Set((Array.isArray(companyIds) ? companyIds : []).map(Number))]
    .filter(id => Number.isInteger(id) && isLookupId('COMPANY', id));
  if (ids.length > 1) throw new Error(PROJECT_ONE_CLIENT);
  if (ids.length) db.prepare('INSERT OR IGNORE INTO project_companies(project_id, company_id) VALUES(?, ?)').run(projectId, ids[0]);
}

// The bilingual COMPANY profiles linked to a project.
function projectCompanies(projectId) {
  return db.prepare(
    `SELECT pc.company_id AS id, lc.code, lc.label,
            COALESCE(NULLIF(lc.name_en, ''), lc.label) AS nameEn,
            COALESCE(lc.name_ar, '') AS nameAr
       FROM project_companies pc
       JOIN lookup_codes lc ON lc.id = pc.company_id
      WHERE pc.project_id = ?
      ORDER BY lc.sort_order, lc.label`
  ).all(projectId);
}

// Replace a project's system links with the given lookup ids (SYSTEM category).
// Invalid / non-SYSTEM / duplicate ids are skipped. Caller wraps this in a tx.
// Unlike its one client, a project can span several systems (migration 009).
function setProjectSystems(userId, projectId, systemIds) {
  db.prepare('DELETE FROM project_systems WHERE project_id = ?').run(projectId);
  const ins = db.prepare('INSERT OR IGNORE INTO project_systems(project_id, system_id) VALUES(?, ?)');
  const seen = new Set();
  for (const raw of (Array.isArray(systemIds) ? systemIds : [])) {
    const id = Number(raw);
    if (!Number.isInteger(id) || seen.has(id) || !isLookupId('SYSTEM', id) || !canAccessLookup(userId, id)) continue;
    seen.add(id);
    ins.run(projectId, id);
  }
}

// The SYSTEM lookups linked to a project, as { id, label } ordered for display.
function projectSystems(projectId) {
  return db.prepare(
    `SELECT ps.system_id AS id, lc.label AS label
       FROM project_systems ps
       JOIN lookup_codes lc ON lc.id = ps.system_id
      WHERE ps.project_id = ?
      ORDER BY lc.sort_order, lc.label`
  ).all(projectId);
}

// Insert a project plus its company / system links. Returns the full project
// (profile + tasks).
function createProject(userId, data) {
  const now = new Date().toISOString();
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO projects(user_id, name, description, status, parent_project_id, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, data?.name ?? '', data?.description ?? '',
          data?.status || DEFAULT_PROJECT_STATUS,
          resolveParentProjectId(userId, data?.parentProjectId),
          now, now).lastInsertRowid);
    setProjectClient(id, data?.companyIds);
    setProjectSystems(userId, id, data?.systemIds);
  });
  return getProject(userId, id);
}

// All of the user's TOP-LEVEL projects with a linked-task count, newest first —
// the list view's payload. taskCount is the number of TASKS linked directly to
// the project; each may have zero or many work sessions.
//
// The `parent_project_id IS NULL` filter is migration 035 residue (see the note
// above resolveParentProjectId). Nothing sets that column now, so it matches
// every row; it stays so a database still holding a pre-2026-07 sub-project
// keeps rendering the flat grid the UI expects.
function listProjects(userId) {
  return db.prepare(
    `SELECT p.id, p.name, p.description, p.status,
            p.created_at AS createdAt,
            (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS taskCount
       FROM projects p
      WHERE p.user_id = ? AND p.parent_project_id IS NULL
      ORDER BY p.created_at DESC, p.id DESC`
  ).all(userId).map(p => ({
    ...p,
    companies: projectCompanies(p.id),
    systems: projectSystems(p.id),
  }));
}

// One project in full: profile + its linked TASKS (each with nested work sessions,
// including zero-log "Not Yet" tasks). null if not owned.
// (ProjectTasksV2 shape — `tasks: Task[]`, replacing the old {entries, backlog}.)
// parentProjectId/parentProjectName are still read back (migration 035's
// parent_project_id column) but nothing in the app sets it anymore — the
// Sub-Projects and Annual Support UI/IPC surface was retired; see the schema
// note under "projects" in CLAUDE.md.
function getProject(userId, id) {
  const row = db.prepare(
    `SELECT p.id, p.name, p.description, p.status,
            p.parent_project_id AS parentProjectId,
            (SELECT name FROM projects pp WHERE pp.id = p.parent_project_id) AS parentProjectName,
            p.created_at AS createdAt
       FROM projects p WHERE p.id = ? AND p.user_id = ?`
  ).get(id, userId);
  if (!row) return null;
  const p = row;

  const tasks = projectTasks(userId, id);

  return { ...p, companies: projectCompanies(id), systems: projectSystems(id), tasks };
}

// A project's linked tasks (ProjectTasksV2), each as a full Task with its ordered
// work sessions + rollups. Includes zero-log tasks (Not-Yet items linked to the
// project). Owner-scoped; ordered oldest-first.
function projectTasks(userId, projectId) {
  return db.prepare(
    `SELECT t.* ${TASK_SOURCE_SUMMARY_COLS} FROM tasks t WHERE t.project_id = ? AND t.user_id = ? ORDER BY t.created_at ASC, t.id ASC`
  ).all(projectId, userId).map(t => {
    const workLogs = db.prepare(
      `SELECT ${WORK_LOG_COLS} FROM work_logs WHERE task_id = ? AND user_id = ? ORDER BY date ASC, sort_order, id`
    ).all(t.id, userId).map(workLogToApi);
    const roll = db.prepare(
      `SELECT COUNT(*) AS logCount, COALESCE(SUM(minutes),0) AS totalMinutes, MIN(date) AS firstDate, MAX(date) AS lastDate
         FROM work_logs WHERE task_id = ?`
    ).get(t.id);
    return taskToApi(t, {
      logCount: roll.logCount, totalMinutes: roll.totalMinutes, firstDate: roll.firstDate, lastDate: roll.lastDate, workLogs,
      ...taskSourceSummaryFields(t),
    });
  });
}

// Update a project's profile fields and systems in place. Its client is fixed at
// creation, so companyIds is ignored here. Returns the refreshed project, or null
// if the caller doesn't own it.
function updateProject(userId, id, data) {
  if (!ownsProject(userId, id)) return null;
  const current = db.prepare(
    'SELECT parent_project_id FROM projects WHERE id = ? AND user_id = ?'
  ).get(id, userId);
  const parentProjectId = Object.prototype.hasOwnProperty.call(data || {}, 'parentProjectId')
    ? resolveParentProjectId(userId, data.parentProjectId, id)
    : current.parent_project_id;
  tx(() => {
    db.prepare(
      `UPDATE projects SET name = ?, description = ?, status = ?, parent_project_id = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(data?.name ?? '', data?.description ?? '',
          data?.status || DEFAULT_PROJECT_STATUS,
          parentProjectId,
          new Date().toISOString(), id, userId);
    setProjectSystems(userId, id, data?.systemIds);
  });
  return getProject(userId, id);
}

// In-memory record of which user just deleted which project id, kept only for the
// lifetime of this process (never persisted). By the time purgeProjectFiles/
// restoreProjectFiles run, the project row is already gone, so an ordinary
// "WHERE id=? AND user_id=?" ownership check is no longer possible — this map is
// the only record of who is allowed to purge or restore a given id's files. Only
// set when deleteProject actually removed a row the caller owned (never on a
// no-op delete of someone else's id); consumed (deleted) the moment it's checked.
const pendingProjectDeletes = new Map(); // projectId -> userId

// Delete a project. ON DELETE SET NULL unlinks (but never deletes) any linked
// timesheet/backlog tasks, Offers/CRs and Knowledge Hub items. The project's
// file folder is intentionally NOT removed here — it must survive the renderer's
// 5 s undo window, and is purged either when that window lapses (purgeProjectFiles)
// or by the boot-time orphan sweep (sweepOrphanProjectFiles) as a safety net.
function deleteProject(userId, id) {
  // Deleting would leave its tasks with no project (ON DELETE SET NULL), which
  // client tasks may no longer be — they must be moved or deleted first.
  const linked = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND user_id = ?').get(id, userId).n;
  if (linked > 0) return { ok: false, error: 'project has tasks', taskCount: linked };
  let changes = 0;
  tx(() => {
    changes = db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(id, userId).changes;
  });
  if (changes > 0) pendingProjectDeletes.set(Number(id), userId);
  return { ok: true };
}

// Delete a project's ENTIRE file folder (projects/{id}/: only the documents/ that
// migration 074 left behind as its recovery point). Called when the delete
// undo-window lapses.
// The project row is already gone by this point, so ownership is checked against
// pendingProjectDeletes (set by deleteProject) instead of a DB row; the id is also
// coerced to an integer so the path can only ever resolve inside the data root.
function purgeProjectFiles(userId, projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false };
  if (pendingProjectDeletes.get(id) !== userId) return { ok: false, error: 'Not authorized to purge this project' };
  pendingProjectDeletes.delete(id);
  if (deletedIdReused('projects', id)) return { ok: true };
  try { fs.rmSync(projectDir(id), { recursive: true, force: true }); } catch { /* best effort */ }
  return { ok: true };
}

// SQLite gives the next insert the highest deleted rowid, so a record created
// inside a delete's 5 s undo window can take the deleted one's id — and with
// it, its file folder. Purge and undo check this, or they would delete or move
// the NEW record's files. `table` is an internal constant, never user input.
function deletedIdReused(table, id) {
  return !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(Number(id));
}
// Undo of a hard delete re-creates the row under a new id and moves its files
// across: the whole folder normally, but only the deleted record's own files
// (`relFiles`, relative to the folder) when another record now owns the old id.
function moveDeletedRecordFiles(oldDir, newDir, oldIdInUse, relFiles) {
  if (path.resolve(oldDir) === path.resolve(newDir) || !fs.existsSync(oldDir)) return;
  try {
    if (!oldIdInUse) {
      fs.mkdirSync(path.dirname(newDir), { recursive: true });
      fs.rmSync(newDir, { recursive: true, force: true }); // the freshly re-created record has no files
      fs.renameSync(oldDir, newDir);
      return;
    }
    for (const rel of relFiles) {
      const from = path.join(oldDir, rel);
      if (!path.basename(rel) || !fs.existsSync(from)) continue;
      const to = path.join(newDir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    }
  } catch { /* best effort */ }
}

// Undo a delete: the project was re-created under a NEW id, so move its file
// folder oldId → newId (it still holds files migration 074 kept as its recovery
// point, which the orphan sweep would otherwise remove).
function restoreProjectFiles(userId, oldProjectId, newProjectId) {
  if (!ownsProject(userId, newProjectId)) return { ok: false, error: 'Project not found' };
  const oldId = Number(oldProjectId);
  if (pendingProjectDeletes.get(oldId) !== userId) return { ok: false, error: 'Not authorized to restore this project' };
  pendingProjectDeletes.delete(oldId);
  // Undoing the delete of the newest project can re-create it under the SAME
  // id — then the folder is already in place. If another project took the old
  // id meanwhile, its folder is left alone (the old files there are only
  // migration 074's recovery copies).
  moveDeletedRecordFiles(projectDir(oldId), projectDir(Number(newProjectId)), deletedIdReused('projects', oldId), []);
  return { ok: true };
}

// ── Company Documents (standalone card-per-document module, independent of
// Projects) ────────────────────────────────────────────────────────────────
// Each row IS a user-created card; there is no catalog: `category`
// is a COMPANY_DOCUMENT_CATEGORY lookup code the user picks per card, and the
// row itself is deleted (not just its file) when the card is removed. At most
// one file per card (Option A: bytes on disk under
// <userData>/company_documents/{id}/, metadata here). Deleting a card leaves
// its file on disk so it survives the renderer's 5 s undo window;
// purgeCompanyDocumentFiles/restoreCompanyDocumentFile mirror the Projects
// delete/undo pattern (including the SQLite rowid-reuse caveat).
//
// Templates (migration 075) are the same cards with kind = 'TEMPLATE': a
// TEMPLATE_CATEGORY instead of a COMPANY_DOCUMENT_CATEGORY, and no renewal
// date. Only list and create take a kind; everything else works on a card by
// id, and update reads the kind from the row it changes.
const COMPANY_DOCUMENT_CATEGORIES = { DOCUMENT: 'COMPANY_DOCUMENT_CATEGORY', TEMPLATE: 'TEMPLATE_CATEGORY' };
function companyDocumentKind(kind) { return kind === 'TEMPLATE' ? 'TEMPLATE' : 'DOCUMENT'; }
// The reference number (migration 080): documents only, trimmed, capped.
function companyDocumentNumber(kind, data) {
  return kind === 'DOCUMENT' ? String(data?.docNumber ?? '').trim().slice(0, 120) : '';
}

function ownsCompanyDocument(userId, id) {
  return !!db.prepare('SELECT 1 FROM company_documents WHERE id = ? AND user_id = ?').get(id, userId);
}

function companyDocumentToApi(r) {
  const hasFile = !!r.file_path;
  return {
    id: r.id, kind: r.kind || 'DOCUMENT', name: r.name, category: r.category || '', renewalDate: r.renewal_date || '',
    docNumber: r.doc_number || '', notes: r.notes || '', sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
    file: hasFile ? {
      path: r.file_path, originalName: r.original_name || '', size: r.file_size || 0,
      mimeType: r.mime_type || '', uploadedAt: r.uploaded_at || '',
      exists: (() => { try { return fs.existsSync(resolveStoredPath(r.file_path)); } catch { return false; } })(),
    } : null,
  };
}

// All of the user's cards of one kind, newest first — the list view's payload.
function listCompanyDocuments(userId, kind = 'DOCUMENT') {
  return db.prepare(
    'SELECT * FROM company_documents WHERE user_id = ? AND kind = ? ORDER BY created_at DESC, id DESC'
  ).all(userId, companyDocumentKind(kind)).map(companyDocumentToApi);
}
function getCompanyDocument(userId, id) {
  const r = db.prepare('SELECT * FROM company_documents WHERE id = ? AND user_id = ?').get(id, userId);
  return r ? companyDocumentToApi(r) : null;
}
function createCompanyDocument(userId, data, kind = 'DOCUMENT') {
  const now = new Date().toISOString();
  const k = companyDocumentKind(kind);
  const category = lkId(COMPANY_DOCUMENT_CATEGORIES[k], data?.category) != null ? data.category : null;
  const renewalDate = k === 'DOCUMENT' ? (data?.renewalDate || null) : null;
  const docNumber = companyDocumentNumber(k, data);
  const id = Number(db.prepare(
    `INSERT INTO company_documents(user_id, kind, name, category, renewal_date, doc_number, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, k, data?.name ?? '', category, renewalDate, docNumber, data?.notes ?? '', now, now).lastInsertRowid);
  return getCompanyDocument(userId, id);
}
// Update a card's profile fields in place (file untouched). Returns the
// refreshed card, or null if the caller doesn't own it.
function updateCompanyDocument(userId, id, data) {
  const row = db.prepare('SELECT kind FROM company_documents WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) return null;
  const k = companyDocumentKind(row.kind);
  const category = lkId(COMPANY_DOCUMENT_CATEGORIES[k], data?.category) != null ? data.category : null;
  const renewalDate = k === 'DOCUMENT' ? (data?.renewalDate || null) : null;
  db.prepare(
    `UPDATE company_documents SET name = ?, category = ?, renewal_date = ?, doc_number = ?, notes = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`
  ).run(data?.name ?? '', category, renewalDate, companyDocumentNumber(k, data), data?.notes ?? '',
        new Date().toISOString(), id, userId);
  return getCompanyDocument(userId, id);
}
// In-memory record of which user just deleted which company-document id — same
// rationale as pendingProjectDeletes above (the row is gone by the time purge/
// restore runs, so this is the only ownership check still possible for those).
const pendingCompanyDocDeletes = new Map(); // companyDocId -> userId

// Delete a card. The file (if any) is intentionally NOT removed here — it must
// survive the renderer's 5 s undo window; purgeCompanyDocumentFiles removes it
// once that window lapses, restoreCompanyDocumentFile moves it onto the
// re-created card's new id if the user undoes.
function deleteCompanyDocument(userId, id) {
  const changes = db.prepare('DELETE FROM company_documents WHERE id = ? AND user_id = ?').run(id, userId).changes;
  if (changes > 0) pendingCompanyDocDeletes.set(Number(id), userId);
  return { ok: true };
}

// Copy a chosen file into the card's folder and record its metadata. Validates
// ownership and the extension allowlist (DOC_TYPES; a
// template also takes the Knowledge Hub's spreadsheets and text). If a
// file already exists for this card it is a REPLACE: the new file is written
// first, then the old one removed (best-effort). Returns
// { ok, document } | { ok:false, error }.
function saveCompanyDocumentFile(userId, id, srcPath) {
  const card = db.prepare('SELECT kind FROM company_documents WHERE id = ? AND user_id = ?').get(id, userId);
  if (!card) return { ok: false, error: 'Document not found' };
  const isTemplate = card.kind === 'TEMPLATE';
  const types = isTemplate ? TEMPLATE_DOC_TYPES : DOC_TYPES;
  const ext = fileExt(srcPath);
  if (!Object.hasOwn(types, ext)) {
    return { ok: false, error: `Unsupported file type (.${ext || '?'}). Allowed: ${Object.keys(types).join(', ')}` };
  }
  let size;
  try { size = fs.statSync(srcPath).size; }
  catch { return { ok: false, error: 'Could not read the selected file' }; }
  if (size <= 0 || size > MAX_DOCUMENT_BYTES) return { ok: false, error: 'File must be between 1 byte and 100 MB' };
  try {
    // .ppt is an OLE file like .doc, .pptx a ZIP like .docx.
    const headerExt = ext === 'ppt' ? 'doc' : ext === 'pptx' ? 'docx' : ext;
    const matches = isTemplate ? knowledgeUploadHeaderMatches(srcPath, headerExt) : uploadHeaderMatches(srcPath, ext);
    if (!matches) return { ok: false, error: 'The file contents do not match its extension' };
  } catch { return { ok: false, error: 'Could not validate the selected file' }; }

  const prev = db.prepare(`SELECT file_path, original_name, file_size, mime_type, uploaded_at
                             FROM company_documents WHERE id = ? AND user_id = ?`).get(id, userId);

  // {timestamp}.{ext} — one file slot per card, so no type prefix is needed.
  const relPath = path.join('company_documents', String(id), `${Date.now()}.${ext}`);
  const absPath = resolveStoredPath(relPath);
  try {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.copyFileSync(srcPath, absPath);
  } catch (err) {
    return { ok: false, error: 'Could not save the file: ' + String(err?.message || err) };
  }

  try {
    db.prepare(
      `UPDATE company_documents
          SET file_path = ?, original_name = ?, file_size = ?, mime_type = ?, uploaded_at = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(relPath, path.basename(srcPath), size, types[ext], new Date().toISOString(),
          new Date().toISOString(), id, userId);
  } catch (err) {
    // Metadata write failed — don't leave the just-copied orphan on disk.
    try { fs.rmSync(absPath, { force: true }); } catch { /* best effort */ }
    return { ok: false, error: 'Could not record the file: ' + String(err?.message || err) };
  }

  const replacedFile = prev?.file_path ? {
    path: prev.file_path, originalName: prev.original_name || '', size: prev.file_size || 0,
    mimeType: prev.mime_type || '', uploadedAt: prev.uploaded_at || '',
  } : null;
  return { ok: true, document: getCompanyDocument(userId, id), replacedFile };
}

// Resolve the absolute on-disk path of a card's file (for download / open),
// after an ownership check. `exists` reflects whether the file is actually present.
function resolveCompanyDocumentFile(userId, id) {
  if (!ownsCompanyDocument(userId, id)) return { ok: false, error: 'Document not found' };
  const r = db.prepare('SELECT file_path, original_name FROM company_documents WHERE id = ?').get(id);
  if (!r?.file_path) return { ok: false, error: 'No file for this document' };
  let absPath;
  try { absPath = resolveStoredPath(r.file_path); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  return { ok: true, absPath, originalName: r.original_name || path.basename(r.file_path), exists: fs.existsSync(absPath) };
}

// Remove a card's file from disk and clear its metadata (keeps the card itself,
// just back to "no file"). Best-effort on the unlink.
function removeCompanyDocumentFile(userId, id) {
  if (!ownsCompanyDocument(userId, id)) return { ok: false, error: 'Document not found' };
  const r = db.prepare(`SELECT file_path, original_name, file_size, mime_type, uploaded_at
                          FROM company_documents WHERE id = ? AND user_id = ?`).get(id, userId);
  db.prepare(
    `UPDATE company_documents
        SET file_path = NULL, original_name = NULL, file_size = NULL, mime_type = NULL, uploaded_at = NULL, updated_at = ?
      WHERE id = ? AND user_id = ?`
  ).run(new Date().toISOString(), id, userId);
  const removedFile = r?.file_path ? {
    path: r.file_path, originalName: r.original_name || '', size: r.file_size || 0,
    mimeType: r.mime_type || '', uploadedAt: r.uploaded_at || '',
  } : null;
  return { ok: true, document: getCompanyDocument(userId, id), removedFile };
}

function restoreRemovedCompanyDocumentFile(userId, id, fileMeta) {
  if (!ownsCompanyDocument(userId, id) || !fileMeta?.path) return { ok: false, error: 'Document not found' };
  let absPath;
  try {
    absPath = resolveStoredPath(fileMeta.path);
    resolveInside(companyDocumentDir(Number(id)), absPath);
  } catch { return { ok: false, error: 'Stored file path is invalid' }; }
  if (!fs.existsSync(absPath)) return { ok: false, error: 'The previous file is no longer available' };
  const current = db.prepare(`SELECT file_path, original_name, file_size, mime_type, uploaded_at
                                FROM company_documents WHERE id = ? AND user_id = ?`).get(id, userId);
  db.prepare(`UPDATE company_documents SET file_path = ?, original_name = ?, file_size = ?, mime_type = ?,
                uploaded_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
    .run(fileMeta.path, String(fileMeta.originalName || path.basename(fileMeta.path)), Number(fileMeta.size) || 0,
      String(fileMeta.mimeType || ''), String(fileMeta.uploadedAt || new Date().toISOString()),
      new Date().toISOString(), id, userId);
  const replacedFile = current?.file_path && current.file_path !== fileMeta.path ? {
    path: current.file_path, originalName: current.original_name || '', size: current.file_size || 0,
    mimeType: current.mime_type || '', uploadedAt: current.uploaded_at || '',
  } : null;
  return { ok: true, document: getCompanyDocument(userId, id), replacedFile };
}

function purgeUnreferencedCompanyDocumentFile(userId, id, relPath) {
  if (!ownsCompanyDocument(userId, id) || !relPath) return { ok: false };
  const referenced = db.prepare('SELECT 1 FROM company_documents WHERE id = ? AND user_id = ? AND file_path = ?')
    .get(id, userId, relPath);
  if (referenced) return { ok: false, error: 'File is still in use' };
  try {
    const absPath = resolveStoredPath(relPath);
    resolveInside(companyDocumentDir(Number(id)), absPath);
    fs.rmSync(absPath, { force: true });
    return { ok: true };
  } catch { return { ok: false, error: 'Invalid stored file path' }; }
}

// Delete a card's entire file folder (company_documents/{id}/). Called when the
// delete undo-window lapses. The card row is already gone by this point, so
// ownership is checked against pendingCompanyDocDeletes (set by
// deleteCompanyDocument) instead of a DB row; the id is also coerced to an
// integer so the path can only ever resolve inside the data root.
function purgeCompanyDocumentFiles(userId, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { ok: false };
  if (pendingCompanyDocDeletes.get(n) !== userId) return { ok: false, error: 'Not authorized to purge this document' };
  pendingCompanyDocDeletes.delete(n);
  if (deletedIdReused('company_documents', n)) return { ok: true };
  try { fs.rmSync(companyDocumentDir(n), { recursive: true, force: true }); } catch { /* best effort */ }
  return { ok: true };
}

// Undo a delete: the card was re-created under a NEW id, so move its file
// folder oldId → newId and re-stamp the file metadata onto the new row (the old
// row was hard-deleted). `fileMeta` is the deleted card's `.file` snapshot, or
// null/undefined if it never had one.
function restoreCompanyDocumentFile(userId, oldId, newId, fileMeta) {
  if (!ownsCompanyDocument(userId, newId)) return { ok: false, error: 'Document not found' };
  const oldIdNum = Number(oldId);
  if (pendingCompanyDocDeletes.get(oldIdNum) !== userId) return { ok: false, error: 'Not authorized to restore this document' };
  pendingCompanyDocDeletes.delete(oldIdNum);
  if (!fileMeta?.path) return { ok: true, document: getCompanyDocument(userId, newId) };

  // Undoing the delete of the newest card can re-create it under the SAME id —
  // then the folder is already in place (moveDeletedRecordFiles leaves it).
  moveDeletedRecordFiles(companyDocumentDir(oldIdNum), companyDocumentDir(Number(newId)),
    deletedIdReused('company_documents', oldIdNum), [path.basename(fileMeta.path)]);

  // Re-home the relative path onto the new id (same basename, new folder).
  const relPath = path.join('company_documents', String(Number(newId)), path.basename(fileMeta.path));
  if (!fs.existsSync(resolveStoredPath(relPath))) return { ok: true, document: getCompanyDocument(userId, newId) }; // file didn't survive — skip

  db.prepare(
    `UPDATE company_documents
        SET file_path = ?, original_name = ?, file_size = ?, mime_type = ?, uploaded_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`
  ).run(relPath, fileMeta.originalName || path.basename(relPath), fileMeta.size || 0,
        fileMeta.mimeType || TEMPLATE_DOC_TYPES[fileExt(relPath)] || '', fileMeta.uploadedAt || new Date().toISOString(),
        new Date().toISOString(), newId, userId);
  return { ok: true, document: getCompanyDocument(userId, newId) };
}

// ── Company Infrastructure (migration 082) ──────────────────────────────────
// The company's own access details (VPNs, jump servers, consoles, VMs) on an
// Internal page. `password` is a credential column (CREDENTIAL_COLUMNS): it is
// encrypted on write, read through readCredential() so a value this machine
// cannot open is reported as unreadable rather than shown, and an UPDATE goes
// through nextCredentialValue() so an unrelated edit never wipes it.
// Delete stamps deleted_at (the renderer's 5 s undo window); restore clears it;
// purge removes only an already-deleted row, and runMaintenance() purges any
// that outlived a closed app. Writes return { ok, entry } / { ok:false, error }.
const INFRA_LIMITS = { name: 200, host: 500, username: 300, password: 1000, notes: 5000 };

function infrastructureEntryToApi(r) {
  const pw = readCredential(r.password);
  return {
    id: r.id, name: r.name, type: r.type || '', host: r.host || '', username: r.username || '',
    password: pw.value, passwordUnreadable: pw.unreadable, notes: r.notes || '',
    sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function infrastructureOwnedRow(userId, id, { deleted = false } = {}) {
  return db.prepare(
    `SELECT * FROM infrastructure_entries WHERE id = ? AND user_id = ? AND deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(id), userId) || null;
}
// Trimmed, length-checked fields, or { error }. The type is stored as its
// lookup CODE; an unknown one is refused rather than silently dropped.
function infrastructureFields(data) {
  const text = key => String(data?.[key] ?? '').trim();
  const out = {
    name: text('name'), host: text('host'), username: text('username'),
    // A password is kept exactly as typed: leading/trailing spaces can be real.
    password: String(data?.password ?? ''), notes: String(data?.notes ?? '').trim(),
  };
  if (!out.name) return { error: 'A name is required' };
  for (const [key, max] of Object.entries(INFRA_LIMITS)) {
    if (out[key].length > max) return { error: `The ${key} is too long` };
  }
  const rawType = text('type');
  if (rawType) {
    const id = lkId('INFRA_TYPE', rawType);
    if (id == null) return { error: 'Choose a type from the list' };
    out.type = lkCode(id);
  } else out.type = '';
  return out;
}

function listInfrastructureEntries(userId) {
  return db.prepare(
    'SELECT * FROM infrastructure_entries WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, name COLLATE NOCASE, id'
  ).all(userId).map(infrastructureEntryToApi);
}
function createInfrastructureEntry(userId, data) {
  const f = infrastructureFields(data);
  if (f.error) return { ok: false, error: f.error };
  let password;
  try { password = encryptCredentialValue(f.password); }
  catch (err) { return { ok: false, error: err.message }; }
  const now = new Date().toISOString();
  const id = Number(db.prepare(
    `INSERT INTO infrastructure_entries(user_id, name, type, host, username, password, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, f.name, f.type, f.host, f.username, password, f.notes, now, now).lastInsertRowid);
  return { ok: true, entry: infrastructureEntryToApi(infrastructureOwnedRow(userId, id)) };
}
function updateInfrastructureEntry(userId, id, data) {
  const before = infrastructureOwnedRow(userId, id);
  if (!before) return { ok: false, error: 'Entry not found' };
  const f = infrastructureFields(data);
  if (f.error) return { ok: false, error: f.error };
  let password;
  try { password = nextCredentialValue(before.password, f.password); }
  catch (err) { return { ok: false, error: err.message }; }
  db.prepare(
    `UPDATE infrastructure_entries SET name = ?, type = ?, host = ?, username = ?, password = ?, notes = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`
  ).run(f.name, f.type, f.host, f.username, password, f.notes, new Date().toISOString(), before.id, userId);
  return { ok: true, entry: infrastructureEntryToApi(infrastructureOwnedRow(userId, before.id)) };
}
function deleteInfrastructureEntry(userId, id) {
  const before = infrastructureOwnedRow(userId, id);
  if (!before) return { ok: false, error: 'Entry not found' };
  db.prepare('UPDATE infrastructure_entries SET deleted_at = ? WHERE id = ? AND user_id = ?')
    .run(new Date().toISOString(), before.id, userId);
  return { ok: true };
}
function restoreInfrastructureEntry(userId, id) {
  const before = infrastructureOwnedRow(userId, id, { deleted: true });
  if (!before) return { ok: false, error: 'Entry not found' };
  db.prepare('UPDATE infrastructure_entries SET deleted_at = NULL WHERE id = ? AND user_id = ?').run(before.id, userId);
  return { ok: true, entry: infrastructureEntryToApi(infrastructureOwnedRow(userId, before.id)) };
}
function purgeInfrastructureEntry(userId, id) {
  const changes = db.prepare('DELETE FROM infrastructure_entries WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL')
    .run(Number(id), userId).changes;
  return { ok: changes > 0 };
}
function purgeDeletedInfrastructureEntries() {
  return db.prepare('DELETE FROM infrastructure_entries WHERE deleted_at IS NOT NULL').run().changes;
}

// ── Knowledge Hub ────────────────────────────────────────────────────────────
// User-owned articles with client/system links, tags, groups, and version-labeled documents. Files live under
// <userData>/knowledge_hub/{itemId}/attachments/. Every item belongs somewhere:
// it links a client or a system, or it carries at least one tag (2026-10-19).
const KNOWLEDGE_STATUSES = new Set(KNOWLEDGE_ITEM.states);
const pendingKnowledgeDeletes = new Map(); // deleted item id -> user id

function ownsKnowledgeItem(userId, id) {
  return !!db.prepare('SELECT 1 FROM knowledge_items WHERE id = ? AND user_id = ?').get(id, userId);
}
function knowledgeStatus(value) {
  const s = String(value || KNOWLEDGE_ITEM.initial).toUpperCase();
  return KNOWLEDGE_STATUSES.has(s) ? s : KNOWLEDGE_ITEM.initial;
}
function knowledgeAttachmentToApi(r) {
  return {
    id: r.id, path: r.file_path, originalName: r.original_name || '', size: r.file_size || 0,
    name: r.document_name || r.original_name || '', version: r.version_label || '1.0', changeNote: r.change_note || '',
    mimeType: r.mime_type || '', uploadedAt: r.uploaded_at || '', sortOrder: r.sort_order || 0,
    exists: (() => { try { return fs.existsSync(resolveStoredPath(r.file_path)); } catch { return false; } })(),
  };
}
function knowledgeItemToApi(r) {
  const itemId = r.id;
  const documents = db.prepare(
    'SELECT * FROM knowledge_attachments WHERE item_id = ? AND user_id = ? ORDER BY sort_order, id'
  ).all(itemId, r.user_id).map(knowledgeAttachmentToApi);
  const groups = db.prepare(
    `SELECT g.id, g.name FROM knowledge_group_items gi
       JOIN knowledge_groups g ON g.id = gi.group_id
      WHERE gi.item_id = ? AND g.user_id = ? ORDER BY g.sort_order, g.name COLLATE NOCASE`
  ).all(itemId, r.user_id).map(x => ({ id: x.id, name: x.name }));
  const tags = db.prepare(
    `SELECT kt.name FROM knowledge_item_tags kit JOIN knowledge_tags kt ON kt.id = kit.tag_id
      WHERE kit.item_id = ? AND kt.user_id = ? ORDER BY kt.name COLLATE NOCASE`
  ).all(itemId, r.user_id).map(x => x.name);
  return {
    id: itemId, title: r.title || '', type: lkCode(r.type_id), typeLabel: lkLabel(r.type_id),
    status: r.status, summary: r.summary || '', content: r.content || '', contentFormat: r.content_format || 'text',
    createdAt: r.created_at, updatedAt: r.updated_at, documents, tags, groups,
    companies: knowledgeLinks('companies', null, itemId).map(({ itemId: _, ...x }) => x),
    systems: knowledgeLinks('systems', null, itemId).map(({ itemId: _, ...x }) => x),
    ...knowledgeProjectFields(r),
  };
}
// The one project an item may link to (migration 081), or nulls. `names` is an
// optional Map(projectId -> name) so a list does not look each one up.
function knowledgeProjectFields(r, names = null) {
  if (r.project_id == null) return { projectId: null, projectName: '' };
  const name = names ? names.get(r.project_id)
    : db.prepare('SELECT name FROM projects WHERE id = ? AND user_id = ?').get(r.project_id, r.user_id)?.name;
  return name == null ? { projectId: null, projectName: '' } : { projectId: r.project_id, projectName: name };
}
// The client (COMPANY) or SYSTEM lookups linked to knowledge items (migration 068),
// as { itemId, id, code, label, nameEn, nameAr } in display order. Scoped by
// itemId when given, else every link of that user's items.
const KNOWLEDGE_LINK_TABLES = {
  companies: ['knowledge_item_companies', 'company_id', 'COMPANY'],
  systems: ['knowledge_item_systems', 'system_id', 'SYSTEM'],
};
function knowledgeLinks(kind, userId = null, itemId = null) {
  const [table, column] = KNOWLEDGE_LINK_TABLES[kind];
  const where = itemId != null ? 'x.item_id = ?' : 'k.user_id = ?';
  return db.prepare(
    `SELECT x.item_id AS itemId, lc.id, lc.code, lc.label,
            COALESCE(NULLIF(lc.name_en, ''), lc.label) AS nameEn, COALESCE(lc.name_ar, '') AS nameAr
       FROM ${table} x
       JOIN lookup_codes lc ON lc.id = x.${column}
       JOIN knowledge_items k ON k.id = x.item_id
      WHERE ${where}
      ORDER BY lc.sort_order, lc.label`
  ).all(itemId != null ? itemId : userId);
}
// 'markdown' is a Code Note (migration 078); 'html' is a legacy rich-text note.
function knowledgeContentFormat(value) { return value === 'html' || value === 'markdown' ? value : 'text'; }
function listKnowledgeItems(userId) {
  const rows = db.prepare('SELECT * FROM knowledge_items WHERE user_id = ? ORDER BY updated_at DESC, id DESC').all(userId);
  if (!rows.length) return [];
  const tagsByItem = new Map(), groupsByItem = new Map(), documentsByItem = new Map();
  db.prepare(
    `SELECT kit.item_id, kt.name FROM knowledge_item_tags kit
       JOIN knowledge_tags kt ON kt.id = kit.tag_id
       JOIN knowledge_items k ON k.id = kit.item_id
      WHERE k.user_id = ? AND kt.user_id = ?
      ORDER BY kt.name COLLATE NOCASE`
  ).all(userId, userId).forEach(row => {
    if (!tagsByItem.has(row.item_id)) tagsByItem.set(row.item_id, []);
    tagsByItem.get(row.item_id).push(row.name);
  });
  db.prepare(
    `SELECT gi.item_id, g.id, g.name FROM knowledge_group_items gi
       JOIN knowledge_groups g ON g.id = gi.group_id
       JOIN knowledge_items k ON k.id = gi.item_id
      WHERE k.user_id = ? AND g.user_id = ?
      ORDER BY g.sort_order, g.name COLLATE NOCASE`
  ).all(userId, userId).forEach(row => {
    if (!groupsByItem.has(row.item_id)) groupsByItem.set(row.item_id, []);
    groupsByItem.get(row.item_id).push({ id: row.id, name: row.name });
  });
  db.prepare(
    `SELECT a.id, a.item_id, a.document_name, a.version_label, a.original_name, a.uploaded_at, a.change_note
       FROM knowledge_attachments a
       JOIN knowledge_items k ON k.id = a.item_id
      WHERE a.user_id = ? AND k.user_id = ?
      ORDER BY a.sort_order, a.id`
  ).all(userId, userId).forEach(row => {
    if (!documentsByItem.has(row.item_id)) documentsByItem.set(row.item_id, []);
    documentsByItem.get(row.item_id).push({
      id: row.id, uploadedAt: row.uploaded_at,
      name: row.document_name || row.original_name || '',
      version: row.version_label || '1.0',
      originalName: row.original_name || '', changeNote: row.change_note || '',
    });
  });
  const projectNames = new Map(db.prepare('SELECT id, name FROM projects WHERE user_id = ?').all(userId).map(p => [p.id, p.name]));
  const linksByItem = { companies: new Map(), systems: new Map() };
  Object.keys(linksByItem).forEach(kind => knowledgeLinks(kind, userId).forEach(({ itemId, ...link }) => {
    if (!linksByItem[kind].has(itemId)) linksByItem[kind].set(itemId, []);
    linksByItem[kind].get(itemId).push(link);
  }));
  return rows.map(row => {
    const documents = documentsByItem.get(row.id) || [];
    return {
      id: row.id, title: row.title || '', type: lkCode(row.type_id), typeLabel: lkLabel(row.type_id),
      status: row.status, summary: row.summary || '', content: row.content || '', contentFormat: row.content_format || 'text',
      createdAt: row.created_at, updatedAt: row.updated_at,
      tags: tagsByItem.get(row.id) || [], groups: groupsByItem.get(row.id) || [],
      companies: linksByItem.companies.get(row.id) || [], systems: linksByItem.systems.get(row.id) || [],
      ...knowledgeProjectFields(row, projectNames),
      documents, documentCount: documents.length,
    };
  });
}
function getKnowledgeItem(userId, id) {
  const r = db.prepare('SELECT * FROM knowledge_items WHERE id = ? AND user_id = ?').get(id, userId);
  return r ? knowledgeItemToApi(r) : null;
}
// A tag as stored: no leading '#', single spaces, at most 60 characters.
const MAX_KNOWLEDGE_TAGS = 30;
function knowledgeTagName(value) { return String(value ?? '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 60); }
function knowledgeTagNames(values) {
  const seen = new Set(), names = [];
  (Array.isArray(values) ? values : []).forEach(value => {
    const name = knowledgeTagName(value), key = name.toLowerCase();
    if (name && !seen.has(key) && names.length < MAX_KNOWLEDGE_TAGS) { seen.add(key); names.push(name); }
  });
  return names;
}
// The tag's id, created on first use. A tag keeps the spelling it was first given
// (name is NOCASE), and is never rewritten here, which would re-index its items.
function knowledgeTagId(userId, name) {
  db.prepare('INSERT OR IGNORE INTO knowledge_tags(user_id, name, created_at) VALUES(?, ?, ?)').run(userId, name, new Date().toISOString());
  return db.prepare('SELECT id FROM knowledge_tags WHERE user_id = ? AND name = ?').get(userId, name).id;
}
const KNOWLEDGE_NEEDS_HOME = 'Link a client or a system, or add a tag';
const KNOWLEDGE_PROJECT_OFF_CLIENT = 'Choose a project of one of the linked clients';
// True when the item has no project, or its project is on one of its clients.
function knowledgeProjectOnClient(itemId) {
  return !!db.prepare(
    `SELECT 1 FROM knowledge_items k
      WHERE k.id = ? AND (k.project_id IS NULL OR EXISTS(
        SELECT 1 FROM project_companies pc
          JOIN knowledge_item_companies kc ON kc.company_id = pc.company_id AND kc.item_id = k.id
         WHERE pc.project_id = k.project_id))`
  ).get(itemId);
}
function knowledgeItemHasHome(itemId) {
  return !!db.prepare(
    `SELECT 1 WHERE EXISTS(SELECT 1 FROM knowledge_item_companies WHERE item_id = ?1)
        OR EXISTS(SELECT 1 FROM knowledge_item_systems WHERE item_id = ?1)
        OR EXISTS(SELECT 1 FROM knowledge_item_tags WHERE item_id = ?1)`
  ).get(itemId);
}
function setKnowledgeChildren(userId, itemId, data) {
  // Tags, like client / system links and groups, are replaced only when the caller sends them.
  if (Object.hasOwn(data || {}, 'tags')) {
    db.prepare('DELETE FROM knowledge_item_tags WHERE item_id = ?').run(itemId);
    const addTag = db.prepare('INSERT OR IGNORE INTO knowledge_item_tags(item_id, tag_id) VALUES(?, ?)');
    knowledgeTagNames(data.tags).forEach(name => addTag.run(itemId, knowledgeTagId(userId, name)));
  }
  [['companies', 'companyIds'], ['systems', 'systemIds']].forEach(([kind, field]) => {
    if (!Object.hasOwn(data || {}, field)) return;
    const [table, column, category] = KNOWLEDGE_LINK_TABLES[kind];
    db.prepare(`DELETE FROM ${table} WHERE item_id = ?`).run(itemId);
    const link = db.prepare(`INSERT OR IGNORE INTO ${table}(item_id, ${column}) VALUES(?, ?)`);
    const seenLinks = new Set();
    (Array.isArray(data[field]) ? data[field] : []).slice(0, 100).forEach(value => {
      const id = Number(value);
      if (!Number.isInteger(id) || seenLinks.has(id) || !isLookupId(category, id) || !canAccessLookup(userId, id)) return;
      seenLinks.add(id);
      link.run(itemId, id);
    });
  });
  if (Object.hasOwn(data || {}, 'groupIds')) {
    db.prepare('DELETE FROM knowledge_group_items WHERE item_id = ?').run(itemId);
    const ownsGroup = db.prepare('SELECT 1 FROM knowledge_groups WHERE id = ? AND user_id = ?');
    const nextSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM knowledge_group_items WHERE group_id = ?');
    const addGroup = db.prepare('INSERT OR IGNORE INTO knowledge_group_items(group_id, item_id, sort_order) VALUES(?, ?, ?)');
    const seenGroups = new Set();
    (Array.isArray(data?.groupIds) ? data.groupIds : []).slice(0, 100).forEach(value => {
      const groupId = Number(value);
      if (!Number.isInteger(groupId) || groupId <= 0 || seenGroups.has(groupId) || !ownsGroup.get(groupId, userId)) return;
      seenGroups.add(groupId);
      addGroup.run(groupId, itemId, nextSort.get(groupId).n);
    });
  }
  // One optional project (migration 081): null or '' clears it.
  if (Object.hasOwn(data || {}, 'projectId')) {
    const raw = data.projectId;
    const projectId = raw == null || raw === '' ? null : Number(raw);
    if (projectId != null && !(Number.isInteger(projectId) && ownsProject(userId, projectId))) throw new Error('Project not found');
    db.prepare('UPDATE knowledge_items SET project_id = ? WHERE id = ? AND user_id = ?').run(projectId, itemId, userId);
  }
  // Checked last, inside the caller's transaction, so a refused save changes nothing.
  // Only when clients or the project are saved: a project's own clients may change
  // later, and that must not block an unrelated edit such as a status change.
  const linksSent = Object.hasOwn(data || {}, 'companyIds') || Object.hasOwn(data || {}, 'projectId');
  if (linksSent && !knowledgeProjectOnClient(itemId)) throw new Error(KNOWLEDGE_PROJECT_OFF_CLIENT);
  if (!knowledgeItemHasHome(itemId)) throw new Error(KNOWLEDGE_NEEDS_HOME);
}
// Undoing a project delete re-creates it under a new id; the Knowledge Hub items
// that pointed at the old one (set to NULL by the delete) point at it again.
// Only this login's items that are still unlinked and on one of its clients.
function relinkKnowledgeProject(userId, projectId, itemIds) {
  if (!ownsProject(userId, Number(projectId))) return { ok: false, error: 'Project not found' };
  const stmt = db.prepare(
    `UPDATE knowledge_items SET project_id = ? WHERE id = ? AND user_id = ? AND project_id IS NULL
        AND EXISTS(SELECT 1 FROM knowledge_item_companies kc
                     JOIN project_companies pc ON pc.company_id = kc.company_id AND pc.project_id = ?
                    WHERE kc.item_id = knowledge_items.id)`
  );
  let count = 0;
  tx(() => { (Array.isArray(itemIds) ? itemIds : []).slice(0, 5000).forEach(id => { count += stmt.run(Number(projectId), Number(id), userId, Number(projectId)).changes; }); });
  return { ok: true, count };
}
function createKnowledgeItem(userId, data) {
  const title = String(data?.title || '').trim();
  if (!title) throw new Error('Knowledge title is required');
  const typeId = lkIdForUser(userId, 'KNOWLEDGE_TYPE', data?.type);
  const now = new Date().toISOString();
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO knowledge_items(user_id, title, type_id, status, summary, content, content_format, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, title.slice(0, 300), typeId, knowledgeStatus(data?.status), String(data?.summary || '').slice(0, 2000),
      String(data?.content || ''), knowledgeContentFormat(data?.contentFormat), now, now).lastInsertRowid);
    setKnowledgeChildren(userId, id, data);
  });
  return getKnowledgeItem(userId, id);
}
function updateKnowledgeItem(userId, id, data) {
  if (!ownsKnowledgeItem(userId, id)) return null;
  const title = String(data?.title || '').trim();
  if (!title) throw new Error('Knowledge title is required');
  const typeId = lkIdForUser(userId, 'KNOWLEDGE_TYPE', data?.type);
  tx(() => {
    db.prepare(
      `UPDATE knowledge_items SET title = ?, type_id = ?, status = ?, summary = ?, content = ?, content_format = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(title.slice(0, 300), typeId, knowledgeStatus(data?.status), String(data?.summary || '').slice(0, 2000),
      String(data?.content || ''), knowledgeContentFormat(data?.contentFormat), new Date().toISOString(), id, userId);
    setKnowledgeChildren(userId, id, data);
  });
  return getKnowledgeItem(userId, id);
}
function deleteKnowledgeItem(userId, id) {
  const snapshot = getKnowledgeItem(userId, id);
  if (!snapshot) return { ok: false, error: 'Knowledge item not found' };
  db.prepare('DELETE FROM knowledge_items WHERE id = ? AND user_id = ?').run(id, userId);
  pendingKnowledgeDeletes.set(Number(id), userId);
  return { ok: true, snapshot };
}
function knowledgeRestorableProject(userId, snapshot) {
  const projectId = Number(snapshot?.projectId);
  const companyIds = (snapshot?.companies || []).map(x => Number(x.id)).filter(Number.isInteger);
  if (!Number.isInteger(projectId) || !companyIds.length || !ownsProject(userId, projectId)) return null;
  const onClient = db.prepare(
    `SELECT 1 FROM project_companies WHERE project_id = ? AND company_id IN (${companyIds.map(() => '?').join(', ')})`
  ).get(projectId, ...companyIds);
  return onClient ? projectId : null;
}
function restoreKnowledgeItem(userId, oldId, snapshot) {
  if (pendingKnowledgeDeletes.get(Number(oldId)) !== userId) return { ok: false, error: 'Not authorized to restore this item' };
  const restored = createKnowledgeItem(userId, {
    title: snapshot?.title, type: snapshot?.type, status: snapshot?.status, summary: snapshot?.summary,
    content: snapshot?.content, contentFormat: snapshot?.contentFormat, tags: snapshot?.tags || [],
    companyIds: (snapshot?.companies || []).map(x => x.id), systemIds: (snapshot?.systems || []).map(x => x.id),
    // A project deleted (or moved off these clients) meanwhile is not an error:
    // the item comes back unlinked.
    projectId: knowledgeRestorableProject(userId, snapshot),
  });
  pendingKnowledgeDeletes.delete(Number(oldId));
  moveDeletedRecordFiles(knowledgeItemDir(Number(oldId)), knowledgeItemDir(restored.id),
    deletedIdReused('knowledge_items', Number(oldId)),
    (snapshot?.documents || []).map(file => path.join('attachments', path.basename(String(file.path || '')))));
  const add = db.prepare(
    `INSERT INTO knowledge_attachments(user_id, item_id, file_path, original_name, file_size, mime_type, sort_order, uploaded_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
  );
  (snapshot?.documents || []).forEach((file, index) => {
    const rel = path.join('knowledge_hub', String(restored.id), 'attachments', path.basename(String(file.path || '')));
    let exists = false;
    try { exists = !!path.basename(String(file.path || '')) && fs.existsSync(resolveStoredPath(rel)); } catch { /* skip */ }
    if (exists) add.run(userId, restored.id, rel, file.originalName || path.basename(rel), Number(file.size) || 0,
      file.mimeType || '', index, file.uploadedAt || new Date().toISOString());
  });
  const setDocumentMeta = db.prepare(
    'UPDATE knowledge_attachments SET document_name = ?, version_label = ?, change_note = ? WHERE item_id = ? AND sort_order = ?'
  );
  (snapshot?.documents || []).forEach((file, index) =>
    setDocumentMeta.run(String(file.name || file.originalName || 'Document').slice(0, 200),
      String(file.version || '1.0').slice(0, 60), knowledgeChangeNote(file.changeNote), restored.id, index));
  const restoreMembership = db.prepare(
    `INSERT OR IGNORE INTO knowledge_group_items(group_id, item_id, sort_order)
     SELECT id, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM knowledge_group_items WHERE group_id = knowledge_groups.id), 0)
       FROM knowledge_groups WHERE id = ? AND user_id = ?`
  );
  (snapshot?.groups || []).forEach(group => restoreMembership.run(restored.id, group.id, userId));
  return { ok: true, item: getKnowledgeItem(userId, restored.id) };
}
// "What changed" in a document version: plain text, trimmed, at most 1000 characters.
const MAX_KNOWLEDGE_CHANGE_NOTE = 1000;
function knowledgeChangeNote(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_KNOWLEDGE_CHANGE_NOTE);
}
function saveKnowledgeAttachment(userId, itemId, srcPath, documentMeta = {}) {
  if (!ownsKnowledgeItem(userId, itemId)) return { ok: false, error: 'Knowledge item not found' };
  const documentName = String(documentMeta?.name || path.basename(srcPath)).trim().slice(0, 200) || path.basename(srcPath);
  const versionLabel = String(documentMeta?.version || '1.0').trim().slice(0, 60) || '1.0';
  const duplicate = db.prepare(
    `SELECT 1 FROM knowledge_attachments
      WHERE item_id = ? AND user_id = ?
        AND LOWER(TRIM(document_name)) = LOWER(TRIM(?))
        AND LOWER(TRIM(version_label)) = LOWER(TRIM(?))`
  ).get(itemId, userId, documentName, versionLabel);
  if (duplicate) return { ok: false, error: 'This document version already exists' };
  const ext = fileExt(srcPath);
  if (!KNOWLEDGE_DOC_EXTENSIONS.includes(ext)) return { ok: false, error: `Unsupported file type (.${ext || '?'})` };
  let size;
  try { size = fs.statSync(srcPath).size; } catch { return { ok: false, error: 'Could not read the selected file' }; }
  if (size <= 0 || size > MAX_DOCUMENT_BYTES) return { ok: false, error: 'File must be between 1 byte and 100 MB' };
  try { if (!knowledgeUploadHeaderMatches(srcPath, ext)) return { ok: false, error: 'The file contents do not match its extension' }; }
  catch { return { ok: false, error: 'Could not validate the selected file' }; }
  const relPath = path.join('knowledge_hub', String(itemId), 'attachments', `${Date.now()}-${Math.floor(Math.random() * 100000)}.${ext}`);
  const absPath = resolveStoredPath(relPath);
  try { fs.mkdirSync(path.dirname(absPath), { recursive: true }); fs.copyFileSync(srcPath, absPath); }
  catch (err) { return { ok: false, error: 'Could not save the file: ' + String(err?.message || err) }; }
  try {
    const sort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM knowledge_attachments WHERE item_id = ?').get(itemId).n;
    db.prepare(
      `INSERT INTO knowledge_attachments(user_id, item_id, file_path, original_name, file_size, mime_type, sort_order, uploaded_at, document_name, version_label, change_note)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, itemId, relPath, path.basename(srcPath), size, KNOWLEDGE_DOC_TYPES[ext], sort, new Date().toISOString(),
      documentName, versionLabel, knowledgeChangeNote(documentMeta?.changeNote));
    db.prepare('UPDATE knowledge_items SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), itemId);
  } catch (err) { try { fs.rmSync(absPath, { force: true }); } catch {} return { ok: false, error: String(err?.message || err) }; }
  return { ok: true, item: getKnowledgeItem(userId, itemId) };
}
function resolveKnowledgeAttachment(userId, attachmentId) {
  const r = db.prepare(
    `SELECT a.* FROM knowledge_attachments a JOIN knowledge_items k ON k.id = a.item_id
      WHERE a.id = ? AND a.user_id = ? AND k.user_id = ?`
  ).get(attachmentId, userId, userId);
  if (!r) return { ok: false, error: 'Attachment not found' };
  let absPath;
  try { absPath = resolveStoredPath(r.file_path); resolveInside(knowledgeItemDir(r.item_id), absPath); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  return { ok: true, absPath, originalName: r.original_name, exists: fs.existsSync(absPath) };
}
function removeKnowledgeAttachment(userId, attachmentId) {
  const r = db.prepare(
    `SELECT a.* FROM knowledge_attachments a JOIN knowledge_items k ON k.id = a.item_id
      WHERE a.id = ? AND a.user_id = ? AND k.user_id = ?`
  ).get(attachmentId, userId, userId);
  if (!r) return { ok: false, error: 'Attachment not found' };
  db.prepare('DELETE FROM knowledge_attachments WHERE id = ? AND user_id = ?').run(attachmentId, userId);
  db.prepare('UPDATE knowledge_items SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), r.item_id);
  return { ok: true, item: getKnowledgeItem(userId, r.item_id), removedFile: knowledgeAttachmentToApi(r) };
}
function restoreKnowledgeAttachment(userId, itemId, fileMeta) {
  if (!ownsKnowledgeItem(userId, itemId) || !fileMeta?.path) return { ok: false, error: 'Knowledge item not found' };
  const documentName = String(fileMeta.name || fileMeta.originalName || 'Document').trim().slice(0, 200) || 'Document';
  const versionLabel = String(fileMeta.version || '1.0').trim().slice(0, 60) || '1.0';
  if (db.prepare(
    `SELECT 1 FROM knowledge_attachments
      WHERE item_id = ? AND user_id = ?
        AND LOWER(TRIM(document_name)) = LOWER(TRIM(?))
        AND LOWER(TRIM(version_label)) = LOWER(TRIM(?))`
  ).get(itemId, userId, documentName, versionLabel)) {
    return { ok: false, error: 'This document version already exists' };
  }
  let absPath;
  try { absPath = resolveStoredPath(fileMeta.path); resolveInside(knowledgeItemDir(itemId), absPath); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  if (!fs.existsSync(absPath)) return { ok: false, error: 'The previous file is no longer available' };
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM knowledge_attachments WHERE item_id = ?').get(itemId).n;
  db.prepare(
    `INSERT INTO knowledge_attachments(user_id, item_id, file_path, original_name, file_size, mime_type, sort_order, uploaded_at, document_name, version_label, change_note)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(userId, itemId, fileMeta.path, fileMeta.originalName || path.basename(fileMeta.path), Number(fileMeta.size) || 0,
    fileMeta.mimeType || '', sort, fileMeta.uploadedAt || new Date().toISOString(),
    documentName, versionLabel, knowledgeChangeNote(fileMeta.changeNote));
  return { ok: true, item: getKnowledgeItem(userId, itemId) };
}
function updateKnowledgeAttachmentNote(userId, attachmentId, note) {
  const r = db.prepare(
    `SELECT a.id, a.item_id FROM knowledge_attachments a JOIN knowledge_items k ON k.id = a.item_id
      WHERE a.id = ? AND a.user_id = ? AND k.user_id = ?`
  ).get(attachmentId, userId, userId);
  if (!r) return { ok: false, error: 'Attachment not found' };
  db.prepare('UPDATE knowledge_attachments SET change_note = ? WHERE id = ?').run(knowledgeChangeNote(note), r.id);
  return { ok: true, item: getKnowledgeItem(userId, r.item_id) };
}
function purgeKnowledgeAttachment(userId, itemId, relPath) {
  if (!ownsKnowledgeItem(userId, itemId) || !relPath) return { ok: false };
  if (db.prepare('SELECT 1 FROM knowledge_attachments WHERE item_id = ? AND user_id = ? AND file_path = ?').get(itemId, userId, relPath)) {
    return { ok: false, error: 'File is still in use' };
  }
  try { const abs = resolveStoredPath(relPath); resolveInside(knowledgeItemDir(itemId), abs); fs.rmSync(abs, { force: true }); return { ok: true }; }
  catch { return { ok: false, error: 'Invalid stored file path' }; }
}
function purgeKnowledgeFiles(userId, itemId) {
  const n = Number(itemId);
  if (pendingKnowledgeDeletes.get(n) !== userId) return { ok: false, error: 'Not authorized to purge this item' };
  pendingKnowledgeDeletes.delete(n);
  if (deletedIdReused('knowledge_items', n)) return { ok: true };
  try { fs.rmSync(knowledgeItemDir(n), { recursive: true, force: true }); } catch {}
  return { ok: true };
}

// ── Code Notes (migration 078) ──
// Many .md files become Markdown knowledge items of kind CODE_NOTE in one
// transaction. An entry with `replaceId` overwrites that item's note in place
// (its title, links and documents stay). The renderer then attaches each
// note's embedded files through the usual upload. The whole import can be
// undone while its toast is up: new items are removed and replaced notes get
// their old text, kind and date back, minus any document added since the
// import started. The record lives in memory only, like a pending delete.
const MAX_CODE_NOTE_IMPORT = 500;
const MAX_CODE_NOTE_CHARS = 200000;
const pendingCodeNoteImports = new Map(); // token -> { userId, startedAt, createdIds, replaced }
function importCodeNotes(userId, entries) {
  const list = (Array.isArray(entries) ? entries : []).slice(0, MAX_CODE_NOTE_IMPORT).map(entry => ({
    title: String(entry?.title || '').trim().slice(0, 300),
    content: String(entry?.content ?? '').replace(/\r\n?/g, '\n').slice(0, MAX_CODE_NOTE_CHARS),
    replaceId: entry?.replaceId != null ? Number(entry.replaceId) : null,
    links: { companies: entry?.companyIds, systems: entry?.systemIds },
    tags: knowledgeTagNames(entry?.tags),
  }));
  if (!list.length) return { ok: false, error: 'No notes to import' };
  if (list.some(entry => !entry.title)) return { ok: false, error: 'Every note needs a title' };
  // The kind may have been switched off or removed in Settings; the notes still import.
  const typeId = lkIdForUser(userId, 'KNOWLEDGE_TYPE', 'CODE_NOTE');
  const startedAt = new Date().toISOString();
  const ids = [], createdIds = [], replaced = [], addedLinks = [], addedTags = [];
  // Client / system links and tags are added, never removed: a replaced note keeps
  // the ones it had. Each one actually added is recorded so undo can take it back.
  const addLinks = (itemId, links) => Object.entries(links).forEach(([kind, values]) => {
    const [table, column, category] = KNOWLEDGE_LINK_TABLES[kind];
    const link = db.prepare(`INSERT OR IGNORE INTO ${table}(item_id, ${column}) VALUES(?, ?)`);
    new Set((Array.isArray(values) ? values : []).slice(0, 100).map(Number)).forEach(id => {
      if (!Number.isInteger(id) || !isLookupId(category, id) || !canAccessLookup(userId, id)) return;
      if (link.run(itemId, id).changes) addedLinks.push({ kind, itemId, id });
    });
  });
  const addTags = (itemId, names) => {
    const tag = db.prepare('INSERT OR IGNORE INTO knowledge_item_tags(item_id, tag_id) VALUES(?, ?)');
    names.forEach(name => {
      const tagId = knowledgeTagId(userId, name);
      if (tag.run(itemId, tagId).changes) addedTags.push({ itemId, tagId });
    });
  };
  try {
    tx(() => {
      const find = db.prepare('SELECT id, type_id, content, content_format, updated_at FROM knowledge_items WHERE id = ? AND user_id = ?');
      const update = db.prepare('UPDATE knowledge_items SET type_id = ?, content = ?, content_format = ?, updated_at = ? WHERE id = ? AND user_id = ?');
      const insert = db.prepare(
        `INSERT INTO knowledge_items(user_id, title, type_id, status, summary, content, content_format, created_at, updated_at)
         VALUES(?, ?, ?, 'PUBLISHED', '', ?, 'markdown', ?, ?)`
      );
      for (const entry of list) {
        if (entry.replaceId != null) {
          const before = find.get(entry.replaceId, userId);
          if (!before) throw new Error('A note chosen for replacing no longer exists');
          update.run(typeId ?? before.type_id, entry.content, 'markdown', startedAt, before.id, userId);
          replaced.push({ ...before });
          ids.push(before.id);
        } else {
          const id = Number(insert.run(userId, entry.title, typeId, entry.content, startedAt, startedAt).lastInsertRowid);
          createdIds.push(id);
          ids.push(id);
        }
        const itemId = ids[ids.length - 1];
        addLinks(itemId, entry.links);
        addTags(itemId, entry.tags);
        if (!knowledgeItemHasHome(itemId)) throw new Error(KNOWLEDGE_NEEDS_HOME);
      }
    });
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
  const token = crypto.randomUUID();
  pendingCodeNoteImports.set(token, { userId, startedAt, createdIds, replaced, addedLinks, addedTags });
  return { ok: true, token, ids };
}
function undoCodeNoteImport(userId, token) {
  const key = String(token || ''), record = pendingCodeNoteImports.get(key);
  if (!record || record.userId !== userId) return { ok: false, error: 'This import can no longer be undone' };
  pendingCodeNoteImports.delete(key);
  const files = [];
  tx(() => {
    const added = db.prepare('SELECT file_path FROM knowledge_attachments WHERE item_id = ? AND user_id = ? AND uploaded_at >= ?');
    const dropAdded = db.prepare('DELETE FROM knowledge_attachments WHERE item_id = ? AND user_id = ? AND uploaded_at >= ?');
    const restore = db.prepare('UPDATE knowledge_items SET type_id = ?, content = ?, content_format = ?, updated_at = ? WHERE id = ? AND user_id = ?');
    const remove = db.prepare('DELETE FROM knowledge_items WHERE id = ? AND user_id = ?');
    for (const before of record.replaced) {
      added.all(before.id, userId, record.startedAt).forEach(row => files.push({ itemId: before.id, path: row.file_path }));
      dropAdded.run(before.id, userId, record.startedAt);
      restore.run(before.type_id, before.content, before.content_format, before.updated_at, before.id, userId);
    }
    // New items take their links with them (ON DELETE CASCADE); replaced ones lose only what the import added.
    record.addedLinks.forEach(({ kind, itemId, id }) => {
      const [table, column] = KNOWLEDGE_LINK_TABLES[kind];
      db.prepare(`DELETE FROM ${table} WHERE item_id = ? AND ${column} = ?`).run(itemId, id);
    });
    const dropTag = db.prepare('DELETE FROM knowledge_item_tags WHERE item_id = ? AND tag_id = ?');
    (record.addedTags || []).forEach(({ itemId, tagId }) => dropTag.run(itemId, tagId));
    record.createdIds.forEach(id => remove.run(id, userId));
  });
  files.forEach(file => {
    try { const abs = resolveStoredPath(file.path); resolveInside(knowledgeItemDir(file.itemId), abs); fs.rmSync(abs, { force: true }); } catch { /* best effort */ }
  });
  record.createdIds.forEach(id => { try { fs.rmSync(knowledgeItemDir(id), { recursive: true, force: true }); } catch { /* best effort */ } });
  return { ok: true, removed: record.createdIds.length, restored: record.replaced.length };
}
// The toast closed: the import stays.
function forgetCodeNoteImport(userId, token) {
  const key = String(token || '');
  if (pendingCodeNoteImports.get(key)?.userId === userId) pendingCodeNoteImports.delete(key);
  return { ok: true };
}
// Values offered for a note's {{server}} / {{db}} blanks: the servers and
// databases of the clients the note is linked to. Read-only.
function codeNoteSuggestions(userId, itemId) {
  const empty = { servers: [], databases: [] };
  if (!ownsKnowledgeItem(userId, itemId)) return empty;
  const companyIds = db.prepare('SELECT company_id FROM knowledge_item_companies WHERE item_id = ?').all(itemId).map(row => row.company_id);
  if (!companyIds.length) return empty;
  const marks = companyIds.map(() => '?').join(', ');
  const servers = db.prepare(
    `SELECT id, hostname, host, server_name FROM client_servers
      WHERE user_id = ? AND company_id IN (${marks}) ORDER BY sort_order, id`
  ).all(userId, ...companyIds);
  const serverIds = servers.map(row => row.id);
  const databases = db.prepare(
    `SELECT name FROM client_databases
      WHERE user_id = ? AND (company_id IN (${marks})${serverIds.length ? ` OR server_id IN (${serverIds.map(() => '?').join(', ')})` : ''})
      ORDER BY sort_order, id`
  ).all(userId, ...companyIds, ...serverIds);
  const unique = values => [...new Set(values.map(value => String(value ?? '').trim()).filter(Boolean))].slice(0, 200);
  return {
    servers: unique(servers.flatMap(row => [row.hostname, row.host, row.server_name])),
    databases: unique(databases.map(row => row.name)),
  };
}

function knowledgeGroupToApi(r) {
  const itemIds = db.prepare(
    `SELECT gi.item_id FROM knowledge_group_items gi
       JOIN knowledge_items k ON k.id = gi.item_id
      WHERE gi.group_id = ? AND k.user_id = ? ORDER BY gi.sort_order, gi.item_id`
  ).all(r.id, r.user_id).map(x => x.item_id);
  return {
    id: r.id, name: r.name, description: r.description || '', sortOrder: r.sort_order || 0,
    itemIds, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function listKnowledgeGroups(userId) {
  return db.prepare('SELECT * FROM knowledge_groups WHERE user_id = ? ORDER BY sort_order, name COLLATE NOCASE')
    .all(userId).map(knowledgeGroupToApi);
}
function setKnowledgeGroupItems(userId, groupId, itemIds) {
  db.prepare('DELETE FROM knowledge_group_items WHERE group_id = ?').run(groupId);
  const owns = db.prepare('SELECT 1 FROM knowledge_items WHERE id = ? AND user_id = ?');
  const add = db.prepare('INSERT OR IGNORE INTO knowledge_group_items(group_id, item_id, sort_order) VALUES(?, ?, ?)');
  const seen = new Set();
  (Array.isArray(itemIds) ? itemIds : []).slice(0, 500).forEach(value => {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id) || !owns.get(id, userId)) return;
    seen.add(id);
    add.run(groupId, id, seen.size - 1);
  });
}
function createKnowledgeGroup(userId, data) {
  const name = String(data?.name || '').trim();
  if (!name) throw new Error('Group name is required');
  const now = new Date().toISOString();
  let id;
  tx(() => {
    const sort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM knowledge_groups WHERE user_id = ?').get(userId).n;
    id = Number(db.prepare(
      `INSERT INTO knowledge_groups(user_id, name, description, sort_order, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?)`
    ).run(userId, name.slice(0, 120), String(data?.description || '').slice(0, 1000), sort, now, now).lastInsertRowid);
    setKnowledgeGroupItems(userId, id, data?.itemIds);
  });
  return listKnowledgeGroups(userId).find(x => x.id === id);
}
function updateKnowledgeGroup(userId, id, data) {
  const current = db.prepare('SELECT * FROM knowledge_groups WHERE id = ? AND user_id = ?').get(id, userId);
  if (!current) return null;
  const name = String(data?.name || '').trim();
  if (!name) throw new Error('Group name is required');
  tx(() => {
    db.prepare(
      `UPDATE knowledge_groups SET name = ?, description = ?, updated_at = ? WHERE id = ? AND user_id = ?`
    ).run(name.slice(0, 120), String(data?.description || '').slice(0, 1000), new Date().toISOString(), id, userId);
    setKnowledgeGroupItems(userId, id, data?.itemIds);
  });
  return listKnowledgeGroups(userId).find(x => x.id === Number(id));
}
function deleteKnowledgeGroup(userId, id) {
  const group = listKnowledgeGroups(userId).find(x => x.id === Number(id));
  if (!group) return { ok: false, error: 'Group not found' };
  db.prepare('DELETE FROM knowledge_groups WHERE id = ? AND user_id = ?').run(id, userId);
  return { ok: true, snapshot: group };
}

// ── Client vs Internal predicate ─────────────────────────────────────────────
// A task is either client work (has/needs a Company+System, optionally a
// Project) or internal work (has a Department, never a Company/System/Project)
// — never both, never neither. Defined once here so every query/filter that
// partitions the two domains shares one definition instead of re-deriving it,
// which is what makes switching the underlying test (department_id today,
// tasks.kind after migration 053 lands — see the plan's step 6) a two-line
// change instead of a sweep through every call site.
// The two halves of the client/internal split (migration 053). Only the client
// side has a caller right now; the pair is kept together so the predicate is
// never re-derived by hand on the other side. See CONTRIBUTING.md.
// eslint-disable-next-line no-unused-vars
function internalTaskWhere(alias = 't') { return `${alias ? alias + '.' : ''}department_id IS NOT NULL`; }
function clientTaskWhere(alias = 't')   { return `${alias ? alias + '.' : ''}department_id IS NULL`; }
function isInternalTaskRow(row) { return row?.department_id != null; }
function isInternalTaskApi(t)   { return t?.departmentId != null; }

// Link / unlink a task to a project, addressed directly by its task id (the
// two-level model — everything is a task now). Linking verifies project ownership;
// each UPDATE is owner-scoped so a user can only touch their own rows. Milestone 9:
// a task already linked to a Department is rejected (Project/Department are
// mutually exclusive) — belt-and-braces alongside listLinkableTasks() no longer
// offering department-linked tasks to this picker in the first place.
function linkTask(userId, projectId, taskId) {
  if (!ownsProject(userId, projectId)) return { ok: false, error: 'project not found' };
  const row = db.prepare('SELECT department_id, support_year_id FROM tasks WHERE id = ? AND user_id = ?').get(taskId, userId);
  if (!row) return { ok: false, error: 'task not found' };
  if (row.department_id != null) return { ok: false, error: 'task is already linked to a Department' };
  if (row.support_year_id != null) return { ok: false, error: 'task is already linked to a Support Year' };
  db.prepare('UPDATE tasks SET project_id = ? WHERE id = ? AND user_id = ?')
    .run(projectId, taskId, userId);
  return { ok: true };
}
// Unlinking would leave a client task with no project, which is no longer
// allowed — move it to another project (linkTask / updateTask) or convert it
// to internal work instead. Kept as a channel so an old caller gets a clear no.
function unlinkTask(userId, taskId) {
  const row = db.prepare('SELECT department_id, project_id FROM tasks WHERE id = ? AND user_id = ?').get(taskId, userId);
  if (!row) return { ok: false, error: 'task not found' };
  if (row.project_id == null) return { ok: true };
  return { ok: false, error: CLIENT_TASK_NEEDS_PROJECT };
}

// ── Retired: linkDepartmentTask / unlinkDepartmentTask / listLinkableTasksForDepartment ──
// Client and Internal are separate domains — a
// task cannot be cross-linked between them, only explicitly *converted* (see
// convertTaskToInternal/convertTaskToClient below), which is a stronger
// operation than a link/unlink pair since it also clears the fields that don't
// belong to the new shape. The `departments:link-task`/`unlink-task`/
// `linkable-tasks` IPC channels retire with these functions.

// Tasks not linked to ANY project, for the "link an existing task" picker — every
// unlinked CLIENT task (with-sessions and zero-log alike), owner-scoped, oldest
// first, each with its rollups. Read-only; the UI links via linkTask. Excludes
// internal tasks by construction (a client Project can never fold in internal
// work — see the domain split above), and Support-Year-linked tasks (migration
// 035, permanently inert but still guarded against).
function listLinkableTasks(userId) {
  return db.prepare(
    `SELECT * FROM tasks WHERE user_id = ? AND project_id IS NULL AND ${clientTaskWhere('')} AND support_year_id IS NULL ORDER BY created_at ASC, id ASC`
  ).all(userId).map(t => {
    const roll = db.prepare(
      `SELECT COUNT(*) AS logCount, COALESCE(SUM(minutes),0) AS totalMinutes, MIN(date) AS firstDate, MAX(date) AS lastDate
         FROM work_logs WHERE task_id = ?`
    ).get(t.id);
    return taskToApi(t, {
      logCount: roll.logCount, totalMinutes: roll.totalMinutes, firstDate: roll.firstDate, lastDate: roll.lastDate,
    });
  });
}

// ── Departments (Internal Tasks) ──────────────────────────────────────────────
// Department is a plain DEPARTMENT lookup category (like Company/System) — no
// dedicated table, no create/update/delete here (managed via Settings' saveLookups).
// listDepartments shows every active department regardless of activity (same
// convention as listClients showing every active COMPANY lookup), each with a
// linked-task count; getDepartment nests its full tasks (with work sessions),
// the same shape getProject already returns for a project's tasks.

// All active departments + a linked-task count, for the Internal Tasks left list.
function listDepartments(userId) {
  return getLookupsByCategory('DEPARTMENT').map(d => ({
    id: d.id, code: d.code, label: d.label,
    taskCount: db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE department_id = ? AND user_id = ?').get(d.id, userId).n,
  }));
}

// A department's linked tasks, each as a full Task with its ordered work sessions
// + rollups. Includes zero-log tasks. Owner-scoped; ordered oldest-first.
function departmentTasks(userId, departmentId) {
  return db.prepare(
    `SELECT t.* ${TASK_SOURCE_SUMMARY_COLS} FROM tasks t WHERE t.department_id = ? AND t.user_id = ? ORDER BY t.created_at ASC, t.id ASC`
  ).all(departmentId, userId).map(t => {
    const workLogs = db.prepare(
      `SELECT ${WORK_LOG_COLS} FROM work_logs WHERE task_id = ? AND user_id = ? ORDER BY date ASC, sort_order, id`
    ).all(t.id, userId).map(workLogToApi);
    const roll = db.prepare(
      `SELECT COUNT(*) AS logCount, COALESCE(SUM(minutes),0) AS totalMinutes, MIN(date) AS firstDate, MAX(date) AS lastDate
         FROM work_logs WHERE task_id = ?`
    ).get(t.id);
    return taskToApi(t, {
      logCount: roll.logCount, totalMinutes: roll.totalMinutes, firstDate: roll.firstDate, lastDate: roll.lastDate, workLogs,
      ...taskSourceSummaryFields(t),
    });
  });
}

// One department in full: its lookup identity + its linked tasks. null if `id`
// isn't a real active DEPARTMENT lookup.
function getDepartment(userId, id) {
  const d = getLookupsByCategory('DEPARTMENT').find(x => x.id === Number(id));
  if (!d) return null;
  return { id: d.id, code: d.code, label: d.label, tasks: departmentTasks(userId, d.id) };
}

// ── Internal task CRUD ────────────────────────────────────────────────────────
// The internal-domain counterpart of createTask/updateTask/listTasks below.
// Deliberately separate functions rather than a shared one with a branch —
// each builds its own write-field set (internalTaskWriteFields) so neither
// domain can emit the other's columns, and each is the target of its own
// internal:* IPC channel instead of overloading tasks:*.

// Every internal task, with its rollups (no nested work logs) — the internal
// counterpart of getTasksIndex, itself filtered to the internal population.
function listInternalTasksIndex(userId) {
  return getTasksIndex(userId).filter(isInternalTaskApi);
}
// Same, but with each task's ordered work logs nested — for the All Internal view.
function listInternalTasks(userId) {
  const index = listInternalTasksIndex(userId);
  const logsByTask = new Map();
  db.prepare(`SELECT ${WORK_LOG_COLS} FROM work_logs WHERE user_id = ? ORDER BY date ASC, sort_order, id`)
    .all(userId).forEach(w => {
      const list = logsByTask.get(w.task_id) || [];
      list.push(workLogToApi(w));
      logsByTask.set(w.task_id, list);
    });
  return index.map(t => ({ ...t, workLogs: logsByTask.get(t.id) || [] }));
}

// Insert a standalone internal task (no work logs yet) — the internal-domain
// twin of createTask. A Department is required; company/system/project are
// always NULL regardless of what the payload sends (internalTaskWriteFields
// never resolves them). Returns the full task.
function createInternalTask(userId, data) {
  const f = internalTaskWriteFields(userId, data);
  if (f.department_id == null) throw new Error('An internal task requires a Department');
  const now = new Date().toISOString();
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO tasks(user_id, name, status_id, company_id, system_id, project_id, department_id, support_year_id, source, sort_order, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(userId, f.name, f.status_id, f.company_id, f.system_id, f.project_id, f.department_id, f.support_year_id, f.source, nextTaskSort(userId), now, now).lastInsertRowid);
  });
  return getTask(userId, id);
}

// Update an internal task's profile fields in place — the internal-domain twin
// of updateTask. Rejects (returns null the same way ownsTask-failure does,
// via a thrown Error since this is a shape violation, not an ownership one) a
// call against a task that is not currently internal — use
// convertTaskToInternal to change a task's domain, not this.
function updateInternalTask(userId, id, data) {
  if (!ownsTask(userId, id)) return null;
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!isInternalTaskRow(before)) throw new Error('Not an internal task — use convertTaskToInternal first');
  const f = internalTaskWriteFields(userId, data);
  if (f.department_id == null) throw new Error('An internal task requires a Department');
  if (data?.source === undefined) f.source = before.source || '';
  const now = new Date().toISOString();
  const beforeForDiff = taskHistorySnapshot(before);
  const next = taskHistorySnapshot({
    name: f.name, status_id: f.status_id, company_id: null, system_id: null,
    project_id: null, department_id: f.department_id, source: f.source,
  });
  tx(() => {
    recordTaskHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE tasks SET name=?, status_id=?, company_id=NULL, system_id=NULL, project_id=NULL, department_id=?, source=?, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(f.name, f.status_id, f.department_id, f.source, now, id, userId);
  });
  return getTask(userId, id);
}

// Convert an existing CLIENT task into an INTERNAL one, or vice versa — the
// only way a task ever crosses the domain boundary (§4.5: no more cross-domain
// linking). Clears every field that doesn't belong to the new shape and writes
// one task_field_history row per field that actually changed (via the existing
// recordTaskHistory/taskHistorySnapshot pair, which already diffs `department`
// and — once kind is added there in the same step — `kind` itself), so the
// conversion is fully audited and, via those archived old values, reversible.
// Never throws: an invalid target (missing Department / Company / System)
// returns {ok:false,error} so the UI can show it inline, the same convention
// linkTask/linkDepartmentTask established for this schema's other "reject
// rather than partially write" operations.
function convertTaskToInternal(userId, id, data) {
  if (!ownsTask(userId, id)) return { ok: false, error: 'task not found' };
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (isInternalTaskRow(before)) return { ok: false, error: 'already an internal task' };
  const department_id = lkId('DEPARTMENT', data?.department);
  if (department_id == null) return { ok: false, error: 'a Department is required' };
  const now = new Date().toISOString();
  const beforeForDiff = taskHistorySnapshot(before);
  const next = taskHistorySnapshot({
    name: before.name, status_id: before.status_id, company_id: null, system_id: null,
    project_id: null, department_id, source: before.source,
  });
  tx(() => {
    recordTaskHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE tasks SET company_id=NULL, system_id=NULL, project_id=NULL, department_id=?, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(department_id, now, id, userId);
  });
  return { ok: true, task: getTask(userId, id) };
}
function convertTaskToClient(userId, id, data) {
  if (!ownsTask(userId, id)) return { ok: false, error: 'task not found' };
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!isInternalTaskRow(before)) return { ok: false, error: 'already a client task' };
  const company_id = lkId('COMPANY', data?.company);
  const system_id = lkIdForUser(userId, 'SYSTEM', data?.system);
  if (company_id == null) return { ok: false, error: 'a Company is required' };
  if (system_id == null) return { ok: false, error: 'a System is required' };
  const project_id = ownedProjectId(userId, data?.projectId);
  if (project_id == null) return { ok: false, error: CLIENT_TASK_NEEDS_PROJECT };
  const now = new Date().toISOString();
  const beforeForDiff = taskHistorySnapshot(before);
  const next = taskHistorySnapshot({
    name: before.name, status_id: before.status_id, company_id, system_id,
    project_id, department_id: null, source: before.source,
  });
  tx(() => {
    recordTaskHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE tasks SET company_id=?, system_id=?, project_id=?, department_id=NULL, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(company_id, system_id, project_id, now, id, userId);
  });
  return { ok: true, task: getTask(userId, id) };
}

// ── Tasks + work logs (v2 API for the two-level model) ────────────────────────
// The forward-looking data layer the renderer moves onto in Phase C. A `tasks` row
// is a date-INDEPENDENT unit of work; its `work_logs` are the dated sessions.
// Round-trips mirror the rest of the app: company/system resolve as LABELs,
// status as a stable CODE; project links are validated against ownership.
// (Activity type/"Natural" lives on work_logs, not tasks — see workLogToApi.)
// These are ADDITIVE — the legacy day:*/backlog:* shims above are untouched, so
// both APIs read/write the same tables side by side.

// One task row → the renderer's Task shape. `extra` carries per-call rollups
// (log counts / totals) and, from getTask, the ordered workLogs array.
function taskToApi(t, extra = {}) {
  return {
    id: t.id,
    name: t.name || '',
    status: lkCode(t.status_id) || 'IN_PROGRESS',
    company: lkLabel(t.company_id), system: lkLabel(t.system_id),
    department: lkLabel(t.department_id),
    source: t.source || '',
    projectId: t.project_id ?? null,
    departmentId: t.department_id ?? null,
    // 'CLIENT' | 'INTERNAL' — derived from department_id until migration 053
    // adds a real tasks.kind column; every
    // renderer read of a task's domain goes through this field, never a raw
    // departmentId != null check, so that step-6 swap only touches this line.
    kind: isInternalTaskRow(t) ? 'INTERNAL' : 'CLIENT',
    supportYearId: t.support_year_id ?? null,
    sortOrder: t.sort_order ?? 0,
    createdAt: t.created_at,
    ...companyProfileFields(t.company_id),
    ...extra,
  };
}

// One work_log row → the renderer's WorkLog shape (minutes null → '' for the UI).
function workLogToApi(w) {
  return {
    id: w.id,
    taskId: w.task_id,
    date: w.date,
    description: w.description || '',
    minutes: (w.minutes === null || w.minutes === undefined) ? '' : w.minutes,
    time: lkCode(w.time_type_id),
    natural: lkLabel(w.activity_type_id),
    sortOrder: w.sort_order ?? 0,
  };
}

const WORK_LOG_COLS = 'id, user_id, task_id, date, description, minutes, time_type_id, activity_type_id, sort_order, created_at, updated_at';

// API payload → task-level column values, CLIENT shape (migration 053
// §3/§5). Unknown/empty lookups → NULL (unset); status defaults to IN_PROGRESS;
// the project link is ownership-validated. department_id is always NULL here,
// regardless of what the payload sends — a client task can never be internal
// work, so there is no `data?.department` read to smuggle one in through.
function clientTaskWriteFields(userId, data) {
  return {
    name: String(data?.name ?? '').trim(),
    status_id: lkId('ENTRY_STATUS', data?.status) ?? lkId('ENTRY_STATUS', 'IN_PROGRESS'),
    company_id: lkId('COMPANY', data?.company),
    system_id: lkIdForUser(userId, 'SYSTEM', data?.system),
    project_id: ownedProjectId(userId, data?.projectId),
    department_id: null,
    support_year_id: ownedSupportYearId(userId, data?.supportYearId),
    source: String(data?.source ?? ''),
  };
}
// API payload → task-level column values, INTERNAL shape. Mirrors
// clientTaskWriteFields but for the other domain: company/system/project are
// always NULL, regardless of what the payload sends — internal work belongs
// to the user's own organisation, never a client (see the plan's §1/§3).
function internalTaskWriteFields(userId, data) {
  return {
    name: String(data?.name ?? '').trim(),
    status_id: lkId('ENTRY_STATUS', data?.status) ?? lkId('ENTRY_STATUS', 'IN_PROGRESS'),
    company_id: null,
    system_id: null,
    project_id: null,
    department_id: lkId('DEPARTMENT', data?.department),
    support_year_id: null,
    source: String(data?.source ?? ''),
  };
}

// API payload → work-log column values (the session: what/when/how long).
// A real calendar date in YYYY-MM-DD form (rejects out-of-range month/day like
// "2026-13-45" or "2026-02-30", not just the digit-grouping shape).
function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function workLogWriteFields(data) {
  const mins = Number(data?.minutes);
  const rawDate = String(data?.date ?? '').slice(0, 10);
  if (!isValidDateStr(rawDate)) throw new Error('A valid work-log date is required');
  if (!Number.isInteger(mins) || mins < 1 || mins > 1440) throw new Error('Minutes must be a whole number from 1 to 1440');
  return {
    date: rawDate,
    description: String(data?.description ?? ''),
    minutes: mins,
    time_type_id: lkId('TIME_TYPE', data?.time),
    activity_type_id: lkId('ACTIVITY_TYPE', data?.natural),
  };
}

// ── Task Sources (structured source list — migration 033) ────────────────────
// A task's source is no longer a single free-text string (legacy `tasks.source`,
// kept untouched for backward compat) — it's a list of typed entries (Jira /
// Email / Teams-Chat / Meeting / Phone Call / Other), each with a primary ref,
// an optional url, and optional per-type extras (source_meta JSON). `type`
// round-trips as its TASK_SOURCE_TYPE lookup CODE — the renderer branches on it
// to pick which fields to show/edit, the same "logic field" convention
// time/status already follow — not its display label.
function taskSourceToApi(s) {
  return {
    id: s.id,
    taskId: s.task_id,
    type: lkCode(s.source_type_id) || '',
    ref: s.source_ref || '',
    url: s.source_url || '',
    meta: s.source_meta ? safeParse(s.source_meta, {}) : {},
    sortOrder: s.sort_order ?? 0,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
  };
}

function ownsTaskSource(userId, id) {
  return !!db.prepare('SELECT 1 FROM task_sources WHERE id = ? AND user_id = ?').get(id, userId);
}

function taskSourceWriteFields(data) {
  const meta = (data?.meta && typeof data.meta === 'object' && Object.keys(data.meta).length) ? JSON.stringify(data.meta) : null;
  return {
    source_type_id: lkId('TASK_SOURCE_TYPE', data?.type),
    source_ref: String(data?.ref ?? ''),
    source_url: String(data?.url ?? ''),
    source_meta: meta,
  };
}

// All of a task's source entries, ordered. Empty if the task isn't owned.
function getTaskSources(userId, taskId) {
  if (!ownsTask(userId, taskId)) return [];
  return db.prepare(
    'SELECT * FROM task_sources WHERE task_id = ? AND user_id = ? ORDER BY sort_order, id'
  ).all(taskId, userId).map(taskSourceToApi);
}

function nextTaskSourceSort(taskId) {
  return db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM task_sources WHERE task_id = ?').get(taskId).n;
}

// Append one source entry to a task. null if the task isn't owned.
function createTaskSource(userId, taskId, data) {
  if (!ownsTask(userId, taskId)) return null;
  const now = new Date().toISOString();
  const f = taskSourceWriteFields(data);
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO task_sources(user_id, task_id, source_type_id, source_ref, source_url, source_meta, sort_order, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`
    ).run(userId, taskId, f.source_type_id, f.source_ref, f.source_url, f.source_meta, nextTaskSourceSort(taskId), now, now).lastInsertRowid);
  });
  return taskSourceToApi(db.prepare('SELECT * FROM task_sources WHERE id = ?').get(id));
}

// Update one source entry's fields in place. null if the caller doesn't own it.
function updateTaskSource(userId, id, data) {
  if (!ownsTaskSource(userId, id)) return null;
  const now = new Date().toISOString();
  const f = taskSourceWriteFields(data);
  tx(() => {
    db.prepare(
      `UPDATE task_sources SET source_type_id=?, source_ref=?, source_url=?, source_meta=?, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(f.source_type_id, f.source_ref, f.source_url, f.source_meta, now, id, userId);
  });
  return taskSourceToApi(db.prepare('SELECT * FROM task_sources WHERE id = ?').get(id));
}

// Delete one source entry. {ok:false} if the caller doesn't own it.
function deleteTaskSource(userId, id) {
  if (!ownsTaskSource(userId, id)) return { ok: false };
  tx(() => { db.prepare('DELETE FROM task_sources WHERE id = ? AND user_id = ?').run(id, userId); });
  return { ok: true };
}

// Ownership gates + append-order helpers (all owner-scoped).
function ownsTask(userId, taskId) {
  return !!db.prepare('SELECT 1 FROM tasks WHERE id = ? AND user_id = ?').get(taskId, userId);
}
function ownsWorkLog(userId, logId) {
  return !!db.prepare('SELECT 1 FROM work_logs WHERE id = ? AND user_id = ?').get(logId, userId);
}
function nextTaskSort(userId) {
  return db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM tasks WHERE user_id = ?').get(userId).n;
}
function nextWorkLogSort(taskId) {
  return db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM work_logs WHERE task_id = ?').get(taskId).n;
}

// All of a user's tasks with rollups (log count / total minutes / first+last log
// date) plus each task's own nested work logs, oldest-task-first — the All Tasks
// page's payload (and the Tasks-picker/palette payload elsewhere, which simply
// ignores the extra field). Two queries total (not N+1): one for the tasks, one
// for every one of the user's work logs, grouped in JS by task_id.
// Milestone 7 — the lightweight base query every task list needs (id, profile
// fields, and rollups), with NO nested work_logs. Used directly by tasks:index
// (the palette/pickers/All Tasks, none of which read sessions) and as the base
// listTasks() builds on by adding workLogs — so the two channels are always
// guaranteed to agree on the same set/order/rollup numbers for every task,
// rather than risking two SQL queries drifting out of sync over time.
function getTasksIndex(userId) {
  const tasks = db.prepare(
    `WITH log_rollup AS (
       SELECT task_id, COUNT(*) AS logCount, COALESCE(SUM(minutes), 0) AS totalMinutes,
              MIN(date) AS firstDate, MAX(date) AS lastDate
         FROM work_logs WHERE user_id = ? GROUP BY task_id
     ),
     ranked_sources AS (
       SELECT ts.task_id, ts.source_ref, ts.source_url, lc.code AS source_type,
              COUNT(*) OVER (PARTITION BY ts.task_id) AS source_count,
              ROW_NUMBER() OVER (PARTITION BY ts.task_id ORDER BY ts.sort_order, ts.id) AS source_rank
         FROM task_sources ts
         LEFT JOIN lookup_codes lc ON lc.id = ts.source_type_id
        WHERE ts.user_id = ?
     ),
     source_rollup AS (
       SELECT task_id, MAX(source_count) AS source_count,
              MAX(CASE WHEN source_rank = 1 THEN source_ref END) AS source_ref_first,
              MAX(CASE WHEN source_rank = 1 THEN source_url END) AS source_url_first,
              MAX(CASE WHEN source_rank = 1 THEN source_type END) AS source_type_first,
              GROUP_CONCAT(source_ref || char(10) || source_url, char(10)) AS source_text_all
         FROM ranked_sources GROUP BY task_id
     )
     SELECT t.*, COALESCE(l.logCount, 0) AS logCount,
            COALESCE(l.totalMinutes, 0) AS totalMinutes,
            l.firstDate, l.lastDate,
            COALESCE(s.source_count, 0) AS source_count,
            s.source_ref_first, s.source_url_first, s.source_type_first, s.source_text_all
       FROM tasks t
       LEFT JOIN log_rollup l ON l.task_id = t.id
       LEFT JOIN source_rollup s ON s.task_id = t.id
      WHERE t.user_id = ?
      ORDER BY t.created_at ASC, t.id ASC`
  ).all(userId, userId, userId);
  return tasks.map(t => taskToApi(t, {
    logCount: t.logCount, totalMinutes: t.totalMinutes, firstDate: t.firstDate, lastDate: t.lastDate,
    ...taskSourceSummaryFields(t),
  }));
}

// CLIENT tasks only (§5: tasks:* is the client-domain API; see listInternalTasks
// above for the internal-domain twin). getTasksIndex itself stays unfiltered —
// pickers like the Timesheet's existing-task picker and the command palette
// deliberately offer both domains.
function listTasks(userId) {
  const index = getTasksIndex(userId).filter(t => !isInternalTaskApi(t));
  const logsByTask = new Map();
  db.prepare(`SELECT ${WORK_LOG_COLS} FROM work_logs WHERE user_id = ? ORDER BY date ASC, sort_order, id`)
    .all(userId).forEach(w => {
      const list = logsByTask.get(w.task_id) || [];
      list.push(workLogToApi(w));
      logsByTask.set(w.task_id, list);
    });
  return index.map(t => ({ ...t, workLogs: logsByTask.get(t.id) || [] }));
}

// One task in full: profile + rollups + its ordered work logs + its full
// ordered list of source entries. null if not owned.
function getTask(userId, id) {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, userId);
  if (!t) return null;
  const workLogs = db.prepare(
    `SELECT ${WORK_LOG_COLS} FROM work_logs WHERE task_id = ? AND user_id = ? ORDER BY date ASC, sort_order, id`
  ).all(id, userId).map(workLogToApi);
  const roll = db.prepare(
    `SELECT COUNT(*) AS logCount, COALESCE(SUM(minutes),0) AS totalMinutes, MIN(date) AS firstDate, MAX(date) AS lastDate
       FROM work_logs WHERE task_id = ?`
  ).get(id);
  const sources = getTaskSources(userId, id);
  return taskToApi(t, {
    logCount: roll.logCount, totalMinutes: roll.totalMinutes, firstDate: roll.firstDate, lastDate: roll.lastDate, workLogs,
    sources, sourceCount: sources.length,
  });
}

// Milestone 9 (extended by migration 035) — a task is Project work, Internal
// (department) work, work on one specific Support Year, or neither, but never
// more than one of the three: enforced here so every write path (create/update/
// link) shares one check rather than duplicating the condition. Thrown (not
// returned as {ok:false}) so it propagates through ipcMain.handle's built-in
// throw-to-rejected-promise behavior and every existing renderer call site's
// try/catch around createTask/updateTask keeps working unchanged.
// Every client task belongs to a project — client work with no
// project is no longer allowed (internal work belongs to a Department instead).
// Thrown for the same reason as assertTaskLinkExclusive below.
const CLIENT_TASK_NEEDS_PROJECT = 'A client task must belong to a project';
function assertClientTaskHasProject(projectId) {
  if (projectId == null) throw new Error(CLIENT_TASK_NEEDS_PROJECT);
}

function assertTaskLinkExclusive(projectId, departmentId, supportYearId) {
  const set = [projectId, departmentId, supportYearId].filter(v => v != null).length;
  if (set > 1) {
    throw new Error('A task cannot be linked to more than one of Project, Department, or Support Year');
  }
}

// task_field_history (migration 037) — same "diff already-resolved human
// values" pattern updateWorkLog uses for recordWorkLogHistory, scoped to a
// task's own profile fields. project_id/department_id are diffed by the
// linked project's NAME / the DEPARTMENT lookup's LABEL (not the raw id) so
// old/new values stay human-facing, matching every other history field here.
const TASK_HISTORY_FIELDS = [
  ['name', 'Name'], ['kind', 'Kind'], ['status', 'Status'], ['company', 'Company'], ['system', 'System'],
  ['project', 'Project'], ['department', 'Department'], ['source', 'Source'],
];

function projectNameById(id) {
  if (id == null) return '';
  const row = db.prepare('SELECT name FROM projects WHERE id = ?').get(id);
  return row ? (row.name || '') : '';
}

// Raw task column values (status_id/company_id/... as ids) -> the human-facing
// snapshot recordTaskHistory diffs against. Takes a plain object shaped like a
// `tasks` row (or a subset built from write-field values) so both updateTask
// (full row) and updateTaskMeta (metadata-only) can share it.
function taskHistorySnapshot(row) {
  return {
    name: row.name || '',
    // Derived from department_id, same as taskToApi's `kind` field (until
    // migration 053 adds a real column) — this is what makes a domain
    // conversion (convertTaskToInternal/convertTaskToClient) show up as a
    // "Kind: Client → Internal" history row automatically, with no separate
    // bookkeeping in the conversion functions themselves.
    kind: isInternalTaskRow(row) ? 'Internal' : 'Client',
    status: lkCode(row.status_id) || '',
    company: lkLabel(row.company_id) || '',
    system: lkLabel(row.system_id) || '',
    project: projectNameById(row.project_id),
    department: lkLabel(row.department_id) || '',
    source: row.source || '',
  };
}

// Diffs `before` against `nextValues` (both already-resolved human snapshots
// from taskHistorySnapshot) and inserts one task_field_history row per field
// that actually changed. Must be called inside the same tx() as the UPDATE —
// mirrors recordWorkLogHistory/recordClientFieldHistory: only on genuine
// edits to an existing row, never on create or delete.
function recordTaskHistory(userId, taskId, before, nextValues) {
  const now = new Date().toISOString();
  TASK_HISTORY_FIELDS.forEach(([field, label]) => {
    const oldVal = before[field] ?? '';
    const newVal = nextValues[field] ?? '';
    if (String(oldVal) === String(newVal)) return;
    db.prepare(
      `INSERT INTO task_field_history(user_id, task_id, field_name, old_value, new_value, changed_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(userId, taskId, label, String(oldVal), String(newVal), now);
  });
}

// Read-only: a task's history, newest first — mirrors getWorkLogHistory /
// getClientFieldHistory. Exported for parity; not yet wired to any UI beyond
// the tasks:field-history channel itself (same "recorded and readable, not
// yet surfaced" convention getWorkLogHistory started with).
function getTaskFieldHistory(userId, taskId) {
  return db.prepare(
    `SELECT id, field_name AS fieldName, old_value AS oldValue, new_value AS newValue, changed_at AS changedAt
       FROM task_field_history WHERE user_id = ? AND task_id = ?
       ORDER BY changed_at DESC, id DESC`
  ).all(userId, Number(taskId));
}

// Insert a standalone CLIENT task (no work logs yet — the two-level analogue
// of a "Not Yet" item). The tasks:create channel — client-domain only; see
// createInternalTask above for the internal-domain twin. Returns the full task.
function createTask(userId, data) {
  const now = new Date().toISOString();
  const f = clientTaskWriteFields(userId, data);
  assertClientTaskHasProject(f.project_id);
  assertTaskLinkExclusive(f.project_id, f.department_id, f.support_year_id);
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO tasks(user_id, name, status_id, company_id, system_id, project_id, department_id, support_year_id, source, sort_order, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(userId, f.name, f.status_id, f.company_id, f.system_id, f.project_id, f.department_id, f.support_year_id, f.source, nextTaskSort(userId), now, now).lastInsertRowid);
  });
  return getTask(userId, id);
}

// Update a CLIENT task's profile fields in place (its work logs are
// untouched). The tasks:update channel — client-domain only (§4.5/§5: a task
// can no longer be cross-linked into a Department through this path; use
// convertTaskToInternal to move it to the other domain, or updateInternalTask
// if it already is one). It CAN still change project_id — used by the actual
// link editors (the New/Edit Task modal, Projects, Client Tasks). The
// Timesheet must never call this; see updateTaskMeta below.
// Throws if `id` is currently an internal task (a shape violation, the same
// convention updateInternalTask uses in reverse). Returns the refreshed task,
// or null if the caller doesn't own it.
function updateTask(userId, id, data) {
  if (!ownsTask(userId, id)) return null;
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (isInternalTaskRow(before)) throw new Error('This is an internal task — use updateInternalTask or convertTaskToClient');
  const now = new Date().toISOString();
  const f = clientTaskWriteFields(userId, data);
  // The legacy `source` column is a fallback-only field no current UI writes
  // new data into — task origin is now tracked via the task_sources table
  // (see CLAUDE.md: "kept exactly as-is ... new/edited tasks no longer write
  // to it at all"). A caller whose payload omits `source` entirely (e.g. the
  // New/Edit Task modal, which manages sources through task_sources and never
  // includes a `source` key) must not blank it — only a caller that
  // explicitly sends a `source` key (even '') actually intends to change it.
  if (data?.source === undefined) f.source = before.source || '';
  assertClientTaskHasProject(f.project_id);
  assertTaskLinkExclusive(f.project_id, f.department_id, f.support_year_id);
  const beforeForDiff = taskHistorySnapshot(before);
  const next = taskHistorySnapshot({
    name: f.name, status_id: f.status_id, company_id: f.company_id, system_id: f.system_id,
    project_id: f.project_id, department_id: f.department_id, source: f.source,
  });
  tx(() => {
    recordTaskHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE tasks SET name=?, status_id=?, company_id=?, system_id=?, project_id=?, department_id=?, support_year_id=?, source=?, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(f.name, f.status_id, f.company_id, f.system_id, f.project_id, f.department_id, f.support_year_id, f.source, now, id, userId);
  });
  return getTask(userId, id);
}

// Metadata-only task update: name / status / company / system / source ONLY —
// never references project_id / department_id / support_year_id, in the SET
// clause or anywhere else. This is the update path the Timesheet reconciler
// (persistTimesheet) and its Edit Record modal must use: the Timesheet is a
// *session* surface and has no business writing task link columns, but its
// save flow used to call the full updateTask with a link-less payload on
// every task with a session on the viewed day — silently NULLing out any
// existing project/department link on autosave. See migration 037's own note.
// Returns the refreshed task, or null if the caller doesn't own it.
function updateTaskMeta(userId, id, data) {
  if (!ownsTask(userId, id)) return null;
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  const now = new Date().toISOString();
  const name = String(data?.name ?? '').trim();
  const status_id = lkId('ENTRY_STATUS', data?.status) ?? lkId('ENTRY_STATUS', 'IN_PROGRESS');
  // Internal-domain guard — the single
  // highest-risk edit in that plan): this path is what the Timesheet's
  // debounced autosave calls on every task with a session on the viewed day,
  // via a payload (tsTaskPayload) that always carries *some* company/system
  // string. Resolving and writing it unconditionally would silently
  // re-attach a company to an internal task on the next autosave. An internal
  // task's company/system stay hard NULL here regardless of what the payload
  // sends — mirrors the guard already below for `source`.
  const internal = isInternalTaskRow(before);
  const company_id = internal ? null : lkId('COMPANY', data?.company);
  const system_id = internal ? null : lkIdForUser(userId, 'SYSTEM', data?.system);
  // Same "don't blank a legacy fallback field the caller didn't actually send"
  // guard as updateTask() — belt-and-braces here too, since the Timesheet's
  // own payload (tsTaskPayload) always sends *some* source string, so this
  // only ever matters if a future caller's payload omits the key entirely.
  const source = (data?.source === undefined) ? (before.source || '') : String(data.source ?? '');
  const beforeForDiff = taskHistorySnapshot(before);
  const next = taskHistorySnapshot({
    name, status_id, company_id, system_id,
    project_id: before.project_id, department_id: before.department_id, source,
  });
  tx(() => {
    recordTaskHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE tasks SET name=?, status_id=?, company_id=?, system_id=?, source=?, updated_at=?
        WHERE id=? AND user_id=?`
    ).run(name, status_id, company_id, system_id, source, now, id, userId);
  });
  return getTask(userId, id);
}

// Delete a task. ON DELETE CASCADE removes its work logs (its project link simply
// vanishes with the row, exactly as a timesheet delete did before).
function deleteTask(userId, id) {
  tx(() => { db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(id, userId); });
  return { ok: true };
}

// All work logs for one task, ordered. Empty if the task isn't owned.
function listWorkLogs(userId, taskId) {
  if (!ownsTask(userId, taskId)) return [];
  return db.prepare(
    `SELECT ${WORK_LOG_COLS} FROM work_logs WHERE task_id = ? AND user_id = ? ORDER BY date ASC, sort_order, id`
  ).all(taskId, userId).map(workLogToApi);
}

// Every work session on a date, joined to its task for context — the log-centric
// "day view" the Timesheet renders (via worklogs:byDate).
function logsForDate(userId, date) {
  return db.prepare(
    `SELECT wl.id AS id, wl.task_id AS taskId, wl.date AS date, wl.description AS description,
            wl.minutes AS minutes, wl.time_type_id AS time_type_id, wl.activity_type_id AS activity_type_id,
            wl.sort_order AS sortOrder,
            t.name AS taskName, t.status_id AS status_id, t.company_id AS company_id,
            t.system_id AS system_id,
            t.source AS source, t.project_id AS projectId, t.department_id AS departmentId
            ${TASK_SOURCE_SUMMARY_COLS}
       FROM work_logs wl JOIN tasks t ON t.id = wl.task_id
      WHERE wl.user_id = ? AND wl.date = ?
      ORDER BY wl.sort_order, wl.id`
  ).all(userId, date).map(r => ({
    id: r.id, taskId: r.taskId, taskName: r.taskName || '',
    date: r.date, description: r.description || '',
    minutes: (r.minutes === null || r.minutes === undefined) ? '' : r.minutes,
    time: lkCode(r.time_type_id),
    status: lkCode(r.status_id) || 'IN_PROGRESS',
    company: lkLabel(r.company_id), system: lkLabel(r.system_id), natural: lkLabel(r.activity_type_id),
    source: r.source || '',
    projectId: r.projectId ?? null,
    departmentId: r.departmentId ?? null,
    kind: r.departmentId != null ? 'INTERNAL' : 'CLIENT',
    sortOrder: r.sortOrder ?? 0,
    ...taskSourceSummaryFields(r),
  }));
}

// Upsert ONLY the per-date employee name on the `days` metadata row, without
// touching any work sessions (used by the reworked Timesheet, which persists its
// work logs granularly via tasks:* / worklogs:*). Returns { ok }.
function setDayName(userId, date, name) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO days(user_id, date, employee_name, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?)
     ON CONFLICT(user_id, date)
     DO UPDATE SET employee_name = excluded.employee_name, updated_at = excluded.updated_at`
  ).run(userId, date, String(name ?? ''), now, now);
  return { ok: true };
}

// The employee name recorded for a date (from the `days` metadata row), or '' —
// lets the reworked Timesheet show the day's name without loading its entries.
function getDayName(userId, date) {
  const d = getDayRow(userId, date);
  return d ? (d.employee_name || '') : '';
}

// Add a work session to a task the user owns. Returns the refreshed task (with its
// logs) plus the new log id, or { ok:false } when the task isn't owned.
function addWorkLog(userId, taskId, data) {
  if (!ownsTask(userId, taskId)) return { ok: false, error: 'task not found' };
  const now = new Date().toISOString();
  const f = workLogWriteFields(data);
  let id;
  tx(() => {
    id = Number(db.prepare(
      `INSERT INTO work_logs(user_id, task_id, date, description, minutes, time_type_id, activity_type_id, sort_order, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`
    ).run(userId, taskId, f.date, f.description, f.minutes, f.time_type_id, f.activity_type_id, nextWorkLogSort(taskId), now, now).lastInsertRowid);
    autoAdvanceTaskStatus(userId, taskId);
  });
  return { ok: true, id, task: getTask(userId, taskId) };
}

// Milestone 10 — logging a session against an OPEN task moves it to
// IN_PROGRESS automatically, one less manual status click on the common
// "just started working on it" path. Never touches BLOCKED/DONE (the WHERE
// clause only matches a task currently at OPEN) and is a completely ordinary
// UPDATE — the same shape any manual status edit already writes, no special
// audit trail needed beyond that.
function autoAdvanceTaskStatus(userId, taskId) {
  const openId = lkId('ENTRY_STATUS', 'OPEN');
  const inProgressId = lkId('ENTRY_STATUS', 'IN_PROGRESS');
  if (openId == null || inProgressId == null) return;
  db.prepare('UPDATE tasks SET status_id = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status_id = ?')
    .run(inProgressId, new Date().toISOString(), taskId, userId, openId);
}

// Field-def list — same shape/role as the Clients-page history fields above
// (VPN_HISTORY_FIELDS etc.): which columns participate in the diff, and the
// human label for each. No field here is sensitive (work_logs carries no
// credentials), so there's no third "sensitive" element to mask. time_type_id
// and activity_type_id are diffed by their lookup CODE, not the raw FK id, so
// old/new values stay a human-facing string — the same intent client_field_history's
// fields have by simply being plain TEXT columns already.
const WORK_LOG_HISTORY_FIELDS = [
  ['date', 'Date'], ['description', 'Description'], ['minutes', 'Minutes'],
  ['time_type_id', 'Time Type'], ['activity_type_id', 'Natural'],
];

// Diffs `before` against `nextValues` (both keyed by the column names above)
// and inserts one work_log_history row per field that actually changed. Must
// be called inside the same tx() as the UPDATE — mirrors recordClientFieldHistory
// exactly: only on genuine edits to an existing row, never on create or delete.
function recordWorkLogHistory(userId, workLogId, before, nextValues) {
  const now = new Date().toISOString();
  WORK_LOG_HISTORY_FIELDS.forEach(([column, label]) => {
    const oldVal = before[column] ?? '';
    const newVal = nextValues[column] ?? '';
    if (String(oldVal) === String(newVal)) return;
    db.prepare(
      `INSERT INTO work_log_history(user_id, work_log_id, field_name, old_value, new_value, changed_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(userId, workLogId, label, String(oldVal), String(newVal), now);
  });
}

// Read-only: a work log's history, newest first — mirrors getClientFieldHistory.
function getWorkLogHistory(userId, workLogId) {
  return db.prepare(
    `SELECT id, field_name AS fieldName, old_value AS oldValue, new_value AS newValue, changed_at AS changedAt
       FROM work_log_history WHERE user_id = ? AND work_log_id = ?
       ORDER BY changed_at DESC, id DESC`
  ).all(userId, Number(workLogId));
}

// Update a work log in place. Returns { ok, task } with the refreshed parent task.
function updateWorkLog(userId, id, data) {
  if (!ownsWorkLog(userId, id)) return { ok: false, error: 'work log not found' };
  const before = db.prepare('SELECT * FROM work_logs WHERE id = ?').get(id);
  const now = new Date().toISOString();
  const f = workLogWriteFields(data);
  const beforeForDiff = {
    date: before.date, description: before.description, minutes: before.minutes,
    time_type_id: lkCode(before.time_type_id), activity_type_id: lkCode(before.activity_type_id),
  };
  const next = {
    date: f.date, description: f.description, minutes: f.minutes,
    time_type_id: lkCode(f.time_type_id), activity_type_id: lkCode(f.activity_type_id),
  };
  let taskId;
  tx(() => {
    recordWorkLogHistory(userId, id, beforeForDiff, next);
    db.prepare(
      `UPDATE work_logs SET date=?, description=?, minutes=?, time_type_id=?, activity_type_id=?, updated_at=? WHERE id=? AND user_id=?`
    ).run(f.date, f.description, f.minutes, f.time_type_id, f.activity_type_id, now, id, userId);
    taskId = db.prepare('SELECT task_id FROM work_logs WHERE id = ?').get(id)?.task_id;
  });
  return { ok: true, task: (taskId != null) ? getTask(userId, taskId) : null };
}

// Reassign a work log to a different task the user owns — e.g. it was logged
// against the wrong task and needs moving without touching its own session
// fields. Appends it to the end of the target task's sessions and records a
// 'Task' work_log_history entry (by task NAME, not id, matching every other
// history field's human-facing convention). Returns the refreshed source and
// target tasks so the caller can re-render whichever it's showing; { ok:false }
// if the work log or the target task isn't owned by this user.
function moveWorkLog(userId, workLogId, targetTaskId) {
  if (!ownsWorkLog(userId, workLogId)) return { ok: false, error: 'work log not found' };
  if (!ownsTask(userId, targetTaskId)) return { ok: false, error: 'task not found' };
  const wl = db.prepare('SELECT task_id FROM work_logs WHERE id = ?').get(workLogId);
  const fromTaskId = wl.task_id;
  if (fromTaskId === Number(targetTaskId)) {
    return { ok: true, fromTask: getTask(userId, fromTaskId), toTask: getTask(userId, targetTaskId) };
  }
  const now = new Date().toISOString();
  tx(() => {
    const fromName = db.prepare('SELECT name FROM tasks WHERE id = ?').get(fromTaskId)?.name || '(untitled task)';
    const toName = db.prepare('SELECT name FROM tasks WHERE id = ?').get(targetTaskId)?.name || '(untitled task)';
    db.prepare(
      `INSERT INTO work_log_history(user_id, work_log_id, field_name, old_value, new_value, changed_at)
       VALUES (?, ?, 'Task', ?, ?, ?)`
    ).run(userId, workLogId, fromName, toName, now);
    db.prepare(
      `UPDATE work_logs SET task_id=?, sort_order=?, updated_at=? WHERE id=? AND user_id=?`
    ).run(targetTaskId, nextWorkLogSort(targetTaskId), now, workLogId, userId);
  });
  return { ok: true, fromTask: getTask(userId, fromTaskId), toTask: getTask(userId, targetTaskId) };
}

// Merge `sourceTaskId` into `targetTaskId`: moves every one of the source's
// work_logs onto the target (appended after its existing sessions, relative
// order among the moved logs preserved) and deletes the now-empty source task.
// Mirrors moveWorkLog's per-log work_log_history entry (field 'Task', by name)
// so the audit trail reads the same whether a session moved individually or as
// part of a merge. The TARGET task's own fields are never touched — this is a
// one-way absorption, not a field-level merge. Returns the ids that moved (so
// the caller's undo can move them back onto a recreated source task via
// moveWorkLog, rather than recreating the work_log rows and losing their
// history) and the refreshed target task.
function mergeTasks(userId, sourceTaskId, targetTaskId) {
  if (!ownsTask(userId, sourceTaskId)) return { ok: false, error: 'source task not found' };
  if (!ownsTask(userId, targetTaskId)) return { ok: false, error: 'target task not found' };
  if (Number(sourceTaskId) === Number(targetTaskId)) return { ok: false, error: 'cannot merge a task into itself' };
  // Client and Internal are separate domains — a
  // merge moves the source's sessions onto the target's classification, so
  // merging across domains would silently reclassify them. Use
  // convertTaskToInternal/convertTaskToClient first if that's genuinely intended.
  const sourceRow = db.prepare('SELECT department_id FROM tasks WHERE id = ?').get(sourceTaskId);
  const targetRow = db.prepare('SELECT department_id FROM tasks WHERE id = ?').get(targetTaskId);
  if (isInternalTaskRow(sourceRow) !== isInternalTaskRow(targetRow)) {
    return { ok: false, error: 'cannot merge a client task with an internal task' };
  }
  const now = new Date().toISOString();
  let movedWorkLogIds = [];
  tx(() => {
    const sourceName = db.prepare('SELECT name FROM tasks WHERE id = ?').get(sourceTaskId)?.name || '(untitled task)';
    const targetName = db.prepare('SELECT name FROM tasks WHERE id = ?').get(targetTaskId)?.name || '(untitled task)';
    const logs = db.prepare('SELECT id FROM work_logs WHERE task_id = ? AND user_id = ? ORDER BY sort_order')
      .all(sourceTaskId, userId);
    movedWorkLogIds = logs.map(l => l.id);
    let sort = nextWorkLogSort(targetTaskId);
    logs.forEach(({ id }) => {
      db.prepare(
        `INSERT INTO work_log_history(user_id, work_log_id, field_name, old_value, new_value, changed_at)
         VALUES (?, ?, 'Task', ?, ?, ?)`
      ).run(userId, id, sourceName, targetName, now);
      db.prepare('UPDATE work_logs SET task_id=?, sort_order=?, updated_at=? WHERE id=? AND user_id=?')
        .run(targetTaskId, sort++, now, id, userId);
    });
    db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(sourceTaskId, userId);
  });
  return { ok: true, movedWorkLogIds, task: getTask(userId, targetTaskId) };
}

// Delete a work log. Returns { ok, task } with the (still-standing) parent task so
// the caller can re-render; the task itself is never removed here.
function deleteWorkLog(userId, id) {
  let taskId;
  tx(() => {
    taskId = db.prepare('SELECT task_id FROM work_logs WHERE id = ? AND user_id = ?').get(id, userId)?.task_id;
    db.prepare('DELETE FROM work_logs WHERE id = ? AND user_id = ?').run(id, userId);
  });
  return { ok: true, task: (taskId != null) ? getTask(userId, taskId) : null };
}

// ── Window prefs (this machine only) ──────────────────────────────────────────
function loadPrefs() {
  const v = machineGet('window_prefs');
  return v ? safeParse(v, {}) : {};
}
function savePrefs(prefs) {
  try { machineSet('window_prefs', JSON.stringify(prefs)); } catch { /* non-critical */ }
}

// ── Login rate-limit failures (this machine only, same convention as window
// prefs above) — persists auth.js's per-username failure count + lockout
// expiry across app restarts, keyed by lowercased username, so restarting the
// app can no longer be used to clear a lockout. auth.js is the only caller;
// this never reaches the renderer or main.js.
function loadLoginFailures() {
  const v = machineGet('login_failures');
  return v ? safeParse(v, {}) : {};
}
function saveLoginFailures(failures) {
  try { machineSet('login_failures', JSON.stringify(failures)); } catch { /* non-critical */ }
}

// ── UI state (Milestone 11 — this machine only, same convention as window
// prefs above): last active module + per-module filter state, so the renderer
// can land back where the user left off instead of always Analytics. Exposed
// to the renderer (unlike window_prefs, which main.js reads/writes for itself
// before any window exists) since only the renderer knows which module/filter
// UI is active. One JSON blob, same shape as the renderer's own in-memory
// `uiState` object — db.js never interprets its contents.
function loadUiState(userId) {
  const row = db.prepare('SELECT value FROM user_ui_state WHERE user_id = ?').get(userId);
  const v = row?.value;
  return v ? safeParse(v, {}) : {};
}

function workspaceSearchQuery(text) {
  const tokens = String(text ?? '').normalize('NFKC').match(/[\p{L}\p{N}_-]+/gu) || [];
  return tokens.slice(0, 12).map(token => `"${token.replaceAll('"', '""')}"*`).join(' AND ');
}

// Bounded, user-scoped search for the command palette. Blank queries return
// recently touched items; nonblank queries use migration 046's FTS5 index.
function searchWorkspace(userId, text, requestedLimit = 30) {
  const limit = Math.max(1, Math.min(50, Number(requestedLimit) || 30));
  const query = workspaceSearchQuery(text);
  const rows = query
    ? db.prepare(
      `SELECT kind, entity_id AS id, title, subtitle, updated_at AS updatedAt, bm25(workspace_search) AS rank
         FROM workspace_search
        WHERE workspace_search MATCH ? AND user_id = ?
        ORDER BY rank, updated_at DESC LIMIT ?`
    ).all(query, Number(userId), limit)
    : db.prepare(
      `SELECT kind, entity_id AS id, title, subtitle, updated_at AS updatedAt, 0 AS rank
         FROM workspace_search WHERE user_id = ?
        ORDER BY updated_at DESC LIMIT ?`
    ).all(Number(userId), limit);
  return rows.map(row => ({
    kind: row.kind,
    id: /^\d+$/.test(String(row.id)) ? Number(row.id) : String(row.id),
    title: row.title || '',
    subtitle: row.subtitle || '',
    updatedAt: row.updatedAt || '',
  }));
}
// Machine-local preference/draft blobs are capped so a runaway payload (e.g. a
// very large pasted document) can't balloon a row that gets rewritten whole on
// every debounce tick. The caller already has the pre-save value in memory, so
// silently refusing an oversized write just means "the last change before the
// limit was hit didn't persist" rather than corrupting anything.
const UI_BLOB_MAX_BYTES = 256 * 1024;

function saveUiState(userId, state) {
  try {
    const json = JSON.stringify(state || {});
    if (Buffer.byteLength(json, 'utf8') > UI_BLOB_MAX_BYTES) {
      console.error(`saveUiState: payload exceeds ${UI_BLOB_MAX_BYTES} bytes, not saved`);
      return;
    }
    db.prepare(`INSERT INTO user_ui_state(user_id, value) VALUES(?, ?)
                ON CONFLICT(user_id) DO UPDATE SET value = excluded.value`)
      .run(userId, json);
  } catch { /* non-critical */ }
}

// Knowledge Hub editor recovery draft — deliberately NOT part of ui_state
// (loadUiState/saveUiState above). The editor snapshots on every keystroke
// (including the notes text), and folding that into the shared ui_state blob
// meant a large document rewrote filters/lastModule/etc. on every debounce
// tick too. One row, its own key, same size cap.
function loadKnowledgeDraft(userId) {
  const raw = userGet(userId, 'knowledge_draft');
  return raw ? safeParse(raw, null) : null;
}
function saveKnowledgeDraft(userId, draft) {
  if (draft == null) { db.prepare('DELETE FROM user_settings WHERE user_id = ? AND key = ?').run(userId, 'knowledge_draft'); return; }
  const json = JSON.stringify(draft);
  if (Buffer.byteLength(json, 'utf8') > UI_BLOB_MAX_BYTES) {
    console.error(`saveKnowledgeDraft: payload exceeds ${UI_BLOB_MAX_BYTES} bytes, not saved`);
    return;
  }
  userSet(userId, 'knowledge_draft', json);
}

// ── Per-account UI preferences ────────────────────────────────────────────────
// theme/density/canvas/motion/sidebar/timesheet view used to live only in
// localStorage, which is machine-wide, not per-account: a second person
// logging into the same Windows account's copy of the app inherited whatever
// the first person last chose. Stored in the existing user_settings key/value
// table (no migration needed) under a 'pref_' prefix, one row per preference.
const USER_PREFERENCES = {
  theme: { default: 'light', allowed: ['light', 'dark'] },
  density: { default: 'balanced', allowed: ['compact', 'balanced', 'spacious'] },
  canvas: { default: 'calm', allowed: ['calm', 'structured'] },
  motion: { default: 'reduced', allowed: ['gentle', 'reduced'] },
  scale: { default: '100', allowed: ['80', '90', '100', '110'] },
  sidebar: { default: 'expanded', allowed: ['expanded', 'compact'] },
  // The sidebar's colour: the page colour (light, the default) or a dark rail.
  sidebarTone: { default: 'light', allowed: ['light', 'dark'] },
  timesheetView: { default: 'grouped', allowed: ['grouped', 'flat'] },
  // Pages this account switched off in Settings → Pages: a comma-separated
  // list of module keys, '' when every page is shown. Overview and Settings
  // can never be hidden, so they are not in the list. This only hides — the
  // data stays, and switching a page back on brings everything back.
  hiddenPages: { default: '', normalize: normalizeHiddenPages },
  // The account's weekend: days of the week as JS getDay() numbers
  // (0 = Sunday … 6 = Saturday), comma-separated; '' means no weekend. A new
  // session dated on one of these days starts as Over Time. Friday + Saturday
  // by default.
  weekendDays: { default: '5,6', normalize: normalizeWeekendDays },
};
// The canonical stored form (Sunday-first, no repeats), or null when a part is
// not a day number.
function normalizeWeekendDays(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.some(p => !/^[0-6]$/.test(p))) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => a - b).join(',');
}
const HIDEABLE_PAGES = ['timesheet', 'reports', 'internal-tasks', 'subscriptions', 'companydocs',
  'infrastructure', 'templates', 'knowledge', 'outsource', 'clients', 'all-tasks', 'pfm'];
// The canonical stored form (known keys, no repeats, in menu order), or null
// when the value names a page that does not exist.
function normalizeHiddenPages(raw) {
  if (typeof raw !== 'string') return null;
  const keys = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (keys.some(k => !HIDEABLE_PAGES.includes(k))) return null;
  return HIDEABLE_PAGES.filter(k => keys.includes(k)).join(',');
}
function readPreference(cfg, raw) {
  if (cfg.normalize) {
    const value = raw == null ? null : cfg.normalize(raw);
    return value == null ? cfg.default : value;
  }
  return cfg.allowed.includes(raw) ? raw : cfg.default;
}
function getUserPreferences(userId) {
  const out = {};
  for (const [key, cfg] of Object.entries(USER_PREFERENCES)) {
    out[key] = readPreference(cfg, userGet(userId, 'pref_' + key));
  }
  return out;
}
function setUserPreference(userId, key, value) {
  const cfg = USER_PREFERENCES[key];
  if (!cfg) throw new Error(`Unknown preference: ${key}`);
  if (cfg.normalize) {
    const normalized = cfg.normalize(value);
    if (normalized == null) throw new Error(`Invalid value for ${key}: ${value}`);
    value = normalized;
  } else if (!cfg.allowed.includes(value)) {
    throw new Error(`Invalid value for ${key}: ${value}`);
  }
  userSet(userId, 'pref_' + key, value);
  return { ok: true };
}

// ── Lifecycle / backup ──────────────────────────────────────────────────────
// Checkpoint the WAL into the main DB file and close the handle cleanly. Called
// on app quit so we don't leave a large -wal file behind.
function close() {
  if (!db) return;
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
  try { db.close(); } catch { /* already closing */ }
  db = undefined;
  lkInvalidate();
}

// Copy the live database to `destPath`. Checkpoints first so the single .db file
// is complete and self-contained (no need to also copy -wal/-shm).
function backup(destPath) {
  if (!db) throw new Error('database not open');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(path.join(userDataDir, 'cooperation-tools.db'), destPath);
}

function dbPath() {
  return path.join(userDataDir, 'cooperation-tools.db');
}

// ── Maintenance panel (Milestone 6) ─────────────────────────────────────────
// Lists the auto-rotated snapshots in <userData>/backups/ (name/mtime/size),
// newest first. Read-only.
function listBackups() {
  const dir = path.join(userDataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => /^cooperation-tools-.*\.db$/.test(f))
    .map(f => {
      const stat = fs.statSync(path.join(dir, f));
      return { name: f, mtime: stat.mtime.toISOString(), size: stat.size };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}

function validateBackupCandidate(file) {
  let candidate;
  try {
    candidate = new DatabaseSync(file, { readOnly: true });
    const integrity = candidate.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      return { ok: false, error: 'Backup failed SQLite integrity_check' };
    }
    const fk = candidate.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) return { ok: false, error: 'Backup contains dangling foreign-key references' };
    const required = new Set(candidate.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'`
    ).all().map(r => r.name));
    for (const name of ['users', 'schema_migrations', 'tasks', 'work_logs']) {
      if (!required.has(name)) return { ok: false, error: `Backup is missing required table: ${name}` };
    }
    const candidateHead = Number(candidate.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v ?? -1);
    const currentHead = Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v ?? -1);
    if (candidateHead < 0 || candidateHead > currentHead) {
      return { ok: false, error: 'Backup schema is not compatible with this app version' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: 'Backup could not be validated: ' + String(err?.message || err) };
  } finally {
    try { candidate?.close(); } catch { /* best effort */ }
  }
}

// Restore the live DB from one of the files listBackups() returns — the single
// riskiest operation in the app, since it replaces the live data file wholesale.
// Never accepts an arbitrary path from the renderer: `backupFilename` is
// resolved to a basename and checked against the real backups/ directory
// listing before anything is touched. Takes a forced pre-restore backup
// (outside backups/, mirroring migration 032's pre-encryption-backup pattern)
// BEFORE closing the connection, so a mistaken restore is itself always
// recoverable. Does not touch Electron (app.relaunch/exit) — main.js's IPC
// handler does that immediately after this returns ok, since the app must
// restart for a fresh db.openConnection() to pick up the restored file.
function restoreBackup(backupFilename) {
  const safeName = path.basename(String(backupFilename || ''));
  const match = listBackups().find(b => b.name === safeName);
  if (!match) return { ok: false, error: 'backup not found' };

  const srcFile = path.join(userDataDir, 'backups', safeName);
  const liveFile = dbPath();

  const validation = validateBackupCandidate(srcFile);
  if (!validation.ok) return validation;

  const preRestoreDir = path.join(userDataDir, 'pre-restore-backup');
  fs.mkdirSync(preRestoreDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backup(path.join(preRestoreDir, `cooperation-tools-PRE-RESTORE-${stamp}.db`));

  close(); // checkpoints + closes — must happen before the live file is replaced

  for (const suffix of ['-wal', '-shm']) {
    const stale = liveFile + suffix;
    if (fs.existsSync(stale)) fs.rmSync(stale, { force: true });
  }
  fs.copyFileSync(srcFile, liveFile);

  return { ok: true };
}

// PRAGMA integrity_check + foreign_key_check against the live DB — entirely
// read-only, safe to run any time.
function checkIntegrity() {
  const integrityRows = db.prepare('PRAGMA integrity_check').all();
  const ok = integrityRows.length === 1 && integrityRows[0].integrity_check === 'ok';
  const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
  return {
    ok: ok && fkViolations.length === 0,
    integrityMessages: ok ? [] : integrityRows.map(r => r.integrity_check),
    foreignKeyViolations: fkViolations,
  };
}

// ── Full Backup (Milestone 8) ───────────────────────────────────────────────
// One action that captures everything the app owns — not just the DB. Copies
// the checkpointed DB, the projects/, company_documents/, knowledge_hub/ and project_finance/ file trees, and
// the rotating backups/ snapshots into a single new timestamped folder, plus
// a manifest.json summary. `desktopDir` is passed in by the caller (main.js
// resolves app.getPath('desktop')) — db.js never imports electron, the same
// separation configureCredentialEncryption() already established. Read-only
// with respect to <userData>: nothing here is written back into it.

// Recursively copies `src` into `dest`. A missing `src` is not an error (a
// fresh-ish install may have no projects/, company_documents/, or knowledge_hub/ yet) — it's
// reported via `existed: false` so the manifest can note it was skipped.
function copyDirRecursive(src, dest) {
  let count = 0, bytes = 0;
  if (!fs.existsSync(src)) return { count, bytes, existed: false };
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      const sub = copyDirRecursive(s, d);
      count += sub.count; bytes += sub.bytes;
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
      count++;
      bytes += fs.statSync(s).size;
    }
    // symlinks/sockets etc. skipped — these trees only ever hold plain files
  }
  return { count, bytes, existed: true };
}

// Read-only recovery-readiness snapshot for administrators. This deliberately
// combines database health, backup validation, attachment reachability, storage
// headroom, and encryption portability in one place so a green integrity check
// cannot be mistaken for a complete recovery plan.
function getSystemDiagnostics() {
  const integrity = checkIntegrity();
  const backups = listBackups();
  const backupResults = backups.map(item => ({
    ...item,
    ...validateBackupCandidate(path.join(userDataDir, 'backups', item.name)),
  }));
  const missingFiles = [];
  let referencedFiles = 0;
  for (const [table, column] of [
    ['company_documents', 'file_path'],
    ['knowledge_attachments', 'file_path'],
    ['pfm_version_files', 'file_path'],
    ['pfm_stage_files', 'file_path'],
  ]) {
    const rows = db.prepare(`SELECT id, ${column} AS filePath FROM "${table}" WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
    for (const row of rows) {
      referencedFiles++;
      try {
        if (!fs.existsSync(resolveStoredPath(row.filePath))) missingFiles.push({ table, id: row.id, path: row.filePath });
      } catch {
        missingFiles.push({ table, id: row.id, path: row.filePath });
      }
    }
  }
  const fileSize = file => {
    try { return fs.statSync(file).size; } catch { return 0; }
  };
  let freeBytes = null;
  try { freeBytes = Number(fs.statfsSync(userDataDir).bavail) * Number(fs.statfsSync(userDataDir).bsize); } catch {}
  const schemaHead = Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v || 0);
  const searchRows = Number(db.prepare('SELECT COUNT(*) AS n FROM workspace_search').get()?.n || 0);
  return {
    generatedAt: new Date().toISOString(),
    appVersion: getAppVersion() || '',
    schemaHead,
    sqliteVersion: db.prepare('SELECT sqlite_version() AS v').get().v,
    journalMode: db.prepare('PRAGMA journal_mode').get().journal_mode,
    foreignKeysEnabled: Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1,
    integrity,
    dataDirectory: userDataDir,
    databaseBytes: fileSize(dbPath()),
    walBytes: fileSize(dbPath() + '-wal'),
    freeBytes,
    users: Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n),
    workspaceSearchRows: searchRows,
    referencedFiles,
    missingFiles,
    backups: {
      count: backupResults.length,
      validCount: backupResults.filter(item => item.ok).length,
      latest: backupResults[0] || null,
      invalid: backupResults.filter(item => !item.ok).map(item => ({ name: item.name, error: item.error })),
    },
    credentialEncryptionAvailable: isCredentialEncryptionAvailable(),
    credentialPortability: 'Encrypted client passwords and secret keys are tied to the Windows account that created them. '
      + 'Take a Full Backup with a passphrase to move them to another account or computer.',
    // Credentials this install holds the wrong key for. Normally 0. A non-zero
    // count is the readable form of "this database came from somewhere else" —
    // the data is intact, but these need unlocking from a passphrase-protected
    // backup or re-entering.
    unreadableCredentials: countUnreadableCredentials(),
  };
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function buildBackupFileInventory(root) {
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile() && ent.name !== 'manifest.json') {
        const stat = fs.statSync(abs);
        files.push({
          path: path.relative(root, abs).split(path.sep).join('/'),
          size: stat.size,
          sha256: sha256File(abs),
        });
      }
    }
  };
  walk(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function getAppVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version; }
  catch { return null; }
}

// The current folder-name prefix db.fullBackup() writes, plus every prefix a
// full-backup folder may legitimately carry (including pre-rebrand backups).
// main.js's maintenance:openBackupFolder handler imports this exact list so
// the two can never drift apart again.
const FULL_BACKUP_PREFIXES = ['OfficeONE-Backup-', 'CooperationTools-Backup-'];

// `options.passphrase` makes the bundle portable: every credential in the
// bundle's copy of the database is re-wrapped from this machine's key to a
// passphrase-derived one, so the backup can be restored on another machine or
// under another Windows account. Without it the bundle is same-machine only —
// see the PORTABLE_MARKER block. Internal recovery points never pass one.
function fullBackup(desktopDir, options = {}) {
  if (!db) throw new Error('database not open');
  const passphrase = options.passphrase || '';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
  const destRoot = path.join(desktopDir, `${FULL_BACKUP_PREFIXES[0]}${stamp}`);
  fs.mkdirSync(destRoot, { recursive: true });

  // Checkpointed DB copy — self-contained, no -wal/-shm needed (mirrors db:backup).
  backup(path.join(destRoot, 'cooperation-tools.db'));

  // Re-wrap the COPY's credentials before anything measures or checksums it, so
  // the manifest describes the file the bundle actually ships. The live database
  // is never touched.
  let credentialEnvelope = null;
  if (passphrase) {
    const portable = exportPortableCredentials(path.join(destRoot, 'cooperation-tools.db'), passphrase);
    if (!portable.ok) {
      fs.rmSync(destRoot, { recursive: true, force: true });
      return { ok: false, error: portable.error };
    }
    credentialEnvelope = portable.envelope;
  }

  const folders = {};
  for (const [key, srcDir] of [
    ['projects', projectsRootDir()],
    ['company_documents', companyDocumentsRootDir()],
    ['knowledge_hub', knowledgeRootDir()],
    ['project_finance', pfmRootDir()],
    ['backups', path.join(userDataDir, 'backups')],
  ]) {
    const destDir = path.join(destRoot, key);
    const res = copyDirRecursive(srcDir, destDir);
    fs.mkdirSync(destDir, { recursive: true }); // always present, even empty, for a consistent folder shape
    folders[key] = res.existed
      ? { fileCount: res.count, byteCount: res.bytes }
      : { fileCount: 0, byteCount: 0, skipped: true };
  }

  const headRow = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
  const tableNames = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`
  ).all().map(r => r.name);
  const tableRowCounts = {};
  for (const t of tableNames) tableRowCounts[t] = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;

  const dbBytes = fs.statSync(path.join(destRoot, 'cooperation-tools.db')).size;
  const totalFileCount = 1 + Object.values(folders).reduce((n, f) => n + f.fileCount, 0);
  const totalByteCount = dbBytes + Object.values(folders).reduce((n, f) => n + f.byteCount, 0);

  const manifest = {
    appVersion: getAppVersion(),
    createdAt: new Date().toISOString(),
    schemaHead: headRow ? headRow.v : null,
    tableRowCounts,
    folders,
    totalFileCount,
    totalByteCount,
    // Present only on a passphrase-protected bundle. Carries the KDF parameters
    // and salt (not the key, and not the passphrase) plus a verifier blob that
    // lets a restore reject a wrong passphrase before it swaps any file in.
    credentialEnvelope,
    fileInventory: buildBackupFileInventory(destRoot),
  };
  fs.writeFileSync(path.join(destRoot, 'manifest.json'), JSON.stringify(manifest, null, 2));

  return { ok: true, path: destRoot, manifest };
}

const FULL_BACKUP_DIRS = ['projects', 'company_documents', 'knowledge_hub', 'project_finance', 'backups'];

// Folder names older bundles used for a directory that has since been renamed,
// as { currentName: legacyName }. copyDirRecursive() silently no-ops on a
// missing source, so without a map here a Full Restore of an older bundle would
// succeed while quietly dropping every file under the renamed directory. Same
// spirit as FULL_BACKUP_PREFIXES accepting the pre-rebrand folder prefix: old
// backups must keep restoring.
//
// Currently empty — no upload directory in a restorable bundle carries an old
// name. Add an entry here rather than renaming a directory silently.
const FULL_BACKUP_LEGACY_DIRS = {};

// The directory inside `bundleDir` that holds `dir`'s content — the current
// name when present, otherwise the legacy name if that is what this bundle has.
function resolveBackupSourceDir(bundleDir, dir) {
  const current = path.join(bundleDir, dir);
  if (fs.existsSync(current)) return current;
  const legacy = FULL_BACKUP_LEGACY_DIRS[dir];
  if (legacy) {
    const legacyPath = path.join(bundleDir, legacy);
    if (fs.existsSync(legacyPath)) return legacyPath;
  }
  return current;
}

function inspectFullBackup(bundleDir) {
  const root = path.resolve(String(bundleDir || ''));
  try {
    if (!fs.statSync(root).isDirectory()) return { ok: false, error: 'Selected backup is not a folder' };
  } catch {
    return { ok: false, error: 'Selected backup folder does not exist' };
  }
  // Accept any known full-backup prefix (current + legacy pre-rebrand) so
  // older backups still restore.
  const base = path.basename(root);
  if (!FULL_BACKUP_PREFIXES.some(prefix => base.startsWith(prefix))) {
    return { ok: false, error: 'Selected folder is not an Office ONE full backup' };
  }

  const manifestFile = path.join(root, 'manifest.json');
  const candidateDb = path.join(root, 'cooperation-tools.db');
  if (!fs.existsSync(manifestFile) || !fs.existsSync(candidateDb)) {
    return { ok: false, error: 'Full backup is missing its manifest or database' };
  }

  let manifest;
  try {
    const stat = fs.statSync(manifestFile);
    if (stat.size > 25 * 1024 * 1024) return { ok: false, error: 'Backup manifest is unexpectedly large' };
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (err) {
    return { ok: false, error: 'Backup manifest could not be read: ' + String(err?.message || err) };
  }

  const dbValidation = validateBackupCandidate(candidateDb);
  if (!dbValidation.ok) return dbValidation;

  const warnings = [];
  const inventory = Array.isArray(manifest.fileInventory) ? manifest.fileInventory : null;
  if (inventory) {
    const seen = new Set();
    for (const item of inventory) {
      const rel = String(item?.path || '');
      if (!rel || seen.has(rel)) return { ok: false, error: 'Backup manifest contains an invalid file inventory' };
      seen.add(rel);
      let abs;
      try { abs = resolveInside(root, ...rel.split('/')); }
      catch { return { ok: false, error: 'Backup manifest contains an unsafe file path' }; }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        return { ok: false, error: 'Backup file is missing: ' + rel };
      }
      const size = fs.statSync(abs).size;
      if (size !== Number(item.size) || sha256File(abs) !== item.sha256) {
        return { ok: false, error: 'Backup file failed checksum validation: ' + rel };
      }
    }
    if (!seen.has('cooperation-tools.db')) {
      return { ok: false, error: 'Backup manifest does not cover the database file' };
    }
  } else {
    warnings.push('This backup predates file checksums; database and attachment references were still validated.');
  }

  let candidate;
  try {
    candidate = new DatabaseSync(candidateDb, { readOnly: true });
    const actualHead = Number(candidate.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v ?? -1);
    if (Number(manifest.schemaHead) !== actualHead) {
      return { ok: false, error: 'Backup manifest schema version does not match its database' };
    }
    // project_documents is gone since migration 081 but still checked: older backups have it.
    const refs = [
      ['project_documents', 'file_path'],
      ['company_documents', 'file_path'],
      ['knowledge_attachments', 'file_path'],
      ['pfm_version_files', 'file_path'],
      ['pfm_stage_files', 'file_path'],
    ];
    for (const [table, column] of refs) {
      const exists = candidate.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!exists) continue;
      const rows = candidate.prepare(`SELECT ${column} AS filePath FROM "${table}" WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
      for (const row of rows) {
        const rel = String(row.filePath || '');
        let abs;
        try {
          if (path.isAbsolute(rel)) throw new Error('absolute path');
          abs = resolveInside(root, rel);
        } catch {
          return { ok: false, error: `Backup database contains an unsafe file path in ${table}` };
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return { ok: false, error: `Backup is missing a file referenced by ${table}: ${rel}` };
        }
      }
    }
  } catch (err) {
    return { ok: false, error: 'Backup attachment references could not be validated: ' + String(err?.message || err) };
  } finally {
    try { candidate?.close(); } catch {}
  }

  return {
    ok: true,
    path: root,
    name: path.basename(root),
    manifest: {
      appVersion: manifest.appVersion || '',
      createdAt: manifest.createdAt || '',
      schemaHead: manifest.schemaHead,
      totalFileCount: Number(manifest.totalFileCount) || 0,
      totalByteCount: Number(manifest.totalByteCount) || 0,
    },
    // Whether this bundle's credentials are passphrase-protected, so the UI can
    // ask for one before restoring. The envelope itself is deliberately not
    // returned to the renderer — restore reads it from the manifest itself.
    credentialsPortable: !!(manifest.credentialEnvelope && manifest.credentialEnvelope.salt),
    warnings,
  };
}

// The envelope, read straight from a bundle's manifest. Kept main-process side:
// restoreFullBackup() needs it, the renderer only needs to know one exists.
function readBackupCredentialEnvelope(bundleDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(path.resolve(String(bundleDir || '')), 'manifest.json'), 'utf8'));
    const env = manifest.credentialEnvelope;
    return env && env.salt ? env : null;
  } catch { return null; }
}

// `options.passphrase` unlocks a portable bundle (see PORTABLE_MARKER). It is
// checked against the manifest's verifier BEFORE anything is staged or swapped,
// so a typo costs nothing — the alternative is discovering it once the database
// has already been replaced.
//
// A portable bundle restored WITHOUT a passphrase still restores: the data is
// all there and the credentials stay in their `enc:p1:` form, which
// readCredential() reports as unreadable rather than rendering. The result says
// so, and importPortableCredentials() can finish the job later.
function restoreFullBackup(bundleDir, options = {}) {
  const inspection = inspectFullBackup(bundleDir);
  if (!inspection.ok) return inspection;

  const envelope = readBackupCredentialEnvelope(bundleDir);
  const passphrase = options.passphrase || '';
  if (envelope && passphrase) {
    let key;
    try { key = derivePortableKey(passphrase, envelope.salt, envelope.kdf || PORTABLE_KDF); }
    catch (err) { return { ok: false, error: String(err?.message || err) }; }
    if (envelope.verifier && !portableVerifierMatches(key, envelope.verifier)) {
      return { ok: false, error: 'That passphrase does not match this backup. Nothing was changed.' };
    }
  }

  const sourceRoot = inspection.path;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const recoveryRoot = path.join(userDataDir, 'pre-full-restore-backup');
  fs.mkdirSync(recoveryRoot, { recursive: true });
  const recovery = fullBackup(recoveryRoot);

  const stageRoot = resolveInside(userDataDir, `.full-restore-stage-${stamp}`);
  const rollbackRoot = resolveInside(userDataDir, `.full-restore-rollback-${stamp}`);
  fs.mkdirSync(stageRoot, { recursive: true });
  try {
    fs.copyFileSync(path.join(sourceRoot, 'cooperation-tools.db'), path.join(stageRoot, 'cooperation-tools.db'));
    for (const dir of FULL_BACKUP_DIRS) {
      // Reads the legacy folder name when that is what this bundle carries, so
      // a pre-055 backup restores its attachments under the current name.
      const source = resolveBackupSourceDir(sourceRoot, dir);
      const target = path.join(stageRoot, dir);
      copyDirRecursive(source, target);
      fs.mkdirSync(target, { recursive: true });
    }
  } catch (err) {
    fs.rmSync(stageRoot, { recursive: true, force: true });
    return { ok: false, error: 'Full restore could not be staged: ' + String(err?.message || err) };
  }

  // Unlock portable credentials while the restored database is still only a
  // staged file. Doing it here rather than after installation is what makes a
  // failure free: nothing live has been touched yet, so we can simply abort.
  let credentialsUnlocked = 0;
  let credentialNotice = '';
  if (envelope && passphrase) {
    const unlocked = importPortableCredentials(path.join(stageRoot, 'cooperation-tools.db'), passphrase, envelope);
    if (!unlocked.ok) {
      fs.rmSync(stageRoot, { recursive: true, force: true });
      return { ok: false, error: unlocked.error + ' Nothing was changed.' };
    }
    credentialsUnlocked = unlocked.converted;
  } else if (envelope) {
    // Restoring a portable bundle without its passphrase is allowed — the data
    // is what matters and it is all here. Say plainly that the credentials are
    // not, rather than letting them surface later as unreadable mysteries.
    credentialNotice = 'This backup\'s credentials are passphrase-protected and were left locked. '
                     + 'Restore it again with the passphrase to recover them, or re-enter them in Clients.';
  }

  close();
  fs.mkdirSync(rollbackRoot, { recursive: true });
  const installed = [];
  const movedAside = [];
  const targets = ['cooperation-tools.db', ...FULL_BACKUP_DIRS];
  // Only current names are installed from the stage, but a live directory could
  // still be sitting under a legacy name (FULL_BACKUP_LEGACY_DIRS). Move those
  // aside too, or a stale tree would survive the restore and its files would
  // look like orphans afterwards.
  // The live database's -wal/-shm go aside too (restoreBackup() deletes them
  // for the same reason): a WAL left beside the restored file belongs to the
  // OLD database, and SQLite would replay it onto the new one on next open.
  const moveAside = [...targets, 'cooperation-tools.db-wal', 'cooperation-tools.db-shm',
    ...Object.values(FULL_BACKUP_LEGACY_DIRS)];
  try {
    for (const name of moveAside) {
      const live = path.join(userDataDir, name);
      if (fs.existsSync(live)) {
        fs.renameSync(live, path.join(rollbackRoot, name));
        movedAside.push(name);
      }
    }
    for (const name of targets) {
      const staged = path.join(stageRoot, name);
      fs.renameSync(staged, path.join(userDataDir, name));
      installed.push(name);
    }
    fs.rmSync(stageRoot, { recursive: true, force: true });
    fs.rmSync(rollbackRoot, { recursive: true, force: true });
    return { ok: true, recoveryPath: recovery.path, credentialsUnlocked, credentialNotice };
  } catch (err) {
    for (const name of installed.reverse()) {
      const live = path.join(userDataDir, name);
      if (fs.existsSync(live)) fs.rmSync(live, { recursive: true, force: true });
    }
    for (const name of movedAside.reverse()) {
      const saved = path.join(rollbackRoot, name);
      if (fs.existsSync(saved)) fs.renameSync(saved, path.join(userDataDir, name));
    }
    try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch {}
    try { openConnection(userDataDir); } catch {}
    return { ok: false, error: 'Full restore failed and the previous data was put back: ' + String(err?.message || err) };
  }
}

// Case-insensitive label collisions per lookup_codes category — the exact class
// of bug migration 004_merge_lookups fixed once already, and that saveLookups
// now prevents going forward (see Conventions). Read-only; surfaces any that
// still exist from before that guard was added.
function findLookupDuplicates() {
  const rows = db.prepare('SELECT id, category, code, label, is_active FROM lookup_codes ORDER BY category, id').all();
  const byCategory = new Map();
  rows.forEach(r => {
    if (!byCategory.has(r.category)) byCategory.set(r.category, new Map());
    const byLabel = byCategory.get(r.category);
    const key = r.label.trim().toLowerCase();
    if (!byLabel.has(key)) byLabel.set(key, []);
    byLabel.get(key).push({ id: r.id, code: r.code, label: r.label, isActive: !!r.is_active });
  });
  const dupes = [];
  byCategory.forEach((byLabel, category) => {
    byLabel.forEach(group => { if (group.length > 1) dupes.push({ category, codes: group }); });
  });
  return dupes;
}

// Which columns actually reference each lookup category's FK id (`simple`), plus
// junction tables needing conflict-safe repointing (`junctions`, since a project
// already linked to BOTH the source and target code would violate the junction's
// composite primary key — see mergeLookupDuplicate). Scoped to the categories most
// likely to carry genuine historical duplicates: COMPANY/SYSTEM/ACTIVITY_TYPE were
// all seeded from free-text historical data by migration 003 (companies/systems/
// naturals users actually typed), unlike the small hand-curated enum categories
// (TIME_TYPE, ENTRY_STATUS, CURRENCY, etc.) that were never subject to that.
const LOOKUP_MERGE_TARGETS = {
  COMPANY: {
    simple: [
      ['tasks', 'company_id'], ['client_vpn_connections', 'company_id'], ['client_servers', 'company_id'],
      // client_databases/client_external_services are retired (no UI, no CRUD, no rows)
      // but still listed: a repoint over an empty table is free, and dropping them here
      // would silently leave dangling FKs if a row ever reappeared.
      ['client_databases', 'company_id'], ['client_external_services', 'company_id'], ['client_internal_systems', 'company_id'],
      ['pfm_items', 'company_id'],
    ],
    junctions: [['project_companies', 'company_id', 'project_id'], ['knowledge_item_companies', 'company_id', 'item_id']],
  },
  SYSTEM: {
    simple: [['tasks', 'system_id'], ['client_servers', 'system_id']],
    junctions: [['project_systems', 'system_id', 'project_id'], ['knowledge_item_systems', 'system_id', 'item_id']],
  },
  ACTIVITY_TYPE: {
    simple: [['work_logs', 'activity_type_id']],
    junctions: [],
  },
};

// Merges `sourceId` into `targetId` within one lookup category: repoints every
// referencing row, then deletes the now-unreferenced source code. Mirrors
// migration 004_merge_lookups' repoint-then-delete pattern, generalized to the
// CURRENT schema (004 itself is frozen — it repoints day_entries/backlog, both
// long dropped — and is never re-run). Scoped to LOOKUP_MERGE_TARGETS' three
// categories; any other category is rejected rather than guessed at.
function mergeLookupDuplicate(category, targetId, sourceId) {
  const cfg = LOOKUP_MERGE_TARGETS[category];
  if (!cfg) return { ok: false, error: 'Merging is only supported for Companies, Systems, and Natural' };
  targetId = Number(targetId); sourceId = Number(sourceId);
  if (targetId === sourceId) return { ok: false, error: 'cannot merge a code into itself' };
  const target = db.prepare('SELECT id FROM lookup_codes WHERE id = ? AND category = ?').get(targetId, category);
  const source = db.prepare('SELECT id FROM lookup_codes WHERE id = ? AND category = ?').get(sourceId, category);
  if (!target || !source) return { ok: false, error: 'code not found in this category' };

  tx(() => {
    cfg.simple.forEach(([table, column]) => {
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(targetId, sourceId);
    });
    cfg.junctions.forEach(([table, column, otherColumn]) => {
      const rows = db.prepare(`SELECT ${otherColumn} AS other FROM ${table} WHERE ${column} = ?`).all(sourceId);
      rows.forEach(({ other }) => {
        const exists = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? AND ${otherColumn} = ?`).get(targetId, other);
        if (exists) db.prepare(`DELETE FROM ${table} WHERE ${column} = ? AND ${otherColumn} = ?`).run(sourceId, other);
        else db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ? AND ${otherColumn} = ?`).run(targetId, sourceId, other);
      });
    });
    // These two reference lookup_codes ON DELETE CASCADE, so foreign_key_check
    // below can't see what deleting the source would silently take with it.
    // A company profile moves to the target when the target has none (the
    // target's own profile wins otherwise). A private code's access list is
    // carried over when the target is private too; a global target stays global.
    if (category === 'COMPANY') {
      db.prepare(
        `UPDATE company_profiles SET company_id = ? WHERE company_id = ?
           AND NOT EXISTS (SELECT 1 FROM company_profiles WHERE company_id = ?)`
      ).run(targetId, sourceId, targetId);
    }
    if (db.prepare('SELECT 1 FROM lookup_code_user_access WHERE lookup_id = ? LIMIT 1').get(targetId)) {
      db.prepare(
        `INSERT OR IGNORE INTO lookup_code_user_access(lookup_id, user_id, created_at)
         SELECT ?, user_id, created_at FROM lookup_code_user_access WHERE lookup_id = ?`
      ).run(targetId, sourceId);
    }
    db.prepare('DELETE FROM lookup_codes WHERE id = ?').run(sourceId);
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error('foreign_key_check failed: ' + JSON.stringify(violations));
  });
  lkInvalidate();
  return { ok: true };
}

// ── Project file storage (Option A: files on disk, metadata in SQLite) ────────
// Uploaded project documents live under the SAME userData root as the DB, nested
// per project so future project-scoped file types (attachments, exports) can sit
// alongside `documents/` rather than under it. These helpers only RESOLVE paths —
// they create/copy/delete nothing (that lands in Phase 2).
//   projectsRootDir()      -> <userData>/projects
//   projectDir(id)         -> <userData>/projects/{id}
function projectsRootDir() {
  return path.join(userDataDir, 'projects');
}
function projectDir(projectId) {
  return path.join(projectsRootDir(), String(projectId));
}
// Company Documents mirrors the same layout, one level up (no per-type
// subfolder needed — each card owns at most one file):
//   companyDocumentsRootDir() -> <userData>/company_documents
//   companyDocumentDir(id)    -> <userData>/company_documents/{id}
function companyDocumentsRootDir() {
  return path.join(userDataDir, 'company_documents');
}
function companyDocumentDir(id) {
  return path.join(companyDocumentsRootDir(), String(id));
}
function knowledgeRootDir() {
  return path.join(userDataDir, 'knowledge_hub');
}
function knowledgeItemDir(id) {
  return path.join(knowledgeRootDir(), String(id));
}
// Project & Finance files, one folder per item and one per version inside it:
//   pfmRootDir()                 -> <userData>/project_finance
//   pfmItemDir(itemId)           -> <userData>/project_finance/{itemId}
//   pfmVersionDir(itemId, verId) -> <userData>/project_finance/{itemId}/{versionId}
function pfmRootDir() {
  return path.join(userDataDir, 'project_finance');
}
function pfmItemDir(itemId) {
  return path.join(pfmRootDir(), String(itemId));
}
function pfmVersionDir(itemId, versionId) {
  return path.join(pfmItemDir(itemId), String(versionId));
}

// ── Clients (Auth + Server Information + Databases + External Services +
// Internal Systems, per COMPANY lookup) ───────────────────────────────────────
// There is no standalone "clients" table — the client roster IS the active
// COMPANY lookup catalog (managed from the Clients page itself, and the same
// catalog every other company dropdown in the app is sourced from; see
// createClient/renameClient/setClientActive/reorderClients). These five child tables
// hold small, per-user reference records keyed to a COMPANY lookup id, the
// same shape `project_companies` uses to link a project to its clients.

// ── Credential encryption (Milestone 2) ─────────────────────────────────────
// `password`/`secret_key` columns across the five client_* tables are
// encrypted at rest via Electron's `safeStorage` (Windows DPAPI), applied
// transparently here so every other create*/update*/getClient caller — and
// the renderer, which never sees ciphertext — is unaffected. db.js itself
// never touches the `electron` module directly (it must stay requireable
// under plain Node for the test/*.js smoke tests) — main.js calls
// `configureCredentialEncryption(electron.safeStorage)` once at boot, after
// `app.whenReady()`. With no cipher configured (the default — true for every
// test run that doesn't call this), encrypt/decrypt are a no-op passthrough,
// identical to pre-Milestone-2 behavior.
//
// A stored value's `enc:v1:` prefix marks it as ciphertext (base64 of
// `safeStorage.encryptString()`'s output); anything else is treated as
// legacy/plain. This makes both directions idempotent: encrypting an
// already-prefixed value is a no-op, and decrypting an unprefixed one just
// returns it as-is — so a DB with some rows encrypted and some not (e.g. an
// interrupted migration 032, or safeStorage genuinely unavailable) is always
// readable, never throws.
const CREDENTIAL_MARKER = 'enc:v1:';
let _credentialCipher = null; // electron.safeStorage-shaped: {isEncryptionAvailable, encryptString, decryptString}
let _allowPlaintextCredentialsForTests = false;
function configureCredentialEncryption(safeStorageLike) {
  _credentialCipher = safeStorageLike || null;
}
function allowPlaintextCredentialsForTests() {
  _allowPlaintextCredentialsForTests = true;
}
function disallowPlaintextCredentialsForTests() {
  _allowPlaintextCredentialsForTests = false;
}
function isCredentialEncryptionAvailable() {
  try { return !!(_credentialCipher && _credentialCipher.isEncryptionAvailable()); }
  catch { return false; }
}
function encryptCredentialValue(plain) {
  if (plain == null || plain === '') return plain ?? '';
  if (typeof plain === 'string' && plain.startsWith(CREDENTIAL_MARKER)) return plain; // already encrypted
  if (!isCredentialEncryptionAvailable()) {
    if (_allowPlaintextCredentialsForTests) return plain;
    throw new Error('Secure credential storage is unavailable; the secret was not saved');
  }
  try { return CREDENTIAL_MARKER + _credentialCipher.encryptString(String(plain)).toString('base64'); }
  catch (err) { throw new Error('Credential encryption failed; the secret was not saved', { cause: err }); }
}
function decryptCredentialValue(stored) {
  return readCredential(stored).value;
}

// Reading a credential can fail for a reason that is nobody's fault and is
// usually recoverable — and that failure must never be mistaken for the secret.
//
// safeStorage's key is per-Windows-account and per-machine, and lives in the
// userData folder's `Local State` (see USER_DATA_KEY_ENTRY). So a database can
// be perfectly intact and still be unopenable here: it arrived in a Full Backup
// restored on another machine, or its folder was renamed and the key was left
// behind. The stored bytes are fine; this install just has the wrong key.
//
// decryptCredentialValue() used to answer that case by returning the stored
// value — so the Clients page rendered the raw `enc:v1:…` blob under a reveal
// button as though it were the password. Everything that displays a credential
// goes through readCredential() instead, which separates "the secret" from
// "could not be read", so the UI can say which and offer re-entry.
//
//   { value, unreadable, reason }
//     reason 'unavailable' — safeStorage is not working on this machine at all
//     reason 'foreign-key' — encrypted by a different Windows account/machine
//     reason 'portable'    — an `enc:p1:` blob from a Full Backup that was never
//                            unlocked with its passphrase (see PORTABLE_MARKER)
function readCredential(stored) {
  if (stored == null || stored === '') return { value: '', unreadable: false };
  if (typeof stored !== 'string') return { value: stored, unreadable: false };
  if (stored.startsWith(PORTABLE_MARKER)) return { value: '', unreadable: true, reason: 'portable' };
  if (!stored.startsWith(CREDENTIAL_MARKER)) return { value: stored, unreadable: false }; // legacy plaintext
  if (!isCredentialEncryptionAvailable()) return { value: '', unreadable: true, reason: 'unavailable' };
  try {
    return {
      value: _credentialCipher.decryptString(Buffer.from(stored.slice(CREDENTIAL_MARKER.length), 'base64')),
      unreadable: false,
    };
  } catch {
    return { value: '', unreadable: true, reason: 'foreign-key' };
  }
}

// What to store for a credential column on an UPDATE — preserve, don't destroy.
//
// readCredential() hands the renderer an empty string for a credential this
// machine cannot open, which is right for display and dangerous on save: an
// edit that never touched the password (renaming a server, fixing a note) would
// round-trip that empty string back and overwrite ciphertext that is still
// perfectly good on the machine that wrote it — or still unlockable from a
// backup passphrase. One bad key would turn into permanent data loss on the
// next unrelated save.
//
// So an empty incoming value leaves an UNREADABLE stored value exactly as it
// is. Clearing a credential you CAN read still works normally, because that
// case is not ambiguous.
function nextCredentialValue(storedRaw, incoming) {
  const supplied = incoming ?? '';
  if (supplied !== '') return encryptCredentialValue(supplied);
  return readCredential(storedRaw).unreadable ? storedRaw : encryptCredentialValue('');
}

// How many stored credentials this install cannot open, by table/column. Drives
// the Settings banner and the post-restore report — the honest answer to "what
// did I just lose?", which is "nothing, but these need re-entering".
function countUnreadableCredentials() {
  const byTable = {};
  let total = 0;
  for (const [table, columns] of CREDENTIAL_COLUMNS) {
    for (const column of columns) {
      let rows;
      try { rows = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`).all(); }
      catch { continue; }
      const n = rows.filter(r => readCredential(r.v).unreadable).length;
      if (n) { byTable[table] = (byTable[table] || 0) + n; total += n; }
    }
  }
  return { total, byTable };
}

const CREDENTIAL_COLUMNS = [
  ['client_vpn_connections', ['password']],
  ['client_servers', ['password']],
  // Live again since migration 071, nested under a server. A connection string
  // often carries a password, so it is treated as one.
  ['client_databases', ['password', 'connection_string']],
  // Retired section (no UI, no CRUD, no rows) — kept so the pass still catches
  // any legacy plaintext credential that outlived its section.
  ['client_external_services', ['secret_key']],
  ['client_internal_systems', ['password', 'secret_key']],
  // Company Infrastructure (migration 082): the company's own access details.
  ['infrastructure_entries', ['password']],
];
// A backup or bundle taken before migration 071 has no
// client_databases.connection_string; the passes over such a file skip it.
function credentialColumnExists(handle, table, column) {
  return handle.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}
// Encrypts every still-plaintext password/secret_key across the five client_*
// tables, in place. A no-op when no cipher is configured (returns early —
// nothing to do). Called from migration 032 (the first pass, right after its
// pre-migration backup) AND from every boot's runMaintenance() — deliberately
// NOT a one-shot: migrations only ever run once, so if 032 happened to apply
// on a boot where safeStorage wasn't available yet (or a row was created
// in that window), a one-shot migration alone would never retroactively
// encrypt it. Cheap and fully idempotent (encryptCredentialValue skips
// already-`enc:v1:`-prefixed values), so running it on every boot is safe.
function encryptAllPendingCredentials() {
  if (!isCredentialEncryptionAvailable()) return { encrypted: 0 };
  let encrypted = 0;
  tx(() => {
    CREDENTIAL_COLUMNS.forEach(([table, columns]) => {
      columns.forEach(column => {
        // Migration 032 runs this pass before 071 has added connection_string.
        if (!credentialColumnExists(db, table, column)) return;
        const rows = db.prepare(`SELECT id, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
        rows.forEach(row => {
          const enc = encryptCredentialValue(row.v);
          if (enc !== row.v) {
            db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(enc, row.id);
            encrypted++;
          }
        });
      });
    });
  });
  return { encrypted };
}

// ── Portable credentials: making a Full Backup restorable on another machine ──
//
// `enc:v1:` is bound to one Windows account on one machine. That is the right
// default for data at rest, and the wrong thing to put in a backup you intend to
// carry somewhere — restore it elsewhere and every credential is intact, correct,
// and permanently unopenable.
//
// A Full Backup may therefore be taken WITH A PASSPHRASE. Every credential in
// the bundle's copy of the database is rewritten from `enc:v1:` to `enc:p1:`:
// same AES-256-GCM, but under a key derived from the passphrase instead of from
// the machine. Restore asks for the passphrase and converts them straight back
// to `enc:v1:` under the receiving machine's own key, so the portable form only
// ever exists inside the bundle — never in a live database.
//
// The live database is untouched by any of this: the rewrite happens on the
// already-copied file, before the manifest's checksums are computed over it.
//
// Without a passphrase a backup behaves exactly as it always did — same-machine
// restores work, other-machine restores report the credentials as unreadable
// (readCredential's 'foreign-key') rather than pretending.
const PORTABLE_MARKER = 'enc:p1:';
// scrypt N=2^15 costs ~100ms and ~32MB per derivation. Derived ONCE per backup
// or restore, never per credential, so the cost is paid once and the parameters
// can stay honest. They are recorded in the manifest rather than hardcoded at
// the read end, so raising them later cannot strand an existing bundle.
const PORTABLE_KDF = { name: 'scrypt', N: 32768, r: 8, p: 1, keyLen: 32 };
const PORTABLE_VERIFIER_PLAINTEXT = 'office-one/portable-credentials/v1';

function derivePortableKey(passphrase, saltB64, params = PORTABLE_KDF) {
  if (typeof passphrase !== 'string' || passphrase === '') throw new Error('A passphrase is required');
  if (params.name !== 'scrypt') throw new Error('Unsupported key-derivation function: ' + params.name);
  return crypto.scryptSync(
    Buffer.from(passphrase, 'utf8'),
    Buffer.from(saltB64, 'base64'),
    params.keyLen,
    // scrypt's default maxmem (32MB) is exactly at N=2^15's requirement; give it
    // room or Node throws before deriving anything.
    { N: params.N, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 }
  );
}

function portableEncrypt(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return PORTABLE_MARKER + Buffer.concat([iv, body, c.getAuthTag()]).toString('base64');
}

// Throws on a wrong key — GCM's auth tag is what makes a bad passphrase a clean
// failure rather than silent garbage.
function portableDecrypt(key, stored) {
  const buf = Buffer.from(String(stored).slice(PORTABLE_MARKER.length), 'base64');
  if (buf.length < 12 + 16) throw new Error('Portable credential blob is malformed');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8');
}

// A known plaintext sealed under the same key, stored in the manifest. Lets a
// restore reject a wrong passphrase up front, instead of discovering it after
// the database has already been swapped in.
function portableVerifierFor(key) { return portableEncrypt(key, PORTABLE_VERIFIER_PLAINTEXT); }
function portableVerifierMatches(key, verifier) {
  try { return portableDecrypt(key, verifier) === PORTABLE_VERIFIER_PLAINTEXT; }
  catch { return false; }
}

// Rewrite every credential in `dbFile` from machine-bound to passphrase-bound.
// Runs against the BUNDLE'S COPY of the database, never the live one.
//
// Refuses rather than half-converts: a credential this machine cannot read
// cannot be made portable, and silently dropping it would put a backup on the
// desktop that quietly lacks the passwords its owner believes are in it.
function exportPortableCredentials(dbFile, passphrase) {
  const salt = crypto.randomBytes(16).toString('base64');
  const key = derivePortableKey(passphrase, salt);
  const target = new DatabaseSync(dbFile);
  try {
    target.exec('PRAGMA busy_timeout = 5000');
    const unreadable = [];
    const pending = [];
    for (const [table, columns] of CREDENTIAL_COLUMNS) {
      const exists = target.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      if (!exists) continue;
      for (const column of columns) {
        if (!credentialColumnExists(target, table, column)) continue;
        const rows = target.prepare(`SELECT id, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
        for (const row of rows) {
          const read = readCredential(row.v);
          if (read.unreadable) { unreadable.push(`${table}.${column}#${row.id}`); continue; }
          if (read.value === '') continue;
          pending.push([table, column, row.id, portableEncrypt(key, read.value)]);
        }
      }
    }
    if (unreadable.length) {
      return {
        ok: false,
        error: `${unreadable.length} credential(s) cannot be read on this machine, so they cannot be made portable. `
             + 'Re-enter them in Clients first, or take the backup without a passphrase.',
        unreadable: unreadable.length,
      };
    }
    target.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, column, id, value] of pending) {
        target.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(value, id);
      }
      target.exec('COMMIT');
    } catch (err) {
      try { target.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return {
      ok: true,
      converted: pending.length,
      envelope: { version: 1, kdf: PORTABLE_KDF, salt, verifier: portableVerifierFor(key) },
    };
  } finally {
    try { target.close(); } catch {}
  }
}

// The receiving half: convert every `enc:p1:` in `dbFile` to this machine's
// `enc:v1:`.
//
// Operates on a FILE, not the live connection, because a Full Restore relaunches
// the app the moment it succeeds — there is no "after" in which to run this. So
// it runs against the staged copy while that is still just a file on disk,
// before anything is swapped in. A failure there costs nothing: the live data
// has not been touched yet.
//
// Idempotent — `enc:v1:` rows are already home and are skipped by the LIKE.
function importPortableCredentials(dbFile, passphrase, envelope) {
  if (!envelope || !envelope.salt) return { ok: false, error: 'This backup carries no portable credentials.' };
  if (!isCredentialEncryptionAvailable()) {
    return { ok: false, error: 'Secure credential storage is unavailable on this machine, so credentials cannot be unlocked.' };
  }
  let key;
  try { key = derivePortableKey(passphrase, envelope.salt, envelope.kdf || PORTABLE_KDF); }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
  if (envelope.verifier && !portableVerifierMatches(key, envelope.verifier)) {
    return { ok: false, error: 'That passphrase does not match this backup.' };
  }

  const target = new DatabaseSync(dbFile);
  try {
    target.exec('PRAGMA busy_timeout = 5000');
    const pending = [];
    let failed = 0;
    for (const [table, columns] of CREDENTIAL_COLUMNS) {
      const exists = target.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      if (!exists) continue;
      for (const column of columns) {
        if (!credentialColumnExists(target, table, column)) continue;
        // PORTABLE_MARKER is a fixed literal with no LIKE wildcards in it, so a
        // plain prefix match needs no ESCAPE clause.
        const rows = target.prepare(
          `SELECT id, ${column} AS v FROM ${table} WHERE ${column} LIKE ?`
        ).all(PORTABLE_MARKER + '%');
        for (const row of rows) {
          let plain;
          try { plain = portableDecrypt(key, row.v); } catch { failed++; continue; }
          pending.push([table, column, row.id, encryptCredentialValue(plain)]);
        }
      }
    }
    if (failed) return { ok: false, error: `${failed} credential(s) could not be unlocked with that passphrase.`, failed };
    target.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, column, id, value] of pending) {
        target.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(value, id);
      }
      target.exec('COMMIT');
    } catch (err) {
      try { target.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return { ok: true, converted: pending.length };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    try { target.close(); } catch {}
  }
}

// Migration 032 originally copied the database before encrypting credentials.
// Sanitize those exact rollback copies in place once safeStorage is available.
// Each file remains a valid, restorable SQLite database; only credential cells
// are transformed, atomically, with the same marker/cipher as the live store.
function sanitizeLegacyCredentialBackups() {
  if (!isCredentialEncryptionAvailable()) return { files: 0, encrypted: 0 };
  const backupDir = path.join(userDataDir, 'pre-encryption-backup');
  if (!fs.existsSync(backupDir)) return { files: 0, encrypted: 0 };
  const names = fs.readdirSync(backupDir)
    .filter(name => /^cooperation-tools-PRE-032-ENCRYPT-.*\.db$/.test(name));
  let files = 0, encrypted = 0;
  for (const name of names) {
    const file = resolveInside(backupDir, name);
    const backupDb = new DatabaseSync(file);
    try {
      backupDb.exec('PRAGMA busy_timeout = 5000');
      backupDb.exec('BEGIN IMMEDIATE');
      for (const [table, columns] of CREDENTIAL_COLUMNS) {
        const exists = backupDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
        if (!exists) continue;
        for (const column of columns) {
          if (!credentialColumnExists(backupDb, table, column)) continue;
          const rows = backupDb.prepare(`SELECT id, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`).all();
          for (const row of rows) {
            const enc = encryptCredentialValue(row.v);
            if (enc !== row.v) {
              backupDb.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(enc, row.id);
              encrypted++;
            }
          }
        }
      }
      backupDb.exec('COMMIT');
      backupDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      files++;
    } catch (err) {
      try { backupDb.exec('ROLLBACK'); } catch {}
      throw err;
    } finally {
      backupDb.close();
    }
  }
  return { files, encrypted };
}

function clientVpnToApi(r) {
  const pw = readCredential(r.password);
  return {
    id: r.id, companyId: r.company_id, connectionName: r.connection_name, vpnType: r.vpn_type,
    endpoint: r.endpoint, port: r.port, username: r.username,
    password: pw.value, passwordUnreadable: pw.unreadable,
    expiryDate: r.expiry_date || '', credentialLocation: r.credential_location || '',
    notes: r.notes, sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
// The identity triple's two lookup-backed parts follow their category's own
// round-trip convention: `role` as the SERVER_ROLE **code** (a logic field, like
// status) and `systemName` as the SYSTEM **label** (a display
// field, like company/system everywhere else — which also keeps the renderer's
// label-based System grouping working unchanged). `roleActive`/`systemActive`
// false marks one of migration 038/039's nullN placeholders: still the row's
// current value, but never an offerable choice. `legacyRole`/`legacySystemName`
// are the pre-lookup free text — read-only, never written again, kept so a
// mapped value's original wording stays visible.
// A server's three plain lists (migration 076): linked servers, workloads,
// external parties. Stored as a JSON array of trimmed, non-empty strings, each
// kept once (case-insensitive) in the order given.
function serverListToColumn(value) {
  const seen = new Set();
  const list = (Array.isArray(value) ? value : []).map(v => String(v ?? '').trim()).filter(v => {
    const key = v.toLowerCase();
    if (!v || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return JSON.stringify(list);
}
function serverListFromColumn(text) {
  const list = safeParse(text, []);
  return Array.isArray(list) ? list.filter(v => typeof v === 'string') : [];
}
// The audit trail records a list as its items, comma-separated.
function serverListLabelOf(text) {
  return serverListFromColumn(text).join(', ');
}
function clientServerToApi(r) {
  const pw = readCredential(r.password);
  return {
    id: r.id, companyId: r.company_id, host: r.host, environment: r.environment,
    os: r.os, hostname: r.hostname, username: r.username,
    accessMethod: r.access_method || 'RDP',
    status: r.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    linkedServers: serverListFromColumn(r.linked_servers),
    workloads: serverListFromColumn(r.workloads),
    externalParties: serverListFromColumn(r.external_parties),
    password: pw.value, passwordUnreadable: pw.unreadable,
    systemId: r.system_id, systemName: lkLabel(r.system_id), systemActive: isLookupActive(r.system_id),
    legacySystemName: r.system_name || '',
    role: lkCode(r.role_id), roleLabel: lkLabel(r.role_id), roleActive: isLookupActive(r.role_id),
    legacyRole: r.role || '',
    // A server has no name of its own: the identity triple names it. The old
    // free-text name/port/credential_location columns are inert legacy plumbing
    // now — read-only, never written again (same convention as `role`/`system_name`).
    legacyServerName: r.server_name || '', legacyPort: r.port || '',
    legacyCredentialLocation: r.credential_location || '',
    notes: r.notes, sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
// A database hosted on a server (migration 071). `host` and
// `credential_location` are inert legacy columns from the retired section: the
// host is the server's, so neither is written again.
function clientDatabaseToApi(r) {
  const pw = readCredential(r.password);
  const cs = readCredential(r.connection_string);
  return {
    id: r.id, companyId: r.company_id, serverId: r.server_id, name: r.name,
    environment: r.environment || 'PRODUCTION', engine: r.engine,
    version: r.version || '', port: r.port, username: r.username,
    password: pw.value, passwordUnreadable: pw.unreadable,
    connectionString: cs.value, connectionStringUnreadable: cs.unreadable,
    notes: r.notes, sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function clientInternalSystemToApi(r) {
  const pw = readCredential(r.password);
  const sk = readCredential(r.secret_key);
  return {
    id: r.id, companyId: r.company_id, name: r.name, url: r.url, username: r.username,
    password: pw.value, passwordUnreadable: pw.unreadable,
    systemName: r.system_name, environment: r.environment, companyCode: r.company_code,
    secretKey: sk.value, secretKeyUnreadable: sk.unreadable,
    expiryDate: r.expiry_date || '', role: r.role || '',
    subServices: safeParse(r.sub_services, []),
    notes: r.notes, sortOrder: r.sort_order, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

// ── Field-edit history (audit trail) ────────────────────────────────────────
// One row per changed field on an UPDATE to any of the three client_* tables
// that have a UI (never on create/delete — delete-undo re-creates from a
// snapshot, which is a create, not an edit). `record_type` distinguishes which
// table `record_id` points into (see migration 027 for why there's no FK).
// 'database' is live again since migration 071; the retired 'external'
// discriminator is never written again, but any historical row carrying one is
// left in place, unread.
// Field-def lists below double as: (a) which columns participate in the
// diff, (b) the human label shown in the confirm dialog / history view, and
// (c) which fields are `sensitive` — those log a fixed '(hidden)' placeholder
// instead of the real value, so a permanent, potentially-backed-up audit
// table doesn't become a second store of every credential's full history.
const VPN_HISTORY_FIELDS = [
  ['connection_name', 'Connection Name'], ['vpn_type', 'Type'], ['endpoint', 'Endpoint'],
  ['port', 'Port'], ['username', 'Username'], ['password', 'Password', true],
  ['expiry_date', 'Expiry Date'], ['credential_location', 'Credential Location'], ['notes', 'Notes'],
];
// `system_id`/`role_id` are diffed by raw FK id but recorded by their human
// label — the same "audit the human-facing value, not the id" rule
// recordTaskHistory follows.
const lkLabelOf = v => lkLabel(v == null || v === '' ? null : Number(v));
const SERVER_HISTORY_FIELDS = [
  ['host', 'Host (IP)'], ['environment', 'Environment'], ['os', 'Operating System'],
  ['hostname', 'Hostname'], ['access_method', 'Access'], ['username', 'Username'], ['password', 'Password', true],
  ['system_id', 'System', false, lkLabelOf],
  ['role_id', 'Role', false, lkLabelOf],
  ['status', 'Status', false, v => (v === 'INACTIVE' ? 'Not Active' : 'Active')],
  ['linked_servers', 'Linked Servers', false, serverListLabelOf],
  ['workloads', 'Workloads', false, serverListLabelOf],
  ['external_parties', 'External Parties', false, serverListLabelOf],
  ['notes', 'Notes'],
];
// The host server is recorded by its identity, not its id.
const serverLabelOf = v => {
  const r = v == null || v === '' ? null : db.prepare('SELECT system_id, role_id, environment, host FROM client_servers WHERE id = ?').get(Number(v));
  return r ? serverIdentityLabel(r) : '(deleted server)';
};
const DATABASE_HISTORY_FIELDS = [
  ['server_id', 'Server', false, serverLabelOf], ['name', 'Name'],
  ['environment', 'Environment', false, v => (v === 'TEST' ? 'UAT' : 'Production')], ['engine', 'Engine'], ['version', 'Version'], ['port', 'Port'],
  ['username', 'Username'], ['password', 'Password', true],
  ['connection_string', 'Connection String', true], ['notes', 'Notes'],
];
const INTERNAL_HISTORY_FIELDS = [
  ['name', 'Name'], ['url', 'URL'], ['username', 'Username'], ['password', 'Password', true],
  ['system_name', 'System Name'], ['environment', 'Environment'], ['company_code', 'Company Code'],
  ['secret_key', 'Secret Key', true], ['expiry_date', 'Expiry Date'], ['role', 'Role'],
  ['sub_services', 'Sub-Services'], ['notes', 'Notes'],
];

// Diffs `before` (a raw DB row) against `nextValues` (the same shape of
// column -> new value the UPDATE is about to write) and inserts one
// client_field_history row per field that actually changed. Must be called
// inside the same tx() as the UPDATE so an edit can never commit without its
// audit row (or vice versa).
function recordClientFieldHistory(userId, recordType, recordId, before, nextValues, fieldDefs) {
  const now = new Date().toISOString();
  fieldDefs.forEach(([column, label, sensitive, fmt]) => {
    const oldVal = before[column] ?? '';
    const newVal = nextValues[column] ?? '';
    if (String(oldVal) === String(newVal)) return;
    // `fmt` maps a stored value to its human-facing form for the audit row (an FK
    // id -> its lookup label). The comparison above always stays on raw values.
    const show = v => (fmt ? String(fmt(v) ?? '') : String(v));
    const oldStr = sensitive ? '(hidden)' : show(oldVal);
    const newStr = sensitive ? '(hidden)' : show(newVal);
    db.prepare(
      `INSERT INTO client_field_history(user_id, record_type, record_id, field_name, old_value, new_value, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, recordType, recordId, label, oldStr, newStr, now);
  });
}

// Read-only: a record's history, newest first. `recordType` matches the
// discriminator used above ('vpn'|'server'|'database'|'external'|'internal').
function getClientFieldHistory(userId, recordType, recordId) {
  return db.prepare(
    `SELECT id, field_name AS fieldName, old_value AS oldValue, new_value AS newValue, changed_at AS changedAt
       FROM client_field_history WHERE user_id = ? AND record_type = ? AND record_id = ?
       ORDER BY changed_at DESC, id DESC`
  ).all(userId, recordType, Number(recordId));
}

// ── Shared company profile (migration 056) ──────────────────────────────────
// Contact details, address and tax number, promoted out of finance_clients so
// they describe the company once instead of once per module. GLOBAL: no
// user_id, because a registered address is a fact about the organisation, not
// one account's private note — a deliberate exception to the per-user rule,
// of the same class as lookup_codes itself.
//
// Any authenticated user may write it. That is a decision, not an oversight:
// the app has no admin concept for this data. The safeguard is attribution
// rather than permission — every change lands in client_field_history under
// record_type 'profile', so a shared edit is always traceable to an account.
const COMPANY_PROFILE_FIELDS = [
  ['contact_name',  'Contact Name'],
  ['contact_email', 'Contact Email'],
  ['contact_phone', 'Contact Phone'],
  ['address',       'Address'],
  ['tax_number',    'Tax Number'],
  ['notes',         'Notes'],
];

function companyProfileToApi(row) {
  return {
    contactName:  row?.contact_name  || '',
    contactEmail: row?.contact_email || '',
    contactPhone: row?.contact_phone || '',
    address:      row?.address       || '',
    taxNumber:    row?.tax_number    || '',
    notes:        row?.notes         || '',
    updatedAt:    row?.updated_at    || '',
  };
}

// Returns a blank profile rather than null for a company that has none yet, so
// every caller renders the same shape and "missing" and "blank" stay identical.
function getCompanyProfile(companyId) {
  if (!isLookupId('COMPANY', Number(companyId))) return null;
  const row = db.prepare('SELECT * FROM company_profiles WHERE company_id = ?').get(Number(companyId));
  return companyProfileToApi(row);
}

function saveCompanyProfile(userId, companyId, data) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id)) return { ok: false, error: 'Unknown client' };
  if (!canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };

  const next = {
    contact_name:  String(data?.contactName  ?? '').trim(),
    contact_email: String(data?.contactEmail ?? '').trim(),
    contact_phone: String(data?.contactPhone ?? '').trim(),
    address:       String(data?.address      ?? '').trim(),
    tax_number:    String(data?.taxNumber    ?? '').trim(),
    notes:         String(data?.notes        ?? '').trim(),
  };

  tx(() => {
    const before = db.prepare('SELECT * FROM company_profiles WHERE company_id = ?').get(id) || {};
    const now = new Date().toISOString();
    if (before.id != null) {
      db.prepare(
        `UPDATE company_profiles SET contact_name = ?, contact_email = ?, contact_phone = ?,
           address = ?, tax_number = ?, notes = ?, updated_at = ? WHERE company_id = ?`
      ).run(next.contact_name, next.contact_email, next.contact_phone, next.address,
            next.tax_number, next.notes, now, id);
    } else {
      db.prepare(
        `INSERT INTO company_profiles(company_id, contact_name, contact_email, contact_phone,
           address, tax_number, notes, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)`
      ).run(id, next.contact_name, next.contact_email, next.contact_phone, next.address,
            next.tax_number, next.notes, now, now);
    }
    // record_id is the COMPANY lookup id — the profile's own row id is an
    // implementation detail and would change if a profile were ever recreated.
    recordClientFieldHistory(userId, 'profile', id, before, next,
      COMPANY_PROFILE_FIELDS.map(([column, label]) => [column, label, false, null]));
  });

  return { ok: true, profile: getCompanyProfile(id) };
}

// Deliberately NOT user-scoped, unlike getClientFieldHistory: this record is
// shared and writable by anyone, so the whole point of its history is seeing
// who changed it. Joins the username for exactly that reason.
function getCompanyProfileHistory(companyId) {
  if (!isLookupId('COMPANY', Number(companyId))) return [];
  return db.prepare(
    `SELECT h.id, h.field_name AS fieldName, h.old_value AS oldValue, h.new_value AS newValue,
            h.changed_at AS changedAt, COALESCE(u.username, 'unknown') AS changedBy
       FROM client_field_history h
       LEFT JOIN users u ON u.id = h.user_id
      WHERE h.record_type = 'profile' AND h.record_id = ?
      ORDER BY h.changed_at DESC, h.id DESC`
  ).all(Number(companyId));
}

// The Clients list page: every active COMPANY lookup, each with its auth/
// server/database/external-service/internal-system counts for this user
// (zero-activity companies still show — this is the catalog roster, not a
// work-log rollup like Browse's company list).
// Groups rows by company_id: `counts` for the card's "N servers"-style tally,
// `records` building one search-result-table row per record via `toRecord`
// — { type, typeLabel, name, detail, fields } using only human-identifying
// (never password/secretKey) columns — used by the list-view records search
// so a client with e.g. a "VPN"-typed Auth entry surfaces without opening
// its detail view first.
function groupClientRows(rows, toRecord) {
  const counts = new Map();
  const records = new Map();
  for (const r of rows) {
    counts.set(r.company_id, (counts.get(r.company_id) || 0) + 1);
    if (!records.has(r.company_id)) records.set(r.company_id, []);
    records.get(r.company_id).push(toRecord(r));
  }
  return { counts, records };
}

// `includeArchived` surfaces soft-disabled (is_active = 0) clients too, for the
// Clients page's "Show archived" toggle. Default false, so every existing
// caller keeps seeing the active roster only.
function listClients(userId, includeArchived = false) {
  const companies = getLookupsByCategory('COMPANY', !!includeArchived);
  const vpn = groupClientRows(
    db.prepare('SELECT id, company_id, connection_name, vpn_type, endpoint FROM client_vpn_connections WHERE user_id = ?').all(userId),
    r => ({
      id: r.id, type: 'auth', typeLabel: 'Auth', name: r.connection_name || r.vpn_type || '(unnamed)',
      detail: [r.vpn_type, r.endpoint].filter(Boolean).join(' · '),
      fields: [r.connection_name, r.vpn_type, r.endpoint].filter(Boolean),
    })
  );
  // System/Role come from the lookup ids, not the inert legacy text columns
  // (migrations 038/039) — so this list stays searchable by a server's identity.
  const srvRows = db.prepare(
    'SELECT id, company_id, host, hostname, os, environment, system_id, role_id, linked_servers, workloads, external_parties FROM client_servers WHERE user_id = ?'
  ).all(userId);
  const srv = groupClientRows(
    srvRows,
    r => ({
      id: r.id, type: 'servers', typeLabel: 'Server', name: serverIdentityLabel(r),
      detail: [r.host, r.hostname, r.os].filter(Boolean).join(' · '),
      fields: [r.host, r.hostname, r.os, lkLabel(r.system_id), lkLabel(r.role_id),
        ...serverListFromColumn(r.linked_servers), ...serverListFromColumn(r.workloads),
        ...serverListFromColumn(r.external_parties)].filter(Boolean),
    })
  );
  // A database is named by itself; its host server's identity is the detail.
  const serverLabels = new Map(srvRows.map(r => [r.id, serverIdentityLabel(r)]));
  const dbase = groupClientRows(
    db.prepare('SELECT id, company_id, server_id, name, engine, version FROM client_databases WHERE user_id = ? AND server_id IS NOT NULL').all(userId),
    r => ({
      id: r.id, type: 'databases', typeLabel: 'Database', name: r.name || '(unnamed)',
      detail: [[r.engine, r.version].filter(Boolean).join(' '), serverLabels.get(r.server_id)].filter(Boolean).join(' · '),
      fields: [r.name, r.engine, r.version].filter(Boolean),
    })
  );
  const int_ = groupClientRows(
    db.prepare('SELECT id, company_id, name, url, system_name FROM client_internal_systems WHERE user_id = ?').all(userId),
    r => ({
      id: r.id, type: 'internal', typeLabel: 'Internal', name: r.name || '(unnamed)',
      detail: [r.system_name, r.url].filter(Boolean).join(' · '),
      fields: [r.name, r.url, r.system_name].filter(Boolean),
    })
  );
  return companies.map(c => ({
    id: c.id, code: c.code, label: c.label, nameEn: c.nameEn || c.label, nameAr: c.nameAr || '',
    isActive: c.isActive, sortOrder: c.sortOrder,
    vpnCount: vpn.counts.get(c.id) || 0, serverCount: srv.counts.get(c.id) || 0,
    databaseCount: dbase.counts.get(c.id) || 0,
    internalSystemCount: int_.counts.get(c.id) || 0,
    records: [
      ...(vpn.records.get(c.id) || []), ...(srv.records.get(c.id) || []),
      ...(dbase.records.get(c.id) || []), ...(int_.records.get(c.id) || []),
    ],
  }));
}

// ── Client roster CRUD ────────────────────────────────────────────────────────
// The roster IS the COMPANY lookup catalog, so these write straight to
// lookup_codes. They live here rather than being folded into saveLookups
// because the Clients page acts on one client at a time, and because a code
// is changed only through its own explicit call (changeClientCode) — a shape
// the catalog editor's whole-category batch save cannot express.
//
// Like every other write on the shared catalog, `userId` is the ACTOR, not an
// owner: lookup_codes is global and the safeguard is attribution, so each of
// these records into lookup_code_history (migration 058). All return
// { ok, ... } rather than throwing, so a refusal is never a partial write.
const COMPANY_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;

// ── Systems web: which client uses which system ──────────────────────────────
// One row per (client, system) pair that anything of this login links: servers
// (client_servers.system_id), projects (project_companies × project_systems),
// client tasks (tasks.company_id + system_id, with their logged minutes) and
// Knowledge Hub items (knowledge_item_companies × knowledge_item_systems).
// Read-only; ids only — the renderer names them from the catalog it holds.
function getClientSystemWeb(userId) {
  const pairs = new Map();
  const add = (rows, field) => rows.forEach(r => {
    const key = r.companyId + ':' + r.systemId;
    if (!pairs.has(key)) {
      pairs.set(key, { companyId: r.companyId, systemId: r.systemId, servers: 0, projects: 0, tasks: 0, minutes: 0, knowledge: 0 });
    }
    const p = pairs.get(key);
    p[field] += r.n;
    if (field === 'tasks') p.minutes += r.minutes || 0;
  });
  add(db.prepare(
    `SELECT company_id AS companyId, system_id AS systemId, COUNT(*) AS n
       FROM client_servers WHERE user_id = ? AND system_id IS NOT NULL GROUP BY company_id, system_id`
  ).all(userId), 'servers');
  add(db.prepare(
    `SELECT pc.company_id AS companyId, ps.system_id AS systemId, COUNT(DISTINCT p.id) AS n
       FROM projects p
       JOIN project_companies pc ON pc.project_id = p.id
       JOIN project_systems ps ON ps.project_id = p.id
      WHERE p.user_id = ? GROUP BY pc.company_id, ps.system_id`
  ).all(userId), 'projects');
  add(db.prepare(
    `SELECT t.company_id AS companyId, t.system_id AS systemId, COUNT(*) AS n,
            COALESCE((SELECT SUM(wl.minutes) FROM work_logs wl
                       JOIN tasks t2 ON t2.id = wl.task_id
                      WHERE t2.user_id = t.user_id AND t2.company_id = t.company_id AND t2.system_id = t.system_id), 0) AS minutes
       FROM tasks t
      WHERE t.user_id = ? AND t.company_id IS NOT NULL AND t.system_id IS NOT NULL
      GROUP BY t.company_id, t.system_id`
  ).all(userId), 'tasks');
  add(db.prepare(
    `SELECT kc.company_id AS companyId, ks.system_id AS systemId, COUNT(DISTINCT k.id) AS n
       FROM knowledge_items k
       JOIN knowledge_item_companies kc ON kc.item_id = k.id
       JOIN knowledge_item_systems ks ON ks.item_id = k.id
      WHERE k.user_id = ? GROUP BY kc.company_id, ks.system_id`
  ).all(userId), 'knowledge');
  return [...pairs.values()];
}

// One client, in the same shape listClients returns, for handing straight back
// to the renderer after a write.
function clientById(userId, companyId) {
  return listClients(userId, true).find(c => c.id === Number(companyId)) || null;
}

function createClient(userId, data) {
  const code   = String(data?.code   ?? '').trim().toUpperCase();
  const nameEn = String(data?.nameEn ?? '').trim();
  const nameAr = String(data?.nameAr ?? '').trim();

  if (!nameEn) return { ok: false, error: 'A client needs an English name' };
  if (!COMPANY_CODE_RE.test(code)) {
    return { ok: false, error: 'A company code must start with a letter or digit and use only letters, digits, _ and -' };
  }

  // tx() does not forward its callback's return value, so the refusal travels
  // out in a closure variable and the callback returns early — committing an
  // empty transaction rather than writing a partial row.
  let error = null;
  let id = null;
  tx(() => {
    if (db.prepare('SELECT 1 FROM lookup_codes WHERE category = \'COMPANY\' AND code = ? COLLATE NOCASE').get(code)) {
      error = `Company code ${code} is already in use`; return;
    }
    if (lookupLabelCollides('COMPANY', nameEn)) { error = `A client named ${nameEn} already exists`; return; }
    const sort = (db.prepare('SELECT MAX(sort_order) AS n FROM lookup_codes WHERE category = \'COMPANY\'').get().n ?? -1) + 1;
    id = Number(db.prepare(
      `INSERT INTO lookup_codes(category, code, label, name_en, name_ar, sort_order, is_active, created_at)
       VALUES('COMPANY', ?, ?, ?, ?, ?, 1, ?)`
    ).run(code, nameEn, nameEn, nameAr, sort, new Date().toISOString()).lastInsertRowid);
    recordLookupHistory(userId, id, 'COMPANY', null, db.prepare(LOOKUP_SNAPSHOT_SQL).get(id));
  });
  if (error) return { ok: false, error };

  lkInvalidate();
  return { ok: true, client: clientById(userId, id) };
}

// Names only. `code` is not a parameter and is not read from `data`: the
// debounced name auto-save must never change a code by accident. Codes change
// only through changeClientCode, behind an explicit confirm.
function renameClient(userId, companyId, data) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id)) return { ok: false, error: 'Unknown client' };
  if (!canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };

  const nameEn = String(data?.nameEn ?? '').trim();
  const nameAr = String(data?.nameAr ?? '').trim();
  if (!nameEn) return { ok: false, error: 'A client needs an English name' };

  let error = null;
  tx(() => {
    if (lookupLabelCollides('COMPANY', nameEn, id)) { error = `A client named ${nameEn} already exists`; return; }
    const before = db.prepare(LOOKUP_SNAPSHOT_SQL).get(id);
    db.prepare('UPDATE lookup_codes SET label = ?, name_en = ?, name_ar = ? WHERE id = ?')
      .run(nameEn, nameEn, nameAr, id);
    recordLookupHistory(userId, id, 'COMPANY', before, db.prepare(LOOKUP_SNAPSHOT_SQL).get(id));
  });
  if (error) return { ok: false, error };

  lkInvalidate();
  return { ok: true, client: clientById(userId, id) };
}

// The only way to change a code after creation. Safe because every task,
// project, knowledge item and infrastructure row links to the client by its
// lookup id, never by the code text; the knowledge search triggers re-index on
// UPDATE OF code (migration 068). Same format and case-insensitive uniqueness
// rules as createClient.
function changeClientCode(userId, companyId, newCode) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id)) return { ok: false, error: 'Unknown client' };
  if (!canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };

  const code = String(newCode ?? '').trim().toUpperCase();
  if (!COMPANY_CODE_RE.test(code)) {
    return { ok: false, error: 'A company code must start with a letter or digit and use only letters, digits, _ and -' };
  }

  let error = null;
  tx(() => {
    const before = db.prepare(LOOKUP_SNAPSHOT_SQL).get(id);
    if (before.code === code) return;
    if (db.prepare('SELECT 1 FROM lookup_codes WHERE category = \'COMPANY\' AND code = ? COLLATE NOCASE AND id <> ?').get(code, id)) {
      error = `Company code ${code} is already in use`; return;
    }
    db.prepare('UPDATE lookup_codes SET code = ? WHERE id = ?').run(code, id);
    recordLookupHistory(userId, id, 'COMPANY', before, db.prepare(LOOKUP_SNAPSHOT_SQL).get(id));
  });
  if (error) return { ok: false, error };

  lkInvalidate();
  return { ok: true, client: clientById(userId, id) };
}

// Archive / restore. A soft-disable, never a delete: historical tasks, projects
// and invoices keep pointing at the row, it just stops appearing in the roster
// and in company dropdowns.
function setClientActive(userId, companyId, isActive) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id)) return { ok: false, error: 'Unknown client' };
  if (!canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };

  tx(() => {
    const before = db.prepare(LOOKUP_SNAPSHOT_SQL).get(id);
    db.prepare('UPDATE lookup_codes SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, id);
    recordLookupHistory(userId, id, 'COMPANY', before, db.prepare(LOOKUP_SNAPSHOT_SQL).get(id));
  });

  lkInvalidate();
  return { ok: true, client: clientById(userId, id) };
}

// How many records anywhere still point at this client. A hard delete is only
// offered at zero. lookupUsageCounts reads every lookup_codes foreign key from
// the schema, so a table a later migration adds is counted without touching
// this. It skips CASCADE references, and the company profile is one of them,
// so a profile with anything filled in is counted here as a link too.
function clientLinkCount(companyId) {
  const id = Number(companyId);
  let n = lookupUsageCounts().get(id) || 0;
  const p = db.prepare('SELECT * FROM company_profiles WHERE company_id = ?').get(id);
  if (p && [p.contact_name, p.contact_email, p.contact_phone, p.address, p.tax_number, p.notes]
    .some(v => String(v || '').trim())) n += 1;
  return n;
}

function getClientLinkCount(userId, companyId) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id) || !canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };
  return { ok: true, count: clientLinkCount(id) };
}

// Deleted clients awaiting the renderer's 5 s undo: companyId -> { userId,
// row, profile, access }. Only an unused client can be deleted, so the lookup
// row plus its CASCADE rows is everything there is to put back.
const pendingClientDeletes = new Map();

function deleteClient(userId, companyId) {
  const id = Number(companyId);
  if (!isLookupId('COMPANY', id) || !canAccessLookup(userId, id)) return { ok: false, error: 'Unknown client' };
  let error = null;
  tx(() => {
    // Re-checked inside the write: the disabled button is a hint, never the guard.
    if (clientLinkCount(id) > 0) { error = 'This client is still linked to other records'; return; }
    const row = db.prepare('SELECT * FROM lookup_codes WHERE id = ?').get(id);
    const profile = db.prepare('SELECT * FROM company_profiles WHERE company_id = ?').get(id) || null;
    const access = db.prepare('SELECT * FROM lookup_code_user_access WHERE lookup_id = ?').all(id);
    db.prepare('DELETE FROM lookup_codes WHERE id = ?').run(id);
    // The audit trail outlives the row it describes (lookup_id is not an FK).
    db.prepare(
      `INSERT INTO lookup_code_history(user_id, lookup_id, category, field_name, old_value, new_value, changed_at)
       VALUES (?, ?, 'COMPANY', 'Deleted', ?, '', ?)`
    ).run(userId, id, `${row.code} — ${row.label}`, new Date().toISOString());
    pendingClientDeletes.set(id, { userId, row, profile, access });
  });
  if (error) return { ok: false, error };
  lkInvalidate();
  return { ok: true };
}

// Undo of deleteClient: puts the row back under its old id, so anything the
// renderer still holds for it stays valid.
function restoreDeletedClient(userId, companyId) {
  const id = Number(companyId);
  const pending = pendingClientDeletes.get(id);
  if (!pending || pending.userId !== userId) return { ok: false, error: 'Nothing to restore' };
  const { row, profile, access } = pending;
  let error = null;
  tx(() => {
    if (db.prepare('SELECT 1 FROM lookup_codes WHERE id = ?').get(id)
      || db.prepare('SELECT 1 FROM lookup_codes WHERE category = \'COMPANY\' AND code = ? COLLATE NOCASE').get(row.code)) {
      error = `Company code ${row.code} is already in use`; return;
    }
    if (lookupLabelCollides('COMPANY', row.label)) { error = `A client named ${row.label} already exists`; return; }
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO lookup_codes(${cols.join(', ')}) VALUES(${cols.map(() => '?').join(', ')})`)
      .run(...cols.map(k => row[k]));
    if (profile) {
      const pc = Object.keys(profile);
      db.prepare(`INSERT INTO company_profiles(${pc.join(', ')}) VALUES(${pc.map(() => '?').join(', ')})`)
        .run(...pc.map(k => profile[k]));
    }
    const ins = db.prepare('INSERT OR IGNORE INTO lookup_code_user_access(lookup_id, user_id, created_at) VALUES(?, ?, ?)');
    access.forEach(a => ins.run(a.lookup_id, a.user_id, a.created_at));
    recordLookupHistory(userId, id, 'COMPANY', null, db.prepare(LOOKUP_SNAPSHOT_SQL).get(id));
  });
  if (error) return { ok: false, error };
  pendingClientDeletes.delete(id);
  lkInvalidate();
  return { ok: true, client: clientById(userId, id) };
}

// Rewrites sort_order from the given id order — this is what decides the order
// of every company dropdown in the app. Ids that aren't COMPANY rows are
// skipped rather than rejected, so a stale list from an open tab reorders what
// it validly can. Not audited: like the catalog editor's own reorder, position
// is presentation, not a change to what the value means.
function reorderClients(userId, orderedIds) {
  if (!Array.isArray(orderedIds)) return { ok: false, error: 'Invalid client order' };
  const ids = orderedIds
    .map(Number)
    .filter(id => isLookupId('COMPANY', id) && canAccessLookup(userId, id));
  if (!ids.length) return { ok: true };
  tx(() => {
    // Reassign only the sort_order slots these rows ALREADY occupy, rather than
    // renumbering the category 0..n. The Clients page can be arranged while
    // archived clients are hidden, and a plain renumber would collapse those
    // hidden rows' positions into the same range — so restoring one later would
    // drop it at an arbitrary spot. Reusing the existing slots means anything
    // not named here keeps its exact position.
    const slots = db.prepare(
      `SELECT sort_order FROM lookup_codes
        WHERE category = 'COMPANY' AND id IN (${ids.map(() => '?').join(',')})
        ORDER BY sort_order, id`
    ).all(...ids).map(r => r.sort_order);
    const upd = db.prepare('UPDATE lookup_codes SET sort_order = ? WHERE id = ? AND category = \'COMPANY\'');
    ids.forEach((id, i) => upd.run(slots[i], id));
  });
  lkInvalidate();
  return { ok: true };
}

// One client's detail: the COMPANY lookup's label + its auth connections,
// servers, and internal systems (all ordered). Returns null if companyId isn't
// a real COMPANY row.
function getClient(userId, companyId) {
  if (!isLookupId('COMPANY', Number(companyId))) return null;
  const vpnConnections = db.prepare(
    'SELECT * FROM client_vpn_connections WHERE company_id = ? AND user_id = ? ORDER BY sort_order, id'
  ).all(companyId, userId).map(clientVpnToApi);
  // Each server carries the databases it hosts (migration 071).
  const databasesByServer = new Map();
  db.prepare(
    'SELECT * FROM client_databases WHERE company_id = ? AND user_id = ? AND server_id IS NOT NULL ORDER BY sort_order, name, id'
  ).all(companyId, userId).forEach(r => {
    if (!databasesByServer.has(r.server_id)) databasesByServer.set(r.server_id, []);
    databasesByServer.get(r.server_id).push(clientDatabaseToApi(r));
  });
  const servers = db.prepare(
    'SELECT * FROM client_servers WHERE company_id = ? AND user_id = ? ORDER BY sort_order, id'
  ).all(companyId, userId).map(r => ({ ...clientServerToApi(r), databases: databasesByServer.get(r.id) || [] }));
  const internalSystems = db.prepare(
    'SELECT * FROM client_internal_systems WHERE company_id = ? AND user_id = ? ORDER BY sort_order, id'
  ).all(companyId, userId).map(clientInternalSystemToApi);
  const profile = companyProfileFields(companyId);
  return {
    id: Number(companyId), code: profile.companyCode, label: profile.companyNameEn,
    nameEn: profile.companyNameEn, nameAr: profile.companyNameAr,
    // An archived client is still openable by deep link (and from the roster's
    // "Show archived" view), so the detail page needs to know to offer Restore
    // rather than Archive.
    isActive: isLookupActive(companyId),
    vpnConnections, servers, internalSystems,
  };
}

function createClientVpn(userId, companyId, data) {
  if (!isLookupId('COMPANY', Number(companyId))) return null;
  const now = new Date().toISOString();
  const id = Number(db.prepare(
    `INSERT INTO client_vpn_connections(user_id, company_id, connection_name, vpn_type, endpoint, port, username, password, expiry_date, credential_location, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, companyId, data?.connectionName ?? '', data?.vpnType ?? '', data?.endpoint ?? '',
        data?.port ?? '', data?.username ?? '', encryptCredentialValue(data?.password ?? ''), data?.expiryDate ?? null,
        data?.credentialLocation ?? '', data?.notes ?? '', now, now).lastInsertRowid);
  return clientVpnToApi(db.prepare('SELECT * FROM client_vpn_connections WHERE id = ?').get(id));
}
function updateClientVpn(userId, id, data) {
  const beforeRaw = db.prepare('SELECT * FROM client_vpn_connections WHERE id = ? AND user_id = ?').get(id, userId);
  if (!beforeRaw) return null;
  const before = { ...beforeRaw, password: decryptCredentialValue(beforeRaw.password) }; // plaintext for the diff below
  const next = {
    connection_name: data?.connectionName ?? '', vpn_type: data?.vpnType ?? '', endpoint: data?.endpoint ?? '',
    port: data?.port ?? '', username: data?.username ?? '', password: data?.password ?? '',
    expiry_date: data?.expiryDate ?? null, credential_location: data?.credentialLocation ?? '', notes: data?.notes ?? '',
  };
  tx(() => {
    recordClientFieldHistory(userId, 'vpn', id, before, next, VPN_HISTORY_FIELDS);
    db.prepare(
      `UPDATE client_vpn_connections SET connection_name = ?, vpn_type = ?, endpoint = ?, port = ?, username = ?, password = ?,
         expiry_date = ?, credential_location = ?, notes = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(next.connection_name, next.vpn_type, next.endpoint, next.port, next.username,
          nextCredentialValue(beforeRaw.password, next.password),
          next.expiry_date, next.credential_location, next.notes, new Date().toISOString(), id, userId);
  });
  return clientVpnToApi(db.prepare('SELECT * FROM client_vpn_connections WHERE id = ?').get(id));
}
function deleteClientVpn(userId, id) {
  db.prepare('DELETE FROM client_vpn_connections WHERE id = ? AND user_id = ?').run(id, userId);
  return { ok: true };
}

// ── Server identity: System - Role - Environment ─────────────────────────────
// Since migration 038 a server is identified by that triple: all three required.
// Since migration 077 the triple plus the IP (host) is what must be unique
// within a client, so several servers of one kind can sit side by side as long
// as their IPs differ. Enforced here so the UI gets a readable message, and
// again by a UNIQUE index on the table so a bug can't slip a duplicate past this.
const SERVER_IDENTITY_ERROR = 'A server with this System / Role / Environment and IP already exists for this client.';
const SERVER_IDENTITY_INCOMPLETE = 'A server needs a System, a Role and an Environment.';

// The triple as one human string — a server has no name of its own, so this is
// what names it wherever one is needed (the records search). The IP follows in
// brackets when there is one, since two servers can share the triple (077).
// Mirrors the renderer's own serverIdentityText()/srvEnvLabel(); TEST reads
// "UAT", BOTH "Production + UAT".
const SERVER_ENV_LABELS = { PRODUCTION: 'Production', TEST: 'UAT', BOTH: 'Production + UAT' };
function serverIdentityLabel(r) {
  const env = SERVER_ENV_LABELS[r.environment] || r.environment;
  const triple = [lkLabel(r.system_id) || '(no system)', lkLabel(r.role_id) || '(no role)', env || '(no environment)'].join(' - ');
  const host = String(r.host ?? '').trim();
  return host ? triple + ' (' + host + ')' : triple;
}

// Resolves + validates the identity triple out of an incoming payload.
// `systemName` accepts a SYSTEM label or code (lkId resolves either); since
// migration 039 it must resolve to a real lookup row — free text is no longer a
// valid system. Returns { ok: false, error } rather than throwing: the renderer
// surfaces it.
function resolveServerIdentity(userId, companyId, data, excludeId) {
  const environment = String(data?.environment ?? '').trim();
  const systemId = lkIdForUser(userId, 'SYSTEM', String(data?.systemName ?? '').trim());
  const roleId = lkId('SERVER_ROLE', data?.role ?? '');
  if (systemId == null || !environment || roleId == null) return { ok: false, error: SERVER_IDENTITY_INCOMPLETE };
  const clash = db.prepare(
    `SELECT id FROM client_servers
      WHERE user_id = ? AND company_id = ?
        AND system_id IS ?
        AND role_id IS ?
        AND LOWER(TRIM(environment)) = LOWER(TRIM(?))
        AND LOWER(TRIM(host)) = LOWER(TRIM(?))
        AND id IS NOT ?`
  ).get(userId, companyId, systemId, roleId, environment, String(data?.host ?? ''), excludeId ?? null);
  if (clash) return { ok: false, error: SERVER_IDENTITY_ERROR, conflictId: clash.id };
  return { ok: true, systemId, environment, roleId };
}

// How the server is reached (migration 072). Anything but 'PAM' is RDP, the
// column default, so an older caller that never sends it keeps working.
function serverAccessMethod(value) {
  return value === 'PAM' ? 'PAM' : 'RDP';
}
// Active or not (migration 076). Anything but 'INACTIVE' is ACTIVE, the default.
function serverStatus(value) {
  return value === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
}

function createClientServer(userId, companyId, data) {
  if (!isLookupId('COMPANY', Number(companyId))) return null;
  const identity = resolveServerIdentity(userId, companyId, data, null);
  if (!identity.ok) return identity;
  const now = new Date().toISOString();
  // The inert legacy columns (`role`, `system_name`, `server_name`, `port`,
  // `credential_location`) are deliberately left out of the INSERT; the identity
  // triple names the server, and role_id/system_id are the live fields.
  const id = Number(db.prepare(
    `INSERT INTO client_servers(user_id, company_id, host, environment, os, hostname, access_method, username, password, system_id, role_id,
       status, linked_servers, workloads, external_parties, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, companyId, data?.host ?? '', identity.environment, data?.os ?? '',
        data?.hostname ?? '', serverAccessMethod(data?.accessMethod), data?.username ?? '',
        encryptCredentialValue(data?.password ?? ''), identity.systemId,
        identity.roleId, serverStatus(data?.status), serverListToColumn(data?.linkedServers),
        serverListToColumn(data?.workloads), serverListToColumn(data?.externalParties),
        data?.notes ?? '', now, now).lastInsertRowid);
  return clientServerToApi(db.prepare('SELECT * FROM client_servers WHERE id = ?').get(id));
}
function updateClientServer(userId, id, data) {
  const beforeRaw = db.prepare('SELECT * FROM client_servers WHERE id = ? AND user_id = ?').get(id, userId);
  if (!beforeRaw) return null;
  const identity = resolveServerIdentity(userId, beforeRaw.company_id, data, id);
  if (!identity.ok) return identity;
  const before = { ...beforeRaw, password: decryptCredentialValue(beforeRaw.password) };
  const next = {
    host: data?.host ?? '', environment: identity.environment, os: data?.os ?? '',
    hostname: data?.hostname ?? '', access_method: serverAccessMethod(data?.accessMethod),
    username: data?.username ?? '', password: data?.password ?? '', system_id: identity.systemId,
    role_id: identity.roleId, status: serverStatus(data?.status),
    linked_servers: serverListToColumn(data?.linkedServers), workloads: serverListToColumn(data?.workloads),
    external_parties: serverListToColumn(data?.externalParties), notes: data?.notes ?? '',
  };
  tx(() => {
    recordClientFieldHistory(userId, 'server', id, before, next, SERVER_HISTORY_FIELDS);
    db.prepare(
      `UPDATE client_servers SET host = ?, environment = ?, os = ?, hostname = ?, access_method = ?, username = ?, password = ?,
         system_id = ?, role_id = ?, status = ?, linked_servers = ?, workloads = ?, external_parties = ?,
         notes = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(next.host, next.environment, next.os, next.hostname, next.access_method, next.username,
          nextCredentialValue(beforeRaw.password, next.password),
          next.system_id, next.role_id, next.status, next.linked_servers, next.workloads,
          next.external_parties, next.notes, new Date().toISOString(), id, userId);
  });
  return clientServerToApi(db.prepare('SELECT * FROM client_servers WHERE id = ?').get(id));
}
// Deleting a server takes its databases with it (ON DELETE CASCADE); the
// renderer's undo re-creates both from its snapshot.
function deleteClientServer(userId, id) {
  db.prepare('DELETE FROM client_servers WHERE id = ? AND user_id = ?').run(id, userId);
  return { ok: true };
}

// ── Databases hosted on a server (migration 071) ─────────────────────────────
// A database belongs to one server and inherits its client from it. Only the
// name is required: it is how the database is told apart from its neighbours.
const DATABASE_NAME_REQUIRED = 'A database needs a name.';
const DATABASE_SERVER_REQUIRED = 'Pick the server this database is on.';
// Its own environment (migration 073), same codes as a server's. Anything but
// 'TEST' is PRODUCTION, the column default.
function databaseEnvironment(value) {
  return value === 'TEST' ? 'TEST' : 'PRODUCTION';
}
function createClientDatabase(userId, serverId, data) {
  const server = db.prepare('SELECT id, company_id FROM client_servers WHERE id = ? AND user_id = ?').get(serverId, userId);
  if (!server) return null;
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: DATABASE_NAME_REQUIRED };
  const now = new Date().toISOString();
  const id = Number(db.prepare(
    `INSERT INTO client_databases(user_id, company_id, server_id, name, environment, engine, version, port, username, password,
       connection_string, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, server.company_id, server.id, name, databaseEnvironment(data?.environment),
        data?.engine ?? '', data?.version ?? '', data?.port ?? '',
        data?.username ?? '', encryptCredentialValue(data?.password ?? ''),
        encryptCredentialValue(data?.connectionString ?? ''), data?.notes ?? '', now, now).lastInsertRowid);
  return clientDatabaseToApi(db.prepare('SELECT * FROM client_databases WHERE id = ?').get(id));
}
function updateClientDatabase(userId, id, data) {
  const beforeRaw = db.prepare('SELECT * FROM client_databases WHERE id = ? AND user_id = ?').get(id, userId);
  if (!beforeRaw) return null;
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: DATABASE_NAME_REQUIRED };
  const before = {
    ...beforeRaw, password: decryptCredentialValue(beforeRaw.password),
    connection_string: decryptCredentialValue(beforeRaw.connection_string),
  };
  // Moving it to another server is allowed within the same client only. No
  // serverId sent means it stays where it is.
  let serverId = beforeRaw.server_id;
  if (data?.serverId != null && Number(data.serverId) !== serverId) {
    const target = db.prepare('SELECT id FROM client_servers WHERE id = ? AND user_id = ? AND company_id = ?')
      .get(Number(data.serverId), userId, beforeRaw.company_id);
    if (!target) return { ok: false, error: DATABASE_SERVER_REQUIRED };
    serverId = target.id;
  }
  const next = {
    server_id: serverId, environment: databaseEnvironment(data?.environment),
    name, engine: data?.engine ?? '', version: data?.version ?? '', port: data?.port ?? '',
    username: data?.username ?? '', password: data?.password ?? '',
    connection_string: data?.connectionString ?? '', notes: data?.notes ?? '',
  };
  tx(() => {
    recordClientFieldHistory(userId, 'database', id, before, next, DATABASE_HISTORY_FIELDS);
    db.prepare(
      `UPDATE client_databases SET server_id = ?, environment = ?, name = ?, engine = ?, version = ?, port = ?, username = ?, password = ?,
         connection_string = ?, notes = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(next.server_id, next.environment, next.name, next.engine, next.version, next.port, next.username,
          nextCredentialValue(beforeRaw.password, next.password),
          nextCredentialValue(beforeRaw.connection_string, next.connection_string),
          next.notes, new Date().toISOString(), id, userId);
  });
  return clientDatabaseToApi(db.prepare('SELECT * FROM client_databases WHERE id = ?').get(id));
}
function deleteClientDatabase(userId, id) {
  db.prepare('DELETE FROM client_databases WHERE id = ? AND user_id = ?').run(id, userId);
  return { ok: true };
}
// Both bulk-System writes below can break the identity's uniqueness by
// moving rows under a System name that already has a row with the same
// Role + Environment + IP — so each dry-runs the resulting triples first and refuses
// the whole batch rather than letting the UNIQUE index throw a raw SQLite error
// halfway through. Returns the clashing rows so the UI can name them.
function serverGroupMoveConflicts(userId, companyId, movingIds, systemId) {
  const rows = db.prepare(
    'SELECT id, system_id, role_id, environment, host FROM client_servers WHERE user_id = ? AND company_id = ?'
  ).all(userId, companyId);
  const moving = new Set(movingIds.map(Number));
  const norm = v => String(v ?? '').trim().toLowerCase();
  const key = (sys, roleId, env, host) => [sys, roleId, norm(env), norm(host)].join('|');
  const taken = new Map();
  const conflicts = [];
  for (const r of rows) {
    const sys = moving.has(r.id) ? systemId : r.system_id;
    const k = key(sys, r.role_id, r.environment, r.host);
    // Named by the identity the row would END UP with, since that's the triple
    // that would collide — not the one it has right now.
    const identity = serverIdentityLabel({ ...r, system_id: sys });
    if (taken.has(k)) conflicts.push({ id: r.id, identity, conflictsWith: taken.get(k).identity });
    else taken.set(k, { id: r.id, identity });
  }
  return conflicts;
}

// Since migration 039 a server group IS a SYSTEM lookup, so this MOVES a group's
// servers onto a different system rather than renaming a free-text tag. Renaming
// the system itself is a catalog edit (Settings -> Systems), which correctly
// relabels it everywhere at once instead of only on this client's servers.
// Name/channel kept for continuity. `oldName`/`newName` are SYSTEM labels/codes.
function renameClientServerSystemGroup(userId, companyId, oldName, newName) {
  const fromId = lkIdForUser(userId, 'SYSTEM', String(oldName ?? '').trim());
  const toId = lkIdForUser(userId, 'SYSTEM', String(newName ?? '').trim());
  if (fromId == null || toId == null) return { ok: false, count: 0 };
  const movingIds = db.prepare(
    'SELECT id FROM client_servers WHERE user_id = ? AND company_id = ? AND system_id IS ?'
  ).all(userId, companyId, fromId).map(r => r.id);
  const conflicts = serverGroupMoveConflicts(userId, companyId, movingIds, toId);
  if (conflicts.length) return { ok: false, count: 0, error: SERVER_IDENTITY_ERROR, conflicts };
  const info = db.prepare(
    `UPDATE client_servers SET system_id = ?, updated_at = ?
      WHERE user_id = ? AND company_id = ? AND system_id IS ?`
  ).run(toId, new Date().toISOString(), userId, companyId, fromId);
  return { ok: true, count: info.changes };
}
// Bulk-assigns an explicit set of servers into a (new or existing) System group,
// as opposed to renameClientServerSystemGroup's match-by-old-name bulk rename.
// `groupName` is a SYSTEM label/code since migration 039 (a group is a system).
function assignClientServerGroup(userId, companyId, recordIds, groupName) {
  const systemId = lkIdForUser(userId, 'SYSTEM', String(groupName ?? '').trim());
  if (systemId == null || !Array.isArray(recordIds) || !recordIds.length) return { ok: false, count: 0 };
  const conflicts = serverGroupMoveConflicts(userId, companyId, recordIds, systemId);
  if (conflicts.length) return { ok: false, count: 0, error: SERVER_IDENTITY_ERROR, conflicts };
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE client_servers SET system_id = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND company_id = ?`
  );
  let count = 0;
  tx(() => { recordIds.forEach(id => { count += stmt.run(systemId, now, id, userId, companyId).changes; }); });
  return { ok: true, count };
}

function normalizeSubServices(subServices) {
  if (!Array.isArray(subServices)) return [];
  return subServices
    .map(s => ({ label: String(s?.label ?? '').trim(), url: String(s?.url ?? '').trim() }))
    .filter(s => s.label || s.url);
}

function createClientInternalSystem(userId, companyId, data) {
  if (!isLookupId('COMPANY', Number(companyId))) return null;
  const now = new Date().toISOString();
  const id = Number(db.prepare(
    `INSERT INTO client_internal_systems(user_id, company_id, name, url, username, password, system_name, environment, company_code, secret_key, expiry_date, role, sub_services, notes, sort_order, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(userId, companyId, data?.name ?? '', data?.url ?? '', data?.username ?? '', encryptCredentialValue(data?.password ?? ''),
        data?.systemName ?? '', data?.environment ?? '', data?.companyCode ?? '', encryptCredentialValue(data?.secretKey ?? ''),
        data?.expiryDate ?? null, data?.role ?? '',
        JSON.stringify(normalizeSubServices(data?.subServices)), data?.notes ?? '', now, now).lastInsertRowid);
  return clientInternalSystemToApi(db.prepare('SELECT * FROM client_internal_systems WHERE id = ?').get(id));
}
function updateClientInternalSystem(userId, id, data) {
  const beforeRaw = db.prepare('SELECT * FROM client_internal_systems WHERE id = ? AND user_id = ?').get(id, userId);
  if (!beforeRaw) return null;
  const before = { ...beforeRaw, password: decryptCredentialValue(beforeRaw.password), secret_key: decryptCredentialValue(beforeRaw.secret_key) };
  const next = {
    name: data?.name ?? '', url: data?.url ?? '', username: data?.username ?? '', password: data?.password ?? '',
    system_name: data?.systemName ?? '', environment: data?.environment ?? '', company_code: data?.companyCode ?? '',
    secret_key: data?.secretKey ?? '', expiry_date: data?.expiryDate ?? null, role: data?.role ?? '',
    sub_services: JSON.stringify(normalizeSubServices(data?.subServices)), notes: data?.notes ?? '',
  };
  tx(() => {
    recordClientFieldHistory(userId, 'internal', id, before, next, INTERNAL_HISTORY_FIELDS);
    db.prepare(
      `UPDATE client_internal_systems SET name = ?, url = ?, username = ?, password = ?, system_name = ?, environment = ?,
         company_code = ?, secret_key = ?, expiry_date = ?, role = ?, sub_services = ?, notes = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(next.name, next.url, next.username,
          nextCredentialValue(beforeRaw.password, next.password), next.system_name, next.environment,
          next.company_code, nextCredentialValue(beforeRaw.secret_key, next.secret_key),
          next.expiry_date, next.role, next.sub_services, next.notes,
          new Date().toISOString(), id, userId);
  });
  return clientInternalSystemToApi(db.prepare('SELECT * FROM client_internal_systems WHERE id = ?').get(id));
}
function deleteClientInternalSystem(userId, id) {
  db.prepare('DELETE FROM client_internal_systems WHERE id = ? AND user_id = ?').run(id, userId);
  return { ok: true };
}
function renameClientInternalSystemGroup(userId, companyId, oldName, newName) {
  const from = String(oldName ?? '').trim();
  const to = String(newName ?? '').trim();
  if (!from || !to) return { ok: false, count: 0 };
  const info = db.prepare(
    `UPDATE client_internal_systems SET system_name = ?, updated_at = ?
      WHERE user_id = ? AND company_id = ? AND LOWER(system_name) = LOWER(?)`
  ).run(to, new Date().toISOString(), userId, companyId, from);
  return { ok: true, count: info.changes };
}
// Bulk-assigns an explicit set of internal systems into a (new or existing) System
// group, as opposed to renameClientInternalSystemGroup's match-by-old-name bulk rename.
function assignClientInternalGroup(userId, companyId, recordIds, groupName) {
  const name = String(groupName ?? '').trim();
  if (!name || !Array.isArray(recordIds) || !recordIds.length) return { ok: false, count: 0 };
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE client_internal_systems SET system_name = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND company_id = ?`
  );
  let count = 0;
  tx(() => { recordIds.forEach(id => { count += stmt.run(name, now, id, userId, companyId).changes; }); });
  return { ok: true, count };
}

// ── Project & Finance (Offers & CRs) — migration 062 ─────────────────────────
// Offers and Change Requests, each with a user-typed Reference ID, a status
// that walks the PFM_STATUS catalog, one who/when row per status (the person is
// free text), and user-labelled versions carrying fees and files.
//
// Private per login, like tasks: every function takes the session userId and
// every query filters on it. Writes return { ok, ... } / { ok:false, error }
// rather than throwing (the client roster's convention), so a refusal is never
// a partial write. A delete only stamps `deleted_at`; undo clears it and purge
// removes the row, so an undo keeps every id, child row and history link.
// Logic compares status CODES only. The flow (migration 074) is Prepare →
// Ready → Sent → Accepted → UAT Approved → Production Approved → Invoiced →
// Invoice Paid, with Rejected as the other way out of Sent; Invoice Paid and
// Rejected are the final ones.
const PFM_KINDS = new Set(['OFFER', 'CR']);
const PFM_FINAL_STATUS_CODES = new Set(PFM_ITEM.final);
const PFM_MAX_TEXT = 200;
// How the client raised it (migration 064). The reference is the email
// title/subject for EMAIL and the ticket URL for JIRA.
const PFM_CHANNELS = new Set(['EMAIL', 'JIRA']);
function pfmChannelError(channel, ref) {
  if (channel && !PFM_CHANNELS.has(channel)) return 'Choose Email or Jira';
  if (ref.length > 2000) return 'The channel reference is too long';
  if (channel === 'JIRA' && ref && !/^https?:\/\/\S+$/i.test(ref)) {
    return 'The Jira URL must start with http:// or https://';
  }
  return null;
}
const pfmText = v => String(v ?? '').trim();

// Local calendar date (YYYY-MM-DD) — "today" as the user sees it, not UTC.
function pfmLocalToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// '' / null → null (unset); anything else must be a real YYYY-MM-DD date.
function pfmDate(value, label) {
  const s = pfmText(value);
  if (!s) return { value: null };
  return isValidDateStr(s) ? { value: s } : { error: `${label} must be a valid date` };
}
// Integer minor units (amount × 100), never REAL. '' / null → no fees yet.
function pfmFeesMinor(value) {
  if (value == null || value === '') return { value: null };
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? { value: n } : { error: 'Fees must be a positive amount' };
}
const pfmFeesText = minor => (minor == null ? '' : (minor / 100).toFixed(2));
function pfmStatusId(code, { activeOnly = true } = {}) {
  const id = lkId('PFM_STATUS', code);
  if (id == null || !isLookupId('PFM_STATUS', id)) return null;
  return !activeOnly || isLookupActive(id) ? id : null;
}
function pfmFirstStatusId() {
  const row = db.prepare(
    "SELECT id FROM lookup_codes WHERE category = 'PFM_STATUS' AND is_active = 1 ORDER BY sort_order, id LIMIT 1"
  ).get();
  return row ? row.id : null;
}

function pfmOwnedItem(userId, id, { deleted = false } = {}) {
  return db.prepare(
    `SELECT * FROM pfm_items WHERE id = ? AND user_id = ? AND deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(id), userId) || null;
}
function pfmOwnedVersion(userId, versionId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT v.* FROM pfm_versions v JOIN pfm_items i ON i.id = v.item_id
      WHERE v.id = ? AND i.user_id = ? AND i.deleted_at IS NULL
        AND v.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(versionId), userId) || null;
}

// Append-only audit row, written only when the value actually changed. Values
// are the human-facing form (labels, not lookup ids). Call inside the same tx()
// as the write it describes.
function recordPfmHistory(userId, itemId, recordType, recordId, field, oldValue, newValue, now) {
  const oldStr = String(oldValue ?? '');
  const newStr = String(newValue ?? '');
  if (oldStr === newStr) return;
  db.prepare(
    `INSERT INTO pfm_history(item_id, record_type, record_id, field, old_value, new_value, user_id, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(itemId, recordType, recordId, field, oldStr, newStr, userId, now);
}
// The detail page auto-saves as the user types, so one edit arrives as a run
// of partial values ("Ale" → "Alex" → "Alexander"). When the item's newest
// history row is this same field, by this user, within PFM_HISTORY_MERGE_MS,
// that row's new value is replaced instead of adding another — keeping its
// original old value. A run that ends back where it started leaves no row.
const PFM_HISTORY_MERGE_MS = 2 * 60 * 1000;
function recordPfmItemEdit(userId, itemId, field, oldValue, newValue, now) {
  const oldStr = String(oldValue ?? '');
  const newStr = String(newValue ?? '');
  if (oldStr === newStr) return;
  const last = db.prepare(
    'SELECT id, record_type, field, old_value, user_id, changed_at FROM pfm_history WHERE item_id = ? ORDER BY id DESC LIMIT 1'
  ).get(itemId);
  const mergeable = last && last.record_type === 'item' && last.field === field && last.user_id === userId
    && Date.parse(now) - Date.parse(last.changed_at) <= PFM_HISTORY_MERGE_MS;
  if (!mergeable) {
    recordPfmHistory(userId, itemId, 'item', itemId, field, oldStr, newStr, now);
  } else if (last.old_value === newStr) {
    db.prepare('DELETE FROM pfm_history WHERE id = ?').run(last.id);
  } else {
    db.prepare('UPDATE pfm_history SET new_value = ?, changed_at = ? WHERE id = ?').run(newStr, now, last.id);
  }
}
function pfmTouchItem(userId, itemId, now) {
  db.prepare('UPDATE pfm_items SET updated_at = ?, updated_by = ? WHERE id = ?').run(now, userId, itemId);
}

const PFM_ITEM_HISTORY_FIELDS = [
  ['kind', 'Type'], ['reference', 'Reference'], ['title', 'Title'], ['company', 'Client'],
  ['contactName', 'Client Contact Name'], ['channel', 'Channel'], ['channelRef', 'Channel Reference'],
  ['validUntil', 'Valid Until'], ['notes', 'Notes'], ['project', 'Project'],
];
const pfmProjectName = id => (id == null ? '' : db.prepare('SELECT name FROM projects WHERE id = ?').get(id)?.name || '');
function pfmItemSnapshot(r) {
  return {
    project: pfmProjectName(r.project_id),
    kind: r.kind, reference: r.reference, title: r.title, company: lkLabel(r.company_id),
    contactName: r.client_contact_name, channel: r.client_channel || '',
    channelRef: r.client_channel_ref || '', validUntil: r.valid_until || '', notes: r.notes,
  };
}

function pfmStageToApi(s) {
  return {
    id: s.id, status: lkCode(s.status_id), memberName: s.member_name || '',
    doneOn: s.done_on || '', note: s.note || '', updatedAt: s.updated_at,
  };
}
function pfmFileToApi(f) {
  return {
    id: f.id, versionId: f.version_id, path: f.file_path, originalName: f.original_name || '',
    size: f.file_size || 0, mimeType: f.mime_type || '', sortOrder: f.sort_order, uploadedAt: f.uploaded_at,
    exists: (() => { try { return fs.existsSync(resolveStoredPath(f.file_path)); } catch { return false; } })(),
  };
}
function pfmVersionToApi(v, files = []) {
  return {
    id: v.id, itemId: v.item_id, label: v.version_label, feesMinor: v.fees_minor ?? null,
    currency: lkCode(v.currency_id), date: v.version_date || '', notes: v.notes || '',
    sortOrder: v.sort_order, createdAt: v.created_at, updatedAt: v.updated_at, files,
  };
}
function pfmItemToApi(r, extra = {}) {
  const status = lkCode(r.status_id);
  return {
    id: r.id, kind: r.kind, reference: r.reference, title: r.title,
    companyId: r.company_id, company: lkLabel(r.company_id), status,
    isFinal: PFM_FINAL_STATUS_CODES.has(status),
    projectId: r.project_id ?? null, projectName: pfmProjectName(r.project_id),
    contactName: r.client_contact_name, channel: r.client_channel || '',
    channelRef: r.client_channel_ref || '', validUntil: r.valid_until || '', notes: r.notes,
    archived: !!r.archived_at, archivedAt: r.archived_at || '',
    createdAt: r.created_at, updatedAt: r.updated_at, ...extra,
  };
}
// Newest version = highest sort_order (each new version is appended on top).
function pfmCurrentVersion(itemId) {
  const v = db.prepare(
    'SELECT * FROM pfm_versions WHERE item_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC, id DESC LIMIT 1'
  ).get(itemId);
  return v ? pfmVersionToApi(v) : null;
}

// Merges `data` over `before` (a raw row, or null on create) and validates the
// result. Only keys present in `data` change — an auto-save of one field never
// blanks another. Returns { fields } (column → value) or { error }.
function pfmItemWriteFields(userId, data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const pick = (key, column) => (has(key) ? pfmText(data[key]) : (before ? before[column] : ''));

  const kind = has('kind') ? pfmText(data.kind).toUpperCase() : before?.kind;
  if (!PFM_KINDS.has(kind)) return { error: 'Choose Offer or CR' };
  const reference = pick('reference', 'reference');
  if (!reference) return { error: 'A Reference ID is required' };
  if (reference.length > PFM_MAX_TEXT) return { error: 'The Reference ID is too long' };
  const title = pick('title', 'title');
  if (!title) return { error: 'A title is required' };

  let companyId = before?.company_id ?? null;
  if (has('companyId')) {
    const id = Number(data.companyId);
    const changed = id !== before?.company_id;
    if (!isLookupId('COMPANY', id) || (changed && !canAccessLookup(userId, id))) return { error: 'Choose a client' };
    companyId = id;
  }
  if (companyId == null) return { error: 'Choose a client' };

  const project = pfmProjectField(userId, data, before, companyId);
  if (project.error) return { error: project.error };
  const projectId = project.value;

  let validUntil = before?.valid_until ?? null;
  if (has('validUntil')) {
    const d = pfmDate(data.validUntil, 'Valid until');
    if (d.error) return { error: d.error };
    validUntil = d.value;
  }

  const channel = has('channel') ? pfmText(data.channel).toUpperCase() : (before?.client_channel || '');
  const channelRef = channel ? pick('channelRef', 'client_channel_ref') : '';
  const channelError = pfmChannelError(channel, channelRef);
  if (channelError) return { error: channelError };

  return { fields: {
    kind, reference, reference_key: lookupLabelKey(reference), title, company_id: companyId, project_id: projectId,
    client_contact_name: pick('contactName', 'client_contact_name'),
    client_channel: channel, client_channel_ref: channelRef,
    valid_until: validUntil, notes: pick('notes', 'notes'),
  } };
}
// Optional project (migration 074): one of this login's projects that the
// client is on. A client change that strands the old project is refused, so
// the form sends the new project (or none) along with the new client.
function pfmProjectField(userId, data, before, companyId) {
  const sent = data != null && Object.hasOwn(data, 'projectId');
  let id = before?.project_id ?? null;
  if (sent) id = data.projectId == null || data.projectId === '' ? null : Number(data.projectId);
  if (id == null) return { value: null };
  const onClient = db.prepare(
    `SELECT 1 FROM projects p JOIN project_companies pc ON pc.project_id = p.id
      WHERE p.id = ? AND p.user_id = ? AND pc.company_id = ?`
  ).get(id, userId, companyId);
  if (onClient) return { value: id };
  return { error: sent ? 'Choose a project of this client' : 'The linked project is not for this client — choose another project or none' };
}
// Undoing a project delete re-creates it under a new id; the Offers and CRs
// that pointed at the old one (set to NULL by the delete) point at it again.
// Only this login's items that are still unlinked and on one of its clients.
function relinkPfmProject(userId, projectId, itemIds) {
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ? AND user_id = ?').get(Number(projectId), userId)) {
    return { ok: false, error: 'Project not found' };
  }
  const stmt = db.prepare(
    `UPDATE pfm_items SET project_id = ? WHERE id = ? AND user_id = ? AND project_id IS NULL
        AND company_id IN (SELECT company_id FROM project_companies WHERE project_id = ?)`
  );
  let count = 0;
  tx(() => { (Array.isArray(itemIds) ? itemIds : []).forEach(id => { count += stmt.run(Number(projectId), Number(id), userId, Number(projectId)).changes; }); });
  return { ok: true, count };
}

// D6: one pool per login across Offers AND CRs, capitals/spaces ignored.
// Archived and in-undo-window rows still hold their reference.
function pfmReferenceConflict(userId, referenceKey, exceptId = null) {
  const row = db.prepare(
    'SELECT id, archived_at, deleted_at FROM pfm_items WHERE user_id = ? AND reference_key = ? AND id IS NOT ?'
  ).get(userId, referenceKey, exceptId);
  if (!row) return null;
  return row.archived_at && !row.deleted_at
    ? 'This Reference ID is already used by an archived Offer or CR'
    : 'This Reference ID is already used by another Offer or CR';
}

// filters: { kind, companyId, status, search, includeArchived }. Search is a
// JS fold (like lookupLabelKey) so Arabic text matches the same way Latin does.
function listPfmItems(userId, filters = {}) {
  const where = ['i.user_id = ?', 'i.deleted_at IS NULL'];
  const params = [userId];
  const kind = pfmText(filters.kind).toUpperCase();
  if (PFM_KINDS.has(kind)) { where.push('i.kind = ?'); params.push(kind); }
  if (filters.companyId != null && filters.companyId !== '') { where.push('i.company_id = ?'); params.push(Number(filters.companyId)); }
  if (filters.projectId != null && filters.projectId !== '') { where.push('i.project_id = ?'); params.push(Number(filters.projectId)); }
  if (filters.status) {
    const statusId = pfmStatusId(filters.status, { activeOnly: false });
    if (statusId == null) return [];
    where.push('i.status_id = ?'); params.push(statusId);
  }
  if (!filters.includeArchived) where.push('i.archived_at IS NULL');
  const currentStage = db.prepare('SELECT member_name, note, done_on FROM pfm_stages WHERE item_id = ? AND status_id = ?');
  const openStages = db.prepare(
    "SELECT status_id, member_name, note FROM pfm_stages WHERE item_id = ? AND done_on IS NULL AND (member_name <> '' OR note <> '')"
  );
  // The next thing someone has to do: the first stage from the current status
  // on that is not done yet but already has a person or a note.
  const nextStep = r => {
    const from = pfmStatusOrder(r.status_id);
    const s = openStages.all(r.id).filter(x => pfmStatusOrder(x.status_id) >= from)
      .sort((a, b) => pfmStatusOrder(a.status_id) - pfmStatusOrder(b.status_id))[0];
    return s ? { status: lk().idTo.get(s.status_id)?.code || '', memberName: s.member_name || '', note: s.note || '' } : null;
  };
  const needle = lookupLabelKey(filters.search);
  return db.prepare(
    `SELECT i.* FROM pfm_items i WHERE ${where.join(' AND ')} ORDER BY i.updated_at DESC, i.id DESC`
  ).all(...params)
    .filter(r => !needle || [r.reference, r.title, lkLabel(r.company_id), r.client_contact_name]
      .some(v => lookupLabelKey(v).includes(needle)))
    .map(r => {
      const stage = currentStage.get(r.id, r.status_id);
      return pfmItemToApi(r, {
        currentVersion: pfmCurrentVersion(r.id),
        currentMember: stage?.member_name || '',
        currentNote: stage?.note || '',
        currentDone: !!stage?.done_on,
        nextStep: nextStep(r),
      });
    });
}

// Full detail: the item, its stages (in catalog order) and its versions
// (newest first), each version with its files.
function getPfmItem(userId, id) {
  const r = pfmOwnedItem(userId, id);
  if (!r) return null;
  const order = id => lk().idTo.get(id)?.sort_order ?? 0;
  const stages = db.prepare('SELECT * FROM pfm_stages WHERE item_id = ?').all(r.id)
    .sort((a, b) => order(a.status_id) - order(b.status_id) || a.status_id - b.status_id)
    .map(pfmStageToApi);
  const filesOf = db.prepare(
    'SELECT * FROM pfm_version_files WHERE version_id = ? AND deleted_at IS NULL ORDER BY sort_order, id'
  );
  const versions = db.prepare(
    'SELECT * FROM pfm_versions WHERE item_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC, id DESC'
  ).all(r.id).map(v => pfmVersionToApi(v, filesOf.all(v.id).map(pfmFileToApi)));
  const stageFiles = db.prepare(
    'SELECT * FROM pfm_stage_files WHERE item_id = ? AND deleted_at IS NULL ORDER BY status_id, sort_order, id'
  ).all(r.id).map(pfmStageFileToApi);
  return pfmItemToApi(r, { stages, versions, stageFiles, currentVersion: versions[0] || null });
}

// data: item fields + optional `status` (code; default = the first active
// status) and `memberName` / `date` for that first stage (date defaults to today).
function createPfmItem(userId, data) {
  const w = pfmItemWriteFields(userId, data, null);
  if (w.error) return { ok: false, error: w.error };
  const statusId = data?.status ? pfmStatusId(data.status) : pfmFirstStatusId();
  if (statusId == null) {
    return { ok: false, error: data?.status ? 'Unknown status' : 'Add at least one Offer Status in Settings first' };
  }
  const date = pfmDate(data?.date, 'Date');
  if (date.error) return { ok: false, error: date.error };

  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  const id = tx(() => {
    error = pfmReferenceConflict(userId, f.reference_key);
    if (error) return null;
    const newId = Number(db.prepare(
      `INSERT INTO pfm_items(user_id, kind, reference, reference_key, title, company_id, project_id, status_id,
         client_contact_name, client_channel, client_channel_ref, valid_until, notes,
         created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, f.kind, f.reference, f.reference_key, f.title, f.company_id, f.project_id, statusId,
      f.client_contact_name, f.client_channel, f.client_channel_ref, f.valid_until, f.notes,
      userId, userId, now, now).lastInsertRowid);
    db.prepare(
      'INSERT INTO pfm_stages(item_id, status_id, member_name, done_on, note, updated_at) VALUES (?, ?, ?, ?, \'\', ?)'
    ).run(newId, statusId, pfmText(data?.memberName), date.value || pfmLocalToday(), now);
    recordPfmHistory(userId, newId, 'item', newId, 'Created', '', `${f.kind} ${f.reference}`, now);
    return newId;
  });
  if (error) return { ok: false, error };
  return { ok: true, item: getPfmItem(userId, id) };
}

// Profile fields only (not status — that is setPfmStatus). Partial: only the
// keys present in `data` change.
function updatePfmItem(userId, id, data) {
  const before = pfmOwnedItem(userId, id);
  if (!before) return { ok: false, error: 'Offer or CR not found' };
  const w = pfmItemWriteFields(userId, data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = pfmReferenceConflict(userId, f.reference_key, before.id);
    if (error) return;
    const oldSnap = pfmItemSnapshot(before);
    const newSnap = pfmItemSnapshot(f);
    PFM_ITEM_HISTORY_FIELDS.forEach(([key, label]) =>
      recordPfmItemEdit(userId, before.id, label, oldSnap[key], newSnap[key], now));
    db.prepare(
      `UPDATE pfm_items SET kind = ?, reference = ?, reference_key = ?, title = ?, company_id = ?, project_id = ?,
         client_contact_name = ?, client_channel = ?, client_channel_ref = ?, valid_until = ?,
         notes = ?, updated_by = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(f.kind, f.reference, f.reference_key, f.title, f.company_id, f.project_id, f.client_contact_name,
      f.client_channel, f.client_channel_ref, f.valid_until, f.notes, userId, now, before.id, userId);
  });
  if (error) return { ok: false, error };
  return { ok: true, item: getPfmItem(userId, before.id) };
}

// Shared by setPfmStatus and savePfmStage: upsert one stage row from the keys
// present in `data` (memberName, doneOn, note), recording each change.
function pfmUpsertStage(userId, itemId, statusId, data, now) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const before = db.prepare('SELECT * FROM pfm_stages WHERE item_id = ? AND status_id = ?').get(itemId, statusId);
  const next = {
    member_name: has('memberName') ? pfmText(data.memberName) : (before?.member_name || ''),
    done_on: has('doneOn') ? data.doneOn : (before?.done_on ?? null),
    note: has('note') ? pfmText(data.note) : (before?.note || ''),
  };
  const statusLabel = lkLabel(statusId);
  recordPfmHistory(userId, itemId, 'stage', before?.id ?? null, `${statusLabel}: Person`, before?.member_name, next.member_name, now);
  recordPfmHistory(userId, itemId, 'stage', before?.id ?? null, `${statusLabel}: Date`, before?.done_on, next.done_on, now);
  recordPfmHistory(userId, itemId, 'stage', before?.id ?? null, `${statusLabel}: Note`, before?.note, next.note, now);
  db.prepare(
    `INSERT INTO pfm_stages(item_id, status_id, member_name, done_on, note, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id, status_id) DO UPDATE SET
       member_name = excluded.member_name, done_on = excluded.done_on, note = excluded.note, updated_at = excluded.updated_at`
  ).run(itemId, statusId, next.member_name, next.done_on, next.note, now);
}

function pfmStatusOrder(statusId) { return lk().idTo.get(statusId)?.sort_order ?? 0; }
function pfmIsFinalStatus(statusId) { return PFM_FINAL_STATUS_CODES.has(lk().idTo.get(statusId)?.code); }
const pfmIsRejected = statusId => lk().idTo.get(statusId)?.code === PFM_ITEM.rejected;
// Accepted or any stage after it — Rejected included, since it sorts last.
function pfmIsDecided(statusId) {
  const accepted = lkId('PFM_STATUS', PFM_ITEM.decision);
  return accepted != null && pfmStatusOrder(statusId) >= pfmStatusOrder(accepted);
}
// Rejected only ever follows Sent: an item that is Accepted (or further) can
// not be rejected, and a rejected one records no delivery stage until it is
// moved back. `targetId` is the stage being moved to or dated.
function pfmFlowError(currentId, targetId) {
  if (pfmIsRejected(targetId) && pfmIsDecided(currentId) && !pfmIsRejected(currentId)) {
    return 'An accepted Offer or CR cannot be rejected';
  }
  if (pfmIsRejected(currentId) && pfmIsDecided(targetId) && !pfmIsRejected(targetId)) {
    return 'This Offer or CR is rejected — move it back to Sent first';
  }
  return null;
}

// The item now sits at `statusId`, so no stage after it can be done: every
// later stage — and, at a final status, the other final one — loses its date
// and turns back into a plan. Person and note stay; history keeps the date.
function pfmUndoStagesAfter(userId, itemId, statusId, now) {
  const final = pfmIsFinalStatus(statusId);
  db.prepare('SELECT status_id FROM pfm_stages WHERE item_id = ? AND done_on IS NOT NULL').all(itemId)
    .filter(s => s.status_id !== statusId
      && (pfmStatusOrder(s.status_id) > pfmStatusOrder(statusId) || (final && pfmIsFinalStatus(s.status_id))))
    .forEach(s => pfmUpsertStage(userId, itemId, s.status_id, { doneOn: null }, now));
}

// Where the status goes when its own stage is marked not done: the latest
// earlier stage that is done, else the status just before it in the catalog.
// Null when nothing comes before it.
function pfmStepBackStatusId(itemId, statusId) {
  const order = pfmStatusOrder(statusId);
  const earlier = rows => rows.map(r => r.id).filter(id => pfmStatusOrder(id) < order)
    .sort((a, b) => pfmStatusOrder(b) - pfmStatusOrder(a))[0] ?? null;
  return earlier(db.prepare('SELECT status_id AS id FROM pfm_stages WHERE item_id = ? AND done_on IS NOT NULL').all(itemId))
    ?? earlier(db.prepare("SELECT id FROM lookup_codes WHERE category = 'PFM_STATUS' AND is_active = 1").all());
}

// Move an item to `status` and stamp that stage (who / when / note) in one tx.
// `memberName`/`note` left out keep what was planned; `date` defaults to today.
// Moving back un-does the stages after the new status (pfmUndoStagesAfter).
function setPfmStatus(userId, id, data) {
  const before = pfmOwnedItem(userId, id);
  if (!before) return { ok: false, error: 'Offer or CR not found' };
  const statusId = pfmStatusId(data?.status);
  if (statusId == null) return { ok: false, error: 'Unknown status' };
  if (pfmIsRejected(statusId)) {
    const flowError = pfmFlowError(before.status_id, statusId);
    if (flowError) return { ok: false, error: flowError };
  }
  const date = pfmDate(data?.date, 'Date');
  if (date.error) return { ok: false, error: date.error };
  const now = new Date().toISOString();
  const stage = { doneOn: date.value || pfmLocalToday() };
  if (data?.memberName !== undefined) stage.memberName = data.memberName;
  if (data?.note !== undefined) stage.note = data.note;
  tx(() => {
    recordPfmHistory(userId, before.id, 'item', before.id, 'Status', lkLabel(before.status_id), lkLabel(statusId), now);
    db.prepare('UPDATE pfm_items SET status_id = ?, updated_by = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(statusId, userId, now, before.id, userId);
    pfmUpsertStage(userId, before.id, statusId, stage, now);
    pfmUndoStagesAfter(userId, before.id, statusId, now);
  });
  return { ok: true, item: getPfmItem(userId, before.id) };
}

// Edit or plan one stage without moving the current status. `doneOn: ''`
// turns it back into a plan. A stage left with no person, date or note — and
// that is not the current status — is removed rather than kept as an empty row.
function savePfmStage(userId, itemId, data) {
  const item = pfmOwnedItem(userId, itemId);
  if (!item) return { ok: false, error: 'Offer or CR not found' };
  const statusId = pfmStatusId(data?.status, { activeOnly: false });
  if (statusId == null) return { ok: false, error: 'Unknown status' };
  const stage = {};
  if (data?.memberName !== undefined) stage.memberName = data.memberName;
  if (data?.note !== undefined) stage.note = data.note;
  if (data?.doneOn !== undefined) {
    const d = pfmDate(data.doneOn, 'Date');
    if (d.error) return { ok: false, error: d.error };
    stage.doneOn = d.value;
  }
  if (stage.doneOn) {
    const flowError = pfmFlowError(item.status_id, statusId);
    if (flowError) return { ok: false, error: flowError };
  }
  // Giving a LATER stage a date means it happened, so the status follows it —
  // otherwise the track shows "Ready, done" while the item still says Prepare.
  // The reverse holds too: marking the CURRENT stage not done (no date) steps
  // the status back (pfmStepBackStatusId), or the item would still say Ready.
  // Dating an earlier stage, or planning another one, never moves the status.
  const advance = !!stage.doneOn && statusId !== item.status_id && pfmStatusOrder(statusId) > pfmStatusOrder(item.status_id);
  const stepBackTo = statusId === item.status_id && Object.hasOwn(stage, 'doneOn') && !stage.doneOn
    ? pfmStepBackStatusId(item.id, statusId) : null;
  const now = new Date().toISOString();
  tx(() => {
    pfmUpsertStage(userId, item.id, statusId, stage, now);
    const moveTo = advance ? statusId : stepBackTo;
    if (moveTo != null) {
      recordPfmHistory(userId, item.id, 'item', item.id, 'Status', lkLabel(item.status_id), lkLabel(moveTo), now);
      db.prepare('UPDATE pfm_items SET status_id = ? WHERE id = ? AND user_id = ?').run(moveTo, item.id, userId);
      if (stepBackTo != null) pfmUndoStagesAfter(userId, item.id, moveTo, now);
    } else if (statusId !== item.status_id) {
      db.prepare(
        `DELETE FROM pfm_stages WHERE item_id = ? AND status_id = ?
            AND member_name = '' AND done_on IS NULL AND note = ''`
      ).run(item.id, statusId);
    }
    pfmTouchItem(userId, item.id, now);
  });
  return { ok: true, item: getPfmItem(userId, item.id) };
}

function setPfmArchived(userId, id, archived) {
  const before = pfmOwnedItem(userId, id);
  if (!before) return { ok: false, error: 'Offer or CR not found' };
  if (!!before.archived_at === !!archived) return { ok: true, item: getPfmItem(userId, before.id) };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, before.id, 'item', before.id, 'Archived', before.archived_at ? 'Yes' : 'No', archived ? 'Yes' : 'No', now);
    db.prepare('UPDATE pfm_items SET archived_at = ?, updated_by = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(archived ? now : null, userId, now, before.id, userId);
  });
  return { ok: true, item: getPfmItem(userId, before.id) };
}
const archivePfmItem = (userId, id) => setPfmArchived(userId, id, true);
const unarchivePfmItem = (userId, id) => setPfmArchived(userId, id, false);

// Delete = stamp deleted_at (the renderer's 5 s undo window). restore clears
// it; purge removes the row for real, and only ever a row already deleted.
function deletePfmItem(userId, id) {
  const before = pfmOwnedItem(userId, id);
  if (!before) return { ok: false, error: 'Offer or CR not found' };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, before.id, 'item', before.id, 'Deleted', '', before.reference, now);
    db.prepare('UPDATE pfm_items SET deleted_at = ? WHERE id = ? AND user_id = ?').run(now, before.id, userId);
  });
  return { ok: true };
}
function restorePfmItem(userId, id) {
  const before = pfmOwnedItem(userId, id, { deleted: true });
  if (!before) return { ok: false, error: 'Offer or CR not found' };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, before.id, 'item', before.id, 'Restored', '', before.reference, now);
    db.prepare('UPDATE pfm_items SET deleted_at = NULL WHERE id = ? AND user_id = ?').run(before.id, userId);
  });
  return { ok: true, item: getPfmItem(userId, before.id) };
}
function purgePfmItem(userId, id) {
  const changes = db.prepare('DELETE FROM pfm_items WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL')
    .run(Number(id), userId).changes;
  if (changes > 0) { try { fs.rmSync(pfmItemDir(Number(id)), { recursive: true, force: true }); } catch {} }
  return { ok: changes > 0 };
}

// Merges `data` over `before` (raw version row, or null on create). Partial.
function pfmVersionWriteFields(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const label = has('label') ? pfmText(data.label) : before?.version_label;
  if (!label) return { error: 'A version ID is required' };
  if (label.length > PFM_MAX_TEXT) return { error: 'The version ID is too long' };
  let feesMinor = before?.fees_minor ?? null;
  if (has('feesMinor')) {
    const fees = pfmFeesMinor(data.feesMinor);
    if (fees.error) return { error: fees.error };
    feesMinor = fees.value;
  }
  let currencyId = before?.currency_id ?? null;
  if (has('currency')) {
    const code = pfmText(data.currency);
    currencyId = code ? lkId('CURRENCY', code) : null;
    if (code && (currencyId == null || !isLookupId('CURRENCY', currencyId))) return { error: 'Unknown currency' };
  }
  let versionDate = before?.version_date ?? null;
  if (has('date')) {
    const d = pfmDate(data.date, 'Version date');
    if (d.error) return { error: d.error };
    versionDate = d.value;
  }
  return { fields: {
    version_label: label, version_key: lookupLabelKey(label), fees_minor: feesMinor,
    currency_id: currencyId, version_date: versionDate,
    notes: has('notes') ? pfmText(data.notes) : (before?.notes || ''),
  } };
}
function pfmVersionConflict(itemId, versionKey, exceptId = null) {
  return db.prepare('SELECT 1 FROM pfm_versions WHERE item_id = ? AND version_key = ? AND id IS NOT ?')
    .get(itemId, versionKey, exceptId) ? 'This version ID is already used on this Offer or CR' : null;
}
const PFM_VERSION_HISTORY_FIELDS = [
  ['version_label', 'Version ID'], ['fees_minor', 'Fees', pfmFeesText],
  ['currency_id', 'Currency', id => lkLabel(id)], ['version_date', 'Version Date'], ['notes', 'Notes'],
];

// data: { label, feesMinor, currency (CURRENCY code), date, notes }.
function createPfmVersion(userId, itemId, data) {
  const item = pfmOwnedItem(userId, itemId);
  if (!item) return { ok: false, error: 'Offer or CR not found' };
  const w = pfmVersionWriteFields(data, null);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  const id = tx(() => {
    error = pfmVersionConflict(item.id, f.version_key);
    if (error) return null;
    const sort = (db.prepare('SELECT MAX(sort_order) AS n FROM pfm_versions WHERE item_id = ?').get(item.id).n ?? -1) + 1;
    const newId = Number(db.prepare(
      `INSERT INTO pfm_versions(item_id, version_label, version_key, fees_minor, currency_id, version_date,
         notes, sort_order, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(item.id, f.version_label, f.version_key, f.fees_minor, f.currency_id, f.version_date,
      f.notes, sort, userId, now, now).lastInsertRowid);
    recordPfmHistory(userId, item.id, 'version', newId, 'Version Added', '', f.version_label, now);
    pfmTouchItem(userId, item.id, now);
    return newId;
  });
  if (error) return { ok: false, error };
  return { ok: true, version: pfmVersionToApi(db.prepare('SELECT * FROM pfm_versions WHERE id = ?').get(id)), item: getPfmItem(userId, item.id) };
}
function updatePfmVersion(userId, versionId, data) {
  const before = pfmOwnedVersion(userId, versionId);
  if (!before) return { ok: false, error: 'Version not found' };
  const w = pfmVersionWriteFields(data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = pfmVersionConflict(before.item_id, f.version_key, before.id);
    if (error) return;
    PFM_VERSION_HISTORY_FIELDS.forEach(([column, label, fmt]) => {
      const show = v => (fmt ? fmt(v) : (v ?? ''));
      recordPfmHistory(userId, before.item_id, 'version', before.id, `${before.version_label}: ${label}`,
        show(before[column]), show(f[column]), now);
    });
    db.prepare(
      `UPDATE pfm_versions SET version_label = ?, version_key = ?, fees_minor = ?, currency_id = ?,
         version_date = ?, notes = ?, updated_at = ? WHERE id = ?`
    ).run(f.version_label, f.version_key, f.fees_minor, f.currency_id, f.version_date, f.notes, now, before.id);
    pfmTouchItem(userId, before.item_id, now);
  });
  if (error) return { ok: false, error };
  return { ok: true, item: getPfmItem(userId, before.item_id) };
}
function setPfmVersionDeleted(userId, versionId, deleted) {
  const before = pfmOwnedVersion(userId, versionId, { deleted: !deleted });
  if (!before) return { ok: false, error: 'Version not found' };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, before.item_id, 'version', before.id, deleted ? 'Version Deleted' : 'Version Restored', '', before.version_label, now);
    db.prepare('UPDATE pfm_versions SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, before.id);
    pfmTouchItem(userId, before.item_id, now);
  });
  return { ok: true, item: getPfmItem(userId, before.item_id) };
}
const deletePfmVersion = (userId, versionId) => setPfmVersionDeleted(userId, versionId, true);
const restorePfmVersion = (userId, versionId) => setPfmVersionDeleted(userId, versionId, false);
function purgePfmVersion(userId, versionId) {
  const v = pfmOwnedVersion(userId, versionId, { deleted: true });
  if (!v) return { ok: false };
  db.prepare('DELETE FROM pfm_versions WHERE id = ? AND deleted_at IS NOT NULL').run(v.id);
  try { fs.rmSync(pfmVersionDir(v.item_id, v.id), { recursive: true, force: true }); } catch {}
  return { ok: true };
}

// ── Project & Finance files ──
// Bytes live at <userData>/project_finance/{itemId}/{versionId}/{stamp}-{rand}.{ext};
// only the relative path and metadata are stored. Same extension allowlist,
// magic-byte check and 100 MB cap as Knowledge Hub attachments. Removing a
// file only stamps deleted_at, so the bytes survive the undo window; purge
// deletes the row and the bytes together.
function pfmOwnedFile(userId, fileId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT f.*, v.item_id, v.version_label FROM pfm_version_files f
       JOIN pfm_versions v ON v.id = f.version_id
       JOIN pfm_items i ON i.id = v.item_id
      WHERE f.id = ? AND i.user_id = ? AND i.deleted_at IS NULL AND v.deleted_at IS NULL
        AND f.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(fileId), userId) || null;
}
// Stored relative path -> absolute, proven to sit inside its own version folder.
function pfmFileAbsPath(itemId, versionId, relPath) {
  const abs = resolveStoredPath(relPath);
  resolveInside(pfmVersionDir(itemId, versionId), abs);
  return abs;
}

// The checks every Project & Finance upload passes: extension allowlist,
// size, magic bytes. Returns { ext, size, originalName } or { error }.
function pfmCheckUpload(srcPath) {
  const originalName = path.basename(String(srcPath || ''));
  const ext = fileExt(srcPath);
  if (!KNOWLEDGE_DOC_EXTENSIONS.includes(ext)) return { error: `Unsupported file type (.${ext || '?'})` };
  let size;
  try { size = fs.statSync(srcPath).size; } catch { return { error: 'Could not read the selected file' }; }
  if (size <= 0 || size > MAX_DOCUMENT_BYTES) return { error: 'File must be between 1 byte and 100 MB' };
  try { if (!knowledgeUploadHeaderMatches(srcPath, ext)) return { error: 'The file contents do not match its extension' }; }
  catch { return { error: 'Could not validate the selected file' }; }
  return { ext, size, originalName };
}

function addPfmVersionFile(userId, versionId, srcPath) {
  const v = pfmOwnedVersion(userId, versionId);
  if (!v) return { ok: false, error: 'Version not found' };
  const check = pfmCheckUpload(srcPath);
  if (check.error) return { ok: false, error: check.error };
  const { ext, size, originalName } = check;

  const relPath = path.join('project_finance', String(v.item_id), String(v.id), `${Date.now()}-${crypto.randomInt(1e9)}.${ext}`);
  let absPath;
  try { absPath = pfmFileAbsPath(v.item_id, v.id, relPath); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  try { fs.mkdirSync(path.dirname(absPath), { recursive: true }); fs.copyFileSync(srcPath, absPath); }
  catch (err) { return { ok: false, error: 'Could not save the file: ' + String(err?.message || err) }; }
  try {
    const now = new Date().toISOString();
    const id = tx(() => {
      const sort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM pfm_version_files WHERE version_id = ?').get(v.id).n;
      const newId = Number(db.prepare(
        `INSERT INTO pfm_version_files(version_id, file_path, original_name, file_size, mime_type, sort_order, uploaded_by, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(v.id, relPath, originalName, size, KNOWLEDGE_DOC_TYPES[ext], sort, userId, now).lastInsertRowid);
      recordPfmHistory(userId, v.item_id, 'file', newId, 'File Added', '', `${v.version_label}: ${originalName}`, now);
      pfmTouchItem(userId, v.item_id, now);
      return newId;
    });
    return { ok: true, file: pfmFileToApi(db.prepare('SELECT * FROM pfm_version_files WHERE id = ?').get(id)) };
  } catch (err) {
    try { fs.rmSync(absPath, { force: true }); } catch {}
    return { ok: false, error: String(err?.message || err) };
  }
}
// Several files at once (the multi-select dialog). Each file succeeds or fails
// on its own; `results` says which, in the order given.
function addPfmVersionFiles(userId, versionId, srcPaths) {
  const v = pfmOwnedVersion(userId, versionId);
  if (!v) return { ok: false, error: 'Version not found', results: [] };
  const results = (Array.isArray(srcPaths) ? srcPaths : []).map(p => {
    const r = addPfmVersionFile(userId, v.id, p);
    return { name: path.basename(String(p || '')), ok: r.ok, error: r.error || '', fileId: r.file?.id ?? null };
  });
  return { ok: results.some(r => r.ok), results, item: getPfmItem(userId, v.item_id) };
}
function resolvePfmFile(userId, fileId) {
  const f = pfmOwnedFile(userId, fileId);
  if (!f) return { ok: false, error: 'File not found' };
  let absPath;
  try { absPath = pfmFileAbsPath(f.item_id, f.version_id, f.file_path); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  return { ok: true, absPath, originalName: f.original_name, exists: fs.existsSync(absPath) };
}
// The newest version's files of each owned item, then its stage files (the
// approvals and invoices), for the list's ZIP export. Unknown or other users'
// ids are skipped; a file missing from disk comes back with exists: false.
function listPfmLatestFiles(userId, itemIds) {
  const filesOf = db.prepare(
    'SELECT * FROM pfm_version_files WHERE version_id = ? AND deleted_at IS NULL ORDER BY sort_order, id'
  );
  const stageFilesOf = db.prepare('SELECT * FROM pfm_stage_files WHERE item_id = ? AND deleted_at IS NULL ORDER BY status_id, sort_order, id');
  const entry = (absOf, f) => {
    let absPath = null;
    try { absPath = absOf(f); } catch { /* invalid stored path: reported missing */ }
    return { absPath, originalName: f.original_name || path.basename(f.file_path), exists: !!absPath && fs.existsSync(absPath) };
  };
  return (Array.isArray(itemIds) ? itemIds : []).map(id => pfmOwnedItem(userId, Number(id))).filter(Boolean).map(r => {
    const v = pfmCurrentVersion(r.id);
    const files = [
      ...(v ? filesOf.all(v.id).map(f => entry(x => pfmFileAbsPath(r.id, v.id, x.file_path), f)) : []),
      ...stageFilesOf.all(r.id).map(f => entry(x => pfmStageFileAbsPath(r.id, x.status_id, x.file_path), f)),
    ];
    return { itemId: r.id, company: lkLabel(r.company_id), reference: r.reference, title: r.title, version: v?.label || '', files };
  });
}
function setPfmFileDeleted(userId, fileId, deleted) {
  const f = pfmOwnedFile(userId, fileId, { deleted: !deleted });
  if (!f) return { ok: false, error: 'File not found' };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, f.item_id, 'file', f.id, deleted ? 'File Removed' : 'File Restored', '',
      `${f.version_label}: ${f.original_name}`, now);
    db.prepare('UPDATE pfm_version_files SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, f.id);
    pfmTouchItem(userId, f.item_id, now);
  });
  return { ok: true, item: getPfmItem(userId, f.item_id) };
}
const removePfmFile = (userId, fileId) => setPfmFileDeleted(userId, fileId, true);
const restorePfmFile = (userId, fileId) => setPfmFileDeleted(userId, fileId, false);
function purgePfmFile(userId, fileId) {
  const f = pfmOwnedFile(userId, fileId, { deleted: true });
  if (!f) return { ok: false };
  db.prepare('DELETE FROM pfm_version_files WHERE id = ? AND deleted_at IS NOT NULL').run(f.id);
  try { fs.rmSync(pfmFileAbsPath(f.item_id, f.version_id, f.file_path), { force: true }); } catch {}
  return { ok: true };
}

// ── Stage files (migration 074) ──
// The approval, the UAT sign-off, the invoice… — files on a stage rather than
// on a version. Keyed by (item, status), not by the pfm_stages row, since an
// empty stage row is removed. Bytes live at
// <userData>/project_finance/{itemId}/stages/{statusId}/{stamp}-{rand}.{ext};
// the same checks, soft remove and purge as version files.
function pfmStageDir(itemId, statusId) {
  return path.join(pfmItemDir(itemId), 'stages', String(statusId));
}
function pfmStageFileAbsPath(itemId, statusId, relPath) {
  const abs = resolveStoredPath(relPath);
  resolveInside(pfmStageDir(itemId, statusId), abs);
  return abs;
}
function pfmStageFileToApi(f) {
  return {
    id: f.id, status: lkCode(f.status_id), path: f.file_path, originalName: f.original_name || '',
    size: f.file_size || 0, mimeType: f.mime_type || '', sortOrder: f.sort_order, uploadedAt: f.uploaded_at,
    exists: (() => { try { return fs.existsSync(resolveStoredPath(f.file_path)); } catch { return false; } })(),
  };
}
function pfmOwnedStageFile(userId, fileId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT f.* FROM pfm_stage_files f JOIN pfm_items i ON i.id = f.item_id
      WHERE f.id = ? AND i.user_id = ? AND i.deleted_at IS NULL AND f.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(fileId), userId) || null;
}
function addPfmStageFile(userId, item, statusId, srcPath) {
  const check = pfmCheckUpload(srcPath);
  if (check.error) return { ok: false, error: check.error };
  const { ext, size, originalName } = check;
  const relPath = path.join('project_finance', String(item.id), 'stages', String(statusId), `${Date.now()}-${crypto.randomInt(1e9)}.${ext}`);
  let absPath;
  try { absPath = pfmStageFileAbsPath(item.id, statusId, relPath); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  try { fs.mkdirSync(path.dirname(absPath), { recursive: true }); fs.copyFileSync(srcPath, absPath); }
  catch (err) { return { ok: false, error: 'Could not save the file: ' + String(err?.message || err) }; }
  try {
    const now = new Date().toISOString();
    const id = tx(() => {
      const sort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM pfm_stage_files WHERE item_id = ? AND status_id = ?').get(item.id, statusId).n;
      const newId = Number(db.prepare(
        `INSERT INTO pfm_stage_files(item_id, status_id, file_path, original_name, file_size, mime_type, sort_order, uploaded_by, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(item.id, statusId, relPath, originalName, size, KNOWLEDGE_DOC_TYPES[ext], sort, userId, now).lastInsertRowid);
      recordPfmHistory(userId, item.id, 'file', newId, 'File Added', '', `${lkLabel(statusId)}: ${originalName}`, now);
      pfmTouchItem(userId, item.id, now);
      return newId;
    });
    return { ok: true, fileId: id };
  } catch (err) {
    try { fs.rmSync(absPath, { force: true }); } catch {}
    return { ok: false, error: String(err?.message || err) };
  }
}
// Several files onto one stage; each succeeds or fails on its own.
function addPfmStageFiles(userId, itemId, statusCode, srcPaths) {
  const item = pfmOwnedItem(userId, itemId);
  if (!item) return { ok: false, error: 'Offer or CR not found', results: [] };
  const statusId = pfmStatusId(statusCode, { activeOnly: false });
  if (statusId == null) return { ok: false, error: 'Unknown status', results: [] };
  const results = (Array.isArray(srcPaths) ? srcPaths : []).map(p => {
    const r = addPfmStageFile(userId, item, statusId, p);
    return { name: path.basename(String(p || '')), ok: r.ok, error: r.error || '', fileId: r.fileId ?? null };
  });
  return { ok: results.some(r => r.ok), results, item: getPfmItem(userId, item.id) };
}
function resolvePfmStageFile(userId, fileId) {
  const f = pfmOwnedStageFile(userId, fileId);
  if (!f) return { ok: false, error: 'File not found' };
  let absPath;
  try { absPath = pfmStageFileAbsPath(f.item_id, f.status_id, f.file_path); }
  catch { return { ok: false, error: 'Stored file path is invalid' }; }
  return { ok: true, absPath, originalName: f.original_name, exists: fs.existsSync(absPath) };
}
function setPfmStageFileDeleted(userId, fileId, deleted) {
  const f = pfmOwnedStageFile(userId, fileId, { deleted: !deleted });
  if (!f) return { ok: false, error: 'File not found' };
  const now = new Date().toISOString();
  tx(() => {
    recordPfmHistory(userId, f.item_id, 'file', f.id, deleted ? 'File Removed' : 'File Restored', '',
      `${lkLabel(f.status_id)}: ${f.original_name}`, now);
    db.prepare('UPDATE pfm_stage_files SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, f.id);
    pfmTouchItem(userId, f.item_id, now);
  });
  return { ok: true, item: getPfmItem(userId, f.item_id) };
}
const removePfmStageFile = (userId, fileId) => setPfmStageFileDeleted(userId, fileId, true);
const restorePfmStageFile = (userId, fileId) => setPfmStageFileDeleted(userId, fileId, false);
function purgePfmStageFile(userId, fileId) {
  const f = pfmOwnedStageFile(userId, fileId, { deleted: true });
  if (!f) return { ok: false };
  db.prepare('DELETE FROM pfm_stage_files WHERE id = ? AND deleted_at IS NOT NULL').run(f.id);
  try { fs.rmSync(pfmStageFileAbsPath(f.item_id, f.status_id, f.file_path), { force: true }); } catch {}
  return { ok: true };
}

// Newest first, with the acting account's username. Readable while the item
// exists for this login (archived included); the rows themselves outlive it.
function getPfmHistory(userId, itemId) {
  if (!pfmOwnedItem(userId, itemId)) return [];
  return db.prepare(
    `SELECT h.id, h.record_type AS recordType, h.record_id AS recordId, h.field,
            h.old_value AS oldValue, h.new_value AS newValue, h.changed_at AS changedAt,
            u.username AS changedBy
       FROM pfm_history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.item_id = ? ORDER BY h.changed_at DESC, h.id DESC`
  ).all(Number(itemId));
}

// Names already typed on this login's stages — the <datalist> behind the
// free-text person field (D2). Folded like lookupLabelKey, most recent spelling wins.
function listPfmMemberNames(userId) {
  const seen = new Map();
  db.prepare(
    `SELECT s.member_name FROM pfm_stages s JOIN pfm_items i ON i.id = s.item_id
      WHERE i.user_id = ? AND s.member_name <> '' ORDER BY s.updated_at DESC`
  ).all(userId).forEach(({ member_name: name }) => {
    const key = lookupLabelKey(name);
    if (!seen.has(key)) seen.set(key, name);
  });
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// Boot-time safety net: anything still stamped deleted_at was deleted in a
// session that ended inside its undo window, so the purge never ran. Returns
// how many rows of each kind were removed.
function purgeDeletedPfmRecords() {
  return tx(() => ({
    items: db.prepare('DELETE FROM pfm_items WHERE deleted_at IS NOT NULL').run().changes,
    versions: db.prepare('DELETE FROM pfm_versions WHERE deleted_at IS NOT NULL').run().changes,
    files: db.prepare('DELETE FROM pfm_version_files WHERE deleted_at IS NOT NULL').run().changes,
    stageFiles: db.prepare('DELETE FROM pfm_stage_files WHERE deleted_at IS NOT NULL').run().changes,
  }));
}

// ── Outsource (external resources: hours & fees) ──
// A standalone module (docs/OUTSOURCE_PLAN.md, migration 066): it links to no
// other module, and its only shared vocabulary is CURRENCY. Everything is
// private per login. Money is integer minor units per hour; an entry's fee is
// never stored, it is derived from the rate in force on its date.
//
// An entry is locked once statement_id is set — that happens only when a
// statement is ISSUED (Phase 4), and cancelling one clears it again.
const OUTS_MAX_TEXT = 200;
const OUTS_MAX_LONG_TEXT = 5000;
const OUTS_MAX_MINUTES = 24 * 60;
const outsText = v => String(v ?? '').trim();
// Free-text project: trimmed, inner runs of spaces collapsed. Grouping folds
// capitals too (outsProjectKey), so "Alpha" and "alpha " land on one line.
const outsProject = v => outsText(v).replace(/\s+/g, ' ');
const outsProjectKey = v => lookupLabelKey(outsProject(v));

// D7: '90' / '90m' (minutes — a bare number means minutes, as in the old
// sheet), '1:30' (h:mm), '1.5h' / '1,5h' (hours), '1h30' / '1h 30m'. Arabic-
// Indic digits and the Arabic decimal separator are accepted. A number is taken
// as minutes. Returns { value } (whole minutes, 1..1440) or { error }.
function parseOutsMinutes(input) {
  let minutes;
  if (typeof input === 'number') {
    minutes = input;
  } else {
    const s = String(input ?? '').trim().toLowerCase()
      .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
      .replace(/[٫,]/g, '.');
    let m;
    if ((m = /^(\d+)\s*(?:m|min|mins|minutes?)?$/.exec(s))) {
      minutes = Number(m[1]);
    } else if ((m = /^(\d+):([0-5]\d)$/.exec(s))) {
      minutes = Number(m[1]) * 60 + Number(m[2]);
    } else if ((m = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:h|hr|hrs|hours?)$/.exec(s))) {
      minutes = Math.round(Number(m[1]) * 60);
    } else if ((m = /^(\d+)\s*h\s*([0-5]?\d)\s*(?:m|min|mins)?$/.exec(s))) {
      minutes = Number(m[1]) * 60 + Number(m[2]);
    } else {
      return { error: 'Enter the time as minutes (90), h:mm (1:30) or hours (1.5h)' };
    }
  }
  if (!Number.isInteger(minutes) || minutes <= 0) return { error: 'The time must be more than zero' };
  if (minutes > OUTS_MAX_MINUTES) return { error: 'One entry can be at most 24 hours' };
  return { value: minutes };
}

// Fee for `minutes` at `rateMinor` per hour, rounded half-up to the minor unit.
// Integer arithmetic only: floor((m × r + 30) / 60) is round(m × r / 60).
const outsAmountMinor = (minutes, rateMinor) => Math.floor((minutes * rateMinor + 30) / 60);

function outsDate(value, label) {
  const s = outsText(value);
  if (!s) return { error: `${label} is required` };
  return isValidDateStr(s) ? { value: s } : { error: `${label} must be a valid date` };
}
function outsRateMinor(value) {
  if (value == null || value === '') return { error: 'A rate is required' };
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? { value: n } : { error: 'The rate must be zero or more' };
}
const outsMoneyText = minor => (minor == null ? '' : (minor / 100).toFixed(2));

function outsOwnedResource(userId, id, { deleted = false } = {}) {
  return db.prepare(
    `SELECT * FROM outs_resources WHERE id = ? AND user_id = ? AND deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(id), userId) || null;
}
function outsOwnedRate(userId, rateId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT t.* FROM outs_rates t JOIN outs_resources r ON r.id = t.resource_id
      WHERE t.id = ? AND r.user_id = ? AND r.deleted_at IS NULL
        AND t.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(rateId), userId) || null;
}
// An entry is reachable only while its resource and its project are live.
function outsOwnedEntry(userId, entryId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT e.*, p.name AS project_name FROM outs_entries e
       JOIN outs_resources r ON r.id = e.resource_id
       JOIN outs_projects p ON p.id = e.project_id
      WHERE e.id = ? AND e.user_id = ? AND r.user_id = ? AND r.deleted_at IS NULL AND p.deleted_at IS NULL
        AND e.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(entryId), userId, userId) || null;
}
function outsOwnedProject(userId, projectId, { deleted = false } = {}) {
  return db.prepare(
    `SELECT p.* FROM outs_projects p JOIN outs_resources r ON r.id = p.resource_id
      WHERE p.id = ? AND r.user_id = ? AND r.deleted_at IS NULL
        AND p.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(projectId), userId) || null;
}
// Live entries of live projects, each row carrying project_name. `where` is
// ANDed on (use the e. alias); oldest first, the sheet's order.
function outsLiveEntries(where, params) {
  return db.prepare(
    `SELECT e.*, p.name AS project_name FROM outs_entries e
       JOIN outs_projects p ON p.id = e.project_id AND p.deleted_at IS NULL
      WHERE e.deleted_at IS NULL AND ${where} ORDER BY e.work_date, e.id`
  ).all(...params);
}

// Append-only audit row, only when the value actually changed. Values are the
// human-facing form. Call inside the same tx() as the write it describes.
// Entries record edits, deletes and restores — not every new row, which would
// turn the trail into a second copy of the timesheet.
function recordOutsHistory(userId, resourceId, recordType, recordId, field, oldValue, newValue, now) {
  const oldStr = String(oldValue ?? '');
  const newStr = String(newValue ?? '');
  if (oldStr === newStr) return;
  db.prepare(
    `INSERT INTO outs_history(resource_id, record_type, record_id, field, old_value, new_value, user_id, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(resourceId, recordType, recordId, field, oldStr, newStr, userId, now);
}
function outsTouchResource(resourceId, now) {
  db.prepare('UPDATE outs_resources SET updated_at = ? WHERE id = ?').run(now, resourceId);
}

// Live rates of one resource, oldest first — the order outsRateAt walks.
function outsRates(resourceId) {
  return db.prepare(
    'SELECT * FROM outs_rates WHERE resource_id = ? AND deleted_at IS NULL ORDER BY effective_from, id'
  ).all(resourceId);
}
// The rate in force on `date`: the latest effective_from on or before it, or
// null when the date is before the first rate (D5 — flagged "no rate").
function outsRateAt(rates, date) {
  let found = null;
  for (const r of rates) {
    if (r.effective_from <= date) found = r;
    else break;
  }
  return found;
}
const outsRateToApi = t => ({
  id: t.id, resourceId: t.resource_id, rateMinor: t.rate_minor, effectiveFrom: t.effective_from,
  createdAt: t.created_at, updatedAt: t.updated_at,
});
function outsEntryToApi(e, rates) {
  const rate = outsRateAt(rates, e.work_date);
  return {
    id: e.id, resourceId: e.resource_id, projectId: e.project_id ?? null, date: e.work_date, minutes: e.minutes,
    description: e.description, project: e.project_name ?? e.project, statementId: e.statement_id ?? null,
    locked: e.statement_id != null, rateMinor: rate ? rate.rate_minor : null,
    createdAt: e.created_at, updatedAt: e.updated_at,
  };
}

// Groups API entries into statement lines — one per project × rate — exactly
// as a statement will snapshot them. Minutes are summed exactly and
// money is rounded once per line. Entries with no rate get a line with a null
// rate and amount, and are counted in `missingRate` (they block issuing).
function outsSummarize(entries) {
  const lines = new Map();
  let totalMinutes = 0;
  let missingRate = 0;
  for (const e of entries) {
    totalMinutes += e.minutes;
    if (e.rateMinor == null) missingRate++;
    const key = (e.projectId ?? outsProjectKey(e.project)) + '\u0000' + (e.rateMinor ?? '');
    let line = lines.get(key);
    if (!line) {
      line = { projectId: e.projectId ?? null, project: e.project, rateMinor: e.rateMinor, minutes: 0, entries: 0, firstDate: e.date };
      lines.set(key, line);
    }
    line.minutes += e.minutes;
    line.entries++;
    if (e.date < line.firstDate) line.firstDate = e.date;
  }
  const out = [...lines.values()]
    .map(l => ({ ...l, amountMinor: l.rateMinor == null ? null : outsAmountMinor(l.minutes, l.rateMinor) }))
    .sort((a, b) => outsProjectKey(a.project).localeCompare(outsProjectKey(b.project))
      || a.firstDate.localeCompare(b.firstDate));
  const totalMinor = out.reduce((sum, l) => sum + (l.amountMinor ?? 0), 0);
  return { totalMinutes, totalMinor, missingRate, lines: out };
}

function outsResourceToApi(r, extra = {}) {
  return {
    id: r.id, name: r.name, email: r.email, phone: r.phone, notes: r.notes,
    currency: lkCode(r.currency_id), isActive: !!r.is_active,
    createdAt: r.created_at, updatedAt: r.updated_at, ...extra,
  };
}
const OUTS_RESOURCE_HISTORY_FIELDS = [
  ['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['notes', 'Notes'],
  ['currency_id', 'Currency', id => lkCode(id)],
];

// Merges `data` over `before` (raw row, or null on create). Partial: only keys
// present in `data` change. Returns { fields } or { error }.
function outsResourceWriteFields(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const pick = (key, column) => (has(key) ? outsText(data[key]) : (before ? before[column] : ''));
  const name = pick('name', 'name');
  if (!name) return { error: 'A name is required' };
  if (name.length > OUTS_MAX_TEXT) return { error: 'The name is too long' };
  const email = pick('email', 'email');
  if (email && (email.length > OUTS_MAX_TEXT || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return { error: 'The email address is not valid' };
  }
  const phone = pick('phone', 'phone');
  if (phone.length > OUTS_MAX_TEXT) return { error: 'The phone number is too long' };
  const notes = pick('notes', 'notes');
  if (notes.length > OUTS_MAX_LONG_TEXT) return { error: 'The notes are too long' };
  let currencyId = before?.currency_id ?? null;
  if (has('currency')) {
    currencyId = lkId('CURRENCY', outsText(data.currency));
    if (currencyId == null || !isLookupId('CURRENCY', currencyId)) return { error: 'Choose a currency' };
  }
  if (currencyId == null) return { error: 'Choose a currency' };
  return { fields: { name, email, phone, notes, currency_id: currencyId } };
}
// Two live resources on one login may not share a name (capitals/spaces
// ignored) — the list would be ambiguous. A resource in its undo window does
// not hold its name; restoring it re-checks.
function outsNameConflict(userId, name, exceptId = null) {
  const key = lookupLabelKey(name);
  const clash = db.prepare(
    'SELECT name FROM outs_resources WHERE user_id = ? AND deleted_at IS NULL AND id IS NOT ?'
  ).all(userId, exceptId).some(r => lookupLabelKey(r.name) === key);
  return clash ? 'Another resource already has this name' : null;
}

// Unbilled = live entries not on an issued statement. Unpaid = unbilled fees
// plus ISSUED (not yet PAID) statements.
function outsResourceTotals(resourceId, rates, today) {
  const month = today.slice(0, 7);
  const unbilled = outsSummarize(outsLiveEntries('e.resource_id = ? AND e.statement_id IS NULL', [resourceId])
    .map(e => outsEntryToApi(e, rates)));
  const agg = db.prepare(
    `SELECT MAX(e.work_date) AS lastDate,
            COALESCE(SUM(CASE WHEN substr(e.work_date, 1, 7) = ? THEN e.minutes END), 0) AS monthMinutes
       FROM outs_entries e JOIN outs_projects p ON p.id = e.project_id AND p.deleted_at IS NULL
      WHERE e.resource_id = ? AND e.deleted_at IS NULL`
  ).get(month, resourceId);
  const statements = db.prepare(
    `SELECT COALESCE(SUM(status = '${OUTS_ST.initial}'), 0) AS drafts, COALESCE(SUM(status IN ${WORKFLOWS.sqlList(OUTS_ST, 'unpaid')}), 0) AS issued
       FROM outs_statements WHERE resource_id = ? AND deleted_at IS NULL`
  ).get(resourceId);
  const projects = db.prepare(
    'SELECT COUNT(*) AS n FROM outs_projects WHERE resource_id = ? AND deleted_at IS NULL AND is_active = 1'
  ).get(resourceId).n;
  const issuedMinor = db.prepare(
    `SELECT COALESCE(SUM(total_minor), 0) AS n FROM outs_statements WHERE resource_id = ? AND status IN ${WORKFLOWS.sqlList(OUTS_ST, 'unpaid')} AND deleted_at IS NULL`
  ).get(resourceId).n;
  const current = outsRateAt(rates, today);
  return {
    currentRateMinor: current ? current.rate_minor : null,
    lastEntryDate: agg.lastDate || '',
    monthMinutes: agg.monthMinutes,
    unbilledMinutes: unbilled.totalMinutes,
    unbilledMinor: unbilled.totalMinor,
    unbilledMissingRate: unbilled.missingRate,
    issuedMinor,
    unpaidMinor: unbilled.totalMinor + issuedMinor,
    draftStatements: statements.drafts,
    issuedStatements: statements.issued,
    activeProjects: projects,
  };
}

// filters: { includeInactive }. Name order, folded like lookupLabelKey.
function listOutsResources(userId, filters = {}) {
  const today = pfmLocalToday();
  return db.prepare(
    `SELECT * FROM outs_resources WHERE user_id = ? AND deleted_at IS NULL
        ${filters.includeInactive ? '' : 'AND is_active = 1'}`
  ).all(userId)
    .sort((a, b) => lookupLabelKey(a.name).localeCompare(lookupLabelKey(b.name)) || a.id - b.id)
    .map(r => outsResourceToApi(r, outsResourceTotals(r.id, outsRates(r.id), today)));
}

// Full detail: the resource, its totals and its rate history (newest first).
function getOutsResource(userId, id) {
  const r = outsOwnedResource(userId, id);
  if (!r) return null;
  const rates = outsRates(r.id);
  return outsResourceToApi(r, {
    ...outsResourceTotals(r.id, rates, pfmLocalToday()),
    rates: rates.map(outsRateToApi).reverse(),
  });
}

// data: { name, email, phone, notes, currency (CURRENCY code) }.
function createOutsResource(userId, data) {
  const w = outsResourceWriteFields(data, null);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  const id = tx(() => {
    error = outsNameConflict(userId, f.name);
    if (error) return null;
    const newId = Number(db.prepare(
      `INSERT INTO outs_resources(user_id, name, email, phone, notes, currency_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, f.name, f.email, f.phone, f.notes, f.currency_id, now, now).lastInsertRowid);
    recordOutsHistory(userId, newId, 'resource', newId, 'Created', '', f.name, now);
    return newId;
  });
  if (error) return { ok: false, error };
  return { ok: true, resource: getOutsResource(userId, id) };
}

function updateOutsResource(userId, id, data) {
  const before = outsOwnedResource(userId, id);
  if (!before) return { ok: false, error: 'Resource not found' };
  const w = outsResourceWriteFields(data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = outsNameConflict(userId, f.name, before.id);
    if (error) return;
    OUTS_RESOURCE_HISTORY_FIELDS.forEach(([column, label, fmt]) => {
      const show = v => (fmt ? fmt(v) : (v ?? ''));
      recordOutsHistory(userId, before.id, 'resource', before.id, label, show(before[column]), show(f[column]), now);
    });
    db.prepare(
      `UPDATE outs_resources SET name = ?, email = ?, phone = ?, notes = ?, currency_id = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`
    ).run(f.name, f.email, f.phone, f.notes, f.currency_id, now, before.id, userId);
  });
  if (error) return { ok: false, error };
  return { ok: true, resource: getOutsResource(userId, before.id) };
}

function setOutsResourceActive(userId, id, active) {
  const before = outsOwnedResource(userId, id);
  if (!before) return { ok: false, error: 'Resource not found' };
  if (!!before.is_active === !!active) return { ok: true, resource: getOutsResource(userId, before.id) };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.id, 'resource', before.id, 'Active', before.is_active ? 'Yes' : 'No', active ? 'Yes' : 'No', now);
    db.prepare('UPDATE outs_resources SET is_active = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(active ? 1 : 0, now, before.id, userId);
  });
  return { ok: true, resource: getOutsResource(userId, before.id) };
}

// A resource with an issued or paid statement is a payment record: it can be
// deactivated, never deleted. Otherwise delete = stamp deleted_at (the 5 s
// undo window); restore clears it; purge removes it, with its rates, entries
// and draft/cancelled statements (ON DELETE CASCADE).
function deleteOutsResource(userId, id) {
  const before = outsOwnedResource(userId, id);
  if (!before) return { ok: false, error: 'Resource not found' };
  const billed = db.prepare(
    `SELECT 1 FROM outs_statements WHERE resource_id = ? AND status IN ${WORKFLOWS.sqlList(OUTS_ST, 'billed')} AND deleted_at IS NULL LIMIT 1`
  ).get(before.id);
  if (billed) return { ok: false, error: 'This resource has issued statements — deactivate it instead' };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.id, 'resource', before.id, 'Deleted', '', before.name, now);
    db.prepare('UPDATE outs_resources SET deleted_at = ? WHERE id = ? AND user_id = ?').run(now, before.id, userId);
  });
  return { ok: true };
}
function restoreOutsResource(userId, id) {
  const before = outsOwnedResource(userId, id, { deleted: true });
  if (!before) return { ok: false, error: 'Resource not found' };
  const error = outsNameConflict(userId, before.name, before.id);
  if (error) return { ok: false, error };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.id, 'resource', before.id, 'Restored', '', before.name, now);
    db.prepare('UPDATE outs_resources SET deleted_at = NULL WHERE id = ? AND user_id = ?').run(before.id, userId);
  });
  return { ok: true, resource: getOutsResource(userId, before.id) };
}
function purgeOutsResource(userId, id) {
  const changes = db.prepare('DELETE FROM outs_resources WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL')
    .run(Number(id), userId).changes;
  return { ok: changes > 0 };
}

// ── Outsource rates ──
// data: { rateMinor (integer minor units per hour), effectiveFrom (YYYY-MM-DD) }.
function outsRateWriteFields(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  let rateMinor = before?.rate_minor;
  if (has('rateMinor') || !before) {
    const r = outsRateMinor(data?.rateMinor);
    if (r.error) return { error: r.error };
    rateMinor = r.value;
  }
  let effectiveFrom = before?.effective_from;
  if (has('effectiveFrom') || !before) {
    const d = outsDate(data?.effectiveFrom, 'Effective from');
    if (d.error) return { error: d.error };
    effectiveFrom = d.value;
  }
  return { fields: { rate_minor: rateMinor, effective_from: effectiveFrom } };
}
function outsRateConflict(resourceId, effectiveFrom, exceptId = null) {
  return db.prepare(
    'SELECT 1 FROM outs_rates WHERE resource_id = ? AND effective_from = ? AND deleted_at IS NULL AND id IS NOT ?'
  ).get(resourceId, effectiveFrom, exceptId) ? 'A rate already starts on this date' : null;
}
const outsRateLabel = (t, currency) => `${outsMoneyText(t.rate_minor)} ${currency}/h from ${t.effective_from}`;

function addOutsRate(userId, resourceId, data) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return { ok: false, error: 'Resource not found' };
  const w = outsRateWriteFields(data, null);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = outsRateConflict(r.id, f.effective_from);
    if (error) return;
    const newId = Number(db.prepare(
      'INSERT INTO outs_rates(resource_id, rate_minor, effective_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(r.id, f.rate_minor, f.effective_from, now, now).lastInsertRowid);
    recordOutsHistory(userId, r.id, 'rate', newId, 'Rate Added', '', outsRateLabel(f, lkCode(r.currency_id)), now);
    outsTouchResource(r.id, now);
  });
  if (error) return { ok: false, error };
  return { ok: true, resource: getOutsResource(userId, r.id), draftsAffected: outsDraftsReaching(r.id, f.effective_from) };
}
function updateOutsRate(userId, rateId, data) {
  const before = outsOwnedRate(userId, rateId);
  if (!before) return { ok: false, error: 'Rate not found' };
  const w = outsRateWriteFields(data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const currency = lkCode(outsOwnedResource(userId, before.resource_id).currency_id);
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = outsRateConflict(before.resource_id, f.effective_from, before.id);
    if (error) return;
    recordOutsHistory(userId, before.resource_id, 'rate', before.id, 'Rate',
      outsRateLabel(before, currency), outsRateLabel(f, currency), now);
    db.prepare('UPDATE outs_rates SET rate_minor = ?, effective_from = ?, updated_at = ? WHERE id = ?')
      .run(f.rate_minor, f.effective_from, now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  if (error) return { ok: false, error };
  return { ok: true, resource: getOutsResource(userId, before.resource_id),
    draftsAffected: outsDraftsReaching(before.resource_id, [before.effective_from, f.effective_from].sort()[0]) };
}
function setOutsRateDeleted(userId, rateId, deleted) {
  const before = outsOwnedRate(userId, rateId, { deleted: !deleted });
  if (!before) return { ok: false, error: 'Rate not found' };
  // Restoring into a date someone re-used during the undo window would break
  // the one-rate-per-date rule.
  if (!deleted) {
    const error = outsRateConflict(before.resource_id, before.effective_from, before.id);
    if (error) return { ok: false, error };
  }
  const currency = lkCode(outsOwnedResource(userId, before.resource_id).currency_id);
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'rate', before.id, deleted ? 'Rate Deleted' : 'Rate Restored',
      '', outsRateLabel(before, currency), now);
    db.prepare('UPDATE outs_rates SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, resource: getOutsResource(userId, before.resource_id), draftsAffected: outsDraftsReaching(before.resource_id, before.effective_from) };
}
const deleteOutsRate = (userId, rateId) => setOutsRateDeleted(userId, rateId, true);
const restoreOutsRate = (userId, rateId) => setOutsRateDeleted(userId, rateId, false);
function purgeOutsRate(userId, rateId) {
  const t = outsOwnedRate(userId, rateId, { deleted: true });
  if (!t) return { ok: false };
  db.prepare('DELETE FROM outs_rates WHERE id = ? AND deleted_at IS NOT NULL').run(t.id);
  return { ok: true };
}

// ── Outsource projects (migration 067) ──
// Person → Projects → Entries: a project is added inside a resource, and its
// entries are written inside the project. Names are unique per resource among
// live projects (capitals/spaces ignored). A project with an entry on an
// issued statement is a payment record: it can be deactivated, not deleted.
function outsProjectConflict(resourceId, name, exceptId = null) {
  const key = outsProjectKey(name);
  const clash = db.prepare(
    'SELECT name FROM outs_projects WHERE resource_id = ? AND deleted_at IS NULL AND id IS NOT ?'
  ).all(resourceId, exceptId).some(p => outsProjectKey(p.name) === key);
  return clash ? 'This person already has a project with this name' : null;
}
function outsProjectWriteFields(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const name = has('name') ? outsProject(data.name) : before?.name;
  if (!name) return { error: 'A project name is required' };
  if (name.length > OUTS_MAX_TEXT) return { error: 'The project name is too long' };
  const notes = has('notes') ? outsText(data.notes) : (before?.notes || '');
  if (notes.length > OUTS_MAX_LONG_TEXT) return { error: 'The notes are too long' };
  return { fields: { name, notes } };
}
function outsProjectToApi(p, extra = {}) {
  return {
    id: p.id, resourceId: p.resource_id, name: p.name, notes: p.notes, isActive: !!p.is_active,
    createdAt: p.created_at, updatedAt: p.updated_at, ...extra,
  };
}
function outsProjectTotals(projectId, rates, today) {
  const entries = outsLiveEntries('e.project_id = ?', [projectId]).map(e => outsEntryToApi(e, rates));
  const unbilled = outsSummarize(entries.filter(e => !e.locked));
  const month = today.slice(0, 7);
  return {
    entryCount: entries.length,
    totalMinutes: entries.reduce((n, e) => n + e.minutes, 0),
    monthMinutes: entries.filter(e => e.date.slice(0, 7) === month).reduce((n, e) => n + e.minutes, 0),
    unbilledMinutes: unbilled.totalMinutes,
    unbilledMinor: unbilled.totalMinor,
    unbilledMissingRate: unbilled.missingRate,
    lastEntryDate: entries.length ? entries.map(e => e.date).sort().pop() : '',
    billed: entries.some(e => e.locked),
  };
}
// filters: { includeInactive }. Name order.
function listOutsProjects(userId, resourceId, filters = {}) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return [];
  const rates = outsRates(r.id);
  const today = pfmLocalToday();
  return db.prepare(
    `SELECT * FROM outs_projects WHERE resource_id = ? AND deleted_at IS NULL ${filters.includeInactive ? '' : 'AND is_active = 1'}`
  ).all(r.id)
    .sort((a, b) => outsProjectKey(a.name).localeCompare(outsProjectKey(b.name)) || a.id - b.id)
    .map(p => outsProjectToApi(p, outsProjectTotals(p.id, rates, today)));
}
function getOutsProject(userId, projectId) {
  const p = outsOwnedProject(userId, projectId);
  if (!p) return null;
  return outsProjectToApi(p, outsProjectTotals(p.id, outsRates(p.resource_id), pfmLocalToday()));
}
// data: { name, notes }.
function createOutsProject(userId, resourceId, data) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return { ok: false, error: 'Resource not found' };
  const w = outsProjectWriteFields(data, null);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  const id = tx(() => {
    error = outsProjectConflict(r.id, f.name);
    if (error) return null;
    const newId = Number(db.prepare(
      'INSERT INTO outs_projects(resource_id, name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(r.id, f.name, f.notes, now, now).lastInsertRowid);
    recordOutsHistory(userId, r.id, 'project', newId, 'Project Added', '', f.name, now);
    outsTouchResource(r.id, now);
    return newId;
  });
  if (error) return { ok: false, error };
  return { ok: true, project: getOutsProject(userId, id) };
}
function updateOutsProject(userId, projectId, data) {
  const before = outsOwnedProject(userId, projectId);
  if (!before) return { ok: false, error: 'Project not found' };
  const w = outsProjectWriteFields(data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = outsProjectConflict(before.resource_id, f.name, before.id);
    if (error) return;
    recordOutsHistory(userId, before.resource_id, 'project', before.id, 'Project Name', before.name, f.name, now);
    recordOutsHistory(userId, before.resource_id, 'project', before.id, `${f.name}: Notes`, before.notes, f.notes, now);
    db.prepare('UPDATE outs_projects SET name = ?, notes = ?, updated_at = ? WHERE id = ?').run(f.name, f.notes, now, before.id);
    // Keep 066's text column equal to the name, for anything still reading it.
    if (f.name !== before.name) db.prepare('UPDATE outs_entries SET project = ? WHERE project_id = ?').run(f.name, before.id);
    outsTouchResource(before.resource_id, now);
  });
  if (error) return { ok: false, error };
  return { ok: true, project: getOutsProject(userId, before.id) };
}
function setOutsProjectActive(userId, projectId, active) {
  const before = outsOwnedProject(userId, projectId);
  if (!before) return { ok: false, error: 'Project not found' };
  if (!!before.is_active !== !!active) {
    const now = new Date().toISOString();
    tx(() => {
      recordOutsHistory(userId, before.resource_id, 'project', before.id, `${before.name}: Active`,
        before.is_active ? 'Yes' : 'No', active ? 'Yes' : 'No', now);
      db.prepare('UPDATE outs_projects SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, now, before.id);
    });
  }
  return { ok: true, project: getOutsProject(userId, before.id) };
}
function deleteOutsProject(userId, projectId) {
  const before = outsOwnedProject(userId, projectId);
  if (!before) return { ok: false, error: 'Project not found' };
  const billed = db.prepare(
    'SELECT 1 FROM outs_entries WHERE project_id = ? AND deleted_at IS NULL AND statement_id IS NOT NULL LIMIT 1'
  ).get(before.id);
  if (billed) return { ok: false, error: 'This project has entries on an issued statement — deactivate it instead' };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'project', before.id, 'Project Deleted', '', before.name, now);
    db.prepare('UPDATE outs_projects SET deleted_at = ? WHERE id = ?').run(now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true };
}
function restoreOutsProject(userId, projectId) {
  const before = outsOwnedProject(userId, projectId, { deleted: true });
  if (!before) return { ok: false, error: 'Project not found' };
  const error = outsProjectConflict(before.resource_id, before.name, before.id);
  if (error) return { ok: false, error };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'project', before.id, 'Project Restored', '', before.name, now);
    db.prepare('UPDATE outs_projects SET deleted_at = NULL WHERE id = ?').run(before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, project: getOutsProject(userId, before.id) };
}
function purgeOutsProject(userId, projectId) {
  const p = outsOwnedProject(userId, projectId, { deleted: true });
  if (!p) return { ok: false };
  db.prepare('DELETE FROM outs_projects WHERE id = ? AND deleted_at IS NOT NULL').run(p.id);
  return { ok: true };
}

// ── Outsource entries ──
// data: { date, minutes (number, or text per parseOutsMinutes), description,
// projectId (update only: move to another project of the same resource) }.
function outsEntryWriteFields(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  let workDate = before?.work_date;
  if (has('date') || !before) {
    const d = outsDate(data?.date, 'Date');
    if (d.error) return { error: d.error };
    workDate = d.value;
  }
  let minutes = before?.minutes;
  if (has('minutes') || !before) {
    const m = parseOutsMinutes(data?.minutes);
    if (m.error) return { error: m.error };
    minutes = m.value;
  }
  const description = has('description') ? outsText(data.description) : (before?.description || '');
  if (description.length > OUTS_MAX_LONG_TEXT) return { error: 'The description is too long' };
  return { fields: { work_date: workDate, minutes, description } };
}
const OUTS_ENTRY_HISTORY_FIELDS = [
  ['work_date', 'Date'], ['minutes', 'Minutes'], ['description', 'Description'], ['project_name', 'Project'],
];
const OUTS_LOCKED_ERROR = 'This entry is on an issued statement and can no longer be changed';
const outsEntryLabel = e => `${e.work_date} · ${e.minutes} min · ${e.project_name ?? e.project}`;
function outsEntryById(id) {
  const e = db.prepare(
    'SELECT e.*, p.name AS project_name FROM outs_entries e JOIN outs_projects p ON p.id = e.project_id WHERE e.id = ?'
  ).get(id);
  return outsEntryToApi(e, outsRates(e.resource_id));
}

// Entries are written inside a project (067); the resource is the project's.
function createOutsEntry(userId, projectId, data) {
  const p = outsOwnedProject(userId, projectId);
  if (!p) return { ok: false, error: 'Project not found' };
  const w = outsEntryWriteFields(data, null);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  const now = new Date().toISOString();
  const id = tx(() => {
    const newId = Number(db.prepare(
      `INSERT INTO outs_entries(user_id, resource_id, project_id, work_date, minutes, description, project, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, p.resource_id, p.id, f.work_date, f.minutes, f.description, p.name, now, now).lastInsertRowid);
    db.prepare('UPDATE outs_projects SET updated_at = ? WHERE id = ?').run(now, p.id);
    outsTouchResource(p.resource_id, now);
    return newId;
  });
  return { ok: true, entry: outsEntryById(id) };
}
function updateOutsEntry(userId, id, data) {
  const before = outsOwnedEntry(userId, id);
  if (!before) return { ok: false, error: 'Entry not found' };
  if (before.statement_id != null) return { ok: false, error: OUTS_LOCKED_ERROR };
  const w = outsEntryWriteFields(data, before);
  if (w.error) return { ok: false, error: w.error };
  const f = w.fields;
  let project = { id: before.project_id, name: before.project_name };
  if (data != null && Object.prototype.hasOwnProperty.call(data, 'projectId') && Number(data.projectId) !== before.project_id) {
    const target = outsOwnedProject(userId, data.projectId);
    if (!target || target.resource_id !== before.resource_id) return { ok: false, error: 'Project not found' };
    project = { id: target.id, name: target.name };
  }
  const now = new Date().toISOString();
  tx(() => {
    const after = { ...f, project_name: project.name };
    OUTS_ENTRY_HISTORY_FIELDS.forEach(([column, label]) =>
      recordOutsHistory(userId, before.resource_id, 'entry', before.id, label, before[column], after[column], now));
    db.prepare(
      'UPDATE outs_entries SET work_date = ?, minutes = ?, description = ?, project_id = ?, project = ?, updated_at = ? WHERE id = ?'
    ).run(f.work_date, f.minutes, f.description, project.id, project.name, now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, entry: outsEntryById(before.id) };
}
function setOutsEntryDeleted(userId, id, deleted) {
  const before = outsOwnedEntry(userId, id, { deleted: !deleted });
  if (!before) return { ok: false, error: 'Entry not found' };
  if (before.statement_id != null) return { ok: false, error: OUTS_LOCKED_ERROR };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'entry', before.id, deleted ? 'Entry Deleted' : 'Entry Restored',
      '', outsEntryLabel(before), now);
    db.prepare('UPDATE outs_entries SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return deleted ? { ok: true } : { ok: true, entry: outsEntryById(before.id) };
}
const deleteOutsEntry = (userId, id) => setOutsEntryDeleted(userId, id, true);
const restoreOutsEntry = (userId, id) => setOutsEntryDeleted(userId, id, false);
function purgeOutsEntry(userId, id) {
  const e = outsOwnedEntry(userId, id, { deleted: true });
  if (!e) return { ok: false };
  db.prepare('DELETE FROM outs_entries WHERE id = ? AND deleted_at IS NOT NULL').run(e.id);
  return { ok: true };
}

// One resource's entries, oldest first (the sheet's order), plus the summary
// the grid footer shows. filters: { projectId, from, to (YYYY-MM-DD),
// unbilled (only entries not on an issued statement) }.
function listOutsEntries(userId, resourceId, filters = {}) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return { ok: false, error: 'Resource not found' };
  const where = ['e.resource_id = ?', 'e.user_id = ?'];
  const params = [r.id, userId];
  for (const [key, op] of [['from', '>='], ['to', '<=']]) {
    const s = outsText(filters[key]);
    if (!s) continue;
    if (!isValidDateStr(s)) return { ok: false, error: 'The filter dates must be valid dates' };
    where.push(`e.work_date ${op} ?`); params.push(s);
  }
  if (filters.projectId != null && filters.projectId !== '') { where.push('e.project_id = ?'); params.push(Number(filters.projectId)); }
  if (filters.unbilled) where.push('e.statement_id IS NULL');
  const rates = outsRates(r.id);
  const entries = outsLiveEntries(where.join(' AND '), params).map(e => outsEntryToApi(e, rates));
  return { ok: true, currency: lkCode(r.currency_id), entries, summary: outsSummarize(entries) };
}

// ── Outsource statements (Phase 4) ──
// A statement is a closed date range of one resource: DRAFT → ISSUED → PAID,
// or CANCELLED. A draft only holds the range; its lines are computed live.
// Issuing takes every unbilled entry of a live project in the range, stamps
// statement_id on it (which locks it) and snapshots the per project × rate
// lines, so a later rate change or project rename cannot alter what was
// issued. Cancelling clears statement_id again; the snapshot stays as the
// record of what had been issued. An entry can therefore be on only one
// non-cancelled statement.
function outsOwnedStatement(userId, id, { deleted = false } = {}) {
  return db.prepare(
    `SELECT s.* FROM outs_statements s JOIN outs_resources r ON r.id = s.resource_id
      WHERE s.id = ? AND s.user_id = ? AND r.user_id = ? AND r.deleted_at IS NULL
        AND s.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`
  ).get(Number(id), userId, userId) || null;
}
// Next "ST-###" for this login (the highest number used so far + 1).
function outsNextReference(userId) {
  const max = db.prepare('SELECT reference FROM outs_statements WHERE user_id = ?').all(userId)
    .map(r => /^ST-(\d+)$/i.exec(r.reference)?.[1]).filter(Boolean).map(Number)
    .reduce((a, b) => Math.max(a, b), 0);
  return 'ST-' + String(max + 1).padStart(3, '0');
}
function outsReferenceConflict(userId, key, exceptId = null) {
  return db.prepare('SELECT 1 FROM outs_statements WHERE user_id = ? AND reference_key = ? AND id IS NOT ?')
    .get(userId, key, exceptId) ? 'This statement number is already used' : null;
}
// Unbilled entries of live projects in [from, to], priced at today's rates,
// plus how many unbilled entries sit before `from` (easy to forget).
function outsStatementPreview(resourceId, from, to) {
  const rates = outsRates(resourceId);
  const entries = outsLiveEntries('e.resource_id = ? AND e.statement_id IS NULL AND e.work_date BETWEEN ? AND ?',
    [resourceId, from, to]).map(e => outsEntryToApi(e, rates));
  const earlierUnbilled = db.prepare(
    `SELECT COUNT(*) AS n FROM outs_entries e JOIN outs_projects p ON p.id = e.project_id AND p.deleted_at IS NULL
      WHERE e.resource_id = ? AND e.deleted_at IS NULL AND e.statement_id IS NULL AND e.work_date < ?`
  ).get(resourceId, from).n;
  return { entries, summary: outsSummarize(entries), earlierUnbilled };
}
function outsStatementToApi(s, currency, extra = {}) {
  return {
    id: s.id, resourceId: s.resource_id, reference: s.reference, periodFrom: s.period_from, periodTo: s.period_to,
    status: s.status, totalMinutes: s.total_minutes, totalMinor: s.total_minor,
    currency: lkCode(s.currency_id) || currency, notes: s.notes, issuedAt: s.issued_at || '',
    paidAt: s.paid_at || '', paidNote: s.paid_note || '', cancelledAt: s.cancelled_at || '',
    createdAt: s.created_at, updatedAt: s.updated_at, ...extra,
  };
}
const outsLineToApi = l => ({
  projectId: l.project_id ?? null, project: l.project, minutes: l.minutes, rateMinor: l.rate_minor, amountMinor: l.amount_minor,
});
// Newest period first. A draft's totals are its live preview's.
function listOutsStatements(userId, resourceId) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return [];
  const currency = lkCode(r.currency_id);
  return db.prepare(
    'SELECT * FROM outs_statements WHERE resource_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY period_to DESC, id DESC'
  ).all(r.id, userId).map(s => {
    if (!outsCan(s, 'livePreview')) return outsStatementToApi(s, currency);
    const p = outsStatementPreview(r.id, s.period_from, s.period_to);
    return outsStatementToApi({ ...s, total_minutes: p.summary.totalMinutes, total_minor: p.summary.totalMinor }, currency,
      { missingRate: p.summary.missingRate, entryCount: p.entries.length });
  });
}
// Full detail: lines + entries. Draft = live preview; issued/paid = snapshot
// + its locked entries; cancelled = the snapshot only (its entries are free).
function getOutsStatement(userId, id) {
  const s = outsOwnedStatement(userId, id);
  if (!s) return null;
  const r = outsOwnedResource(userId, s.resource_id);
  const currency = lkCode(r.currency_id);
  if (outsCan(s, 'livePreview')) {
    const p = outsStatementPreview(r.id, s.period_from, s.period_to);
    return outsStatementToApi({ ...s, total_minutes: p.summary.totalMinutes, total_minor: p.summary.totalMinor }, currency, {
      resourceName: r.name, lines: p.summary.lines, entries: p.entries,
      missingRate: p.summary.missingRate, earlierUnbilled: p.earlierUnbilled,
    });
  }
  const lines = db.prepare('SELECT * FROM outs_statement_lines WHERE statement_id = ? ORDER BY sort_order, id').all(s.id).map(outsLineToApi);
  const rates = outsRates(r.id);
  const entries = !outsCan(s, 'showEntries') ? []
    : db.prepare(
      `SELECT e.*, p.name AS project_name FROM outs_entries e JOIN outs_projects p ON p.id = e.project_id
        WHERE e.statement_id = ? ORDER BY e.work_date, e.id`
    ).all(s.id).map(e => outsEntryToApi(e, rates));
  return outsStatementToApi(s, currency, { resourceName: r.name, lines, entries, missingRate: 0, earlierUnbilled: 0 });
}
function outsStatementPeriod(data, before) {
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  const from = has('periodFrom') ? outsDate(data.periodFrom, 'The start date') : { value: before?.period_from };
  if (from.error) return { error: from.error };
  const to = has('periodTo') ? outsDate(data.periodTo, 'The end date') : { value: before?.period_to };
  if (to.error) return { error: to.error };
  if (!from.value || !to.value) return { error: 'Choose the statement period' };
  if (from.value > to.value) return { error: 'The start date must be on or before the end date' };
  return { from: from.value, to: to.value };
}
// data: { periodFrom, periodTo, reference (default: next ST-###), notes }.
function createOutsStatement(userId, resourceId, data) {
  const r = outsOwnedResource(userId, resourceId);
  if (!r) return { ok: false, error: 'Resource not found' };
  const period = outsStatementPeriod(data, null);
  if (period.error) return { ok: false, error: period.error };
  const reference = outsText(data?.reference) || outsNextReference(userId);
  if (reference.length > OUTS_MAX_TEXT) return { ok: false, error: 'The statement number is too long' };
  const notes = outsText(data?.notes);
  if (notes.length > OUTS_MAX_LONG_TEXT) return { ok: false, error: 'The notes are too long' };
  const now = new Date().toISOString();
  let error = null;
  const id = tx(() => {
    error = outsReferenceConflict(userId, lookupLabelKey(reference));
    if (error) return null;
    const newId = Number(db.prepare(
      `INSERT INTO outs_statements(user_id, resource_id, reference, reference_key, period_from, period_to, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, r.id, reference, lookupLabelKey(reference), period.from, period.to, OUTS_ST.initial, notes, now, now).lastInsertRowid);
    recordOutsHistory(userId, r.id, 'statement', newId, 'Statement Created', '', `${reference} (${period.from} → ${period.to})`, now);
    return newId;
  });
  if (error) return { ok: false, error };
  return { ok: true, statement: getOutsStatement(userId, id) };
}
// Reference and notes can change at any status; the period only on a draft.
function updateOutsStatement(userId, id, data) {
  const before = outsOwnedStatement(userId, id);
  if (!before) return { ok: false, error: 'Statement not found' };
  const has = key => data != null && Object.prototype.hasOwnProperty.call(data, key);
  if ((has('periodFrom') || has('periodTo')) && !outsCan(before, 'editPeriod')) {
    return { ok: false, error: 'Only a draft statement can change its period' };
  }
  const period = outsStatementPeriod(data, before);
  if (period.error) return { ok: false, error: period.error };
  const reference = has('reference') ? outsText(data.reference) : before.reference;
  if (!reference) return { ok: false, error: 'A statement number is required' };
  if (reference.length > OUTS_MAX_TEXT) return { ok: false, error: 'The statement number is too long' };
  const notes = has('notes') ? outsText(data.notes) : before.notes;
  if (notes.length > OUTS_MAX_LONG_TEXT) return { ok: false, error: 'The notes are too long' };
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    error = outsReferenceConflict(userId, lookupLabelKey(reference), before.id);
    if (error) return;
    const h = (field, a, b) => recordOutsHistory(userId, before.resource_id, 'statement', before.id, `${before.reference}: ${field}`, a, b, now);
    h('Number', before.reference, reference);
    h('Period', `${before.period_from} → ${before.period_to}`, `${period.from} → ${period.to}`);
    h('Notes', before.notes, notes);
    db.prepare(
      'UPDATE outs_statements SET reference = ?, reference_key = ?, period_from = ?, period_to = ?, notes = ?, updated_at = ? WHERE id = ?'
    ).run(reference, lookupLabelKey(reference), period.from, period.to, notes, now, before.id);
  });
  if (error) return { ok: false, error };
  return { ok: true, statement: getOutsStatement(userId, before.id) };
}
function issueOutsStatement(userId, id) {
  const before = outsOwnedStatement(userId, id);
  if (!before) return { ok: false, error: 'Statement not found' };
  if (!outsCan(before, 'issue')) return { ok: false, error: 'Only a draft statement can be issued' };
  const r = outsOwnedResource(userId, before.resource_id);
  const now = new Date().toISOString();
  let error = null;
  tx(() => {
    const p = outsStatementPreview(r.id, before.period_from, before.period_to);
    if (!p.entries.length) { error = 'There are no unbilled entries in this period'; return; }
    if (p.summary.missingRate) { error = 'Some entries in this period have no rate — add a rate that covers them first'; return; }
    const insertLine = db.prepare(
      `INSERT INTO outs_statement_lines(statement_id, project_id, project, minutes, rate_minor, amount_minor, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    p.summary.lines.forEach((l, i) => insertLine.run(before.id, l.projectId, l.project, l.minutes, l.rateMinor, l.amountMinor, i));
    const lock = db.prepare('UPDATE outs_entries SET statement_id = ? WHERE id = ? AND statement_id IS NULL');
    p.entries.forEach(e => lock.run(before.id, e.id));
    db.prepare(
      `UPDATE outs_statements SET status = ?, total_minutes = ?, total_minor = ?, currency_id = ?, issued_at = ?, updated_at = ?
        WHERE id = ?`
    ).run(WORKFLOWS.target(OUTS_ST, 'issue'), p.summary.totalMinutes, p.summary.totalMinor, r.currency_id, now, now, before.id);
    recordOutsHistory(userId, r.id, 'statement', before.id, `${before.reference}: Status`, 'Draft',
      `Issued · ${outsMoneyText(p.summary.totalMinor)} ${lkCode(r.currency_id)}`, now);
    outsTouchResource(r.id, now);
  });
  if (error) return { ok: false, error };
  return { ok: true, statement: getOutsStatement(userId, before.id) };
}
// data: { paidOn (YYYY-MM-DD, default today), note }.
function markOutsStatementPaid(userId, id, data) {
  const before = outsOwnedStatement(userId, id);
  if (!before) return { ok: false, error: 'Statement not found' };
  if (!outsCan(before, 'markPaid')) return { ok: false, error: 'Only an issued statement can be marked paid' };
  const paidOn = outsText(data?.paidOn) ? outsDate(data.paidOn, 'The payment date') : { value: pfmLocalToday() };
  if (paidOn.error) return { ok: false, error: paidOn.error };
  const note = outsText(data?.note);
  if (note.length > OUTS_MAX_LONG_TEXT) return { ok: false, error: 'The note is too long' };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'statement', before.id, `${before.reference}: Status`, 'Issued',
      `Paid ${paidOn.value}${note ? ' · ' + note : ''}`, now);
    db.prepare('UPDATE outs_statements SET status = ?, paid_at = ?, paid_note = ?, updated_at = ? WHERE id = ?')
      .run(WORKFLOWS.target(OUTS_ST, 'markPaid'), paidOn.value, note, now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, statement: getOutsStatement(userId, before.id) };
}
// A payment recorded by mistake goes back to ISSUED.
function markOutsStatementUnpaid(userId, id) {
  const before = outsOwnedStatement(userId, id);
  if (!before) return { ok: false, error: 'Statement not found' };
  if (!outsCan(before, 'markUnpaid')) return { ok: false, error: 'This statement is not marked paid' };
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'statement', before.id, `${before.reference}: Status`,
      `Paid ${before.paid_at}`, 'Issued', now);
    db.prepare("UPDATE outs_statements SET status = ?, paid_at = NULL, paid_note = '', updated_at = ? WHERE id = ?")
      .run(WORKFLOWS.target(OUTS_ST, 'markUnpaid'), now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, statement: getOutsStatement(userId, before.id) };
}
// Draft or issued → CANCELLED, unlocking the entries. A paid statement must be
// marked unpaid first, so money recorded as paid is never silently undone.
function cancelOutsStatement(userId, id) {
  const before = outsOwnedStatement(userId, id);
  if (!before) return { ok: false, error: 'Statement not found' };
  // Already cancelled: nothing to do, and not an error (a double click).
  if (before.status === WORKFLOWS.target(OUTS_ST, 'cancel')) return { ok: true, statement: getOutsStatement(userId, before.id) };
  if (!outsCan(before, 'cancel')) return { ok: false, error: 'A paid statement cannot be cancelled — mark it unpaid first' };
  const now = new Date().toISOString();
  tx(() => {
    const freed = db.prepare('UPDATE outs_entries SET statement_id = NULL WHERE statement_id = ?').run(before.id).changes;
    recordOutsHistory(userId, before.resource_id, 'statement', before.id, `${before.reference}: Status`,
      before.status === OUTS_ST.initial ? 'Draft' : 'Issued', `Cancelled${freed ? ` · ${freed} entries unlocked` : ''}`, now);
    db.prepare('UPDATE outs_statements SET status = ?, cancelled_at = ?, updated_at = ? WHERE id = ?').run(WORKFLOWS.target(OUTS_ST, 'cancel'), now, now, before.id);
    outsTouchResource(before.resource_id, now);
  });
  return { ok: true, statement: getOutsStatement(userId, before.id) };
}
// Only a draft or a cancelled statement can be deleted (undo window as usual).
function setOutsStatementDeleted(userId, id, deleted) {
  const before = outsOwnedStatement(userId, id, { deleted: !deleted });
  if (!before) return { ok: false, error: 'Statement not found' };
  if (!outsCan(before, 'delete')) {
    return { ok: false, error: 'Only a draft or cancelled statement can be deleted' };
  }
  const now = new Date().toISOString();
  tx(() => {
    recordOutsHistory(userId, before.resource_id, 'statement', before.id, deleted ? 'Statement Deleted' : 'Statement Restored',
      '', before.reference, now);
    db.prepare('UPDATE outs_statements SET deleted_at = ? WHERE id = ?').run(deleted ? now : null, before.id);
  });
  return deleted ? { ok: true } : { ok: true, statement: getOutsStatement(userId, before.id) };
}
const deleteOutsStatement = (userId, id) => setOutsStatementDeleted(userId, id, true);
const restoreOutsStatement = (userId, id) => setOutsStatementDeleted(userId, id, false);
function purgeOutsStatement(userId, id) {
  const s = outsOwnedStatement(userId, id, { deleted: true });
  if (!s) return { ok: false };
  db.prepare('DELETE FROM outs_statements WHERE id = ? AND deleted_at IS NOT NULL').run(s.id);
  return { ok: true };
}
// Draft statements whose period reaches `date` or later — a rate starting on
// `date` changes what they will issue at. The Rates tab warns with this.
function outsDraftsReaching(resourceId, date) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM outs_statements WHERE resource_id = ? AND status IN ${WORKFLOWS.sqlList(OUTS_ST, 'editPeriod')} AND deleted_at IS NULL AND period_to >= ?`
  ).get(resourceId, date).n;
}

// Overview tile: what this login still owes across all resources, per
// currency (unbilled entries at their rates + issued, unpaid statements).
function getOutsUnpaidSummary(userId) {
  const byCurrency = new Map();
  let people = 0;
  listOutsResources(userId, { includeInactive: true }).forEach(r => {
    if (!r.unpaidMinor && !r.unbilledMissingRate) return;
    people++;
    const row = byCurrency.get(r.currency) || { currency: r.currency, unpaidMinor: 0, issuedMinor: 0, unbilledMinor: 0 };
    row.unpaidMinor += r.unpaidMinor;
    row.issuedMinor += r.issuedMinor;
    row.unbilledMinor += r.unbilledMinor;
    byCurrency.set(r.currency, row);
  });
  return { people, totals: [...byCurrency.values()].sort((a, b) => b.unpaidMinor - a.unpaidMinor) };
}

// Newest first, with the acting account's username. Readable while the
// resource exists for this login; the rows themselves outlive it.
function getOutsHistory(userId, resourceId) {
  if (!outsOwnedResource(userId, resourceId)) return [];
  return db.prepare(
    `SELECT h.id, h.record_type AS recordType, h.record_id AS recordId, h.field,
            h.old_value AS oldValue, h.new_value AS newValue, h.changed_at AS changedAt,
            u.username AS changedBy
       FROM outs_history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.resource_id = ? ORDER BY h.changed_at DESC, h.id DESC`
  ).all(Number(resourceId));
}

// Boot-time safety net, like purgeDeletedPfmRecords: rows still stamped
// deleted_at were deleted in a session that ended inside its undo window.
function purgeDeletedOutsRecords() {
  return tx(() => ({
    resources: db.prepare('DELETE FROM outs_resources WHERE deleted_at IS NOT NULL').run().changes,
    rates: db.prepare('DELETE FROM outs_rates WHERE deleted_at IS NOT NULL').run().changes,
    projects: db.prepare('DELETE FROM outs_projects WHERE deleted_at IS NOT NULL').run().changes,
    entries: db.prepare('DELETE FROM outs_entries WHERE deleted_at IS NOT NULL').run().changes,
    statements: db.prepare('DELETE FROM outs_statements WHERE deleted_at IS NOT NULL').run().changes,
  }));
}

module.exports = {
  listInfrastructureEntries, createInfrastructureEntry, updateInfrastructureEntry,
  deleteInfrastructureEntry, restoreInfrastructureEntry, purgeInfrastructureEntry,

  LOOKUP_CATEGORIES, LOOKUP_MERGE_TARGETS, DB_FILENAME, USER_DATA_ENTRIES,
  USER_DATA_KEY_ENTRY, carryOverLegacyUserData, openConnection, applyMigrations,
  runMaintenance, getConnection, close, backup, dbPath, projectsRootDir, knowledgeRootDir,
  countUsers, getUserByUsername, getUserById, listUsers, countActiveAdmins,
  countActiveUsers, createUser, updateUserAccount, getUnclaimedUser, claimUser, listDays,
  loadDaysRange, listCompanies, listSystems, listNatures, companyEntries, systemEntries, natureEntries,
  getFilteredWorkLogs, getAnalytics, getOverviewStats, getAttentionItems,
  getRecentActivity, createProject, listProjects, getProject, updateProject, deleteProject,
  linkTask, unlinkTask, listLinkableTasks, listDepartments, getDepartment,
  listInternalTasks, createInternalTask, updateInternalTask, convertTaskToInternal,
  convertTaskToClient, listTasks, getTasksIndex, getTask, searchWorkspace, createTask,
  updateTask, updateTaskMeta, deleteTask, getTaskSources, createTaskSource,
  updateTaskSource, deleteTaskSource, getTaskFieldHistory, listWorkLogs, logsForDate,
  addWorkLog, updateWorkLog, moveWorkLog, mergeTasks, deleteWorkLog, getWorkLogHistory,
  setDayName, getDayName, purgeProjectFiles, restoreProjectFiles,
  listCompanyDocuments, getCompanyDocument, createCompanyDocument, updateCompanyDocument,
  deleteCompanyDocument, saveCompanyDocumentFile, resolveCompanyDocumentFile,
  removeCompanyDocumentFile, restoreRemovedCompanyDocumentFile,
  purgeUnreferencedCompanyDocumentFile, purgeCompanyDocumentFiles,
  restoreCompanyDocumentFile, listKnowledgeItems, getKnowledgeItem, createKnowledgeItem, relinkKnowledgeProject,
  updateKnowledgeItem, deleteKnowledgeItem, restoreKnowledgeItem, saveKnowledgeAttachment,
  resolveKnowledgeAttachment, removeKnowledgeAttachment, restoreKnowledgeAttachment, updateKnowledgeAttachmentNote,
  purgeKnowledgeAttachment, purgeKnowledgeFiles, importCodeNotes, undoCodeNoteImport, forgetCodeNoteImport, codeNoteSuggestions, listKnowledgeGroups, createKnowledgeGroup,
  updateKnowledgeGroup, deleteKnowledgeGroup, listClients, getClient, getClientSystemWeb,
  getClientFieldHistory, createClient, renameClient, changeClientCode, setClientActive, reorderClients,
  getClientLinkCount, deleteClient, restoreDeletedClient,
  configureCredentialEncryption, allowPlaintextCredentialsForTests,
  disallowPlaintextCredentialsForTests, isCredentialEncryptionAvailable,
  encryptAllPendingCredentials, sanitizeLegacyCredentialBackups, readCredential,
  countUnreadableCredentials, exportPortableCredentials, importPortableCredentials,
  readBackupCredentialEnvelope, createClientVpn, updateClientVpn, deleteClientVpn,
  createClientServer, updateClientServer, deleteClientServer,
  createClientDatabase, updateClientDatabase, deleteClientDatabase,
  renameClientServerSystemGroup, assignClientServerGroup, createClientInternalSystem,
  updateClientInternalSystem, deleteClientInternalSystem, renameClientInternalSystemGroup,
  assignClientInternalGroup, loadLookups, saveLookups, getLookupsByCategory,
  canAccessLookup, getLookupCodeHistory, getCompanyProfile, saveCompanyProfile,
  getCompanyProfileHistory, getUserDisplayName, setUserDisplayName,
  getUserSalarySettings, setUserSalarySettings, loadSubscriptions,
  saveSubscriptions, loadPrefs, savePrefs, loadLoginFailures, saveLoginFailures,
  loadUiState, saveUiState, loadKnowledgeDraft, saveKnowledgeDraft, getUserPreferences,
  setUserPreference, listBackups, restoreBackup, checkIntegrity, getSystemDiagnostics,
  findLookupDuplicates, mergeLookupDuplicate, getOrphanSweepReport, fullBackup,
  inspectFullBackup, restoreFullBackup, FULL_BACKUP_PREFIXES,
  listPfmItems, getPfmItem, createPfmItem, updatePfmItem, setPfmStatus, savePfmStage,
  archivePfmItem, unarchivePfmItem, deletePfmItem, restorePfmItem, purgePfmItem,
  createPfmVersion, updatePfmVersion, deletePfmVersion, restorePfmVersion, purgePfmVersion,
  getPfmHistory, listPfmMemberNames, addPfmVersionFiles, resolvePfmFile, listPfmLatestFiles, removePfmFile,
  restorePfmFile, purgePfmFile, pfmRootDir, pfmAttentionItems,
  addPfmStageFiles, resolvePfmStageFile, removePfmStageFile, restorePfmStageFile, purgePfmStageFile, relinkPfmProject,
  parseOutsMinutes, listOutsResources, getOutsResource, createOutsResource, updateOutsResource,
  setOutsResourceActive, deleteOutsResource, restoreOutsResource, purgeOutsResource, addOutsRate,
  updateOutsRate, deleteOutsRate, restoreOutsRate, purgeOutsRate, createOutsEntry, updateOutsEntry,
  deleteOutsEntry, restoreOutsEntry, purgeOutsEntry, listOutsEntries, listOutsProjects, getOutsHistory,
  getOutsProject, createOutsProject, updateOutsProject, setOutsProjectActive, deleteOutsProject,
  restoreOutsProject, purgeOutsProject, listOutsStatements, getOutsStatement, createOutsStatement,
  updateOutsStatement, issueOutsStatement, markOutsStatementPaid, markOutsStatementUnpaid,
  cancelOutsStatement, deleteOutsStatement, restoreOutsStatement, purgeOutsStatement, getOutsUnpaidSummary,
};
