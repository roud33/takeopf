import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import proj4 from 'proj4';
import { AREA, CELL, VALLEYS, gridZones, REGION, REGIONS } from './area.js';
import { DEFAULT_PARAMS, sectorOf } from './analysis.js';
import { Props } from './props.js';
import { SunFX } from './sunfx.js';
import { loadWind, WindParticles, WindLayers, WIND_LAYERS, ThermalSteps, stepColor, STEP_LEGEND, toMeteo, windColor, WIND_GRADIENT } from './wind.js';
import { CloudVolume, CLOUD_LAYERS } from './clouds.js';
import { massifOutline } from './massif.js';
import { dataBuffer, dataJSON } from './data.js';
import { Airspace } from './airspace.js';
import { WindMast } from './windmast.js';
import { LiftMap, LIFT_BLOCK } from './lift.js';

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs');

const { nx, ny } = AREA;
// téléphone / tablette : mémoire limitée (iOS ferme l'onglet au-delà de quelques centaines de Mo de textures)
const LOWMEM = matchMedia('(pointer: coarse)').matches || matchMedia('(max-width: 760px)').matches;
const WM = AREA.xmax - AREA.xmin, HM = AREA.ymax - AREA.ymin;
// Repère 3D : x = est, y = altitude, z = sud ; origine au centre de la zone.
const worldX = (col) => (col + 0.5) * CELL - WM / 2;
const worldZ = (row) => (row + 0.5) * CELL - HM / 2;
const toLonLat = (wx, wz) => proj4('EPSG:2154', 'EPSG:4326', [AREA.xmin + wx + WM / 2, AREA.ymax - (wz + HM / 2)]);

// ---------------------------------------------------------------- données
const load = (f) => dataBuffer(f).then((b) => { if (!b) throw new Error(f); return b; });
const [demBuf, openBuf, builtBuf] = await Promise.all(['dem.f32', 'open.u8', 'built.u8'].map(load));
const communes = Object.fromEntries(await Promise.all(VALLEYS.filter((v) => v.commune)
  .map(async (v) => [v.id, JSON.parse(new TextDecoder().decode(await load(`zone_${v.id}.json`)))])));
const dem = new Float32Array(demBuf);
// prévision : AROME par défaut ; en Vosges, ICON-D2 ou ECMWF au choix (menu de la barre du temps, retenu par le navigateur)
const MODELS = REGION.id === 'vosges' ? { arome: 'AROME', icon_d2: 'ICON-D2', ecmwf: 'ECMWF' } : null;
const MODEL_KEY = 'takeopf-model';
const wantModel = (() => { try { return MODELS?.[localStorage.getItem(MODEL_KEY)] ? localStorage.getItem(MODEL_KEY) : 'arome'; } catch { return 'arome'; } })();
const wind = (wantModel !== 'arome' && await loadWind(`models/${wantModel}/`)) || await loadWind(); // (optionnelle)
let MODEL_ID = wind?.meta.model ? wantModel : 'arome', MODEL_NAME = MODELS?.[MODEL_ID] || 'AROME';
// position de l'appareil demandée dès le chargement : on démarre sur le déco le plus proche (sinon le site d'accueil)
const GEO = new Promise((res) => {
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 8000, maximumAge: 600000 });
  setTimeout(() => res(null), 10000); // réponse jamais donnée à la demande d'autorisation
});
const placesData = await dataJSON('places.json'); // villes
const sitesData = await dataJSON('sites.json'); // décos / atterros répertoriés
const power = await dataJSON('powerlines.json'); // lignes électriques (optionnel)
const airData = await dataJSON('airspace.json'); // espaces aériens (optionnel)
const groundAt = (wx, wz) => { // altitude bilinéaire au point monde
  const fx = Math.min(nx - 1.001, Math.max(0, (wx + WM / 2) / CELL - 0.5));
  const fz = Math.min(ny - 1.001, Math.max(0, (wz + HM / 2) / CELL - 0.5));
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
  const h = (a, b) => dem[b * nx + a];
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
};

const openArr = new Uint8Array(openBuf);
const openAt = (wx, wz) => { // fraction de terrain ouvert (0 = forêt) au point monde
  const i = Math.min(nx - 1, Math.max(0, Math.floor((wx + WM / 2) / CELL)));
  const j = Math.min(ny - 1, Math.max(0, Math.floor((wz + HM / 2) / CELL)));
  return openArr[j * nx + i] / 255;
};

// ---------------------------------------------------------------- scène
const container = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ antialias: !LOWMEM, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, LOWMEM ? 1.25 : 1.5)); // au-delà, gros coût pour un gain peu visible
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
container.appendChild(renderer.domElement);
// contexte graphique perdu (mémoire saturée) : on libère l'ortho fine et on laisse le navigateur le restaurer
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  for (const m of tiles) { for (const L of Object.keys(m.userData.tex)) m.userData.tex[L].dispose(); m.userData.tex = {}; m.userData.level = -1; }
  orthoHD.on = false;
});
renderer.domElement.addEventListener('webglcontextrestored', () => { orthoHD.on = document.getElementById('lay-photo').checked; updateHires(); });

const labels = new CSS2DRenderer();
labels.setSize(innerWidth, innerHeight);
Object.assign(labels.domElement.style, { position: 'absolute', top: '0', pointerEvents: 'none' });
container.appendChild(labels.domElement);

const scene = new THREE.Scene();
const HORIZON = new THREE.Color('#c9d8e8');
scene.fog = new THREE.Fog(HORIZON, 55000, 160000);

const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 20, 300000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 300;
controls.maxDistance = 130000;
controls.zoomToCursor = true;
// navigation façon carte : clic gauche / un doigt = déplacer ; clic droit (ou Ctrl + clic) = tourner et incliner ;
// molette / pincer = zoom ; deux doigts qui glissent = tourner et incliner
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
controls.screenSpacePanning = false; // on glisse sur le sol, pas dans le plan de l'écran
// Pavé tactile : Option (Alt) + défilement à deux doigts = tourner (horizontal) et incliner (vertical).
// (Maj + défilement est évité : le navigateur échange alors les axes.)
renderer.domElement.addEventListener('wheel', (e) => {
  if (!e.altKey || e.ctrlKey || VIEW2D.on) return; // Ctrl + molette = pincer pour zoomer : on laisse faire
  e.preventDefault(); e.stopImmediatePropagation();
  const off = camera.position.clone().sub(controls.target);
  const sph = new THREE.Spherical().setFromVector3(off);
  const k = e.deltaMode === 1 ? 0.05 : 0.003;
  sph.theta += e.deltaX * k;
  sph.phi = Math.max(0.05, Math.min(controls.maxPolarAngle, sph.phi + e.deltaY * k));
  camera.position.copy(controls.target).add(off.setFromSpherical(sph));
  camera.lookAt(controls.target);
}, { capture: true, passive: false });
// Déplacement avec élan : plus on glisse vite, plus ça va loin (accélération), et au lâcher la carte
// continue sur sa lancée puis ralentit (inertie). Un nouveau clic, la molette ou un vol arrêtent l'élan.
const FLING = { drag: false, pts: [], v: new THREE.Vector3(), last: null, fast: 0 };
{
  const el = renderer.domElement;
  const isPan = (e) => (e.pointerType === 'touch' ? FLING.touches === 1 : e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey);
  FLING.touches = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') FLING.touches++;
    FLING.v.set(0, 0, 0);
    FLING.drag = controls.enabled && isPan(e); FLING.pts = []; FLING.last = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  el.addEventListener('pointermove', (e) => {
    if (!FLING.drag) return;
    const now = performance.now(), L = FLING.last, dt = Math.max(1, now - L.t);
    const sp = Math.hypot(e.clientX - L.x, e.clientY - L.y) / dt; // px/ms
    FLING.fast = FLING.fast * 0.7 + sp * 0.3;
    // accélération : au-delà d'un glissé tranquille, la carte va jusqu'à 3× plus vite
    controls.panSpeed = 1 + Math.min(2, Math.max(0, FLING.fast - 0.6) * 1.5);
    FLING.last = { x: e.clientX, y: e.clientY, t: now };
  });
  const end = (e) => {
    if (e.pointerType === 'touch') FLING.touches = Math.max(0, FLING.touches - 1);
    if (!FLING.drag) return;
    FLING.drag = false; controls.panSpeed = 1;
    // vitesse du point visé sur les 120 dernières ms
    const now = performance.now(), P = FLING.pts.filter((p) => now - p.t < 120);
    if (P.length >= 2 && now - FLING.last.t < 80) {
      const a = P[0], b = P[P.length - 1], dt = (b.t - a.t) / 1000;
      if (dt > 0.01) {
        FLING.v.copy(b.p).sub(a.p).divideScalar(dt).multiplyScalar(1.1);
        // plafond : un lancer ne va pas beaucoup plus loin que la distance de la caméra (zoom)
        const vmax = 2.6 * camera.position.distanceTo(controls.target);
        if (FLING.v.length() > vmax) FLING.v.setLength(vmax);
      }
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('wheel', () => FLING.v.set(0, 0, 0), { passive: true });
}
function updateFling(dt) {
  if (FLING.drag) { // mémorise la position du point visé pendant le glissé
    FLING.pts.push({ t: performance.now(), p: controls.target.clone() });
    if (FLING.pts.length > 30) FLING.pts.shift();
    return;
  }
  if (flight || FLING.v.lengthSq() < 1) { FLING.v.set(0, 0, 0); return; }
  const step = FLING.v.clone().multiplyScalar(dt);
  controls.target.add(step); camera.position.add(step);
  // on reste au-dessus de la zone
  controls.target.x = Math.max(-WM / 2, Math.min(WM / 2, controls.target.x));
  controls.target.z = Math.max(-HM / 2, Math.min(HM / 2, controls.target.z));
  FLING.v.multiplyScalar(Math.exp(-dt * 2.6)); // frottement : la moitié de la vitesse perdue en ~0,27 s
}

// temps (s) pour les animations des shaders : eau qui scintille, nuages peints qui dérivent
const TIME = { value: 0 };
// mode « faces au soleil » : 1 = le relief est coloré selon l'ensoleillement réel à l'heure choisie
const HEAT = { value: 0 };
const TOP = { value: 0 }; // 1 = vue 2D (de dessus) : relief ombré façon carte, sans brume
// ombres portées du relief pour ce soleil (texture sur tout le massif, 1 = à l'ombre), calculées par SunFX
const SUN_SHADOW = { value: new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat) };
SUN_SHADOW.value.needsUpdate = true;
// zone où des maisons en 3D sont posées (le shader y peint le sol au lieu des toits)
const PROPS_AT = { c: { value: new THREE.Vector2() }, r: { value: 0 } };
// routes peintes dans le terrain : une image autour du centre de la vue (redessinée quand on se déplace), posée en x / z
const ROAD_TEX = { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }; ROAD_TEX.value.needsUpdate = true;
const ROAD_B = { value: new THREE.Vector4(0, 0, 1, 0) }; // x0, z0, 1 / taille, allumé
// Ciel : dégradé + nuages peints (cumulus en aplats : sommets blancs, dessous bleutés, bord légèrement cerné)
const sky = new THREE.Mesh(new THREE.SphereGeometry(150000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color('#2f6fb5') }, mid: { value: new THREE.Color('#8fb7dc') }, bot: { value: HORIZON }, uTime: TIME },
  vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform vec3 top, mid, bot; uniform float uTime; varying vec3 vP;
    float hs(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float ns(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hs(i), hs(i + vec2(1, 0)), f.x), mix(hs(i + vec2(0, 1)), hs(i + vec2(1, 1)), f.x), f.y); }
    float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int k = 0; k < ${LOWMEM ? 4 : 5}; k++) { s += a * ns(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
    // densité des nuages dans la direction d (projetée sur un plafond plat)
    float cloud(vec3 d) { vec2 uv = d.xz / (d.y + 0.1) * 1.3 + vec2(uTime * 0.003, uTime * 0.001);
      float n = fbm(uv) + 0.25 * (ns(uv * 0.35) - 0.5);
      return smoothstep(0.56, 0.6, n) * smoothstep(0.015, 0.07, d.y) * (1.0 - smoothstep(0.3, 0.6, d.y)); }
    void main(){ vec3 d = normalize(vP); float h = d.y;
      vec3 c = h < 0.08 ? mix(bot, mid, smoothstep(-0.02, 0.08, h)) : mix(mid, top, smoothstep(0.08, 0.55, h));
      float cv = cloud(d);
      if (cv > 0.0) {
        float above = cloud(normalize(d + vec3(0.0, 0.02, 0.0)));        // nuage au-dessus : on est dans le dessous du nuage
        vec3 cc = mix(vec3(1.0, 0.99, 0.96), vec3(0.74, 0.80, 0.93), smoothstep(0.3, 0.9, above));
        cc *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.5, cv));            // liseré
        c = mix(c, cc, smoothstep(0.0, 0.25, cv));
      }
      gl_FragColor = vec4(c, 1.0); }`,
}));
sky.renderOrder = -1;
scene.add(sky);

scene.add(new THREE.HemisphereLight('#dce9ff', '#4a3d2c', 1.1));
const sun = new THREE.DirectionalLight('#fff1dc', 2.2);
sun.position.set(-0.55, 0.62, 0.55).multiplyScalar(10000); // soleil d'après-midi, sud-ouest
scene.add(sun);

// Tout le contenu géographique dans un groupe : l'exagération du relief = scale.y
const world = new THREE.Group();
scene.add(world);

// ---------------------------------------------------------------- terrain
const overlayCanvas = { W: 1, H: 1, data: new Uint8Array(4) };
const overlayTex = new THREE.DataTexture(overlayCanvas.data, 1, 1);
overlayTex.colorSpace = THREE.SRGBColorSpace;
overlayTex.magFilter = THREE.LinearFilter;
overlayTex.needsUpdate = true;
const overlayUniform = { value: overlayTex };
// ombre des nuages au sol (0 = pas d'ombre), mise à jour selon l'heure
const cloudShadowTex = new THREE.DataTexture(new Uint8Array(1), 1, 1, THREE.RedFormat);
cloudShadowTex.magFilter = cloudShadowTex.minFilter = THREE.LinearFilter; cloudShadowTex.needsUpdate = true;
const cloudShadowUniform = { value: cloudShadowTex };

const texLoader = new THREE.TextureLoader();
const maxAniso = renderer.capabilities.getMaxAnisotropy();

// Terrain découpé en NCX×NCY morceaux (~2,5 km). Texture de base : les grandes orthos (≈11 m/px) ;
// près de la caméra, chaque morceau charge sa propre ortho IGN plus fine (2,5 m, 1,2 m, 0,6 m/px)
// et passe du maillage 50 m au maillage 25 m.
const [NCX, NCY] = REGION.chunks; // multiples de AREA.ortho.tx / ty : un morceau ne chevauche jamais deux tuiles de base
// pas de photo : texture blanche 1 px (la photo n'est chargée qu'à la demande, autour du centre de la vue)
const BLANK = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); BLANK.needsUpdate = true;
const demAt = (i, j) => dem[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
// maillage d'un morceau, un sommet toutes les `step` cellules (bords toujours inclus)
function chunkGeometry(u, step) {
  const { c0, c1, r0, r1, a, b } = u;
  const { tx, ty } = AREA.ortho, tileW = WM / tx, tileH = HM / ty;
  const seq = (s0, s1) => { const o = []; for (let v = s0; v < s1; v += step) o.push(v); o.push(s1); return o; };
  const I = seq(c0, c1), J = seq(r0, r1), cols = I.length, rows = J.length;
  // + une « jupe » qui descend sous chaque bord : cache les fissures entre morceaux de finesse différente
  const edge = [];
  for (let i = 0; i < cols; i++) edge.push(i);
  for (let j = 1; j < rows; j++) edge.push(j * cols + cols - 1);
  for (let i = cols - 2; i >= 0; i--) edge.push((rows - 1) * cols + i);
  for (let j = rows - 2; j >= 0; j--) edge.push(j * cols);
  const NV = cols * rows + edge.length;
  const pos = new Float32Array(NV * 3), nor = new Float32Array(NV * 3);
  const uv = new Float32Array(NV * 2), guv = new Float32Array(NV * 2);
  let p = 0, q = 0;
  for (const j of J) for (const i of I) {
    pos[p] = worldX(i); pos[p + 1] = demAt(i, j); pos[p + 2] = worldZ(j);
    const dx = (demAt(i + 1, j) - demAt(i - 1, j)) / (2 * CELL), dz = (demAt(i, j + 1) - demAt(i, j - 1)) / (2 * CELL);
    const l = Math.hypot(dx, 1, dz);
    nor[p] = -dx / l; nor[p + 1] = 1 / l; nor[p + 2] = -dz / l;
    p += 3;
    const mx = (i + 0.5) * CELL, mz = (j + 0.5) * CELL;
    uv[q] = (mx - a * tileW) / tileW; uv[q + 1] = 1 - (mz - b * tileH) / tileH;
    guv[q] = mx / WM; guv[q + 1] = mz / HM;
    q += 2;
  }
  const depth = 12 * step + 10;
  edge.forEach((k, n) => {
    const o = cols * rows + n;
    pos.set([pos[k * 3], pos[k * 3 + 1] - depth, pos[k * 3 + 2]], o * 3);
    nor.set(nor.subarray(k * 3, k * 3 + 3), o * 3); uv.set(uv.subarray(k * 2, k * 2 + 2), o * 2); guv.set(guv.subarray(k * 2, k * 2 + 2), o * 2);
  });
  const idx = new Uint32Array((cols - 1) * (rows - 1) * 6 + edge.length * 12);
  let t = 0;
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const k = j * cols + i;
    idx[t++] = k; idx[t++] = k + cols; idx[t++] = k + 1;
    idx[t++] = k + 1; idx[t++] = k + cols; idx[t++] = k + cols + 1;
  }
  for (let n = 0; n < edge.length; n++) { // jupe, dans les deux sens
    const a = edge[n], b = edge[(n + 1) % edge.length], sa = cols * rows + n, sb = cols * rows + (n + 1) % edge.length;
    idx[t++] = a; idx[t++] = sa; idx[t++] = b; idx[t++] = b; idx[t++] = sa; idx[t++] = sb;
    idx[t++] = a; idx[t++] = b; idx[t++] = sa; idx[t++] = b; idx[t++] = sb; idx[t++] = sa;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('guv', new THREE.BufferAttribute(guv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}
// ---------------------------------------------------------------- carte maison (style dessin animé japonais)
// Même relief au mètre près. Les couleurs viennent d'une carte des types de sol à 10 m tirée d'OpenStreetMap
// (scripts/fetch-carto.mjs) : prairies, cultures, forêts de feuillus / résineux, rochers, eau, bâti, routes,
// chemins, rivières. Le shader la « peint » : bords irréguliers, prairies en coups de pinceau qui suivent le
// relief, parcelles de cultures, forêts en houppiers ronds éclairés côté soleil, berges claires, toits colorés,
// ombrage en bandes douces (ombres bleutées, lumière chaude), courbes de niveau discrètes.
// De près : une image 10 m par tuile ; au loin : une seule image 40 m pour tout le massif.
const CARTO = { near: {}, NEAR: LOWMEM ? 7000 : 9000, MAX: LOWMEM ? 3 : 4 };
const SUN_L = new THREE.Vector3(-0.55, 0.62, 0.55).normalize();
// palette (sRGB) par type de sol, indices = CLASSES de scripts/fetch-carto.mjs
const PALETTE = {
  0: '#8cc45c', 1: '#8cc45c', 2: '#dcc67c', 3: '#b5b56c', 4: '#c9a868', 5: '#3f7f3c', 6: '#24593f', 7: '#33703d',
  8: '#b3aca2', 9: '#82ab7c', 10: '#f0e9d8', 11: '#4ba6cc', 12: '#ecdcaa', 13: REGION.id === 'basque' ? '#d0584a' : '#dc8466',
  14: '#f6ecd2', 15: '#efe2c2', 16: '#e2cfa2', 17: '#5db5d8', 18: '#8b7f7a', 19: '#4ba6cc', 20: '#dfeedd',
};
const palTex = (() => {
  const d = new Uint8Array(32 * 4), c = new THREE.Color();
  for (const [k, hex] of Object.entries(PALETTE)) { c.set(hex); d.set([c.r * 255, c.g * 255, c.b * 255, 255].map(Math.round), +k * 4); }
  const t = new THREE.DataTexture(d, 32, 1); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t;
})();
// image de types de sol (PNG en niveaux de gris) → texture 1 canal, sans lissage (une valeur = un type)
const pngLoader = new THREE.ImageLoader();
function classTexture(url) {
  return new Promise((ok, ko) => pngLoader.load(url, (img) => {
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
    const px = cx.getImageData(0, 0, img.width, img.height).data, d = new Uint8Array(img.width * img.height);
    for (let k = 0; k < d.length; k++) d[k] = px[k * 4];
    const t = new THREE.DataTexture(d, img.width, img.height, THREE.RedFormat);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.unpackAlignment = 1; t.needsUpdate = true;
    ok(t);
  }, undefined, ko));
}
const cartoLo = await classTexture(`${REGION.dir}/carto_lo.png`).catch(() => null);
const cartoInfo = await dataJSON('carto.json');
const CARTO_GLSL = `
uniform sampler2D uCls, uPal, uLo; uniform vec2 uClsN, uLoN; uniform float uTexM, uNear, uPhotoOn, uTime, uPropR, uHeat, uTop; uniform sampler2D uSunShadow, uRoad; uniform vec4 uRoadB; uniform vec2 uPropC; uniform vec3 uSun;
varying vec3 vSN; varying vec2 vXZ; varying float vAlt; varying vec2 vTuv;
float sHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sHash(i), sHash(i + vec2(1, 0)), f.x), mix(sHash(i + vec2(0, 1)), sHash(i + vec2(1, 1)), f.x), f.y);
}
vec3 sLin(vec3 c) { return pow(c, vec3(2.2)); }
float cls(vec2 p) { return floor(texture2D(uCls, (floor(p) + 0.5) / uClsN).r * 255.0 + 0.5); }
// cellules de Voronoï : distance au 1er et 2e germe, identifiant et décalage du 1er
vec4 cells(vec2 g, out vec2 off) {
  vec2 i = floor(g), f = fract(g); float d1 = 9.0, d2 = 9.0; vec2 id = vec2(0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = i + vec2(x, y), r = vec2(x, y) + vec2(sHash(c), sHash(c + 3.1)) * 0.8 + 0.1 - f; float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; off = r; id = c; } else if (d < d2) d2 = d;
  }
  return vec4(sqrt(d1), sqrt(d2), id);
}
vec3 styled(float shade) {
  vec3 N = normalize(vSN);
  float mpp = length(fwidth(vXZ));                       // mètres par pixel à l'écran
  float n1 = sNoise(vXZ / 260.0), n2 = sNoise(vXZ / 70.0);
  // types de sol : 4 lectures autour d'un point déformé → bords irréguliers et fondus, comme peints
  vec2 p = (uNear > 0.5 ? vec2(vTuv.x, 1.0 - vTuv.y) : vGuv) * uClsN;
  vec2 w = (vec2(sNoise(vXZ / 45.0), sNoise(vXZ / 45.0 + 31.7)) - 0.5) * 22.0 + (vec2(sNoise(vXZ / 11.0), sNoise(vXZ / 11.0 + 5.3)) - 0.5) * 10.0;
  vec2 q = p + w / uTexM;
  vec3 other = vec3(0); float wG = 0.0, wFa = 0.0, wF = 0.0, wC = 0.0, wW = 0.0, wB = 0.0, wR = 0.0;
  vec2 o4[4] = vec2[4](vec2(-0.45, -0.2), vec2(0.2, -0.45), vec2(-0.2, 0.45), vec2(0.45, 0.2));
  // traits fins (chemins, petites routes, ruisseaux, voies ferrées) : semi-transparents sur le fond,
  // estompés au loin ; le fond vient de l'image lointaine (où ces traits n'apparaissent pas)
  float fadeThin = smoothstep(2.0, 5.0, length(fwidth(vXZ))), fadeLane = smoothstep(5.0, 14.0, length(fwidth(vXZ)));
  float under = floor(texture2D(uLo, (floor(vGuv * uLoN) + 0.5) / uLoN).r * 255.0 + 0.5);
  if (under > 13.5 && under < 19.5) under = 0.0;
  float propFade = uPropR > 0.0 ? 1.0 - smoothstep(0.45, 1.0, length(vXZ - uPropC) / uPropR) : 0.0;
  for (int k = 0; k < 4; k++) {
    float c = cls(q + o4[k]), wt = 0.25;
    bool thin = c > 15.5 && c < 18.5, lane = c > 14.5 && c < 15.5;
    if (thin || lane) {
      float keep = thin ? (1.0 - fadeThin) * (c > 16.5 && c < 17.5 ? 0.7 : 0.5) : (1.0 - fadeLane) * 0.85;
      other += 0.25 * keep * texture2D(uPal, vec2((c + 0.5) / 32.0, 0.5)).rgb;
      wR += lane ? 0.25 * keep : 0.0; wW += (c > 16.5 && c < 17.5) ? 0.25 * keep : 0.0;
      wt = 0.25 * (1.0 - keep); c = under;
    }
    bool grass = c < 1.5 || c > 19.5, farm = c > 1.5 && c < 2.5, forest = c > 4.5 && c < 7.5;
    wG += grass ? wt : 0.0; wFa += farm ? wt : 0.0; wF += forest ? wt : 0.0;
    wC += (c > 5.5 && c < 6.5) ? wt : (c > 6.5 && c < 7.5) ? wt * 0.5 : 0.0;
    if (c > 12.5 && c < 13.5 && sHash(floor(vXZ / 10.0) + 0.37) < propFade) c = 10.0; // maisons en 3D posées dessus : sol de village (fondu vers le bord)
    wB += (c > 12.5 && c < 13.5) ? wt : 0.0;
    wR += (c > 13.5 && c < 14.5) ? wt : 0.0;
    bool wat = (c > 10.5 && c < 11.5) || (c > 18.5 && c < 19.5);
    wW += wat ? wt : 0.0;
    if (!grass && !farm && !forest) other += wt * texture2D(uPal, vec2((c + 0.5) / 32.0, 0.5)).rgb;
  }
  float alt = vAlt + (n1 - 0.5) * 220.0;
  float fine = 1.0 - smoothstep(1.5, 6.0, mpp);          // détails visibles seulement de près
  // prairies : vert tendre en bas, chaumes dorés en haut, coups de pinceau le long des courbes de niveau
  vec2 dn = normalize(N.xz + 1e-4), tg = vec2(-dn.y, dn.x);
  float stroke = sNoise(vec2(dot(vXZ, tg) / 34.0, dot(vXZ, dn) / 4.5));
  // grandes taches de foin jaune et de vert-bleu frais, versants sud plus secs (ocre), hautes chaumes dorées et bruyère
  float n3 = sNoise(vXZ / 650.0);
  vec3 grass = sLin(vec3(0.60, 0.74, 0.42));
  grass = mix(grass, sLin(vec3(0.76, 0.76, 0.46)), smoothstep(0.45, 0.75, n3) * 0.6);
  grass = mix(grass, sLin(vec3(0.48, 0.66, 0.50)), smoothstep(0.60, 0.85, n2) * 0.45);
  float sunny = smoothstep(0.10, 0.45, N.z) * smoothstep(0.08, 0.25, 1.0 - N.y);
  grass = mix(grass, sLin(vec3(0.80, 0.72, 0.46)), sunny * 0.35);
  vec3 chaume = mix(sLin(vec3(0.84, 0.75, 0.47)), sLin(vec3(0.66, 0.56, 0.50)), smoothstep(0.55, 0.8, n2) * 0.6);
  grass = mix(grass, chaume, smoothstep(1000.0, 1250.0, alt));
#ifdef BASQUE
  // fougères rousses sur les pentes
  grass = mix(grass, sLin(vec3(0.72, 0.52, 0.32)), smoothstep(0.12, 0.30, 1.0 - N.y) * smoothstep(250.0, 500.0, alt) * smoothstep(0.4, 0.7, n3) * 0.55);
#endif
  grass *= (0.93 + 0.14 * stroke * (1.0 - smoothstep(4.0, 15.0, mpp))) * (0.94 + 0.12 * n1);
  float fl = sHash(floor(vXZ / 3.0));   // quelques fleurs de près (~3 % des cases de 3 m)
  grass = mix(grass, sLin(fl < 0.015 ? vec3(0.97, 0.93, 0.80) : vec3(0.95, 0.80, 0.85)), step(fl * 30.0, 0.9) * fine * 0.5);
  // cultures : parcelles de Voronoï (blé, vert, vert clair, labour), sillons, haies entre parcelles
  vec2 off; vec4 pc = cells(vXZ / 120.0, off); float h = sHash(pc.zw);
  vec3 farm = h < 0.35 ? vec3(0.90, 0.80, 0.46) : h < 0.50 ? vec3(0.62, 0.74, 0.38) : h < 0.65 ? vec3(0.82, 0.84, 0.58)
    : h < 0.85 ? vec3(0.70, 0.55, 0.40) : vec3(0.93, 0.85, 0.40); // blé, vert, pâle, labour, colza
  farm = sLin(farm);
  float ang = h * 6.2832; farm *= 1.0 + 0.07 * sin(dot(vXZ, vec2(cos(ang), sin(ang))) * 1.3) * fine;
  farm = mix(farm, sLin(vec3(0.40, 0.52, 0.30)), (1.0 - smoothstep(0.03, 0.08, pc.y - pc.x)) * 0.7 * (1.0 - smoothstep(3.0, 10.0, mpp)));
  // forêts : houppiers ronds, plus serrés et sombres pour les résineux (et en altitude), éclairés côté soleil
  float conif = wF > 0.0 ? max(wC / wF, smoothstep(850.0, 1150.0, alt) * 0.7) : 0.0;
  float cs = mix(10.0, 7.0, conif);
  vec4 tc = cells(vXZ / cs, off);
  float crown = 1.0 - smoothstep(0.2, 0.62, tc.x), th = sHash(tc.zw + 7.7);
  float hl = dot(normalize(-off + 1e-4), normalize(uSun.xz));
  // feuillus olive chauds (quelques houppiers dorés), résineux bleu-vert : contraste chaud / froid
  vec3 dec = mix(vec3(0.38, 0.54, 0.28), vec3(0.64, 0.72, 0.38), th);
  dec = mix(dec, vec3(0.70, 0.62, 0.32), step(0.90, sHash(tc.zw + 3.3)) * 0.7);
  vec3 con = mix(vec3(0.20, 0.40, 0.38), vec3(0.32, 0.53, 0.46), th);
  vec3 fc = mix(dec, con, conif);
  fc = sLin(fc);
  float cf = 1.0 - smoothstep(cs * 0.25, cs * 0.6, mpp);
  vec3 forest = mix(fc * 0.85, fc * (0.6 + 0.4 * crown) * (1.0 + 0.3 * hl * crown), cf);
  vec3 c = other + wG * grass + wFa * farm + wF * forest;
  // eau : bleu changeant, berges claires
  float shore = wW > 0.0 && wW < 1.0 ? 1.0 : 0.0;
  if (wW > 0.0) {
    vec3 water = mix(sLin(vec3(0.27, 0.60, 0.80)), sLin(vec3(0.42, 0.75, 0.88)), n2);
    c = mix(c, water, wW * 0.6);
    c = mix(c, sLin(vec3(0.88, 0.96, 0.95)), shore * 0.35 * fine);
  }
  // toits : couleurs variées, liseré sombre au bord des bâtiments et des routes (trait de dessin)
  if (wB > 0.0) {
    float rh = sHash(floor(q * 0.5));
    vec3 roof = rh < 0.55 ? texture2D(uPal, vec2(13.5 / 32.0, 0.5)).rgb : rh < 0.8 ? sLin(vec3(0.56, 0.61, 0.70)) : sLin(vec3(0.90, 0.70, 0.46));
    c = mix(c, roof, wB);
  }
  float edge = (wB > 0.0 && wB < 1.0) || (wR > 0.0 && wR < 1.0) ? 1.0 : 0.0;
  c *= 1.0 - 0.12 * edge * fine;
  // rochers sur les pentes raides, mer
  float slope = 1.0 - N.y;
  float rock = smoothstep(0.42, 0.55, slope + (n2 - 0.5) * 0.1) * (1.0 - 0.6 * wF) * (1.0 - wW);
  c = mix(c, sLin(mix(vec3(0.80, 0.77, 0.72), vec3(0.68, 0.66, 0.68), stroke)), rock);
  float sea = 1.0 - smoothstep(0.3, 1.5, vAlt);
  c = mix(c, sLin(mix(vec3(0.28, 0.60, 0.80), vec3(0.40, 0.72, 0.86), n2)), sea);
  // eau qui scintille : reflets qui naissent et s'éteignent, vaguelettes ; plus gros reflets vus de loin
  float wet = max(wW, sea) * (1.0 - rock);
  if (wet > 0.0) {
    float gs = max(4.0, mpp * 2.5);
    vec2 gp = vXZ / gs;
    float sp = sNoise(gp + vec2(uTime * 0.35, uTime * 0.21)) * sNoise(gp * 1.7 - vec2(uTime * 0.27, -uTime * 0.31));
    float glint = smoothstep(0.42, 0.6, sp);
    float wave = sin(dot(vXZ, vec2(0.55, 0.83)) / max(1.5, mpp) + uTime * 1.4 + n2 * 6.0);
    c = mix(c, c * (1.0 + 0.06 * wave * fine), wet);
    c += wet * glint * vec3(0.9, 0.88, 0.78) * 0.8;
  }
  // routes (peintes à plat sur le relief, éclairées comme lui)
  if (uRoadB.w > 0.5) {
    vec2 ruv = (vXZ - uRoadB.xy) * uRoadB.z;
    if (ruv.x > 0.0 && ruv.y > 0.0 && ruv.x < 1.0 && ruv.y < 1.0) {
      vec4 rd = texture2D(uRoad, ruv);
      float edge = smoothstep(0.0, 0.04, min(min(ruv.x, ruv.y), min(1.0 - ruv.x, 1.0 - ruv.y)));
      c = mix(c, rd.rgb / max(rd.a, 1e-3), rd.a * edge);
    }
  }
  // lumière : bandes douces, ombres bleutées, soleil chaud ; ombre des nuages
  float ndl = dot(N, uSun);
  float lit = smoothstep(0.02, 0.16, ndl) * 0.5 + smoothstep(0.42, 0.56, ndl) * 0.5;
  // (en mode Soleil, c'est le bloc uHeat qui éclaire seul)
  c *= (uHeat > 0.5 ? vec3(1.0) : mix(vec3(0.58, 0.62, 0.86), vec3(1.12, 1.02, 0.84), lit)) * (1.0 - 0.4 * shade);   // lumière dorée, ombres bleues
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 0.88);                           // légère désaturation (aquarelle)
  // courbes de niveau tous les 100 m, fondues au loin
  float lw = fwidth(vAlt), cl = abs(fract(vAlt / 100.0 + 0.5) - 0.5) * 100.0 / max(lw, 1e-3);
  c *= 1.0 - 0.09 * (1.0 - smoothstep(0.4, 1.4, cl)) * (1.0 - smoothstep(8.0, 25.0, lw)) * (1.0 - sea) * (1.0 - wW);
  // grain de papier
  c *= 0.97 + 0.06 * sNoise(vXZ / 2.5) * fine;
  return c;
}
`;
function buildChunk(ca, cb) {
  const { tx, ty } = AREA.ortho;
  const a = Math.floor(ca * tx / NCX), b = Math.floor(cb * ty / NCY); // tuile ortho de base qui contient ce morceau
  const c0 = Math.floor(ca * nx / NCX), c1 = Math.min(nx - 1, Math.floor((ca + 1) * nx / NCX));
  const r0 = Math.floor(cb * ny / NCY), r1 = Math.min(ny - 1, Math.floor((cb + 1) * ny / NCY));
  const tileW = WM / tx, tileH = HM / ty;
  const u = { c0, c1, r0, r1, a, b };
  const mat = new THREE.MeshStandardMaterial({ map: BLANK, roughness: 0.95, metalness: 0 });
  mat.toneMapped = false; // couleurs de la palette telles quelles (la photo, elle, repasse par le rendu réaliste)
  const cu = { // réglages propres au morceau : image de types de sol (proche ou lointaine), photo
    uCls: { value: cartoLo }, uClsN: { value: new THREE.Vector2(cartoLo?.image.width || 1, cartoLo?.image.height || 1) },
    uTexM: { value: cartoLo ? WM / cartoLo.image.width : 40 }, uNear: { value: 0 }, uPhotoOn: { value: 0 },
    uPal: { value: palTex }, uSun: { value: SUN_L }, uLo: { value: cartoLo }, uTime: TIME, uPropC: PROPS_AT.c, uPropR: PROPS_AT.r, uHeat: HEAT, uTop: TOP, uSunShadow: SUN_SHADOW, uRoad: ROAD_TEX, uRoadB: ROAD_B,
    uLoN: { value: new THREE.Vector2(cartoLo?.image.width || 1, cartoLo?.image.height || 1) },
  };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.overlay = overlayUniform;
    sh.uniforms.cloudShadow = cloudShadowUniform;
    Object.assign(sh.uniforms, cu);
    sh.vertexShader = 'attribute vec2 guv;\nvarying vec2 vGuv;\nvarying vec3 vSN; varying vec2 vXZ; varying float vAlt; varying vec2 vTuv;\n' +
      sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvGuv = guv; vSN = normal; vXZ = position.xz; vAlt = position.y; vTuv = uv;');
    sh.fragmentShader = (REGION.id === 'basque' ? '#define BASQUE\n' : '') + 'uniform sampler2D overlay, cloudShadow;\nvarying vec2 vGuv;\n' + CARTO_GLSL +
      sh.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\nvec3 photo = diffuseColor.rgb;\nvec4 ov = texture2D(overlay, vGuv);\nfloat cshade = texture2D(cloudShadow, vGuv).r;\n' +
        'diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb, ov.a);\ndiffuseColor.rgb *= 1.0 - 0.5 * cshade;')
        .replace('#include <opaque_fragment>',
          'if (uPhotoOn < 0.5) outgoingLight = mix(styled(cshade), ov.rgb, ov.a);\n' +
          // trait d'encre sur les crêtes : là où le relief se dérobe au regard (silhouette), largeur constante à l'écran
          'float rimD = dot(normalize(vNormal), normalize(vViewPosition));\n' +
          'float ridge = (1.0 - smoothstep(1.2, 2.6, rimD / max(fwidth(rimD), 1e-4))) * (1.0 - smoothstep(0.25, 0.4, rimD));\n' +
          'outgoingLight *= mix(vec3(1.0), vec3(0.22, 0.25, 0.40), ridge * 0.75);\n' +
          // mode Soleil : relief ombré façon carte suisse, piloté par le vrai soleil. Versants au soleil clairs et crème,
          // ombres propres et portées (texture uSunShadow) bleu-violet profond et délavées ; plus c'est clair, plus ça chauffe
          'if (uHeat > 1.5) outgoingLight *= vec3(0.90, 0.91, 0.96) * 0.85;\n' +
          'else if (uHeat > 0.5) {\n' +
          '  float ins = dot(normalize(vSN), uSun);\n' +
          '  float sh = texture2D(uSunShadow, vGuv).r;\n' +
          '  float rel = (ins - uSun.y) / max(1.0 - uSun.y, 0.05);\n' +
          '  float k = smoothstep(-0.02, 0.18, ins) * (1.0 - sh);\n' +
          '  float g = smoothstep(0.08, 0.5, rel) * smoothstep(0.15, 0.4, ins) * (1.0 - sh);\n' +
          // la carte passe au second plan (couleurs atténuées) : c'est la lumière qui se lit
          '  float lum = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));\n' +
          '  vec3 base = mix(vec3(lum), outgoingLight, 0.5);\n' +
          // ombre : bleu nuit franc ; éclairé : neutre ; plein soleil : lumière chaude qui éclaircit vraiment (même les forêts sombres)
          '  vec3 shadeC = base * vec3(0.34, 0.38, 0.66) + vec3(0.010, 0.014, 0.045);\n' +
          '  vec3 litC = base * vec3(0.95, 0.95, 0.98);\n' +
          '  vec3 sunC = mix(base * vec3(1.35, 1.18, 0.86), vec3(1.0, 0.80, 0.45), 0.42);\n' +
          '  outgoingLight = mix(mix(shadeC, litC, k), sunC, g);\n' +
          '}\n' +
          // vue 2D : estompage continu éclairé du nord-ouest (convention des cartes), ombres bleutées, crêtes claires
          'if (uTop > 0.5 && uHeat < 0.5) {\n' +
          '  vec3 n2 = normalize(vec3(vSN.x, vSN.y / 1.3, vSN.z));\n' +
          '  float hs = dot(n2, normalize(vec3(-0.62, 0.62, -0.48)));\n' +
          '  float flat2 = smoothstep(0.985, 0.999, n2.y);\n' +
          '  vec3 shadeK = mix(mix(vec3(0.56, 0.60, 0.80), vec3(1.10, 1.06, 0.96), smoothstep(0.15, 0.95, hs)), vec3(1.0), flat2 * 0.6);\n' +
          '  outgoingLight *= shadeK;\n' +
          '}\n' +
          // perspective atmosphérique : le lointain se fond dans une brume bleutée
          'if (uPhotoOn < 0.5 && uTop < 0.5) outgoingLight = mix(outgoingLight, pow(vec3(0.80, 0.86, 0.93), vec3(2.2)), (1.0 - exp(-length(vViewPosition) / 40000.0)) * 0.6);\n#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'terrain';
  const coarse = chunkGeometry(u, 8);
  const mesh = new THREE.Mesh(coarse, mat);
  // emprise Lambert 93 exacte des sommets (centres de cellules) et place dans la tuile de base, pour l'ortho fine
  const u0 = ((c0 + 0.5) * CELL - a * tileW) / tileW, u1 = ((c1 + 0.5) * CELL - a * tileW) / tileW;
  const v0 = 1 - ((r1 + 0.5) * CELL - b * tileH) / tileH, v1 = 1 - ((r0 + 0.5) * CELL - b * tileH) / tileH;
  mesh.userData = {
    ...u, coarse, step: 8,
    cu, level: 0, want: 0, loading: 0, tex: {},
    bbox: [AREA.xmin + (c0 + 0.5) * CELL, AREA.ymax - (r1 + 0.5) * CELL, AREA.xmin + (c1 + 0.5) * CELL, AREA.ymax - (r0 + 0.5) * CELL],
    uvt: { rx: 1 / (u1 - u0), ry: 1 / (v1 - v0), ox: -u0 / (u1 - u0), oy: -v0 / (v1 - v0) },
    center: new THREE.Vector3((worldX(c0) + worldX(c1)) / 2, 0, (worldZ(r0) + worldZ(r1)) / 2),
    zmid: (demAt(c0, r0) + demAt(c1, r1) + demAt((c0 + c1) >> 1, (r0 + r1) >> 1)) / 3,
  };
  return mesh;
}
// finesse du maillage selon la distance : 25 m de près, puis 50, 100, 200 m (le 200 m reste en mémoire)
function setChunkDetail(m, d, inView) {
  const u = m.userData;
  const step = !inView ? (d < 6000 ? 2 : 8) : d < 6000 ? 1 : d < 15000 ? 2 : d < 32000 ? 4 : 8;
  if (step === u.step) return;
  if (u.step !== 8) m.geometry.dispose();
  m.geometry = step === 8 ? u.coarse : chunkGeometry(u, step);
  u.step = step;
}
const tiles = []; // morceaux du terrain (aussi pour cliquer dessus en mode manuel)
for (let cb = 0; cb < NCY; cb++) for (let ca = 0; ca < NCX; ca++) { const t = buildChunk(ca, cb); tiles.push(t); world.add(t); }

// ---------------------------------------------------------------- ortho fine à la demande (IGN WMS)
// niveau 1 : 1024 px par morceau (≈2,5 m/px), 2 : 2048 (≈1,2 m/px), 3 : 4096 (≈0,6 m/px), selon la distance
const HIRES = LOWMEM // téléphone : moins de morceaux en ortho fine et pas de 4096 px
  ? [null, { px: 1024, dist: 7000, max: 14 }, { px: 2048, dist: 3000, max: 3 }, { px: 4096, dist: -1, max: 0 }]
  : [null, { px: 1024, dist: 10000, max: 50 }, { px: 2048, dist: 5000, max: 16 }, { px: 4096, dist: 2500, max: 4 }];
const hiLoader = new THREE.ImageLoader().setCrossOrigin('anonymous');
const wmsImage = (x0, y0, x1, y1, w, h) => new Promise((ok, ko) => hiLoader.load(
  `https://data.geopf.fr/wms-r?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&STYLES=` +
  `&FORMAT=image/jpeg&CRS=EPSG:2154&BBOX=${x0},${y0},${x1},${y1}&WIDTH=${w}&HEIGHT=${h}`, ok, undefined, ko));
