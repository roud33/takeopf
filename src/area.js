// Massifs disponibles. Un seul est chargé à la fois : ?zone=basque dans l'adresse (navigateur),
// ou ZONE=basque devant les scripts (ex. ZONE=basque npm run data). Par défaut : les Vosges.
// Lambert 93 (EPSG:2154). Ligne 0 de la grille = bord nord (convention image). Cellule de 25 m (analyse à 50 m).
export const REGIONS = {
  vosges: {
    id: 'vosges', name: 'Massif des Vosges', short: 'Vosges', dir: 'data',
    // de Saverne / Reinhardsmunster au Ballon d'Alsace, de Remiremont / Gérardmer au bord de la plaine d'Alsace
    xmin: 968000, ymin: 6746000, xmax: 1037000, ymax: 6865000, nx: 2760, ny: 4760,
    ortho: { tx: 3, ty: 5, px: 2048 }, chunks: [27, 45], // photo de base 3×5 tuiles (≈11 m/px)
    depts: ['67', '68', '88', '90', '70', '54', '57'],
    view: { target: [1001000, 6803000, 700], camera: [1048000, 6735000, 62000] },
    home: /gaschney/i, // site d'accueil
    massif: { relief: 300, floor: 330, high: 650 }, // limite du massif (voir massif.js)
  },
  basque: {
    id: 'basque', name: 'Pays basque', short: 'Pays basque', dir: 'data/basque',
    // de la Rhune / Hendaye à Tardets, de Bayonne aux crêtes frontières (un peu de Navarre au sud)
    xmin: 312000, ymin: 6220000, xmax: 396000, ymax: 6280000, nx: 3360, ny: 2400,
    ortho: { tx: 4, ty: 3, px: 2048 }, chunks: [32, 24],
    depts: ['64', '40'], minPop: 600, // villages basques : plus petits
    view: { target: [350000, 6245000, 400], camera: [356000, 6188000, 42000] },
    home: /baigura/i,
    massif: { relief: 250, floor: 120, high: 500 },
  },
};
const pick = () => {
  try { if (typeof location !== 'undefined') return new URLSearchParams(location.search).get('zone'); } catch { /* */ }
  return typeof process !== 'undefined' ? process.env?.ZONE : null;
};
export const REGION = REGIONS[pick()] || REGIONS.vosges;
export const AREA = REGION;
export const CELL = (AREA.xmax - AREA.xmin) / AREA.nx;

// Une zone est soit une vallée = bassin versant drainé par son `outlet`,
// soit une commune (`commune` = nom officiel IGN, limites téléchargées par `npm run data`).
// `view` : point visé et position de caméra pour la vue d'ensemble (coordonnées Lambert 93 + hauteur).
export const VALLEYS = REGION.id !== 'vosges' ? [] : [
  {
    id: 'orbey', name: "Vallée d'Orbey",
    outlet: { x: 1016992, y: 6790586 }, // la Weiss à Kaysersberg
    view: { target: [1009500, 6790000, 500], camera: [1021000, 6791000, 7000] },
  },
  {
    id: 'munster', name: 'Vallée de Munster',
    outlet: { x: 1014422, y: 6782936 }, // la Fecht à Walbach
    view: { target: [1006000, 6777500, 600], camera: [1019000, 6769000, 7500] },
  },
  {
    id: 'bonhomme', name: 'Le Bonhomme', commune: 'Le Bonhomme',
    // haute vallée de la Béhine, jusqu'au col du Bonhomme et à la Tête des Faux
    view: { target: [1004600, 6792500, 750], camera: [1013500, 6784500, 5600] },
  },
  {
    id: 'labaroche', name: 'Labaroche', commune: 'Labaroche',
    // plateau entre Orbey et la plaine : il s'écoule vers l'est, hors des deux vallées
    view: { target: [1011900, 6787250, 650], camera: [1021500, 6780500, 4800] },
  },
];

// Zones au format attendu par buildGrid, en unités de cellules de rendu (u vers l'est, v vers le sud).
// `communes` : { id: GeoJSON geometry (Lambert 93) } pour les zones de type commune.
export function gridZones(communes = {}) {
  const u = (x) => (x - AREA.xmin) / CELL, v = (y) => (AREA.ymax - y) / CELL;
  return VALLEYS.map((z) => {
    if (z.outlet) return { outlet: { i: u(z.outlet.x) - 0.5, j: v(z.outlet.y) - 0.5 } };
    const geom = communes[z.id];
    if (!geom) return { rings: [] };
    const polys = geom.type === 'MultiPolygon' ? geom.coordinates : [geom.coordinates];
    return { rings: polys.flat().map((ring) => ring.map(([x, y]) => [u(x), v(y)])) };
  });
}
