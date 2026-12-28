// Comptes, administrateurs, rôles, réponses des élèves.
import crypto from 'node:crypto';
import { audit } from '../../audit.js';
import { correctLesson, MARK_COLUMNS, totalOf, withMarks } from '../../correction.js';
import { all, one, transaction } from '../../db.js';
import { fullLesson } from '../../lessons.js';
import { can, isStaff, PERMISSION_KEYS, PERMISSIONS } from '../../permissions.js';
import { closeAllSessions, hashPassword, httpError, startViewing, stepUp } from '../../security.js';
import { PROFILE_FIELDS, readEmail, readProfile, text } from '../../validation.js';
import { again, confirmed, like, missing, paging, plural, route } from './kit.js';

// ---- Recherche
const STATES = {
  actif: '(active = 1 AND (suspended_until IS NULL OR suspended_until <= UTC_TIMESTAMP()))',
  suspendu: '(active = 1 AND suspended_until > UTC_TIMESTAMP())',
  banni: 'active = 0',
};
const ORDERS = { recent: 'created_at DESC, id DESC', nom: 'last_name, first_name, id', connexion: 'last_login_at DESC, id DESC' };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : '');

/** Seul un super administrateur voit les comptes des administrateurs. */
function userFilter(req) {
  const { query } = req;
  const f = { q: text(query.q).slice(0, 100), confession: text(query.confession).slice(0, 80), etat: text(query.etat), role: text(query.role), du: day(text(query.du)), au: day(text(query.au)), tri: text(query.tri) };
  if (!Object.hasOwn(STATES, f.etat)) f.etat = '';
  if (!Object.hasOwn(ORDERS, f.tri)) f.tri = '';
  if (!['user', 'admin', 'super'].includes(f.role) || req.user.role !== 'super') f.role = '';
  const where = ['1 = 1'], params = [];
  const add = (sql, ...values) => { where.push(sql); params.push(...values); };
  if (req.user.role !== 'super') add("role = 'user'");
  if (f.q) add("CONCAT_WS(' ', first_name, last_name, first_name, email, phone, city, commune, quarter) LIKE ?", like(f.q));
  if (f.confession) add('confession = ?', f.confession);
  if (f.etat) add(STATES[f.etat]);
  if (f.role) add('role = ?', f.role);
  if (f.du) add('created_at >= ?', f.du);
  if (f.au) add('created_at < ? + INTERVAL 1 DAY', f.au);
  return { ...f, where: where.join(' AND '), params, order: ORDERS[f.tri || 'recent'], query: Object.fromEntries(Object.entries(f).filter(([, v]) => v)) };
}

route('get', '/utilisateurs', 'users.view', async (req, res) => {
  const filter = userFilter(req);
  const { n } = await one(`SELECT COUNT(*) AS n FROM users WHERE ${filter.where}`, filter.params);
  const paged = paging(req, n);
  const users = await all(`SELECT * FROM users WHERE ${filter.where} ORDER BY ${filter.order} LIMIT ? OFFSET ?`, [...filter.params, paged.size, paged.offset]);
  res.page('admin/users', { title: 'Utilisateurs', users, filter, paged });
});

route('get', '/utilisateurs.csv', 'users.export', async (req, res) => {
  const filter = userFilter(req);
  const rows = await all(`SELECT * FROM users WHERE ${filter.where} ORDER BY last_name, first_name`, filter.params);
  await transaction((tx) => audit(tx, req, 'user.export', ['user'], null, { comptes: rows.length, filtre: filter.query }));
  const columns = { last_name: 'Nom', first_name: 'Prénom', email: 'E-mail', phone: 'Téléphone', confession: 'Confession', confession_other: 'Précision',
    country: 'Pays', province: 'Province', city: 'Ville', commune: 'Commune', quarter: 'Quartier', street: 'Avenue', house_number: 'Numéro', landmark: 'Repère' };
  // L'apostrophe empêche Excel d'interpréter une saisie comme une formule.
  const cell = (v) => `"${String(v).replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`;
  const lines = [Object.values(columns).map(cell), ...rows.map((r) => Object.keys(columns).map((c) => cell(r[c])))];
  res.attachment('utilisateurs.csv').type('text/csv; charset=utf-8').send(`\ufeff${lines.map((l) => l.join(';')).join('\r\n')}`);
});