// une image d'ortho pour l'emprise ; au-delà de 2048 px, assemblée de 4 quarts téléchargés en parallèle (bien plus rapide)
async function orthoImage([x0, y0, x1, y1], px) {
  const h = Math.round(px * (y1 - y0) / (x1 - x0));
  if (px <= 2048) return wmsImage(x0, y0, x1, y1, px, h);
  const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2, w2 = px / 2, h2 = Math.round(h / 2);
  const [nw, ne, sw, se] = await Promise.all([
    wmsImage(x0, ym, xm, y1, w2, h2), wmsImage(xm, ym, x1, y1, w2, h2),
    wmsImage(x0, y0, xm, ym, w2, h - h2), wmsImage(xm, y0, x1, ym, w2, h - h2)]);
  const cv = document.createElement('canvas'); cv.width = px; cv.height = h;
  const c = cv.getContext('2d');
  c.drawImage(nw, 0, 0); c.drawImage(ne, w2, 0); c.drawImage(sw, 0, h2); c.drawImage(se, w2, h2);
  return cv;
}
let hiActive = 0;
const orthoHD = { on: false, R: 3000 }; // photo aérienne : seulement dans un rayon R autour du centre de la vue
const _v = new THREE.Vector3(), _sphere = new THREE.Sphere(), _frustum = new THREE.Frustum(), _pm = new THREE.Matrix4();
function setChunkTexture(m, level) {
  const u = m.userData;
  if (u.level === level) return;
  u.level = level;
  m.material.map = level > 0 ? u.tex[level] : BLANK;
  const photo = level > 0 ? 1 : 0;
  if (u.cu.uPhotoOn.value !== photo) { u.cu.uPhotoOn.value = photo; m.material.toneMapped = !!photo; m.material.needsUpdate = true; }
}
function updateHires() {
  const camPos = camera.position;
  _frustum.setFromProjectionMatrix(_pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const dist = (m) => camPos.distanceTo(_v.set(m.userData.center.x, m.userData.zmid * world.scale.y, m.userData.center.z));
  for (const m of tiles) {
    const u = m.userData, d = dist(m);
    u.d = d;
    const near = orthoHD.on && Math.hypot(u.center.x - controls.target.x, u.center.z - controls.target.z) < orthoHD.R + 1300;
    let want = !near ? 0 : d < HIRES[3].dist ? 3 : d < HIRES[2].dist ? 2 : 1;
    u.inView = _frustum.intersectsSphere(_sphere.copy(u.coarse.boundingSphere).applyMatrix4(m.matrixWorld));
    if (want > 1 && !u.inView) want = 1;
    u.want = want;
  }
  // nombre limité de morceaux par niveau (mémoire graphique) : les plus proches d'abord
  const byDist = [...tiles].sort((p, q) => p.userData.d - q.userData.d);
  for (let L = 3; L >= 1; L--) {
    let n = 0;
    for (const m of byDist) if (m.userData.want >= L && ++n > HIRES[L].max) m.userData.want = L - 1;
  }
  updateCartoNear(byDist);
  for (const m of tiles) {
    const u = m.userData;
    let best = 0;
    for (let L = u.want; L >= 1; L--) if (u.tex[L]) { best = L; break; }
    setChunkTexture(m, best);
    for (const L of Object.keys(u.tex)) if (+L !== best && +L > u.want) { u.tex[L].dispose(); delete u.tex[L]; }
    setChunkDetail(m, u.d, u.inView);
  }
  // téléchargements : 6 à la fois, les plus proches d'abord, en affinant progressivement (niveau actuel + 1)
  for (const m of byDist) {
    if (hiActive >= 6) break;
    const u = m.userData;
    if (!u.want || u.loading || u.level >= u.want) continue;
    const L = Math.max(1, u.level + 1);
    u.loading = L; hiActive++;
    orthoImage(u.bbox, HIRES[L].px).then((img) => {
      hiActive--; u.loading = 0;
      if (u.want < L) return; // plus utile entre-temps
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.repeat.set(u.uvt.rx, u.uvt.ry); tex.offset.set(u.uvt.ox, u.uvt.oy);
      tex.needsUpdate = true;
      u.tex[L] = tex;
      for (const k of Object.keys(u.tex)) if (+k < L) { u.tex[k].dispose(); delete u.tex[k]; }
      u.level = -1; setChunkTexture(m, L);
    }).catch(() => { hiActive--; u.loading = 0; });
  }
}
setInterval(updateHires, 300);
// images de types de sol à 10 m : chargées pour les tuiles proches de la caméra, libérées ensuite
function updateCartoNear(byDist) {
  const want = [];
  for (const m of byDist) {
    const u = m.userData, k = u.a + '_' + u.b;
    if (u.d < CARTO.NEAR && !want.includes(k) && want.length < CARTO.MAX) want.push(k);
  }
  for (const k of want) if (!CARTO.near[k]) {
    const e = CARTO.near[k] = { tex: null };
    classTexture(`${REGION.dir}/carto_${k}.png`).then((t) => { if (CARTO.near[k] === e) e.tex = t; else t.dispose(); }).catch(() => {});
  }
  for (const k of Object.keys(CARTO.near)) if (!want.includes(k)) { CARTO.near[k].tex?.dispose(); delete CARTO.near[k]; }
  for (const m of tiles) {
    const u = m.userData, t = u.d < CARTO.NEAR * 1.3 && CARTO.near[u.a + '_' + u.b]?.tex;
    const tex = t || cartoLo;
    if (u.cu.uCls.value !== tex) {
      u.cu.uCls.value = tex; u.cu.uClsN.value.set(tex.image.width, tex.image.height);
      u.cu.uTexM.value = t ? (WM / AREA.ortho.tx) / tex.image.width : WM / tex.image.width; u.cu.uNear.value = t ? 1 : 0;
    }
  }
}

// type de sol au point monde : carte à 10 m si la tuile est chargée, sinon l'image lointaine à 40 m
const CW = Math.round(WM / 10), CH = Math.round(HM / 10);
function nearTile(col, row) {
  const { tx, ty } = AREA.ortho;
  let a = Math.min(tx - 1, Math.floor(col * tx / CW)), b = Math.min(ty - 1, Math.floor(row * ty / CH));
  if (col < Math.round(a * CW / tx)) a--; else if (col >= Math.round((a + 1) * CW / tx)) a++;
  if (row < Math.round(b * CH / ty)) b--; else if (row >= Math.round((b + 1) * CH / ty)) b++;
  const t = CARTO.near[a + '_' + b]?.tex;
  return t ? { t, x0: Math.round(a * CW / tx), y0: Math.round(b * CH / ty) } : null;
}
function cartoNearAt(wx, wz) {
  const col = Math.floor((wx + WM / 2) / 10), row = Math.floor((wz + HM / 2) / 10);
  return col >= 0 && row >= 0 && col < CW && row < CH && !!nearTile(col, row);
}
function classAt(wx, wz) {
  const col = Math.floor((wx + WM / 2) / 10), row = Math.floor((wz + HM / 2) / 10);
  if (col < 0 || row < 0 || col >= CW || row >= CH) return -1;
  const n = nearTile(col, row);
  if (n) { const im = n.t.image; return im.data[(row - n.y0) * im.width + (col - n.x0)]; }
  if (!cartoLo) return -1;
  const im = cartoLo.image, lc = Math.floor((wx + WM / 2) / WM * im.width), lr = Math.floor((wz + HM / 2) / HM * im.height);
  return im.data[Math.min(im.height - 1, lr) * im.width + Math.min(im.width - 1, lc)];
}
// arbres et maisons en volume autour du point regardé
const props = new Props({
  parent: world, groundAt, classAt, near: cartoNearAt, sun: SUN_L, lowmem: LOWMEM,
  roofs: REGION.id === 'basque' ? ['#b8453a', '#c4503f', '#a63d34', '#d06a4e'] : ['#c8644a', '#b85a44', '#7c8494', '#d98a5a', '#9a5a46'],
  wall: REGION.id === 'basque' ? '#f7f3ea' : '#f1e4c8',
});

// Socle : bords verticaux de la zone pour un effet "maquette"
{
  const base = 0;
  const sides = [
    [...Array(nx).keys()].map((i) => [i, 0]), [...Array(ny).keys()].map((j) => [nx - 1, j]),
    [...Array(nx).keys()].reverse().map((i) => [i, ny - 1]), [...Array(ny).keys()].reverse().map((j) => [0, j]),
  ];
  for (const s of sides) {
    const pos = [];
    for (let t = 0; t < s.length - 1; t++) {
      const [i0, j0] = s[t], [i1, j1] = s[t + 1];
      const x0 = worldX(i0), z0 = worldZ(j0), x1 = worldX(i1), z1 = worldZ(j1);
      const h0 = dem[j0 * nx + i0], h1 = dem[j1 * nx + i1];
      pos.push(x0, h0, z0, x0, base, z0, x1, h1, z1, x1, h1, z1, x0, base, z0, x1, base, z1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    world.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#39404b', roughness: 1, side: THREE.DoubleSide })));
  }
}

// ---------------------------------------------------------------- lignes électriques
// câbles tendus de poteau en poteau à une hauteur type (HTB 25–50 m, HTA 12 m, BT 8 m) + poteaux
const POWER_STYLE = { HTB: { color: '#ff3b4e', width: 2.6 }, HTA: { color: '#ffa31a', width: 1.8 }, BT: { color: '#ffe36b', width: 1.1 } };
const powerGroup = new THREE.Group();
world.add(powerGroup); powerGroup.visible = false; // cachées au départ (bouton « Lignes élec. »)
if (power) {
  const wl = (x, y) => [x - AREA.xmin - WM / 2, AREA.ymax - y - HM / 2];
  for (const kind of ['BT', 'HTA', 'HTB']) {
    const segs = [];
    for (const l of power.lines) {
      if (l.k !== kind) continue;
      const pts = l.c.map(([x, y]) => { const [wx, wz] = wl(x, y); return [wx, groundAt(wx, wz) + l.h, wz]; });
      const inside = (p) => Math.abs(p[0]) <= WM / 2 && Math.abs(p[2]) <= HM / 2; // hors zone : pas de relief dessous
      for (let t = 0; t < pts.length - 1; t++) if (inside(pts[t]) && inside(pts[t + 1])) segs.push(...pts[t], ...pts[t + 1]);
      if (kind !== 'BT') for (const p of pts) if (inside(p)) segs.push(p[0], p[1] - l.h, p[2], ...p); // poteaux / pylônes
    }
    const geo = new LineSegmentsGeometry().setPositions(segs);
    const mat = new LineMaterial({ color: POWER_STYLE[kind].color, linewidth: POWER_STYLE[kind].width, worldUnits: false, transparent: true, opacity: 0.95 });
    mat.resolution.set(innerWidth, innerHeight);
    const obj = new LineSegments2(geo, mat);
    obj.renderOrder = 2;
    powerGroup.add(obj);
    powerGroup.userData[kind] = mat;
    if (kind === 'BT') { obj.visible = false; powerGroup.userData.bt = obj; } // basse tension : affichée à la demande
  }
}

// remontées mécaniques (OSM) : câbles tendus entre gares, à 12 m du sol, affichés avec les lignes électriques
if (cartoInfo?.lifts?.length) {
  const wl = (x, y) => [x - AREA.xmin - WM / 2, AREA.ymax - y - HM / 2];
  const segs = [];
  for (const l of cartoInfo.lifts) {
    const pts = l.c.map(([x, y]) => { const [wx, wz] = wl(x, y); return [wx, groundAt(wx, wz) + 12, wz]; })
      .filter((p) => Math.abs(p[0]) <= WM / 2 && Math.abs(p[2]) <= HM / 2);
    for (let t = 0; t < pts.length - 1; t++) segs.push(...pts[t], ...pts[t + 1]);
    for (const p of [pts[0], pts.at(-1)]) if (p) segs.push(p[0], p[1] - 12, p[2], ...p); // gares
  }
  const mat = new LineMaterial({ color: '#5a4fcf', linewidth: 2, worldUnits: false, transparent: true, opacity: 0.95 });
  mat.resolution.set(innerWidth, innerHeight);
  const obj = new LineSegments2(new LineSegmentsGeometry().setPositions(segs), mat);
  obj.renderOrder = 2; powerGroup.add(obj); powerGroup.userData.LIFT = mat;
}

// ---------------------------------------------------------------- espaces aériens (bleu : contrôlés, rouge : réglementés)
const air = airData?.zones?.length ? new Airspace(airData, { parent: world, groundAt, toWorld: (x, y) => [x - AREA.xmin - WM / 2, AREA.ymax - y - HM / 2], bbox: [AREA.xmin, AREA.ymin, AREA.xmax, AREA.ymax] }) : null;

// ---------------------------------------------------------------- routes (OSM)
// Peintes dans le terrain (elles épousent exactement le relief) : une image carrée autour du centre de la vue,
// d'autant plus grande qu'on est loin, redessinée quand on s'est assez déplacé. Trait clair cerné de brun,
// d'épaisseur à peu près constante à l'écran (jamais plus fin que la vraie route).
// Rangs : 0 autoroute / voie rapide, 1 grande route, 2 départementale, 3 petite route (affichée de près seulement).
const roadGroup = { visible: true };
const ROADS = (cartoInfo?.roads || []).map((r) => {
  const p = new Float32Array(r.d.length); let x = 0, y = 0, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < r.d.length; i += 2) {
    x += r.d[i]; y += r.d[i + 1];
    const wx = x - AREA.xmin - WM / 2, wz = AREA.ymax - y - HM / 2;
    p[i] = wx; p[i + 1] = wz; x0 = Math.min(x0, wx); x1 = Math.max(x1, wx); z0 = Math.min(z0, wz); z1 = Math.max(z1, wz);
  }
  return { r: r.r, p, b: [x0, z0, x1, z1] };
});
const RN = LOWMEM ? 2048 : 4096;
const roadCanvas = document.createElement('canvas'); roadCanvas.width = roadCanvas.height = RN;
const roadCtx = roadCanvas.getContext('2d');
const roadTex = new THREE.CanvasTexture(roadCanvas);
roadTex.flipY = false; roadTex.colorSpace = THREE.SRGBColorSpace; roadTex.premultiplyAlpha = true;
roadTex.generateMipmaps = true; roadTex.minFilter = THREE.LinearMipmapLinearFilter; roadTex.anisotropy = 8;
ROAD_TEX.value = roadTex;
let roadAt = null;
function updateRoads(camDist) {
  const on = roadGroup.visible && ROADS.length;
  ROAD_B.value.w = on ? 1 : 0;
  if (!on) return;
  const T = controls.target, S = Math.min(140000, Math.max(3000, camDist * 3.2));
  if (roadAt && Math.hypot(T.x - roadAt.x, T.z - roadAt.z) < roadAt.S * 0.18 && S > roadAt.S * 0.7 && S < roadAt.S * 1.4) return;
  roadAt = { x: T.x, z: T.z, S };
  const x0 = T.x - S / 2, z0 = T.z - S / 2, k = RN / S;
  // mètres par pixel à l'écran au centre de la vue
  const mpp = camDist * 2 * Math.tan(camera.fov * Math.PI / 360) / innerHeight;
  const FILL = ['#ffc65c', '#ffe08a', '#fff4d8', '#fffaf0'], WPX = [4.5, 3.8, 3, 2.3], WREAL = [14, 9, 7, 5];
  const SHOW = [Infinity, 40000, 16000, 6500];
  const ctx = roadCtx;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, RN, RN);
  ctx.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
  ctx.lineCap = ctx.lineJoin = 'round';
  const path = (rk) => {
    ctx.beginPath();
    for (const R of ROADS) {
      if (R.r !== rk || R.b[2] < x0 || R.b[0] > x0 + S || R.b[3] < z0 || R.b[1] > z0 + S) continue;
      const p = R.p; ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    }
  };
  const ranks = [3, 2, 1, 0].filter((rk) => camDist < SHOW[rk]);
  const wid = (rk) => Math.max(WREAL[rk], WPX[rk] * mpp);
  // tous les contours d'abord, puis les traits clairs (les croisements restent propres)
  for (const rk of ranks) { path(rk); ctx.strokeStyle = '#8a6a4c'; ctx.lineWidth = wid(rk) + Math.max(3, 2.2 * mpp); ctx.stroke(); }
  for (const rk of ranks) { path(rk); ctx.strokeStyle = FILL[rk]; ctx.lineWidth = wid(rk); ctx.stroke(); }
  roadTex.needsUpdate = true;
  ROAD_B.value.set(x0, z0, 1 / S, 1);
}

// ---------------------------------------------------------------- limite du massif et villes
const massifGroup = new THREE.Group();
world.add(massifGroup);
{
  const pos = [];
  for (const [x0, z0, x1, z1] of massifOutline(dem, nx, ny, CELL, REGION.massif)) {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 80)); // drapé sur le relief
    for (let t = 0; t < n; t++) {
      const xa = x0 + (x1 - x0) * t / n, za = z0 + (z1 - z0) * t / n, xb = x0 + (x1 - x0) * (t + 1) / n, zb = z0 + (z1 - z0) * (t + 1) / n;
      pos.push(xa, groundAt(xa, za) + 30, za, xb, groundAt(xb, zb) + 30, zb);
    }
  }
  const geo = new LineSegmentsGeometry().setPositions(pos);
  const glow = new LineMaterial({ color: '#7fe3ff', linewidth: 9, worldUnits: false, transparent: true, opacity: 0.18, depthWrite: false });
  const line = new LineMaterial({ color: '#e9fbff', linewidth: 2.2, worldUnits: false, transparent: true, opacity: 0.95 });
  for (const m of [glow, line]) { m.resolution.set(innerWidth, innerHeight); const o = new LineSegments2(geo, m); o.renderOrder = 2; massifGroup.add(o); }
  massifGroup.userData.mats = [glow, line];
}
// noms des communes : les plus grandes toujours, les autres en se rapprochant
const placeLabels = [];
const placesGroup = new THREE.Group();
world.add(placesGroup);
for (const pl of placesData?.places || []) {
  const wx = pl.x - AREA.xmin - WM / 2, wz = AREA.ymax - pl.y - HM / 2;
  const tier = pl.pop >= 15000 ? 1 : pl.pop >= 4000 ? 2 : 3;
  const el = document.createElement('div');
  el.className = `place t${tier}`;
  el.innerHTML = `<span class="dot"></span>${pl.name}`;
  el.title = `${pl.name} · ${pl.pop.toLocaleString('fr')} hab.`;
  const y = groundAt(wx, wz);
  const lbl = new CSS2DObject(el); lbl.position.set(wx, y + 40, wz);
  placesGroup.add(lbl);
  // largeur approximative de l'étiquette à l'écran (px), pour le dégroupement
  placeLabels.push({ el, obj: lbl, x: wx, z: wz, y, pop: pl.pop, w: pl.name.length * (tier === 1 ? 9 : 6.6) + 16, h: tier === 1 ? 20 : 16,
    max: tier === 3 ? 25000 : Infinity });
}

