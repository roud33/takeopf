// Web Worker : construit la grille une fois, puis relance l'analyse à chaque changement de réglages.
import { buildGrid, analyze, valleyMask, manual, addWires } from './analysis.js';
import { liftBlocks, liftClasses } from './liftcore.js';

let grid = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    grid = buildGrid(m.dem, m.open, m.built, m.nx, m.ny, m.cell, m.zones);
    if (m.wires) addWires(grid, m.wires, m.x0, m.y0);
    if (m.landings) { // atterros répertoriés (cellules d'analyse) : comptés comme atterros même s'ils sont en pente
      grid.extraLand = new Uint8Array(grid.W * grid.H);
      for (const [i, j] of m.landings) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const ii = i + a, jj = j + b;
        if (ii >= 0 && jj >= 0 && ii < grid.W && jj < grid.H) grid.extraLand[jj * grid.W + ii] = 1;
      }
    }
    const lb = liftBlocks(grid); // altitudes des blocs où lire le vent (faces au vent)
    self.postMessage({ type: 'grid', W: grid.W, H: grid.H, cell: grid.cell, valleys: grid.valleys, wireH: grid.wireH, lift: lb });
  } else if (m.type === 'lift') { // faces au vent à une heure donnée
    const r = liftClasses(grid, m.bu, m.bv, m.BW);
    self.postMessage({ type: 'lift', key: m.key, ...r }, [r.cls.buffer]);
  } else if (m.type === 'manual') {
    const r = manual(grid, m.params, m.takeoff, m.landing ?? -1, m.landings ?? null, m.hdg ?? null);
    self.postMessage({ type: 'manual', id: m.id, who: m.who, ...r }, [r.reach.buffer]);
  } else if (m.type === 'run') {
    if (m.valleys?.rect) { // rectangle tracé : décos limités à la zone
      const [i0, j0, i1, j1] = m.valleys.rect;
      grid.valley = new Uint8Array(grid.W * grid.H);
      for (let j = j0; j <= j1; j++) grid.valley.fill(1, j * grid.W + i0, j * grid.W + i1 + 1);
    } else grid.valley = m.valleys === 'massif' ? new Uint8Array(grid.W * grid.H).fill(1) : valleyMask(grid, m.valleys);
    const t0 = performance.now();
    const r = analyze(grid, m.params, (pr) => self.postMessage({ type: 'progress', ...pr }));
    self.postMessage({ type: 'result', id: m.id, ms: performance.now() - t0, ...r },
      r.results.map((x) => x.reach.buffer)); // zones atteignables transférées sans copie
  }
};
