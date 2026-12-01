#!/usr/bin/env python3
"""Prévision AROME directement chez Météo-France (données ouvertes, sans clé) pour tous les massifs.

    python3 scripts/fetch-arome.py            (après : node scripts/fetch-wind.mjs --points, pour chaque massif)

Fichiers GRIB2 publiés sur meteo.data.gouv.fr / data.gouv.fr (licence ouverte) :
  - AROME 0,01° (1,3 km), un fichier par heure : HP1 = vent à 10, 20, 50, 100 m
  - AROME 0,025° (2,5 km), par tranches de 6 h : SP1 (2 m, rafales, rayonnement), SP2 (point de rosée,
    nuages bas), IP1 (vent, température, géopotentiel par niveau de pression), IP2 (nébulosité par niveau)
Les fichiers couvrent l'Europe de l'Ouest (plusieurs Go par run) : ils sont lus en flux, seuls les champs utiles
sont décodés, puis échantillonnés aux points de chaque massif (public/<massif>/wind_points.json).
Sortie : public/<massif>/arome_points.json, au format des réponses Open-Meteo que lit fetch-wind.mjs.
"""
import json, math, os, sys, time, urllib.request, datetime as dt
from zoneinfo import ZoneInfo
import numpy as np
import eccodes

BASE = 'https://meteofrance-pnt.s3.rbx.io.cloud.ovh.net'
PARIS = ZoneInfo('Europe/Paris')
HOURS = range(7, 21)                      # heures de vol (locales)
PL = [1000, 950, 925, 900, 850, 800, 700, 600]
CL = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200]
GROUPS = ['00H06H', '07H12H', '13H18H', '19H24H', '25H30H', '31H36H', '37H42H', '43H48H', '49H51H']
G_RANGE = [(int(g[:2]), int(g[3:5])) for g in GROUPS]
REGIONS = [d for d in ['public/data', 'public/data/basque'] if os.path.exists(f'{d}/wind_points.json')]


def get(url, tries=6):
    for k in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'takeopf-arome/1.0'}), timeout=120)
        except Exception as e:  # serveur OVH parfois lent : on réessaie
            if k == tries - 1: raise
            time.sleep(5 * (k + 1))


def exists(url):
    try:
        urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=30); return True
    except Exception:
        return False


def url(run, res, pkg, part):
    r = run.strftime('%Y-%m-%dT%H:00:00Z')
    return f'{BASE}/pnt/{r}/arome/{res}/{pkg}/arome__{res}__{pkg}__{part}__{r}.grib2'


def messages(u):
    """Messages GRIB2 d'un fichier distant, lus en flux (sans tout stocker)."""
    for attempt in range(4):
        try:
            resp, done = get(u), 0
            while True:
                head = resp.read(16)
                if len(head) < 16: return
                n = int.from_bytes(head[8:16], 'big')
                body = head + resp.read(n - 16)
                if len(body) < n: raise IOError('fichier tronqué')
                done += 1
                yield body
            return
        except Exception as e:
            if attempt == 3: raise
            print(f'    reprise du téléchargement ({e})', flush=True)
            time.sleep(10)


def pick_run(needed_steps):
    """Run le plus récent dont tous les fichiers utiles sont publiés."""
    now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    run = now - dt.timedelta(hours=now.hour % 3)
    for _ in range(12):
        steps = needed_steps(run)
        last_g = GROUPS[max(i for i, (a, b) in enumerate(G_RANGE) if a <= max(steps))]
        if steps and exists(url(run, '0025', 'IP2', last_g)) and exists(url(run, '001', 'HP1', f'{max(steps):02d}H')):
            return run, steps
        run -= dt.timedelta(hours=3)
    raise SystemExit('Aucun run AROME complet trouvé')


