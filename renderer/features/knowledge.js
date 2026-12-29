// ══ KNOWLEDGE HUB ══════════════════════════════════════════════════════════
let knowledgeItems = [], knowledgeLoaded = false;
let knowledgeFilters = new Set(), knowledgeFilterSections = {}, knowledgeFilterShowAll = {};
let knowledgeCurrentId = null, knowledgeCurrentItem = null, knowledgeEditId = null;
let knowledgeUndo = null, knowledgeUndoTimer = null, knowledgeEditorDirty = false;
let knowledgeDocumentItemId = null, knowledgeEditorFile = null, knowledgeDocumentFile = null, knowledgeFileTarget = 'editor';
let knowledgeEditorTags = [], knowledgePendingDraft = null, knowledgeEditorStatus = 'PUBLISHED';
let khCompaniesPicker = null, khSystemsPicker = null;
let knowledgeUiRestored = false, knowledgeListFocus = null, knowledgeDropReady = false, knowledgeDragDepth = 0;
let knowledgeView = 'list';   // list | wheel (knowledge-wheel.js) | map (knowledge-map.js)
let knowledgePanelWide = false;   // focus mode: the open item takes the whole page
let knowledgeMoreFilters = false;   // Projects, tags, kinds and Archived sit behind "More filters"

function knowledgeDocumentCount(item) { return Number(item.documentCount ?? item.documents?.length ?? 0); }
// Status rules — renderer/workflows.js. Archived items stay out of lists,
// counts and maps unless the Archived filter asks for them.
const KH_FLOW = WORKFLOWS.KNOWLEDGE_ITEM;
const knowledgeHidden = item => WORKFLOWS.can(KH_FLOW, item.status, 'hidden');
function knowledgeStatusLabel(status) { return status === 'PUBLISHED' ? 'Ready' : status === 'ARCHIVED' ? 'Archived' : 'Draft'; }
// Items link to clients (the COMPANY lookup) and systems (SYSTEM) — how documents are looked up.
function knowledgeLinkName(kind, link) { return kind === 'companies' ? companyDisplayName(link) : lookupDisplayName(link); }
function knowledgeLinkPill(kind, link, tag = 'span') {
  const pill = pjMk(tag, 'kh-pill kh-pill-' + (kind === 'companies' ? 'client' : 'system'), knowledgeLinkName(kind, link));
  pill.dataset.userContent = ''; return pill;
}
// The item's one project (migration 081). In the detail panel it opens the project.
function knowledgeProjectPill(item, el = 'span') {
  const pill = pjMk(el, 'kh-pill kh-pill-project'); pill.innerHTML = ic('briefcase');
  const name = pjMk('span', '', item.projectName); name.dataset.userContent = ''; pill.appendChild(name);
  return pill;
}
function knowledgeTagPill(tag, el = 'span') { const pill = pjMk(el, 'kh-pill kh-pill-tag', '#' + tag); pill.dataset.userContent = ''; return pill; }
function initKnowledgeModule() {
  if (!knowledgeUiRestored) {
    const saved = uiState.filters?.knowledge || {};
    // Groups and the Draft/Ready facets are retired; only Archived survives as a status filter.
    const restored = (Array.isArray(saved.filters) ? saved.filters : [])
      .filter(key => /^(TYPE|CLIENT|PROJECT|SYSTEM|TAG):/.test(key) || key === 'STATUS:ARCHIVED');
    knowledgeFilters = new Set(restored);
    knowledgeFilterSections = Object.assign({}, saved.sections || {});
    document.getElementById('kh-search').value = saved.query || '';
    document.getElementById('kh-sort').value = ['updated', 'title', 'documents', 'created'].includes(saved.sort) ? saved.sort : 'updated';
    knowledgeView = saved.view === 'wheel' || saved.view === 'map' ? saved.view : 'list';
    knowledgeMoreFilters = !!saved.moreFilters;
    knowledgeMapRestoreSettings(saved.map);
    knowledgeWheelRestoreSettings(saved.wheel);
    knowledgeUiRestored = true;
  }
  setupKnowledgeFileDrop();
  showKnowledgeListView();
  knowledgeCurrentId = null;
  knowledgeCurrentItem = null;
  if (!knowledgeLoaded) loadKnowledgeItems(); else renderKnowledgeList();
}
// The item opens in a side panel next to the list, so the list stays in view.
function showKnowledgeListView() {
  const panel = document.getElementById('kh-detail-view');
  panel.hidden = true; panel.innerHTML = '';
  document.getElementById('kh-list-view').classList.remove('has-panel', 'kh-panel-wide');
  document.querySelectorAll('#kh-list .kh-row.active').forEach(row => row.classList.remove('active'));
}
function showKnowledgeDetailView() {
  document.getElementById('kh-detail-view').hidden = false;
  document.getElementById('kh-list-view').classList.add('has-panel');
  document.getElementById('kh-list-view').classList.toggle('kh-panel-wide', knowledgePanelWide);
}
function toggleKnowledgePanelWide(button) {
  knowledgePanelWide = !knowledgePanelWide;
  document.getElementById('kh-list-view').classList.toggle('kh-panel-wide', knowledgePanelWide);
  setKnowledgeWideButton(button);
}
function setKnowledgeWideButton(button) {
  const label = knowledgePanelWide ? 'Back to split view' : 'Focus on this item';
  button.title = window.ctI18n ? window.ctI18n.t(label) : label; button.setAttribute('aria-pressed', String(knowledgePanelWide));
  button.innerHTML = ic(knowledgePanelWide ? 'minimize-2' : 'maximize-2');
}
async function loadKnowledgeItems(openId) {
  try { knowledgeItems = (await window.api.listKnowledgeItems()) || []; knowledgeLoaded = true; }
  catch { toast('Could not load Knowledge Hub'); return; }
  const targetId = openId != null ? openId : knowledgeCurrentId;
  renderKnowledgeList();
  if (targetId != null && knowledgeItems.some(item => item.id === Number(targetId))) await openKnowledgeDetail(targetId);
  else { showKnowledgeListView(); knowledgeCurrentId = null; knowledgeCurrentItem = null; }
  refreshKnowledgeLinkedSections();
}
// ── Knowledge Hub on a client page ──
// The Hub index is loaded quietly the first time a page needs it; opening the
// Hub later reuses it.
let knowledgeIndexLoading = null;
function ensureKnowledgeIndex() {
  if (knowledgeLoaded) return Promise.resolve();
  knowledgeIndexLoading ||= window.api.listKnowledgeItems()
    .then(items => { if (!knowledgeLoaded) { knowledgeItems = items || []; knowledgeLoaded = true; } })
    .catch(() => {})
    .finally(() => { knowledgeIndexLoading = null; refreshKnowledgeLinkedSections(); });
  return knowledgeIndexLoading;
}
// Items linked to any of these clients or systems, not archived. An item tagged
// with a client never shows for another client: a shared system alone is not
// enough, one of its clients must be here too. Items that match both a client
// and a system come first, then the most recently updated.
function knowledgeItemsLinkedTo(companyIds = [], systemIds = []) {
  const clients = new Set(companyIds.map(Number)), systems = new Set(systemIds.map(Number));
  return knowledgeItems.filter(item => !knowledgeHidden(item))
    .filter(item => !(item.companies || []).length || item.companies.some(x => clients.has(x.id)))
    .map(item => ({ item, rank: ((item.companies || []).some(x => clients.has(x.id)) ? 1 : 0) + ((item.systems || []).some(x => systems.has(x.id)) ? 1 : 0) }))
    .filter(entry => entry.rank)
    .sort((a, b) => b.rank - a.rank || String(b.item.updatedAt).localeCompare(String(a.item.updatedAt)))
    .map(entry => entry.item);
}
// Items linked to one project, not archived, most recently updated first.
function knowledgeItemsForProject(projectId) {
  const id = Number(projectId);
  return knowledgeItems.filter(item => !knowledgeHidden(item) && Number(item.projectId) === id)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
// opts: { companyIds, systemIds, projectId, q, emptyText }. With a projectId
// the section lists only that project's items, and new items are linked to it.
// The section fills itself in and is rebuilt in place whenever the Hub reloads.
function buildKnowledgeLinkedSection(opts) {
  setupKnowledgeFileDrop();
  const section = pjMk('div', 'pj-section kh-linked');
  section.dataset.pageFeature = 'knowledge';   // hidden with the Knowledge Hub page
  section.khLinked = { companyIds: [], systemIds: [], projectId: null, q: '', ...opts };
  section.addEventListener('dragover', event => {
    if (!knowledgeDragHasFiles(event)) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; section.classList.add('kh-drop-over');
  });
  section.addEventListener('dragleave', event => { if (!section.contains(event.relatedTarget)) section.classList.remove('kh-drop-over'); });
  section.addEventListener('drop', event => {
    if (!knowledgeDragHasFiles(event)) return;
    event.preventDefault(); section.classList.remove('kh-drop-over');
    const file = knowledgeDroppedFile(event); if (file) handleKnowledgeLinkedDrop(file, section.khLinked);
  });
  fillKnowledgeLinkedSection(section);
  if (!knowledgeLoaded) ensureKnowledgeIndex();
  return section;
}
function fillKnowledgeLinkedSection(section) {
  const { companyIds, systemIds, projectId, q, emptyText } = section.khLinked;
  const linkable = projectId != null || companyIds.length + systemIds.length > 0;
  const items = !knowledgeLoaded ? []
    : projectId != null ? knowledgeItemsForProject(projectId) : knowledgeItemsLinkedTo(companyIds, systemIds);
  const shown = q ? items.filter(item => knowledgeMatches(item, q)) : items;
  section.innerHTML = '';
  const head = pjMk('div', 'pj-section-head'), title = pjMk('div', 'pj-section-title');
  title.innerHTML = ic('book-open'); title.appendChild(document.createTextNode('Knowledge Hub (' + items.length + ')'));
  const actions = pjMk('div', 'pj-section-actions');
  if (items.length) {
    const all = pjMk('button', 'btn'); all.type = 'button'; all.innerHTML = ic('arrow-right', 'lic-arrow-right') + 'Show in Knowledge Hub';
    all.onclick = () => (projectId != null ? openKnowledgeHubForProject(projectId) : openKnowledgeHubFor(companyIds, systemIds));
    actions.appendChild(all);
  }
  const add = pjMk('button', 'btn primary'); add.type = 'button'; add.innerHTML = ic('plus') + ' New item';
  add.onclick = () => openKnowledgeEditor(null, null, { companyIds, systemIds, projectId }); actions.appendChild(add);
  head.append(title, actions); section.appendChild(head);
  if (!knowledgeLoaded) { section.appendChild(pjMk('div', 'cp-records-empty', 'Loading…')); return; }
  if (!items.length) {
    // Nothing yet: one short line instead of a padded empty state plus the drop tip.
    const empty = pjMk('div', 'kh-linked-empty');
    if (linkable) empty.append(pjMk('span', null, emptyText), pjMk('span', null, 'Drop a file here, or click New item.'));
    else empty.appendChild(pjMk('span', null, 'Link a client or system to see its Knowledge Hub items here.'));
    section.appendChild(empty);
    return;
  } else if (!shown.length) section.appendChild(pjMk('div', 'cp-records-empty', 'No Knowledge Hub items match your search.'));
  else {
    const list = pjMk('div', 'kh-linked-list');
    shown.forEach(item => list.appendChild(buildKnowledgeRow(item, q, () => openKnowledgeInHub(item.id))));
    section.appendChild(list);
  }
  section.appendChild(pjMk('div', 'kh-linked-tip', 'Drop a file here: a matching name becomes its next version, anything else starts a new item linked here.'));
}
function refreshKnowledgeLinkedSections() {
  document.querySelectorAll('.kh-linked').forEach(section => { if (section.khLinked) fillKnowledgeLinkedSection(section); });
  if (typeof refreshClientKnowledgeCount === 'function') refreshClientKnowledgeCount();
}
// A file dropped on a client page: a matching document anywhere in
// the Hub gets it as its next version; otherwise a new item, linked here.
function handleKnowledgeLinkedDrop(file, opts) {
  const match = knowledgeFindItemForFile(file.name);
  if (match) { openKnowledgeDocumentModal(match.item.id, knowledgeFamilyName(match.family), file); return; }
  openKnowledgeEditor(null, file, { companyIds: opts.companyIds, systemIds: opts.systemIds, projectId: opts.projectId });
}
// ── Back to where the Hub was opened from ──
// A jump from a project or client page remembers that page, and the Hub header
// shows a Back button to return to it. Opening the Hub any other way (sidebar,
// palette) clears it; see switchModule.
let knowledgeReturnTo = null;   // { label, go } or null
function captureKnowledgeReturn() {
  if (activeModule === 'projects' && currentProject) {
    const id = currentProject.id;
    return { label: currentProject.name || '', go: () => openProjectById(id) };
  }
  if (activeModule === 'clients' && currentClient
      && document.getElementById('clients-detail-view')?.style.display !== 'none') {
    const id = currentClient.id, tab = clientDetailTab;
    return { label: companyDisplayName(currentClient) || '', go: () => { switchModule('clients'); openClientDetail(id, '', tab); } };
  }
  return null;
}
function renderKnowledgeBack() {
  const btn = document.getElementById('kh-back-btn'); if (!btn) return;
  btn.hidden = !knowledgeReturnTo;
  const name = document.getElementById('kh-back-name');
  name.textContent = knowledgeReturnTo?.label ? '· ' + knowledgeReturnTo.label : '';
  btn.title = knowledgeReturnTo?.label || '';
}
function clearKnowledgeReturn() { knowledgeReturnTo = null; renderKnowledgeBack(); }
function goBackFromKnowledge() {
  const back = knowledgeReturnTo; clearKnowledgeReturn();
  if (back) back.go();
}
// Switches to the Hub, keeping a Back target when coming from a project/client.
function enterKnowledgeHub() {
  const back = captureKnowledgeReturn();
  switchModule('knowledge');
  if (back) { knowledgeReturnTo = back; renderKnowledgeBack(); }
}
function openKnowledgeInHub(id) { enterKnowledgeHub(); openKnowledgeDetail(id); }
// Opens the Hub filtered to these clients and systems, with no search text.
function openKnowledgeHubFor(companyIds = [], systemIds = []) {
  enterKnowledgeHub();
  knowledgeFilters = new Set([...companyIds.map(id => 'CLIENT:' + id), ...systemIds.map(id => 'SYSTEM:' + id)]);
  document.getElementById('kh-search').value = '';
  renderKnowledgeList();
}
// Opens the Hub filtered to one project.
function openKnowledgeHubForProject(projectId) {
  enterKnowledgeHub();
  knowledgeFilters = new Set(['PROJECT:' + Number(projectId)]);
  document.getElementById('kh-search').value = '';
  renderKnowledgeList();
}
// ── Files: names, families, versions ──
// "ACME_Mapping_v2.3.xlsx" → { base: 'ACME_Mapping', version: '2.3' }. A
// Windows copy marker like " (2)" is dropped and never read as a version.
function knowledgeParseFileName(fileName, hasExtension = true) {
  let stem = String(fileName || '').trim();
  if (hasExtension) stem = stem.replace(/\.[a-z0-9]{1,8}$/i, '');
  stem = stem.replace(/\s*\(\d+\)$/, '').trim();
  const numeric = stem.match(/[\s_.-]+(?:v|ver|version|rev)[\s_.-]*(\d+(?:[._]\d+)*)$/i);
  const letter = !numeric && stem.match(/[\s_.-]+rev[\s_.-]*([a-z])$/i);
  const match = numeric || letter;
  const base = (match ? stem.slice(0, match.index) : stem).trim() || stem;
  return { base, version: numeric ? numeric[1].replace(/_/g, '.') : letter ? 'Rev ' + letter[1].toUpperCase() : '' };
}
function knowledgeTitleFromFile(fileName) { return knowledgeParseFileName(fileName).base.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim(); }
// Match key: case, separators and a version suffix don't matter.
function knowledgeDocKey(value, hasExtension = false) {
  return knowledgeParseFileName(value, hasExtension).base.toLowerCase().replace(/[\s_.-]+/g, ' ').trim();
}
// Versions of one document share a name; each family is sorted newest first.
// "Guide v1.0" and "Guide v1.4" are one document: the key sets aside case,
// separators and a trailing version, like a dropped file's name.
function knowledgeDocumentFamilies(documents) {
  const families = new Map();
  (documents || []).forEach(file => {
    const key = knowledgeDocKey(file.name || file.originalName || 'Document') || String(file.name || '').trim().toLowerCase();
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(file);
  });
  return [...families.values()].map(family => family.sort(knowledgeVersionCompare))
    .sort((a, b) => knowledgeFamilyName(a).localeCompare(knowledgeFamilyName(b)));
}
// A document's name without the version it was uploaded under.
function knowledgeFamilyName(family) {
  const name = family[0]?.name || family[0]?.originalName || '';
  return knowledgeParseFileName(name, false).base || name;
}
function knowledgeFindFamily(documents, fileName, hasExtension = true) {
  const key = knowledgeDocKey(fileName, hasExtension); if (!key) return null;
  return knowledgeDocumentFamilies(documents).find(family => family.some(file =>
    knowledgeDocKey(file.name) === key || knowledgeDocKey(file.originalName, true) === key)) || null;
}
// The next free version after `latest`: 1.0 → 1.1, 2 → 3, 2026.07 → 2026.08, Rev B → Rev C.
function knowledgeNextVersion(latest, used = []) {
  const taken = new Set(used.map(value => String(value).trim().toLowerCase()));
  const bump = value => {
    const numeric = value.match(/^(.*?)(\d+)(\D*)$/);
    if (numeric) return numeric[1] + String(Number(numeric[2]) + 1).padStart(numeric[2].length, '0') + numeric[3];
    const letter = value.match(/^(.*?)([A-Ya-y])$/);
    return letter ? letter[1] + String.fromCharCode(letter[2].charCodeAt(0) + 1) : '';
  };
  let current = String(latest || '').trim();
  for (let i = 0; i < 100; i++) {
    current = bump(current);
    if (!current || !taken.has(current.toLowerCase())) return current;
  }
  return '';
}
function knowledgeSuggestVersion(family, fileName) {
  if (!family) return knowledgeParseFileName(fileName).version || '1.0';
  const used = family.map(file => file.version), fromName = knowledgeParseFileName(fileName).version;
  if (fromName && !used.some(value => String(value).toLowerCase() === fromName.toLowerCase())) return fromName;
  return knowledgeNextVersion(family[0].version, used);
}
// A dropped file whose name matches a document already on the shelf becomes
// that document's next version; the most recently updated item wins a tie.
function knowledgeFindItemForFile(fileName) {
  for (const item of knowledgeItems.filter(entry => !knowledgeHidden(entry))) {
    const family = knowledgeFindFamily(item.documents, fileName);
    if (family) return { item, family };
  }
  return null;
}
// ── Drag and drop ──
function knowledgeDragHasFiles(event) { return [...(event.dataTransfer?.types || [])].includes('Files'); }
function knowledgeDroppedFile(event) {
  const files = event.dataTransfer?.files || [];
  if (files.length > 1) toast('Added the first file. Drop the others one at a time.');
  return files[0] || null;
}
function setupKnowledgeFileDrop() {
  if (knowledgeDropReady) return;
  knowledgeDropReady = true;
  const input = document.getElementById('kh-file-input');
  input.onchange = () => {
    const file = input.files?.[0]; if (!file) return;
    if (knowledgeFileTarget === 'document') applyKnowledgeDocumentFile(file); else setKnowledgeEditorFile(file);
  };
  [['kh-editor-drop', file => setKnowledgeEditorFile(file)], ['kh-document-drop', file => applyKnowledgeDocumentFile(file)]].forEach(([id, apply]) => {
    const zone = document.getElementById(id);
    zone.addEventListener('dragover', event => { if (!knowledgeDragHasFiles(event)) return; event.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', event => {
      event.preventDefault(); zone.classList.remove('over');
      const file = knowledgeDroppedFile(event); if (file) apply(file);
    });
  });
  // Dropping anywhere on the shelf: onto the open panel adds to that item;
  // elsewhere it finds the matching document, or starts a new item.
  const shell = document.getElementById('kh-list-view'), hint = document.getElementById('kh-drop-hint'), panel = document.getElementById('kh-detail-view');
  const onPanel = target => !!(knowledgeCurrentItem && target?.closest?.('#kh-detail-view'));
  const setHint = target => {
    panel.classList.toggle('kh-drop-over', onPanel(target));
    document.getElementById('kh-drop-hint-text').textContent = onPanel(target) ? 'Drop to add this file to the open item' : 'Drop to add this file';
  };
  const clear = () => { knowledgeDragDepth = 0; hint.hidden = true; shell.classList.remove('kh-dragging'); panel.classList.remove('kh-drop-over'); };
  shell.addEventListener('dragenter', event => {
    if (!knowledgeDragHasFiles(event)) return;
    knowledgeDragDepth++; hint.hidden = false; shell.classList.add('kh-dragging'); setHint(event.target);
  });
  shell.addEventListener('dragover', event => {
    if (!knowledgeDragHasFiles(event)) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setHint(event.target);
  });
  shell.addEventListener('dragleave', event => { if (knowledgeDragHasFiles(event) && --knowledgeDragDepth <= 0) clear(); });
  shell.addEventListener('drop', event => {
    if (!knowledgeDragHasFiles(event)) return;
    event.preventDefault();
    const toPanel = onPanel(event.target); clear();
    // .md files (with any files they embed) go to Import .md, however many.
    const dropped = [...(event.dataTransfer?.files || [])];
    if (dropped.some(isCodeNoteMarkdownFile)) { openCodeNoteImport(dropped); return; }
    const file = knowledgeDroppedFile(event); if (file) handleKnowledgeDrop(file, toPanel);
  });
}
async function handleKnowledgeDrop(file, toPanel) {
  if (toPanel && knowledgeCurrentItem) { openKnowledgeDocumentModal(knowledgeCurrentItem.id, '', file); return; }
  const match = knowledgeFindItemForFile(file.name);
  if (match) {
    await openKnowledgeDetail(match.item.id);
    openKnowledgeDocumentModal(match.item.id, knowledgeFamilyName(match.family), file);
    return;
  }
  openKnowledgeEditor(null, file);
}
function chooseKnowledgeFile(target) {
  knowledgeFileTarget = target === 'document' ? 'document' : 'editor';
  const input = document.getElementById('kh-file-input'); input.value = ''; input.click();
}
function setKnowledgeFileLabel(id, file) {
  const label = document.getElementById(id);
  if (file) { label.textContent = file.name + ' · ' + fmtFileSize(file.size); label.dataset.userContent = ''; }
  else { delete label.dataset.userContent; label.textContent = 'Drop a file here, or'; }
  label.closest('.kh-dropzone').classList.toggle('has-file', !!file);
}
function knowledgeFilterDimension(key) {
  return key.startsWith('TYPE:') ? 'TYPE' : key.startsWith('STATUS:') ? 'STATUS'
    : key.startsWith('CLIENT:') ? 'CLIENT' : key.startsWith('PROJECT:') ? 'PROJECT'
    : key.startsWith('SYSTEM:') ? 'SYSTEM' : 'TAG';
}
function toggleKnowledgeFilter(key) {
  const dimension = knowledgeFilterDimension(key);
  if (knowledgeFilters.has(key)) knowledgeFilters.delete(key);
  else {
    // Tags narrow together (Gizmos + Gadgets); every other facet picks one value.
    if (dimension !== 'TAG') [...knowledgeFilters].forEach(current => {
      if (knowledgeFilterDimension(current) === dimension) knowledgeFilters.delete(current);
    });
    knowledgeFilters.add(key);
  }
  renderKnowledgeList();
}
function appendKnowledgeFilterSection(host, id, title, entries, limit = 8) {
  if (!entries.length) return;
  const section = pjMk('div', 'kh-filter-section' + (knowledgeFilterSections[id] ? ' collapsed' : ''));
  section.dataset.filterId = id;
  // The whole header row toggles the section. When it is collapsed, the value
  // picked inside it still shows under the title, so a hidden filter is never a surprise.
  const collapsed = !!knowledgeFilterSections[id];
  const picked = entries.filter(entry => knowledgeFilters.has(entry.key));
  const heading = pjMk('button', 'kh-filter-title kh-filter-head' + (picked.length ? ' has-active' : ''));
  heading.type = 'button';
  heading.title = (collapsed ? 'Expand ' : 'Collapse ') + title;
  heading.setAttribute('aria-expanded', String(!collapsed));
  heading.onclick = () => { knowledgeFilterSections[id] = !collapsed; renderKnowledgeList(); };
  const chevron = pjMk('span', 'kh-filter-chevron'); chevron.setAttribute('aria-hidden', 'true');
  const label = pjMk('span', 'kh-filter-head-label', title);
  heading.append(chevron, label, pjMk('span', 'kh-filter-head-count', String(entries.length)));
  section.appendChild(heading);
  if (collapsed && picked.length) {
    const current = pjMk('button', 'kh-filter-picked');
    current.type = 'button';
    picked.forEach(entry => {
      const name = pjMk('span', 'kh-filter-name', entry.label); name.dir = 'auto';
      if (entry.userContent) name.dataset.userContent = '';
      current.appendChild(name);
    });
    current.title = heading.title;
    current.onclick = () => { knowledgeFilterSections[id] = false; renderKnowledgeList(); };
    section.appendChild(current);
  }
  const items = pjMk('div', 'kh-filter-items');
  entries.forEach((entry, index) => {
    const active = knowledgeFilters.has(entry.key);
    const b = pjMk('button', 'kh-filter-btn' + (active ? ' active' : ''));
    b.setAttribute('aria-pressed', String(active));
    b.dataset.filterLabel = entry.label.toLowerCase();
    if (entry.userContent) b.dataset.userContent = '';
    b.dataset.overflow = String(index >= limit);
    b.hidden = index >= limit && !knowledgeFilterShowAll[id];
    // dir=auto: an Arabic name reads and wraps right-to-left even in the English UI.
    const name = pjMk('span', 'kh-filter-name', entry.label); name.dir = 'auto';
    b.append(name, pjMk('span', '', String(entry.count)));
    b.onclick = () => toggleKnowledgeFilter(entry.key);
    items.appendChild(b);
  });
  if (entries.length > limit) {
    const moreLabel = knowledgeFilterShowAll[id]
      ? (window.ctI18n?.t?.('Show fewer') || 'Show fewer')
      : (window.ctI18n?.t?.('Show all {n}', { n: entries.length }) || `Show all ${entries.length}`);
    const more = pjMk('button', 'kh-filter-more', moreLabel);
    more.onclick = () => { knowledgeFilterShowAll[id] = !knowledgeFilterShowAll[id]; renderKnowledgeList(); };
    items.appendChild(more);
  }
  section.appendChild(items); host.appendChild(section);
}
// One facet entry per client / system linked to a non-archived item, A→Z.
function knowledgeLinkFacet(kind, prefix) {
  const counts = new Map();
  knowledgeItems.filter(x => !knowledgeHidden(x)).forEach(item => (item[kind] || []).forEach(link => {
    const current = counts.get(link.id);
    counts.set(link.id, { label: current?.label || knowledgeLinkName(kind, link), count: (current?.count || 0) + 1 });
  }));
  return [...counts.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label))
    .map(([id, entry]) => ({ key: prefix + id, label: entry.label, count: entry.count }));
}
// One facet entry per project linked to a non-archived item, A→Z.
function knowledgeProjectFacet() {
  const counts = new Map();
  knowledgeItems.filter(x => !knowledgeHidden(x) && x.projectId).forEach(item => {
    const current = counts.get(item.projectId);
    counts.set(item.projectId, { label: current?.label || item.projectName || 'Project', count: (current?.count || 0) + 1 });
  });
  return [...counts.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label))
    .map(([id, entry]) => ({ key: 'PROJECT:' + id, label: entry.label, count: entry.count, userContent: true }));
}
// One facet entry per tag on a non-archived item, most used first. Keys are lower case.
function knowledgeTagFacet() {
  const counts = new Map();
  knowledgeItems.filter(x => !knowledgeHidden(x)).forEach(item => (item.tags || []).forEach(tag => {
    const key = tag.toLowerCase(), current = counts.get(key);
    counts.set(key, { label: current?.label || tag, count: (current?.count || 0) + 1 });
  }));
  return [...counts.entries()].sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
    .map(([key, tag]) => ({ key: 'TAG:' + key, label: '#' + tag.label, count: tag.count, userContent: true }));
}
// Client and System are the two ways in. Everything else (projects, tags,
// document kinds, Archived) waits behind "More filters", which opens by itself
// while one of those filters is on, so a filter is never hidden.
function renderKnowledgeFilters() {
  const host = document.getElementById('kh-filters'); host.innerHTML = '';
  const browse = pjMk('div', 'kh-filter-section');
  const all = pjMk('button', 'kh-filter-btn kh-filter-all' + (!knowledgeFilters.size ? ' active' : ''));
  all.setAttribute('aria-pressed', String(!knowledgeFilters.size));
  all.append(document.createTextNode('All knowledge'), pjMk('span', '', String(knowledgeItems.filter(x => !knowledgeHidden(x)).length)));
  all.onclick = () => { knowledgeFilters.clear(); renderKnowledgeList(); };
  browse.appendChild(all); host.appendChild(browse);
  appendKnowledgeFilterSection(host, 'clients', 'Clients', knowledgeLinkFacet('companies', 'CLIENT:'), 10);
  appendKnowledgeFilterSection(host, 'systems', 'Systems', knowledgeLinkFacet('systems', 'SYSTEM:'), 10);
  const moreActive = [...knowledgeFilters].some(key => !/^(CLIENT|SYSTEM):/.test(key));
  const open = knowledgeMoreFilters || moreActive;
  const toggle = pjMk('button', 'kh-more-filters' + (open ? ' open' : '') + (moreActive ? ' has-active' : ''));
  toggle.type = 'button'; toggle.setAttribute('aria-expanded', String(open));
  toggle.innerHTML = ic('sliders-horizontal');
  toggle.appendChild(pjMk('span', '', open ? 'Fewer filters' : 'More filters'));
  toggle.onclick = () => { knowledgeMoreFilters = !open; renderKnowledgeList(); };
  toggle.disabled = moreActive && open;
  if (toggle.disabled) toggle.title = 'Remove the project, tag or kind filter first';
  host.appendChild(toggle);
  if (!open) return;
  const more = pjMk('div', 'kh-more-filter-sections'); host.appendChild(more);
  appendKnowledgeFilterSection(more, 'projects', 'Projects', knowledgeProjectFacet());
  appendKnowledgeFilterSection(more, 'tags', 'Tags', knowledgeTagFacet(), 10);
  const types = lkOptions('KNOWLEDGE_TYPE').map(type => ({
    key: 'TYPE:' + type.code, label: lookupDisplayName(type),
    count: knowledgeItems.filter(x => x.type === type.code && !knowledgeHidden(x)).length,
  })).filter(type => type.count || knowledgeFilters.has(type.key));
  appendKnowledgeFilterSection(more, 'types', 'Document kind', types);
  const archived = knowledgeItems.filter(x => knowledgeHidden(x)).length;
  if (archived || knowledgeFilters.has('STATUS:ARCHIVED'))
    appendKnowledgeFilterSection(more, 'status', 'Archived items', [{ key: 'STATUS:ARCHIVED', label: 'Archived', count: archived }]);
}
function knowledgeContentPlainText(item) {
  const raw = String(item?.content || '');
  // Markdown keeps its words (code included) and loses only fence lines and bold marks.
  if (item?.contentFormat === 'markdown') return raw.replace(/^\s*```.*$/gm, '').replace(/\*\*/g, '');
  if (item?.contentFormat !== 'html' || !raw) return raw;
  const scratch = document.createElement('div');
  scratch.innerHTML = sanitizeKnowledgeHtml(raw);
  return scratch.textContent.replace(/\s+/g, ' ').trim();
}
function knowledgeMatches(item, q) {
  // "#giz" finds the items tagged Gizmos, and nothing else.
  const query = String(q || '').trim();
  if (query.startsWith('#')) return (item.tags || []).some(tag => tag.toLowerCase().includes(query.slice(1).toLowerCase()));
  return textMatch([item.title, item.summary, knowledgeContentPlainText(item), item.typeLabel, item.projectName, ...(item.tags || []),
    ...['companies', 'systems'].flatMap(kind => (item[kind] || []).flatMap(x => [x.code, x.label, x.nameEn, x.nameAr])),
    ...(item.documents || []).flatMap(x => [x.name, x.version, x.originalName, x.changeNote])], q);
}
function knowledgePassesFilters(item) {
  const status = [...knowledgeFilters].filter(x => x.startsWith('STATUS:')).map(x => x.slice(7));
  const types = [...knowledgeFilters].filter(x => x.startsWith('TYPE:')).map(x => x.slice(5));
  const clients = [...knowledgeFilters].filter(x => x.startsWith('CLIENT:')).map(x => Number(x.slice(7)));
  const systems = [...knowledgeFilters].filter(x => x.startsWith('SYSTEM:')).map(x => Number(x.slice(7)));
  const projects = [...knowledgeFilters].filter(x => x.startsWith('PROJECT:')).map(x => Number(x.slice(8)));
  const tags = [...knowledgeFilters].filter(x => x.startsWith('TAG:')).map(x => x.slice(4));
  if (!status.length && knowledgeHidden(item)) return false;
  if (status.length && !status.includes(item.status)) return false;
  if (types.length && !types.includes(item.type)) return false;
  if (clients.length && !clients.some(id => (item.companies || []).some(link => link.id === id))) return false;
  if (projects.length && !projects.includes(item.projectId)) return false;
  if (systems.length && !systems.some(id => (item.systems || []).some(link => link.id === id))) return false;
  if (tags.length && !tags.every(tag => (item.tags || []).some(value => value.toLowerCase() === tag))) return false;
  return true;
}
function knowledgeRowSubtitle(item, q = '') {
  const content = knowledgeContentPlainText(item), words = String(q || '').split(/\s+/).filter(Boolean);
  const hit = words.map(word => content.toLowerCase().indexOf(word.toLowerCase())).find(index => index >= 0);
  if (hit != null) {
    const start = Math.max(0, hit - 55), snippet = content.slice(start, start + 170).replace(/\s+/g, ' ').trim();
    return (start ? '…' : '') + snippet + (start + 170 < content.length ? '…' : '');
  }
  if (item.summary) return item.summary;
  const docs = item.documents || [];
  if (docs.length) {
    const names = [...new Set(docs.map(document => document.name).filter(Boolean))];
    return knowledgeDocumentCount(item) + ' document' + (knowledgeDocumentCount(item) === 1 ? '' : 's') + (names.length ? ' · ' + names.slice(0, 2).join(' · ') : '');
  }
  if (content) return content.split(/\r?\n/).find(line => line.trim())?.trim() || 'Written knowledge item';
  return 'No documents or written content yet';
}
function appendHighlightedText(host, text, q) {
  const words = [...new Set(String(q || '').split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!words.length) { host.textContent = text; return; }
  const escaped = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp('(' + escaped.join('|') + ')', 'ig');
  String(text || '').split(regex).forEach(part => {
    if (words.some(word => word.toLowerCase() === part.toLowerCase())) host.appendChild(pjMk('mark', 'kh-hit', part));
    else host.appendChild(document.createTextNode(part));
  });
}
function renderKnowledgeActiveFilters() {
  const host = document.getElementById('kh-active-filters'); host.innerHTML = '';
  [...knowledgeFilters].forEach(key => {
    let label = key;
    if (key.startsWith('TYPE:')) label = lookupDisplayName(lkOptions('KNOWLEDGE_TYPE').find(x => x.code === key.slice(5))) || key.slice(5);
    else if (key.startsWith('STATUS:')) label = knowledgeStatusLabel(key.slice(7));
    else if (key.startsWith('CLIENT:')) label = lkLabelById('COMPANY', key.slice(7)) || 'Client';
    else if (key.startsWith('SYSTEM:')) label = lkLabelById('SYSTEM', key.slice(7)) || 'System';
    else if (key.startsWith('PROJECT:')) label = knowledgeItems.find(x => x.projectId === Number(key.slice(8)))?.projectName || 'Project';
    else if (key.startsWith('TAG:')) label = '#' + (knowledgeItems.flatMap(x => x.tags || []).find(tag => tag.toLowerCase() === key.slice(4)) || key.slice(4));
    const chip = pjMk('button', 'kh-filter-chip', label + ' ×'); chip.title = 'Remove filter ' + label;
    if (key.startsWith('TAG:') || key.startsWith('PROJECT:')) chip.dataset.userContent = '';
    chip.onclick = () => toggleKnowledgeFilter(key); host.appendChild(chip);
  });
}
function resetKnowledgeFilters() {
  knowledgeFilters.clear(); document.getElementById('kh-search').value = ''; renderKnowledgeList();
}
function renderKnowledgeList() {
  if (!knowledgeLoaded) return;
  renderKnowledgeFilters(); renderKnowledgeActiveFilters();
  const q = (document.getElementById('kh-search').value || '').trim().toLowerCase();
  let shown = knowledgeItems.filter(item => knowledgePassesFilters(item) && (!q || knowledgeMatches(item, q)));
  const sort = document.getElementById('kh-sort').value;
  shown.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title)
    : sort === 'documents' ? knowledgeDocumentCount(b) - knowledgeDocumentCount(a) || a.title.localeCompare(b.title)
    : sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt));
  const documentCount = shown.reduce((sum, item) => sum + knowledgeDocumentCount(item), 0);
  document.getElementById('kh-result-count').textContent = shown.length + ' item' + (shown.length === 1 ? '' : 's') + ' · ' + documentCount + ' document' + (documentCount === 1 ? '' : 's');
  const list = document.getElementById('kh-list'), empty = document.getElementById('kh-empty');
  list.innerHTML = ''; empty.hidden = shown.length > 0;
  if (!shown.length) {
    const hasQuery = !!q, filtered = knowledgeFilters.size > 0;
    document.getElementById('kh-empty-title').textContent = hasQuery ? 'No search results' : filtered ? 'Nothing in this view' : 'No knowledge yet';
    document.getElementById('kh-empty-copy').textContent = hasQuery ? 'Try fewer words, a document version, a client or system name, or a #tag.' : filtered ? 'Remove a filter to broaden this view.' : 'Add your first item, or drop a file here.';
    document.getElementById('kh-empty-clear').hidden = !hasQuery && !filtered;
    document.getElementById('kh-empty-new').hidden = hasQuery || filtered;
  }
  syncKnowledgeViewCtl();
  const wheel = document.getElementById('kh-wheel'), map = document.getElementById('kh-map');
  const asWheel = knowledgeView === 'wheel' && shown.length > 0;
  const asMap = knowledgeView === 'map' && shown.length > 0;
  list.hidden = asWheel || asMap; wheel.hidden = !asWheel; map.hidden = !asMap;
  document.getElementById('kh-sort').closest('label').hidden = knowledgeView !== 'list';
  if (asWheel) drawKnowledgeWheel(wheel, shown);
  else if (asMap) drawKnowledgeMap(map, shown);
  else {
    // A lead-in every listed title shares ("Sales portal - Acme - …") is said once
    // above the list instead of on every row.
    const lead = knowledgeCommonLead(shown);
    shown.forEach(item => list.appendChild(buildKnowledgeRow(item, q, main => { knowledgeListFocus = main; openKnowledgeDetail(item.id); }, { lead: lead.count })));
    renderKnowledgeCommonLead(lead.text);
  }
  if (asWheel || asMap || !shown.length) renderKnowledgeCommonLead('');
  renderKnowledgeMoreMenu(shown, documentCount);
  uiState.filters ||= {};
  uiState.filters.knowledge = { filters: [...knowledgeFilters], query: q, sort, sections: knowledgeFilterSections, view: knowledgeView, moreFilters: knowledgeMoreFilters, map: { ...knowledgeMapSettings }, wheel: { ...knowledgeWheelSettings } };
  saveUiStateDebounced();
}
// "More ▾" holds what is not needed every day: the Wheel and Map views, and
// "Download ZIP" over the items the list currently shows (the latest version of
// each document, or every version with older ones in an "older versions"
// subfolder; one folder per item).
function renderKnowledgeMoreMenu(shown, documentCount) {
  const slot = document.getElementById('kh-more-slot'); if (!slot) return;
  slot.innerHTML = '';
  const zip = allVersions => () => (documentCount ? downloadKnowledgeZip(shown, allVersions) : toast('No documents to download'));
  slot.appendChild(buildKnowledgeOverflow([
    ...(knowledgeView !== 'wheel' ? [{ label: 'Show as wheel', run: () => setKnowledgeView('wheel') }] : []),
    ...(knowledgeView !== 'map' ? [{ label: 'Show as map', run: () => setKnowledgeView('map') }] : []),
    ...(knowledgeView !== 'list' ? [{ label: 'Show as list', run: () => setKnowledgeView('list') }] : []),
    { label: 'Download ZIP: latest versions', run: zip(false) },
    { label: 'Download ZIP: all versions', run: zip(true) },
  ], 'More ▾'));
}
async function downloadKnowledgeZip(items, allVersions) {
  const entries = [];
  items.forEach(item => knowledgeDocumentFamilies(item.documents).forEach(files => {
    entries.push({ id: files[0].id, dirs: [item.title], name: files[0].originalName });
    if (allVersions) files.slice(1).forEach(file => entries.push({
      id: file.id, dirs: [item.title, 'older versions'], name: `${formatKnowledgeVersion(file.version)} - ${file.originalName}`,
    }));
  }));
  if (!entries.length) return;
  let result;
  try { result = await window.api.downloadKnowledgeZip(entries, `knowledge${allVersions ? '-all-versions' : ''}-${fmt(new Date())}.zip`); }
  catch { result = { ok: false, error: 'failed' }; }
  if (result?.ok) toast(result.skipped ? `Saved ${result.count} documents · ${result.skipped} missing skipped` : `Saved ${result.count} documents`);
  else if (!result?.canceled) toast('ZIP export failed: ' + (result?.error || 'failed'));
}
// Title segments are split on a spaced dash: "Sales portal - Acme - Onboarding guide".
function knowledgeTitleSegments(title) { return String(title || '').split(/\s[-–—]\s/).map(x => x.trim()).filter(Boolean); }
function knowledgeNormName(value) {
  return String(value || '').normalize('NFKC').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[إأآ]/g, 'ا').toLowerCase().trim();
}
// How many leading segments every listed title shares (each keeps at least one).
function knowledgeCommonLead(items) {
  if (items.length < 2) return { count: 0, text: '' };
  const all = items.map(item => knowledgeTitleSegments(item.title));
  let count = 0;
  while (all.every(segs => segs.length > count + 1 && knowledgeNormName(segs[count]) === knowledgeNormName(all[0][count]))) count++;
  return { count, text: all[0].slice(0, count).join(' – ') };
}
function renderKnowledgeCommonLead(text) {
  const host = document.getElementById('kh-common-lead'); if (!host) return;
  host.innerHTML = ''; host.hidden = !text;
  if (!text) return;
  host.appendChild(pjMk('span', 'kh-common-lead-label', 'Every title here starts with'));
  const value = pjMk('span', 'kh-common-lead-text', text); value.dir = 'auto'; value.dataset.userContent = '';
  host.appendChild(value);
}
// The part of the title that tells this item apart: the shared lead-in is
// dropped, then any leading segment that only repeats one of the item's own
// client or system names (its chip says that already). One segment always stays.
function knowledgeShortTitle(item, lead = 0) {
  const segs = knowledgeTitleSegments(item.title);
  if (segs.length < 2) return String(item.title || '');
  let rest = segs.slice(Math.min(lead, segs.length - 1));
  const names = new Set(['companies', 'systems'].flatMap(kind => (item[kind] || [])
    .flatMap(link => [link.code, link.label, link.nameEn, link.nameAr, knowledgeLinkName(kind, link)])).map(knowledgeNormName).filter(Boolean));
  while (rest.length > 1 && names.has(knowledgeNormName(rest[0]))) rest = rest.slice(1);
  return rest.join(' – ');
}
// One item row: used by the Hub list and by the Knowledge Hub section on a
// client page. `onOpen(main)` runs when the row itself is clicked and opens the
// item's details. A row shows at most three chips (client, system, kind) and
// its files as one-click buttons.
function buildKnowledgeRow(item, q, onOpen, opts = {}) {
  const row = pjMk('div', 'kh-row' + (item.id === knowledgeCurrentId ? ' active' : '')); row.dataset.knowledgeId = item.id;
  const main = pjMk('button', 'kh-row-main'); main.type = 'button';
  const icon = pjMk('span', 'kh-row-icon'); icon.innerHTML = ic(isCodeNoteItem(item) ? 'code' : item.type === 'TROUBLESHOOTING' ? 'wrench' : item.type === 'INTEGRATION_GUIDE' ? 'plug' : 'book-open');
  const copy = pjMk('div'), title = pjMk('div', 'kh-row-title');
  title.dataset.userContent = ''; title.dir = 'auto'; title.title = item.title;
  appendHighlightedText(title, knowledgeShortTitle(item, opts.lead || 0), q);
  copy.appendChild(title);
  const subtitle = q ? knowledgeRowSubtitle(item, q) : item.summary;
  if (subtitle) { const summary = pjMk('div', 'kh-row-summary'); summary.dir = 'auto'; if (subtitle === item.summary) summary.dataset.userContent = ''; appendHighlightedText(summary, subtitle, q); copy.appendChild(summary); }
  const meta = pjMk('div', 'kh-meta'), families = knowledgeDocumentFamilies(item.documents);
  if (item.status !== 'PUBLISHED') meta.appendChild(pjMk('span', 'kh-pill ' + item.status.toLowerCase(), knowledgeStatusLabel(item.status)));
  const clients = item.companies || [], systems = item.systems || [];
  if (clients[0]) meta.appendChild(knowledgeLinkPill('companies', clients[0]));
  if (systems[0]) meta.appendChild(knowledgeLinkPill('systems', systems[0]));
  if (item.typeLabel || item.type) meta.appendChild(pjMk('span', 'kh-pill kh-pill-kind', lkLabel('KNOWLEDGE_TYPE', item.type) || item.typeLabel));
  // Everything else (more clients or systems, the project, tags) is one quiet "+N".
  const extra = [...clients.slice(1).map(link => knowledgeLinkName('companies', link)), ...systems.slice(1).map(link => knowledgeLinkName('systems', link)),
    ...(item.projectId ? [item.projectName] : []), ...(item.tags || []).map(tag => '#' + tag)].filter(Boolean);
  // A lone "+2" told the reader nothing: when no client/system pill leads the
  // row, the first extra (usually a tag) is shown by name and only the rest fold.
  if (extra.length && !clients[0] && !systems[0]) {
    const first = pjMk('span', 'kh-pill', extra.shift()); first.dataset.userContent = ''; first.dir = 'auto'; meta.appendChild(first);
  }
  if (extra.length) { const more = pjMk('span', 'kh-pill kh-pill-more', '+' + extra.length); more.title = extra.join(' · '); more.dataset.userContent = ''; meta.appendChild(more); }
  meta.appendChild(pjMk('span', 'kh-row-date', 'Updated ' + fmtDisplayDate(item.updatedAt)));
  copy.appendChild(meta);
  main.append(icon, copy);
  main.onclick = () => onOpen(main);
  row.appendChild(main);
  const open = buildKnowledgeRowOpen(families, () => onOpen(main));
  if (open) row.appendChild(open);
  return row;
}
function khButton(label, cls, fn) { const b = pjMk('button', 'btn' + (cls ? ' ' + cls : ''), label); b.onclick = fn; return b; }
function formatKnowledgeVersion(value) { const version = String(value || '1.0').trim(); return /^(v|rev(?:ision)?\b)/i.test(version) ? version : 'v' + version; }
// Newest first. The number decides; at the same number the plain version ranks
// above one with extra words, so "1.4" is the latest ahead of "1.4 changes".
function knowledgeVersionCompare(a, b) {
  const split = file => { const v = String(file.version || '').trim(), m = v.match(/^v?(\d+(?:\.\d+)*)\s*(.*)$/i); return m ? [m[1], m[2]] : [v, '']; };
  const [coreA, restA] = split(a), [coreB, restB] = split(b), opts = { numeric: true, sensitivity: 'base' };
  return coreB.localeCompare(coreA, undefined, opts) || (Number(!!restA) - Number(!!restB))
    || restB.localeCompare(restA, undefined, opts) || String(b.uploadedAt).localeCompare(String(a.uploadedAt));
}
// One click opens a file's latest version. A single document gets one big Open
// button; several are listed under the row (the first three, then "+N more",
// which opens the item).
const KH_ROW_FILES = 3;
function buildKnowledgeRowOpen(families, openItem) {
  if (!families.length) return null;
  if (families.length === 1) {
    const cell = pjMk('div', 'kh-row-actions');
    const b = khButton('', 'primary kh-open-btn', event => { event.stopPropagation(); openKnowledgeAttachment(families[0][0].id); });
    b.innerHTML = ic('external-link'); b.appendChild(pjMk('span', '', 'Open file'));
    b.title = knowledgeFamilyName(families[0]) + ' · ' + formatKnowledgeVersion(families[0][0].version);
    cell.appendChild(b); return cell;
  }
  const list = pjMk('div', 'kh-row-files');
  families.slice(0, KH_ROW_FILES).forEach(family => {
    const b = pjMk('button', 'kh-file-btn'); b.type = 'button';
    b.innerHTML = ic('file-text');
    const name = pjMk('span', 'kh-file-name', knowledgeFamilyName(family)); name.dir = 'auto'; name.dataset.userContent = '';
    b.append(name, pjMk('span', 'kh-file-version', formatKnowledgeVersion(family[0].version)));
    b.title = 'Open ' + knowledgeFamilyName(family);
    b.onclick = event => { event.stopPropagation(); openKnowledgeAttachment(family[0].id); };
    list.appendChild(b);
  });
  if (families.length > KH_ROW_FILES) {
    const n = families.length - KH_ROW_FILES;
    const more = pjMk('button', 'kh-file-more', window.ctI18n?.t?.('+{n} more', { n }) || `+${n} more`); more.type = 'button';
    more.onclick = event => { event.stopPropagation(); openItem?.(); };
    list.appendChild(more);
  }
  return list;
}
function buildKnowledgeOverflow(actions, triggerLabel) {
  const wrap = pjMk('div', 'kh-overflow'), trigger = khButton(triggerLabel || '•••', 'small', () => {});
  if (!triggerLabel) trigger.title = 'More actions';
  trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false');
  const menu = pjMk('div', 'kh-overflow-menu'); menu.setAttribute('role', 'menu'); menu.hidden = true;
  trigger.onclick = event => {
    event.stopPropagation();
    document.querySelectorAll('.kh-overflow-menu').forEach(other => { if (other !== menu) other.hidden = true; });
    menu.hidden = !menu.hidden; trigger.setAttribute('aria-expanded', String(!menu.hidden));
  };
  menu.onclick = event => event.stopPropagation();
  actions.forEach(action => {
    const button = pjMk('button', action.danger ? 'danger' : '', action.label);
    if (action.userContent) button.dataset.userContent = '';
    button.onclick = () => { menu.hidden = true; action.run(); }; menu.appendChild(button);
  });
  wrap.append(trigger, menu); return wrap;
}
document.addEventListener('click', () => document.querySelectorAll('.kh-overflow-menu').forEach(menu => {
  menu.hidden = true; menu.parentElement?.querySelector('[aria-haspopup="menu"]')?.setAttribute('aria-expanded', 'false');
}));
async function openKnowledgeDetail(id) {
  if (!knowledgeLoaded) { await loadKnowledgeItems(id); return; }
  const listItem = knowledgeItems.find(x => x.id === Number(id)); if (!listItem) return;
  knowledgeCurrentId = listItem.id; showKnowledgeDetailView();
  document.querySelectorAll('#kh-list .kh-row').forEach(row => row.classList.toggle('active', Number(row.dataset.knowledgeId) === listItem.id));
  const host = document.getElementById('kh-detail-view'); host.innerHTML = '';
  const loading = pjMk('div', 'kh-detail'); loading.appendChild(pjMk('div', 'kh-detail-summary', 'Loading knowledge item…')); host.appendChild(loading);
  let item;
  try { item = await window.api.getKnowledgeItem(listItem.id); } catch { toast('Could not load knowledge item'); closeKnowledgeDetail(); return; }
  if (!item || knowledgeCurrentId !== listItem.id) return;
  knowledgeCurrentItem = item; host.innerHTML = '';
  const page = pjMk('div', 'kh-detail'), bar = pjMk('div', 'kh-panel-bar'), back = pjMk('button', 'kh-panel-close');
  back.type = 'button'; back.title = 'Close'; back.innerHTML = ic('x');
  back.onclick = closeKnowledgeDetail;
  const wide = pjMk('button', 'kh-panel-close'); wide.type = 'button';
  setKnowledgeWideButton(wide); wide.onclick = () => toggleKnowledgePanelWide(wide);
  bar.append(wide, back); page.appendChild(bar);
  const head = pjMk('div', 'kh-detail-head'), copy = pjMk('div'), badges = pjMk('div', 'kh-meta');
  if (item.status !== 'PUBLISHED') badges.appendChild(pjMk('span', 'kh-pill ' + item.status.toLowerCase(), knowledgeStatusLabel(item.status)));
  if (item.typeLabel || item.type) badges.appendChild(pjMk('span', 'kh-pill', lkLabel('KNOWLEDGE_TYPE', item.type) || item.typeLabel));
  // Client / system chips jump back to the list filtered by that client or system.
  const links = pjMk('div', 'kh-meta kh-detail-links');
  [['companies', 'CLIENT:'], ['systems', 'SYSTEM:']].forEach(([kind, prefix]) => (item[kind] || []).forEach(link => {
    const chip = knowledgeLinkPill(kind, link, 'button');
    chip.title = 'Show everything for ' + knowledgeLinkName(kind, link);
    chip.onclick = () => {
      [...knowledgeFilters].filter(key => key.startsWith(prefix)).forEach(key => knowledgeFilters.delete(key));
      knowledgeFilters.add(prefix + link.id); renderKnowledgeList();
    };
    links.appendChild(chip);
  }));
  if (item.projectId) {
    const chip = knowledgeProjectPill(item, 'button'); chip.title = 'Open project';
    chip.onclick = () => openProjectById(item.projectId);
    links.appendChild(chip);
  }
  // A tag chip adds that tag to the list's filters.
  (item.tags || []).forEach(tag => {
    const chip = knowledgeTagPill(tag, 'button'); chip.title = 'Show everything tagged ' + tag;
    chip.onclick = () => { knowledgeFilters.add('TAG:' + tag.toLowerCase()); renderKnowledgeList(); };
    links.appendChild(chip);
  });
  copy.append(badges, pjMk('h1', '', item.title));
  if (links.childElementCount) copy.appendChild(links);
  if (item.summary) copy.appendChild(pjMk('div', 'kh-detail-summary', item.summary));
  copy.appendChild(pjMk('div', 'kh-detail-updated', 'Updated ' + new Date(item.updatedAt).toLocaleString()));
  const actions = pjMk('div', 'kh-detail-actions');
  actions.append(khButton('Edit', 'primary', () => openKnowledgeEditor(item)), khButton('Add document', '', () => openKnowledgeDocumentModal(item.id)));
  actions.appendChild(buildKnowledgeOverflow([
    { label: 'Duplicate', run: () => duplicateKnowledgeItem(item) },
    ...(item.content ? [{ label: 'Export .md', run: () => exportKnowledgeMarkdown(item) }] : []),
    ...(WORKFLOWS.can(KH_FLOW, item.status, 'markReady') ? [{ label: 'Mark as ready', run: () => setKnowledgeStatus(item, WORKFLOWS.target(KH_FLOW, 'markReady')) }] : []),
    WORKFLOWS.can(KH_FLOW, item.status, 'restore')
      ? { label: 'Restore from archive', run: () => setKnowledgeStatus(item, WORKFLOWS.target(KH_FLOW, 'restore')) }
      : { label: 'Archive', run: () => setKnowledgeStatus(item, WORKFLOWS.target(KH_FLOW, 'archive')) },
    { label: 'Delete item', danger: true, run: () => showDeleteConfirm(actions, () => deleteKnowledgeItem(item), () => openKnowledgeDetail(item.id)) },
  ]));
  head.append(copy, actions); page.appendChild(head);
  // A Code Note is its note first; its documents come after, when it has any.
  const markdown = item.contentFormat === 'markdown';
  if (markdown && item.content) page.appendChild(buildKnowledgeContentSection(item, 'Note'));
  const files = pjMk('section', 'kh-section');
  files.appendChild(pjMk('h3', '', 'Documents (' + item.documents.length + ')'));
  knowledgeDocumentFamilies(item.documents).forEach(family => files.appendChild(buildKnowledgeDocumentFamily(item, family)));
  files.appendChild(pjMk('div', 'kh-drop-tip', item.documents.length
    ? 'Drop a file on this panel to add it. A matching name becomes the next version.'
    : 'No documents yet. Drop a file on this panel, or use Add document.'));
  if (!markdown || item.documents.length || !item.content) page.appendChild(files);
  if (!markdown && item.content) page.appendChild(buildKnowledgeContentSection(item, 'Notes'));
  host.appendChild(page); back.focus();
}
function buildKnowledgeContentSection(item, heading) {
  const content = pjMk('section', 'kh-section'), rendered = pjMk('div', 'kh-content');
  content.append(pjMk('h3', '', heading), rendered); renderKnowledgeContent(rendered, item.content, item.contentFormat, item);
  return content;
}
function closeKnowledgeDetail() {
  knowledgeCurrentId = null; knowledgeCurrentItem = null; showKnowledgeListView(); renderKnowledgeList();
  setTimeout(() => { if (knowledgeListFocus?.isConnected) knowledgeListFocus.focus(); }, 0);
}
function buildKnowledgeDocumentFamily(item, files) {
  const latest = files[0], family = pjMk('div', 'kh-document-family'), head = pjMk('div', 'kh-document-family-head');
  const icon = pjMk('span'); icon.innerHTML = ic(latest.exists ? 'file-text' : 'triangle-alert');
  const copy = pjMk('div', 'kh-resource-copy');
  copy.append(pjMk('b', '', knowledgeFamilyName(files) || '(document)'), pjMk('span', '', `Latest ${formatKnowledgeVersion(latest.version)} · ${latest.originalName} · ${fmtFileSize(latest.size)}${latest.exists ? '' : ' · Missing from disk'}`));
  head.append(icon, copy, pjMk('span', 'kh-version-pill', formatKnowledgeVersion(latest.version)), khButton('New version', 'small', () => openKnowledgeDocumentModal(item.id, knowledgeFamilyName(files))));
  if (latest.exists) head.appendChild(khButton('Open file', 'small primary', () => openKnowledgeAttachment(latest.id)));
  head.appendChild(buildKnowledgeOverflow([
    ...(latest.exists ? [{ label: 'Download latest', run: () => downloadKnowledgeAttachment(latest.id) }] : []),
    { label: latest.changeNote ? 'Edit note' : 'Add note', run: () => editKnowledgeChangeNote(family, latest) },
    { label: 'Remove latest version', danger: true, run: () => showDeleteConfirm(head, () => removeKnowledgeAttachment(item.id, latest.id), () => openKnowledgeDetail(item.id)) },
  ]));
  family.appendChild(head);
  family.appendChild(buildKnowledgeChangeNote(latest));
  if (files.length > 1) {
    const toggle = pjMk('button', 'kh-document-history-toggle', `Show ${files.length - 1} previous version${files.length === 2 ? '' : 's'}`);
    const history = pjMk('div', 'kh-document-history'); history.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => { history.hidden = !history.hidden; toggle.setAttribute('aria-expanded', String(!history.hidden)); toggle.textContent = history.hidden ? `Show ${files.length - 1} previous version${files.length === 2 ? '' : 's'}` : 'Hide previous versions'; };
    files.slice(1).forEach(file => history.appendChild(buildKnowledgeAttachmentHistoryRow(item, file)));
    family.append(toggle, history);
  }
  return family;
}
function buildKnowledgeAttachmentHistoryRow(item, file) {
  const row = pjMk('div', 'kh-resource'), copy = pjMk('div', 'kh-resource-copy');
  copy.append(pjMk('b', '', formatKnowledgeVersion(file.version)), pjMk('span', '', `${file.originalName} · ${fmtFileSize(file.size)} · Added ${fmtDisplayDate(file.uploadedAt)}${file.exists ? '' : ' · Missing from disk'}`),
    buildKnowledgeChangeNote(file));
  row.append(copy);
  if (file.exists) row.appendChild(khButton('Open file', 'small', () => openKnowledgeAttachment(file.id)));
  row.appendChild(buildKnowledgeOverflow([
    ...(file.exists ? [{ label: 'Download', run: () => downloadKnowledgeAttachment(file.id) }] : []),
    { label: file.changeNote ? 'Edit note' : 'Add note', run: () => editKnowledgeChangeNote(copy, file) },
    { label: 'Remove version', danger: true, run: () => showDeleteConfirm(row, () => removeKnowledgeAttachment(item.id, file.id), () => openKnowledgeDetail(item.id)) },
  ]));
  return row;
}
// A version's "what changed" note, shown under it. Empty notes render nothing
// but keep a placeholder so editing has a place to open.
function buildKnowledgeChangeNote(file) {
  const note = pjMk('div', 'kh-change-note'); note.dataset.attachmentId = file.id; note.hidden = !file.changeNote;
  if (file.changeNote) { note.dataset.userContent = ''; appendKnowledgeInline(note, file.changeNote); }
  return note;
}
function editKnowledgeChangeNote(host, file) {
  const note = host.querySelector(`.kh-change-note[data-attachment-id="${file.id}"]`); if (!note || note.querySelector('textarea')) return;
  const input = pjMk('textarea', 'kh-change-note-input'); input.maxLength = 1000; input.rows = 3; input.value = file.changeNote || '';
  input.placeholder = 'What changed in this version?'; input.setAttribute('aria-label', 'What changed');
  const actions = pjMk('div', 'kh-change-note-actions'), save = khButton('Save', 'small primary', async () => {
    let result; try { result = await window.api.updateKnowledgeAttachmentNote(file.id, input.value); } catch { result = null; }
    if (!result?.ok) { toast(result?.error || 'Could not save note'); return; }
    // The previous note can come back for 5 seconds, like every other change here.
    const before = file.changeNote || '';
    if (before === input.value.trim()) toast('Note saved');
    else toast('Note saved', { actionLabel: 'Undo', duration: 5000, onAction: async () => {
      let restored; try { restored = await window.api.updateKnowledgeAttachmentNote(file.id, before); } catch { restored = null; }
      if (restored?.ok) await loadKnowledgeItems(knowledgeCurrentId);
      toast(restored?.ok ? 'Note restored' : 'Could not restore note');
    } });
    await loadKnowledgeItems(knowledgeCurrentId);
  });
  const cancel = khButton('Cancel', 'small', () => openKnowledgeDetail(knowledgeCurrentId));
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.click(); }
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); save.click(); }
  });
  actions.append(save, cancel); note.replaceChildren(input, actions); note.hidden = false; delete note.dataset.userContent;
  input.focus();
}
// [label](https://…) and bare https:// links both open in the browser.
function appendKnowledgeInline(parent, text) {
  const regex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')\]]+)/ig; let last = 0, match;
  while ((match = regex.exec(text))) {
    parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    const url = match[2] || match[3], link = document.createElement('a'); link.href = '#'; link.textContent = match[1] || url; link.title = url;
    link.onclick = event => { event.preventDefault(); window.api.openExternal(url); };
    parent.appendChild(link); last = regex.lastIndex;
  }
  parent.appendChild(document.createTextNode(text.slice(last)));
}
function renderKnowledgeContent(host, value, format, item) {
  if (format === 'markdown') renderCodeNoteContent(host, value, item);
  else if (format === 'html') renderKnowledgeContentHtml(host, value);
  else renderKnowledgeContentText(host, value);
}
function renderKnowledgeContentHtml(host, value) {
  host.classList.remove('kh-content-text'); host.classList.add('kh-content-html');
  host.innerHTML = sanitizeKnowledgeHtml(value) || '';
  if (!host.childElementCount) host.appendChild(pjMk('p', 'kh-detail-summary', 'Your formatted preview will appear here.'));
  host.querySelectorAll('a[href]').forEach(link => {
    const url = link.getAttribute('href') || '';
    link.title = url;
    link.addEventListener('click', event => {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) window.api.openExternal(url);
    });
  });
}
function renderKnowledgeContentText(host, value) {
  host.classList.remove('kh-content-html'); host.classList.add('kh-content-text');
  host.innerHTML = ''; const lines = String(value || '').split(/\r?\n/); let code = null, list = null, listType = '';
  const closeList = () => { list = null; listType = ''; };
  lines.forEach(line => {
    if (line.trim().startsWith('```')) {
      closeList();
      if (code) code = null;
      else { code = document.createElement('pre'); host.appendChild(code); }
      return;
    }
    if (code) { code.textContent += (code.textContent ? '\n' : '') + line; return; }
    const heading = line.match(/^(#{1,3})\s+(.+)$/), bullet = line.match(/^\s*[-*]\s+(.+)$/), number = line.match(/^\s*\d+\.\s+(.+)$/);
    if (heading) {
      closeList(); const h = document.createElement('h' + heading[1].length); appendKnowledgeInline(h, heading[2]); host.appendChild(h);
    } else if (bullet || number) {
      const wanted = bullet ? 'ul' : 'ol';
      if (!list || listType !== wanted) { list = document.createElement(wanted); listType = wanted; host.appendChild(list); }
      const li = document.createElement('li'); appendKnowledgeInline(li, (bullet || number)[1]); list.appendChild(li);
    } else if (!line.trim()) {
      closeList();
    } else {
      closeList(); const p = document.createElement('p'); appendKnowledgeInline(p, line); host.appendChild(p);
    }
  });
  if (!host.childElementCount) host.appendChild(pjMk('p', 'kh-detail-summary', 'Your formatted preview will appear here.'));
}
// Notes are plain text (contentFormat 'text'). Older rich-text notes are turned
// into plain lines the first time they are edited.
function knowledgeNotesFromItem(data) {
  const raw = String(data?.content || '');
  if (data?.contentFormat !== 'html' || !raw) return raw;
  const scratch = document.createElement('div');
  scratch.innerHTML = sanitizeKnowledgeHtml(raw);
  scratch.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  scratch.querySelectorAll('li').forEach(li => li.prepend('- '));
  scratch.querySelectorAll('a[href]').forEach(link => {
    const href = link.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href) && link.textContent.trim() !== href) link.append(' (' + href + ')');
  });
  scratch.querySelectorAll('p, h1, h2, h3, li, pre, blockquote').forEach(block => block.append('\n'));
  return scratch.textContent.replace(/\n{3,}/g, '\n\n').trim();
}
// ── Tags ──
// Free text, at most 30 an item. An item with no client and no system needs one.
function normalizeKnowledgeTag(value) { return String(value || '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 60); }
function knowledgeKnownTags() {
  const byKey = new Map();
  knowledgeItems.forEach(item => (item.tags || []).forEach(tag => { if (!byKey.has(tag.toLowerCase())) byKey.set(tag.toLowerCase(), tag); }));
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}
// Adds `value` to `list` unless it is blank, already there, or the list is full.
// An existing tag keeps its spelling: typing "gizmos" reuses "Gizmos".
function pushKnowledgeTag(list, value) {
  const tag = normalizeKnowledgeTag(value);
  if (!tag || list.length >= 30 || list.some(x => x.toLowerCase() === tag.toLowerCase())) return false;
  list.push(knowledgeKnownTags().find(x => x.toLowerCase() === tag.toLowerCase()) || tag);
  return true;
}
// Draws `list` as removable #tokens into `host`; `onChange` runs after a removal.
function renderKnowledgeTagTokens(host, list, onChange) {
  host.innerHTML = '';
  list.forEach((tag, index) => {
    const token = pjMk('span', 'kh-token'); token.dataset.userContent = ''; token.appendChild(document.createTextNode('#' + tag));
    const remove = pjMk('button', '', '×'); remove.type = 'button'; remove.title = 'Remove tag'; remove.setAttribute('aria-label', 'Remove tag');
    remove.onclick = event => { event.stopPropagation(); list.splice(index, 1); onChange(); };
    token.appendChild(remove); host.appendChild(token);
  });
}
// Wires a tag text box: Enter or comma adds, Backspace in an empty box removes the last.
function setupKnowledgeTagInput(input, add, removeLast) {
  input.onkeydown = event => {
    if ((event.key === 'Enter' || event.key === ',') && !event.isComposing) { event.preventDefault(); event.stopPropagation(); add(input.value); input.value = ''; }
    else if (event.key === 'Backspace' && !input.value) removeLast();
  };
  input.onblur = () => { if (input.value.trim()) { add(input.value); input.value = ''; } };
}
// A click anywhere in a tag field, other than on a token, types into it.
function focusKnowledgeTagInput(event) {
  if (event.target.closest('.kh-token')) return;
  event.target.closest('.kh-token-field')?.querySelector('input')?.focus();
}
function fillKnowledgeTagSuggestions(listId) {
  const list = document.getElementById(listId); list.innerHTML = '';
  knowledgeKnownTags().forEach(tag => { const option = document.createElement('option'); option.value = tag; list.appendChild(option); });
}
function addKnowledgeTag(value) { if (pushKnowledgeTag(knowledgeEditorTags, value)) { renderKnowledgeEditorTags(); markKnowledgeEditorDirty(); } }
function renderKnowledgeEditorTags() {
  renderKnowledgeTagTokens(document.getElementById('kh-tag-tokens'), knowledgeEditorTags, () => { renderKnowledgeEditorTags(); markKnowledgeEditorDirty(); });
  if (knowledgeEditorTags.length) clearFieldError(document.getElementById('kh-tag-field'));
}
// Clients / systems pickers. A link to a since-disabled code stays selectable so
// saving the editor never drops it silently.
function buildKnowledgeLinkPicker(hostId, category, selectedIds, placeholder) {
  const options = lkOptions(category, true).filter(o => o.isActive || selectedIds.includes(o.id))
    .map(o => ({ id: o.id, label: category === 'COMPANY' ? companyDisplayName(o) : lookupDisplayName(o) }));
  // A client change re-filters the project list before the draft is saved.
  const onChange = category === 'COMPANY' ? () => { fillKnowledgeProjectSelect(); markKnowledgeEditorDirty(); } : markKnowledgeEditorDirty;
  return buildTagPicker(document.getElementById(hostId), options, selectedIds, placeholder, onChange, { autoSelectSingle: false });
}
// The optional project: one only, and only a project of a chosen client.
// Loaded once per editor open; until then the chosen project is kept as is.
let knowledgeProjectChoices = null, knowledgeEditorProjectId = null;
async function loadKnowledgeProjectChoices() {
  try { knowledgeProjectChoices = (await window.api.listProjects()) || []; }
  catch { knowledgeProjectChoices = []; }
  fillKnowledgeProjectSelect();
}
function fillKnowledgeProjectSelect() {
  const select = document.getElementById('kh-project-input'); select.innerHTML = '';
  const clients = new Set((khCompaniesPicker?.getSelectedIds() || []).map(Number));
  const none = document.createElement('option'); none.value = '';
  none.textContent = clients.size ? 'No project' : 'Choose a client first';
  select.appendChild(none);
  if (knowledgeProjectChoices) {
    const mine = knowledgeProjectChoices.filter(p => (p.companies || []).some(c => clients.has(Number(c.id))))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    mine.forEach(p => {
      const option = document.createElement('option'); option.dataset.userContent = '';
      option.value = String(p.id); option.textContent = p.name; select.appendChild(option);
    });
    if (!mine.some(p => p.id === knowledgeEditorProjectId)) knowledgeEditorProjectId = null;
    if (clients.size && !mine.length) none.textContent = 'No projects for these clients';
  } else if (knowledgeEditorProjectId != null && clients.size) {
    // Still loading: keep the saved choice so nothing is dropped meanwhile.
    const option = document.createElement('option'); option.value = String(knowledgeEditorProjectId); select.appendChild(option);
  }
  select.value = knowledgeEditorProjectId != null ? String(knowledgeEditorProjectId) : '';
  select.disabled = !clients.size;
}
function knowledgeProjectChanged(select) { knowledgeEditorProjectId = Number(select.value) || null; }
function knowledgeEditorSnapshot() {
  return {
    itemId: knowledgeEditId, title: document.getElementById('kh-title-input').value,
    type: document.getElementById('kh-type-input').value, status: knowledgeEditorStatus,
    summary: document.getElementById('kh-summary-input').value, content: document.getElementById('kh-notes-input').value, contentFormat: codeNoteEditorActive() ? 'markdown' : 'text',
    companyIds: khCompaniesPicker?.getSelectedIds() || [], systemIds: khSystemsPicker?.getSelectedIds() || [],
    projectId: knowledgeEditorProjectId, tags: [...knowledgeEditorTags], savedAt: new Date().toISOString(),
  };
}
function markKnowledgeEditorDirty() {
  knowledgeEditorDirty = true; knowledgeDraftCache = knowledgeEditorSnapshot(); saveKnowledgeDraftDebounced();
}
function applyKnowledgeEditorData(data) {
  document.getElementById('kh-title-input').value = data?.title || '';
  document.getElementById('kh-summary-input').value = data?.summary || '';
  knowledgeEditorStatus = data?.status || 'PUBLISHED';
  document.getElementById('kh-type-input').value = data?.type || '';
  khCompaniesPicker = buildKnowledgeLinkPicker('kh-companies', 'COMPANY', data?.companyIds || (data?.companies || []).map(x => x.id), 'Search clients…');
  khSystemsPicker = buildKnowledgeLinkPicker('kh-systems', 'SYSTEM', data?.systemIds || (data?.systems || []).map(x => x.id), 'Search systems…');
  knowledgeEditorProjectId = data?.projectId != null ? Number(data.projectId) : null; fillKnowledgeProjectSelect();
  document.getElementById('kh-notes-input').value = knowledgeNotesFromItem(data);
  knowledgeEditorTags = [...(data?.tags || [])]; renderKnowledgeEditorTags();
  document.getElementById('kh-more').open = !!String(data?.summary || '').trim();
  knowledgeEditorFormat = data?.contentFormat === 'markdown' ? 'markdown' : 'text';
  showCodeNotePreview(false); syncCodeNoteEditor();
}
function recoverKnowledgeDraft() {
  if (!knowledgePendingDraft) return;
  applyKnowledgeEditorData(knowledgePendingDraft);
  knowledgePendingDraft = null; document.getElementById('kh-recovery').hidden = true; knowledgeEditorDirty = true; toast('Unsaved draft recovered');
}
function discardKnowledgeDraft() {
  knowledgePendingDraft = null; knowledgeDraftCache = null;
  clearTimeout(_knowledgeDraftSaveTimer);
  window.api.clearKnowledgeDraft().catch(() => {});
  document.getElementById('kh-recovery').hidden = true;
}
// One short form: title, clients, systems, kind, file, notes. The file field is
// for a new item only; an existing item takes files from its panel.
function setKnowledgeEditorFile(file) {
  knowledgeEditorFile = file || null;
  setKnowledgeFileLabel('kh-editor-file-label', knowledgeEditorFile);
  document.getElementById('kh-editor-file-clear').hidden = !knowledgeEditorFile;
  const title = document.getElementById('kh-title-input');
  if (knowledgeEditorFile && !title.value.trim()) { title.value = knowledgeTitleFromFile(knowledgeEditorFile.name); clearFieldError(title); }
}
// `preset` ({companyIds, systemIds}) pre-links a new item, e.g. from a client page.
function openKnowledgeEditor(item, file, preset) {
  knowledgeEditId = item?.id || null; knowledgeEditorDirty = false; knowledgeProjectChoices = null;
  document.getElementById('kh-modal-title').textContent = item ? 'Edit item' : 'New item';
  document.getElementById('kh-editor-file-row').hidden = !!item;
  const type = document.getElementById('kh-type-input'); type.innerHTML = '<option value="">No kind</option>';
  lkOptions('KNOWLEDGE_TYPE').forEach(option => { const el = document.createElement('option'); el.dataset.userContent = ''; el.value = option.code; el.textContent = lookupDisplayName(option); type.appendChild(el); });
  type.onchange = syncCodeNoteEditor;
  applyKnowledgeEditorData(item || { status: 'PUBLISHED', tags: [], companyIds: preset?.companyIds || [], systemIds: preset?.systemIds || [],
    projectId: preset?.projectId ?? null });
  fillKnowledgeTagSuggestions('kh-tag-suggestions');
  setupKnowledgeTagInput(document.getElementById('kh-tags-input'), addKnowledgeTag, () => {
    if (knowledgeEditorTags.length) { knowledgeEditorTags.pop(); renderKnowledgeEditorTags(); markKnowledgeEditorDirty(); }
  });
  clearErrorsIn('#knowledge-modal'); setKnowledgeEditorFile(item ? null : file);
  const draft = knowledgeDraftCache;
  knowledgePendingDraft = draft && Number(draft.itemId || 0) === Number(knowledgeEditId || 0) ? draft : null;
  document.getElementById('kh-recovery').hidden = !knowledgePendingDraft;
  const overlay = document.getElementById('knowledge-modal-overlay'); overlay.classList.add('open');
  overlay.oninput = event => {
    if (event.target.id === 'kh-tags-input' || event.target.closest('.tag-picker')) return;
    markKnowledgeEditorDirty();
  };
  overlay.onchange = event => { if (event.target.id !== 'kh-tags-input' && !event.target.closest('.tag-picker')) markKnowledgeEditorDirty(); };
  setTimeout(() => document.getElementById('kh-title-input').focus(), 60);
  loadKnowledgeProjectChoices();
}
function closeKnowledgeEditor(force) {
  const closeConfirmMsg = 'Close the editor? Your changes are saved as a recoverable draft.';
  if (!force && knowledgeEditorDirty && !confirm(window.ctI18n ? window.ctI18n.t(closeConfirmMsg) : closeConfirmMsg)) return;
  knowledgeEditorDirty = false; knowledgeEditId = null; knowledgePendingDraft = null; knowledgeEditorFile = null;
  document.getElementById('knowledge-modal-overlay').classList.remove('open');
}
function knowledgeEditorOverlayClick(event) { if (event.target === document.getElementById('knowledge-modal-overlay')) closeKnowledgeEditor(); }
async function saveKnowledgeEditor() {
  const tagInput = document.getElementById('kh-tags-input'); if (tagInput.value.trim()) { addKnowledgeTag(tagInput.value); tagInput.value = ''; }
  clearErrorsIn('#knowledge-modal'); const title = document.getElementById('kh-title-input').value.trim();
  if (!title) { markError('kh-title-input'); return; }
  if (!khCompaniesPicker.getSelectedIds().length && !khSystemsPicker.getSelectedIds().length && !knowledgeEditorTags.length) {
    markError('kh-tag-field', 'Link a client or a system, or add a tag'); tagInput.focus(); return;
  }
  const editing = knowledgeEditId, file = editing ? null : knowledgeEditorFile;
  const data = {
    title, type: document.getElementById('kh-type-input').value, status: knowledgeEditorStatus,
    summary: document.getElementById('kh-summary-input').value.trim(), content: document.getElementById('kh-notes-input').value.replace(/\s+$/, ''), contentFormat: codeNoteEditorActive() ? 'markdown' : 'text',
    companyIds: khCompaniesPicker.getSelectedIds(), systemIds: khSystemsPicker.getSelectedIds(), tags: [...knowledgeEditorTags],
    projectId: knowledgeEditorProjectId,
  };
  try {
    const saved = editing ? await window.api.updateKnowledgeItem(editing, data) : await window.api.createKnowledgeItem(data);
    knowledgeDraftCache = null; clearTimeout(_knowledgeDraftSaveTimer); window.api.clearKnowledgeDraft().catch(() => {});
    knowledgeEditorDirty = false; closeKnowledgeEditor(true);
    let uploaded = null;
    if (file) {
      const meta = { name: knowledgeTitleFromFile(file.name) || title, version: knowledgeParseFileName(file.name).version || '1.0' };
      try { uploaded = await window.api.uploadKnowledgeFile(saved.id, file, meta); } catch { uploaded = { ok: false }; }
    }
    if (file && !uploaded?.ok) toast(uploaded?.error || 'The item was saved, but the file could not be added');
    else toast(editing ? 'Knowledge item saved' : 'Knowledge item created');
    await loadKnowledgeItems(saved.id);
  } catch (error) { toast(error?.message || 'Could not save knowledge item'); }
}
function nextKnowledgeCopyTitle(title) {
  const base = String(title || 'Knowledge Item').replace(/(?:\s+—\s+Copy(?:\s+\d+)?)+$/i, '').trim() || 'Knowledge Item';
  const used = new Set(knowledgeItems.map(item => item.title.toLowerCase())); let candidate = base + ' — Copy', n = 2;
  while (used.has(candidate.toLowerCase())) candidate = base + ' — Copy ' + n++; return candidate;
}
async function duplicateKnowledgeItem(item) {
  try {
    const copy = await window.api.createKnowledgeItem({
      title: nextKnowledgeCopyTitle(item.title), type: item.type, status: knowledgeHidden(item) ? WORKFLOWS.target(KH_FLOW, 'restore') : item.status,
      summary: item.summary, content: item.content, contentFormat: item.contentFormat, tags: item.tags || [],
      companyIds: (item.companies || []).map(x => x.id), systemIds: (item.systems || []).map(x => x.id),
      projectId: item.projectId ?? null,
    });
    toast('Copy created with the same clients, systems, and tags'); await loadKnowledgeItems(copy.id);
  } catch { toast('Could not duplicate item'); }
}
async function setKnowledgeStatus(item, status) {
  try {
    const saved = await window.api.updateKnowledgeItem(item.id, { title: item.title, type: item.type, status, summary: item.summary, content: item.content, contentFormat: item.contentFormat });
    toast(status === 'ARCHIVED' ? 'Knowledge item archived' : knowledgeHidden(item) ? 'Knowledge item restored' : 'Knowledge item marked ready'); await loadKnowledgeItems(saved.id);
  } catch { toast('Could not update knowledge status'); }
}
async function deleteKnowledgeItem(item) {
  let result; try { result = await window.api.deleteKnowledgeItem(item.id); } catch { toast('Could not delete item'); return; }
  if (!result?.ok) { toast(result?.error || 'Could not delete item'); return; }
  const previous = knowledgeUndo; if (previous) window.api.purgeKnowledgeFiles(previous.oldId).catch(() => {});
  clearTimeout(knowledgeUndoTimer); knowledgeUndo = { oldId: item.id, snapshot: result.snapshot };
  knowledgeItems = knowledgeItems.filter(x => x.id !== item.id); closeKnowledgeDetail();
  const bar = document.getElementById('knowledge-undo-toast'); bar.classList.add('visible');
  knowledgeUndoTimer = setTimeout(() => { const pending = knowledgeUndo; knowledgeUndo = null; bar.classList.remove('visible'); if (pending) window.api.purgeKnowledgeFiles(pending.oldId).catch(() => {}); }, 5000);
}
async function undoDeleteKnowledgeItem() {
  if (!knowledgeUndo) return; const pending = knowledgeUndo; knowledgeUndo = null; clearTimeout(knowledgeUndoTimer);
  document.getElementById('knowledge-undo-toast').classList.remove('visible');
  try { const result = await window.api.restoreKnowledgeItem(pending.oldId, pending.snapshot); if (!result?.ok) throw new Error(); toast('Knowledge item restored'); await loadKnowledgeItems(result.item.id); }
  catch { toast('Could not restore knowledge item'); }
}
function knowledgeDocumentItem() {
  const id = Number(knowledgeDocumentItemId);
  return knowledgeCurrentItem?.id === id ? knowledgeCurrentItem : knowledgeItems.find(entry => entry.id === id);
}
// Name and version fill themselves in until the user types in them: a name that
// matches an existing document suggests that document's next version.
function refreshKnowledgeDocumentSuggestion() {
  const nameInput = document.getElementById('kh-document-name'), versionInput = document.getElementById('kh-document-version');
  const hint = document.getElementById('kh-document-match'), file = knowledgeDocumentFile, documents = knowledgeDocumentItem()?.documents;
  let family = nameInput.value.trim() ? knowledgeFindFamily(documents, nameInput.value, false) : null;
  if (!nameInput.dataset.touched && file) {
    family = knowledgeFindFamily(documents, file.name);
    nameInput.value = family ? knowledgeFamilyName(family) : knowledgeTitleFromFile(file.name);
  }
  if (!versionInput.dataset.touched) {
    versionInput.value = file ? knowledgeSuggestVersion(family, file.name)
      : family ? knowledgeNextVersion(family[0].version, family.map(x => x.version)) : '1.0';
  }
  hint.hidden = !family;
  if (family) { hint.textContent = 'New version of ' + knowledgeFamilyName(family) + ' (latest ' + formatKnowledgeVersion(family[0].version) + ')'; }
  document.getElementById('kh-document-modal-title').textContent = family ? 'Add New Version' : 'Add Document';
  document.getElementById('kh-document-note-label').textContent = family ? 'What changed' : 'Note';
}
function applyKnowledgeDocumentFile(file) {
  knowledgeDocumentFile = file || null;
  setKnowledgeFileLabel('kh-document-file-label', knowledgeDocumentFile);
  clearFieldError(document.getElementById('kh-document-drop'));
  refreshKnowledgeDocumentSuggestion();
}
function openKnowledgeDocumentModal(itemId, documentName = '', file = null) {
  knowledgeDocumentItemId = itemId; const item = knowledgeDocumentItem();
  const nameInput = document.getElementById('kh-document-name'), versionInput = document.getElementById('kh-document-version'), options = document.getElementById('kh-document-names'); options.innerHTML = '';
  [...new Set((item?.documents || []).map(document => document.name).filter(Boolean))].sort((a, b) => a.localeCompare(b)).forEach(name => { const option = document.createElement('option'); option.value = name; options.appendChild(option); });
  nameInput.value = documentName || ''; versionInput.value = ''; document.getElementById('kh-document-note').value = '';
  delete versionInput.dataset.touched;
  if (documentName) nameInput.dataset.touched = '1'; else delete nameInput.dataset.touched;
  nameInput.oninput = () => {
    if (nameInput.value.trim()) nameInput.dataset.touched = '1'; else delete nameInput.dataset.touched;
    refreshKnowledgeDocumentSuggestion();
  };
  versionInput.oninput = () => { versionInput.dataset.touched = '1'; };
  clearErrorsIn('#knowledge-document-modal'); applyKnowledgeDocumentFile(file);
  document.getElementById('knowledge-document-modal-overlay').classList.add('open');
  const focusTarget = file ? document.getElementById('kh-document-submit') : documentName ? versionInput : nameInput;
  setTimeout(() => focusTarget.focus(), 50);
}
function closeKnowledgeDocumentModal() { knowledgeDocumentItemId = null; knowledgeDocumentFile = null; document.getElementById('knowledge-document-modal-overlay').classList.remove('open'); }
function knowledgeDocumentOverlayClick(event) { if (event.target === document.getElementById('knowledge-document-modal-overlay')) closeKnowledgeDocumentModal(); }
async function submitKnowledgeDocument() {
  const itemId = knowledgeDocumentItemId, name = document.getElementById('kh-document-name').value.trim(), version = document.getElementById('kh-document-version').value.trim();
  clearErrorsIn('#knowledge-document-modal');
  if (!knowledgeDocumentFile) { markError('kh-document-drop', 'Drop or choose a file.'); return; }
  if (!name) { markError('kh-document-name'); return; } if (!version) { markError('kh-document-version'); return; }
  const changeNote = document.getElementById('kh-document-note').value.trim();
  let result; try { result = await window.api.uploadKnowledgeFile(itemId, knowledgeDocumentFile, { name, version, changeNote }); } catch { toast('Could not add document'); return; }
  if (!result?.ok) { toast(result?.error || 'Could not add document'); return; }
  closeKnowledgeDocumentModal(); toast('Document added'); await loadKnowledgeItems(itemId);
}
async function openKnowledgeAttachment(id) { const result = await window.api.openKnowledgeAttachment(id); if (!result?.ok) toast(result?.error || 'Could not open attachment'); }
async function downloadKnowledgeAttachment(id) { const result = await window.api.downloadKnowledgeAttachment(id); if (result && !result.ok && !result.canceled) toast(result.error || 'Could not save attachment'); else if (result?.ok) toast('Attachment saved'); }
async function removeKnowledgeAttachment(itemId, attachmentId) {
  let result; try { result = await window.api.removeKnowledgeAttachment(attachmentId); } catch { toast('Could not remove document'); return; }
  if (!result?.ok) { toast(result?.error || 'Could not remove document'); return; }
  await loadKnowledgeItems(itemId);
  toast('Document removed', { actionLabel: 'Undo', duration: 5000, onAction: async () => { const restored = await window.api.restoreKnowledgeAttachment(itemId, result.removedFile); if (restored?.ok) await loadKnowledgeItems(itemId); toast(restored?.ok ? 'Document restored' : 'Could not restore document'); }, onExpire: () => window.api.purgeKnowledgeAttachment(itemId, result.removedFile.path).catch(() => {}) });
}
