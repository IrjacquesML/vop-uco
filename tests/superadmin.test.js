// Sécurité de l'administration : droits, élévation de privilèges, accès à la ressource d'autrui, journal, secrets.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { test } from 'node:test';
import { account, administrator, base, browser, learner, one, PASSWORD, picks, profile, run } from './support/site.js';

const { admin: router, ROUTES } = await import('../src/routes/admin.js');
const { PERMISSION_KEYS } = await import('../src/permissions.js');
const { brokenTrace } = await import('../src/audit.js');
const { badUrl, deliverDue } = await import('../src/webhooks.js');
const { render } = await import('../src/markup.js');

const idOf = async (email) => (await one('SELECT id FROM users WHERE email = ?', [email])).id;
const mine = { confirm_password: 'motdepasse-test' };
let count = 0;
/** Administrateur connecté dont le rôle a exactement ces permissions. */
async function staff(email, permissions) {
  const b = await learner(email);
  const { insertId } = await run('INSERT INTO roles (name) VALUES (?)', [`Rôle ${++count}`]);
  if (permissions.length) await run('INSERT INTO role_permissions (role_id, permission) VALUES ?', [permissions.map((p) => [insertId, p])]);
  await run("UPDATE users SET role = 'admin', role_id = ? WHERE email = ?", [insertId, email]);
  await b.get('/admin');
  b.role = insertId;
  return b;
}
async function superAdmin(email) {
  const b = await learner(email);
  await run("UPDATE users SET role = 'super' WHERE email = ?", [email]);
  await b.get('/admin');
  return b;
}
const lastTrace = (action) => one('SELECT * FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT 1', [action]);

test('chaque route vérifie sa permission côté serveur', async (t) => {
  await administrator();
  const declared = router.stack.filter((l) => l.route).length;
  assert.equal(declared, ROUTES.length, 'aucune route déclarée sans permission');
  const url = (r) => `/admin${r.path.replace(':id', '999999').replace(':number', '1')}`;
  const visitor = browser(), pupil = await learner('sonde@example.test');
  await visitor.get('/connexion');
  await pupil.get('/profil');
  const none = await staff('vide@example.test', []);
  const everything = await staff('tout@example.test', PERMISSION_KEYS);
  for (const r of ROUTES) {
    const name = `${r.method} ${r.path}`;
    const seen = await visitor[r.method](url(r));
    assert.ok(r.method === 'get' ? /^\/connexion/.test(seen.location) : seen.status === 401, `visiteur : ${name}`);
    assert.equal((await pupil[r.method](url(r))).status, 403, `élève : ${name}`);
    if (r.permission !== 'staff') assert.equal((await none[r.method](url(r))).status, 403, `administrateur sans droit : ${name}`);
    if (r.permission === 'super') assert.equal((await everything[r.method](url(r))).status, 403, `réservé au super administrateur : ${name}`);
  }
  assert.equal((await none.get('/admin/lecons')).status, 403);
  // Une seule permission suffit pour ses routes, et n'ouvre aucune autre.
  for (const permission of PERMISSION_KEYS) {
    await run('DELETE FROM role_permissions WHERE role_id = ?', [none.role]);
    await run('INSERT INTO role_permissions VALUES (?, ?)', [none.role, permission]);
    for (const r of ROUTES.filter((x) => x.method === 'get' && x.permission !== 'staff')) {
      assert.equal((await none.get(url(r))).status === 403, r.permission !== permission, `${permission} → ${r.path}`);
    }
  }
  t.diagnostic(`${ROUTES.length} routes contrôlées`);
});

test("l'interface ne montre que ce que le rôle permet", async () => {
  const b = await staff('moniteur@example.test', ['works.manage']);
  const { body } = await b.get('/admin');
  assert.match(body, /href="\/admin\/reponses"/);
  for (const hidden of ['utilisateurs', 'lecons', 'roles', 'parametres', 'journal']) assert.ok(!body.includes(`href="/admin/${hidden}"`), hidden);
  assert.doesNotMatch(body, /Dernières inscriptions/);
});

