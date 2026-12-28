import path from 'node:path';
import { Router } from 'express';
import { all, one, run, transaction } from '../db.js';
import { correctLesson, totalOf } from '../correction.js';
import { courseFor, fullLesson } from '../lessons.js';
import { isStaff } from '../permissions.js';
import { closeAllSessions, closeSession, hashPassword, httpError, openSession, requireUser, verifyPassword } from '../security.js';
import { pdfDir } from '../uploads.js';
import { emit } from '../webhooks.js';
import { PROFILE_FIELDS, readNewPassword, readProfile, text } from '../validation.js';

export const learner = Router();
const MAX_NOTES = 5000;

async function findLesson(req) {
  const lesson = await fullLesson('slug', req.params.slug);
  if (!lesson || lesson.deleted_at || (!lesson.published && !isStaff(req.user))) throw httpError(404, "Cette leçon n'existe pas ou n'est plus disponible.");
  const course = await courseFor(req.user, req.settings);
  const step = course.find((l) => l.id === lesson.id);
  if (step?.closed) throw Object.assign(httpError(403, 'Cette leçon est fermée pour le moment.'), { step });
  if (step?.blocker) throw Object.assign(httpError(403, `Cette leçon est verrouillée. Envoyez d'abord la leçon ${step.blocker.number}.`), { step });
  lesson.course = course;
  return lesson;
}

/** Une leçon verrouillée affiche une page qui dit quoi faire, au lieu d'une erreur. */
function showLocked(err, req, res, next) {
  if (!err.step || req.accepts(['html', 'json']) === 'json') return next(err);
  res.status(403).page('learner/locked', { title: err.step.title, lesson: err.step, blocker: err.step.blocker });
}

async function lessonPage(req, res, lesson, { status = 200, error = null, missing = [], read = false, unread = false } = {}) {
  const submission = await one('SELECT * FROM submissions WHERE user_id = ? AND lesson_id = ?', [req.user.id, lesson.id])
    ?? { status: 'en_cours', notes: '', feedback: '' };
  const rows = submission.id ? await all('SELECT question_id, choice_id, text FROM answers WHERE submission_id = ?', [submission.id]) : [];
  const neighbours = {
    previous: lesson.course.findLast((l) => l.number < lesson.number),
    following: lesson.course.find((l) => l.number > lesson.number),
  };
  const chosen = Object.fromEntries(rows.map((r) => [r.question_id, r.choice_id]));
  const written = Object.fromEntries(rows.map((r) => [r.question_id, r.text]));
  // Rien n'indique la bonne proposition tant que la leçon n'est pas envoyée.
  const correction = submission.status === 'en_cours' ? null : correctLesson(lesson, chosen);
  res.status(status).page('learner/lesson', {
    title: lesson.title, lesson, submission, ...neighbours, error, missing, read, unread,
    chosen, written, correction, scripts: ['/js/lesson.js'],
  });
}

learner.get('/lecons/:slug', requireUser, async (req, res) => lessonPage(req, res, await findLesson(req)));

learner.get('/lecons/:slug/pdf', requireUser, async (req, res) => {
  const lesson = await findLesson(req);
  if (!lesson.pdf || !req.settings.pdf_download) throw httpError(404, "Cette leçon n'a pas de dépliant à télécharger.");
  res.download(path.join(pdfDir, path.basename(lesson.pdf)), `Lecon-${String(lesson.number).padStart(2, '0')}-${lesson.slug}.pdf`);
});

