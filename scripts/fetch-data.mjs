// Télécharge les données IGN (Géoplateforme, licence ouverte) pour la zone d'étude
// et les prépare pour l'app : relief, orthophoto, masque "terrain ouvert" (non-forêt).
//
//   node scripts/fetch-data.mjs
//
import fs from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { AREA, VALLEYS } from '../src/area.js';

const OUT = path.resolve('public/data');
const WMS = 'https://data.geopf.fr/wms-r';

const { xmin, ymin, xmax, ymax, nx, ny } = AREA;
const bbox = `${xmin},${ymin},${xmax},${ymax}`;

function wmsUrl(layer, format, w, h, extra = '') {
  return `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=` +
    `&FORMAT=${encodeURIComponent(format)}&CRS=EPSG:2154&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}${extra}`;
}

// Grande image WMS découpée en tuiles (le serveur limite la taille d'une réponse), recollée ligne par ligne.
// decode(buf, w, h) → tableau typé w×h (canaux = nombre de valeurs par pixel)
async function tiled(layer, format, W, H, decode, ch, Ctor, extra = '', T = 1500) {
  const out = new Ctor(W * H * ch);
  const cw = (xmax - xmin) / W, chh = (ymax - ymin) / H;
  for (let y0 = 0; y0 < H; y0 += T) for (let x0 = 0; x0 < W; x0 += T) {
    const w = Math.min(T, W - x0), h = Math.min(T, H - y0);
    const bb = `${xmin + x0 * cw},${ymax - (y0 + h) * chh},${xmin + (x0 + w) * cw},${ymax - y0 * chh}`;
    process.stdout.write(`  tuile ${x0 / T},${y0 / T}\r`);
    const buf = await get(`${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=` +
      `&FORMAT=${encodeURIComponent(format)}&CRS=EPSG:2154&BBOX=${bb}&WIDTH=${w}&HEIGHT=${h}${extra}`);
    const t = decode(buf, w, h);
    for (let r = 0; r < h; r++) out.set(t.subarray(r * w * ch, (r + 1) * w * ch), ((y0 + r) * W + x0) * ch);
  }
  console.log();
  return out;
}
const bil = (buf) => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
const png = (buf) => new Uint8Array(PNG.sync.read(buf).data);

async function get(url) {
  let r;
  for (let k = 0; k < 6; k++) { // le serveur IGN renvoie parfois 502/503 : on réessaie
    r = await fetch(url).catch(() => null);
    if (r?.ok) break;
    await new Promise((res) => setTimeout(res, 2000 * (k + 1)));
  }
  if (!r?.ok) throw new Error(`${r?.status} ${url}`);
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('xml')) throw new Error(`WMS error: ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}

await fs.mkdir(OUT, { recursive: true });

// 1. Relief : RGE ALTI (float32 BIL), une valeur par cellule de la grille
console.log(`Relief ${nx}x${ny}…`);
const demF = await tiled('ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', 'image/x-bil;bits=32', nx, ny, bil, 1, Float32Array);
const dem = Buffer.from(demF.buffer);
let mn = Infinity, mx = -Infinity;
for (const v of demF) { if (v < mn) mn = v; if (v > mx) mx = v; }
if (mn < -100) throw new Error('Valeurs nodata dans le relief');
console.log(`  altitudes ${mn.toFixed(0)}–${mx.toFixed(0)} m`);
await fs.writeFile(path.join(OUT, 'dem.f32'), dem);

// 2. Orthophoto pour la texture, en tuiles (ligne 0 = nord)
const { tx, ty, px } = AREA.ortho;
const tW = (xmax - xmin) / tx, tH = (ymax - ymin) / ty;
const ph = Math.round(px * tH / tW);
for (let b = 0; b < ty; b++) for (let a = 0; a < tx; a++) {
  console.log(`Orthophoto tuile ${a},${b} (${px}x${ph})…`);
  const bb = `${xmin + a * tW},${ymax - (b + 1) * tH},${xmin + (a + 1) * tW},${ymax - b * tH}`;
  await fs.writeFile(path.join(OUT, `ortho_${a}_${b}.jpg`), await get(
    `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&STYLES=` +
    `&FORMAT=image/jpeg&CRS=EPSG:2154&BBOX=${bb}&WIDTH=${px}&HEIGHT=${ph}`));
}

// 3. BD Forêt v2 → fraction de terrain ouvert par cellule.
//    Ouvert = pas de forêt, ou classes "Lande" / "Formation herbacée".
const SUB = 2; // 10 m
console.log('Masque forêt…');
const fpng = { width: nx * SUB, data: await tiled('LANDCOVER.FORESTINVENTORY.V2', 'image/png', nx * SUB, ny * SUB, png, 4, Uint8Array, '&TRANSPARENT=true') };
const OPEN_COLORS = [[0xff, 0xe6, 0xbf], [0xff, 0xff, 0xb9]];
const isOpen = (i) => {
  const d = fpng.data;
  if (d[i + 3] < 128) return true;
  return OPEN_COLORS.some(([r, g, b]) =>
    Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 30);
};
const open = new Uint8Array(nx * ny);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
  let c = 0;
  for (let b = 0; b < SUB; b++) for (let a = 0; a < SUB; a++) {
    if (isOpen(((j * SUB + b) * fpng.width + (i * SUB + a)) * 4)) c++;
  }
  open[j * nx + i] = Math.round(255 * c / (SUB * SUB));
}
await fs.writeFile(path.join(OUT, 'open.u8'), open);

// 4. Bâti (BD TOPO) → cellules construites, exclues des atterrissages
console.log('Bâti…');
const bpng = { width: nx * SUB, data: await tiled('IGNF_BUILDINGS.BUILDINGS', 'image/png', nx * SUB, ny * SUB, png, 4, Uint8Array, '&TRANSPARENT=true') };
const built = new Uint8Array(nx * ny);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
  let c = 0;
  for (let b = 0; b < SUB; b++) for (let a = 0; a < SUB; a++) {
    if (bpng.data[(((j * SUB + b) * bpng.width + (i * SUB + a)) * 4) + 3] > 64) c++;
  }
  built[j * nx + i] = Math.round(255 * c / (SUB * SUB));
}
await fs.writeFile(path.join(OUT, 'built.u8'), built);

// 5. Limites des zones de type commune (IGN Admin Express)
for (const z of VALLEYS.filter((v) => v.commune)) {
  console.log(`Limites de ${z.commune}…`);
  const url = 'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
    '&TYPENAMES=ADMINEXPRESS-COG.LATEST:commune&outputFormat=application/json&srsName=EPSG:2154' +
    `&CQL_FILTER=${encodeURIComponent(`nom_officiel='${z.commune.replace(/'/g, "''")}' AND code_insee_du_departement='68'`)}`;
  const fc = JSON.parse((await get(url)).toString());
  if (fc.features?.length !== 1) throw new Error(`Commune ${z.commune} : ${fc.features?.length} résultats`);
  await fs.writeFile(path.join(OUT, `zone_${z.id}.json`), JSON.stringify(fc.features[0].geometry));
}
console.log('OK →', OUT);
