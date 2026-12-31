// Mise en page du rapport : A4, couleurs et polices du site.
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { showMark } from './correction.js';
import { MAX_LEARNERS } from './report.js';

const publicDir = path.resolve(import.meta.dirname, '..', 'public');
const FONTS = { sans: 'noto-sans-400', bold: 'noto-sans-700', serif: 'noto-serif-400', title: 'noto-serif-700' };
const C = { navy: '#14305c', blue: '#1d4480', pale: '#ecf3fb', gold: '#f9a72b', green: '#004b3c', ink: '#1e1e22', muted: '#545c69', line: '#cdd7e4', red: '#9b2722', white: '#ffffff' };
const W = 595.28, H = 841.89, M = 48, INNER = W - 2 * M, TOP = 84, BOTTOM = H - 62;
const SERIES = 'Réponses de Dieu aux questions de l’homme';

const dates = (options) => {
  const f = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Kinshasa', ...options });
  return (d) => (d ? f.format(d).replace(/^1 /, '1er ') : '—');
};
const longDate = dates({ day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = dates({ day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTime = dates({ day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const noon = (day) => new Date(`${day}T11:00:00Z`);
const number = new Intl.NumberFormat('fr-FR');
const num = (n) => number.format(n);
const pct = (n) => (n === null ? '—' : `${n} %`);
const mark = (n) => (n === null ? '—' : `${showMark(n)}/10`);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n > 1 ? many : one}`;
export const periodText = ({ from, to }) => (from === to ? longDate(noon(from)) : `Du ${longDate(noon(from))} au ${longDate(noon(to))}`);

const ACTIONS = {
  'auth.login': 'Connexion d’un administrateur', 'auth.login_failed': 'Connexion refusée', 'auth.confirm_failed': 'Mot de passe de confirmation refusé',
  'user.create': 'Compte créé', 'user.update': 'Informations d’un compte modifiées', 'user.delete': 'Compte supprimé', 'user.role': 'Niveau d’un compte changé', 'user.suspend': 'Compte suspendu', 'user.ban': 'Compte banni',
  'user.reactivate': 'Suspension levée', 'user.password_reset': 'Nouveau mot de passe donné', 'user.sessions_closed': 'Sessions fermées', 'user.export': 'Liste des élèves exportée', 'user.view_as': 'Début de « Voir en tant que »', 'user.view_as_end': 'Fin de « Voir en tant que »',
  'lesson.create': 'Leçon créée', 'lesson.update': 'Leçon modifiée', 'lesson.publish': 'Leçon publiée', 'lesson.unpublish': 'Leçon masquée', 'lesson.access': 'Accès d’une leçon changé', 'lesson.move': 'Ordre des leçons changé', 'lesson.trash': 'Leçon mise à la corbeille', 'lesson.restore': 'Leçon restaurée', 'lesson.delete': 'Leçon effacée',
  'media.create': 'Fichier ajouté', 'media.delete': 'Fichier supprimé', 'work.feedback': 'Commentaire envoyé à un élève',
  'page.create': 'Page créée', 'page.update': 'Page modifiée', 'page.draft': 'Brouillon enregistré', 'page.publish': 'Page publiée', 'page.unpublish': 'Page retirée du site', 'page.rollback': 'Ancienne version remise en ligne', 'page.trash': 'Page mise à la corbeille', 'page.restore': 'Page restaurée', 'page.delete': 'Page effacée',
  'menu.create': 'Lien de menu ajouté', 'menu.update': 'Lien de menu modifié', 'menu.move': 'Lien de menu déplacé', 'menu.delete': 'Lien de menu supprimé',
  'role.create': 'Rôle créé', 'role.update': 'Rôle modifié', 'role.delete': 'Rôle supprimé', 'settings.contact': 'Coordonnées modifiées', 'settings.update': 'Paramètres modifiés', 'report.generate': 'Rapport PDF créé',
  'key.create': 'Clé d’accès créée', 'key.rotate': 'Clé d’accès renouvelée', 'key.revoke': 'Clé d’accès révoquée',
  'webhook.create': 'Webhook créé', 'webhook.update': 'Webhook modifié', 'webhook.rotate': 'Secret d’un webhook renouvelé', 'webhook.delete': 'Webhook supprimé',
};

/** report : résultat de collect() ; author : { name, level } ; contact : coordonnées de l'église. */
export function renderReport(report, { author, contact }) {
  const church = contact.church_name || 'La Voix de l’Espérance';
  const doc = new PDFDocument({
    size: 'A4', margin: 0, bufferPages: true, autoFirstPage: false, lang: 'fr-FR', displayTitle: true,
    info: { Title: `Rapport d’activité, ${periodText(report.period).toLowerCase()}`, Author: author.name, Subject: SERIES, Creator: church, Producer: 'La Voix de l’Espérance' },
  });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, path.join(publicDir, 'fonts', `${file}.woff2`));
  const logo = doc.openImage(fs.readFileSync(path.join(publicDir, 'img', 'logo.png')));
  const done = new Promise((resolve, reject) => {
    const parts = [];
    doc.on('data', (d) => parts.push(d)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
  });

  // Un signe absent de la police est remplacé par sa lettre de base plutôt que par un carré vide.
  doc.font('sans');
  const known = doc._font.font;
  const clean = (value) => [...String(value ?? '').replace(/\s+/g, (s) => (/[\u00a0\u202f]/.test(s) ? '\u00a0' : ' ')).normalize('NFC')].map((c) => {
    if (known.hasGlyphForCodePoint(c.codePointAt(0))) return c;
    const base = { 'ɛ': 'e', 'Ɛ': 'E', 'ɔ': 'o', 'Ɔ': 'O' }[c] ?? c.normalize('NFD')[0];
    return known.hasGlyphForCodePoint(base.codePointAt(0)) ? base : '?';
  }).join('');

  let y = TOP;
  const contents = [];
  const style = (font, size, color = C.ink) => doc.font(font).fontSize(size).fillColor(color);
  /** Écrit un texte sans jamais créer de page ; renvoie sa hauteur. */
  function write(value, x, top, { font = 'sans', size = 9.5, color = C.ink, width = INNER, align = 'left', gap = 2.5, lines = 0 } = {}) {
    const s = clean(value);
    style(font, size, color);
    const options = { width, align, lineGap: gap };
    const full = doc.heightOfString(s, options);
    const line = doc.currentLineHeight(true) + gap;
    const height = lines ? Math.min(full, lines * line) : full;
    doc.text(s, x, top, lines ? { ...options, height: height + .5, ellipsis: true } : options);
    return height;
  }
  const measure = (value, { font = 'sans', size = 9.5, width = INNER, gap = 2.5 } = {}) => {
    style(font, size);
    return doc.heightOfString(clean(value), { width, lineGap: gap });
  };
  const newPage = () => { doc.addPage(); y = TOP; };
  const room = (height) => { if (y + height > BOTTOM) newPage(); };
  const strip = (top, height) => { for (let i = 0; i < 7; i++) doc.rect(i * W / 7 + (i ? 1 : 0), top, W / 7 - (i ? 1 : 0), height).fill(i === 6 ? C.gold : C.blue); };

  function chapter(title, intro) {
    newPage();
    contents.push({ title, page: doc.bufferedPageRange().count });
    doc.outline.addItem(clean(title));
    y += write(title, M, y, { font: 'title', size: 21, color: C.navy, gap: 1 }) + 6;
    doc.rect(M, y, 42, 3).fill(C.gold);
    y += 15;
    if (intro) y += write(intro, M, y, { size: 10, color: C.muted, gap: 3.5 }) + 14;
  }
  function heading(title, keep = 90) {
    room(keep);
    y += write(title, M, y, { font: 'title', size: 13, color: C.navy }) + 6;
  }
  function paragraph(value, options = {}) {
    const height = measure(value, { size: 10, gap: 3.5, ...options });
    room(height);
    write(value, M, y, { size: 10, gap: 3.5, ...options });
    y += height + 7;
  }

  /** columns : { label, width (part), align, value(row), font, color, bar } */
  function table(columns, rows, { empty = 'Rien à montrer sur cette période.', size = 8.8 } = {}) {
    if (!rows.length) { paragraph(empty, { color: C.muted }); y += 6; return; }
    const total = columns.reduce((s, c) => s + c.width, 0);
    const pad = 6;
    let x = M;
    const cols = columns.map((c) => { const width = c.width / total * INNER; const col = { ...c, x, w: width - 2 * pad }; x += width; return col; });
    const head = () => {
      const height = Math.max(...cols.map((c) => measure(c.label, { font: 'bold', size: 8.3, width: c.w, gap: 1 }))) + 11;
      doc.rect(M, y, INNER, height).fill(C.pale);
      for (const c of cols) write(c.label, c.x + pad, y + 5.5, { font: 'bold', size: 8.3, color: C.navy, width: c.w, align: c.align, gap: 1 });
      y += height;
    };
    const heightOf = (row) => Math.max(...cols.map((c) => (c.bar ? 0 : measure(c.value(row), { font: c.font, size, width: c.w, gap: 1.5 })))) + 10;
    room(34 + heightOf(rows[0]));
    head();
    for (const row of rows) {
      const height = heightOf(row);
      if (y + height > BOTTOM) { newPage(); head(); }
      for (const c of cols) {
        if (c.bar) {
          const share = c.bar(row);
          if (share === null) continue;
          doc.rect(c.x + pad, y + height / 2 - 3.5, c.w, 7).fill(C.pale);
          if (share > 0) doc.rect(c.x + pad, y + height / 2 - 3.5, Math.max(1.5, c.w * share), 7).fill(C.blue);
        } else write(c.value(row), c.x + pad, y + 5, { font: c.font, size, color: c.color?.(row) ?? C.ink, width: c.w, align: c.align, gap: 1.5 });
      }
      y += height;
      doc.moveTo(M, y).lineTo(M + INNER, y).lineWidth(.5).strokeColor(C.line).stroke();
    }
    y += 20;
  }

  function chart({ points, word }, title, noun) {
    const height = 150, left = 30;
    heading(title, height + 60);
    const top = Math.max(...points.map((p) => p.value));
    if (!top) { paragraph('Rien à montrer sur cette période.', { color: C.muted }); y += 6; return; }
    const raw = Math.max(1, top / 4), power = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, [1, 2, 5, 10].find((k) => k * power >= raw) * power);
    const ticks = Math.ceil(top / step), scale = height / (ticks * step), base = y + height + 8;
    for (let i = 0; i <= ticks; i++) {
      const at = base - i * step * scale;
      doc.moveTo(M + left, at).lineTo(M + INNER, at).lineWidth(i ? .5 : 1).strokeColor(i ? C.line : C.muted).stroke();
      write(num(i * step), M, at - 5.5, { size: 7.5, color: C.muted, width: left - 7, align: 'right', gap: 0 });
    }
    const slot = (INNER - left) / points.length, bar = Math.min(34, slot * .66);
    const every = Math.ceil(34 / slot);
    points.forEach((p, i) => {
      const middle = M + left + slot * (i + .5);
      if (p.value) {
        doc.rect(middle - bar / 2, base - p.value * scale, bar, p.value * scale).fill(C.blue);
        if (slot >= 15) write(num(p.value), middle - 20, base - p.value * scale - 11, { font: 'bold', size: 7.5, color: C.navy, width: 40, align: 'center', gap: 0 });
      }
      if (i % every === 0) write(p.label, middle - 25, base + 5, { size: 7.5, color: C.muted, width: 50, align: 'center', gap: 0 });
    });
    y = base + 20;
    y += write(`${noun} par ${word}${word === 'semaine' ? ' (date du lundi)' : ''}.`, M + left, y, { size: 8, color: C.muted }) + 16;
  }

  function cards(list) {
    const gap = 12, width = (INNER - 2 * gap) / 3, height = 82;
    list.forEach((c, i) => {
      const x = M + (i % 3) * (width + gap), top = y + Math.floor(i / 3) * (height + gap);
      doc.rect(x, top, width, height).lineWidth(.8).strokeColor(C.line).stroke();
      doc.rect(x, top, width, 3).fill(C.blue);
      write(c.label, x + 12, top + 13, { font: 'bold', size: 8.6, width: width - 24, gap: 0, lines: 1 });
      write(c.value, x + 12, top + 27, { font: 'title', size: 21, color: C.navy, width: width - 24, gap: 0, lines: 1 });
      write(c.note, x + 12, top + 60, { size: 7.8, color: C.muted, width: width - 24, gap: 0, lines: 1 });
    });
    y += Math.ceil(list.length / 3) * (height + gap) + 10;
  }

  // ---- Couverture
  doc.addPage();
  const { now, before, state, period, sections } = report;
  doc.rect(0, 0, W, 430).fill(C.navy);
  strip(0, 9);
  doc.rect(M, 62, 74, 70).fill(C.white);
  doc.image(logo, M + 9, 70, { fit: [56, 54], align: 'center', valign: 'center' });
  write(church, M + 90, 78, { font: 'bold', size: 12.5, color: C.white, width: INNER - 90, gap: 1, lines: 2 });
  write(contact.church_name ? 'La Voix de l’Espérance, cours biblique' : 'Cours biblique', M + 90, 110, { size: 9.5, color: C.white, width: INNER - 90, gap: 0, lines: 1 });
  write('Rapport d’activité', M, 224, { font: 'title', size: 38, color: C.white, gap: 0 });
  doc.rect(M, 286, 58, 4).fill(C.gold);
  write(periodText(period), M, 308, { font: 'serif', size: 15, color: C.white });
  write(`Série « ${SERIES} »`, M, 336, { size: 10.5, color: '#d5e1f1' });
  write('Établi par', M, 690, { size: 8.5, color: C.muted });
  write(author.name, M, 703, { font: 'bold', size: 11, width: INNER / 2 - 12, lines: 1 });
  write(author.level, M, 720, { size: 9, color: C.muted, width: INNER / 2 - 12, lines: 1 });
  write('Le', M + INNER / 2, 690, { size: 8.5, color: C.muted });
  write(dateTime(new Date()), M + INNER / 2, 703, { font: 'bold', size: 11, width: INNER / 2 });
  doc.rect(M, 756, INNER, 34).fill(C.pale);
  write(sections.eleves || sections.administration ? 'Document confidentiel. Il contient des données personnelles : ne le transmettez qu’aux personnes autorisées.' : 'Document interne à l’église.', M + 12, 767, { size: 8.8, color: C.navy, width: INNER - 24, gap: 0, lines: 1 });

  // ---- L'essentiel
  chapter('L’essentiel', periodText(period) + '.');
  const compare = (key) => {
    if (!before) return 'Depuis le début du cours';
    const gap = now[key] - before[key];
    return gap ? `${num(Math.abs(gap))} de ${gap > 0 ? 'plus' : 'moins'} que la période d’avant` : 'Autant que la période d’avant';
  };
  const scoreNote = () => {
    if (now.mark === null) return 'Aucun questionnaire noté';
    if (!before || before.mark === null) return 'Moyenne des leçons notées';
    const gap = Math.round((now.mark - before.mark) * 10) / 10;
    return gap ? `${showMark(Math.abs(gap))} point${Math.abs(gap) >= 2 ? 's' : ''} de ${gap > 0 ? 'plus' : 'moins'} qu’avant` : 'Comme la période d’avant';
  };
  cards([
    { label: 'Nouveaux élèves', value: num(now.users), note: compare('users') },
    { label: 'Leçons envoyées', value: num(now.sent), note: compare('sent') },
    { label: 'Élèves actifs', value: num(now.learners), note: compare('learners') },
    { label: 'Note moyenne', value: mark(now.mark), note: scoreNote() },
    { label: 'Élèves inscrits', value: num(state.users), note: `Au ${longDate(noon(period.to))}` },
    { label: 'Cours terminé', value: num(state.finished), note: `${plural(state.published, 'leçon publiée', 'leçons publiées')} à envoyer` },
  ]);
  chart(report.chart, 'Leçons envoyées', 'Nombre de leçons envoyées');
  heading('À retenir', 80);
  const facts = [];
  facts.push(now.users ? `${plural(now.users, 'personne s’est inscrite', 'personnes se sont inscrites')} pendant la période.` : 'Personne ne s’est inscrit pendant la période.');
  facts.push(now.sent ? `${plural(now.learners, 'élève a envoyé', 'élèves ont envoyé')} ${plural(now.sent, 'leçon')}${now.learners > 1 ? `, soit ${(now.sent / now.learners).toFixed(1).replace('.', ',').replace(',0', '')} par élève en moyenne` : ''}.` : 'Aucune leçon n’a été envoyée.');
  if (sections.lecons) {
    const top = [...sections.lecons.lessons].sort((a, b) => b.sent - a.sent)[0];
    if (top?.sent) facts.push(`La leçon la plus envoyée est « ${top.title} » (${plural(top.sent, 'envoi')}).`);
    const low = sections.lecons.hardest[0];
    if (low) facts.push(`La question la moins réussie est dans la leçon ${low.number} : « ${low.text} » (${low.score} % de réponses justes).`);
  }
  if (sections.inscriptions?.confessions[0]) facts.push(`Confession la plus représentée parmi les nouveaux inscrits : ${sections.inscriptions.confessions[0].label || 'non précisée'} (${sections.inscriptions.confessions[0].n} sur ${now.users}).`);
  for (const fact of facts) {
    const height = measure(fact, { size: 10, width: INNER - 16, gap: 3 });
    room(height);
    doc.rect(M, y + 4.5, 5, 5).fill(C.gold);
    write(fact, M + 16, y, { size: 10, width: INNER - 16, gap: 3 });
    y += height + 6;
  }

  // ---- Inscriptions
  if (sections.inscriptions) {
    const s = sections.inscriptions;
    chapter('Inscriptions', `${plural(now.users, 'nouvel élève', 'nouveaux élèves')} sur la période, ${plural(s.states.total, 'compte d’élève', 'comptes d’élèves')} aujourd’hui${s.states.suspended || s.states.banned ? `, dont ${plural(s.states.suspended, 'suspendu')} et ${plural(s.states.banned, 'banni')}` : ''}.`);
    chart(s.chart, 'Évolution', 'Nombre d’inscriptions');
    const share = (title, column, rows, limit) => {
      heading(title, 60 + 24 * Math.min(rows.length, limit + 1)); // le tableau reste entier
      table([
        { label: column, width: 40, value: (r) => r.label || 'Non précisée' },
        { label: 'Élèves', width: 13, align: 'right', font: 'bold', value: (r) => num(r.n) },
        { label: 'Part', width: 12, align: 'right', value: (r) => pct(Math.round(r.n / now.users * 100)) },
        { label: '', width: 35, value: () => '', bar: (r) => r.n / now.users },
      ], rows.length > limit ? [...rows.slice(0, limit), { label: `${rows.length - limit} autres`, n: rows.slice(limit).reduce((t, r) => t + r.n, 0) }] : rows);
    };
    share('Confessions religieuses', 'Confession', s.confessions, 15);
    share('Provinces', 'Province', s.provinces, 12);
    share('Villes et territoires', 'Ville ou territoire', s.cities, 12);
  }

  // ---- Leçons
  if (sections.lecons) {
    const s = sections.lecons;
    chapter('Leçons', 'Les envois et les notes portent sur la période. Le total compte tous les envois depuis le début, et « en cours » les leçons commencées mais pas encore envoyées à ce jour.');
    heading('Résultats par leçon');
    table([
      { label: 'N°', width: 6, align: 'right', value: (l) => l.number ?? '' },
      { label: 'Leçon', width: 34, font: 'bold', value: (l) => l.title + (l.published ? '' : ' (masquée)') + (l.access === 'locked' ? ' (fermée)' : '') },
      { label: 'Envois', width: 10, align: 'right', value: (l) => num(l.sent) },
      { label: 'Total', width: 9, align: 'right', value: (l) => num(l.total) },
      { label: 'En cours', width: 11, align: 'right', value: (l) => num(l.ongoing) },
      { label: 'Note moyenne', width: 12, align: 'right', font: 'bold', value: (l) => mark(l.mark) },
      { label: '', width: 18, value: () => '', bar: (l) => (l.mark === null ? null : l.mark / 10) },
    ], s.lessons, { empty: 'Aucune leçon.' });
    heading('Questions les moins réussies', s.hardest.length ? 180 : 50);
    if (s.hardest.length) paragraph('Seules les questions qui ont reçu au moins trois réponses sont retenues.', { size: 9, color: C.muted });
    table([
      { label: 'Leçon', width: 9, align: 'right', value: (q) => q.number ?? '' },
      { label: 'Question', width: 59, value: (q) => `${q.position}. ${q.text}` },
      { label: 'Réponses', width: 14, align: 'right', value: (q) => num(q.graded) },
      { label: 'Justes', width: 11, align: 'right', font: 'bold', color: (q) => (q.score < 50 ? C.red : C.ink), value: (q) => pct(q.score) },
    ], s.hardest, { empty: 'Pas encore assez de réponses fausses pour établir cette liste.' });
  }

  // ---- Élèves
  if (sections.eleves) {
    const s = sections.eleves;
    chapter('Liste des élèves', `${plural(s.total, 'élève inscrit', 'élèves inscrits')} au ${longDate(noon(period.to))}, par ordre alphabétique. Leçons envoyées et note moyenne depuis l’inscription.${s.total > MAX_LEARNERS ? ` Seuls les ${num(MAX_LEARNERS)} premiers figurent ici : l’export CSV donne la liste entière.` : ''}`);
    table([
      { label: 'Nom', width: 27, font: 'bold', value: (u) => `${u.last_name} ${u.first_name}` },
      { label: 'Ville', width: 16, value: (u) => u.city || '—' },
      { label: 'Téléphone', width: 18, value: (u) => u.phone || '—' },
      { label: 'Inscription', width: 13, value: (u) => shortDate(u.created_at) },
      { label: 'Leçons', width: 10, align: 'right', value: (u) => num(u.sent) },
      { label: 'Note', width: 10, align: 'right', font: 'bold', value: (u) => mark(u.mark) },
      { label: 'Dernier envoi', width: 13, value: (u) => shortDate(u.last_sent) },
    ], s.learners, { size: 8.3, empty: 'Aucun élève inscrit à cette date.' });
  }

  // ---- Administration
  if (sections.administration) {
    const s = sections.administration;
    chapter('Administration', 'Personnes qui gèrent le site, et actions notées au journal pendant la période.');
    heading('Administrateurs');
    table([
      { label: 'Nom', width: 25, font: 'bold', value: (u) => `${u.last_name} ${u.first_name}` },
      { label: 'Adresse e-mail', width: 31, value: (u) => u.email },
      { label: 'Niveau', width: 20, value: (u) => (u.role === 'super' ? 'Super administrateur' : u.role_name ?? 'Sans rôle') },
      { label: 'État', width: 11, value: (u) => (!u.active ? 'Banni' : u.suspended_until > new Date() ? 'Suspendu' : 'Actif') },
      { label: 'Dernière connexion', width: 15, value: (u) => shortDate(u.last_login_at) },
    ], s.staff);
    heading('Actions notées au journal');
    table([
      { label: 'Action', width: 60, value: (a) => ACTIONS[a.action] ?? a.action },
      { label: 'Nombre', width: 18, align: 'right', font: 'bold', value: (a) => num(a.n) },
      { label: 'Personnes', width: 18, align: 'right', value: (a) => num(a.people) },
    ], s.actions);
    heading('État du journal', 60);
    paragraph(s.broken === null ? 'Le journal a été vérifié en entier : aucune trace n’a été modifiée ni effacée.' : `Attention : le journal a été altéré à partir de la trace n° ${s.broken}.`, { font: s.broken === null ? 'sans' : 'bold', color: s.broken === null ? C.green : C.red });
  }

  // ---- Définitions
  chapter('Comment lire ce rapport');
  for (const [term, meaning] of [
    ['Élève actif', 'Un élève qui a envoyé au moins une leçon pendant la période.'],
    ['Note', 'Chaque leçon vaut 10 points, quel que soit son nombre de questions. La note moyenne est la moyenne des notes des leçons envoyées. Les réponses écrites avant le passage au choix multiple ne sont pas notées.'],
    ['Cours terminé', 'Un élève qui a envoyé autant de leçons que le site en publie aujourd’hui.'],
    ['Période d’avant', 'Une période de même durée, juste avant celle du rapport.'],
    ['Comptes supprimés', 'Un compte supprimé emporte ses leçons. Il ne figure donc plus dans les chiffres, même pour une période passée.'],
    ['Heures et dates', 'Elles sont données à l’heure de Kinshasa. Les comptes des administrateurs ne sont pas comptés parmi les élèves.'],
  ]) {
    room(50);
    y += write(term, M, y, { font: 'bold', size: 10, color: C.navy }) + 1;
    paragraph(meaning);
    y += 4;
  }

  // ---- En-têtes, pieds de page et sommaire, une fois le nombre de pages connu
  const { count } = doc.bufferedPageRange();
  for (let i = 1; i < count; i++) {
    doc.switchToPage(i);
    strip(0, 5);
    doc.image(logo, M, 20, { fit: [30, 28] });
    write(church, M + 40, 22, { font: 'bold', size: 8.6, width: INNER / 2, gap: 0, lines: 1 });
    write('Rapport d’activité', M + 40, 34, { size: 8, color: C.muted, width: INNER / 2, gap: 0, lines: 1 });
    write(periodText(period), M + INNER / 2, 28, { size: 8, color: C.muted, width: INNER / 2, align: 'right', gap: 0, lines: 1 });
    doc.moveTo(M, 58).lineTo(M + INNER, 58).lineWidth(.5).strokeColor(C.line).stroke();
    doc.moveTo(M, H - 42).lineTo(M + INNER, H - 42).lineWidth(.5).strokeColor(C.line).stroke();
    write([contact.contact_phone, contact.contact_email].filter(Boolean).join('  |  ') || 'La Voix de l’Espérance', M, H - 32, { size: 7.8, color: C.muted, width: INNER * .7, gap: 0, lines: 1 });
    write(`Page ${i + 1} sur ${count}`, M + INNER * .7, H - 32, { size: 7.8, color: C.muted, width: INNER * .3, align: 'right', gap: 0 });
  }
  doc.switchToPage(0);
  write('Sommaire', M, 462, { font: 'title', size: 14, color: C.navy });
  contents.forEach((c, i) => {
    const top = 494 + i * 25;
    write(c.title, M, top, { size: 10.5, width: INNER - 40, gap: 0 });
    write(c.page, M + INNER - 40, top, { font: 'bold', size: 10.5, color: C.navy, width: 40, align: 'right', gap: 0 });
    doc.moveTo(M, top + 18).lineTo(M + INNER, top + 18).lineWidth(.5).strokeColor(C.line).stroke();
  });
  doc.end();
  return done;
}
