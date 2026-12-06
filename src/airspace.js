// Espaces aériens en volume, couleurs de la carte OACI : bleu pour les espaces contrôlés (CTR, TMA, CTA),
// rouge pour les zones réglementées, interdites et dangereuses (R, P, D), avec hachures.
// Parois translucides plus marquées au plancher et au plafond, liseré au sol et au plafond, étiquette « nom · plancher → plafond ».
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

const COLOR = { ctl: '#2b6ff2', mil: '#e3343f' };
const CAP = 3600; // m : on ne dessine pas plus haut (FL115 ≈ 3500 m)
const VS = `
attribute vec2 aH; attribute float aS;
varying vec2 vH; varying float vS;
void main() { vH = aH; vS = aS; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FS = `
uniform vec3 uColor; uniform float uMil, uAlpha;
varying vec2 vH; varying float vS;
void main() {
  float h = vH.x, H = max(vH.y, 1.0);
  float edge = max(1.0 - smoothstep(0.0, 110.0, h), smoothstep(H - 110.0, H, h)); // bandes au plancher et au plafond
  float a = 0.06 + 0.32 * edge;
  if (uMil > 0.5) { float st = fract((vS + h) / 240.0); a += 0.10 * step(0.62, st); } // hachures des zones rouges
  gl_FragColor = vec4(uColor, a * uAlpha);
  #include <colorspace_fragment>
}`;

const mFmt = (v) => `${Math.round(v / 10) * 10} m`;
export function altText(a) {
  if (a.gnd) return a.v ? `${mFmt(a.v)} sol` : 'sol';
  return a.txt.startsWith('FL') ? `${a.txt} (${mFmt(a.v)})` : mFmt(a.v);
}

export class Airspace {
  constructor(data, { parent, groundAt, toWorld, bbox }) {
    this.bbox = bbox; // [xmin, ymin, xmax, ymax] : bords de la carte, où les zones sont coupées (pas de paroi)
    this.group = new THREE.Group(); this.group.visible = false;
    parent.add(this.group);
    this.labels = []; this.lineMats = [];
    for (const z of data.zones) this.addZone(z, groundAt, toWorld);
  }
  addZone(z, groundAt, toWorld) {
    const col = new THREE.Color(COLOR[z.k]), mil = z.k === 'mil';
    const wall = [], hh = [], ss = [], idx = [], capT = [], capB = [], lines = [];
    let lx = 0, lz = 0, ln = 0, topMax = 0, A = 0;
    for (const ring of z.rings) {
      const pts = ring.map(([x, y]) => {
        const [wx, wz] = toWorld(x, y), g = groundAt(wx, wz);
        const b = z.lo.gnd ? g + z.lo.v : Math.max(z.lo.v, g);
        const t = Math.max(b, z.hi.gnd ? g + z.hi.v : Math.min(z.hi.v, CAP));
        return { x, y, wx, wz, g, b, t };
      });
      // paroi
      const n = pts.length, v0 = wall.length / 3, [X0, Y0, X1, Y1] = this.bbox;
      const cut = (p, q) => (p.x === q.x && (p.x === X0 || p.x === X1)) || (p.y === q.y && (p.y === Y0 || p.y === Y1));
      let s = 0;
      for (let i = 0; i <= n; i++) {
        const p = pts[i % n];
        if (i) s += Math.hypot(p.wx - pts[i - 1].wx, p.wz - pts[i - 1].wz);
        wall.push(p.wx, p.b, p.wz, p.wx, p.t, p.wz);
        hh.push(0, p.t - p.b, p.t - p.b, p.t - p.b); ss.push(s, s);
        if (i < n && !cut(p, pts[(i + 1) % n])) { const a = v0 + i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      }
      // plafond (et plancher s'il est en l'air) : faces à plat
      const tri = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p.wx, p.wz)), []);
      for (const [a, b, c] of tri) for (const p of [pts[a], pts[b], pts[c]]) {
        capT.push(p.wx, p.t, p.wz);
        if (p.b > p.g + 30) capB.push(p.wx, p.b, p.wz);
      }
      // liserés : au plancher (ou au sol) et au plafond
      for (let i = 0; i < n; i++) {
        const p = pts[i], q = pts[(i + 1) % n];
        if (cut(p, q)) continue;
        lines.push(p.wx, p.b + 15, p.wz, q.wx, q.b + 15, q.wz, p.wx, p.t, p.wz, q.wx, q.t, q.wz);
      }
      // étiquette : au centre du plus grand morceau, au plafond
      let a2 = 0; for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a2 += p.wx * q.wz - q.wx * p.wz; }
      if (Math.abs(a2) > A) {
        A = Math.abs(a2); lx = lz = ln = 0;
        for (const p of pts) { lx += p.wx; lz += p.wz; ln++; }
      }
      topMax = Math.max(topMax, ...pts.map((p) => p.t));
    }
    const U = { uColor: { value: col }, uMil: { value: mil ? 1 : 0 }, uAlpha: { value: 1 } };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(wall, 3));
    g.setAttribute('aH', new THREE.Float32BufferAttribute(hh, 2));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(ss, 1));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    m.renderOrder = 3; this.group.add(m);
    const capMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: mil ? 0.07 : 0.05, depthWrite: false, side: THREE.DoubleSide });
    for (const c of [capT, capB]) if (c.length) {
      const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(c, 3));
      const cm = new THREE.Mesh(cg, capMat); cm.renderOrder = 3; this.group.add(cm);
    }
    const lm = new LineMaterial({ color: col, linewidth: mil ? 2.2 : 1.8, worldUnits: false, transparent: true, opacity: 0.9 });
    lm.resolution.set(innerWidth, innerHeight); this.lineMats.push(lm);
    const lo = new LineSegments2(new LineSegmentsGeometry().setPositions(lines), lm); lo.renderOrder = 3; this.group.add(lo);
    if (ln) {
      const el = document.createElement('div');
      el.className = 'air-lbl ' + z.k;
      el.innerHTML = `<b>${z.n.replace(/\s*\(.*$/, '').replace(/^LF-/, '')}</b><span>${altText(z.lo)} → ${altText(z.hi)}${z.hi.gnd || z.hi.v <= CAP ? '' : ' ↑'}</span>`;
      el.title = `${z.n} · classe ${z.cls} · ${altText(z.lo)} → ${altText(z.hi)}${z.notam ? ' · activité publiée par NOTAM' : ''}`;
      const obj = new CSS2DObject(el); obj.position.set(lx / ln, topMax, lz / ln);
      this.group.add(obj);
      this.labels.push({ obj, x: lx / ln, y: topMax, z: lz / ln, w: 0, h: 0 });
    }
  }
  set visible(v) { this.group.visible = v; for (const L of this.labels) L.obj.visible = v; }
  get visible() { return this.group.visible; }
  resize() { for (const m of this.lineMats) m.resolution.set(innerWidth, innerHeight); }
  // étiquettes : de près seulement, sans chevauchement à l'écran
  updateLabels(camera, sy, pv) {
    if (!this.group.visible) return;
    const kept = [];
    for (const L of this.labels) {
      let show = Math.hypot(camera.position.x - L.x, camera.position.y - L.y * sy, camera.position.z - L.z) < 40000;
      if (show) {
        pv.set(L.x, L.y * sy, L.z).project(camera);
        if (pv.z > 1 || Math.abs(pv.x) > 1.05 || Math.abs(pv.y) > 1.05) show = false;
        else {
          if (!L.w) { L.w = L.obj.element.offsetWidth || 120; L.h = L.obj.element.offsetHeight || 30; }
          const sx = (pv.x + 1) * innerWidth / 2, syy = (1 - pv.y) * innerHeight / 2;
          show = kept.every((k) => Math.abs(k.x - sx) * 2 > k.w + L.w || Math.abs(k.y - syy) * 2 > k.h + L.h + 4);
          if (show) kept.push({ x: sx, y: syy, w: L.w, h: L.h });
        }
      }
      L.obj.visible = show;
    }
  }
}