// sommets et cols (OSM) : apparaissent en se rapprochant, après les villes
for (const pk of (cartoInfo?.peaks || []).map((p) => {
  const wx = p.x - AREA.xmin - WM / 2, wz = AREA.ymax - p.y - HM / 2;
  return { ...p, wx, wz, ele: p.ele || Math.round(groundAt(wx, wz)) };
}).filter((p) => Math.abs(p.wx) < WM / 2 && Math.abs(p.wz) < HM / 2).sort((p, q) => (q.ele || 0) - (p.ele || 0))) {
  const { wx, wz } = pk;
  const el = document.createElement('div');
  el.className = `place peak ${pk.k}`;
  el.innerHTML = `<span class="tri"></span>${pk.name}${pk.ele ? ` <small>${pk.ele}</small>` : ''}`;
  const y = groundAt(wx, wz);
  const lbl = new CSS2DObject(el); lbl.position.set(wx, y + 40, wz);
  placesGroup.add(lbl);
  placeLabels.push({ el, obj: lbl, x: wx, z: wz, y, pop: 0, w: (pk.name.length + 5) * 6.2 + 14, h: 15, max: pk.k === 'col' ? 9000 : 16000 });
}

// ---------------------------------------------------------------- exagération
const exagInput = document.getElementById('exag');
const setExag = () => {
  world.scale.y = +exagInput.value;
  document.getElementById('v-exag').textContent = '×' + (+exagInput.value).toFixed(1);
};
exagInput.addEventListener('input', setExag);
setExag();

// ---------------------------------------------------------------- caméra initiale
// Lambert 93 → repère monde
const l93 = ([x, y, h]) => new THREE.Vector3(x - AREA.xmin - WM / 2, h, AREA.ymax - y - HM / 2);
const ALL_VIEW = REGION.view; // vue d'ensemble du massif
let valleySel = 'massif'; // par défaut : tout le massif
const valleyIdx = () => (valleySel === 'massif' ? [] : [VALLEYS.findIndex((v) => v.id === valleySel)]);
const ZONE_LABEL = () => (valleySel === 'massif' ? REGION.name : VALLEYS.find((x) => x.id === valleySel).name);
function home() {
  const v = valleySel === 'massif' ? ALL_VIEW : VALLEYS.find((x) => x.id === valleySel).view;
  const t = l93(v.target), c = l93(v.camera);
  t.y *= world.scale.y;
  return { target: t, pos: c };
}
camera.position.copy(home().pos);
window.__tk = { camera, controls, l93, get sunfx() { return sunfx; }, get roads() { return roadAt; }, get props() { return props; }, get power() { return powerGroup; }, get air() { return air; }, get wind() { return wind; }, get lift() { return lift; }, get grid() { return grid; }, get last() { return last; }, requestLift: () => { LIFT.key = ''; requestLift(); }, classAt }; // aide au réglage (console)
controls.target.copy(home().target);

let flight = null;
const VIEW2D = { on: false, back: null };
function flyTo(target, pos, dur = 1400, done = null) {
  if (VIEW2D.on && !done) pos = topPos(target, pos.distanceTo(target)); // vue de dessus : on reste à la verticale
  flight = { done, t0: performance.now(), dur, fromT: controls.target.clone(), fromP: camera.position.clone(), toT: target, toP: pos };
}
function flyToSpot(r, dur = 1400) {
  const s = world.scale.y;
  const tx = worldX(r.i * 2 + 0.5), tz = worldZ(r.j * 2 + 0.5);
  const lx = worldX(r.li * 2 + 0.5), lz = worldZ(r.lj * 2 + 0.5);
  const mid = new THREE.Vector3((tx + lx) / 2, ((r.alt + r.landAlt) / 2) * s, (tz + lz) / 2);
  // on se place derrière le déco, dans l'axe du vol, en hauteur
  const dir = new THREE.Vector3(lx - tx, 0, lz - tz).normalize();
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const back = Math.max(3500, r.dist * 0.9);
  const pos = new THREE.Vector3(tx, r.alt * s, tz).addScaledVector(dir, -back).addScaledVector(side, back * 0.45);
  pos.y = r.alt * s + back * 0.55;
  flyTo(mid, pos, dur);
}
document.getElementById('compass').addEventListener('click', () => { const h = home(); flyTo(h.target, h.pos); });
// manette d'orbite (sans touche Option ni deux doigts) : glisser ← → tourne, ↑ ↓ incline
{
  const pad = document.getElementById('orbit');
  let last = null;
  pad.addEventListener('pointerdown', (e) => { last = [e.clientX, e.clientY]; pad.setPointerCapture(e.pointerId); pad.classList.add('on'); e.preventDefault(); });
  pad.addEventListener('pointermove', (e) => {
    if (!last) return;
    const dx = e.clientX - last[0], dy = e.clientY - last[1]; last = [e.clientX, e.clientY];
    const off = camera.position.clone().sub(controls.target), sph = new THREE.Spherical().setFromVector3(off);
    sph.theta -= dx * 0.012;
    sph.phi = Math.max(0.05, Math.min(controls.maxPolarAngle, sph.phi - dy * 0.008));
    camera.position.copy(controls.target).add(off.setFromSpherical(sph));
    camera.lookAt(controls.target);
  });
  const up = () => { last = null; pad.classList.remove('on'); };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
}

// ---------------------------------------------------------------- vue 2D (carte vue de dessus, nord en haut)
// Même scène, même style : la caméra passe à la verticale, la rotation est bloquée. Un bouton bascule 2D ⇄ 3D
// (la caméra glisse de l'une à l'autre) ; l'app démarre toujours en 3D.
const ISO = 0.36; // inclinaison de la vue 2D (~20°, nord en haut) : un soupçon de relief, façon carte isométrique
function topPos(target, d) { return target.clone().add(new THREE.Vector3(0, d * Math.cos(ISO), d * Math.sin(ISO))); }
function setView2D(on, animate = true) {
  if (on === VIEW2D.on) return;
  FLING.v.set(0, 0, 0);
  const t = controls.target.clone(), off = camera.position.clone().sub(t), d = off.length();
  if (on) {
    VIEW2D.back = new THREE.Spherical().setFromVector3(off); // pour revenir à la même inclinaison
    VIEW2D.on = true;
    controls.enableRotate = false;
    const lock = () => { controls.minPolarAngle = controls.maxPolarAngle = ISO; };
    if (animate) flyTo(t, topPos(t, d * 0.95), 900, lock); else { camera.position.copy(topPos(t, d)); lock(); }
  } else {
    VIEW2D.on = false;
    controls.minPolarAngle = 0; controls.maxPolarAngle = Math.PI * 0.47; controls.enableRotate = true;
    const b = VIEW2D.back || new THREE.Spherical(1, 0.95, 0);
    const pos = t.clone().add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(d, Math.min(b.phi, 1.05), b.theta)));
    if (animate) flyTo(t, pos, 900, () => {}); else camera.position.copy(pos);
  }
  document.body.classList.toggle('v2d', on);
  const btn = document.getElementById('view2d');
  btn.classList.toggle('on', on);
  btn.querySelector('span').textContent = on ? 'Vue 3D' : 'Vue 2D';
  btn.title = on ? 'Revenir à la vue en relief' : 'Carte vue de dessus, nord en haut';
  // pas de brume vue d'en haut : la carte reste nette jusqu'aux bords
  scene.fog.near = on ? 1e6 : 30000; scene.fog.far = on ? 2e6 : 160000;
  TOP.value = on ? 1 : 0;
  try { if (grid) paintOverlay(); } catch { /* au démarrage : grille pas encore déclarée */ } // cône de finesse affiché en 2D
  if (particles) particles.boost = on ? 1.35 : 1; // traînées un peu plus marquées vues de dessus
}
document.getElementById('view2d').addEventListener('click', () => setView2D(!VIEW2D.on));

// ---------------------------------------------------------------- analyse (worker)
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let grid = null, last = null, selected = 0, runId = 0;
const params = { ...DEFAULT_PARAMS, sectors: [...DEFAULT_PARAMS.sectors], byQuadrant: false };
// Quarts de rose (mode « par orientation »)
const QUADS = [
  { k: 'N', name: 'Nord', range: '315–45°', color: '#6cb6ff' },
  { k: 'E', name: 'Est', range: '45–135°', color: '#ffd04d' },
  { k: 'S', name: 'Sud', range: '135–225°', color: '#ff6b6b' },
  { k: 'O', name: 'Ouest', range: '225–315°', color: '#c38bff' },
];
const tag = (r, idx) => (r.official ? '★' : r.manual ? 'D' : params.byQuadrant ? QUADS[r.quad].k + r.qrank : String(idx + 1));
const tagColor = (r) => (r.manual ? (r.fail ? '#ff5d5d' : null) : params.byQuadrant ? QUADS[r.quad].color : null);
// Mode manuel : déco (et éventuellement atterro) choisis en cliquant sur le relief
const man = { on: false, takeoff: -1, landing: -1, place: 'takeoff', data: null, choice: 0 };
// Mode sites officiels (mode d'entrée) : décos et atterros répertoriés (FFVL via OpenStreetMap)
const OFF = { on: true, sel: -1, data: null, choice: 0, takeoffs: [], landings: [], flown: -1, lastH: null };
{
  const DIRS = sitesData?.dirs || {};
  for (const st of sitesData?.sites || []) {
    const wx = st.x - AREA.xmin - WM / 2, wz = AREA.ymax - st.y - HM / 2;
    const o = { ...st, wx, wz, alt: groundAt(wx, wz), deg: st.orient.map((d) => DIRS[d]) };
    if (o.deg.length) { // orientation moyenne = sens d'envol
      const sx = o.deg.reduce((a, d) => a + Math.sin(d * Math.PI / 180), 0), sy = o.deg.reduce((a, d) => a + Math.cos(d * Math.PI / 180), 0);
      o.hdg = (Math.atan2(sx, sy) * 180 / Math.PI + 360) % 360;
    }
    (st.kind === 'takeoff' ? OFF.takeoffs : OFF.landings).push(o);
  }
  OFF.takeoffs.sort((a, b) => b.official - a.official || a.name.localeCompare(b.name));
  for (const L of OFF.landings) if (L.name === 'Atterro' && OFF.takeoffs.length) { // atterro sans nom : celui du déco le plus proche
    const t = OFF.takeoffs.reduce((b, t) => (Math.hypot(t.wx - L.wx, t.wz - L.wz) < Math.hypot(b.wx - L.wx, b.wz - L.wz) ? t : b));
    L.name = `Atterro ${t.name.split(' · ')[0].replace(/^Déco /, '')}`;
  }
  // atterro « du site » : même nom FFVL que le déco
  const root = (n) => n.split(' · ')[0].replace(/^(Déco|Atterro) /, '').toLowerCase();
  for (const t of OFF.takeoffs) t.home = OFF.landings.find((l) => root(l.name) === root(t.name)) || null;
}
const appMode = () => (OFF.on ? 'official' : man.on ? 'manual' : 'search');
let autoLast = null; // dernier classement automatique (pour la rose et le retour au mode auto)
const status = document.getElementById('status');

worker.postMessage({
  type: 'init', dem: dem.slice(), open: new Uint8Array(openBuf), built: new Uint8Array(builtBuf),
  nx, ny, cell: CELL,
  zones: gridZones(communes),
  wires: power?.lines, x0: AREA.xmin, y0: AREA.ymax,
  landings: OFF.landings.map((l) => [Math.floor((l.wx + WM / 2) / CELL / 2), Math.floor((l.wz + HM / 2) / CELL / 2)]),
});
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'grid') {
    grid = m;
    overlayCanvas.W = m.W; overlayCanvas.H = m.H;
    run();
    requestLift();
    if (OFF.on) {
      status.textContent = `${OFF.takeoffs.length} décos · ${OFF.landings.length} atterros`;
      if (OFF.sel < 0 && OFF.takeoffs.length) {
        // premier déco : la caméra s'y pose directement, derrière l'écran de chargement (pas de zoom / dézoom)
        GEO.then((pos) => {
          if (OFF.sel >= 0) return reveal();
          const n = pos ? nearestIdx(pos) : null;
          START.on = true; selectSite(n ? n.i : homeSite());
          setTimeout(reveal, 6000); // trajectoire jamais calculée : on montre quand même
        });
      } else reveal();
    }
  } else if (m.type === 'lift') {
    onLift(m);
  } else if (m.type === 'progress') {
    status.textContent = `Calcul… ${m.evaluated} décos testés`;
  } else if (m.type === 'manual' && m.id === runId && m.who === 'off' && OFF.on) {
    OFF.data = m; OFF.choice = 0;
    const ok = (m.checks || []).filter((c) => c.passes).length;
    status.textContent = m.takeoff.launchOk ? `${ok} atterro${ok > 1 ? 's' : ''} officiel${ok > 1 ? 's' : ''} atteignable${ok > 1 ? 's' : ''}` : 'Envol impossible ici';
    applyOfficial();
  } else if (m.type === 'manual' && m.id === runId && man.on) {
    man.data = m; man.choice = 0;
    status.textContent = m.check ? (m.check.passes ? 'Ça passe ✓' : 'Ne passe pas ✗') : `${m.proposals.length} atterro${m.proposals.length > 1 ? 's' : ''} atteignable${m.proposals.length > 1 ? 's' : ''}`;
    applyManual();
  } else if (m.type === 'result' && m.id === runId && !man.on && !OFF.on) {
    last = autoLast = m;
    const nWood = m.results.filter((r) => r.wooded).length;
    status.textContent = `${m.candidates.toLocaleString('fr')} décos candidats` +
      (params.includeForest ? ` · forêt incluse (${nWood} boisé${nWood > 1 ? 's' : ''} dans le top)` : '') +
      ` · ${(m.ms / 1000).toFixed(1)} s`;
    selected = 0;
    showResults(true);
    document.getElementById('loader').classList.add('done');
  }
};
let debounce = null;
function run() {
  clearTimeout(debounce);
  if (man.on) { if (man.takeoff >= 0) runManual(); return; }
  if (OFF.on) { if (OFF.sel >= 0) runOfficial(); else applyOfficial(); return; }
  if (!ZONE.ran || !ZONE.rect) { zoneIdle(); return; }
  debounce = setTimeout(() => {
    runId++;
    status.textContent = 'Calcul…';
    worker.postMessage({ type: 'run', id: runId, params: zoneParams(), valleys: { rect: ZONE.rect } });
  }, 200);
}

