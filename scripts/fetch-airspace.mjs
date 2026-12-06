// Espaces aériens de la zone (CTR, TMA, CTA en bleu ; zones réglementées, interdites et dangereuses en rouge),
// d'après le fichier des espaces aériens français tenu à jour par planeur-net (source SIA) :
//   https://github.com/planeur-net/airspace
//
//   node scripts/fetch-airspace.mjs            →  public/data/airspace.json
//   ZONE=basque node scripts/fetch-airspace.mjs →  public/data/basque/airspace.json
//
// Polygones passés en Lambert 93, densifiés (pour que les plafonds « sol » suivent le relief) et découpés au cadre de la zone.
// Altitudes en mètres : { v, gnd } (gnd : hauteur au-dessus du sol, sinon altitude mer ; niveaux de vol en atmosphère standard).
import fs from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA } from '../src/area.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const OUT = path.resolve('public', AREA.dir, 'airspace.json');
const URL = 'https://raw.githubusercontent.com/planeur-net/airspace/master/france.geojson';
const { xmin, ymin, xmax, ymax } = AREA;
const KEEP = { CTR: 'ctl', TMA: 'ctl', CTA: 'ctl', R: 'mil', P: 'mil', Q: 'mil' }; // Q : zones dangereuses (LF-D)
const MAX_FLOOR = 3400; // m : plancher au-dessus (FL115 et plus) : hors de portée du vol libre ici

const alt = (c) => {
  const ft = c.unit === 'FL' ? c.value * 100 : c.unit === 'M' ? c.value / 0.3048 : c.value;
  return { v: Math.round(ft * 0.3048), gnd: c.referenceDatum === 'GND', txt: c.unit === 'FL' ? `FL${c.value}` : c.value === 0 && c.referenceDatum === 'GND' ? 'SFC' : `${c.value} ft${c.referenceDatum === 'GND' ? ' sol' : ''}` };
};
// découpe d'un anneau par le cadre (Sutherland–Hodgman)
function clip(ring) {
  const edges = [[(p) => p[0] >= xmin, (a, b) => [xmin, a[1] + (b[1] - a[1]) * (xmin - a[0]) / (b[0] - a[0])]],
    [(p) => p[0] <= xmax, (a, b) => [xmax, a[1] + (b[1] - a[1]) * (xmax - a[0]) / (b[0] - a[0])]],
    [(p) => p[1] >= ymin, (a, b) => [a[0] + (b[0] - a[0]) * (ymin - a[1]) / (b[1] - a[1]), ymin]],
    [(p) => p[1] <= ymax, (a, b) => [a[0] + (b[0] - a[0]) * (ymax - a[1]) / (b[1] - a[1]), ymax]]];
  let out = ring;
  for (const [ins, cut] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[(i + inp.length - 1) % inp.length], b = inp[i];
      if (ins(b)) { if (!ins(a)) out.push(cut(a, b)); out.push(b); } else if (ins(a)) out.push(cut(a, b));
    }
    if (!out.length) break;
  }
  return out;
}
function densify(ring, step = 400) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}

console.log('Espaces aériens (planeur-net)…');
const fc = await (await fetch(URL)).json();
const zones = [];
for (const f of fc.features) {
  const p = f.properties, kind = KEEP[p.type];
  if (!kind) continue;
  const lo = alt(p.lowerCeiling), hi = alt(p.upperCeiling);
  if (!lo.gnd && lo.v > MAX_FLOOR) continue;
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const rings = [];
  for (const poly of polys) {
    let r = poly[0].map((q) => proj4('EPSG:4326', 'EPSG:2154', q));
    if (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]) r.pop();
    r = clip(r);
    if (r.length < 3) continue;
    let a = 0; for (let i = 0; i < r.length; i++) { const u = r[i], w = r[(i + 1) % r.length]; a += u[0] * w[1] - w[0] * u[1]; }
    if (Math.abs(a / 2) < 200 * 200) continue; // miettes au bord du cadre
    rings.push(densify(r).map(([x, y]) => [Math.round(x), Math.round(y)]));
  }
  if (!rings.length) continue;
  zones.push({ n: p.name.replace(/\s+/g, ' ').trim(), t: p.type, cls: p.class, k: kind, lo, hi, notam: !!p.byNotam || /NOTAM/i.test(p.name), rings });
}
zones.sort((a, b) => (a.k === b.k ? 0 : a.k === 'ctl' ? -1 : 1) || a.n.localeCompare(b.n));
await fs.writeFile(OUT, JSON.stringify({ src: 'planeur-net (SIA)', at: new Date().toISOString().slice(0, 10), zones }));
console.log(`${zones.length} espaces → ${OUT}`);
for (const z of zones) console.log(' ', z.t.padEnd(4), z.n, '·', z.lo.txt, '→', z.hi.txt);
