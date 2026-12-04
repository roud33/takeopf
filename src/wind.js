// Champ de vent AROME (préparé par scripts/fetch-wind.mjs) et particules de vent animées.
import * as THREE from 'three';
import { addClouds } from './clouds.js';
import { dataBuffer, dataJSON } from './data.js';

export async function loadWind(dir = '') { // dir : '' (AROME) ou 'models/<modèle>/'
  try {
    const meta = await dataJSON(dir + 'wind.json');
    if (!meta) return null;
    const b = await dataBuffer(dir + 'wind.i16');
    if (!b) return null;
    const field = makeField(meta, b);
    if (meta.thermals) {
      const tb = await dataBuffer(dir + 'thermals.i16');
      if (tb) addThermals(field, new Int16Array(tb));
    }
    if (meta.gusts) {
      const gb = await dataBuffer(dir + 'gusts.u8');
      if (gb) addGusts(field, new Uint8Array(gb));
    }
    if (meta.clouds) {
      const cb = await dataBuffer(dir + 'clouds.u8');
      if (cb) addClouds(field, new Uint8Array(cb));
    }
    return field;
  } catch { return null; }
}

function makeField(meta, buf) {
  const d = new Int16Array(buf);
  const { gx, gy, levels, x0, y0, dx, times } = meta;
  const NL = levels.length, NT = times.length, dl = levels[1] - levels[0];
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  // Vent (u vers l'est, v vers le nord, m/s) au point Lambert 93 (x, y), altitude alt, heure fractionnaire t
  function sample(x, y, alt, t, out = [0, 0]) {
    const fi = cl((x - x0) / dx, 0, gx - 1.0001), fj = cl((y0 - y) / dx, 0, gy - 1.0001);
    const fl = cl((alt - levels[0]) / dl, 0, NL - 1.0001), ft = cl(t, 0, NT - 1.0001);
    const i = fi | 0, j = fj | 0, l = fl | 0, k = ft | 0;
    const a = fi - i, b = fj - j, c = fl - l, e = ft - k;
    let u = 0, v = 0;
    for (let dt = 0; dt < 2; dt++) for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const w = (dt ? e : 1 - e) * (dk ? c : 1 - c) * (dj ? b : 1 - b) * (di ? a : 1 - a);
      if (!w) continue;
      const o = (((((k + dt) * NL) + l + dk) * gy + j + dj) * gx + i + di) * 2;
      u += w * d[o]; v += w * d[o + 1];
    }
    out[0] = u / 100; out[1] = v / 100;
    return out;
  }
  return { meta, sample, times, NT };
}

// Rafales à 10 m (km/h) au point Lambert 93 (x, y), heure fractionnaire t
function addGusts(field, d) {
  const { gx, gy, x0, y0, dx } = field.meta, NT = field.NT;
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  field.gustAt = (x, y, t) => {
    const fi = cl((x - x0) / dx, 0, gx - 1.0001), fj = cl((y0 - y) / dx, 0, gy - 1.0001), ft = cl(t, 0, NT - 1.0001);
    const i = fi | 0, j = fj | 0, k = ft | 0, a = fi - i, b = fj - j, e = ft - k;
    let s = 0;
    for (let dt = 0; dt < 2; dt++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const w = (dt ? e : 1 - e) * (dj ? b : 1 - b) * (di ? a : 1 - a);
      if (w) s += w * d[((k + dt) * gy + j + dj) * gx + i + di];
    }
    return s;
  };
}

