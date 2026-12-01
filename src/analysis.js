// Moteur d'analyse : recherche des décollages offrant la plus grande distance
// planée jusqu'à un atterrissage, en gardant une marge au relief tout le long.
//
// Modèle :
//  - grille d'analyse = grille de rendu sous-échantillonnée (×2 → 40 m)
//  - décollage : terrain ouvert (hors forêt), pente dans [slopeMin, slopeMax],
//    avec une course d'envol dégagée dans le sens de la pente
//  - atterrissage : bloc 3×3 cellules (120 m) ouvert, plat, sans bâti
//  - vol : Dijkstra 16-connexe sur la *perte d'altitude*. En air calme,
//    perte = distance / finesse ; avec vent, perte = sink × distance / Vsol(cap).
//    Après une ligne droite d'envol imposée, une cellule n'est franchissable que si la voile
//    y passe au-dessus du relief + arbres + marge.
//  - score : distance horizontale à vol d'oiseau entre décollage et le point
//    d'atterrissage atteignable le plus éloigné.

export const DEFAULT_PARAMS = {
  finesse: 8,          // finesse air calme (voile loisir chargée, réaliste)
  trimSpeed: 36,       // km/h, vitesse air bras hauts
  margin: 50,          // m, marge au relief en vol
  arrivalMargin: 50,   // m, hauteur min. au-dessus de l'atterro à l'arrivée
  slopeMin: 14,        // °, pente de déco
  slopeMax: 36,
  landSlopeMax: 6,     // °, pente d'atterro
  windSpeed: 0,        // km/h
  windFrom: 270,       // °, direction d'où vient le vent
  windTolerance: 50,   // °, écart max entre orientation du déco et vent
  sectors: Array(16).fill(true), // orientations de déco acceptées : 16 secteurs de 22,5°, 0 = N, sens horaire
  separation: 1200,    // m, distance min. entre deux décos du classement
  launchRun: 150,      // m, ligne droite imposée face à la pente après le déco (pas de virage avant)
  treeHeight: 25,      // m, hauteur des arbres ajoutée au relief en forêt (le MNT IGN = sol nu)
  includeForest: false, // true : décos possibles aussi en forêt (à défricher) ; les atterros restent hors forêt
  topK: 5,
  byQuadrant: false,   // true : topK par quart de rose (N, E, S, O)
  avoidWires: true,    // lignes électriques : obstacles en vol, pas d'atterro à proximité
};

const DS = 2; // facteur de sous-échantillonnage rendu → analyse

export function buildGrid(dem, open, built, nx, ny, cell, zones = []) {
  const W = Math.floor(nx / DS), H = Math.floor(ny / DS);
  const z = new Float32Array(W * H), op = new Float32Array(W * H), bl = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let sz = 0, so = 0, sb = 0;
    for (let b = 0; b < DS; b++) for (let a = 0; a < DS; a++) {
      const k = (j * DS + b) * nx + (i * DS + a);
      sz += dem[k]; so += open[k]; sb = Math.max(sb, built[k]);
    }
    const n = DS * DS;
    z[j * W + i] = sz / n; op[j * W + i] = so / n / 255; bl[j * W + i] = sb / 255;
  }
  const c = cell * DS;
  // Pente et orientation (Horn) calculées sur le relief fin (fenêtre 3 × `cell`), puis moyennées par maille
  // d'analyse : sur la grille grossière, la fenêtre déborderait sur les versants des vallées étroites.
  const slope = new Float32Array(W * H), aspect = new Float32Array(W * H);
  const at = (i, j) => dem[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let gx = 0, gn = 0, ss = 0;
    for (let b = 0; b < DS; b++) for (let a = 0; a < DS; a++) {
      const fi = i * DS + a, fj = j * DS + b;
      const dzdx = ((at(fi + 1, fj - 1) + 2 * at(fi + 1, fj) + at(fi + 1, fj + 1)) -
        (at(fi - 1, fj - 1) + 2 * at(fi - 1, fj) + at(fi - 1, fj + 1))) / (8 * cell);
      const dzdn = ((at(fi - 1, fj - 1) + 2 * at(fi, fj - 1) + at(fi + 1, fj - 1)) -
        (at(fi - 1, fj + 1) + 2 * at(fi, fj + 1) + at(fi + 1, fj + 1))) / (8 * cell); // vers le nord
      gx += dzdx; gn += dzdn; ss += Math.atan(Math.hypot(dzdx, dzdn));
    }
    slope[j * W + i] = ss / (DS * DS) * 180 / Math.PI;
    // orientation = direction vers laquelle la pente descend (azimut depuis le nord), du gradient moyen
    aspect[j * W + i] = (Math.atan2(-gx, -gn) * 180 / Math.PI + 360) % 360;
  }
  // un masque de bassin versant par exutoire ; g.valley = masque actif (voir setValley)
  const outlets = zones.filter((zn) => zn.outlet).map((zn) => ({ i: zn.outlet.i / DS, j: zn.outlet.j / DS }));
  const sheds = outlets.length ? watershed(z, W, H, outlets) : [];
  let si = 0;
  const valleys = zones.map((zn) => (zn.outlet ? sheds[si++] : rasterize(zn.rings, W, H)));
  const all = new Uint8Array(W * H).fill(1);
  return { W, H, cell: c, z, open: op, built: bl, slope, aspect, valleys, valley: valleys[0] || all, ds: DS };
}

