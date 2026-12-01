// Villes et villages principaux de la zone (nom, population, position de la mairie)
//
//   node scripts/fetch-places.mjs        →  public/data/places.json
//
// Source : API Découpage administratif (geo.api.gouv.fr, INSEE / IGN), licence ouverte.
import fs from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA } from '../src/area.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const OUT = path.resolve('public/data');
const MIN_POP = 1500; // en dessous : trop de villages, la carte devient illisible
const DEPTS = ['67', '68', '88', '90', '70', '54', '57'];

const places = [];
for (const d of DEPTS) {
  const r = await fetch(`https://geo.api.gouv.fr/departements/${d}/communes?fields=nom,population,mairie,centre&format=json`);
  if (!r.ok) throw new Error(`geo.api ${d} ${r.status}`);
  for (const c of await r.json()) {
    if ((c.population ?? 0) < MIN_POP) continue;
    const pt = (c.mairie || c.centre)?.coordinates;
    if (!pt) continue;
    const [x, y] = proj4('EPSG:4326', 'EPSG:2154', pt);
    if (x < AREA.xmin + 300 || x > AREA.xmax - 300 || y < AREA.ymin + 300 || y > AREA.ymax - 300) continue;
    places.push({ name: c.nom, pop: c.population, x: Math.round(x), y: Math.round(y) });
  }
}
places.sort((a, b) => b.pop - a.pop);
await fs.writeFile(path.join(OUT, 'places.json'), JSON.stringify({ source: 'geo.api.gouv.fr (INSEE, IGN)', fetched: new Date().toISOString(), places }));
console.log(`OK → places.json : ${places.length} communes ≥ ${MIN_POP} hab. (${places.slice(0, 8).map((p) => p.name).join(', ')}…)`);
