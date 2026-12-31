// Parcours complets : visiteur, élève, administrateur.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { account, administrator, base, browser, createAdmin, install, learner, one, PASSWORD, picks, profile, run, storage } from './support/site.js';

test('les pages publiques répondent et le contenu des leçons demande un compte', async () => {
  const b = browser();
  for (const url of ['/', '/lecons', '/connexion', '/inscription', '/confidentialite']) assert.equal((await b.get(url)).status, 200, url);
  const intro = await b.get('/lecons/le-sabbat');
  assert.equal(intro.status, 200);
  assert.match(intro.body, /Cette leçon est verrouillée/);
  assert.doesNotMatch(intro.body, /Les questions de cette leçon/);
  const open = await b.get('/lecons/le-vrai-dieu');
  assert.match(open.body, /Créez un compte pour étudier/);
  assert.match(open.body, /Les questions de cette leçon/);
  assert.doesNotMatch(intro.body, /Ainsi furent achevés/);
  assert.match((await b.get('/lecons/le-sabbat/pdf')).location, /^\/connexion/);
  assert.match((await b.get('/mon-parcours')).location, /^\/connexion/);
  assert.match((await b.get('/admin')).location, /^\/connexion/);
  assert.equal((await b.get('/inexistante')).status, 404);
});

test("l'inscription exige la confession, l'adresse complète et le consentement", async () => {
  const b = browser();
  await b.get('/inscription');
  for (const field of ['confession', 'province', 'city', 'commune', 'quarter', 'street', 'house_number', 'consent']) {
    const res = await b.post('/inscription', account('incomplet@example.test', { [field]: '' }));
    assert.equal(res.status, 422, field);
  }
  assert.equal((await b.post('/inscription', account('incomplet@example.test', { confession: 'Autre' }))).status, 422);
  assert.equal((await b.post('/inscription', account('incomplet@example.test', { confession: 'Inventée' }))).status, 422);
  assert.equal(await one("SELECT id FROM users WHERE email = 'incomplet@example.test'"), null);

  await learner('double@example.test');
  const again = browser();
  await again.get('/inscription');
  assert.match((await again.post('/inscription', account('DOUBLE@example.test'))).body, /compte existe déjà/);
  const saved = await one("SELECT * FROM users WHERE email = 'double@example.test'");
  assert.equal(saved.role, 'user');
  assert.ok(saved.consent_at);
  assert.ok(!saved.password_hash.includes('motdepasse'));
});

test("un élève ne peut pas s'attribuer le rôle administrateur ni ouvrir l'administration", async () => {
  const b = browser();
  await b.get('/inscription');
  await b.post('/inscription', account('curieux@example.test', { role: 'admin' }));
  assert.equal((await one("SELECT role FROM users WHERE email = 'curieux@example.test'")).role, 'user');
  for (const url of ['/admin', '/admin/lecons', '/admin/utilisateurs', '/admin/utilisateurs.csv', '/admin/reponses']) assert.equal((await b.get(url)).status, 403, url);
  assert.equal((await b.post('/admin/lecons/1/supprimer')).status, 403);
  assert.equal((await b.upload('/admin/lecons', { title: 'Piratage' })).status, 403);
});

test('la connexion refuse un mauvais mot de passe, un jeton absent et une redirection externe', async () => {
  await learner('connexion@example.test');
  const b = browser();
  await b.get('/connexion');
  assert.equal((await b.post('/connexion', { email: 'connexion@example.test', password: 'faux' })).status, 401);
  assert.equal((await b.post('/connexion', { _csrf: 'faux', email: 'connexion@example.test', password: 'motdepasse-test' })).status, 403);
  await b.get('/connexion');
  const res = await b.post('/connexion', { email: 'connexion@example.test', password: 'motdepasse-test', next: '//evil.example' });
  assert.equal(res.location, '/mon-parcours');
});