def needed(run):
    """Échéances (h) qui tombent entre 7 h et 20 h locales aujourd'hui et demain."""
    today = dt.datetime.now(PARIS).date()
    out = []
    for s in range(0, 52):
        t = (run + dt.timedelta(hours=s)).astimezone(PARIS)
        if t.date() in (today, today + dt.timedelta(days=1)) and t.hour in HOURS: out.append(s)
    return out


# ---------------------------------------------------------------- points des massifs
regions = []
for d in REGIONS:
    p = json.load(open(f'{d}/wind_points.json'))
    lon = np.array([q['lon'] for q in p['pts']]); lat = np.array([q['lat'] for q in p['pts']])
    regions.append({'dir': d, 'lon': lon, 'lat': lat, 'n': len(lon)})
if not regions: raise SystemExit('Lancer d\'abord : node scripts/fetch-wind.mjs --points (pour chaque massif)')

run, steps = pick_run(needed)
if os.environ.get('AROME_TEST'): steps = steps[:int(os.environ['AROME_TEST'])]  # test rapide : quelques échéances
print(f'Run AROME {run:%Y-%m-%d %H} UTC, {len(steps)} échéances ({steps[0]}–{steps[-1]} h)', flush=True)
NS = 52
data = {}  # (région, variable) -> tableau [point][échéance]
def store(var, s, field, ni, nj, lon0, lat0, d):
    for ri, R in enumerate(regions):
        fi = (R['lon'] - lon0) / d; fj = (lat0 - R['lat']) / d
        i = np.clip(np.floor(fi).astype(int), 0, ni - 2); j = np.clip(np.floor(fj).astype(int), 0, nj - 2)
        a = fi - i; b = fj - j
        v = (field[j, i] * (1 - a) + field[j, i + 1] * a) * (1 - b) + (field[j + 1, i] * (1 - a) + field[j + 1, i + 1] * a) * b
        arr = data.setdefault((ri, var), np.full((R['n'], NS), np.nan))
        arr[:, s] = v


def read(u, want):
    """Décode les messages voulus : want(shortName, level) -> nom de variable ou None."""
    n = 0
    for msg in messages(u):
        h = eccodes.codes_new_from_message(msg)
        try:
            var = want(eccodes.codes_get(h, 'shortName'), eccodes.codes_get(h, 'level'))
            if not var: continue
            sr = str(eccodes.codes_get(h, 'stepRange')); s = int(sr.split('-')[-1])
            if s >= NS: continue
            ni, nj = eccodes.codes_get(h, 'Ni'), eccodes.codes_get(h, 'Nj')
            lon0 = eccodes.codes_get(h, 'longitudeOfFirstGridPointInDegrees'); lon0 = lon0 - 360 if lon0 > 180 else lon0
            lat0 = eccodes.codes_get(h, 'latitudeOfFirstGridPointInDegrees'); d = eccodes.codes_get(h, 'iDirectionIncrementInDegrees')
            f = eccodes.codes_get_values(h).reshape(nj, ni)
            store(var, s, f, ni, nj, lon0, lat0, d); n += 1
        finally:
            eccodes.codes_release(h)
    return n


t0 = time.time()
# 1. vent près du sol, 1,3 km (un fichier par échéance utile)
for s in steps:
    k = read(url(run, '001', 'HP1', f'{s:02d}H'), lambda sn, lv:
             {'10si': 'ws10', '10wdir': 'wd10'}.get(sn) or ({'ws': f'ws{lv}', 'wdir': f'wd{lv}'}.get(sn) if lv in (20, 50, 100) else None))
    print(f'  HP1 1,3 km +{s:02d} h : {k} champs', flush=True)
