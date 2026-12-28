import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { audit, auditNow } from './audit.js';
import { all, one, run, transaction } from './db.js';
import { can, isStaff } from './permissions.js';
import { loadSettings } from './settings.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const COOKIE = 'dw_session';
const CSRF_COOKIE = 'dw_csrf';

// ---- Mots de passe
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

// Empreinte factice : même durée de réponse que l'adresse existe ou non.
const dummy = await hashPassword(crypto.randomBytes(16).toString('hex'));

export async function verifyPassword(password, stored) {
  const [, salt, key] = (stored || dummy).split('$');
  const expected = Buffer.from(key, 'base64');
  const actual = await scrypt(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), 32, SCRYPT);
  return crypto.timingSafeEqual(expected, actual) && Boolean(stored);
}

// ---- Cookies
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.production, path: '/' };

function readCookies(req) {
  const jar = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return jar;
}

// ---- Sessions (seule l'empreinte du jeton est stockée en base)
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

/** Condition SQL d'un compte utilisable : ni banni, ni suspendu. */
export const USABLE = '(u.active = 1 AND (u.suspended_until IS NULL OR u.suspended_until <= UTC_TIMESTAMP()))';

export async function openSession(req, res, userId) {
  await closeSession(req, res);
  const { role } = await one('SELECT role FROM users WHERE id = ?', [userId]);
  const hours = isStaff({ role }) ? req.settings.staff_session_hours : req.settings.session_days * 24;
  const token = crypto.randomBytes(32).toString('base64url');
  await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL ? HOUR)',
    [sha256(token), userId, hours]);
  await run('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [userId]);
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: hours * 36e5 });
}

export async function closeSession(req, res) {
  const token = readCookies(req)[COOKIE];
  if (token) await run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.clearCookie(COOKIE, cookieOptions);
}

export const closeAllSessions = (userId, tx) => (tx ? tx.query('DELETE FROM sessions WHERE user_id = ?', [userId]) : run('DELETE FROM sessions WHERE user_id = ?', [userId]));
export const purgeSessions = () => run('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP()');

async function withPermissions(user) {
  user.permissions = new Set();
  if (user.role !== 'admin' || !user.role_id) return user;
  const rows = await all('SELECT r.name, p.permission FROM roles r LEFT JOIN role_permissions p ON p.role_id = r.id WHERE r.id = ?', [user.role_id]);
  user.role_name = rows[0]?.name;
  for (const r of rows) if (r.permission) user.permissions.add(r.permission);
  return user;
}

/**
 * req.actor : la personne connectée. req.user : la même, sauf pendant « Voir en tant que », où c'est l'élève regardé.
 * Les droits sont relus en base à chaque requête : un retrait prend effet tout de suite.
 */
export async function loadUser(req, res, next) {
  Object.assign(req, await loadSettings());
  req.user = req.actor = null;
  const token = readCookies(req)[COOKIE];
  const hash = token && sha256(token);
  const session = hash && await one(`SELECT s.user_id, s.viewing_id, s.viewing_until, s.viewing_until > UTC_TIMESTAMP() AS viewing
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND ${USABLE}`, [hash]);
  if (session) {
    req.sessionHash = hash;
    req.user = req.actor = await withPermissions(await one('SELECT * FROM users WHERE id = ?', [session.user_id]));
    if (session.viewing_id) {
      const target = session.viewing && can(req.actor, 'users.impersonate')
        && await one("SELECT * FROM users WHERE id = ? AND role = 'user'", [session.viewing_id]);
      if (target) {
        req.user = await withPermissions(target);
        req.viewing = { id: target.id, until: session.viewing_until };
      } else {
        await stopViewing(req, session.viewing_id, 'expiration');
      }
    }
  }
  Object.assign(res.locals, { user: req.user, actor: req.actor, viewing: req.viewing ?? null, settings: req.settings });
  next();
}