test('un élève répond, envoie sa leçon, et reçoit la correction', async () => {
  const admin = await administrator();
  const b = await learner('etude@example.test');
  const page = await b.get('/lecons/le-vrai-dieu');
  assert.match(page.body, /Que tes œuvres sont en grand/);
  assert.equal([...page.body.matchAll(/type="radio"/g)].length, 28, 'sept questions, quatre propositions');
  const complete = await picks('le-vrai-dieu');
  const names = Object.keys(complete);

  const saved = await b.post('/lecons/le-vrai-dieu/reponses', { [names[0]]: complete[names[0]], notes: 'Ma <b>note</b>' }, { accept: 'application/json' });
  assert.deepEqual(JSON.parse(saved.body), { saved: true });
  const draft = (await b.get('/lecons/le-vrai-dieu')).body;
  assert.match(draft, /Ma &lt;b&gt;note/);
  assert.match(draft, new RegExp(`value="${complete[names[0]]}" required checked`));
  const early = await b.post('/lecons/le-vrai-dieu/reponses', { [names[0]]: complete[names[0]], [names[1]]: '999999', action: 'submit' });
  assert.equal(early.status, 422);
  assert.match(early.body, /questions 2, 3, 4, 5, 6, 7/);

  assert.match((await b.post('/lecons/le-vrai-dieu/reponses', { ...complete, read: '1', action: 'submit' })).location, /ok=envoyee/);
  assert.equal((await b.post('/lecons/le-vrai-dieu/reponses', complete)).status, 409, 'plus de modification après envoi');

  const id = /\/admin\/reponses\/(\d+)/.exec((await admin.get('/admin/reponses')).body)[1];
  assert.match((await admin.get(`/admin/reponses/${id}`)).body, /<b>10<\/b> sur 10[^]*7 bonnes réponses sur 7/);
  await admin.post(`/admin/reponses/${id}`, { feedback: 'Complétez la question 2.', action: 'return' });
  assert.match((await b.get('/lecons/le-vrai-dieu')).body, /Complétez la question 2/);
  assert.match((await b.post('/lecons/le-vrai-dieu/reponses', { ...complete, read: '1', action: 'submit' })).location, /ok=envoyee/);
  await admin.post(`/admin/reponses/${id}`, { feedback: 'Très bon travail.', action: 'validate' });
  assert.match((await b.get('/lecons/le-vrai-dieu')).body, /Très bon travail/);
  assert.match((await b.get('/lecons/le-vrai-dieu/pdf')).type, /pdf/);
});

test("les leçons s'ouvrent une à une, à l'envoi de la précédente", async () => {
  const b = await learner('verrou@example.test');
  const second = '/lecons/la-parole-de-dieu';
  const send = async (slug) => {
    const answers = await picks(slug.split('/').pop());
    const unread = await b.post(`${slug}/reponses`, { ...answers, action: 'submit' });
    assert.equal(unread.status, 422);
    assert.match(unread.body, /cocher la case « J’ai lu la leçon »/);
    assert.equal((await b.get(second)).status, 403, 'sans lecture confirmée, la suite reste fermée');
    return b.post(`${slug}/reponses`, { ...answers, read: '1', action: 'submit' });
  };
  const locked = await b.get(second);
  assert.equal(locked.status, 403);
  assert.match(locked.body, /Cette leçon est verrouillée[^]*Aller à la leçon 1/);
  assert.doesNotMatch(locked.body, /answer_/);
  assert.equal((await b.get(`${second}/pdf`)).status, 403, 'dépliant verrouillé');
  assert.equal((await b.post(`${second}/reponses`, { notes: 'x' })).status, 403);
  assert.equal((await b.post(`${second}/reponses`, { notes: 'x' }, { accept: 'application/json' })).status, 403);
  assert.equal(await one("SELECT s.id FROM submissions s JOIN users u ON u.id = s.user_id WHERE u.email = 'verrou@example.test'"), null, 'rien ne s’enregistre');

  await b.get('/lecons/le-vrai-dieu');
  await b.post('/lecons/le-vrai-dieu/reponses', { notes: 'brouillon' });
  assert.equal((await b.get(second)).status, 403, 'un brouillon ne suffit pas');
  assert.match((await send('/lecons/le-vrai-dieu')).location, /ok=envoyee/);
  assert.match((await b.get('/lecons/le-vrai-dieu')).body, /Passer à la leçon 2/);
  assert.equal((await b.get(second)).status, 200, 'ouverte sans attendre la correction');
  assert.equal((await b.get('/lecons/la-creation-du-monde')).status, 403);
  assert.equal([...(await b.get('/lecons')).body.matchAll(/card closed/g)].length, 18);

  // Une leçon renvoyée à compléter ne referme pas la suite.
  await run("UPDATE submissions s JOIN users u ON u.id = s.user_id SET s.status = 'en_cours' WHERE u.email = 'verrou@example.test'");
  assert.equal((await b.get(second)).status, 200);
  assert.equal((await (await administrator()).get('/lecons/le-sabbat')).status, 200, 'un administrateur voit tout');
});

