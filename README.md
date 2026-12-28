# La Voix de l'Espérance : cours biblique en ligne

Application web des 20 dépliants « Réponses de Dieu aux questions de l'homme » (Église adventiste du 7ème jour, Union du Congo Ouest).

- **Élèves** : compte avec confession religieuse et adresse complète, lecture des leçons, choix enregistrés automatiquement, questionnaire à choix multiple noté sur 10 à l'envoi, moyenne et total des points, leçons ouvertes une à une (la lecture confirmée et l'envoi d'une leçon ouvrent la suivante), téléchargement du dépliant PDF.
- **Administrateurs** : un rôle aux permissions choisies (leçons, réponses, comptes des élèves, pages, menus, coordonnées, journal). Ils ne voient et ne modifient que les comptes d'élèves.
- **Super administrateur** : tous les droits, et lui seul gère les administrateurs, les rôles, les paramètres, les clés d'accès, les webhooks et l'effacement définitif.

## Démarrer

Il faut Node.js 20.12 ou plus récent, et MySQL démarré dans le panneau XAMPP.

```powershell
npm install
npm run setup    # crée .env, la base « depliantweb » et importe les 20 leçons
npm start        # http://localhost:3000
```

`npm run setup` peut être relancé : il n'efface rien et n'importe les leçons que si la table est vide.

**Premier super administrateur** : aucune page du site ne permet d'en créer un. Lancez cette commande sur l'ordinateur qui héberge le site ; elle peut aussi donner ce niveau à un compte existant. Il peut ensuite nommer d'autres administrateurs parmi les personnes déjà inscrites.

```powershell
npm run create-admin
```

## Règles de l'administration

- Chaque route déclare sa permission (`src/routes/admin/kit.js`) et le serveur la vérifie. Masquer un lien ne suffit jamais.
- Les actions graves redemandent le mot de passe ; cinq erreurs bloquent la confirmation pendant 15 minutes.
- Il reste toujours au moins un super administrateur actif, même si deux actions arrivent en même temps.
- « Voir en tant que » est en lecture seule, limité dans le temps, signalé par un bandeau et noté au journal.
- Leçons et pages supprimées vont à la corbeille ; les réponses des élèves sont conservées jusqu'à l'effacement définitif.
- Le journal refuse toute modification (déclencheurs MySQL) et chaque trace est signée avec la précédente. Quelqu'un qui possède le compte `root` de MySQL peut contourner les déclencheurs, mais « Vérifier l'intégrité » le montre. Les données personnelles y sont remplacées par « (masqué) ». Changer `APP_SECRET` fait échouer cette vérification et rend les webhooks illisibles.

## Rapport PDF

« Rapports », dans l'administration, crée un document PDF pour une période choisie. Tout administrateur y a accès, mais chaque partie demande les permissions correspondantes (`SECTIONS` dans `src/report.js`) : la liste nominative des élèves demande le droit d'export, et la partie Administration est réservée au super administrateur. Chaque création est notée au journal.

## Clés d'accès et webhooks

`GET /api/v1/lecons` et `GET /api/v1/statistiques`, avec l'en-tête `Authorization: Bearer dw_…`. Lecture seule.

Un webhook reçoit un `POST` JSON. Vérifiez l'en-tête `X-Webhook-Signature`, égal à `sha256=` suivi du HMAC-SHA256 de `X-Webhook-Timestamp`, un point, puis le corps reçu. Le message ne contient que des numéros.

## Organisation

| Chemin | Rôle |
| --- | --- |
| `schema.sql` | Tables MySQL |
| `src/routes/` | Pages publiques, comptes, espace élève, administration |
| `src/routes/admin/` | Administration : contenu, personnes, pages, système |
| `src/permissions.js` | Permissions et rôles de départ |
| `src/security.js` | Mots de passe, sessions, protection des formulaires, « Voir en tant que » |
| `src/audit.js` | Journal |
| `src/report.js`, `src/report-pdf.js` | Chiffres et mise en page du rapport PDF |
| `src/settings.js` | Paramètres du site et leurs limites |
| `views/`, `public/` | Gabarits EJS, styles, scripts, polices |
| `data/seed/` | Contenu extrait des PDF, utilisé à l'installation |
| `storage/` | Images et PDF en service (dont ceux ajoutés par l'administration) |
| `tests/` | `npm test`, sur une base temporaire supprimée à la fin |

## Sauvegarder

Sauvegardez ensemble la base et le dossier `storage/` :

```powershell
C:\xampp\mysql\bin\mysqldump.exe -u root --default-character-set=utf8mb4 --result-file=sauvegarde.sql depliantweb
```

## Mettre en ligne

1. Créez un utilisateur MySQL réservé à l'application, avec un mot de passe (n'utilisez pas `root`), et reportez-le dans `.env`.
2. Placez l'application derrière un serveur HTTPS (nginx, Apache…), puis réglez `NODE_ENV=production` et `TRUST_PROXY=1`. En production, la connexion ne fonctionne qu'en HTTPS.
3. Créez le super administrateur avec `npm run create-admin`.
4. Ne publiez jamais le fichier `.env`.
5. Si le journal binaire de MySQL est actif (`log_bin=ON`, par défaut avec MySQL 8), l'utilisateur du site ne peut pas créer les deux déclencheurs du journal : `npm run setup` s'arrête et le dit. Créez-les une fois avec un compte administrateur de MySQL (`CREATE DEFINER='utilisateur'@'localhost' TRIGGER …`, voir `AUDIT_TRIGGERS` dans `src/install.js`), puis relancez `npm run setup`.
6. Une fois les tables installées, retirez à l'utilisateur MySQL du site les droits `DROP`, `ALTER` et `TRIGGER` : le journal n'en sera que mieux protégé.