// Lignes électriques (Lambert 93) → hauteur du câble le plus haut par cellule (obstacle en vol)
// et zone tampon où l'on refuse un atterro (80 m autour des HTA/HTB, 40 m autour des BT).
// x0, y0 : coin nord-ouest de la grille.
export function addWires(g, lines, x0, y0) {
  const { W, H, cell } = g;
  const wireH = new Float32Array(W * H), near = new Uint8Array(W * H);
  for (const l of lines) {
    // zone sans atterro autour du câble, en mètres : HTB ≈ 100 m, HTA ≈ 50 m, BT = la maille du câble seulement
    const r = Math.round((l.k === 'BT' ? 0 : l.k === 'HTA' ? 50 : 100) / cell);
    for (let t = 0; t < l.c.length - 1; t++) {
      const [xa, ya] = l.c[t], [xb, yb] = l.c[t + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(xb - xa, yb - ya) / 10));
      for (let s = 0; s <= n; s++) {
        const i = Math.floor((xa + (xb - xa) * s / n - x0) / cell), j = Math.floor((y0 - (ya + (yb - ya) * s / n)) / cell);
        if (i < 0 || j < 0 || i >= W || j >= H) continue;
        const k = j * W + i;
        if (l.h > wireH[k]) wireH[k] = l.h;
        for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) {
          const ii = i + a, jj = j + b;
          if (a * a + b * b <= r * r + 1 && ii >= 0 && jj >= 0 && ii < W && jj < H) near[jj * W + ii] = 1;
        }
      }
    }
  }
  g.wireH = wireH; g.wireNear = near;
}

// Masque actif : union des vallées dont l'indice est dans `which` (tableau d'indices)
export function valleyMask(g, which) {
  const m = new Uint8Array(g.W * g.H);
  for (const v of which) { const vm = g.valleys[v]; for (let k = 0; k < m.length; k++) if (vm[k]) m[k] = 1; }
  return m;
}

// Polygone (anneaux en cellules de rendu) → masque de la grille d'analyse, règle pair-impair
function rasterize(rings, W, H) {
  const m = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    const v = (j + 0.5) * DS, xs = [];
    for (const r of rings) for (let t = 0; t < r.length - 1; t++) {
      const [u0, v0] = r[t], [u1, v1] = r[t + 1];
      if ((v0 <= v) !== (v1 <= v)) xs.push(u0 + (v - v0) / (v1 - v0) * (u1 - u0));
    }
    xs.sort((a, b) => a - b);
    for (let t = 0; t + 1 < xs.length; t += 2) {
      const i0 = Math.max(0, Math.ceil(xs[t] / DS - 0.5)), i1 = Math.min(W - 1, Math.floor(xs[t + 1] / DS - 0.5));
      for (let i = i0; i <= i1; i++) m[j * W + i] = 1;
    }
  }
  return m;
}

