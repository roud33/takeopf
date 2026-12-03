// Nuages AROME en 3D : nébulosité par niveau (clouds.u8, préparé par scripts/fetch-wind.mjs) rendue en volume
// par lancer de rayons. La nébulosité (0–100 %) fixe la part du ciel couverte ; un bruit 3D (déplacé par le vent)
// découpe les nuages à l'intérieur de chaque maille AROME. Le relief arrête les rayons (mer de nuages dans les vallées).
import * as THREE from 'three';

export const CLOUD_LAYERS = [ // étages météo classiques
  { id: 'low', name: 'Bas', range: [0, 2000] },
  { id: 'mid', name: 'Moyens', range: [2000, 6000] },
  { id: 'high', name: 'Hauts (voile)', range: [6000, 13000] },
];

// Lecture de la nébulosité au point Lambert 93 (x, y), altitude z, heure fractionnaire t → 0..1
export function addClouds(field, data) {
  const { gx, gy, x0, y0, dx, clouds: { z0, dz, nz } } = field.meta, NT = field.NT;
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  field.clouds = { data, z0, dz, nz };
  field.cloudAt = (x, y, z, t) => {
    const fi = cl((x - x0) / dx, 0, gx - 1.0001), fj = cl((y0 - y) / dx, 0, gy - 1.0001);
    const fz = cl((z - z0) / dz, 0, nz - 1.0001), ft = cl(t, 0, NT - 1.0001);
    const i = fi | 0, j = fj | 0, l = fz | 0, k = ft | 0, a = fi - i, b = fj - j, c = fz - l, e = ft - k;
    let s = 0;
    for (let dt = 0; dt < 2; dt++) for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const w = (dt ? e : 1 - e) * (dk ? c : 1 - c) * (dj ? b : 1 - b) * (di ? a : 1 - a);
      if (w) s += w * data[(((k + dt) * nz + l + dk) * gy + j + dj) * gx + i + di];
    }
    return s / 100;
  };
  // couches nuageuses au-dessus d'un point : [{ base, top, max }] (nébulosité > seuil)
  field.cloudLayersAt = (x, y, t, ground = 0, thr = 0.15) => {
    const out = []; let cur = null;
    for (let z = Math.max(z0, Math.ceil(ground / dz) * dz); z <= z0 + (nz - 1) * dz; z += dz) {
      const c = field.cloudAt(x, y, z, t);
      if (c >= thr) { if (!cur) cur = { base: z, top: z, max: c }; cur.top = z; cur.max = Math.max(cur.max, c); }
      else if (cur) { out.push(cur); cur = null; }
    }
    if (cur) out.push(cur);
    return out;
  };
}

// Bruit 3D périodique (64³) façon « Perlin-Worley », redistribué en valeurs uniformes 0..1 :
// un seuil à (1 − nébulosité) couvre alors exactement cette part du ciel.
function makeNoise(N = 64) {
  const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  const val = new Float32Array(N * N * N);
  // bruit de valeur lissé, plusieurs octaves
  const lattice = (period) => {
    const g = new Float32Array(period ** 3).map(() => rnd());
    return (x, y, z) => {
      const fx = x * period / N, fy = y * period / N, fz = z * period / N;
      const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
      const s = (t) => t * t * (3 - 2 * t), u = s(fx - i), v = s(fy - j), w = s(fz - k);
      const G = (a, b, c) => g[((c % period) * period + (b % period)) * period + (a % period)];
      const l = (a, b, t) => a + (b - a) * t;
      return l(l(l(G(i, j, k), G(i + 1, j, k), u), l(G(i, j + 1, k), G(i + 1, j + 1, k), u), v),
        l(l(G(i, j, k + 1), G(i + 1, j, k + 1), u), l(G(i, j + 1, k + 1), G(i + 1, j + 1, k + 1), u), v), w);
    };
  };
  // Worley (distance au point le plus proche), inversé : boules de chou-fleur
  const worley = (cells) => {
    const pts = new Float32Array(cells ** 3 * 3).map(() => rnd());
    const cs = N / cells;
    return (x, y, z) => {
      const ci = Math.floor(x / cs), cj = Math.floor(y / cs), ck = Math.floor(z / cs);
      let best = 9;
      for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const ii = ci + a, jj = cj + b, kk = ck + c;
        const q = ((((kk % cells) + cells) % cells * cells + ((jj % cells) + cells) % cells) * cells + ((ii % cells) + cells) % cells) * 3;
        const px = (ii + pts[q]) * cs, py = (jj + pts[q + 1]) * cs, pz = (kk + pts[q + 2]) * cs;
        const d = Math.hypot(px - x, py - y, pz - z) / cs;
        if (d < best) best = d;
      }
      return 1 - Math.min(1, best);
    };
  };
  const v4 = lattice(4), v8 = lattice(8), v16 = lattice(16), w4 = worley(4), w8 = worley(8), w16 = worley(16);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const perlin = v4(x, y, z) * 0.55 + v8(x, y, z) * 0.3 + v16(x, y, z) * 0.15;
    const wor = w4(x, y, z) * 0.6 + w8(x, y, z) * 0.28 + w16(x, y, z) * 0.12;
    val[(z * N + y) * N + x] = perlin * 0.45 + wor * 0.55;
  }
  // redistribution uniforme (rang)
  const order = Array.from(val.keys()).sort((a, b) => val[a] - val[b]);
  const out = new Uint8Array(N * N * N);
  order.forEach((idx, r) => { out[idx] = Math.round(r / (order.length - 1) * 255); });
  const tex = new THREE.Data3DTexture(out, N, N, N);
  tex.format = THREE.RedFormat; tex.type = THREE.UnsignedByteType;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1; tex.needsUpdate = true;
  return tex;
}