test("un administrateur ne peut ni voir ni toucher un autre administrateur, ni s'élever", async () => {
  await administrator();
  const b = await staff('ambitieux@example.test', PERMISSION_KEYS);
  const me = await idOf('ambitieux@example.test'), boss = await idOf('admin@example.test');
  await staff('collegue@example.test', ['works.manage']);
  const colleague = await idOf('collegue@example.test');
  const before = await one('SELECT password_hash, role, active, email FROM users WHERE id = ?', [boss]);
  for (const id of [boss, colleague]) {
    for (const path of ['', '/modifier', '/suspendre', '/mot-de-passe', '/voir', '/supprimer']) assert.equal((await b.get(`/admin/utilisateurs/${id}${path}`)).status, 404, path);
    assert.equal((await b.post(`/admin/utilisateurs/${id}/modifier`, { ...profile, email: 'vole@example.test' })).status, 404);
    for (const path of ['suspendre', 'mot-de-passe', 'voir', 'supprimer', 'reactiver', 'sessions']) {
      assert.equal((await b.post(`/admin/utilisateurs/${id}/${path}`, { ...mine, duration: 'ban', reason: 'x' })).status, 404, path);
    }
  }
  assert.deepEqual(await one('SELECT password_hash, role, active, email FROM users WHERE id = ?', [boss]), before);
  assert.doesNotMatch((await b.get('/admin/utilisateurs?q=admin%40example&role=super')).body, /admin@example\.test</);
  assert.doesNotMatch((await b.get('/admin/utilisateurs.csv')).body, /admin@example\.test/);
  // Élévation : par la route réservée, par un champ glissé dans un formulaire, par son propre rôle.
  for (const id of [me, boss]) assert.equal((await b.post(`/admin/utilisateurs/${id}/role`, { ...mine, level: 'super' })).status, 403);
  assert.equal((await b.post('/admin/administrateurs/nommer', { ...mine, email: 'ambitieux@example.test', level: 'super' })).status, 403);
  assert.equal((await b.post(`/admin/roles/${b.role}`, { ...mine, name: 'X' })).status, 403);
  await b.get('/profil');
  await b.post('/profil', { ...profile, role: 'super', role_id: '1' });
  assert.equal((await one('SELECT role FROM users WHERE id = ?', [me])).role, 'admin');
  // Une permission inventée n'est jamais enregistrée.
  const admin = await administrator();
  await admin.get('/admin/roles/nouveau');
  assert.equal((await admin.post('/admin/roles', { ...PASSWORD, name: 'Curieux', 'p:super': '1', 'p:lessons.edit': '1' })).status, 302);
  assert.deepEqual((await run("SELECT permission FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE r.name = 'Curieux'")).map((r) => r.permission), ['lessons.edit']);
  // Un droit retiré disparaît dès la requête suivante.
  await run('DELETE FROM role_permissions WHERE role_id = ?', [b.role]);
  assert.equal((await b.get('/admin/utilisateurs')).status, 403);
});

