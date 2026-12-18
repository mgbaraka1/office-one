// Renderer-facing API façade. Each `window.api.*` method invokes a scoped IPC
// channel (`domain:action`) handled in main.js. The façade method names are kept
// stable (JS identifiers); the wire-level channel strings are the scoped names.
// Request/response shapes are documented in ipc-types.js.
const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // ── Authentication ──
  /** @returns {Promise<import('./ipc-types').AuthStatus>} */
  authStatus:      ()                 => ipcRenderer.invoke('auth:status'),
  /** @returns {Promise<import('./ipc-types').AuthResult>} */
  authSetup:       (username, pass)   => ipcRenderer.invoke('auth:setup', username, pass),
  /** @returns {Promise<import('./ipc-types').AuthResult>} */
  authLogin:       (username, pass)   => ipcRenderer.invoke('auth:login', username, pass),
  authLogout:      ()                 => ipcRenderer.invoke('auth:logout'),
  /** @returns {Promise<import('./ipc-types').ManagedUser[]>} */
  authListUsers:   ()                 => ipcRenderer.invoke('auth:listUsers'),
  authAddUser:     (username, pass, isAdmin = false, nameEn = '', nameAr = '') => ipcRenderer.invoke('auth:addUser', username, pass, isAdmin, nameEn, nameAr),
  /** @returns {Promise<import('./ipc-types').AuthResult>} */
  authUpdateUser:  (id, data)         => ipcRenderer.invoke('auth:updateUser', id, data),

  // ── App metadata ──
  /** @returns {Promise<string>} */
  appVersion:      ()                 => ipcRenderer.invoke('app:version'),
  releaseNotes:    ()                 => ipcRenderer.invoke('app:release-notes'),

  // ── Days ──
  // NB: day:save / day:get were retired in Phase C2 — the Timesheet now persists
  // work sessions granularly through tasks:* / worklogs:*. listDays/loadDaysRange
  // remain (calendar marks + range reads).
  /** @returns {Promise<string[]>} */
  listDays:       ()              => ipcRenderer.invoke('days:list'),
  /** @returns {Promise<import('./ipc-types').DayInRange[]>} */
  loadDaysRange:  (from, to)      => ipcRenderer.invoke('days:range', from, to),

  // ── Companies / Systems / Work natures (read-only views over tasks + work_logs) ──
  /** @returns {Promise<import('./ipc-types').CategoryValue[]>} */
  listCompanies:  ()        => ipcRenderer.invoke('companies:list'),
  /** @returns {Promise<import('./ipc-types').CategoryEntry[]>} */
  companyEntries: (name)    => ipcRenderer.invoke('companies:entries', name),
  /** @returns {Promise<import('./ipc-types').CategoryValue[]>} */
  listSystems:    ()        => ipcRenderer.invoke('systems:list'),
  /** @returns {Promise<import('./ipc-types').CategoryEntry[]>} */
  systemEntries:  (name)    => ipcRenderer.invoke('systems:entries', name),
  /** @returns {Promise<import('./ipc-types').CategoryValue[]>} */
  listNatures:    ()        => ipcRenderer.invoke('natures:list'),
  /** @returns {Promise<import('./ipc-types').CategoryEntry[]>} */
  natureEntries:  (name)    => ipcRenderer.invoke('natures:entries', name),

  // ── Analytics (aggregated in SQL) ──
  /** @returns {Promise<import('./ipc-types').AnalyticsSummary>} */
  loadAnalytics:  (from, to, spanFrom, spanTo) => ipcRenderer.invoke('analytics:summary', from, to, spanFrom, spanTo),
  /** @returns {Promise<import('./ipc-types').OverviewStats>} */
  loadOverviewStats: (today, monthStart)       => ipcRenderer.invoke('analytics:overview', today, monthStart),
  /** @returns {Promise<import('./ipc-types').AttentionItem[]>} */
  getAttentionItems: ()                        => ipcRenderer.invoke('attention:list'),
  getRecentActivity: ()                        => ipcRenderer.invoke('activity:list'),

  // ── Lookups (normalized catalog — shared app config) ──
  /** @returns {Promise<import('./ipc-types').Lookups>} */
  loadLookups:    ()              => ipcRenderer.invoke('lookups:get'),
  saveLookups:    (data)          => ipcRenderer.invoke('lookups:save', data),

  // ── Subscriptions ──
  /** @returns {Promise<import('./ipc-types').SubscriptionsPayload>} */
  loadSubscriptions: ()           => ipcRenderer.invoke('subscriptions:list'),
  saveSubscriptions: (data)       => ipcRenderer.invoke('subscriptions:save', data),

  // ── Tasks (two-level model — standalone, date-independent unit of work) ──
  // A task with zero work_logs is a "not yet started" task, created only through
  // Projects (which requires a project link) since there's no day-agnostic browse
  // page for it anymore.
  /** @returns {Promise<import('./ipc-types').Task[]>} */
  listTasks:      ()              => ipcRenderer.invoke('tasks:list'),
  /** Lightweight — no nested workLogs (Milestone 7). @returns {Promise<import('./ipc-types').Task[]>} */
  getTasksIndex:  ()              => ipcRenderer.invoke('tasks:index'),
  searchWorkspace: (query, limit = 30) => ipcRenderer.invoke('search:workspace', query, limit),
  /** @returns {Promise<import('./ipc-types').Task|null>} */
  getTask:        (id)            => ipcRenderer.invoke('tasks:get', id),
  getTaskHistory: (id)            => ipcRenderer.invoke('tasks:history', id),
  /** @returns {Promise<import('./ipc-types').Task>} */
  createTask:     (data)          => ipcRenderer.invoke('tasks:create', data),
  /** @returns {Promise<import('./ipc-types').Task|null>} */
  updateTask:     (id, data)      => ipcRenderer.invoke('tasks:update', id, data),
  /** Metadata-only (name/status/company/system/source) — never touches project/department links. Use from the Timesheet instead of updateTask. @returns {Promise<import('./ipc-types').Task|null>} */
  updateTaskMeta: (id, data)      => ipcRenderer.invoke('tasks:update-meta', id, data),
  deleteTask:     (id)            => ipcRenderer.invoke('tasks:delete', id),
  /** Move every session from sourceId onto targetId, then delete sourceId. @returns {Promise<import('./ipc-types').TaskMergeResult>} */
  mergeTasks:     (sourceId, targetId) => ipcRenderer.invoke('tasks:merge', sourceId, targetId),

  // ── Task Sources (structured source list — a task can carry any number) ──
  /** @returns {Promise<import('./ipc-types').TaskSource|null>} */
  createTaskSource: (taskId, data) => ipcRenderer.invoke('tasks:source-create', taskId, data),
  /** @returns {Promise<import('./ipc-types').TaskSource|null>} */
  updateTaskSource: (id, data)     => ipcRenderer.invoke('tasks:source-update', id, data),
  /** @returns {Promise<{ok: boolean}>} */
  deleteTaskSource: (id)           => ipcRenderer.invoke('tasks:source-delete', id),

  // ── Work logs (v2 — dated work sessions belonging to a task) ──
  /** @returns {Promise<import('./ipc-types').WorkLogOnDate[]>} */
  workLogsByDate: (date)          => ipcRenderer.invoke('worklogs:byDate', date),
  /** @returns {Promise<import('./ipc-types').WorkLogMutationResult>} */
  addWorkLog:     (taskId, data)  => ipcRenderer.invoke('worklogs:add', taskId, data),
  /** @returns {Promise<import('./ipc-types').WorkLogMutationResult>} */
  updateWorkLog:  (id, data)      => ipcRenderer.invoke('worklogs:update', id, data),
  /** Reassign a work log to a different task. @returns {Promise<import('./ipc-types').WorkLogMoveResult>} */
  moveWorkLog:    (id, taskId)    => ipcRenderer.invoke('worklogs:move', id, taskId),
  /** @returns {Promise<import('./ipc-types').WorkLogMutationResult>} */
  deleteWorkLog:  (id)            => ipcRenderer.invoke('worklogs:delete', id),
  /** Read-only, newest first. @returns {Promise<import('./ipc-types').WorkLogHistoryEntry[]>} */
  getWorkLogHistory: (id)         => ipcRenderer.invoke('worklogs:history', id),
  /** Per-date employee name (days metadata) — non-destructive; no work sessions touched. */
  setDayName:     (date, name)    => ipcRenderer.invoke('day:setName', date, name),
  /** @returns {Promise<string>} */
  getDayName:     (date)          => ipcRenderer.invoke('day:getName', date),

  // ── Projects (container for tasks + tracked documents) ──
  /** @returns {Promise<import('./ipc-types').Project>} */
  createProject:  (data)          => ipcRenderer.invoke('projects:create', data),
  /** @returns {Promise<import('./ipc-types').ProjectListItem[]>} */
  listProjects:   ()              => ipcRenderer.invoke('projects:list'),
  /** @returns {Promise<import('./ipc-types').Project|null>} */
  getProject:     (id)            => ipcRenderer.invoke('projects:get', id),
  /** @returns {Promise<import('./ipc-types').Project|null>} */
  updateProject:  (id, data)      => ipcRenderer.invoke('projects:update', id, data),
  deleteProject:  (id)            => ipcRenderer.invoke('projects:delete', id),
  linkProjectTask:   (projectId, taskId) => ipcRenderer.invoke('projects:link-task', projectId, taskId),
  unlinkProjectTask: (taskId)            => ipcRenderer.invoke('projects:unlink-task', taskId),
  /** @returns {Promise<import('./ipc-types').Task[]>} */
  listLinkableTasks: ()           => ipcRenderer.invoke('projects:linkable-tasks'),

  // ── Departments — DEPARTMENT lookup category, no profile/CRUD ──
  /** @returns {Promise<import('./ipc-types').DepartmentListItem[]>} */
  listDepartments:  ()               => ipcRenderer.invoke('departments:list'),
  /** @returns {Promise<import('./ipc-types').Department|null>} */
  getDepartment:    (id)             => ipcRenderer.invoke('departments:get', id),

  // ── Internal tasks (separate INTERNAL domain) ──
  // The internal-domain counterpart of the Tasks block above; a task moves
  // between domains only via the convert-* calls, never a link/unlink pair.
  /** @returns {Promise<import('./ipc-types').Task[]>} */
  listInternalTasks: ()              => ipcRenderer.invoke('internal:list'),
  /** @returns {Promise<import('./ipc-types').Task>} */
  createInternalTask: (data)         => ipcRenderer.invoke('internal:create', data),
  /** @returns {Promise<import('./ipc-types').Task|null>} */
  updateInternalTask: (id, data)     => ipcRenderer.invoke('internal:update', id, data),
  deleteInternalTask: (id)           => ipcRenderer.invoke('internal:delete', id),
  /** @returns {Promise<{ok: boolean, error?: string, task?: import('./ipc-types').Task}>} */
  convertTaskToInternal: (id, data)  => ipcRenderer.invoke('tasks:convert-to-internal', id, data),
  /** @returns {Promise<{ok: boolean, error?: string, task?: import('./ipc-types').Task}>} */
  convertTaskToClient:   (id, data)  => ipcRenderer.invoke('internal:convert-to-client', id, data),

  // ── Project file folder (delete / undo) ──
  purgeProjectFiles:       (projectId)               => ipcRenderer.invoke('projects:purge-files', projectId),
  restoreProjectFiles:     (oldId, newId)            => ipcRenderer.invoke('projects:restore-files', oldId, newId),

  // ── Company Documents (standalone card-per-document module) ──
  /** @returns {Promise<import('./ipc-types').CompanyDocument[]>} */
  listCompanyDocuments:  ()          => ipcRenderer.invoke('companydocs:list'),
  /** @returns {Promise<import('./ipc-types').CompanyDocument>} */
  createCompanyDocument: (data)      => ipcRenderer.invoke('companydocs:create', data),
  /** @returns {Promise<import('./ipc-types').CompanyDocument|null>} */
  updateCompanyDocument: (id, data)  => ipcRenderer.invoke('companydocs:update', id, data),
  deleteCompanyDocument: (id)        => ipcRenderer.invoke('companydocs:delete', id),
  /** @returns {Promise<import('./ipc-types').CompanyDocFileResult>} */
  uploadCompanyDocument:   (id) => ipcRenderer.invoke('companydocs:upload-document', id),
  // Takes the dropped File itself; its disk path is resolved here, as for
  // uploadKnowledgeFile, so the page never names a path.
  /** @returns {Promise<import('./ipc-types').CompanyDocFileResult>} */
  uploadCompanyDocumentFile: (id, file) => {
    let filePath = '';
    try { filePath = webUtils.getPathForFile(file); } catch { /* not a real File */ }
    if (!filePath) return Promise.resolve({ ok: false, error: 'Drop a file saved on this computer' });
    return ipcRenderer.invoke('companydocs:upload-file', id, filePath);
  },
  /** @returns {Promise<import('./ipc-types').FileResult>} */
  downloadCompanyDocument: (id) => ipcRenderer.invoke('companydocs:download-document', id),
  /** Saves the chosen cards' files into one ZIP: entries are { id, dirs?, name? }. */
  downloadCompanyDocumentsZip: (entries, name) => ipcRenderer.invoke('companydocs:download-zip', entries, name),
  openCompanyDocument:     (id) => ipcRenderer.invoke('companydocs:open-document', id),
  /** @returns {Promise<import('./ipc-types').CompanyDocFileResult>} */
  removeCompanyDocument:   (id) => ipcRenderer.invoke('companydocs:remove-document', id),
  restoreRemovedCompanyDocument: (id, fileMeta) => ipcRenderer.invoke('companydocs:restore-document', id, fileMeta),
  purgeCompanyDocumentFile: (id, relPath) => ipcRenderer.invoke('companydocs:purge-document-file', id, relPath),
  purgeCompanyDocumentFiles: (id)                    => ipcRenderer.invoke('companydocs:purge-files', id),
  restoreCompanyDocumentFile: (oldId, newId, fileMeta) => ipcRenderer.invoke('companydocs:restore-file', oldId, newId, fileMeta),
  // ── Templates (Company Document cards of kind TEMPLATE; the rest go through the companydocs calls) ──
  /** @returns {Promise<import('./ipc-types').CompanyDocument[]>} */
  listTemplates:  ()     => ipcRenderer.invoke('templates:list'),
  /** @returns {Promise<import('./ipc-types').CompanyDocument>} */
  createTemplate: (data) => ipcRenderer.invoke('templates:create', data),
  /** @returns {Promise<import('./ipc-types').CompanyDocFileResult>} */
  uploadTemplate: (id)   => ipcRenderer.invoke('templates:upload-document', id),

  // ── Knowledge Hub ──
  listKnowledgeItems:   ()              => ipcRenderer.invoke('knowledge:list'),
  getKnowledgeItem:     (id)            => ipcRenderer.invoke('knowledge:get', id),
  createKnowledgeItem:  (data)          => ipcRenderer.invoke('knowledge:create', data),
  updateKnowledgeItem:  (id, data)      => ipcRenderer.invoke('knowledge:update', id, data),
  relinkKnowledgeProject: (projectId, ids) => ipcRenderer.invoke('knowledge:relink-project', projectId, ids),
  deleteKnowledgeItem:  (id)            => ipcRenderer.invoke('knowledge:delete', id),
  restoreKnowledgeItem: (oldId, snapshot) => ipcRenderer.invoke('knowledge:restore', oldId, snapshot),
  listKnowledgeGroups:         ()             => ipcRenderer.invoke('knowledge:groups-list'),
  createKnowledgeGroup:        (data)         => ipcRenderer.invoke('knowledge:group-create', data),
  updateKnowledgeGroup:        (id, data)     => ipcRenderer.invoke('knowledge:group-update', id, data),
  deleteKnowledgeGroup:        (id)           => ipcRenderer.invoke('knowledge:group-delete', id),
  // Takes the File itself (dropped or picked). Its disk path is resolved here,
  // so the page can hand over a file but can never name an arbitrary path.
  uploadKnowledgeFile: (itemId, file, meta) => {
    let filePath = '';
    try { filePath = webUtils.getPathForFile(file); } catch { /* not a real File */ }
    if (!filePath) return Promise.resolve({ ok: false, error: 'Drop or choose a file saved on this computer' });
    return ipcRenderer.invoke('knowledge:upload-file', itemId, filePath, meta);
  },
  // Only the name of the folder a picked/dropped file sits in ("Gizmos"), never
  // its path: the Markdown import offers it as a tag.
  fileFolderName: (file) => {
    let filePath = '';
    try { filePath = webUtils.getPathForFile(file); } catch { /* not a real File */ }
    const parts = String(filePath || '').split(/[\\/]+/).filter(Boolean);
    return parts.length >= 2 && !/:$/.test(parts[parts.length - 2]) ? parts[parts.length - 2] : '';
  },
  downloadKnowledgeAttachment: (attachmentId) => ipcRenderer.invoke('knowledge:download-attachment', attachmentId),
  downloadKnowledgeZip: (entries, name) => ipcRenderer.invoke('knowledge:download-zip', entries, name),
  openKnowledgeAttachment:     (attachmentId) => ipcRenderer.invoke('knowledge:open-attachment', attachmentId),
  removeKnowledgeAttachment:   (attachmentId) => ipcRenderer.invoke('knowledge:remove-attachment', attachmentId),
  restoreKnowledgeAttachment:  (itemId, fileMeta) => ipcRenderer.invoke('knowledge:restore-attachment', itemId, fileMeta),
  purgeKnowledgeAttachment:    (itemId, relPath) => ipcRenderer.invoke('knowledge:purge-attachment', itemId, relPath),
  updateKnowledgeAttachmentNote: (attachmentId, note) => ipcRenderer.invoke('knowledge:update-attachment-note', attachmentId, note),
  purgeKnowledgeFiles:         (itemId) => ipcRenderer.invoke('knowledge:purge-files', itemId),
  // ── Code Notes ──
  importCodeNotes:        (entries) => ipcRenderer.invoke('knowledge:import-code-notes', entries),
  undoCodeNoteImport:     (token)   => ipcRenderer.invoke('knowledge:undo-code-note-import', token),
  forgetCodeNoteImport:   (token)   => ipcRenderer.invoke('knowledge:forget-code-note-import', token),
  codeNoteSuggestions:    (itemId)  => ipcRenderer.invoke('knowledge:code-note-suggestions', itemId),
  exportKnowledgeMarkdown: (id)     => ipcRenderer.invoke('knowledge:export-markdown', id),

  // Project & Finance (Offers & CRs)
  listPfmItems:       (filters)          => ipcRenderer.invoke('pfm:list', filters),
  getPfmItem:         (id)               => ipcRenderer.invoke('pfm:get', id),
  createPfmItem:      (data)             => ipcRenderer.invoke('pfm:create', data),
  updatePfmItem:      (id, data)         => ipcRenderer.invoke('pfm:update', id, data),
  setPfmStatus:       (id, data)         => ipcRenderer.invoke('pfm:set-status', id, data),
  savePfmStage:       (id, data)         => ipcRenderer.invoke('pfm:save-stage', id, data),
  archivePfmItem:     (id)               => ipcRenderer.invoke('pfm:archive', id),
  unarchivePfmItem:   (id)               => ipcRenderer.invoke('pfm:unarchive', id),
  deletePfmItem:      (id)               => ipcRenderer.invoke('pfm:delete', id),
  restorePfmItem:     (id)               => ipcRenderer.invoke('pfm:restore', id),
  purgePfmItem:       (id)               => ipcRenderer.invoke('pfm:purge', id),
  listInfrastructure:         ()         => ipcRenderer.invoke('infrastructure:list'),
  createInfrastructureEntry:  (data)     => ipcRenderer.invoke('infrastructure:create', data),
  updateInfrastructureEntry:  (id, data) => ipcRenderer.invoke('infrastructure:update', id, data),
  deleteInfrastructureEntry:  (id)       => ipcRenderer.invoke('infrastructure:delete', id),
  restoreInfrastructureEntry: (id)       => ipcRenderer.invoke('infrastructure:restore', id),
  purgeInfrastructureEntry:   (id)       => ipcRenderer.invoke('infrastructure:purge', id),
  getPfmHistory:      (id)               => ipcRenderer.invoke('pfm:history', id),
  listPfmMemberNames: ()                 => ipcRenderer.invoke('pfm:member-names'),
  createPfmVersion:   (itemId, data)     => ipcRenderer.invoke('pfm:version-create', itemId, data),
  updatePfmVersion:   (versionId, data)  => ipcRenderer.invoke('pfm:version-update', versionId, data),
  deletePfmVersion:   (versionId)        => ipcRenderer.invoke('pfm:version-delete', versionId),
  restorePfmVersion:  (versionId)        => ipcRenderer.invoke('pfm:version-restore', versionId),
  purgePfmVersion:    (versionId)        => ipcRenderer.invoke('pfm:version-purge', versionId),
  addPfmFiles:        (versionId)        => ipcRenderer.invoke('pfm:files-add', versionId),
  openPfmFile:        (fileId)           => ipcRenderer.invoke('pfm:file-open', fileId),
  removePfmFile:      (fileId)           => ipcRenderer.invoke('pfm:file-remove', fileId),
  restorePfmFile:     (fileId)           => ipcRenderer.invoke('pfm:file-restore', fileId),
  purgePfmFile:       (fileId)           => ipcRenderer.invoke('pfm:file-purge', fileId),
  addPfmStageFiles:   (itemId, status)   => ipcRenderer.invoke('pfm:stage-files-add', itemId, status),
  openPfmStageFile:   (fileId)           => ipcRenderer.invoke('pfm:stage-file-open', fileId),
  removePfmStageFile: (fileId)           => ipcRenderer.invoke('pfm:stage-file-remove', fileId),
  restorePfmStageFile: (fileId)          => ipcRenderer.invoke('pfm:stage-file-restore', fileId),
  purgePfmStageFile:  (fileId)           => ipcRenderer.invoke('pfm:stage-file-purge', fileId),
  relinkPfmProject:   (projectId, ids)   => ipcRenderer.invoke('pfm:relink-project', projectId, ids),
  exportPfmExcel:     (data, name)       => ipcRenderer.invoke('pfm:export-xlsx', data, name),
  exportPfmZip:       (data, ids, name)  => ipcRenderer.invoke('pfm:export-zip', data, ids, name),

  // ── Outsource (resources + hourly rate history; see ipc-types OutsResource) ──
  /** @returns {Promise<import('./ipc-types').OutsResource[]>} */
  listOutsResources:   (filters)         => ipcRenderer.invoke('outs:list', filters),
  /** @returns {Promise<import('./ipc-types').OutsResource|null>} */
  getOutsResource:     (id)              => ipcRenderer.invoke('outs:get', id),
  /** @returns {Promise<import('./ipc-types').OutsWriteResult>} */
  createOutsResource:  (data)            => ipcRenderer.invoke('outs:create', data),
  updateOutsResource:  (id, data)        => ipcRenderer.invoke('outs:update', id, data),
  setOutsResourceActive: (id, active)    => ipcRenderer.invoke('outs:set-active', id, active),
  deleteOutsResource:  (id)              => ipcRenderer.invoke('outs:delete', id),
  restoreOutsResource: (id)              => ipcRenderer.invoke('outs:restore', id),
  purgeOutsResource:   (id)              => ipcRenderer.invoke('outs:purge', id),
  /** @returns {Promise<import('./ipc-types').OutsHistoryEntry[]>} */
  getOutsHistory:      (id)              => ipcRenderer.invoke('outs:history', id),
  addOutsRate:         (id, data)        => ipcRenderer.invoke('outs:rate-add', id, data),
  updateOutsRate:      (rateId, data)    => ipcRenderer.invoke('outs:rate-update', rateId, data),
  deleteOutsRate:      (rateId)          => ipcRenderer.invoke('outs:rate-delete', rateId),
  restoreOutsRate:     (rateId)          => ipcRenderer.invoke('outs:rate-restore', rateId),
  purgeOutsRate:       (rateId)          => ipcRenderer.invoke('outs:rate-purge', rateId),
  /** @returns {Promise<import('./ipc-types').OutsEntryList>} */
  listOutsEntries:     (id, filters)     => ipcRenderer.invoke('outs:entries', id, filters),
  /** @returns {Promise<import('./ipc-types').OutsEntryWriteResult>} */
  createOutsEntry:     (projectId, data) => ipcRenderer.invoke('outs:entry-create', projectId, data),
  updateOutsEntry:     (entryId, data)   => ipcRenderer.invoke('outs:entry-update', entryId, data),
  deleteOutsEntry:     (entryId)         => ipcRenderer.invoke('outs:entry-delete', entryId),
  restoreOutsEntry:    (entryId)         => ipcRenderer.invoke('outs:entry-restore', entryId),
  purgeOutsEntry:      (entryId)         => ipcRenderer.invoke('outs:entry-purge', entryId),
  /** @returns {Promise<import('./ipc-types').OutsProject[]>} */
  listOutsProjects:    (id, filters)     => ipcRenderer.invoke('outs:projects', id, filters),
  getOutsProject:      (projectId)       => ipcRenderer.invoke('outs:project-get', projectId),
  createOutsProject:   (id, data)        => ipcRenderer.invoke('outs:project-create', id, data),
  updateOutsProject:   (projectId, data) => ipcRenderer.invoke('outs:project-update', projectId, data),
  setOutsProjectActive: (projectId, active) => ipcRenderer.invoke('outs:project-set-active', projectId, active),
  deleteOutsProject:   (projectId)       => ipcRenderer.invoke('outs:project-delete', projectId),
  restoreOutsProject:  (projectId)       => ipcRenderer.invoke('outs:project-restore', projectId),
  purgeOutsProject:    (projectId)       => ipcRenderer.invoke('outs:project-purge', projectId),
  /** @returns {Promise<import('./ipc-types').OutsStatement[]>} */
  listOutsStatements:  (id)              => ipcRenderer.invoke('outs:statements', id),
  /** @returns {Promise<import('./ipc-types').OutsStatement|null>} */
  getOutsStatement:    (statementId)     => ipcRenderer.invoke('outs:statement-get', statementId),
  createOutsStatement: (id, data)        => ipcRenderer.invoke('outs:statement-create', id, data),
  updateOutsStatement: (statementId, data) => ipcRenderer.invoke('outs:statement-update', statementId, data),
  issueOutsStatement:  (statementId)     => ipcRenderer.invoke('outs:statement-issue', statementId),
  markOutsStatementPaid: (statementId, data) => ipcRenderer.invoke('outs:statement-paid', statementId, data),
  markOutsStatementUnpaid: (statementId) => ipcRenderer.invoke('outs:statement-unpaid', statementId),
  cancelOutsStatement: (statementId)     => ipcRenderer.invoke('outs:statement-cancel', statementId),
  deleteOutsStatement: (statementId)     => ipcRenderer.invoke('outs:statement-delete', statementId),
  restoreOutsStatement: (statementId)    => ipcRenderer.invoke('outs:statement-restore', statementId),
  purgeOutsStatement:  (statementId)     => ipcRenderer.invoke('outs:statement-purge', statementId),
  /** @returns {Promise<{people:number, totals:{currency:string, unpaidMinor:number, issuedMinor:number, unbilledMinor:number}[]}>} */
  getOutsUnpaidSummary: ()               => ipcRenderer.invoke('outs:unpaid-summary'),
  exportOutsStatementExcel: (data, name) => ipcRenderer.invoke('outs:export-xlsx', data, name),

  // ── Clients (Auth + Server Information + Databases per COMPANY lookup) ──
  /** @returns {Promise<import('./ipc-types').ClientListItem[]>} */
  listClients: (includeArchived)      => ipcRenderer.invoke('clients:list', includeArchived),
  /** @returns {Promise<import('./ipc-types').Client|null>} */
  getClient:   (companyId)            => ipcRenderer.invoke('clients:get', companyId),
  getClientSystemWeb: ()               => ipcRenderer.invoke('clients:system-web'),
  // Roster CRUD. `renameClient` takes names only; a code changes only through
  // `changeClientCode`, which refuses a code another client already uses.
  /** @returns {Promise<import('./ipc-types').ClientWriteResult>} */
  createClient: (data)                => ipcRenderer.invoke('clients:create', data),
  /** @returns {Promise<import('./ipc-types').ClientWriteResult>} */
  renameClient: (companyId, data)     => ipcRenderer.invoke('clients:rename', companyId, data),
  /** @returns {Promise<import('./ipc-types').ClientWriteResult>} */
  changeClientCode: (companyId, code) => ipcRenderer.invoke('clients:change-code', companyId, code),
  /** @returns {Promise<import('./ipc-types').ClientWriteResult>} */
  setClientActive: (companyId, isActive) => ipcRenderer.invoke('clients:set-active', companyId, isActive),
  /** @returns {Promise<{ok: boolean, count?: number, error?: string}>} */
  getClientLinkCount: (companyId) => ipcRenderer.invoke('clients:link-count', companyId),
  /** @returns {Promise<{ok: boolean, error?: string}>} */
  deleteClient: (companyId) => ipcRenderer.invoke('clients:delete', companyId),
  /** @returns {Promise<import('./ipc-types').ClientWriteResult>} */
  restoreDeletedClient: (companyId) => ipcRenderer.invoke('clients:restore-deleted', companyId),
  /** @returns {Promise<{ok: boolean, error?: string}>} */
  reorderClients: (orderedIds)        => ipcRenderer.invoke('clients:reorder', orderedIds),
  createClientVpn: (companyId, data)  => ipcRenderer.invoke('clients:vpn-create', companyId, data),
  updateClientVpn: (id, data)         => ipcRenderer.invoke('clients:vpn-update', id, data),
  deleteClientVpn: (id)               => ipcRenderer.invoke('clients:vpn-delete', id),
  createClientServer: (companyId, data) => ipcRenderer.invoke('clients:server-create', companyId, data),
  updateClientServer: (id, data)        => ipcRenderer.invoke('clients:server-update', id, data),
  deleteClientServer: (id)              => ipcRenderer.invoke('clients:server-delete', id),
  createClientDatabase: (serverId, data) => ipcRenderer.invoke('clients:database-create', serverId, data),
  updateClientDatabase: (id, data)       => ipcRenderer.invoke('clients:database-update', id, data),
  deleteClientDatabase: (id)             => ipcRenderer.invoke('clients:database-delete', id),
  renameClientServerSystemGroup: (companyId, oldName, newName) => ipcRenderer.invoke('clients:server-rename-group', companyId, oldName, newName),
  assignClientServerGroup: (companyId, recordIds, groupName) => ipcRenderer.invoke('clients:server-assign-group', companyId, recordIds, groupName),
  createClientInternalSystem: (companyId, data) => ipcRenderer.invoke('clients:internal-create', companyId, data),
  updateClientInternalSystem: (id, data)        => ipcRenderer.invoke('clients:internal-update', id, data),
  deleteClientInternalSystem: (id)              => ipcRenderer.invoke('clients:internal-delete', id),
  renameClientInternalSystemGroup: (companyId, oldName, newName) => ipcRenderer.invoke('clients:internal-rename-group', companyId, oldName, newName),
  assignClientInternalGroup: (companyId, recordIds, groupName) => ipcRenderer.invoke('clients:internal-assign-group', companyId, recordIds, groupName),
  /** @returns {Promise<import('./ipc-types').ClientFieldHistoryEntry[]>} */
  getClientFieldHistory: (recordType, recordId) => ipcRenderer.invoke('clients:field-history', recordType, recordId),
  getCompanyProfile: (companyId) => ipcRenderer.invoke('clients:profile-get', companyId),
  saveCompanyProfile: (companyId, data) => ipcRenderer.invoke('clients:profile-save', companyId, data),
  getCompanyProfileHistory: (companyId) => ipcRenderer.invoke('clients:profile-history', companyId),
  getLookupCodeHistory: (lookupId) => ipcRenderer.invoke('lookups:history', lookupId),

  // ── UI state (Milestone 11) ──
  /** @returns {Promise<import('./ipc-types').UiState>} */
  getUiState:        ()           => ipcRenderer.invoke('ui:getState'),
  /** @returns {Promise<{ok: boolean}>} */
  saveUiState:       (state)      => ipcRenderer.invoke('ui:setState', state),

  // ── Knowledge Hub editor recovery draft (kept out of ui_state — see db.js) ──
  getKnowledgeDraft:   ()      => ipcRenderer.invoke('ui:getKnowledgeDraft'),
  saveKnowledgeDraft:  (draft) => ipcRenderer.invoke('ui:saveKnowledgeDraft', draft),
  clearKnowledgeDraft: ()      => ipcRenderer.invoke('ui:clearKnowledgeDraft'),

  // ── Per-account UI preferences (theme/density/canvas/motion/sidebar/timesheet view) ──
  getPreferences:  ()          => ipcRenderer.invoke('preferences:get'),
  setPreference:   (key, val)  => ipcRenderer.invoke('preferences:set', key, val),
  // Whole-window zoom for the Workspace View "Scale" choice; clamped so a bad
  // value can never make the window unusable.
  setZoomFactor:   (factor)    => { const n = Number(factor); if (n >= 0.5 && n <= 2) webFrame.setZoomFactor(n); },

  // ── Backup / reports / window / shell ──
  /** @returns {Promise<import('./ipc-types').FileResult>} */
  backupDatabase:    ()           => ipcRenderer.invoke('db:backup'),
  /** @returns {Promise<import('./ipc-types').BackupFileInfo[]>} */
  listBackups:       ()           => ipcRenderer.invoke('maintenance:listBackups'),
  /** Restores the live DB from a backups/ file, then relaunches the app. @returns {Promise<{ok: boolean, error?: string}>} */
  restoreBackup:     (filename)   => ipcRenderer.invoke('maintenance:restoreBackup', filename),
  /** @returns {Promise<import('./ipc-types').IntegrityCheckResult>} */
  checkIntegrity:    ()           => ipcRenderer.invoke('maintenance:integrityCheck'),
  getSystemDiagnostics: ()        => ipcRenderer.invoke('maintenance:diagnostics'),
  /** @returns {Promise<import('./ipc-types').LookupDuplicateGroup[]>} */
  getLookupDuplicates: ()         => ipcRenderer.invoke('maintenance:lookupDuplicates'),
  /** @returns {Promise<{ok: boolean, error?: string}>} */
  mergeLookups:      (category, targetId, sourceId) => ipcRenderer.invoke('maintenance:mergeLookups', category, targetId, sourceId),
  /** @returns {Promise<import('./ipc-types').OrphanSweepReport>} */
  getOrphanSweepReport: ()        => ipcRenderer.invoke('maintenance:orphanSweepReport'),
  /**
   * @param {string} [passphrase] Makes the bundle portable across machines by
   *   re-wrapping its credentials under a passphrase-derived key. Omit for a
   *   same-machine backup.
   * @returns {Promise<import('./ipc-types').FullBackupResult>}
   */
  fullBackup:        (passphrase) => ipcRenderer.invoke('maintenance:fullBackup', passphrase),
  /** Opens a native folder picker and validates the selected full-backup bundle. */
  selectFullBackup:  ()           => ipcRenderer.invoke('maintenance:selectFullBackup'),
  /**
   * Restores the last main-process-validated full-backup bundle, then relaunches
   * the app. `passphrase` unlocks a portable bundle; a wrong one is refused
   * before anything is changed, and the selection survives so it can be retried.
   * @param {string} [passphrase]
   */
  restoreSelectedFullBackup: (passphrase) => ipcRenderer.invoke('maintenance:restoreSelectedFullBackup', passphrase),
  /** @returns {Promise<{ok: boolean, error?: string}>} */
  openBackupFolder:  (folderPath) => ipcRenderer.invoke('maintenance:openBackupFolder', folderPath),
  /** @returns {Promise<import('./ipc-types').FileResult>} */
  exportPDF:         (html, name) => ipcRenderer.invoke('report:exportPDF', html, name),
  exportCSV:         (csv, name)  => ipcRenderer.invoke('report:exportCSV', csv, name),
  exportExcel:       (data, name) => ipcRenderer.invoke('report:exportExcel', data, name),
  printReport:       (html)       => ipcRenderer.invoke('report:print', html),
  zipBegin:          (name)       => ipcRenderer.invoke('report:zipBegin', name),
  zipAddPDF:         (token, html, name) => ipcRenderer.invoke('report:zipAddPDF', token, html, name),
  zipFinish:         (token)      => ipcRenderer.invoke('report:zipFinish', token),
  zipCancel:         (token)      => ipcRenderer.invoke('report:zipCancel', token),
  flushComplete:     ()           => ipcRenderer.invoke('app:flushComplete'),
  cancelClose:       ()           => ipcRenderer.invoke('app:cancelClose'),
  confirmSaveFailure: (error, action) => ipcRenderer.invoke('app:confirmSaveFailure', error, action),
  onBeforeClose:  (cb)            => ipcRenderer.on('app:beforeClose', () => cb()),
  setTitle:       (title)         => ipcRenderer.invoke('window:setTitle', title),
  openExternal:   (url)           => ipcRenderer.invoke('shell:openExternal', url),
  /** @returns {Promise<{available: boolean}>} */
  getCredentialEncryptionStatus: () => ipcRenderer.invoke('security:credentialEncryptionStatus'),
  copySecret: (value) => ipcRenderer.invoke('security:copySecret', value),
});