// ---------------------------------------------------------------- réglages
const fmt = {
  finesse: (v) => v.toFixed(1), margin: (v) => `${v} m`, arrivalMargin: (v) => `${v} m`,
  slopeMin: (v) => `${v}°`, slopeMax: (v) => `${v}°`,
  launchRun: (v) => `${v} m`, treeHeight: (v) => (v ? `${v} m` : 'ignorée'),
  windSpeed: (v) => (v ? `${v} km/h` : 'nul'), windFrom: (v) => `${compassName(v)} (${v}°)`,
};
for (const key of Object.keys(fmt)) {
  const el = document.getElementById(key);
  el.value = params[key];
  const upd = () => {
    params[key] = +el.value;
    document.getElementById('v-' + key).textContent = fmt[key](params[key]);
    document.getElementById('wind-dir-ctrl').style.opacity = params.windSpeed ? 1 : 0.4;
    requestAnimationFrame(drawRose);
  };
  upd();
  el.addEventListener('input', () => { upd(); run(); });
}
// sélecteur de vallée
const vsel = document.getElementById('valley-select');
for (const v of [{ id: 'massif', name: 'Massif' }, ...VALLEYS.map((x) => ({ id: x.id, name: x.name.replace(/^(Vallée (de |d')|Le )/, '') }))]) {
  const b = document.createElement('button');
  b.textContent = v.name; b.dataset.id = v.id;
  b.className = v.id === valleySel ? 'on' : '';
  b.addEventListener('click', () => {
    if (valleySel === v.id) return;
    valleySel = v.id;
    [...vsel.children].forEach((c) => c.classList.toggle('on', c.dataset.id === v.id));
    document.querySelector('.brand .sub').textContent = (valleySel === 'massif' ? '' : ZONE_LABEL() + ' · ') + 'Décos, atterros et météo en 3D';
    run(); // les résultats arrivent et la caméra vole vers le n°1
  });
  vsel.appendChild(b);
}
// mode d'affichage : top 5 global, ou top 5 par quart de rose
const msel = document.getElementById('mode-select');
const rsel = document.getElementById('rank-select');
vsel.style.display = 'none'; rsel.style.display = 'none'; // remplacés par la recherche dans une zone tracée
// Vol rando, recherche dans une zone : rectangle tracé sur la carte (décos limités à la zone, atterros partout)
const ZONE = { rect: null, box: null, arm: false, ran: false, dirs: Array(8).fill(true), useWind: true, line: null };
const DIR8 = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const setModeUI = () => {
  const mode = appMode();
  [...msel.children].forEach((c) => c.classList.toggle('on', c.dataset.mode === mode));
  msel.style.display = mode === 'official' ? 'none' : '';
  document.getElementById('res-title').textContent = mode === 'official' ? 'Décos et atterros répertoriés'
    : mode === 'manual' ? 'Vol rando · déco au choix' : 'Vol rando · meilleurs décos d\'une zone';
  document.getElementById('res-hint').hidden = true;
  renderer.domElement.style.cursor = mode === 'manual' || ZONE.arm ? 'crosshair' : '';
  if (ZONE.line) ZONE.line.visible = mode === 'search';
};
let randoSub = 'manual';
function setAppMode(mode) {
  if (mode === appMode()) return;
  OFF.on = mode === 'official'; man.on = mode === 'manual';
  if (mode !== 'official') randoSub = mode;
  ZONE.arm = false; controls.enabled = true;
  setModeUI(); paintOverlay(); drawProfile();
  if (mode === 'manual') { if (man.takeoff >= 0) runManual(); else applyManual(); return; }
  if (mode === 'official') {
    OFF.flown = -1; status.textContent = `${OFF.takeoffs.length} décos · ${OFF.landings.length} atterros`;
    if (OFF.sel < 0) { const h = home(); flyTo(h.target, h.pos); }
    run(); return;
  }
  if (ZONE.ran) run(); else zoneIdle();
}
msel.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setAppMode(b.dataset.mode)));
setModeUI();
// onglets du haut : « Officiels » et « Vol rando » choisissent aussi le mode ; un 2e clic (ou ▴) replie le panneau
{
  const tabsEl = document.getElementById('tabs'), panelEl = document.getElementById('panel');
  let cur = null; // au démarrage : panneau replié, carte en (presque) plein écran
  const show = () => {
    tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === cur));
    panelEl.querySelectorAll('section[data-tab]').forEach((sec) => sec.classList.toggle('off-tab', !sec.dataset.tab.split(' ').includes(cur)));
    panelEl.classList.toggle('folded', !cur); tabsEl.classList.toggle('folded', !cur);
    document.getElementById('profile').classList.toggle('wide', !cur); document.getElementById('timebar').classList.toggle('wide', !cur);
    panelEl.scrollTop = 0;
  };
  let lastTab = 'off';
  tabsEl.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.tab;
    if (t === 'off') setAppMode('official');
    if (t === 'rando') setAppMode(randoSub);
    cur = cur === t ? null : t; if (cur) lastTab = cur; show();
  }));
  document.getElementById('tabs-fold').addEventListener('click', () => { cur = cur ? null : lastTab; show(); });
  show();
}
// ---------------------------------------------------------------- choix du massif (clic sur le nom en haut à gauche)
{
  const sub = document.querySelector('.brand .sub');
  const btn = document.createElement('button');
  btn.className = 'region-btn'; btn.title = 'Changer de massif';
  btn.innerHTML = `${REGION.short} <span>▾</span>`;
  document.querySelector('.brand .logo').after(btn);
  const menu = document.createElement('div');
  menu.className = 'region-menu glass'; menu.hidden = true;
  menu.innerHTML = Object.values(REGIONS).map((r) => `<a href="${r.id === 'vosges' ? './' : `./?zone=${r.id}`}" class="${r.id === REGION.id ? 'on' : ''}">${r.name}</a>`).join('');
  document.body.appendChild(menu);
  btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; });
  document.addEventListener('click', () => { menu.hidden = true; });
  sub.dataset.region = REGION.name;
}
// ---------------------------------------------------------------- mode téléphone
// Petit écran : barre du temps en haut, boutons d'affichage, panneau du bas repliable avec deux onglets
// (Décos officiels / Manuel). Météo, réglages, recherche par zone et profil de vol sont masqués.
const PHONE = matchMedia('(max-width: 760px)').matches ||
  (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600);
if (PHONE) {
  document.body.classList.add('phone');
  const tabsEl = document.getElementById('tabs'), panelEl = document.getElementById('panel');
  panelEl.prepend(tabsEl); // les onglets deviennent l'en-tête du panneau du bas
  const rb = document.querySelector('.region-btn'); // choix du massif : dans l'en-tête du panneau
  if (rb) tabsEl.insertBefore(rb, document.getElementById('tabs-fold'));
  tabsEl.querySelector('[data-tab=off]').textContent = 'Décos';
  tabsEl.querySelector('[data-tab=rando]').textContent = 'Manuel';
  // poignée : toucher l'en-tête (hors onglets) replie / déplie ; glisser vers le bas replie, vers le haut déplie
  const fold = document.getElementById('tabs-fold');
  const isFolded = () => panelEl.classList.contains('folded');
  tabsEl.addEventListener('click', (e) => { if (e.target === tabsEl || e.target.id === 'peek') fold.click(); });
  let y0 = null;
  tabsEl.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  tabsEl.addEventListener('touchend', (e) => {
    if (y0 == null) return;
    const dy = e.changedTouches[0].clientY - y0; y0 = null;
    if ((dy > 35 && !isFolded()) || (dy < -35 && isFolded())) fold.click();
  });
  // résumé visible panneau réduit : site / déco choisi et verdict
  const peek = document.createElement('div');
  peek.id = 'peek';
  tabsEl.appendChild(peek);
}
document.querySelector('.brand .sub').textContent = (valleySel === 'massif' ? '' : ZONE_LABEL() + ' · ') + 'Décos, atterros et météo en 3D';
// ---------------------------------------------------------------- rose des orientations
const rose = document.getElementById('rose');
const R0 = 24, R1 = 102;
const pt = (az, r) => [Math.sin(az * Math.PI / 180) * r, -Math.cos(az * Math.PI / 180) * r].map((v) => v.toFixed(1));
const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
function wedge(i, r0, r1) {
  const a0 = i * 22.5 - 11.25 + 0.9, a1 = i * 22.5 + 11.25 - 0.9;
  const [x0, y0] = pt(a0, r1), [x1, y1] = pt(a1, r1), [x2, y2] = pt(a1, r0), [x3, y3] = pt(a0, r0);
  return `M${x0},${y0} A${r1},${r1} 0 0 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 0 0 ${x3},${y3}Z`;
}
function drawRose() {
  const counts = last?.sectorCounts || new Array(16).fill(0);
  const max = Math.max(1, ...counts);
  let h = '';
  for (let i = 0; i < 16; i++) {
    const pr = R0 + (R1 - R0) * Math.sqrt(counts[i] / max);
    h += `<g class="sec${params.sectors[i] ? ' on' : ''}"><path class="bg" d="${wedge(i, R0, R1)}"/>` +
      (counts[i] ? `<path class="petal" d="${wedge(i, R0, pr)}"/>` : '') +
      `<title>Déco face ${compassName(i * 22.5)} : ${counts[i].toLocaleString('fr')} cellules possibles</title></g>`;
  }
  h += `<circle class="ring" r="${(R0 + R1) / 2}"/><circle class="ring" r="${R0}"/>`;
  ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'].forEach((n, t) => {
    const [x, y] = pt(t * 45, 116);
    h += `<text x="${x}" y="${+y + 4}" text-anchor="middle" class="${t % 2 ? '' : 'card'}">${n}</text>`;
  });
  if (params.windSpeed > 0) { // flèche de vent : vient de windFrom, pointe vers le centre
    const [tx, ty] = pt(params.windFrom, R0 - 2), [bx, by] = pt(params.windFrom, 128);
    const [l1x, l1y] = pt(params.windFrom + 14, R0 + 12), [l2x, l2y] = pt(params.windFrom - 14, R0 + 12);
    h += `<g class="wind"><line x1="${bx}" y1="${by}" x2="${tx}" y2="${ty}" stroke="#38d9f5" stroke-width="2.5" stroke-dasharray="5 3"/>` +
      `<path d="M${tx},${ty} L${l1x},${l1y} L${l2x},${l2y}Z" fill="#38d9f5"/></g>`;
  }
  if (params.byQuadrant) for (const a of [45, 135, 225, 315]) {
    const [x0, y0] = pt(a, R0), [x1, y1] = pt(a, 124);
    h += `<line class="qline" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>`;
  }
  const res = last?.results || [];
  const maxD = Math.max(1, ...res.map((r) => r.dist));
  res.forEach((r, idx) => {
    const [x, y] = pt(r.aspect, R0 + (R1 - R0) * (0.3 + 0.7 * r.dist / maxD));
    const c = tagColor(r), t = tag(r, idx);
    h += `<g class="res${idx === selected ? ' sel' : ''}"><circle cx="${x}" cy="${y}" r="${t.length > 1 ? 9 : 8}"${c && idx !== selected ? ` style="fill:${c}"` : ''}/><text x="${x}" y="${+y + 3}" text-anchor="middle">${t}</text></g>`;
  });
  rose.innerHTML = h;
  const n = params.sectors.filter(Boolean).length;
  const names = params.sectors.map((on, i) => (on ? compassName(i * 22.5) : null)).filter(Boolean);
  document.getElementById('v-sectors').textContent = n === 16 ? 'toutes' : n === 0 ? 'aucune' : n <= 4 ? names.join(', ') : `${n}/16 secteurs`;
  document.getElementById('rose-wind').disabled = !params.windSpeed;
}
const secAt = (e) => {
  const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(rose.getScreenCTM().inverse());
  const rr = Math.hypot(q.x, q.y);
  return rr < 10 || rr > 128 ? -1 : sectorOf(Math.atan2(q.x, -q.y) * 180 / Math.PI);
};
let painting = null;
rose.addEventListener('pointerdown', (e) => {
  const i = secAt(e); if (i < 0) return;
  rose.setPointerCapture(e.pointerId);
  painting = !params.sectors[i]; params.sectors[i] = painting; drawRose();
});
rose.addEventListener('pointermove', (e) => {
  if (painting === null) return;
  const i = secAt(e);
  if (i >= 0 && params.sectors[i] !== painting) { params.sectors[i] = painting; drawRose(); }
});
const endPaint = () => { if (painting !== null) { painting = null; run(); } };
rose.addEventListener('pointerup', endPaint);
rose.addEventListener('pointercancel', endPaint);
document.querySelectorAll('.rose-btns button').forEach((b) => b.addEventListener('click', () => {
  const mode = b.dataset.preset;
  for (let i = 0; i < 16; i++) {
    params.sectors[i] = mode === 'all' ? true : mode === 'none' ? false : angDiff(i * 22.5, params.windFrom) <= 45;
  }
  drawRose(); run();
}));
drawRose();

