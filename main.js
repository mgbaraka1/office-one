const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db     = require('./db');
const dataLocation = require('./data-location');
const auth   = require('./auth');
const { validateIpcArgs } = require('./ipc-contracts');
const { createTimesheetWorkbook, createPfmWorkbook, createOutsStatementWorkbook, zip } = require('./xlsx');

const e2ePort = !app.isPackaged
  ? Number(process.env.OFFICE_ONE_E2E_PORT)
  : 0;
const isE2ERun = Number.isInteger(e2ePort) && e2ePort > 0 && e2ePort <= 65535;
if (isE2ERun) app.commandLine.appendSwitch('remote-debugging-port', String(e2ePort));

// Chromium's native <input type="date/month"> pickers render their calendar
// and digits from the OS's regional format (Windows "use native digits"),
// not from the page's <html lang> or even a per-element lang attribute —
// neither is enough to stop Arabic-Indic numerals leaking into the English
// UI on an Arabic-region Windows install. This is the one override Chromium
// does honor, and it has to be a startup switch (can't change mid-session),
// so it can't track the in-app EN/AR toggle — 'en-US' matches the app's own
// default language and keeps dates/numbers in a consistent Latin/Gregorian
// format even for Arabic-mode users, rather than following the OS silently.
app.commandLine.appendSwitch('lang', 'en-US');

// Resolve the data directory BEFORE requesting the single-instance lock below,
// so the lock is scoped to the actual data directory this process will use —
// a deliberately isolated run (the E2E harness, a dev override) doesn't
// collide with a real production instance's lock, while two processes aimed
// at the SAME data directory still correctly collide.
//
// And before 'ready', because userData must never change after it: Chromium
// creates `Local State` — the key that opens every stored credential — in
// whatever userData is when it starts. That is why choosing a folder ends in a
// relaunch rather than a setPath() on the spot (see runDataFolderSetup()).
loadDotEnv();
// OFFICE_ONE_DATA_DIR is the current name and wins; OFFICEONE_DATA_DIR is an
// accepted spelling, and COOPERATION_TOOLS_DATA_DIR is still honoured so an
// existing .env or CI runner keeps working after the rebrand. Any of them wins
// over the saved location, and may point at an empty folder (tests rely on it).
const dataDirOverride =
  process.env.OFFICE_ONE_DATA_DIR || process.env.OFFICEONE_DATA_DIR ||
  process.env.COOPERATION_TOOLS_DATA_DIR || '';

// The remembered data folder lives here, outside every data folder. Dev runs
// may redirect it (and the setup profile beside it) so testing the first-run
// flow never touches the real file; packaged builds ignore that.
const locationFile = (!app.isPackaged && process.env.OFFICE_ONE_LOCATION_FILE) ||
  path.join(app.getPath('appData'), 'office-one-location.json');
const startup = dataLocation.resolveStartup({ override: dataDirOverride, locationFile });

// Setup mode (first launch, or the saved folder is gone) runs on a throwaway
// profile: Chromium still writes `Local State`, caches and so on into userData,
// and that must land neither in the old default folder nor in a folder that is
// about to be chosen. No database is opened and safeStorage is never wired up
// in this mode — see the whenReady() handler.
const SETUP_PROFILE_DIRNAME = 'office-one-setup';
const dataDir = startup.mode === 'setup'
  ? path.join(path.dirname(locationFile), SETUP_PROFILE_DIRNAME)
  : startup.dataDir;
app.setPath('userData', dataDir);

// Stop a second process from ever opening the same live cooperation-tools.db
// concurrently. The first instance to reach this line keeps running and gets
// focused on a second launch attempt; every later instance quits immediately,
// before it ever touches the database.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

// Neither Node nor Electron surfaces a crash to the user by default — an
// uncaught main-process error otherwise dies silently (no window, no message,
// just a vanished process). Log it and tell the user instead of disappearing.
function reportFatalMainProcessError(title, err) {
  console.error('[' + title + ']', err);
  try {
    dialog.showErrorBox(
      'Office ONE — unexpected error',
      'An unexpected error occurred.\n\n' + String(err?.stack || err?.message || err)
    );
  } catch { /* dialog itself unavailable (e.g. before app.whenReady) — logging above is the fallback */ }
}
process.on('uncaughtException', (err) => reportFatalMainProcessError('uncaughtException', err));
process.on('unhandledRejection', (reason) => reportFatalMainProcessError('unhandledRejection', reason));

let copiedSecret = '';
let copiedSecretTimer = null;
// Never rejects: callers fire it without awaiting. Electron 44+ made clipboard
// reads async, so a newer secret may be copied while the read is in flight —
// the second check leaves that one to its own timer.
async function clearCopiedSecret() {
  clearTimeout(copiedSecretTimer);
  copiedSecretTimer = null;
  const secret = copiedSecret;
  copiedSecret = '';
  if (!secret) return;
  try {
    if (await clipboard.readText() === secret && !copiedSecret) clipboard.clear();
  } catch (err) {
    console.error('[clipboard] could not clear the copied secret:', err);
  }
}

// Every invoke crosses this one executable contract boundary before its
// authentication/authorization wrapper or handler runs. Adding a channel
// without adding a contract fails closed and is caught by the contract smoke
// test, so payload validation cannot silently drift behind the preload bridge.
const registerIpcHandler = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => registerIpcHandler(channel, (event, ...args) => {
  validateIpcArgs(channel, args);
  return listener(event, ...args);
});

// Wrap a data IPC handler so it fails closed when no one is logged in. Every
// handler that reads or writes user data goes through this — the renderer can
// never reach the data layer before authenticating.
function authed(handler) {
  return (event, ...args) => {
    assertTrustedSender(event);
    if (!auth.isAuthenticated()) throw new Error('Not authenticated');
    return handler(event, ...args);
  };
}

function trusted(handler) {
  return (event, ...args) => {
    assertTrustedSender(event);
    return handler(event, ...args);
  };
}

function assertTrustedSender(event) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('Untrusted IPC sender');
  const senderUrl = event.senderFrame?.url || event.sender.getURL();
  if (senderUrl !== win.webContents.getURL()) throw new Error('Untrusted IPC origin');
}

let win;
let allowClose = false;       // set once the renderer has flushed pending saves
let selectedFullBackup = null; // main-process-only path chosen through the native folder dialog

function createWindow() {
  const prefs = db.loadPrefs();
  win = new BrowserWindow({
    show:      !isE2ERun,
    width:     prefs.width  || 1400,
    height:    prefs.height || 800,
    x:         prefs.x,
    y:         prefs.y,
    minWidth:  900,
    minHeight: 600,
    icon:      path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
    title: 'Office ONE',
  });
  if (prefs.maximized) win.maximize();
  win.loadFile('index.html');
  // Copy buttons need this one permission since Electron 45: writing plain,
  // sanitized content right after a click. Reading the clipboard ('clipboard-read')
  // and everything else stays denied.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));

  // Defense in depth: the app is a single local page. Deny every renderer-created
  // window; printing uses a main-process-owned, sandboxed window below.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') shell.openExternal(u.href);
    } catch { /* not a valid URL — ignore */ }
    return { action: 'deny' };
  });
  // Block navigation *away* from the app (defense in depth), but allow a reload
  // of our own page — logout (doLogout → location.reload) relies on it, and a
  // reload fires will-navigate with the current URL as its target.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });

  // A crashed or hung renderer would otherwise leave a blank/frozen window with
  // no way back in short of force-quitting the whole app from Task Manager.
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[render-process-gone]', details);
    const choice = dialog.showMessageBoxSync(win, {
      type: 'error',
      title: 'Office ONE — window crashed',
      message: 'The app\'s window stopped working and needs to reload.',
      detail: 'Reason: ' + details.reason,
      buttons: ['Reload', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    // The renderer is gone, so it can never answer app:beforeClose — without
    // allowClose the close handler below would cancel the quit forever.
    if (choice === 0) win.reload(); else { allowClose = true; app.quit(); }
  });
  win.on('unresponsive', () => {
    console.error('[renderer unresponsive]');
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'Office ONE — not responding',
      message: 'The app is not responding.',
      detail: 'You can keep waiting for it to recover, or reload the window.',
      buttons: ['Wait', 'Reload'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) win.reload();
  });

  win.on('close', (e) => {
    // Persist window state on every close attempt. Use getNormalBounds() so the
    // restored (un-maximized) size is saved even while maximized.
    const b = win.getNormalBounds();
    db.savePrefs({ width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() });

    // First close attempt: give the renderer a chance to flush any debounced
    // (300 ms) auto-saves before the window tears down, so no edit is lost.
    if (!allowClose) {
      e.preventDefault();
      win.webContents.send('app:beforeClose');
    }
  });
}

// ── Authentication (ungated — these are the gate) ──
ipcMain.handle('auth:status',      trusted(()                     => auth.status()));
ipcMain.handle('auth:setup',       trusted((_e, username, pass)   => auth.setup(username, pass)));
ipcMain.handle('auth:login',       trusted((_e, username, pass)   => auth.login(username, pass)));
ipcMain.handle('auth:logout', trusted(() => {
  clearCopiedSecret();
  return auth.logout();
}));
ipcMain.handle('auth:listUsers',   authed(()                            => auth.listUsers()));
ipcMain.handle('auth:addUser',     authed((_e, username, pass, isAdmin, nameEn, nameAr) => auth.addUser(username, pass, isAdmin, nameEn, nameAr)));
ipcMain.handle('auth:updateUser',  authed((_e, id, data)               => auth.updateUser(id, data)));

// ── App metadata (read-only) ──
// Resolve this from Electron/package.json at runtime so the renderer never has
// a second, manually-maintained version string that can drift during releases.
ipcMain.handle('app:version', trusted(() => app.getVersion()));
// Release notes for Settings -> What's New: release-notes.json, committed and
// packaged with the app (English + Arabic per version). Missing or unreadable
// means none to show.
ipcMain.handle('app:release-notes', trusted(() => {
  try {
    const notes = JSON.parse(fs.readFileSync(path.join(__dirname, 'release-notes.json'), 'utf8'));
    return Array.isArray(notes) ? notes : [];
  } catch { return []; }
}));