// ---- Une personne
const NOBODY = 'Ce compte';
async function findUser(req) {
  const person = await one('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [req.params.id]);
  if (!person || (isStaff(person) && req.user.role !== 'super')) throw missing(NOBODY);
  return person;
}
async function findOther(req) {
  const person = await findUser(req);
  if (person.id === req.user.id) throw httpError(400, 'Vous ne pouvez pas faire cela sur votre propre compte. Passez par « Mon profil ».');
  return person;
}
const nameOf = (p) => `${p.first_name} ${p.last_name}`;

/**
 * Relit le compte dans la transaction. Les super administrateurs sont verrouillés d'abord, toujours dans le même ordre :
 * deux demandes simultanées ne peuvent donc pas retirer les deux derniers.
 */
async function lockUser(tx, req, id, { removesSuper = false, self = false } = {}) {
  const [supers] = await tx.query(`SELECT id, ${STATES.actif} AS usable FROM users WHERE role = 'super' ORDER BY id FOR UPDATE`);
  const usable = supers.filter((s) => s.usable).map((s) => s.id);
  if (req.user.role === 'super' && !usable.includes(req.user.id)) throw httpError(403, 'Vos droits viennent de changer. Reconnectez-vous.');
  const [[person]] = await tx.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [id]);
  if (!person || (isStaff(person) && req.user.role !== 'super')) throw missing(NOBODY);
  if (!self && person.id === req.user.id) throw httpError(400, 'Vous ne pouvez pas faire cela sur votre propre compte.');
  if (removesSuper && usable.includes(person.id) && usable.length === 1) {
    throw httpError(409, 'C’est le dernier super administrateur actif. Nommez-en un autre avant.');
  }
  return person;
}

async function userPage(req, res, temporaryPassword = null) {
  const person = await findUser(req);
  const works = can(req.user, 'works.manage') || req.user.role === 'super' ? withMarks(await all(`SELECT s.*, l.number, l.title, ${MARK_COLUMNS} FROM submissions s JOIN lessons l ON l.id = s.lesson_id
    WHERE s.user_id = ? ORDER BY l.number IS NULL, l.number`, [person.id])) : null;
  const { n: sessions } = await one('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > UTC_TIMESTAMP()', [person.id]);
  res.page('admin/user', { title: nameOf(person), person, works, total: works && totalOf(works), sessions, temporaryPassword });
}
route('get', '/utilisateurs/:id', 'users.view', (req, res) => userPage(req, res));

const editPage = (res, person, values, errors = {}) => res.page('admin/user-edit', { title: `Modifier ${nameOf(person)}`, person, values, errors, scripts: ['/js/profile.js'] });
route('get', '/utilisateurs/:id/modifier', 'users.edit', async (req, res) => { const p = await findUser(req); editPage(res, p, p); });
route('post', '/utilisateurs/:id/modifier', 'users.edit', async (req, res) => {
  const person = await findUser(req);
  const { values, errors } = readProfile(req.body);
  values.email = readEmail(req.body, errors);
  // Un administrateur créé en ligne de commande n'a ni adresse ni confession.
  if (isStaff(person)) for (const f of Object.keys(errors)) if (!values[f] && !['first_name', 'last_name', 'email'].includes(f)) delete errors[f];
  if (Object.keys(errors).length) return editPage(res.status(422), person, values, errors);
  const fields = [...PROFILE_FIELDS, 'email'];
  const pick = (o) => Object.fromEntries(fields.map((f) => [f, o[f]]));
  try {
    await transaction(async (tx) => {
      const before = await lockUser(tx, req, person.id, { self: true });
      await tx.query('UPDATE users SET ? WHERE id = ?', [pick(values), person.id]);
      await audit(tx, req, 'user.update', ['user', person.id], pick(before), pick(values));
    });
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    return editPage(res.status(422), person, values, { email: 'Un autre compte utilise déjà cette adresse.' });
  }
  res.redirect(`/admin/utilisateurs/${person.id}?ok=utilisateur`);
});

