// Vent en altitude au point choisi : un mât d'encre gradué au-dessus du déco, une seule grosse flèche à l'altitude
// encadrée dans le cartouche (couleur selon la force, comme les traînées), posée sur une rose plate (cercle + nord)
// dont l'ombre de la flèche donne le cap ; un anneau doré au plafond thermique, un coton à la base des nuages ;
// et un cartouche crème accroché au déco avec les valeurs (cliquer une ligne change l'altitude de la flèche).
// Sur téléphone, le cartouche devient une pastille dépliable.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { windColor } from './wind.js';

const INK = '#2b2a33', GOLD = '#e0a030';
const DIRS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const dirName = (d) => DIRS16[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

// flèche plate, le long de +x, centrée sur le mât (longueur 1, largeur 1), dans le plan horizontal
function arrowGeo() {
  const s = new THREE.Shape();
  s.moveTo(-0.5, -0.17); s.lineTo(0.12, -0.17); s.lineTo(0.12, -0.5); s.lineTo(0.5, 0);
  s.lineTo(0.12, 0.5); s.lineTo(0.12, 0.17); s.lineTo(-0.5, 0.17); s.closePath();
  return new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2); // y du dessin → -z ; la flèche est symétrique
}
const arrowSvg = (from, col) => `<svg class="wm-a" viewBox="-8 -8 16 16" width="14" height="14" style="transform:rotate(${(from + 180).toFixed(0)}deg)"><path d="M0-7 5.5 0H2v7h-4V0h-3.5z" fill="${col}" stroke="${INK}" stroke-width="1" stroke-linejoin="round"/></svg>`;