// ── Days ── (userId always comes from the authenticated session, never the renderer)
// day:save / day:get retired in Phase C2 — the Timesheet persists work sessions
// granularly via tasks:* / worklogs:*. days:list / days:range remain (calendar
// marks + range reads), now driven by work_logs.
ipcMain.handle('days:list', authed(()                  => db.listDays(auth.requireUserId())));
ipcMain.handle('days:range', authed((_e, from, to)     => db.loadDaysRange(auth.requireUserId(), from, to)));

// ── Companies / Systems (read-only views over tasks + work_logs) ──
ipcMain.handle('companies:list',    authed(()         => db.listCompanies(auth.requireUserId())));
ipcMain.handle('companies:entries', authed((_e, name) => db.companyEntries(auth.requireUserId(), name)));
ipcMain.handle('systems:list',      authed(()         => db.listSystems(auth.requireUserId())));
ipcMain.handle('systems:entries',   authed((_e, name) => db.systemEntries(auth.requireUserId(), name)));
ipcMain.handle('natures:list',      authed(()         => db.listNatures(auth.requireUserId())));
ipcMain.handle('natures:entries',   authed((_e, name) => db.natureEntries(auth.requireUserId(), name)));

// ── Analytics (aggregation done in SQL, not in the renderer) ──
ipcMain.handle('analytics:summary',  authed((_e, from, to, spanFrom, spanTo) => db.getAnalytics(auth.requireUserId(), from, to, spanFrom, spanTo)));
ipcMain.handle('analytics:overview', authed((_e, today, monthStart)          => db.getOverviewStats(auth.requireUserId(), today, monthStart)));
ipcMain.handle('attention:list', authed(() => db.getAttentionItems(auth.requireUserId())));
ipcMain.handle('activity:list', authed(() => db.getRecentActivity(auth.requireUserId(), 16)));

// ── Lookups (normalized catalog — shared app config) ──
ipcMain.handle('lookups:get',         authed(()                              => db.loadLookups(auth.requireUserId())));
// Not user-scoped: the catalog is shared, so every account can see who changed it.
ipcMain.handle('lookups:history',     authed((_e, lookupId)                  => db.getLookupCodeHistory(lookupId)));
// Catalog edits used to require an administrator. The admin concept has been
// removed: any authenticated account may edit the shared catalog, and the
// safeguard is attribution instead — saveLookups() records every add, relabel,
// reorder and soft-disable in lookup_code_history against the acting account.
ipcMain.handle('lookups:save', authed((_e, data) => db.saveLookups(auth.requireUserId(), data)));

// ── Subscriptions ──
ipcMain.handle('subscriptions:list', authed(()         => db.loadSubscriptions(auth.requireUserId())));
ipcMain.handle('subscriptions:save', authed((_e, data) => db.saveSubscriptions(auth.requireUserId(), data)));

// ── Tasks (two-level model — standalone, date-independent unit of work) ──
// A task with zero work_logs is a "not yet started" task, created only through
// Projects (which requires a project link) since there's no day-agnostic browse
// page for it anymore.
ipcMain.handle('tasks:list',   authed(()             => db.listTasks(auth.requireUserId())));
ipcMain.handle('tasks:index',  authed(()             => db.getTasksIndex(auth.requireUserId())));
ipcMain.handle('search:workspace', authed((_e, query, limit) => db.searchWorkspace(auth.requireUserId(), query, limit)));
ipcMain.handle('tasks:get',    authed((_e, id)       => db.getTask(auth.requireUserId(), id)));
ipcMain.handle('tasks:history', authed((_e, id)      => db.getTaskFieldHistory(auth.requireUserId(), id)));
ipcMain.handle('tasks:create', authed((_e, data)     => db.createTask(auth.requireUserId(), data)));
ipcMain.handle('tasks:update', authed((_e, id, data) => db.updateTask(auth.requireUserId(), id, data)));
// Metadata-only update (name/status/company/system/source) — never touches
// project_id/department_id/support_year_id. The Timesheet reconciler/Edit
// Record modal use this instead of tasks:update, which is reserved for the
// actual link editors (openBacklogModal, Projects/Internal Tasks/All Tasks).
ipcMain.handle('tasks:update-meta', authed((_e, id, data) => db.updateTaskMeta(auth.requireUserId(), id, data)));
ipcMain.handle('tasks:delete', authed((_e, id)       => db.deleteTask(auth.requireUserId(), id)));
ipcMain.handle('tasks:merge',  authed((_e, sourceId, targetId) => db.mergeTasks(auth.requireUserId(), sourceId, targetId)));

// ── Task Sources (structured source list — migration 033) ──
ipcMain.handle('tasks:source-create', authed((_e, taskId, data) => db.createTaskSource(auth.requireUserId(), taskId, data)));
ipcMain.handle('tasks:source-update', authed((_e, id, data)     => db.updateTaskSource(auth.requireUserId(), id, data)));
ipcMain.handle('tasks:source-delete', authed((_e, id)           => db.deleteTaskSource(auth.requireUserId(), id)));

// ── Work logs (v2 — dated work sessions belonging to a task) ──
ipcMain.handle('worklogs:byDate', authed((_e, date)        => db.logsForDate(auth.requireUserId(), date)));
ipcMain.handle('worklogs:add',    authed((_e, taskId, data) => db.addWorkLog(auth.requireUserId(), taskId, data)));
ipcMain.handle('worklogs:update', authed((_e, id, data)    => db.updateWorkLog(auth.requireUserId(), id, data)));
ipcMain.handle('worklogs:move',   authed((_e, id, taskId)  => db.moveWorkLog(auth.requireUserId(), id, taskId)));
ipcMain.handle('worklogs:delete', authed((_e, id)          => db.deleteWorkLog(auth.requireUserId(), id)));
ipcMain.handle('worklogs:history', authed((_e, id)          => db.getWorkLogHistory(auth.requireUserId(), id)));

// Per-date employee name (metadata on the `days` row), for the reworked Timesheet
// which persists work sessions granularly instead of through day:save.
ipcMain.handle('day:setName', authed((_e, date, name) => db.setDayName(auth.requireUserId(), date, name)));
ipcMain.handle('day:getName', authed((_e, date)       => db.getDayName(auth.requireUserId(), date)));

// ── Projects (container for tasks + tracked documents) ──
ipcMain.handle('projects:create', authed((_e, data)     => db.createProject(auth.requireUserId(), data)));
ipcMain.handle('projects:list',   authed(()             => db.listProjects(auth.requireUserId())));
ipcMain.handle('projects:get',    authed((_e, id)       => db.getProject(auth.requireUserId(), id)));
ipcMain.handle('projects:update', authed((_e, id, data) => db.updateProject(auth.requireUserId(), id, data)));
ipcMain.handle('projects:delete', authed((_e, id)       => db.deleteProject(auth.requireUserId(), id)));
// Linking existing tasks to a project — addressed by task id (two-level model).
ipcMain.handle('projects:link-task',   authed((_e, projectId, taskId) => db.linkTask(auth.requireUserId(), projectId, taskId)));
ipcMain.handle('projects:unlink-task', authed((_e, taskId)            => db.unlinkTask(auth.requireUserId(), taskId)));
ipcMain.handle('projects:linkable-tasks', authed(()                   => db.listLinkableTasks(auth.requireUserId())));

// ── Departments (Internal Work) — DEPARTMENT is a plain lookup category, not a
// table; there is no departments:create/update/delete, only listing. Task CRUD
// for the internal domain lives under internal:* below, not here — see
// Client and Internal are separate domains: a
// task cannot be cross-linked between them, only explicitly converted").
ipcMain.handle('departments:list', authed(() => db.listDepartments(auth.requireUserId())));
ipcMain.handle('departments:get',  authed((_e, id) => db.getDepartment(auth.requireUserId(), id)));

// ── Internal tasks (INTERNAL domain — department-classified, never a client) ──
// The internal-domain counterpart of the tasks:* channels above, which are now
// CLIENT-domain only. A task moves between the two domains only through the
// explicit convert-* channels, never through a link/unlink pair.
ipcMain.handle('internal:list',   authed(()             => db.listInternalTasks(auth.requireUserId())));
ipcMain.handle('internal:create', authed((_e, data)     => db.createInternalTask(auth.requireUserId(), data)));
ipcMain.handle('internal:update', authed((_e, id, data) => db.updateInternalTask(auth.requireUserId(), id, data)));
ipcMain.handle('internal:delete', authed((_e, id)       => db.deleteTask(auth.requireUserId(), id)));
ipcMain.handle('internal:convert-to-client',   authed((_e, id, data) => db.convertTaskToClient(auth.requireUserId(), id, data)));
ipcMain.handle('tasks:convert-to-internal',    authed((_e, id, data) => db.convertTaskToInternal(auth.requireUserId(), id, data)));

