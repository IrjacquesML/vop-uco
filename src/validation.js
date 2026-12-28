import { ACCENTS, ACCESS, CONFESSIONS } from './constants.js';

export const text = (v) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '');

// [champ, longueur maximale, message si vide (null = facultatif)]
const PROFILE = [
  ['first_name', 80, 'Indiquez votre prénom.'],
  ['last_name', 80, 'Indiquez votre nom.'],
  ['phone', 30, 'Indiquez votre numéro de téléphone.'],
  ['confession', 80, 'Choisissez votre confession religieuse.'],
  ['confession_other', 120, null],
  ['country', 80, 'Indiquez votre pays.'],
  ['province', 80, 'Indiquez votre province.'],
  ['city', 80, 'Indiquez votre ville ou territoire.'],
  ['commune', 80, 'Indiquez votre commune ou secteur.'],
  ['quarter', 80, 'Indiquez votre quartier ou village.'],
  ['street', 120, 'Indiquez votre avenue ou rue.'],
  ['house_number', 20, 'Indiquez le numéro de votre parcelle (ou « S/N »).'],
  ['landmark', 160, null],
];
export const PROFILE_FIELDS = PROFILE.map(([name]) => name);

export function readProfile(body) {
  const values = {}, errors = {};
  for (const [name, max, missing] of PROFILE) {
    values[name] = text(body[name]);
    if (!values[name] && missing) errors[name] = missing;
    else if (values[name].length > max) errors[name] = `${max} caractères au maximum.`;
  }
  if (values.phone && !/^\+?[\d\s().-]{8,}$/.test(values.phone)) errors.phone = 'Ce numéro ne semble pas valide. Exemple : +243 812 345 678.';
  if (values.confession && !CONFESSIONS.includes(values.confession)) errors.confession = 'Choisissez une confession dans la liste.';
  if (values.confession !== 'Autre') values.confession_other = '';
  else if (!values.confession_other) errors.confession_other = 'Précisez votre confession religieuse.';
  return { values, errors };
}

export function readEmail(body, errors) {
  const email = text(body.email).toLowerCase();
  if (email.length > 190 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]{2,}$/.test(email)) errors.email = 'Indiquez une adresse e-mail valide.';
  return email;
}

export function readNewPassword(body, errors, min = 8, field = 'password') {
  const password = typeof body[field] === 'string' ? body[field] : '';
  if (password.length < min || password.length > 200) errors[field] = `Choisissez un mot de passe de ${min} caractères au moins.`;
  else if (password !== body.password_confirm) errors.password_confirm = 'Les deux mots de passe sont différents.';
  return password;
}

export function readLesson(body) {
  const errors = [];
  const lesson = {
    number: Number(body.number),
    title: text(body.title),
    key_verse: text(body.key_verse),
    key_verse_ref: text(body.key_verse_ref),
    accent: body.accent,
    published: body.published === '1' ? 1 : 0,
    access: Object.hasOwn(ACCESS, String(body.access)) ? body.access : 'auto',
    questions: [],
  };
  if (!Number.isInteger(lesson.number) || lesson.number < 1 || lesson.number > 999) errors.push('Le numéro de la leçon doit être compris entre 1 et 999.');
  if (!lesson.title || lesson.title.length > 160) errors.push('Donnez un titre à la leçon (160 caractères au maximum).');
  if (lesson.key_verse.length > 5000) errors.push('Le verset à retenir est trop long.');
  if (lesson.key_verse_ref.length > 120) errors.push('La référence du verset à retenir est trop longue.');
  if (!Object.hasOwn(ACCENTS, lesson.accent)) lesson.accent = '#1d4480';

  let raw;
  try { raw = JSON.parse(body.questions); } catch { raw = null; }
  if (!Array.isArray(raw)) return { lesson, errors: [...errors, "Les questions n'ont pas pu être lues. Rechargez la page et recommencez."] };
  lesson.questions = raw.slice(0, 100).map((q) => ({
    id: Number.isInteger(q?.id) ? q.id : null,
    text: text(q?.text),
    answer: text(q?.answer),
    choices: (Array.isArray(q?.choices) ? q.choices.slice(0, 10) : [])
      .map((c) => ({ id: Number.isInteger(c?.id) ? c.id : null, text: text(c?.text), correct: c?.correct === true }))
      .filter((c) => c.text || c.correct),
    passages: (Array.isArray(q?.passages) ? q.passages.slice(0, 50) : [])
      .map((p) => ({ ref: text(p?.ref), text: text(p?.text) }))
      .filter((p) => p.ref || p.text),
  }));
  if (!lesson.questions.length) errors.push('Ajoutez au moins une question.');
  lesson.questions.forEach((q, i) => {
    if (!q.text || q.text.length > 500) errors.push(`Question ${i + 1} : écrivez l'énoncé (500 caractères au maximum).`);
    if (q.answer.length > 5000) errors.push(`Question ${i + 1} : l'explication est trop longue.`);
    if (q.choices.length < 2) errors.push(`Question ${i + 1} : écrivez au moins deux propositions.`);
    else if (q.choices.filter((c) => c.correct).length !== 1) errors.push(`Question ${i + 1} : cochez la bonne réponse.`);
    if (q.choices.some((c) => !c.text || c.text.length > 300)) errors.push(`Question ${i + 1} : chaque proposition doit avoir un texte (300 caractères au maximum).`);
    if (new Set(q.choices.map((c) => c.text.toLowerCase())).size !== q.choices.length) errors.push(`Question ${i + 1} : deux propositions sont identiques.`);
    if (q.passages.some((p) => !p.ref || !p.text)) errors.push(`Question ${i + 1} : chaque verset doit avoir une référence et un texte.`);
    if (q.passages.some((p) => p.ref.length > 120 || p.text.length > 15000)) errors.push(`Question ${i + 1} : un verset est trop long.`);
  });
  return { lesson, errors };
}