const forestBox = document.getElementById('includeForest');
forestBox.checked = params.includeForest;
forestBox.addEventListener('change', () => { params.includeForest = forestBox.checked; run(); });
document.getElementById('lay-photo').addEventListener('change', (e) => { orthoHD.on = e.target.checked; updateHires(); });
document.getElementById('lay-power').addEventListener('change', (e) => { powerGroup.visible = e.target.checked; });
document.getElementById('lay-air').addEventListener('change', (e) => { if (air) air.visible = e.target.checked; });
if (!air) document.getElementById('lay-air').closest('label').hidden = true;
// plein écran (ordinateur, Android, iPad ; sur iPhone : « Ajouter à l'écran d'accueil »)
{
  const fs = document.getElementById('fs-btn'), el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  const standalone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone;
  if (req && !standalone) {
    fs.hidden = false;
    const isFs = () => document.fullscreenElement || document.webkitFullscreenElement;
    fs.addEventListener('click', () => {
      if (isFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else req.call(el, { navigationUI: 'hide' })?.catch?.(() => {});
    });
    const upd = () => fs.classList.toggle('on', !!isFs());
    document.addEventListener('fullscreenchange', upd); document.addEventListener('webkitfullscreenchange', upd);
  }
}
// boutons rapides sur la carte : reflètent et basculent les cases des panneaux
document.querySelectorAll('#quick [data-for]').forEach((b) => {
  const box = document.getElementById(b.dataset.for);
  const sync = () => { b.classList.toggle('on', box.checked); b.hidden = !!box.closest('[hidden]') && b.dataset.for !== 'lay-power' || (b.dataset.for === 'lay-air' && !air); };
  b.addEventListener('click', () => box.click());
  box.addEventListener('change', sync);
  sync(); setTimeout(sync, 0);
});
// ciel et lointains façon dessin animé : bleu franc, horizon doré, montagnes lointaines bleutées
for (const [n, c] of Object.entries({ top: '#3d8fe0', mid: '#9fd0f0', bot: '#dfe8ea' })) sky.material.uniforms[n].value.set(c);
scene.fog.color.set('#c6dcee'); if (!VIEW2D.on) scene.fog.near = 30000;
document.getElementById('lay-roads').addEventListener('change', (e) => { roadGroup.visible = e.target.checked; roadAt = null; });
document.getElementById('lay-props').addEventListener('change', (e) => { props.visible = e.target.checked; });
document.getElementById('lay-massif').addEventListener('change', (e) => { massifGroup.visible = e.target.checked; });
document.getElementById('lay-places').addEventListener('change', (e) => { placesGroup.visible = e.target.checked; });
document.getElementById('lay-bt').addEventListener('change', (e) => { if (powerGroup.userData.bt) powerGroup.userData.bt.visible = e.target.checked; });
const wireBox = document.getElementById('avoidWires');
wireBox.checked = params.avoidWires;
wireBox.disabled = !power;
wireBox.addEventListener('change', () => { params.avoidWires = wireBox.checked; run(); });
for (const id of ['lay-reach', 'lay-takeoffs', 'lay-landings', 'lay-valley']) {
  document.getElementById(id).addEventListener('change', paintOverlay);
}

// faces au vent : le vent est lu ici par blocs de 200 m, les faces sont classées dans le worker
const lift = new LiftMap({ parent: world, cellCenter: (i, j) => [worldX(i * 2 + 0.5), worldZ(j * 2 + 0.5)] });
const LIFT = { on: document.getElementById('lay-lift').checked, off: 0, key: '', pending: '' };
function requestLift() {
  const lg = document.getElementById('alegend');
  lg.hidden = !(LIFT.on && wind && grid?.lift);
  document.body.classList.toggle('lift-on', !lg.hidden);
  if (lg.hidden) return;
  const t = Math.round(wT), key = `${t}|${LIFT.off}|${MODEL_ID}`;
  if (key === LIFT.key || LIFT.pending) { if (key !== LIFT.key) LIFT.want = true; return; }
  const { BW, BH, alt } = grid.lift, bu = new Float32Array(BW * BH), bv = new Float32Array(BW * BH), tmp = [0, 0];
  for (let bj = 0; bj < BH; bj++) for (let bi = 0; bi < BW; bi++) {
    const i = Math.min(grid.W - 1, bi * LIFT_BLOCK + 2), j = Math.min(grid.H - 1, bj * LIFT_BLOCK + 2);
    const [x, y] = toL93(worldX(i * 2 + 0.5), worldZ(j * 2 + 0.5)), b = bj * BW + bi;
    wind.field.sample(x, y, alt[b] + 50 + LIFT.off, t, tmp);
    bu[b] = tmp[0]; bv[b] = tmp[1];
  }
  LIFT.pending = key; LIFT.want = false;
  worker.postMessage({ type: 'lift', key, bu, bv, BW }, [bu.buffer, bv.buffer]);
}
function onLift(m) {
  LIFT.key = m.key; LIFT.pending = '';
  lift.set(m, grid.W, grid.H); lift.on = LIFT.on;
  paintOverlay();
  if (LIFT.want) requestLift(); // l'heure a changé pendant le calcul
}
document.getElementById('lay-lift').addEventListener('change', (e) => {
  LIFT.on = e.target.checked; lift.on = LIFT.on;
  requestLift(); paintOverlay();
});
document.querySelectorAll('#lift-off button').forEach((b) => b.addEventListener('click', () => {
  LIFT.off = +b.dataset.off;
  document.querySelectorAll('#lift-off button').forEach((x) => x.classList.toggle('on', x === b));
  requestLift();
}));

function compassName(deg) {
  const n = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  return n[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

// ---------------------------------------------------------------- calque d'analyse
function paintOverlay() {
  if (!grid) return;
  const { W, H } = grid;
  const valley = new Uint8Array(W * H);
  for (const v of valleyIdx()) { const vm = grid.valleys[v]; for (let k = 0; k < W * H; k++) if (vm[k]) valley[k] = 1; }
  const d = new Uint8Array(W * H * 4);
  const put = (k, r, g, b, a) => {
    const o = k * 4, A = a / 255, B = d[o + 3] / 255, out = A + B * (1 - A);
    if (out <= 0) return;
    d[o] = (r * A + d[o] * B * (1 - A)) / out; d[o + 1] = (g * A + d[o + 1] * B * (1 - A)) / out;
    d[o + 2] = (b * A + d[o + 2] * B * (1 - A)) / out; d[o + 3] = out * 255;
  };
  const on = (id) => document.getElementById(id).checked;
  const showValley = on('lay-valley');
  for (let k = 0; k < W * H; k++) if (!valley[k] && showValley) put(k, 8, 14, 28, 110);
  if (LIFT.on && lift.cls && lift.W === W) lift.paint(put);
  if (last && on('lay-landings')) for (let k = 0; k < W * H; k++) if (last.land[k]) put(k, 95, 224, 138, 120);
  if (last && on('lay-takeoffs')) for (const k of last.takeoffs) put(k, 255, 138, 61, 200);
  const r = last?.results[selected];
  if (r && on('lay-reach') && (appMode() !== 'official' || VIEW2D.on || OFF.takeoffs[OFF.sel]?.pick)) { // zone de finesse : vol rando, vue 2D ou point cliqué
    for (let k = 0; k < W * H; k++) if (r.reach[k]) put(k, 56, 217, 245, 70);
  }
  if (showValley) {
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      const k = j * W + i;
      if (valley[k] && (!valley[k - 1] || !valley[k + 1] || !valley[k - W] || !valley[k + W])) put(k, 255, 255, 255, 200);
    }
  }
  const tex = new THREE.DataTexture(d, W, H);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  overlayUniform.value.dispose();
  overlayUniform.value = tex;
}

// ---------------------------------------------------------------- marqueurs & trajectoires
const markers = new THREE.Group();
world.add(markers);
let gliders = [];
const lineMats = [];
const geoCache = new Map();

function clearMarkers() {
  for (const o of [...markers.children]) {
    o.traverse((c) => {
      if (c.isCSS2DObject) c.element.remove();
      c.geometry?.dispose?.();
    });
    markers.remove(o);
  }
  gliders = [];
  lineMats.length = 0;
}

function smoothPath(r) {
  // trajectoire Dijkstra (marches de 40 m) → courbe lissée en coordonnées monde
  const pts = r.path.filter((_, t, a) => t % 3 === 0 || t === a.length - 1)
    .map((p) => new THREE.Vector3(worldX(p.i * 2 + 0.5), p.alt, worldZ(p.j * 2 + 0.5)));
  if (pts.length < 2) pts.push(pts[0].clone().add(new THREE.Vector3(1, -1, 0)));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const n = Math.max(40, Math.round(r.pathLength / 25));
  return curve.getSpacedPoints(n);
}

function buildMarkers() {
  clearMarkers();
  if (!last) return;
  const selQ = last.results[selected]?.quad;
  last.results.forEach((r, idx) => {
    const g = new THREE.Group();
    g.userData.idx = idx;
    const active = idx === selected;
    const pts = smoothPath(r);
    const showLine = !params.byQuadrant || r.quad === selQ; // en mode orientation : trajectoires du quart choisi

    // ligne de vol (dégradé orange → vert)
    const pos = [], col = [];
    const c0 = new THREE.Color(r.fail ? '#ff5d5d' : '#ff8a3d'), c1 = new THREE.Color(r.fail ? '#ff2d55' : '#5fe08a');
    pts.forEach((p, t) => {
      pos.push(p.x, p.y, p.z);
      const c = c0.clone().lerp(c1, t / (pts.length - 1));
      col.push(c.r, c.g, c.b);
    });
    const lg = new LineGeometry(); lg.setPositions(pos); lg.setColors(col);
    const lm = new LineMaterial({ linewidth: active ? 4 : 2, vertexColors: true, transparent: true, opacity: active ? 1 : 0.55, worldUnits: false });
    lm.resolution.set(innerWidth, innerHeight);
    lineMats.push(lm);
    const line = new Line2(lg, lm); line.computeLineDistances();
    if (showLine && !r.noLanding) g.add(line);

    // rideau vertical entre la trajectoire et le sol : montre la marge au relief
    if (active && !r.noLanding) {
      const cp = [], ca = [];
      for (const p of pts) {
        const gy = groundAt(p.x, p.z);
        cp.push(p.x, p.y, p.z, p.x, gy, p.z);
        ca.push(0.85, 0.2);
      }
      const ci = [];
      for (let t = 0; t < pts.length - 1; t++) { const a = t * 2; ci.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
      const cg = new THREE.BufferGeometry();
      cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
      cg.setAttribute('alpha', new THREE.Float32BufferAttribute(ca, 1));
      cg.setIndex(ci);
      const cm = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { color: { value: new THREE.Color('#ffb37a') } },
        vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 color; varying float vA; void main(){ gl_FragColor = vec4(color, vA * 0.35); }',
      });
      g.add(new THREE.Mesh(cg, cm));

      // voile animée
      if (!r.fail) {
      const glider = makeGlider();
      g.add(glider);
      gliders.push({ obj: glider, pts, speed: Math.min(0.12, 400 / r.pathLength) });
      }
    }

    // mât + étiquette au déco
    const top = pts[0];
    const poleH = 260;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, poleH, 8),
      new THREE.MeshBasicMaterial({ color: active ? '#ff8a3d' : '#ffffff', transparent: true, opacity: active ? 0.95 : 0.6 }));
    pole.position.set(top.x, r.alt + poleH / 2, top.z);
    g.add(pole);
    const el = document.createElement('div');
    el.className = 'pin' + (active ? ' active' : ' dim') + (r.wooded ? ' wood' : '') + (params.byQuadrant && !active ? ' mini' : '');
    el.innerHTML = `<span class="n">${tag(r, idx)}</span><span class="km">${(r.dist / 1000).toFixed(1)} km${r.wooded ? ' 🌲' : ''}</span>`;
    if (tagColor(r)) el.querySelector('.n').style.background = tagColor(r);
    el.addEventListener('click', () => select(idx));
    const lbl = new CSS2DObject(el);
    lbl.position.set(top.x, r.alt + poleH, top.z);
    g.add(lbl);

    if (r.noLanding) { markers.add(g); return; }
    // anneau à l'atterro
    const end = pts[pts.length - 1];
    const lx = end.x, lz = end.z, ly = groundAt(lx, lz);
    const ring = new THREE.Mesh(new THREE.RingGeometry(45, 70, 40),
      new THREE.MeshBasicMaterial({ color: r.fail ? '#ff5d5d' : '#5fe08a', transparent: true, opacity: active ? 0.95 : 0.5, side: THREE.DoubleSide, depthTest: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(lx, ly + 6, lz);
    ring.renderOrder = 2;
    g.add(ring);
    if (active) {
      const le = document.createElement('div');
      le.className = 'lz';
      le.textContent = r.manual ? `${manOpts()[OFF.on ? OFF.choice : man.choice]?.label} · ${Math.round(r.landAlt)} m` : `Atterro ${tag(r, idx)} · ${Math.round(r.landAlt)} m`;
      if (r.fail) le.classList.add('fail');
      const ll = new CSS2DObject(le);
      ll.position.set(lx, ly + 20, lz);
      g.add(ll);
    }
    markers.add(g);
  });
  if (OFF.on) siteMarkers();
  // mode manuel / officiel : les autres atterros proposés, cliquables
  if ((man.on && man.data) || (OFF.on && OFF.data && OFF.sel >= 0)) manOpts().forEach((o, n) => {
    if (o.official && !o.passes) return; // atterros officiels hors de portée : seulement dans la liste
    if (n === man.choice) return;
    const lx = worldX(o.li * 2 + 0.5), lz = worldZ(o.lj * 2 + 0.5), ly = groundAt(lx, lz);
    const ring = new THREE.Mesh(new THREE.RingGeometry(35, 55, 32),
      new THREE.MeshBasicMaterial({ color: o.passes === false ? '#ff5d5d' : '#5fe08a', transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthTest: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(lx, ly + 6, lz); ring.renderOrder = 2;
    markers.add(ring);
    const el = document.createElement('div');
    el.className = 'lz pick';
    el.textContent = o.mine ? 'Mon atterro' : o.short;
    if (o.official) el.classList.add('site');
    el.title = `${(o.dist / 1000).toFixed(1)} km · arrivée ${o.passes === false ? 'impossible' : `+${Math.round(o.arrivalHeight)} m`}`;
    el.addEventListener('click', () => chooseOpt(n));
    const lbl = new CSS2DObject(el); lbl.position.set(lx, ly + 20, lz);
    markers.add(lbl);
  });
}

function makeGlider() {
  // petite voile stylisée : aile en arc + suspentes
  const g = new THREE.Group();
  const wingShape = new THREE.TorusGeometry(38, 7, 6, 24, Math.PI * 0.8);
  const wing = new THREE.Mesh(wingShape, new THREE.MeshStandardMaterial({ color: '#ff4f6d', emissive: '#ff2d55', emissiveIntensity: 0.6 }));
  wing.rotation.z = Math.PI * 0.1;
  wing.position.y = 10;
  wing.scale.set(1, 0.55, 1.4);
  g.add(wing);
  const pilot = new THREE.Mesh(new THREE.SphereGeometry(7, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  pilot.position.y = -18;
  g.add(pilot);
  return g;
}

// ---------------------------------------------------------------- panneau résultats
const list = document.getElementById('results');
const names = new Map();

const gp = (lo, la) => `https://www.geoportail.gouv.fr/carte?c=${lo.toFixed(5)},${la.toFixed(5)}&z=16&l0=ORTHOIMAGERY.ORTHOPHOTOS::GEOPORTAIL:OGC:WMTS(1)&l1=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2::GEOPORTAIL:OGC:WMTS(0.6)&permalink=yes`;

// Fiche complète d'un déco
function card(r, idx) {
  const [lon, lat] = toLonLat(worldX(r.i * 2 + 0.5), worldZ(r.j * 2 + 0.5));
  const [llon, llat] = toLonLat(worldX(r.li * 2 + 0.5), worldZ(r.lj * 2 + 0.5));
  const li = document.createElement('li');
  li.className = 'card' + (idx === selected ? ' active' : '');
  li.innerHTML = `
    <div class="rank"${tagColor(r) ? ` style="background:${tagColor(r)}"` : ''}>${tag(r, idx)}</div>
    <div class="top"><span class="dist">${(r.dist / 1000).toFixed(2)} <small>km</small></span><span class="name" data-name>…</span></div>
    <div class="facts">
      <span>Déco <b>${Math.round(r.alt)} m</b></span>
      <span>Pente <b>${Math.round(r.slope)}°</b></span>
      ${r.wooded ? `<span class="badge wood" title="Le déco est en forêt d'après la BD Forêt IGN : il faudrait défricher.">Boisé · ${Math.round((1 - r.openFrac) * 100)} %</span>` : ''}
      <span>Face <b>${compassName(r.aspect)}</b></span>
      <span>Atterro <b>${Math.round(r.landAlt)} m</b></span>
      <span>Arrivée <b>+${Math.round(r.arrivalHeight)} m</b></span>
    </div>
    <div class="links"><a href="${gp(lon, lat)}" target="_blank" rel="noopener">Déco sur Géoportail</a><a href="${gp(llon, llat)}" target="_blank" rel="noopener">Atterro</a></div>`;
  li.addEventListener('click', (e) => { if (e.target.tagName !== 'A') select(idx); });
  placeName(lon, lat).then((n) => { const el = li.querySelector('[data-name]'); el.textContent = n; el.title = n; });
  return li;
}

// Mode orientation : tableau compact 2×2 (N E / O S, dans le sens horaire) + fiche du déco choisi
function quadGrid() {
  const li = document.createElement('li');
  li.className = 'qgrid';
  for (const q of [0, 1, 3, 2]) {
    const Q = QUADS[q];
    const box = document.createElement('div');
    box.className = 'qb' + (last.results[selected]?.quad === q ? ' on' : '');
    box.style.setProperty('--q', Q.color);
    const rows = last.results.map((r, idx) => [r, idx]).filter(([r]) => r.quad === q);
    box.innerHTML = `<div class="qh"><span class="qk">${Q.k}</span>${Q.name}<small>${Q.range}</small></div>` +
      (rows.length ? rows.map(([r, idx]) => `<button class="qr${idx === selected ? ' on' : ''}" data-idx="${idx}" title="Face ${compassName(r.aspect)} · pente ${Math.round(r.slope)}°${r.wooded ? ' · boisé' : ''}">` +
        `<span class="qn">${r.qrank}</span><b>${(r.dist / 1000).toFixed(1)}</b><small>km</small><span class="qa">${Math.round(r.alt)} m${r.wooded ? ' 🌲' : ''}</span></button>`).join('')
        : '<div class="qe">aucun déco</div>');
    box.querySelectorAll('.qr').forEach((b) => b.addEventListener('click', () => select(+b.dataset.idx)));
    li.appendChild(box);
  }
  return li;
}

function updatePeek() {
  const el = document.getElementById('peek');
  if (!el) return;
  const r = last?.results?.[selected];
  let txt = '';
  if (r && !r.noLanding) {
    const name = OFF.on && OFF.sel >= 0 ? OFF.takeoffs[OFF.sel].name : `Déco ${Math.round(r.alt)} m`;
    txt = `${name} · ${r.fail ? '✗ ne passe pas' : `✓ ${(r.dist / 1000).toFixed(1)} km, +${Math.round(r.arrivalHeight)} m`}`;
  } else if (man.on) txt = man.takeoff < 0 ? 'Touchez le relief pour placer le déco' : '✗ aucun atterro atteignable';
  el.textContent = txt;
}
function renderList() {
  updatePeek();
  list.innerHTML = '';
  if (man.on) { list.appendChild(manualPanel()); return; }
  if (OFF.on) { list.appendChild(officialPanel()); return; }
  list.appendChild(zonePanel());
  if (!ZONE.ran) return;
  const res = last.results;
  if (!res.length) {
    list.insertAdjacentHTML('beforeend', '<li class="empty">Aucun déco de la zone ne permet de rejoindre un atterro avec ces paramètres. Essayez plus d\'orientations, la forêt incluse, ou une zone plus grande.</li>');
    return;
  }
  if (params.byQuadrant) {
    list.appendChild(quadGrid());
    list.appendChild(card(res[selected], selected));
    return;
  }
  res.forEach((r, idx) => list.appendChild(card(r, idx)));
  if (res.length < 3) {
    list.insertAdjacentHTML('beforeend', `<li class="empty">Seulement ${res.length} site${res.length > 1 ? 's' : ''} distinct${res.length > 1 ? 's' : ''} dans la zone avec ces paramètres : peu de pentes dégagées. Essayez la forêt incluse ou une pente min. plus faible (Réglages).</li>`);
  }
}

function showResults(fly = false) {
  renderList();
  paintOverlay();
  buildMarkers();
  drawProfile();
  drawRose();
  if (typeof updateWindUI === 'function') updateWindUI();
  if (!fly || !last.results.length || man.on || OFF.on) return;
  if (params.byQuadrant) { const h = home(); flyTo(h.target, h.pos); } // vue d'ensemble pour voir les 20 décos
  else flyToSpot(last.results[selected]);
}

function select(idx) {
  selected = idx;
  renderList();
  paintOverlay();
  buildMarkers();
  drawProfile();
  drawRose();
  updateWindUI();
  if (!man.on && !OFF.on) flyToSpot(last.results[idx]);
}

async function placeName(lon, lat) {
  const key = lon.toFixed(3) + ',' + lat.toFixed(3);
  if (names.has(key)) return names.get(key);
  const p = (async () => {
    try {
      // lieu-dit / rue la plus proche (base adresse IGN) ; en montagne souvent vide → commune la plus proche
      const rev = (index) => fetch(`https://data.geopf.fr/geocodage/reverse?lon=${lon}&lat=${lat}&index=${index}&limit=1`)
        .then((r) => r.json()).then((j) => j.features?.[0]?.properties);
      const p = await rev('address');
      if (p) {
        const where = p.type === 'housenumber' ? p.street : p.name;
        return [where, p.city].filter(Boolean).join(' · ') + (p.distance > 400 ? ' (env.)' : '');
      }
      const c = await rev('poi');
      return c ? `Au-dessus de ${c.toponym}` : `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    } catch { return `${lat.toFixed(4)}, ${lon.toFixed(4)}`; }
  })();
  names.set(key, p);
  return p;
}

// ---------------------------------------------------------------- mode manuel
function runManual() {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    runId++;
    status.textContent = 'Calcul…';
    worker.postMessage({ type: 'manual', id: runId, params: { ...params }, takeoff: man.takeoff, landing: man.landing });
  }, 120);
}
// options d'atterro : l'atterro choisi à la main (s'il y en a un) puis les propositions
function manOpts() {
  if (OFF.on) return offOpts();
  const d = man.data;
  if (!d) return [];
  const o = [];
  if (d.check) o.push({ ...d.check, label: 'Mon atterro', short: 'Mon atterro', mine: true });
  d.proposals.forEach((p, n) => o.push({ ...p, passes: true, label: `Atterro A${n + 1}`, short: `A${n + 1}` }));
  return o;
}
const pathLenCells = (path) => { let s = 0; for (let t = 1; t < path.length; t++) s += Math.hypot(path[t].i - path[t - 1].i, path[t].j - path[t - 1].j); return s * CELL * 2; };
function applyManual() {
  const d = man.data;
  if (!d || man.takeoff < 0) {
    last = { results: [], land: autoLast?.land || new Uint8Array(1), takeoffs: [], sectorCounts: autoLast?.sectorCounts, manual: true };
  } else {
    last = { results: [manResult(d, manOpts()[man.choice])], land: d.land, takeoffs: [], sectorCounts: autoLast?.sectorCounts, manual: true };
  }
  selected = 0;
  showResults(false);
}
function manResult(d, o, extra = {}) {
  const t = d.takeoff;
  const base = { manual: true, k: t.k, i: t.i, j: t.j, alt: t.alt, slope: t.slope, aspect: t.aspect, wooded: t.wooded, openFrac: t.openFrac, reach: d.reach, ...extra };
  return o
    ? { ...base, li: o.li, lj: o.lj, landAlt: o.landAlt, arrivalHeight: o.arrivalHeight, dist: o.dist, path: o.path, pathLength: pathLenCells(o.path), fail: o.passes === false }
    : { ...base, li: t.i, lj: t.j, landAlt: t.alt, arrivalHeight: 0, dist: 0, path: [{ i: t.i, j: t.j, alt: t.alt, ground: t.alt }], pathLength: 1, noLanding: true };
}
function chooseOpt(n) {
  if (OFF.on) { OFF.choice = n; applyOfficial(); return; }
  man.choice = n; applyManual();
}
function manualPanel() {
  const li = document.createElement('li');
  li.className = 'man';
  const d = man.data && man.takeoff >= 0 ? man.data : null;
  let h = `<div class="seg small man-steps">
    <button data-p="takeoff" class="${man.place === 'takeoff' ? 'on' : ''}">1 · Placer le déco</button>
    <button data-p="landing" class="${man.place === 'landing' ? 'on' : ''}"${man.takeoff < 0 ? ' disabled' : ''}>2 · Choisir l'atterro</button></div>
    <p class="hint">${man.place === 'takeoff' ? 'Cliquez sur le relief pour placer le déco.' : 'Cliquez sur le relief pour tester votre atterro, ou prenez un atterro proposé ci-dessous.'}</p>`;
  if (d) {
    const t = d.takeoff;
    const adj = Math.abs(((t.launchHdg - t.aspect + 540) % 360) - 180) > 1;
    h += `<div class="man-to"><div class="man-h"><span class="rank sm">D</span><b>${Math.round(t.alt)} m</b><span class="name" data-name>…</span></div>
      <div class="facts"><span>Pente <b>${Math.round(t.slope)}°</b></span><span>Face <b>${compassName(t.aspect)}</b></span>
      <span>Envol vers <b>${compassName(t.launchHdg)}</b>${adj ? ' (ajusté)' : ''}</span>
      ${t.wooded ? `<span class="badge wood">Boisé · ${Math.round((1 - t.openFrac) * 100)} %</span>` : ''}</div>
      ${!t.launchOk ? `<div class="verdict ko">✗ Envol impossible ici : le terrain ne descend pas assez vite devant le déco (envol tout droit sur ${params.launchRun} m, marge aux arbres comprise).</div>` : ''}
      ${t.launchOk && t.slope < params.slopeMin ? `<div class="warn">Pente faible (${Math.round(t.slope)}°) : décollage délicat sans vent.</div>` : ''}</div>`;
    const opts = manOpts(), o = opts[man.choice];
    if (o) h += verdictHtml(o);
    else if (t.launchOk) h += `<div class="verdict ko">✗ Aucun atterro répertorié n'est atteignable avec ${params.arrivalMargin} m d'arrivée. Cliquez un terrain pour voir ce qui manque.</div>`;
    if (opts.length) {
      h += `<div class="props">${opts.map((x, n) => `<button class="prop${n === man.choice ? ' on' : ''}${x.passes === false ? ' ko' : ''}" data-n="${n}">
        <span class="pk">${x.mine ? (x.passes ? '✓' : '✗') : x.short}</span><span class="pl">${x.mine ? 'Mon atterro' : ''}<b>${(x.dist / 1000).toFixed(1)}</b> km</span>
        <span class="pa">${x.passes === false ? 'ne passe pas' : `+${Math.round(x.arrivalHeight)} m`}</span>${x.far ? '<span class="pf">le plus loin</span>' : ''}</button>`).join('')}</div>`;
    }
  }
  li.innerHTML = h;
  li.querySelectorAll('.man-steps button').forEach((b) => b.addEventListener('click', () => { man.place = b.dataset.p; renderList(); }));
  li.querySelectorAll('.prop').forEach((b) => b.addEventListener('click', () => chooseOpt(+b.dataset.n)));
  if (d) {
    const [lon, lat] = toLonLat(worldX(d.takeoff.i * 2 + 0.5), worldZ(d.takeoff.j * 2 + 0.5));
    placeName(lon, lat).then((n) => { const el = li.querySelector('[data-name]'); if (el) { el.textContent = n; el.title = n; } });
  }
  return li;
}
function verdictHtml(o) {
  const km = (o.dist / 1000).toFixed(2), M = params.arrivalMargin;
  let h;
  if (o.passes !== false) {
    h = `<div class="verdict ok">✓ Ça passe : ${km} km, arrivée à <b>+${Math.round(o.arrivalHeight)} m</b> au-dessus de l'atterro (${Math.round(o.landAlt)} m), minimum demandé ${M} m.</div>`;
  } else if (o.reachable) {
    h = `<div class="verdict ko">✗ Trop juste : on arrive à +${Math.round(o.arrivalHeight)} m seulement (minimum ${M} m), il manque ${Math.round(M - o.arrivalHeight)} m.</div>`;
  } else if (o.straightArr >= M) {
    h = `<div class="verdict ko">✗ Bloqué par le relief : en ligne droite il resterait +${Math.round(o.straightArr)} m, mais aucune route ne garde ${params.margin} m de marge au relief (arbres compris).</div>`;
  } else {
    const fin = isFinite(o.finesseNeeded) ? `finesse sol nécessaire ≈ ${o.finesseNeeded.toFixed(1)} (réglée : ${params.finesse}${params.windSpeed ? ', plus le vent' : ''})` : 'l\'atterro est plus haut que le déco';
    h = `<div class="verdict ko">✗ Trop loin : il manque ${Math.round(M - o.straightArr)} m même en ligne droite sans relief (${fin}).</div>`;
  }
  if (o.mine && !o.isLanding) {
    const why = [];
    if (o.landSlope > params.landSlopeMax) why.push(`pente ${Math.round(o.landSlope)}°`);
    if (o.landOpen < 0.85) why.push(`boisé ${Math.round((1 - o.landOpen) * 100)} %`);
    if (o.landBuilt > 0.05) why.push('bâti');
    if (o.landWire && params.avoidWires) why.push('ligne électrique à moins de 80 m');
    h += `<div class="warn">Terrain non reconnu comme atterro${why.length ? ` (${why.join(', ')})` : ' (trop petit ou en bordure)'}.</div>`;
  }
  return h;
}
// ---------------------------------------------------------------- vol rando : recherche dans une zone
function zoneIdle() { // zone pas encore lancée : panneau seul, pas de résultats
  clearTimeout(debounce);
  last = { results: [], land: autoLast?.land || new Uint8Array(1), takeoffs: [], sectorCounts: autoLast?.sectorCounts };
  selected = 0;
  status.textContent = '';
  showResults(false);
}
// vent AROME moyen sur la zone, à hauteur de déco (sol + 100 m, au moins 1 100 m)
function zoneWind() {
  if (!wind || !ZONE.box) return null;
  const { x0, z0, x1, z1 } = ZONE.box;
  let su = 0, sv = 0, n = 0;
  for (const fx of [0.25, 0.5, 0.75]) for (const fz of [0.25, 0.5, 0.75]) {
    const wx = x0 + (x1 - x0) * fx, wz = z0 + (z1 - z0) * fz;
    const [x, y] = toL93(wx, wz), [u, v] = wind.sample(x, y, Math.max(groundAt(wx, wz) + 100, 1100), wT);
    su += u; sv += v; n++;
  }
  return toMeteo(su / n, sv / n);
}
function zoneParams() {
  const p = { ...params, topK: 3, byQuadrant: false, separation: 400 };
  // 8 orientations → 16 secteurs : un secteur intermédiaire est pris si l'une des deux orientations voisines l'est
  p.sectors = Array.from({ length: 16 }, (_, s) => (s % 2 ? ZONE.dirs[(s - 1) / 2] || ZONE.dirs[((s + 1) / 2) % 8] : ZONE.dirs[s / 2]));
  const w = ZONE.useWind ? zoneWind() : null;
  if (w) { p.windSpeed = Math.min(30, Math.round(w.kmh)); p.windFrom = Math.round(w.from); }
  return p;
}
function zonePanel() {
  const li = document.createElement('li');
  li.className = 'zone';
  if (ZONE.arm) {
    li.innerHTML = `<button class="big-btn armed" data-a="cancel">Cliquez-glissez sur la carte pour tracer la zone… (annuler)</button>
      <p class="hint">Vue du dessus, nord en haut. Les décos sont cherchés dans le rectangle ; les atterros peuvent être n'importe où.</p>`;
  } else if (!ZONE.rect) {
    li.innerHTML = `<p class="hint">Tracez un rectangle sur la carte autour du coin où vous comptez monter à pied : on vous propose les 3 meilleurs décos de la zone (vol le plus long jusqu'à un atterro, avec marge au relief).</p>
      <button class="big-btn" data-a="draw">✏︎ Tracer la zone sur la carte</button>`;
  } else {
    const { x0, z0, x1, z1 } = ZONE.box;
    const w = zoneWind();
    const windDirs = w && w.kmh >= 4 ? DIR8.map((_, d) => Math.abs(((w.from - d * 45 + 540) % 360) - 180) <= 50) : null;
    li.innerHTML = `<div class="row"><span>Zone ${((x1 - x0) / 1000).toFixed(1)} × ${((z1 - z0) / 1000).toFixed(1)} km</span><button class="link" data-a="draw">Redessiner</button></div>
      <h3 class="sub-h">Orientations du déco</h3>
      <div class="dirs">${DIR8.map((d, k) => `<button data-d="${k}" class="${ZONE.dirs[k] ? 'on' : ''}${windDirs?.[k] ? ' wind' : ''}">${d}</button>`).join('')}</div>
      <div class="row"><button class="link" data-a="all">Toutes</button>${windDirs ? `<button class="link" data-a="face">Face au vent ${MODEL_NAME} (${compassName(w.from)} ${Math.round(w.kmh)} km/h)</button>` : ''}</div>
      ${w ? `<label class="tog"><input type="checkbox" data-a="wind"${ZONE.useWind ? ' checked' : ''}/> Vent ${MODEL_NAME} dans le calcul <small class="muted">(${compassName(w.from)} ${Math.round(w.kmh)} km/h, ${fmtTime(wind.times[Math.round(wT)])})</small></label>` : ''}
      <div class="ctrl"><label>Finesse <b>${params.finesse.toFixed(1)}</b></label><input type="range" data-a="finesse" min="5" max="11" step="0.5" value="${params.finesse}" /></div>
      <label class="tog"><input type="checkbox" data-a="forest"${params.includeForest ? ' checked' : ''}/> Inclure les pentes boisées <small class="muted">(déco à défricher)</small></label>
      <button class="go" data-a="go">${ZONE.ran ? 'Relancer la recherche' : 'Chercher les 3 meilleurs décos'}</button>`;
  }
  const act = (a, e) => {
    if (a === 'draw') {
      ZONE.arm = true; controls.enabled = false; setModeUI(); renderList();
      // vue verticale, nord en haut : le rectangle tracé à l'écran est celui du terrain
      const tg = controls.target.clone(), h = Math.min(30000, Math.max(9000, camera.position.distanceTo(tg)));
      flyTo(tg, tg.clone().add(new THREE.Vector3(0, h, 1)), 900);
    }
    else if (a === 'cancel') { ZONE.arm = false; controls.enabled = true; setModeUI(); renderList(); }
    else if (a === 'all') { ZONE.dirs.fill(true); renderList(); }
    else if (a === 'face') { const w = zoneWind(); ZONE.dirs = DIR8.map((_, d) => Math.abs(((w.from - d * 45 + 540) % 360) - 180) <= 50); renderList(); }
    else if (a === 'wind') ZONE.useWind = e.target.checked;
    else if (a === 'forest') { const el = document.getElementById('includeForest'); el.checked = e.target.checked; params.includeForest = e.target.checked; }
    else if (a === 'finesse') { const el = document.getElementById('finesse'); el.value = e.target.value; params.finesse = +e.target.value; document.getElementById('v-finesse').textContent = params.finesse.toFixed(1); e.target.previousElementSibling.querySelector('b').textContent = params.finesse.toFixed(1); }
    else if (a === 'go') { ZONE.ran = true; run(); }
  };
  li.querySelectorAll('[data-a]').forEach((el) => el.addEventListener(el.tagName === 'INPUT' ? (el.type === 'range' ? 'input' : 'change') : 'click', (e) => act(el.dataset.a, e)));
  li.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => { ZONE.dirs[+b.dataset.d] = !ZONE.dirs[+b.dataset.d]; b.classList.toggle('on'); }));
  return li;
}
// rectangle drapé sur le relief
function drawZoneLine() {
  if (ZONE.line) { world.remove(ZONE.line); ZONE.line.geometry.dispose(); }
  const { x0, z0, x1, z1 } = ZONE.box, pts = [];
  const edge = (ax, az, bx, bz) => { const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 60)); for (let t = 0; t < n; t++) { const x = ax + (bx - ax) * t / n, z = az + (bz - az) * t / n; pts.push(x, groundAt(x, z) + 15, z); } };
  edge(x0, z0, x1, z0); edge(x1, z0, x1, z1); edge(x1, z1, x0, z1); edge(x0, z1, x0, z0); pts.push(pts[0], pts[1], pts[2]);
  const g = new LineGeometry(); g.setPositions(pts);
  const m = new LineMaterial({ color: '#ff8a3d', linewidth: 3, worldUnits: false, transparent: true, opacity: 0.95, dashed: false });
  m.resolution.set(innerWidth, innerHeight);
  ZONE.line = new Line2(g, m); ZONE.line.renderOrder = 3;
  world.add(ZONE.line);
}
{ // tracé : cliquer-glisser quand le bouton « Tracer » est armé
  const ray = new THREE.Raycaster();
  const hit = (e) => {
    ray.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
    return ray.intersectObjects(tiles)[0]?.point || null;
  };
  let drag = null; // { a: point de départ, box: rectangle en cours, prev: zone précédente }
  const boxOf = (p, q) => ({ x0: Math.max(-WM / 2, Math.min(p.x, q.x)), x1: Math.min(WM / 2, Math.max(p.x, q.x)), z0: Math.max(-HM / 2, Math.min(p.z, q.z)), z1: Math.min(HM / 2, Math.max(p.z, q.z)) });
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (ZONE.arm && e.button === 0) { const a = hit(e); if (a) drag = { a, box: null, prev: ZONE.box }; }
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const b = hit(e);
    if (b) { drag.box = ZONE.box = boxOf(drag.a, b); drawZoneLine(); }
  });
  renderer.domElement.addEventListener('pointerup', () => {
    if (!drag) return;
    const d = drag; drag = null;
    ZONE.arm = false; controls.enabled = true;
    const b = d.box;
    if (!b || b.x1 - b.x0 < 300 || b.z1 - b.z0 < 300) { // trop petit : on garde la zone d'avant
      ZONE.box = d.prev; if (ZONE.box) drawZoneLine(); else if (ZONE.line) ZONE.line.visible = false;
      setModeUI(); renderList(); return;
    }
    const gi = (x) => Math.max(0, Math.min(grid.W - 1, Math.floor((x + WM / 2) / CELL / 2)));
    const gj = (z) => Math.max(0, Math.min(grid.H - 1, Math.floor((z + HM / 2) / CELL / 2)));
    ZONE.rect = [gi(b.x0), gj(b.z0), gi(b.x1), gj(b.z1)];
    ZONE.ran = false;
    setModeUI(); zoneIdle();
  });
}
// ---------------------------------------------------------------- mode sites officiels
const cellOf = (wx, wz) => {
  const gi = Math.min(grid.W - 2, Math.max(1, Math.floor((wx + WM / 2) / CELL / 2)));
  const gj = Math.min(grid.H - 2, Math.max(1, Math.floor((wz + HM / 2) / CELL / 2)));
  return gj * grid.W + gi;
};
function runOfficial() {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    if (!grid || OFF.sel < 0) return;
    runId++;
    status.textContent = 'Calcul…';
    const t = OFF.takeoffs[OFF.sel];
    worker.postMessage({
      type: 'manual', who: 'off', id: runId, params: { ...params }, takeoff: cellOf(t.wx, t.wz), landing: -1,
      landings: OFF.landings.map((l) => cellOf(l.wx, l.wz)), hdg: t.hdg ?? null,
    });
  }, 80);
}
// démarrage : la première vue est posée sans animation, puis l'écran de chargement s'efface
const START = { on: false };
function reveal() { START.on = false; document.getElementById('loader').classList.add('done'); }
function selectSite(i) {
  if (i === OFF.sel) return;
  OFF.sel = i; OFF.data = null; OFF.choice = 0;
  const t = OFF.takeoffs[i];
  // on se rapproche du déco tout de suite ; dès que la trajectoire est calculée, on cadre déco → atterro
  const tgt = new THREE.Vector3(t.wx, t.alt * world.scale.y, t.wz);
  const off = camera.position.clone().sub(controls.target).setLength(5500);
  off.y = Math.max(off.y, 2500);
  flyTo(tgt, tgt.clone().add(off), START.on ? 1 : 1200);
  OFF.flown = i; OFF.frame = i;
  renderList(); buildMarkers();
  runOfficial();
}
// atterros possibles pour le déco choisi : officiels (atteignables d'abord), puis champs calculés
function offOpts() {
  const d = OFF.data;
  if (!d || OFF.sel < 0) return [];
  const t = OFF.takeoffs[OFF.sel];
  const off = (d.checks || []).map((c, n) => {
    const L = OFF.landings[n];
    return { ...c, official: true, site: L, home: L === t.home, label: L.name, short: L.name };
  });
  off.sort((a, b) => (b.passes - a.passes) || (b.home - a.home) || (a.passes ? b.arrivalHeight - a.arrivalHeight : a.dist - b.dist));
  // un atterro officiel atteignable : on ne propose pas d'autres champs
  const props = off.some((o) => o.passes) ? [] : d.proposals.map((q, n) => ({ ...q, passes: true, label: `Champ possible A${n + 1}`, short: `A${n + 1}` }));
  return [...off, ...props];
}
function applyOfficial() {
  const d = OFF.data;
  if (!d || OFF.sel < 0) {
    last = { results: [], land: autoLast?.land || new Uint8Array(1), takeoffs: [], sectorCounts: autoLast?.sectorCounts, manual: true };
  } else {
    const opts = offOpts();
    if (!opts[OFF.choice]?.passes) { const k = opts.findIndex((o) => o.passes); if (k >= 0 && OFF.choice === 0) OFF.choice = k; }
    last = { results: [manResult(d, opts[OFF.choice], { official: true, wooded: false })], land: d.land, takeoffs: [], sectorCounts: autoLast?.sectorCounts, manual: true };
  }
  selected = 0;
  showResults(false);
  const r = last.results[0];
  if (r && OFF.frame === OFF.sel && !r.noLanding) { OFF.frame = -1; flyToSpot(r, START.on ? 1 : 1400); } // vue depuis derrière le déco, vers l'atterro
  if (START.on && d) setTimeout(reveal, 150);
}
// vent AROME au déco comparé à ses orientations
function siteWind(t, time = wT) {
  if (!wind) return null;
  const [x, y] = toL93(t.wx, t.wz);
  const m = toMeteo(...wind.sample(x, y, t.alt + 50, time));
  if (wind.gustAt) m.gust = wind.meta.gusts === 'excess' ? m.kmh + wind.gustAt(x, y, time) : wind.gustAt(x, y, time);
  // déco dans les nuages (brouillard) : nébulosité forte à l'altitude du déco
  if (wind.cloudAt && wind.cloudAt(x, y, t.alt + 30, time) >= 0.6) return { m, cls: 'ko', kind: 'cloud', txt: 'dans les nuages' };
  if (m.kmh > 35) return { m, cls: 'ko', kind: 'strong', txt: 'trop fort' }; // > 35 km/h : on ne décolle pas
  if (m.gust >= 45) return { m, cls: 'ko', kind: 'strong', txt: `rafales ${Math.round(m.gust)} km/h` };
  if (!t.deg.length) return { m, cls: '', txt: '' };
  const diff = Math.min(...t.deg.map((d) => Math.abs(((m.from - d + 540) % 360) - 180)));
  if (m.kmh < 4) return { m, cls: 'ok', txt: 'vent calme' };
  if (diff > 90) return { m, cls: 'ko', kind: 'back', txt: 'vent de dos' };
  if (diff > 30) return { m, cls: 'mid', txt: 'travers' }; // vert : à 30° au plus d'une orientation du déco
  if (m.kmh > 25) return { m, cls: 'mid', txt: 'fort' };
  if (m.gust >= 30) return { m, cls: 'mid', txt: `rafales ${Math.round(m.gust)} km/h` };
  if (m.gust - m.kmh >= 15) return { m, cls: 'mid', txt: 'très rafaleux' }; // vent moyen faible mais rafales bien plus fortes
  return { m, cls: 'ok', txt: 'dans l\'axe' };
}
// régularité du vent d'après l'écart rafales - vent moyen
const gustWord = (m) => (m.gust == null ? '' : m.gust - m.kmh >= 15 ? 'très rafaleux' : m.gust - m.kmh >= 10 ? 'rafaleux' : 'régulier');
// icônes : vent trop fort (rafales) et vent de dos (flèche qui revient vers la pente)
const ICON = {
  strong: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M1.5 5.5h8.5a2.2 2.2 0 1 0-2.2-2.2"/><path d="M1.5 9h11a2.2 2.2 0 1 1-2.2 2.2"/><path d="M1.5 12.5h5"/></svg>',
  back: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 13.5V7.5a4 4 0 0 0-8 0v4"/><path d="M1.8 9 4.5 12l2.7-3"/></svg>',
};
ICON.cloud = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4.5 12.5h7.2a2.8 2.8 0 0 0 .4-5.5A4.2 4.2 0 0 0 4.2 6.4 3 3 0 0 0 4.5 12.5z"/></svg>';
ICON.ok = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg>';
ICON.mid = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 3.5v5.5"/><circle cx="8" cy="12.3" r=".6" fill="currentColor"/></svg>';
const siteIcon = (w) => (w?.kind ? ICON[w.kind] : '★');
// barre du temps : statut heure par heure pour le déco choisi (Officiels) ou placé (Manuel)
function timeTarget() {
  if (OFF.on && OFF.sel >= 0) return OFF.takeoffs[OFF.sel];
  const r = last?.results?.[selected];
  if (!r) return null;
  const wx = worldX(r.i * 2 + 0.5), wz = worldZ(r.j * 2 + 0.5);
  return { wx, wz, alt: r.alt, deg: [r.aspect], name: r.manual ? 'déco placé' : `déco ${tag(r, selected)}` };
}
// sol / en l'air : vent au déco et 800 m au-dessus ; alerte si les directions divergent ou si ça forcit beaucoup en l'air
const AIR_DZ = 800;
function shearAt(t, k) {
  const [x, y] = toL93(t.wx, t.wz);
  const g = toMeteo(...wind.sample(x, y, t.alt + 50, k)), a = toMeteo(...wind.sample(x, y, t.alt + AIR_DZ, k));
  const turn = Math.abs(((a.from - g.from + 540) % 360) - 180);
  let why = '';
  if (turn > 45 && g.kmh >= 8 && a.kmh >= 8) why = turn > 120 ? 'vent en l\'air contraire' : 'vent en l\'air qui tourne';
  else if (a.kmh >= 25 && a.kmh >= 2 * g.kmh + 5) why = 'ça forcit beaucoup en l\'air';
  return { g, a, turn, why };
}
const hRanges = (ks) => {
  const out = []; let s0 = null, p = null;
  for (const k of [...ks, null]) {
    if (k != null && p != null && k === p + 1) { p = k; continue; }
    if (s0 != null) { const h0 = new Date(wind.times[s0]).getHours(), h1 = new Date(wind.times[p]).getHours(); out.push(s0 === p ? `${h0}h` : `${h0}h–${h1}h`); }
    s0 = p = k;
  }
  return out.join(', ');
};
// résumé de la journée pour le déco : heures où sa face prend le vent, heures où le vent en l'air ne colle pas
function daySummary(t) {
  const day = wind.times[Math.round(wT)].slice(0, 10), lift = [], bad = [];
  if (!t.deg?.length) return '';
  const [x, y] = toL93(t.wx, t.wz);
  wind.times.forEach((iso, k) => {
    const h = new Date(iso).getHours();
    if (!iso.startsWith(day) || h < 8 || h > 20) return;
    const sh = shearAt(t, k);
    if (sh.why) bad.push(k);
    const m = toMeteo(...wind.sample(x, y, t.alt + 150, k));
    const diff = Math.min(...t.deg.map((d) => Math.abs(((m.from - d + 540) % 360) - 180)));
    const cp = m.kmh * Math.cos(diff * Math.PI / 180);
    if (cp >= 8 && m.kmh <= 30 && !sh.why) lift.push(k);
  });
  const faces = [...new Set(t.deg.map((d) => compassName(d)))].join('–');
  let txt = lift.length ? `<b class="ok">${hRanges(lift)} : appui face ${faces}</b>` : `<b class="na">pas d'appui face ${faces} ce jour</b>`;
  txt += bad.length ? ` · <b class="warn">⚠ ${hRanges(bad)} : vent en l'air différent</b>` : ' · vent en l\'air cohérent';
  return txt;
}
function updateTimeStatus() {
  const box = document.getElementById('wstat');
  if (!box || !wind) return;
  const t = timeTarget();
  const forEl = document.getElementById('wstat-for');
  if (!t) { forEl.textContent = 'Choisissez un déco pour voir les créneaux'; document.getElementById('al-sum').innerHTML = ''; }
  else {
    const sh = shearAt(t, wT), ar = (m) => `<i class="tfa" style="transform:rotate(${(m.from + 180).toFixed(0)}deg)">↑</i>`;
    forEl.innerHTML = `<span class="tf-n">${t.name.split(' · ')[0]}</span><span class="tf-b${sh.why ? ' warn' : ''}" title="${sh.why || 'vent au sol et en l\'air cohérents'}">sol ${ar(sh.g)}${compassName(sh.g.from)} ${Math.round(sh.g.kmh)} · +${AIR_DZ} m ${ar(sh.a)}${compassName(sh.a.from)} ${Math.round(sh.a.kmh)}${sh.why ? ' ⚠' : ''}</span><span class="tf-s">${daySummary(t)}</span>`;
    document.getElementById('al-sum').innerHTML = forEl.querySelector('.tf-s').innerHTML; // téléphone : le résumé passe sous la légende
  }
  const N = wind.NT - 1, cur = Math.round(wT);
  // téléphone : roulette des heures (cases larges, on la fait glisser) ; on ne reconstruit que si le déco change
  if (PHONE) {
    const key = t ? `${t.name}|${t.wx}|${t.wz}|${wind.times[0]}|${MODEL_ID}` : '';
    if (key === box.dataset.key && box.children.length) {
      [...box.children].forEach((c, k) => c.classList.toggle('cur', k === cur));
      if (!TS_SCROLL.user) box.scrollTo({ left: cur * TS_SCROLL.w, behavior: TS_SCROLL.smooth ? 'smooth' : 'auto' });
      return;
    }
    box.dataset.key = key;
  }
  box.innerHTML = '';
  if (!t) return;
  const cw = box.clientWidth / (N + 1);
  const wide = PHONE || cw >= 30; // assez de place pour écrire le vent dans la case (et les rafales dessous)
  const narrow = !wide && cw >= 13; // longue prévision (ECMWF 5 jours) : flèche au-dessus de la vitesse, sans les rafales
  box.classList.toggle('nar', narrow);
  for (let k = 0; k <= N; k++) {
    const w = siteWind(t, k);
    const el = document.createElement('span');
    el.className = 'ts ' + (w?.cls || 'na');
    if (PHONE) { el.classList.toggle('cur', k === cur); const h = new Date(wind.times[k]).getHours(); el.dataset.h = `${h}h`; if (h === 0) el.classList.add('day'); }
    else {
      el.style.left = `${Math.max(0, (k - 0.5) / N) * 100}%`;
      el.style.width = `${((Math.min(N, k + 0.5) - Math.max(0, k - 0.5)) / N) * 100}%`;
    }
    el.title = `${fmtTime(wind.times[k])} · ${Math.round(w.m.kmh)}${w.m.gust ? '/' + Math.round(w.m.gust) : ''} km/h ${compassName(w.m.from)}${w.txt ? ' · ' + w.txt : ''}`;
    if (w?.m) { // toutes les cases (vertes, jaunes, rouges) : flèche du vent (vers où il souffle) + vitesse moyenne
      const top = `<i class="dir" style="transform:rotate(${w.m.from + 180}deg)"><svg viewBox="0 0 12 12" width="10" height="10"><path d="M6 1 10 9 6 7 2 9z" fill="currentColor"/></svg></i>${wide || narrow ? `<b>${Math.round(w.m.kmh)}</b>` : ''}`; // flèche même par vent faible
      // dessous, en petit : les rafales ; dents de scie en haut de la case quand c'est rafaleux
      el.innerHTML = `<span class="tw">${top}</span>${wide && w.m.gust != null ? `<small class="tg">${Math.round(w.m.gust)}</small>` : ''}`;
      if (w.m.gust != null && w.m.gust - w.m.kmh >= 10) el.classList.add('gusty');
      const sh = shearAt(t, k);
      if (sh.why) { el.classList.add('shear'); el.insertAdjacentHTML('beforeend', '<em class="shw">⚠</em>'); el.title += ` · ⚠ ${sh.why} (+${AIR_DZ} m : ${compassName(sh.a.from)} ${Math.round(sh.a.kmh)} km/h)`; }
    }
    el.addEventListener('click', () => { wT = k; wTime.value = k; updateWindUI(); });
    box.appendChild(el);
  }
  if (PHONE) { box.scrollLeft = cur * TS_SCROLL.w; TS_SCROLL.smooth = true; }
}
// roulette (téléphone) : faire glisser les heures change l'heure affichée (la case au centre)
const TS_SCROLL = { w: 46, user: false, smooth: false, timer: 0 };
if (PHONE) {
  const box = document.getElementById('wstat');
  const grab = () => { TS_SCROLL.user = true; clearTimeout(TS_SCROLL.timer); };
  box.addEventListener('touchstart', grab, { passive: true });
  box.addEventListener('pointerdown', grab);
  box.addEventListener('scroll', () => {
    if (!TS_SCROLL.user) return;
    clearTimeout(TS_SCROLL.timer);
    const k = Math.max(0, Math.min(wind.NT - 1, Math.round(box.scrollLeft / TS_SCROLL.w)));
    if (wPlaying) document.getElementById('wplay').click(); // on arrête la lecture
    if (k !== Math.round(wT)) { wT = k; wTime.value = k; updateWindUI(); }
    TS_SCROLL.timer = setTimeout(() => { TS_SCROLL.user = false; }, 250);
  }, { passive: true });
}
// lignes de la liste des décos : filtre, puis tri vent favorable d'abord et proximité du point regardé
const RANK = { ok: 0, mid: 1, ko: 2, '': 3 };
function siteRows() {
  const arrow = (from) => `<span class="arrow" style="display:inline-block;transform:rotate(${from + 180}deg)">↑</span>`;
  const norm = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const f = norm(OFF.filter || '');
  const tg = controls.target;
  const rows = OFF.takeoffs.map((t, i) => ({ t, i, w: siteWind(t), d: Math.hypot(t.wx - tg.x, t.wz - tg.z) }))
    .filter((r) => (!r.t.pick || r.i === OFF.sel) && (!f || norm(r.t.name).includes(f) || r.i === OFF.sel))
    .sort((a, b) => (RANK[a.w?.cls ?? ''] - RANK[b.w?.cls ?? '']) || a.d - b.d);
  if (!rows.length) return '<div class="empty">Aucun site ne correspond.</div>';
  return rows.map(({ t, i, w, d }) => `<button class="site-row${i === OFF.sel ? ' on' : ''}" data-i="${i}">
      <span class="sk" title="${t.official ? 'Terrain officiel FFVL' : 'Répertorié, non officiel'}">${t.official ? '★' : '·'}</span>
      <span class="sn">${t.name}</span><span class="so">${t.orient.join(' ') || '?'}</span><span class="sa">${(d / 1000).toFixed(0)} km</span>
      ${w ? `<span class="swd ${w.cls}" title="Vent ${MODEL_NAME} ${compassName(w.m.from)} ${Math.round(w.m.kmh)} km/h${w.txt ? ' · ' + w.txt : ''}">${w.kind ? ICON[w.kind] : arrow(w.m.from)}${Math.round(w.m.kmh)}${w.m.gust ? `<small class="gu">/${Math.round(w.m.gust)}</small>` : ''}</span>` : '<span></span>'}</button>`).join('');
}
function officialPanel() {
  const li = document.createElement('li');
  li.className = 'off';
  if (!OFF.takeoffs.length) {
    li.innerHTML = '<div class="empty">Pas de sites chargés : lancez <code>npm run sites</code> puis rechargez la page.</div>';
    return li;
  }
  const arrow = (from) => `<span class="arrow" style="display:inline-block;transform:rotate(${from + 180}deg)">↑</span>`;
  let h = `<p class="hint">Cliquez un déco (liste ou carte) : la trajectoire vers chaque atterro est calculée avec vos réglages de vol.</p>
    ${wind ? `<div class="wkey"><span class="ok">● dans l'axe ou calme</span><span class="mid">● limite (travers &gt; 30°, 25–35 km/h, rafales ≥ 30 ou +15 sur le vent moyen)</span><span class="ko">${ICON.back} de dos</span><span class="ko">${ICON.strong} &gt; 35 km/h ou rafales ≥ 45</span><small>Vent au déco moyen/rafale (km/h), ${MODEL_NAME} ${fmtTime(wind.times[Math.round(wT)])}</small></div>` : ''}
    <button class="near-btn" id="near-me">📍 Le site le plus proche de moi</button>
    <input id="site-filter" class="site-filter" type="search" placeholder="Chercher un site (${OFF.takeoffs.length} décos)…" value="${OFF.filter || ''}" />
    <div class="sites" id="site-rows">${siteRows()}</div>`;
  const t = OFF.takeoffs[OFF.sel];
  if (t) {
    const w = siteWind(t);
    const [lon, lat] = toLonLat(t.wx, t.wz);
    h += `<div class="site-card"><div class="man-h"><span class="rank sm">★</span><b>${t.name}</b></div>
      <div class="facts">${t.pick ? `<span>Altitude <b>${Math.round(t.alt)} m</b></span><span><span class="badge">Point cliqué sur la carte</span></span>` : `<span>Déco <b>${Math.round(t.ele ?? t.alt)} m</b></span><span>Orientation <b>${t.orient.join(', ') || 'inconnue'}</b></span>
      <span>${t.official ? '<span class="badge ok">Officiel FFVL</span>' : '<span class="badge">Non officiel</span>'}</span>${t.club ? `<span>${t.club}</span>` : ''}`}</div>
      ${t.note ? `<div class="warn">${t.note}</div>` : ''}
      ${w ? `<div class="facts"><span>Vent ${MODEL_NAME} ${t.pick ? 'au point' : 'au déco'} ${arrow(w.m.from)} <b>${compassName(w.m.from)} ${Math.round(w.m.kmh)} km/h</b>${w.m.gust != null ? `, rafales <b>${Math.round(w.m.gust)}</b> <span class="gw">(${gustWord(w.m)})</span>` : ''}</span>${w.txt ? `<span class="swd ${w.cls}">${w.txt}</span>` : ''}</div>` : ''}
      <div class="links">${t.url ? `<a href="${t.url}" target="_blank" rel="noopener">Fiche FFVL</a>` : ''}<a href="${gp(lon, lat)}" target="_blank" rel="noopener">Géoportail</a></div>
      ${t.desc ? `<details class="desc"><summary>Infos du site</summary><p>${t.desc.replace(/</g, '&lt;').replace(/ \/ /g, '<br>')}</p></details>` : ''}</div>`;
    const d = OFF.data;
    if (!d) h += '<div class="hint">Calcul des trajectoires…</div>';
    else {
      if (!d.takeoff.launchOk && t.pick) h += `<div class="warn">Pas de décollage praticable ici (pente ou arbres) : le cône montre où l'on peut aller en passant à ce point au ras du relief.</div>`;
      else if (!d.takeoff.launchOk) h += `<div class="verdict ko">✗ D'après le relief IGN, l'envol tout droit sur ${params.launchRun} m ne passe pas depuis ce point (arbres compris). Le point OSM est peut-être un peu décalé du vrai déco.</div>`;
      const opts = offOpts(), o = opts[OFF.choice];
      if (o) h += verdictHtml(o);
      const row = (x, n) => x.official
        ? `<button class="prop po${n === OFF.choice ? ' on' : ''}${x.passes === false ? ' ko' : ''}" data-n="${n}" title="${x.label}">
          <span class="pk">${x.passes ? '✓' : '✗'}</span><span class="pn">${x.label}${x.home ? ' <small>· du site</small>' : ''}</span>
          <span class="pa">${(x.dist / 1000).toFixed(1)} km · ${x.passes ? `<b>+${Math.round(x.arrivalHeight)} m</b>` : 'ne passe pas'}</span></button>`
        : `<button class="prop${n === OFF.choice ? ' on' : ''}" data-n="${n}">
          <span class="pk">${x.short}</span><span class="pl"><b>${(x.dist / 1000).toFixed(1)}</b> km</span>
          <span class="pa">+${Math.round(x.arrivalHeight)} m</span>${x.far ? '<span class="pf">le plus loin</span>' : ''}</button>`;
      const offs = opts.map((x, n) => [x, n]).filter(([x]) => x.official), champs = opts.map((x, n) => [x, n]).filter(([x]) => !x.official);
      // atterros répertoriés : ceux qui passent, puis les 3 plus proches qui ne passent pas ; le reste replié
      const nOk = offs.filter(([y]) => y.passes).length, shown = offs.filter(([x, n], k) => x.passes || k < nOk + 3 || n === OFF.choice), rest = offs.filter((o) => !shown.includes(o));
      if (offs.length) h += `<h3 class="sub-h">Atterros répertoriés</h3><div class="props">${shown.map(([x, n]) => row(x, n)).join('')}</div>` +
        (rest.length ? `<details class="more"><summary>${rest.length} autre${rest.length > 1 ? 's' : ''}, hors de portée</summary><div class="props">${rest.map(([x, n]) => row(x, n)).join('')}</div></details>` : '');
      if (champs.length) h += `<h3 class="sub-h">Autres champs possibles <small>(calculés : pente, forêt, bâti, lignes)</small></h3><div class="props">${champs.map(([x, n]) => row(x, n)).join('')}</div>`;
    }
  }
  li.innerHTML = h;
  const bindRows = () => li.querySelectorAll('.site-row').forEach((b) => b.addEventListener('click', () => selectSite(+b.dataset.i)));
  bindRows();
  li.querySelector('#site-filter')?.addEventListener('input', (e) => { OFF.filter = e.target.value; li.querySelector('#site-rows').innerHTML = siteRows(); bindRows(); });
  li.querySelectorAll('.prop').forEach((b) => b.addEventListener('click', () => chooseOpt(+b.dataset.n)));
  li.querySelector('#near-me')?.addEventListener('click', (e) => nearestSite(e.currentTarget));
  return li;
}
// site le plus proche de la position de l'appareil (GPS du téléphone, ou position approximative)
function nearestSite(btn, quiet = false) {
  if (!navigator.geolocation) { if (btn) btn.textContent = 'Localisation indisponible sur cet appareil'; return; }
  if (btn) btn.textContent = '📍 Localisation…';
  navigator.geolocation.getCurrentPosition((pos) => {
    const n = nearestIdx(pos);
    if (!n) { if (btn) btn.textContent = `Vous êtes loin du massif (${REGION.short}) : aucun site proche`; else if (quiet) selectSite(homeSite()); return; }
    if (btn) btn.textContent = `📍 ${OFF.takeoffs[n.i].name} · à ${(n.d / 1000).toFixed(0)} km`;
    OFF.sel = -1; selectSite(n.i);
  }, () => { if (btn) btn.textContent = 'Localisation refusée'; else if (quiet) selectSite(homeSite()); }, { timeout: 8000, maximumAge: 600000 });
}
// déco le plus proche d'une position GPS ({ i, d } ; null à plus de 60 km du massif)
function nearestIdx(pos) {
  const [x, y] = proj4('EPSG:4326', 'EPSG:2154', [pos.coords.longitude, pos.coords.latitude]);
  const wx = x - AREA.xmin - WM / 2, wz = AREA.ymax - y - HM / 2;
  let i = -1, d = Infinity;
  OFF.takeoffs.forEach((t, k) => { const e = Math.hypot(t.wx - wx, t.wz - wz); if (e < d) { d = e; i = k; } });
  return i < 0 || d > 60000 ? null : { i, d };
}
const homeSite = () => { // site d'accueil du massif (Gaschney, Baigura…) : le plus haut des décos qui portent ce nom
  let b = 0, alt = -1;
  OFF.takeoffs.forEach((t, i) => { if (REGION.home.test(t.name) && (t.ele ?? t.alt) > alt) { alt = t.ele ?? t.alt; b = i; } });
  return b;
};
// étiquettes des décos et atterros répertoriés sur la carte
const siteLabels = []; // étiquettes des sites : réduites à une pastille quand elles sont loin
function siteMarkers() {
  siteLabels.length = 0;
  const used = new Set(OFF.sel >= 0 ? offOpts().filter((o) => o.official && o.passes).map((o) => o.site) : []);
  OFF.takeoffs.forEach((t, i) => {
    if (i === OFF.sel && OFF.data) return; // le déco choisi a déjà son grand marqueur
    if (t.pick && i !== OFF.sel) return; // ancien point cliqué : plus de marqueur
    const el = document.createElement('div');
    const w = siteWind(t);
    el.className = 'pin site' + (t.official ? '' : ' unoff') + (i === OFF.sel ? ' active' : '') + (w ? ' w-' + w.cls : '');
    siteLabels.push({ el, x: t.wx, z: t.wz, y: t.alt });
    el.innerHTML = `<span class="n">${siteIcon(w)}</span><span class="km">${t.name.split(' · ')[0]}</span>`;
    el.title = `${t.name} · ${t.orient.join(' ')} · ${Math.round(t.ele ?? t.alt)} m${w ? ` · vent ${compassName(w.m.from)} ${Math.round(w.m.kmh)} km/h${w.txt ? ', ' + w.txt : ''}` : ''}`;
    el.addEventListener('click', () => selectSite(i));
    const lbl = new CSS2DObject(el); lbl.position.set(t.wx, t.alt + 160, t.wz);
    markers.add(lbl);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 160, 6), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7 }));
    pole.position.set(t.wx, t.alt + 80, t.wz);
    markers.add(pole);
    Object.assign(siteLabels.at(-1), { objs: [lbl, pole], keep: i === OFF.sel });
  });
  for (const L of OFF.landings) {
    if (used.has(L)) continue;
    const el = document.createElement('div');
    el.className = 'lz site' + (OFF.sel >= 0 ? ' dim' : '');
    siteLabels.push({ el, x: L.wx, z: L.wz, y: groundAt(L.wx, L.wz) });
    el.textContent = L.name;
    const ly = groundAt(L.wx, L.wz);
    const lbl = new CSS2DObject(el); lbl.position.set(L.wx, ly + 20, L.wz);
    siteLabels.at(-1).objs = [lbl];
    markers.add(lbl);
    const ring = new THREE.Mesh(new THREE.RingGeometry(30, 46, 28),
      new THREE.MeshBasicMaterial({ color: '#5fe08a', transparent: true, opacity: OFF.sel >= 0 ? 0.35 : 0.8, side: THREE.DoubleSide, depthTest: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(L.wx, ly + 6, L.wz); ring.renderOrder = 2;
    markers.add(ring); siteLabels.at(-1).objs.push(ring);
  }
}
// clic sur le relief (sans glisser) : place le déco ou l'atterro
{
  const ray = new THREE.Raycaster();
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!man.on || !grid || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    ray.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
    const hit = ray.intersectObjects(tiles)[0];
    if (!hit) return;
    const gi = Math.min(grid.W - 2, Math.max(1, Math.floor((hit.point.x + WM / 2) / CELL / 2)));
    const gj = Math.min(grid.H - 2, Math.max(1, Math.floor((hit.point.z + HM / 2) / CELL / 2)));
    const k = gj * grid.W + gi;
    if (man.place === 'takeoff') { man.takeoff = k; man.landing = -1; man.place = 'landing'; }
    else man.landing = k;
    runManual();
  });
  // double-clic (ou double-tap au doigt) : on vole vers ce point (même angle de vue, un peu plus près)
  let lastTap = null;
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 10) return;
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) { lastTap = null; flyToScreen(e); }
    else lastTap = { t: now, x: e.clientX, y: e.clientY };
  });
  renderer.domElement.addEventListener('dblclick', (e) => { clearTimeout(pickT); if (e.pointerType !== 'touch') flyToScreen(e); });
  // vue 2D, sites répertoriés : un clic sur la carte montre le cône et la météo de ce point
  // (attente courte : un double-clic/double-tap reste un zoom)
  let pickT = null;
  renderer.domElement.addEventListener('pointerup', (e) => {
    clearTimeout(pickT);
    if (!VIEW2D.on || !OFF.on || ZONE.arm || !grid || e.button > 0 || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) return;
    if (lastTap === null && e.pointerType === 'touch') return; // 2e tap d'un double-tap
    const x = e.clientX, y = e.clientY;
    pickT = setTimeout(() => pickPoint(x, y), 300);
  });
  function pickPoint(x, y) {
    ray.setFromCamera(new THREE.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
    const hit = ray.intersectObjects(tiles)[0];
    if (!hit) return;
    const wx = hit.point.x, wz = hit.point.z;
    // tout près d'un déco répertorié : c'est lui
    let near = -1, dn = 250;
    OFF.takeoffs.forEach((t, k) => { const e2 = Math.hypot(t.wx - wx, t.wz - wz); if (!t.pick && e2 < dn) { dn = e2; near = k; } });
    if (near >= 0) { selectSite(near); return; }
    const pt = { name: 'Point choisi', wx, wz, alt: groundAt(wx, wz), deg: [], orient: [], official: false, pick: true, home: null };
    let k = OFF.takeoffs.findIndex((t) => t.pick);
    if (k < 0) k = OFF.takeoffs.push(pt) - 1; else OFF.takeoffs[k] = pt;
    if (OFF.sel === k) OFF.sel = -1;
    selectSite(k);
  }
  function flyToScreen(e) {
    ray.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
    const hit = ray.intersectObjects(tiles)[0];
    if (!hit) return;
    const target = hit.point.clone();
    const off = camera.position.clone().sub(controls.target);
    const d = Math.max(1200, Math.min(off.length(), camera.position.distanceTo(target)) * 0.6);
    flyTo(target, target.clone().add(off.setLength(d)), 1100);
  }
}

