// Foto-opslag: een PRIVÉ Vercel Blob-store online, of de map data/uploads tijdens lokale ontwikkeling.
//   Online:  BLOB_READ_WRITE_TOKEN, of BLOB_STORE_ID (OIDC) — wordt gezet als je de store aan het project koppelt
//   Lokaal:  niets instellen
// In de databank staat in beide gevallen enkel de bestandsnaam (<uuid>.jpg). De browser haalt foto's op via
// /uploads/<naam>; die route vereist aanmelding, dus foto's zijn enkel zichtbaar voor aangemelde gezinsleden.
import { put, del, get } from '@vercel/blob';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOAD_DIR } from './config.js';

export const useBlob = !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

export const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };

const NAME = /^[\w-]+\.(jpg|png|webp|heic|heif)$/;
const blobPath = (name) => `planten/${name}`;

/** Is dit een geldige bestandsnaam van een foto die wij zelf hebben opgeslagen? */
export const isPhotoRef = (ref) => typeof ref === 'string' && NAME.test(ref);

export async function savePhoto(buffer, mimetype) {
  const name = randomUUID() + (EXT[mimetype] || '.jpg');
  if (useBlob) {
    await put(blobPath(name), buffer, { access: 'private', contentType: mimetype, addRandomSuffix: false });
    return name;
  }
  if (process.env.VERCEL) {
    throw Object.assign(new Error('Foto-opslag is niet ingesteld: koppel een Blob-store aan dit Vercel-project en redeploy (BLOB_READ_WRITE_TOKEN of BLOB_STORE_ID ontbreekt).'), { status: 500, expose: true });
  }
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, name), buffer);
  return name;
}

/**
 * Haal een foto op uit de privé Blob-store.
 * Geeft { status: 200, stream, contentType, etag, size }, { status: 304, etag } of null (niet gevonden).
 */
export async function readBlobPhoto(name, ifNoneMatch) {
  if (!isPhotoRef(name)) return null;
  const r = await get(blobPath(name), { access: 'private', ...(ifNoneMatch ? { ifNoneMatch } : {}) });
  if (!r) return null;
  if (r.statusCode === 304) return { status: 304, etag: r.blob.etag };
  return { status: 200, stream: r.stream, contentType: r.blob.contentType, etag: r.blob.etag, size: r.blob.size };
}

export async function removePhoto(name) {
  if (!isPhotoRef(name)) return;
  try {
    if (useBlob) await del(blobPath(name));
    else await fs.rm(path.join(UPLOAD_DIR, name), { force: true });
  } catch (e) {
    console.warn('Foto verwijderen mislukt', name, e.message);
  }
}
