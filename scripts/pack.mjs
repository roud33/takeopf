// Après `vite build` : compresse les gros fichiers de dist/data pour la mise en ligne (gzip, relief en 16 bits).
//
//   npm run build   (= vite build + ce script)
//
// L'app lit dist/data/pack.json pour savoir quels fichiers sont compressés (voir src/data.js).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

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
  if (name === 'dem.f32') { // altitudes en décimètres sur 16 bits (précision 10 cm, jusqu'à 6 553 m)
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4), u = new Uint16Array(f.length);
    for (let k = 0; k < f.length; k++) u[k] = Math.max(0, Math.min(65535, Math.round(f[k] * 10)));
    buf = Buffer.from(u.buffer); e.file = 'dem.u16.z'; e.dem16 = true;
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
