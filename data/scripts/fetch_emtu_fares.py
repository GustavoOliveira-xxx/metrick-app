"""Importa tarifas autorizadas e tarifas integradas publicadas pela EMTU/ARTESP para as linhas
que atendem o município piloto. Fonte: consulta pública de linhas em www.emtu.sp.gov.br.
Respeita a fonte: requisições sequenciais com intervalo; uso apenas para registro de tarifas oficiais
com data de coleta e URL de evidência.
Uso: python3 fetch_emtu_fares.py <routing_extent.json> <saida.json>
"""
import sys, json, re, html, time, datetime, urllib.request, urllib.parse

ext = json.load(open(sys.argv[1]))
BASE = 'https://www.emtu.sp.gov.br/sistemas/linha/'
UA = {'User-Agent': 'MetriCK-data-import/1.0 (consulta de tarifas oficiais; baixa frequencia)'}

def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode('latin-1')

def text(t):
    t = re.sub(r'<script.*?</script>|<style.*?</style>', '', t, flags=re.S)
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', t)))

def money(s):
    return float(s.replace('.', '').replace(',', '.'))

def parse_detail(num_id):
    url = f'{BASE}resultado1.htm?numlinha={num_id}'
    t = text(get(url))
    m = re.search(r'Linha:\s*(\S+)\s+(.*?)\s+Cabeçalho', t)
    fare = re.search(r'Tarifa Autorizada:\s*R\$\s*([\d.,]+)', t)
    empresa = re.search(r'Empresa:\s*(.*?)\s+Quadro', t)
    integ = []
    block = re.search(r'Quadro de Integrações(.*?)(Tabela de Informações|Resultado Linhas)', t)
    if block:
        body = block.group(1).split('Vale Transporte', 1)[-1]
        for name, v1, v2 in re.findall(r'\s*(.+?)\s+R\$\s*([\d.,]+)\s+R\$\s*([\d.,]+)', body):
            name = name.strip()
            up = name.upper()
            if 'TRILHOS' in up:
                target = {'type': 'RAIL_NETWORK', 'label': name}
            elif re.search(r'\bMETR[ÔO]\b', up):
                m5 = re.search(r'LINHA\s+(\d+)', up)
                target = {'type': 'RAIL_LINE', 'railLine': m5.group(1) if m5 else None, 'label': name}
            elif up.startswith('LINHAS'):
                target = {'type': 'ROUTE_SET', 'routes': re.findall(r'\d{3}\w*', up), 'label': name}
            else:
                target = {'type': 'ROUTE', 'route': name.split()[-1], 'label': name}
            integ.append({'target': target, 'integratedFare': money(v1), 'integratedFareValeTransporte': money(v2)})
    tempo = re.search(r'TEMPO DE PERCURSO\s*:\s*(\d+)\s*minutos', t)
    return {'sourceUrl': url, 'line': m.group(1) if m else None, 'name': m.group(2) if m else None,
            'operator': empresa.group(1).strip() if empresa else None,
            'authorizedFare': money(fare.group(1)) if fare else None, 'integrations': integ,
            'scheduledTripMinutes': int(tempo.group(1)) if tempo else None}

out = {'source': 'EMTU/ARTESP - consulta pública de linhas (www.emtu.sp.gov.br/sistemas/linha)',
       'collectedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'lines': {}, 'notFound': []}
queue = list(ext['pilotRoutes']); seen = set()
while queue:
    rid = queue.pop(0)
    if rid in seen: continue
    seen.add(rid)
    num = re.match(r'\d+', rid).group(0)
    post = urllib.parse.urlencode({'numlinha': num, 'pag': 'buscanumero.htm'})
    res = get(f'{BASE}resultado.htm?{post}')
    ids = sorted(set(re.findall(r"AbreJanelaAvaliacaoLinhas\('([^']+)','/sistemas/linha/resultado_imp\.htm\?numlinha=(\d+)'\)", res)))
    found = False
    for code, nid in ids:
        if code.replace(' ', '').upper() == rid.upper():
            time.sleep(1.5)
            d = parse_detail(nid); d['emtuId'] = nid
            out['lines'][rid] = d; found = True
            print(rid, d['authorizedFare'], [(i['target']['label'], i['integratedFare']) for i in d['integrations']])
            if rid in ext['pilotRoutes']:
                queue += [i['target']['route'] for i in d['integrations'] if i['target']['type'] == 'ROUTE']
    if not found:
        out['notFound'].append({'route': rid, 'candidates': ids})
        print('nao encontrado', rid, ids)
    time.sleep(1.5)
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, indent=1)
