// ══ COMPANY INFRASTRUCTURE — the company's own access details ══════════════
// VPNs, jump servers, admin consoles, VMs (migration 082). One row per entry,
// grouped under its INFRA_TYPE like Templates. Passwords are encrypted at rest
// by db.js and shown through the Clients page's buildClientSecretControl():
// masked, revealed for 15 s, copied with a 30 s clipboard clear, and reported
// as unreadable (never shown) when this machine holds the wrong key.
// Delete is a soft delete with a 5 s Undo toast; the purge runs when it lapses.
let infraEntries = [];
let infraLoaded = false;
let infraFilter = '';
let infraType = null;            // type chip: null = All, '' = no type
let infraEditId = null;          // null = create mode in the modal

function initInfrastructureModule() {
  if (!infraLoaded) loadInfrastructureList();
  else renderInfrastructureList();
}

async function loadInfrastructureList() {
  const grid = document.getElementById('infra-grid');
  if (!grid.childElementCount) { grid.style.display = ''; showSkeleton(grid, 'cards', 3); }
  let list;
  try { list = await window.api.listInfrastructure(); }
  catch { toast('Could not load infrastructure entries'); return; }
  infraEntries = Array.isArray(list) ? list : [];
  infraLoaded = true;
  renderInfrastructureList();
}

function applyInfrastructureFilter() {
  infraFilter = (document.getElementById('infra-filter').value || '').toLowerCase().trim();
  renderInfrastructureList();
}

function renderInfrastructureList() {
  const grid  = document.getElementById('infra-grid');
  const chips = document.getElementById('infra-chips');
  const empty = document.getElementById('infra-empty-state');
  grid.innerHTML = '';
  chips.innerHTML = '';

  if (infraEntries.length === 0) {
    grid.style.display = 'none';
    chips.hidden = true;
    empty.hidden = false;
    empty.querySelector('p').innerHTML = 'No entries yet — click <strong>+ New Entry</strong> to save an access detail';
    return;
  }

  // Search never looks at passwords.
  const searched = infraEntries.filter(e => textMatch(
    [e.name, lkLabel('INFRA_TYPE', e.type), e.host, e.username, e.notes], infraFilter));

  const order = lkOptions('INFRA_TYPE', true).map(o => o.code);
  const groups = new Map();
  searched.forEach(e => {
    const code = e.type || '';
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(e);
  });
  const rank = code => code === '' ? Infinity : (order.indexOf(code) + 1 || order.length + 1);
  const codes = [...groups.keys()].sort((a, b) => rank(a) - rank(b));
  const typeName = code => code ? lkLabel('INFRA_TYPE', code) : 'No type';
  if (infraType !== null && !groups.has(infraType)) infraType = null;

  chips.hidden = codes.length < 2;
  const chip = (code, label, n) => {
    const b = pjMk('button', 'pfm-chip' + (infraType === code ? ' active' : ''));
    b.type = 'button';
    b.appendChild(pjMk('span', '', label));
    b.appendChild(pjMk('span', 'pfm-chip-count', String(n)));
    b.addEventListener('click', () => { infraType = code; renderInfrastructureList(); });
    chips.appendChild(b);
  };
  chip(null, 'All', searched.length);
  codes.forEach(code => chip(code, typeName(code), groups.get(code).length));

  if (searched.length === 0) {
    grid.style.display = 'none';
    empty.hidden = false;
    empty.querySelector('p').textContent = 'No entries match your search';
    return;
  }
  grid.style.display = '';
  empty.hidden = true;
  // One grid of cards, ordered by type then name; the chips do the grouping.
  codes.filter(code => infraType === null || code === infraType)
    .forEach(code => groups.get(code).forEach(e => grid.appendChild(buildInfrastructureCard(e))));
}

// Each type gets its own icon; an unknown or missing type gets the wrench.
const INFRA_TYPE_ICONS = {
  VPN: 'lock', SERVER: 'server', CONSOLE: 'layout-dashboard', VM: 'layers',
  NETWORK: 'share-2', CLOUD: 'orbit', OTHER: 'wrench',
};