// Bassin versant drainé par l'exutoire (priority-flood : chaque cellule s'écoule
// vers la cellule qui l'a découverte, ce qui gère les cuvettes du MNT).
function watershed(z, W, H, outlets) {
  const N = W * H, to = new Int32Array(N).fill(-1), seen = new Uint8Array(N);
  const order = new Int32Array(N); let no = 0;
  const heap = new Heap(1 << 16);
  for (let i = 0; i < W; i++) for (const j of [0, H - 1]) { const k = j * W + i; if (!seen[k]) { seen[k] = 1; heap.push(z[k], k); } }
  for (let j = 0; j < H; j++) for (const i of [0, W - 1]) { const k = j * W + i; if (!seen[k]) { seen[k] = 1; heap.push(z[k], k); } }
  while (heap.n) {
    const k = heap.pop(), lvl = heap.top; order[no++] = k;
    const i = k % W, j = (k / W) | 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const ii = i + a, jj = j + b;
      if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
      const n = jj * W + ii; if (seen[n]) continue;
      seen[n] = 1; to[n] = k; heap.push(Math.max(z[n], lvl), n);
    }
  }
  // accumulation, puis exutoire = cellule la plus drainante à moins de 1,2 km du point donné
  const acc = new Float32Array(N).fill(1);
  for (let t = N - 1; t >= 0; t--) { const k = order[t]; if (to[k] >= 0) acc[to[k]] += acc[k]; }
  return outlets.map(({ i: oi, j: oj }) => {
    let out = -1, best = 0; const r = 30; // cherche la rivière à 1,2 km autour du point
    for (let j = Math.round(oj) - r; j <= Math.round(oj) + r; j++) for (let i = Math.round(oi) - r; i <= Math.round(oi) + r; i++) {
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      if (acc[j * W + i] > best) { best = acc[j * W + i]; out = j * W + i; }
    }
    const ws = new Uint8Array(N);
    ws[out] = 1;
    for (let t = 0; t < N; t++) { const k = order[t]; if (to[k] >= 0 && ws[to[k]]) ws[k] = 1; }
    return ws;
  });
}

const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export function findLandings(g, p) {
  const { W, H, open, built, slope } = g;
  const land = new Uint8Array(W * H);
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    let ok = true;
    for (let b = -1; b <= 1 && ok; b++) for (let a = -1; a <= 1 && ok; a++) {
      const k = (j + b) * W + i + a;
      if (open[k] < 0.85 || built[k] > 0.05 || slope[k] > p.landSlopeMax + 1.5) ok = false;
      if (p.avoidWires && g.wireNear?.[k]) ok = false; // ligne électrique trop proche
    }
    if (ok && slope[j * W + i] <= p.landSlopeMax) land[j * W + i] = 1;
  }
  if (g.extraLand) for (let k = 0; k < land.length; k++) if (g.extraLand[k]) land[k] = 1; // atterros officiels : toujours valables
  return land;
}

// Quart de rose de l'orientation : 0 = N (315–45°), 1 = E, 2 = S, 3 = O
export const quadrant = (deg) => Math.floor((((deg + 45) % 360) + 360) % 360 / 90);
export const sectorOf = (deg) => Math.round(((deg % 360) + 360) % 360 / 22.5) % 16;

// Décos candidats. `counts[s]` = nombre de décos possibles par orientation, avant les filtres
// d'orientation et de vent (pour dessiner la rose).
export function findTakeoffs(g, p) {
  const { W, H, open, slope, aspect, built, valley } = g;
  const out = [], counts = new Array(16).fill(0);
  for (let j = 3; j < H - 3; j++) for (let i = 3; i < W - 3; i++) {
    const k = j * W + i;
    if (!valley[k] || built[k] > 0.2) continue;
    if (!p.includeForest && open[k] < 0.75) continue;
    const s = slope[k];
    if (s < p.slopeMin || s > p.slopeMax) continue;
    // course d'envol : 2 cellules dégagées dans le sens de la pente
    const ar = aspect[k] * Math.PI / 180;
    const dx = Math.sin(ar), dy = -Math.cos(ar);
    let clear = true;
    for (let s2 = 1; s2 <= 2; s2++) {
      const ii = Math.round(i + dx * s2), jj = Math.round(j + dy * s2);
      if (!p.includeForest && open[jj * W + ii] < 0.6) clear = false;
    }
    if (!clear) continue;
    const sec = sectorOf(aspect[k]);
    counts[sec]++;
    if (p.sectors && !p.sectors[sec]) continue;
    // vent faible (< 8 km/h) : on décolle à peu près dans toutes les orientations, pas de filtre
    if (p.windSpeed >= 8 && angDiff(aspect[k], p.windFrom) > p.windTolerance) continue;
    out.push(k);
  }
  out.counts = counts;
  return out;
}

