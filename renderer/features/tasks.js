// ── Domain-aware task payload helpers ────────────────────────────────────────
// A handful of call sites rebuild an entire task payload from an in-memory
// Task object — undo/restore after delete, merge-undo, one-click Done. Before
// the client/internal split these always used window.api.createTask (client-
// only now); which channel — and which field set — is correct now depends on
// t.kind, so every such site goes through these two helpers instead of five
// independent literals that could silently drift out of sync with each other
// (see ARCHITECTURE.md's task_field_history note for the exact bug shape this
// guards against: a payload that forgets a field the write path still acts on).
function taskRestorePayload(t) {
  return t.kind === 'INTERNAL'
    ? { name: t.name, status: t.status, department: t.department, source: t.source }
    : { name: t.name, status: t.status, company: t.company, system: t.system, source: t.source, projectId: t.projectId };
}
function createTaskInDomain(t) {
  return t.kind === 'INTERNAL' ? window.api.createInternalTask(taskRestorePayload(t)) : window.api.createTask(taskRestorePayload(t));
}
function updateTaskInDomain(t, patch) {
  const payload = Object.assign(taskRestorePayload(t), patch);
  return t.kind === 'INTERNAL' ? window.api.updateInternalTask(t.id, payload) : window.api.updateTask(t.id, payload);
}

// ── Convert Task modal — the only way a task crosses the Client/Internal
// domain boundary. Its fields swap by direction:
// a single Department select converting to internal, or Company+System
// converting to client. Sessions/sources/history all survive; only the
// classification (and the fields that don't belong to the new one) changes.
let _convertCtx = { task: null, onSaved: null };
let _convertProjectPicker = null;
function openConvertTaskModal(task, onSaved) {
  _convertCtx = { task, onSaved: onSaved || null };
  const toInternal = task.kind !== 'INTERNAL';
  document.getElementById('convert-task-modal-title').textContent =
    toInternal ? 'Convert to Internal Task' : 'Convert to Client Task';
  const intro = document.getElementById('convert-task-intro');
  intro.dataset.userContent = '';
  intro.textContent = toInternal
    ? '"' + (task.name || '(untitled task)') + '" will become internal work: its Company, System, and Project link (if any) will be cleared.'
    : '"' + (task.name || '(untitled task)') + '" will become client work in the project you choose: its Department link will be cleared.';

  const fields = document.getElementById('ctv-fields');
  fields.innerHTML = '';
  const mkRow = (labelText, selId) => {
    const row = document.createElement('div'); row.className = 'form-row';
    const grp = document.createElement('div'); grp.className = 'form-group full';
    const lbl = document.createElement('label'); lbl.textContent = labelText;
    const sel = document.createElement('select'); sel.id = selId;
    grp.appendChild(lbl); grp.appendChild(sel); row.appendChild(grp); fields.appendChild(row);
    return sel;
  };
  if (toInternal) {
    mkRow('Department', 'ctv-department');
    populateSelect('ctv-department', 'department', '');
    const sel = document.getElementById('ctv-department');
    const blank = document.createElement('option'); blank.value = ''; blank.textContent = '— select —'; blank.selected = true;
    sel.insertBefore(blank, sel.firstChild);
  } else {
    mkRow('Company', 'ctv-company');
    populateSelect('ctv-company', 'companies', '');
    const cSel = document.getElementById('ctv-company');
    const cBlank = document.createElement('option'); cBlank.value = ''; cBlank.textContent = '— select —'; cBlank.selected = true;
    cSel.insertBefore(cBlank, cSel.firstChild);
    mkRow('System', 'ctv-system');
    populateSelect('ctv-system', 'systems', '');
    const sSel = document.getElementById('ctv-system');
    const sBlank = document.createElement('option'); sBlank.value = ''; sBlank.textContent = '— select —'; sBlank.selected = true;
    sSel.insertBefore(sBlank, sSel.firstChild);
    // Every client task belongs to a project.
    const pRow = document.createElement('div'); pRow.className = 'form-row';
    const pGrp = document.createElement('div'); pGrp.className = 'form-group full';
    const pLbl = document.createElement('label'); pLbl.textContent = 'Project';
    const pHost = document.createElement('div'); pHost.id = 'ctv-project';
    pGrp.appendChild(pLbl); pGrp.appendChild(pHost); pRow.appendChild(pGrp); fields.appendChild(pRow);
    buildClientProjectPicker('ctv-project', 'ctv-company', 'ctv-system', null, p => { _convertProjectPicker = p; });
  }

  clearErrorsIn('#convert-task-modal');
  document.getElementById('convert-task-modal-overlay').classList.add('open');
}
function closeConvertTaskModal() {
  document.getElementById('convert-task-modal-overlay').classList.remove('open');
  _convertCtx = { task: null, onSaved: null };
}
function convertTaskOverlayClick(e) {
  if (e.target === document.getElementById('convert-task-modal-overlay')) closeConvertTaskModal();
}
async function submitConvertTaskModal() {
  const { task, onSaved } = _convertCtx;
  if (!task) return;
  clearErrorsIn('#convert-task-modal');
  const toInternal = task.kind !== 'INTERNAL';
  let payload, res;
  if (toInternal) {
    const department = document.getElementById('ctv-department').value;
    if (!department) { markError('ctv-department'); return; }
    payload = { department };
  } else {
    const company = document.getElementById('ctv-company').value;
    const system = document.getElementById('ctv-system').value;
    const projectId = _convertProjectPicker ? _convertProjectPicker.getSelectedId() : null;
    let valid = true;
    if (!company) { markError('ctv-company'); valid = false; }
    if (!system)  { markError('ctv-system');  valid = false; }
    if (projectId == null) { markError('ctv-project'); valid = false; }
    if (!valid) return;
    payload = { company, system, projectId };
  }
  try {
    res = toInternal ? await window.api.convertTaskToInternal(task.id, payload)
      : await window.api.convertTaskToClient(task.id, payload);
  } catch { toast('Could not convert task'); return; }
  if (!res || res.ok === false) { toast((res && res.error) || 'Could not convert task'); return; }
  closeConvertTaskModal();
  if (onSaved) await onSaved();
  toast(toInternal ? 'Converted to internal task' : 'Converted to client task');
}

// ── Project index (lightweight {id,name,status} cache for the Project field) ──
// The timesheet and project task views let a task be linked to a project; both need the
// project names available even before the Projects module is first opened. This
// cache is loaded at boot (refreshProjectIndex) and kept in sync whenever the full
// list is (re)loaded (syncProjectIndex).
// The project's one client and its systems ride along, so a task form can
// narrow its Project field to the client picked.
function projectIndexEntry(p) {
  return {
    id: p.id, name: p.name, status: p.status,
    companyIds: (p.companies || []).map(c => Number(c.id)),
    systemIds: (p.systems || []).map(x => Number(x.id)),
  };
}
function syncProjectIndex() {
  projectIndex = projectsList.map(projectIndexEntry);
}
async function refreshProjectIndex() {
  try {
    const list = await window.api.listProjects();
    projectIndex = Array.isArray(list) ? list.map(projectIndexEntry) : [];
  } catch { /* keep whatever we had */ }
}
// A linked project's display name (''→ none / unknown).
function projectNameById(id) {
  if (id == null || id === '') return '';
  const p = projectIndex.find(x => x.id === Number(id));
  return p ? p.name : '';
}
// Options for a task's Project field: active projects, plus the currently-linked
// one if it is no longer active (so an existing link is never silently dropped).
// With a client value given, only that client's projects are offered.
function projectFieldOptions(currentId, companyValue = '') {
  const clientId = companyValue ? Number(lkFind('COMPANY', companyValue)?.id) : null;
  const opts = projectIndex
    .filter(p => p.status === 'ACTIVE' && (!clientId || (p.companyIds || []).includes(clientId)))
    .map(p => ({ id: p.id, label: p.name }));
  if (currentId != null && currentId !== '' && !opts.some(o => o.id === Number(currentId))) {
    const p = projectIndex.find(x => x.id === Number(currentId));
    if (p) opts.push({ id: p.id, label: p.name + ' (' + pjStatusLabel(p.status).toLowerCase() + ')' });
  }
  return opts;
}
// A task form's Project field, tied to its Company field: the list shows only
// the chosen client's projects and is rebuilt when the client changes (a
// project that no longer fits is cleared). Picking a project while no client
// is chosen fills in its client, and its system when it has just one.
// assign(picker) receives each new picker handle.
function buildClientProjectPicker(hostId, companySelId, systemSelId, initialId, assign) {
  const host = document.getElementById(hostId);
  const companySel = document.getElementById(companySelId);
  const systemSel = document.getElementById(systemSelId);
  let picker = null;
  const fits = id => projectFieldOptions(null, companySel.value).some(o => o.id === Number(id));
  const build = selected => {
    // Every client task belongs to a project, so there is no "None" choice.
    picker = buildSearchSelect(host, projectFieldOptions(selected, companySel.value), selected, 'Choose a project', onPick, { required: true });
    assign(picker);
  };
  const setSelectValue = (sel, category, key, id) => {
    const opt = (LK.categories[category] || []).find(o => Number(o.id) === Number(id));
    const value = opt?.[LK_VALUE[key] || 'label'];
    if (value != null && [...sel.options].some(o => o.value === value)) sel.value = value;
  };
  function onPick(id) {
    if (id == null || companySel.value) return;
    const project = projectIndex.find(p => p.id === id);
    if (!project) return;
    if (project.companyIds?.length) setSelectValue(companySel, 'COMPANY', 'companies', project.companyIds[0]);
    if (systemSel && !systemSel.value && project.systemIds?.length === 1)
      setSelectValue(systemSel, 'SYSTEM', 'systems', project.systemIds[0]);
    if (companySel.value) build(id);
  }
  companySel.onchange = () => {
    const current = picker ? picker.getSelectedId() : null;
    build(current != null && fits(current) ? current : null);
  };
  build(initialId ?? null);
}

// Build a compact pill naming the linked project (for a table row), or null.
// The pill cross-links into the project's detail view.
function projectRowTag(projectId) {
  const name = projectNameById(projectId);
  if (!name) return null;
  const tag = document.createElement('span');
  tag.className = 'row-project-tag clickable';
  tag.innerHTML = ic('clipboard-list');
  const textEl = document.createElement('span');
  textEl.className = 'row-tag-text';
  textEl.textContent = name;
  tag.appendChild(textEl);
  tag.title = 'Open project: ' + name;
  tag.addEventListener('click', (e) => { e.stopPropagation(); openProjectById(Number(projectId)); });
  return tag;
}
// Jump straight to a project's detail view from anywhere in the app.
function openProjectById(id) {
  switchModule('projects');
  openProjectDetail(id);
}

// Milestone 9 — the Internal-task counterpart to projectRowTag: a task is
// Project work, Internal (department) work, or neither, never both, so this
// and projectRowTag are never both non-null for the same task. Uses its own
// accent (teal, via the .row-department-tag class) so the two pills read as
// distinct species at a glance, not just different text.
function departmentRowTag(departmentId) {
  const name = lkLabelById('DEPARTMENT', departmentId);
  if (!name) return null;
  const tag = document.createElement('span');
  tag.className = 'row-department-tag clickable';
  tag.innerHTML = ic('building');
  const textEl = document.createElement('span');
  textEl.className = 'row-tag-text';
  textEl.textContent = name;
  tag.appendChild(textEl);
  tag.title = 'Open department: ' + name;
  tag.addEventListener('click', (e) => { e.stopPropagation(); openDepartmentById(Number(departmentId)); });
  return tag;
}
// Jump straight to a department's task panel from anywhere in the app.
function openDepartmentById(id) {
  switchModule('internal-tasks');
  selectDept(id);
}

// Milestone 11 — scroll to and briefly highlight a specific card/row after a
// deep link (palette hits and Attention-panel items alike) switches modules.
// Polls briefly rather than requiring every module's init function to expose
// a promise — switchModule() itself doesn't await its target module's own
// data load, so the element may not exist in the DOM yet on the first check.
function scrollToAndHighlight(selector, attemptsLeft = 20) {
  const el = document.querySelector(selector);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('deep-link-highlight');
    setTimeout(() => el.classList.remove('deep-link-highlight'), 1800);
    return;
  }
  if (attemptsLeft > 0) setTimeout(() => scrollToAndHighlight(selector, attemptsLeft - 1), 100);
}

// ── Task Detail modal — the task's session hub: metadata + rollups (read-only)
// plus every work_log session, newest first, reachable from Timesheet rows and
// every buildLinkedTaskCard (Projects/Internal Tasks/All Tasks). Each session
// row can be edited (pencil → Session edit modal), its date clicked through to
// that Timesheet day, its history viewed (clock → Session edit modal's history,
// worklogs:history), and deleted (trash, inline-confirm + undo — deleting a
// task's last session deletes the task too, same as the Timesheet reconciler).
// A "+ Add Session" button next to the section title opens the same modal in
// create mode with this task fixed. Sourced from tasks:get, which already
// returns the full task + its ordered workLogs, so no new IPC channel is
// needed for the task/session data itself (only worklogs:history is new).
async function openTaskDetail(taskId) {
  if (!taskId) return;
  let task;
  try { task = await window.api.getTask(taskId); }
  catch { toast('Could not load task'); return; }
  if (!task) { toast('Task not found'); return; }
  renderTaskDetail(task);
  document.getElementById('task-detail-overlay').classList.add('open');
}
function closeTaskDetail() {
  document.getElementById('task-detail-overlay').classList.remove('open');
  // Browse opens this panel from its rows; sessions edited, added or deleted
  // here should show there without a manual reload.
  if (activeModule === 'browse') refreshCatQuiet();
}
function taskDetailOverlayClick(e) {
  if (e.target === document.getElementById('task-detail-overlay')) closeTaskDetail();
}