// ---------------------------------------------------------------- profil de vol
const svg = document.getElementById('profile-svg');
const profile = document.getElementById('profile');
document.getElementById('profile-close').addEventListener('click', () => profile.classList.add('hidden'));

function drawProfile() {
  const r = last?.results[selected];
  // profil de vol : seulement en vol rando
  if (!r || r.noLanding || appMode() === 'official') { profile.classList.add('hidden'); return; }
  profile.classList.remove('hidden');
  const pts = smoothPath(r);
  let acc = 0;
  const rows = pts.map((p, t) => {
    if (t) acc += Math.hypot(p.x - pts[t - 1].x, p.z - pts[t - 1].z);
    const ground = groundAt(p.x, p.z);
    return { d: acc, alt: p.y, ground, top: ground + params.treeHeight * (1 - openAt(p.x, p.z)), wx: p.x, wz: p.z };
  });
  const Wp = svg.clientWidth || 800, Hp = svg.clientHeight || 150, pad = { l: 44, r: 10, t: 10, b: 20 };
  svg.setAttribute('viewBox', `0 0 ${Wp} ${Hp}`);
  const minY = Math.min(...rows.map((x) => x.ground)) - 40, maxY = Math.max(...rows.map((x) => x.alt)) + 40;
  const X = (d) => pad.l + (d / acc) * (Wp - pad.l - pad.r);
  const Y = (y) => pad.t + (1 - (y - minY) / (maxY - minY)) * (Hp - pad.t - pad.b);
  const ground = rows.map((x) => `${X(x.d).toFixed(1)},${Y(x.ground).toFixed(1)}`).join(' ');
  const glide = rows.map((x) => `${X(x.d).toFixed(1)},${Y(x.alt).toFixed(1)}`).join(' ');
  let minClear = Infinity, minAt = 0;
  rows.forEach((x) => { if (x.d > params.launchRun + 400 && x.alt - x.top < minClear) /* marge pleine exigée */ { minClear = x.alt - x.top; minAt = x.d; } });
  // câbles électriques franchis par la trajectoire
  const wireMarks = [];
  if (grid?.wireH) {
    let lastD = -1e9;
    for (const x of rows) {
      const gi = Math.floor((x.wx + WM / 2) / CELL / 2), gj = Math.floor((x.wz + HM / 2) / CELL / 2);
      const h = grid.wireH[gj * grid.W + gi];
      if (h > 0 && x.d - lastD > 150) { wireMarks.push({ d: x.d, top: x.ground + h, ground: x.ground, h }); lastD = x.d; }
    }
  }
  const ticks = [];
  const step = (maxY - minY) > 600 ? 200 : 100;
  for (let y = Math.ceil(minY / step) * step; y < maxY; y += step) ticks.push(y);
  svg.innerHTML = `
    <defs><linearGradient id="gfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6b7f5a" stop-opacity=".9"/><stop offset="1" stop-color="#2b3326" stop-opacity=".9"/></linearGradient></defs>
    ${ticks.map((y) => `<line x1="${pad.l}" x2="${Wp - pad.r}" y1="${Y(y)}" y2="${Y(y)}" stroke="rgba(255,255,255,.08)"/><text x="${pad.l - 6}" y="${Y(y) + 4}" fill="#93a3bb" font-size="10" text-anchor="end">${y}</text>`).join('')}
    <polygon points="${X(0)},${Y(minY)} ${rows.map((x) => `${X(x.d).toFixed(1)},${Y(x.top).toFixed(1)}`).join(' ')} ${X(acc)},${Y(minY)}" fill="#2f6b3a" opacity=".55"/>
    <polygon points="${X(0)},${Y(minY)} ${ground} ${X(acc)},${Y(minY)}" fill="url(#gfill)"/>
    <line x1="${X(Math.min(acc, params.launchRun))}" x2="${X(Math.min(acc, params.launchRun))}" y1="${pad.t}" y2="${Hp - pad.b}" stroke="#fff" stroke-opacity=".35" stroke-dasharray="2 3"/>
    <text x="${X(Math.min(acc, params.launchRun)) + 4}" y="${pad.t + 8}" fill="#cbd5e1" font-size="9">fin de l'envol tout droit (${params.launchRun} m)</text>
    ${wireMarks.map((w) => `<line x1="${X(w.d)}" x2="${X(w.d)}" y1="${Y(w.ground)}" y2="${Y(w.top)}" stroke="${w.h >= 25 ? '#ff3b4e' : w.h >= 12 ? '#ffa31a' : '#ffe36b'}" stroke-width="2"/><circle cx="${X(w.d)}" cy="${Y(w.top)}" r="2.5" fill="${w.h >= 25 ? '#ff3b4e' : w.h >= 12 ? '#ffa31a' : '#ffe36b'}"/>`).join('')}
    <polyline points="${glide}" fill="none" stroke="${r.fail ? '#ff5d5d' : '#ff8a3d'}" stroke-width="2.5"/>
    ${isFinite(minClear) && !r.fail ? `<line x1="${X(minAt)}" x2="${X(minAt)}" y1="${Y(rows.find((x) => x.d === minAt).alt)}" y2="${Y(rows.find((x) => x.d === minAt).top)}" stroke="#38d9f5" stroke-dasharray="3 3"/>
    <text x="${X(minAt) + (X(minAt) > Wp * 0.7 ? -5 : 5)}" text-anchor="${X(minAt) > Wp * 0.7 ? 'end' : 'start'}" y="${Y(rows.find((x) => x.d === minAt).alt) - 6}" fill="#38d9f5" font-size="11">marge min. ${Math.round(minClear)} m (arbres compris)</text>` : ''}
    <text x="${Wp - pad.r}" y="${Hp - 5}" fill="#93a3bb" font-size="10" text-anchor="end">${(acc / 1000).toFixed(1)} km de vol</text>
    <text x="${pad.l}" y="${Hp - 5}" fill="#93a3bb" font-size="10">0</text>`;
  document.getElementById('profile-title').textContent =
    `Profil du vol ${tag(r, selected)} : ${Math.round(r.alt)} m → ${Math.round(r.landAlt)} m, finesse ${params.finesse}${params.windSpeed ? `, vent ${compassName(params.windFrom)} ${params.windSpeed} km/h` : ', air calme'}${r.fail ? ' · NE PASSE PAS (trajectoire directe)' : ''}`;
}

