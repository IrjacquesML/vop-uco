// Avertit d'autres services quand quelque chose se passe sur le site. Les envois passent par une file en base, avec nouvel essai.
import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { config } from './config.js';
import { all, run } from './db.js';

export const EVENTS = { 'user.registered': 'Nouvelle inscription', 'lesson.submitted': 'Leçon envoyée par un élève' };
const RETRY_MINUTES = [1, 5, 30, 180]; // puis abandon

// ---- Secret chiffré en base : il faut pouvoir le relire pour signer
const key = () => crypto.hkdfSync('sha256', config.secret, '', 'webhooks', 32);
export function seal(secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key()), iv);
  const body = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(box) {
  const raw = Buffer.from(box, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key()), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// ---- Adresses interdites : le site ne doit pas servir à atteindre le réseau local
const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4');
const isPublic = (ip) => {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  // IPv6 : seulement les adresses publiques, sans les formes qui contiennent une adresse IPv4 (6to4, Teredo).
  return /^[23]/.test(ip) && !/^2002:|^2001:0*:/i.test(ip) && !/^2001::/i.test(ip) && !/^2001:db8:/i.test(ip);
};

export function badUrl(value) {
  let url;
  try { url = new URL(value); } catch { return 'Cette adresse n’est pas valide.'; }
  if (config.localWebhooks && ['http:', 'https:'].includes(url.protocol)) return null;
  if (url.protocol !== 'https:') return 'L’adresse doit commencer par « https:// ».';
  if (url.username || url.password) return 'L’adresse ne doit pas contenir de mot de passe.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? !isPublic(host) : !host.includes('.')) return 'Cette adresse appartient à un réseau privé.';
  return null;
}

/** L'adresse IP est contrôlée au moment de la connexion : un nom de domaine ne peut pas changer de cible entre les deux. */
const lookup = (host, options, done) => dns.lookup(host, { ...options, all: true }, (err, list) => {
  if (err) return done(err);
  if (!config.localWebhooks && list.some((a) => !isPublic(a.address))) return done(new Error('adresse privée refusée'));
  if (options.all) return done(null, list);
  done(null, list[0].address, list[0].family);
});

function post(url, body, headers) {
  return new Promise((resolve) => {
    const problem = badUrl(url);
    if (problem) return resolve({ ok: false, result: problem });
    const target = new URL(url);
    const req = (target.protocol === 'http:' ? http : https).request(target, {
      method: 'POST', lookup, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'webhook', ...headers }, signal: AbortSignal.timeout(8000),
    }, (res) => {
      res.destroy(); // la réponse n'est pas lue, et une redirection n'est pas suivie
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, result: `Réponse ${res.statusCode}` });
    });
    req.on('error', (err) => resolve({ ok: false, result: (err.name === 'AbortError' || err.name === 'TimeoutError' ? 'Pas de réponse' : err.message).slice(0, 200) }));
    req.end(body);
  });
}

/** Met l'événement en file. data ne contient que des numéros : aucune donnée personnelle ne sort du site. */
export async function emit(event, data) {
  const hooks = await all('SELECT id FROM webhooks WHERE active = 1 AND FIND_IN_SET(?, events)', [event]);
  if (hooks.length) await enqueue(hooks.map((h) => h.id), event, data);
}
export const enqueue = (ids, event, data) => run('INSERT INTO webhook_deliveries (webhook_id, event, payload) VALUES ?',
  [ids.map((id) => [id, event, JSON.stringify({ event, date: new Date().toISOString(), data })])]);

let busy = false;
/** Envoie ce qui est en attente. Signature : HMAC-SHA256 de « horodatage.corps ». */
export async function deliverDue() {
  if (busy) return;
  busy = true;
  try {
    const due = await all(`SELECT d.*, w.url, w.secret_box FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
      WHERE d.status = 'attente' AND d.next_at <= UTC_TIMESTAMP() AND w.active = 1 ORDER BY d.id LIMIT 20`);
    await Promise.all(due.map(async (d) => {
      const time = Math.floor(Date.now() / 1000);
      const signature = crypto.createHmac('sha256', unseal(d.secret_box)).update(`${time}.${d.payload}`).digest('hex');
      const { ok, result } = await post(d.url, d.payload, { 'X-Webhook-Id': String(d.id), 'X-Webhook-Timestamp': String(time), 'X-Webhook-Signature': `sha256=${signature}` });
      const wait = RETRY_MINUTES[d.attempts];
      await run('UPDATE webhook_deliveries SET status = ?, attempts = attempts + 1, result = ?, next_at = UTC_TIMESTAMP() + INTERVAL ? MINUTE WHERE id = ?',
        [ok ? 'envoye' : wait ? 'attente' : 'echec', result, wait ?? 0, d.id]);
    }));
  } finally {
    busy = false;
  }
}
export const purgeDeliveries = () => run("DELETE FROM webhook_deliveries WHERE status <> 'attente' AND created_at < UTC_TIMESTAMP() - INTERVAL 30 DAY");
