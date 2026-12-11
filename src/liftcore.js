// Calcul des faces au vent (dans le worker, sans three.js) : voir lift.js
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const dir8 = (d) => DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8];
const B = 4; // vent lu par blocs de 4 × 4 mailles (200 m) : la prévision est à 1,3 km

export const LIFT_BLOCK = B;
/** altitudes moyennes des blocs (worker, une fois) : le vent y est lu à chaque heure */
export function liftBlocks(grid) {
  const { W, H, z } = grid, BW = Math.ceil(W / B), BH = Math.ceil(H / B), alt = new Float32Array(BW * BH);
  for (let bj = 0; bj < BH; bj++) for (let bi = 0; bi < BW; bi++) {
    alt[bj * BW + bi] = z[Math.min(H - 1, bj * B + 2) * W + Math.min(W - 1, bi * B + 2)];
  }
  return { BW, BH, alt };
}
/** classes par maille (worker) ; bu, bv : vent par bloc (m/s, vers l'est, vers le nord) */
export function liftClasses(grid, bu, bv, BW) {
  const { W, H, slope, aspect } = grid;
  let c = new Uint8Array(W * H);
  const comp = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, s = slope[k];
    if (s < 6) continue; // pentes moyennes sur 50 m : les sommets vosgiens sont ronds
    const b = ((j / B) | 0) * BW + ((i / B) | 0), u = bu[b], v = bv[b];
    const kmh = Math.hypot(u, v) * 3.6;
    if (kmh < 5) continue;
    // la face regarde vers `aspect` (azimut) ; le vent la frappe de face s'il souffle vers -aspect
    const a = aspect[k] * Math.PI / 180, nx = Math.sin(a), ny = Math.cos(a);
    const cosd = -(u * nx + v * ny) / (kmh / 3.6); // 1 : plein face, -1 : plein dos
    const cp = kmh * cosd;
    comp[k] = cp;
    if (cp >= 28) c[k] = 3;
    else if (cp >= 14) c[k] = 2;
    else if (cp >= 7) c[k] = 1;
    else if (s >= 10 && cosd <= -0.5 && kmh >= 15) c[k] = 4; // nettement sous le vent, vent assez fort pour des rotors
  }
  // lissage : classe majoritaire du voisinage 3 × 3 (trois passes) : des taches simples plutôt qu'une mosaïque
  for (let pass = 0; pass < 3; pass++) {
    const o = new Uint8Array(W * H), n = [0, 0, 0, 0, 0];
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      n.fill(0);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) n[c[(j + dj) * W + i + di]]++;
      let best = c[j * W + i];
      for (let q = 0; q < 5; q++) if (n[q] > n[best]) best = q;
      o[j * W + i] = best;
    }
    c = o;
  }
  // taches : on retire les miettes, on garde les grandes pour les étiquettes
  const seen = new Uint8Array(W * H), stack = [], big = [];
  for (let k0 = 0; k0 < W * H; k0++) {
    if (!c[k0] || seen[k0]) continue;
    const cl = c[k0], cells = [];
    stack.push(k0); seen[k0] = 1;
    while (stack.length) {
      const k = stack.pop(); cells.push(k);
      const i = k % W;
      if (i > 0 && !seen[k - 1] && c[k - 1] === cl) { seen[k - 1] = 1; stack.push(k - 1); }
      if (i < W - 1 && !seen[k + 1] && c[k + 1] === cl) { seen[k + 1] = 1; stack.push(k + 1); }
      if (k >= W && !seen[k - W] && c[k - W] === cl) { seen[k - W] = 1; stack.push(k - W); }
      if (k + W < W * H && !seen[k + W] && c[k + W] === cl) { seen[k + W] = 1; stack.push(k + W); }
    }
    if (cells.length < 40) { for (const k of cells) c[k] = 0; continue; } // moins de 10 ha : retiré
    if (cells.length >= (cl === 4 ? 500 : 120)) big.push({ cl, cells });
  }
  big.sort((a, b) => b.cells.length - a.cells.length);
  // étiquettes : surtout l'appui ; quelques-unes seulement pour le sous le vent
  const pickB = [...big.filter((b) => b.cl !== 4).slice(0, 50), ...big.filter((b) => b.cl === 4).slice(0, 10)];
  const labels = pickB.map((bl) => {
    let si = 0, sj = 0, ax = 0, ay = 0, cs = 0;
    for (const k of bl.cells) {
      si += k % W; sj += (k / W) | 0;
      const a = aspect[k] * Math.PI / 180; ax += Math.sin(a); ay += Math.cos(a); cs += comp[k];
    }
    const ci = si / bl.cells.length, cj = sj / bl.cells.length;
    let best = bl.cells[0], bd = Infinity;
    for (const k of bl.cells) { const d = (k % W - ci) ** 2 + (((k / W) | 0) - cj) ** 2; if (d < bd) { bd = d; best = k; } }
    return { cl: bl.cl, k: best, z: grid.z[best], face: dir8(Math.atan2(ax, ay) * 180 / Math.PI), v: Math.round(Math.abs(cs) / bl.cells.length) };
  });
  return { cls: c, labels };
}

