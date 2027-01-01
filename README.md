# OG Lab Backend

Esse é um projeto de backend monolítico em Node.js para a comunidade OG Lab,
com Express e TypeScript.

O og-lab-be funciona junto com o frontend,
[og-lab-fe](https://github.com/GiovanySantos/og-lab-fe): o frontend serve as
páginas e repassa ao backend as rotas da API (`/session`, `/admin`, `/academy`,
`/access`, `/profile`, `/home`, `/diaries`, `/discussions`, `/partners` e
`/telemetry`). Os dois
repositórios são públicos. Para contribuir, veja o
[CONTRIBUTING.md](CONTRIBUTING.md); para reportar uma vulnerabilidade, o
[SECURITY.md](SECURITY.md).

Este guia mostra como rodar o backend do zero numa máquina nova: Linux, macOS
ou Windows com WSL 2. A referência técnica, em inglês (rotas, contratos,
sessões, a Gestão e cada variável em detalhe), está em
[docs/reference.md](docs/reference.md).

## O que roda onde

| Peça | Como roda | Endereço |
| --- | --- | --- |
| Supabase local: Postgres, Kong, GoTrue (Auth) e PostgREST | Docker | API em `http://127.0.0.1:54321`, Postgres na porta `54322` |
| Backend (este repositório) | Node.js | `http://127.0.0.1:3000` |
| Frontend (repositório og-lab-fe) | Vite | `http://127.0.0.1:5173`, que repassa as rotas da API ao backend |

O navegador abre só o frontend. Só o backend fala com o Supabase, e nenhum
valor do Supabase vai para o frontend.

Em produção, tudo roda na Cloudflare (plano gratuito):

| Peça | Como roda | Endereço |
| --- | --- | --- |
| Frontend prod e beta (og-lab-fe) | Workers `oglab-app-prod` e `oglab-app-beta` | <https://oglab.app.br> e <https://beta.oglab.app.br> |
| Backend (este repositório) | Um único Worker, `oglab-api`, para os dois ambientes | Nenhum endereço público: só os Workers do frontend chegam nele, por service binding, com o cabeçalho `x-env-id: prod` ou `x-env-id: beta` |
| Monitor (este repositório) | Worker `oglab-monitor`, disparado a cada 5 minutos por um Cron Trigger | Nenhum endereço público: testa os dois sites e o `/health` do `oglab-api` e grava o resultado no Workers Analytics Engine (veja [docs/monitoring.md](docs/monitoring.md), em inglês) |
| Supabase | Projetos `oglab-prod` e `oglab-beta`, em São Paulo | Um por ambiente, escolhido pelo `x-env-id` |
| Imagens | Buckets R2 privados `oglab-media-prod` e `oglab-media-beta`, ligados ao `oglab-api`; um Cron Trigger de hora em hora apaga os arquivos vencidos | Nenhum endereço público: só o `oglab-api` lê e grava, depois de tirar todos os metadados da foto |

A arquitetura, as variáveis e os segredos de cada ambiente e os passos únicos
antes do primeiro deploy estão em [docs/infra.md](docs/infra.md) (em inglês).
Os e-mails do Supabase Auth (modelos em português, SMTP da Resend e o passo a
passo no painel) estão em [docs/email.md](docs/email.md) (em inglês).

## 1. Pré-requisitos

### Node.js 24

O `package.json` exige Node.js 24 ou mais novo (`"engines": { "node": ">=24.0.0" }`),
e o `.nvmrc` escolhe a linha 24. Com o [nvm](https://github.com/nvm-sh/nvm), na
raiz do repositório:

```sh
nvm install      # lê o .nvmrc e instala o Node 24
nvm use
node --version   # v24.x
```

### npm

Use o npm que vem com o Node 24. O `package-lock.json` foi gerado com o
npm 11.21.3. Para instalar sem mudar o lockfile, use sempre `npm ci`: ele
instala exatamente as versões do lockfile e nunca o reescreve. Não rode
`npm install` só para instalar, porque ele pode reescrever o lockfile.

Para adicionar ou atualizar uma dependência, use a mesma versão do npm que
gerou o lockfile, por exemplo `npx npm@11.21.3 install <pacote>`: o npm 10 tira
do lockfile os campos `libc` dos binários do Supabase CLI. Escolhas fora do
padrão ficam no [registro de decisões de dependência](docs/dependency-decisions.md).

### Docker

O Supabase local roda em containers. O Docker precisa estar no ar e funcionar
sem `sudo` (`docker ps` responde sem erro):

- Linux: Docker Engine, com o seu usuário no grupo `docker`.
- macOS: Docker Desktop.
- Windows: Docker Desktop com a integração WSL 2 ligada para a sua
  distribuição (Settings → Resources → WSL integration), ou o Docker Engine
  instalado dentro do WSL.

### Supabase CLI

Não precisa instalar à parte. O CLI é uma devDependency fixada na versão
2.122.1 (DD-002 no [registro de decisões](docs/dependency-decisions.md)), que
o `npm ci` instala; os scripts `db:*:local` e o `npx supabase` usam essa
versão. Não use um CLI global de outra versão: o seed confere o segredo JWT
padrão desta versão e falha com outra.

Todo comando do Supabase roda com `SUPABASE_TELEMETRY_DISABLED=1`, que
desliga a telemetria do CLI. Para não esquecer, ponha esta linha no fim do
`~/.bashrc` (ou do `~/.zshrc`, no macOS) e abra um terminal novo:

```sh
export SUPABASE_TELEMETRY_DISABLED=1
```

Os comandos deste guia também levam a variável na frente, para valer mesmo
sem isso.

### Windows: tudo dentro do WSL 2

- Instale o WSL 2 com Ubuntu (`wsl --install` no PowerShell) e rode todos os
  comandos deste guia no terminal do WSL.
- Clone o repositório no sistema de arquivos do Linux (por exemplo,
  `~/projetos/og-lab-be`), não em `/mnt/c/...`: ali o `chmod 600` não tem
  efeito, e o build e o watch ficam lentos.
- Instale o Node dentro do WSL (com o nvm). Confira com `which node npm`: os
  dois devem apontar para um caminho do Linux, como `~/.nvm/...`, e não para
  `/mnt/c/Program Files/nodejs`.

## 2. Instalar

```sh
git clone https://github.com/GiovanySantos/og-lab-be.git
cd og-lab-be
nvm use
npm ci
```

## 3. Banco local (Supabase)

### 3.1 Chave de assinatura (uma vez por clone)

O backend só aceita tokens assinados com ES256, e o Supabase local assina com a
chave de `supabase/signing_keys.json` (`[auth] signing_keys_path` no
`supabase/config.toml`). O arquivo guarda uma chave privada: o git o ignora, e
ele nunca vai para um commit nem é compartilhado. Crie-o uma vez, na raiz do
repositório, antes do primeiro `db:start:local`:

```sh
printf '[]\n' > supabase/signing_keys.json
chmod 600 supabase/signing_keys.json
SUPABASE_TELEMETRY_DISABLED=1 npx supabase gen signing-key --algorithm ES256 --append
```

O CLI 2.122.1 lê o arquivo antes de escrever nele, por isso ele começa como uma
lista JSON vazia; o `--append` grava a chave nova ali. A chave só vale a partir
do próximo `db:start:local`.

### 3.2 Subir e parar

```sh
SUPABASE_TELEMETRY_DISABLED=1 npm run db:start:local   # supabase start
SUPABASE_TELEMETRY_DISABLED=1 npm run db:stop:local    # supabase stop (guarda os dados)
```

- Na primeira vez, o `db:start:local` baixa as imagens do Docker e demora
  alguns minutos.
- Num banco novo, ele aplica sozinho as migrations de `supabase/migrations/`
  e, depois, o `supabase/seed.sql`. Não há nada para rodar à mão.
- No fim, ele mostra os endereços e as chaves locais. A `Secret key` (começa
  com `sb_secret_`) vai para o `.env` do backend (passo 4). Para vê-la de novo:
  `SUPABASE_TELEMETRY_DISABLED=1 npx supabase status`. Esses comandos imprimem
  todas as chaves locais: rode-os onde ninguém mais lê a tela.
- O `db:stop:local` para os containers e guarda o banco no volume do Docker:
  no próximo `db:start:local`, as contas e os dados continuam lá.
- Para aplicar uma migration nova com o stack no ar:
  `SUPABASE_TELEMETRY_DISABLED=1 npx supabase migration up --local`.

Ficam ligados só quatro containers: Postgres, Kong (o gateway da API, na porta
`54321`), GoTrue (Auth) e PostgREST. Realtime, Studio, SMTP local, Storage,
Edge Runtime e Analytics estão desligados.

### 3.3 Usuário de teste do seed

O seed cria uma conta para entrar localmente:

- e-mail: `default@example.com`
- senha: `123@Mudar`

Ela só existe no ambiente local: a senha é pública. O cadastro está fechado,
então essa é a única conta até você criar outras pela Gestão (passo 6). O seed
se recusa a rodar fora do Supabase local do CLI: ele confere o segredo JWT
padrão do CLI 2.122.1.

### 3.4 O que apaga os dados

> [!WARNING]
> - `npm run db:reset:local` recria o banco local do zero e aplica de novo as
>   migrations e o seed: **apaga todos os dados locais** (contas criadas,
>   senhas trocadas, cargos, aulas e o admin).
> - `supabase stop --no-backup` (ou `npm run db:stop:local -- --no-backup`)
>   para os containers e **apaga os volumes**, com o banco junto.
>
> Nenhum dos dois tem volta. O `npm run db:stop:local` sem `--no-backup`
> guarda os dados.

> [!CAUTION]
> Rode `supabase db reset` e `supabase db push --include-seed` só com
> `--local`. Nunca com `--linked`, `--project-ref` ou `--db-url` (nem com
> `--remote`, no CLI 3.x), nunca rode `supabase config push` e nunca ligue o
> Supabase Branching ou a integração com o GitHub neste repositório. Qualquer
> um deles plantaria a conta do seed, com a senha pública, num projeto
> hospedado, ou mandaria para ele esta configuração local de Auth.

### 3.5 Portas do Supabase

Por padrão, o CLI publica as portas do stack em todas as interfaces de rede
(`0.0.0.0`). Numa rede compartilhada, qualquer pessoa poderia entrar com a
senha pública do seed ou abrir o Postgres na porta `54322` com a senha padrão.
Confira a coluna Ports do `docker ps`: `0.0.0.0:54321->…` está aberta para a
rede; `127.0.0.1:54321->…` é só local. Restringir é escolha sua, por exemplo
com `"ip": "127.0.0.1"` no `daemon.json` do Docker ou com um firewall; este
repositório não muda nenhum dos dois.

## 4. Variáveis de ambiente

Todas as variáveis são só do servidor: nenhuma vai para o frontend nem para a
sala da aula ao vivo. Crie o `.env` a partir do `.env.example`, na raiz do
repositório (o git ignora o `.env`):

```sh
cp .env.example .env
chmod 600 .env
```

Para rodar localmente, preencha estas linhas e deixe as outras vazias:

```dotenv
NODE_ENV=development
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=<a Secret key do passo 3.2>
APP_ORIGIN=http://127.0.0.1:5173
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

| Variável | Valor local | Para que serve |
| --- | --- | --- |
| `PORT` | vazia | Porta do servidor; `3000` quando vazia ou ausente. Mantenha a 3000: o frontend procura o backend nela. |
| `NODE_ENV` | `development` | Tem de ser exatamente `development` para rodar localmente. Assim o servidor aceita `http://127.0.0.1` em `SUPABASE_URL` e `APP_ORIGIN`, escuta só em `127.0.0.1`, ignora o `TRUST_PROXY` e usa o cookie `oglab-rt-dev`, sem `Secure`. Com outro valor, ou vazio, ele recusa `http` e o loopback (exige `https`), pede o `TRUST_PROXY`, e as rotas de sessão e da Gestão respondem 503. |
| `SUPABASE_URL` | `http://127.0.0.1:54321` | Origem do Supabase, sem caminho e sem `/` no fim. Use `127.0.0.1`: `localhost` é recusado. |
| `SUPABASE_SERVICE_ROLE_KEY` | a `Secret key` local (`sb_secret_…`) | A chave secreta do projeto, usada em toda chamada ao Supabase. Ela passa por cima do RLS e alcança a API de admin do GoTrue, por isso fica só no `.env` do backend. A chave `service_role` antiga (um JWT) e a chave publicável são recusadas. |
| `APP_ORIGIN` | `http://127.0.0.1:5173` | A origem do frontend. Toda escrita de sessão e da Gestão precisa chegar com o `Origin` igual a ela. Em `development` aceita `http://127.0.0.1` com porta; fora dele, só `https`. |
| `TRUST_PROXY` | vazia | Os proxies na frente do servidor: de 1 a 99 saltos, ou uma lista de CIDRs separados por vírgula. Em `development` fica desligado; fora dele é obrigatório (em produção, use os CIDRs dos proxies). |
| `TURNSTILE_SECRET_KEY` | `1x0000000000000000000000000000000AA` | A chave secreta do widget do Cloudflare Turnstile, com que o «Esqueci minha senha» confere o captcha. O valor local é a chave de teste da Cloudflare que sempre aprova (em `development` só o `success` é conferido). Sem ela, só essa rota responde 503. Em produção é um secret do Worker; veja `docs/infra.md`, «Turnstile». |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | vazias | A conta da Cloudflare com os datasets de métricas e um token só de leitura (Account Analytics Read), para a aba «Saúde» da tela «Dados». Sem eles, só `/admin/data/health` responde 503; a aba «Insights» lê o banco e funciona mesmo assim. Em produção são secrets do Worker; veja `docs/infra.md`. |
| `NOTICE_RESEND_API_KEY`, `NOTICE_FROM`, `NOTICE_REPLY_TO` | vazias | O aviso por e-mail às contas desativadas há 24 meses (LGPD): uma chave da Resend só de envio, o remetente e o endereço que responde o aviso. Sem elas ninguém é avisado e, por isso, nenhuma conta é apagada por inatividade. Em produção são secrets do Worker; veja `docs/infra.md`, «Inactivity warnings». |
| `REALTIME_APP_ID`, `REALTIME_APP_TOKEN` | vazias | O app do Cloudflare Realtime SFU que leva o áudio dos «Canais»: o id (32 caracteres hexadecimais) e o token. As salas só existem nos Durable Objects do Worker, então localmente `/voice` responde 503 com ou sem elas. Em produção o id é uma variável e o token um secret do ambiente `production` do GitHub; veja `docs/infra.md`, «Voice channels». |
| `PLAYBACK_COOKIE_KEY` | vazia | A chave que assina o cookie de reprodução dos vídeos dos cursos gravados da Academia: 64 ou mais caracteres hexadecimais minúsculos (`openssl rand -hex 32`), de cada ambiente e usada só para isso. Sem ela as aulas e os vídeos respondem 503; os vídeos ficam no bucket R2 do Worker, então localmente respondem 503 de todo modo. Em produção são os secrets `PLAYBACK_COOKIE_KEY_PROD` e `PLAYBACK_COOKIE_KEY_BETA`; veja `docs/infra.md`, «Recorded courses». |
| `REALTIME_ACADEMY_APP_ID`, `REALTIME_ACADEMY_APP_TOKEN` | vazias | O app próprio do Realtime SFU das aulas ao vivo da Academia: o id (que o «Saúde» também lê) e o token. As salas só existem nos Durable Objects do Worker, então localmente `/academy/live` responde 503 com ou sem elas. Em produção o id é uma variável e o token um secret do ambiente `production` do GitHub; veja `docs/infra.md`, «Live class rooms». |
| `ZOOM_SDK_CLIENT_ID`, `ZOOM_SDK_CLIENT_SECRET` | vazias | O app Meeting SDK do Zoom, que assina a entrada na aula. |
| `ZOOM_S2S_ACCOUNT_ID`, `ZOOM_S2S_CLIENT_ID`, `ZOOM_S2S_CLIENT_SECRET` | vazias | O app Server-to-Server OAuth do Zoom (reuniões e inscritos). |
| `ZOOM_REGISTRANT_ID_KEY` | vazia | A chave HMAC que transforma o id do usuário no e-mail pseudônimo do inscrito no Zoom: 64 ou mais caracteres hexadecimais minúsculos, por exemplo de `openssl rand -hex 32`. Trocar a chave deixa órfãos os inscritos já criados no Zoom. |
| `ZOOM_REGISTRANT_EMAIL_DOMAIN` | vazia | Um domínio que a OGLAB controla, em minúsculas e sem `@`, para esse e-mail. |

Essas são as variáveis do desenvolvimento local, um único ambiente. Fora de
`development`, cada ambiente tem o seu conjunto, com sufixo: `SUPABASE_URL_PROD`,
`SUPABASE_SERVICE_ROLE_KEY_PROD` e `APP_ORIGIN_PROD`, e o mesmo com `_BETA`; as
três sem sufixo são ignoradas, e cada requisição precisa do cabeçalho
`x-env-id` (`prod` ou `beta`), senão recebe 404 (o `/health` responde sem ele).
Em `development` o cabeçalho é opcional: sem ele, ou com `prod` ou `beta`, a
requisição vai para o stack local. Veja [docs/infra.md](docs/infra.md).

As variáveis do Zoom são opcionais para o resto: só a entrada na aula ao vivo
(`POST /academy/live-classes/{id}/join`) precisa delas. Sem elas, o servidor
avisa no início, uma linha por variável,
`[config] ZOOM_… is missing or invalid; the routes that need it answer 503.`,
e só essa rota responde 503. O login, a Gestão e a lista de aulas funcionam.

Uma variável ausente ou inválida aparece no log pelo nome, nunca pelo valor. O
servidor sobe mesmo assim, o `/health` responde 200, e as rotas que precisam
dela respondem 503.

O `npm run start:local` lê o `.env` da raiz do repositório e não sobe sem ele
(`node --env-file=.env`); o `npm run watch` lê o `.env` quando ele existe
(`node --env-file-if-exists=.env`). O `npm start` não lê arquivo nenhum: é o
comando de produção (veja «Produção», no passo 5). Uma variável já exportada no
terminal vale mais que a do arquivo: `NODE_ENV=development npm run watch` roda
em `development` mesmo com o `NODE_ENV` vazio no `.env`.

## 5. Build e start

```sh
npm run build         # compila src/ para dist/
npm run start:local   # sobe em http://127.0.0.1:3000, lendo o .env
```

Durante o desenvolvimento, para recompilar e reiniciar o servidor a cada
mudança nos arquivos TypeScript:

```sh
npm run watch
```

Sem o `.env`, o `start:local` para na hora, com um erro do Node que diz que não
achou o arquivo; o `watch` sobe assim mesmo: o Node avisa que não achou o
arquivo e segue só com as variáveis do terminal. Localmente, não use o
`npm start`: ele não lê o `.env`.

O servidor escuta na porta `3000` (ou na `PORT`): com `NODE_ENV=development`,
só em `127.0.0.1`; fora disso, em todas as interfaces. Ele registra no log o
endereço em que escuta e cada requisição concluída, com método, caminho, status
e duração. Para conferir:

```sh
curl http://127.0.0.1:3000/health
# {"status":"ok"}
```

### Produção

Em produção, o servidor sobe com `npm start` (`node dist/index.js`), que não lê
arquivo nenhum. Um `.env` de desenvolvimento lido num servidor subiria o
backend em `development`: cookie sem `Secure`, `TRUST_PROXY` ignorado e
`http://127.0.0.1` aceito. Por isso:

- nenhum `.env` na pasta do app;
- todas as variáveis no ambiente do processo, com `NODE_ENV=production`
  explícito;
- o deploy não copia o `.env`.

A produção de hoje é o Worker `oglab-api` na Cloudflare (`src/worker.ts` e
`wrangler.jsonc`), que o workflow «Deploy Cloudflare» publica quando o `main`
avança; os valores são segredos do Worker, nunca um arquivo. O `npm start` e a
imagem Docker continuam valendo para um VPS no futuro:

```sh
docker build -t og-lab-be .
docker run --rm -p 3000:3000 --env-file <arquivo de produção> og-lab-be
```

A imagem não leva `.env`, `supabase/`, testes nem coverage, roda com o usuário
`node` e tem `HEALTHCHECK` no `/health`. Na frente dela, um proxy precisa
definir o `x-env-id` e o `X-Forwarded-For`, como o Worker do frontend faz
(veja [docs/infra.md](docs/infra.md)).

## 6. Primeiro admin para a Gestão

A Gestão (a tela `/gestao` do frontend, sobre as rotas `/admin` do backend) só
abre para uma conta ativa com o cargo `admin`, e nenhuma conta nasce admin. O
roteiro `supabase/scripts/grant-first-admin.sql` dá esse cargo a uma conta que
já existe; é o caminho do operador, nunca da interface. Ele:

- registra a conta como ativa, se ela ainda não tem linha em `account_status`;
- dá o cargo `admin` e arma a troca de senha obrigatória, que vence em 7 dias;
- grava uma linha em `access_audit_log` a cada execução que muda algo; rodar
  de novo não muda nada, a não ser rearmar por mais 7 dias uma troca pendente
  que venceu;
- recusa, sem mudar nada, um e-mail desconhecido e uma conta inativa (escolha
  uma conta ativa).

No banco local, com o stack no ar, na raiz do repositório:

```sh
docker exec -i supabase_db_og-lab-be psql -U postgres -d postgres \
  -v ON_ERROR_STOP=1 -v email=default@example.com \
  < supabase/scripts/grant-first-admin.sql
```

Depois:

1. Suba o backend (passo 5) e o frontend (passo 8).
2. Abra `http://127.0.0.1:5173` e entre com `default@example.com` e `123@Mudar`.
3. O primeiro acesso força a troca de senha. A senha nova precisa de pelo menos
   8 caracteres, com letra maiúscula, letra minúscula, número e caractere
   especial (espaço não conta), e no máximo 72 bytes; não pode estar na lista de senhas comuns
   (`data/password-blocklist.txt`) e não pode ser o e-mail, a parte dele antes
   do `@`, o nome da conta, «oglab» nem «og lab». Enquanto o
   `minimum_password_length` de `supabase/config.toml` for 15, o GoTrue local
   ainda recusa senhas com menos de 15 caracteres.
4. Depois da troca, a Gestão abre. Ali você cria contas e cargos. Cada conta
   nova recebe um convite por e-mail e define a própria senha pelo link; o
   «Redefinir senha» da Gestão e o «Esqueci minha senha» mandam o e-mail de
   recuperação (ou um novo convite, se a pessoa nunca definiu senha). No stack
   local o SMTP vem desligado e esses e-mails se perdem; para vê-los, ligue
   `[local_smtp] enabled = true` em `supabase/config.toml` (sem commitar) e
   abra `http://127.0.0.1:54324`.

Se a troca vencer, a conta recebe 401 até você rodar o roteiro de novo. Depois
da troca, `123@Mudar` não vale mais para essa conta; só um `db:reset:local`
devolve a senha do seed, e ele apaga todo o resto. Num projeto hospedado, o
cabeçalho do roteiro mostra como rodá-lo com `psql` ou no SQL editor do
Supabase. Rode-o uma vez em cada projeto, `oglab-beta` e `oglab-prod`, depois
do primeiro deploy, que aplica as migrations (veja
[docs/infra.md](docs/infra.md)). Nunca rode o `supabase/seed.sql` num projeto
hospedado.

O cargo `superadmin`, acima do `admin`, deixa uma única conta agir sobre os
outros admins (editar, desativar, redefinir senha, tirar o cargo) e apagar
contas de vez. Ele também só vem do operador, com
`supabase/scripts/grant-superadmin.sql`, para uma conta que já é admin ativa,
e o banco recusa uma segunda conta e recusa tirar o cargo depois de dado (veja
`docs/decisions/2026-12-28-superadmin.md`):

```sh
docker exec -i supabase_db_og-lab-be psql -U postgres -d postgres \
  -v ON_ERROR_STOP=1 -v email=default@example.com \
  < supabase/scripts/grant-superadmin.sql
```

## 7. Testes e checks

| Comando | O que faz | O que precisa no ar |
| --- | --- | --- |
| `npm test` | Testes do Jest com cobertura (em `coverage/`); exige 100% de statements, branches, functions e lines | Nada: os testes usam substitutos locais do Supabase e do Zoom |
| `npm run lint` | ESLint, sem nenhum aviso | Nada |
| `npm run typecheck` | TypeScript estrito, no código e nos testes | Nada |
| `npm run build` | Compila para `dist/` | Nada |
| `npm run check` | `lint`, `typecheck`, `npm test -- --ci` e `build`, nessa ordem | Nada |
| `npm run pipeline` | `npm ci`, `check` e `npm audit --audit-level=moderate` (do app e do `deploy/`) | Internet (o registro do npm); reinstala o `node_modules` |
| `SUPABASE_TELEMETRY_DISABLED=1 npx supabase test db` | Testes pgTAP de `supabase/tests/`: privilégios, funções de sessão e de admin, o lock e o primeiro admin; cada teste desfaz o que fez | O Supabase local no ar (passo 3). Não tem script npm e fica fora do `pipeline`; o CI roda no job «Database tests (pgTAP)» |

Não há script de smoke. Para conferir à mão, rode o `curl` do `/health` (passo 5)
e entre pelo frontend.

O ESLint recusa os tipos `any`, `unknown` e `never` explícitos, type assertions,
non-null assertions, comentários de supressão do TypeScript e configuração
inline do ESLint. As checagens estritas do TypeScript valem para o código e
para os testes. Os testes ficam em pastas `__tests__` ao lado do código que
cobrem (por exemplo, `src/__tests__` testa os arquivos que ficam direto em
`src`).

Escolhas de dependência fora do padrão, decisões de versão, overrides e patches
de pacotes ficam no [registro de decisões de dependência](docs/dependency-decisions.md).

Rode `npm run pipeline` antes de dar push numa branch ou de abrir ou atualizar
um pull request. O GitHub Actions roda as mesmas checagens em todo pull request
e em todo push na `dev` e no `main`, e o check «CI passed» precisa estar verde
para o merge na `dev` (veja [docs/ci-cd.md](docs/ci-cd.md)).

### Fluxo de branches

```
feature/*  ──PR──▶  dev  ──job «Deploy main»──▶  main
```

- Toda mudança entra pela `dev`, por pull request, com o «CI passed» verde,
  merge por squash e uma aprovação. Giovany e Otavio podem mergear sem a
  aprovação, mas nunca sem o PR nem sem o CI.
- Nenhum PR e nenhum commit vai direto para o `main`. O único caminho é o job
  «Deploy main»: em **Actions › Deploy main › Run workflow**, escolha a branch
  `dev` e rode. Só quem tem permissão de escrita consegue rodá-lo. Ele confere
  se o último commit da `dev` passou no CI e avança o `main` até ele
  (fast-forward).
- Quando o `main` avança, o workflow «Deploy Cloudflare» espera o «CI passed»
  desse commit, aplica as migrations no banco beta, depois no prod, e publica
  o Worker `oglab-api`. Por isso toda migration precisa ser aditiva: a mesma
  versão do backend serve os dois bancos.
- O passo a passo completo, que também orienta quem desenvolve com IA, está
  em [docs/workflow.md](docs/workflow.md); o [AGENTS.md](AGENTS.md) é o ponto
  de entrada que os agentes de IA leem primeiro.

## 8. Com o frontend

No og-lab-fe (veja o README dele), o `npm run dev:be` sobe o app em
`http://127.0.0.1:5173` e repassa as rotas da API (`/session`, `/admin`,
`/academy`, `/access`, `/profile`, `/home`, `/diaries`, `/discussions`,
`/partners` e `/telemetry`) ao backend
em `http://127.0.0.1:3000`, com o `Origin` do navegador. Por isso o
`APP_ORIGIN` é `http://127.0.0.1:5173`, e o app abre em `127.0.0.1`, nunca em
`localhost`.

Não há tela para criar aulas ao vivo: a equipe grava as linhas em
`public.live_classes`. Para ver uma aula na lista localmente:

```sh
docker exec supabase_db_og-lab-be psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c \
  "insert into public.live_classes (id, title, starts_at, ends_at, time_zone, meeting_number)
   values ('aula-teste', 'Aula de teste', now() + interval '1 day',
           now() + interval '1 day 1 hour', 'America/Sao_Paulo', '123456789');"
```

Uma aula sem cargos aparece para qualquer conta. O número da reunião é
fictício: entrar na aula precisa de uma reunião real e das variáveis do Zoom.

## 9. Problemas comuns

**WSL: o Windows não abre a porta 54321 (nem outra que o Docker publica em `0.0.0.0`).**
Não precisa abrir. Rode o Supabase, o backend e o frontend dentro do WSL:

- o backend fala com o Supabase dentro do WSL, por
  `SUPABASE_URL=http://127.0.0.1:54321`;
- o navegador do Windows fala só com o frontend, em `http://127.0.0.1:5173`, e
  o frontend repassa as rotas ao backend em `127.0.0.1:3000`. O WSL encaminha
  ao Windows as portas que escutam em `127.0.0.1`, como a 5173 e a 3000.

Não aponte o `SUPABASE_URL` para o IP do Windows nem para `localhost`. Para
olhar o banco, use o `psql` do container, no terminal do WSL (o Studio está
desligado): `docker exec -it supabase_db_og-lab-be psql -U postgres -d postgres`.

**WSL: o Windows também não abre `http://127.0.0.1:5173`.**
Confira dentro do WSL que os servidores estão no ar
(`curl http://127.0.0.1:3000/health` e o log do Vite). Se dentro do WSL
respondem e o Windows não, o encaminhamento do WSL travou: no PowerShell, rode
`wsl --shutdown`, abra o terminal do WSL de novo e suba outra vez o Docker, o
Supabase, o backend e o frontend. Os dados do banco continuam no volume.

**Toda rota fora o `/health` responde 404.**
O backend não está em `development` e a requisição chegou sem o cabeçalho
`x-env-id` (`prod` ou `beta`). Localmente, confira o `NODE_ENV=development`.

**O login falha ou as escritas recebem 403.**
O app foi aberto em `http://localhost:5173` em vez de `http://127.0.0.1:5173`,
ou o `APP_ORIGIN` não é a origem do frontend. Os dois precisam ser
`http://127.0.0.1:5173`.

**As rotas de sessão e da Gestão respondem 503.**
Leia o começo do log: ele cita o nome da variável ausente ou inválida. Os casos
comuns são o backend ter subido com `npm start`, que não lê o `.env` (use
`npm run start:local` ou `npm run watch`), o `.env` não estar na raiz do
repositório (o `start:local` nem sobe, e o `watch` avisa no início que não o
achou), o `NODE_ENV` não ser exatamente `development` (então `http://127.0.0.1` é
recusado e o `TRUST_PROXY` vira obrigatório), o `SUPABASE_URL` usar
`localhost` ou terminar em `/`, e a chave não começar com `sb_secret_`.

**Todo pedido com token recebe 401.**
O stack subiu antes de existir a chave ES256 (passo 3.1) e assina os tokens em
HS256. Pare e suba o stack de novo (`db:stop:local` e `db:start:local`) e
entre outra vez.

**O login com `default@example.com` diz que o e-mail ou a senha estão errados.**
A senha já foi trocada (passo 6), ou o volume do banco é anterior ao seed (por
exemplo, criado por outra branch com o mesmo `project_id`). O
`npm run db:reset:local` recria o banco com o seed, e apaga todos os dados
locais.

**O `db:start:local` falha no seed.**
O seed só roda com o segredo JWT padrão do CLI 2.122.1. Não defina
`[auth] jwt_secret` nem `SUPABASE_AUTH_JWT_SECRET`, e use o CLI do projeto
(`npm run db:*:local` ou `npx supabase`), não um global.

**Porta ocupada (54321, 54322, 3000 ou 5173).**
Outro stack do Supabase ou outro servidor está usando a porta. Veja com
`docker ps` e pare o outro stack, na pasta dele, com
`SUPABASE_TELEMETRY_DISABLED=1 npx supabase stop`. O frontend não troca de
porta: com a 5173 ocupada, ele para.

**O `npm ci` avisa `EBADENGINE`.**
O Node é anterior ao 24. Rode `nvm install` e `nvm use` na raiz do repositório.

**No WSL, o `node` ou o `npm` vem do Windows.**
O `which node npm` mostra `/mnt/c/...`. Instale o Node dentro do WSL com o nvm
e abra um terminal novo.

**`permission denied` ao usar o Docker.**
Com o Docker Engine (Linux ou WSL), ponha o seu usuário no grupo `docker`
(`sudo usermod -aG docker $USER`) e abra outra sessão. Com o Docker Desktop,
ligue a integração WSL da sua distribuição.
