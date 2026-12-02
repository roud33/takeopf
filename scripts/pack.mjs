// Après `vite build` : compresse les gros fichiers de dist/data pour la mise en ligne (gzip, relief en 16 bits).
//
//   npm run build   (= vite build + ce script)
//
// L'app lit dist/data/pack.json pour savoir quels fichiers sont compressés (voir src/data.js).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { REGIONS } from '../src/area.js';

// un dossier de données par massif : dist/data (Vosges), dist/data/basque, …
let before = 0, after = 0;
async function packDir(DIR) {
const files = {};
for (const name of await fs.readdir(DIR)) {
  if ((await fs.stat(path.join(DIR, name))).isDirectory()) { await packDir(path.join(DIR, name)); continue; }
  if (/\.(jpg|png)$/i.test(name) || name === 'pack.json') continue;
  const src = path.join(DIR, name);
  let buf = await fs.readFile(src);
  before += buf.length;
  const e = { file: name + '.z' }; // pas .gz : certains serveurs ajouteraient Content-Encoding
  if (name === 'dem.f32') {
    // altitudes en décimètres (précision 10 cm), codées sans perte comme l'écart à la prédiction
    // « gauche + haut − diagonale » (zigzag), octets faibles puis octets forts : ~2× plus petit une fois compressé
    const nx = Object.values(REGIONS).find((r) => path.resolve('dist', r.dir) === DIR)?.nx;
    if (!nx) throw new Error(`largeur du relief inconnue pour ${DIR}`);
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4), n = f.length;
    const u = new Int32Array(n);
    for (let k = 0; k < n; k++) u[k] = Math.max(0, Math.min(65535, Math.round(f[k] * 10)));
    const out = new Uint8Array(2 * n);
    for (let k = 0; k < n; k++) {
      const i = k % nx, a = i ? u[k - 1] : k >= nx ? u[k - nx] : 0, b = k >= nx ? u[k - nx] : a, c = i && k >= nx ? u[k - nx - 1] : b;
      const r = u[k] - (a + b - c), zz = r >= 0 ? 2 * r : -2 * r - 1;
      if (zz > 65535) throw new Error(`écart de relief trop grand en ${k}`);
      out[k] = zz & 255; out[n + k] = zz >> 8;
    }
    buf = Buffer.from(out.buffer); e.file = 'dem.p16.z'; e.demPred = nx;
  }
  const gz = zlib.gzipSync(buf, { level: 9 });
  await fs.writeFile(path.join(DIR, e.file), gz);
  await fs.rm(src);
  after += gz.length;
  files[name] = e;
}
await fs.writeFile(path.join(DIR, 'pack.json'), JSON.stringify({ files }));
}
await packDir(path.resolve('dist/data'));
console.log(`Données compressées : ${(before / 1e6).toFixed(0)} Mo → ${(after / 1e6).toFixed(0)} Mo`);
