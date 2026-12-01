// Décollages et atterrissages répertoriés de la zone (terrains FFVL importés dans OpenStreetMap + ajouts OSM)
//
//   node scripts/fetch-sites.mjs        →  public/data/sites.json
//
// Source : OpenStreetMap (Overpass API), tags free_flying:* ; les terrains FFVL y portent leur fiche
// (federation.ffvl.fr/terrain/…), leur orientation, leur altitude et le statut officiel.
import fs from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA } from '../src/area.js';
import { EXTRA_SITES } from './sites-extra.mjs';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const OUT = path.resolve('public', AREA.dir);
const { xmin, ymin, xmax, ymax } = AREA;
const corners = [[xmin, ymin], [xmax, ymin], [xmin, ymax], [xmax, ymax]].map((p) => proj4('EPSG:2154', 'EPSG:4326', p));
const s = Math.min(...corners.map((p) => p[1])), n = Math.max(...corners.map((p) => p[1]));
const w = Math.min(...corners.map((p) => p[0])), e = Math.max(...corners.map((p) => p[0]));
const bb = `(${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)})`;
const q = `[out:json][timeout:60];(nwr["free_flying:site"]${bb};nwr["free_flying"]${bb};nwr["sport"="free_flying"]${bb};nwr["free_flying:paragliding"]${bb};);out center tags;`;

console.log('Sites de vol libre (OpenStreetMap)…');
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
let r;
for (let k = 0; k < 6; k++) { // serveurs Overpass parfois saturés : on réessaie, en alternant
  r = await fetch(MIRRORS[k % MIRRORS.length], { method: 'POST', body: new URLSearchParams({ data: q }), headers: { 'User-Agent': 'takof-site-fetch/1.0' }, signal: AbortSignal.timeout(90000) }).catch(() => null);
  if (r?.ok) break;
  console.log(`  Overpass ${r?.status ?? 'injoignable'}, nouvel essai…`);
  await new Promise((res) => setTimeout(res, 3000));
}
if (!r?.ok) throw new Error('Overpass indisponible, réessayer plus tard');
const d = await r.json();

const SMALL = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'aux', 'sur', 'sous', 'en', 'et']);
const pretty = (t) => t.split(' - ').map((part) => part.split(/([ -])/).map((w, k) =>
  (/^[ -]$/.test(w) ? w : k && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join('')).join(' · ');
// noms génériques anglais / allemands → français
const frName = (t, kind) => {
  const base = kind === 'takeoff' ? 'Déco' : 'Atterro';
  if (!t) return base;
  const r = t.replace(/\b(Landing Field|Landing|Landeplatz \d*|Take-?Off|Startplatz)\b/gi, '').replace(/\s+/g, ' ').replace(/^[ ·/]+|[ ·/]+$/g, '').trim();
  return r === t ? t : r ? `${base} ${r}` : base;
};
const DIRS = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SSO: 202.5, SW: 225, SO: 225, WSW: 247.5, OSO: 247.5, W: 270, O: 270, WNW: 292.5, ONO: 292.5, NW: 315, NO: 315, NNW: 337.5, NNO: 337.5 };
const orientOf = (t, name) => {
  let raw = t['free_flying:site_orientation'];
  if (!raw) { const m = /\b(N|NE|E|SE|S|SW|SO|W|O|NW|NO)(?:[-/](N|NE|E|SE|S|SW|SO|W|O|NW|NO))*\s*$/.exec(name || ''); raw = m ? m[0].replace(/[-/]/g, ';') : ''; }
  return raw.split(/[;,/]/).map((x) => x.trim().toUpperCase()).filter((x) => x in DIRS);
};

const sites = [];
for (const el of d.elements) {
  const t = el.tags || {}, c = el.center || el;
  const rawName = t.name || t.official_name || t['name:fr'] || t['name:de'] || '';
  let kind = t['free_flying:site'] || t.free_flying;
  if (!['takeoff', 'landing'].includes(kind)) kind = /d[ée]co|take.?off|start/i.test(rawName) ? 'takeoff' : /atterr|landing|lande/i.test(rawName) ? 'landing' : null;
  if (!kind) continue;
  const [x, y] = proj4('EPSG:4326', 'EPSG:2154', [c.lon, c.lat]);
  if (x < xmin + 100 || x > xmax - 100 || y < ymin + 100 || y > ymax - 100) continue;
  const ffvl = (t.source_ref || t.website || '').match(/ffvl\.fr\/terrain\/(\d+)/);
  sites.push({
    id: `${el.type[0]}${el.id}`, kind, name: frName(rawName ? pretty(rawName) : '', kind),
    x: Math.round(x), y: Math.round(y), ele: +t.ele > 0 ? +t.ele : null,
    orient: orientOf(t, rawName), official: t['free_flying:official'] === 'yes',
    ffvl: ffvl ? +ffvl[1] : null, url: ffvl ? `https://federation.ffvl.fr/terrain/${ffvl[1]}` : t.website || null,
    club: t.operator || null, desc: t.description || t['description:fr'] || t['description:de'] || null,
  });
}
// sites ajoutés à la main, sauf si OSM en a déjà un à moins de 300 m
for (const e of EXTRA_SITES) {
  const [x, y] = proj4('EPSG:4326', 'EPSG:2154', [e.lon, e.lat]);
  if (x < xmin || x > xmax || y < ymin || y > ymax) continue; // autre massif
  if (sites.some((o) => o.kind === e.kind && Math.hypot(o.x - x, o.y - y) < 300)) continue;
  const { lon, lat, ...rest } = e;
  sites.push({ ...rest, x: Math.round(x), y: Math.round(y) });
}
// doublons (même type à moins de 60 m) : on garde la fiche la plus complète (FFVL)
const score = (s) => (s.ffvl ? 4 : 0) + (s.orient.length ? 2 : 0) + (s.desc ? 1 : 0);
sites.sort((a, b) => score(b) - score(a));
const keep = sites.filter((s, k) => !sites.slice(0, k).some((o) => o.kind === s.kind && Math.hypot(o.x - s.x, o.y - s.y) < 60 &&
  (!s.orient.length || !o.orient.length || s.orient.join() === o.orient.join())));
keep.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
for (const s of keep) console.log(`  ${s.kind === 'takeoff' ? 'Déco  ' : 'Atterro'} ${s.official ? '★' : ' '} ${s.name} ${s.orient.join('/')} ${s.ele ?? ''}`);
await fs.writeFile(path.join(OUT, 'sites.json'), JSON.stringify({
  source: 'OpenStreetMap (terrains FFVL importés et contributeurs), © OpenStreetMap contributors, ODbL',
  fetched: new Date().toISOString(), dirs: DIRS, sites: keep,
}));
console.log(`OK → sites.json : ${keep.filter((s) => s.kind === 'takeoff').length} décos, ${keep.filter((s) => s.kind === 'landing').length} atterros`);
