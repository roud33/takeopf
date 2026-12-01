// Chargement des fichiers de public/data. En ligne (après `npm run pack`), les gros fichiers sont servis
// compressés (gzip) et le relief en entiers 16 bits (décimètres) : data/pack.json en donne la liste.
import { REGION } from './area.js';
const DIR = REGION.dir + '/';
let packP = null;
const pack = () => (packP ||= fetch(DIR + 'pack.json').then((r) => (r.ok ? r.json() : null)).catch(() => null));

const gunzip = (buf) => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();

// ArrayBuffer du fichier `name`, ou null s'il n'existe pas
export async function dataBuffer(name) {
  const p = await pack();
  const e = p?.files?.[name];
  if (e) {
    const r = await fetch(DIR + e.file);
    if (!r.ok) return null;
    let buf = await r.arrayBuffer();
    const head = new Uint8Array(buf, 0, 2);
    if (head[0] === 0x1f && head[1] === 0x8b) buf = await gunzip(buf); // sinon : déjà décompressé par le navigateur
    if (e.dem16) { // altitudes en décimètres (Uint16) → mètres (Float32)
      const u = new Uint16Array(buf), f = new Float32Array(u.length);
      for (let k = 0; k < u.length; k++) f[k] = u[k] / 10;
      buf = f.buffer;
    }
    return buf;
  }
  const r = await fetch(DIR + name);
  if (!r.ok) return null;
  return r.arrayBuffer();
}

export async function dataJSON(name) {
  try {
    const b = await dataBuffer(name);
    return b ? JSON.parse(new TextDecoder().decode(b)) : null;
  } catch { return null; }
}
