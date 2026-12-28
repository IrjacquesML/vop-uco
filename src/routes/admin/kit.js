// Outils communs aux écrans d'administration. Aucune route n'est déclarée sans permission.
import { Router } from 'express';
import { allow, httpError, stepUp } from '../../security.js';

export const admin = Router();

/** Toutes les routes déclarées, avec leur permission : les tests les parcourent une à une. */
export const ROUTES = [];

admin.use(allow('staff'));
admin.use((req, res, next) => {
  const page = res.page;
  res.page = (view, data) => page(view, { area: 'admin', ...data });
  next();
});
admin.param('id', (req, res, next, id) => (/^\d{1,9}$/.test(id) ? next() : next(httpError(404, "Cet élément n'existe pas."))));

export function route(method, path, permission, handler) {
  ROUTES.push({ method, path, permission });
  admin[method](path, allow(permission), handler);
}

/** Erreur de saisie : la page de confirmation s'affiche à nouveau avec ce message. */
export const again = (message) => Object.assign(httpError(422, message), { again: true });

/**
 * Action à confirmer sur une page à part, avec le mot de passe (sauf strong: false).
 * describe(req) → textes et champs de la page ; act(req, res) fait l'action puis redirige.
 */
export function confirmed(path, permission, describe, act, { strong = true } = {}) {
  const show = async (req, res, error = null, status = 200) => {
    const page = await describe(req);
    res.status(status).page('admin/confirm', { fields: [], danger: true, ...page, title: page.title ?? page.heading, action: req.originalUrl.split('?')[0], error, strong, values: req.body ?? page.values ?? {} });
  };
  route('get', path, permission, (req, res) => show(req, res));
  route('post', path, permission, async (req, res) => {
    const error = strong ? await stepUp(req) : null;
    if (error) return show(req, res, error, 422);
    try {
      await act(req, res);
    } catch (err) {
      if (!err.again) throw err;
      await show(req, res, err.message, 422);
    }
  });
}

export const PER_PAGE = 25;
export function paging(req, total, size = PER_PAGE) {
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(pages, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
  return { page, pages, total, size, offset: (page - 1) * size };
}
export const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
export const missing = (what) => httpError(404, `${what} n'existe pas ou n'existe plus.`);
export const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
