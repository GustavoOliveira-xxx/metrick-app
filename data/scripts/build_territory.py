"""Gera artefatos territoriais do MetriCK a partir de fontes oficiais do IBGE.

Entradas (baixadas por fetch_sources.sh):
  - Malha de setores censitários 2022 (SP_setores_CD2022.gpkg)
  - Agregados por setores 2022, básico (Agregados_por_setores_basico_BR.csv): v0001 = pessoas
  - GTFS ARTESP (para delimitar a extensão de roteamento a partir das linhas que atendem o município piloto)
  - Malha municipal (API de malhas do IBGE)
Saídas em data/artifacts/:
  - region_<codigo>.geojson (limite municipal)
  - sectors_<mun>.geojson (setores com população e área)
  - routing_extent.json (bbox de cobertura de roteamento coletivo/caminhada)
"""
import json, sys, os, hashlib, urllib.request
import pandas as pd, geopandas as gpd
from shapely.geometry import shape, Point, box, mapping
from shapely.prepared import prep

RAW = sys.argv[1]
OUT = sys.argv[2]
PILOT = '3552809'  # Taboão da Serra
os.makedirs(OUT, exist_ok=True)

def ibge_mun(code):
    url = f'https://servicodados.ibge.gov.br/api/v3/malhas/municipios/{code}?formato=application/vnd.geo+json&qualidade=maxima'
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.load(r)['features'][0]['geometry']

pilot_geom = shape(ibge_mun(PILOT))
P = prep(pilot_geom)

# Extensão de roteamento: todos os pontos das linhas ARTESP que tocam o município piloto, + 1,5 km.
g = os.path.join(RAW, 'artesp')
stops = pd.read_csv(os.path.join(g, 'stops.txt'), dtype={'stop_id': str})
inside = set(stops[[P.contains(Point(x, y)) for x, y in zip(stops.stop_lon, stops.stop_lat)]].stop_id)
st = pd.read_csv(os.path.join(g, 'stop_times.txt'), dtype={'stop_id': str, 'trip_id': str}, usecols=['trip_id', 'stop_id'])
trips = pd.read_csv(os.path.join(g, 'trips.txt'), dtype=str)
trip_in = set(st[st.stop_id.isin(inside)].trip_id)
routes_in = set(trips[trips.trip_id.isin(trip_in)].route_id)
all_trips = set(trips[trips.route_id.isin(routes_in)].trip_id)
route_stops = set(st[st.trip_id.isin(all_trips)].stop_id)
s = stops[stops.stop_id.isin(route_stops)]
pad = 0.015  # ~1,5 km
extent = [round(s.stop_lon.min() - pad, 4), round(s.stop_lat.min() - pad, 4), round(s.stop_lon.max() + pad, 4), round(s.stop_lat.max() + pad, 4)]
json.dump({'bbox': extent, 'pilotRoutes': sorted(routes_in), 'method': 'bbox dos pontos das linhas ARTESP que atendem o município piloto + 0,015 grau'},
          open(os.path.join(OUT, 'routing_extent.json'), 'w'), ensure_ascii=False, indent=1)
print('extent', extent, 'routes', len(routes_in))

# Municípios que intersectam a extensão: setores 2022 + população
sect = gpd.read_file(os.path.join(RAW, 'SP_setores_CD2022.gpkg'), bbox=tuple(extent))
sect = sect.to_crs(4326)
muns = sorted(sect.CD_MUN.unique())
print('municipios', muns)
basic = pd.read_csv(os.path.join(RAW, 'basico', 'Agregados_por_setores_basico_BR.csv'), sep=';', dtype=str, encoding='latin-1',
                    usecols=['CD_SETOR', 'CD_MUN', 'v0001', 'v0002'])
basic = basic[basic.CD_MUN.isin(muns)]
basic['pop'] = pd.to_numeric(basic.v0001.str.replace(',', '.'), errors='coerce')
basic['dom'] = pd.to_numeric(basic.v0002.str.replace(',', '.'), errors='coerce')
regions = []
for m in muns:
    geom = shape(ibge_mun(m))
    name = sect[sect.CD_MUN == m].NM_MUN.iloc[0]
    with open(os.path.join(OUT, f'municipio_{m}.geojson'), 'w') as f:
        json.dump({'type': 'Feature', 'properties': {'code': m, 'name': name}, 'geometry': mapping(geom)}, f)
    regions.append({'code': m, 'name': name})
# Setores completos somente do município piloto (análise intramunicipal)
ps = gpd.read_file(os.path.join(RAW, 'SP_setores_CD2022.gpkg'), where=f"CD_MUN='{PILOT}'").to_crs(4326)
ps = ps.merge(basic[['CD_SETOR', 'pop', 'dom']], on='CD_SETOR', how='left')
ps['AREA_KM2'] = pd.to_numeric(ps.AREA_KM2.astype(str).str.replace(',', '.'), errors='coerce')
ps = ps[['CD_SETOR', 'SITUACAO', 'AREA_KM2', 'pop', 'dom', 'geometry']]
ps.geometry = ps.geometry.simplify(0.00002, preserve_topology=True)
ps.to_file(os.path.join(OUT, f'setores_{PILOT}.geojson'), driver='GeoJSON', COORDINATE_PRECISION=6)
print('setores piloto', len(ps), 'pop total', ps['pop'].sum(), 'sem dado', ps['pop'].isna().sum())
# População municipal total (soma dos setores) para comparação regional
popm = basic.groupby('CD_MUN')['pop'].sum().to_dict()
for r in regions: r['population2022'] = int(popm.get(r['code'], 0)) if r['code'] in popm else None
json.dump({'source': 'IBGE Censo 2022 - Agregados por setores (básico, v0001) e malhas municipais', 'municipalities': regions},
          open(os.path.join(OUT, 'municipalities.json'), 'w'), ensure_ascii=False, indent=1)