learner.post('/lecons/:slug/reponses', requireUser, async (req, res) => {
  const lesson = await findLesson(req);
  const picks = lesson.questions.map((q) => ({ q, choice: q.choices.find((c) => String(c.id) === req.body[`answer_${q.id}`]) }));
  const answers = picks.filter((p) => p.choice);
  const submit = req.body.action === 'submit';
  const missing = submit ? picks.filter((p) => !p.choice && p.q.choices.length).map((p) => p.q.position) : [];

  const quota = req.settings.lessons_per_day;
  if (submit && quota && !isStaff(req.user)) {
    const { n } = await one('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ? AND lesson_id <> ? AND submitted_at > UTC_TIMESTAMP() - INTERVAL 1 DAY', [req.user.id, lesson.id]);
    if (n >= quota) throw httpError(429, `Vous avez déjà envoyé ${n} leçon${n > 1 ? 's' : ''} depuis hier. Prenez le temps de les relire et revenez demain. Vos réponses à cette leçon restent enregistrées.`);
  }

  const read = req.body.read === '1';
  const unread = submit && !read;

  await transaction(async (tx) => {
    await tx.query("INSERT INTO submissions (user_id, lesson_id, notes, feedback) VALUES (?, ?, '', '') ON DUPLICATE KEY UPDATE id = id", [req.user.id, lesson.id]);
    const [[submission]] = await tx.query('SELECT id, status FROM submissions WHERE user_id = ? AND lesson_id = ? FOR UPDATE', [req.user.id, lesson.id]);
    if (submission.status !== 'en_cours') throw httpError(409, 'Cette leçon est déjà envoyée : ses réponses ne peuvent plus être modifiées.');
    if (answers.length) {
      await tx.query('INSERT INTO answers (submission_id, question_id, choice_id, text) VALUES ? ON DUPLICATE KEY UPDATE choice_id = VALUES(choice_id), text = VALUES(text)',
        [answers.map((a) => [submission.id, a.q.id, a.choice.id, a.choice.text])]);
    }
    await tx.query('UPDATE submissions SET notes = ? WHERE id = ?', [text(req.body.notes).slice(0, MAX_NOTES), submission.id]);
    if (submit && !missing.length && !unread) {
      await tx.query("UPDATE submissions SET status = 'corrigee', submitted_at = UTC_TIMESTAMP(), reviewed_at = UTC_TIMESTAMP() WHERE id = ?", [submission.id]);
    }
  });

  if (submit && !missing.length && !unread) await emit('lesson.submitted', { eleve: req.user.id, lecon: lesson.number }).catch(console.error);

  if (req.accepts(['html', 'json']) === 'json') return res.json({ saved: true });
  if (missing.length || unread) {
    const todo = [];
    if (missing.length) todo.push(`répondre ${missing.length > 1 ? 'aux questions' : 'à la question'} ${missing.join(', ')}`);
    if (unread) todo.push('cocher la case « J’ai lu la leçon » en bas de page');
    return lessonPage(req, res, lesson, {
      status: 422, missing, read, unread, error: `Vos réponses sont enregistrées, mais il reste à ${todo.join(' et à ')} avant l'envoi.`,
    });
  }
  res.redirect(`/lecons/${lesson.slug}?ok=${submit ? 'envoyee' : 'enregistre'}`);
});

learner.get('/mon-parcours', requireUser, async (req, res) => {
  const lessons = await courseFor(req.user, req.settings);
  const sent = lessons.filter((l) => l.status === 'envoyee' || l.status === 'corrigee').length;
  const current = lessons.find((l) => l.status === 'en_cours') ?? lessons.find((l) => !l.status && !l.blocker);
  res.page('learner/progress', { title: 'Mon parcours', lessons, sent, current, total: totalOf(lessons) });
});

learner.use('/lecons', showLocked);

// ---- Profil
const profilePage = (req, res, extra = {}) => res.page('learner/profile', {
  title: 'Mon profil', values: req.user, errors: {}, passwordErrors: {}, deleteError: null, scripts: ['/js/profile.js'], ...extra,
});

learner.get('/profil', requireUser, (req, res) => profilePage(req, res));

learner.post('/profil', requireUser, async (req, res) => {
  const { values, errors } = readProfile(req.body);
  if (Object.keys(errors).length) return profilePage(req, res.status(422), { values: { ...req.user, ...values }, errors });
  await run('UPDATE users SET ? WHERE id = ?', [Object.fromEntries(PROFILE_FIELDS.map((f) => [f, values[f]])), req.user.id]);
  res.redirect('/profil?ok=profil');
});

learner.post('/profil/mot-de-passe', requireUser, async (req, res) => {
  const passwordErrors = {};
  if (!await verifyPassword(req.body.current ?? '', req.user.password_hash)) passwordErrors.current = 'Le mot de passe actuel est incorrect.';
  const password = readNewPassword(req.body, passwordErrors, req.settings.password_min);
  if (Object.keys(passwordErrors).length) return profilePage(req, res.status(422), { passwordErrors });
  await run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), req.user.id]);
  await closeAllSessions(req.user.id);
  await openSession(req, res, req.user.id);
  res.redirect('/profil?ok=motdepasse');
});

learner.post('/profil/supprimer', requireUser, async (req, res) => {
  let deleteError = null;
  if (isStaff(req.user)) deleteError = "Un compte administrateur se supprime depuis l'administration, par un super administrateur.";
  else if (!req.settings.self_delete) deleteError = "Pour supprimer votre compte, contactez l'église.";
  else if (!await verifyPassword(req.body.password ?? '', req.user.password_hash)) deleteError = 'Le mot de passe est incorrect.';
  if (deleteError) return profilePage(req, res.status(422), { deleteError });
  await closeSession(req, res);
  await run('DELETE FROM users WHERE id = ?', [req.user.id]);
  res.redirect('/?ok=supprime');
});
