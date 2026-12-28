// Tableau de bord, coordonnées, paramètres, clés, webhooks et journal.
import crypto from 'node:crypto';
import { hashKey, newKey, SCOPES } from '../../api.js';
import { audit, brokenTrace } from '../../audit.js';
import { CONTACT_FIELDS } from '../../constants.js';
import { MARK_COLUMNS, withMarks } from '../../correction.js';
import { all, one, transaction } from '../../db.js';
import { can } from '../../permissions.js';
import { stepUp } from '../../security.js';
import { loadSettings, readSettings, saveSettings, SETTINGS } from '../../settings.js';
import { text } from '../../validation.js';
import { badUrl, deliverDue, enqueue, EVENTS, seal } from '../../webhooks.js';
import { again, confirmed, like, missing, paging, route } from './kit.js';

route('get', '/', 'staff', async (req, res) => {
  const seesUsers = can(req.user, 'users.view'), seesWorks = can(req.user, 'works.manage');
  const [stats, confessions, recent, pending] = await Promise.all([
    one(`SELECT (SELECT COUNT(*) FROM users WHERE role = 'user') AS users,
      (SELECT COUNT(*) FROM users WHERE role = 'user' AND created_at > UTC_TIMESTAMP() - INTERVAL 30 DAY) AS new_users,
      (SELECT COUNT(*) FROM lessons WHERE published = 1 AND deleted_at IS NULL) AS published, (SELECT COUNT(*) FROM lessons WHERE deleted_at IS NULL) AS lessons,
      (SELECT COUNT(*) FROM submissions WHERE status = 'en_cours') AS ongoing,
      (SELECT COUNT(*) FROM submissions WHERE status <> 'en_cours') AS reviewed`),
    seesUsers ? all("SELECT confession AS label, COUNT(*) AS n FROM users WHERE role = 'user' GROUP BY confession ORDER BY n DESC, label") : null,
    seesUsers ? all("SELECT id, first_name, last_name, city, confession, created_at FROM users WHERE role = 'user' ORDER BY created_at DESC, id DESC LIMIT 6") : null,
    seesWorks ? all(`SELECT s.id, s.submitted_at, s.status, u.first_name, u.last_name, l.number, l.title, ${MARK_COLUMNS} FROM submissions s
      JOIN users u ON u.id = s.user_id JOIN lessons l ON l.id = s.lesson_id WHERE s.status <> 'en_cours' ORDER BY s.submitted_at DESC LIMIT 6`).then(withMarks) : null,
  ]);
  res.page('admin/dashboard', { title: 'Tableau de bord', stats, confessions, recent, pending });
});

// ---- Coordonnées de l'église
route('get', '/coordonnees', 'settings.contact', (req, res) => res.page('admin/contact', { title: "Coordonnées de l'église" }));
route('post', '/coordonnees', 'settings.contact', async (req, res) => {
  const values = Object.fromEntries(Object.keys(CONTACT_FIELDS).map((name) => [name, text(req.body[name]).slice(0, 500)]));
  await transaction(async (tx) => {
    const { saved } = await loadSettings(tx);
    await saveSettings(tx, values);
    await audit(tx, req, 'settings.contact', ['settings', 'contact'], Object.fromEntries(Object.keys(values).map((k) => [k, saved[k] ?? ''])), values);
  });
  res.redirect('/admin/coordonnees?ok=coordonnees');
});

// ---- Paramètres
const settingsPage = (res, values, errors = {}, error = null) => res.page('admin/settings', { title: 'Paramètres', SETTINGS, values, errors, error });
route('get', '/parametres', 'super', (req, res) => settingsPage(res, req.settings));
route('post', '/parametres', 'super', async (req, res) => {
  const { values, errors } = readSettings(req.body);
  const wrong = await stepUp(req);
  if (wrong || Object.keys(errors).length) return settingsPage(res.status(422), values, errors, wrong ?? 'Certaines valeurs sont à corriger.');
  await transaction(async (tx) => {
    const { settings } = await loadSettings(tx);
    await saveSettings(tx, values);
    await audit(tx, req, 'settings.update', ['settings', 'site'], settings, values);
  });
  res.redirect('/admin/parametres?ok=parametres');
});