test('nommer, changer de niveau, et protéger le dernier super administrateur', async () => {
  const admin = await administrator();
  const boss = await idOf('admin@example.test');
  await run("UPDATE users SET role = 'user', role_id = NULL WHERE role = 'super' AND id <> ?", [boss]);
  await learner('nomme@example.test');
  const id = await idOf('nomme@example.test');
  const role = await one("SELECT id FROM roles WHERE name = 'Moniteur'");
  await admin.get('/admin/administrateurs/nommer');
  const name = (data) => admin.post('/admin/administrateurs/nommer', { ...PASSWORD, email: 'nomme@example.test', level: `role:${role.id}`, ...data });
  assert.equal((await name({ confirm_password: 'faux' })).status, 422);
  assert.match((await name({ email: 'inconnu@example.test' })).body, /doit d’abord s’inscrire/);
  assert.equal(await one("SELECT id FROM users WHERE email = 'inconnu@example.test'"), null, 'aucun compte créé par formulaire');
  assert.equal((await name({ level: 'role:99999' })).status, 422);
  assert.equal((await name()).status, 302);
  assert.equal((await one('SELECT role FROM users WHERE id = ?', [id])).role, 'admin');
  assert.equal((await admin.post(`/admin/roles/${role.id}/supprimer`, PASSWORD)).status, 422, 'rôle utilisé');

  const level = (who, value) => admin.post(`/admin/utilisateurs/${who}/role`, { ...PASSWORD, level: value });
  assert.equal((await level(boss, 'user')).status, 409, 'dernier super administrateur');
  await level(id, 'super');
  await run('UPDATE users SET suspended_until = UTC_TIMESTAMP() + INTERVAL 1 DAY WHERE id = ?', [id]);
  assert.equal((await level(boss, 'user')).status, 409, 'un compte suspendu ne compte pas');
  await run('UPDATE users SET suspended_until = NULL WHERE id = ?', [id]);
  assert.equal((await one('SELECT role FROM users WHERE id = ?', [boss])).role, 'super');

  // Deux super administrateurs se rétrogradent, se suspendent ou se suppriment l'un l'autre au même moment.
  for (const attack of [['role', { level: 'user' }], ['suspendre', { duration: 'ban', reason: 'x' }], ['supprimer', {}]]) {
    const [a, b] = [`a-${attack[0]}@example.test`, `b-${attack[0]}@example.test`];
    const pair = [await superAdmin(a), await superAdmin(b)];
    const ids = [await idOf(a), await idOf(b)];
    await run("UPDATE users SET role = 'user' WHERE role = 'super' AND id NOT IN (?)", [ids]);
    const results = await Promise.all(pair.map((p, i) => p.post(`/admin/utilisateurs/${ids[1 - i]}/${attack[0]}`, { ...mine, ...attack[1] })));
    const { n } = await one("SELECT COUNT(*) AS n FROM users WHERE role = 'super' AND active = 1");
    assert.equal(n, 1, `${attack[0]} : ${results.map((r) => r.status)}`);
    await run("UPDATE users SET role = 'super' WHERE id = ?", [boss]);
  }
  const alone = await one("SELECT id FROM users WHERE role = 'super' AND active = 1 AND id <> ?", [boss]);
  await run("UPDATE users SET role = 'user' WHERE id = ?", [alone.id]);
});