// Thermiques : plafond (sommet du thermique ou base des cumulus si plus bas), interpolés en altitude absolue.
function addThermals(field, d) {
  const { gx, gy, x0, y0, dx, elev } = field.meta, NT = field.NT;
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  // par point et par heure : plafond absolu, base des nuages absolue, cumulus (0/1), soleil
  const ceil = new Float32Array(NT * gx * gy), cbase = new Float32Array(NT * gx * gy);
  const cu = new Float32Array(NT * gx * gy), sun = new Float32Array(NT * gx * gy);
  for (let t = 0; t < NT; t++) for (let p = 0; p < gx * gy; p++) {
    const o = (t * gx * gy + p) * 4, q = t * gx * gy + p, g = elev[p];
    const top = d[o], cb = d[o + 1];
    const isCu = top > 0 && cb < top;
    ceil[q] = g + (isCu ? cb : top); cbase[q] = g + cb; cu[q] = isCu ? 1 : 0; sun[q] = d[o + 2];
  }
  field.thermCeil = ceil; // plafond absolu par heure et par point (pour le volume jaune en 3D)
  field.thermAgl = new Float32Array(NT * gx * gy).map((_, q) => ceil[q] - elev[q % (gx * gy)]);
  field.thermalAt = (x, y, t, out = {}) => {
    const fi = cl((x - x0) / dx, 0, gx - 1.0001), fj = cl((y0 - y) / dx, 0, gy - 1.0001), ft = cl(t, 0, NT - 1.0001);
    const i = fi | 0, j = fj | 0, k = ft | 0, a = fi - i, b = fj - j, e = ft - k;
    let c = 0, cbv = 0, cuv = 0, s = 0;
    for (let dt = 0; dt < 2; dt++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const w = (dt ? e : 1 - e) * (dj ? b : 1 - b) * (di ? a : 1 - a);
      if (!w) continue;
      const q = (k + dt) * gx * gy + (j + dj) * gx + i + di;
      c += w * ceil[q]; cbv += w * cbase[q]; cuv += w * cu[q]; s += w * sun[q];
    }
    out.ceil = c; out.cloudBase = cbv; out.cumulus = cuv; out.sun = s;
    return out;
  };
}

// Couleur du plafond selon sa hauteur au-dessus du sol
const TSTOPS = [[0, '#fff0b8'], [600, '#ffd166'], [1200, '#ff9f43'], [2000, '#ff5d73']].map(([k, c]) => [k, new THREE.Color(c)]);
export function thermalColor(h, out = new THREE.Color()) {
  if (h <= 0) return out.copy(TSTOPS[0][1]);
  for (let s = 1; s < TSTOPS.length; s++) if (h <= TSTOPS[s][0]) {
    const [k0, c0] = TSTOPS[s - 1], [k1, c1] = TSTOPS[s]; return out.copy(c0).lerp(c1, (h - k0) / (k1 - k0));
  }
  return out.copy(TSTOPS[TSTOPS.length - 1][1]);
}