// ---- Accès
const DURATIONS = { 1: '1 jour', 7: '7 jours', 30: '30 jours', 90: '90 jours', ban: 'Sans limite (bannir)' };
confirmed('/utilisateurs/:id/suspendre', 'users.access', async (req) => {
  const p = await findOther(req);
  return {
    heading: `Suspendre ${nameOf(p)} ?`, button: 'Suspendre le compte', back: `/admin/utilisateurs/${p.id}`,
    detail: 'Cette personne sera déconnectée partout et ne pourra plus se connecter pendant la durée choisie. Ses réponses sont conservées.',
    fields: [{ name: 'duration', label: 'Durée', options: DURATIONS }, { name: 'reason', label: 'Motif, montré à la personne', maxlength: 300 }],
  };
}, async (req, res) => {
  const reason = text(req.body.reason).slice(0, 300);
  const days = String(req.body.duration);
  if (!Object.hasOwn(DURATIONS, days)) throw again('Choisissez une durée.');
  if (!reason) throw again('Indiquez le motif.');
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id, { removesSuper: true });
    const until = days === 'ban' ? null : new Date(Math.floor(Date.now() / 1000) * 1000 + days * 864e5);
    const after = { active: days === 'ban' ? 0 : 1, suspended_until: until, status_reason: reason };
    await tx.query('UPDATE users SET ? WHERE id = ?', [after, p.id]);
    await closeAllSessions(p.id, tx);
    await audit(tx, req, days === 'ban' ? 'user.ban' : 'user.suspend', ['user', p.id], { active: p.active, suspended_until: p.suspended_until, status_reason: p.status_reason }, after);
  });
  res.redirect(`/admin/utilisateurs/${req.params.id}?ok=utilisateur`);
});

route('post', '/utilisateurs/:id/reactiver', 'users.access', async (req, res) => {
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id);
    const after = { active: 1, suspended_until: null, status_reason: '' };
    await tx.query('UPDATE users SET ? WHERE id = ?', [after, p.id]);
    await audit(tx, req, 'user.reactivate', ['user', p.id], { active: p.active, suspended_until: p.suspended_until, status_reason: p.status_reason }, after);
  });
  res.redirect(`/admin/utilisateurs/${req.params.id}?ok=utilisateur`);
});

route('post', '/utilisateurs/:id/sessions', 'users.access', async (req, res) => {
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id);
    const [result] = await closeAllSessions(p.id, tx);
    await audit(tx, req, 'user.sessions_closed', ['user', p.id], null, { sessions: result.affectedRows });
  });
  res.redirect(`/admin/utilisateurs/${req.params.id}?ok=sessions`);
});

confirmed('/utilisateurs/:id/mot-de-passe', 'users.access', async (req) => {
  const p = await findOther(req);
  return {
    heading: `Donner un nouveau mot de passe à ${nameOf(p)} ?`, button: 'Créer le mot de passe', back: `/admin/utilisateurs/${p.id}`, danger: false,
    detail: 'L’ancien ne marchera plus et la personne sera déconnectée partout. Le nouveau s’affichera une seule fois : vous devrez le lui transmettre.',
  };
}, async (req, res) => {
  const password = crypto.randomBytes(12).toString('base64url');
  const hash = await hashPassword(password);
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id);
    await tx.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, p.id]);
    await closeAllSessions(p.id, tx);
    await audit(tx, req, 'user.password_reset', ['user', p.id], { password_hash: p.password_hash }, { password_hash: hash });
  });
  await userPage(req, res, password);
});

