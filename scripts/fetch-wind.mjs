// Récupère la prévision de vent AROME (Météo-France, via l'API libre Open-Meteo) sur la zone
// et construit un champ de vent 3D régulier pour l'app :
//   - AROME HD 1,3 km : vent à 10, 20, 50, 100 m au-dessus du sol
//   - AROME 2,5 km   : vent sur les niveaux de pression 1000 → 600 hPa (≈ 250 → 4300 m)
//   - AROME 2,5 km   : nébulosité de 1000 à 200 hPa (nuages en 3D)
//
//   node scripts/fetch-wind.mjs        (≈ 1 100 appels Open-Meteo, quota gratuit 10 000/jour)
//
// Sortie : public/data/wind.json (métadonnées) + wind.i16 (u, v en cm/s, [heure][niveau][ligne][col][u|v])
import fs from 'node:fs/promises';
import path from 'node:path';
import proj4 from 'proj4';
import { AREA } from '../src/area.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');
const BASE = path.resolve('public', AREA.dir);
// Autres modèles (option dans l'app, via Open-Meteo) : MODEL=icon_d2 ou MODEL=ecmwf → public/data/models/<modèle>/
// Grille plus lâche (quota Open-Meteo) et niveaux propres à chaque modèle ; les variables absentes reviennent vides.
const MODELS = {
  icon_d2: { label: 'ICON-D2', source: 'DWD ICON-D2 2,2 km via Open-Meteo', dx: 4000, hd: 'icon_d2', ar: 'icon_d2', meta: null,
    hdH: [10, 80, 120, 180], pl: [1000, 950, 900, 850, 800, 700, 600], cl: [1000, 950, 900, 850, 800, 700, 600, 500, 400, 300, 200] },
  ecmwf: { label: 'ECMWF', source: 'ECMWF IFS 9 km (sol) + 0,25° (altitude) via Open-Meteo', dx: 8000, days: 5, // ECMWF voit loin : 5 jours (ICON-D2 et AROME : 2)
    hd: 'ecmwf_ifs', ar: 'ecmwf_ifs025', meta: 'ecmwf_ifs',
    hdH: [10, 100], pl: [1000, 925, 850, 700, 600], cl: [1000, 925, 850, 700, 600, 500, 400, 300, 200] },
};
const MODEL = MODELS[process.env.MODEL] || null;
if (process.env.MODEL && !MODEL) throw new Error(`modèle inconnu : ${process.env.MODEL} (icon_d2, ecmwf)`);
const OUT = MODEL ? path.join(BASE, 'models', process.env.MODEL) : BASE;
await fs.mkdir(OUT, { recursive: true });
const API = MODEL ? 'https://api.open-meteo.com/v1/forecast' : 'https://api.open-meteo.com/v1/meteofrance';

// Grille horizontale et niveaux verticaux en altitude absolue
// Source : Météo-France en direct (scripts/fetch-arome.py → arome_points.json), sinon Open-Meteo (SOURCE=openmeteo)
const MF_FILE = path.join(OUT, 'arome_points.json');
const USE_MF = !MODEL && process.env.SOURCE !== 'openmeteo' && (process.argv.includes('--points') || await fs.stat(MF_FILE).then(() => true, () => false));
const DX = MODEL ? MODEL.dx : USE_MF ? 2000 : 3000; // Open-Meteo : 3 km (quota) ; Météo-France : pas de quota, grille plus fine
const gx = Math.floor((AREA.xmax - AREA.xmin) / DX), gy = Math.ceil((AREA.ymax - AREA.ymin) / DX);
const x0 = AREA.xmin + DX / 2, y0 = AREA.ymax - DX / 2; // centre du point (0,0), ligne 0 = nord
const LEVELS = Array.from({ length: 30 }, (_, k) => 200 + k * 100); // 200 → 3100 m
const HOURS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]; // heures de vol (heure locale)
const HD_H = MODEL ? MODEL.hdH : [10, 20, 50, 100];
const PL = MODEL ? MODEL.pl : [1000, 950, 925, 900, 850, 800, 700, 600];

const pts = [];
for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
  const [lon, lat] = proj4('EPSG:2154', 'EPSG:4326', [x0 + i * DX, y0 - j * DX]);
  pts.push({ lon: +lon.toFixed(4), lat: +lat.toFixed(4) });
}

