import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { config } from './config.js';
import { one } from './db.js';

export const imagesDir = path.join(config.storage, 'images');
export const pdfDir = path.join(config.storage, 'pdf');

const thumbsDir = path.join(config.storage, 'vignettes');

/** Version légère d'une image (WebP, 640 px), créée à la première demande puis conservée. */
export async function sendThumbnail(req, res, next) {
  const name = path.basename(req.params.file);
  const target = path.join(thumbsDir, `${name}.webp`);
  try {
    await fs.access(target);
  } catch {
    try {
      const source = await fs.readFile(path.join(imagesDir, name));
      await fs.mkdir(thumbsDir, { recursive: true });
      const partial = `${target}.${crypto.randomBytes(4).toString('hex')}`;
      await sharp(source).rotate().resize({ width: 640, withoutEnlargement: true }).webp({ quality: 74 }).toFile(partial);
      await fs.rename(partial, target);
    } catch (err) {
      return err.code === 'ENOENT' ? next() : res.redirect(`/media/images/${encodeURIComponent(name)}`);
    }
  }
  res.sendFile(target, { maxAge: config.production ? '7d' : 0 });
}

// En mémoire : rien n'est écrit sur le disque avant les contrôles.
export const parseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 2, fieldSize: 2 * 1024 * 1024 },
}).fields([{ name: 'image', maxCount: 1 }, { name: 'pdf', maxCount: 1 }]);

/** Type réel du fichier d'après ses premiers octets (l'extension n'est pas fiable). */
export function sniff(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buffer.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  return null;
}

const tooBig = (message) => Object.assign(new Error(message), { status: 413, expose: true, quota: true });

/** Écrit le fichier après contrôle du type, de la taille et de l'espace restant. Renvoie sa fiche pour la médiathèque. */
export async function saveUpload(file, settings) {
  const ext = sniff(file.buffer);
  if (!ext) throw Object.assign(new Error("Ce type de fichier n'est pas accepté."), { status: 422, expose: true });
  if (file.size > settings.upload_max_mb * 1024 ** 2) throw tooBig(`Ce fichier dépasse ${settings.upload_max_mb} Mo.`);
  const { used } = await one('SELECT COALESCE(SUM(size), 0) AS used FROM media');
  if (Number(used) + file.size > settings.storage_quota_mb * 1024 ** 2) throw tooBig(`L'espace prévu pour les fichiers (${settings.storage_quota_mb} Mo) est plein.`);
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(ext === 'pdf' ? pdfDir : imagesDir, name), file.buffer);
  // multer lit le nom en latin1 ; les navigateurs l'envoient en UTF-8.
  const original = Buffer.from(file.originalname || name, 'latin1').toString('utf8').replace(/[\u0000-\u001f\ufffd]/g, '').slice(0, 190);
  return { kind: ext === 'pdf' ? 'pdf' : 'image', file: name, name: original || name, size: file.size };
}
export const mediaDir = (kind) => (kind === 'pdf' ? pdfDir : imagesDir);

export async function removeFile(dir, name) {
  if (!name) return;
  await fs.rm(path.join(dir, path.basename(name)), { force: true });
  if (dir === imagesDir) await fs.rm(path.join(thumbsDir, `${path.basename(name)}.webp`), { force: true });
}