// ── Edit Session modal — edits one work_log's session-level fields (date,
// time, natural, description, minutes) from outside the Timesheet: the Task
// Detail modal and the Project/Internal Tasks task cards, which otherwise show
// sessions read-only. Persists immediately via worklogs:update (unlike
// Timesheet's #modal, which feeds the debounced rows/tasks:* reconciler), then
// reloads the Timesheet's in-memory day (if one is loaded) so a later debounced
// Timesheet save can't clobber this edit with stale data, before refreshing the
// caller's own view via opts.onSaved.
let _sessionModalCtx = { mode: 'edit', workLog: null, task: null, onSaved: null };
let smTaskPicker = null;
// `workLog` is the session to edit; pass null with opts.mode = 'create' and
// opts.task (the fixed parent Task) to log a brand-new session against a known
// task instead — the compact "Add Session" entry point used across Task Detail,
// the grouped/flat Timesheet row actions, and the palette (see submitSessionModal).
async function openSessionModal(workLog, opts = {}) {
  const mode = opts.mode === 'create' ? 'create' : 'edit';
  _sessionModalCtx = { mode, workLog, task: opts.task || null, onSaved: opts.onSaved || null };
  const prefill = opts.prefill || {};
  const defaults = uiState.sessionDefaults || {};

  document.getElementById('session-modal-title').textContent = mode === 'create' ? 'Add Session' : 'Edit Session';
  document.getElementById('session-modal-submit').textContent = mode === 'create' ? 'Add Session' : 'Save Changes';

  document.getElementById('sm-date').value = mode === 'create' ? (opts.defaultDate || fmt(new Date())) : (workLog.date || '');
  populateSelect('sm-time', 'timeType', mode === 'create' ? (prefill.time || defaults.time || '') : (workLog.time || ''));
  // A new session's time type follows its date (Over Time on a weekend day)
  // until the user picks one.
  if (mode === 'create' && !prefill.time) startAutoTimeType('sm-date', 'sm-time', defaults.time);
  else stopAutoTimeType('sm-time');
  populateSelect('sm-natural', 'natural', mode === 'create' ? (prefill.natural || defaults.natural || '') : (workLog.natural || ''));
  document.getElementById('sm-description').value = mode === 'create' ? (prefill.description || '') : (workLog.description || '');
  document.getElementById('sm-minutes').value = mode === 'create' ? (prefill.minutes || '') :
    ((workLog.minutes === '' || workLog.minutes == null) ? '' : workLog.minutes);
  syncDurationPresets('sm-minutes');

  const pickerHost = document.getElementById('sm-task');
  const summaryHost = document.getElementById('sm-task-summary');
  if (mode === 'create') {
    // Fixed task — a read-only one-line summary instead of the reassignment picker.
    pickerHost.style.display = 'none';
    summaryHost.style.display = '';
    const t = opts.task || {};
    summaryHost.innerHTML = esc(t.name || '(untitled task)') +
      '<span class="status-badge ' + esc(statusClass(t.status)) + '">' + esc(lkLabel('ENTRY_STATUS', t.status) || '—') + '</span>';
    smTaskPicker = null;
  } else {
    pickerHost.style.display = '';
    summaryHost.style.display = 'none';
    // Task reassignment picker — searchable, preselected to this session's current
    // task; picking a different one moves the session there on save (worklogs:move).
    // Lightweight (Milestone 7) — no sessions rendered in this picker.
    let taskList = [];
    try { taskList = await window.api.getTasksIndex(); } catch { taskList = []; }
    if (!Array.isArray(taskList)) taskList = [];
    if (workLog.taskId != null && !taskList.some(t => t.id === workLog.taskId)) {
      taskList = taskList.concat([{ id: workLog.taskId, name: workLog.taskName || '(untitled task)' }]);
    }
    smTaskPicker = buildTaskSearchSelect(pickerHost, taskList, workLog.taskId ?? null, 'Search tasks…');
  }

  clearErrorsIn('#session-modal');
  document.getElementById('session-modal-overlay').classList.add('open');
  setTimeout(() => document.getElementById('sm-description').focus(), 80);
}
function closeSessionModal() {
  document.getElementById('session-modal-overlay').classList.remove('open');
  _sessionModalCtx = { mode: 'edit', workLog: null, task: null, onSaved: null };
  smTaskPicker = null;
}
function sessionOverlayClick(e) {
  if (e.target === document.getElementById('session-modal-overlay')) closeSessionModal();
}
async function submitSessionModal() {
  clearErrorsIn('#session-modal');
  const required = [
    { id: 'sm-date',        val: document.getElementById('sm-date').value },
    { id: 'sm-time',        val: document.getElementById('sm-time').value },
    { id: 'sm-natural',     val: document.getElementById('sm-natural').value },
    { id: 'sm-description', val: document.getElementById('sm-description').value.trim() },
  ];
  let valid = true;
  required.forEach(f => { if (!f.val) { markError(f.id); valid = false; } });

  const minRaw = document.getElementById('sm-minutes').value.trim();
  if (minRaw !== '') {
    const minVal = parseInt(minRaw, 10);
    if (isNaN(minVal) || minVal < 1 || minVal > 1440 || String(minVal) !== minRaw) {
      markError('sm-minutes', 'Enter a whole number from 1 to 1440.'); valid = false;
    }
  }
  if (!valid) { focusFirstError('#session-modal'); return; }

  const payload = {
    date:        document.getElementById('sm-date').value,
    time:        document.getElementById('sm-time').value,
    natural:     document.getElementById('sm-natural').value,
    description: document.getElementById('sm-description').value.trim(),
    minutes:     minRaw === '' ? '' : parseInt(minRaw, 10),
  };
  rememberSessionDefaults(payload.time, payload.natural);

  const { mode, workLog, task, onSaved } = _sessionModalCtx;
  if (mode === 'create') {
    try { await window.api.addWorkLog(task.id, payload); }
    catch { toast('Could not add session'); return; }
    closeSessionModal();
    await reloadTimesheet();
    if (onSaved) await onSaved();
    toast('Session added');
    return;
  }

  // A session always belongs to some task — silently keep the current one if the
  // picker was cleared to "— None —" rather than surfacing a required-field error
  // for what's normally a one-click reassignment, not a create form.
  const pickedTaskId = smTaskPicker ? smTaskPicker.getSelectedId() : null;
  const targetTaskId = pickedTaskId != null ? pickedTaskId : workLog.taskId;
  try {
    await window.api.updateWorkLog(workLog.id, payload);
    if (targetTaskId !== workLog.taskId) await window.api.moveWorkLog(workLog.id, targetTaskId);
  }
  catch { toast('Could not save session'); return; }

  closeSessionModal();
  await reloadTimesheet();          // resync any loaded Timesheet day
  if (onSaved) await onSaved();
  toast(targetTaskId !== workLog.taskId ? 'Session moved to a different task' : 'Session updated');
}

// Read-only work-log edit history (worklogs:history → db.getWorkLogHistory) —
// recorded since migration 028 but never surfaced in the UI until now. Mirrors
// openClientHistoryModal's shape/CSS classes exactly, scoped to one session.
async function openWlHistoryModal(workLogId, title) {
  document.getElementById('wl-history-modal-title').textContent = 'History — ' + (title || 'session');
  const list = document.getElementById('wl-history-list');
  list.innerHTML = '<div class="cp-records-empty">Loading…</div>';
  document.getElementById('wl-history-overlay').classList.add('open');
  let rows;
  try { rows = await window.api.getWorkLogHistory(workLogId); }
  catch { list.innerHTML = '<div class="cp-records-empty">Could not load history.</div>'; return; }
  if (!Array.isArray(rows) || rows.length === 0) {
    list.innerHTML = '<div class="cp-records-empty">No changes recorded yet.</div>';
    return;
  }
  list.innerHTML = '';
  rows.forEach(r => {
    const row = pjMk('div', 'cl-history-row');
    const head = pjMk('div', 'cl-history-head');
    head.appendChild(pjMk('span', 'cl-history-field', r.fieldName));
    head.appendChild(pjMk('span', 'cl-history-when', new Date(r.changedAt).toLocaleString()));
    row.appendChild(head);
    const diff = pjMk('div', 'cl-history-diff');
    const category = r.fieldName === 'Time Type' ? 'TIME_TYPE' : r.fieldName === 'Natural' ? 'ACTIVITY_TYPE' : null;
    const shown = value => category && value ? lkLabel(category, value) : value;
    diff.appendChild(pjMk('span', 'cl-history-old', shown(r.oldValue) || '(empty)'));
    diff.appendChild(pjMk('span', 'cl-history-arrow', '→'));
    diff.appendChild(pjMk('span', 'cl-history-new', shown(r.newValue) || '(empty)'));
    row.appendChild(diff);
    list.appendChild(row);
  });
}
function closeWlHistoryModal() { document.getElementById('wl-history-overlay').classList.remove('open'); }
function wlHistoryOverlayClick(e) { if (e.target === document.getElementById('wl-history-overlay')) closeWlHistoryModal(); }

async function openTaskHistoryModal(taskId, title) {
  const historyLabel = window.ctI18n?.t?.('Task History') || 'Task History';
  document.getElementById('wl-history-modal-title').textContent = historyLabel + ' — ' + (title || 'task');
  const list = document.getElementById('wl-history-list');
  list.innerHTML = '<div class="cp-records-empty">Loading…</div>';
  document.getElementById('wl-history-overlay').classList.add('open');
  let rows;
  try { rows = await window.api.getTaskHistory(taskId); }
  catch { list.innerHTML = '<div class="cp-records-empty">Could not load history.</div>'; return; }
  if (!Array.isArray(rows) || rows.length === 0) {
    list.innerHTML = '<div class="cp-records-empty">No task changes recorded yet.</div>';
    return;
  }
  list.innerHTML = '';
  rows.forEach(r => {
    const row = pjMk('div', 'cl-history-row');
    const head = pjMk('div', 'cl-history-head');
    head.appendChild(pjMk('span', 'cl-history-field', r.fieldName));
    head.appendChild(pjMk('span', 'cl-history-when', new Date(r.changedAt).toLocaleString()));
    row.appendChild(head);
    const diff = pjMk('div', 'cl-history-diff');
    const category = { Status: 'ENTRY_STATUS', System: 'SYSTEM', Department: 'DEPARTMENT' }[r.fieldName];
    const shown = value => r.fieldName === 'Company' && value ? companyDisplayName(value)
      : category && value ? lkLabel(category, value) : value;
    diff.appendChild(pjMk('span', 'cl-history-old', shown(r.oldValue) || '(empty)'));
    diff.appendChild(pjMk('span', 'cl-history-arrow', '→'));
    diff.appendChild(pjMk('span', 'cl-history-new', shown(r.newValue) || '(empty)'));
    row.appendChild(diff);
    list.appendChild(row);
  });
}