// 16 voisins (8 + mouvements du cavalier) → erreur d'angle < 6 %
const NB = [];
for (const [a, b] of [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
  [2, 1], [1, 2], [-1, 2], [-2, 1], [-2, -1], [-1, -2], [1, -2], [2, -1]]) NB.push([a, b]);

// perte d'altitude par mètre horizontal pour une route d'azimut hdg (radians)
function lossPerMeter(p, hdg) {
  const Va = p.trimSpeed / 3.6, sink = Va / p.finesse, Wv = p.windSpeed / 3.6;
  const windTo = ((p.windFrom + 180) % 360) * Math.PI / 180;
  const delta = hdg - windTo;
  const cross = Wv * Math.sin(delta), along = Wv * Math.cos(delta);
  const disc = Va * Va - cross * cross;
  const vg = disc > 0 ? along + Math.sqrt(disc) : -1;
  return vg > 0.5 ? sink / vg : Infinity;
}

function makeLossTable(g, p) {
  return NB.map(([a, b]) => {
    const len = Math.hypot(a, b) * g.cell;
    const hdg = Math.atan2(a, -b); // azimut du déplacement (j croît vers le sud)
    return { di: a, dj: b, len, loss: len * lossPerMeter(p, hdg) };
  });
}

class Heap {
  constructor(n) { this.k = new Float64Array(n); this.v = new Int32Array(n); this.n = 0; }
  push(key, val) {
    if (this.n >= this.k.length) {
      const k2 = new Float64Array(this.k.length * 2); k2.set(this.k); this.k = k2;
      const v2 = new Int32Array(this.v.length * 2); v2.set(this.v); this.v = v2;
    }
    let i = this.n++; const K = this.k, V = this.v;
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  }
  pop() { // retourne l'indice ; clé dans this.top
    const K = this.k, V = this.v; const rv = V[0]; this.top = K[0];
    const key = K[--this.n], val = V[this.n]; let i = 0;
    for (;;) {
      let c = 2 * i + 1; if (c >= this.n) break;
      if (c + 1 < this.n && K[c + 1] < K[c]) c++;
      if (K[c] >= key) break;
      K[i] = K[c]; V[i] = V[c]; i = c;
    }
    K[i] = key; V[i] = val; return rv;
  }
}

// Propage le vol depuis un décollage. Renvoie perte d'altitude par cellule (Infinity = inatteignable).
// Propage le vol depuis un décollage. Renvoie la perte d'altitude par cellule (Infinity = inatteignable).
// 1) envol : ligne droite de `launchRun` m dans le sens de la pente, sans virage, au-dessus du sol
//    (la course d'envol est supposée dégagée, défrichée si le déco est boisé) ;
// 2) vol libre : Dijkstra, au-dessus du relief + arbres + marge (marge progressive sur 400 m).
export function glide(g, p, table, start, buf, hdgDeg = g.aspect[start]) {
  const { W, H, z, cell, open } = g;
  const loss = buf.loss, prev = buf.prev;
  loss.fill(Infinity);
  const z0 = z[start], si = start % W, sj = (start / W) | 0;
  const heap = buf.heap; heap.n = 0;
  loss[start] = 0; prev[start] = -1;
  const wires = p.avoidWires && g.wireH ? g.wireH : null;
  // obstacle à survoler : arbres, ou câble électrique s'il est plus haut
  const trees = wires ? (n) => Math.max(p.treeHeight * (1 - open[n]), wires[n]) : (n) => p.treeHeight * (1 - open[n]);
  const L = p.launchRun, ramp = 400;

  // 1) ligne droite d'envol
  const hdg = hdgDeg * Math.PI / 180;
  const lpm = lossPerMeter(p, hdg);
  const ux = Math.sin(hdg), uy = -Math.cos(hdg);
  let last = start;
  const step = cell / 2;
  for (let d = step; d <= L + 1e-6; d += step) {
    const ii = Math.round(si + ux * d / cell), jj = Math.round(sj + uy * d / cell);
    if (ii < 0 || jj < 0 || ii >= W || jj >= H) return loss;
    const n = jj * W + ii;
    const alt = z0 - d * lpm;
    if (n === start) continue; // encore sur la cellule du déco
    if (alt < z[n]) { loss.fill(Infinity); return loss; } // le terrain ne descend pas assez vite : pas un déco
    if (n !== last) { loss[n] = d * lpm; prev[n] = last; last = n; }
  }
  heap.push(loss[last], last);

  // 2) vol libre
  while (heap.n) {
    const k = heap.pop(); const lk = heap.top;
    if (lk > loss[k]) continue;
    const i = k % W, j = (k / W) | 0;
    for (let t = 0; t < table.length; t++) {
      const e = table[t];
      const ii = i + e.di, jj = j + e.dj;
      if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
      const nl = lk + e.loss;
      const n = jj * W + ii;
      if (nl >= loss[n]) continue;
      const dist = Math.hypot(ii - si, jj - sj) * cell;
      const req = trees(n) + p.margin * Math.min(1, Math.max(0, (dist - L) / ramp));
      if (z0 - nl - z[n] < req) continue;
      loss[n] = nl; prev[n] = k; heap.push(nl, n);
    }
  }
  return loss;
}