test('le questionnaire est noté tout seul et la bonne réponse reste cachée avant l’envoi', async () => {
  const { n, bad } = await one(`SELECT COUNT(*) AS n, SUM(total <> 4 OR juste <> 1) AS bad FROM
    (SELECT q.id, COUNT(c.id) AS total, SUM(c.correct) AS juste FROM questions q LEFT JOIN choices c ON c.question_id = q.id GROUP BY q.id) t`);
  assert.deepEqual([n, Number(bad)], [160, 0], 'quatre propositions et une seule juste par question');

  const b = await learner('correction@example.test');
  const explanation = (await one('SELECT q.answer FROM questions q JOIN lessons l ON l.id = q.lesson_id WHERE l.number = 1 AND q.position = 1')).answer.slice(0, 20);
  const before = (await b.get('/lecons/le-vrai-dieu')).body;
  const answers = await picks('le-vrai-dieu', [2, 5]);
  const refused = (await b.post('/lecons/le-vrai-dieu/reponses', { ...answers, action: 'submit' })).body;
  for (const body of [before, refused, (await browser().get('/lecons/le-vrai-dieu')).body]) {
    assert.doesNotMatch(body, /Bonne réponse|class="good"|data-correct/);
    assert.ok(!body.includes(explanation), 'rien ne fuit avant l’envoi');
  }
  assert.match((await b.post('/lecons/le-vrai-dieu/reponses', { ...answers, read: '1', action: 'submit' })).location, /ok=envoyee/);
  const { body } = await b.get('/lecons/le-vrai-dieu');
  assert.match(body, /<b>7,1<\/b> sur 10[^]*5 bonnes réponses sur 7/);
  assert.equal([...body.matchAll(/class="good"/g)].length, 7);
  assert.equal([...body.matchAll(/class="wrong"/g)].length, 2);
  assert.ok(body.includes(explanation));

  // Réponses écrites d'avant le choix multiple : conservées et affichées, sans note.
  await run("UPDATE answers a JOIN submissions s ON s.id = a.submission_id JOIN users u ON u.id = s.user_id SET a.choice_id = NULL, a.text = 'Mon texte libre' WHERE u.email = 'correction@example.test'");
  const old = (await b.get('/lecons/le-vrai-dieu')).body;
  assert.match(old, /Mon texte libre/);
  assert.match(old, /par écrit, avant le passage au choix multiple/);

  // Mise à niveau : ce qui manque est ajouté, ce que l'administrateur a écrit est conservé.
  const [q1, q2] = await run('SELECT q.id FROM questions q JOIN lessons l ON l.id = q.lesson_id WHERE l.number = 20 ORDER BY q.position LIMIT 2');
  await run("UPDATE questions SET answer = 'Texte du pasteur' WHERE id = ?", [q1.id]);
  await run('DELETE FROM choices WHERE question_id = ?', [q2.id]);
  await run('ALTER TABLE answers DROP FOREIGN KEY fk_answers_choice, DROP COLUMN choice_id');
  await install();
  assert.equal((await one('SELECT answer FROM questions WHERE id = ?', [q1.id])).answer, 'Texte du pasteur');
  assert.equal((await one('SELECT COUNT(*) AS n FROM choices WHERE question_id = ?', [q2.id])).n, 4);
  assert.equal((await one('SELECT COUNT(*) AS n FROM choices')).n, 640);
});