// relief pour placer les hauteurs "au-dessus du sol" en altitude absolue
const demB = await fs.readFile(path.join(BASE, 'dem.f32'));
const dem = new Float32Array(demB.buffer, demB.byteOffset, demB.length / 4);
const CELL = (AREA.xmax - AREA.xmin) / AREA.nx;
const groundAt = (x, y) => {
  const i = Math.min(AREA.nx - 1, Math.max(0, Math.round((x - AREA.xmin) / CELL - 0.5)));
  const j = Math.min(AREA.ny - 1, Math.max(0, Math.round((AREA.ymax - y) / CELL - 0.5)));
  return dem[j * AREA.nx + i];
};

for (let p = 0; p < pts.length; p++) pts[p].elev = groundAt(x0 + (p % gx) * DX, y0 - ((p / gx) | 0) * DX);
if (process.argv.includes('--points')) { // liste des points pour scripts/fetch-arome.py
  await fs.writeFile(path.join(OUT, 'wind_points.json'), JSON.stringify({ gx, gy, dx: DX, pts }));
  console.log(`OK → wind_points.json : ${pts.length} points`);
  process.exit(0);
}
const MF = USE_MF ? JSON.parse(await fs.readFile(MF_FILE, 'utf8')) : null;
if (MF && MF.hd.length !== pts.length) throw new Error('arome_points.json ne correspond pas à la grille : relancer --points puis fetch-arome.py');

async function fetchModel(model, vars, withElevation = false) {
  const out = [];
  for (let s = 0; s < pts.length; s += 100) {
    const chunk = pts.slice(s, s + 100);
    const url = `${API}?latitude=${chunk.map((p) => p.lat).join(',')}&longitude=${chunk.map((p) => p.lon).join(',')}` +
      // altitude exacte du point (relief IGN) : la température 2 m est corrigée à cette altitude
      (withElevation ? `&elevation=${chunk.map((p) => p.elev.toFixed(0)).join(',')}` : '') +
      `&hourly=${vars.join(',')}&models=${model}&forecast_days=${MODEL?.days || 2}&timezone=Europe%2FParis&wind_speed_unit=ms`;
    let r;
    for (let tryN = 0; ; tryN++) {
      r = await fetch(url);
      if ((r.status !== 429 && r.status !== 503) || tryN >= 15) break; // IP partagée (GitHub) : patience
      process.stdout.write(`  limite par minute d'Open-Meteo atteinte, pause 65 s…\n`);
      await new Promise((res) => setTimeout(res, 65000));
    }
    if (!r.ok) throw new Error(`${model} ${r.status} ${await r.text()}`);
    const j = await r.json();
    out.push(...(Array.isArray(j) ? j : [j]));
    process.stdout.write(`  ${model} ${Math.min(pts.length, s + 100)}/${pts.length}\r`);
  }
  console.log();
  return out;
}

// heure du run AROME utilisé (métadonnées Open-Meteo) : le plus ancien des deux modèles
const runOf = async (m) => {
  try { const r = await fetch(`https://api.open-meteo.com/data/${m}/static/meta.json`); return (await r.json()).last_run_initialisation_time; } catch { return null; }
};
const runs = MF ? [] : (await Promise.all((MODEL ? [MODEL.meta].filter(Boolean) : ['meteofrance_arome_france_hd', 'meteofrance_arome_france0025']).map(runOf))).filter(Boolean);
const RUN = MF ? MF.run : runs.length ? new Date(Math.min(...runs) * 1000).toISOString() : null;
console.log(`Grille vent ${gx}×${gy} points, ${LEVELS.length} niveaux`);
const hd = MF ? MF.hd : await fetchModel(MODEL ? MODEL.hd : 'arome_france_hd', [...HD_H.flatMap((h) => [`wind_speed_${h}m`, `wind_direction_${h}m`]),
  'temperature_2m', 'dew_point_2m', 'cloud_cover_low', 'wind_gusts_10m'], true);
const ar = MF ? MF.ar : await fetchModel(MODEL ? MODEL.ar : 'arome_france', [...PL.flatMap((l) => [`wind_speed_${l}hPa`, `wind_direction_${l}hPa`, `geopotential_height_${l}hPa`, `temperature_${l}hPa`]),
  'shortwave_radiation']);

// nébulosité AROME par niveau de pression (du sol à ≈12 km), pour les nuages en 3D
const CL = MODEL ? MODEL.cl : [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200];
const cl = MF ? MF.cl : await fetchModel(MODEL ? MODEL.ar : 'arome_france', CL.flatMap((l) => [`cloud_cover_${l}hPa`, `geopotential_height_${l}hPa`]));

