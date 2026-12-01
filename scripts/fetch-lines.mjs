// Lignes électriques aériennes de la zone, pour l'affichage 3D et comme obstacles :
//   - haute tension (HTB 63 à 400 kV, RTE) : IGN BD TOPO (WFS Géoplateforme)
//   - moyenne tension (HTA) et basse tension (BT) aériennes : open data Enedis
//
//   node scripts/fetch-lines.mjs        →  public/data/powerlines.json
//
// Les hauteurs de câble sont des ordres de grandeur (pas dans les données).
import fs from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA } from '../src/area.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const OUT = path.resolve('public', AREA.dir);
const { xmin, ymin, xmax, ymax } = AREA;
const HTB_H = { '400 kV': 50, '225 kV': 40, '150 kV': 32, '90 kV': 28, '63 kV': 25 };

const lines = [];
const inArea = (c) => c.some(([x, y]) => x >= xmin && x <= xmax && y >= ymin && y <= ymax);
const add = (kind, v, h, coords) => {
  const c = coords.map(([x, y]) => [Math.round(x), Math.round(y)]);
  if (c.length >= 2 && inArea(c)) lines.push({ k: kind, v, h, c });
};
const parts = (geom) => (geom.type === 'MultiLineString' ? geom.coordinates : [geom.coordinates]);

// 1. RTE (BD TOPO), déjà en Lambert 93
console.log('Lignes haute tension (BD TOPO)…');
{
  const url = 'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:ligne_electrique' +
    `&outputFormat=application/json&srsName=EPSG:2154&BBOX=${xmin},${ymin},${xmax},${ymax},EPSG:2154&COUNT=5000`;
  const fc = await (await fetch(url)).json();
  for (const f of fc.features) {
    if (f.properties.etat_de_l_objet && f.properties.etat_de_l_objet !== 'En service') continue;
    const v = f.properties.voltage || 'HTB';
    for (const p of parts(f.geometry)) add('HTB', v, HTB_H[v] ?? 30, p.map((q) => q.slice(0, 2)));
  }
}

// 2. Enedis HTA et BT aériens (WGS84 → Lambert 93), par tuiles (10 000 objets max par requête)
const corners = [[xmin, ymin], [xmax, ymin], [xmin, ymax], [xmax, ymax]].map((p) => proj4('EPSG:2154', 'EPSG:4326', p));
const lo0 = Math.min(...corners.map((p) => p[0])), lo1 = Math.max(...corners.map((p) => p[0]));
const la0 = Math.min(...corners.map((p) => p[1])), la1 = Math.max(...corners.map((p) => p[1]));
for (const [ds, kind, h] of [['reseau-hta', 'HTA', 12], ['reseau-bt', 'BT', 8]]) {
  const seen = new Set();
  // tuile trop chargée (> 10 000 objets) → découpée en 4, récursivement
  const fetchBox = async (b0, b1, b2, b3, depth = 0) => {
    const bb = [b0, b1, b2, b3].map((v) => v.toFixed(5)).join(',');
    let r;
    for (let k = 0; k < 5; k++) { r = await fetch(`https://opendata.enedis.fr/data-fair/api/v1/datasets/${ds}/lines?bbox=${bb}&format=geojson&size=10000`).catch(() => null); if (r?.ok) break; await new Promise((res) => setTimeout(res, 3000)); }
    if (!r?.ok) throw new Error(`${ds} ${r?.status}`);
    const fc = await r.json();
    if (fc.total > 10000) {
      const mx = (b0 + b2) / 2, my = (b1 + b3) / 2;
      for (const q of [[b0, b1, mx, my], [mx, b1, b2, my], [b0, my, mx, b3], [mx, my, b2, b3]]) await fetchBox(...q, depth + 1);
      return;
    }
    for (const f of fc.features) {
      if (seen.has(f.id) || !f.geometry) continue;
      seen.add(f.id);
      for (const p of parts(f.geometry)) add(kind, kind, h, p.map((q) => proj4('EPSG:4326', 'EPSG:2154', q.slice(0, 2))));
    }
    process.stdout.write(`  ${kind} : ${seen.size} tronçons\r`);
  };
  const N = 3;
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
    await fetchBox(lo0 + (lo1 - lo0) * a / N, la0 + (la1 - la0) * b / N, lo0 + (lo1 - lo0) * (a + 1) / N, la0 + (la1 - la0) * (b + 1) / N);
  }
  console.log(`  ${kind} : ${seen.size} tronçons`);
}

await fs.writeFile(path.join(OUT, 'powerlines.json'), JSON.stringify({
  source: 'IGN BD TOPO (RTE) + Enedis open data (HTA/BT aériens)', fetched: new Date().toISOString(), lines,
}));
const count = (k) => lines.filter((l) => l.k === k).length;
console.log(`OK → powerlines.json : ${count('HTB')} HTB, ${count('HTA')} HTA, ${count('BT')} BT`);