const VERT = /* glsl */`
uniform vec3 uBox;
varying vec3 vLocal;
void main() {
  vLocal = position * uBox + vec3(0.0, uBox.y * 0.5, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vLocal, 1.0);
}`;

const FRAG = /* glsl */`
precision highp float;
precision highp sampler3D;
uniform sampler3D uCov, uNoise;
uniform sampler2D uHeight, uTherm;
uniform vec3 uCam, uBox, uSun, uDrift, uLayers, uFogColor;
uniform vec2 uGridO, uGridN;
uniform float uGridDx, uZ0, uDZ, uNZ, uNT, uT0, uT1, uTf, uOpacity, uFogNear, uFogFar, uExag, uShowC, uShowT, uNearFade, uNearIn;
varying vec3 vLocal;

float layerMask(float z) {
  return mix(mix(uLayers.x, uLayers.y, smoothstep(1850.0, 2150.0, z)), uLayers.z, smoothstep(5800.0, 6200.0, z));
}
float cover(vec3 p) {
  // heures rangées côte à côte en largeur : [heure × colonne, ligne, niveau]
  vec2 g = clamp((p.xz - uGridO) / uGridDx, vec2(0.0), uGridN - 1.0) + 0.5;
  float v = g.y / uGridN.y, w = (clamp((p.y - uZ0) / uDZ, 0.0, uNZ - 1.0) + 0.5) / uNZ, W = uGridN.x * uNT;
  float a = texture(uCov, vec3((uT0 * uGridN.x + g.x) / W, v, w)).r;
  float b = texture(uCov, vec3((uT1 * uGridN.x + g.x) / W, v, w)).r;
  // estompé sur les 2 derniers km de la zone : pas de mur de nuage coupé net au bord
  vec2 e = min(p.xz + uBox.xz * 0.5, uBox.xz * 0.5 - p.xz);
  float edge = smoothstep(0.0, 2000.0, min(e.x, e.y));
  return mix(a, b, uTf) * layerMask(p.y) * edge;
}
// plafond thermique absolu (m) au point, interpolé entre les deux heures
float thermCeil(vec3 p) {
  vec2 g = clamp((p.xz - uGridO) / uGridDx, vec2(0.0), uGridN - 1.0) + 0.5;
  float W = uGridN.x * uNT, v = g.y / uGridN.y;
  return mix(texture(uTherm, vec2((uT0 * uGridN.x + g.x) / W, v)).r, texture(uTherm, vec2((uT1 * uGridN.x + g.x) / W, v)).r, uTf);
}
// densité 0..1 : le bruit uniforme découpe une part « c » de l'espace
float density(vec3 p, float c, float dist) {
  // au loin, la petite échelle du bruit est plus fine qu'un pixel (scintillement) : on la remplace par sa moyenne
  float far = smoothstep(8000.0, 22000.0, dist);
  float hi = smoothstep(5500.0, 6500.0, p.y);
  vec3 q = p + uDrift * (1.0 + hi);
  vec3 sc = mix(vec3(1.0 / 5200.0, 1.0 / 1500.0, 1.0 / 5200.0), vec3(1.0 / 14000.0, 1.0 / 700.0, 1.0 / 9000.0), hi);
  float n = texture(uNoise, q * sc).r * 0.78 + mix(texture(uNoise, q * sc * 3.7 + 0.31).r, 0.5, far) * 0.22;
  float thr = 1.0 - c;
  // densité variable dans le nuage : bosses sur le dessus des couches et ombres internes
  float body = smoothstep(thr, thr + 0.12 + 0.1 * (1.0 - c), n) * smoothstep(0.03, 0.12, c);
  float top = smoothstep(0.0, 0.35, cover(p + vec3(0.0, 120.0, 0.0)) + n * 0.5 - 0.3);
  return body * (0.3 + 0.7 * n) * mix(n * 1.2, 1.0, top);
}
float sigmaAt(float z) { return mix(0.010, 0.0009, smoothstep(5500.0, 6500.0, z)) * uOpacity; } // extinction /m
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec3 ro = uCam, rd = normalize(vLocal - uCam);
  vec3 bmin = vec3(-uBox.x * 0.5, 0.0, -uBox.z * 0.5), bmax = vec3(uBox.x * 0.5, uBox.y, uBox.z * 0.5);
  vec3 inv = 1.0 / rd, ta = (bmin - ro) * inv, tb = (bmax - ro) * inv, tmn = min(ta, tb), tmx = max(ta, tb);
  float tn = max(max(tmn.x, tmn.y), max(tmn.z, 0.0)), tf = min(min(tmx.x, tmx.y), tmx.z);
  if (tf <= tn) discard;
  // caméra dans un nuage : on l'efface jusqu'au point regardé (sinon, seulement tout près)
  float nearF = uShowC > 0.5 && cover(ro) >= 0.03 ? uNearIn : uNearFade;
  float T = 1.0, tHit = -1.0, lastBig = 0.0, lastStep = 0.0;
  float fineStep = 25.0;
  bool wasEmpty = true, nearGround = false;
  vec3 C = vec3(0.0);
  // départ décalé au hasard d'une fraction de pas (proportionnelle au pas) : pas de bandes régulières
  float t = tn + hash(gl_FragCoord.xy) * 160.0 * (1.0 + tn / 10000.0);
  for (int i = 0; i < 140; i++) {
    if (t > tf || T < 0.03) break;
    vec3 p = ro + rd * t;
    float hg = texture(uHeight, (p.xz + uBox.xz * 0.5) / uBox.xz).r;
    if (p.y < hg) { // le relief cache la suite ; mais d'abord on revient finir le dernier pas à pas fins
      if (!nearGround && lastStep > 30.0) { t -= lastStep; fineStep = lastStep * 0.25; nearGround = true; continue; }
      break;
    }
    float c = uShowC > 0.5 ? cover(p) : 0.0;
    // thermiques : couche jaune entre le sol et le plafond (là où il dépasse le relief d'au moins 80 m)
    float tc = uShowT > 0.5 ? thermCeil(p) : -1e9;
    bool inT = p.y < tc && tc - hg > 80.0;
    bool occ = c >= 0.03 || inT;
    float grow = 1.0 + t / 10000.0;
    // en entrant dans une zone nuageuse après un grand pas vide : on recule et on repart à pas fin
    if (occ && wasEmpty && t - lastBig > tn) { t -= lastBig * 0.85; wasEmpty = false; continue; }
    wasEmpty = !occ;
    float st = nearGround ? fineStep : !occ ? 220.0 * grow : min(60.0 * grow, 110.0); // dans le nuage : pas fin même au loin
    lastStep = st;
    lastBig = !occ ? st : 0.0;
    if (inT) {
      float top = 1.0 - smoothstep(0.0, 70.0, tc - p.y); // « couvercle » marqué juste sous le plafond
      float sig = (0.00018 + 0.004 * top) * smoothstep(80.0, 250.0, tc - hg);
      float a = 1.0 - exp(-sig * st);
      // jaune saturé et pas trop clair (le rendu final éclaircit les couleurs)
      C += T * a * mix(vec3(0.62, 0.38, 0.0), vec3(0.85, 0.6, 0.05), top);
      if (tHit < 0.0) tHit = t;
      T *= 1.0 - a;
    }
    if (c >= 0.03) {
      float d = density(p, c, t);
      if (d > 0.001) {
        // ombre propre : quelques pas vers le soleil
        float od = 0.0;
        for (int k = 1; k <= 3; k++) {
          vec3 q = p + uSun * (float(k) * float(k) * 60.0);
          float cq = cover(q);
          od += cq * 0.6 * float(2 * k - 1) * 60.0 * sigmaAt(q.y); // couverture seule : moins cher que la densité complète
        }
        float lit = exp(-od);
        // près de la caméra le nuage s'efface : on ne se retrouve jamais « dedans »
        float sigma = d * sigmaAt(p.y) * smoothstep(nearF * 0.25, nearF, t);
        float a = 1.0 - exp(-sigma * st);
        // style dessin animé : deux tons francs, faces au soleil blanc crème, ombres lavande (plus soutenues sous une couche épaisse)
        float under = smoothstep(0.15, 0.7, cover(p + vec3(0.0, 250.0, 0.0)));
        vec3 shadowC = mix(vec3(0.62, 0.66, 0.86), vec3(0.46, 0.50, 0.72), under);
        vec3 col = mix(shadowC, vec3(1.04, 1.0, 0.93), smoothstep(0.5, 0.62, lit));
        C += T * a * col;
        if (tHit < 0.0) tHit = t;
        T *= 1.0 - a;
      }
    }
    t += st;
  }
  float alpha = 1.0 - T;
  if (alpha < 0.004) discard;
  // brume lointaine, comme le relief
  float dist = tHit < 0.0 ? tn : tHit;
  vec3 hp = (ro + rd * dist); hp.y *= uExag;
  float f = smoothstep(uFogNear, uFogFar, length(hp - ro * vec3(1.0, uExag, 1.0)));
  C = mix(C, uFogColor * alpha, f);
  gl_FragColor = vec4(C, alpha);
}`;