export function analyze(g, p, onProgress = () => {}) {
  const { W, H, z, cell } = g;
  const land = findLandings(g, p);
  const takeoffs = findTakeoffs(g, p);
  const table = makeLossTable(g, p);
  const landIdx = [];
  for (let k = 0; k < land.length; k++) if (land[k]) landIdx.push(k);

  // Borne supérieure (vol rectiligne sans obstacle) pour trier et élaguer.
  const lossMin = Math.min(...table.map((e) => e.loss / e.len)); // meilleure perte/m (vent arrière)
  // Atterros regroupés en blocs de B×B cellules (altitude min + emprise) : la borne reste
  // une vraie borne supérieure (on suppose le point le plus bas du bloc au coin le plus proche,
  // et on compte la distance jusqu'au coin le plus lointain), et le calcul est ~100× plus court.
  const B = 10, blocks = new Map();
  for (const L of landIdx) {
    const i = L % W, j = (L / W) | 0, key = ((j / B) | 0) * 100000 + ((i / B) | 0);
    let bk = blocks.get(key);
    if (!bk) blocks.set(key, bk = { i0: i, i1: i, j0: j, j1: j, zmin: z[L] });
    bk.i0 = Math.min(bk.i0, i); bk.i1 = Math.max(bk.i1, i); bk.j0 = Math.min(bk.j0, j); bk.j1 = Math.max(bk.j1, j);
    bk.zmin = Math.min(bk.zmin, z[L]);
  }
  const bl = [...blocks.values()];
  const bounds = takeoffs.map((k) => {
    const z0 = z[k], i = k % W, j = (k / W) | 0;
    let best = 0;
    for (const bk of bl) {
      const fx = Math.max(Math.abs(i - bk.i0), Math.abs(i - bk.i1)), fy = Math.max(Math.abs(j - bk.j0), Math.abs(j - bk.j1));
      const dFar = Math.hypot(fx, fy) * cell;
      if (dFar <= best) continue;
      const nx = Math.max(0, bk.i0 - i, i - bk.i1), ny = Math.max(0, bk.j0 - j, j - bk.j1);
      if (z0 - p.arrivalMargin - bk.zmin >= Math.hypot(nx, ny) * cell * lossMin) best = dFar;
    }
    return best;
  });
  const order = takeoffs.map((_, i) => i).filter((i) => bounds[i] > 0)
    .sort((a, b) => bounds[b] - bounds[a]);

  const buf = { loss: new Float64Array(W * H), prev: new Int32Array(W * H), heap: new Heap(1 << 16) };
  const scored = [];
  // Sélection gloutonne : les plus longs vols, espacés d'au moins `separation`.
  // En mode « par orientation », topK par quart de rose (N, E, S, O), chacun avec son propre espacement.
  const NQ = p.byQuadrant ? 4 : 1;
  const quadOf = (k) => (p.byQuadrant ? quadrant(g.aspect[k]) : 0);
  const select = () => {
    const sel = Array.from({ length: NQ }, () => []);
    for (const r of [...scored].sort((a, b) => b.dist - a.dist)) {
      const s = sel[r.quad];
      if (s.length >= p.topK) continue;
      if (s.every((o) => Math.hypot(o.i - r.i, o.j - r.j) * cell >= p.separation)) s.push(r);
    }
    return sel;
  };
  // seuil par quart : un candidat dont la borne ne dépasse pas le topK-ième de son quart est inutile
  let thr = new Array(NQ).fill(0);
  let evaluated = 0, checked = -1; const MAX_EVAL = 4000 * NQ;
  for (const oi of order) {
    const bound = bounds[oi];
    const k = takeoffs[oi], q = quadOf(k);
    if (evaluated % 20 === 0 && checked !== evaluated) {
      checked = evaluated;
      const sel = select();
      thr = sel.map((s) => (s.length >= p.topK ? s[p.topK - 1].dist : 0));
      if (thr.every((t) => t > 0 && bound <= t)) break;
      onProgress({ evaluated, total: order.length, bound });
    }
    if (bound <= thr[q]) continue;
    if (evaluated >= MAX_EVAL) break;
    glide(g, p, table, k, buf);
    evaluated++;
    const z0 = z[k], i = k % W, j = (k / W) | 0;
    let best = -1, bestD = 0;
    for (const L of landIdx) {
      const ls = buf.loss[L];
      if (ls === Infinity || z0 - ls - z[L] < p.arrivalMargin) continue;
      const d = Math.hypot(L % W - i, ((L / W) | 0) - j) * cell;
      if (d > bestD) { bestD = d; best = L; }
    }
    if (best < 0) continue;
    scored.push({ k, i, j, dist: bestD, land: best, quad: q });
  }

  const sel = select().flatMap((s) => s.map((r, n) => ({ ...r, qrank: n + 1 })));
  // Détails des gagnants : trajectoire, zone atteignable, hauteurs
  const results = sel.map((r) => {
    glide(g, p, table, r.k, buf);
    const path = [];
    for (let c = r.land; c !== -1; c = buf.prev[c]) {
      path.push({ i: c % W, j: (c / W) | 0, alt: z[r.k] - buf.loss[c], ground: z[c] });
    }
    path.reverse();
    const reach = new Uint8Array(W * H);
    for (let c = 0; c < W * H; c++) if (buf.loss[c] !== Infinity) reach[c] = 1;
    const zL = z[r.land];
    return {
      ...r,
      alt: z[r.k], slope: g.slope[r.k], aspect: g.aspect[r.k],
      wooded: g.open[r.k] < 0.75, openFrac: g.open[r.k],
      landAlt: zL, arrivalHeight: z[r.k] - buf.loss[r.land] - zL,
      li: r.land % W, lj: (r.land / W) | 0,
      pathLength: pathLen(path, cell),
      path, reach,
    };
  });
  return { results, land, takeoffs, sectorCounts: takeoffs.counts, evaluated, candidates: takeoffs.length, W, H };
}