confirmed('/utilisateurs/:id/voir', 'users.impersonate', async (req) => {
  const p = await findOther(req);
  if (isStaff(p)) throw httpError(400, 'On ne peut voir le site qu’en tant qu’un élève.');
  return {
    heading: `Voir le site en tant que ${nameOf(p)} ?`, button: 'Commencer', back: `/admin/utilisateurs/${p.id}`, danger: false,
    detail: `Vous verrez le site comme cette personne pendant ${req.settings.viewing_minutes} minutes au plus, sans pouvoir rien modifier. Cette consultation sera notée dans le journal.`,
    fields: [{ name: 'reason', label: 'Raison', maxlength: 200 }],
  };
}, async (req, res) => {
  const reason = text(req.body.reason).slice(0, 200);
  if (!reason) throw again('Indiquez la raison.');
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id);
    if (p.role !== 'user') throw httpError(400, 'On ne peut voir le site qu’en tant qu’un élève.');
    await startViewing(req, tx, p.id);
    await audit(tx, req, 'user.view_as', ['user', p.id], null, { reason, minutes: req.settings.viewing_minutes });
  });
  res.redirect('/mon-parcours');
});

confirmed('/utilisateurs/:id/supprimer', 'users.delete', async (req) => {
  const p = await findOther(req);
  return {
    heading: `Supprimer le compte de ${nameOf(p)} ?`, button: 'Supprimer le compte', back: `/admin/utilisateurs/${p.id}`,
    detail: 'Ses informations et toutes ses réponses seront effacées pour toujours. Pour bloquer seulement son accès, suspendez le compte.',
  };
}, async (req, res) => {
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, req.params.id, { removesSuper: true });
    await tx.query('DELETE FROM users WHERE id = ?', [p.id]);
    await audit(tx, req, 'user.delete', ['user', p.id], { role: p.role, created_at: p.created_at }, null);
  });
  res.redirect('/admin/utilisateurs?ok=utilisateursupprime');
});

// ---- Administrateurs
const levels = async () => ({
  user: 'Élève (aucun droit d’administration)',
  ...Object.fromEntries((await all('SELECT id, name FROM roles ORDER BY name')).map((r) => [`role:${r.id}`, `Administrateur : ${r.name}`])),
  super: 'Super administrateur (tous les droits)',
});
const levelOf = (p) => (p.role === 'admin' ? `role:${p.role_id}` : p.role);

async function setLevel(req, id, value) {
  const role_id = /^role:\d{1,9}$/.test(value) ? Number(value.slice(5)) : null;
  if (!role_id && !['user', 'super'].includes(value)) throw again('Choisissez un niveau.');
  await transaction(async (tx) => {
    const p = await lockUser(tx, req, id, { removesSuper: value !== 'super', self: true });
    const [[role]] = role_id ? await tx.query('SELECT name FROM roles WHERE id = ? FOR UPDATE', [role_id]) : [[{ name: null }]];
    if (!role) throw again("Ce rôle n'existe plus.");
    const [[old]] = p.role_id ? await tx.query('SELECT name FROM roles WHERE id = ?', [p.role_id]) : [[{ name: null }]];
    const after = { role: role_id ? 'admin' : value, role_id };
    if (after.role === p.role && role_id === p.role_id) throw again('Cette personne a déjà ce niveau.');
    await tx.query('UPDATE users SET ? WHERE id = ?', [after, p.id]);
    await closeAllSessions(p.id, tx);
    await audit(tx, req, 'user.role', ['user', p.id], { role: p.role, permissions: old?.name }, { role: after.role, permissions: role.name });
  });
}

confirmed('/utilisateurs/:id/role', 'super', async (req) => {
  const p = await findUser(req);
  return {
    heading: `Changer le niveau de ${nameOf(p)}`, button: 'Changer le niveau', back: `/admin/utilisateurs/${p.id}`,
    detail: `${p.id === req.user.id ? 'C’est votre propre compte : vous perdrez vos droits actuels. ' : ''}La personne sera déconnectée partout et retrouvera ses nouveaux droits en se reconnectant.`,
    fields: [{ name: 'level', label: 'Niveau', options: await levels() }], values: { level: levelOf(p) },
  };
}, async (req, res) => {
  await setLevel(req, req.params.id, String(req.body.level));
  res.redirect(`/admin/utilisateurs/${req.params.id}?ok=utilisateur`);
});