function renderTaskDetail(t) {
  document.getElementById('td-title').dataset.userContent = '';
  document.getElementById('td-title').textContent = t.name || '(untitled task)';

  const body = document.getElementById('td-body');
  body.innerHTML = '';

  // Status badge under the title, plus a "Merge into another task…" link —
  // cleans up the duplicate single-session tasks migration 012 seeded (see
  // CLAUDE.md's task-merge-UI follow-up note) without needing a separate page.
  const statusWrap = pjMk('div', 'td-toolbar ' + statusClass(t.status));
  const badge = pjMk('span', 'status-badge', lkLabel('ENTRY_STATUS', t.status));
  statusWrap.appendChild(badge);
  const taskActions = pjMk('div', 'td-toolbar-actions');
  const historyLink = pjMk('button', 'td-merge-link', 'View task history');
  historyLink.addEventListener('click', () => openTaskHistoryModal(t.id, t.name));
  taskActions.appendChild(historyLink);
  const mergeLink = pjMk('button', 'td-merge-link', 'Merge into another task…');
  mergeLink.addEventListener('click', () => openMergeModal(t));
  taskActions.appendChild(mergeLink);
  statusWrap.appendChild(taskActions);
  body.appendChild(statusWrap);

  // ── Info strip: Company / System / Project (or Department) / Created ──
  const info = pjMk('div', 'td-info');
  const field = (label, valueNode) => {
    const f = pjMk('div', 'td-info-cell');
    f.appendChild(pjMk('div', 'pj-field-label', label));
    const val = pjMk('div', 'pj-field-val');
    if (valueNode instanceof Node) val.appendChild(valueNode); else val.textContent = valueNode || '—';
    f.appendChild(val);
    return f;
  };
  info.appendChild(field('Company', companyDisplayName(t.company)));
  info.appendChild(field('System', lkLabel('SYSTEM', t.system)));
  if (t.kind === 'INTERNAL') {
    const tag = t.departmentId != null ? departmentRowTag(t.departmentId) : null;
    info.appendChild(field('Department', tag || t.department));
  } else {
    // A client task's project can be corrected in place (a task logged
    // against the wrong project) — a small pencil beside the label.
    const projectField = field('Project', t.projectId != null ? (projectRowTag(t.projectId) || projectNameById(t.projectId)) : null);
    projectField.classList.add('td-info-project');
    const label = projectField.querySelector('.pj-field-label');
    const head = pjMk('div', 'td-info-head');
    label.replaceWith(head);
    head.appendChild(label);
    const editProjectBtn = pjMk('button', 'row-btn td-info-edit');
    editProjectBtn.type = 'button';
    editProjectBtn.innerHTML = ic('pencil');
    editProjectBtn.title = 'Change project';
    editProjectBtn.addEventListener('click', () => renderTaskDetailProjectEditor(t, projectField));
    head.appendChild(editProjectBtn);
    info.appendChild(projectField);
  }
  // Same YYYY-MM-DD form the sessions table below uses, in either language.
  info.appendChild(field('Created', t.createdAt ? fmt(new Date(t.createdAt)) : null));
  body.appendChild(info);

  // ── Sources, grouped by type ──
  // Structured sources (migration 033). Falls back to the legacy free-text
  // source for a task never re-saved since before that feature.
  const taskSources = Array.isArray(t.sources) ? t.sources : [];
  const sourcesField = pjMk('div', 'td-sources-field');
  const sourcesHead = pjMk('div', 'td-sources-head');
  const sourcesLabel = pjMk('div', 'pj-field-label');
  sourcesLabel.appendChild(pjMk('span', null, 'Sources'));
  if (taskSources.length) sourcesLabel.appendChild(pjMk('span', 'td-count', String(taskSources.length)));
  sourcesHead.appendChild(sourcesLabel);
  const editSourcesBtn = pjMk('button', 'td-merge-link');
  editSourcesBtn.type = 'button';
  editSourcesBtn.innerHTML = ic('pencil') + ' Edit sources';
  editSourcesBtn.addEventListener('click', () => renderTaskDetailSourcesEditor(t, sourcesField));
  sourcesHead.appendChild(editSourcesBtn);
  sourcesField.appendChild(sourcesHead);
  if (taskSources.length > 0) sourcesField.appendChild(taskSourceGroups(taskSources));
  else if (t.source) {
    const legacy = pjMk('span', 'ts-badge', t.source);
    legacy.dataset.userContent = '';
    sourcesField.appendChild(legacy);
  } else sourcesField.appendChild(pjMk('span', 'ts-empty-hint', 'No sources added yet.'));
  body.appendChild(sourcesField);

  // ── Summary: session count and hours by time type, in one slim row ──
  const logs = Array.isArray(t.workLogs) ? t.workLogs : [];
  const byType = {};
  logs.forEach(w => {
    const key = w.time || '—';
    byType[key] = (byType[key] || 0) + (Number(w.minutes) || 0);
  });

  const stats = pjMk('div', 'td-summary');
  // The unit is its own element so it translates and never ends up on the
  // wrong side of the number in a right-to-left layout.
  const stat = (label, value, minutes) => {
    const c = pjMk('div', 'td-summary-item');
    c.appendChild(pjMk('span', 'td-summary-label', label));
    c.appendChild(pjMk('span', 'td-summary-value', value));
    if (minutes != null) {
      const meta = pjMk('span', 'td-summary-meta');
      meta.appendChild(pjMk('span', null, String(minutes)));
      meta.appendChild(document.createTextNode(' '));
      meta.appendChild(pjMk('span', null, 'minutes'));
      c.appendChild(meta);
    }
    return c;
  };
  // Sessions first, then the hours split the way they are billed: work time and
  // over time are always shown. Any other time type appears only when the task
  // has some.
  stats.appendChild(stat('Sessions', String(t.logCount || logs.length)));
  const typeCodes = ['WORK_TIME', 'OVERTIME', ...Object.keys(byType).filter(c => c !== 'WORK_TIME' && c !== 'OVERTIME')];
  typeCodes.forEach(code => {
    const mins = byType[code] || 0;
    const c = stat(lkLabel('TIME_TYPE', code) || code, (mins / 60).toFixed(2), mins);
    if (code === 'OVERTIME' && mins > 0) c.classList.add('is-overtime');
    stats.appendChild(c);
  });
  body.appendChild(stats);

  // ── Sessions (newest first) ──
  const sessHead = pjMk('div', 'pj-section-head td-section-head');
  const sessTitle = pjMk('div', 'pj-section-title', 'Sessions (' + logs.length + ')');
  sessHead.appendChild(sessTitle);
  const sessActions = pjMk('div', 'pj-section-actions');
  const addSessBtn = pjMk('button', 'btn primary');
  addSessBtn.innerHTML = ic('plus') + ' Add Session';
  addSessBtn.title = 'Log a new session against this task';
  addSessBtn.addEventListener('click', () => openSessionModal(null, {
    mode: 'create', task: t, onSaved: () => openTaskDetail(t.id),
  }));
  sessActions.appendChild(addSessBtn);
  sessHead.appendChild(sessActions);
  body.appendChild(sessHead);

  const sorted = [...logs].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.id - a.id));

  if (sorted.length === 0) {
    body.appendChild(pjMk('div', 'td-sessions-empty', 'No sessions yet — this task hasn\'t been worked on.'));
  } else {
    const table = document.createElement('table');
    // Same card, columns and order as a task's sessions on the Timesheet, with
    // a leading Date column.
    table.innerHTML = '<thead><tr>' +
      '<th class="tsg-col-date">Date</th><th class="tsg-col-time">Time</th>' +
      '<th class="tsg-col-natural">Work Nature</th><th>Description</th>' +
      '<th class="tsg-col-num">Minutes</th>' +
      '<th class="tsg-col-actions"></th></tr></thead><tbody></tbody><tfoot></tfoot>';
    const tb = table.querySelector('tbody');
    sorted.forEach(w => {
      const tr = document.createElement('tr');
      const dateSpan = pjMk('span', 'clickable', w.date || '—');
      if (w.date) {
        dateSpan.title = 'Open ' + w.date + ' in the Timesheet';
        dateSpan.addEventListener('click', () => {
          closeTaskDetail();
          switchModule('timesheet');
          switchDay(w.date);
        });
      }
      const nowrap = (td) => { td.className = 'tsg-nowrap'; return td; };
      tr.appendChild(nowrap(cellWrap(dateSpan, 'cell')));
      const timeSpan = pjMk('span', null, lkLabel('TIME_TYPE', w.time) || '—');
      if (w.time === 'OVERTIME') timeSpan.style.color = 'var(--bad)';
      tr.appendChild(nowrap(cellWrap(timeSpan, 'cell')));
      tr.appendChild(nowrap(textCell(lkLabel('ACTIVITY_TYPE', w.natural) || '—')));
      const descSpan = pjMk('span', 'desc-text', w.description || '—');
      descSpan.dataset.userContent = '';
      tr.appendChild(cellWrap(descSpan, 'cell desc-cell'));
      tr.appendChild(cellWrap(pjMk('span', null, (w.minutes === '' || w.minutes == null) ? '—' : String(w.minutes)), 'cell cell-right'));

      const actsWrap = pjMk('div', 'row-actions');
      const restoreActs = () => {
        actsWrap.innerHTML = '';
        const histBtn = pjMk('button', 'row-btn');
        histBtn.innerHTML = ic('clock'); histBtn.title = 'View history';
        histBtn.addEventListener('click', () => openWlHistoryModal(w.id, t.name));
        actsWrap.appendChild(histBtn);
        const editBtn = pjMk('button', 'row-btn');
        editBtn.innerHTML = ic('pencil'); editBtn.title = 'Edit session';
        editBtn.addEventListener('click', () => openSessionModal(w, { onSaved: () => openTaskDetail(t.id) }));
        actsWrap.appendChild(editBtn);
        const delBtn = pjMk('button', 'row-btn del');
        delBtn.innerHTML = ic('trash-2'); delBtn.title = 'Delete session';
        const isLast = sorted.length === 1;
        delBtn.addEventListener('click', () => showDeleteConfirm(actsWrap, () => deleteSessionFromTaskDetail(t, w), restoreActs,
          isLast ? 'Delete last session? This also deletes the task.' : 'Delete?'));
        actsWrap.appendChild(delBtn);
      };
      restoreActs();
      tr.appendChild(cellWrap(actsWrap, 'cell'));
      tb.appendChild(tr);
    });
    // Total row: the minutes added up (hours are in the summary row above).
    const totalMins = sorted.reduce((sum, w) => sum + (Number(w.minutes) || 0), 0);
    const foot = document.createElement('tr');
    foot.className = 'td-total-row';
    const labelTd = cellWrap(pjMk('span', null, 'Total'), 'cell');
    labelTd.colSpan = 4;
    foot.appendChild(labelTd);
    foot.appendChild(cellWrap(pjMk('span', null, String(totalMins)), 'cell cell-right'));
    foot.appendChild(document.createElement('td'));
    table.querySelector('tfoot').appendChild(foot);
    const card = pjMk('div', 'tsg-card td-sessions');
    card.appendChild(table);
    body.appendChild(card);
  }
}

// Switches Task Detail's Project field into a picker. Saves through the full
// client-task write (updateTask), the one path allowed to change project_id;
// the change lands in the task's history like any other field edit.
function renderTaskDetailProjectEditor(task, host) {
  host.innerHTML = '';
  host.appendChild(pjMk('div', 'pj-field-label', 'Project'));
  const sel = document.createElement('select');
  sel.className = 'td-project-select';
  // Every client task belongs to a project — there is no "No project" choice.
  projectFieldOptions(task.projectId)
    .sort((a, b) => a.label.localeCompare(b.label, rptLanguage()))
    .forEach(p => {
      const o = document.createElement('option');
      o.value = String(p.id); o.textContent = p.label; o.dataset.userContent = '';
      sel.appendChild(o);
    });
  if (task.projectId != null) sel.value = String(task.projectId);
  host.appendChild(sel);

  const actions = pjMk('div', 'td-project-editor-actions');
  const cancelBtn = pjMk('button', 'btn', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => renderTaskDetail(task));
  const saveBtn = pjMk('button', 'btn primary', 'Save');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', async () => {
    const projectId = sel.value ? Number(sel.value) : null;
    if (projectId == null || projectId === (task.projectId ?? null)) { renderTaskDetail(task); return; }
    saveBtn.disabled = true;
    try {
      const res = await updateTaskInDomain(task, { projectId });
      if (!res) throw new Error('not saved');
    } catch {
      saveBtn.disabled = false;
      toast('Could not change the project');
      return;
    }
    await reloadTimesheet();
    await openTaskDetail(task.id);
    showGenericUndo('Project changed', async () => {
      try { await updateTaskInDomain(task, { projectId: task.projectId ?? null }); }
      catch { toast('Could not restore the project'); return; }
      await reloadTimesheet();
      await openTaskDetail(task.id);
    });
  });
  actions.append(cancelBtn, saveBtn);
  host.appendChild(actions);
  sel.focus();
}

// Switches Task Detail's read-only source badges into the shared structured
// source editor. Saving touches task_sources only; task metadata and container
// links are deliberately left alone.
function renderTaskDetailSourcesEditor(task, host) {
  const originalIds = (task.sources || []).map(s => s.id);
  host.innerHTML = '';

  const head = pjMk('div', 'td-sources-head');
  head.appendChild(pjMk('div', 'pj-field-label', 'Sources'));
  host.appendChild(head);

  const editor = pjMk('div', 'td-sources-editor');
  const list = pjMk('div');
  list.id = 'td-sources-list';
  editor.appendChild(list);

  const actions = pjMk('div', 'td-sources-editor-actions');
  const addBtn = pjMk('button', 'btn');
  addBtn.type = 'button';
  addBtn.innerHTML = ic('plus') + ' Add Source';
  addBtn.addEventListener('click', () => addTaskSourceRow('td-sources-list'));
  actions.appendChild(addBtn);

  const saveActions = pjMk('div');
  const cancelBtn = pjMk('button', 'btn', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => renderTaskDetail(task));
  saveActions.appendChild(cancelBtn);
  const saveBtn = pjMk('button', 'btn primary', 'Save Sources');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      await saveTaskSources(task.id, readTaskSourceRows('td-sources-list'), originalIds);
      await reloadTimesheet();
      await openTaskDetail(task.id);
      toast('Sources updated');
    } catch {
      saveBtn.disabled = false;
      toast('Could not save sources');
    }
  });
  saveActions.appendChild(saveBtn);
  actions.appendChild(saveActions);
  editor.appendChild(actions);
  host.appendChild(editor);

  (task.sources || []).forEach(source => addTaskSourceRow('td-sources-list', source));
}

// Delete one session from the Task Detail modal. Mirrors the Timesheet
// reconciler's own rule: if that was the task's last session, the now-empty
// task is deleted too (a zero-log task created this way has no container to
// stay reachable from otherwise — see the All Tasks page notes in CLAUDE.md).
// Undo re-creates the task (if it was deleted) and the session together.
async function deleteSessionFromTaskDetail(task, workLog) {
  let res;
  try { res = await window.api.deleteWorkLog(workLog.id); }
  catch { toast('Could not delete session'); return; }
  const taskDeleted = res && res.task && res.task.logCount === 0;
  if (taskDeleted) {
    try { await window.api.deleteTask(task.id); }
    catch { toast('Could not delete task'); return; }
    closeTaskDetail();
  } else {
    await openTaskDetail(task.id);
  }
  await reloadTimesheet();
  showGenericUndo(taskDeleted ? 'Session deleted (task removed)' : 'Session deleted', async () => {
    try {
      const newTaskId = taskDeleted ? (await createTaskInDomain(task)).id : task.id;
      await window.api.addWorkLog(newTaskId, {
        date: workLog.date, description: workLog.description, minutes: workLog.minutes,
        time: workLog.time, natural: workLog.natural,
      });
    } catch { toast('Could not restore session'); return; }
    await reloadTimesheet();
    if (taskDeleted) toast('Task and session restored'); else await openTaskDetail(task.id);
  });
}

// ── Merge Task modal — Task Detail's "Merge into another task…" ─────────────
// Cleans up the duplicate single-session tasks migration 012 seeded (see
// CLAUDE.md's task-merge-UI follow-up note): pick a target with the same rich
// task picker used everywhere else, preview both tasks' names + session
// counts, then tasks:merge moves every session and deletes the source. Undo
// recreates an equivalent source task and moves the exact same work_logs back
// onto it (via worklogs:move), rather than recreating the rows — so their
// edit history survives the round trip.
let _mergeCtx = { sourceTask: null, target: null };
let mergeTargetPicker = null;
async function openMergeModal(sourceTask) {
  _mergeCtx = { sourceTask, target: null };
  document.getElementById('merge-source-name').dataset.userContent = '';
  document.getElementById('merge-source-name').textContent = sourceTask.name || '(untitled task)';
  const preview = document.getElementById('merge-preview');
  preview.style.display = 'none'; preview.innerHTML = '';
  document.getElementById('merge-modal-submit').disabled = true;

  // Lightweight (Milestone 7) — the merge target picker never renders sessions.
  // Same-domain only — a merge moves the
  // source's sessions onto the target's classification, so the picker never
  // offers a target that would silently reclassify them; db.mergeTasks()
  // enforces this server-side too.
  let taskList = [];
  try { taskList = await window.api.getTasksIndex(); } catch { taskList = []; }
  taskList = (Array.isArray(taskList) ? taskList : []).filter(t => t.id !== sourceTask.id && t.kind === sourceTask.kind);

  mergeTargetPicker = buildTaskSearchSelect(document.getElementById('merge-target-picker'),
    taskList, null, 'Search tasks…', (targetId) => {
      const target = targetId != null ? taskList.find(t => t.id === targetId) : null;
      _mergeCtx.target = target || null;
      if (target) {
        const srcCount = sourceTask.logCount || 0;
        const tgtCount = target.logCount || 0;
        preview.innerHTML =
          '<div>' + esc(sourceTask.name || '(untitled task)') + ' (' + srcCount + ' session' + (srcCount === 1 ? '' : 's') + ')'
          + ' ' + ic('arrow-right') + ' ' + esc(target.name || '(untitled task)') + ' (' + tgtCount + ' session' + (tgtCount === 1 ? '' : 's') + ')</div>'
          + '<div class="merge-warn">' + esc(sourceTask.name || 'This task') + ' will be deleted once its sessions move.</div>';
        preview.style.display = '';
        document.getElementById('merge-modal-submit').disabled = false;
      } else {
        preview.style.display = 'none'; preview.innerHTML = '';
        document.getElementById('merge-modal-submit').disabled = true;
      }
    });

  document.getElementById('merge-modal-overlay').classList.add('open');
}
function closeMergeModal() {
  document.getElementById('merge-modal-overlay').classList.remove('open');
  _mergeCtx = { sourceTask: null, target: null };
  mergeTargetPicker = null;
}
function mergeOverlayClick(e) {
  if (e.target === document.getElementById('merge-modal-overlay')) closeMergeModal();
}
async function submitMergeModal() {
  const { sourceTask, target } = _mergeCtx;
  if (!sourceTask || !target) return;
  let res;
  try { res = await window.api.mergeTasks(sourceTask.id, target.id); }
  catch { toast('Could not merge task'); return; }
  if (!res || !res.ok) { toast((res && res.error) || 'Could not merge task'); return; }

  closeMergeModal();
  closeTaskDetail();
  await reloadTimesheet();
  const movedIds = res.movedWorkLogIds || [];
  showGenericUndo('Merged into ' + (target.name || '(untitled task)'), async () => {
    try {
      const restored = await createTaskInDomain(sourceTask);
      for (const logId of movedIds) await window.api.moveWorkLog(logId, restored.id);
      // The merged-away task's task_sources rows cascaded with it — recreate
      // them on the restored task (sourceTask.sources came from Task Detail's
      // own getTask() call, so the full list is already in memory here).
      for (const s of (sourceTask.sources || [])) {
        await window.api.createTaskSource(restored.id, { type: s.type, ref: s.ref, url: s.url, meta: s.meta });
      }
    } catch { toast('Could not undo merge'); return; }
    await reloadTimesheet();
    toast('Merge undone');
  });
  toast('Task merged');
}