const allTimes = hd[0].hourly.time;
const tIdx = allTimes.map((t, k) => [t, k]).filter(([t]) => HOURS.includes(+t.slice(11, 13)))
  // ne garder que les heures où l'altitude est disponible
  .filter(([, k]) => ar[0].hourly.wind_speed_850hPa[k] != null).map(([, k]) => k);
const times = tIdx.map((k) => allTimes[k]);
console.log(`${times.length} heures : ${times[0]} → ${times[times.length - 1]}`);

const uv = (spd, dir) => { // direction météo = d'où vient le vent ; u vers l'est, v vers le nord
  const a = dir * Math.PI / 180;
  return [-spd * Math.sin(a), -spd * Math.cos(a)];
};
const NL = LEVELS.length;
const data = new Int16Array(times.length * NL * gy * gx * 2);
for (let p = 0; p < pts.length; p++) {
  const i = p % gx, j = (p / gx) | 0;
  const g = groundAt(x0 + i * DX, y0 - j * DX);
  const H = hd[p].hourly, A = ar[p].hourly;
  tIdx.forEach((k, ti) => {
    const prof = [];
    for (const h of HD_H) {
      const s = H[`wind_speed_${h}m`][k], d = H[`wind_direction_${h}m`][k];
      if (s != null && d != null) prof.push([g + h, ...uv(s, d)]);
    }
    for (const l of PL) {
      const s = A[`wind_speed_${l}hPa`][k], d = A[`wind_direction_${l}hPa`][k], z = A[`geopotential_height_${l}hPa`][k];
      if (s != null && d != null && z != null && z > g + 150) prof.push([z, ...uv(s, d)]); // niveaux sous le relief ignorés
    }
    prof.sort((a, b) => a[0] - b[0]);
    if (!prof.length) return;
    LEVELS.forEach((alt, li) => {
      let u = 0, v = 0;
      if (alt >= g) {
        if (alt <= prof[0][0]) [, u, v] = prof[0];
        else if (alt >= prof[prof.length - 1][0]) [, u, v] = prof[prof.length - 1];
        else {
          let q = 0; while (prof[q + 1][0] < alt) q++;
          const [za, ua, va] = prof[q], [zb, ub, vb] = prof[q + 1], f = (alt - za) / (zb - za);
          u = ua + (ub - ua) * f; v = va + (vb - va) * f;
        }
      }
      const o = ((((ti * NL) + li) * gy + j) * gx + i) * 2;
      data[o] = Math.round(u * 100); data[o + 1] = Math.round(v * 100);
    });
  });
}
await fs.writeFile(path.join(OUT, 'wind.i16'), Buffer.from(data.buffer));

// ---------------------------------------------------------------- thermiques (méthode de l'émagramme)
// Une bulle partie du sol avec une petite surchauffe (selon le soleil) monte en suivant l'adiabatique sèche
// (−9,8 °C/km) ; le thermique s'arrête quand elle n'est plus plus chaude que l'air ambiant (profil AROME).
// Base des cumulus (formule d'Espy) : 125 m × (T − Td) au-dessus du sol. Plafond = le plus bas des deux.
// Sortie : thermals.i16 [heure][ligne][col][sommet thermique sol, base cumulus sol, soleil W/m², nuages bas %]
const thermals = new Int16Array(times.length * gy * gx * 4);
const TSTATS = { max: 0 };
for (let p = 0; p < pts.length; p++) {
  const i = p % gx, j = (p / gx) | 0, g = pts[p].elev;
  const H = hd[p].hourly, A = ar[p].hourly;
  tIdx.forEach((k, ti) => {
    const T2 = H.temperature_2m[k], Td = H.dew_point_2m[k], sun = A.shortwave_radiation[k] ?? 0, low = H.cloud_cover_low[k] ?? 0;
    const o = ((ti * gy + j) * gx + i) * 4;
    thermals[o + 2] = Math.round(sun); thermals[o + 3] = Math.round(low);
    if (T2 == null || Td == null) return;
    const prof = [[g + 2, T2]];
    for (const l of PL) {
      const z = A[`geopotential_height_${l}hPa`][k], T = A[`temperature_${l}hPa`][k];
      if (z != null && T != null && z > g + 100) prof.push([z, T]);
    }
    prof.sort((a, b) => a[0] - b[0]);
    const env = (z) => {
      if (z <= prof[0][0]) return prof[0][1];
      for (let q = 0; q < prof.length - 1; q++) if (z <= prof[q + 1][0]) {
        const [za, ta] = prof[q], [zb, tb] = prof[q + 1]; return ta + (tb - ta) * (z - za) / (zb - za);
      }
      const [zl, tl] = prof[prof.length - 1]; return tl - 0.0065 * (z - zl);
    };
    // surchauffe au sol selon le rayonnement (pas de soleil = pas de thermique)
    const trig = sun < 80 ? 0 : Math.min(2.5, 0.5 + (sun - 80) / 300);
    let top = 0;
    if (trig > 0) for (let z = g + 25; z < g + 4000; z += 25) {
      if (T2 + trig - 0.0098 * (z - g - 2) <= env(z)) break;
      top = z - g;
    }
    const cb = Math.max(0, 125 * (T2 - Td));
    thermals[o] = Math.round(top); thermals[o + 1] = Math.round(Math.min(cb, 30000));
    TSTATS.max = Math.max(TSTATS.max, top);
  });
}
await fs.writeFile(path.join(OUT, 'thermals.i16'), Buffer.from(thermals.buffer));

