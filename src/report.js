// Chiffres du rapport PDF. Chaque partie n'est calculée que pour les personnes qui y ont droit.
import { brokenTrace } from './audit.js';
import { averageOf } from './correction.js';
import { all, one } from './db.js';
import { can } from './permissions.js';

/** needs : toutes ces permissions sont demandées ; any : une seule suffit. */
export const SECTIONS = {
  inscriptions: { label: 'Inscriptions', hint: 'Évolution, confessions religieuses, provinces et villes', needs: ['users.view'] },
  lecons: { label: 'Leçons', hint: 'Envois et note moyenne de chaque leçon, questions les plus difficiles', any: ['works.manage', 'lessons.edit'] },
  eleves: { label: 'Liste des élèves', hint: 'Nom, ville, téléphone, avancement et note moyenne de chaque élève', needs: ['users.view', 'users.export', 'works.manage'] },
  administration: { label: 'Administration', hint: 'Administrateurs, actions notées au journal et état du journal', needs: ['super'] },
};
export const mayRead = (user, { needs, any }) => (needs ? needs.every((p) => can(user, p)) : any.some((p) => can(user, p)));

export const PERIODS = { mois: 'Ce mois-ci', dernier: 'Le mois dernier', trimestre: 'Les 90 derniers jours', annee: 'Cette année', tout: 'Depuis le début', dates: 'Dates au choix' };
export const MAX_LEARNERS = 2000;

const DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const shift = (date, days) => iso(Date.parse(date) + days * DAY);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
/** Date à Kinshasa (une heure de plus que les dates enregistrées, toute l'année). */
export const today = () => iso(Date.now() + 3600e3);
export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && iso(Date.parse(v)) === v;

/** Premier et dernier jour compris ; null si les dates choisies ne conviennent pas. */
export async function periodOf(name, from, to) {
  const now = today();
  if (name === 'mois') return { from: `${now.slice(0, 8)}01`, to: now };
  if (name === 'dernier') {
    const end = shift(`${now.slice(0, 8)}01`, -1);
    return { from: `${end.slice(0, 8)}01`, to: end };
  }
  if (name === 'trimestre') return { from: shift(now, -89), to: now };
  if (name === 'annee') return { from: `${now.slice(0, 5)}01-01`, to: now };
  if (name === 'tout') {
    const { first } = await one("SELECT DATE_FORMAT(MIN(d) + INTERVAL 1 HOUR, '%Y-%m-%d') AS first FROM (SELECT MIN(created_at) AS d FROM users WHERE role = 'user' UNION ALL SELECT MIN(submitted_at) FROM submissions) t");
    return { from: first ?? now, to: now, whole: true };
  }
  if (name !== 'dates' || !isDate(from) || !isDate(to) || from > to || to > now || from < '2000-01-01') return null;
  return { from, to };
}

const between = (column) => `${column} >= ? - INTERVAL 1 HOUR AND ${column} < ? + INTERVAL 1 DAY - INTERVAL 1 HOUR`;
const SENT = "s.status <> 'en_cours' AND u.role = 'user'";
const percent = (right, graded) => (Number(graded) ? Math.round(Number(right) / Number(graded) * 100) : null);