function showProjectDetailView() {
  document.getElementById('projects-detail-view').style.display = '';
}

// Builds one project card, used by the Clients page's per-client Projects
// section. `onOpen(projectId)` is called on click — see openProjectById.
function buildProjectCard(p, onOpen) {
  const card = pjMk('div', 'pj-card pj-accent-' + (PJ_STATUS_CLASS[p.status] || 'active'));
  card.addEventListener('click', () => onOpen(p.id));

  // Head — name + status pill.
  const head = pjMk('div', 'pj-card-head');
  head.appendChild(pjMk('div', 'pj-card-name', p.name || 'Untitled project'));
  const badges = pjMk('div', 'pj-card-badges');
  badges.appendChild(pjMk('span', pjStatusClass(p.status), pjStatusLabel(p.status)));
  head.appendChild(badges);
  card.appendChild(head);

  // Meta — companies and systems as pill rows (capped, with a +N overflow)
  const companyNames = (p.companies || []).map(c => companyDisplayName(c)).filter(Boolean);
  const systemNames  = (p.systems || []).map(s => lkLabelById('SYSTEM', s.id) || lkLabel('SYSTEM', s.label)).filter(Boolean);
  if (companyNames.length) card.appendChild(pjCardMetaRow('building-2', companyNames));
  if (systemNames.length)  card.appendChild(pjCardMetaRow('folder', systemNames));

  if (p.description) card.appendChild(pjMk('div', 'pj-card-desc', p.description));

  // Footer — task-count chip + hover "Open" affordance
  const foot = pjMk('div', 'pj-card-foot');
  const count = pjMk('span', 'pj-card-count');
  count.innerHTML = ic('clipboard-list');
  // Translated as one phrase with the number filled in; glued together in
  // code, "12 tasks" was a string the translator could never match.
  const taskCount = p.taskCount || 0;
  const taskCountKey = taskCount === 1 ? '{n} task' : '{n} tasks';
  count.appendChild(document.createTextNode(window.ctI18n?.t?.(taskCountKey, { n: taskCount })
    || taskCountKey.replace('{n}', taskCount)));
  foot.appendChild(count);
  const open = pjMk('span', 'pj-card-open', 'Open');
  open.insertAdjacentHTML('beforeend', ic('chevron-right'));
  foot.appendChild(open);
  card.appendChild(foot);

  return card;
}

// One labeled meta row on a project card: an icon followed by up to `max` value
// pills, with a "+N" overflow pill when there are more.
function pjCardMetaRow(icon, names, max = 4) {
  const row = pjMk('div', 'pj-card-meta');
  const ico = pjMk('span', 'pj-card-meta-ic');
  ico.innerHTML = ic(icon);
  row.appendChild(ico);
  const tags = pjMk('div', 'pj-card-tags');
  names.slice(0, max).forEach(n => tags.appendChild(pjMk('span', 'pj-tag', n)));
  if (names.length > max) tags.appendChild(pjMk('span', 'pj-tag pj-tag-more', '+' + (names.length - max)));
  row.appendChild(tags);
  return row;
}

// ══ PROJECTS ↔ CLIENTS — projects are surfaced client-first, inside each
// client's detail view on the Clients page (the standalone Clients Projects
// page was merged into Clients). A project linked to ≥1 company is grouped
// under its FIRST linked company (companies[0] — already ordered by lookup
// sort_order/label, the same order its own pill row shows), so a multi-client
// project appears under exactly one client, never duplicated. The single
// project detail view (#module-projects, openProjectById) is unchanged; its
// breadcrumbs read back to the Clients page. ══

// A project's grouping client — its first linked company (see the note above
// for why "first" is the chosen rule for a multi-client project).
function cpjPrimaryCompany(p) {
  return (p.companies && p.companies.length) ? p.companies[0] : null;
}

// Return from a single-project detail view to the Clients page. If the project
// belongs to a client, land on that client's detail (where its Projects section
// now lives); otherwise fall back to the Clients list.
function backToClientsFromProject(project) {
  const co = project ? cpjPrimaryCompany(project) : null;
  switchModule('clients');
  if (co) openClientDetail(co.id);
}

async function openProjectDetail(id) {
  let project;
  try { project = await window.api.getProject(id); }
  catch { toast('Could not open project'); return; }
  if (!project) { toast('Project not found'); await loadProjectsList(); backToClientsFromProject(null); return; }
  currentProject = project;
  projectPfmFor = null;   // its Offers & CRs are fetched fresh on every open
  showProjectDetailView();
  renderProjectDetail(project);
}

async function reloadCurrentProject() {
  if (!currentProject) return;
  let project;
  try { project = await window.api.getProject(currentProject.id); }
  catch { return; }
  if (!project) { backToClientsFromProject(null); return; }
  currentProject = project;
  renderProjectDetail(project);
}

function renderProjectDetail(p) {
  const host = document.getElementById('projects-detail-view');
  host.innerHTML = '';
  // The project's own name is record data — pass it as the detail so it is
  // never run through the dictionary.
  setAppTitle('Project', p.name || '');

  // Breadcrumb trail: Clients / <client, if any> / <name>
  const crumbs = pjMk('div', 'pj-crumbs');
  const crumbRoot = pjMk('button', 'pj-crumb-link', 'Clients');
  crumbRoot.addEventListener('click', () => { switchModule('clients'); backToClientsList(); });
  crumbs.appendChild(crumbRoot);
  const primaryCompany = cpjPrimaryCompany(p);
  if (primaryCompany) {
    const clientSep = pjMk('span', 'pj-crumb-sep');
    clientSep.innerHTML = ic('chevron-right');
    crumbs.appendChild(clientSep);
    const crumbClient = pjMk('button', 'pj-crumb-link', companyDisplayName(primaryCompany));
    crumbClient.addEventListener('click', () => {
      switchModule('clients');
      openClientDetail(primaryCompany.id);
    });
    crumbs.appendChild(crumbClient);
  }
  const sep = pjMk('span', 'pj-crumb-sep');
  sep.innerHTML = ic('chevron-right');
  crumbs.appendChild(sep);
  crumbs.appendChild(pjMk('span', 'pj-crumb-here', p.name || 'Untitled project'));
  host.appendChild(crumbs);

  // Header: title + status + actions
  const head = pjMk('div', 'pj-detail-head');
  const titleWrap = pjMk('div');
  const title = pjMk('div', 'pj-detail-title');
  title.appendChild(document.createTextNode(p.name || 'Untitled project'));
  title.appendChild(pjMk('span', pjStatusClass(p.status), pjStatusLabel(p.status)));
  titleWrap.appendChild(title);
  head.appendChild(titleWrap);

  const actions = pjMk('div', 'pj-detail-actions');
  buildDetailActions(actions);
  head.appendChild(actions);
  host.appendChild(head);

  // ── Profile section ──
  const profile = pjMk('div', 'pj-section');
  const pHead = pjMk('div', 'pj-section-head');
  const pTitle = pjMk('div', 'pj-section-title');
  pTitle.innerHTML = ic('clipboard-list');
  pTitle.appendChild(document.createTextNode('Profile'));
  pHead.appendChild(pTitle);
  profile.appendChild(pHead);

  const grid = pjMk('div', 'pj-profile-grid');
  const field = (label, value) => {
    const f = pjMk('div');
    f.appendChild(pjMk('div', 'pj-field-label', label));
    f.appendChild(pjMk('div', 'pj-field-val', value || '—'));
    return f;
  };
  // Companies / Systems as pills — each cross-links into its Browse slice.
  const pillField = (label, items, kind) => {
    const f = pjMk('div');
    f.appendChild(pjMk('div', 'pj-field-label', label));
    if ((items || []).length) {
      const pills = pjMk('div', 'pj-pills');
      items.forEach(it => {
        const visible = kind === 'companies' ? companyDisplayName(it)
          : (lkLabelById('SYSTEM', it.id) || lkLabel('SYSTEM', it.label));
        const b = pjMk('button', 'pj-pill cell-link', visible);
        b.title = 'Browse all work for ' + visible;
        b.addEventListener('click', () => openBrowseSlice(kind, it.label));
        pills.appendChild(b);
      });
      f.appendChild(pills);
    } else {
      f.appendChild(pjMk('div', 'pj-field-val', '—'));
    }
    return f;
  };
  grid.appendChild(pillField('Companies', p.companies, 'companies'));
  grid.appendChild(pillField('Systems', p.systems, 'systems'));
  grid.appendChild(field('Status', pjStatusLabel(p.status)));
  const descField = pjMk('div'); descField.style.gridColumn = '1 / -1';
  descField.appendChild(pjMk('div', 'pj-field-label', 'Description'));
  descField.appendChild(pjMk('div', 'pj-field-val', p.description || '—'));
  grid.appendChild(descField);
  profile.appendChild(grid);
  host.appendChild(profile);

  // ── Time Tracking section — aggregated across every linked task's sessions.
  // No dedicated IPC: p.tasks[].workLogs already carries everything needed. ──
  const timeSec = pjMk('div', 'pj-section');
  timeSec.dataset.pageFeature = 'timesheet';   // hidden with the Today page
  const tmHead = pjMk('div', 'pj-section-head');
  const tmTitle = pjMk('div', 'pj-section-title');
  tmTitle.innerHTML = ic('clock');
  tmTitle.appendChild(document.createTextNode('Time Tracking'));
  tmHead.appendChild(tmTitle);
  timeSec.appendChild(tmHead);

  const projTasks = Array.isArray(p.tasks) ? p.tasks : [];
  const allLogs = projTasks.flatMap(t => Array.isArray(t.workLogs) ? t.workLogs : []);
  const projTotalMin = allLogs.reduce((s, w) => s + (Number(w.minutes) || 0), 0);
  const byType = {};
  allLogs.forEach(w => {
    const key = w.time || '—';
    byType[key] = (byType[key] || 0) + (Number(w.minutes) || 0);
  });

  // Same slim summary row as the task popup: hours with the minutes beneath,
  // the unit as its own element so it stays on the right side in RTL.
  const timeStats = pjMk('div', 'td-summary');
  const stat = (label, value, minutes) => {
    const c = pjMk('div', 'td-summary-item');
    c.appendChild(pjMk('span', 'td-summary-label', label));
    c.appendChild(pjMk('span', 'td-summary-value', value));
    if (minutes != null) {
      const meta = pjMk('span', 'td-summary-meta');
      meta.appendChild(pjMk('span', null, String(minutes)));
      meta.appendChild(document.createTextNode(' '));
      meta.appendChild(pjMk('span', null, 'minutes'));
      c.appendChild(meta);
    }
    return c;
  };
  timeStats.appendChild(stat('Total Hours', (projTotalMin / 60).toFixed(2), projTotalMin));
  timeStats.appendChild(stat('Sessions', String(allLogs.length)));
  timeStats.appendChild(stat('Tasks', String(projTasks.length)));
  // Work time and over time always; any other time type only when present.
  const typeCodes = ['WORK_TIME', 'OVERTIME', ...Object.keys(byType).filter(c => c !== 'WORK_TIME' && c !== 'OVERTIME')];
  typeCodes.forEach(code => {
    const mins = byType[code] || 0;
    const c = stat(lkLabel('TIME_TYPE', code) || code, (mins / 60).toFixed(2), mins);
    if (code === 'OVERTIME' && mins > 0) c.classList.add('is-overtime');
    timeStats.appendChild(c);
  });
  // First → last session date, so the hours have a time frame.
  const dates = allLogs.map(w => w.date).filter(Boolean).sort();
  if (dates.length) {
    const period = pjMk('div', 'td-summary-item pj-time-period');
    period.appendChild(pjMk('span', 'td-summary-label', 'Period'));
    const range = pjMk('span', 'td-summary-value');
    range.dir = 'ltr';
    range.textContent = dates[0] === dates[dates.length - 1] ? dates[0] : dates[0] + ' → ' + dates[dates.length - 1];
    period.appendChild(range);
    timeStats.appendChild(period);
  }
  timeSec.appendChild(timeStats);
  if (!allLogs.length) timeSec.appendChild(pjMk('div', 'cp-records-empty', 'No sessions logged on this project yet.'));
  host.appendChild(timeSec);

  // ── Offers & CRs linked to this project (pfm.js). Their stages carry the
  // quotation, approvals and invoices that used to be project documents. ──
  host.appendChild(buildProjectPfmSection(p));

  appendProjectLinkedSections(host, p);
}