// Upload allowlists. DOC_UPLOAD_EXTENSIONS mirrors db.DOC_TYPES; the native
// dialog also filters by these so the user only sees permitted types (the db
// layer re-validates regardless).
const DOC_UPLOAD_EXTENSIONS = ['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'gif', 'webp'];
const KNOWLEDGE_UPLOAD_EXTENSIONS = [...DOC_UPLOAD_EXTENSIONS, 'xls', 'xlsx', 'txt', 'json', 'pptx'];
const TEMPLATE_UPLOAD_EXTENSIONS = [...KNOWLEDGE_UPLOAD_EXTENSIONS, 'ppt'];
// Delete-undo file handling: purge the whole folder when the undo window lapses,
// or move it onto the re-created project's new id when the user undoes.
ipcMain.handle('projects:purge-files',  authed((_e, projectId)            => db.purgeProjectFiles(auth.requireUserId(), projectId)));
ipcMain.handle('projects:restore-files', authed((_e, oldId, newId)        => db.restoreProjectFiles(auth.requireUserId(), oldId, newId)));

// ── Company Documents (standalone card-per-document module) ──
ipcMain.handle('companydocs:list',   authed(()             => db.listCompanyDocuments(auth.requireUserId())));
ipcMain.handle('companydocs:create', authed((_e, data)     => db.createCompanyDocument(auth.requireUserId(), data)));
ipcMain.handle('companydocs:update', authed((_e, id, data) => db.updateCompanyDocument(auth.requireUserId(), id, data)));
ipcMain.handle('companydocs:delete', authed((_e, id)       => db.deleteCompanyDocument(auth.requireUserId(), id)));
// Upload (and replace — db.saveCompanyDocumentFile deletes the prior file on conflict).
ipcMain.handle('companydocs:upload-document', authed(async (_e, id) => {
  // E2E-only, like OFFICE_ONE_E2E_PFM_FILES: a disposable file in place of the dialog.
  const e2eFile = isE2ERun ? process.env.OFFICE_ONE_E2E_COMPANYDOC_FILE : null;
  const { canceled, filePaths } = e2eFile ? { canceled: false, filePaths: [e2eFile] } : await dialog.showOpenDialog(win, {
    title: 'Choose a document to upload',
    properties: ['openFile'],
    filters: [
      { name: 'Documents & images', extensions: DOC_UPLOAD_EXTENSIONS },
      { name: 'PDF',    extensions: ['pdf'] },
      { name: 'Word',   extensions: ['doc', 'docx'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
    ],
  });
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true };
  return db.saveCompanyDocumentFile(auth.requireUserId(), id, filePaths[0]);
}));
// Upload by drop — same db checks as the dialog. The path comes from preload's
// webUtils.getPathForFile on the dropped File, never from page code.
ipcMain.handle('companydocs:upload-file', authed((_e, id, filePath) => {
  if (!path.isAbsolute(filePath) || /^[\\/]{2}/.test(filePath)) {
    return { ok: false, error: 'Copy the file to this computer first, then add it' };
  }
  try { if (!fs.statSync(filePath).isFile()) return { ok: false, error: 'Only single files can be added' }; }
  catch { return { ok: false, error: 'Could not read the selected file' }; }
  return db.saveCompanyDocumentFile(auth.requireUserId(), id, filePath);
}));
// Download — copy the stored file out to a user-chosen location.
ipcMain.handle('companydocs:download-document', authed(async (_e, id) => {
  const r = db.resolveCompanyDocumentFile(auth.requireUserId(), id);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The file is missing from disk' };
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save document as', defaultPath: r.originalName,
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try { fs.copyFileSync(r.absPath, filePath); return { ok: true, path: filePath }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}));
// Save several cards' files into one ZIP. The renderer sends card ids plus the
// folder/name each file should get; ids are owner-checked and every path
// segment cleaned here (helpers in the Knowledge Hub section below), so no disk
// path comes from the page. Missing files are skipped and counted.
ipcMain.handle('companydocs:download-zip', authed(async (_e, entries, defaultName) => {
  const userId = auth.requireUserId();
  const wanted = Array.isArray(entries) ? entries.slice(0, 5000) : [];
  if (!wanted.length) return { ok: false, error: 'No documents to download' };
  const files = [];
  let skipped = 0, total = 0;
  for (const entry of wanted) {
    const r = db.resolveCompanyDocumentFile(userId, Number(entry?.id));
    if (!r.ok || !r.exists) { skipped++; continue; }
    try { total += fs.statSync(r.absPath).size; } catch { skipped++; continue; }
    if (total > KNOWLEDGE_ZIP_MAX_BYTES) return { ok: false, error: 'The documents are over 1 GB together — select fewer' };
    // The card's name with the stored file's extension, e.g. "VAT Certificate.pdf".
    const ext = path.extname(r.originalName || '');
    const base = String(entry?.name || '').trim();
    const name = !base ? r.originalName : base.toLowerCase().endsWith(ext.toLowerCase()) ? base : base + ext;
    const segments = [...(Array.isArray(entry.dirs) ? entry.dirs : []).map(dir => zipPathSegment(dir, 'Documents')),
      zipPathSegment(name, 'document')];
    files.push({ absPath: r.absPath, path: segments.join('/') });
  }
  return saveDocumentsZip(files, skipped, defaultName, 'company-documents.zip');
}));
// Open with the OS default application.
ipcMain.handle('companydocs:open-document', authed(async (_e, id) => {
  const r = db.resolveCompanyDocumentFile(auth.requireUserId(), id);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The file is missing from disk' };
  const errMsg = await shell.openPath(r.absPath);   // '' on success
  return errMsg ? { ok: false, error: errMsg } : { ok: true };
}));
// Remove — delete the file from disk and clear its metadata (keeps the card).
ipcMain.handle('companydocs:remove-document', authed((_e, id) => db.removeCompanyDocumentFile(auth.requireUserId(), id)));
ipcMain.handle('companydocs:restore-document', authed((_e, id, fileMeta) =>
  db.restoreRemovedCompanyDocumentFile(auth.requireUserId(), id, fileMeta)));
ipcMain.handle('companydocs:purge-document-file', authed((_e, id, relPath) =>
  db.purgeUnreferencedCompanyDocumentFile(auth.requireUserId(), id, relPath)));
// Delete-undo file handling: purge the card's folder when the undo window
// lapses, or move it onto the re-created card's new id when the user undoes.
ipcMain.handle('companydocs:purge-files',   authed((_e, id)                     => db.purgeCompanyDocumentFiles(auth.requireUserId(), id)));
ipcMain.handle('companydocs:restore-file',  authed((_e, oldId, newId, fileMeta) => db.restoreCompanyDocumentFile(auth.requireUserId(), oldId, newId, fileMeta)));

// ── Templates (company_documents rows with kind 'TEMPLATE') ──
// Only listing, creating and the upload dialog differ; every other card and
// file action goes through the companydocs:* handlers above by id.
ipcMain.handle('templates:list',   authed(()         => db.listCompanyDocuments(auth.requireUserId(), 'TEMPLATE')));
ipcMain.handle('templates:create', authed((_e, data) => db.createCompanyDocument(auth.requireUserId(), data, 'TEMPLATE')));
ipcMain.handle('templates:upload-document', authed(async (_e, id) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose a template to upload',
    properties: ['openFile'],
    filters: [
      { name: 'Documents, spreadsheets, slides & images', extensions: TEMPLATE_UPLOAD_EXTENSIONS },
      { name: 'PDF',    extensions: ['pdf'] },
      { name: 'Word',   extensions: ['doc', 'docx'] },
      { name: 'Excel',  extensions: ['xls', 'xlsx'] },
      { name: 'PowerPoint', extensions: ['ppt', 'pptx'] },
      { name: 'Text',   extensions: ['txt', 'json'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
    ],
  });
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true };
  return db.saveCompanyDocumentFile(auth.requireUserId(), id, filePaths[0]);
}));

// ── Knowledge Hub ──
ipcMain.handle('knowledge:list',    authed(()             => db.listKnowledgeItems(auth.requireUserId())));
ipcMain.handle('knowledge:get',     authed((_e, id)       => db.getKnowledgeItem(auth.requireUserId(), id)));
ipcMain.handle('knowledge:create',  authed((_e, data)     => db.createKnowledgeItem(auth.requireUserId(), data)));
ipcMain.handle('knowledge:update',  authed((_e, id, data) => db.updateKnowledgeItem(auth.requireUserId(), id, data)));
ipcMain.handle('knowledge:relink-project', authed((_e, projectId, itemIds) => db.relinkKnowledgeProject(auth.requireUserId(), projectId, itemIds)));
ipcMain.handle('knowledge:delete',  authed((_e, id)       => db.deleteKnowledgeItem(auth.requireUserId(), id)));
ipcMain.handle('knowledge:restore', authed((_e, oldId, snapshot) => db.restoreKnowledgeItem(auth.requireUserId(), oldId, snapshot)));
ipcMain.handle('knowledge:groups-list', authed(() => db.listKnowledgeGroups(auth.requireUserId())));
ipcMain.handle('knowledge:group-create', authed((_e, data) => db.createKnowledgeGroup(auth.requireUserId(), data)));
ipcMain.handle('knowledge:group-update', authed((_e, id, data) => db.updateKnowledgeGroup(auth.requireUserId(), id, data)));
ipcMain.handle('knowledge:group-delete', authed((_e, id) => db.deleteKnowledgeGroup(auth.requireUserId(), id)));
// The path comes from preload's webUtils.getPathForFile on a File the user
// dropped or picked — the renderer itself never supplies a path string. The
// db layer still checks type, size and file header; this adds the path shape.
ipcMain.handle('knowledge:upload-file', authed((_e, itemId, filePath, documentMeta) => {
  if (!path.isAbsolute(filePath) || /^[\\/]{2}/.test(filePath)) {
    return { ok: false, error: 'Copy the file to this computer first, then add it' };
  }
  try { if (!fs.statSync(filePath).isFile()) return { ok: false, error: 'Only single files can be added' }; }
  catch { return { ok: false, error: 'Could not read the selected file' }; }
  return db.saveKnowledgeAttachment(auth.requireUserId(), itemId, filePath, documentMeta);
}));
ipcMain.handle('knowledge:download-attachment', authed(async (_e, attachmentId) => {
  const r = db.resolveKnowledgeAttachment(auth.requireUserId(), attachmentId);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The attachment is missing from disk' };
  const { canceled, filePath } = await dialog.showSaveDialog(win, { title: 'Save attachment as', defaultPath: r.originalName });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try { fs.copyFileSync(r.absPath, filePath); return { ok: true, path: filePath }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}));
// Saves many documents into one ZIP: the renderer sends attachment ids plus the
// folder/name each should get; every id is resolved (and owner-checked) here,
// and every path segment is cleaned, so the renderer never supplies a disk path.
// Missing files are skipped and counted. Read-only; touches no app data.
const KNOWLEDGE_ZIP_MAX_BYTES = 1024 * 1024 * 1024;
function zipPathSegment(value, fallback) {
  const clean = String(value ?? '').replace(/[\u0000-\u001F<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 120);
  return clean && clean !== '..' ? clean : fallback;
}
// Reads each { absPath, path } into a ZIP entry; a repeated path gets " (2)",
// " (3)"… before its extension.
function readZipFiles(files) {
  const used = new Set();
  return files.map(file => {
    let name = file.path;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = file.path.replace(/(\.[^./]*)?$/, ext => ` (${n})${ext}`);
    used.add(name.toLowerCase());
    return [name, fs.readFileSync(file.absPath)];
  });
}
ipcMain.handle('knowledge:download-zip', authed(async (_e, entries, defaultName) => {
  const userId = auth.requireUserId();
  const wanted = Array.isArray(entries) ? entries.slice(0, 5000) : [];
  if (!wanted.length) return { ok: false, error: 'No documents to download' };
  const files = [];
  let skipped = 0, total = 0;
  for (const entry of wanted) {
    const r = db.resolveKnowledgeAttachment(userId, Number(entry?.id));
    if (!r.ok || !r.exists) { skipped++; continue; }
    try { total += fs.statSync(r.absPath).size; } catch { skipped++; continue; }
    if (total > KNOWLEDGE_ZIP_MAX_BYTES) return { ok: false, error: 'The documents are over 1 GB together — narrow the filter' };
    const segments = [...(Array.isArray(entry.dirs) ? entry.dirs : []).map(dir => zipPathSegment(dir, 'Documents')),
      zipPathSegment(entry.name || r.originalName, 'document')];
    files.push({ absPath: r.absPath, path: segments.join('/') });
  }
  return saveDocumentsZip(files, skipped, defaultName, 'knowledge.zip');
}));
// Shared tail of the document ZIP handlers: ask where to save, then write.
async function saveDocumentsZip(files, skipped, defaultName, fallbackName) {
  if (!files.length) return { ok: false, error: 'The documents are missing from disk' };
  const safeDefaultName = path.basename(String(defaultName || fallbackName)).slice(0, 180) || fallbackName;
  const e2eZipPath = isE2ERun ? process.env.OFFICE_ONE_E2E_ZIP_PATH : null;
  const { canceled, filePath } = e2eZipPath ? { canceled: false, filePath: e2eZipPath } : await dialog.showSaveDialog(win, {
    title: 'Save documents as ZIP',
    defaultPath: safeDefaultName,
    filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    const zipEntries = readZipFiles(files);
    fs.writeFileSync(filePath, zip(zipEntries));
    return { ok: true, path: filePath, count: zipEntries.length, skipped };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}
ipcMain.handle('knowledge:open-attachment', authed(async (_e, attachmentId) => {
  const r = db.resolveKnowledgeAttachment(auth.requireUserId(), attachmentId);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The attachment is missing from disk' };
  const error = await shell.openPath(r.absPath);
  return error ? { ok: false, error } : { ok: true };
}));
ipcMain.handle('knowledge:remove-attachment', authed((_e, attachmentId) => db.removeKnowledgeAttachment(auth.requireUserId(), attachmentId)));
ipcMain.handle('knowledge:restore-attachment', authed((_e, itemId, fileMeta) => db.restoreKnowledgeAttachment(auth.requireUserId(), itemId, fileMeta)));
ipcMain.handle('knowledge:update-attachment-note', authed((_e, attachmentId, note) => db.updateKnowledgeAttachmentNote(auth.requireUserId(), attachmentId, note)));
ipcMain.handle('knowledge:purge-attachment', authed((_e, itemId, relPath) => db.purgeKnowledgeAttachment(auth.requireUserId(), itemId, relPath)));
ipcMain.handle('knowledge:purge-files', authed((_e, itemId) => db.purgeKnowledgeFiles(auth.requireUserId(), itemId)));
// ── Code Notes ──
ipcMain.handle('knowledge:import-code-notes', authed((_e, entries) => db.importCodeNotes(auth.requireUserId(), entries)));
ipcMain.handle('knowledge:undo-code-note-import', authed((_e, token) => db.undoCodeNoteImport(auth.requireUserId(), token)));
ipcMain.handle('knowledge:forget-code-note-import', authed((_e, token) => db.forgetCodeNoteImport(auth.requireUserId(), token)));
ipcMain.handle('knowledge:code-note-suggestions', authed((_e, itemId) => db.codeNoteSuggestions(auth.requireUserId(), itemId)));
// Saves an item's note as a .md file. The text is read here by id, so the
// renderer never supplies what gets written, only where (through the dialog).
ipcMain.handle('knowledge:export-markdown', authed(async (_e, id) => {
  const item = db.getKnowledgeItem(auth.requireUserId(), id);
  if (!item) return { ok: false, error: 'Knowledge item not found' };
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export note as Markdown',
    defaultPath: zipPathSegment(item.title, 'note') + '.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  const text = String(item.content || '');
  try { fs.writeFileSync(filePath, text.endsWith('\n') ? text : text + '\n', 'utf8'); return { ok: true, path: filePath }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}));

// ── Project & Finance (Offers & CRs) — private per login, like tasks ──
ipcMain.handle('pfm:list',           authed((_e, filters)        => db.listPfmItems(auth.requireUserId(), filters || {})));
ipcMain.handle('pfm:get',            authed((_e, id)             => db.getPfmItem(auth.requireUserId(), id)));
ipcMain.handle('pfm:create',         authed((_e, data)           => db.createPfmItem(auth.requireUserId(), data)));
ipcMain.handle('pfm:update',         authed((_e, id, data)       => db.updatePfmItem(auth.requireUserId(), id, data)));
ipcMain.handle('pfm:set-status',     authed((_e, id, data)       => db.setPfmStatus(auth.requireUserId(), id, data)));
ipcMain.handle('pfm:save-stage',     authed((_e, id, data)       => db.savePfmStage(auth.requireUserId(), id, data)));
ipcMain.handle('pfm:archive',        authed((_e, id)             => db.archivePfmItem(auth.requireUserId(), id)));
ipcMain.handle('pfm:unarchive',      authed((_e, id)             => db.unarchivePfmItem(auth.requireUserId(), id)));
ipcMain.handle('pfm:delete',         authed((_e, id)             => db.deletePfmItem(auth.requireUserId(), id)));
ipcMain.handle('pfm:restore',        authed((_e, id)             => db.restorePfmItem(auth.requireUserId(), id)));
ipcMain.handle('pfm:purge',          authed((_e, id)             => db.purgePfmItem(auth.requireUserId(), id)));

// Company Infrastructure (migration 082). Passwords are encrypted by db.js.
ipcMain.handle('infrastructure:list',    authed(()             => db.listInfrastructureEntries(auth.requireUserId())));
ipcMain.handle('infrastructure:create',  authed((_e, data)     => db.createInfrastructureEntry(auth.requireUserId(), data)));
ipcMain.handle('infrastructure:update',  authed((_e, id, data) => db.updateInfrastructureEntry(auth.requireUserId(), id, data)));
ipcMain.handle('infrastructure:delete',  authed((_e, id)       => db.deleteInfrastructureEntry(auth.requireUserId(), id)));
ipcMain.handle('infrastructure:restore', authed((_e, id)       => db.restoreInfrastructureEntry(auth.requireUserId(), id)));
ipcMain.handle('infrastructure:purge',   authed((_e, id)       => db.purgeInfrastructureEntry(auth.requireUserId(), id)));
ipcMain.handle('pfm:history',        authed((_e, id)             => db.getPfmHistory(auth.requireUserId(), id)));
ipcMain.handle('pfm:member-names',   authed(()                   => db.listPfmMemberNames(auth.requireUserId())));
ipcMain.handle('pfm:version-create', authed((_e, itemId, data)   => db.createPfmVersion(auth.requireUserId(), itemId, data)));
ipcMain.handle('pfm:version-update', authed((_e, versionId, data) => db.updatePfmVersion(auth.requireUserId(), versionId, data)));
ipcMain.handle('pfm:version-delete', authed((_e, versionId)      => db.deletePfmVersion(auth.requireUserId(), versionId)));
ipcMain.handle('pfm:version-restore', authed((_e, versionId)     => db.restorePfmVersion(auth.requireUserId(), versionId)));
ipcMain.handle('pfm:version-purge',  authed((_e, versionId)      => db.purgePfmVersion(auth.requireUserId(), versionId)));
// Outsource (OUTSOURCE_PLAN.md): external resources and their hourly rates.
ipcMain.handle('outs:list',          authed((_e, filters)        => db.listOutsResources(auth.requireUserId(), filters || {})));
ipcMain.handle('outs:get',           authed((_e, id)             => db.getOutsResource(auth.requireUserId(), id)));
ipcMain.handle('outs:create',        authed((_e, data)           => db.createOutsResource(auth.requireUserId(), data)));
ipcMain.handle('outs:update',        authed((_e, id, data)       => db.updateOutsResource(auth.requireUserId(), id, data)));
ipcMain.handle('outs:set-active',    authed((_e, id, active)     => db.setOutsResourceActive(auth.requireUserId(), id, active)));
ipcMain.handle('outs:delete',        authed((_e, id)             => db.deleteOutsResource(auth.requireUserId(), id)));
ipcMain.handle('outs:restore',       authed((_e, id)             => db.restoreOutsResource(auth.requireUserId(), id)));
ipcMain.handle('outs:purge',         authed((_e, id)             => db.purgeOutsResource(auth.requireUserId(), id)));
ipcMain.handle('outs:history',       authed((_e, id)             => db.getOutsHistory(auth.requireUserId(), id)));
ipcMain.handle('outs:rate-add',      authed((_e, id, data)       => db.addOutsRate(auth.requireUserId(), id, data)));
ipcMain.handle('outs:rate-update',   authed((_e, rateId, data)   => db.updateOutsRate(auth.requireUserId(), rateId, data)));
ipcMain.handle('outs:rate-delete',   authed((_e, rateId)         => db.deleteOutsRate(auth.requireUserId(), rateId)));
ipcMain.handle('outs:rate-restore',  authed((_e, rateId)         => db.restoreOutsRate(auth.requireUserId(), rateId)));
ipcMain.handle('outs:rate-purge',    authed((_e, rateId)         => db.purgeOutsRate(auth.requireUserId(), rateId)));
ipcMain.handle('outs:entries',       authed((_e, id, filters)    => db.listOutsEntries(auth.requireUserId(), id, filters || {})));
ipcMain.handle('outs:entry-create',  authed((_e, projectId, data) => db.createOutsEntry(auth.requireUserId(), projectId, data)));
ipcMain.handle('outs:entry-update',  authed((_e, entryId, data)  => db.updateOutsEntry(auth.requireUserId(), entryId, data)));
ipcMain.handle('outs:entry-delete',  authed((_e, entryId)        => db.deleteOutsEntry(auth.requireUserId(), entryId)));
ipcMain.handle('outs:entry-restore', authed((_e, entryId)        => db.restoreOutsEntry(auth.requireUserId(), entryId)));
ipcMain.handle('outs:entry-purge',   authed((_e, entryId)        => db.purgeOutsEntry(auth.requireUserId(), entryId)));
ipcMain.handle('outs:projects',      authed((_e, id, filters)    => db.listOutsProjects(auth.requireUserId(), id, filters || {})));
ipcMain.handle('outs:project-get',    authed((_e, projectId)      => db.getOutsProject(auth.requireUserId(), projectId)));
ipcMain.handle('outs:project-create', authed((_e, id, data)       => db.createOutsProject(auth.requireUserId(), id, data)));
ipcMain.handle('outs:project-update', authed((_e, projectId, data) => db.updateOutsProject(auth.requireUserId(), projectId, data)));
ipcMain.handle('outs:project-set-active', authed((_e, projectId, active) => db.setOutsProjectActive(auth.requireUserId(), projectId, active)));
ipcMain.handle('outs:project-delete', authed((_e, projectId)      => db.deleteOutsProject(auth.requireUserId(), projectId)));
ipcMain.handle('outs:project-restore', authed((_e, projectId)     => db.restoreOutsProject(auth.requireUserId(), projectId)));
ipcMain.handle('outs:project-purge',  authed((_e, projectId)      => db.purgeOutsProject(auth.requireUserId(), projectId)));
ipcMain.handle('outs:statements',     authed((_e, id)             => db.listOutsStatements(auth.requireUserId(), id)));
ipcMain.handle('outs:statement-get',  authed((_e, statementId)    => db.getOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-create', authed((_e, id, data)     => db.createOutsStatement(auth.requireUserId(), id, data)));
ipcMain.handle('outs:statement-update', authed((_e, statementId, data) => db.updateOutsStatement(auth.requireUserId(), statementId, data)));
ipcMain.handle('outs:statement-issue', authed((_e, statementId)   => db.issueOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-paid', authed((_e, statementId, data) => db.markOutsStatementPaid(auth.requireUserId(), statementId, data || {})));
ipcMain.handle('outs:statement-unpaid', authed((_e, statementId)  => db.markOutsStatementUnpaid(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-cancel', authed((_e, statementId)  => db.cancelOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-delete', authed((_e, statementId)  => db.deleteOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-restore', authed((_e, statementId) => db.restoreOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:statement-purge', authed((_e, statementId)   => db.purgeOutsStatement(auth.requireUserId(), statementId)));
ipcMain.handle('outs:unpaid-summary', authed(()                   => db.getOutsUnpaidSummary(auth.requireUserId())));
// One statement as an Excel workbook (xlsx.js createOutsStatementWorkbook).
// Same save-dialog and size rules as pfm:export-xlsx.
ipcMain.handle('outs:export-xlsx', authed(async (_e, exportData, defaultName) => {
  try {
    const serializedBytes = Buffer.byteLength(JSON.stringify(exportData || {}), 'utf8');
    if (!exportData || serializedBytes > 10 * 1024 * 1024) {
      return { ok: false, error: 'Excel export content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'statement.xlsx')).slice(0, 180) || 'statement.xlsx';
    const e2eXlsxPath = isE2ERun ? process.env.OFFICE_ONE_E2E_OUTS_XLSX_PATH : null;
    const { canceled, filePath } = e2eXlsxPath
      ? { canceled: false, filePath: e2eXlsxPath }
      : await dialog.showSaveDialog(win, {
          title: 'Save statement as Excel',
          defaultPath: safeDefaultName,
          filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
        });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, createOutsStatementWorkbook(exportData));
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));
// The renderer never supplies a path: main opens the dialog, db validates and
// copies each chosen file on its own and reports per-file ok/error.
ipcMain.handle('pfm:files-add', authed(async (_e, versionId) => {
  // E2E-only, like OFFICE_ONE_E2E_PDF_PATH: the native open dialog can't be
  // driven over CDP, so the harness (isE2ERun, never a packaged build) may
  // hand over a path-delimited list of disposable files instead.
  const e2eFiles = isE2ERun ? process.env.OFFICE_ONE_E2E_PFM_FILES : null;
  const { canceled, filePaths } = e2eFiles
    ? { canceled: false, filePaths: e2eFiles.split(path.delimiter).filter(Boolean) }
    : await dialog.showOpenDialog(win, {
        title: 'Add files to this version', properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Supported files', extensions: KNOWLEDGE_UPLOAD_EXTENSIONS },
          { name: 'PDF', extensions: ['pdf'] }, { name: 'Word', extensions: ['doc', 'docx'] },
          { name: 'Excel', extensions: ['xls', 'xlsx'] }, { name: 'PowerPoint', extensions: ['pptx'] },
          { name: 'Text', extensions: ['txt', 'json'] },
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
        ],
      });
  if (canceled || !filePaths?.length) return { ok: false, canceled: true, results: [] };
  return db.addPfmVersionFiles(auth.requireUserId(), versionId, filePaths);
}));
ipcMain.handle('pfm:file-open', authed(async (_e, fileId) => {
  const r = db.resolvePfmFile(auth.requireUserId(), fileId);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The file is missing from disk' };
  const error = await shell.openPath(r.absPath);
  return error ? { ok: false, error } : { ok: true };
}));
ipcMain.handle('pfm:file-remove',  authed((_e, fileId) => db.removePfmFile(auth.requireUserId(), fileId)));
ipcMain.handle('pfm:file-restore', authed((_e, fileId) => db.restorePfmFile(auth.requireUserId(), fileId)));
ipcMain.handle('pfm:file-purge',   authed((_e, fileId) => db.purgePfmFile(auth.requireUserId(), fileId)));
// Stage files (the approval, the invoice…): same dialog and rules as pfm:files-add.
ipcMain.handle('pfm:stage-files-add', authed(async (_e, itemId, status) => {
  const e2eFiles = isE2ERun ? process.env.OFFICE_ONE_E2E_PFM_FILES : null;
  const { canceled, filePaths } = e2eFiles
    ? { canceled: false, filePaths: e2eFiles.split(path.delimiter).filter(Boolean) }
    : await dialog.showOpenDialog(win, {
        title: 'Add files to this stage', properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Supported files', extensions: KNOWLEDGE_UPLOAD_EXTENSIONS },
          { name: 'PDF', extensions: ['pdf'] }, { name: 'Word', extensions: ['doc', 'docx'] },
          { name: 'Excel', extensions: ['xls', 'xlsx'] }, { name: 'PowerPoint', extensions: ['pptx'] },
          { name: 'Text', extensions: ['txt', 'json'] },
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
        ],
      });
  if (canceled || !filePaths?.length) return { ok: false, canceled: true, results: [] };
  return db.addPfmStageFiles(auth.requireUserId(), itemId, String(status || ''), filePaths);
}));
ipcMain.handle('pfm:stage-file-open', authed(async (_e, fileId) => {
  const r = db.resolvePfmStageFile(auth.requireUserId(), fileId);
  if (!r.ok) return r;
  if (!r.exists) return { ok: false, error: 'The file is missing from disk' };
  const error = await shell.openPath(r.absPath);
  return error ? { ok: false, error } : { ok: true };
}));
ipcMain.handle('pfm:stage-file-remove',  authed((_e, fileId) => db.removePfmStageFile(auth.requireUserId(), fileId)));
ipcMain.handle('pfm:stage-file-restore', authed((_e, fileId) => db.restorePfmStageFile(auth.requireUserId(), fileId)));
ipcMain.handle('pfm:stage-file-purge',   authed((_e, fileId) => db.purgePfmStageFile(auth.requireUserId(), fileId)));
ipcMain.handle('pfm:relink-project', authed((_e, projectId, itemIds) => db.relinkPfmProject(auth.requireUserId(), projectId, itemIds)));

// ── Clients (Auth + Server Information + Databases per COMPANY lookup) ──
ipcMain.handle('clients:list', authed((_e, includeArchived) => db.listClients(auth.requireUserId(), includeArchived)));
ipcMain.handle('clients:get',  authed((_e, companyId)  => db.getClient(auth.requireUserId(), companyId)));
ipcMain.handle('clients:system-web', authed(() => db.getClientSystemWeb(auth.requireUserId())));
// The client roster IS the COMPANY lookup catalog, so these five write to the
// shared, global lookup_codes table. Ungated like every other catalog write —
// the safeguard is attribution (lookup_code_history), not permission.
ipcMain.handle('clients:create',     authed((_e, data)       => db.createClient(auth.requireUserId(), data)));
ipcMain.handle('clients:rename',     authed((_e, id, data)   => db.renameClient(auth.requireUserId(), id, data)));
ipcMain.handle('clients:change-code', authed((_e, id, code) => db.changeClientCode(auth.requireUserId(), id, code)));
ipcMain.handle('clients:set-active', authed((_e, id, active) => db.setClientActive(auth.requireUserId(), id, active)));
ipcMain.handle('clients:link-count', authed((_e, id)         => db.getClientLinkCount(auth.requireUserId(), id)));
ipcMain.handle('clients:delete',     authed((_e, id)         => db.deleteClient(auth.requireUserId(), id)));
ipcMain.handle('clients:restore-deleted', authed((_e, id)    => db.restoreDeletedClient(auth.requireUserId(), id)));
ipcMain.handle('clients:reorder',    authed((_e, ids)        => db.reorderClients(auth.requireUserId(), ids)));
ipcMain.handle('clients:vpn-create', authed((_e, companyId, data) => db.createClientVpn(auth.requireUserId(), companyId, data)));
ipcMain.handle('clients:vpn-update', authed((_e, id, data)        => db.updateClientVpn(auth.requireUserId(), id, data)));
ipcMain.handle('clients:vpn-delete', authed((_e, id)              => db.deleteClientVpn(auth.requireUserId(), id)));
ipcMain.handle('clients:server-create', authed((_e, companyId, data) => db.createClientServer(auth.requireUserId(), companyId, data)));
ipcMain.handle('clients:server-update', authed((_e, id, data)        => db.updateClientServer(auth.requireUserId(), id, data)));
ipcMain.handle('clients:server-delete', authed((_e, id)              => db.deleteClientServer(auth.requireUserId(), id)));
ipcMain.handle('clients:database-create', authed((_e, serverId, data) => db.createClientDatabase(auth.requireUserId(), serverId, data)));
ipcMain.handle('clients:database-update', authed((_e, id, data)       => db.updateClientDatabase(auth.requireUserId(), id, data)));
ipcMain.handle('clients:database-delete', authed((_e, id)             => db.deleteClientDatabase(auth.requireUserId(), id)));
ipcMain.handle('clients:server-rename-group', authed((_e, companyId, oldName, newName) => db.renameClientServerSystemGroup(auth.requireUserId(), companyId, oldName, newName)));
ipcMain.handle('clients:server-assign-group', authed((_e, companyId, recordIds, groupName) => db.assignClientServerGroup(auth.requireUserId(), companyId, recordIds, groupName)));
ipcMain.handle('clients:internal-create', authed((_e, companyId, data) => db.createClientInternalSystem(auth.requireUserId(), companyId, data)));
ipcMain.handle('clients:internal-update', authed((_e, id, data)        => db.updateClientInternalSystem(auth.requireUserId(), id, data)));
ipcMain.handle('clients:internal-delete', authed((_e, id)              => db.deleteClientInternalSystem(auth.requireUserId(), id)));
ipcMain.handle('clients:internal-rename-group', authed((_e, companyId, oldName, newName) => db.renameClientInternalSystemGroup(auth.requireUserId(), companyId, oldName, newName)));
ipcMain.handle('clients:internal-assign-group', authed((_e, companyId, recordIds, groupName) => db.assignClientInternalGroup(auth.requireUserId(), companyId, recordIds, groupName)));
ipcMain.handle('clients:field-history', authed((_e, recordType, recordId) => db.getClientFieldHistory(auth.requireUserId(), recordType, recordId)));
// The shared company profile (migration 056). Writable by any authenticated
// user by design — this data has no admin concept — so every write is recorded
// against the acting account and the history is readable by everyone.
ipcMain.handle('clients:profile-get',     authed((_e, companyId)       => db.getCompanyProfile(companyId)));
ipcMain.handle('clients:profile-save',    authed((_e, companyId, data) => db.saveCompanyProfile(auth.requireUserId(), companyId, data)));
ipcMain.handle('clients:profile-history', authed((_e, companyId)       => db.getCompanyProfileHistory(companyId)));


// ── UI state (Milestone 11 — this-machine-only, like window prefs, but the
// renderer needs read/write access since only it knows which module/filter
// UI is active) ──
ipcMain.handle('ui:getState', authed(() => db.loadUiState(auth.requireUserId())));
ipcMain.handle('ui:setState', authed((_e, state) => { db.saveUiState(auth.requireUserId(), state); return { ok: true }; }));
ipcMain.handle('ui:getKnowledgeDraft', authed(() => db.loadKnowledgeDraft(auth.requireUserId())));
ipcMain.handle('ui:saveKnowledgeDraft', authed((_e, draft) => { db.saveKnowledgeDraft(auth.requireUserId(), draft); return { ok: true }; }));
ipcMain.handle('ui:clearKnowledgeDraft', authed(() => { db.saveKnowledgeDraft(auth.requireUserId(), null); return { ok: true }; }));

// ── Per-account UI preferences (theme/density/canvas/motion/sidebar/timesheet
// view) — see db.js's USER_PREFERENCES for the allowlisted keys/values. ──
ipcMain.handle('preferences:get', authed(() => db.getUserPreferences(auth.requireUserId())));
ipcMain.handle('preferences:set', authed((_e, key, value) => db.setUserPreference(auth.requireUserId(), key, value)));

// ── Backup ──
ipcMain.handle('db:backup', authed(async () => {
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Back up database',
    defaultPath: `OfficeONE-Database-${stamp}.db`,
    filters: [{ name: 'SQLite database', extensions: ['db'] }],
  });
  if (canceled || !filePath) return { ok: false };
  try { db.backup(filePath); return { ok: true, path: filePath }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}));

// ── Maintenance panel (Milestone 6) ──
ipcMain.handle('maintenance:listBackups', authed(() => db.listBackups()));
// The single riskiest handler in the app: replaces the live DB file, then
// relaunches. db.restoreBackup() already validates the filename against the
// real backups/ listing and takes a forced pre-restore backup before touching
// anything; if it reports ok, the app MUST restart for a fresh
// db.openConnection() to pick up the restored file — there is no safe way to
// keep running against the connection that was just closed out from under it.
ipcMain.handle('maintenance:restoreBackup', authed((_e, filename) => {
  const res = db.restoreBackup(filename);
  if (res.ok) { app.relaunch(); app.exit(0); }
  return res;
}));
ipcMain.handle('maintenance:integrityCheck', authed(() => db.checkIntegrity()));
ipcMain.handle('maintenance:diagnostics', authed(() => db.getSystemDiagnostics()));
ipcMain.handle('maintenance:lookupDuplicates', authed(() => db.findLookupDuplicates()));
ipcMain.handle('maintenance:mergeLookups', authed((_e, category, targetId, sourceId) => db.mergeLookupDuplicate(category, targetId, sourceId)));
ipcMain.handle('maintenance:orphanSweepReport', authed(() => db.getOrphanSweepReport()));

// One-click Full Backup (Milestone 8) — captures the DB, projects/ and
// company_documents/ and knowledge_hub/ file trees, and the rotating backups/ snapshots into a
// single new timestamped folder on the Desktop. db.fullBackup() never imports
// electron, so it's handed the resolved Desktop path here (same separation
// configureCredentialEncryption() already established).
// An optional passphrase makes the bundle portable — its credentials are
// re-wrapped from this machine's safeStorage key to a passphrase-derived one, so
// the backup can be restored on another machine or Windows account. Never
// logged, never stored, never written into the bundle.
ipcMain.handle('maintenance:fullBackup', authed((_e, passphrase) => {
  try { return db.fullBackup(app.getPath('desktop'), { passphrase: passphrase || '' }); }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}));
ipcMain.handle('maintenance:selectFullBackup', authed(async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose an Office ONE full backup folder',
    properties: ['openDirectory'],
  });
  if (canceled || !filePaths[0]) return { ok: false, canceled: true };
  const inspection = db.inspectFullBackup(filePaths[0]);
  selectedFullBackup = inspection.ok ? inspection.path : null;
  return inspection;
}));
ipcMain.handle('maintenance:restoreSelectedFullBackup', authed((_e, passphrase) => {
  if (!selectedFullBackup) return { ok: false, error: 'No validated full backup is selected' };
  const selected = selectedFullBackup;
  const res = db.restoreFullBackup(selected, { passphrase: passphrase || '' });
  // A wrong passphrase is a retry, not a failed restore: nothing was touched, so
  // keep the validated selection so the user can simply type it again. Any other
  // outcome consumes it, exactly as before.
  if (!res.ok && /passphrase/i.test(res.error || '')) return res;
  selectedFullBackup = null;
  if (res.ok) { app.relaunch(); app.exit(0); }
  return res;
}));
// Opens the folder a just-completed full backup was written to. Never trusts
// an arbitrary path from the renderer: only a direct child of the Desktop
// whose name matches one of the prefixes db.fullBackup()/db.inspectFullBackup()
// themselves recognize (db.FULL_BACKUP_PREFIXES) is allowed through to
// shell.openPath.
ipcMain.handle('maintenance:openBackupFolder', authed((_e, folderPath) => {
  const desktop = app.getPath('desktop');
  const resolved = path.resolve(String(folderPath || ''));
  const base = path.basename(resolved);
  if (path.dirname(resolved) !== desktop || !db.FULL_BACKUP_PREFIXES.some(prefix => base.startsWith(prefix))) {
    return { ok: false, error: 'invalid path' };
  }
  shell.openPath(resolved);
  return { ok: true };
}));

// ── Export a report HTML document to a PDF file (native "Save as" dialog) ──
// Renders the supplied self-contained HTML in an offscreen window, prints it to
// PDF via Chromium, and writes the chosen file. Read-only; touches no app data.
ipcMain.handle('report:exportPDF', authed(async (_e, html, defaultName) => {
  try {
    const reportHtml = String(html || '');
    if (!reportHtml || Buffer.byteLength(reportHtml, 'utf8') > 10 * 1024 * 1024) {
      return { ok: false, error: 'Report content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'report.pdf')).slice(0, 180) || 'report.pdf';
    // E2E-only: the native save dialog can't be driven over CDP, so the
    // Electron E2E harness (isE2ERun, never true in a packaged build) may
    // point this at a disposable path instead of showing a real dialog.
    const e2ePdfPath = isE2ERun ? process.env.OFFICE_ONE_E2E_PDF_PATH : null;
    const { canceled, filePath } = e2ePdfPath
      ? { canceled: false, filePath: e2ePdfPath }
      : await dialog.showSaveDialog(win, {
          title: 'Save report as PDF',
          defaultPath: safeDefaultName,
          filters: [{ name: 'PDF document', extensions: ['pdf'] }],
        });
    if (canceled || !filePath) return { ok: false };

    fs.writeFileSync(filePath, await renderReportPdf(reportHtml));
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

// Renders self-contained report HTML in an offscreen, script-less window and
// returns the Chromium printToPDF buffer.
async function renderReportPdf(reportHtml) {
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  try {
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(reportHtml));
    // Give webfonts/layout a beat to settle before snapshotting.
    await new Promise(r => setTimeout(r, 350));
    return await pdfWin.webContents.printToPDF({ printBackground: true, margins: { marginType: 'default' } });
  } finally {
    if (!pdfWin.isDestroyed()) pdfWin.destroy();
  }
}

// ── Export many report PDFs into one ZIP (Daily Timesheet over a date range) ──
// Three steps so each IPC call carries a single report (each embeds the print
// font, so a whole range in one payload would exceed the IPC size cap):
// begin (one "Save as" dialog) → add one PDF per call → finish (writes the ZIP).
// Only one job at a time; the token guards against a stale renderer call.
// Read-only; touches no app data.
const PDF_ZIP_MAX_ENTRIES = 65;
let pdfZipJob = null;

ipcMain.handle('report:zipBegin', authed(async (_e, defaultName) => {
  try {
    const safeDefaultName = path.basename(String(defaultName || 'reports.zip')).slice(0, 180) || 'reports.zip';
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save reports as ZIP',
      defaultPath: safeDefaultName,
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
    });
    if (canceled || !filePath) return { ok: false };
    pdfZipJob = { token: crypto.randomUUID(), filePath, entries: [], names: new Set() };
    return { ok: true, token: pdfZipJob.token };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

ipcMain.handle('report:zipAddPDF', authed(async (_e, token, html, fileName) => {
  try {
    const job = pdfZipJob;
    if (!job || job.token !== token) return { ok: false, error: 'Export was cancelled' };
    if (job.entries.length >= PDF_ZIP_MAX_ENTRIES) return { ok: false, error: 'Too many reports' };
    const reportHtml = String(html || '');
    if (!reportHtml || Buffer.byteLength(reportHtml, 'utf8') > 10 * 1024 * 1024) {
      return { ok: false, error: 'Report content is empty or too large' };
    }
    let name = path.basename(String(fileName || '')).replace(/[^\w.-]/g, '_').slice(0, 120);
    if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';
    if (job.names.has(name)) return { ok: false, error: 'Duplicate file name' };
    const pdf = await renderReportPdf(reportHtml);
    if (pdfZipJob !== job) return { ok: false, error: 'Export was cancelled' };
    job.names.add(name);
    job.entries.push([name, pdf]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

ipcMain.handle('report:zipFinish', authed(async (_e, token) => {
  const job = pdfZipJob;
  if (!job || job.token !== token) return { ok: false, error: 'Export was cancelled' };
  pdfZipJob = null;
  try {
    if (!job.entries.length) return { ok: false, error: 'Nothing to save' };
    fs.writeFileSync(job.filePath, zip(job.entries));
    return { ok: true, path: job.filePath, count: job.entries.length };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

ipcMain.handle('report:zipCancel', authed(async (_e, token) => {
  if (pdfZipJob && pdfZipJob.token === token) pdfZipJob = null;
  return { ok: true };
}));

ipcMain.handle('report:exportCSV', authed(async (_e, csv, defaultName) => {
  try {
    const content = String(csv || '');
    if (!content || Buffer.byteLength(content, 'utf8') > 10 * 1024 * 1024) {
      return { ok: false, error: 'CSV content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'report.csv')).slice(0, 180) || 'report.csv';
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save report data as CSV',
      defaultPath: safeDefaultName,
      filters: [{ name: 'CSV spreadsheet', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, '\uFEFF' + content, 'utf8');
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

ipcMain.handle('report:exportExcel', authed(async (_e, reportData, defaultName) => {
  try {
    const serializedBytes = Buffer.byteLength(JSON.stringify(reportData || {}), 'utf8');
    if (!reportData || serializedBytes > 10 * 1024 * 1024) {
      return { ok: false, error: 'Excel report content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'timesheet.xlsx')).slice(0, 180) || 'timesheet.xlsx';
    const e2eXlsxPath = isE2ERun ? process.env.OFFICE_ONE_E2E_XLSX_PATH : null;
    const { canceled, filePath } = e2eXlsxPath
      ? { canceled: false, filePath: e2eXlsxPath }
      : await dialog.showSaveDialog(win, {
          title: 'Save timesheet as Excel',
          defaultPath: safeDefaultName,
          filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
        });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, createTimesheetWorkbook(reportData));
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

// Project & Finance list → Excel (plan E8). The renderer sends the rows its
// filters currently show, already labelled in the UI language.
ipcMain.handle('pfm:export-xlsx', authed(async (_e, exportData, defaultName) => {
  try {
    const serializedBytes = Buffer.byteLength(JSON.stringify(exportData || {}), 'utf8');
    if (!exportData || serializedBytes > 10 * 1024 * 1024) {
      return { ok: false, error: 'Excel export content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'Offers and CRs.xlsx')).slice(0, 180) || 'Offers and CRs.xlsx';
    const e2eXlsxPath = isE2ERun ? process.env.OFFICE_ONE_E2E_PFM_XLSX_PATH : null;
    const { canceled, filePath } = e2eXlsxPath
      ? { canceled: false, filePath: e2eXlsxPath }
      : await dialog.showSaveDialog(win, {
          title: 'Save offers and CRs as Excel',
          defaultPath: safeDefaultName,
          filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
        });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, createPfmWorkbook(exportData));
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));
// The same Excel plus the newest version's files of every listed item, straight
// inside one folder per client: Client/file. A repeated name gets " (2)".
// `items` is [{ id, client }]: the client name in the app language names its folder.
ipcMain.handle('pfm:export-zip', authed(async (_e, exportData, items, defaultName) => {
  const userId = auth.requireUserId();
  try {
    const serializedBytes = Buffer.byteLength(JSON.stringify(exportData || {}), 'utf8');
    if (!exportData || serializedBytes > 10 * 1024 * 1024) {
      return { ok: false, error: 'Excel export content is empty or too large' };
    }
    const safeDefaultName = path.basename(String(defaultName || 'Offers and CRs.zip')).slice(0, 180) || 'Offers and CRs.zip';
    const workbook = createPfmWorkbook(exportData);
    const files = [];
    let skipped = 0, total = workbook.length;
    const wanted = items.slice(0, 5000);
    const clientOf = new Map(wanted.map(entry => [Number(entry?.id), String(entry?.client || '')]));
    for (const item of db.listPfmLatestFiles(userId, wanted.map(entry => entry?.id))) {
      const dir = zipPathSegment(clientOf.get(item.itemId) || item.company, 'No client');
      for (const file of item.files) {
        if (!file.exists) { skipped++; continue; }
        try { total += fs.statSync(file.absPath).size; } catch { skipped++; continue; }
        if (total > KNOWLEDGE_ZIP_MAX_BYTES) return { ok: false, error: 'The documents are over 1 GB together — narrow the filter' };
        files.push({ absPath: file.absPath, path: dir + '/' + zipPathSegment(file.originalName, 'document') });
      }
    }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save offers and CRs as ZIP',
      defaultPath: safeDefaultName,
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const zipEntries = readZipFiles(files);
    zipEntries.unshift([safeDefaultName.replace(/\.zip$/i, '') + '.xlsx', workbook]);
    fs.writeFileSync(filePath, zip(zipEntries));
    return { ok: true, path: filePath, count: zipEntries.length - 1, skipped };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}));

ipcMain.handle('report:print', authed(async (_e, html) => {
  let printWin;
  try {
    const reportHtml = String(html || '');
    if (!reportHtml || Buffer.byteLength(reportHtml, 'utf8') > 10 * 1024 * 1024) {
      return { ok: false, error: 'Report content is empty or too large' };
    }
    printWin = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(reportHtml));
    await new Promise(r => setTimeout(r, 350));
    return await new Promise(resolve => {
      printWin.webContents.print({ printBackground: true }, (success, failureReason) => {
        resolve(success ? { ok: true } : { ok: false, error: failureReason || 'Printing failed' });
      });
    });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
  }
}));

// ── Close handshake ──
ipcMain.handle('app:flushComplete', trusted(() => {
  allowClose = true;
  if (win && !win.isDestroyed()) win.close();
}));
ipcMain.handle('app:cancelClose', trusted(() => {
  return { ok: true };
}));
ipcMain.handle('app:confirmSaveFailure', trusted(async (_e, error, action = 'close') => {
  const loggingOut = action === 'logout';
  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Unsaved changes',
    message: 'Some changes could not be saved.',
    detail: String(error || 'Unknown save error'),
    buttons: ['Retry', loggingOut ? 'Cancel logout' : 'Cancel close', loggingOut ? 'Log out without saving' : 'Close without saving'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return ['retry', 'cancel', 'discard'][result.response] || 'cancel';
}));

// ── Security status (read-only, not user-scoped — no authed() needed) ──
// Whether client credentials (Clients page) are actually being encrypted at
// rest this run — surfaced as a Settings banner when false (safeStorage
// unavailable, e.g. a locked-down environment with no OS keychain).
ipcMain.handle('security:credentialEncryptionStatus', trusted(() => ({ available: db.isCredentialEncryptionAvailable() })));
ipcMain.handle('security:copySecret', authed(async (_e, value) => {
  const secret = String(value || '');
  if (!secret || Buffer.byteLength(secret, 'utf8') > 16 * 1024) throw new Error('Invalid secret value');
  clearTimeout(copiedSecretTimer);
  copiedSecret = secret;   // before the write, so a clear in flight leaves it alone
  copiedSecretTimer = setTimeout(clearCopiedSecret, 30_000);
  await clipboard.writeText(secret);
  return { ok: true, clearsInSeconds: 30 };
}));

// ── Window controls ──
ipcMain.handle('window:setTitle', trusted((_e, title) => { if (win) win.setTitle(String(title || '').slice(0, 200)); }));
ipcMain.handle('shell:openExternal', authed((_e, url)  => {
  // Only ever hand off real web links to the OS — never file:, javascript:, etc.
  try {
    const u = new URL(String(url));
    if (u.protocol === 'http:' || u.protocol === 'https:') shell.openExternal(u.href);
  } catch { /* not a valid URL — ignore */ }
}));

// Dev convenience: load KEY=VALUE pairs from a local .env into process.env.
// Only in development — packaged builds ignore it so a stray .env can't alter a
// shipped app. Existing environment variables always win.
function loadDotEnv() {
  try {
    if (app.isPackaged) return;
    const file = path.join(__dirname, '.env');
    if (!fs.existsSync(file)) return;
    const re = /^\s*(\w+)\s*=\s*(.*)\s*$/;
    for (const line of fs.readFileSync(file, 'utf-8').split(/\r?\n/)) {
      const m = re.exec(line);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* non-critical */ }
}

// ── One-time data carry-over for the Office ONE rename ─────────────────────
// Electron derives the per-user data folder from package.json's `name`, so
// renaming that from `timesheet` to `office-one` also moves the directory it
// hands us. Without this, an existing install would boot into a brand-new empty
// folder while its real database, uploads and snapshots sat untouched in the old
// one — the app would look like a fresh install and the user's data would appear
// to be gone.
//
// The copy itself lives in db.carryOverLegacyUserData() — beside the entry list
// and the code that creates those directories, and reachable under plain Node so
// test/userdata-carryover-smoke.js can exercise it. This half is only the
// Electron-specific part: resolve the two paths and decide whether to try.
//
// Never throws: failing to carry the data over must not stop the app from
// booting, because the legacy folder is still intact and recoverable by hand.
const LEGACY_USER_DATA_DIRNAME = 'timesheet';

function migrateLegacyUserDataDir() {
  try {
    // The data directory is now always explicit — an env override or the
    // folder the user chose — never Electron's own name-derived userData
    // folder, so there is no sibling legacy folder to carry over from. Kept
    // (and still ordered before openConnection) in case that ever changes.
    if (dataDir) return;

    const currentDir = app.getPath('userData');
    const legacyDir  = path.join(path.dirname(currentDir), LEGACY_USER_DATA_DIRNAME);
    const result = db.carryOverLegacyUserData(currentDir, legacyDir);
    if (!result.ok) return;

    console.log(`[rebrand] carried ${result.copied.length} entr(ies) over from ${legacyDir} to ${currentDir}`);
    console.log('[rebrand] the legacy folder was left in place as a recovery point.');
  } catch (err) {
    console.error('[rebrand] could not carry the legacy data folder over:', err);
  }
}

// ── Choosing the data folder ─────────────────────────────────────────────────
// Runs only in setup mode (see `startup` at the top): on first launch, or when
// the saved folder has gone missing. Saves the choice and relaunches, so the
// next process sets userData before 'ready' — never switched mid-run.
//
// Dev-only: OFFICE_ONE_TEST_PICK_DIR stands in for every dialog here (the
// problem is logged, the folder is "picked") so the flow can be driven
// unattended. Packaged builds ignore it.
const testPickDir = !app.isPackaged ? (process.env.OFFICE_ONE_TEST_PICK_DIR || '') : '';

function describeStartupProblem({ problem, savedDir, error }) {
  if (problem === 'missing') {
    return { message: 'The data folder cannot be found.',
             detail: `Office ONE keeps its data in\n${savedDir}\n\nbut that folder is not there — the drive may be disconnected, or the folder was moved or deleted.` };
  }
  if (problem === 'no-database') {
    return { message: 'The data folder has no database in it.',
             detail: `Office ONE keeps its data in\n${savedDir}\n\nbut there is no ${dataLocation.DB_FILENAME} in it any more.` };
  }
  return { message: 'The saved data-folder setting cannot be read.',
           detail: `${locationFile}\n\n${error || ''}` };
}

async function pickDataFolder() {
  if (testPickDir) return testPickDir;
  // Offer the pre-move default as the starting point when it holds data, so an
  // existing install finds its folder in one click.
  const legacyDefault = path.join(app.getPath('appData'), 'office-one');
  const res = await dialog.showOpenDialog({
    title: 'Choose where Office ONE stores its data',
    buttonLabel: 'Use this folder',
    defaultPath: fs.existsSync(path.join(legacyDefault, dataLocation.DB_FILENAME)) ? legacyDefault : app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? '' : res.filePaths[0];
}

// Shows `message` and returns true for "Choose another folder", false for "Quit"
// (or whatever the caller's two buttons mean).
async function ask(type, message, detail, buttons) {
  if (testPickDir) { console.log(`[data-folder] ${message} ${detail.replace(/\s+/g, ' ')}`); return true; }
  const r = await dialog.showMessageBox({ type, title: 'Office ONE', message, detail, buttons, defaultId: 0, cancelId: 1, noLink: true });
  return r.response === 0;
}

async function runDataFolderSetup() {
  const intro = startup.problem
    ? { type: 'error', ...describeStartupProblem(startup), buttons: ['Choose another folder', 'Quit'] }
    : { type: 'info', message: 'Choose where Office ONE stores its data.',
        detail: 'Pick the folder that already holds your Office ONE data (it contains ' + dataLocation.DB_FILENAME +
                '), or an empty folder to start a new install.\n\nYou are asked once; the app restarts afterwards.',
        buttons: ['Choose folder', 'Quit'] };
  if (!await ask(intro.type, intro.message, intro.detail, intro.buttons)) { app.exit(0); return; }

  for (;;) {
    const dir = await pickDataFolder();
    if (!dir) { app.exit(0); return; }   // cancelled: nothing saved, nothing changed

    const folder = dataLocation.classifyFolder(dir);
    let createNew = false;
    if (folder.kind === 'existing') {
      if (!folder.hasKey && !await ask('warning', 'This folder has a database but no "Local State" file.',
        'Saved client passwords and secret keys were encrypted with the key in that file, so they will not be readable here. ' +
        'Copy "Local State" from the original data folder into this one first if you can.',
        ['Use it anyway', 'Choose another folder'])) continue;
    } else if (folder.kind === 'empty' || folder.kind === 'missing') {
      createNew = true;   // a new install: the next boot may create the database here, once
    } else {
      // Refuse a busy folder with no database — almost always a misclick on Documents or a drive root.
      await ask('warning', 'This folder is not empty and holds no Office ONE data.',
        `${dir}\n\nChoose the folder that contains ${dataLocation.DB_FILENAME}, or an empty folder for a new install.`,
        ['Choose another folder']);
      if (testPickDir) { app.exit(1); return; }   // the stand-in would pick the same folder forever
      continue;
    }

    if (createNew) fs.mkdirSync(dir, { recursive: true });
    dataLocation.writeLocation(locationFile, { dataDir: dir, createNew });
    console.log(`[data-folder] saved ${dir} (${createNew ? 'new install' : 'existing data'}) — relaunching`);
    app.relaunch();
    app.exit(0);
    return;
  }
}

app.whenReady().then(() => {
  // The data directory is resolved earlier, before the single-instance lock
  // request above — see that block's comment for why. In setup mode nothing
  // below runs: no database, no safeStorage, just the folder choice.
  if (startup.mode === 'setup') {
    runDataFolderSetup().catch((err) => { reportFatalMainProcessError('data-folder setup', err); app.exit(1); });
    return;
  }

  // Boot the data layer in three explicit, sequential steps: open the embedded
  // SQLite connection, bring the schema to the latest version via the versioned
  // migration runner, then run best-effort maintenance (backup rotation).
  try {
    // Wire up client-credential encryption (Milestone 2) BEFORE the DB opens/
    // migrates: migration 032's one-time encrypt pass needs the cipher already
    // configured. db.js never touches `electron` itself (it must stay
    // requireable under plain Node for the test/*.js smoke tests), so this is
    // the one and only place `safeStorage` is used — never exposed to the
    // renderer via preload.
    db.configureCredentialEncryption(safeStorage);
    if (!db.isCredentialEncryptionAvailable()) {
      console.warn('[security] safeStorage unavailable — saving client passwords and secret keys is blocked.');
    }
    // Must run before the connection opens: it is what puts an existing
    // database under the post-rebrand userData path in the first place.
    migrateLegacyUserDataDir();
    db.openConnection(app.getPath('userData'));
    // Path verification (Phase 1): confirm the project-files root shares the same
    // userData root as the live DB BEFORE any file is ever written. Logged once at
    // boot so the resolved locations can be eyeballed against the real data folder.
    console.log('[paths] userData dir     :', app.getPath('userData'));
    console.log('[paths] database file    :', db.dbPath());
    console.log('[paths] project files root:', db.projectsRootDir());
    db.applyMigrations();
    // A new install's one allowed database creation has happened; from now on
    // an empty saved folder is an error, not another fresh start.
    if (startup.mode === 'saved' && startup.createNew) {
      dataLocation.writeLocation(locationFile, { dataDir, createNew: false });
    }
    const maintenance = db.runMaintenance();
    createWindow();
    if (maintenance?.backup?.ok === false) {
      dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Automatic backup failed',
        message: 'The app opened, but its launch backup could not be created.',
        detail: maintenance.backup.error || 'Check the data-folder permissions and available disk space.',
      });
    }
  } catch (err) {
    // A failed DB open (locked, corrupt, permissions) must not leave the user
    // with an invisible, windowless process — surface it and exit.
    dialog.showErrorBox(
      'Office ONE — database error',
      'The data store could not be opened, so the app cannot start.\n\n' +
      String(err?.message || err) +
      '\n\nYour data folder:\n' + app.getPath('userData')
    );
    app.quit();
    return;
  }
});
app.on('window-all-closed', async () => {
  db.close();   // checkpoint WAL + close handle cleanly
  // Quitting before the async read returns would leave the secret behind; the
  // cap keeps a clipboard held by another program from blocking the exit.
  await Promise.race([clearCopiedSecret(), new Promise(resolve => setTimeout(resolve, 1000))]);
  if (process.platform !== 'darwin') app.quit();
});
