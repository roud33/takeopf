// Arbres et maisons en volume autour du point regardé, façon maquette de dessin animé.
// Placés d'après la carte des types de sol (forêts → arbres, bâti → maisons), sur une grille fixe
// (ils ne « glissent » pas quand la caméra bouge), rendus en aplats ombrés par bandes avec un liseré d'encre.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };

// pièce de géométrie colorée : aTint = couleur propre, aInst = 1 si la couleur vient de l'instance (feuillage, toit)
function part(g, tint, inst) {
  g = g.index ? g.toNonIndexed() : g;
  const n = g.attributes.position.count, c = new THREE.Color(tint); // (couleur hex lue en sRGB, stockée en linéaire)
  g.setAttribute('aTint', new THREE.Float32BufferAttribute(new Array(n).fill(0).flatMap(() => [c.r, c.g, c.b]), 3));
  g.setAttribute('aInst', new THREE.Float32BufferAttribute(new Array(n).fill(inst ? 1 : 0), 1));
  g.deleteAttribute('uv');
  return g;
}
// sapin : tronc + trois cônes empilés (hauteur totale 1, largeur 1)
function conifer() {
  const t = new THREE.CylinderGeometry(0.05, 0.07, 0.25, 5).translate(0, 0.125, 0);
  const c = [[0.5, 0.42, 0.18], [0.4, 0.36, 0.42], [0.28, 0.32, 0.66]].map(([r, h, y]) => new THREE.ConeGeometry(r, h, 7).translate(0, y + h / 2, 0));
  return mergeGeometries([part(t, '#6b4a33', false), ...c.map((g) => part(g, '#ffffff', true))]);
}
// feuillu : tronc + houppier en trois boules
function broadleaf() {
  const t = new THREE.CylinderGeometry(0.05, 0.08, 0.45, 5).translate(0, 0.225, 0);
  const b = [[0, 0.66, 0, 0.34], [0.2, 0.56, 0.1, 0.24], [-0.17, 0.58, -0.08, 0.25]]
    .map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 1).translate(x, y, z));
  return mergeGeometries([part(t, '#6b4a33', false), ...b.map((g) => part(g, '#ffffff', true))]);
}
// maison : murs (1 × 1 × 0,7) + toit à deux pans (faîtage le long de x)
function house(wall) {
  const w = new THREE.BoxGeometry(1, 0.7, 1).translate(0, 0.35, 0);
  const r = new THREE.BufferGeometry();
  const P = [[-0.58, 0.7, -0.58], [0.58, 0.7, -0.58], [0.58, 0.7, 0.58], [-0.58, 0.7, 0.58], [-0.58, 1.12, 0], [0.58, 1.12, 0]];
  const tri = [[0, 4, 5], [0, 5, 1], [3, 2, 5], [3, 5, 4], [0, 3, 4], [1, 5, 2]];
  r.setAttribute('position', new THREE.Float32BufferAttribute(tri.flatMap((t) => t.flatMap((i) => P[i])), 3));
  r.computeVertexNormals();
  return mergeGeometries([part(w, wall, false), part(r, '#ffffff', true)]);
}