// The Knowledge Hub items linked to this project itself (knowledge_items.project_id,
// migration 081; not every item of its client, which the client page lists),
// then its Tasks.
function appendProjectLinkedSections(host, p) {
  host.appendChild(buildKnowledgeLinkedSection({
    projectId: p.id,
    companyIds: (p.companies || []).map(c => c.id),
    systemIds: (p.systems || []).map(s => s.id),
    emptyText: 'No Knowledge Hub items linked to this project yet.',
  }));

  // ── Tasks section (ProjectTasksV2: each task with its work sessions nested) ──
  const tasksSec = pjMk('div', 'pj-section');
  tasksSec.dataset.pageFeature = 'all-tasks';   // hidden with the Client Tasks page
  const tHead = pjMk('div', 'pj-section-head');
  const tTitle = pjMk('div', 'pj-section-title');
  tTitle.innerHTML = ic('list');
  const list = Array.isArray(p.tasks) ? p.tasks : [];
  tTitle.appendChild(document.createTextNode('Tasks (' + list.length + ')'));
  tHead.appendChild(tTitle);
  const tActions = pjMk('div', 'pj-section-actions');
  const foldBtn = buildCollapseAllBtn(list, () => renderProjectDetail(p));
  if (foldBtn) tActions.appendChild(foldBtn);
  const newBtn = pjMk('button', 'btn primary');
  newBtn.innerHTML = ic('plus') + ' New Task';
  newBtn.title = 'Create a new task already linked to this project';
  newBtn.addEventListener('click', openProjectNewTask);
  // No "Link Task": it only offered tasks with no project, and there are none
  // now that every client task belongs to a project.
  tActions.appendChild(newBtn);
  tHead.appendChild(tActions);
  tasksSec.appendChild(tHead);

  if (list.length === 0) {
    tasksSec.appendChild(pjMk('div', 'cp-records-empty', 'No tasks yet — use “New Task” to add one.'));
  } else {
    list.forEach(t => tasksSec.appendChild(buildLinkedTaskCard(t, {
      onEdit: () => openProjectEditTask(t.id),
      // No unlink: every client task belongs to a project. Move one through
      // Edit or Task Detail's project pencil instead.
      onDelete: () => doDeleteProjectTask(t),
      onSessionSaved: reloadCurrentProject,
    })));
  }
  host.appendChild(tasksSec);
}

// One task linked to a container (a Project or a Department): its profile + the
// list of its work sessions (or a "No sessions yet" note). Zero-log tasks appear
// here too. `handlers` is `{ onEdit, onUnlink, onDelete, unlinkTitle }` — the only
// bits that differ between the Project and Department contexts; shared by both
// renderProjectDetail's Tasks section and Internal Tasks' department panel.
// Task ids whose sessions table is collapsed — ephemeral UI state (not
// persisted), shared across Projects and Internal Tasks since both rebuild
// their card list from scratch on every reload and would otherwise forget it.
const collapsedTaskCards = new Set();

// "Collapse all / Expand all" for a list of task cards. Only tasks with
// sessions can collapse, so only those count; null when none have any.
// Flips every one of them in collapsedTaskCards, then redraws the list.
function buildCollapseAllBtn(tasks, rerender) {
  const ids = tasks.filter(t => Array.isArray(t.workLogs) && t.workLogs.length > 0).map(t => t.id);
  if (ids.length === 0) return null;
  const allCollapsed = ids.every(id => collapsedTaskCards.has(id));
  const btn = pjMk('button', 'btn');
  btn.type = 'button';
  btn.innerHTML = ic(allCollapsed ? 'maximize-2' : 'minimize-2') + ' ' + (allCollapsed ? 'Expand all' : 'Collapse all');
  btn.title = allCollapsed ? 'Show the sessions of every task' : 'Hide the sessions of every task';
  btn.addEventListener('click', () => {
    ids.forEach(id => { if (allCollapsed) collapsedTaskCards.delete(id); else collapsedTaskCards.add(id); });
    rerender();
  });
  return btn;
}

function buildLinkedTaskCard(t, handlers) {
  const card = pjMk('div', 'pj-task-card');
  const logs = Array.isArray(t.workLogs) ? t.workLogs : [];

  const head = pjMk('div', 'pj-task-head');
  const title = pjMk('div', 'pj-task-title', t.name || '(untitled task)');
  // The title opens Task Detail, same as the eye button.
  title.classList.add('clickable');
  title.title = 'View task details';
  title.addEventListener('click', () => openTaskDetail(t.id));
  head.appendChild(title);
  const statusPill = pjMk('span', 'status-badge ' + statusClass(t.status),
    lkLabel('ENTRY_STATUS', t.status) || '—');
  head.appendChild(statusPill);
  const spacer = pjMk('div'); spacer.style.flex = '1'; head.appendChild(spacer);

  // Collapse/expand the sessions table below — only offered when there's
  // something to collapse. `sessionsTable` is assigned once it's built further
  // down; the click handler closes over it (it always runs after the table exists).
  let sessionsTable = null;
  const isCollapsed = () => collapsedTaskCards.has(t.id);
  const setCollapsed = (on) => { if (on) collapsedTaskCards.add(t.id); else collapsedTaskCards.delete(t.id); };
  if (logs.length > 0) {
    const collapseBtn = pjMk('button', 'row-btn');
    const setChevron = (expanded) => {
      collapseBtn.innerHTML = ic('chevron-down');
      collapseBtn.querySelector('svg').style.transform = expanded ? 'rotate(180deg)' : '';
      collapseBtn.title = expanded ? 'Collapse sessions' : 'Expand sessions';
    };
    setChevron(!isCollapsed());
    collapseBtn.addEventListener('click', () => {
      const collapsed = isCollapsed();
      setCollapsed(!collapsed);
      if (sessionsTable) sessionsTable.style.display = collapsed ? '' : 'none';
      setChevron(collapsed);
    });
    head.appendChild(collapseBtn);
  }

  const viewBtn = pjMk('button', 'row-btn');
  viewBtn.innerHTML = ic('eye'); viewBtn.title = 'View task details';
  viewBtn.addEventListener('click', () => openTaskDetail(t.id));
  head.appendChild(viewBtn);
  const editBtn = pjMk('button', 'row-btn');
  editBtn.innerHTML = ic('pencil'); editBtn.title = 'Edit task';
  editBtn.addEventListener('click', handlers.onEdit);
  head.appendChild(editBtn);

  // One-click Done (Milestone 10) — persists immediately (like every other
  // edit on this card), unlike Timesheet's debounced in-memory rows. Carries
  // the same undo affordance as the Timesheet versions of this button (the
  // milestone's own spec: "sets status DONE ... with the existing undo
  // toast") — this card's copy originally shipped without it.
  if (t.status !== 'DONE') {
    const doneBtn = pjMk('button', 'row-btn done-btn');
    doneBtn.innerHTML = ic('check'); doneBtn.title = 'Mark done';
    const setStatus = async (status) => {
      await updateTaskInDomain(t, { status });
      if (handlers.onSessionSaved) await handlers.onSessionSaved();
    };
    doneBtn.addEventListener('click', async () => {
      const prevStatus = t.status;
      try { await setStatus('DONE'); }
      catch { toast('Could not mark task done'); return; }
      showGenericUndo('Marked done', async () => {
        try { await setStatus(prevStatus); }
        catch { toast('Could not undo'); }
      });
    });
    head.appendChild(doneBtn);
  }

  // A zero-log task has no other identity once it loses this container's link
  // (there's no day-agnostic pool to find it in anymore) — delete it outright
  // instead of offering an unlink that would silently orphan it. A task with
  // sessions stays reachable via Timesheet/Browse either way, so unlink remains
  // safe there.
  const hasLogs = (t.logCount || 0) > 0;
  const actsWrap = pjMk('div', 'row-actions');
  const restoreActs = () => {
    actsWrap.innerHTML = '';
    // Convert to the other domain — shown
    // regardless of session count, since crossing domains is a classification
    // change, not a container change, and a task with sessions can convert
    // just as safely as a zero-log one.
    if (handlers.onConvert) {
      const convBtn = pjMk('button', 'row-btn');
      convBtn.innerHTML = ic('arrow-right'); convBtn.title = handlers.convertTitle || 'Convert';
      convBtn.addEventListener('click', handlers.onConvert);
      actsWrap.appendChild(convBtn);
    }
    if (hasLogs) {
      // Unlink only makes sense when this card is shown inside a container (a
      // Project or Department) — omit handlers.onUnlink (e.g. the All Tasks
      // page, which isn't a container) to show no action here at all.
      if (handlers.onUnlink) {
        const unlinkBtn = pjMk('button', 'row-btn del');
        unlinkBtn.innerHTML = ic('x'); unlinkBtn.title = handlers.unlinkTitle || 'Unlink';
        unlinkBtn.addEventListener('click', handlers.onUnlink);
        actsWrap.appendChild(unlinkBtn);
      }
    } else {
      const delBtn = pjMk('button', 'row-btn del');
      delBtn.innerHTML = ic('trash-2'); delBtn.title = 'Delete task';
      delBtn.addEventListener('click', () => showDeleteConfirm(actsWrap, handlers.onDelete, restoreActs));
      actsWrap.appendChild(delBtn);
    }
  };
  restoreActs();
  head.appendChild(actsWrap);
  card.appendChild(head);

  const metaBits = [companyDisplayName(t.company), lkLabel('SYSTEM', t.system)].filter(Boolean).join(' · ');
  const mins = t.totalMinutes || 0;
  const logCount = t.logCount || 0;
  const summary = pjMk('div', 'pj-task-meta',
    (metaBits ? metaBits + '  ·  ' : '') + logCount + ' session' + (logCount === 1 ? '' : 's') +
    (mins ? '  ·  ' + mins + ' min (' + (mins / 60).toFixed(2) + ' h)' : ''));
  // Last day worked — the one fact a collapsed card would otherwise hide.
  const lastDate = logs.reduce((max, w) => (w.date && w.date > max ? w.date : max), '');
  if (lastDate) {
    summary.appendChild(document.createTextNode('  ·  '));
    summary.appendChild(pjMk('span', 'pj-task-last',
      window.ctI18n?.t?.('worked {date}', { date: lastDate }) || ('worked ' + lastDate)));
  }
  // Milestone 9 — only shown where the card doesn't already imply its own
  // container (see the All Tasks call site's showContainerTag flag). It sits
  // on the meta line, so a card is two lines, not three.
  const metaRow = pjMk('div', 'pj-task-meta-row');
  metaRow.appendChild(summary);
  if (handlers.showContainerTag) {
    const containerTag = projectRowTag(t.projectId) || departmentRowTag(t.departmentId);
    if (containerTag) metaRow.appendChild(containerTag);
  }
  card.appendChild(metaRow);

  if (logs.length === 0) {
    const empty = pjMk('div', 'pj-task-empty', 'No sessions yet');
    card.appendChild(empty);
  } else {
    const table = document.createElement('table');
    sessionsTable = table;
    table.className = 'pj-sessions';
    table.style.cssText = 'width:100%;margin-top:8px' + (isCollapsed() ? ';display:none' : '');
    // The first four columns size to their content (see .pj-sessions in app.css);
    // "What was done" takes the rest and is the only one that wraps.
    table.innerHTML = '<thead><tr>' +
      '<th>Date</th><th>Time</th><th>Work Nature</th>' +
      '<th style="text-align:right">Min</th><th class="pj-sessions-desc">What was done</th>' +
      '<th style="width:44px"></th></tr></thead><tbody></tbody>';
    const tb = table.querySelector('tbody');
    logs.forEach(w => {
      const tr = document.createElement('tr');
      tr.appendChild(textCell(w.date || '—'));
      const timeSpan = pjMk('span', null, lkLabel('TIME_TYPE', w.time) || '—');
      if (w.time === 'OVERTIME') timeSpan.style.color = 'var(--bad)';
      tr.appendChild(cellWrap(timeSpan, 'cell'));
      tr.appendChild(textCell(lkLabel('ACTIVITY_TYPE', w.natural) || '—'));
      const minTd = document.createElement('td'); minTd.style.textAlign = 'right';
      const minDiv = pjMk('div', 'cell cell-right');
      minDiv.appendChild(document.createTextNode((w.minutes === '' || w.minutes == null) ? '—' : String(w.minutes)));
      minTd.appendChild(minDiv); tr.appendChild(minTd);
      tr.appendChild(textCell(w.description || '—'));
      const editBtn = pjMk('button', 'row-btn');
      editBtn.innerHTML = ic('pencil'); editBtn.title = 'Edit session';
      editBtn.addEventListener('click', () => openSessionModal(w, { onSaved: handlers.onSessionSaved }));
      tr.appendChild(cellWrap(editBtn, 'cell'));
      tb.appendChild(tr);
    });
    card.appendChild(table);
  }
  return card;
}

// (Re)build the Edit / Delete buttons in the detail header's action container.
function buildDetailActions(container) {
  container.innerHTML = '';
  const edit = pjMk('button', 'btn');
  edit.innerHTML = ic('pencil') + ' Edit';
  edit.addEventListener('click', () => openProjectModal(currentProject.id));
  const del = pjMk('button', 'btn del-action');
  del.innerHTML = ic('trash-2') + ' Delete';
  del.addEventListener('click', () => showDeleteConfirm(container,
    () => deleteCurrentProject(),
    () => buildDetailActions(container)));
  container.appendChild(edit);
  container.appendChild(del);
}

// Human-readable file size for the document cards.
function fmtFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 10 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
}

// ── Project add/edit modal ──
// A project belongs to one client, fixed when it is created. Editing, or
// creating from a client's page, shows that client as plain text; creating
// anywhere else (Ctrl+N, the command palette) asks for it. `companyId` presets it.
function openProjectModal(id = null, companyId = null) {
  projectEditId = id;
  const src = id != null ? (currentProject && currentProject.id === id ? currentProject
                            : projectsList.find(p => p.id === id)) : null;
  const isEdit = !!src;
  document.getElementById('project-modal-title').textContent = isEdit ? 'Edit Project' : 'New Project';
  document.querySelector('#project-modal .modal-footer .btn.primary').textContent = isEdit ? 'Save Changes' : 'Create Project';

  document.getElementById('p-name').value        = src?.name || '';
  const fixedClient = src ? (src.companies || [])[0] || null
    : companyId != null ? lkOptions('COMPANY', true).find(o => o.id === Number(companyId)) || null : null;
  pProjectClientId = fixedClient ? fixedClient.id : null;
  const clientSelect = document.getElementById('p-client'), clientFixed = document.getElementById('p-client-fixed');
  clientSelect.hidden = !!src || !!fixedClient;
  clientFixed.hidden = !clientSelect.hidden;
  clientFixed.textContent = fixedClient ? companyDisplayName(fixedClient) : (src ? 'No client' : '');
  clientFixed.dataset.userContent = '';
  if (!clientSelect.hidden) {
    clientSelect.innerHTML = '';
    const none = document.createElement('option'); none.value = ''; none.textContent = 'Choose a client'; clientSelect.appendChild(none);
    lkOptions('COMPANY').forEach(o => {
      const option = document.createElement('option'); option.dataset.userContent = '';
      option.value = String(o.id); option.textContent = companyDisplayName(o); clientSelect.appendChild(option);
    });
    clientSelect.value = '';
  }
  pSystemsPicker = buildTagPicker(document.getElementById('p-systems'),
    lkOptions('SYSTEM').map(o => ({ id: o.id, label: lookupDisplayName(o) })),
    (src?.systems || []).map(s => s.id), 'Search systems…');
  populateSelect('p-status', 'projectStatus', src?.status || 'ACTIVE');
  document.getElementById('p-description').value  = src?.description || '';

  clearErrorsIn('#project-modal');
  document.getElementById('project-modal-overlay').classList.add('open');
  setTimeout(() => document.getElementById('p-name').focus(), 80);
}
function closeProjectModal() {
  document.getElementById('project-modal-overlay').classList.remove('open');
  projectEditId = null;
}
function projectOverlayClick(e) {
  if (e.target === document.getElementById('project-modal-overlay')) closeProjectModal();
}

