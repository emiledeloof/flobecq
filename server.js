// Lokaal draaien: `npm start`. (Op Vercel wordt api/index.js gebruikt en serveert Vercel zelf de map public/.)
import express from 'express';
import os from 'node:os';
import path from 'node:path';
import app from './lib/app.js';
import { ROOT, PLANTNET_KEY } from './lib/config.js';
import { authEnabled } from './lib/auth.js';
import { useBlob } from './lib/storage.js';

const PORT = Number(process.env.PORT || 3000);

const server = express();
server.use(express.static(path.join(ROOT, 'public')));
server.use(app);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🌿 Tuincatalogus draait op http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`   Op je gsm (zelfde wifi): http://${a.address}:${PORT}`);
    }
  }
  console.log(`   Database: ${process.env.TURSO_DATABASE_URL ? 'Turso (online)' : 'lokaal bestand data/tuin.db'}`);
  console.log(`   Foto's:   ${useBlob ? 'Vercel Blob (online)' : 'lokale map data/uploads'}`);
  console.log(`   Wachtwoord: ${authEnabled ? 'aan' : 'uit (APP_PASSWORD niet ingesteld)'}`);
  if (!PLANTNET_KEY) console.log('   ⚠ Geen PLANTNET_API_KEY ingesteld: fotoherkenning staat uit (zie README).');
  console.log('');
});
