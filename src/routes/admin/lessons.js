// Leçons, corbeille et médiathèque.
import path from 'node:path';
import { audit } from '../../audit.js';
import { ACCESS } from '../../constants.js';
import { all, one, transaction } from '../../db.js';
import { fullLesson, saveLesson } from '../../lessons.js';
import { can } from '../../permissions.js';
import { httpError } from '../../security.js';
import { mediaDir, pdfDir, removeFile, saveUpload, sniff } from '../../uploads.js';
import { readLesson } from '../../validation.js';
import { again, confirmed, missing, paging, plural, route } from './kit.js';

const LESSON = 'Cette leçon';
const lockLesson = async (tx, id, trashed = false) => {
  const [[lesson]] = await tx.query(`SELECT * FROM lessons WHERE id = ? AND deleted_at IS ${trashed ? 'NOT ' : ''}NULL FOR UPDATE`, [id]);
  if (!lesson) throw missing(LESSON);
  return lesson;
};
const COLUMNS = `l.*, (SELECT COUNT(*) FROM questions q WHERE q.lesson_id = l.id AND q.deleted_at IS NULL) AS question_count,
  (SELECT COUNT(*) FROM submissions s WHERE s.lesson_id = l.id AND s.status <> 'en_cours') AS sent, (SELECT COUNT(*) FROM submissions s WHERE s.lesson_id = l.id) AS works`;

