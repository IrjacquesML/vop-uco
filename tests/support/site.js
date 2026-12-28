// Outils communs : site complet sur une base temporaire « depliantweb_test_… », supprimée à la fin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

export const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'depliantweb-'));
process.env.DB_NAME = `depliantweb_test_${process.pid}`;
process.env.STORAGE_DIR = storage;
process.env.APP_SECRET = 'secret-de-test-uniquement-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.WEBHOOKS_LOCAL = '1'; // le test reçoit les webhooks sur cette machine

export const { install } = await import('../../src/install.js');
const { createApp } = await import('../../src/app.js');
export const { one, pool, run } = await import('../../src/db.js');
let server;
export let base;

before(async () => {
  assert.equal(await install(), 20);
  assert.equal(await install(), 0, 'une seconde installation ne réimporte rien');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.closeAllConnections();
  server?.close();
  await run(`DROP DATABASE IF EXISTS ${process.env.DB_NAME}`);
  await pool.end();
  fs.rmSync(storage, { recursive: true, force: true });
});

/** Petit navigateur : garde les cookies et le jeton CSRF. */
export function browser() {
  const jar = new Map();
  let csrf = '';
  const request = async (url, options = {}) => {
    const res = await fetch(base + url, { redirect: 'manual', ...options, headers: { cookie: [...jar].map((c) => c.join('=')).join('; '), ...options.headers } });
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c);
      if (value) jar.set(name, value); else jar.delete(name);
    }
    const body = await res.text();
    csrf = /name="_csrf" value="([^"]+)"/.exec(body)?.[1] ?? csrf;
    return { status: res.status, location: res.headers.get('location'), type: res.headers.get('content-type'), body };
  };
  return {
    get: (url) => request(url),
    post: (url, data = {}, headers = {}) => request(url, { method: 'POST', headers, body: new URLSearchParams({ _csrf: csrf, ...data }) }),
    upload: (url, data, files = {}) => {
      const form = new FormData();
      for (const [k, v] of Object.entries({ _csrf: csrf, ...data })) form.set(k, v);
      for (const [k, [bytes, name]] of Object.entries(files)) form.set(k, new Blob([bytes]), name);
      return request(url, { method: 'POST', body: form });
    },
  };
}

export const profile = {
  first_name: 'Élève', last_name: 'Test', phone: '+243 812 345 678', confession: 'Catholique', country: 'RDC', province: 'Kinshasa',
  city: 'Kinshasa', commune: 'Ngaliema', quarter: 'Binza', street: 'Avenue Test', house_number: '12', landmark: '',
};
export const account = (email, extra = {}) => ({ ...profile, email, password: 'motdepasse-test', password_confirm: 'motdepasse-test', consent: '1', ...extra });
export async function learner(email) {
  const b = browser();
  await b.get('/inscription');
  assert.equal((await b.post('/inscription', account(email))).status, 302);
  return b;
}
/** Lance la vraie commande « npm run create-admin » avec ces réponses. */
export async function createAdmin(answers) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../scripts/create-admin.js', import.meta.url))]);
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  child.stdin.end(`${answers.join('\n')}\n`);
  const [code] = await once(child, 'close');
  return { code, output };
}
/** Pour chaque question de la page : le champ, puis l'identifiant de la bonne proposition (ou d'une mauvaise si wrong contient son rang). */
export async function picks(slug, wrong = []) {
  const rows = await run(`SELECT q.id, q.position, c.id AS choice, c.correct FROM questions q JOIN lessons l ON l.id = q.lesson_id
    JOIN choices c ON c.question_id = q.id WHERE l.slug = ? ORDER BY q.position, c.position`, [slug]);
  const out = {};
  for (const r of rows) if (Boolean(r.correct) !== wrong.includes(r.position)) out[`answer_${r.id}`] ??= String(r.choice);
  return out;
}
export const PASSWORD = { confirm_password: 'motdepasse-admin' };
let adminBrowser;
export async function administrator() {
  if (adminBrowser) return adminBrowser;
  const b = browser();
  await createAdmin(['admin@example.test', 'Admin', 'Test', 'motdepasse-admin', 'motdepasse-admin']);
  await b.get('/connexion');
  assert.equal((await b.post('/connexion', { email: 'admin@example.test', password: 'motdepasse-admin' })).location, '/admin');
  return (adminBrowser = b);
}