test('mise à niveau : les propositions trop faciles sont remplacées une seule fois, sans réécrire le passé', async () => {
  const seed = async (name) => JSON.parse(await fs.promises.readFile(new URL(`../data/seed/${name}`, import.meta.url), 'utf8'));
  const [v1, v2] = await Promise.all(['choices-v1.json', 'choices-v2.json'].map(async (f) => (await seed(f))[1]));
  const old = v1.map((q, i) => (i === 3 ? v2[i] : q)); // une question déjà passée à la deuxième version
  const fresh = (await seed('answers.json'))[1].map((q) => q.choices.map((c) => c.text));
  const ids = (await run('SELECT q.id FROM questions q JOIN lessons l ON l.id = q.lesson_id WHERE l.number = 1 ORDER BY q.position')).map((q) => q.id);
  const texts = async (id) => (await run('SELECT text FROM choices WHERE question_id = ? ORDER BY position', [id])).map((c) => c.text);
  const rewind = async () => { for (const [i, id] of ids.entries()) for (const [p, text] of old[i].entries()) await run('UPDATE choices SET text = ? WHERE question_id = ? AND position = ?', [text, id, p + 1]); };

  await rewind();
  await run("DELETE FROM settings WHERE name = 'installed.choices-v4'");
  await run("UPDATE choices SET text = 'Texte du pasteur' WHERE question_id = ? AND position = 1", [ids[2]]);
  const b = await learner('mise-a-niveau@example.test');
  await b.get('/lecons/le-vrai-dieu');
  await b.post('/lecons/le-vrai-dieu/reponses', { ...await picks('le-vrai-dieu', [1]), read: '1', action: 'submit' });
  // Un administrateur a inversé les deux premières leçons : leurs questions sont mises à niveau quand même, et l'ordre reste le sien.
  const swap = async () => {
    const [first, second] = await run('SELECT id, number FROM lessons WHERE number IN (1, 2) ORDER BY number');
    await run('UPDATE lessons SET number = NULL WHERE id = ?', [first.id]);
    await run('UPDATE lessons SET number = 1 WHERE id = ?', [second.id]);
    await run('UPDATE lessons SET number = 2 WHERE id = ?', [first.id]);
  };
  await swap();
  await install();
  assert.equal((await one("SELECT number FROM lessons WHERE slug = 'le-vrai-dieu'")).number, 2);
  await swap();

  assert.deepEqual(await texts(ids[0]), fresh[0]);
  assert.deepEqual(await texts(ids[3]), fresh[3]);
  assert.deepEqual(await texts(ids[2]), ['Texte du pasteur', ...old[2].slice(1)], 'une question modifiée par un administrateur reste telle quelle');
  const { body } = await b.get('/lecons/le-vrai-dieu');
  assert.ok(body.includes(`<li class="wrong"><span>${old[0][0]}</span>`), 'l’élève revoit le texte qu’il avait choisi');
  assert.match(body, /<b>8,6<\/b> sur 10/);

  await rewind();
  await install();
  assert.deepEqual(await texts(ids[0]), old[0], 'la mise à niveau ne revient pas');
  for (const [i, id] of ids.entries()) for (const [p, text] of fresh[i].entries()) await run('UPDATE choices SET text = ? WHERE question_id = ? AND position = ?', [text, id, p + 1]);
});

