// Paramètres du site : valeurs par défaut ici, valeurs choisies dans la table settings.
import { all } from './db.js';

const bool = (label, value, hint) => ({ type: 'bool', label, value, hint });
const int = (label, value, min, max, hint) => ({ type: 'int', label, value, min, max, hint });

export const SETTINGS = {
  'Fonctions du site': {
    registrations_open: bool('Inscriptions ouvertes', true, 'Sinon, personne ne peut créer de compte.'),
    sequential_lessons: bool('Leçons ouvertes une à une', true, 'Sinon, toutes les leçons publiées sont accessibles.'),
    pdf_download: bool('Téléchargement des dépliants PDF', true),
    self_delete: bool('Les élèves peuvent supprimer leur compte', true),
  },
  'Maintenance': {
    maintenance: bool('Mode maintenance', false, 'Seuls les administrateurs voient le site.'),
    maintenance_message: { type: 'text', label: 'Message affiché', value: 'Le site est en maintenance. Revenez un peu plus tard.', max: 300 },
  },
  'Sécurité': {
    session_days: int('Durée de connexion des élèves, en jours', 14, 1, 60),
    staff_session_hours: int('Durée de connexion des administrateurs, en heures', 12, 1, 72),
    password_min: int('Longueur minimale des mots de passe', 8, 8, 64, 'Pour les nouveaux mots de passe.'),
    login_attempts: int('Essais de connexion ratés par 15 minutes', 10, 3, 50),
    viewing_minutes: int('Durée de « Voir en tant que », en minutes', 15, 5, 30),
  },
  'Quotas': {
    upload_max_mb: int('Taille maximale d’un fichier, en Mo', 15, 1, 15),
    storage_quota_mb: int('Espace total pour les fichiers, en Mo', 1000, 50, 100000),
    lessons_per_day: int('Leçons envoyées par élève et par jour', 0, 0, 50, '0 : pas de limite.'),
  },
};
const ENTRIES = Object.values(SETTINGS).flatMap(Object.entries);

export async function loadSettings(conn) {
  const rows = conn ? (await conn.query('SELECT name, value FROM settings'))[0] : await all('SELECT name, value FROM settings');
  const saved = Object.fromEntries(rows.map((r) => [r.name, r.value]));
  const settings = {};
  for (const [name, s] of ENTRIES) {
    const raw = saved[name];
    settings[name] = raw === undefined ? s.value : s.type === 'bool' ? raw === '1' : s.type === 'int' ? Number(raw) : raw;
  }
  return { settings, saved };
}

/** Lit le formulaire des paramètres. */
export function readSettings(body) {
  const values = {}, errors = {};
  for (const [name, s] of ENTRIES) {
    const raw = typeof body[name] === 'string' ? body[name].trim() : '';
    if (s.type === 'bool') values[name] = raw === '1';
    else if (s.type === 'int') {
      values[name] = Number(raw);
      if (!/^\d+$/.test(raw) || values[name] < s.min || values[name] > s.max) errors[name] = `Indiquez un nombre entre ${s.min} et ${s.max}.`;
    } else {
      values[name] = raw;
      if (!raw || raw.length > s.max) errors[name] = `Écrivez un texte de ${s.max} caractères au maximum.`;
    }
  }
  return { values, errors };
}

export async function saveSettings(tx, values) {
  const rows = Object.entries(values).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)]);
  await tx.query('INSERT INTO settings (name, value) VALUES ? ON DUPLICATE KEY UPDATE value = VALUES(value)', [rows]);
}