function pathLen(path, cell) {
  let s = 0;
  for (let t = 1; t < path.length; t++) s += Math.hypot(path[t].i - path[t - 1].i, path[t].j - path[t - 1].j) * cell;
  return s;
}

// ---------------------------------------------------------------- mode manuel
// Déco choisi par l'utilisateur (cellule k) : zone atteignable, atterros proposés, et vérification
// d'un atterro choisi à la main (cellule L, optionnelle).
// Ls : atterros à vérifier en plus (sites officiels) ; hdgPref : sens d'envol connu (orientation officielle du déco)
export function manual(g, p, k, L = -1, Ls = null, hdgPref = null) {
  const { W, H, z, cell } = g;
  const table = makeLossTable(g, p);
  const buf = { loss: new Float64Array(W * H), prev: new Int32Array(W * H), heap: new Heap(1 << 16) };
  const land = findLandings(g, p);
  const z0 = z[k], i0 = k % W, j0 = (k / W) | 0;
  // sens de l'envol : la pente, sinon l'orientation voisine la plus proche qui permet de décoller
  const h0 = hdgPref ?? g.aspect[k];
  let hdg = h0, launchOk = false;
  for (const dh of [0, -22.5, 22.5, -45, 45, -67.5, 67.5, -90, 90]) {
    glide(g, p, table, k, buf, h0 + dh);
    if (Number.isFinite(buf.loss[k]) && buf.loss.some((v, n) => n !== k && v !== Infinity)) { hdg = (h0 + dh + 360) % 360; launchOk = true; break; }
  }
  if (!launchOk) glide(g, p, table, k, buf, hdg);
  const reach = new Uint8Array(W * H);
  for (let c = 0; c < W * H; c++) if (buf.loss[c] !== Infinity) reach[c] = 1;
  const arrival = (c) => z0 - buf.loss[c] - z[c];
  const pathTo = (c) => {
    const path = [];
    for (let n = c; n !== -1; n = buf.prev[n]) path.push({ i: n % W, j: (n / W) | 0, alt: z0 - buf.loss[n], ground: z[n] });
    return path.reverse();
  };
  const info = (c) => ({ li: c % W, lj: (c / W) | 0, landAlt: z[c], dist: Math.hypot(c % W - i0, ((c / W) | 0) - j0) * cell });

  // Atterros proposés : sites distincts (≥ 700 m), du plus confortable (arrivée la plus haute) au moins confortable,
  // plus le plus lointain atteignable.
  const ok = [];
  for (let c = 0; c < W * H; c++) if (land[c] && reach[c] && arrival(c) >= p.arrivalMargin) ok.push(c);
  const pick = (list, n, sep) => {
    const out = [];
    for (const c of list) {
      if (out.length >= n) break;
      if (out.every((o) => Math.hypot(o % W - c % W, ((o / W) | 0) - ((c / W) | 0)) * cell >= sep)) out.push(c);
    }
    return out;
  };
  const byArr = pick([...ok].sort((a, b) => arrival(b) - arrival(a)), 4, 700);
  const far = ok.reduce((b, c) => (b < 0 || info(c).dist > info(b).dist ? c : b), -1);
  const props = [...byArr];
  if (far >= 0 && byArr.every((o) => Math.hypot(o % W - far % W, ((o / W) | 0) - ((far / W) | 0)) * cell >= 700)) props.push(far);
  const proposals = props.map((c) => ({ ...info(c), land: c, arrivalHeight: arrival(c), far: c === far, path: pathTo(c) }));

  // Atterro manuel (et atterros officiels)
  const checkOf = (L) => {
    const d = info(L).dist;
    const reachable = buf.loss[L] !== Infinity;
    const arr = reachable ? arrival(L) : null;
    // vol rectiligne sans relief : ce qu'il faudrait au minimum
    const hdgL = Math.atan2(L % W - i0, -(((L / W) | 0) - j0));
    const lpm = lossPerMeter(p, hdgL);
    const straightArr = z0 - d * lpm - z[L];
    const fin = z0 - z[L] - p.arrivalMargin > 0 ? d / (z0 - z[L] - p.arrivalMargin) : Infinity; // finesse sol nécessaire
    let path;
    if (reachable) path = pathTo(L);
    else { // trajectoire droite pour le profil : on voit où elle touche le relief
      path = [];
      const n = Math.max(2, Math.ceil(d / (cell / 2)));
      for (let t = 0; t <= n; t++) {
        const ii = Math.round(i0 + (L % W - i0) * t / n), jj = Math.round(j0 + (((L / W) | 0) - j0) * t / n);
        path.push({ i: ii, j: jj, alt: z0 - d * t / n * lpm, ground: z[jj * W + ii] });
      }
    }
    return {
      ...info(L), land: L, path, reachable, arrivalHeight: reachable ? arr : straightArr,
      passes: reachable && arr >= p.arrivalMargin, straightArr, finesseNeeded: fin,
      isLanding: !!land[L], landSlope: g.slope[L], landOpen: g.open[L], landBuilt: g.built[L], landWire: !!g.wireNear?.[L],
    };
  };
  const check = L >= 0 ? checkOf(L) : null;
  const checks = Ls ? Ls.map(checkOf) : null;
  return {
    takeoff: { k, i: i0, j: j0, alt: z0, slope: g.slope[k], aspect: g.aspect[k], openFrac: g.open[k], wooded: g.open[k] < 0.75, launchHdg: hdg, launchOk },
    reach, proposals, check, checks, land,
  };
}