test('la confirmation par mot de passe est limitée et journalisée', async () => {
  const b = await superAdmin('forceur@example.test');
  await learner('victime@example.test');
  const url = `/admin/utilisateurs/${await idOf('victime@example.test')}/supprimer`;
  assert.equal((await b.get(url)).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await b.post(url, { confirm_password: `essai-${i}` })).status, 422);
  assert.equal((await b.post(url, mine)).status, 429, 'bloqué, même avec le bon mot de passe');
  assert.ok(await one("SELECT id FROM users WHERE email = 'victime@example.test'"));
  assert.equal((await one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.confirm_failed' AND actor_id = ?", [await idOf('forceur@example.test')])).n, 5);
  await run("UPDATE users SET role = 'user' WHERE email = 'forceur@example.test'");
});

test('« Voir en tant que » est annoncé, en lecture seule, court et journalisé', async () => {
  const b = await staff('regard@example.test', ['users.view', 'users.impersonate']);
  await learner('cible@example.test');
  const id = await idOf('cible@example.test'), me = await idOf('regard@example.test');
  const start = (data = {}) => b.post(`/admin/utilisateurs/${id}/voir`, { ...mine, reason: 'Aide demandée', ...data });
  assert.equal((await start({ reason: '' })).status, 422);
  assert.equal((await start()).location, '/mon-parcours');
  const page = await b.get('/mon-parcours');
  assert.match(page.body, /Vous voyez le site en tant que <b>Élève Test<\/b>/);
  assert.doesNotMatch(page.body, /Se déconnecter/);
  assert.equal((await b.get('/admin')).status, 403, 'pas de retour à l’administration pendant la vue');
  const hash = (await one('SELECT password_hash FROM users WHERE id = ?', [id])).password_hash;
  for (const [url, data] of [['/profil/mot-de-passe', { current: 'motdepasse-test', password: 'pirate-123', password_confirm: 'pirate-123' }], ['/profil', profile], ['/profil/supprimer', { password: 'motdepasse-test' }], ['/lecons/le-vrai-dieu/reponses', { notes: 'x' }], ['/deconnexion', {}]]) {
    assert.equal((await b.post(url, data)).status, 403, url);
  }
  assert.equal((await one('SELECT password_hash FROM users WHERE id = ?', [id])).password_hash, hash);
  const trace = await lastTrace('user.view_as');
  assert.deepEqual([trace.actor_id, trace.target_id, JSON.parse(trace.after_diff).reason], [me, String(id), 'Aide demandée']);
  assert.match((await b.post('/voir-en-tant-que/arreter')).location, /\/admin\/utilisateurs/);
  assert.equal((await b.get('/admin')).status, 200);
  assert.equal((await lastTrace('user.view_as_end')).actor_id, me);

  await start();
  await run('UPDATE sessions SET viewing_until = UTC_TIMESTAMP() - INTERVAL 1 SECOND WHERE user_id = ?', [me]);
  assert.equal((await b.get('/admin')).status, 200, 'la vue expire seule');
  assert.equal(JSON.parse((await lastTrace('user.view_as_end')).after_diff).reason, 'expiration');
  await start();
  await run("DELETE FROM role_permissions WHERE role_id = ? AND permission = 'users.impersonate'", [b.role]);
  assert.doesNotMatch((await b.get('/profil')).body, /cible@example/, 'le droit retiré met fin à la vue');
});

test('le journal est complet, inaltérable et sans donnée sensible', async () => {
  const admin = await administrator();
  await learner('trace@example.test');
  const id = await idOf('trace@example.test');
  await admin.post(`/admin/utilisateurs/${id}/modifier`, { ...profile, last_name: 'Nouveau', street: 'Rue Secrète', email: 'trace@example.test' });
  const t = await lastTrace('user.update');
  assert.equal(t.actor_id, await idOf('admin@example.test'));
  assert.deepEqual([t.role, t.target_type, t.target_id], ['super', 'user', String(id)]);
  assert.ok(t.ip && t.timestamp);
  assert.deepEqual(JSON.parse(t.before_diff), { last_name: 'Test', street: '(masqué)' });
  assert.deepEqual(JSON.parse(t.after_diff), { last_name: 'Nouveau', street: '(masqué)' });

  await assert.rejects(run("UPDATE audit_log SET action = 'x' WHERE id = ?", [t.id]), /ne peut pas être modifié/);
  await assert.rejects(run('DELETE FROM audit_log WHERE id = ?', [t.id]), /ne peut pas être effacé/);
  assert.equal(await brokenTrace(), null);
  assert.match((await admin.get('/admin/journal?verifier=1')).body, /Le journal est intact/);
  // Quelqu'un qui aurait la main sur MySQL et retirerait la protection laisse quand même une marque.
  await run('DROP TRIGGER audit_log_no_update');
  await run("UPDATE audit_log SET target_id = '1' WHERE id = ?", [t.id]);
  assert.equal(await brokenTrace(), t.id);
  await run('UPDATE audit_log SET target_id = ? WHERE id = ?', [String(id), t.id]);
  assert.equal(await brokenTrace(), null);
  await run('DROP TRIGGER audit_log_no_delete');
  const last = await one('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1');
  await run('DELETE FROM audit_log WHERE id = ?', [last.id]);
  assert.equal(await brokenTrace(), last.id, 'la dernière trace effacée se voit aussi');
  await run('INSERT INTO audit_log SET ?', [last]);
  assert.equal(await brokenTrace(), null);
  for (const f of ['action', 'auteur', 'cible']) assert.equal((await admin.get(`/admin/journal?${f}=user&du=2020-01-01`)).status, 200);

  // Pas d'action sans trace : si le journal refuse, rien ne change.
  await run('ALTER TABLE audit_log RENAME TO audit_absent');
  assert.equal((await admin.post(`/admin/utilisateurs/${id}/modifier`, { ...profile, last_name: 'Fantôme', email: 'trace@example.test' })).status, 500);
  await run('ALTER TABLE audit_absent RENAME TO audit_log');
  assert.equal((await one('SELECT last_name FROM users WHERE id = ?', [id])).last_name, 'Nouveau');
});

test('pages : brouillon, publication, retour en arrière, adresses et mise en forme sûre', async () => {
  const admin = await administrator();
  const visitor = browser();
  const writer = await staff('redacteur@example.test', ['pages.edit']);
  const data = (o = {}) => ({ title: 'Nos horaires', body: '## Samedi\n\nCulte à **9 h**. <script>alert(1)</script>', seo_description: 'Horaires', ...o });
  assert.match((await writer.post('/admin/pages', data())).location, /ok=brouillon/);
  const { id } = await one("SELECT id FROM pages WHERE slug = 'nos-horaires'");
  assert.equal((await visitor.get('/nos-horaires')).status, 404, 'brouillon invisible');
  assert.match((await writer.get(`/admin/pages/${id}/versions/1`)).body, /Aperçu de la version 1[^]*Samedi/);
  assert.equal((await writer.post(`/admin/pages/${id}`, data({ action: 'publish' }))).status, 403, 'publier demande un autre droit');
  assert.equal((await visitor.get('/nos-horaires')).status, 404);

  await admin.post(`/admin/pages/${id}`, data({ action: 'publish' }));
  const live = (await visitor.get('/nos-horaires')).body;
  assert.match(live, /<h2>Samedi<\/h2>[^]*<b>9 h<\/b>\. &lt;script&gt;/);
  assert.match(live, /name="description" content="Horaires"/);
  await admin.post(`/admin/pages/${id}`, data({ body: 'Texte en attente' }));
  assert.doesNotMatch((await visitor.get('/nos-horaires')).body, /en attente/);
  await admin.post(`/admin/pages/${id}`, data({ body: 'Culte à 10 h', slug: 'horaires', noindex: '1', action: 'publish' }));
  assert.equal((await visitor.get('/nos-horaires')).location, '/horaires', 'ancienne adresse redirigée');
  assert.match((await visitor.get('/horaires')).body, /content="noindex"[^]*Culte à 10 h/);
  await admin.post(`/admin/pages/${id}/versions/2/restaurer`);
  assert.match((await visitor.get('/nos-horaires')).body, /<b>9 h<\/b>/);
  assert.equal((await one('SELECT COUNT(*) AS n FROM page_versions WHERE page_id = ?', [id])).n, 5, "l'historique reste entier");

  for (const slug of ['admin', 'lecons', 'profil', 'nos-horaires', 'confidentialite']) assert.equal((await admin.post('/admin/pages', data({ slug }))).status, 422, slug);
  await admin.post(`/admin/pages/${id}/supprimer`);
  assert.equal((await visitor.get('/nos-horaires')).status, 404);
  await admin.post(`/admin/pages/${id}/restaurer`);
  assert.equal((await visitor.get('/nos-horaires')).status, 404, 'restaurée en brouillon');
  const { id: privacy } = await one("SELECT id FROM pages WHERE slug = 'confidentialite'");
  for (const path of ['retirer', 'supprimer']) assert.equal((await admin.post(`/admin/pages/${privacy}/${path}`)).status, 400, path);
  const { id: homePage } = await one("SELECT id FROM pages WHERE slug = 'accueil'");
  await admin.post(`/admin/pages/${homePage}`, { title: 'Bienvenue', body: 'Un seul texte', action: 'publish' });
  assert.match((await visitor.get('/')).body, /<h1>Bienvenue<\/h1>[^]*Un seul texte/);
  await admin.post(`/admin/pages/${homePage}/versions/1/restaurer`);

  const unsafe = render('[a](javascript:alert(1)) [b](//mal.example) [c](data:text/html,x) ![x](https://mal.example/a.png) [d](/ok"onclick="x)');
  assert.deepEqual(unsafe.match(/href="[^"]*"/g), ['href="https://mal.example/a.png"', 'href="/ok&quot;onclick=&quot;x"'], 'seuls des liens ordinaires, guillemets neutralisés');
  assert.doesNotMatch(unsafe, /<img|<[^>]*javascript/, 'aucune image prise ailleurs');
  assert.equal(render('[**gras**](/lecons)'), '<p><a href="/lecons"><b>gras</b></a></p>');

  for (const url of ['javascript:alert(1)', '//mal.example', 'data:text/html,x']) assert.equal((await admin.post('/admin/menus', { menu: 'main', label: 'X', url, audience: 'all', visible: '1' })).status, 422, url);
  await admin.post('/admin/menus', { menu: 'main', label: 'Réservé', url: '/mon-parcours', audience: 'members', visible: '1' });
  assert.doesNotMatch((await visitor.get('/')).body, /Réservé/);
  assert.match((await admin.get('/')).body, /Réservé/);
  const item = await one("SELECT id FROM menu_items WHERE label = 'Réservé'");
  await admin.post(`/admin/menus/${item.id}`, { action: 'up' });
  assert.equal((await one('SELECT position FROM menu_items WHERE id = ?', [item.id])).position, 1);
  await admin.post(`/admin/menus/${item.id}`, { action: 'delete' });
});

test('leçons : ordre, verrou, et limites du droit de modifier', async () => {
  const admin = await administrator();
  const b = await learner('acces@example.test');
  const lesson = (n) => one('SELECT * FROM lessons WHERE number = ?', [n]);
  const [one1, two] = [await lesson(1), await lesson(2)];
  await admin.post(`/admin/lecons/${two.id}/deplacer`, { sens: 'haut' });
  assert.deepEqual([(await lesson(1)).id, (await lesson(2)).id], [two.id, one1.id]);
  assert.equal((await b.get(`/lecons/${two.slug}`)).status, 200, 'la nouvelle première est ouverte');
  await admin.post(`/admin/lecons/${two.id}/deplacer`, { sens: 'bas' });
  await admin.post(`/admin/lecons/${one1.id}/deplacer`, { sens: 'haut' });
  assert.equal((await lesson(1)).id, one1.id, 'la première ne monte pas plus haut');

  await admin.post(`/admin/lecons/${one1.id}/acces`, { access: 'locked' });
  assert.match((await b.get(`/lecons/${one1.slug}`)).body, /fermée pour le moment/);
  assert.equal((await b.post(`/lecons/${one1.slug}/reponses`, { notes: 'x' })).status, 403);
  assert.equal((await b.get(`/lecons/${two.slug}`)).status, 200, 'une leçon fermée ne bloque pas la suite');
  assert.equal((await b.get('/lecons')).status, 200);
  assert.equal((await browser().get(`/lecons/${one1.slug}`)).status, 200);
  await admin.post(`/admin/lecons/${one1.id}/acces`, { access: 'auto' });
  assert.equal((await b.get(`/lecons/${two.slug}`)).status, 403);
  await admin.post(`/admin/lecons/${(await lesson(9)).id}/acces`, { access: 'open' });
  assert.equal((await b.get(`/lecons/${(await lesson(9)).slug}`)).status, 200);
  await admin.post(`/admin/lecons/${(await lesson(9)).id}/acces`, { access: 'auto' });

  // Sans droit de publier, l'état, le numéro et le verrou envoyés dans le formulaire sont ignorés.
  const editor = await staff('plume@example.test', ['lessons.edit']);
  await editor.get('/admin/lecons');
  const questions = JSON.stringify([{ text: 'Q ?', answer: '', choices: [{ text: 'a', correct: true }, { text: 'b', correct: false }], passages: [] }]);
  assert.equal((await editor.upload('/admin/lecons', { number: '40', title: 'Essai plume', key_verse: '', key_verse_ref: '', accent: '#1d4480', published: '1', access: 'open', questions })).status, 302);
  const draft = await one("SELECT * FROM lessons WHERE title = 'Essai plume'");
  assert.deepEqual([draft.published, draft.access], [0, 'auto']);
  assert.equal((await editor.post(`/admin/lecons/${draft.id}/publication`)).status, 403);
  assert.equal((await editor.post(`/admin/lecons/${draft.id}/supprimer`)).status, 403);
  assert.equal((await editor.upload('/admin/lecons', { title: 'x', library_image: '../../.env', questions, number: '41' })).status, 422);
  await run('DELETE FROM lessons WHERE id = ?', [draft.id]);
});

test('paramètres : maintenance, inscriptions, mots de passe, quota', async () => {
  const admin = await administrator();
  const defaults = { registrations_open: '1', sequential_lessons: '1', pdf_download: '1', self_delete: '1', maintenance_message: 'Travaux en cours.', session_days: '14', staff_session_hours: '12', password_min: '8', login_attempts: '10', viewing_minutes: '15', upload_max_mb: '15', storage_quota_mb: '1000', lessons_per_day: '0' };
  const set = async (o) => admin.post('/admin/parametres', { ...defaults, ...PASSWORD, ...o });
  await admin.get('/admin/parametres');
  assert.equal((await set({ confirm_password: 'faux', maintenance: '1' })).status, 422);
  for (const bad of [{ password_min: '4' }, { session_days: '9999' }, { login_attempts: 'abc' }, { maintenance_message: '' }]) assert.equal((await set(bad)).status, 422, JSON.stringify(bad));
  const pupil = await learner('maintenance@example.test');
  assert.equal((await set({ maintenance: '1' })).status, 302);
  for (const b of [pupil, browser()]) {
    const page = await b.get('/lecons');
    assert.equal(page.status, 503);
    assert.match(page.body, /Travaux en cours/);
  }
  assert.equal((await browser().get('/connexion')).status, 200);
  assert.equal((await admin.get('/lecons')).status, 200);
  const trace = await lastTrace('settings.update');
  assert.deepEqual([JSON.parse(trace.before_diff).maintenance, JSON.parse(trace.after_diff).maintenance], [false, true]);

  await set({ registrations_open: '' });
  const v = browser();
  await v.get('/connexion');
  assert.equal((await v.post('/inscription', account('ferme@example.test'))).status, 403);
  assert.doesNotMatch((await v.get('/')).body, /href="\/inscription/);
  await set({ password_min: '20', sequential_lessons: '', lessons_per_day: '1' });
  await v.get('/inscription');
  assert.equal((await v.post('/inscription', account('court@example.test'))).status, 422);
  assert.equal((await pupil.get('/lecons/le-sabbat')).status, 200, 'toutes les leçons sont ouvertes');
  const send = async (slug) => pupil.post(`/lecons/${slug}/reponses`, { ...await picks(slug), read: '1', action: 'submit' });
  assert.equal((await send('le-sabbat')).status, 302);
  assert.equal((await send('le-vrai-dieu')).status, 429, 'quota du jour');
  assert.equal((await set({})).status, 302);
});

test('clés : affichées une fois, hachées, limitées, renouvelées, révoquées', async () => {
  const admin = await administrator();
  const call = async (key, path = '/lecons') => (await fetch(`${base}/api/v1${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} })).status;
  await admin.get('/admin/cles/nouvelle');
  const made = await admin.post('/admin/cles/nouvelle', { ...PASSWORD, name: 'Site partenaire', 'o:lessons.read': '1' });
  const key = /<code>([^<]+)<\/code>/.exec(made.body)[1];
  const row = await one("SELECT * FROM api_keys WHERE name = 'Site partenaire'");
  assert.ok(!JSON.stringify(row).includes(key) && row.key_hash === crypto.createHash('sha256').update(key).digest('hex'));
  assert.ok(!(await admin.get('/admin/cles')).body.includes(key));
  assert.equal((await one('SELECT COUNT(*) AS n FROM audit_log WHERE INSTR(CONCAT_WS(" ", before_diff, after_diff), ?)', [key])).n, 0);
  assert.deepEqual([await call(null), await call('dw_faux'), await call(key), await call(key, '/statistiques')], [401, 401, 200, 403]);
  const renewed = await admin.post(`/admin/cles/${row.id}/renouveler`, { ...PASSWORD, grace: '24' });
  const key2 = /<code>([^<]+)<\/code>/.exec(renewed.body)[1];
  assert.deepEqual([await call(key), await call(key2)], [200, 200], 'les deux marchent pendant le délai');
  await run('UPDATE api_keys SET old_until = UTC_TIMESTAMP() - INTERVAL 1 SECOND');
  assert.deepEqual([await call(key), await call(key2)], [401, 200]);
  await admin.post(`/admin/cles/${row.id}/revoquer`, PASSWORD);
  assert.equal(await call(key2), 401);
});

test('webhooks : signés, réessayés, sans donnée personnelle, sans accès au réseau privé', async () => {
  const admin = await administrator();
  const received = [];
  let answer = 500;
  const target = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(answer).end(); });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => target.once('listening', r));
  await admin.get('/admin/webhooks/nouveau');
  const made = await admin.post('/admin/webhooks/nouveau', { ...PASSWORD, name: 'Accueil', url: `http://127.0.0.1:${target.address().port}/x`, 'o:user.registered': '1' });
  const secret = /<code>([^<]+)<\/code>/.exec(made.body)[1];
  const { id, secret_box: box } = await one("SELECT * FROM webhooks WHERE name = 'Accueil'");
  assert.ok(!box.includes(secret));
  assert.ok(!(await admin.get(`/admin/webhooks/${id}`)).body.includes(secret));

  await learner('crochet@example.test');
  await deliverDue();
  assert.equal((await one('SELECT status FROM webhook_deliveries WHERE webhook_id = ?', [id])).status, 'attente', 'échec : nouvel essai prévu');
  answer = 200;
  await run('UPDATE webhook_deliveries SET next_at = UTC_TIMESTAMP()');
  await deliverDue();
  const { status, attempts } = await one('SELECT * FROM webhook_deliveries WHERE webhook_id = ?', [id]);
  assert.deepEqual([status, attempts, received.length], ['envoye', 2, 2]);
  const { headers, body } = received[1];
  assert.equal(headers['x-webhook-signature'], `sha256=${crypto.createHmac('sha256', secret).update(`${headers['x-webhook-timestamp']}.${body}`).digest('hex')}`);
  assert.doesNotMatch(body, /crochet|Kinshasa|Catholique/);
  target.close();
  assert.equal((await admin.post(`/admin/webhooks/${id}/supprimer`, PASSWORD)).status, 302);

  const { config } = await import('../src/config.js');
  config.localWebhooks = false;
  for (const url of ['http://example.org/', 'https://localhost/', 'https://127.0.0.1/', 'https://10.0.0.5/', 'https://192.168.1.1/', 'https://169.254.169.254/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fd00::1]/', 'https://2130706433/', 'https://a:b@example.org/', 'file:///etc/passwd', 'x']) assert.ok(badUrl(url), url);
  assert.equal(badUrl('https://example.org/recevoir'), null);
  config.localWebhooks = true;
});