route('get', '/administrateurs', 'super', async (req, res) => {
  const { n } = await one("SELECT COUNT(*) AS n FROM users WHERE role <> 'user'");
  const paged = paging(req, n);
  const staff = await all(`SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.role <> 'user' ORDER BY u.role DESC, u.last_name, u.id LIMIT ? OFFSET ?`, [paged.size, paged.offset]);
  res.page('admin/staff', { title: 'Administrateurs', staff, paged });
});

confirmed('/administrateurs/nommer', 'super', async () => {
  const { user, ...options } = await levels();
  return {
    heading: 'Nommer un administrateur', button: 'Nommer', back: '/admin/administrateurs', danger: false,
    detail: 'La personne doit déjà avoir un compte sur le site. Elle sera déconnectée, puis retrouvera ses nouveaux droits en se reconnectant.',
    fields: [{ name: 'email', label: 'Adresse e-mail de son compte', type: 'email', maxlength: 190 }, { name: 'level', label: 'Niveau', options }],
  };
}, async (req, res) => {
  const person = await one('SELECT id FROM users WHERE email = ?', [text(req.body.email).toLowerCase()]);
  if (!person) throw again('Aucun compte n’utilise cette adresse. La personne doit d’abord s’inscrire.');
  if (req.body.level === 'user') throw again('Choisissez un niveau.');
  await setLevel(req, person.id, String(req.body.level));
  res.redirect('/admin/administrateurs?ok=utilisateur');
});

// ---- Rôles
const MAX_ROLES = 30;
const roleState = async (tx, id) => {
  const [[role]] = await tx.query('SELECT name, description FROM roles WHERE id = ? FOR UPDATE', [id]);
  if (!role) throw missing('Ce rôle');
  const [rows] = await tx.query('SELECT permission FROM role_permissions WHERE role_id = ? ORDER BY permission', [id]);
  return { ...role, permissions: rows.map((r) => r.permission) };
};

route('get', '/roles', 'super', async (req, res) => {
  const roles = await all('SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS people FROM roles r ORDER BY r.name');
  const granted = new Set((await all('SELECT role_id, permission FROM role_permissions')).map((p) => `${p.role_id} ${p.permission}`));
  res.page('admin/roles', { title: 'Rôles', roles, granted, PERMISSIONS, full: roles.length >= MAX_ROLES });
});

const roleForm = (res, role, error = null) => res.page('admin/role-form', { title: role.id ? `Rôle ${role.name}` : 'Nouveau rôle', role, error, PERMISSIONS });
route('get', '/roles/nouveau', 'super', (req, res) => roleForm(res, { name: '', description: '', permissions: [] }));
route('get', '/roles/:id', 'super', async (req, res) => roleForm(res, { id: Number(req.params.id), ...await transaction((tx) => roleState(tx, req.params.id)) }));

async function storeRole(req, res, id) {
  const role = {
    name: text(req.body.name), description: text(req.body.description).slice(0, 300),
    permissions: PERMISSION_KEYS.filter((p) => req.body[`p:${p}`] === '1').sort(),
  };
  const fail = (error) => roleForm(res.status(422), { id, ...role }, error);
  const wrong = await stepUp(req);
  if (wrong) return fail(wrong);
  if (!role.name || role.name.length > 80) return fail('Donnez un nom au rôle (80 caractères au maximum).');
  try {
    await transaction(async (tx) => {
      const before = id ? await roleState(tx, id) : null;
      const { permissions, ...row } = role;
      if (id) await tx.query('UPDATE roles SET ? WHERE id = ?', [row, id]);
      else {
        const [[{ n }]] = await tx.query('SELECT COUNT(*) AS n FROM roles');
        if (n >= MAX_ROLES) throw httpError(409, `Le site accepte ${MAX_ROLES} rôles au maximum.`);
        id = (await tx.query('INSERT INTO roles SET ?', [row]))[0].insertId;
      }
      await tx.query('DELETE FROM role_permissions WHERE role_id = ?', [id]);
      if (permissions.length) await tx.query('INSERT INTO role_permissions (role_id, permission) VALUES ?', [permissions.map((p) => [id, p])]);
      await audit(tx, req, before ? 'role.update' : 'role.create', ['role', id], before, role);
    });
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    return fail('Un autre rôle porte déjà ce nom.');
  }
  res.redirect('/admin/roles?ok=role');
}
route('post', '/roles', 'super', (req, res) => storeRole(req, res, null));
route('post', '/roles/:id', 'super', (req, res) => storeRole(req, res, Number(req.params.id)));

