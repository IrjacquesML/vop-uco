import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { config, root } from './config.js';
import { api } from './api.js';
import { ACCENTS, ACCESS, AUDIENCES, CONFESSIONS, CONTACT_FIELDS, STATUS } from './constants.js';
import { showMark } from './correction.js';
import { loadMenus } from './pages.js';
import { can, isStaff } from './permissions.js';
import { admin } from './routes/admin.js';
import { auth } from './routes/auth.js';
import { learner } from './routes/learner.js';
import { customPages, pages } from './routes/pages.js';
import { checkCsrf, httpError, issueCsrf, loadUser, readOnlyWhileViewing } from './security.js';
import { imagesDir, parseUpload, sendThumbnail } from './uploads.js';

// Messages de confirmation affichés après une redirection (?ok=…)
const MESSAGES = {
  bienvenue: 'Bienvenue ! Votre compte est prêt.',
  profil: 'Vos informations sont enregistrées.',
  motdepasse: 'Votre mot de passe est changé. Vos autres appareils sont déconnectés.',
  supprime: 'Votre compte et vos réponses sont supprimés.',
  enregistre: 'Vos réponses sont enregistrées.',
  envoyee: 'Leçon envoyée. Voici votre résultat.',
  lecon: 'La leçon est enregistrée.',
  leconsupprimee: 'La leçon est effacée.',
  leconcorbeille: 'La leçon est dans la corbeille.',
  leconrestauree: 'La leçon est restaurée. Elle est masquée et placée en dernier.',
  ordre: "L'ordre des leçons est changé.",
  sessions: 'Toutes les sessions de cette personne sont fermées.',
  vuefinie: 'Vous êtes revenu à votre propre compte.',
  role: 'Les rôles sont à jour.',
  media: 'Le fichier est ajouté.',
  mediasupprime: 'Le fichier est supprimé.',
  brouillon: 'Le brouillon est enregistré. Le site n’a pas changé.',
  pagepubliee: 'La page est en ligne.',
  page: 'Les pages sont à jour.',
  menu: 'Le menu est à jour.',
  cle: 'La clé est révoquée.',
  webhook: 'Le webhook est à jour.',
  essai: 'Le message d’essai est parti. Son résultat est dans la liste.',
  utilisateur: 'Le compte est mis à jour.',
  utilisateursupprime: 'Le compte est supprimé.',
  correction: "L'élève verra votre mot dans sa leçon.",
  coordonnees: 'Les coordonnées sont enregistrées.',
  parametres: 'Les paramètres sont enregistrés.',
};

const dates = (options) => {
  const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Kinshasa', ...options });
  return (d) => (d ? f.format(d) : '—');
};

function parseBody(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  if (!can(req.user, 'lessons.edit') && !can(req.user, 'media.manage')) return next(httpError(req.user ? 403 : 401, 'Envoi de fichier non autorisé.'));
  parseUpload(req, res, next);
}

/** Pendant la maintenance, seuls les administrateurs passent. La connexion reste ouverte, pour qu'ils puissent entrer. */
function maintenance(req, res, next) {
  if (!req.settings.maintenance || isStaff(req.actor) || ['/connexion', '/deconnexion'].includes(req.path)) return next();
  res.status(503).set('Retry-After', '1800');
  if (req.accepts(['html', 'json']) === 'json') return res.json({ error: req.settings.maintenance_message });
  res.page('maintenance', { title: 'Site en maintenance' });
}

export function createApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"], scriptSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    strictTransportSecurity: config.production,
  }));

  const cache = { maxAge: config.production ? '7d' : 0, fallthrough: true };
  // Styles et scripts restent 7 jours en cache : leur adresse porte une empreinte qui change avec leur contenu.
  const versions = new Map();
  app.locals.asset = (file) => {
    if (!versions.has(file)) {
      const body = fs.readFileSync(path.join(root, 'public', file));
      versions.set(file, crypto.createHash('sha256').update(body).digest('hex').slice(0, 10));
    }
    return `${file}?v=${versions.get(file)}`;
  };
  app.use(express.static(path.join(root, 'public'), cache));
  app.use('/media/images', express.static(imagesDir, cache));
  app.get('/media/vignettes/:file', sendThumbnail);

  app.use('/api/v1', api);
  app.use(loadUser, issueCsrf);
  app.use(express.urlencoded({ extended: false, limit: '1mb', parameterLimit: 500 }));
  app.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    Object.assign(res.locals, {
      ACCENTS, ACCESS, AUDIENCES, CONFESSIONS, STATUS, CONTACT_FIELDS, can, isStaff, showMark,
      path: req.path,
      flash: Object.hasOwn(MESSAGES, String(req.query.ok)) ? MESSAGES[req.query.ok] : null,
      date: dates({ day: 'numeric', month: 'long', year: 'numeric' }),
      dateTime: dates({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
      img: (lesson) => (lesson.image ? `/media/images/${lesson.image}` : '/img/logo.png'),
      thumb: (lesson) => (lesson.image ? `/media/vignettes/${lesson.image}` : '/img/logo.png'),
      contact: Object.fromEntries(Object.keys(CONTACT_FIELDS).map((name) => [name, req.saved[name] ?? ''])),
      menus: await loadMenus(req.user),
    });
    // Rend une vue dans le gabarit commun.
    res.page = (view, data = {}) => app.render(view, { ...res.locals, ...data }, (err, body) => {
      if (err) return next(err);
      res.render('layout', { title: '', description: '', noindex: false, preview: null, scripts: [], area: 'site', ...data, body });
    });
    next();
  });

  // Après res.page : une erreur de lecture du formulaire s'affiche ainsi dans le gabarit du site.
  app.use(parseBody, checkCsrf, readOnlyWhileViewing, maintenance);

  app.use(pages, auth, learner);
  app.use('/admin', admin);
  app.use(customPages);

  app.use((req, res, next) => next(httpError(404, "Cette page n'existe pas ou n'est plus disponible.")));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = err.status || 500;
    let message = err.expose ? err.message : 'Quelque chose n’a pas marché chez nous. Réessayez dans un moment.';
    if (err.name === 'MulterError') {
      status = 413;
      message = err.code === 'LIMIT_FILE_SIZE' ? 'Ce fichier dépasse 15 Mo.' : "L'envoi des fichiers a échoué. Réessayez.";
    } else if (status === 413 && !err.quota) message = 'Le contenu envoyé est trop volumineux.';
    if (status >= 500) console.error(err);
    res.status(status);
    if (req.accepts(['html', 'json']) === 'json' || !res.page) return res.json({ error: message });
    res.page('error', { title: status === 404 ? 'Page introuvable' : 'Un problème est survenu', status, message });
  });
  return app;
}