// Plafond thermique en marches : des dalles plates posées à l'altitude du plafond, arrondie par paliers de 100 m
// (un plateau en terrasses : on compte les marches), autour du centre de la vue. Couleur selon la hauteur
// au-dessus du sol (tons terre), blanc là où ce sont les cumulus qui limitent. Style dessin : dessus clair,
// flancs plus sombres, liseré d'encre. Plus une colonne fine et graduée (tous les 100 m) au déco choisi.
const STEP_STOPS = [[0, '#f3e6c4'], [600, '#f2c879'], [1200, '#e8955a'], [2000, '#c96a4a']].map(([k, c]) => [k, new THREE.Color(c)]);
export function stepColor(h, out = new THREE.Color()) {
  if (h <= 0) return out.copy(STEP_STOPS[0][1]);
  for (let s = 1; s < STEP_STOPS.length; s++) if (h <= STEP_STOPS[s][0]) {
    const [k0, c0] = STEP_STOPS[s - 1], [k1, c1] = STEP_STOPS[s]; return out.copy(c0).lerp(c1, (h - k0) / (k1 - k0));
  }
  return out.copy(STEP_STOPS[STEP_STOPS.length - 1][1]);
}
export const STEP_LEGEND = STEP_STOPS.map(([k, c]) => [k, '#' + c.getHexString()]);
const STEP_VS = `
varying vec2 vUv; varying vec3 vN, vCol; varying vec3 vW; varying float vH;
void main() {
  vUv = uv; vN = normal; vCol = instanceColor;
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vW = w.xyz; vH = (instanceMatrix * vec4(position, 1.0)).y;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const STEP_FS = `
uniform vec3 uCenter; uniform float uR, uAlpha, uGrad;
varying vec2 vUv; varying vec3 vN, vCol; varying vec3 vW; varying float vH;
void main() {
  float d = length(vW.xz - uCenter.xz);
  float fade = 1.0 - smoothstep(0.7 * uR, uR, d);
  if (fade <= 0.0) discard;
  bool top = abs(vN.y) > 0.5;
  bool cu = vCol.r > 0.97 && vCol.g > 0.97 && vCol.b > 0.97;
  vec3 c = top ? vCol : (cu ? vec3(0.79, 0.83, 0.90) : vCol * 0.72);
  vec2 e2 = min(vUv, 1.0 - vUv) / max(fwidth(vUv), vec2(1e-5));
  float ink = 1.0 - smoothstep(0.8, 1.8, min(e2.x, e2.y));
  // colonne du déco : un trait tous les 100 m
  if (uGrad > 0.5 && !top) { float g = abs(fract(vH / 100.0 + 0.5) - 0.5) * 100.0 / max(fwidth(vH), 1e-3); ink = max(ink, 1.0 - smoothstep(0.6, 1.6, g)); }
  c = mix(c, vec3(0.23, 0.17, 0.13), ink * 0.6);
  gl_FragColor = vec4(c, uAlpha * fade);
  #include <colorspace_fragment>
}`;
export class ThermalSteps {
  constructor(field, { parent, groundAt, toL93, bounds, lowmem }) {
    Object.assign(this, { field, groundAt, toL93, bounds });
    this.cell = lowmem ? 1500 : 1000;
    const NI = Math.ceil(2 * 20000 / this.cell + 2) ** 2;
    const geo = new THREE.BoxGeometry(1, 1, 1); geo.translate(0, -0.5, 0); // origine = dessus de la boîte
    this.U = { uCenter: { value: new THREE.Vector3() }, uR: { value: 10000 }, uAlpha: { value: 0.78 }, uGrad: { value: 0 } };
    this.mesh = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ uniforms: this.U, vertexShader: STEP_VS, fragmentShader: STEP_FS,
      transparent: true, depthWrite: true }), NI);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(NI * 3), 3);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.visible = false;
    parent.add(this.mesh);
    // colonne graduée au déco
    this.UC = { uCenter: this.U.uCenter, uR: { value: 1e9 }, uAlpha: { value: 0.35 }, uGrad: { value: 1 } };
    this.col = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ uniforms: this.UC, vertexShader: STEP_VS, fragmentShader: STEP_FS,
      transparent: true, depthWrite: false }), 1);
    this.col.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3), 3);
    this.col.frustumCulled = false; this.col.renderOrder = 2.5; this.col.visible = false;
    parent.add(this.col);
    this.hideCumulus = false; this.key = ''; this.o = {}; this.m = new THREE.Matrix4(); this.c = new THREE.Color();
  }
  set visible(v) { this.mesh.visible = v; this.key = ''; if (!v) this.col.visible = false; }
  get visible() { return this.mesh.visible; }
  // colonne du sol du déco jusqu'au plafond (null : pas de colonne)
  setColumn(x, z, ground, ceil) {
    const h = ceil - ground;
    this.col.visible = this.mesh.visible && x != null && h >= 100;
    if (!this.col.visible) return;
    this.col.setMatrixAt(0, this.m.makeScale(150, h, 150).setPosition(x, ceil, z));
    this.col.setColorAt(0, stepColor(h, this.c));
    this.col.instanceMatrix.needsUpdate = true; this.col.instanceColor.needsUpdate = true;
  }
  update(t, target, camD) {
    if (!this.mesh.visible || !this.field.thermalAt) return;
    const R = Math.min(20000, Math.max(6000, camD * 0.8)), S = this.cell;
    this.U.uCenter.value.copy(target); this.U.uR.value = R;
    const cx = Math.round(target.x / S), cz = Math.round(target.z / S), n = Math.ceil(R / S);
    const key = `${cx},${cz},${n},${t.toFixed(2)},${this.hideCumulus}`;
    if (key === this.key) return;
    this.key = key;
    const { xmin, xmax, zmin, zmax } = this.bounds, o = this.o, m = this.m, c = this.c;
    let k = 0;
    for (let j = cz - n; j <= cz + n; j++) for (let i = cx - n; i <= cx + n; i++) {
      const x = i * S, z = j * S;
      if (x < xmin || x > xmax || z < zmin || z > zmax || Math.hypot(x - target.x, z - target.z) > R + S) continue;
      const g = this.groundAt(x, z);
      const [lx, ly] = this.toL93(x, z);
      this.field.thermalAt(lx, ly, t, o);
      const cu = o.cumulus > 0.5;
      if (cu && this.hideCumulus) continue;
      const y = Math.round(o.ceil / 100) * 100;
      if (y - g < 150) continue;
      m.makeScale(S * 0.92, 100, S * 0.92).setPosition(x, y, z);
      this.mesh.setMatrixAt(k, m);
      this.mesh.setColorAt(k, cu ? c.setRGB(1, 1, 1) : stepColor(y - g, c));
      k++;
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.instanceColor.needsUpdate = true;
  }
}

export const toMeteo = (u, v) => ({ // vitesse km/h et direction d'où vient le vent
  kmh: Math.hypot(u, v) * 3.6,
  from: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360,
});

// Couleur selon la force du vent (km/h), seuils parapente
// sans vert ni bleu (absents de la carte illustrée) ; plus sombre = plus fort (lisible par les daltoniens)
const STOPS = [[0, '#ffffff'], [12, '#fff3c8'], [20, '#ffd84a'], [27, '#ff9a3c'], [35, '#ff3d8b'], [45, '#8e2bc4']]
  .map(([k, c]) => [k, new THREE.Color(c)]);
export function windColor(kmh, out = new THREE.Color()) {
  if (kmh <= STOPS[0][0]) return out.copy(STOPS[0][1]);
  for (let s = 1; s < STOPS.length; s++) {
    if (kmh <= STOPS[s][0]) {
      const [k0, c0] = STOPS[s - 1], [k1, c1] = STOPS[s];
      return out.copy(c0).lerp(c1, (kmh - k0) / (k1 - k0));
    }
  }
  return out.copy(STOPS[STOPS.length - 1][1]);
}
export const WIND_GRADIENT = `linear-gradient(90deg, ${STOPS.map(([k, c]) => `#${c.getHexString()} ${k / 45 * 100}%`).join(', ')})`;

// Traînées lumineuses portées par le vent (style "streaks"), autour du point regardé par la caméra.
// Chaque particule garde l'historique de ses M dernières positions : la traînée suit le vent et le relief.
// Rendu en rubans élargis à l'écran (épaisseur en pixels selon la force du vent, effilés vers la queue),
// façon lignes de vent de dessin animé : cœur clair cerné d'un trait d'encre, en mélange normal.
const M = 16; // points d'historique par traînée
export class WindParticles {
  constructor(field, { parent, groundAt, toL93, bounds, camera, count = 900 }) {
    const n = count; // peu de traits, épais et réguliers : lecture calme, façon lignes de vent dessinées
    Object.assign(this, { field, groundAt, toL93, bounds, n, camera });
    this.G = 20; this.occ = new Uint16Array(this.G * this.G); // grille d'occupation sur le carré du focus
    this.p = new Float32Array(n * 3); // tête : x, altitude, z (repère monde)
    this.h = new Float32Array(n * M * 3); // historique (anneau)
    this.hHead = new Uint8Array(n); this.hT = new Float32Array(n); this.kmh = new Float32Array(n);
    this.age = new Float32Array(n); this.life = new Float32Array(n);
    this.agl = new Float32Array(n).fill(-1); // >= 0 : particule d'une couche « au-dessus du sol »
    this.slabs = []; // couches visibles : { agl } ou { alt } ; vide = tout l'air près du relief
    this.trail = 3; // durée de la traînée (s) : règle sa longueur
    const P = M + 1, NV = n * P * 2;
    this.pos = new Float32Array(NV * 3); this.oth = new Float32Array(NV * 3);
    this.col = new Float32Array(NV * 4); this.wid = new Float32Array(NV);
    const side = new Float32Array(NV), tail = new Float32Array(NV), idx = new Uint32Array(n * M * 6);
    let t = 0;
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < P; i++) {
        const v = (k * P + i) * 2;
        side[v] = -1; side[v + 1] = 1;
        tail[v] = tail[v + 1] = i === M ? 1 : 0;
        if (i < M) { idx.set([v, v + 2, v + 1, v + 1, v + 2, v + 3], t); t += 6; }
      }
    }
    const g = new THREE.BufferGeometry();
    const dyn = (arr, sz) => new THREE.BufferAttribute(arr, sz).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', dyn(this.pos, 3));
    g.setAttribute('aOther', dyn(this.oth, 3));
    g.setAttribute('aColor', dyn(this.col, 4));
    g.setAttribute('aWidth', dyn(this.wid, 1));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setAttribute('aTail', new THREE.BufferAttribute(tail, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.res = new THREE.Vector2(innerWidth, innerHeight);
    this.brush = new Float32Array(n).map(() => 0.85 + Math.random() * 0.3); // épaisseur propre à chaque trait (pinceau)
    const mat = (pass) => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide,
      uniforms: { uRes: { value: this.res }, uPass: { value: pass }, uInk: { value: new THREE.Color('#14202e') }, uOutline: { value: 2.0 } },
      vertexShader: `
        attribute vec3 aOther; attribute vec4 aColor; attribute float aWidth, aSide, aTail;
        uniform vec2 uRes; uniform float uPass, uOutline; varying vec4 vC; varying float vS;
        void main() {
          vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 b = projectionMatrix * modelViewMatrix * vec4(aOther, 1.0);
          vec2 sa = a.xy / max(a.w, 1e-3) * uRes, sb = b.xy / max(b.w, 1e-3) * uRes;
          vec2 d = (sa - sb) * (aTail > 0.5 ? -1.0 : 1.0);
          float L = length(d); d = L > 1e-4 ? d / L : vec2(1.0, 0.0);
          float W = aWidth + (uPass < 0.5 ? 2.0 * uOutline : 0.0);
          a.xy += vec2(-d.y, d.x) * aSide * W / uRes * a.w;
          gl_Position = a; vC = aColor; vS = aSide;
        }`,
      fragmentShader: `
        uniform float uPass; uniform vec3 uInk; varying vec4 vC; varying float vS;
        void main() {
          if (uPass < 0.5) { float e = 1.0 - smoothstep(0.55, 1.0, abs(vS)); gl_FragColor = vec4(uInk, vC.a * 0.45 * e); }
          else { float e = 1.0 - smoothstep(0.7, 1.0, abs(vS)); gl_FragColor = vec4(vC.rgb, vC.a * e); }
          #include <colorspace_fragment>
        }`,
    });
    // passe d'encre (tous les contours) puis passe de couleur (tous les cœurs) : comme le halo d'une étiquette
    this.ink = new THREE.Mesh(g, mat(0));
    this.lines = new THREE.Mesh(g, mat(1));
    for (const o of [this.ink, this.lines]) { o.frustumCulled = false; parent.add(o); }
    this.ink.renderOrder = 3; this.lines.renderOrder = 3.5;
    this.center = new THREE.Vector3(); this.radius = 8000;
    this.tmp = [0, 0]; this.c = new THREE.Color();
    for (let k = 0; k < n; k++) { this.spawn(k); this.age[k] = Math.random() * this.life[k]; }
  }
  set visible(v) { this.lines.visible = this.ink.visible = v; }
  get visible() { return this.lines.visible; }
  setResolution(w, h) { this.res.set(w, h); }
  setFocus(center, radius) { this.center.copy(center); this.radius = radius; }
  spawn(k) {
    const { xmin, xmax, zmin, zmax } = this.bounds;
    // 6 positions candidates : on garde celle dont la case de la grille est la moins occupée (répartition régulière)
    let x = 0, z = 0, best = Infinity;
    for (let c = 0; c < 6; c++) {
      const r = this.radius * Math.sqrt(Math.random()), a = Math.random() * Math.PI * 2;
      const cx = Math.min(xmax, Math.max(xmin, this.center.x + Math.cos(a) * r));
      const cz = Math.min(zmax, Math.max(zmin, this.center.z + Math.sin(a) * r));
      const o = this.occ[this.cell(cx, cz)] + Math.random() * 0.5;
      if (o < best) { best = o; x = cx; z = cz; }
    }
    this.occ[this.cell(x, z)]++;
    const gnd = this.groundAt(x, z);
    let y = gnd + 15 + Math.pow(Math.random(), 2.2) * 1000; // par défaut : surtout près du relief
    this.agl[k] = -1;
    this.age[k] = 0; this.life[k] = this.trail + 4 + Math.random() * 4;
    if (this.slabs.length) { // dans une des couches affichées (tranche de ±40 m)
      const sl = this.slabs[(Math.random() * this.slabs.length) | 0];
      if (sl.agl != null) { this.agl[k] = sl.agl; y = gnd + sl.agl; }
      else y = sl.alt + (Math.random() - 0.5) * 80;
      if (y < gnd + 12) { this.life[k] = 0.05; y = -1e5; } // couche sous le relief : on réessaiera
    }
    this.p[k * 3] = x; this.p[k * 3 + 1] = y; this.p[k * 3 + 2] = z;
    for (let i = 0; i < M; i++) this.h.set([x, y, z], (k * M + i) * 3); // traînée de longueur nulle au départ
    this.hHead[k] = 0; this.hT[k] = 0;
  }
  cell(x, z) {
    const G = this.G, R = this.radius;
    const i = Math.min(G - 1, Math.max(0, Math.floor((x - this.center.x + R) / (2 * R) * G)));
    const j = Math.min(G - 1, Math.max(0, Math.floor((z - this.center.z + R) / (2 * R) * G)));
    return j * G + i;
  }
  update(dt, t) {
    if (!this.lines.visible) return;
    dt = Math.min(dt, 0.05);
    // accélération visuelle proportionnelle au zoom, pour rester lisible de loin
    const zoom = Math.min(5, Math.max(1, this.radius / 2000));
    const SPEED = 30 * zoom, REC = this.trail / M;
    // occupation de la grille (têtes de traînées) ; moyenne par case du disque
    this.occ.fill(0);
    for (let k = 0; k < this.n; k++) this.occ[this.cell(this.p[k * 3], this.p[k * 3 + 2])]++;
    const crowd = 2.5 * this.n / (this.G * this.G * 0.785);
    const { p, h, pos, oth, col, wid, tmp, c } = this;
    const { xmin, xmax, zmin, zmax } = this.bounds;
    const r2 = (this.radius * 1.4) ** 2, P = M + 1;
    const pt = [0, 0, 0];
    for (let k = 0; k < this.n; k++) {
      let x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2];
      const [lx, ly] = this.toL93(x, z);
      this.field.sample(lx, ly, y, t, tmp);
      const u = tmp[0], v = tmp[1];
      x += u * dt * SPEED; z -= v * dt * SPEED;
      const gnd = this.groundAt(x, z);
      if (this.agl[k] >= 0) y = gnd + this.agl[k];
      else if (y > -1e4 && y < gnd + 12) y = gnd + 12; // le vent glisse le long du relief
      this.age[k] += dt;
      // case trop chargée (convergence) : la traînée s'éteint en fondu et renaîtra dans un coin vide
      if (this.age[k] > this.trail && this.life[k] - this.age[k] > 0.8 && this.occ[this.cell(x, z)] > crowd) this.life[k] = this.age[k] + 0.8;
      if (this.age[k] > this.life[k] || x < xmin || x > xmax || z < zmin || z > zmax ||
        (x - this.center.x) ** 2 + (z - this.center.z) ** 2 > r2) {
        this.spawn(k); x = p[k * 3]; y = p[k * 3 + 1]; z = p[k * 3 + 2];
      } else {
        // enregistre un point d'historique à intervalle régulier
        this.hT[k] += dt;
        if (this.hT[k] >= REC) {
          this.hT[k] = 0;
          this.hHead[k] = (this.hHead[k] + 1) % M;
          h.set([x, y, z], (k * M + this.hHead[k]) * 3);
        }
      }
      p[k * 3] = x; p[k * 3 + 1] = y; p[k * 3 + 2] = z;
      const kmh = Math.hypot(u, v) * 3.6;
      this.kmh[k] = this.kmh[k] * 0.9 + kmh * 0.1;
      const f = this.age[k] / this.life[k];
      // fondu entrée/sortie, plus discret en air calme, et estompé loin du point regardé
      const dc = Math.sqrt((x - this.center.x) ** 2 + (z - this.center.z) ** 2) / this.radius;
      const alpha = (y > -1e4) * Math.max(0, Math.min(1, this.age[k] / 0.8, (this.life[k] - this.age[k]) / 0.8)) *
        (0.25 + 0.75 * Math.min(1, kmh / 10)) * Math.max(0, Math.min(1, 1.3 - dc));
      windColor(this.kmh[k], c);
      const w0 = (3.5 + Math.min(1, this.kmh[k] / 35) * 4.5) * this.brush[k] * (this.boost || 1); // plus fort = plus épais
      // points du ruban : 0 = tête, puis l'historique du plus récent au plus ancien
      const getP = (i, out) => {
        if (i === 0) { out[0] = x; out[1] = y; out[2] = z; return out; }
        const o = (k * M + ((this.hHead[k] - (i - 1) + M) % M)) * 3;
        out[0] = h[o]; out[1] = h[o + 1]; out[2] = h[o + 2]; return out;
      };
      const nx = [0, 0, 0];
      for (let i = 0; i < P; i++) {
        getP(i, pt);
        if (i < M) getP(i + 1, nx); else getP(i - 1, nx);
        const vtx = (k * P + i) * 2;
        const q = i / M, a = Math.min(0.92, alpha * (this.boost || 1) * Math.pow(1 - q, 1.6)), w = w0 * Math.pow(1 - q, 0.8) * (0.75 + 0.25 * Math.min(1, q * 6)); // tête arrondie, corps plein, queue effilée
        for (let sd = 0; sd < 2; sd++) {
          const o3 = (vtx + sd) * 3, o4 = (vtx + sd) * 4;
          pos[o3] = pt[0]; pos[o3 + 1] = pt[1]; pos[o3 + 2] = pt[2];
          oth[o3] = nx[0]; oth[o3 + 1] = nx[1]; oth[o3 + 2] = nx[2];
          col[o4] = c.r; col[o4 + 1] = c.g; col[o4 + 2] = c.b; col[o4 + 3] = a;
          wid[vtx + sd] = w;
        }
      }
    }
    const at = this.lines.geometry.attributes;
    for (const a of ['position', 'aOther', 'aColor', 'aWidth']) at[a].needsUpdate = true;
  }
}

// Couches de vent : flèches (taille et couleur selon la force) + nappe colorée par couche.
// Une couche est soit à altitude fixe { alt }, soit à hauteur constante au-dessus du sol { agl } (posée sur le relief).
// Deux jeux de couches : hauteur au-dessus du sol (suivent le relief) ou altitude au-dessus de la mer (plans).
export const WIND_LAYERS = [
  { id: 'h50', mode: 'agl', name: 'Sol +50 m', agl: 50 },
  { id: 'h150', mode: 'agl', name: 'Sol +150 m', agl: 150 },
  { id: 'h300', mode: 'agl', name: 'Sol +300 m', agl: 300, def: true },
  { id: 'h600', mode: 'agl', name: 'Sol +600 m', agl: 600 },
  { id: 'h1000', mode: 'agl', name: 'Sol +1000 m', agl: 1000 },
  { id: 'a900', mode: 'alt', name: '900 m', alt: 900 },
  { id: 'a1200', mode: 'alt', name: '1 200 m', alt: 1200 },
  { id: 'a1500', mode: 'alt', name: '1 500 m', alt: 1500, def: true },
  { id: 'a2000', mode: 'alt', name: '2 000 m', alt: 2000 },
  { id: 'a2500', mode: 'alt', name: '2 500 m', alt: 2500 },
];

function arrowGeometry() {
  // flèche unitaire le long de +x (longueur 1, largeur 1), épaisseur 1 vers le haut
  const sh = new THREE.Shape();
  sh.moveTo(-0.5, -0.13); sh.lineTo(0.12, -0.13); sh.lineTo(0.12, -0.5); sh.lineTo(0.5, 0);
  sh.lineTo(0.12, 0.5); sh.lineTo(0.12, 0.13); sh.lineTo(-0.5, 0.13); sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth: 1, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  return g;
}

export class WindLayers {
  constructor(field, { parent, groundAt, toL93, bounds }, spacing = 1000) {
    Object.assign(this, { field, groundAt, toL93, bounds });
    const { xmin, xmax, zmin, zmax } = bounds;
    this.pts = [];
    for (let z = zmin + spacing / 2; z < zmax; z += spacing) for (let x = xmin + spacing / 2; x < xmax; x += spacing) {
      this.pts.push([x, z, groundAt(x, z)]);
    }
    this.group = new THREE.Group();
    parent.add(this.group);
    const geo = arrowGeometry();
    const inkGeo = arrowGeometry().scale(1.12, 1, 1.12).translate(0, -2 / 14, 0); // (épaisseur des flèches : 14 m)
    const TW = 68, TH = 70; // nappe : un texel tous les 500 m
    this.TW = TW; this.TH = TH;
    this.layers = WIND_LAYERS.map((L) => {
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92, fog: false, toneMapped: false }), this.pts.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, new THREE.Color());
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      // contour d'encre : la même flèche, un peu plus grande et juste en dessous
      const ink = new THREE.InstancedMesh(inkGeo, new THREE.MeshBasicMaterial({ color: '#14202e', transparent: true, opacity: 0.5, fog: false, toneMapped: false, depthWrite: false }), this.pts.length);
      ink.instanceMatrix = mesh.instanceMatrix; ink.frustumCulled = false; ink.renderOrder = 3.9;
      mesh.userData.ink = ink;
      this.group.add(ink, mesh);
      let sheet = null;
      if (L.alt != null) {
        const data = new Uint8Array(TW * TH * 4);
        const tex = new THREE.DataTexture(data, TW, TH);
        tex.magFilter = tex.minFilter = THREE.LinearFilter;
        tex.colorSpace = THREE.SRGBColorSpace;
        const pg = new THREE.PlaneGeometry(xmax - xmin, zmax - zmin);
        pg.rotateX(-Math.PI / 2);
        sheet = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false }));
        sheet.position.set((xmin + xmax) / 2, L.alt, (zmin + zmax) / 2);
        sheet.renderOrder = 3;
        this.group.add(sheet);
      }
      return { ...L, mesh, sheet, on: L.mode === 'agl' && L.def };
    });
    this.sheets = false;
    this.arrows = false;
    this.lastT = null;
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.sc = new THREE.Vector3();
    this.c = new THREE.Color(); this.tmp = [0, 0]; this.up = new THREE.Vector3(0, 1, 0);
  }
  set visible(v) { this.group.visible = v; }
  get visible() { return this.group.visible; }
  setLayer(id, on) { const L = this.layers.find((l) => l.id === id); if (L) { L.on = on; this.lastT = null; } }
  setMode(mode) { // passe d'un jeu de couches à l'autre, avec les couches par défaut du nouveau jeu
    for (const L of this.layers) L.on = L.mode === mode && !!L.def;
    this.lastT = null;
  }
  setSheets(on) { this.sheets = on; this.lastT = null; }
  setArrows(on) { this.arrows = on; this.lastT = null; }
  slabs() { return this.layers.filter((l) => l.on).map((l) => (l.agl != null ? { agl: l.agl } : { alt: l.alt })); }
  update(t) {
    if (!this.group.visible || (this.lastT !== null && Math.abs(t - this.lastT) < 0.04)) return;
    this.lastT = t;
    const { m, q, v, sc, c, tmp, up } = this;
    for (const L of this.layers) {
      L.mesh.visible = L.mesh.userData.ink.visible = L.on && this.arrows;
      if (L.sheet) L.sheet.visible = L.on && this.sheets;
      if (!L.on || (!this.arrows && !this.sheets)) continue;
      this.pts.forEach(([x, z, gnd], n) => {
        const y = L.agl != null ? gnd + L.agl : L.alt;
        let s = 0, ang = 0;
        if (y >= gnd + 20) {
          const [lx, ly] = this.toL93(x, z);
          this.field.sample(lx, ly, y, t, tmp);
          s = Math.hypot(tmp[0], tmp[1]) * 3.6;
          ang = Math.atan2(tmp[1], tmp[0]);
        }
        if (s < 1) sc.set(0, 0, 0);
        else sc.set(Math.min(900, 180 + 26 * s), 14, Math.min(380, 70 + 9 * s)); // plus fort = plus long et plus large
        q.setFromAxisAngle(up, ang);
        v.set(x, y + 8, z);
        m.compose(v, q, sc);
        L.mesh.setMatrixAt(n, m);
        L.mesh.setColorAt(n, windColor(s, c));
      });
      L.mesh.instanceMatrix.needsUpdate = true;
      L.mesh.instanceColor.needsUpdate = true;
      if (L.sheet && this.sheets) {
        const tex = L.sheet.material.map, d = tex.image.data;
        const { xmin, xmax, zmin, zmax } = this.bounds;
        for (let r = 0; r < this.TH; r++) for (let col = 0; col < this.TW; col++) {
          const x = xmin + (col + 0.5) * (xmax - xmin) / this.TW, z = zmax - (r + 0.5) * (zmax - zmin) / this.TH;
          const [lx, ly] = this.toL93(x, z);
          this.field.sample(lx, ly, L.alt, t, tmp);
          const kmh = Math.hypot(tmp[0], tmp[1]) * 3.6;
          windColor(kmh, c);
          const o = (r * this.TW + col) * 4;
          c.convertLinearToSRGB();
          d[o] = c.r * 255; d[o + 1] = c.g * 255; d[o + 2] = c.b * 255;
          d[o + 3] = 255 * (0.08 + 0.20 * Math.min(1, kmh / 30)); // ≤ 0,28 : le blanc ne doit pas faire brume
        }
        tex.needsUpdate = true;
      }
    }
  }
}