export class WindMast {
  constructor({ parent, phone, onPick }) {
    this.phone = phone; this.onPick = onPick;
    this.group = new THREE.Group(); this.group.visible = false; parent.add(this.group);
    this.over = new THREE.Group(); this.group.add(this.over); // flèche, rose et mât : dessinés après les nuages (renderOver)
    this.geo = arrowGeo();
    this.inkMat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false });
    this.arrowMat = new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false });
    const mesh = new THREE.Mesh(this.geo, this.arrowMat), ink = new THREE.Mesh(this.geo, this.inkMat);
    mesh.renderOrder = 21; ink.renderOrder = 20.9; this.over.add(ink, mesh);
    this.arrow = { mesh, ink, to: null, ang: null, len: null, y: null };
    // rose plate à l'altitude de la flèche : disque translucide, cercle d'encre, pointe du nord, ombre de la flèche
    this.rose = new THREE.Group(); this.over.add(this.rose);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#fdf8ec', transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false }));
    const circ = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.04, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false }));
    const ns = new THREE.Shape(); ns.moveTo(-0.11, -0.98); ns.lineTo(0, -1.3); ns.lineTo(0.11, -0.98); ns.closePath();
    const north = new THREE.Mesh(new THREE.ShapeGeometry(ns).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#d04a4a', side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false }));
    this.shadow = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false }));
    [disc, circ, north, this.shadow].forEach((o, i) => { o.renderOrder = 20 + i * 0.1; this.rose.add(o); });
    this.roseN = north;
    this.lineMat = new LineMaterial({ color: INK, linewidth: 2, worldUnits: false, transparent: true, opacity: 0.85, depthTest: false });
    this.lineMat.resolution.set(innerWidth, innerHeight);
    this.mast = null;
    const ring = new THREE.TorusGeometry(140, 12, 8, 40).rotateX(Math.PI / 2);
    this.ring = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: GOLD, toneMapped: false }));
    this.ringInk = new THREE.Mesh(new THREE.TorusGeometry(140, 17, 8, 40).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.45, toneMapped: false, depthWrite: false }));
    this.puff = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, transparent: true, opacity: 0.85 }));
    this.puffInk = new THREE.Mesh(new THREE.SphereGeometry(1.08, 20, 12), new THREE.MeshBasicMaterial({ color: '#9fb0c8', side: THREE.BackSide, toneMapped: false }));
    for (const o of [this.ring, this.ringInk, this.puff, this.puffInk]) { o.renderOrder = 5; this.group.add(o); }
    // cartouche (ordinateur : accroché au déco ; téléphone : pastille fixe au-dessus de la timeline)
    this.el = document.createElement('div');
    this.el.className = 'wm-card' + (phone ? ' phone' : '');
    if (phone) {
      document.body.appendChild(this.el);
      this.el.addEventListener('click', (e) => { if (!this.pickRow(e)) this.el.classList.toggle('open'); });
    } else {
      this.label = new CSS2DObject(this.el); this.label.center.set(0, 1);
      this.el.addEventListener('pointerdown', (e) => e.stopPropagation()); // cliquer le cartouche ne fait pas tourner la carte
      this.el.addEventListener('click', (e) => this.pickRow(e));
      this.group.add(this.label);
    }
    this.el.hidden = true;
    this.cur = null; this.y0 = 0; this.top = 0;
    this._c = new THREE.Vector3(); this._x = new THREE.Vector3(); this._y = new THREE.Vector3(); this._z = new THREE.Vector3(); this._m = new THREE.Matrix4();
  }
  pickRow(e) {
    const r = e.target.closest('.wm-r');
    if (!r) return false;
    e.stopPropagation(); this.onPick?.(r.dataset.alt === 'deco' ? 'deco' : +r.dataset.alt);
    return true;
  }
  // passe finale, par-dessus les nuages (qui sont composés à part, après la scène)
  renderOver(renderer, camera) {
    if (!this.group.visible || !this.cur) return;
    this.over.visible = true;
    const ac = renderer.autoClear; renderer.autoClear = false;
    renderer.render(this.over, camera);
    renderer.autoClear = ac; this.over.visible = false;
  }
  resize() { this.lineMat.resolution.set(innerWidth, innerHeight); }
  close() { this.el.classList.remove('open'); }
  hide() { this.group.visible = false; this.arrow.to = null; this.el.hidden = true; this.cur = null; this.ringTo = null; this.puffOn = false; }
  /** s : { x, z, g, rows: [{ alt, kmh, from, gust?, deco? }], sel (altitude de la flèche ou 'deco'), ceil, base, title } */
  set(s) {
    const moved = !this.cur || this.cur.x !== s.x || this.cur.z !== s.z || this.cur.rows.length !== s.rows.length || this.cur.rows.some((r, i) => r.alt !== s.rows[i].alt);
    this.cur = s; this.group.visible = true; this.el.hidden = false;
    if (moved) { this.build(s); this.arrow.ang = null; this.arrow.y = null; }
    const r = s.rows.find((q) => (s.sel === 'deco' ? q.deco : !q.deco && q.alt === s.sel)) || s.rows[0];
    this.arrow.to = r; this.arrow.yTo = r.deco ? s.g + 50 : r.alt;
    this.arrowMat.color.copy(windColor(r.kmh));
    // plafond / base des nuages : celui qui limite
    const lim = s.ceil != null && (s.base == null || s.base >= s.ceil);
    this.ringTo = lim ? s.ceil : null;
    this.puffOn = s.base != null && s.base < this.top + 200 && s.base > s.g + 30;
    if (this.puffOn) { this.puff.position.set(s.x, s.base, s.z); this.puffInk.position.copy(this.puff.position); }
    this.el.innerHTML = this.html(s);
  }
  build(s) {
    this.top = Math.max(...s.rows.map((r) => r.alt)) + 60;
    if (this.mast) { this.over.remove(this.mast); this.mast.geometry.dispose(); }
    const seg = [s.x, s.g, s.z, s.x, this.top, s.z];
    for (let h = Math.ceil(s.g / 100) * 100; h <= this.top; h += 100) seg.push(s.x - 35, h, s.z, s.x + 35, h, s.z, s.x, h, s.z - 35, s.x, h, s.z + 35);
    this.mast = new LineSegments2(new LineSegmentsGeometry().setPositions(seg), this.lineMat);
    this.mast.renderOrder = 19; this.over.add(this.mast);
    if (this.label) this.label.position.set(s.x, s.g, s.z);
    this.ring.position.set(s.x, s.ceil ?? s.g, s.z); this.ringInk.position.copy(this.ring.position);
  }
  html(s) {
    const rows = [...s.rows].sort((a, b) => b.alt - a.alt), deco = s.g;
    const lim = s.ceil != null ? (s.base != null && s.base < s.ceil ? s.base : s.ceil) : null;
    const line = (r) => {
      const col = '#' + windColor(r.kmh).getHexString(), band = lim != null && !r.deco && r.alt > deco && r.alt <= lim;
      const sel = s.sel === 'deco' ? r.deco : !r.deco && r.alt === s.sel;
      return `<div class="wm-r${r.deco ? ' deco' : ''}${band ? ' band' : ''}${sel ? ' sel' : ''}" data-alt="${r.deco ? 'deco' : r.alt}"><b class="wm-alt">${r.deco ? 'déco' : r.alt}</b><i>${r.deco ? Math.round(deco) : '+' + Math.round(r.alt - deco)}</i>${arrowSvg(r.from, col)}<span class="wm-v">${dirName(r.from)} <b>${Math.round(r.kmh)}</b></span>` +
        `<s${r.gust >= 30 ? ' class="hi"' : ''}>${r.gust != null ? 'raf. ' + Math.round(r.gust) : ''}</s><u><em style="width:${Math.min(100, r.kmh / 40 * 100).toFixed(0)}%;background:${col}"></em></u></div>`;
    };
    const mark = (cls, txt) => `<div class="wm-mk ${cls}">${txt}</div>`;
    let h = '', ceilDone = s.ceil == null || s.ceil - deco < 100, baseDone = s.base == null || s.base > rows[0].alt + 200 || s.base < deco + 30;
    for (const r of rows) {
      if (!baseDone && s.base > r.alt) { h += mark('base', `☁ base ${Math.round(s.base / 50) * 50}`); baseDone = true; }
      if (!ceilDone && s.ceil > r.alt) { h += mark('ceil', `plafond ${Math.round(s.ceil / 50) * 50} (+${Math.round((s.ceil - deco) / 50) * 50})`); ceilDone = true; }
      h += line(r);
    }
    // pastille repliée (téléphone) : l'altitude de la flèche
    const ref = this.arrow.to;
    const pill = `<div class="wm-pill">${arrowSvg(ref.from, '#' + windColor(ref.kmh).getHexString())} <b>${ref.deco ? 'déco' : ref.alt + ' m'}</b> ${dirName(ref.from)} <b>${Math.round(ref.kmh)}</b>${s.ceil != null && s.ceil - deco >= 100 ? ` · plafond ${Math.round(s.ceil / 50) * 50}` : ''}<span class="wm-chev">▴</span></div>`;
    return `${this.phone ? pill : ''}<div class="wm-body"><div class="wm-h">${s.title}</div>${h}</div>`;
  }
  // à chaque image : taille constante à l'écran, flèches qui tournent en douceur
  frame(camD, dt, camera) {
    if (!this.cur) return;
    const cam = this.group.parent.worldToLocal(this._c.copy(camera.position)); // caméra dans le repère du relief
    this.group.visible = camD < 25000; // de loin : plus de mât (la pastille du téléphone reste)
    this.ring.visible = this.ringInk.visible = this.ringTo != null;
    this.puff.visible = this.puffInk.visible = !!this.puffOn;
    const k = 1 - Math.exp(-dt / 0.09), a = this.arrow;
    if (a.to) {
      // direction vers où souffle le vent (cap), en repère monde : x = est, z = sud
      const b = (a.to.from + 180) * Math.PI / 180, want = Math.atan2(Math.cos(b), Math.sin(b));
      if (a.ang == null) a.ang = want; else a.ang += Math.atan2(Math.sin(want - a.ang), Math.cos(want - a.ang)) * k;
      a.y = a.y == null ? a.yTo : a.y + (a.yTo - a.y) * k;
      const L = (0.7 + 0.5 * Math.min(1, a.to.kmh / 40)) * camD * 0.06;
      a.len = a.len == null ? L : a.len + (L - a.len) * k;
      for (const m of [a.mesh, a.ink]) m.position.set(this.cur.x, a.y, this.cur.z);
      // la flèche garde son cap (axe x horizontal) mais pivote sur cet axe pour se présenter face à la caméra
      const X = this._x.set(Math.cos(a.ang), 0, -Math.sin(a.ang));
      const Y = this._y.copy(cam).sub(a.mesh.position); Y.addScaledVector(X, -Y.dot(X));
      if (Y.lengthSq() < 1e-6) Y.set(0, 1, 0); Y.normalize();
      const Z = this._z.crossVectors(X, Y);
      this._m.makeBasis(X, Y, Z);
      for (const m of [a.mesh, a.ink]) {
        m.quaternion.setFromRotationMatrix(this._m);
        const f = m === a.ink ? 1.2 : 1; m.scale.set(a.len * f, 1, a.len * 0.38 * f);
      }
      // rose à plat : rayon un peu plus grand que la demi-flèche, l'ombre de la flèche à plat donne le cap
      const R = a.len * 0.62;
      this.rose.position.set(this.cur.x, a.y - 4, this.cur.z); this.rose.scale.set(R, 1, R);
      this.shadow.rotation.y = a.ang; this.shadow.scale.set(1.5, 1, 0.5);
    }
    if (this.ringTo != null) {
      const y = this.ring.position.y + (this.ringTo - this.ring.position.y) * (1 - Math.exp(-dt / 0.1));
      this.ring.position.y = y; this.ringInk.position.y = y - 2;
      const sc = Math.max(1, camD / 9000); this.ring.scale.set(sc, 1, sc); this.ringInk.scale.set(sc, 1, sc);
    }
    if (this.puffOn) { const sc = Math.max(1, camD / 9000); this.puff.scale.set(80 * sc, 35, 80 * sc); this.puffInk.scale.copy(this.puff.scale); }
  }
}