# 2. 2,5 km par tranches de 6 h
groups = [g for g, (a, b) in zip(GROUPS, G_RANGE) if any(a <= s <= b for s in steps) or any(a <= s - 1 <= b for s in steps)]
for g in groups:
    k = read(url(run, '0025', 'SP1', g), lambda sn, lv: {'2t': 't2', 'max_i10fg': 'gust', 'ssrd': 'ssrd'}.get(sn))
    k += read(url(run, '0025', 'SP2', g), lambda sn, lv: {'2d': 'd2', 'lcc': 'lcc'}.get(sn))
    k += read(url(run, '0025', 'IP1', g), lambda sn, lv: f'{sn}{lv}' if sn in ('u', 'v', 't', 'z') and lv in set(PL + CL) else None)
    k += read(url(run, '0025', 'IP2', g), lambda sn, lv: f'cc{lv}' if sn == 'cc' and lv in CL else None)
    print(f'  2,5 km {g} : {k} champs ({time.time() - t0:.0f} s)', flush=True)

# ---------------------------------------------------------------- sortie au format Open-Meteo (heures locales)
times = [(run + dt.timedelta(hours=s)).astimezone(PARIS).strftime('%Y-%m-%dT%H:00') for s in range(NS)]
def col(ri, var, p, f=lambda x: x):
    a = data.get((ri, var))
    if a is None: return [None] * NS
    return [None if math.isnan(x) else round(float(f(x)), 2) for x in a[p]]

for ri, R in enumerate(regions):
    hd, ar, cl = [], [], []
    ss = data.get((ri, 'ssrd'))
    for p in range(R['n']):
        H = {'time': times}
        for h in (10, 20, 50, 100):
            H[f'wind_speed_{h}m'] = col(ri, f'ws{h}', p); H[f'wind_direction_{h}m'] = col(ri, f'wd{h}', p)
        H['temperature_2m'] = col(ri, 't2', p, lambda x: x - 273.15)
        H['dew_point_2m'] = col(ri, 'd2', p, lambda x: x - 273.15)
        H['cloud_cover_low'] = col(ri, 'lcc', p)
        H['wind_gusts_10m'] = col(ri, 'gust', p)
        A = {'time': times}
        for l in PL:
            u, v = data.get((ri, f'u{l}')), data.get((ri, f'v{l}'))
            spd = [None if u is None or math.isnan(u[p, s]) else round(float(math.hypot(u[p, s], v[p, s])), 2) for s in range(NS)]
            dirn = [None if u is None or math.isnan(u[p, s]) else round((math.degrees(math.atan2(-u[p, s], -v[p, s])) + 360) % 360, 1) for s in range(NS)]
            A[f'wind_speed_{l}hPa'] = spd; A[f'wind_direction_{l}hPa'] = dirn
            A[f'geopotential_height_{l}hPa'] = col(ri, f'z{l}', p, lambda x: x / 9.80665)
            A[f'temperature_{l}hPa'] = col(ri, f't{l}', p, lambda x: x - 273.15)
        # rayonnement : cumul depuis le début du run → moyenne horaire (W/m²)
        A['shortwave_radiation'] = [None if ss is None or s == 0 or math.isnan(ss[p, s]) or math.isnan(ss[p, s - 1]) else
                                    round(max(0.0, float(ss[p, s] - ss[p, s - 1]) / 3600), 1) for s in range(NS)]
        C = {'time': times}
        for l in CL:
            C[f'cloud_cover_{l}hPa'] = col(ri, f'cc{l}', p, lambda x: x * 100)
            C[f'geopotential_height_{l}hPa'] = col(ri, f'z{l}', p, lambda x: x / 9.80665)
        hd.append({'hourly': H}); ar.append({'hourly': A}); cl.append({'hourly': C})
    out = {'source': 'Météo-France AROME (meteo.data.gouv.fr), 1,3 km près du sol + 2,5 km en altitude',
           'run': run.isoformat().replace('+00:00', 'Z'), 'hd': hd, 'ar': ar, 'cl': cl}
    json.dump(out, open(f"{R['dir']}/arome_points.json", 'w'))
    print(f"OK → {R['dir']}/arome_points.json ({R['n']} points)")
print(f'Terminé en {time.time() - t0:.0f} s')
