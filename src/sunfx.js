// Mode « faces au soleil » (relief ombré façon carte suisse, piloté par le vrai soleil) :
// ombres portées du relief, recalculées à chaque changement d'heure et lues par le shader du terrain,
// et une carte de chaleur (exposition × pas d'ombre) pour interroger un point.
import * as THREE from 'three';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class SunFX {
  /** @param o.groundAt (wx, wz) → altitude */
  constructor({ groundAt, WM, HM, lowmem, scene }) {
    Object.assign(this, { WM, HM, groundAt });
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
    this.makeSuns(scene, lowmem ? 7 : 10);
  }

  // ------------------------------------------------------------ petits soleils dessinés sur les faces les plus chaudes
  makeSuns(scene, n) {
    const N = 128, cv = document.createElement('canvas'); cv.width = cv.height = N;
    const g = cv.getContext('2d'), c = N / 2;
    const glow = g.createRadialGradient(c, c, 8, c, c, c);
    glow.addColorStop(0, 'rgba(255,214,120,.55)'); glow.addColorStop(1, 'rgba(255,214,120,0)');
    g.fillStyle = glow; g.fillRect(0, 0, N, N);
    // rayons arrondis, longs et courts en alternance
    g.lineJoin = 'round'; g.lineWidth = 3; g.strokeStyle = '#7a4a22';
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2, L = i % 2 ? 40 : 52, w = i % 2 ? 0.13 : 0.16;
      g.beginPath();
      g.moveTo(c + Math.cos(a - w) * 25, c + Math.sin(a - w) * 25);
      g.quadraticCurveTo(c + Math.cos(a) * (L + 4), c + Math.sin(a) * (L + 4), c + Math.cos(a + w) * 25, c + Math.sin(a + w) * 25);
      g.closePath(); g.fillStyle = i % 2 ? '#ffc04a' : '#ffad33'; g.fill(); g.stroke();
    }
    // disque : crème au centre, orangé au bord, cerné d'encre
    const d = g.createRadialGradient(c - 6, c - 7, 3, c, c, 26);
    d.addColorStop(0, '#fff6d2'); d.addColorStop(0.55, '#ffd766'); d.addColorStop(1, '#ffa933');
    g.beginPath(); g.arc(c, c, 25, 0, Math.PI * 2); g.fillStyle = d; g.fill(); g.lineWidth = 3.2; g.stroke();
    // petit reflet
    g.beginPath(); g.ellipse(c - 9, c - 10, 6, 3.5, -0.6, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.75)'; g.fill();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.suns = [];
    for (let i = 0; i < n; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthWrite: false, toneMapped: false, fog: false, transparent: true }));
      sp.visible = false; sp.renderOrder = 6; sp.userData.ph = Math.random() * 6.28;
      scene.add(sp); this.suns.push(sp);
    }
    this.sunsOn = false; this.sunsAt = null;
  }
  setSuns(on) { this.sunsOn = on; this.sunsAt = null; if (!on) for (const sp of this.suns) sp.visible = false; }
  // à appeler souvent : replace les soleils quand la vue a bougé, les fait tourner doucement
  updateSuns(target, camD, exag, time) {
    if (!this.sunsOn) return;
    const R = Math.min(16000, Math.max(2500, camD * 0.9)), sep = R / 3.2;
    const a = this.sunsAt;
    if (!a || a.el !== this.el || a.exag !== exag || Math.hypot(a.x - target.x, a.z - target.z) > sep * 0.5 || Math.abs(a.R - R) > R * 0.3) {
      this.sunsAt = { x: target.x, z: target.z, R, exag, el: this.el };
      const { W, H, s, WM, HM, heat } = this, cand = [];
      const c0 = Math.max(0, Math.floor((target.x - R + WM / 2) / s)), c1 = Math.min(W - 1, Math.ceil((target.x + R + WM / 2) / s));
      const r0 = Math.max(0, Math.floor((target.z - R + HM / 2) / s)), r1 = Math.min(H - 1, Math.ceil((target.z + R + HM / 2) / s));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const h = heat[r * W + c]; if (h < 0.55) continue;
        const x = (c + 0.5) * s - WM / 2, z = (r + 0.5) * s - HM / 2;
        if (Math.hypot(x - target.x, z - target.z) < R) cand.push([h, x, z]);
      }
      cand.sort((p, q) => q[0] - p[0]);
      const keep = [];
      for (const p of cand) { if (keep.length >= this.suns.length) break; if (keep.every((q) => Math.hypot(p[1] - q[1], p[2] - q[2]) > sep)) keep.push(p); }
      this.suns.forEach((sp, i) => {
        const p = keep[i]; sp.visible = !!p;
        if (p) { sp.position.set(p[1], this.groundAt(p[1], p[2]) * exag + Math.max(60, camD * 0.03), p[2]); sp.userData.h = p[0]; }
      });
    }
    for (const sp of this.suns) if (sp.visible) {
      const k = 0.044 + 0.010 * (sp.userData.h - 0.55) / 0.45; // un peu plus gros là où ça chauffe le plus
      sp.scale.setScalar(k * (1 + 0.05 * Math.sin(time * 1.6 + sp.userData.ph)));
      sp.material.rotation = time * 0.15 + sp.userData.ph;
    }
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
      this.heat[k] = elDeg > 0 ? smooth(0.08, 0.5, rel) * smooth(0.15, 0.4, ins) * (1 - sh[k]) : 0;
    }
    this.tex.needsUpdate = true;
  }
  heatAt(wx, wz) {
    const c = Math.floor((wx + this.WM / 2) / this.s), r = Math.floor((wz + this.HM / 2) / this.s);
    return c < 0 || r < 0 || c >= this.W || r >= this.H ? 0 : this.heat[r * this.W + c];
  }

}
