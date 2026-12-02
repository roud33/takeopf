// Carte maison (style illustré) à partir d'OpenStreetMap, pour un massif.
//
//   ZONE=basque node scripts/fetch-carto.mjs      (sans ZONE : Vosges)
//
// Prérequis : GDAL (ogr2ogr, gdal_rasterize, gdal_translate) et les extraits OSM de Geofabrik dans cache/osm/
// (voir PBF ci-dessous ; ~1 Go en tout, téléchargés une seule fois).
// Sorties dans public/<massif>/ :
//   carto_<a>_<b>.png  une image par tuile de base, 10 m/pixel, valeur = type de sol (voir CLASSES)
//   carto.json         sommets et cols nommés, remontées mécaniques (câbles), routes (tracés simplifiés)
//   (ONLY=json : refait seulement carto.json, sans repeindre les images)
// Données © contributeurs OpenStreetMap (ODbL).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA, REGION } from '../src/area.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const PBF = {
  vosges: ['alsace', 'lorraine', 'franche-comte', 'freiburg-regbez'],
  basque: ['aquitaine', 'pais-vasco', 'navarra'],
}[REGION.id];
const RES = 10; // m par pixel
const OUT = path.resolve('public', AREA.dir);
const TMP = path.resolve('cache', 'carto', REGION.id);
fs.mkdirSync(TMP, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, OGR_INTERLEAVED_READING: 'YES', OSM_MAX_TMPFILE_SIZE: '2000' } });

// emprise en degrés (avec une marge) pour filtrer les extraits
const corners = [[AREA.xmin, AREA.ymin], [AREA.xmax, AREA.ymin], [AREA.xmin, AREA.ymax], [AREA.xmax, AREA.ymax]].map((p) => proj4('EPSG:2154', 'EPSG:4326', p));
const lon0 = Math.min(...corners.map((c) => c[0])) - 0.02, lon1 = Math.max(...corners.map((c) => c[0])) + 0.02;
const lat0 = Math.min(...corners.map((c) => c[1])) - 0.02, lat1 = Math.max(...corners.map((c) => c[1])) + 0.02;

// 1. extraits OSM → une GeoPackage en Lambert 93, limitée à la zone
const GPKG = path.join(TMP, 'osm.gpkg');
if (!fs.existsSync(GPKG)) {
  for (const [n, name] of PBF.entries()) {
    const src = path.resolve('cache', 'osm', `${name}-latest.osm.pbf`);
    if (!fs.existsSync(src)) throw new Error(`manque ${src}`);
    console.log(`OSM ${name}…`);
    for (const layer of ['multipolygons', 'lines', 'points']) {
      run('ogr2ogr', ['-f', 'GPKG', GPKG, src, layer, ...(n || layer !== 'multipolygons' ? ['-update', '-append'] : []),
        '-spat', lon0, lat0, lon1, lat1, '-t_srs', 'EPSG:2154', '-nln', layer, '-gt', '65536'].map(String));
    }
  }
}