// A card: a dark header in the login screen's look (type icon, name, type,
// ⋯ menu) over the access details laid out as read-only fields, each with its
// own copy button. Notes sit at the foot.
function buildInfrastructureCard(entry) {
  const card = pjMk('article', 'infra-card');
  card.dataset.infraId = entry.id;
  card.dataset.type = entry.type || 'NONE';

  const head = pjMk('header', 'infra-head');
  head.insertAdjacentHTML('beforeend',
    '<span class="infra-head-bg" aria-hidden="true"><svg class="infra-rings" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="96"/><circle cx="100" cy="100" r="64"/><circle cx="100" cy="100" r="34"/></svg></span>');
  const iconTile = pjMk('span', 'infra-icon');
  iconTile.innerHTML = ic(INFRA_TYPE_ICONS[entry.type] || 'wrench');
  head.appendChild(iconTile);
  const titles = pjMk('div', 'infra-titles');
  const nameEl = pjMk('h3', 'infra-name', entry.name);
  nameEl.dataset.userContent = ''; nameEl.dir = 'auto';
  titles.appendChild(nameEl);
  titles.appendChild(pjMk('span', 'infra-type-pill', entry.type ? lkLabel('INFRA_TYPE', entry.type) : 'No type'));
  head.appendChild(titles);
  const actions = pjMk('div', 'infra-actions');
  actions.appendChild(buildKnowledgeOverflow([
    { label: 'Edit', run: () => openInfrastructureModal(entry) },
    { label: 'Delete', danger: true, run: () =>
      showDeleteConfirm(actions, () => deleteInfrastructureEntry(entry.id), () => renderInfrastructureList()) },
  ]));
  head.appendChild(actions);
  card.appendChild(head);

  const body = pjMk('div', 'infra-body');
  if (entry.host) body.appendChild(buildInfrastructureField('Address', entry.host, 'compass'));
  body.appendChild(buildInfrastructureField('Username', entry.username, 'user'));
  body.appendChild(buildInfrastructurePasswordField(entry));
  card.appendChild(body);

  if (entry.notes) {
    const notes = pjMk('p', 'infra-notes', entry.notes);
    notes.dataset.userContent = ''; notes.dir = 'auto';
    card.appendChild(notes);
  }
  return card;
}

// A labelled read-only value with a copy button; '—' when empty.
function buildInfrastructureField(label, value, iconName) {
  const field = pjMk('div', 'infra-field');
  field.appendChild(pjMk('span', 'infra-field-label', label));
  const box = pjMk('div', 'infra-field-box' + (value ? '' : ' is-empty'));
  box.insertAdjacentHTML('beforeend', ic(iconName, 'infra-field-ic'));
  const text = pjMk('span', 'infra-field-value', value || '—');
  if (value) { text.dataset.userContent = ''; text.dir = 'auto'; }
  box.appendChild(text);
  if (value) box.appendChild(infraIconButton('copy', `Copy ${label.toLowerCase()}`, () => copyClientFieldValue(value, label)));
  field.appendChild(box);
  return field;
}

// The password field: masked, revealed for 15 s, copied through main with a
// 30 s clipboard clear (same behaviour as buildClientSecretControl). A value
// this machine cannot open is said so, with nothing to reveal or copy.
function buildInfrastructurePasswordField(entry) {
  const field = pjMk('div', 'infra-field');
  field.appendChild(pjMk('span', 'infra-field-label', 'Password'));
  const box = pjMk('div', 'infra-field-box is-secret');
  box.insertAdjacentHTML('beforeend', ic('lock', 'infra-field-ic'));
  if (entry.passwordUnreadable) {
    box.classList.add('is-locked');
    const warn = pjMk('span', 'infra-field-value', 'Cannot be read on this device');
    warn.title = 'This password was saved by a different Windows account or on a different computer. The stored value is intact — restore the backup with its passphrase, or type a new one to replace it.';
    box.appendChild(warn);
  } else if (!entry.password) {
    box.classList.add('is-empty');
    box.appendChild(pjMk('span', 'infra-field-value', 'Not set'));
    box.appendChild(infraIconButton('pencil', 'Add password', () => openInfrastructureModal(entry)));
  } else {
    const MASK = '••••••••••';
    const text = pjMk('span', 'infra-field-value', MASK);
    let timer = null;
    const reveal = infraIconButton('eye', 'Show password for 15 seconds', () => {
      clearTimeout(timer);
      const show = text.textContent === MASK;
      text.textContent = show ? entry.password : MASK;
      text.dir = show ? 'ltr' : '';
      reveal.setAttribute('aria-pressed', String(show));
      reveal.innerHTML = ic(show ? 'eye-off' : 'eye');
      if (show) timer = setTimeout(() => {
        text.textContent = MASK; text.dir = '';
        reveal.setAttribute('aria-pressed', 'false'); reveal.innerHTML = ic('eye');
      }, 15_000);
    });
    reveal.classList.add('cl-pw-toggle');
    reveal.setAttribute('aria-pressed', 'false');
    box.appendChild(text);
    box.appendChild(reveal);
    box.appendChild(infraIconButton('copy', 'Copy password (clipboard clears in 30 seconds)', async () => {
      try {
        const result = await window.api.copySecret(entry.password);
        toast(result?.ok ? 'Password copied — clipboard clears in 30 seconds' : 'Could not copy password');
      } catch { toast('Could not copy password'); }
    }));
  }
  field.appendChild(box);
  return field;
}

