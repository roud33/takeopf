// Appui dynamique : quelles faces prennent le vent, à l'heure choisie.
// Chaque maille du relief (50 m) reçoit une classe selon la composante du vent qui la frappe de face
// (vent à l'altitude de la maille + décalage), sa pente et son orientation :
//   1 appui faible · 2 bon appui · 3 trop fort · 4 sous le vent (rotors)
// Les classes sont lissées (filtre majoritaire), les miettes retirées, puis peintes en aplats à liseré
// dans le calque du relief ; les plus grandes taches reçoivent une étiquette « face O · 22 km/h ».
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import * as THREE from 'three';
export { LIFT_BLOCK } from './liftcore.js';

export const LIFT_COLORS = {
  1: [255, 226, 64], // appui faible
  2: [24, 214, 96], // bon appui
  3: [255, 96, 32], // trop fort
  4: [227, 52, 63], // sous le vent
};
export class LiftMap {
  constructor({ parent, cellCenter }) {
    this.cellCenter = cellCenter;
    this.group = new THREE.Group(); parent.add(this.group);
    this.labels = []; this.cls = null;
  }
  /** résultat du worker : classes par maille + étiquettes */
  set(res, W, H) {
    this.cls = res.cls; this.W = W; this.H = H;
    for (const L of this.labels) { this.group.remove(L.obj); L.obj.element.remove(); }
    this.labels = res.labels.map((l) => {
      const el = document.createElement('div');
      el.className = 'lift-lbl c' + l.cl;
      el.innerHTML = l.cl === 4 ? `<b>sous le vent</b> · face ${l.face}` : `<b>${l.cl === 3 ? 'fort' : 'appui'}</b> face ${l.face} · ${l.v} km/h`;
      const [wx, wz] = this.cellCenter(l.k % W, (l.k / W) | 0);
      const obj = new CSS2DObject(el); obj.position.set(wx, l.z + 40, wz); obj.visible = false;
      this.group.add(obj);
      return { obj, x: wx, y: l.z + 40, z: wz, w: 0, h: 0 };
    });
  }
  /** peint les taches dans le calque du relief (put(k, r, g, b, a) mélange une couleur) */
  paint(put) {
    const { cls: c, W, H } = this;
    if (!c) return;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i, q = c[k];
      if (!q) continue;
      const [r, g, b] = LIFT_COLORS[q];
      const edge = (i > 0 && c[k - 1] !== q) || (i < W - 1 && c[k + 1] !== q) || (j > 0 && c[k - W] !== q) || (j < H - 1 && c[k + W] !== q);
      if (edge) put(k, r * 0.5, g * 0.5, b * 0.5, 240);
      else if (q === 4) put(k, r, g, b, (i + j) % 6 < 2 ? 170 : 30); // hachures : rotors
      else put(k, r, g, b, q === 1 ? 150 : 190);
    }
  }
  set on(v) { this._on = v; this.group.visible = v; for (const L of this.labels) L.obj.visible = v; }
  get on() { return !!this._on; }
  // étiquettes : de près seulement, sans chevauchement à l'écran
  updateLabels(camera, sy, pv) {
    if (!this.on) return;
    const kept = [];
    for (const L of this.labels) {
      let show = Math.hypot(camera.position.x - L.x, camera.position.y - L.y * sy, camera.position.z - L.z) < 22000;
      if (show) {
        pv.set(L.x, L.y * sy, L.z).project(camera);
        if (pv.z > 1 || Math.abs(pv.x) > 1.02 || Math.abs(pv.y) > 1.02) show = false;
        else {
          if (!L.w) { L.w = L.obj.element.offsetWidth || 110; L.h = L.obj.element.offsetHeight || 20; }
          const sx = (pv.x + 1) * innerWidth / 2, syy = (1 - pv.y) * innerHeight / 2;
          show = kept.every((k) => Math.abs(k.x - sx) * 2 > k.w + L.w + 8 || Math.abs(k.y - syy) * 2 > k.h + L.h + 6);
          if (show) kept.push({ x: sx, y: syy, w: L.w, h: L.h });
        }
      }
      L.obj.visible = show;
    }
  }
}
