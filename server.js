import { createApp } from './src/app.js';
import { config } from './src/config.js';
import { one, pool } from './src/db.js';
import { purgeSessions } from './src/security.js';
import { deliverDue, purgeDeliveries } from './src/webhooks.js';

if (config.secret.length < 32) {
  console.error("Configuration absente : lancez d'abord « npm run setup ».");
  process.exit(1);
}
try {
  await one('SELECT 1 FROM lessons LIMIT 1');
  await one('SELECT role_id FROM users LIMIT 1'); // base d'une version plus ancienne
} catch (err) {
  console.error(err.code === 'ECONNREFUSED'
    ? 'MySQL ne répond pas. Démarrez MySQL dans le panneau XAMPP, puis réessayez.'
    : `Base de données indisponible (${err.code}). Lancez « npm run setup ».`);
  process.exit(1);
}

await purgeSessions();
setInterval(() => Promise.all([purgeSessions(), purgeDeliveries()]).catch(console.error), 6 * 3600e3).unref();
setInterval(() => deliverDue().catch(console.error), 15e3).unref();

// Express 5 transmet aussi les erreurs d'écoute à cette fonction.
const server = createApp().listen(config.port, config.host, (err) => {
  if (!err) return console.log(`La Voix de l'Espérance : http://localhost:${config.port}`);
  console.error(err.code === 'EADDRINUSE'
    ? `Le port ${config.port} est déjà utilisé. Le site est peut-être déjà lancé : ouvrez http://localhost:${config.port}. Sinon, changez PORT dans .env.`
    : err);
  process.exit(1);
});
const stop = () => server.close(async () => { await pool.end(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
