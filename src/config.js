import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* .env facultatif : variables d'environnement */ }

const env = process.env;
export const config = {
  port: Number(env.PORT ?? 3000),
  host: env.HOST || '127.0.0.1',
  production: env.NODE_ENV === 'production',
  trustProxy: Number(env.TRUST_PROXY || 0),
  secret: env.APP_SECRET || '',
  localWebhooks: env.WEBHOOKS_LOCAL === '1', // essais seulement : autorise http et le réseau local
  db: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'depliantweb',
  },
  storage: path.resolve(root, env.STORAGE_DIR || 'storage'),
};
