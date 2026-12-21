"""Gera, a partir de um extrato OpenStreetMap (.osm.pbf), os artefatos do MetriCK:
  - walk_graph.bin: grafo pedonal compacto (nós = interseções; arestas com geometria e comprimento)
  - layer_*.geojson: camadas temáticas (escolas, saúde, ciclovias, estações, terminais, bicicletas compartilhadas)
Dados © OpenStreetMap contributors, ODbL 1.0.
Uso: python3 build_osm.py <extrato.osm.pbf> <routing_extent.json> <saida>
"""
import sys, json, math, struct, os
import osmium

pbf, extent_file, out = sys.argv[1], sys.argv[2], sys.argv[3]
minx, miny, maxx, maxy = json.load(open(extent_file))['bbox']
M = 0.01  # margem para caminhadas que cruzam a borda
bx = (minx - M, miny - M, maxx + M, maxy + M)

def inb(lon, lat):
    return bx[0] <= lon <= bx[2] and bx[1] <= lat <= bx[3]

WALK = {'footway', 'path', 'pedestrian', 'steps', 'living_street', 'residential', 'service', 'unclassified', 'tertiary',
        'tertiary_link', 'secondary', 'secondary_link', 'primary', 'primary_link', 'track', 'cycleway', 'corridor', 'road', 'trunk', 'trunk_link'}
NO_ACCESS = {'no', 'private'}

SCHOOL = {'school': 'Escola', 'kindergarten': 'Educação infantil', 'college': 'Ensino técnico/superior', 'university': 'Universidade'}
HEALTH = {'hospital': 'Hospital', 'clinic': 'Clínica/UBS', 'doctors': 'Consultório'}

