// Crée un super administrateur, sur l'ordinateur qui héberge le site : npm run create-admin.
// Si l'adresse correspond à un compte existant, ce compte devient super administrateur.
// Les autres administrateurs se nomment ensuite dans le site, parmi les comptes existants.
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { audit } from '../src/audit.js';
import { one, pool, transaction } from '../src/db.js';
import { closeAllSessions, hashPassword } from '../src/security.js';
import { readEmail, readNewPassword } from '../src/validation.js';

let hidden = false;
const output = new Writable({ write(chunk, enc, done) { if (!hidden) process.stdout.write(chunk); done(); } });
const rl = readline.createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();

async function ask(label, secret = false) {
  process.stdout.write(label);
  hidden = secret;
  const { value, done } = await lines.next();
  hidden = false;
  if (secret) process.stdout.write('\n');
  if (done) throw new Error('Création annulée.');
  return secret ? value : value.trim();
}

try {
  const errors = {};
  const email = readEmail({ email: await ask('Adresse e-mail : ') }, errors);
  if (errors.email) throw new Error(errors.email);
  const existing = await one('SELECT id, role FROM users WHERE email = ?', [email]);
  if (existing) {
    if ((await ask('Ce compte existe déjà. En faire un super administrateur ? (oui/non) ')).toLowerCase() !== 'oui') throw new Error('Aucun changement.');
    await transaction(async (tx) => {
      await tx.query("UPDATE users SET role = 'super', role_id = NULL, active = 1, suspended_until = NULL, status_reason = '' WHERE id = ?", [existing.id]);
      await audit(tx, {}, 'user.role', ['user', existing.id], { role: existing.role }, { role: 'super' });
    });
    await closeAllSessions(existing.id);
    console.log('Ce compte est maintenant super administrateur. Son mot de passe ne change pas.');
  } else {
    const first = await ask('Prénom : ');
    const last = await ask('Nom : ');
    if (!first || !last || first.length > 80 || last.length > 80) throw new Error('Indiquez un prénom et un nom (80 caractères au maximum).');
    console.log('Le mot de passe ne s’affiche pas pendant la saisie.');
    const password = await ask('Mot de passe (8 caractères au moins) : ', true);
    readNewPassword({ password, password_confirm: await ask('Confirmer le mot de passe : ', true) }, errors);
    const problem = errors.password || errors.password_confirm;
    if (problem) throw new Error(problem);
    const hash = await hashPassword(password);
    await transaction(async (tx) => {
      const [created] = await tx.query("INSERT INTO users (first_name, last_name, email, password_hash, role) VALUES (?, ?, ?, ?, 'super')", [first, last, email, hash]);
      await audit(tx, {}, 'user.create', ['user', created.insertId], null, { role: 'super' });
    });
    console.log('Super administrateur créé. Connectez-vous sur la page /connexion du site.');
  }
} catch (err) {
  console.error(err.code === 'ECONNREFUSED' ? 'MySQL ne répond pas. Démarrez MySQL dans le panneau XAMPP.' : err.message);
  process.exitCode = 1;
}
rl.close();
await pool.end();
