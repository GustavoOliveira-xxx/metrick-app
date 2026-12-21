# Publicação gratuita: Vercel + Neon

O MetriCK roda em um único projeto Vercel:

- **Site** (React, PWA) gerado pelo Vite em `dist/`.
- **API** em uma função Node (`api/handler.ts`), que atende `/api/v1/*`. Ela leva junto os dados de roteamento
  (`data/artifacts/walk_graph.bin` e `data/runtime/`), então não depende de servidor sempre ligado.
- **Banco** Postgres no Neon (plano gratuito), criado pela integração oficial da Vercel.

Nenhum serviço pago é necessário. O plano Hobby da Vercel é **apenas para uso não comercial**; se o MetriCK
passar a ter uso comercial, a Vercel exige o plano Pro.

## 1. Criar o projeto na Vercel

1. Entre em <https://vercel.com> com a sua conta do GitHub.
2. **Add New > Project** e importe o repositório `metrick-app`.
3. Na tela de configuração, deixe como está: o `vercel.json` já define comando de build (`npm run vercel-build`),
   pasta de saída (`dist`), região da função (`gru1`, São Paulo) e os cabeçalhos de segurança.
4. Ainda não clique em Deploy (ou clique; o primeiro build funciona mesmo sem banco, só sem dados no banco).

## 2. Criar o banco (Neon)

1. No projeto, abra **Storage > Create Database > Neon (Serverless Postgres)**.
2. Escolha o plano **Free** e a região **São Paulo (aws-sa-east-1)**, se disponível.
3. Conecte ao projeto marcando os ambientes Production e Preview. A Vercel cria `DATABASE_URL` sozinha.

## 3. Variáveis de ambiente

Em **Settings > Environment Variables** (veja `.env.example`):

| Variável | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | sim (criada pelo Neon) | banco |
| `METRICK_ADMIN_USERNAME` | no primeiro deploy | usuário do primeiro administrador |
| `METRICK_ADMIN_INITIAL_PASSWORD` | no primeiro deploy | senha inicial (12+ caracteres, letras e números) |
| `ORS_API_KEY` | recomendada | rotas de carro, moto, bicicleta e busca de endereços |
| `GITHUB_DATA_WORKFLOW_TOKEN`, `GITHUB_REPOSITORY_SLUG` | opcional | botão “Atualizar dados” no painel |

Chave do openrouteservice (gratuita): crie conta em <https://account.heigit.org/>, gere um token
no plano **Standard** (gratuito) e cole em `ORS_API_KEY`. A chave fica apenas no servidor. Os serviços usam `https://api.heigit.org` (rotas em `/openrouteservice/v2` e geocodificação em `/pelias/v1`).

## 4. Publicar

Clique em **Deploy** (ou **Redeploy**). Durante o build, `scripts/migrate.ts`:

1. aplica as migrações do banco;
2. carrega municípios e setores do IBGE, região piloto, camadas OSM, tarifas EMTU, preços ANP e o registro da rede GTFS;
3. cria o primeiro administrador (se ainda não houver nenhum);
4. calcula os indicadores territoriais.

Tudo é idempotente: rodar de novo não duplica dados.

Depois do primeiro acesso ao painel (`/admin`), **troque a senha** e **apague** `METRICK_ADMIN_INITIAL_PASSWORD`
das variáveis da Vercel.

## 5. Atualização dos dados

O fluxo **Atualizar dados** (`.github/workflows/update-data.yml`) roda toda segunda-feira e sob demanda:
baixa o GTFS da ARTESP, as tarifas publicadas pela EMTU e o levantamento semanal da ANP, roda os testes e grava os
arquivos no repositório. A Vercel publica automaticamente e o build importa as novas versões com histórico.

Para o botão do painel funcionar, crie em <https://github.com/settings/personal-access-tokens> um token
*fine-grained* com acesso apenas a este repositório e permissão **Actions: Read and write**, e cadastre
`GITHUB_DATA_WORKFLOW_TOKEN` e `GITHUB_REPOSITORY_SLUG` (`usuario/metrick-app`). Se o ramo de produção não for
`main`, defina `GITHUB_DATA_WORKFLOW_REF`.

## 6. Domínio próprio (opcional)

**Settings > Domains** aceita um domínio que você já tenha. O endereço `*.vercel.app` é gratuito.

## Verificação rápida após publicar

- `https://SEU-PROJETO.vercel.app/api/v1/health` deve responder `"status":"UP"` com `database: true`.
- `/comparar` com origem e destino em Taboão da Serra deve listar alternativas de coletivo com tarifa oficial.
- `/admin` deve pedir usuário e senha.
