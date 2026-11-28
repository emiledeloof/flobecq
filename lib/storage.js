// Foto-opslag: Vercel Blob online, of de map data/uploads tijdens lokale ontwikkeling.
//   Online:  BLOB_READ_WRITE_TOKEN (wordt automatisch gezet als je een Blob-store aan je Vercel-project koppelt)
//   Lokaal:  niets instellen
// In de database staat bij Blob de volledige https-URL, lokaal enkel de bestandsnaam.
import { put, del } from '@vercel/blob';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOAD_DIR } from './config.js';

export const useBlob = !!process.env.BLOB_READ_WRITE_TOKEN;

export const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };

const LOCAL_NAME = /^[\w-]+\.\w+$/;
const BLOB_URL = /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/[\w./-]+$/i;

/** Is dit een geldige verwijzing naar een foto die wij zelf hebben opgeslagen? */
export const isPhotoRef = (ref) => typeof ref === 'string' && (useBlob ? BLOB_URL.test(ref) : LOCAL_NAME.test(ref));

export async function savePhoto(buffer, mimetype) {
  const name = randomUUID() + (EXT[mimetype] || '.jpg');
  if (useBlob) {
    const blob = await put(`planten/${name}`, buffer, { access: 'public', contentType: mimetype, addRandomSuffix: false });
    return blob.url;
  }
  if (process.env.VERCEL) {
    throw Object.assign(new Error('Foto-opslag is niet ingesteld (BLOB_READ_WRITE_TOKEN ontbreekt).'), { status: 500, expose: true });
  }
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, name), buffer);
  return name;
}

export async function removePhoto(ref) {
  if (!ref) return;
  try {
    if (BLOB_URL.test(ref)) {
      if (useBlob) await del(ref);
    } else if (LOCAL_NAME.test(ref)) {
      await fs.rm(path.join(UPLOAD_DIR, ref), { force: true });
    }
  } catch (e) {
    console.warn('Foto verwijderen mislukt', ref, e.message);
  }
}
