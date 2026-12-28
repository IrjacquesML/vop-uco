import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { auditNow } from '../audit.js';
import { one, run } from '../db.js';
import { isStaff } from '../permissions.js';
import { closeSession, hashPassword, httpError, openSession, safePath, stopViewing, verifyPassword } from '../security.js';
import { emit } from '../webhooks.js';
import { PROFILE_FIELDS, readEmail, readNewPassword, readProfile, text } from '../validation.js';

export const auth = Router();

const limiter = (minutes, limit, message) => rateLimit({
  windowMs: minutes * 60e3, limit, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (req, res, next) => next(httpError(429, message)),
});
const loginLimit = limiter(15, (req) => req.settings.login_attempts, 'Trop de tentatives de connexion. Réessayez dans 15 minutes.');
const registerLimit = limiter(60, 30, "Trop de tentatives d'inscription. Réessayez dans une heure.");

const home = (user) => (isStaff(user) ? '/admin' : '/mon-parcours');

auth.use('/inscription', (req, res, next) => next(req.settings.registrations_open ? undefined : httpError(403, 'Les inscriptions sont fermées pour le moment.')));

auth.get('/inscription', (req, res) => {
  if (req.user) return res.redirect(home(req.user));
  res.page('auth/register', { title: 'Créer un compte', values: { country: 'République démocratique du Congo' }, errors: {}, next: safePath(req.query.suite, ''), scripts: ['/js/profile.js'] });
});

auth.post('/inscription', registerLimit, async (req, res) => {
  const { values, errors } = readProfile(req.body);
  values.email = readEmail(req.body, errors);
  const password = readNewPassword(req.body, errors, req.settings.password_min);
  if (req.body.consent !== '1') errors.consent = 'Votre accord est nécessaire pour créer le compte.';
  const next = safePath(req.body.next, '');
  const again = () => res.status(422).page('auth/register', { title: 'Créer un compte', values: { ...values, consent: req.body.consent }, errors, next, scripts: ['/js/profile.js'] });
  if (Object.keys(errors).length) return again();
  let id;
  try {
    const columns = ['email', ...PROFILE_FIELDS];
    const result = await run('INSERT INTO users (??, password_hash, consent_at) VALUES (?, ?, UTC_TIMESTAMP())',
      [columns, columns.map((c) => values[c]), await hashPassword(password)]);
    id = result.insertId;
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    errors.email = 'Un compte existe déjà avec cette adresse. Connectez-vous.';
    return again();
  }
  await openSession(req, res, id);
  await emit('user.registered', { eleve: id }).catch(console.error);
  res.redirect(next || '/mon-parcours?ok=bienvenue');
});

auth.get('/connexion', (req, res) => {
  if (req.user) return res.redirect(home(req.user));
  res.page('auth/login', { title: 'Connexion', email: '', error: null, next: safePath(req.query.suite, '') });
});

auth.post('/connexion', loginLimit, async (req, res) => {
  const email = text(req.body.email).toLowerCase();
  const user = await one('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.email = ?', [email]);
  const valid = await verifyPassword(req.body.password ?? '', user?.password_hash);
  const next = safePath(req.body.next, '');
  const suspended = user?.suspended_until > new Date() ? user.suspended_until : null;
  if (isStaff(user) && (!valid || !user.active || suspended)) await auditNow(req, 'auth.login_failed', ['user', user.id]);
  if (!valid || !user.active || suspended) {
    // Le motif n'est montré qu'à la personne qui connaît le mot de passe.
    const until = suspended ? ` jusqu'au ${res.locals.dateTime(suspended)}` : '';
    const error = valid ? `Ce compte est suspendu${until}.${user.status_reason ? ` Motif : ${user.status_reason}` : ''} Contactez l'église pour en parler.` : 'Adresse e-mail ou mot de passe incorrect.';
    return res.status(401).page('auth/login', { title: 'Connexion', email, error, next });
  }
  await openSession(req, res, user.id);
  if (isStaff(user)) await auditNow({ actor: user, ip: req.ip }, 'auth.login', ['user', user.id]);
  res.redirect(next || home(user));
});

auth.post('/deconnexion', async (req, res) => {
  await closeSession(req, res);
  res.redirect('/');
});

auth.post('/voir-en-tant-que/arreter', async (req, res) => {
  if (!req.viewing) return res.redirect('/');
  await stopViewing(req, req.viewing.id, 'fin demandée');
  res.redirect(`/admin/utilisateurs/${req.viewing.id}?ok=vuefinie`);
});