confirmed('/roles/:id/supprimer', 'super', async (req) => {
  const role = await one('SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS people FROM roles r WHERE id = ?', [req.params.id]);
  if (!role) throw missing('Ce rôle');
  return {
    heading: `Supprimer le rôle « ${role.name} » ?`, button: 'Supprimer le rôle', back: '/admin/roles',
    detail: role.people ? `${plural(role.people, 'personne')} porte${role.people > 1 ? 'nt' : ''} encore ce rôle. Donnez-leur un autre niveau avant.` : 'Personne ne porte ce rôle.',
  };
}, async (req, res) => {
  await transaction(async (tx) => {
    const before = await roleState(tx, req.params.id);
    const [[{ n }]] = await tx.query('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', [req.params.id]);
    if (n) throw again('Ce rôle est encore utilisé.');
    await tx.query('DELETE FROM roles WHERE id = ?', [req.params.id]);
    await audit(tx, req, 'role.delete', ['role', req.params.id], before, null);
  });
  res.redirect('/admin/roles?ok=role');
});

// ---- Réponses des élèves
route('get', '/reponses', 'works.manage', async (req, res) => {
  const status = req.query.statut === 'en_cours' ? 'en_cours' : 'corrigee';
  const filter = status === 'en_cours' ? "= 'en_cours'" : "<> 'en_cours'";
  const { n } = await one(`SELECT COUNT(*) AS n FROM submissions WHERE status ${filter}`);
  const paged = paging(req, n);
  const works = withMarks(await all(`SELECT s.*, u.first_name, u.last_name, l.number, l.title, ${MARK_COLUMNS} FROM submissions s
    JOIN users u ON u.id = s.user_id JOIN lessons l ON l.id = s.lesson_id
    WHERE s.status ${filter} ORDER BY COALESCE(s.submitted_at, s.updated_at) DESC, s.id LIMIT ? OFFSET ?`, [paged.size, paged.offset]));
  res.page('admin/works', { title: 'Réponses des élèves', works, status, paged });
});

route('get', '/reponses/:id', 'works.manage', async (req, res) => {
  const work = await one('SELECT s.*, u.first_name, u.last_name, u.role FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.id = ?', [req.params.id]);
  if (!work) throw missing('Ce travail');
  const lesson = await fullLesson('id', work.lesson_id);
  const rows = await all('SELECT question_id, choice_id, text FROM answers WHERE submission_id = ?', [work.id]);
  const chosen = Object.fromEntries(rows.map((r) => [r.question_id, r.choice_id]));
  const written = Object.fromEntries(rows.map((r) => [r.question_id, r.text]));
  const linked = can(req.user, 'users.view') && (work.role === 'user' || req.user.role === 'super');
  res.page('admin/work', { title: `Leçon ${lesson.number ?? 'supprimée'} de ${nameOf(work)}`, work, lesson, chosen, written, linked, correction: correctLesson(lesson, chosen) });
});

route('post', '/reponses/:id', 'works.manage', async (req, res) => {
  const status = req.body.action === 'return' ? 'en_cours' : 'corrigee';
  await transaction(async (tx) => {
    const [[before]] = await tx.query("SELECT id, status, feedback FROM submissions WHERE id = ? AND status <> 'en_cours' FOR UPDATE", [req.params.id]);
    if (!before) throw httpError(409, "Cette leçon n'est pas encore envoyée par l'élève : elle ne peut pas être corrigée.");
    const after = { status, feedback: text(req.body.feedback).slice(0, 5000) };
    await tx.query('UPDATE submissions SET ?, reviewed_at = UTC_TIMESTAMP() WHERE id = ?', [after, before.id]);
    await audit(tx, req, status === 'en_cours' ? 'work.return' : 'work.comment', ['submission', before.id], { status: before.status, feedback: before.feedback }, after);
  });
  res.redirect('/admin/reponses?ok=correction');
});