function material(sun, fog) {
  return new THREE.ShaderMaterial({
    fog: true, side: THREE.FrontSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uSun: { value: sun } }]),
    vertexShader: `
      attribute vec3 aTint; attribute float aInst;
      varying vec3 vN, vCol, vV;
      #include <fog_pars_vertex>
      void main() {
        mat4 M = modelMatrix * instanceMatrix;
        vN = normalize(transpose(inverse(mat3(M))) * normal);
        vCol = mix(aTint, instanceColor, aInst);
        vec4 wp = M * vec4(position, 1.0);
        vV = cameraPosition - wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform vec3 uSun; varying vec3 vN, vCol, vV;
      #include <fog_pars_fragment>
      void main() {
        vec3 N = normalize(vN);
        float ndl = dot(N, uSun);
        float lit = smoothstep(0.0, 0.12, ndl) * 0.55 + smoothstep(0.45, 0.58, ndl) * 0.45;
        vec3 c = vCol * mix(vec3(0.58, 0.62, 0.86), vec3(1.10, 1.04, 0.92), lit);
        float rim = dot(N, normalize(vV));
        c *= 1.0 - 0.45 * (1.0 - smoothstep(0.12, 0.3, rim));   // liseré d'encre sur les bords
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
}

// tirage par case de 10 m, identique à celui du shader de la carte (sHash(floor(cellule) + 0.37))
const pavHash = (wx, wz) => { const s = Math.sin((Math.floor(wx / 10) + 0.37) * 127.1 + (Math.floor(wz / 10) + 0.37) * 311.7) * 43758.5453; return s - Math.floor(s); };

export class Props {
  /**
   * @param o.parent groupe monde (exagération du relief = scale.y)
   * @param o.classAt (wx, wz) → type de sol (classes de fetch-carto), ou -1 si inconnu
   * @param o.near (wx, wz) → true si la carte à 10 m est chargée à cet endroit
   */
  constructor({ parent, groundAt, classAt, near, sun, roofs, wall, lowmem }) {
    Object.assign(this, { parent, groundAt, classAt, near, lowmem });
    this.R = lowmem ? 550 : 850;     // rayon des arbres
    this.RH = lowmem ? 800 : 1300;   // rayon des maisons
    this.SHOW = lowmem ? 3000 : 4200; // distance caméra–cible au-delà de laquelle on cache tout
    const mat = material(sun);
    const NT = lowmem ? 9000 : 22000, NH = lowmem ? 3000 : 7000;
    this.con = new THREE.InstancedMesh(conifer(), mat, NT);
    this.brd = new THREE.InstancedMesh(broadleaf(), mat, NT);
    this.hou = new THREE.InstancedMesh(house(wall), mat, NH);
    this.group = new THREE.Group();
    for (const m of [this.con, this.brd, this.hou]) {
      m.count = 0; m.frustumCulled = false; m.setColorAt(0, new THREE.Color()); this.group.add(m);
    }
    parent.add(this.group);
    this.roofs = roofs.map((c) => new THREE.Color(c));
    this.last = null; this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.c = new THREE.Color();
    this.v = new THREE.Vector3(); this.s = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0);
  }
  // zone couverte par les maisons en 3D (ou null)
  housesAt() {
    const L = this.last;
    return this.group.visible && this.hou.visible && L?.nearOk && this.hou.count ? { x: L.x, z: L.z, r: this.RH * 0.97 } : null;
  }
  set visible(v) { this.group.visible = v; this.last = null; }
  get visible() { return this.group.visible; }
  // à appeler régulièrement : reconstruit quand la cible a bougé, que la carte fine est arrivée ou que l'exagération change
  update(target, camDist, exag) {
    if (!this.group.visible) return;
    const show = camDist < this.SHOW;
    for (const m of [this.con, this.brd, this.hou]) m.visible = show;
    if (!show) return;
    const nearOk = this.near(target.x, target.z);
    const L = this.last;
    if (L && Math.hypot(target.x - L.x, target.z - L.z) < this.R / 5 && L.exag === exag && L.nearOk === nearOk) return;
    this.last = { x: target.x, z: target.z, exag, nearOk };
    this.build(target.x, target.z, exag);
  }
  build(cx, cz, exag) {
    const { m, q, c, v, s, up, R, RH } = this;
    const sy = 1 / exag; // les objets gardent leurs vraies proportions quel que soit le relief exagéré
    let nc = 0, nb = 0, nh = 0;
    const NT = this.con.instanceMatrix.count, NH = this.hou.instanceMatrix.count;
    // arbres : grille fixe de 9 m, un arbre par case de forêt, décalé au hasard
    const S = 9;
    for (let gz = Math.floor((cz - R) / S); gz <= Math.ceil((cz + R) / S); gz++) {
      for (let gx = Math.floor((cx - R) / S); gx <= Math.ceil((cx + R) / S); gx++) {
        const h1 = hash(gx, gz), h2 = hash(gx + 17.3, gz - 4.1), h3 = hash(gx - 9.7, gz + 23.9);
        const x = (gx + 0.15 + 0.7 * h1) * S, z = (gz + 0.15 + 0.7 * h2) * S;
        const d = Math.hypot(x - cx, z - cz);
        if (d > R) continue;
        const k = this.classAt(x, z);
        if (k < 5 || k > 7) continue;
        if (h3 < 0.12) continue; // quelques clairières
        const fade = 1 - Math.max(0, (d / R - 0.45) / 0.55); // de plus en plus rares vers le bord : pas de disque visible
        if (hash(gx + 41.7, gz - 13.3) > fade) continue;
        const g = this.groundAt(x, z);
        const isCon = k === 6 || (k === 7 && h3 < 0.55) || (k === 5 && g > 950 && h3 < (g - 950) / 400);
        const edge = 0.6 + 0.4 * fade; // les arbres du bord grandissent doucement : pas de coupure nette
        const H = (isCon ? 20 + 10 * h1 : 15 + 8 * h2) * (0.35 + 0.65 * edge), W = H * (isCon ? 0.42 : 0.62) * (0.85 + 0.3 * h3);
        q.setFromAxisAngle(up, h1 * 6.283);
        m.compose(v.set(x, g - 0.5, z), q, s.set(W, H * sy, W));
        if (isCon) {
          if (nc >= NT) continue;
          this.con.setMatrixAt(nc, m);
          this.con.setColorAt(nc++, c.setRGB(0.20 + 0.06 * h2, 0.40 + 0.1 * h2, 0.38 + 0.06 * h1).convertSRGBToLinear());
        } else {
          if (nb >= NT) continue;
          this.brd.setMatrixAt(nb, m);
          this.brd.setColorAt(nb++, (h3 > 0.9 ? c.setRGB(0.70, 0.62, 0.32) : c.setRGB(0.38 + 0.24 * h2, 0.54 + 0.16 * h2, 0.28 + 0.08 * h1)).convertSRGBToLinear());
        }
      }
    }
    // maisons : une par case de bâti à 10 m (seulement quand la carte fine est chargée)
    const B = 10;
    for (let gz = Math.floor((cz - RH) / B); gz <= Math.ceil((cz + RH) / B) && nh < NH; gz++) {
      for (let gx = Math.floor((cx - RH) / B); gx <= Math.ceil((cx + RH) / B) && nh < NH; gx++) {
        const x = (gx + 0.5) * B, z = (gz + 0.5) * B, d = Math.hypot(x - cx, z - cz);
        if (d > RH || !this.near(x, z) || this.classAt(x, z) !== 13) continue;
        // même tirage que le shader (sol de village ↔ toit peint) : la maison existe là où le sol est peint en pavé
        const fade = 1 - Math.min(1, Math.max(0, (d / RH - 0.45) / 0.55));
        if (pavHash(x, z) >= fade) continue;
        const h1 = hash(gx * 1.3, gz * 0.7), h2 = hash(gx - 3.3, gz + 8.1);
        // orientation : le faîtage suit la pente (maisons à flanc de montagne), sinon au hasard par quartier
        const gxs = this.groundAt(x + 8, z) - this.groundAt(x - 8, z), gzs = this.groundAt(x, z + 8) - this.groundAt(x, z - 8);
        const ang = Math.hypot(gxs, gzs) > 1.5 ? Math.atan2(gzs, gxs) + Math.PI / 2 : Math.floor(hash(Math.floor(gx / 6), Math.floor(gz / 6)) * 4) * Math.PI / 4;
        const g = Math.min(this.groundAt(x - 3, z - 3), this.groundAt(x + 3, z + 3), this.groundAt(x + 3, z - 3), this.groundAt(x - 3, z + 3));
        const edge = 1;
        const L = (7.5 + 2.5 * h1) * edge, Wd = (6 + 2 * h2) * edge, H = (7 + 3 * h2) * edge;
        q.setFromAxisAngle(up, -ang);
        m.compose(v.set(x + (h1 - 0.5) * 2, g - 1, z + (h2 - 0.5) * 2), q, s.set(L, H * sy, Wd));
        this.hou.setMatrixAt(nh, m);
        this.hou.setColorAt(nh++, this.roofs[Math.floor(hash(gx + 0.5, gz + 0.5) * this.roofs.length)]);
      }
    }
    this.con.count = nc; this.brd.count = nb; this.hou.count = nh;
    for (const o of [this.con, this.brd, this.hou]) { o.instanceMatrix.needsUpdate = true; o.instanceColor.needsUpdate = true; }
  }
}