function infraIconButton(iconName, title, onClick) {
  const b = pjMk('button', 'infra-icon-btn');
  b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
  b.innerHTML = ic(iconName);
  b.addEventListener('click', onClick);
  return b;
}

function populateInfrastructureTypeSelect(currentVal) {
  const el = document.getElementById('infra-type');
  el.innerHTML = '';
  const none = document.createElement('option');
  none.value = ''; none.textContent = '— No type —';
  el.appendChild(none);
  lkOptions('INFRA_TYPE').forEach(opt => {
    const o = document.createElement('option');
    o.dataset.userContent = ''; o.value = opt.code; o.textContent = lookupDisplayName(opt);
    if (opt.code === currentVal) o.selected = true;
    el.appendChild(o);
  });
  if (!currentVal) none.selected = true;
}

function openInfrastructureModal(entry) {
  infraEditId = entry ? entry.id : null;
  document.getElementById('infra-modal-title').textContent = entry ? 'Edit Entry' : 'New Entry';
  document.getElementById('infra-modal-submit').textContent = entry ? 'Save Changes' : 'Save Entry';
  document.getElementById('infra-name').value = entry ? entry.name : '';
  document.getElementById('infra-host').value = entry ? entry.host : '';
  document.getElementById('infra-username').value = entry ? entry.username : '';
  const pw = document.getElementById('infra-password');
  pw.value = entry ? entry.password : '';
  pw.type = 'password';
  document.getElementById('infra-password-toggle').setAttribute('aria-pressed', 'false');
  // An unreadable password is kept unless a new one is typed (db.js nextCredentialValue).
  pw.placeholder = entry && entry.passwordUnreadable ? 'Cannot be read on this device — type a new one to replace it' : '';
  document.getElementById('infra-notes').value = entry ? entry.notes : '';
  populateInfrastructureTypeSelect(entry ? entry.type : '');

  clearErrorsIn('#infra-modal');
  document.getElementById('infra-modal-overlay').classList.add('open');
  setTimeout(() => document.getElementById('infra-name').focus(), 80);
}
function closeInfrastructureModal() {
  document.getElementById('infra-modal-overlay').classList.remove('open');
  document.getElementById('infra-password').value = '';   // don't leave a secret in the hidden form
  infraEditId = null;
}
function infrastructureOverlayClick(e) {
  if (e.target === document.getElementById('infra-modal-overlay')) closeInfrastructureModal();
}
function toggleInfrastructurePasswordField() {
  const pw = document.getElementById('infra-password');
  const show = pw.type === 'password';
  pw.type = show ? 'text' : 'password';
  document.getElementById('infra-password-toggle').setAttribute('aria-pressed', String(show));
}

async function submitInfrastructureModal() {
  clearErrorsIn('#infra-modal');
  const name = document.getElementById('infra-name').value.trim();
  if (!name) { markError('infra-name'); return; }
  const data = {
    name,
    type:     document.getElementById('infra-type').value || '',
    host:     document.getElementById('infra-host').value.trim(),
    username: document.getElementById('infra-username').value.trim(),
    password: document.getElementById('infra-password').value,
    notes:    document.getElementById('infra-notes').value.trim(),
  };
  const editing = infraEditId != null;
  let res;
  try {
    res = editing ? await window.api.updateInfrastructureEntry(infraEditId, data)
                  : await window.api.createInfrastructureEntry(data);
  } catch { toast('Could not save the entry'); return; }
  if (!res || !res.ok) { toast(res?.error || 'Could not save the entry'); return; }
  closeInfrastructureModal();
  toast(editing ? 'Entry saved' : 'Entry added');
  await loadInfrastructureList();
}

// ── Delete + undo (soft delete; purged when the 5 s window lapses) ──
async function deleteInfrastructureEntry(id) {
  let res;
  try { res = await window.api.deleteInfrastructureEntry(id); }
  catch { res = null; }
  if (!res || !res.ok) { toast(res?.error || 'Could not delete the entry'); renderInfrastructureList(); return; }
  infraEntries = infraEntries.filter(e => e.id !== id);
  renderInfrastructureList();
  toast('Entry deleted', {
    actionLabel: 'Undo', duration: 5000,
    onAction: async () => {
      let restored;
      try { restored = await window.api.restoreInfrastructureEntry(id); } catch { restored = null; }
      toast(restored?.ok ? 'Entry restored' : (restored?.error || 'Could not restore the entry'));
      await loadInfrastructureList();
    },
    onExpire: () => window.api.purgeInfrastructureEntry(id).catch(() => {}),
  });
}
