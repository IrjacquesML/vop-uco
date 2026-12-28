import { MARK_COLUMNS, withMarks } from './correction.js';
import { all, one } from './db.js';
import { isStaff } from './permissions.js';

export const slugify = (title) => title.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/œ/gi, 'oe').replace(/æ/gi, 'ae').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 150) || 'lecon';

/**
 * Leçons publiées, dans l'ordre, avec l'avancement de cette personne.
 * Une leçon s'ouvre quand toutes les précédentes ont été envoyées une fois ; sinon `blocker` est la leçon à faire d'abord.
 * Une leçon déjà commencée reste ouverte, et les administrateurs voient tout.
 * access : 'open' = toujours ouverte ; 'locked' = fermée à tous (`closed`), sans bloquer la suite. Une leçon envoyée reste lisible.
 */
export async function courseFor(user, { sequential_lessons: sequential } = { sequential_lessons: true }) {
  const lessons = withMarks(await all(`SELECT l.*, s.status, s.feedback, s.submitted_at, ${MARK_COLUMNS},
      (SELECT text FROM questions q WHERE q.lesson_id = l.id AND q.deleted_at IS NULL ORDER BY position LIMIT 1) AS first_question,
      (SELECT COUNT(*) FROM questions q WHERE q.lesson_id = l.id AND q.deleted_at IS NULL) AS question_count,
      (SELECT COUNT(*) FROM answers a JOIN questions q ON q.id = a.question_id AND q.deleted_at IS NULL WHERE a.submission_id = s.id AND a.text <> '') AS answered
    FROM lessons l LEFT JOIN submissions s ON s.lesson_id = l.id AND s.user_id = ?
    WHERE l.published = 1 AND l.deleted_at IS NULL ORDER BY l.number`, [user?.id ?? 0]));
  let blocker = null;
  let previous = null;
  for (const l of lessons) {
    l.previous = previous;
    const sent = l.status && l.status !== 'en_cours';
    l.closed = l.access === 'locked' && !sent && !isStaff(user);
    l.blocker = l.closed ? l : isStaff(user) || l.status || l.access === 'open' || !sequential ? null : blocker;
    if (l.access === 'locked') continue;
    if (!l.submitted_at) blocker ??= l;
    previous = l.number;
  }
  return lessons;
}

/** Leçon complète avec questions et versets. */
export async function fullLesson(field, value) {
  if (field !== 'id' && field !== 'slug') throw new Error('Champ invalide');
  const lesson = await one(`SELECT * FROM lessons WHERE ${field} = ?`, [value]);
  if (!lesson) return null;
  lesson.questions = await all('SELECT id, position, text, answer FROM questions WHERE lesson_id = ? AND deleted_at IS NULL ORDER BY position', [lesson.id]);
  const passages = await all(`SELECT p.* FROM passages p JOIN questions q ON q.id = p.question_id
    WHERE q.lesson_id = ? ORDER BY p.position`, [lesson.id]);
  const choices = await all(`SELECT c.* FROM choices c JOIN questions q ON q.id = c.question_id
    WHERE q.lesson_id = ? ORDER BY c.position`, [lesson.id]);
  for (const q of lesson.questions) {
    q.passages = passages.filter((p) => p.question_id === q.id);
    q.choices = choices.filter((c) => c.question_id === q.id);
  }
  return lesson;
}

export async function uniqueSlug(conn, title, exceptId = 0) {
  const base = slugify(title);
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const [rows] = await conn.query('SELECT id FROM lessons WHERE slug = ? AND id <> ?', [slug, exceptId]);
    if (!rows.length) return slug;
  }
}

/** Les propositions conservées gardent leur identifiant, donc les choix des élèves. */
async function saveChoices(conn, questionId, choices) {
  const [existing] = await conn.query('SELECT id FROM choices WHERE question_id = ?', [questionId]);
  const known = new Set(existing.map((c) => c.id));
  for (const [i, c] of choices.entries()) {
    if (known.delete(c.id)) await conn.query('UPDATE choices SET position=?, text=?, correct=? WHERE id=?', [i + 1, c.text, c.correct, c.id]);
    else await conn.query('INSERT INTO choices (question_id, position, text, correct) VALUES (?)', [[questionId, i + 1, c.text, c.correct]]);
  }
  if (known.size) await conn.query('DELETE FROM choices WHERE id IN (?)', [[...known]]);
}

/** Crée ou met à jour une leçon. Les questions conservées gardent leur identifiant, donc les réponses des élèves. */
export async function saveLesson(conn, id, lesson) {
  const slug = await uniqueSlug(conn, lesson.title, id ?? 0);
  const row = [lesson.number, slug, lesson.title, lesson.key_verse, lesson.key_verse_ref, lesson.accent,
    lesson.image ?? null, lesson.pdf ?? null, lesson.published, lesson.access ?? 'auto'];
  if (id) {
    await conn.query(`UPDATE lessons SET number=?, slug=?, title=?, key_verse=?, key_verse_ref=?, accent=?,
      image=?, pdf=?, published=?, access=? WHERE id=?`, [...row, id]);
  } else {
    const [res] = await conn.query(`INSERT INTO lessons
      (number, slug, title, key_verse, key_verse_ref, accent, image, pdf, published, access) VALUES (?)`, [row]);
    id = res.insertId;
  }

  const [existing] = await conn.query('SELECT id FROM questions WHERE lesson_id = ? AND deleted_at IS NULL', [id]);
  const known = new Set(existing.map((q) => q.id));
  const kept = new Set();
  for (const [i, q] of lesson.questions.entries()) {
    let qid = known.has(q.id) && !kept.has(q.id) ? q.id : null;
    if (qid) {
      await conn.query('UPDATE questions SET position=?, text=?, answer=? WHERE id=?', [i + 1, q.text, q.answer ?? '', qid]);
      await conn.query('DELETE FROM passages WHERE question_id = ?', [qid]);
    } else {
      const [res] = await conn.query('INSERT INTO questions (lesson_id, position, text, answer) VALUES (?)', [[id, i + 1, q.text, q.answer ?? '']]);
      qid = res.insertId;
    }
    kept.add(qid);
    await saveChoices(conn, qid, q.choices);
    if (q.passages.length) {
      await conn.query('INSERT INTO passages (question_id, position, ref, text) VALUES ?',
        [q.passages.map((p, j) => [qid, j + 1, p.ref, p.text])]);
    }
  }
  const removed = [...known].filter((q) => !kept.has(q));
  // Une question retirée disparaît du site, mais les réponses déjà données restent en base.
  if (removed.length) await conn.query('UPDATE questions SET deleted_at = UTC_TIMESTAMP() WHERE id IN (?)', [removed]);
  return id;
}
