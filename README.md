# Tuin Flobecq 🌿

Catalogus van alle planten, bomen en struiken in de tuin, met fotoherkenning (Pl@ntNet)
en een snoeikalender: "wat kunnen we dit weekend in de tuin doen?".

## Starten

```bash
npm install
cp .env.example .env     # en vul PLANTNET_API_KEY in
npm start
```

Open http://localhost:3000. De server toont ook een adres voor je gsm (zelfde wifi).

## Pl@ntNet-sleutel

1. Maak een gratis account op https://my.plantnet.org/
2. Kopieer je API-sleutel naar `.env` (`PLANTNET_API_KEY=...`)
3. Herstart de server. Krijg je "sleutel ongeldig of niet toegelaten", controleer dan
   de sleutel en eventuele beperkingen in je Pl@ntNet-accountinstellingen.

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

## Gegevens

Alles staat in `data/`: `tuin.db` (SQLite) en `uploads/` (foto's). Maak daar een back-up van.
De snoeigids staat in `pruning-guide.js` en is makkelijk uit te breiden.
