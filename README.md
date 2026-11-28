# Tuin Flobecq 🌿

Catalogus van alle planten, bomen en struiken in de tuin, met fotoherkenning (Pl@ntNet)
en een snoeikalender: "wat kunnen we dit weekend in de tuin doen?".

## Lokaal starten

```bash
npm install
cp .env.example .env     # en vul PLANTNET_API_KEY in
npm start
```

Open http://localhost:3000. De server toont ook een adres voor je gsm (zelfde wifi).
Lokaal staat alles in `data/`: `tuin.db` (SQLite) en `uploads/` (foto's).

## Online zetten op Vercel (gratis)

Vercel bewaart geen bestanden tussen verzoeken, dus online gebruikt de app:

| Wat        | Dienst          | Waarom                                                         |
|------------|-----------------|----------------------------------------------------------------|
| Databank   | **Turso**       | Gehoste SQLite: zelfde databank als lokaal, ruime gratis laag   |
| Foto's     | **Vercel Blob** | Ingebouwd in Vercel, met één klik gekoppeld                     |
| Toegang    | Gezinswachtwoord | Zonder wachtwoord kan iedereen met de link je tuin aanpassen   |

### 1. Turso-databank

1. Maak een gratis account op https://turso.tech en maak een databank aan.
   Kies een regio in Europa (de Vercel-functie draait in Parijs, `cdg1`, zie `vercel.json`).
2. Noteer de **database-URL** (`libsql://….turso.io`) en maak een **token** aan.
   Met de Turso-CLI: `turso db show <naam> --url` en `turso db tokens create <naam>`.

   (Alternatief: koppel Turso via Vercel → Storage / Marketplace; dan worden de variabelen automatisch gezet.)

### 2. Project op Vercel

1. Zet de code in een (privé) GitHub-repository en importeer die op https://vercel.com/new.
   Er is geen build-stap nodig; `vercel.json` regelt alles.
2. Project → **Storage** → **Create** → **Blob**, kies **Private** en regio **Paris (cdg1)**, en koppel
   aan dit project. `BLOB_READ_WRITE_TOKEN` (of `BLOB_STORE_ID`) wordt automatisch toegevoegd.
   Of met de CLI: `vercel blob create-store flobecq-fotos --access private --region cdg1`.
3. Project → **Settings** → **Environment Variables**:

   | Variabele            | Waarde                                              |
   |----------------------|-----------------------------------------------------|
   | `TURSO_DATABASE_URL` | `libsql://…turso.io`                                |
   | `TURSO_AUTH_TOKEN`   | token uit stap 1                                    |
   | `PLANTNET_API_KEY`   | je Pl@ntNet-sleutel                                 |
   | `APP_PASSWORD`       | het gezinswachtwoord (kies een lange zin)           |
   | `APP_TIMEZONE`       | optioneel, standaard `Europe/Brussels`              |

   `PORT` hoef je **niet** in te stellen: Vercel negeert dat.
4. **Redeploy** zodat de variabelen actief worden.

### 3. Bestaande planten overzetten (eenmalig)

Heb je lokaal al planten toegevoegd? Maak een bestand `.env.cloud` (staat in `.gitignore`):

```
TURSO_DATABASE_URL=libsql://…turso.io
TURSO_AUTH_TOKEN=…
BLOB_READ_WRITE_TOKEN=…     # te vinden bij de Blob-store op Vercel
```

en voer uit:

```bash
npm run migrate
```

Dit kopieert planten, snoeischema's, logboek en foto's naar Turso en Blob. Je lokale bestanden
blijven ongewijzigd. Het script weigert als de online databank al planten bevat.

### Goed om te weten

- **Aanmelden** blijft 180 dagen geldig per toestel. Wachtwoord wijzigen in Vercel + redeploy
  meldt iedereen af.
- **Foto's** staan in een **privé** Blob-store en worden enkel via de app getoond aan aangemelde
  gezinsleden. Elke gsm bewaart een foto na de eerste keer, dus ze wordt maar één keer opgehaald.
- **Fotogrootte**: de browser verkleint foto's tot ±1600 px voor het opladen; Vercel aanvaardt
  max. ±4,5 MB per verzoek.
- **Back-up**: `turso db shell <naam> .dump > backup.sql` maakt een kopie van de databank.
- Pl@ntNet: beperk je sleutel niet tot een IP-adres, want de IP-adressen van Vercel wisselen.

## Pl@ntNet-sleutel

1. Maak een gratis account op https://my.plantnet.org/ (500 herkenningen per dag).
2. Kopieer je API-sleutel naar `.env` (lokaal) of naar de Vercel-variabelen (online).

Zonder sleutel werkt alles behalve de automatische herkenning; je vult de naam dan zelf in
(met zoekhulp in de ingebouwde snoeigids).

## Hoe het werkt

- **Toevoegen**: foto maken → Pl@ntNet geeft de waarschijnlijkste soorten → kies de juiste →
  plek en notities invullen. Het snoeischema wordt automatisch uit de gids overgenomen.
- **Te doen**: wat er deze maand gesnoeid kan worden, per plek in de tuin, met "laatste kans" voor
  periodes die deze maand aflopen en "binnenkort" voor wat volgende maand start.
  Tik "✓ Gedaan" om het te noteren.
- **Kalender**: planning voor de komende 12 maanden. *Per maand* toont per maand alle snoeibeurten
  (met een overzichtsbalk om snel naar een maand te springen); *Per plant* toont een jaarrooster
  met per plant wanneer er gesnoeid moet worden, wat de laatste maand is en wat al gedaan is.
- **Planten**: catalogus met zoeken en filter per plek. Per plant kan je het schema aanpassen,
  de foto vervangen en het logboek bekijken.

## Code

```
server.js              lokaal starten (Express + statische bestanden)
api/index.js           Vercel-functie, gebruikt dezelfde app
lib/app.js             alle API-routes
lib/db.js              Turso / lokaal SQLite-bestand
lib/storage.js         Vercel Blob / lokale map
lib/auth.js            gezinswachtwoord + sessiecookie
lib/pruning-guide.js   ingebouwde snoeigids (makkelijk uit te breiden)
public/                de webapp (HTML/CSS/JS, geen build-stap)
scripts/               eenmalige migratie naar de cloud
```
