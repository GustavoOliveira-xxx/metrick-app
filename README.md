# MetriCK

**Inteligência em cada trajeto.** Produto da Conscious Knowledge.

Aplicativo web público e gratuito (PWA) que compara o **custo total** e o tempo de cada forma de fazer um trajeto
(coletivo com integrações, carro, moto, bicicleta, a pé, aplicativo, táxi), com a origem e a natureza de cada valor.
Começa por Taboão da Serra (SP), com configuração por região para ampliar a cobertura.

## Funcionalidades

- **Comparar**: alternativas multimodais com custo total, faixa, natureza (oficial, calculado, observado, estimado,
  misto, incompleto, indisponível), etapas, mapa, ordenação por equilíbrio, custo ou tempo, link para compartilhar.
- **Mapa**: limite da região, pontos de ônibus, escolas, saúde, ciclovias, estações e terminais, com fonte e data.
- **Transporte**: linhas, itinerários, partidas do dia, tarifas e integrações oficiais, pontos e próximas partidas.
- **Indicadores**: acessibilidade, cobertura, densidade e ciclovias por município e por setor censitário.
- **Rotinas**: favoritos, endereços, veículos e custo mensal, guardados só no dispositivo.
- **Configurações**: tema claro/escuro, contraste, tamanho do texto, padrões, histórico opcional, notificações
  opcionais para linhas dos favoritos, apagar dados locais.
- **Sobre**: fontes e licenças, métodos de cálculo, contribuições anônimas com protocolo, privacidade e termos.
- **Administração** (`/admin`): regiões, transporte e tarifas, parâmetros de custo com simulação e histórico,
  importação e ativação de dados, indicadores, moderação, avisos, estudo de preços, usuários e auditoria.

## Arquitetura

```
src/            React 19 + TypeScript + Vite, MapLibre GL, PWA (vite-plugin-pwa)
api/handler.ts  função única da Vercel para /api/v1/*
server/         API: roteamento (RAPTOR, caminhada), custos, catálogo, indicadores, comunidade, administração
db/migrations/  esquema Postgres (Neon)
data/           artefatos reais pré-processados (IBGE, OSM, GTFS, EMTU, ANP) e coletores
scripts/        migração e carga, servidor local da API, geração da rede GTFS, criação de administrador
tests/          testes (tarifas, custos, roteamento)
docs/           publicação, manual do administrador, metodologia, fontes e viabilidade
```

## Rodar localmente

Requisitos: Node 22+ e um Postgres (local ou Neon).

```bash
npm install
```

```bash
cp .env.example .env   # preencha DATABASE_URL e o administrador inicial
```

```bash
npm run db:migrate     # cria o esquema e carrega os dados reais
```

```bash
npm run dev            # site em http://localhost:5173 e API em http://localhost:3001
```

```bash
npm test
```

## Publicar

Veja [docs/publicacao.md](docs/publicacao.md): projeto Vercel (Hobby) + banco Neon (Free), sem custo.

## Documentação

- [Publicação](docs/publicacao.md)
- [Manual do administrador](docs/manual-admin.md)
- [Metodologia](docs/metodologia.md)
- [Fontes e viabilidade](docs/fontes-e-viabilidade.md)

## Privacidade

Sem contas de visitante. Origem e destino não são gravados no servidor; favoritos e rotinas ficam no dispositivo.
Segredos (banco, chave de rotas, token do GitHub) existem apenas nas variáveis de ambiente do servidor.

## Licenças de dados

Dados © ARTESP/EMTU, ANP, IBGE e colaboradores do OpenStreetMap (ODbL). Mapa base OpenFreeMap. Nome, identidade
visual e emblema MetriCK pertencem à Conscious Knowledge.