// ---- Clés d'accès
const secretPage = (res, data) => res.page('admin/secret', { title: data.heading, ...data });
const findKey = async (id) => {
  const k = await one('SELECT * FROM api_keys WHERE id = ? AND revoked_at IS NULL', [id]);
  if (!k) throw missing('Cette clé');
  return k;
};
const checked = (req, options) => Object.keys(options).filter((o) => req.body[`o:${o}`] === '1');

route('get', '/cles', 'super', async (req, res) => {
  const { n } = await one('SELECT COUNT(*) AS n FROM api_keys');
  const paged = paging(req, n);
  const keys = await all('SELECT id, name, hint, scopes, last_used_at, revoked_at, old_until, created_at FROM api_keys ORDER BY revoked_at IS NOT NULL, id DESC LIMIT ? OFFSET ?', [paged.size, paged.offset]);
  res.page('admin/keys', { title: 'Clés d’accès', keys, paged, SCOPES });
});

confirmed('/cles/nouvelle', 'super', () => ({
  heading: 'Nouvelle clé d’accès', button: 'Créer la clé', back: '/admin/cles', danger: false,
  detail: 'Une clé permet à un autre service de lire des informations du site, sans jamais rien modifier.',
  fields: [{ name: 'name', label: 'Nom du service', maxlength: 80 }, { name: 'scopes', label: 'Ce que la clé peut lire', checks: SCOPES }],
}), async (req, res) => {
  const name = text(req.body.name).slice(0, 80), scopes = checked(req, SCOPES);
  if (!name) throw again('Donnez un nom à la clé.');
  if (!scopes.length) throw again('Cochez au moins un droit.');
  const key = newKey();
  await transaction(async (tx) => {
    const [result] = await tx.query('INSERT INTO api_keys (name, hint, key_hash, scopes) VALUES (?, ?, ?, ?)', [name, key.slice(-4), hashKey(key), scopes.join(',')]);
    await audit(tx, req, 'key.create', ['api_key', result.insertId], null, { name, scopes });
  });
  secretPage(res, { heading: 'Clé créée', secret: key, back: '/admin/cles' });
});

const GRACE = { 0: 'Tout de suite', 24: 'Dans 24 heures', 168: 'Dans 7 jours' };
confirmed('/cles/:id/renouveler', 'super', async (req) => {
  const k = await findKey(req.params.id);
  return {
    heading: `Renouveler la clé « ${k.name} » ?`, button: 'Créer la nouvelle clé', back: '/admin/cles', danger: false,
    detail: 'Une nouvelle clé sera créée. Choisissez quand l’ancienne cessera de marcher, pour avoir le temps de la remplacer.',
    fields: [{ name: 'grace', label: 'Arrêter l’ancienne clé', options: GRACE }], values: { grace: '24' },
  };
}, async (req, res) => {
  const hours = String(req.body.grace);
  if (!Object.hasOwn(GRACE, hours)) throw again('Choisissez un délai.');
  const key = newKey();
  await transaction(async (tx) => {
    const [[k]] = await tx.query('SELECT * FROM api_keys WHERE id = ? AND revoked_at IS NULL FOR UPDATE', [req.params.id]);
    if (!k) throw missing('Cette clé');
    await tx.query('UPDATE api_keys SET old_hash = ?, old_until = IF(? = 0, NULL, UTC_TIMESTAMP() + INTERVAL ? HOUR), key_hash = ?, hint = ? WHERE id = ?',
      [hours === '0' ? null : k.key_hash, Number(hours), Number(hours), hashKey(key), key.slice(-4), k.id]);
    await audit(tx, req, 'key.rotate', ['api_key', k.id], { hint: k.hint }, { hint: key.slice(-4), arret_ancienne_heures: Number(hours) });
  });
  secretPage(res, { heading: 'Clé renouvelée', secret: key, back: '/admin/cles' });
});

