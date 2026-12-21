"""Baixa o resumo semanal mais recente do Levantamento de Preços de Combustíveis (LPC/ANP) e extrai
os municípios da área de cobertura. Não é preço ao vivo de posto: é média semanal do levantamento.
Uso: python3 fetch_anp_prices.py <municipalities.json> <saida.json>
"""
import sys, json, re, io, unicodedata, datetime, urllib.request
import openpyxl

PAGE = 'https://www.gov.br/anp/pt-br/assuntos/precos-e-defesa-da-concorrencia/precos/levantamento-de-precos-de-combustiveis-ultimas-semanas-pesquisadas'
UA = {'User-Agent': 'MetriCK-data-import/1.0'}
def get(u):
    with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=120) as r: return r.read()
def norm(s): return unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().upper().strip()

muns = json.load(open(sys.argv[1]))['municipalities']
wanted = {norm(m['name']): m['code'] for m in muns}
html = get(PAGE).decode('utf-8', 'ignore')
links = re.findall(r'href="([^"]*resumo_semanal_lpc[^"]*\.xlsx)"', html)
url = links[0]
wb = openpyxl.load_workbook(io.BytesIO(get(url)), read_only=True)
rows = list(wb['MUNICIPIOS'].iter_rows(values_only=True))
hdr = next(i for i, r in enumerate(rows) if r and r[0] == 'DATA INICIAL')
out = {'source': 'ANP - Levantamento de Preços de Combustíveis, resumo semanal por município', 'sourceUrl': url,
       'collectedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'prices': []}
for r in rows[hdr + 1:]:
    if not r or r[2] != 'SAO PAULO' or norm(r[3]) not in wanted: continue
    out['prices'].append({'municipalityCode': wanted[norm(r[3])], 'municipality': r[3], 'product': r[4], 'stations': r[5], 'unit': r[6],
                          'mean': r[7], 'stdDev': r[8], 'min': r[9], 'max': r[10], 'periodStart': r[0].date().isoformat(), 'periodEnd': r[1].date().isoformat()})
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, indent=1)
print(url, len(out['prices']), sorted({p['municipality'] for p in out['prices']}))