// ---------------------------------------------------------------- boucle
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  labels.setSize(innerWidth, innerHeight);
  for (const m of lineMats) m.resolution.set(innerWidth, innerHeight);
  for (const k of ['BT', 'HTA', 'HTB', 'LIFT']) powerGroup.userData[k]?.resolution.set(innerWidth, innerHeight);
  air?.resize(); mast?.resize();
  ZONE.line?.material.resolution.set(innerWidth, innerHeight);
  for (const m of massifGroup.userData.mats) m.resolution.set(innerWidth, innerHeight);
  particles?.setResolution(innerWidth, innerHeight);
  drawProfile();
});

const needle = document.querySelector('#compass .needle');
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
// ---------------------------------------------------------------- vent AROME
const toL93 = (wx, wz) => [wx + AREA.xmin + WM / 2, AREA.ymax - (wz + HM / 2)];
const SUN_DIR = sun.position.clone().normalize();
// ---------------------------------------------------------------- soleil réel à l'heure choisie (mode « faces au soleil »)
const SUN_DEFAULT = SUN_L.clone();
function sunPosition(date, lat, lon) { // élévation et azimut (depuis le nord, sens horaire), en degrés — précision ~0,5°
  const r = Math.PI / 180, n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = 280.46 + 0.9856474 * n, g = (357.528 + 0.9856003 * n) * r;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, eps = (23.439 - 4e-7 * n) * r;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const H = ((280.46061837 + 360.98564736629 * n + lon) * r) - ra, phi = lat * r;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.cos(dec) * Math.sin(H), Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.cos(H) * Math.sin(phi));
  return { el: el / r, az: ((az / r) + 360) % 360 };
}
const SUN_LL = toLonLat(0, 0);
const sunfx = new SunFX({ groundAt, WM, HM, lowmem: LOWMEM, scene });
SUN_SHADOW.value = sunfx.tex;
// ciel et brume par défaut / à soleil bas (plus chauds quand le soleil descend)
const SKY_DEF = { mid: new THREE.Color('#9fd0f0'), bot: new THREE.Color('#dfe8ea'), fog: new THREE.Color('#c6dcee') };
const SKY_LOW = { mid: new THREE.Color('#f0d6b4'), bot: new THREE.Color('#f7dfb8'), fog: new THREE.Color('#e6dacb') };
function skyWarmth(k) {
  sky.material.uniforms.mid.value.copy(SKY_DEF.mid).lerp(SKY_LOW.mid, k);
  sky.material.uniforms.bot.value.copy(SKY_DEF.bot).lerp(SKY_LOW.bot, k);
  scene.fog.color.copy(SKY_DEF.fog).lerp(SKY_LOW.fog, k);
}
let sunKey = '';
function updateSun() {
  const on = document.getElementById('lay-sun').checked;
  const box = document.getElementById('sunkey');
  if (!on) {
    if (sunKey) { HEAT.value = 0; SUN_L.copy(SUN_DEFAULT); box.hidden = true; sunKey = ''; skyWarmth(0); sunfx.setSuns(false); }
    return;
  }
  const iso = wind ? wind.times[Math.round(wT)] : null;
  const date = iso ? new Date(iso) : new Date();
  const key = date.toISOString().slice(0, 13);
  if (key === sunKey) return;
  sunKey = key;
  const { el, az } = sunPosition(date, SUN_LL[1], SUN_LL[0]);
  const e = Math.max(3, el) * Math.PI / 180, a = az * Math.PI / 180;
  SUN_L.set(Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a)).normalize();
  sunfx.setSun(SUN_L, el);
  sunfx.setSuns(el > 0);
  HEAT.value = el > 0 ? 1 : 2; // 2 = soleil couché : tout le relief à l'ombre douce
  const t = Math.min(1, Math.max(0, (el - 2) / 10));
  skyWarmth(el > 0 ? 0.5 * (1 - t * t * (3 - 2 * t)) : 0.5); // ambiance matin / soir, discrète
  box.hidden = false;
  // pastille : mini arc d'horizon (est à gauche, sud au milieu, ouest à droite), heure et position du soleil
  const px = 4 + Math.min(1, Math.max(0, (az - 60) / 240)) * 32, py = 16 - Math.max(0, el) / 65 * 13;
  const h = `${String(date.getHours()).padStart(2, '0')}h`;
  box.querySelector('.sk-arc').innerHTML = `<path d="M2 16 Q20 -4 38 16" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-dasharray="2 2"/>
    <line x1="0" y1="16" x2="40" y2="16" stroke="currentColor" stroke-opacity=".4"/>
    ${el > 0 ? `<circle cx="${px}" cy="${py}" r="3" fill="#ffd66b" stroke="#fff4c8"/>` : ''}`;
  box.querySelector('.sk-t').innerHTML = el > 0 ? `☀ <b>${h} · ${compassName(az)} ${Math.round(el)}°</b>` : `☾ <b>${h}</b> · soleil couché : pas de chauffe`;
  box.classList.toggle('night', !(el > 0));
}