confirmed('/cles/:id/revoquer', 'super', async (req) => {
  const k = await findKey(req.params.id);
  return { heading: `Révoquer la clé « ${k.name} » ?`, button: 'Révoquer la clé', back: '/admin/cles', detail: 'Le service qui l’utilise perdra l’accès tout de suite. Une clé révoquée ne peut pas être réactivée.' };
}, async (req, res) => {
  await transaction(async (tx) => {
    const [result] = await tx.query('UPDATE api_keys SET revoked_at = UTC_TIMESTAMP(), old_hash = NULL, old_until = NULL WHERE id = ? AND revoked_at IS NULL', [req.params.id]);
    if (!result.affectedRows) throw missing('Cette clé');
    await audit(tx, req, 'key.revoke', ['api_key', req.params.id], { active: 1 }, { active: 0 });
  });
  res.redirect('/admin/cles?ok=cle');
});

// ---- Webhooks
const HOOK = 'Ce webhook';
const findHook = async (id) => {
  const w = await one('SELECT id, name, url, events, active, created_at FROM webhooks WHERE id = ?', [id]);
  if (!w) throw missing(HOOK);
  return w;
};
const newSecret = () => `whs_${crypto.randomBytes(32).toString('base64url')}`;

route('get', '/webhooks', 'super', async (req, res) => {
  const { n } = await one('SELECT COUNT(*) AS n FROM webhooks');
  const paged = paging(req, n);
  const hooks = await all(`SELECT w.id, w.name, w.url, w.events, w.active, (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'echec') AS failed
    FROM webhooks w ORDER BY w.id DESC LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/webhooks', { title: 'Webhooks', hooks, paged, EVENTS });
});

confirmed('/webhooks/nouveau', 'super', () => ({
  heading: 'Nouveau webhook', button: 'Créer le webhook', back: '/admin/webhooks', danger: false,
  detail: 'Le site enverra un message signé à cette adresse à chaque événement choisi. Il ne contient que des numéros, jamais de nom ni d’adresse.',
  fields: [{ name: 'name', label: 'Nom', maxlength: 80 }, { name: 'url', label: 'Adresse', maxlength: 300, hint: 'Exemple : https://exemple.org/reception' }, { name: 'events', label: 'Événements', checks: EVENTS }],
}), async (req, res) => {
  const name = text(req.body.name).slice(0, 80), url = text(req.body.url), events = checked(req, EVENTS);
  if (!name) throw again('Donnez un nom au webhook.');
  const problem = url.length > 300 ? 'Cette adresse est trop longue.' : badUrl(url);
  if (problem) throw again(problem);
  if (!events.length) throw again('Cochez au moins un événement.');
  const secret = newSecret();
  await transaction(async (tx) => {
    const [result] = await tx.query('INSERT INTO webhooks (name, url, secret_box, events) VALUES (?, ?, ?, ?)', [name, url, seal(secret), events.join(',')]);
    await audit(tx, req, 'webhook.create', ['webhook', result.insertId], null, { name, url, events });
  });
  secretPage(res, { heading: 'Webhook créé', secret, back: '/admin/webhooks' });
});

route('get', '/webhooks/:id', 'super', async (req, res) => {
  const hook = await findHook(req.params.id);
  const { n } = await one('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id = ?', [hook.id]);
  const paged = paging(req, n);
  const deliveries = await all('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [hook.id, paged.size, paged.offset]);
  res.page('admin/webhook', { title: hook.name, hook, deliveries, paged, EVENTS });
});

route('post', '/webhooks/:id/activation', 'super', async (req, res) => {
  await transaction(async (tx) => {
    const [[w]] = await tx.query('SELECT id, active FROM webhooks WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!w) throw missing(HOOK);
    await tx.query('UPDATE webhooks SET active = ? WHERE id = ?', [1 - w.active, w.id]);
    await audit(tx, req, 'webhook.update', ['webhook', w.id], { active: w.active }, { active: 1 - w.active });
  });
  res.redirect(`/admin/webhooks/${req.params.id}?ok=webhook`);
});

route('post', '/webhooks/:id/essai', 'super', async (req, res) => {
  const hook = await findHook(req.params.id);
  await enqueue([hook.id], 'test', {});
  await deliverDue();
  res.redirect(`/admin/webhooks/${hook.id}?ok=essai`);
});

confirmed('/webhooks/:id/renouveler', 'super', async (req) => {
  const w = await findHook(req.params.id);
  return { heading: `Renouveler le secret de « ${w.name} » ?`, button: 'Créer le nouveau secret', back: `/admin/webhooks/${w.id}`, detail: 'Les prochains messages seront signés avec le nouveau secret. Le service qui les reçoit doit être mis à jour en même temps.' };
}, async (req, res) => {
  const secret = newSecret();
  await transaction(async (tx) => {
    const [result] = await tx.query('UPDATE webhooks SET secret_box = ? WHERE id = ?', [seal(secret), req.params.id]);
    if (!result.affectedRows) throw missing(HOOK);
    await audit(tx, req, 'webhook.rotate', ['webhook', req.params.id], { secret: 'ancien' }, { secret: 'nouveau' });
  });
  secretPage(res, { heading: 'Secret renouvelé', secret, back: `/admin/webhooks/${req.params.id}` });
});

confirmed('/webhooks/:id/supprimer', 'super', async (req) => {
  const w = await findHook(req.params.id);
  return { heading: `Supprimer le webhook « ${w.name} » ?`, button: 'Supprimer le webhook', back: `/admin/webhooks/${w.id}`, detail: 'Plus aucun message ne sera envoyé, et la liste de ses envois sera effacée.' };
}, async (req, res) => {
  await transaction(async (tx) => {
    const [[w]] = await tx.query('SELECT id, name, url, events FROM webhooks WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!w) throw missing(HOOK);
    await tx.query('DELETE FROM webhooks WHERE id = ?', [w.id]);
    await audit(tx, req, 'webhook.delete', ['webhook', w.id], w, null);
  });
  res.redirect('/admin/webhooks?ok=webhook');
});

// ---- Journal
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : '');
route('get', '/journal', 'audit.view', async (req, res) => {
  const f = { action: text(req.query.action).slice(0, 60), auteur: text(req.query.auteur).slice(0, 100), cible: text(req.query.cible).slice(0, 60), du: date(text(req.query.du)), au: date(text(req.query.au)) };
  const where = ['1 = 1'], params = [];
  const add = (sql, ...v) => { where.push(sql); params.push(...v); };
  if (f.action) add('a.action = ?', f.action);
  if (f.auteur) add("(CONCAT_WS(' ', u.first_name, u.last_name, u.email) LIKE ? OR a.actor_id = ?)", like(f.auteur), Number(f.auteur) || 0);
  if (f.cible) add("CONCAT(a.target_type, ' ', a.target_id) LIKE ?", like(f.cible));
  if (f.du) add('a.`timestamp` >= ?', f.du);
  if (f.au) add('a.`timestamp` < ? + INTERVAL 1 DAY', f.au);
  const from = `FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${where.join(' AND ')}`;
  const { n } = await one(`SELECT COUNT(*) AS n ${from}`, params);
  const paged = paging(req, n);
  const [traces, actions] = await Promise.all([
    all(`SELECT a.*, u.first_name, u.last_name ${from} ORDER BY a.id DESC LIMIT ? OFFSET ?`, [...params, paged.size, paged.offset]),
    all('SELECT DISTINCT action FROM audit_log ORDER BY action'),
  ]);
  const check = req.query.verifier === '1' ? { broken: await brokenTrace() } : null;
  res.page('admin/journal', { title: 'Journal', traces, actions: actions.map((a) => a.action), filter: f, query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)), paged, check });
});
