// Journal des actions critiques. À appeler dans la même transaction que l'action : l'une n'existe pas sans l'autre.
import crypto from 'node:crypto';
import { config } from './config.js';
import { all, one, transaction } from './db.js';

// Le journal est définitif : il dit que ces champs ont changé, sans garder leur contenu.
const HIDDEN = new Set(['password_hash', 'phone', 'confession', 'confession_other', 'province', 'city', 'commune', 'quarter', 'street', 'house_number', 'landmark', 'secret']);
const plain = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Ne garde que les champs différents. */
export function diff(before, after) {
  const b = {}, a = {};
  for (const k of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    const x = plain(before?.[k]), y = plain(after?.[k]);
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    if (before) b[k] = HIDDEN.has(k) ? '(masqué)' : x;
    if (after) a[k] = HIDDEN.has(k) ? '(masqué)' : y;
  }
  return [before ? b : null, after ? a : null];
}

const FIELDS = ['actor_id', 'role', 'action', 'target_type', 'target_id', 'before_diff', 'after_diff', 'ip', 'timestamp'];
const chain = (previous, row) => crypto.createHmac('sha256', config.secret)
  .update(JSON.stringify([previous, ...FIELDS.map((f) => (f === 'timestamp' ? row[f].toISOString() : row[f]))])).digest('hex');

/** req.actor est la vraie personne, même pendant « Voir en tant que ». */
export async function audit(tx, req, action, [type, id = ''], before = null, after = null) {
  const actor = req.actor ?? null;
  const [b, a] = diff(before, after);
  const row = {
    actor_id: actor?.id ?? null, role: actor ? (actor.role === 'admin' ? `admin:${actor.role_name ?? 'sans rôle'}` : actor.role) : 'systeme',
    action, target_type: type, target_id: String(id), before_diff: b && JSON.stringify(b), after_diff: a && JSON.stringify(a),
    ip: req.ip ?? '', timestamp: new Date(Math.floor(Date.now() / 1000) * 1000),
  };
  const [[head]] = await tx.query('SELECT hash FROM audit_head WHERE id = 1 FOR UPDATE');
  row.hash = chain(head.hash, row);
  const [result] = await tx.query('INSERT INTO audit_log SET ?', [row]);
  await tx.query('UPDATE audit_head SET last_id = ?, hash = ? WHERE id = 1', [result.insertId, row.hash]);
}
export const auditNow = (req, ...args) => transaction((tx) => audit(tx, req, ...args));

/** Recalcule toutes les empreintes ; renvoie le numéro de la première trace altérée, ou null. */
export async function brokenTrace() {
  let previous = '', last = 0;
  for (;;) {
    const rows = await all('SELECT * FROM audit_log WHERE id > ? ORDER BY id LIMIT 1000', [last]);
    for (const row of rows) {
      if (chain(previous, row) !== row.hash) return row.id;
      previous = row.hash;
      last = row.id;
    }
    if (rows.length < 1000) break;
  }
  const head = await one('SELECT * FROM audit_head WHERE id = 1');
  return head.hash === previous ? null : head.last_id;
}