// rafales : écart rafale − vent moyen à 10 m (km/h), gusts.u8 [heure][ligne][col].
// L'app l'ajoute au vent moyen à l'altitude du déco (la rafale brute à 10 m est souvent plus faible que le vent en crête).
const gusts = new Uint8Array(times.length * gy * gx);
for (let p = 0; p < pts.length; p++) tIdx.forEach((k, ti) => {
  const g = hd[p].hourly.wind_gusts_10m?.[k], w = hd[p].hourly.wind_speed_10m?.[k];
  gusts[(ti * gy + ((p / gx) | 0)) * gx + (p % gx)] = g == null ? 0 : Math.min(255, Math.max(0, Math.round((g - (w ?? 0)) * 3.6)));
});
await fs.writeFile(path.join(OUT, 'gusts.u8'), Buffer.from(gusts.buffer));
console.log(`Thermiques : sommet max ${TSTATS.max} m au-dessus du sol`);
// ---------------------------------------------------------------- nuages
// Nébulosité (%) interpolée sur une grille verticale régulière : clouds.u8 [heure][niveau z][ligne][col]
const CZ = { z0: 0, dz: 100, nz: 121 }; // 0 → 12 000 m
const clouds = new Uint8Array(times.length * CZ.nz * gy * gx);
let cmax = 0;
for (let p = 0; p < pts.length; p++) {
  const i = p % gx, j = (p / gx) | 0, C = cl[p].hourly;
  tIdx.forEach((k, ti) => {
    const prof = [];
    for (const l of CL) {
      const c = C[`cloud_cover_${l}hPa`][k], z = C[`geopotential_height_${l}hPa`][k];
      if (c != null && z != null) prof.push([z, c]);
    }
    prof.sort((a, b) => a[0] - b[0]);
    if (prof.length < 2) return;
    for (let zi = 0; zi < CZ.nz; zi++) {
      const z = CZ.z0 + zi * CZ.dz;
      let c = 0;
      if (z <= prof[0][0]) c = prof[0][1];
      else if (z < prof[prof.length - 1][0]) {
        let q = 0; while (prof[q + 1][0] < z) q++;
        const [za, ca] = prof[q], [zb, cb] = prof[q + 1];
        c = ca + (cb - ca) * (z - za) / (zb - za);
      }
      clouds[((ti * CZ.nz + zi) * gy + j) * gx + i] = Math.round(Math.min(100, Math.max(0, c)));
      cmax = Math.max(cmax, c);
    }
  });
}
await fs.writeFile(path.join(OUT, 'clouds.u8'), Buffer.from(clouds.buffer));
console.log(`Nuages : nébulosité max ${Math.round(cmax)} %`);
await fs.writeFile(path.join(OUT, 'wind.json'), JSON.stringify({
  model: MODEL?.label, source: MODEL ? MODEL.source : MF ? 'Météo-France AROME (meteo.data.gouv.fr) : 1,3 km près du sol, 2,5 km en altitude' : 'Météo-France AROME HD 1,3 km + AROME 2,5 km via Open-Meteo',
  fetched: new Date().toISOString(), run: RUN, times, gx, gy, x0, y0, dx: DX, levels: LEVELS, thermals: true, clouds: CZ, gusts: 'excess',
  elev: pts.map((p) => Math.round(p.elev)),
}));
console.log('OK →', path.join(OUT, 'wind.json'));
