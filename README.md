# Takeopf — massif des Vosges en 3D

Massif des Vosges (Donon → Ballon d'Alsace, 69 × 91 km, relief 25 m) : décos et atterros répertoriés colorés selon le vent AROME, météo 3D (vent, thermiques, nuages), et recherche des décollages parapente qui permettent d'aller le plus loin en plané jusqu'à un atterro, avec marge au relief.

```bash
npm install
npm run data      # télécharge relief, ortho, forêts, bâti (IGN Géoplateforme) dans public/data
npm run lines     # lignes électriques aériennes : HTB (IGN BD TOPO / RTE) + HTA et BT (Enedis open data)
npm run sites     # décos et atterros répertoriés (terrains FFVL dans OpenStreetMap, via Overpass)
npm run places    # noms des communes ≥ 1 500 hab. (geo.api.gouv.fr)
npm run arome     # prévision AROME directe Météo-France, 2 massifs (≈ 8 Go lus en flux ; pip install eccodes numpy)
npm run wind      # (secours) prévision AROME : vent 3D + thermiques + nuages par niveau (Open-Meteo, ~6 min)
npm run dev       # http://localhost:5173
npm run analyze   # classement en ligne de commande, ex : npm run analyze -- '{"valley":"munster","finesse":9,"windSpeed":15,"windFrom":270}'
                  # valley : orbey | munster | bonhomme | labaroche | all (les 4) ; "byQuadrant": true = top 5 par quart de rose (N, E, S, O)
```

- `src/area.js` : emprise et liste des vallées (`VALLEYS`) : une zone = un bassin versant (`outlet`) ou une commune (`commune`, limites IGN). Pour en ajouter une : élargir l'emprise si besoin, `npm run data`, ajouter une entrée.
- `src/analysis.js` : moteur (décos, atterros, propagation du plané par Dijkstra avec marge au relief et vent).
- `src/main.js` : rendu three.js, calques, profil de vol.