test('un administrateur crée, modifie, masque et supprime une leçon', async () => {
  const admin = await administrator();
  const b = await learner('crud@example.test');
  const two = (right) => ['Oui', 'Non'].map((t, i) => ({ text: t, correct: i === right }));
  const lesson = (extra = {}) => ({
    number: '21', title: 'La prière', key_verse: 'Priez sans cesse.', key_verse_ref: '1 Thessaloniciens 5 : 17', accent: '#4e3376', published: '1',
    questions: JSON.stringify([{ text: 'Première ?', answer: 'Une explication', choices: two(0), passages: [{ ref: 'A 1', text: 'Texte A' }] }, { text: 'Deuxième ?', choices: two(1), passages: [] }]), ...extra,
  });
  const jpg = fs.readFileSync(new URL('../data/seed/images/lecon-01.jpg', import.meta.url));

  await admin.get('/admin/lecons/nouvelle');
  assert.equal((await admin.upload('/admin/lecons', lesson({ number: '1' }))).status, 422, 'numéro déjà pris');
  assert.equal((await admin.upload('/admin/lecons', lesson({ questions: '[]' }))).status, 422);
  for (const choices of [[], [{ text: 'Seule', correct: true }], two(9), two(0).map((c) => ({ ...c, correct: true })), [{ text: 'a', correct: true }, { text: 'A' }]]) {
    assert.equal((await admin.upload('/admin/lecons', lesson({ questions: JSON.stringify([{ text: 'Q', choices, passages: [] }]) }))).status, 422, JSON.stringify(choices));
  }
  assert.equal((await admin.upload('/admin/lecons', lesson(), { image: ['<svg onload=alert(1)>', 'x.jpg'] })).status, 422, 'faux JPEG refusé');
  assert.equal((await admin.upload('/admin/lecons', lesson(), { image: [jpg, 'c.jpg'] })).location, '/admin/lecons?ok=lecon');

  const row = await one('SELECT * FROM lessons WHERE number = 21');
  assert.equal(row.slug, 'la-priere');
  assert.ok(fs.existsSync(path.join(storage, 'images', row.image)));
  const [q1, q2] = await run('SELECT id FROM questions WHERE lesson_id = ? ORDER BY position', [row.id]);
  await run("INSERT INTO submissions (user_id, lesson_id, status, notes, feedback, submitted_at) SELECT u.id, l.id, 'envoyee', '', '', UTC_TIMESTAMP() FROM users u JOIN lessons l ON l.number < 21 WHERE u.email = 'crud@example.test'");
  await b.get('/lecons/la-priere');
  await b.post('/lecons/la-priere/reponses', await picks('la-priere'));

  assert.equal((await one('SELECT answer FROM questions WHERE id = ?', [q1.id])).answer, 'Une explication');
  assert.match((await admin.get(`/admin/lecons/${row.id}`)).body, /Une explication/);

  // Réordonner et supprimer : la réponse à la question conservée doit survivre.
  const c2 = await run('SELECT id FROM choices WHERE question_id = ? ORDER BY position', [q2.id]);
  const edited = JSON.stringify([{ id: q2.id, text: 'Deuxième, corrigée ?', choices: [{ id: c2[0].id, text: 'Oui', correct: true }, { id: c2[1].id, text: 'Non', correct: false }], passages: [] }, { text: 'Nouvelle ?', choices: two(0), passages: [] }]);
  assert.equal((await admin.upload(`/admin/lecons/${row.id}`, lesson({ questions: edited }))).status, 302);
  assert.ok((await one('SELECT deleted_at FROM questions WHERE id = ?', [q1.id])).deleted_at, 'question retirée, pas effacée');
  assert.equal((await run('SELECT text FROM answers WHERE question_id IN (?, ?)', [q1.id, q2.id])).length, 2, 'aucune réponse perdue');
  assert.equal((await one('SELECT image FROM lessons WHERE id = ?', [row.id])).image, row.image, "l'image est conservée");

  // La bonne réponse de la question conservée vient de changer : l'ancien choix devient faux.
  const now = await picks('la-priere');
  assert.match((await b.post('/lecons/la-priere/reponses', { ...now, [`answer_${q2.id}`]: String(c2[1].id), read: '1', action: 'submit' })).location, /ok=envoyee/);
  assert.match((await b.get('/lecons/la-priere')).body, /<b>5<\/b> sur 10[^]*1 bonne réponse sur 2/);
  assert.match((await admin.get('/admin/reponses')).body, /La prière/);

  await admin.post(`/admin/lecons/${row.id}/publication`);
  assert.equal((await b.get('/lecons/la-priere')).status, 404, 'leçon masquée');
  assert.equal((await admin.get(`/admin/lecons/${row.id}/supprimer`)).status, 200);
  await admin.post(`/admin/lecons/${row.id}/supprimer`);
  // À la corbeille : le travail de l'élève survit, et la restauration le rend.
  const works = async () => (await one('SELECT COUNT(*) AS n FROM answers a JOIN submissions s ON s.id = a.submission_id WHERE s.lesson_id = ?', [row.id])).n;
  const kept = await works();
  assert.ok(kept > 0);
  assert.equal((await one('SELECT number FROM lessons WHERE id = ?', [row.id])).number, null);
  assert.equal((await admin.get(`/admin/lecons/${row.id}`)).status, 404);
  assert.equal((await b.get('/lecons/la-priere')).status, 404);
  assert.equal((await admin.get(`/admin/reponses/${(await one('SELECT id FROM submissions WHERE lesson_id = ?', [row.id])).id}`)).status, 200);
  await admin.post(`/admin/lecons/${row.id}/restaurer`);
  await admin.post(`/admin/lecons/${row.id}/publication`);
  assert.match((await b.get('/lecons/la-priere')).body, /<b>5<\/b> sur 10[^]*1 bonne réponse sur 2/);
  await admin.post(`/admin/lecons/${row.id}/supprimer`);
  assert.equal((await admin.post(`/admin/lecons/${row.id}/effacer`, { title: 'La prière' })).status, 422, 'mot de passe demandé');
  assert.equal((await admin.post(`/admin/lecons/${row.id}/effacer`, { title: 'Autre', ...PASSWORD })).status, 422, 'titre à recopier');
  assert.equal(await works(), kept);
  assert.equal((await admin.post(`/admin/lecons/${row.id}/effacer`, { title: 'La prière', ...PASSWORD })).status, 302);
  assert.equal(await one('SELECT id FROM lessons WHERE id = ?', [row.id]), null);

  // Le fichier reste dans la médiathèque jusqu'à sa suppression.
  const media = await one('SELECT id FROM media WHERE file = ?', [row.image]);
  assert.ok(fs.existsSync(path.join(storage, 'images', row.image)));
  assert.equal((await admin.post(`/admin/medias/${media.id}/supprimer`, PASSWORD)).status, 302);
  assert.ok(!fs.existsSync(path.join(storage, 'images', row.image)));
});

