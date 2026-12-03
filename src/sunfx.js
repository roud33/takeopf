// Mode « faces au soleil » (relief ombré façon carte suisse, piloté par le vrai soleil) :
// ombres portées du relief, recalculées à chaque changement d'heure et lues par le shader du terrain,
// et une carte de chaleur (exposition × pas d'ombre) pour interroger un point.
import * as THREE from 'three';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class SunFX {
  /** @param o.groundAt (wx, wz) → altitude */
  constructor({ groundAt, WM, HM, lowmem }) {
    Object.assign(this, { WM, HM });
    // grille sur tout le massif (ligne 0 = nord, comme les coordonnées guv du terrain)
    const G = lowmem ? 256 : 512, s = Math.max(WM, HM) / G;
    this.s = s; this.W = Math.ceil(WM / s); this.H = Math.ceil(HM / s);
    const { W, H } = this;
    this.hs = new Float32Array(W * H);
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) this.hs[r * W + c] = groundAt((c + 0.5) * s - WM / 2, (r + 0.5) * s - HM / 2);
    this.hmax = this.hs.reduce((a, b) => Math.max(a, b), 0);
    this.shadow = new Uint8Array(W * H); this.heat = new Float32Array(W * H);
    this.tex = new THREE.DataTexture(this.shadow, W, H, THREE.RedFormat);
    this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter; this.tex.unpackAlignment = 1; this.tex.needsUpdate = true;
    this.el = 0;
  }

  // ------------------------------------------------------------ ombres portées et carte de chaleur
  setSun(dir, elDeg) {
    this.el = elDeg;
    const { W, H, s, hs, WM, HM } = this;
    const sh = new Float32Array(W * H);
    if (elDeg > 0) {
      const hx = dir.x, hz = dir.z, hl = Math.hypot(hx, hz) || 1, dx = hx / hl, dz = hz / hl;
      const tanEl = Math.tan(elDeg * Math.PI / 180), maxN = Math.ceil(8000 / s);
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        const h0 = hs[r * W + c];
        let x = c, z = r;
        for (let n = 1; n <= maxN; n++) {
          x += dx; z += dz;
          const ci = Math.round(x), ri = Math.round(z);
          if (ci < 0 || ri < 0 || ci >= W || ri >= H) break;
          const need = h0 + n * s * tanEl + 5;
          if (need > this.hmax) break; // plus haut que tout le relief : rien ne peut cacher le soleil
          if (hs[ri * W + ci] > need) { sh[r * W + c] = 1; break; }
        }
      }
    } else sh.fill(1);
    // deux flous : bords doux, façon lavis
    const tmp = new Float32Array(W * H);
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        let a = 0, n = 0; for (let k = -2; k <= 2; k++) { const cc = c + k; if (cc >= 0 && cc < W) { a += sh[r * W + cc]; n++; } } tmp[r * W + c] = a / n;
      }
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        let a = 0, n = 0; for (let k = -2; k <= 2; k++) { const rr = r + k; if (rr >= 0 && rr < H) { a += tmp[rr * W + c]; n++; } } sh[r * W + c] = a / n;
      }
    }
    // chaleur : mieux exposé que le terrain plat, assez de soleil, pas à l'ombre (même formule que le shader)
    const sy = dir.y;
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const k = r * W + c;
      this.shadow[k] = Math.round(sh[k] * 255);
      const gx = (hs[r * W + Math.min(W - 1, c + 1)] - hs[r * W + Math.max(0, c - 1)]) / (2 * s);
      const gz = (hs[Math.min(H - 1, r + 1) * W + c] - hs[Math.max(0, r - 1) * W + c]) / (2 * s);
      const l = Math.hypot(gx, 1, gz), ins = (-gx * dir.x + dir.y - gz * dir.z) / l;
      const rel = (ins - sy) / Math.max(1 - sy, 0.05);
      this.heat[k] = elDeg > 0 ? smooth(0.25, 0.75, rel) * smooth(0.2, 0.5, ins) * (1 - sh[k]) : 0;
    }
    this.tex.needsUpdate = true;
  }
  heatAt(wx, wz) {
    const c = Math.floor((wx + this.WM / 2) / this.s), r = Math.floor((wz + this.HM / 2) / this.s);
    return c < 0 || r < 0 || c >= this.W || r >= this.H ? 0 : this.heat[r * this.W + c];
  }

}