// 2. types de sol : on « peint » du moins prioritaire au plus prioritaire
export const CLASSES = {
  meadow: 1, farmland: 2, orchard: 3, heath: 4, broadleaf: 5, conifer: 6, mixed: 7, rock: 8, wetland: 9,
  urban: 10, water: 11, sand: 12, building: 13, road: 14, lane: 15, track: 16, stream: 17, rail: 18, river: 19, ski: 20,
};
const tag = (k, v) => `other_tags LIKE '%"${k}"=>"${v}"%'`;
const forest = `(landuse = 'forest' OR "natural" = 'wood')`;
const BURNS = [ // [classe, couche, filtre, largeur du tampon en m (lignes)]
  ['meadow', 'multipolygons', `landuse IN ('meadow','grass','village_green','recreation_ground') OR "natural" = 'grassland' OR leisure IN ('park','golf_course','pitch')`],
  ['farmland', 'multipolygons', `landuse IN ('farmland','greenhouse_horticulture','plant_nursery')`],
  ['orchard', 'multipolygons', `landuse IN ('orchard','vineyard')`],
  ['heath', 'multipolygons', `"natural" IN ('heath','scrub','fell')`],
  ['ski', 'lines', `${tag('piste:type', 'downhill')}`, 25],
  ['broadleaf', 'multipolygons', forest],
  ['mixed', 'multipolygons', `${forest} AND ${tag('leaf_type', 'mixed')}`],
  ['conifer', 'multipolygons', `${forest} AND ${tag('leaf_type', 'needleleaved')}`],
  ['rock', 'multipolygons', `"natural" IN ('bare_rock','scree','cliff','shingle','stone') OR landuse = 'quarry'`],
  ['wetland', 'multipolygons', `"natural" = 'wetland'`],
  ['urban', 'multipolygons', `landuse IN ('residential','commercial','industrial','retail','construction','railway','garages','cemetery') OR amenity IN ('school','hospital','parking')`],
  ['sand', 'multipolygons', `"natural" IN ('sand','beach')`],
  ['water', 'multipolygons', `"natural" = 'water' OR landuse IN ('reservoir','basin') OR ${tag('waterway', 'riverbank')}`],
  ['stream', 'lines', `waterway IN ('stream','ditch','drain')`, 0],
  ['river', 'lines', `waterway IN ('river','canal')`, 8],
  ['rail', 'lines', `railway IN ('rail','narrow_gauge','light_rail')`, 0],
  ['track', 'lines', `highway IN ('track','path','footway','bridleway','cycleway','steps')`, 0],
  ['lane', 'lines', `highway IN ('secondary','tertiary','unclassified','residential','living_street','service','secondary_link','tertiary_link')`, 4],
  ['road', 'lines', `highway IN ('motorway','trunk','primary','motorway_link','trunk_link','primary_link')`, 7],
  ['building', 'multipolygons', `building IS NOT NULL`],
];
const TIF = path.join(TMP, 'carto.tif');
if (process.env.ONLY !== 'json') {
fs.rmSync(TIF, { force: true });
run('gdal_rasterize', ['-burn', '0', '-te', AREA.xmin, AREA.ymin, AREA.xmax, AREA.ymax, '-tr', RES, RES, '-ot', 'Byte', '-a_srs', 'EPSG:2154',
  '-init', '0', '-co', 'COMPRESS=DEFLATE', '-sql', `SELECT geom FROM multipolygons WHERE 0`, GPKG, TIF].map(String));
for (const [cls, layer, where, buffer] of BURNS) {
  process.stdout.write(`  ${cls}…\r`);
  const geom = buffer ? `ST_Buffer(geom, ${buffer / 2})` : 'geom';
  run('gdal_rasterize', ['-burn', CLASSES[cls], ...(buffer === 0 ? ['-at'] : []), '-dialect', 'SQLite',
    '-sql', `SELECT ${geom} AS geom FROM ${layer} WHERE ${where}`, GPKG, TIF].map(String));
}
console.log();

// 3. une image par tuile de base (mêmes tuiles que les anciennes photos : textures < 4096 px)
const W = Math.round((AREA.xmax - AREA.xmin) / RES), H = Math.round((AREA.ymax - AREA.ymin) / RES);
const { tx, ty } = AREA.ortho;
let total = 0;
for (let b = 0; b < ty; b++) for (let a = 0; a < tx; a++) {
  const x0 = Math.round(a * W / tx), x1 = Math.round((a + 1) * W / tx), y0 = Math.round(b * H / ty), y1 = Math.round((b + 1) * H / ty);
  const f = path.join(OUT, `carto_${a}_${b}.png`);
  run('gdal_translate', ['-of', 'PNG', '-co', 'ZLEVEL=9', '-srcwin', x0, y0, x1 - x0, y1 - y0, TIF, f].map(String));
  fs.rmSync(f + '.aux.xml', { force: true });
  total += fs.statSync(f).size;
}
// vue lointaine : tout le massif à 40 m (type majoritaire)
const lo = path.join(OUT, 'carto_lo.png');
run('gdal_translate', ['-of', 'PNG', '-co', 'ZLEVEL=9', '-r', 'mode', '-tr', '40', '40', TIF, lo]);
fs.rmSync(lo + '.aux.xml', { force: true });
total += fs.statSync(lo).size;
console.log(`OK → ${tx * ty} tuiles carto_*.png (${(total / 1e6).toFixed(1)} Mo)`);
}