// Composition : l'image des nuages (basse résolution) est étirée sur l'écran
const COMP_FRAG = /* glsl */`
uniform sampler2D tClouds;
uniform float uMaxAlpha;
varying vec2 vUv;
void main() {
  // léger flou (5 points) : lisse le grain du calcul à basse résolution
  vec2 px = 1.0 / vec2(textureSize(tClouds, 0));
  vec4 c = texture2D(tClouds, vUv) * 0.36
    + (texture2D(tClouds, vUv + px * vec2(1.2, 0.6)) + texture2D(tClouds, vUv + px * vec2(-1.2, -0.6))
    + texture2D(tClouds, vUv + px * vec2(-0.6, 1.2)) + texture2D(tClouds, vUv + px * vec2(0.6, -1.2))) * 0.16;
  if (c.a < 0.003) discard;
  // style dessin animé : bords nets (aplat), liseré d'encre bleutée sur le contour, voile léger autour
  float A = c.a, solid = smoothstep(0.14, 0.24, A);
  float ink = smoothstep(0.10, 0.17, A) * (1.0 - smoothstep(0.19, 0.30, A));
  vec3 rgb = c.rgb / c.a;
  rgb = mix(rgb, vec3(0.30, 0.34, 0.52), ink * 0.45);
  gl_FragColor = vec4(rgb, 1.0);
  #include <colorspace_fragment>
  float a = max(solid * 0.86, A * 0.35) * uMaxAlpha / 0.65; // presque opaque, mais on devine le relief à travers
  a = min(a, 0.95);
  gl_FragColor = vec4(gl_FragColor.rgb * a, a);
}`;