const SH = { nx: Math.round(WM / 1500) + 1, nz: Math.round(HM / 1500) + 1, lastT: null };
let wT = 0, wPlaying = false, particles = null, wlayers = null, tsheet = null, clouds = null, mast = null;
let mastSel = null; // altitude de la flèche du mât (null : déco + 500 m environ)
let altOpen = false; // timeline dépliée par altitude
try { altOpen = localStorage.getItem('takeopf-alts') === '1'; } catch {}
const wTime = document.getElementById('wtime');
const DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const fmtTime = (iso) => { const d = new Date(iso); return `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} ${d.getHours()}h`; };
const windAt = (wx, wz, alt) => { const [x, y] = toL93(wx, wz); return toMeteo(...wind.field.sample(x, y, alt, wT)); };
if (wind) {
  wind.field = wind; // alias lisible : wind.sample / wind.field.sample
  document.getElementById('wind-none').hidden = true;
  document.getElementById('wind-ui').hidden = false;
  // barre du temps en bas : jour / heure, run AROME, repères des jours
  document.getElementById('timebar').hidden = false;
  document.body.classList.add('has-timebar');
  const runEl = document.getElementById('v-wrun');
  if (MODELS) { // menu du modèle : la météo est remplacée sur place (vue et heure gardées)
    runEl.innerHTML = `<select id="wmodel" aria-label="Modèle météo">${Object.entries(MODELS).map(([k, v]) => `<option value="${k}"${k === MODEL_ID ? ' selected' : ''}>${v}</option>`).join('')}</select> · <span id="v-wrun-t"></span>`;
    if (MODEL_ID !== wantModel) runEl.title = `${MODELS[wantModel]} indisponible pour l'instant : AROME affiché`;
    runEl.querySelector('select').addEventListener('change', (e) => switchModel(e.target.value, e.target));
  } else runEl.innerHTML = 'AROME · <span id="v-wrun-t"></span>';
  showWindMeta();
  document.getElementById('wbar').style.background = WIND_GRADIENT;
  // heure par défaut : la prochaine heure prévue
  const nowIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 13);
  wT = Math.max(0, wind.times.findIndex((t) => t.slice(0, 13) >= nowIso));
  wTime.value = wT;
  particles = new WindParticles(wind, {
    parent: world, camera, groundAt, toL93, bounds: { xmin: -WM / 2, xmax: WM / 2, zmin: -HM / 2, zmax: HM / 2 },
    count: LOWMEM ? 550 : 900,
  });
  particles.boost = VIEW2D.on ? 1.35 : 1;
  tsheet = new ThermalSteps(wind, { parent: world, groundAt, toL93, lowmem: LOWMEM, bounds: { xmin: -WM / 2, xmax: WM / 2, zmin: -HM / 2, zmax: HM / 2 } });
  mast = new WindMast({ parent: world, phone: PHONE, onPick: (a) => { mastSel = a; updateWindUI(); } });
  controls.addEventListener('start', () => mast.close()); // la carte bouge : pastille repliée
  wlayers = new WindLayers(wind, {
    parent: world, groundAt, toL93, bounds: { xmin: -WM / 2, xmax: WM / 2, zmin: -HM / 2, zmax: HM / 2 },
  }, 1500);
  particles.slabs = wlayers.slabs();
  // lignes des couches (de la plus haute à la plus basse) : case à cocher + vent lu à la verticale du déco
  const wlBox = document.getElementById('wlayers');
  let wlMode = 'agl';
  const buildLayerRows = () => {
    wlBox.innerHTML = '';
    for (const L of [...wlayers.layers].reverse().filter((l) => l.mode === wlMode)) {
      const row = document.createElement('label');
      row.className = 'wl';
      row.innerHTML = `<input type="checkbox"${L.on ? ' checked' : ''}/><span class="wl-name">${L.name}</span><span class="wl-val" data-id="${L.id}"></span>`;
      row.querySelector('input').addEventListener('change', (e) => {
        wlayers.setLayer(L.id, e.target.checked);
        particles.slabs = wlayers.slabs();
      });
      wlBox.appendChild(row);
    }
  };
  const wlModeSel = document.getElementById('wl-mode');
  wlModeSel.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mode === wlMode) return;
    wlMode = b.dataset.mode;
    wlModeSel.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    wlayers.setMode(wlMode);
    particles.slabs = wlayers.slabs();
    buildLayerRows();
    updateWindUI();
  }));
  buildLayerRows();
  document.getElementById('wsheets').addEventListener('change', (e) => wlayers.setSheets(e.target.checked));
  const trailIn = document.getElementById('wtrail');
  const setTrail = () => {
    particles.trail = +trailIn.value;
    document.getElementById('v-wtrail').textContent = +trailIn.value >= 9 ? 'très longues' : +trailIn.value >= 5 ? 'longues' : +trailIn.value >= 2.5 ? 'moyennes' : 'courtes';
  };
  trailIn.addEventListener('input', setTrail); setTrail();
  document.getElementById('warrows').addEventListener('change', (e) => wlayers.setArrows(e.target.checked));
  wTime.addEventListener('input', () => { wT = +wTime.value; updateWindUI(); });
  document.getElementById('wplay').addEventListener('click', (e) => {
    wPlaying = !wPlaying; e.currentTarget.textContent = wPlaying ? '❚❚' : '▶';
  });
  document.getElementById('wshow').addEventListener('change', (e) => { particles.visible = e.target.checked; updateMast(); });
  document.getElementById('wapply').addEventListener('click', () => {
    const m = valleyWind();
    params.windSpeed = Math.min(30, Math.round(m.kmh));
    params.windFrom = Math.round(m.from / 15) * 15 % 360;
    for (const key of ['windSpeed', 'windFrom']) {
      const el = document.getElementById(key); el.value = params[key]; el.dispatchEvent(new Event('input'));
    }
  });
  if (wind.thermalAt) {
    document.getElementById('therm-sec').hidden = false;
    // la zone jaune des thermiques est dessinée par le même calcul que les nuages (voir initClouds)
  }
  if (wind.cloudAt) initClouds();
  updateWindUI();
}
// run, repères des jours et longueur de la barre du temps, selon la prévision affichée
function showWindMeta() {
  const fmtRun = (iso) => { const d = new Date(iso); return `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}h`; };
  document.getElementById('v-wrun-t').textContent = wind.meta.run ? `run de ${fmtRun(wind.meta.run)}` : `récupéré le ${fmtRun(wind.meta.fetched)}`;
  const ticks = document.getElementById('wticks'), N = wind.NT - 1;
  ticks.innerHTML = '';
  wind.times.forEach((t, k) => {
    if (k && t.slice(0, 10) === wind.times[k - 1].slice(0, 10)) return;
    const d = new Date(t), el = document.createElement('span');
    el.style.left = `${(k / N) * 100}%`; el.textContent = `${DAYS[d.getDay()]} ${d.getDate()}`;
    ticks.appendChild(el);
  });
  document.getElementById('wsource').textContent =
    `${wind.meta.source}. Récupéré le ${new Date(wind.meta.fetched).toLocaleString('fr')} ; npm run wind pour actualiser.`;
  wTime.max = wind.NT - 1;
}
// change de modèle météo sans recharger la page : la prévision est remplacée dans le même objet `wind`,
// que les traînées, flèches, marches et nuages lisent déjà
let switching = null;
async function switchModel(id, sel) {
  const iso = wind.times[Math.round(wT)], frac = wT - Math.round(wT);
  const job = switching = id;
  sel.disabled = true; document.getElementById('timebar').classList.add('loading');
  const nw = await loadWind(id === 'arome' ? '' : `models/${id}/`);
  sel.disabled = false; document.getElementById('timebar').classList.remove('loading');
  if (job !== switching) return;
  if (!nw) { sel.value = MODEL_ID; sel.title = `${MODELS[id]} indisponible pour l'instant`; return; }
  sel.title = '';
  for (const k of Object.keys(wind)) delete wind[k];
  Object.assign(wind, nw, { field: wind });
  MODEL_ID = id; MODEL_NAME = MODELS[id];
  try { localStorage.setItem(MODEL_KEY, id); } catch { /* */ }
  showWindMeta();
  // même heure si le nouveau modèle la prévoit, sinon la plus proche
  let k = wind.times.indexOf(iso);
  if (k < 0) { const ms = Date.parse(iso); k = wind.times.reduce((b, t, i) => (Math.abs(Date.parse(t) - ms) < Math.abs(Date.parse(wind.times[b]) - ms) ? i : b), 0); }
  wT = Math.min(wind.NT - 1, Math.max(0, k + (wind.times[k] === iso ? frac : 0))); wTime.value = wT;
  // caches à vider
  if (tsheet) tsheet.key = '';
  if (wlayers) wlayers.lastT = null;
  if (clouds && wind.clouds) { clouds.setField(wind); SH.lastT = null; }
  OFF.lastH = null;
  updateWindUI();
}
// ---------------------------------------------------------------- nuages
function initClouds() {
  document.getElementById('cloud-sec').hidden = false;
  clouds = new CloudVolume(wind, { parent: world, dem, nx, ny, WM, HM, toL93, fog: scene.fog });
  SH.data = new Uint8Array(SH.nx * SH.nz);
  SH.ground = new Float32Array(SH.nx * SH.nz).map((_, n) => groundAt(-WM / 2 + WM * (n % SH.nx) / (SH.nx - 1), -HM / 2 + HM * Math.floor(n / SH.nx) / (SH.nz - 1)));
  SH.tex = new THREE.DataTexture(SH.data, SH.nx, SH.nz, THREE.RedFormat);
  SH.tex.magFilter = SH.tex.minFilter = THREE.LinearFilter;
  cloudShadowUniform.value = SH.tex;
  SH.on = true;
  const box = document.getElementById('clayers');
  for (const L of CLOUD_LAYERS) {
    const lab = document.createElement('label');
    lab.innerHTML = `<input type="checkbox" checked /> ${L.name}`;
    lab.querySelector('input').addEventListener('change', (e) => { clouds.setLayer(L.id, e.target.checked); SH.lastT = null; });
    box.appendChild(lab);
  }
  document.getElementById('cshow').addEventListener('change', (e) => { clouds.showClouds = e.target.checked; SH.lastT = null; });
  document.getElementById('tshow').addEventListener('change', (e) => { tsheet.visible = e.target.checked; updateThermUI(); });
  document.getElementById('cshadow').addEventListener('change', (e) => { SH.on = e.target.checked; SH.lastT = null; });
  if (PHONE && document.getElementById('cshow').checked) document.getElementById('cshow').click();
  const op = document.getElementById('copac');
  const setOp = () => { clouds.opacity = +op.value; document.getElementById('v-copac').textContent = '×' + (+op.value).toFixed(1); };
  op.addEventListener('input', setOp); setOp();
  const cm = document.getElementById('cmax');
  const setMax = () => { clouds.maxAlpha = 1 - +cm.value; document.getElementById('v-cmax').textContent = Math.round(+cm.value * 100) + ' %'; };
  cm.addEventListener('input', setMax); setMax();
}
function updateCloudShadow() {
  if (!clouds) return;
  const on = SH.on && clouds.showClouds;
  if (SH.lastT !== null && Math.abs(wT - SH.lastT) < 0.15 && SH.wasOn === on) return;
  SH.lastT = wT; SH.wasOn = on;
  for (let n = 0; n < SH.data.length; n++) {
    if (!on) { SH.data[n] = 0; continue; }
    const wx = -WM / 2 + WM * (n % SH.nx) / (SH.nx - 1), wz = -HM / 2 + HM * Math.floor(n / SH.nx) / (SH.nz - 1);
    const [x, y] = toL93(wx, wz);
    SH.data[n] = Math.round(255 * clouds.shadowAt(x, y, SH.ground[n], wT, SUN_DIR));
  }
  SH.tex.needsUpdate = true;
}
function updateCloudUI() {
  if (!wind?.cloudAt) return;
  const r = last?.results[selected];
  let px, pz, alt, who;
  if (r) { px = worldX(r.i * 2 + 0.5); pz = worldZ(r.j * 2 + 0.5); alt = r.alt; who = `déco ${tag(r, selected)}`; }
  else { px = controls.target.x; pz = controls.target.z; alt = groundAt(px, pz); who = 'point regardé'; }
  const [x, y] = toL93(px, pz);
  const g = groundAt(px, pz);
  // couches au-dessus de la vallée (on regarde aussi sous le déco : mer de nuages)
  const lays = wind.cloudLayersAt(x, y, wT, Math.min(g, 300));
  const r50 = (v) => Math.round(v / 50) * 50;
  const fmtL = (L) => `${r50(L.base)}–${r50(L.top + 100)} m · ${Math.round(L.max * 100)} %`;
  let h = '';
  if (!lays.length) h += `<div class="big">Ciel clair au ${who} ☀</div>`;
  else {
    const inside = lays.find((L) => L.base <= alt + 50 && L.top + 100 >= alt - 50 && L.max >= 0.5);
    const below = lays.filter((L) => L.top + 100 < alt - 50);
    const above = lays.filter((L) => L.base > alt + 50 && L.top < 6000);
    let msg;
    if (inside) msg = `Le ${who} est <b>dans la couche</b> (${fmtL(inside)}) : brouillard probable`;
    else if (below.length) {
      const B = below[below.length - 1], top = r50(B.top + 100);
      msg = B.max >= 0.7 ? `<b>Mer de nuages sous le ${who}</b> (sommet ${top} m) : déco au-dessus, atterro probablement dans le gris`
        : `Nuages bas épars sous le ${who} (jusqu'à ${top} m, ${Math.round(B.max * 100)} %)`;
      if (above.length) msg += ` · plafond à ${r50(above[0].base)} m`;
    }
    else if (above.length) msg = `Plafond nuageux à <b>${r50(above[0].base)} m</b>, soit +${r50(above[0].base - alt)} m au-dessus du ${who}`;
    else msg = 'Seulement des nuages en altitude';
    h += `<div class="big">${msg}</div>`;
    for (const L of lays) h += `<span>${L.base < 2000 ? 'Bas' : L.base < 6000 ? 'Moyens' : 'Hauts'}</span><span>${fmtL(L)}</span>`;
  }
  document.getElementById('cread').innerHTML = h;
  // diagramme altitude × heure de la journée au point
  const day = wind.times[Math.round(wT)].slice(0, 10);
  const hours = wind.times.map((t, k) => [t, k]).filter(([t]) => t.startsWith(day));
  const W = 330, H = 170, pad = { l: 34, b: 16, t: 18 }, bw = (W - pad.l) / hours.length;
  const ZMAX = 4000, HIGH = 14; // bandeau du haut : nuages au-dessus de 4 km (max) ; nuages sous le relief = vallées voisines
  const Y = (z) => H - pad.b - (z / ZMAX) * (H - pad.b - pad.t - HIGH);
  let sv = '';
  for (let z = 0; z <= ZMAX; z += 1000) sv += `<line x1="${pad.l}" x2="${W}" y1="${Y(z)}" y2="${Y(z)}" stroke="rgba(255,255,255,.07)"/><text x="${pad.l - 4}" y="${Y(z) + 3}" text-anchor="end">${z ? z / 1000 + ' km' : '0'}</text>`;
  sv += `<text x="${pad.l - 4}" y="${pad.t - 4 + HIGH / 2}" text-anchor="end">&gt;4 km</text>`;
  sv += `<rect x="${pad.l}" y="${Y(g)}" width="${W - pad.l}" height="${H - pad.b - Y(g)}" fill="rgba(138,109,75,.35)"/><line x1="${pad.l}" x2="${W}" y1="${Y(g)}" y2="${Y(g)}" stroke="#8a6d4b" stroke-width="1.5"/>`;
  const ceil = [];
  hours.forEach(([t, k], n) => {
    const x0 = pad.l + n * bw, cur = Math.round(wT) === k;
    sv += `<g class="col" data-k="${k}"><rect class="hl" x="${x0}" y="${pad.t - 6}" width="${bw}" height="${H - pad.b - pad.t + 6}" fill="${cur ? 'rgba(255,255,255,.1)' : 'transparent'}"/>`;
    for (let z = 0; z < ZMAX; z += 100) {
      const c = wind.cloudAt(x, y, z + 50, k);
      if (c > 0.04) sv += `<rect x="${x0 + 1}" y="${Y(z + 100)}" width="${bw - 2}" height="${Y(z) - Y(z + 100) + 0.3}" fill="rgba(232,238,247,${(0.15 + 0.85 * c).toFixed(2)})"/>`;
    }
    let hi = 0; for (let z = ZMAX; z < 12000; z += 200) hi = Math.max(hi, wind.cloudAt(x, y, z, k));
    if (hi > 0.04) sv += `<rect x="${x0 + 1}" y="${pad.t - 4}" width="${bw - 2}" height="${HIGH - 2}" rx="2" fill="rgba(200,215,240,${(0.12 + 0.8 * hi).toFixed(2)})"/>`;
    sv += `<text x="${x0 + bw / 2}" y="${H - 4}" text-anchor="middle"${cur ? ' style="fill:#fff;font-weight:600"' : ''}>${+t.slice(11, 13)}h</text></g>`;
    if (wind.thermalAt) { const th = wind.thermalAt(x, y, k); ceil.push([x0 + bw / 2, th.ceil - g >= 100 ? th.ceil : null]); }
  });
  if (r) sv += `<line x1="${pad.l}" x2="${W}" y1="${Y(alt)}" y2="${Y(alt)}" stroke="#fff" stroke-dasharray="3 3" stroke-width="1"/><text x="${W - 2}" y="${Y(alt) - 3}" text-anchor="end" style="fill:#fff">déco</text>`;
  let d = '';
  ceil.forEach(([cx, z], n) => { if (z != null) d += `${n && ceil[n - 1][1] != null ? 'L' : 'M'}${cx.toFixed(1)},${Y(z).toFixed(1)}`; });
  if (d) sv += `<path d="${d}" fill="none" stroke="#ff9f43" stroke-width="2"/>`;
  for (const [cx, z] of ceil) if (z != null) sv += `<circle cx="${cx}" cy="${Y(z)}" r="2" fill="#ff9f43"/>`;
  const chart = document.getElementById('cchart');
  chart.innerHTML = sv;
  chart.querySelectorAll('.col').forEach((b) => b.addEventListener('click', () => { wT = +b.dataset.k; wTime.value = wT; updateWindUI(); }));
}
// vent moyen sur la zone choisie, entre 800 et 1500 m (altitude des décos et du vol)
function valleyWind() {
  if (!grid) return { kmh: 0, from: 0 };
  const { W, H } = grid; let su = 0, sv = 0, n = 0;
  const sel = valleyIdx();
  const st = sel.length ? 6 : 30; // massif entier : échantillonnage plus lâche
  for (let j = 0; j < H; j += st) for (let i = 0; i < W; i += st) {
    const k = j * W + i;
    if (sel.length && !sel.some((v) => grid.valleys[v][k])) continue;
    const wx = worldX(i * 2 + 0.5), wz = worldZ(j * 2 + 0.5), g = groundAt(wx, wz);
    for (const alt of [800, 1000, 1200, 1500]) {
      if (alt < g + 50) continue;
      const [x, y] = toL93(wx, wz); const [u, v] = wind.sample(x, y, alt, wT);
      su += u; sv += v; n++;
    }
  }
  return n ? toMeteo(su / n, sv / n) : { kmh: 0, from: 0 };
}
// ---------------------------------------------------------------- thermiques
function updateThermUI() {
  if (!wind?.thermalAt) return;
  const r = last?.results[selected];
  let px, pz, alt, who;
  if (r) { px = worldX(r.i * 2 + 0.5); pz = worldZ(r.j * 2 + 0.5); alt = r.alt; who = `déco ${tag(r, selected)}`; }
  else { px = controls.target.x; pz = controls.target.z; alt = groundAt(px, pz); who = 'point regardé'; }
  const [x, y] = toL93(px, pz);
  const th = wind.thermalAt(x, y, wT);
  const above = th.ceil - alt;
  tsheet?.setColumn(r ? px : null, pz, alt, Math.round(th.ceil / 100) * 100);
  let h = '';
  if (above < 100) {
    h += `<div class="big">Pas de thermique exploitable au ${who}</div>` +
      `<span>Pourquoi</span><span>${th.sun < 80 ? 'pas ou peu de soleil' : 'air stable (inversion) : la bulle s\'arrête vite'}</span>`;
  } else {
    h += `<div class="big">Plafond <b>${Math.round(th.ceil / 50) * 50} m</b> · +${Math.round(above / 50) * 50} m au-dessus du ${who}</div>` +
      `<span>Limité par</span><span><b>${th.cumulus > 0.5 ? (th.cloudBase - alt < 300 ? 'des nuages bas collés au relief' : 'la base des cumulus ☁') : 'le sommet du thermique (ciel bleu)'}</b></span>`;
  }
  const cbAbove = th.cloudBase - alt;
  h += `<span>Base des nuages</span><span><b>${Math.round(th.cloudBase / 50) * 50} m</b>${cbAbove < 150 ? ' · air saturé : nuages bas ou brouillard au niveau du déco' : ''}</span>` +
    `<span>Soleil</span><span><b>${Math.round(th.sun)} W/m²</b></span>`;
  document.getElementById('tread').innerHTML = h;
  // légende sur la carte quand la couche convective est affichée
  const lg = document.getElementById('tlegend');
  lg.hidden = !document.getElementById('tshow').checked;
  document.getElementById('tlegend-v').textContent = above < 100
    ? `pas de thermique au ${who}` : `plafond ${Math.round(th.ceil / 50) * 50} m au ${who} (+${Math.round(above / 50) * 50} m)`;
  // journée au point choisi : hauteur au-dessus du déco heure par heure
  const day = wind.times[Math.round(wT)].slice(0, 10);
  const hours = wind.times.map((t, k) => [t, k]).filter(([t]) => t.startsWith(day));
  const vals = hours.map(([t, k]) => { const v = wind.thermalAt(x, y, k); return { t, k, h: Math.max(0, v.ceil - alt), cu: v.cumulus > 0.5 }; });
  const W = 330, H = 120, pad = { l: 30, b: 16, t: 14 }, bw = (W - pad.l) / vals.length;
  const maxH = Math.max(1000, ...vals.map((v) => v.h));
  const Y = (v) => H - pad.b - (v / maxH) * (H - pad.b - pad.t);
  let svgH = '';
  for (let v = 0; v <= maxH; v += maxH > 2000 ? 1000 : 500) svgH += `<line x1="${pad.l}" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,.08)"/><text x="${pad.l - 4}" y="${Y(v) + 3}" text-anchor="end">${v ? '+' + v : '0'}</text>`;
  vals.forEach((v, n) => {
    const x0 = pad.l + n * bw + 2, cur = Math.round(wT) === v.k;
    const col = '#' + stepColor(v.h).getHexString();
    svgH += `<g class="bar" data-k="${v.k}"><rect x="${x0 - 2}" y="${pad.t - 4}" width="${bw}" height="${H - pad.b - pad.t + 4}" fill="${cur ? 'rgba(255,255,255,.08)' : 'transparent'}"/>` +
      `<rect class="b" x="${x0}" y="${Y(v.h)}" width="${bw - 4}" height="${Math.max(0, H - pad.b - Y(v.h))}" rx="2" fill="${v.h < 100 ? 'rgba(255,255,255,.15)' : col}"/>` +
      (v.cu && v.h >= 100 ? `<text x="${x0 + (bw - 4) / 2}" y="${Y(v.h) - 3}" text-anchor="middle" style="fill:#fff">☁</text>` : '') +
      `<text x="${x0 + (bw - 4) / 2}" y="${H - 4}" text-anchor="middle"${cur ? ' style="fill:#fff;font-weight:600"' : ''}>${+v.t.slice(11, 13)}h</text></g>`;
  });
  const chart = document.getElementById('tchart');
  chart.innerHTML = svgH;
  chart.querySelectorAll('.bar').forEach((b) => b.addEventListener('click', () => {
    wT = +b.dataset.k; wTime.value = wT; updateWindUI();
  }));
}

// vent en altitude au point choisi (mât + cartouche) : plage d'altitudes fixe sur la journée, pas de 200 m (8 lignes au plus)
function mastPoint() {
  const r = last?.results[selected];
  if (!r) return null;
  const px = worldX(r.i * 2 + 0.5), pz = worldZ(r.j * 2 + 0.5), g = r.alt, [x, y] = toL93(px, pz);
  const day = wind.times[Math.round(wT)].slice(0, 10);
  const key = `${px},${pz},${day},${MODEL_ID}`;
  if (mast.key !== key) {
    let cmax = g;
    if (wind.thermalAt) wind.times.forEach((t, k) => { if (t.startsWith(day)) cmax = Math.max(cmax, wind.thermalAt(x, y, k).ceil); });
    const top = Math.min(3100, Math.max(cmax + 400, g + 1200)), lo = Math.ceil((g + 100) / 100) * 100;
    const maxN = PHONE ? 6 : 8;
    let step = PHONE ? 300 : 200;
    while ((top - lo) / step + 1 > maxN && step < 500) step += 100;
    const alts = []; for (let a = lo; a <= top + 1 && alts.length < maxN; a += step) alts.push(a);
    if (mast.pt && (mast.pt.px !== px || mast.pt.pz !== pz)) mastSel = null; // autre point : flèche à déco + 500 m
    mast.key = key; mast.alts = alts; mast.pt = { px, pz, g, x, y, r };
  }
  if (mastSel !== 'deco' && !mast.alts.includes(mastSel)) mastSel = mast.alts.reduce((a, b) => (Math.abs(b - g - 500) < Math.abs(a - g - 500) ? b : a));
  return mast.pt;
}
function updateMast() {
  if (!mast) return;
  const P = document.getElementById('wshow').checked ? mastPoint() : null;
  if (!P) { mast.hide(); return; }
  const { px, pz, g, x, y, r } = P;
  const deco = { alt: Math.round(g), deco: true, ...windAt(px, pz, g + 50) };
  if (wind.gustAt) deco.gust = wind.meta.gusts === 'excess' ? deco.kmh + wind.gustAt(x, y, wT) : wind.gustAt(x, y, wT);
  const th = wind.thermalAt ? wind.thermalAt(x, y, wT) : null;
  const t = OFF.on ? OFF.takeoffs[OFF.sel] : null;
  const name = t ? t.name.split(' · ')[0] : `déco ${tag(r, selected)}`;
  mast.set({ x: px, z: pz, g, rows: [deco, ...mast.alts.map((a) => ({ alt: a, ...windAt(px, pz, a) }))], sel: mastSel,
    ceil: th && th.ceil - g >= 100 ? th.ceil : null, base: th?.cloudBase ?? null,
    title: `Vent au-dessus de ${name} · ${fmtTime(wind.times[Math.round(wT)]).split(' ').pop()} · ${MODEL_NAME}` });
}
// timeline dépliée : une rangée par altitude du mât (vent moyen ; les rafales ne sont prévues qu'au sol, rangée du déco)
function updateAltGrid() {
  const box = document.getElementById('walts'), btn = document.getElementById('walt-btn');
  if (!box || !wind || !mast) return;
  const P = mastPoint();
  btn.hidden = !P;
  const open = altOpen && !!P;
  btn.classList.toggle('on', open); btn.setAttribute('aria-expanded', open);
  document.body.classList.toggle('alt-open', open);
  box.hidden = !open;
  if (!open) { box.dataset.key = ''; document.body.style.setProperty('--alt-h', '0px'); return; }
  const N = wind.NT - 1, cur = Math.round(wT), key = `${mast.key}|${mastSel}|${cur}|${box.clientWidth}`;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const sx = toL93(P.px, P.pz);
  const cw = PHONE ? 46 : box.clientWidth / (N + 1), wide = PHONE || cw >= 22;
  let h = '';
  for (const a of [...mast.alts].reverse()) {
    let cells = '';
    for (let k = 0; k <= N; k++) {
      const m = toMeteo(...wind.field.sample(sx[0], sx[1], a, k)), col = '#' + windColor(m.kmh).getHexString();
      const pos = PHONE ? '' : ` style="left:${Math.max(0, (k - 0.5) / N) * 100}%;width:${((Math.min(N, k + 0.5) - Math.max(0, k - 0.5)) / N) * 100}%;--c:${col}"`;
      cells += `<span class="ac${k === cur ? ' cur' : ''}" data-k="${k}"${PHONE ? ` style="--c:${col}"` : pos} title="${a} m · ${fmtTime(wind.times[k])} · ${compassName(m.from)} ${Math.round(m.kmh)} km/h"><i style="transform:rotate(${(m.from + 180).toFixed(0)}deg)"><svg viewBox="0 0 12 12" width="9" height="9"><path d="M6 1 10 9 6 7 2 9z" fill="currentColor"/></svg></i>${wide ? `<b>${Math.round(m.kmh)}</b>` : ''}</span>`;
    }
    h += `<div class="ar${a === mastSel ? ' sel' : ''}" data-alt="${a}"><span class="al">${a}</span><div class="acs">${cells}</div></div>`;
  }
  h += `<div class="ar deco${mastSel === 'deco' ? ' sel' : ''}" data-alt="deco"><span class="al">déco ↓</span></div>`;
  box.innerHTML = h;
  document.body.style.setProperty('--alt-h', `${box.offsetHeight + 6}px`); // téléphone : la barre des calques descend d'autant
  if (PHONE) syncAltScroll();
}
function syncAltScroll() {
  const L = document.getElementById('wstat').scrollLeft;
  for (const c of document.querySelectorAll('#walts .acs')) c.scrollLeft = L;
}
{
  const box = document.getElementById('walts');
  box.addEventListener('click', (e) => {
    const row = e.target.closest('.ar'), cell = e.target.closest('.ac');
    if (!row) return;
    mastSel = row.dataset.alt === 'deco' ? 'deco' : +row.dataset.alt;
    if (cell) { wT = +cell.dataset.k; wTime.value = wT; }
    updateWindUI();
  });
  document.getElementById('walt-btn').addEventListener('click', () => {
    altOpen = !altOpen;
    try { localStorage.setItem('takeopf-alts', altOpen ? '1' : '0'); } catch {}
    updateWindUI();
  });
  if (PHONE) document.getElementById('wstat').addEventListener('scroll', syncAltScroll, { passive: true });
}
function updateWindUI() {
  if (!wind) return;
  updateMast();
  updateAltGrid();
  requestLift();
  updateThermUI();
  updateCloudUI();
  if (OFF.on && last && Math.round(wT) !== OFF.lastH) { OFF.lastH = Math.round(wT); renderList(); buildMarkers(); }
  updateTimeStatus();
  document.getElementById('v-wtime').textContent = fmtTime(wind.times[Math.round(wT)]);
  const arrow = (from) => `<span class="arrow" style="display:inline-block;transform:rotate(${from + 180}deg)">↑</span>`;
  const fmt = (m) => `${arrow(m.from)}<b>${compassName(m.from)} ${Math.round(m.kmh)} km/h</b>`;
  let h = '';
  const r = last?.results[selected];
  if (r) {
    const tx = worldX(r.i * 2 + 0.5), tz = worldZ(r.j * 2 + 0.5);
    const m = windAt(tx, tz, r.alt + 50);
    const face = Math.abs(((m.from - r.aspect + 540) % 360) - 180);
    h += `<span>Au déco ${tag(r, selected)}</span><span>${fmt(m)} · ${m.kmh < 3 ? 'quasi nul' : face <= 45 ? 'face ✓' : face <= 90 ? 'travers' : 'de dos ✗'}</span>`;
    const lx = worldX(r.li * 2 + 0.5), lz = worldZ(r.lj * 2 + 0.5);
    h += `<span>À l'atterro</span><span>${fmt(windAt(lx, lz, r.landAlt + 10))}</span>`;
  }
  if (grid) h += `<span>Zone, 800–1500 m</span><span>${fmt(valleyWind())}</span>`;
  document.getElementById('wreadout').innerHTML = h;
  // profil par couche à la verticale du déco choisi (ou du point regardé)
  let px, pz, where;
  if (r) { px = worldX(r.i * 2 + 0.5); pz = worldZ(r.j * 2 + 0.5); where = `à la verticale du déco ${tag(r, selected)}`; }
  else { px = controls.target.x; pz = controls.target.z; where = 'au point regardé'; }
  document.getElementById('wl-where').textContent = where;
  const g0 = groundAt(px, pz);
  for (const L of WIND_LAYERS) {
    const el = document.querySelector(`.wl-val[data-id="${L.id}"]`);
    if (!el) continue;
    const alt = L.agl != null ? g0 + L.agl : L.alt;
    if (alt < g0 + 20) { el.innerHTML = '<i>sous le relief</i>'; continue; }
    const m = windAt(px, pz, alt);
    const col = '#' + windColor(m.kmh).getHexString();
    el.innerHTML = `${arrow(m.from)}<b>${compassName(m.from)} ${Math.round(m.kmh)}</b><span class="wl-bar"><span style="width:${Math.min(100, m.kmh / 40 * 100)}%;background:${col}"></span></span>`;
  }
}

const clock = new THREE.Clock();
let frameN = 0, lastFrameT = 0;
const _pv = new THREE.Vector3();
let elapsed = 0;
renderer.setAnimationLoop(() => {
  const now = performance.now();
  if (flight) {
    const t = Math.min(1, (now - flight.t0) / flight.dur), e = ease(t);
    controls.target.lerpVectors(flight.fromT, flight.toT, e);
    camera.position.lerpVectors(flight.fromP, flight.toP, e);
    if (t >= 1) { const f = flight; flight = null; f.done?.(); }
  }
  updateFling(Math.min(0.05, (now - (lastFrameT || now)) / 1000)); lastFrameT = now;
  controls.update();
  { // la caméra ne passe jamais sous le relief
    const gy = groundAt(camera.position.x, camera.position.z) * world.scale.y + 40;
    if (camera.position.y < gy) camera.position.y = gy;
  }
  frameN++;
  if ((frameN & 7) === 4 && placesGroup.visible) { // villes : par population, sans chevauchement à l'écran
    const sy = world.scale.y, kept = [];
    for (const L of placeLabels) { // déjà triées de la plus peuplée à la moins peuplée
      let show = Math.hypot(camera.position.x - L.x, camera.position.y - L.y * sy, camera.position.z - L.z) < L.max;
      if (show) {
        _pv.set(L.x, (L.y + 40) * sy, L.z).project(camera);
        if (_pv.z > 1 || Math.abs(_pv.x) > 1.1 || Math.abs(_pv.y) > 1.1) show = false;
        else {
          const sx = (_pv.x + 1) * innerWidth / 2, syy = (1 - _pv.y) * innerHeight / 2;
          show = kept.every((k) => Math.abs(k.x - sx) * 2 > k.w + L.w || Math.abs(k.y - syy) * 2 > k.h + L.h + 4);
          if (show) kept.push({ x: sx, y: syy, w: L.w, h: L.h });
        }
      }
      L.obj.visible = show; // (le moteur d'étiquettes gère lui-même style.display)
    }
  }
  if (air && (frameN & 7) === 6) air.updateLabels(camera, world.scale.y, _pv);
  if ((frameN & 7) === 5) lift.updateLabels(camera, world.scale.y, _pv);
  if (siteLabels.length && (frameN & 7) === 0) {
    const sy = world.scale.y;
    for (const L of siteLabels) {
      // au-delà de 9 km : simple pastille ; au-delà de 16 km : masqué (sauf le site choisi), pour ne pas encombrer l'écran
      const d = Math.hypot(camera.position.x - L.x, camera.position.y - L.y * sy, camera.position.z - L.z);
      const k2 = VIEW2D.on ? 2.2 : 1, far = d > 9000 * k2, gone = d > 16000 * k2 && !L.keep;
      if (L.far !== far) { L.far = far; L.el.classList.toggle('far', far); }
      if (L.gone !== gone) { L.gone = gone; for (const o of L.objs || []) o.visible = !gone; }
    }
  }
  const az = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
  needle.style.transform = `rotate(${az}rad)`;

  const dtw = clock.getDelta();
  elapsed += dtw; TIME.value = elapsed % 3600;
  sunfx.updateSuns(controls.target, camera.position.distanceTo(controls.target), world.scale.y, elapsed);
  if ((frameN & 7) === 2) {
    const camD = camera.position.distanceTo(controls.target);
    updateRoads(camD);
    updateSun();
    props.update(controls.target, camD, world.scale.y);
    const pl = props.housesAt();
    PROPS_AT.r.value = pl ? pl.r : 0; if (pl) PROPS_AT.c.value.set(pl.x, pl.z);
  }
  if (particles) {
    if (wPlaying) {
      wT = (wT + dtw / 1.5) % (wind.NT - 1); wTime.value = wT;
      if (Math.abs(wT - (particles.lastUi ?? -9)) > 0.25) { particles.lastUi = wT; updateWindUI(); }
    }
    const camD = camera.position.distanceTo(controls.target);
    particles.setFocus(controls.target, Math.min(12000, Math.max(2000, camD * 0.6)));
    mast?.frame(camD, dtw, camera);
    particles.update(dtw, wT);
    wlayers.update(wT);
    if (tsheet) { tsheet.hideCumulus = !!clouds?.showClouds; tsheet.update(wT, controls.target, camD); }
    if (clouds) { clouds.uniforms.uNearFade.value = Math.min(3000, Math.max(400, camD * 0.35)); clouds.uniforms.uNearIn.value = camD * 1.6; }
    clouds?.update(wT, dtw, camera, SUN_DIR);
    updateCloudShadow();
  }
  const el = elapsed;
  for (const gl of gliders) {
    const f = (el * gl.speed) % 1;
    const n = gl.pts.length - 1, x = f * n, i = Math.floor(x), u = x - i;
    const a = gl.pts[i], b = gl.pts[Math.min(n, i + 1)];
    gl.obj.position.lerpVectors(a, b, u);
    gl.obj.position.y += 25;
    const dir = new THREE.Vector3().subVectors(b, a);
    gl.obj.rotation.y = Math.atan2(dir.x, dir.z);
    gl.obj.scale.y = 1 / world.scale.y;
  }
  if (mast) mast.over.visible = false;
  renderer.render(scene, camera);
  clouds?.render(renderer, camera);
  mast?.renderOver(renderer, camera);
  labels.render(scene, camera);
});