test('un administrateur se crée seulement en ligne de commande', async () => {
  const b = await learner('promu@example.test');
  assert.equal((await b.get('/installation')).status, 404);
  assert.equal((await b.post('/installation', { first_name: 'X', last_name: 'Y', email: 'x@example.test', password: 'motdepasse-x', password_confirm: 'motdepasse-x' })).status, 404);
  assert.equal(await one("SELECT id FROM users WHERE email = 'x@example.test'"), null);
  assert.equal((await createAdmin(['x@example.test', 'X', 'Y', 'court', 'court'])).code, 1);
  assert.equal((await createAdmin(['x@example.test', 'X', 'Y', 'motdepasse-x', 'different-x'])).code, 1);
  assert.equal((await createAdmin(['promu@example.test', 'non'])).code, 1);
  assert.equal((await one("SELECT role FROM users WHERE email = 'promu@example.test'")).role, 'user');
  const done = await createAdmin(['promu@example.test', 'oui']);
  assert.equal(done.code, 0, done.output);
  assert.equal((await one("SELECT role FROM users WHERE email = 'promu@example.test'")).role, 'super');
});

test('un administrateur gère les comptes', async () => {
  const admin = await administrator();
  const b = await learner('gestion@example.test');
  const { id } = await one("SELECT id FROM users WHERE email = 'gestion@example.test'");
  assert.match((await admin.get('/admin/utilisateurs?q=gestion')).body, /gestion@example\.test/);
  assert.match((await admin.get(`/admin/utilisateurs/${id}`)).body, /Avenue Test/);

  const reset = await admin.post(`/admin/utilisateurs/${id}/mot-de-passe`, PASSWORD);
  const password = /<code>([^<]+)<\/code>/.exec(reset.body)[1];
  assert.match((await b.get('/mon-parcours')).location, /connexion/, 'ancienne session fermée');
  await b.get('/connexion');
  assert.equal((await b.post('/connexion', { email: 'gestion@example.test', password })).status, 302);

  const suspend = (data) => admin.post(`/admin/utilisateurs/${id}/suspendre`, { ...PASSWORD, ...data });
  assert.equal((await suspend({ duration: '7' })).status, 422, 'motif demandé');
  await suspend({ duration: '7', reason: 'Propos déplacés' });
  assert.match((await b.get('/mon-parcours')).location, /connexion/, 'déconnecté');
  await b.get('/connexion');
  assert.match((await b.post('/connexion', { email: 'gestion@example.test', password })).body, /suspendu jusqu[^]*Propos déplacés/);
  assert.doesNotMatch((await b.post('/connexion', { email: 'gestion@example.test', password: 'faux' })).body, /Propos/, 'motif réservé à la personne');
  await run("UPDATE users SET suspended_until = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?", [id]);
  assert.equal((await b.post('/connexion', { email: 'gestion@example.test', password })).status, 302, 'la suspension se termine seule');
  await suspend({ duration: 'ban', reason: 'x' });
  assert.match((await admin.get('/admin/utilisateurs?etat=banni')).body, /gestion@example/);
  await admin.post(`/admin/utilisateurs/${id}/reactiver`);
  await b.get('/connexion');
  assert.equal((await b.post('/connexion', { email: 'gestion@example.test', password })).status, 302);
  await admin.post(`/admin/utilisateurs/${id}/sessions`);
  assert.match((await b.get('/mon-parcours')).location, /connexion/, 'sessions fermées');

  await admin.get(`/admin/utilisateurs/${id}/modifier`);
  assert.equal((await admin.post(`/admin/utilisateurs/${id}/modifier`, { ...profile, email: 'admin@example.test' })).status, 422, 'adresse déjà prise');
  assert.equal((await admin.post(`/admin/utilisateurs/${id}/modifier`, { ...profile, city: 'Boma', email: 'gestion@example.test', role: 'super' })).status, 302);
  assert.deepEqual({ ...await one('SELECT city, role FROM users WHERE id = ?', [id]) }, { city: 'Boma', role: 'user' });

  await run("UPDATE users SET last_name = '=1+1' WHERE id = ?", [id]);
  assert.match((await admin.get('/admin/utilisateurs.csv?q=gestion')).body, /"'=1\+1"/);
  const self = await one("SELECT id FROM users WHERE email = 'admin@example.test'");
  assert.equal((await admin.post(`/admin/utilisateurs/${self.id}/supprimer`, PASSWORD)).status, 400, 'un administrateur ne supprime pas son propre compte');
  assert.equal((await admin.post(`/admin/utilisateurs/${id}/supprimer`)).status, 422, 'mot de passe demandé');
  await admin.post(`/admin/utilisateurs/${id}/supprimer`, PASSWORD);
  assert.equal(await one('SELECT id FROM users WHERE id = ?', [id]), null);
  await admin.post('/admin/coordonnees', { church_name: 'Église de test' });
  assert.match((await browser().get('/')).body, /Église de test/);
});

