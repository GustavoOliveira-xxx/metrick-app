# Fontes de dados e viabilidade

Verificação feita em 21/12/2026, antes da implementação, com download real de cada fonte.

## Fontes em uso

| Dado | Fonte | Licença / termos | Situação |
|---|---|---|---|
| Linhas, pontos e horários metropolitanos | GTFS ARTESP (dados abertos) | Creative Commons Atribuição | em uso: 186 linhas, 30 atendem Taboão da Serra; calendário 01/01/2026 a 31/12/2026 |
| Tarifas autorizadas e integrações | Consulta pública de linhas EMTU/ARTESP | informação pública oficial | em uso: 36 linhas, 214 regras de integração, com URL de evidência |
| Combustíveis | Levantamento semanal de preços da ANP | dados públicos | em uso: semana de 13 a 19/12/2026, 8 municípios |
| Municípios e setores | IBGE, malhas e Censo 2022 | dados públicos | em uso: 9 municípios, 605 setores de Taboão da Serra (273.542 habitantes) |
| Calçadas, ciclovias, escolas, saúde, estações | OpenStreetMap | ODbL 1.0 | em uso |
| Mapa base | OpenFreeMap | gratuito, sem chave | em uso |
| Rotas viárias e busca de endereços | openrouteservice (HeiGIT) | plano gratuito com cota diária | pronto; depende da chave do proprietário |

## Roteamento multimodal: o que é viável sem custo

- **A pé + coletivo metropolitano**: viável e implementado no próprio MetriCK (RAPTOR + grafo de caminhada), sem
  serviço externo e sem cota.
- **Carro, moto, bicicleta, táxi, aplicativo**: viável com o plano gratuito do openrouteservice. As cotas
  diárias limitam o volume; quando acabam, o MetriCK avisa em vez de inventar a rota.
- **Integração com trilhos (Metrô/CPTM)**: os valores integrados oficiais da EMTU estão aplicados. Os horários de
  Metrô, CPTM e ônibus SPTrans exigem o GTFS da SPTrans, que só é liberado após cadastro do responsável na área de
  desenvolvedores da SPTrans (ação do proprietário, veja abaixo).
- **Ônibus municipais de Taboão da Serra**: não foi encontrado GTFS público. Podem ser incluídos quando a
  prefeitura ou o operador publicar os dados; o painel e o importador estão preparados.

## Hospedagem gratuita

- **Vercel Hobby**: site estático + uma função Node para a API, região São Paulo (`gru1`). Uso não comercial.
- **Neon Free**: Postgres gerenciado, criado pela própria Vercel. Os dados pesados de roteamento ficam em arquivos
  junto da função, então o banco guarda só catálogo, tarifas, indicadores, contribuições e auditoria.
- **GitHub Actions**: atualização semanal dos dados, gratuita para repositórios no plano gratuito dentro da cota
  mensal de minutos.

## Limites conhecidos (exibidos ao visitante)

- Horários programados, sem posição em tempo real; o GTFS da ARTESP não informa feriados.
- O GTFS atual vale até 31/12/2026. A rotina semanal busca a versão nova; até ela ser publicada pela ARTESP, o
  coletivo aparece como indisponível para datas fora da vigência.
- Mapeamento colaborativo (OSM) pode estar incompleto.
- Táxi, bicicleta compartilhada e fatores de emissão dependem de tabelas oficiais cadastradas no painel.
- Preço de aplicativo depende de cotação do visitante ou de observações voluntárias suficientes.
