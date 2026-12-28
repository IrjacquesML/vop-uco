import mysql from 'mysql2/promise';
import { config } from './config.js';

export const pool = mysql.createPool({
  ...config.db,
  charset: 'utf8mb4',
  timezone: 'Z',
  connectionLimit: 10,
});
// Dates en UTC et mode strict (XAMPP est permissif par défaut : il tronque sans prévenir).
pool.pool.on('connection', (c) => {
  c.query("SET time_zone = '+00:00', sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION'");
});

export const all = async (sql, params = []) => (await pool.query(sql, params))[0];
export const one = async (sql, params = []) => (await all(sql, params))[0] ?? null;
export const run = all;

/** Exécute fn(connexion) dans une transaction. */
export async function transaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
