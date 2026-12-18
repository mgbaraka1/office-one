// Migration 082 — Company Infrastructure: the company's own access details
// (VPNs, jump servers, consoles, VMs), kept on an Internal page.
//
//   infrastructure_entries   one row per access entry, per account
//     name      required
//     type      an INFRA_TYPE lookup CODE, or '' for none (text, like
//               company_documents.category — LOOKUP_TEXT_REFERENCES counts it)
//     host      address, IP or URL
//     username
//     password  encrypted at rest exactly like the client_* credentials
//               (`enc:v1:`, see CREDENTIAL_COLUMNS in db.js). This migration
//               creates the table empty, so it never writes a secret itself.
//     notes
//     deleted_at  stamped by delete, cleared by undo, purged at the next boot
//   INFRA_TYPE               a new lookup category, seeded with a starter set
//
// A new table with no triggers; nothing existing is altered. Idempotent:
// IF NOT EXISTS and a seed check.
const TYPE_SEED = [
  ['VPN', 'VPN', 'VPN'],
  ['SERVER', 'Server', 'خادم'],
  ['CONSOLE', 'Admin Console', 'لوحة الإدارة'],
  ['VM', 'Virtual Machine', 'جهاز افتراضي'],
  ['NETWORK', 'Network Device', 'جهاز شبكة'],
  ['CLOUD', 'Cloud Service', 'خدمة سحابية'],
  ['OTHER', 'Other', 'أخرى'],
];

module.exports = {
  version: 82,
  name: 'company_infrastructure',
  destructive: false,
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS infrastructure_entries (
        id          INTEGER PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(id),
        name        TEXT NOT NULL CHECK(length(trim(name)) > 0),
        type        TEXT NOT NULL DEFAULT '',
        host        TEXT NOT NULL DEFAULT '',
        username    TEXT NOT NULL DEFAULT '',
        password    TEXT NOT NULL DEFAULT '',
        notes       TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        deleted_at  TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_infrastructure_entries_user ON infrastructure_entries(user_id, deleted_at);
    `);

    const now = new Date().toISOString();
    const seedExists = db.prepare("SELECT 1 FROM lookup_codes WHERE category = 'INFRA_TYPE' AND code = ?");
    const seedIns = db.prepare(
      `INSERT INTO lookup_codes(category, code, label, name_en, name_ar, sort_order, is_active, created_at)
       VALUES('INFRA_TYPE', ?, ?, ?, ?, ?, 1, ?)`
    );
    TYPE_SEED.forEach(([code, en, ar], i) => { if (!seedExists.get(code)) seedIns.run(code, en, en, ar, i, now); });

    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error('foreign_key_check failed: ' + JSON.stringify(violations));
  },
};