// ---- Graphiques : par jour, semaine, mois ou année selon la durée
const MONTHS = ['janv.', 'févr.', 'mars', 'avril', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const STEPS = {
  day: { word: 'jour', key: (d) => d, label: (k) => `${k.slice(8)}/${k.slice(5, 7)}` },
  week: { word: 'semaine', key: (d) => shift(d, -((new Date(d).getUTCDay() + 6) % 7)), label: (k) => `${k.slice(8)}/${k.slice(5, 7)}` },
  month: { word: 'mois', key: (d) => d.slice(0, 7), label: (k) => `${MONTHS[k.slice(5) - 1]} ${k.slice(2, 4)}` },
  year: { word: 'année', key: (d) => d.slice(0, 4), label: (k) => k },
};
export function series(rows, { from, to }) {
  const days = daysBetween(from, to);
  const step = STEPS[days <= 31 ? 'day' : days <= 126 ? 'week' : days <= 1100 ? 'month' : 'year'];
  const totals = new Map();
  for (let i = 0; i < days; i++) totals.set(step.key(shift(from, i)), 0);
  for (const { day, n } of rows) totals.set(step.key(day), (totals.get(step.key(day)) ?? 0) + n);
  return { word: step.word, points: [...totals].map(([key, value]) => ({ label: step.label(key), value })) };
}
const perDay = (table, column, where, range) => all(`SELECT DATE_FORMAT(${column} + INTERVAL 1 HOUR, '%Y-%m-%d') AS day, COUNT(*) AS n FROM ${table} WHERE ${where} AND ${between(column)} GROUP BY day`, range);

async function counts(range) {
  const [users, works, score] = await Promise.all([
    one(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND ${between('created_at')}`, range),
    one(`SELECT COUNT(*) AS n, COUNT(DISTINCT s.user_id) AS learners FROM submissions s JOIN users u ON u.id = s.user_id WHERE ${SENT} AND ${between('s.submitted_at')}`, range),
    one(`SELECT SUM(tenths) AS tenths, COUNT(*) AS n FROM ${marked(between('s.submitted_at'))}`, range),
  ]);
  return { users: users.n, sent: works.n, learners: works.learners, mark: averageOf(score.tenths, score.n) };
}
const GRADED = `FROM submissions s JOIN users u ON u.id = s.user_id JOIN answers a ON a.submission_id = s.id
  JOIN questions q ON q.id = a.question_id AND q.deleted_at IS NULL JOIN choices c ON c.id = a.choice_id WHERE ${SENT}`;
/** Une ligne par leçon envoyée et notée, avec sa note en dixièmes (comme correction.js). */
const marked = (where) => `(SELECT s.user_id, s.lesson_id, ROUND(100 * SUM(c.correct) / COUNT(*)) AS tenths ${GRADED} AND ${where} GROUP BY s.id, s.user_id, s.lesson_id) m`;

const readers = {
  async inscriptions(period, range) {
    const group = (column) => all(`SELECT ${column} AS label, COUNT(*) AS n FROM users WHERE role = 'user' AND ${between('created_at')} GROUP BY label ORDER BY n DESC, label`, range);
    const [days, confessions, provinces, cities, states] = await Promise.all([
      perDay('users', 'created_at', "role = 'user'", range), group('confession'), group('province'), group('city'),
      one("SELECT COUNT(*) AS total, SUM(active = 0) AS banned, SUM(active = 1 AND suspended_until > UTC_TIMESTAMP()) AS suspended FROM users WHERE role = 'user'"),
    ]);
    return { chart: series(days, period), confessions, provinces, cities, states: { total: states.total, banned: Number(states.banned), suspended: Number(states.suspended) } };
  },
  async lecons(period, range) {
    const [lessons, sent, scores, hardest] = await Promise.all([
      all(`SELECT l.id, l.number, l.title, l.published, l.access,
        (SELECT COUNT(*) FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.lesson_id = l.id AND ${SENT}) AS total,
        (SELECT COUNT(*) FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.lesson_id = l.id AND s.status = 'en_cours' AND u.role = 'user') AS ongoing
        FROM lessons l WHERE l.deleted_at IS NULL ORDER BY l.number`),
      all(`SELECT s.lesson_id AS id, COUNT(*) AS n FROM submissions s JOIN users u ON u.id = s.user_id WHERE ${SENT} AND ${between('s.submitted_at')} GROUP BY s.lesson_id`, range),
      all(`SELECT lesson_id AS id, SUM(tenths) AS tenths, COUNT(*) AS n FROM ${marked(between('s.submitted_at'))} GROUP BY lesson_id`, range),
      all(`SELECT l.number, q.position, q.text, SUM(c.correct) AS good, COUNT(*) AS graded ${GRADED.replace('WHERE', 'JOIN lessons l ON l.id = s.lesson_id AND l.deleted_at IS NULL WHERE')} AND ${between('s.submitted_at')}
        GROUP BY q.id, l.number, q.position, q.text HAVING graded >= 3 AND good < graded ORDER BY AVG(c.correct), graded DESC, l.number, q.position LIMIT 10`, range),
    ]);
    const n = new Map(sent.map((r) => [r.id, r.n])), mark = new Map(scores.map((r) => [r.id, averageOf(r.tenths, r.n)]));
    return {
      lessons: lessons.map((l) => ({ ...l, sent: n.get(l.id) ?? 0, mark: mark.get(l.id) ?? null })),
      hardest: hardest.map((q) => ({ ...q, score: percent(q.good, q.graded) })),
    };
  },
  async eleves(period) {
    const until = [period.to];
    const [{ n }, learners, scores] = await Promise.all([
      one("SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND created_at < ? + INTERVAL 23 HOUR", until),
      all(`SELECT u.id, u.first_name, u.last_name, u.city, u.phone, u.created_at,
        (SELECT COUNT(*) FROM submissions s JOIN lessons l ON l.id = s.lesson_id AND l.deleted_at IS NULL WHERE s.user_id = u.id AND s.status <> 'en_cours' AND s.submitted_at < ? + INTERVAL 23 HOUR) AS sent,
        (SELECT MAX(s.submitted_at) FROM submissions s WHERE s.user_id = u.id AND s.submitted_at < ? + INTERVAL 23 HOUR) AS last_sent
        FROM users u WHERE u.role = 'user' AND u.created_at < ? + INTERVAL 23 HOUR ORDER BY u.last_name, u.first_name, u.id LIMIT ?`, [...until, ...until, ...until, MAX_LEARNERS]),
      all(`SELECT user_id AS id, SUM(tenths) AS tenths, COUNT(*) AS n FROM ${marked('s.submitted_at < ? + INTERVAL 23 HOUR AND s.lesson_id IN (SELECT id FROM lessons WHERE deleted_at IS NULL)')} GROUP BY user_id`, until),
    ]);
    const mark = new Map(scores.map((r) => [r.id, averageOf(r.tenths, r.n)]));
    return { total: n, learners: learners.map((l) => ({ ...l, mark: mark.get(l.id) ?? null })) };
  },
  async administration(period, range) {
    const [staff, actions, broken] = await Promise.all([
      all("SELECT u.first_name, u.last_name, u.email, u.role, u.active, u.suspended_until, u.last_login_at, r.name AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.role <> 'user' ORDER BY u.role DESC, u.last_name, u.first_name"),
      all(`SELECT action, COUNT(*) AS n, COUNT(DISTINCT actor_id) AS people FROM audit_log WHERE ${between('`timestamp`')} GROUP BY action ORDER BY n DESC, action`, range),
      brokenTrace(),
    ]);
    return { staff, actions, broken };
  },
};

/** sections : clés de SECTIONS, déjà contrôlées par l'appelant. */
export async function collect(period, sections) {
  const range = [period.from, period.to];
  const length = daysBetween(period.from, period.to);
  const [now, before, state, days] = await Promise.all([
    counts(range),
    period.whole ? null : counts([shift(period.from, -length), shift(period.from, -1)]),
    one(`SELECT (SELECT COUNT(*) FROM users WHERE role = 'user' AND created_at < ? + INTERVAL 23 HOUR) AS users,
      (SELECT COUNT(*) FROM lessons WHERE published = 1 AND deleted_at IS NULL) AS published`, [period.to]),
    perDay('submissions s JOIN users u ON u.id = s.user_id', 's.submitted_at', SENT, range),
  ]);
  const { n: finished } = await one(`SELECT COUNT(*) AS n FROM (SELECT s.user_id FROM submissions s JOIN users u ON u.id = s.user_id JOIN lessons l ON l.id = s.lesson_id AND l.published = 1 AND l.deleted_at IS NULL
    WHERE ${SENT} AND s.submitted_at < ? + INTERVAL 23 HOUR GROUP BY s.user_id HAVING COUNT(*) >= ?) t`, [period.to, Math.max(1, state.published)]);
  const report = { period: { ...period, length }, now, before, state: { ...state, finished }, chart: series(days, period), sections: {} };
  for (const name of Object.keys(SECTIONS)) if (sections.includes(name)) report.sections[name] = await readers[name](period, range);
  return report;
}