async function submitProjectModal() {
  clearErrorsIn('#project-modal');
  const name = document.getElementById('p-name').value.trim();
  if (!name) { markError('p-name'); return; }
  const clientSelect = document.getElementById('p-client');
  const clientId = projectEditId != null ? null : (clientSelect.hidden ? pProjectClientId : Number(clientSelect.value) || null);
  if (projectEditId == null && clientId == null) { markError('p-client'); return; }
  const data = {
    name,
    // The client is set once, on create; an update leaves it alone.
    companyIds:  clientId != null ? [clientId] : [],
    systemIds:   pSystemsPicker ? pSystemsPicker.getSelectedIds() : [],
    status:      document.getElementById('p-status').value || 'ACTIVE',
    description: document.getElementById('p-description').value.trim(),
  };

  try {
    if (projectEditId != null) {
      const updated = await window.api.updateProject(projectEditId, data);
      closeProjectModal();
      if (updated && currentProject && currentProject.id === updated.id) {
        currentProject = updated;
        renderProjectDetail(updated);
      }
      await loadProjectsList();
      toast('Project saved');
    } else {
      const created = await window.api.createProject(data);
      closeProjectModal();
      await loadProjectsList();
      if (created) openProjectDetail(created.id);
      toast('Project created');
    }
  } catch { toast('Could not save project'); }
}

// ── Delete + undo (re-creates the project on undo: no hard loss) ──
async function deleteCurrentProject() {
  if (!currentProject) return;
  // Full object (profile + tasks), plus the Offers & CRs and Knowledge Hub
  // items linked to it: the delete unlinks them (SET NULL) and an undo links them again.
  let pfmIds = [], knowledgeIds = [];
  try { pfmIds = ((await window.api.listPfmItems({ projectId: currentProject.id, includeArchived: true })) || []).map(i => i.id); }
  catch { /* nothing to relink */ }
  try { knowledgeIds = ((await window.api.listKnowledgeItems()) || []).filter(i => i.projectId === currentProject.id).map(i => i.id); }
  catch { /* nothing to relink */ }
  const snapshot = { ...currentProject, pfmIds, knowledgeIds };
  let res;
  try { res = await window.api.deleteProject(snapshot.id); }
  catch { toast('Could not delete project'); buildDetailActions(document.querySelector('.pj-detail-actions')); return; }
  if (res && res.ok === false) {
    // Its tasks would be left with no project — they must be moved first.
    toast(res.taskCount ? "Move or delete this project's tasks first" : 'Could not delete project');
    buildDetailActions(document.querySelector('.pj-detail-actions'));
    return;
  }
  showProjectUndoToast(snapshot);
  backToClientsFromProject(snapshot);
}
function showProjectUndoToast(snapshot) {
  undoProject = snapshot;
  clearTimeout(_undoProjectTimer);
  document.getElementById('project-undo-toast').classList.add('visible');
  _undoProjectTimer = setTimeout(hideProjectUndoToast, 5000);
}
function hideProjectUndoToast() {
  document.getElementById('project-undo-toast').classList.remove('visible');
  // Undo window lapsed without an undo → the deletion is final; purge the
  // project's entire file folder (best-effort; the boot orphan-sweep is backup).
  if (undoProject) {
    window.api.purgeProjectFiles(undoProject.id).catch(() => {});
    // Zero-log tasks have no other identity once their project is gone for good
    // (there's no day-agnostic pool to find them in) — clean them up so they don't
    // become permanently unreachable orphans. Tasks with sessions stay untouched;
    // they're already unlinked (SET NULL) and remain visible via Timesheet/Browse.
    (undoProject.tasks || []).filter(t => !t.logCount).forEach(t => window.api.deleteTask(t.id).catch(() => {}));
  }
  undoProject = null;
}
async function undoDeleteProject() {
  if (!undoProject) return;
  const snap = undoProject;
  undoProject = null;
  clearTimeout(_undoProjectTimer);
  document.getElementById('project-undo-toast').classList.remove('visible');
  try {
    const created = await window.api.createProject({
      name: snap.name, description: snap.description, status: snap.status,
      systemIds: (snap.systems || []).map(s => s.id), companyIds: (snap.companies || []).map(c => c.id),
    });
    // Move the project's file folder (old documents kept by migration 074) onto the new id.
    await window.api.restoreProjectFiles(snap.id, created.id);
    if (snap.pfmIds?.length) await window.api.relinkPfmProject(created.id, snap.pfmIds);
    if (snap.knowledgeIds?.length) {
      await window.api.relinkKnowledgeProject(created.id, snap.knowledgeIds);
      knowledgeLoaded = false;   // the Hub reloads its list next time it opens
    }
    // Milestone 9: a task can no longer be linked to a Project it's already
    // linked to a Department for (mutual exclusivity) — linkProjectTask
    // returns {ok:false} instead of throwing in that case, so a task
    // re-linked to a Department during the 5s undo window doesn't silently
    // report success here.
    const relinkFailures = [];
    for (const t of (snap.tasks || [])) {
      const res = await window.api.linkProjectTask(created.id, t.id);
      if (res && res.ok === false) relinkFailures.push(t.name || ('#' + t.id));
    }
    toast(relinkFailures.length
      ? `Project restored, but couldn't relink: ${relinkFailures.join(', ')}`
      : 'Project restored');
  } catch { toast('Could not restore project'); }
  await loadProjectsList();
}

// ── Link an existing task ──
// Which project the Link Task modal is currently linking into. Internal Work
// has no equivalent: departments::link-task retired with the db.js functions
// behind it, so a task joins a department by conversion, not by linking.
let _linkProjectId = null;

async function openLinkModal() {
  _linkProjectId = currentProject?.id ?? null;
  try { linkableTasks = await window.api.listLinkableTasks(); }
  catch { toast('Could not load tasks'); return; }
  if (!Array.isArray(linkableTasks)) linkableTasks = [];
  document.getElementById('link-task-filter').value = '';
  renderLinkList();
  document.getElementById('link-task-overlay').classList.add('open');
}
function closeLinkModal() {
  document.getElementById('link-task-overlay').classList.remove('open');
}
function linkTaskOverlayClick(e) {
  if (e.target === document.getElementById('link-task-overlay')) closeLinkModal();
}
function renderLinkList() {
  const host = document.getElementById('link-task-list');
  const q = (document.getElementById('link-task-filter').value || '').toLowerCase().trim();
  host.innerHTML = '';

  const all = (linkableTasks || []).filter(t => textMatch(
    [t.name, t.company, t.companyCode, t.companyNameEn, t.companyNameAr,
      t.system, t.source, t.allSourceText], q));

  if (all.length === 0) {
    host.appendChild(pjMk('div', 'cp-records-empty', 'No unlinked tasks available.'));
    return;
  }

  all.forEach(t => {
    const row = pjMk('div', 'pj-link-row');
    const info = pjMk('div', 'pj-link-info');
    const main = pjMk('div', 'pj-link-main', t.name || '(untitled task)');
    info.appendChild(main);
    const metaBits = [companyDisplayName(t.company), lkLabel('SYSTEM', t.system)].filter(Boolean).join(' · ');
    const logCount = t.logCount || 0;
    const sess = logCount + ' session' + (logCount === 1 ? '' : 's');
    const meta = pjMk('div', 'pj-link-meta', sess + (metaBits ? ' · ' + metaBits : ''));
    info.appendChild(meta);
    row.appendChild(info);

    const btn = pjMk('button', 'btn primary');
    btn.style.padding = '6px 14px';
    btn.textContent = 'Link';
    btn.addEventListener('click', () => doLinkTask(t.id));
    row.appendChild(btn);
    host.appendChild(row);
  });
}
async function doLinkTask(taskId) {
  let res;
  try { res = await window.api.linkProjectTask(_linkProjectId, taskId); }
  catch { toast('Could not link task'); return; }
  // The picker already excludes internal tasks, but check ok anyway rather
  // than assuming success.
  if (res && res.ok === false) { toast(res.error || 'Could not link task'); return; }
  // Drop the just-linked task from the picker source, refresh the view.
  linkableTasks = (linkableTasks || []).filter(t => t.id !== taskId);
  renderLinkList();
  await reloadCurrentProject();
  toast('Task linked');
}
// Delete a zero-log project task outright (see buildProjectTaskCard for why: it
// has no other identity once unlinked). Undo re-creates an equivalent task.
async function doDeleteProjectTask(task) {
  try { await window.api.deleteTask(task.id); }
  catch { toast('Could not delete task'); return; }
  await reloadCurrentProject();
  showGenericUndo('Task deleted', async () => {
    try {
      await window.api.createTask({
        name: task.name, status: task.status, company: task.company, system: task.system,
        source: task.source, projectId: task.projectId,
      });
    } catch { toast('Could not restore task'); return; }
    await reloadCurrentProject();
  });
}

// ══ ALL TASKS — cross-cutting filterable view of every task ════════════════
// Unlike Projects/Internal Tasks (one container's tasks at a time), this page
// lists every task the user owns regardless of its Project/Department links,
// each with its full session history — the one place "which task is this
// session actually on?" can be answered without knowing where to look first.
// Milestone 7 note: All Tasks deliberately STAYS on tasks:list (full payload,
// nested workLogs), not the lightweight tasks:index — despite the original
// ROADMAP spec assuming its filter logic (atTaskMatchesFilters) was the only
// consumer. Its cards are built by buildLinkedTaskCard(t, handlers), the same
// renderer Projects/Internal Tasks use, which nests each task's sessions in a
// collapsible table — switching this list to tasks:index would silently make
// every card's sessions disappear. Only the picker call sites (Add Record,
// Session edit modal, Merge modal) and the palette actually never render
// sessions, so only those were switched.
let allTasksList = [];        // Task[] (with nested workLogs) from tasks:list — CLIENT tasks only
let atProjectsIdx = [];       // for the Project filter dropdown (all statuses, not just ACTIVE)
let atStatuses = new Set();   // active ENTRY_STATUS filter chips
// Milestone 11 — the IntersectionObserver an in-progress incremental render
// created, if any. Every call to renderAllTasksCards() disconnects this
// before building a new one, so a superseded render's observer (e.g. from
// fast typing in the search box, each keystroke re-rendering) is never left
// orphaned, still watching a sentinel that's no longer in the live DOM.
let atCardsObserver = null;
let atPresetFilter = null;    // one-shot filter applied on next render, then cleared
// Milestone 11 — a second one-shot, same apply-after-DOM-attachment mechanism
// as atPresetFilter above, but sourced from persisted uiState instead of an
// explicit click-through; uses the selects' own raw string values (not
// atPresetFilter's numeric-id convention), applied first so a genuine
// atPresetFilter (a just-taken, more specific action) can still override it.
let atRestoreFilter = null;

// Snapshot the filter bar's current values into uiState.filters.allTasks —
// called after every change so relaunching the app lands back on the same slice.
function persistAllTasksFilters() {
  uiState.filters.allTasks = {
    search: document.getElementById('at-search')?.value || '',
    company: document.getElementById('at-company')?.value || '',
    system: document.getElementById('at-system')?.value || '',
    project: document.getElementById('at-project')?.value || '',
    statuses: Array.from(atStatuses),
    sort: atSort,
  };
  saveUiStateDebounced();
}

async function initAllTasksModule() {
  try {
    [allTasksList, atProjectsIdx] = await Promise.all([
      window.api.listTasks(), window.api.listProjects(),
    ]);
  } catch { toast('Could not load tasks'); return; }
  if (!Array.isArray(allTasksList))     allTasksList = [];
  if (!Array.isArray(atProjectsIdx))    atProjectsIdx = [];
  const savedFilters = uiState.filters.allTasks;
  if (savedFilters) {
    atStatuses = new Set(savedFilters.statuses || []);
    if (savedFilters.sort && AT_COLUMNS.some(c => c.key && c.key === savedFilters.sort.key)) atSort = savedFilters.sort;
    atRestoreFilter = savedFilters;
  }
  renderAllTasksPanel();
}

