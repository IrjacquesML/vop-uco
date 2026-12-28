// Rapport PDF : droits, période, exactitude des chiffres.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { administrator, base, browser, learner, one, picks, run } from './support/site.js';

const { collect, periodOf, series, today } = await import('../src/report.js');
const PARTS = ['inscriptions', 'lecons', 'eleves', 'administration'];
const url = (o = {}, parts = []) => `/admin/rapports/pdf?${new URLSearchParams({ periode: 'tout', ...o, ...Object.fromEntries(parts.map((p) => [`s:${p}`, '1'])) })}`;
async function staff(email, permissions) {
  const b = await learner(email);
  const { insertId } = await run('INSERT INTO roles (name) VALUES (?)', [email]);
  if (permissions.length) await run('INSERT INTO role_permissions (role_id, permission) VALUES ?', [permissions.map((p) => [insertId, p])]);
  await run("UPDATE users SET role = 'admin', role_id = ? WHERE email = ?", [insertId, email]);
  return b;
}

test('le rapport est un PDF, réservé aux administrateurs et noté au journal', async () => {
  const visitor = browser(), pupil = await learner('rapport-eleve@example.test');
  assert.match((await visitor.get(url())).location, /connexion/);
  assert.equal((await pupil.get(url())).status, 403);
  const admin = await administrator();
  const res = await admin.get(url({}, PARTS));
  assert.equal(res.status, 200);
  assert.match(res.body, /^%PDF-1\.\d/);
  assert.match(res.body, /%%EOF\s*$/);
  const trace = await one("SELECT * FROM audit_log WHERE action = 'report.generate' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(JSON.parse(trace.after_diff).parties, PARTS);
  assert.match((await admin.get('/admin')).body, /href="\/admin\/rapports"/);
  assert.ok(base);
});

test('chaque partie du rapport suit les permissions du rôle', async () => {
  const cases = [
    [[], []],
    [['users.view'], ['inscriptions']],
    [['lessons.edit'], ['lecons']],
    [['works.manage', 'users.view'], ['inscriptions', 'lecons']],
    [['users.view', 'users.export'], ['inscriptions']],
    [['works.manage', 'users.view', 'users.export'], ['inscriptions', 'lecons', 'eleves']],
  ];
  for (const [i, [permissions, allowed]] of cases.entries()) {
    const b = await staff(`rapport-${i}@example.test`, permissions);
    const page = (await b.get('/admin/rapports')).body;
    for (const part of PARTS) {
      const ok = allowed.includes(part);
      assert.equal((await b.get(url({}, [part]))).status, ok ? 200 : 403, `${permissions} : ${part}`);
      assert.equal(page.includes(`name="s:${part}"`), ok, `case ${part} pour ${permissions}`);
    }
    assert.equal((await b.get(url())).status, 200, 'le rapport de base est ouvert à tout administrateur');
  }
});

test('les dates sont contrôlées et le nombre de rapports est limité', async () => {
  const b = await staff('rapport-limite@example.test', []);
  for (const o of [{ du: '', au: '' }, { du: '2026-02-30', au: '2026-03-01' }, { du: '2026-03-02', au: '2026-03-01' }, { du: '2026-01-01', au: '2999-01-01' }, { du: "x' OR 1=1", au: today() }, { du: '1900-01-01', au: today() }]) {
    assert.equal((await b.get(url({ periode: 'dates', ...o }))).status, 422, JSON.stringify(o));
  }
  assert.equal((await b.get(url({ periode: 'inconnue' }))).status, 422);
  assert.equal((await b.get(url({ periode: 'dates', du: today(), au: today() }))).status, 200);
  for (const periode of ['mois', 'dernier', 'trimestre', 'annee']) assert.equal((await b.get(url({ periode }))).status, 200, periode);
  let status;
  for (let i = 0; i < 27; i++) ({ status } = await b.get(url()));
  assert.equal(status, 429);
});

test('les chiffres du rapport sont exacts', async () => {
  const period = { from: '2025-03-01', to: '2025-03-10' };
  const [b, c] = [await learner('chiffre-a@example.test'), await learner('chiffre-b@example.test')];
  const ids = await run("SELECT id FROM users WHERE email LIKE 'chiffre-_@example.test' ORDER BY email");
  // Minuit à Kinshasa est 23 h la veille en UTC : la première inscription compte, la seconde non.
  await run("UPDATE users SET created_at = '2025-02-28 23:00:00' WHERE id = ?", [ids[0].id]);
  await run("UPDATE users SET created_at = '2025-02-28 22:59:59' WHERE id = ?", [ids[1].id]);
  const lesson = await one('SELECT id, slug FROM lessons WHERE number = 1');
  for (const who of [b, c]) {
    await who.get(`/lecons/${lesson.slug}`);
    assert.equal((await who.post(`/lecons/${lesson.slug}/reponses`, { ...await picks(lesson.slug), read: '1', action: 'submit' })).status, 302);
  }
  const works = await run('SELECT id, user_id FROM submissions WHERE user_id IN (?)', [ids.map((i) => i.id)]);
  // Un élève a tout juste ; l'autre se trompe à sa première question.
  const [first] = await run('SELECT id FROM questions WHERE lesson_id = ? AND deleted_at IS NULL ORDER BY position', [lesson.id]);
  const right = await run('SELECT q.id, MAX(IF(c.correct, c.id, 0)) AS good, MAX(IF(c.correct, 0, c.id)) AS bad FROM questions q JOIN choices c ON c.question_id = q.id WHERE q.lesson_id = ? AND q.deleted_at IS NULL GROUP BY q.id', [lesson.id]);
  for (const w of works) for (const q of right) await run('UPDATE answers SET choice_id = ? WHERE submission_id = ? AND question_id = ?', [w === works[0] && q.id === first.id ? q.bad : q.good, w.id, q.id]);
  await run("UPDATE submissions SET submitted_at = '2025-03-10 22:59:59' WHERE id = ?", [works[0].id]);
  await run("UPDATE submissions SET submitted_at = '2025-03-10 23:00:00' WHERE id = ?", [works[1].id]);

  const r = await collect(period, PARTS);
  assert.deepEqual([r.now.users, r.now.sent, r.now.learners], [1, 1, 1]);
  assert.equal(r.now.mark, Math.round((right.length - 1) / right.length * 100) / 10);
  assert.deepEqual([r.before.users, r.before.sent, r.state.users], [1, 0, 2]);
  assert.equal(r.chart.points.length, 10);
  assert.deepEqual(r.chart.points.at(-1), { label: '10/03', value: 1 });
  assert.deepEqual(r.sections.inscriptions.chart.points[0], { label: '01/03', value: 1 });
  const row = r.sections.lecons.lessons.find((l) => l.id === lesson.id);
  assert.deepEqual([row.sent, row.mark], [1, r.now.mark]);
  assert.deepEqual(r.sections.eleves.learners.map((l) => l.sent).sort(), [0, 1]);
  assert.deepEqual(r.sections.eleves.learners.map((l) => l.mark).filter(Boolean), [r.now.mark]);
  assert.equal(r.sections.administration.broken, null);
  // Les totaux des graphiques et des tableaux retombent sur le chiffre annoncé.
  const whole = await collect(await periodOf('tout'), PARTS);
  const sum = (list, key) => list.reduce((t, x) => t + x[key], 0);
  assert.equal(sum(whole.chart.points, 'value'), whole.now.sent);
  assert.equal(sum(whole.sections.inscriptions.confessions, 'n'), whole.now.users);
  assert.equal(sum(whole.sections.inscriptions.chart.points, 'value'), whole.now.users);

  for (const [from, to, word, n] of [['2025-01-01', '2025-01-31', 'jour', 31], ['2025-01-01', '2025-03-31', 'semaine', 14], ['2025-01-01', '2025-12-31', 'mois', 12], ['2020-01-01', '2025-12-31', 'année', 6]]) {
    const s = series([], { from, to });
    assert.deepEqual([s.word, s.points.length], [word, n]);
  }
});