// 4. sommets, cols et remontées mécaniques
const ogrJSON = (sql) => JSON.parse(execFileSync('ogr2ogr', ['-f', 'GeoJSON', '/vsistdout/', GPKG, '-dialect', 'SQLite', '-sql', sql], { maxBuffer: 1 << 28 }).toString()).features;
const inside = (x, y) => x > AREA.xmin && x < AREA.xmax && y > AREA.ymin && y < AREA.ymax;
const ele = (s) => { const m = /"ele"=>"([\d.]+)/.exec(s || ''); return m ? Math.round(+m[1]) : null; };
const peaks = ogrJSON(`SELECT name, CASE WHEN ${tag('natural', 'saddle')} THEN 'saddle' ELSE 'peak' END AS k, other_tags, geom FROM points
    WHERE name IS NOT NULL AND (${tag('natural', 'peak')} OR ${tag('natural', 'saddle')} OR ${tag('natural', 'volcano')} OR ${tag('mountain_pass', 'yes')})`)
  .filter((f) => inside(...f.geometry.coordinates))
  .map((f) => ({ name: f.properties.name, k: f.properties.k === 'saddle' ? 'col' : 'peak', ele: ele(f.properties.other_tags),
    x: Math.round(f.geometry.coordinates[0]), y: Math.round(f.geometry.coordinates[1]) }));
const lifts = ogrJSON(`SELECT name, aerialway AS k, geom FROM lines WHERE aerialway IN ('cable_car','gondola','chair_lift','mixed_lift','drag_lift','t-bar','j-bar','platter','rope_tow','zip_line','goods')`)
  .map((f) => ({ name: f.properties.name || null, k: f.properties.k, c: f.geometry.coordinates.map(([x, y]) => [Math.round(x), Math.round(y)]) }))
  .filter((l) => l.c.some(([x, y]) => inside(x, y)));
// routes revêtues : 0 = autoroute / voie rapide, 1 = nationale / départementale principale, 2 = départementale, 3 = petite route
const ROAD_RANK = { motorway: 0, trunk: 0, motorway_link: 0, trunk_link: 0, primary: 1, primary_link: 1, secondary: 2, secondary_link: 2, tertiary: 3, unclassified: 3 };
const roads = ogrJSON(`SELECT highway AS k, ST_Simplify(geom, 6) AS geom FROM lines WHERE highway IN (${Object.keys(ROAD_RANK).map((k) => `'${k}'`).join(',')})`)
  .filter((f) => f.geometry?.type === 'LineString')
  .map((f) => ({ r: ROAD_RANK[f.properties.k], c: f.geometry.coordinates.map(([x, y]) => [Math.round(x), Math.round(y)]) }))
  .filter((l) => l.c.some(([x, y]) => inside(x, y)))
  // coordonnées en écarts successifs (x0, y0, dx, dy, …) : bien plus compact une fois compressé
  .map(({ r, c }) => ({ r, d: c.flatMap(([x, y], i) => (i ? [x - c[i - 1][0], y - c[i - 1][1]] : [x, y])) }));
fs.writeFileSync(path.join(OUT, 'carto.json'), JSON.stringify({ source: '© contributeurs OpenStreetMap (ODbL)', res: RES, classes: CLASSES, peaks, lifts, roads }));
console.log(`OK → carto.json : ${peaks.length} sommets / cols, ${lifts.length} remontées mécaniques, ${roads.length} routes`);