class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.ways = []   # (nodes[(id,lat,lon)], steps, wheelchair, highway)
        self.layers = {k: [] for k in ['escolas', 'saude', 'ciclovias', 'estacoes', 'terminais', 'bicicletas']}
        self.rail = []

    def poi(self, layer, lon, lat, props):
        if inb(lon, lat):
            self.layers[layer].append({'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [round(lon, 6), round(lat, 6)]}, 'properties': props})

    def classify(self, tags, lon, lat, osm_id):
        name = tags.get('name')
        a = tags.get('amenity')
        if a in SCHOOL:
            self.poi('escolas', lon, lat, {'nome': name, 'tipo': SCHOOL[a], 'osm': osm_id})
        elif a in HEALTH or tags.get('healthcare') in ('hospital', 'clinic', 'centre'):
            self.poi('saude', lon, lat, {'nome': name, 'tipo': HEALTH.get(a, 'Unidade de saúde'), 'osm': osm_id})
        elif a == 'bus_station':
            self.poi('terminais', lon, lat, {'nome': name, 'tipo': 'Terminal de ônibus', 'osm': osm_id})
        elif a == 'bicycle_rental':
            self.poi('bicicletas', lon, lat, {'nome': name, 'operador': tags.get('operator'), 'osm': osm_id})
        if tags.get('railway') == 'station' or (tags.get('public_transport') == 'station' and tags.get('train') == 'yes') or tags.get('station') == 'subway':
            self.poi('estacoes', lon, lat, {'nome': name, 'tipo': 'Metrô' if (tags.get('station') == 'subway' or tags.get('subway') == 'yes') else 'Trem/estação',
                                            'operador': tags.get('operator'), 'osm': osm_id})

    def node(self, n):
        if n.tags and inb(n.location.lon, n.location.lat):
            self.classify(n.tags, n.location.lon, n.location.lat, f'node/{n.id}')

    def way(self, w):
        t = w.tags
        try:
            locs = [(n.ref, n.location.lat, n.location.lon) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if not locs or not any(inb(lo, la) for _, la, lo in locs):
            return
        hw = t.get('highway')
        # camadas de áreas (centroide simples)
        if w.is_closed() and (t.get('amenity') or t.get('healthcare') or t.get('railway') == 'station'):
            la = sum(p[1] for p in locs) / len(locs); lo = sum(p[2] for p in locs) / len(locs)
            self.classify(t, lo, la, f'way/{w.id}')
        if hw == 'cycleway' or t.get('cycleway') in ('lane', 'track') or t.get('cycleway:both') in ('lane', 'track') \
                or t.get('cycleway:right') in ('lane', 'track') or t.get('cycleway:left') in ('lane', 'track') \
                or (hw == 'path' and t.get('bicycle') == 'designated'):
            kind = 'Ciclovia' if hw in ('cycleway', 'path') or 'track' in (t.get('cycleway'), t.get('cycleway:both'), t.get('cycleway:right'), t.get('cycleway:left')) else 'Ciclofaixa'
            self.layers['ciclovias'].append({'type': 'Feature', 'properties': {'tipo': kind, 'nome': t.get('name'), 'osm': f'way/{w.id}'},
                                             'geometry': {'type': 'LineString', 'coordinates': [[round(p[2], 6), round(p[1], 6)] for p in locs]}})
        if t.get('railway') in ('subway', 'rail', 'light_rail', 'monorail') and t.get('service') is None:
            self.rail.append({'type': 'Feature', 'properties': {'tipo': t.get('railway'), 'nome': t.get('name'), 'osm': f'way/{w.id}'},
                              'geometry': {'type': 'LineString', 'coordinates': [[round(p[2], 6), round(p[1], 6)] for p in locs]}})
        if hw not in WALK:
            return
        if t.get('foot') in NO_ACCESS or (t.get('access') in NO_ACCESS and t.get('foot') not in ('yes', 'designated', 'permissive')):
            return
        if hw in ('trunk', 'trunk_link') and t.get('foot') not in ('yes', 'designated') and t.get('sidewalk') in (None, 'no', 'none'):
            return
        if t.get('area') == 'yes' and hw != 'pedestrian':
            return
        self.ways.append((locs, hw == 'steps', t.get('wheelchair'), hw))

h = H()
h.apply_file(pbf, locations=True, idx='flex_mem')
print('ways', len(h.ways), {k: len(v) for k, v in h.layers.items()})

def hav(a, b):
    R = 6371008.8
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    d = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(d))

use = {}
for locs, *_ in h.ways:
    for i, (nid, _, _) in enumerate(locs):
        use[nid] = use.get(nid, 0) + (2 if i in (0, len(locs) - 1) else 1)
idx = {}; nodes = []
def nid_index(nid, la, lo):
    if nid not in idx:
        idx[nid] = len(nodes); nodes.append((la, lo))
    return idx[nid]
edges = []; geom = []
for locs, steps, wch, hw in h.ways:
    start = 0
    for i in range(1, len(locs)):
        if i == len(locs) - 1 or use[locs[i][0]] > 1:
            seg = locs[start:i + 1]
            length = sum(hav((seg[j][1], seg[j][2]), (seg[j + 1][1], seg[j + 1][2])) for j in range(len(seg) - 1))
            a = nid_index(seg[0][0], seg[0][1], seg[0][2]); b = nid_index(seg[-1][0], seg[-1][1], seg[-1][2])
            if a != b:
                flags = (1 if steps else 0) | (2 if wch == 'no' else 0) | (4 if wch in ('yes', 'designated') else 0) | (8 if hw in ('footway', 'pedestrian', 'path', 'living_street') else 0)
                inner = seg[1:-1]
                edges.append((a, b, max(1, int(round(length * 10))), flags, len(geom), len(inner)))
                geom.extend((p[1], p[2]) for p in inner)
            start = i
print('graph nodes', len(nodes), 'edges', len(edges), 'geom', len(geom))
os.makedirs(out, exist_ok=True)
with open(os.path.join(out, 'walk_graph.bin'), 'wb') as f:
    f.write(b'MKWG'); f.write(struct.pack('>iiii', 1, len(nodes), len(edges), len(geom)))
    f.write(b''.join(struct.pack('>ii', int(round(la * 1e6)), int(round(lo * 1e6))) for la, lo in nodes))
    f.write(b''.join(struct.pack('>iiiBih', a, b, l, fl, gs, min(gc, 32767)) for a, b, l, fl, gs, gc in edges))
    f.write(b''.join(struct.pack('>ii', int(round(la * 1e6)), int(round(lo * 1e6))) for la, lo in geom))
for k, feats in list(h.layers.items()) + [('trilhos', h.rail)]:
    json.dump({'type': 'FeatureCollection', 'features': feats}, open(os.path.join(out, f'layer_{k}.geojson'), 'w'), ensure_ascii=False, separators=(',', ':'))
