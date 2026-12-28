// Prépare l'application : fichier .env, base MySQL, import des leçons. Peut être relancé sans risque.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.env');
if (!fs.existsSync(envFile)) {
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(envFile, fs.readFileSync(path.join(root, '.env.example'), 'utf8').replace(/^APP_SECRET=$/m, `APP_SECRET=${secret}`));
  console.log('Fichier .env créé.');
}

const { config } = await import('../src/config.js');
const { install } = await import('../src/install.js');
const { pool } = await import('../src/db.js');
try {
  const imported = await install();
  console.log(`Base « ${config.db.database} » prête. ${imported ? `${imported} leçons importées.` : 'Leçons déjà présentes, rien à importer.'}`);
} catch (err) {
  console.error(err.code === 'ECONNREFUSED'
    ? 'MySQL ne répond pas. Démarrez MySQL dans le panneau XAMPP, puis relancez « npm run setup ».'
    : err);
  process.exitCode = 1;
}
await pool.end();
