// Chargement des fichiers de public/data. En ligne (après `npm run pack`), les gros fichiers sont servis
// compressés (gzip) et le relief en entiers 16 bits (décimètres) : data/pack.json en donne la liste.
import { REGION } from './area.js';
const DIR = REGION.dir + '/';
// un pack.json par dossier (les autres modèles météo sont dans models/<modèle>/)
const packs = {};
const pack = (d) => (packs[d] ||= fetch(d + 'pack.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));

const gunzip = (buf) => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();

// ArrayBuffer du fichier `name`, ou null s'il n'existe pas
export async function dataBuffer(path) {
  const cut = path.lastIndexOf('/') + 1, d = DIR + path.slice(0, cut), name = path.slice(cut);
  const p = await pack(d);
  const e = p?.files?.[name];
  if (e) {
    const r = await fetch(d + e.file);
    if (!r.ok) return null;
    let buf = await r.arrayBuffer();
    const head = new Uint8Array(buf, 0, 2);
    if (head[0] === 0x1f && head[1] === 0x8b) buf = await gunzip(buf); // sinon : déjà décompressé par le navigateur
    if (e.demPred) { // relief prédit (voir scripts/pack.mjs) → mètres (Float32)
      const nx = e.demPred, b8 = new Uint8Array(buf), n = b8.length / 2, u = new Int32Array(n), f = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const zz = b8[k] | (b8[n + k] << 8), r = zz & 1 ? -((zz + 1) >> 1) : zz >> 1;
        const i = k % nx, a = i ? u[k - 1] : k >= nx ? u[k - nx] : 0, b = k >= nx ? u[k - nx] : a, c = i && k >= nx ? u[k - nx - 1] : b;
        u[k] = a + b - c + r; f[k] = u[k] / 10;
      }
      buf = f.buffer;
    } else if (e.dem16) { // altitudes en décimètres (Uint16) → mètres (Float32)
      const u = new Uint16Array(buf), f = new Float32Array(u.length);
      for (let k = 0; k < u.length; k++) f[k] = u[k] / 10;
      buf = f.buffer;
    }
    return buf;
  }
  const r = await fetch(d + name);
  if (!r.ok) return null;
  return r.arrayBuffer();
}

export async function dataJSON(name) {
  try {
    const b = await dataBuffer(name);
    return b ? JSON.parse(new TextDecoder().decode(b)) : null;
  } catch { return null; }
}
