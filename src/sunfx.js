// Mode « faces au soleil » : la chauffe se lit comme de la lumière et du mouvement, pas comme de la peinture.
//  - ombres portées du relief (calculées ici à chaque changement d'heure), lues par le shader du terrain
//  - carte de chaleur (exposition × pas d'ombre), qui place :
//      · des bulles de chaleur dorées qui montent au-dessus des faces les plus chaudes (et dérivent avec le vent)
//      · en option, quelques rayons de soleil qui tombent du ciel sur les points les plus chauds
//  - un soleil visible dans le ciel
import * as THREE from 'three';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class SunFX {
  /**
   * @param o.scene scène (soleil et rayons, hors exagération du relief)
   * @param o.world groupe monde (bulles, qui suivent le relief exagéré)
   * @param o.groundAt (wx, wz) → altitude
   */
  constructor({ scene, world, groundAt, WM, HM, lowmem, field, toL93, time }) {
    Object.assign(this, { scene, world, groundAt, WM, HM, lowmem, field, toL93 });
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
    this.on = false; this.sunDir = new THREE.Vector3(0, 1, 0); this.el = 0;
    this.time = time;
    this.makeSun(); this.makeMotes(); this.makeRays();
  }

  // ------------------------------------------------------------ ombres portées et carte de chaleur
  setSun(dir, elDeg) {
    this.sunDir.copy(dir); this.el = elDeg;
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
      this.heat[k] = elDeg > 0 ? smooth(0.05, 0.6, rel) * smooth(0.15, 0.45, ins) * (1 - sh[k]) : 0;
    }
    this.tex.needsUpdate = true;
    this.raysAt = null; // à replacer
  }
  heatAt(wx, wz) {
    const c = Math.floor((wx + this.WM / 2) / this.s), r = Math.floor((wz + this.HM / 2) / this.s);
    return c < 0 || r < 0 || c >= this.W || r >= this.H ? 0 : this.heat[r * this.W + c];
  }

  // ------------------------------------------------------------ soleil visible
  makeSun() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,250,232,1)'); gr.addColorStop(0.12, 'rgba(255,246,220,1)'); gr.addColorStop(0.3, 'rgba(255,216,144,0.55)');
    gr.addColorStop(1, 'rgba(255,200,120,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    this.sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, fog: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.sun.scale.set(16000, 16000, 1); this.sun.renderOrder = -0.5; this.sun.visible = false;
    this.scene.add(this.sun);
  }

  // ------------------------------------------------------------ bulles de chaleur
  makeMotes() {
    const n = this.nm = this.lowmem ? 140 : 260;
    this.mp = new Float32Array(n * 3); this.mAge = new Float32Array(n); this.mLife = new Float32Array(n);
    this.mHeat = new Float32Array(n); this.mAlpha = new Float32Array(n);
    const seed = new Float32Array(n).map(() => Math.random() * 100);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.mp, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aHeat', new THREE.BufferAttribute(this.mHeat, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.mAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.motes = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: this.time, uDpr: { value: Math.min(2, devicePixelRatio || 1) } },
      vertexShader: `
        attribute float aHeat, aAlpha, aSeed; uniform float uTime, uDpr; varying float vA, vH;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (14.0 + 10.0 * aHeat) * uDpr;
          vA = aAlpha * (0.75 + 0.25 * sin(uTime * 6.0 + aSeed)); vH = aHeat;
        }`,
      fragmentShader: `
        varying float vA, vH;
        void main() {
          // luciole : cœur clair et halo doré qui s'éteint en douceur (mélange additif)
          vec2 p = gl_PointCoord * 2.0 - 1.0; p.y *= 0.8;
          float d2 = dot(p, p);
          float g = exp(-d2 * 9.0) + 0.9 * exp(-d2 * 60.0);
          vec3 c = mix(vec3(1.0, 0.62, 0.22), vec3(1.0, 0.97, 0.85), exp(-d2 * 40.0));
          gl_FragColor = vec4(c * g * vA, 1.0);
          #include <colorspace_fragment>
        }`,
    }));
    this.motes.frustumCulled = false; this.motes.renderOrder = 4; this.motes.visible = false;
    this.world.add(this.motes);
    for (let k = 0; k < n; k++) { this.mLife[k] = 1; this.mAge[k] = Math.random(); this.mp[k * 3 + 1] = -1e5; }
    this.tmp = [0, 0];
  }
  spawnMote(k, cx, cz, R) {
    for (let tries = 0; tries < 24; tries++) {
      const r = R * Math.sqrt(Math.random()), a = Math.random() * Math.PI * 2;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r, h = this.heatAt(x, z);
      if (h < 0.35 || Math.random() > h * h) continue;
      this.mp[k * 3] = x; this.mp[k * 3 + 1] = this.groundAt(x, z) + 20; this.mp[k * 3 + 2] = z;
      this.mHeat[k] = h; this.mAge[k] = 0; this.mLife[k] = 4 + Math.random() * 2;
      return;
    }
    this.mp[k * 3 + 1] = -1e5; this.mAge[k] = 0; this.mLife[k] = 0.5 + Math.random(); this.mHeat[k] = 0; // rien de chaud ici : on réessaiera
  }

  // ------------------------------------------------------------ rayons de soleil (option)
  makeRays() {
    const geo = new THREE.CylinderGeometry(1.8, 0.6, 1, 16, 1, true).translate(0, 0.5, 0); // s'évase vers le ciel
    this.nr = this.lowmem ? 5 : 8;
    this.rays = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: this.time },
      vertexShader: `
        uniform float uTime; varying float vH, vF, vS;
        void main() {
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vec3 N = normalize(mat3(modelMatrix * instanceMatrix) * vec3(position.x, 0.0, position.z));
          vF = abs(dot(N, normalize(cameraPosition - wp.xyz)));   // plus dense au centre du faisceau vu de face
          vH = position.y; vS = float(gl_InstanceID);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform float uTime; varying float vH, vF, vS;
        void main() {
          float a = 0.22 * smoothstep(0.0, 0.08, vH) * pow(1.0 - vH, 1.6) * pow(vF, 1.2) * (0.8 + 0.2 * sin(uTime * 0.7 + vS * 1.7));
          gl_FragColor = vec4(vec3(1.0, 0.90, 0.68) * a, 1.0); // (mélange additif : la couleur porte déjà l'intensité)
          #include <colorspace_fragment>
        }`,
    }), this.nr);
    this.rays.count = 0; this.rays.frustumCulled = false; this.rays.renderOrder = 5; this.rays.visible = false;
    this.scene.add(this.rays);
    this.raysOn = true; this.raysAt = null;
  }
  placeRays(cx, cz, R, exag) {
    const { W, H, s, heat, WM, HM } = this;
    const c0 = Math.max(1, Math.floor((cx - R + WM / 2) / s)), c1 = Math.min(W - 2, Math.ceil((cx + R + WM / 2) / s));
    const r0 = Math.max(1, Math.floor((cz - R + HM / 2) / s)), r1 = Math.min(H - 2, Math.ceil((cz + R + HM / 2) / s));
    const cand = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const h = heat[r * W + c];
      if (h < 0.5) continue;
      // chaleur moyenne sur ~5 cellules : on vise de vrais versants chauds, pas un pixel isolé
      let m = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) m += heat[Math.min(H - 1, Math.max(0, r + j)) * W + Math.min(W - 1, Math.max(0, c + i))];
      cand.push({ c, r, m: m / 25 });
    }
    cand.sort((a, b) => b.m - a.m);
    const keep = [];
    for (const p of cand) {
      if (keep.length >= this.nr) break;
      if (keep.every((q) => Math.hypot(q.c - p.c, q.r - p.r) * s > 1500)) keep.push(p);
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.sunDir), v = new THREE.Vector3(), sc = new THREE.Vector3();
    keep.forEach((p, i) => {
      const x = (p.c + 0.5) * s - WM / 2, z = (p.r + 0.5) * s - HM / 2;
      const rad = 60 + 50 * p.m;
      m.compose(v.set(x, this.groundAt(x, z) * exag - 80, z), q, sc.set(rad, 2200, rad));
      this.rays.setMatrixAt(i, m);
    });
    this.rays.count = keep.length; this.rays.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------ chaque image
  setVisible(on) {
    this.on = on;
    this.sun.visible = on && this.el > -1;
    this.motes.visible = on && this.el > 0;
    this.rays.visible = on && this.raysOn && this.el > 0;
  }
  update(dt, t, camera, target, camD, exag) {
    if (!this.on) return;
    this.sun.position.copy(camera.position).addScaledVector(this.sunDir, 120000);
    if (this.el <= 0) return;
    const R = Math.min(12000, Math.max(2000, camD * 0.6));
    if (this.rays.visible) {
      const a = this.raysAt;
      if (!a || Math.hypot(a.x - target.x, a.z - target.z) > 1000 || a.exag !== exag || Math.abs(a.R - R) > R * 0.3) {
        this.raysAt = { x: target.x, z: target.z, exag, R };
        this.placeRays(target.x, target.z, Math.max(3000, R), exag);
      }
    }
    dt = Math.min(dt, 0.05);
    const zoom = Math.min(5, Math.max(1, R / 2000)), { mp, tmp } = this;
    for (let k = 0; k < this.nm; k++) {
      this.mAge[k] += dt;
      if (this.mAge[k] > this.mLife[k]) { this.spawnMote(k, target.x, target.z, R); continue; }
      if (mp[k * 3 + 1] < -1e4) { this.mAlpha[k] = 0; continue; }
      // montée (~300 m en 5 s, accélérée au loin comme le vent) et dérive avec le vent AROME
      mp[k * 3 + 1] += 60 * zoom * dt;
      if (this.field) {
        const [lx, ly] = this.toL93(mp[k * 3], mp[k * 3 + 2]);
        this.field.sample(lx, ly, mp[k * 3 + 1], t, tmp);
        mp[k * 3] += tmp[0] * dt * 15 * zoom; mp[k * 3 + 2] -= tmp[1] * dt * 15 * zoom;
      }
      const f = this.mAge[k], L = this.mLife[k];
      this.mAlpha[k] = Math.max(0, Math.min(1, f / 0.6, (L - f) / 0.6)) * (0.55 + 0.45 * this.mHeat[k]);
    }
    const at = this.motes.geometry.attributes;
    at.position.needsUpdate = at.aHeat.needsUpdate = at.aAlpha.needsUpdate = true;
  }
}
