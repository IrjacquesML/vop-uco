// Correction automatique d'un questionnaire à choix multiple.
// Chaque leçon vaut 10 points, quel que soit son nombre de questions. Une note a une décimale (6 sur 7 donne 8,6).

/** Note sur 10, ou null si rien n'est noté. */
export const markOf = (right, graded) => (Number(graded) ? Math.round(100 * Number(right) / Number(graded)) / 10 : null);

/** Moyenne à une décimale. Les notes sont additionnées en dixièmes, pour un arrondi exact. */
export const averageOf = (tenths, count) => (Number(count) ? Math.round(Number(tenths) / Number(count)) / 10 : null);

/** Points obtenus, points possibles et moyenne des leçons notées. */
export function totalOf(rows) {
  const marks = rows.filter((r) => r.mark !== null && r.mark !== undefined).map((r) => Math.round(r.mark * 10));
  const tenths = marks.reduce((sum, m) => sum + m, 0);
  return marks.length ? { points: tenths / 10, out: marks.length * 10, average: averageOf(tenths, marks.length) } : null;
}
export const showMark = (n) => String(n).replace('.', ',');

const PICKED = 'FROM answers a JOIN questions q ON q.id = a.question_id AND q.deleted_at IS NULL JOIN choices c ON c.id = a.choice_id WHERE a.submission_id = s.id';
/** Colonnes à ajouter à une requête sur submissions s. Rien n'en sort tant que la leçon n'est pas envoyée. */
export const MARK_COLUMNS = `IF(s.status <> 'en_cours', (SELECT SUM(c.correct) ${PICKED}), NULL) AS good, IF(s.status <> 'en_cours', (SELECT COUNT(*) ${PICKED}), NULL) AS graded`;
export function withMarks(rows) {
  for (const r of rows) r.mark = markOf(r.good, r.graded);
  return rows;
}

/**
 * chosen : { [id de la question]: id de la proposition choisie }.
 * Une question sans choix enregistré (réponse écrite avant le choix multiple) n'est pas notée.
 */
export function correctLesson(lesson, chosen) {
  const byQuestion = {};
  let right = 0;
  let graded = 0;
  for (const q of lesson.questions) {
    const choice = q.choices.find((c) => c.id === chosen[q.id]);
    byQuestion[q.id] = choice ? Boolean(choice.correct) : null;
    if (!choice) continue;
    graded++;
    if (choice.correct) right++;
  }
  return { byQuestion, right, graded, mark: markOf(right, graded) };
}