route('get', '/lecons', 'staff', async (req, res) => {
  if (!['lessons.edit', 'lessons.publish', 'lessons.delete'].some((p) => can(req.user, p))) throw httpError(403, "Votre rôle ne permet pas d'ouvrir cette page.");
  const { n, trashed } = await one('SELECT COALESCE(SUM(deleted_at IS NULL), 0) AS n, COALESCE(SUM(deleted_at IS NOT NULL), 0) AS trashed FROM lessons');
  const paged = paging(req, Number(n));
  const lessons = await all(`SELECT ${COLUMNS} FROM lessons l WHERE l.deleted_at IS NULL ORDER BY l.number LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/lessons', { title: 'Leçons', lessons, paged, trashed: Number(trashed) });
});

const lessonForm = async (req, res, lesson, errors = []) => res.page('admin/lesson-form', {
  title: lesson.id ? `Modifier la leçon ${lesson.number || ''}` : 'Nouvelle leçon', lesson, errors, scripts: ['/js/lesson-editor.js'],
  library: await all("SELECT file, name FROM media WHERE kind = 'image' ORDER BY id DESC LIMIT 200"),
});

route('get', '/lecons/nouvelle', 'lessons.edit', async (req, res) => {
  const { n } = await one('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM lessons');
  await lessonForm(req, res, { number: n, title: '', key_verse: '', key_verse_ref: '', accent: '#1d4480', published: 0, access: 'auto', questions: [] });
});

route('get', '/lecons/corbeille', 'lessons.delete', async (req, res) => {
  const { n } = await one('SELECT COUNT(*) AS n FROM lessons WHERE deleted_at IS NOT NULL');
  const paged = paging(req, n);
  const lessons = await all(`SELECT ${COLUMNS} FROM lessons l WHERE l.deleted_at IS NOT NULL ORDER BY l.deleted_at DESC, l.id LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/trash', { title: 'Corbeille des leçons', lessons, paged });
});

route('get', '/lecons/:id', 'lessons.edit', async (req, res) => {
  const lesson = await fullLesson('id', req.params.id);
  if (!lesson || lesson.deleted_at) throw missing(LESSON);
  await lessonForm(req, res, lesson);
});

/** Contenu d'une leçon tel qu'il est noté dans le journal. */
const snapshot = (l) => ({
  number: l.number, title: l.title, key_verse: l.key_verse, key_verse_ref: l.key_verse_ref, accent: l.accent, published: Number(l.published), access: l.access, image: l.image, pdf: l.pdf,
  questions: l.questions.map((q) => ({ text: q.text, answer: q.answer ?? '', choices: q.choices.map((c) => (c.correct ? `[juste] ${c.text}` : c.text)), passages: q.passages.map((p) => `${p.ref} ${p.text}`) })),
});

async function storeLesson(req, res, id) {
  const current = id ? await fullLesson('id', id) : null;
  if (id && (!current || current.deleted_at)) throw missing(LESSON);
  const { lesson, errors } = readLesson(req.body);
  // Sans le droit de publier, l'état, l'ordre et le verrou ne bougent pas, quoi que contienne le formulaire.
  if (!can(req.user, 'lessons.publish')) {
    Object.assign(lesson, { published: current?.published ?? 0, access: current?.access ?? 'auto' });
    if (current) lesson.number = current.number;
  }
  const files = { image: req.files?.image?.[0], pdf: req.files?.pdf?.[0] };
  if (files.image && !['jpg', 'png', 'webp'].includes(sniff(files.image.buffer))) errors.push("L'image doit être au format JPEG, PNG ou WebP.");
  if (files.pdf && sniff(files.pdf.buffer) !== 'pdf') errors.push('Le dépliant doit être un fichier PDF.');
  if (await one('SELECT 1 FROM lessons WHERE number = ? AND id <> ?', [lesson.number || 0, id ?? 0])) errors.push(`Le numéro ${lesson.number} est déjà utilisé par une autre leçon.`);
  const picked = typeof req.body.library_image === 'string' && req.body.library_image;
  if (picked && !await one("SELECT 1 FROM media WHERE kind = 'image' AND file = ?", [picked])) errors.push("L'image choisie n'est plus dans la médiathèque.");
  lesson.image = current?.image ?? null;
  lesson.pdf = current?.pdf ?? null;
  const written = [];
  if (!errors.length) {
    try {
      for (const field of ['image', 'pdf']) if (files[field]) written.push([field, await saveUpload(files[field], req.settings)]);
    } catch (err) {
      for (const [, f] of written) await removeFile(mediaDir(f.kind), f.file);
      if (!err.expose) throw err;
      errors.push(err.message);
    }
  }
  if (errors.length) return lessonForm(req, res.status(422), { ...lesson, id: id ?? null, slug: current?.slug }, errors);

  if (picked) lesson.image = picked;
  // Un fichier retiré de la leçon reste dans la médiathèque.
  for (const field of ['image', 'pdf']) if (req.body[`remove_${field}`] === '1') lesson[field] = null;
  for (const [field, f] of written) lesson[field] = f.file;
  try {
    await transaction(async (tx) => {
      if (id) await lockLesson(tx, id);
      for (const [, f] of written) await tx.query('INSERT INTO media SET ?', [f]);
      const saved = await saveLesson(tx, id, lesson);
      await audit(tx, req, id ? 'lesson.update' : 'lesson.create', ['lesson', saved], current && snapshot(current), snapshot(lesson));
    });
  } catch (err) {
    for (const [, f] of written) await removeFile(mediaDir(f.kind), f.file);
    if (err.code === 'ER_DUP_ENTRY') throw httpError(409, 'Ce numéro vient d’être pris par une autre leçon. Revenez en arrière et choisissez-en un autre.');
    throw err;
  }
  res.redirect('/admin/lecons?ok=lecon');
}
route('post', '/lecons', 'lessons.edit', (req, res) => storeLesson(req, res, null));
route('post', '/lecons/:id', 'lessons.edit', (req, res) => storeLesson(req, res, Number(req.params.id)));

const back = (req) => (/^\d{1,4}$/.test(req.body.page) ? `&page=${req.body.page}` : '');
route('post', '/lecons/:id/publication', 'lessons.publish', async (req, res) => {
  await transaction(async (tx) => {
    const l = await lockLesson(tx, req.params.id);
    await tx.query('UPDATE lessons SET published = ? WHERE id = ?', [1 - l.published, l.id]);
    await audit(tx, req, l.published ? 'lesson.hide' : 'lesson.publish', ['lesson', l.id], { published: l.published }, { published: 1 - l.published });
  });
  res.redirect(`/admin/lecons?ok=lecon${back(req)}`);
});

route('post', '/lecons/:id/acces', 'lessons.publish', async (req, res) => {
  const access = String(req.body.access);
  if (!Object.hasOwn(ACCESS, access)) throw httpError(400, 'Ce réglage n’existe pas.');
  await transaction(async (tx) => {
    const l = await lockLesson(tx, req.params.id);
    await tx.query('UPDATE lessons SET access = ? WHERE id = ?', [access, l.id]);
    await audit(tx, req, 'lesson.access', ['lesson', l.id], { access: l.access }, { access });
  });
  res.redirect(`/admin/lecons?ok=lecon${back(req)}`);
});

/** Échange le numéro d'une leçon avec celui de sa voisine. */
route('post', '/lecons/:id/deplacer', 'lessons.publish', async (req, res) => {
  const up = req.body.sens === 'haut';
  await transaction(async (tx) => {
    // Toute la liste est verrouillée, pour que deux déplacements simultanés ne se croisent pas.
    const [rows] = await tx.query('SELECT id, number FROM lessons WHERE deleted_at IS NULL ORDER BY number FOR UPDATE');
    const i = rows.findIndex((l) => l.id === Number(req.params.id));
    if (i < 0) throw missing(LESSON);
    const a = rows[i], b = rows[up ? i - 1 : i + 1];
    if (!b) return;
    await tx.query('UPDATE lessons SET number = NULL WHERE id = ?', [a.id]);
    await tx.query('UPDATE lessons SET number = ? WHERE id = ?', [a.number, b.id]);
    await tx.query('UPDATE lessons SET number = ? WHERE id = ?', [b.number, a.id]);
    await audit(tx, req, 'lesson.move', ['lesson', a.id], { number: a.number }, { number: b.number });
  });
  res.redirect(`/admin/lecons?ok=ordre${back(req)}`);
});

confirmed('/lecons/:id/supprimer', 'lessons.delete', async (req) => {
  const l = await one(`SELECT ${COLUMNS} FROM lessons l WHERE id = ? AND deleted_at IS NULL`, [req.params.id]);
  if (!l) throw missing(LESSON);
  return {
    heading: `Mettre la leçon ${l.number}, « ${l.title} », à la corbeille ?`, button: 'Mettre à la corbeille', back: '/admin/lecons',
    detail: `Elle disparaîtra du site.${l.works ? ` Le travail de ${plural(l.works, 'élève')} est conservé.` : ''} Vous pourrez la restaurer depuis la corbeille.`,
  };
}, async (req, res) => {
  await transaction(async (tx) => {
    const l = await lockLesson(tx, req.params.id);
    await tx.query('UPDATE lessons SET deleted_at = UTC_TIMESTAMP(), number = NULL WHERE id = ?', [l.id]);
    await audit(tx, req, 'lesson.trash', ['lesson', l.id], { number: l.number, title: l.title, published: l.published }, { corbeille: true });
  });
  res.redirect('/admin/lecons?ok=leconcorbeille');
}, { strong: false });

route('post', '/lecons/:id/restaurer', 'lessons.delete', async (req, res) => {
  await transaction(async (tx) => {
    const l = await lockLesson(tx, req.params.id, true);
    const [[{ n }]] = await tx.query('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM lessons');
    await tx.query('UPDATE lessons SET deleted_at = NULL, number = ?, published = 0 WHERE id = ?', [n, l.id]);
    await audit(tx, req, 'lesson.restore', ['lesson', l.id], { corbeille: true }, { number: n, title: l.title, published: 0 });
  });
  res.redirect('/admin/lecons?ok=leconrestauree');
});

confirmed('/lecons/:id/effacer', 'super', async (req) => {
  const l = await one(`SELECT ${COLUMNS} FROM lessons l WHERE id = ? AND deleted_at IS NOT NULL`, [req.params.id]);
  if (!l) throw missing(LESSON);
  return {
    heading: `Effacer définitivement « ${l.title} » ?`, button: 'Effacer pour toujours', back: '/admin/lecons/corbeille',
    detail: `Ses questions et ses versets seront effacés.${l.works ? ` Le travail de ${plural(l.works, 'élève')} sur cette leçon sera perdu.` : ''} On ne peut pas revenir en arrière. Ses fichiers restent dans la médiathèque.`,
    fields: [{ name: 'title', label: 'Pour confirmer, recopiez le titre de la leçon', maxlength: 160 }],
  };
}, async (req, res) => {
  await transaction(async (tx) => {
    const l = await lockLesson(tx, req.params.id, true);
    if (String(req.body.title).trim() !== l.title) throw again('Le titre recopié ne correspond pas.');
    await tx.query('DELETE FROM lessons WHERE id = ?', [l.id]);
    await audit(tx, req, 'lesson.delete', ['lesson', l.id], { title: l.title, slug: l.slug }, null);
  });
  res.redirect('/admin/lecons/corbeille?ok=leconsupprimee');
});

// ---- Médiathèque
const USES = `(SELECT COUNT(*) FROM lessons l WHERE l.image = m.file OR l.pdf = m.file) AS lessons,
  (SELECT COUNT(DISTINCT v.page_id) FROM page_versions v WHERE INSTR(v.body, m.file)) AS pages`;

route('get', '/medias', 'media.manage', async (req, res) => {
  const { n, used } = await one('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS used FROM media');
  const paged = paging(req, n);
  const files = await all(`SELECT m.*, ${USES} FROM media m ORDER BY m.id DESC LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/media', { title: 'Médiathèque', files, paged, used: Number(used) });
});

route('post', '/medias', 'media.manage', async (req, res) => {
  const upload = req.files?.image?.[0] ?? req.files?.pdf?.[0];
  if (!upload) throw httpError(422, 'Choisissez un fichier.');
  const file = await saveUpload(upload, req.settings);
  try {
    await transaction(async (tx) => {
      const [result] = await tx.query('INSERT INTO media SET ?', [file]);
      await audit(tx, req, 'media.create', ['media', result.insertId], null, file);
    });
  } catch (err) {
    await removeFile(mediaDir(file.kind), file.file);
    throw err;
  }
  res.redirect('/admin/medias?ok=media');
});

route('get', '/medias/:id/pdf', 'media.manage', async (req, res) => {
  const file = await one("SELECT * FROM media WHERE id = ? AND kind = 'pdf'", [req.params.id]);
  if (!file) throw missing('Ce fichier');
  res.download(path.join(pdfDir, path.basename(file.file)), 'depliant.pdf');
});

confirmed('/medias/:id/supprimer', 'media.manage', async (req) => {
  const f = await one(`SELECT m.*, ${USES} FROM media m WHERE id = ?`, [req.params.id]);
  if (!f) throw missing('Ce fichier');
  return {
    heading: `Supprimer « ${f.name} » ?`, button: 'Supprimer le fichier', back: '/admin/medias',
    detail: f.lessons || f.pages ? 'Ce fichier est utilisé par une leçon ou une page. Retirez-le de là avant de le supprimer.' : 'Ce fichier n’est utilisé nulle part. Il sera effacé pour toujours.',
  };
}, async (req, res) => {
  const file = await transaction(async (tx) => {
    const [[f]] = await tx.query(`SELECT m.*, ${USES} FROM media m WHERE id = ? FOR UPDATE`, [req.params.id]);
    if (!f) throw missing('Ce fichier');
    if (f.lessons || f.pages) throw again('Ce fichier est encore utilisé.');
    await tx.query('DELETE FROM media WHERE id = ?', [f.id]);
    await audit(tx, req, 'media.delete', ['media', f.id], { kind: f.kind, name: f.name, file: f.file }, null);
    return f;
  });
  await removeFile(mediaDir(file.kind), file.file);
  res.redirect('/admin/medias?ok=mediasupprime');
});