// Build the whole panel (filter bar + cards) once per load/reload; filter
// changes only re-render the cards container so the search input never loses
// focus mid-keystroke (same shell-vs-body split renderCatRecords uses).
function renderAllTasksPanel() {
  const host = document.getElementById('at-panel');
  host.innerHTML = '';

  // No All / Project tasks / Unassigned switch any more: every client task
  // belongs to a project, so "Unassigned" would always be empty.
  const bar = document.createElement('div'); bar.className = 'cp-filter-bar';
  const mkField = (labelText, el) => {
    const f = document.createElement('div'); f.className = 'cp-filter-field';
    const l = document.createElement('label'); l.textContent = labelText;
    f.appendChild(l); f.appendChild(el); return f;
  };

  const searchInp = document.createElement('input');
  searchInp.type = 'text'; searchInp.id = 'at-search'; searchInp.placeholder = 'Search tasks…';
  searchInp.addEventListener('input', () => { renderAllTasksCards(); persistAllTasksFilters(); });
  bar.appendChild(mkField('Search', searchInp));

  const mkSelect = (id, allLabel, extraOpts, onChange) => {
    const sel = document.createElement('select'); sel.id = id;
    const allOpt = document.createElement('option'); allOpt.value = ''; allOpt.textContent = allLabel;
    sel.appendChild(allOpt);
    extraOpts.forEach(o => {
      const opt = document.createElement('option'); opt.dataset.userContent = ''; opt.value = o.value; opt.textContent = o.label;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', () => { (onChange || renderAllTasksCards)(); persistAllTasksFilters(); });
    return sel;
  };

  // Company / System changes narrow the Project list to related projects first.
  const onScopeChange = () => { refreshAllTasksProjectOptions(); renderAllTasksCards(); };
  bar.appendChild(mkField('Client', mkSelect('at-company', 'All clients',
    lkOptions('COMPANY').map(o => ({ value: o.label, label: companyDisplayName(o) })), onScopeChange)));
  bar.appendChild(mkField('System', mkSelect('at-system', 'All systems',
    lkOptions('SYSTEM').map(o => ({ value: o.label, label: lookupDisplayName(o) })), onScopeChange)));
  bar.appendChild(mkField('Project', mkSelect('at-project', 'All projects',
    atProjectsIdx.map(p => ({ value: String(p.id), label: p.name })))));

  const chipsField = document.createElement('div'); chipsField.className = 'cp-filter-field';
  const chipsLabel = document.createElement('label'); chipsLabel.textContent = 'Status';
  const chipsWrap = document.createElement('div'); chipsWrap.className = 'filter-chips'; chipsWrap.id = 'at-status-chips';
  chipsField.appendChild(chipsLabel); chipsField.appendChild(chipsWrap);
  bar.appendChild(chipsField);

  const clearBtn = document.createElement('button'); clearBtn.className = 'cp-filter-clear';
  clearBtn.type = 'button';
  clearBtn.innerHTML = ic('x');
  clearBtn.title = 'Clear filters';
  clearBtn.addEventListener('click', () => {
    atStatuses.clear();
    searchInp.value = '';
    ['at-company', 'at-system', 'at-project'].forEach(id => { document.getElementById(id).value = ''; });
    refreshAllTasksProjectOptions();
    renderAllTasksStatusChips();
    renderAllTasksCards();
    persistAllTasksFilters();
  });
  bar.appendChild(clearBtn);
  host.appendChild(bar);

  // Milestone 11 — apply persisted filters first (so relaunching lands on the
  // same slice), then a genuine one-shot atPresetFilter on top, since that's a
  // just-taken, more specific action that should win. Both must run AFTER
  // `bar` is attached to the live document (host.appendChild above), since
  // getElementById can't find an element that only exists in a detached node.
  if (atRestoreFilter) {
    const r = atRestoreFilter; atRestoreFilter = null;
    if (r.search) searchInp.value = r.search;
    if (r.company) document.getElementById('at-company').value = r.company;
    if (r.system) document.getElementById('at-system').value = r.system;
    if (r.project) document.getElementById('at-project').value = r.project;
  }
  if (atPresetFilter) {
    const preset = atPresetFilter; atPresetFilter = null;
    if (preset.company) document.getElementById('at-company').value = preset.company;
    if (preset.system) document.getElementById('at-system').value = preset.system;
    if (preset.projectId != null) document.getElementById('at-project').value = String(preset.projectId);
  }
  refreshAllTasksProjectOptions();

  renderAllTasksStatusChips();

  const cardsHost = document.createElement('div'); cardsHost.id = 'at-cards';
  cardsHost.style.marginTop = 'var(--space-5)';
  host.appendChild(cardsHost);
  renderAllTasksCards();
}

function renderAllTasksStatusChips() {
  const wrap = document.getElementById('at-status-chips');
  wrap.innerHTML = '';
  lkOptions('ENTRY_STATUS').forEach(o => {
    const btn = document.createElement('button');
    btn.className = 'filter-chip' + (atStatuses.has(o.code) ? ' active' : '');
    btn.dataset.userContent = ''; btn.textContent = lookupDisplayName(o);
    btn.addEventListener('click', () => {
      if (atStatuses.has(o.code)) atStatuses.delete(o.code); else atStatuses.add(o.code);
      btn.classList.toggle('active');
      renderAllTasksCards();
      persistAllTasksFilters();
    });
    wrap.appendChild(btn);
  });
}

// A project is related to a company/system when it's linked to it on the
// project profile, or when any of its tasks carries that company/system.
function atProjectMatchesScope(p, company, system) {
  const tasks = allTasksList.filter(t => String(t.projectId) === String(p.id));
  if (company && !(p.companies || []).some(c => c.label === company)
      && !tasks.some(t => t.company === company)) return false;
  if (system && !(p.systems || []).some(s => s.label === system)
      && !tasks.some(t => t.system === system)) return false;
  return true;
}

// Rebuild the Project dropdown to only the projects related to the selected
// Company / System. A selected project that drops out resets to All projects.
function refreshAllTasksProjectOptions() {
  const sel = document.getElementById('at-project');
  if (!sel) return;
  const company = document.getElementById('at-company').value;
  const system = document.getElementById('at-system').value;
  const current = sel.value;
  const projects = atProjectsIdx.filter(p => atProjectMatchesScope(p, company, system));
  while (sel.options.length > 1) sel.remove(1);
  projects.forEach(p => {
    const opt = document.createElement('option'); opt.dataset.userContent = '';
    opt.value = String(p.id); opt.textContent = p.name;
    sel.appendChild(opt);
  });
  sel.value = projects.some(p => String(p.id) === current) ? current : '';
}

function atTaskMatchesFilters(t, q, company, system, projectSel) {
  if (atStatuses.size && !atStatuses.has(t.status)) return false;
  if (company && t.company !== company) return false;
  if (system && t.system !== system) return false;
  if (projectSel && String(t.projectId) !== projectSel) return false;
  if (q) {
    const hay = [t.name, t.company, t.companyCode, t.companyNameEn, t.companyNameAr,
      t.system, t.source, t.allSourceText].filter(Boolean).join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

// Re-render just the card list against the current filter control values.
function renderAllTasksCards() {
  const host = document.getElementById('at-cards');
  if (!host) return;
  // Disconnect any observer from a superseded render before replacing the
  // DOM it was watching — otherwise a render still mid-chunk-loading (e.g.
  // one keystroke ago) leaks: its sentinel is detached but the observer
  // keeps a live reference to it, and its closure keeps that whole stale
  // render's cards/filtered list/host alive.
  if (atCardsObserver) { atCardsObserver.disconnect(); atCardsObserver = null; }
  host.innerHTML = '';

  const q = (document.getElementById('at-search').value || '').trim().toLowerCase();
  const company = document.getElementById('at-company').value;
  const system = document.getElementById('at-system').value;
  const projectSel = document.getElementById('at-project').value;
  const filtered = allTasksList.filter(t => atTaskMatchesFilters(t, q, company, system, projectSel));

  const head = document.createElement('div'); head.className = 'cp-records-head';
  const title = document.createElement('h2'); title.className = 'cp-records-title';
  title.textContent = 'Client Tasks (' + filtered.length +
    (filtered.length !== allTasksList.length ? ' of ' + allTasksList.length : '') + ')';
  head.appendChild(title);
  host.appendChild(head);

  if (!filtered.length) {
    host.appendChild(pjMk('div', 'cp-records-empty',
      allTasksList.length ? 'No tasks match these filters.' : 'No tasks yet.'));
    return;
  }

  // One table row per task (title, status, client, project, sessions, hours,
  // last worked). Clicking a row opens Task Detail, where the sessions live.
  const rows = atSortTasks(filtered);
  const wrap = pjMk('div', 'cp-table-wrap at-table-wrap');
  const table = document.createElement('table'); table.className = 'at-table';
  const thead = document.createElement('thead'); const hr = document.createElement('tr');
  AT_COLUMNS.forEach(col => {
    const th = document.createElement('th');
    if (col.cls) th.className = col.cls;
    if (!col.key) { hr.appendChild(th); return; }
    const btn = pjMk('button', 'at-sort' + (atSort.key === col.key ? ' active' : ''));
    btn.type = 'button';
    btn.appendChild(pjMk('span', null, col.label));
    if (atSort.key === col.key) btn.insertAdjacentHTML('beforeend', ic(atSort.dir === 'asc' ? 'chevron-up' : 'chevron-down'));
    btn.addEventListener('click', () => {
      atSort = atSort.key === col.key
        ? { key: col.key, dir: atSort.dir === 'asc' ? 'desc' : 'asc' }
        : { key: col.key, dir: col.firstDir || 'asc' };
      renderAllTasksCards();
      persistAllTasksFilters();
    });
    th.appendChild(btn);
    hr.appendChild(th);
  });
  thead.appendChild(hr); table.appendChild(thead);
  const tbody = document.createElement('tbody'); table.appendChild(tbody);
  wrap.appendChild(table);
  host.appendChild(wrap);

  // Milestone 11 — incremental rendering: building every row at once against
  // the real dataset blew the ~100ms interaction budget, so render the first
  // chunk now and the rest as a sentinel below the table scrolls into view.
  const AT_CHUNK_SIZE = 80;
  const sentinel = document.createElement('div'); sentinel.className = 'at-load-sentinel';
  host.appendChild(sentinel);
  let renderedCount = 0;
  const renderChunk = () => {
    rows.slice(renderedCount, renderedCount + AT_CHUNK_SIZE)
      .forEach(t => tbody.appendChild(buildAllTasksRow(t)));
    renderedCount = Math.min(renderedCount + AT_CHUNK_SIZE, rows.length);
    if (renderedCount >= rows.length) {
      if (atCardsObserver) { atCardsObserver.disconnect(); atCardsObserver = null; }
      sentinel.remove();
    }
  };
  renderChunk();
  if (renderedCount < rows.length) {
    atCardsObserver = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) renderChunk();
    }, { root: host.closest('.cp-records-panel'), rootMargin: '400px' });
    atCardsObserver.observe(sentinel);
  }
}

// Client Tasks table columns. `key` makes a header sortable; `firstDir` is the
// direction a first click sorts in (numbers and dates start biggest/newest).
const AT_COLUMNS = [
  { key: 'name', label: 'Task', cls: 'at-col-task' },
  { key: 'status', label: 'Status' },
  { key: 'client', label: 'Client' },
  { key: 'project', label: 'Project' },
  { key: 'sessions', label: 'Sessions', cls: 'at-col-num', firstDir: 'desc' },
  { key: 'hours', label: 'Hours', cls: 'at-col-num', firstDir: 'desc' },
  { key: 'last', label: 'Last worked', firstDir: 'desc' },
  { key: null, cls: 'at-col-acts' },
];
let atSort = { key: 'last', dir: 'desc' };   // newest work first

function atLastDate(t) {
  return (Array.isArray(t.workLogs) ? t.workLogs : [])
    .reduce((max, w) => (w.date && w.date > max ? w.date : max), '');
}
function atSortTasks(list) {
  const value = {
    name: t => (t.name || '').toLowerCase(),
    status: t => lkLabel('ENTRY_STATUS', t.status) || '',
    client: t => companyDisplayName(t.company) || '',
    project: t => projectNameById(t.projectId) || '',
    sessions: t => t.logCount || 0,
    hours: t => t.totalMinutes || 0,
    last: t => atLastDate(t),
  }[atSort.key] || (t => atLastDate(t));
  const dir = atSort.dir === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    const va = value(a), vb = value(b);
    const c = typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb), rptLanguage());
    return c * dir || (b.id - a.id);
  });
}

// One Client Tasks row. Actions: mark done (with undo), edit, convert to
// internal, and delete for a task with no sessions (inline confirm + undo).
function buildAllTasksRow(t) {
  const tr = document.createElement('tr');
  tr.className = 'at-row';
  tr.addEventListener('click', (e) => {
    if (e.target.closest('button, a, .row-project-tag, .del-confirm')) return;
    openTaskDetail(t.id);
  });
  const td = (child, cls) => {
    const c = document.createElement('td');
    if (cls) c.className = cls;
    if (child instanceof Node) c.appendChild(child);
    else c.textContent = child ?? '';
    tr.appendChild(c);
    return c;
  };
  const name = pjMk('span', 'at-task-name', t.name || '(untitled task)');
  name.dataset.userContent = '';
  name.title = t.name || '';
  td(name, 'at-col-task');
  td(pjMk('span', 'status-badge ' + statusClass(t.status), lkLabel('ENTRY_STATUS', t.status) || '—'));
  const client = pjMk('span', 'at-muted', companyDisplayName(t.company) || '—');
  client.dataset.userContent = '';
  td(client, 'at-nowrap');
  td(projectRowTag(t.projectId) || pjMk('span', 'at-muted', '—'), 'at-col-project');
  td(String(t.logCount || 0), 'at-col-num');
  const mins = t.totalMinutes || 0;
  td(mins ? (mins / 60).toFixed(2) : '—', 'at-col-num');
  td(atLastDate(t) || '—', 'at-nowrap at-muted');

  const acts = pjMk('div', 'row-actions at-acts');
  const restoreActs = () => {
    acts.innerHTML = '';
    const btn = (icon, title, onClick, cls) => {
      const b = pjMk('button', 'row-btn' + (cls ? ' ' + cls : ''));
      b.type = 'button'; b.innerHTML = ic(icon); b.title = title;
      b.addEventListener('click', onClick);
      acts.appendChild(b);
    };
    if (t.status !== 'DONE') btn('check', 'Mark done', () => atMarkDone(t), 'done-btn');
    btn('pencil', 'Edit task', () => openAllTasksEditTask(t.id));
    btn('arrow-right', 'Convert to internal task', () => openConvertTaskModal(t, reloadAllTasksModule));
    if (!(t.logCount > 0)) {
      btn('trash-2', 'Delete task', () => showDeleteConfirm(acts, () => doDeleteAllTasksTask(t), restoreActs), 'del');
    }
  };
  restoreActs();
  td(acts, 'at-col-acts');
  return tr;
}

async function atMarkDone(t) {
  const prevStatus = t.status;
  try { await updateTaskInDomain(t, { status: 'DONE' }); }
  catch { toast('Could not mark task done'); return; }
  await reloadAllTasksModule();
  showGenericUndo('Marked done', async () => {
    try { await updateTaskInDomain(t, { status: prevStatus }); }
    catch { toast('Could not undo'); return; }
    await reloadAllTasksModule();
  });
}

function openAllTasksEditTask(taskId) {
  const task = allTasksList.find(t => t.id === taskId);
  if (!task) return;
  openBacklogModal(taskId, { task, onSaved: reloadAllTasksModule });
}

// Delete a zero-log task outright (see buildLinkedTaskCard for why: unlinking
// isn't offered here since this page isn't a container). Undo re-creates an
// equivalent client task, restoring its Project link if it had one. This page
// is client-only now (Client Tasks — see reloadAllTasksModule), but goes
// through createTaskInDomain anyway for defense in depth.
async function doDeleteAllTasksTask(task) {
  try { await window.api.deleteTask(task.id); }
  catch { toast('Could not delete task'); return; }
  await reloadAllTasksModule();
  showGenericUndo('Task deleted', async () => {
    try {
      await createTaskInDomain(task);
    } catch { toast('Could not restore task'); return; }
    await reloadAllTasksModule();
  });
}

