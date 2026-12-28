// Lecture seule, pour d'autres services : Authorization: Bearer <clé>. Pas de cookie, donc pas de CSRF.
import crypto from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { all, one, run } from './db.js';

export const SCOPES = { 'lessons.read': 'Lire la liste des leçons publiées', 'stats.read': 'Lire les statistiques du site' };
export const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');
export const newKey = () => `dw_${crypto.randomBytes(32).toString('base64url')}`;

export const api = Router();
api.use(rateLimit({ windowMs: 60e3, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, handler: (req, res) => res.status(429).json({ error: 'Trop de demandes.' }) }));

const scope = (name) => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const key = /^Bearer (dw_[\w-]{43})$/.exec(req.get('authorization') ?? '')?.[1];
  const hash = key && hashKey(key);
  const row = hash && await one('SELECT id, scopes FROM api_keys WHERE revoked_at IS NULL AND (key_hash = ? OR (old_hash = ? AND old_until > UTC_TIMESTAMP()))', [hash, hash]);
  if (!row) return res.status(401).json({ error: 'Clé absente ou refusée.' });
  if (!row.scopes.split(',').includes(name)) return res.status(403).json({ error: "Cette clé n'a pas ce droit." });
  await run('UPDATE api_keys SET last_used_at = UTC_TIMESTAMP() WHERE id = ?', [row.id]);
  next();
};

api.get('/lecons', scope('lessons.read'), async (req, res) => {
  const page = Math.min(1000, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
  res.json({ page, lecons: await all('SELECT number AS numero, title AS titre, slug AS adresse, key_verse_ref AS verset FROM lessons WHERE published = 1 AND deleted_at IS NULL ORDER BY number LIMIT 50 OFFSET ?', [(page - 1) * 50]) });
});
api.get('/statistiques', scope('stats.read'), async (req, res) => res.json(await one(`SELECT (SELECT COUNT(*) FROM users WHERE role = 'user') AS eleves,
  (SELECT COUNT(*) FROM lessons WHERE published = 1 AND deleted_at IS NULL) AS lecons, (SELECT COUNT(*) FROM submissions WHERE status <> 'en_cours') AS lecons_envoyees`)));
api.use((req, res) => res.status(404).json({ error: "Cette adresse n'existe pas." }));
api.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Erreur interne.' }); });
