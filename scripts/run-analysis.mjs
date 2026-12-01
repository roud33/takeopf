// Lance l'analyse en ligne de commande (sans le rendu 3D) : node scripts/run-analysis.mjs
import fs from 'node:fs';
import proj4 from 'proj4';
import { AREA, CELL, VALLEYS, gridZones } from '../src/area.js';
import { buildGrid, analyze, valleyMask, addWires, DEFAULT_PARAMS } from '../src/analysis.js';
proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const rd = (f) => fs.readFileSync('public/data/' + f);
const b = rd('dem.f32');
const dem = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
const g = buildGrid(dem, new Uint8Array(rd('open.u8')), new Uint8Array(rd('built.u8')), AREA.nx, AREA.ny, CELL,
  gridZones(Object.fromEntries(VALLEYS.filter((v) => v.commune).map((v) => [v.id, JSON.parse(rd(`zone_${v.id}.json`))]))));
if (fs.existsSync('public/data/powerlines.json')) addWires(g, JSON.parse(rd('powerlines.json')).lines, AREA.xmin, AREA.ymax);
const { valley = 'orbey', ...over } = JSON.parse(process.argv[2] || '{}');
const which = valley === 'all' ? VALLEYS.map((_, i) => i) : [VALLEYS.findIndex((v) => v.id === valley)];
g.valley = valleyMask(g, which);
console.log(valley, '— surface:', (g.valley.reduce((a, b) => a + b, 0) * g.cell * g.cell / 1e6).toFixed(0), 'km²');
const params = { ...DEFAULT_PARAMS, ...over };
const t = performance.now();
const r = analyze(g, params);
console.log(`${r.candidates} décos candidats, ${r.evaluated} évalués, ${r.land.reduce((a, b) => a + b, 0)} cellules atterro, ${((performance.now() - t) / 1000).toFixed(1)} s`);
const ll = (i, j) => proj4('EPSG:2154', 'EPSG:4326', [AREA.xmin + (i + 0.5) * g.cell, AREA.ymax - (j + 0.5) * g.cell]).map((v) => v.toFixed(5)).reverse().join(',');
for (const x of r.results) console.log(`${(x.dist / 1000).toFixed(2)} km  déco ${x.alt.toFixed(0)} m pente ${x.slope.toFixed(0)}° orient ${x.aspect.toFixed(0)}°  @${ll(x.i, x.j)}  → atterro ${x.landAlt.toFixed(0)} m @${ll(x.li, x.lj)} arrivée +${x.arrivalHeight.toFixed(0)} m`);
