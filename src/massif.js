// Limite du massif montagneux, déduite du relief : « montagne » = dénivelé de plus de 300 m dans un rayon
// de 2,4 km (et au-dessus de 330 m), ou altitude > 650 m. Le masque est refermé (vallées intérieures comblées),
// seul le plus grand bloc est gardé, puis lissé ; la limite est la courbe 0,5 de ce champ lissé.
// Renvoie des segments [x0, z0, x1, z1] dans le repère monde (centre de la zone, z vers le sud).

export function massifOutline(dem, nx, ny, cell, { S = 8, R = 12, relief = 300, floor = 330, high = 650 } = {}) {
  const W = Math.floor(nx / S), H = Math.floor(ny / S), c = cell * S;
  const z = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let s = 0;
    for (let b = 0; b < S; b++) for (let a = 0; a < S; a++) s += dem[(j * S + b) * nx + i * S + a];
    z[j * W + i] = s / (S * S);
  }
  let m = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let mn = Infinity, mx = -Infinity;
    for (let b = -R; b <= R; b += 2) for (let a = -R; a <= R; a += 2) {
      if (a * a + b * b > R * R) continue;
      const ii = i + a, jj = j + b;
      if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
      const v = z[jj * W + ii]; if (v < mn) mn = v; if (v > mx) mx = v;
    }
    const v = z[j * W + i];
    m[j * W + i] = (mx - mn > relief && v > floor) || v > high ? 1 : 0;
  }
  // fermeture morphologique (dilatation puis érosion), rayon r cellules
  const morph = (src, r, dilate) => {
    const out = new Uint8Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let v = dilate ? 0 : 1;
      for (let b = -r; b <= r && v === (dilate ? 0 : 1); b++) for (let a = -r; a <= r; a++) {
        if (a * a + b * b > r * r) continue;
        const ii = Math.min(W - 1, Math.max(0, i + a)), jj = Math.min(H - 1, Math.max(0, j + b));
        if (dilate ? src[jj * W + ii] : !src[jj * W + ii]) { v = dilate ? 1 : 0; break; }
      }
      out[j * W + i] = v;
    }
    return out;
  };
  m = morph(morph(m, 6, true), 6, false);
  // plus grand bloc connexe (le massif), trous intérieurs bouchés
  const lab = new Int32Array(W * H).fill(-1), sizes = [];
  for (let k = 0; k < W * H; k++) {
    if (!m[k] || lab[k] >= 0) continue;
    const id = sizes.length, st = [k]; lab[k] = id; let n = 0;
    while (st.length) {
      const q = st.pop(); n++;
      const i = q % W, j = (q / W) | 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + a, jj = j + b, p = jj * W + ii;
        if (ii >= 0 && jj >= 0 && ii < W && jj < H && m[p] && lab[p] < 0) { lab[p] = id; st.push(p); }
      }
    }
    sizes.push(n);
  }
  const big = sizes.indexOf(Math.max(...sizes));
  for (let k = 0; k < W * H; k++) m[k] = lab[k] === big ? 1 : 0;
  // trous : tout ce qui n'est pas relié au bord par de la « plaine » devient montagne
  const out = new Uint8Array(W * H), st = [];
  for (let i = 0; i < W; i++) for (const j of [0, H - 1]) if (!m[j * W + i]) st.push(j * W + i);
  for (let j = 0; j < H; j++) for (const i of [0, W - 1]) if (!m[j * W + i]) st.push(j * W + i);
  for (const k of st) out[k] = 1;
  while (st.length) {
    const q = st.pop(), i = q % W, j = (q / W) | 0;
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = i + a, jj = j + b, p = jj * W + ii;
      if (ii >= 0 && jj >= 0 && ii < W && jj < H && !m[p] && !out[p]) { out[p] = 1; st.push(p); }
    }
  }
  // champ lissé (3 flous 3×3), bord de la zone = plaine pour fermer la courbe proprement
  let f = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) f[k] = out[k] ? 0 : 1;
  for (let pass = 0; pass < 3; pass++) {
    const g = new Float32Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let s = 0, n = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const ii = i + a, jj = j + b;
        if (ii < 0 || jj < 0 || ii >= W || jj >= H) continue;
        s += f[jj * W + ii]; n++;
      }
      g[j * W + i] = s / n;
    }
    f = g;
  }
  // marching squares sur la courbe 0,5 (centres de cellules → monde)
  const X = (i) => (i + 0.5) * c - (nx * cell) / 2, Z = (j) => (j + 0.5) * c - (ny * cell) / 2;
  const segs = [];
  const lerp = (a, b) => (0.5 - a) / (b - a);
  for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const v0 = f[j * W + i], v1 = f[j * W + i + 1], v2 = f[(j + 1) * W + i + 1], v3 = f[(j + 1) * W + i];
    const idx = (v0 > 0.5) | ((v1 > 0.5) << 1) | ((v2 > 0.5) << 2) | ((v3 > 0.5) << 3);
    if (idx === 0 || idx === 15) continue;
    const e = [ // points sur les 4 arêtes : haut, droite, bas, gauche
      [X(i + lerp(v0, v1)), Z(j)], [X(i + 1), Z(j + lerp(v1, v2))],
      [X(i + lerp(v3, v2)), Z(j + 1)], [X(i), Z(j + lerp(v0, v3))],
    ];
    const T = { 1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
      8: [[2, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[1, 2]], 12: [[1, 3]], 13: [[0, 1]], 14: [[0, 3]] }[idx];
    for (const [a, b] of T) segs.push([e[a][0], e[a][1], e[b][0], e[b][1]]);
  }
  return segs;
}