export const startViewing = (req, tx, targetId) => tx.query(
  'UPDATE sessions SET viewing_id = ?, viewing_until = UTC_TIMESTAMP() + INTERVAL ? MINUTE WHERE token_hash = ?',
  [targetId, req.settings.viewing_minutes, req.sessionHash]);

export const stopViewing = (req, targetId, reason) => transaction(async (tx) => {
  const [result] = await tx.query('UPDATE sessions SET viewing_id = NULL, viewing_until = NULL WHERE token_hash = ? AND viewing_id IS NOT NULL', [req.sessionHash]);
  if (result.affectedRows) await audit(tx, req, 'user.view_as_end', ['user', targetId], null, { reason });
});

/** « Voir en tant que » est en lecture seule : aucun envoi n'est accepté, sauf pour en sortir. */
export function readOnlyWhileViewing(req, res, next) {
  if (!req.viewing || ['GET', 'HEAD'].includes(req.method) || req.path === '/voir-en-tant-que/arreter') return next();
  next(httpError(403, 'Vous regardez le site en tant que cet élève. Rien ne peut être modifié : quittez d’abord cette vue.'));
}

// ---- Confirmation par mot de passe avant une action sensible
const failures = new Map(); // compte → { n, until }
const STEP_UP = { attempts: 5, minutes: 15 };

/** Vérifie le mot de passe de la personne connectée. Renvoie un message d'erreur, ou null si tout va bien. */
export async function stepUp(req) {
  const id = req.actor.id;
  const now = Date.now();
  let entry = failures.get(id);
  if (!entry || entry.until < now) failures.set(id, entry = { n: 0, until: now + STEP_UP.minutes * 60e3 });
  if (entry.n >= STEP_UP.attempts) throw httpError(429, `Trop de mots de passe incorrects. Réessayez dans ${STEP_UP.minutes} minutes.`);
  entry.n++; // compté avant la vérification : des essais simultanés ne contournent pas la limite
  if (await verifyPassword(req.body?.confirm_password ?? '', req.actor.password_hash)) {
    failures.delete(id);
    return null;
  }
  await auditNow(req, 'auth.confirm_failed', ['user', id]);
  return 'Le mot de passe est incorrect.';
}

// ---- Protection CSRF : jeton de formulaire = HMAC(cookie)
const sign = (value) => crypto.createHmac('sha256', config.secret).update(value).digest('base64url');

export function issueCsrf(req, res, next) {
  let seed = readCookies(req)[CSRF_COOKIE];
  if (!seed) {
    seed = crypto.randomBytes(24).toString('base64url');
    res.cookie(CSRF_COOKIE, seed, cookieOptions);
  }
  req.csrfToken = sign(seed);
  res.locals.csrf = req.csrfToken;
  next();
}

export function checkCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const given = Buffer.from(String(req.body?._csrf || req.get('x-csrf-token') || ''));
  const expected = Buffer.from(req.csrfToken);
  if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return next();
  next(httpError(403, 'Votre formulaire a expiré. Rechargez la page, puis recommencez.'));
}

// ---- Accès
export function requireUser(req, res, next) {
  if (req.user) return next();
  if (req.method !== 'GET') return next(httpError(401, 'Votre session a expiré. Reconnectez-vous pour continuer.'));
  res.redirect(`/connexion?suite=${encodeURIComponent(req.originalUrl)}`);
}

/** Garde d'une route d'administration. Voir can() pour les valeurs possibles. */
export const allow = (permission) => (req, res, next) => {
  if (!req.user) return requireUser(req, res, next);
  if (can(req.user, permission)) return next();
  next(httpError(403, isStaff(req.user) ? "Votre rôle ne permet pas d'ouvrir cette page." : "Cette page est réservée à l'administration."));
};

export function httpError(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

/** N'accepte qu'un chemin interne, pour éviter les redirections vers un autre site. */
export const safePath = (value, fallback) =>
  typeof value === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(value) ? value : fallback;
