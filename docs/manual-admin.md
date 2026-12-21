# Manual do administrador

Acesso em `/admin`. A sessão dura até 8 horas e termina ao fechar a aba. Após 5 senhas erradas, o usuário fica
bloqueado por 15 minutos. Toda ação que altera dados fica registrada em **Acesso e auditoria**.

## Resumo

Mostra pendências (contribuições e observações de preço), situação dos dados (vigência do GTFS, semana da ANP,
quantidade de tarifas oficiais), estado da chave de rotas viárias e contadores de uso agregados. Nenhuma origem,
destino ou IP de visitante é guardado.

Atenção ao aviso de vigência do GTFS: quando o calendário da fonte termina, o MetriCK deixa de oferecer horários
do coletivo e explica o motivo ao visitante, em vez de inventar horários.

## Cidades e regiões

- Cada região tem situação (rascunho, ativa, inativa), modalidades habilitadas, pesos da ordenação “Equilíbrio”
  e notas de cobertura exibidas ao público.
- Para criar uma nova cidade, informe o código IBGE de 7 dígitos; o limite vem da malha municipal já importada.
  Importe antes os setores censitários do município em **Dados e indicadores** para ter indicadores.
- Ativar exige limite municipal ou extensão de roteamento.

## Transporte

- **Linhas**: linhas do GTFS com a tarifa do GTFS e a oficial. Linhas com valores diferentes aparecem destacadas;
  o visitante vê a oficial e um aviso de divergência.
- **Tarifas** e **Integrações**: cadastro manual só com URL da fonte oficial e evidência (documento, número, data).
  Se a janela de integração não for publicada, deixe em branco: o sistema não presume janela.
- Nada é apagado: “Aposentar” encerra a vigência e mantém o histórico.

## Tarifas e cálculos

Parâmetros publicados pela administração (táxi, bicicleta compartilhada, consumo de referência, fatores de emissão).

1. Escolha o método e preencha um **rascunho** com tipo de evidência (oficial, estudo ou referência), vigência e fonte.
2. Use **Simular** para conferir o resultado (por exemplo, táxi às 21h, 8 km, 20 min) antes de publicar.
3. **Publicar** substitui a versão vigente da mesma região a partir da nova data; a anterior fica no histórico.

Sem versão publicada, o visitante vê o custo daquela modalidade como indisponível, nunca como R$ 0,00.
Valores do visitante (consumo do próprio carro, cotação vista no app) não passam por aqui.

## Dados e indicadores

- **Importar**: JSON, GeoJSON ou CSV de até 4 MB (território IBGE, camadas, tabela de tarifas, preços de
  combustíveis). A importação valida e mostra erros e avisos; nada é publicado até você **Ativar**.
  Conteúdo idêntico não é importado duas vezes.
- **GTFS (ZIP)**: é processado pelo fluxo “Atualizar dados” do GitHub Actions. Informe a URL oficial do arquivo e
  clique em **Atualizar dados das fontes** (requer o token configurado; veja `docs/publicacao.md`).
- **Indicadores**: recalcule após ativar território, camadas ou nova rede. Cálculos antigos ficam disponíveis e
  podem ser reativados.

## Comunidade e avisos

- **Relatos e sugestões**: aprovar, marcar como corrigido (descreva a correção publicada), pedir verificação ou
  rejeitar, sempre com motivo. O visitante acompanha só a situação pelo protocolo.
- **Observações de preço**: são internas e nunca aparecem individualmente ao público. Rejeite valores implausíveis
  ou duplicados (o sistema marca possíveis duplicatas).
- **Avisos públicos**: título, texto, severidade, período e linhas afetadas. Avisos com linhas aparecem na
  comparação, no detalhe da linha e podem notificar visitantes que salvaram favoritos com essas linhas.

## Estudo de preços

Com ao menos 30 observações aprovadas nos últimos 180 dias, **Ajustar** cria um rascunho de modelo (regressão
robusta com validação cruzada). Confira erro médio e faixa P10 a P90 antes de **Publicar**. O valor aparece ao
visitante como “Estimado”, com faixa e método, nunca como preço de empresa.

## Acesso e auditoria

Criar e desativar administradores, trocar a própria senha e consultar a trilha de ações. Para recuperar o acesso
sem painel, rode no seu computador, com `DATABASE_URL` de produção:

```bash
npm run admin:create -- novo.usuario "Nome Completo"
```

A senha é pedida no terminal e não aparece na tela.