async function reloadAllTasksModule() {
  try { allTasksList = await window.api.listTasks(); } catch { return; }
  if (!Array.isArray(allTasksList)) allTasksList = [];
  renderAllTasksCards();
}

// ══ INTERNAL TASKS — DEPARTMENT lookup dimension ════════════════════════════
// Department is a plain lookup category (like Company/System), not a table — no
// profile/edit modal here. This page lists every active department on the left
// and, per department, manages its linked tasks on the right, reusing the exact
// same Tasks-section markup/card (buildLinkedTaskCard) and task modal
// (openBacklogModal) Projects already uses.
let deptList = [];
let currentDept = null;   // full department ({id, code, label, tasks}) loaded in the right panel

async function initInternalTasksModule() {
  // Default to the By Department view on every entry; a click-through that
  // wants All Internal (openInternalWorkForDepartment) calls setInternalWorkView
  // right after switchModule and overrides this.
  setInternalWorkView('department');
  const orgSubtitle = document.getElementById('iw-org-subtitle');
  orgSubtitle.textContent = LK.orgName || '';
  orgSubtitle.hidden = !LK.orgName;
  try { deptList = await window.api.listDepartments(); }
  catch { toast('Could not load departments'); return; }
  if (!Array.isArray(deptList)) deptList = [];
  renderDeptList();
  // Open on a department rather than an empty "Select a department" panel:
  // the last one viewed, else the busiest, else the first.
  const startDept = currentDept
    || deptList.reduce((best, d) => (!best || (d.taskCount || 0) > (best.taskCount || 0) ? d : best), null);
  if (startDept) await selectDept(startDept.id);
  else renderDeptTasksPanel(null);
}

function renderDeptList() {
  const q = (document.getElementById('dept-search').value || '').trim().toLowerCase();
  const wrap = document.getElementById('dept-list');
  wrap.innerHTML = '';
  const items = q ? deptList.filter(d =>
    [d.label, lkLabelById('DEPARTMENT', d.id)].some(value => String(value || '').toLowerCase().includes(q))) : deptList;
  if (!items.length) {
    const empty = document.createElement('div'); empty.className = 'cp-list-empty';
    empty.textContent = deptList.length ? 'No matches' : 'No departments yet — add one from Settings';
    wrap.appendChild(empty);
    return;
  }
  items.forEach(d => {
    const btn = document.createElement('button');
    btn.className = 'cp-list-item' + (currentDept && currentDept.id === d.id ? ' active' : '');
    const nm = document.createElement('span'); nm.className = 'cp-list-name';
    const visible = lkLabelById('DEPARTMENT', d.id) || d.label;
    nm.dataset.userContent = ''; nm.textContent = visible; nm.title = visible;
    const ct = document.createElement('span'); ct.className = 'cp-list-count';
    ct.textContent = d.taskCount;
    btn.appendChild(nm); btn.appendChild(ct);
    btn.addEventListener('click', () => selectDept(d.id));
    wrap.appendChild(btn);
  });
}

async function selectDept(id) {
  let dept;
  try { dept = await window.api.getDepartment(id); }
  catch { toast('Could not load department'); return; }
  currentDept = dept;
  renderDeptList();
  renderDeptTasksPanel(dept);
  uiState.filters.internalTasks = { deptId: dept.id };
  saveUiStateDebounced();
}

async function reloadCurrentDept() {
  if (!currentDept) return;
  await selectDept(currentDept.id);
  // Task counts on the left list may have changed (new/deleted task).
  try { deptList = await window.api.listDepartments(); renderDeptList(); } catch {}
}

// (Re)build the right panel: a department placeholder, or its Tasks section.
// No "Link Task" here any more — a task cannot
// be cross-linked into a department from the client domain, only explicitly
// converted (the card's own Convert action); "New Task" creates one already
// classified internal and scoped to this department.
function renderDeptTasksPanel(dept) {
  const host = document.getElementById('dept-tasks-panel');
  host.innerHTML = '';
  if (!dept) {
    const ph = document.createElement('div'); ph.className = 'cp-placeholder';
    ph.innerHTML = '<div class="icon">' + ic('building') + '</div><p>Select a department to view its tasks</p>';
    host.appendChild(ph);
    return;
  }

  const head = document.createElement('div'); head.className = 'cp-records-head';
  const title = document.createElement('h2'); title.className = 'cp-records-title';
  title.dataset.userContent = ''; title.textContent = lkLabelById('DEPARTMENT', dept.id) || dept.label;
  head.appendChild(title);
  host.appendChild(head);

  const tasksSec = pjMk('div', 'pj-section');
  const tHead = pjMk('div', 'pj-section-head');
  const tTitle = pjMk('div', 'pj-section-title');
  tTitle.innerHTML = ic('list');
  const list = Array.isArray(dept.tasks) ? dept.tasks : [];
  tTitle.appendChild(document.createTextNode('Tasks (' + list.length + ')'));
  tHead.appendChild(tTitle);
  const tActions = pjMk('div', 'pj-section-actions');
  const foldBtn = buildCollapseAllBtn(list, () => renderDeptTasksPanel(dept));
  if (foldBtn) tActions.appendChild(foldBtn);
  const newBtn = pjMk('button', 'btn primary');
  newBtn.innerHTML = ic('plus') + ' New Task';
  newBtn.title = 'Create a new internal task already linked to this department';
  newBtn.addEventListener('click', openDeptNewTask);
  tActions.appendChild(newBtn);
  tHead.appendChild(tActions);
  tasksSec.appendChild(tHead);

  if (list.length === 0) {
    tasksSec.appendChild(pjMk('div', 'cp-records-empty', 'No internal tasks yet — use “New Task” to add one.'));
  } else {
    list.forEach(t => tasksSec.appendChild(buildLinkedTaskCard(t, {
      onEdit: () => openDeptEditTask(t.id),
      onDelete: () => doDeleteDeptTask(t),
      onSessionSaved: reloadCurrentDept,
      onConvert: () => openConvertTaskModal(t, reloadCurrentDept),
      convertTitle: 'Convert to client task',
    })));
  }
  host.appendChild(tasksSec);
}

// The page header's "New Task" — the same dialogs Ctrl+N opens, wired to
// refresh the list the user is looking at.
function openClientTaskFromHeader() { openBacklogModal(null, { onSaved: reloadAllTasksModule }); }
function openInternalTaskFromHeader() {
  if (internalWorkView === 'department' && currentDept) { openDeptNewTask(); return; }
  openInternalTaskModal(null, { onSaved: internalWorkView === 'all' ? reloadInternalWorkAll : reloadCurrentDept });
}

function openDeptNewTask() {
  if (!currentDept) return;
  openInternalTaskModal(null, { departmentId: currentDept.id, onSaved: reloadCurrentDept });
}
function openDeptEditTask(taskId) {
  if (!currentDept) return;
  const task = (currentDept.tasks || []).find(t => t.id === taskId);
  if (!task) return;
  openInternalTaskModal(taskId, { task, departmentId: task.departmentId ?? currentDept.id, onSaved: reloadCurrentDept });
}
// Delete a zero-log internal task outright (see buildLinkedTaskCard for why:
// it has no other identity once it loses its department). Undo re-creates it.
async function doDeleteDeptTask(task) {
  try { await window.api.deleteTask(task.id); }
  catch { toast('Could not delete task'); return; }
  await reloadCurrentDept();
  showGenericUndo('Task deleted', async () => {
    try { await createTaskInDomain(task); }
    catch { toast('Could not restore task'); return; }
    await reloadCurrentDept();
    if (internalWorkView === 'all') await reloadInternalWorkAll();
  });
}

// ══ INTERNAL WORK — All Internal (flat, filterable) view ═══════════════════
// The internal-domain counterpart of Client Tasks — every internal task
// across every department on one filterable list, day-agnostic, whether or
// not it has any sessions. Mirrors renderAllTasksPanel/renderAllTasksCards'
// shape (search + status chips + a Department select), minus the Company/
// System/Project fields, which never apply to internal work.
let internalWorkView = 'department';   // 'department' | 'all'
let iwAllList = [];
let iwStatuses = new Set();
let iwPresetFilter = null;   // one-shot {departmentId}, from Analytics' chart click-through

function setInternalWorkView(view) {
  internalWorkView = view;
  document.querySelectorAll('#iw-view-ctl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('iw-view-department').style.display = view === 'department' ? '' : 'none';
  document.getElementById('iw-all-panel').style.display = view === 'all' ? '' : 'none';
  if (view === 'all') reloadInternalWorkAll();
}

async function reloadInternalWorkAll() {
  try { iwAllList = await window.api.listInternalTasks(); } catch { iwAllList = []; }
  if (!Array.isArray(iwAllList)) iwAllList = [];
  renderInternalWorkAllPanel();
}

function renderInternalWorkAllPanel() {
  const host = document.getElementById('iw-all-panel');
  host.innerHTML = '';

  const bar = document.createElement('div'); bar.className = 'cp-filter-bar';
  const mkField = (labelText, el) => {
    const f = document.createElement('div'); f.className = 'cp-filter-field';
    const l = document.createElement('label'); l.textContent = labelText;
    f.appendChild(l); f.appendChild(el); return f;
  };
  const searchInp = document.createElement('input');
  searchInp.type = 'text'; searchInp.id = 'iw-search'; searchInp.placeholder = 'Search internal tasks…';
  searchInp.addEventListener('input', renderInternalWorkAllCards);
  bar.appendChild(mkField('Search', searchInp));

  const deptSel = document.createElement('select'); deptSel.id = 'iw-department';
  const allOpt = document.createElement('option'); allOpt.value = ''; allOpt.textContent = 'All departments';
  deptSel.appendChild(allOpt);
  deptList.forEach(d => {
    const opt = document.createElement('option'); opt.dataset.userContent = '';
    opt.value = String(d.id); opt.textContent = lkLabelById('DEPARTMENT', d.id) || d.label;
    deptSel.appendChild(opt);
  });
  deptSel.addEventListener('change', renderInternalWorkAllCards);
  bar.appendChild(mkField('Department', deptSel));
  host.appendChild(bar);

  if (iwPresetFilter) {
    const preset = iwPresetFilter; iwPresetFilter = null;
    if (preset.departmentId != null) deptSel.value = String(preset.departmentId);
  }

  const chipsField = document.createElement('div'); chipsField.className = 'cp-filter-field';
  const chipsLabel = document.createElement('label'); chipsLabel.textContent = 'Status';
  const chipsWrap = document.createElement('div'); chipsWrap.className = 'filter-chips'; chipsWrap.id = 'iw-status-chips';
  chipsField.appendChild(chipsLabel); chipsField.appendChild(chipsWrap);
  host.appendChild(chipsField);
  renderInternalWorkStatusChips();

  const cardsHost = document.createElement('div'); cardsHost.id = 'iw-cards';
  cardsHost.style.marginTop = 'var(--space-5)';
  host.appendChild(cardsHost);
  renderInternalWorkAllCards();
}

function renderInternalWorkStatusChips() {
  const wrap = document.getElementById('iw-status-chips');
  wrap.innerHTML = '';
  lkOptions('ENTRY_STATUS').forEach(o => {
    const btn = document.createElement('button');
    btn.className = 'filter-chip' + (iwStatuses.has(o.code) ? ' active' : '');
    btn.dataset.userContent = ''; btn.textContent = lookupDisplayName(o);
    btn.addEventListener('click', () => {
      if (iwStatuses.has(o.code)) iwStatuses.delete(o.code); else iwStatuses.add(o.code);
      btn.classList.toggle('active');
      renderInternalWorkAllCards();
    });
    wrap.appendChild(btn);
  });
}

function renderInternalWorkAllCards() {
  const host = document.getElementById('iw-cards');
  if (!host) return;
  host.innerHTML = '';
  const q = (document.getElementById('iw-search').value || '').trim().toLowerCase();
  const deptSel = document.getElementById('iw-department').value;
  const filtered = iwAllList.filter(t => {
    if (iwStatuses.size && !iwStatuses.has(t.status)) return false;
    if (deptSel && String(t.departmentId) !== deptSel) return false;
    if (q) {
      const hay = [t.name, t.department, t.source, t.allSourceText].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const head = document.createElement('div'); head.className = 'cp-records-head';
  const title = document.createElement('h2'); title.className = 'cp-records-title';
  title.textContent = 'Internal Tasks (' + filtered.length +
    (filtered.length !== iwAllList.length ? ' of ' + iwAllList.length : '') + ')';
  head.appendChild(title);
  const foldBtn = buildCollapseAllBtn(filtered, renderInternalWorkAllCards);
  if (foldBtn) { foldBtn.style.marginInlineStart = 'auto'; head.appendChild(foldBtn); }
  host.appendChild(head);

  if (!filtered.length) {
    host.appendChild(pjMk('div', 'cp-records-empty',
      iwAllList.length ? 'No internal tasks match these filters.' : 'No internal tasks yet.'));
    return;
  }

  filtered.forEach(t => host.appendChild(buildLinkedTaskCard(t, {
    onEdit: () => openInternalWorkAllEditTask(t.id),
    onDelete: () => doDeleteInternalWorkAllTask(t),
    onSessionSaved: reloadInternalWorkAll,
    onConvert: () => openConvertTaskModal(t, reloadInternalWorkAll),
    convertTitle: 'Convert to client task',
    showContainerTag: true,
  })));
}

function openInternalWorkAllEditTask(taskId) {
  const task = iwAllList.find(t => t.id === taskId);
  if (!task) return;
  openInternalTaskModal(taskId, { task, onSaved: reloadInternalWorkAll });
}

async function doDeleteInternalWorkAllTask(task) {
  try { await window.api.deleteTask(task.id); }
  catch { toast('Could not delete task'); return; }
  await reloadInternalWorkAll();
  showGenericUndo('Task deleted', async () => {
    try { await createTaskInDomain(task); }
    catch { toast('Could not restore task'); return; }
    await reloadInternalWorkAll();
  });
}

// Analytics' "Hours by Department" bar click-through (renderAnBars/anBarRow in
// workspace.js) — routes into the All Internal view rather than Client Tasks,
// since internal work is a separate page now.
function openInternalWorkForDepartment(deptId) {
  iwPresetFilter = { departmentId: deptId };
  switchModule('internal-tasks');
  setInternalWorkView('all');
}
