import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { config, root } from './config.js';
import { one, run, transaction } from './db.js';
import { saveLesson } from './lessons.js';
import { addVersion, publishVersion } from './pages.js';
import { DEFAULT_ROLES } from './permissions.js';
import { imagesDir, pdfDir } from './uploads.js';

/** Bases plus anciennes : ajoute les colonnes manquantes, sans toucher aux données. */
async function addColumns() {
  const has = (table, column) => one('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
  if (!await has('questions', 'answer')) await run('ALTER TABLE questions ADD COLUMN answer TEXT NULL');
  if (!await has('answers', 'choice_id')) {
    await run(`ALTER TABLE answers ADD COLUMN choice_id INT UNSIGNED NULL AFTER question_id,
      ADD CONSTRAINT fk_answers_choice FOREIGN KEY (choice_id) REFERENCES choices(id) ON DELETE SET NULL`);
  }
  if (!await has('users', 'role_id')) {
    await run(`ALTER TABLE users MODIFY role ENUM('user','admin','super') NOT NULL DEFAULT 'user', ADD COLUMN role_id INT UNSIGNED NULL AFTER role,
      ADD COLUMN suspended_until DATETIME NULL AFTER active, ADD COLUMN status_reason VARCHAR(300) NOT NULL DEFAULT '' AFTER suspended_until,
      ADD CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)`);
    // Jusqu'ici, un administrateur pouvait tout faire : il garde ses droits.
    await run("UPDATE users SET role = 'super' WHERE role = 'admin'");
  }
  if (!await has('sessions', 'viewing_id')) {
    await run(`ALTER TABLE sessions ADD COLUMN viewing_id INT UNSIGNED NULL AFTER user_id, ADD COLUMN viewing_until DATETIME NULL AFTER viewing_id,
      ADD CONSTRAINT fk_sessions_viewing FOREIGN KEY (viewing_id) REFERENCES users(id) ON DELETE SET NULL`);
  }
  if (!await has('lessons', 'deleted_at')) {
    await run(`ALTER TABLE lessons MODIFY number SMALLINT UNSIGNED NULL, ADD COLUMN access ENUM('auto','open','locked') NOT NULL DEFAULT 'auto' AFTER published,
      ADD COLUMN deleted_at DATETIME NULL AFTER access`);
  }
  if (!await has('questions', 'deleted_at')) await run('ALTER TABLE questions ADD COLUMN deleted_at DATETIME NULL');
}

/** Une seule fois : rôles proposés, pages et menus de départ. Ce qui est supprimé ensuite ne revient pas. */
async function seedAdministration(seed) {
  const pages = JSON.parse(await fs.readFile(path.join(seed, 'pages.json'), 'utf8'));
  await transaction(async (tx) => {
    const [marker] = await tx.query("INSERT IGNORE INTO settings (name, value) VALUES ('installed.administration', '1')");
    if (!marker.affectedRows) return;
    for (const [name, description, permissions] of DEFAULT_ROLES) {
      const [role] = await tx.query('INSERT INTO roles (name, description) VALUES (?, ?)', [name, description]);
      await tx.query('INSERT INTO role_permissions (role_id, permission) VALUES ?', [permissions.map((p) => [role.insertId, p])]);
    }
    for (const p of pages) {
      const [page] = await tx.query('INSERT INTO pages (slug, fixed) VALUES (?, 1)', [p.slug]);
      const version = await addVersion(tx, page.insertId, { seo_title: '', noindex: 0, note: 'Texte de départ', ...p }, null);
      await publishVersion(tx, { id: page.insertId, slug: p.slug }, { ...p, id: version.id });
    }
    await tx.query('INSERT INTO menu_items (menu, position, label, url) VALUES ?', [[
      ['main', 1, 'Les leçons', '/lecons'], ['footer', 1, 'Les leçons', '/lecons'], ['footer', 2, 'Vos données personnelles', '/confidentialite'],
    ]]);
  });
}

/** Inscrit dans la médiathèque les fichiers des leçons qui n'y sont pas encore. */
async function registerMedia() {
  for (const l of await run('SELECT number, title, image, pdf FROM lessons')) {
    for (const [kind, dir, file] of [['image', imagesDir, l.image], ['pdf', pdfDir, l.pdf]]) {
      if (!file) continue;
      const size = await fs.stat(path.join(dir, file)).then((f) => f.size, () => 0);
      await run('INSERT IGNORE INTO media (kind, file, name, size) VALUES (?)', [[kind, file, `Leçon ${l.number ?? ''} ${l.title}`.slice(0, 190), size]]);
    }
  }
}

/**
 * Complète les questions d'origine : explication jamais remplie (NULL) et propositions absentes. Le reste n'est pas modifié.
 * Une question se reconnaît à son texte, unique dans lessons.json : un administrateur a pu changer le numéro de sa leçon.
 */
async function fillAnswers(lessons) {
  for (const l of lessons) {
    for (const q of l.questions) {
      const rows = await run('SELECT q.id, q.answer, (SELECT COUNT(*) FROM choices c WHERE c.question_id = q.id) AS n FROM questions q WHERE q.text = ?', [q.text]);
      for (const row of rows) {
        if (row.answer === null) await run('UPDATE questions SET answer = ? WHERE id = ?', [q.answer, row.id]);
        if (!row.n) await run('INSERT INTO choices (question_id, position, text, correct) VALUES ?', [q.choices.map((c, i) => [row.id, i + 1, c.text, c.correct])]);
      }
    }
  }
}

/**
 * Une seule fois : remplace les propositions des deux premières versions, trop faciles, par celles de answers.json.
 * Une question dont une proposition a été modifiée, ajoutée ou retirée par un administrateur n'est pas touchée.
 * Le repère v4 repasse sur les sites en v3, où les leçons renumérotées avaient été oubliées.
 */
async function hardenChoices(seed, lessons) {
  const versions = await Promise.all(['choices-v1.json', 'choices-v2.json'].map(async (f) => JSON.parse(await fs.readFile(path.join(seed, f), 'utf8'))));
  await transaction(async (tx) => {
    const [marker] = await tx.query("INSERT IGNORE INTO settings (name, value) VALUES ('installed.choices-v4', '1')");
    if (!marker.affectedRows) return;
    for (const l of lessons) {
      for (const [index, q] of l.questions.entries()) {
        const [questions] = await tx.query('SELECT id FROM questions WHERE text = ?', [q.text]);
        for (const { id } of questions) {
          const [present] = await tx.query('SELECT id, text, correct FROM choices WHERE question_id = ? ORDER BY position', [id]);
          const matches = (texts) => present.length === texts.length && present.every((c, i) => c.text === texts[i] && Boolean(c.correct) === Boolean(q.choices[i].correct));
          if (!versions.some((v) => matches(v[l.number][index]))) continue;
          for (const [i, c] of present.entries()) await tx.query('UPDATE choices SET text = ? WHERE id = ?', [q.choices[i].text, c.id]);
        }
      }
    }
  });
}

/** Déclencheurs qui empêchent de modifier ou d'effacer le journal. */
const AUDIT_TRIGGERS = {
  audit_log_no_update: "BEFORE UPDATE ON audit_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal ne peut pas être modifié'",
  audit_log_no_delete: "BEFORE DELETE ON audit_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Le journal ne peut pas être effacé'",
};

/** Crée seulement les déclencheurs absents : avec le journal binaire actif, MySQL demande SUPER à chaque CREATE TRIGGER. */
async function addTriggers(conn) {
  const [rows] = await conn.query('SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()');
  const present = new Set(rows.map((r) => r.name));
  for (const [name, body] of Object.entries(AUDIT_TRIGGERS)) {
    if (present.has(name)) continue;
    try {
      await conn.query(`CREATE TRIGGER ${mysql.escapeId(name)} ${body}`);
    } catch (err) {
      if (err.errno !== 1419) throw err;
      throw new Error(`MySQL refuse de créer le déclencheur « ${name} » : le journal binaire est actif et l'utilisateur du site n'a pas le privilège SUPER. `
        + 'Créez les déclencheurs une fois avec un compte administrateur de MySQL (voir le README), puis relancez « npm run setup ».', { cause: err });
    }
  }
}

/** Crée la base et les tables, puis importe les 20 leçons si la table est vide. */
export async function install() {
  const { database, ...server } = config.db;
  const conn = await mysql.createConnection({ ...server, multipleStatements: true });
  await conn.query(`CREATE DATABASE IF NOT EXISTS ${mysql.escapeId(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.query(`USE ${mysql.escapeId(database)}`);
  await conn.query(await fs.readFile(path.join(root, 'schema.sql'), 'utf8'));
  await addTriggers(conn);
  await conn.end();

  await fs.mkdir(imagesDir, { recursive: true });
  await fs.mkdir(pdfDir, { recursive: true });
  const seed = path.join(root, 'data', 'seed');
  const lessons = JSON.parse(await fs.readFile(path.join(seed, 'lessons.json'), 'utf8'));
  const answers = JSON.parse(await fs.readFile(path.join(seed, 'answers.json'), 'utf8'));
  for (const l of lessons) l.questions.forEach((q, i) => Object.assign(q, answers[l.number][i]));

  await addColumns();
  await seedAdministration(seed);
  if ((await one('SELECT COUNT(*) AS n FROM lessons')).n) {
    await fillAnswers(lessons);
    await hardenChoices(seed, lessons);
    await registerMedia();
    return 0;
  }
  for (const l of lessons) {
    await fs.copyFile(path.join(seed, 'images', l.image), path.join(imagesDir, l.image));
    await fs.copyFile(path.join(seed, 'pdf', l.pdf), path.join(pdfDir, l.pdf));
  }
  await transaction(async (tx) => {
    for (const l of lessons) await saveLesson(tx, null, { ...l, published: 1 });
  });
  await registerMedia();
  return lessons.length;
}
