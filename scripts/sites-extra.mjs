// Sites absents d'OpenStreetMap, ajoutés à la main (fusionnés par fetch-sites.mjs).
// `note` s'affiche dans la fiche : préciser ce qui est vérifié et ce qui ne l'est pas.
// Mieux encore : les ajouter dans OpenStreetMap (tag free_flying:site=takeoff), ils seront alors importés.
export const EXTRA_SITES = [
  {
    id: 'x-balveurche', kind: 'takeoff', name: 'Balveurche', lon: 6.9980, lat: 48.0650, ele: 1120,
    orient: ['W'], official: false, ffvl: null, url: null, club: null,
    desc: null, note: 'Ajouté à la main : position et orientation déduites du relief (pente ouverte de la Chaume de Balveurche, face ouest vers Xonrupt et Longemer). À vérifier sur place.',
  },
];
