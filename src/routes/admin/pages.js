// Pages (brouillon, versions, publication) et menus.
import { audit } from '../../audit.js';
import { AUDIENCES } from '../../constants.js';
import { all, one, transaction } from '../../db.js';
import { courseFor } from '../../lessons.js';
import { render, safeUrl, sections } from '../../markup.js';
import { addVersion, publishVersion, readPage, slugTaken } from '../../pages.js';
import { can } from '../../permissions.js';
import { httpError } from '../../security.js';
import { text } from '../../validation.js';
import { confirmed, missing, paging, route } from './kit.js';

const PAGE = 'Cette page';
const LAST = 'SELECT v.id FROM page_versions v WHERE v.page_id = p.id ORDER BY v.number DESC LIMIT 1';
const findPage = async (id) => {
  const page = await one('SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL', [id]);
  if (!page) throw missing(PAGE);
  return page;
};
const lockPage = async (tx, id, trashed = false) => {
  const [[page]] = await tx.query(`SELECT * FROM pages WHERE id = ? AND deleted_at IS ${trashed ? 'NOT ' : ''}NULL FOR UPDATE`, [id]);
  if (!page) throw missing(PAGE);
  return page;
};

route('get', '/pages', 'pages.edit', async (req, res) => {
  const trash = req.query.corbeille === '1';
  const where = `p.deleted_at IS ${trash ? 'NOT ' : ''}NULL`;
  const { n } = await one(`SELECT COUNT(*) AS n FROM pages p WHERE ${where}`);
  const paged = paging(req, n);
  const pages = await all(`SELECT p.*, v.title, v.id AS last_id, v.created_at AS saved_at FROM pages p JOIN page_versions v ON v.id = (${LAST})
    WHERE ${where} ORDER BY p.fixed DESC, v.title, p.id LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/pages', { title: 'Pages', pages, paged, trash });
});

const form = (res, page, values, errors = {}) => res.page('admin/page-form', { title: page ? `Modifier « ${values.title} »` : 'Nouvelle page', page, values, errors });
route('get', '/pages/nouvelle', 'pages.edit', (req, res) => form(res, null, { title: '', slug: '', body: '', seo_title: '', seo_description: '', note: '', noindex: 0 }));
route('get', '/pages/:id', 'pages.edit', async (req, res) => {
  const page = await findPage(req.params.id);
  form(res, page, { ...await one('SELECT * FROM page_versions WHERE page_id = ? ORDER BY number DESC LIMIT 1', [page.id]), note: '' });
});

const summary = ({ slug, title, body, seo_title, seo_description, noindex }) => ({ slug, title, body, seo_title, seo_description, noindex });

async function store(req, res, id) {
  const page = id ? await findPage(id) : null;
  const publish = req.body.action === 'publish';
  if (publish && !can(req.user, 'pages.publish')) throw httpError(403, 'Votre rôle ne permet pas de publier une page.');
  const { values, errors } = readPage(req.body, page);
  const pageId = Object.keys(errors).length ? null : await transaction(async (tx) => {
    // Verrou commun : deux pages ne peuvent pas prendre la même adresse en même temps.
    await tx.query("SELECT value FROM settings WHERE name = 'installed.administration' FOR UPDATE");
    const current = id ? await lockPage(tx, id) : null;
    if (await slugTaken(tx, values.slug, id ?? 0)) {
      errors.slug = 'Une autre page utilise déjà cette adresse.';
      return null;
    }
    const target = current ?? { id: (await tx.query('INSERT INTO pages (slug) VALUES (?)', [values.slug]))[0].insertId, slug: values.slug };
    const [[before]] = current ? await tx.query('SELECT * FROM page_versions WHERE page_id = ? ORDER BY number DESC LIMIT 1', [id]) : [[]];
    const version = await addVersion(tx, target.id, values, req.user.id);
    await audit(tx, req, id ? 'page.update' : 'page.create', ['page', target.id], before ? summary(before) : null, summary(values));
    if (publish) {
      await publishVersion(tx, target, { ...values, id: version.id });
      await audit(tx, req, 'page.publish', ['page', target.id], { en_ligne: current?.live_version_id ?? null, slug: current?.slug }, { en_ligne: version.id, slug: values.slug });
    }
    return target.id;
  });
  if (!pageId) return form(res.status(422), page, values, errors);
  res.redirect(`/admin/pages/${pageId}?ok=${publish ? 'pagepubliee' : 'brouillon'}`);
}
route('post', '/pages', 'pages.edit', (req, res) => store(req, res, null));
route('post', '/pages/:id', 'pages.edit', (req, res) => store(req, res, Number(req.params.id)));

// ---- Versions
route('get', '/pages/:id/versions', 'pages.edit', async (req, res) => {
  const page = await findPage(req.params.id);
  const { n } = await one('SELECT COUNT(*) AS n FROM page_versions WHERE page_id = ?', [page.id]);
  const paged = paging(req, n);
  const versions = await all(`SELECT v.id, v.number, v.title, v.note, v.created_at, u.first_name, u.last_name FROM page_versions v LEFT JOIN users u ON u.id = v.author_id
    WHERE v.page_id = ? ORDER BY v.number DESC LIMIT ? OFFSET ?`, [page.id, paged.size, paged.offset]);
  res.page('admin/page-versions', { title: 'Versions de la page', page, versions, paged });
});

const findVersion = async (page, number) => {
  const version = /^\d{1,9}$/.test(number) && await one('SELECT * FROM page_versions WHERE page_id = ? AND number = ?', [page.id, number]);
  if (!version) throw missing('Cette version');
  return version;
};
route('get', '/pages/:id/versions/:number', 'pages.edit', async (req, res) => {
  const page = await findPage(req.params.id);
  const version = await findVersion(page, req.params.number);
  const preview = { page, number: version.number, live: page.live_version_id === version.id };
  if (page.slug === 'accueil') return res.page('home', { area: 'site', title: version.title, preview, content: version, parts: sections(version.body), lessons: await courseFor(null, req.settings), scripts: ['/js/home.js'] });
  res.page('page', { area: 'site', title: version.title, preview, content: version, html: render(version.body) });
});

/** Retour en arrière : l'ancienne version est recopiée en tête, puis mise en ligne. L'historique reste entier. */
route('post', '/pages/:id/versions/:number/restaurer', 'pages.publish', async (req, res) => {
  const old = await findVersion(await findPage(req.params.id), req.params.number);
  await transaction(async (tx) => {
    await tx.query("SELECT value FROM settings WHERE name = 'installed.administration' FOR UPDATE");
    const page = await lockPage(tx, req.params.id);
    if (await slugTaken(tx, old.slug, page.id)) throw httpError(409, 'L’adresse de cette version est maintenant utilisée par une autre page.');
    const version = await addVersion(tx, page.id, { ...old, note: `Retour à la version ${old.number}` }, req.user.id);
    await publishVersion(tx, page, { ...old, id: version.id });
    await audit(tx, req, 'page.rollback', ['page', page.id], { en_ligne: page.live_version_id, slug: page.slug }, { en_ligne: version.id, slug: old.slug, copie_de: old.number });
  });
  res.redirect(`/admin/pages/${req.params.id}/versions?ok=pagepubliee`);
});

route('post', '/pages/:id/retirer', 'pages.publish', async (req, res) => {
  await transaction(async (tx) => {
    const page = await lockPage(tx, req.params.id);
    if (page.fixed) throw httpError(400, 'Le site a besoin de cette page : elle ne peut pas être retirée.');
    await tx.query('UPDATE pages SET live_version_id = NULL WHERE id = ?', [page.id]);
    await audit(tx, req, 'page.unpublish', ['page', page.id], { en_ligne: page.live_version_id }, { en_ligne: null });
  });
  res.redirect('/admin/pages?ok=page');
});

confirmed('/pages/:id/supprimer', 'pages.publish', async (req) => {
  const page = await one(`SELECT p.*, v.title FROM pages p JOIN page_versions v ON v.id = (${LAST}) WHERE p.id = ? AND p.deleted_at IS NULL`, [req.params.id]);
  if (!page) throw missing(PAGE);
  if (page.fixed) throw httpError(400, 'Le site a besoin de cette page : elle ne peut pas être supprimée.');
  return { heading: `Mettre « ${page.title} » à la corbeille ?`, button: 'Mettre à la corbeille', back: '/admin/pages', detail: 'La page disparaîtra du site. Vous pourrez la restaurer avec toutes ses versions.' };
}, async (req, res) => {
  await transaction(async (tx) => {
    const page = await lockPage(tx, req.params.id);
    if (page.fixed) throw httpError(400, 'Cette page ne peut pas être supprimée.');
    await tx.query('UPDATE pages SET deleted_at = UTC_TIMESTAMP(), live_version_id = NULL WHERE id = ?', [page.id]);
    await audit(tx, req, 'page.trash', ['page', page.id], { slug: page.slug, en_ligne: page.live_version_id }, { corbeille: true });
  });
  res.redirect('/admin/pages?ok=page');
}, { strong: false });

route('post', '/pages/:id/restaurer', 'pages.publish', async (req, res) => {
  await transaction(async (tx) => {
    const page = await lockPage(tx, req.params.id, true);
    await tx.query('UPDATE pages SET deleted_at = NULL WHERE id = ?', [page.id]);
    await audit(tx, req, 'page.restore', ['page', page.id], { corbeille: true }, { slug: page.slug });
  });
  res.redirect('/admin/pages?ok=page');
});

confirmed('/pages/:id/effacer', 'super', async (req) => {
  const page = await one(`SELECT p.*, v.title FROM pages p JOIN page_versions v ON v.id = (${LAST}) WHERE p.id = ? AND p.deleted_at IS NOT NULL`, [req.params.id]);
  if (!page) throw missing(PAGE);
  return { heading: `Effacer définitivement « ${page.title} » ?`, button: 'Effacer pour toujours', back: '/admin/pages?corbeille=1', detail: 'La page et toutes ses versions seront effacées. On ne peut pas revenir en arrière.' };
}, async (req, res) => {
  await transaction(async (tx) => {
    const page = await lockPage(tx, req.params.id, true);
    await tx.query('DELETE FROM pages WHERE id = ?', [page.id]);
    await audit(tx, req, 'page.delete', ['page', page.id], { slug: page.slug }, null);
  });
  res.redirect('/admin/pages?corbeille=1&ok=page');
});

// ---- Menus
const MENUS = { main: 'Menu du haut', footer: 'Bas de page' };
const MAX_ITEMS = 12;
route('get', '/menus', 'menus.edit', async (req, res) => {
  const items = await all('SELECT * FROM menu_items ORDER BY menu, position, id');
  const targets = await all('SELECT p.slug, v.title FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.deleted_at IS NULL ORDER BY v.title LIMIT 200');
  res.page('admin/menus', { title: 'Menus', items, MENUS, MAX_ITEMS, targets });
});

function readItem(body) {
  const item = { label: text(body.label), url: text(body.url), audience: String(body.audience), visible: body.visible === '1' ? 1 : 0 };
  if (!item.label || item.label.length > 60) throw httpError(422, 'Donnez un nom au lien (60 caractères au maximum).');
  if (item.url.length > 300 || !safeUrl(item.url)) throw httpError(422, 'Cette adresse n’est pas acceptée. Écrivez « /ma-page » ou « https://… ».');
  if (!Object.hasOwn(AUDIENCES, item.audience)) item.audience = 'all';
  return item;
}
const lockMenus = async (tx) => (await tx.query('SELECT * FROM menu_items ORDER BY position, id FOR UPDATE'))[0];
const same = (rows, id) => {
  const item = rows.find((r) => r.id === Number(id));
  if (!item) throw missing('Ce lien');
  return item;
};

route('post', '/menus', 'menus.edit', async (req, res) => {
  const menu = String(req.body.menu);
  if (!Object.hasOwn(MENUS, menu)) throw httpError(400, "Ce menu n'existe pas.");
  const item = { menu, ...readItem(req.body) };
  await transaction(async (tx) => {
    const siblings = (await lockMenus(tx)).filter((r) => r.menu === menu);
    if (siblings.length >= MAX_ITEMS) throw httpError(409, `Un menu accepte ${MAX_ITEMS} liens au maximum.`);
    const [result] = await tx.query('INSERT INTO menu_items SET ?', [{ ...item, position: (siblings.at(-1)?.position ?? 0) + 1 }]);
    await audit(tx, req, 'menu.create', ['menu_item', result.insertId], null, item);
  });
  res.redirect('/admin/menus?ok=menu');
});

route('post', '/menus/:id', 'menus.edit', async (req, res) => {
  const action = String(req.body.action);
  const values = action === 'save' ? readItem(req.body) : null;
  await transaction(async (tx) => {
    const rows = await lockMenus(tx);
    const item = same(rows, req.params.id);
    if (values) {
      await tx.query('UPDATE menu_items SET ? WHERE id = ?', [values, item.id]);
      await audit(tx, req, 'menu.update', ['menu_item', item.id], { label: item.label, url: item.url, audience: item.audience, visible: item.visible }, values);
    } else if (action === 'delete') {
      await tx.query('DELETE FROM menu_items WHERE id = ?', [item.id]);
      await audit(tx, req, 'menu.delete', ['menu_item', item.id], { menu: item.menu, label: item.label, url: item.url }, null);
    } else if (action === 'up' || action === 'down') {
      const siblings = rows.filter((r) => r.menu === item.menu);
      const i = siblings.indexOf(item), j = action === 'up' ? i - 1 : i + 1;
      if (!siblings[j]) return;
      [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
      for (const [k, r] of siblings.entries()) await tx.query('UPDATE menu_items SET position = ? WHERE id = ?', [k + 1, r.id]);
      await audit(tx, req, 'menu.move', ['menu_item', item.id], { position: i + 1 }, { position: j + 1 });
    } else throw httpError(400, 'Cette action n’existe pas.');
  });
  res.redirect('/admin/menus?ok=menu');
});