export class CloudVolume {
  // dem : altitudes (nx × ny, ligne 0 = nord) ; WM, HM : taille de la zone (m) ; centre de la zone = origine
  constructor(field, { parent, dem, nx, ny, WM, HM, toL93, fog }) {
    Object.assign(this, { field, parent, WM, HM, toL93 });
    // relief réduit ×4 pour arrêter les rayons
    const f = 4, hw = Math.floor(nx / f), hh = Math.floor(ny / f), hd = new Uint16Array(hw * hh);
    for (let j = 0; j < hh; j++) for (let i = 0; i < hw; i++) {
      let m = 0; for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) m += dem[(j * f + b) * nx + i * f + a];
      hd[j * hw + i] = THREE.DataUtils.toHalfFloat(m / (f * f));
    }
    const ht = new THREE.DataTexture(hd, hw, hh, THREE.RedFormat, THREE.HalfFloatType);
    ht.minFilter = ht.magFilter = THREE.LinearFilter; ht.needsUpdate = true;
    this.uniforms = {
      uCov: { value: null }, uNoise: { value: makeNoise() }, uHeight: { value: ht },
      uCam: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(WM, 1000, HM) },
      uSun: { value: new THREE.Vector3(-0.55, 0.62, 0.55).normalize() }, uDrift: { value: new THREE.Vector3() },
      uLayers: { value: new THREE.Vector3(1, 1, 1) }, uFogColor: { value: fog.color.clone() },
      uFogNear: { value: fog.near }, uFogFar: { value: fog.far }, uExag: { value: 1 },
      uGridO: { value: new THREE.Vector2() }, uGridN: { value: new THREE.Vector2() },
      uGridDx: { value: 0 }, uZ0: { value: 0 }, uDZ: { value: 1 }, uNZ: { value: 1 }, uNT: { value: 1 },
      uT0: { value: 0 }, uT1: { value: 0 }, uTf: { value: 0 }, uOpacity: { value: 1 },
      uTherm: { value: null }, uShowC: { value: 1 }, uShowT: { value: 0 }, uNearFade: { value: 1500 }, uNearIn: { value: 3000 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false;
    this.scene = new THREE.Scene(); this.scene.add(this.mesh); // rendu à part, en basse résolution (voir render)
    this.rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { tClouds: { value: this.rt.texture }, uMaxAlpha: { value: 0.65 } }, fragmentShader: COMP_FRAG,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      transparent: true, depthTest: false, depthWrite: false, toneMapped: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }));
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad);
    this.resScale = 0.5; // fraction de la taille de l'écran (en pixels CSS) : les nuages sont flous, ça ne se voit pas
    this.layers = { low: true, mid: true, high: true };
    this._v = new THREE.Vector3(); this._w = [0, 0];
    this.setField(field);
  }
  // prévision affichée (à l'ouverture, et quand on change de modèle météo)
  setField(field) {
    this.field = field;
    const { gx, gy, x0, y0, dx } = field.meta, { data, z0, dz, nz } = field.clouds, NT = field.NT, U = this.uniforms;
    const W = gx * NT, buf = new Uint8Array(data.length);
    for (let t = 0; t < NT; t++) for (let z = 0; z < nz; z++) for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++)
      buf[(z * gy + j) * W + t * gx + i] = Math.round(data[((t * nz + z) * gy + j) * gx + i] * 2.55);
    const cov = new THREE.Data3DTexture(buf, W, gy, nz);
    cov.format = THREE.RedFormat; cov.type = THREE.UnsignedByteType;
    cov.minFilter = cov.magFilter = THREE.LinearFilter;
    cov.wrapS = cov.wrapT = cov.wrapR = THREE.ClampToEdgeWrapping;
    cov.unpackAlignment = 1; cov.needsUpdate = true;
    // altitude du plus haut nuage par heure (pour serrer la boîte)
    this.tops = new Float32Array(NT);
    for (let t = 0; t < NT; t++) for (let z = nz - 1; z >= 0; z--) {
      let any = false;
      for (let p = 0; p < gx * gy && !any; p++) any = data[(t * nz + z) * gx * gy + p] >= 3;
      if (any) { this.tops[t] = z0 + z * dz + 300; break; }
    }
    // origine de la grille du modèle dans le repère monde (centre de zone)
    const { WM, HM, toL93 } = this, AXmin = toL93(-WM / 2, 0)[0], AYmax = toL93(0, -HM / 2)[1];
    U.uCov.value?.dispose(); U.uTherm.value?.dispose();
    U.uCov.value = cov; U.uTherm.value = this.thermTex();
    U.uGridO.value.set(x0 - AXmin - WM / 2, AYmax - y0 - HM / 2); U.uGridN.value.set(gx, gy);
    U.uGridDx.value = dx; U.uZ0.value = z0; U.uDZ.value = dz; U.uNZ.value = nz; U.uNT.value = NT;
  }
  // plafonds thermiques : texture (heures côte à côte), et plafond le plus haut par heure
  thermTex() {
    const f = this.field, { gx, gy } = f.meta, NT = f.NT, W = gx * NT;
    const d = new Uint16Array(W * gy);
    this.thermTops = new Float32Array(NT);
    if (f.thermCeil) for (let t = 0; t < NT; t++) for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
      const q = (t * gy + j) * gx + i, c = f.thermCeil[q];
      d[j * W + t * gx + i] = THREE.DataUtils.toHalfFloat(c);
      if (f.thermAgl[q] >= 100) this.thermTops[t] = Math.max(this.thermTops[t], c + 100);
    }
    const tex = new THREE.DataTexture(d, W, gy, THREE.RedFormat, THREE.HalfFloatType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
    return tex;
  }
  // nuages et thermiques passent par le même calcul : visible si l'un des deux est affiché
  set showClouds(v) { this.uniforms.uShowC.value = v ? 1 : 0; this.mesh.visible = v || !!this.uniforms.uShowT.value; }
  get showClouds() { return !!this.uniforms.uShowC.value; }
  set showThermals(v) { this.uniforms.uShowT.value = v ? 1 : 0; this.mesh.visible = v || !!this.uniforms.uShowC.value; }
  get showThermals() { return !!this.uniforms.uShowT.value; }
  set visible(v) { this.showClouds = v; }
  get visible() { return this.mesh.visible; }
  setLayer(id, on) {
    this.layers[id] = on;
    this.uniforms.uLayers.value.set(+this.layers.low, +this.layers.mid, +this.layers.high);
  }
  set opacity(v) { this.uniforms.uOpacity.value = v; }
  set maxAlpha(v) { this.quad.material.uniforms.uMaxAlpha.value = v; } // 1 = nuages pleins possibles
  // à appeler après le rendu de la scène principale
  render(renderer, camera) {
    if (!this.mesh.visible) return;
    // résolution adaptative : si l'image met trop de temps, les nuages sont calculés plus petits
    const now = performance.now();
    if (this._last) {
      const dt = now - this._last;
      this._avg = this._avg ? this._avg * 0.95 + dt * 0.05 : dt;
      if (this._avg > 28 && this.resScale > 0.25) { this.resScale = Math.max(0.25, this.resScale - 0.05); this._avg = 20; }
      else if (this._avg < 14 && this.resScale < 0.5) { this.resScale = Math.min(0.5, this.resScale + 0.05); this._avg = 20; }
    }
    this._last = now;
    const w = Math.max(2, Math.round(innerWidth * this.resScale)), h = Math.max(2, Math.round(innerHeight * this.resScale));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
    this.mesh.matrix.copy(this.parent.matrixWorld); this.mesh.matrixWorld.copy(this.parent.matrixWorld);
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear, cc = renderer.getClearAlpha();
    const col = renderer.getClearColor(new THREE.Color());
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0); renderer.clear();
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(prevRT);
    renderer.setClearColor(col, cc);
    renderer.autoClear = false;
    renderer.render(this.quadScene, this.quadCam);
    renderer.autoClear = prevAuto;
  }
  // t : heure fractionnaire ; dt : secondes écoulées (dérive du bruit avec le vent, accéléré)
  update(t, dt, camera, sunDirWorld) {
    if (!this.mesh.visible) return;
    const U = this.uniforms, NT = this.field.NT;
    const tt = Math.min(NT - 1, Math.max(0, t)), t0 = Math.floor(tt), t1 = Math.min(NT - 1, t0 + 1);
    U.uT0.value = t0; U.uT1.value = t1; U.uTf.value = tt - t0;
    const top = Math.max(U.uShowC.value ? Math.max(this.tops[t0], this.tops[t1]) : 0,
      U.uShowT.value ? Math.max(this.thermTops[t0], this.thermTops[t1]) : 0);
    U.uBox.value.y = Math.max(500, top);
    const sy = this.parent.scale.y;
    U.uExag.value = sy;
    U.uCam.value.copy(camera.position); this.parent.worldToLocal(U.uCam.value);
    if (sunDirWorld) U.uSun.value.set(sunDirWorld.x, sunDirWorld.y / sy, sunDirWorld.z).normalize();
    // vent à 1500 m au centre : le bruit dérive avec lui (×40 pour que ça se voie)
    const [x, y] = this.toL93(0, 0), w = this.field.sample(x, y, 1500, tt, this._w);
    U.uDrift.value.x -= w[0] * dt * 40; U.uDrift.value.z += w[1] * dt * 40;
  }
  // Ombre des nuages au sol (gx × gy, 0..1) : épaisseur optique le long du rayon de soleil
  shadowAt(lx, ly, ground, t, sunDirWorld) {
    const s = this._v.copy(sunDirWorld).normalize();
    const kx = s.x / s.y, kz = s.z / s.y;
    let od = 0;
    for (let z = ground + 100; z < 6500; z += 150) {
      const h = z - ground;
      const c = this.field.cloudAt(lx + kx * h, ly - kz * h, z, t) * (z < 2000 ? +this.layers.low : +this.layers.mid);
      od += c * c * 150 * 0.004;
    }
    return 1 - Math.exp(-od);
  }
}
