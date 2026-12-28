// Pages rédigées depuis l'administration.
import { all, one } from './db.js';
import { slugify } from './lessons.js';
import { text } from './validation.js';

/** Premiers mots d'adresse déjà utilisés par le site. */
export const RESERVED = new Set(['accueil', 'admin', 'api', 'connexion', 'deconnexion', 'inscription', 'installation', 'lecons', 'mon-parcours', 'profil', 'media', 'css', 'js', 'img', 'fonts', 'voir-en-tant-que']);

export const livePage = (slug) => one(`SELECT v.*, p.slug, p.fixed FROM pages p JOIN page_versions v ON v.id = p.live_version_id
  WHERE p.slug = ? AND p.deleted_at IS NULL`, [slug]);

export function readPage(body, page) {
  const errors = {};
  const values = {
    title: text(body.title), body: text(body.body), seo_title: text(body.seo_title), seo_description: text(body.seo_description),
    noindex: body.noindex === '1' ? 1 : 0, note: text(body.note),
    slug: page?.fixed ? page.slug : slugify(text(body.slug) || text(body.title)).slice(0, 120),
  };
  if (!values.title || values.title.length > 160) errors.title = 'Donnez un titre (160 caractères au maximum).';
  if (!values.body || values.body.length > 100000) errors.body = 'Écrivez le texte de la page (100 000 caractères au maximum).';
  if (values.seo_title.length > 160) errors.seo_title = '160 caractères au maximum.';
  if (values.seo_description.length > 300) errors.seo_description = '300 caractères au maximum.';
  if (values.note.length > 200) errors.note = '200 caractères au maximum.';
  if (!page?.fixed && RESERVED.has(values.slug)) errors.slug = 'Cette adresse est déjà utilisée par le site.';
  return { values, errors };
}

/** Une autre page utilise-t-elle cette adresse, en ligne ou dans son dernier brouillon ? */
export async function slugTaken(tx, slug, pageId) {
  const [rows] = await tx.query(`SELECT 1 FROM pages p WHERE p.id <> ? AND (p.slug = ? OR (SELECT v.slug FROM page_versions v WHERE v.page_id = p.id ORDER BY v.number DESC LIMIT 1) = ?) LIMIT 1`,
    [pageId, slug, slug]);
  return rows.length > 0;
}

export async function addVersion(tx, pageId, values, authorId) {
  const [[{ n }]] = await tx.query('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM page_versions WHERE page_id = ? FOR UPDATE', [pageId]);
  const { slug, title, body, seo_title, seo_description, noindex, note } = values;
  const [result] = await tx.query('INSERT INTO page_versions SET ?', [{ page_id: pageId, number: n, slug, title, body, seo_title, seo_description, noindex, note, author_id: authorId }]);
  return { id: result.insertId, number: n };
}

/** Met une version en ligne ; si l'adresse change, l'ancienne redirige vers la nouvelle. */
export async function publishVersion(tx, page, version) {
  if (version.slug !== page.slug) await tx.query('REPLACE INTO page_redirects (slug, page_id) VALUES (?, ?)', [page.slug, page.id]);
  await tx.query('DELETE FROM page_redirects WHERE slug = ?', [version.slug]);
  await tx.query('UPDATE pages SET slug = ?, live_version_id = ? WHERE id = ?', [version.slug, version.id, page.id]);
}

export const loadMenus = async (user) => {
  const items = await all('SELECT * FROM menu_items WHERE visible = 1 ORDER BY position, id');
  const shown = items.filter((i) => i.audience === 'all' || (i.audience === 'members') === Boolean(user));
  return { main: shown.filter((i) => i.menu === 'main'), footer: shown.filter((i) => i.menu === 'footer') };
};
