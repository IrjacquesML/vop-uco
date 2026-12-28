// Niveaux : 'user' (élève), 'admin' (permissions de son rôle), 'super' (tout, y compris les écrans réservés).

/** Permissions qu'un rôle peut recevoir. Tout ce qui n'est pas ici est réservé au super administrateur. */
export const PERMISSIONS = {
  'Leçons': {
    'lessons.edit': 'Créer et modifier les leçons',
    'lessons.publish': 'Publier, ordonner et verrouiller les leçons',
    'lessons.delete': 'Mettre les leçons à la corbeille et les restaurer',
    'media.manage': 'Gérer la médiathèque',
  },
  'Élèves': {
    'works.manage': 'Lire et commenter les réponses',
    'users.view': 'Voir les comptes des élèves',
    'users.edit': 'Modifier les informations des élèves',
    'users.access': 'Suspendre, bannir, fermer les sessions, donner un mot de passe',
    'users.export': 'Exporter la liste des élèves',
    'users.impersonate': 'Voir le site en tant qu’un élève',
    'users.delete': 'Supprimer définitivement un élève',
  },
  'Pages': {
    'pages.edit': 'Écrire des pages et des brouillons',
    'pages.publish': 'Publier, retirer et restaurer les pages',
    'menus.edit': 'Modifier les menus',
  },
  'Site': {
    'settings.contact': 'Modifier les coordonnées de l’église',
    'audit.view': 'Lire le journal',
  },
};
export const PERMISSION_KEYS = Object.values(PERMISSIONS).flatMap(Object.keys);

/** Rôles proposés à l'installation ; le super administrateur peut les changer. */
export const DEFAULT_ROLES = [
  ['Éditeur', 'Leçons, pages et médias', ['lessons.edit', 'lessons.publish', 'lessons.delete', 'media.manage', 'pages.edit', 'pages.publish', 'menus.edit']],
  ['Moniteur', 'Suivi des élèves et de leurs réponses', ['works.manage', 'users.view']],
  ['Secrétaire', 'Gestion des comptes des élèves', ['works.manage', 'users.view', 'users.edit', 'users.access', 'users.export', 'settings.contact']],
];

export const isStaff = (user) => user?.role === 'admin' || user?.role === 'super';

/** permission : une clé de PERMISSIONS, 'staff' (tout administrateur) ou 'super'. */
export function can(user, permission) {
  if (user?.role === 'super') return true;
  if (user?.role !== 'admin') return false;
  return permission === 'staff' || (permission !== 'super' && user.permissions.has(permission));
}