test('un élève modifie son profil, son mot de passe, puis supprime son compte', async () => {
  const b = await learner('profil@example.test');
  await b.get('/profil');
  assert.match((await b.post('/profil', { ...profile, city: 'Matadi' })).location, /ok=profil/);
  assert.equal((await one("SELECT city FROM users WHERE email = 'profil@example.test'")).city, 'Matadi');
  const change = { password: 'nouveau-secret', password_confirm: 'nouveau-secret' };
  assert.equal((await b.post('/profil/mot-de-passe', { ...change, current: 'faux' })).status, 422);
  assert.match((await b.post('/profil/mot-de-passe', { ...change, current: 'motdepasse-test' })).location, /ok=motdepasse/);
  assert.equal((await b.get('/profil')).status, 200, 'reste connecté');
  assert.equal((await b.post('/profil/supprimer', { password: 'faux' })).status, 422);
  assert.equal((await b.post('/profil/supprimer', { password: 'nouveau-secret' })).location, '/?ok=supprime');
  assert.equal(await one("SELECT id FROM users WHERE email = 'profil@example.test'"), null);
});

/** Suit tous les liens et fichiers internes à partir de quelques pages ; renvoie les adresses visitées. */
async function crawl(b, starts) {
  const seen = new Set(starts), queue = [...starts], problems = [];
  while (queue.length) {
    const url = queue.shift();
    const res = await b.get(url);
    const redirected = res.status === 302 && res.location.startsWith('/');
    if (res.status !== 200 && !redirected) problems.push(`${res.status} ${url}`);
    const links = redirected ? [res.location] : [];
    if (res.type?.includes('text/html')) {
      const visible = res.body.replace(/<script[^]*?<\/script>/g, '');
      if (/undefined|\[object |NaN|Invalid Date|<%/.test(visible)) problems.push(`contenu anormal : ${url}`);
      if (!/<h1[ >]/.test(visible)) problems.push(`sans titre : ${url}`);
      for (const [, raw] of visible.matchAll(/(?:href|src|data-image)="([^"]*)"/g)) {
        const target = raw.replace(/&amp;/g, '&').replace(/&#39;/g, "'");
        if (/^(#|mailto:|tel:|data:)/.test(target)) continue;
        const u = new URL(target, base + url);
        if (u.origin !== base) problems.push(`lien externe ${target} sur ${url}`);
        else links.push(u.pathname + u.search);
      }
    }
    for (const l of links) if (!seen.has(l)) { seen.add(l); queue.push(l); }
  }
  assert.deepEqual(problems, []);
  return seen;
}

test('tous les liens fonctionnent pour un visiteur, un élève et un administrateur', async (t) => {
  const admin = await administrator();
  const b = await learner('parcours@example.test');
  const student = await one("SELECT id FROM users WHERE email = 'parcours@example.test'");
  // Assez de comptes et de travaux pour faire apparaître la pagination et chaque état.
  await run(`INSERT INTO users (first_name, last_name, email, confession, password_hash) VALUES ?`,
    [Array.from({ length: 30 }, (_, i) => [`P${i}`, "D'Essai & Co", `page${i}@example.test`, 'Évangélique / Pentecôtiste', 'x'])]);
  await run(`INSERT INTO submissions (user_id, lesson_id, status, notes, feedback, submitted_at)
    SELECT ?, id, ELT(1 + number % 3, 'en_cours', 'envoyee', 'corrigee'), 'Note', IF(number % 3 = 2, 'Bien', ''), IF(number % 3 = 0, NULL, UTC_TIMESTAMP()) FROM lessons`, [student.id]);

  const visitor = await crawl(browser(), ['/']);
  const pupil = await crawl(b, ['/', '/lecons', '/mon-parcours', '/profil']);
  const manager = await crawl(admin, ['/admin', '/profil', '/mon-parcours']);
  t.diagnostic(`adresses : visiteur ${visitor.size}, élève ${pupil.size}, administrateur ${manager.size}`);
  for (let n = 1; n <= 20; n++) {
    const { slug, id } = await one('SELECT slug, id FROM lessons WHERE number = ?', [n]);
    assert.ok(visitor.has(`/lecons/${slug}`) && pupil.has(`/lecons/${slug}`) && pupil.has(`/lecons/${slug}/pdf`));
    assert.ok(manager.has(`/admin/lecons/${id}`) && manager.has(`/admin/lecons/${id}/supprimer`));
  }
  assert.ok([...manager].some((u) => u.includes('page=2')), 'pagination visitée');
});

test('chaque leçon est notée sur 10, chez l’élève comme dans l’administration', async () => {
  const { MARK_COLUMNS, markOf, totalOf } = await import('../src/correction.js');
  assert.deepEqual([[7, 7], [5, 7], [6, 7], [1, 8], [0, 8], [0, 0]].map((x) => markOf(...x)), [10, 7.1, 8.6, 1.3, 0, null]);
  assert.deepEqual(totalOf([{ mark: 10 }, { mark: 7.1 }, { mark: null }]), { points: 17.1, out: 20, average: 8.6 });
  assert.equal(totalOf([{ mark: null }]), null);
  // Le rapport calcule en SQL, le site en JavaScript : même arrondi partout.
  const pairs = Array.from({ length: 30 }, (_, g) => Array.from({ length: g + 2 }, (_x, r) => [r, g + 1])).flat();
  const sql = await run(pairs.map(([r, g]) => `SELECT ROUND(100 * ${r} / ${g}) AS t`).join(' UNION ALL '));
  pairs.forEach(([r, g], i) => assert.equal(Number(sql[i].t) / 10, markOf(r, g), `${r} sur ${g}`));

  const b = await learner('note@example.test');
  const admin = await administrator();
  const { id } = await one("SELECT id FROM users WHERE email = 'note@example.test'");
  // Deux erreurs à la première leçon ; la deuxième est commencée, tout juste, mais pas envoyée.
  await b.get('/lecons/le-vrai-dieu');
  await b.post('/lecons/le-vrai-dieu/reponses', { ...await picks('le-vrai-dieu', [2, 5]), read: '1', action: 'submit' });
  const { slug } = await one('SELECT slug FROM lessons WHERE number = 2');
  await b.get(`/lecons/${slug}`);
  await b.post(`/lecons/${slug}/reponses`, { ...await picks(slug), action: 'save' });
  for (const [who, url] of [[b, '/mon-parcours'], [b, '/lecons'], [admin, `/admin/utilisateurs/${id}`]]) {
    const { body } = await who.get(url);
    assert.match(body, /7,1\/10/, url);
    assert.doesNotMatch(body, />10\/10</, `${url} : la note d'une leçon en cours ne se voit pas`);
  }
  assert.match((await b.get('/mon-parcours')).body, /<b>7,1<\/b> sur 10[^]*7,1 points sur 10/);
  assert.match((await admin.get('/admin/reponses')).body, /7,1\/10/);
  assert.match((await admin.get('/admin')).body, /7,1\/10/);
  const rows = await run(`SELECT s.status, ${MARK_COLUMNS} FROM submissions s WHERE s.user_id = ? ORDER BY s.id`, [id]);
  assert.deepEqual(rows.map((r) => r.graded), [7, null]);

  await b.post(`/lecons/${slug}/reponses`, { ...await picks(slug), read: '1', action: 'submit' });
  assert.match((await b.get('/mon-parcours')).body, /<b>8,6<\/b> sur 10[^]*17,1 points sur 20/);
  assert.match((await admin.get(`/admin/utilisateurs/${id}`)).body, /8,6\/10<\/b>, soit 17,1 points sur 20/);
});
