import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const PLANTNET_KEY = process.env.PLANTNET_API_KEY || '';
// Servers (zoals Vercel) draaien in UTC; "vandaag" en "deze maand" rekenen we in de tijdzone van de tuin.
export const TIMEZONE = process.env.APP_TIMEZONE || 'Europe/Brussels';

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = () => fmt.format(new Date()); // YYYY-MM-DD
