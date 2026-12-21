# Metodologia

## Natureza dos valores

| Natureza | Quando |
|---|---|
| Oficial | tarifa ou tabela publicada por órgão ou operador, com fonte e vigência |
| Calculado | fórmula com dados oficiais (ANP) e dados informados pelo visitante (consumo) |
| Observado | cotação informada pelo visitante |
| Estimado | modelo ou parâmetro de estudo, sempre com faixa |
| Misto | soma de naturezas diferentes |
| Incompleto | falta ao menos um componente; o subtotal não é o total |
| Indisponível | não há dado suficiente |

Valores são somados em centavos inteiros. Um componente desconhecido nunca vale R$ 0,00: o total fica nulo e a
alternativa não concorre como “mais barata”.

## Roteamento

- **A pé e acesso ao coletivo**: grafo de caminhada gerado do OpenStreetMap (122 mil nós na área de Taboão da Serra
  e entorno), Dijkstra com velocidade de 1,33 m/s; trechos com escadas são sinalizados. Cadeira de rodas evita
  escadas e só é oferecida quando o caminho existe.
- **Coletivo**: algoritmo RAPTOR sobre o GTFS da ARTESP (linhas metropolitanas), até 3 baldeações, janela de
  120 minutos, caminhada de acesso de até 1,2 km e transferências a pé de até 400 m. Horários são programados.
- **Carro, moto e bicicleta**: openrouteservice (HeiGIT), plano gratuito, com controle de cota. Sem chave ou sem
  cota, a modalidade aparece como indisponível com o motivo.
- **Aplicativo + coletivo**: trecho de carro até um ponto do coletivo, quando ambos estão disponíveis.

## Tarifa do coletivo

Programação dinâmica sobre a sequência de embarques: escolhe a combinação de tarifas avulsas e regras de
integração oficiais que minimiza primeiro a quantidade de valores desconhecidos e depois o custo. Regras por linha,
conjunto de linhas, rede de trilhos ou linha de trilhos; condição de pagamento (cartão, vale-transporte, sem
integração). A janela de integração só é aplicada quando publicada. A tarifa oficial prevalece sobre a do GTFS e
divergências são avisadas.

## Veículo próprio

Combustível = distância ÷ consumo × preço médio semanal da ANP no município de origem (ou o preço informado pelo
visitante). Sem consumo informado nem consumo de referência publicado, o custo fica incompleto. Pedágio e
estacionamento entram se informados; custo econômico (desgaste e depreciação) aparece separado.

## Táxi e bicicleta compartilhada

Somente com tabela publicada no painel com evidência. Bandeira 2 conforme horário e domingos/feriados (calendário
de feriados nacionais e estaduais de SP); tempo parado é componente desconhecido quando não há estimativa.

## Carro e moto por aplicativo

O MetriCK não consulta empresas de aplicativo. Ordem de preferência: cotação informada pelo visitante (Observado),
modelo independente publicado a partir de observações voluntárias (Estimado com faixa P10 a P90), simulação com
parâmetros do próprio visitante, ou Indisponível.

Modelo: regressão robusta (Huber, IRLS) de preço por km, minuto e faixa horária, mínimo de 30 amostras aprovadas,
validação cruzada em 5 partes; a faixa vem dos quantis 10% e 90% dos resíduos relativos.

## Ordenação

“Equilíbrio” = 45% custo + 40% tempo + 10% caminhada + 5% baldeações (pesos configuráveis por região), cada critério
normalizado entre o mínimo e o máximo da própria consulta. Sem custo completo, a alternativa vai para o fim.

## Indicadores territoriais

Calculados sem PostGIS a partir dos setores censitários do Censo 2022 (IBGE), do GTFS e do OpenStreetMap:
população a até 500 m de caminhada de um ponto (Dijkstra multiorigem), área e população a até 500 m em linha reta
(amostragem em grade de ~50 m e interpolação areal), densidades, extensão cicloviária recortada pelo município,
escolas e unidades de saúde a até 300 m de um ponto. Valores marcados como parciais indicam que nem todas as redes
de transporte estão importadas. “Sem dado” é diferente de zero.
