# Roteiros E2E (Playwright puro)

Cada `.mjs` é um script Node independente que abre o Chromium, executa uma
jornada e imprime um JSON com `PASS` / `FAIL` / `CHECK` por passo.
O auxiliar comum `_ambiente.mjs` fornece a URL base, a trava de produção, as
credenciais por papel e as esperas por condição. **Não há credencial nem host
fixo no código.**

## Como rodar contra o app local

```bash
# 1. carregar os usuários de teste LOCAIS sem ecoar nada
set -a; . ../../brizu-local/usuarios-teste.env; set +a

# 2. rodar (E2E_BASE padrão = http://localhost:3100)
node mobile.mjs
node errorstates.mjs
```

O pacote `playwright` precisa estar resolvível a partir da pasta onde os
scripts rodam (`npm install` nesta pasta, ou uma pasta de trabalho com
`node_modules` apontando para uma instalação existente).

## Variáveis

| Variável | Uso |
| --- | --- |
| `E2E_BASE` | Origem do app (sem caminho). Padrão `http://localhost:3100` (Brizu). Obrigatória nos roteiros do produto Beleza. |
| `E2E_CONFIRMA_PRODUCAO=sim` + `E2E_CONFIRMA_HOST=<host[:porta]>` | Exigidas **juntas** quando o host não é local (veja a trava abaixo). |
| `<PAPEL>_EMAIL` / `<PAPEL>_SENHA` | Credenciais do papel. Papéis: `DONA` (dona de loja), `NOVA` (conta sem loja), `ADMIN`, `CADASTRO`, `MEMBRO`. |
| `E2E_BASE_BELEZA`, `BELEZA_DONA_EMAIL`, `BELEZA_DONA_SENHA` | Só no `mobile.mjs`, para incluir o produto Beleza. Sem `E2E_BASE_BELEZA` o Beleza sai como `PULADO`. |
| `CUPOM`, `VALOR_ITEM`, `DESCONTO_ESPERADO` | Só no `barber-coupon.mjs` (padrões no código). |
| `E2E_DB_CONTAINER` | Só no `barber-cnpj-e2e.mjs`: contêiner do Postgres local onde a conta e a loja sintéticas são apagadas. Padrão `brizu-supabase-db`. |

Variável de credencial ausente = o script para com mensagem dizendo **qual
nome** falta; o valor nunca é impresso (erros e o JSON final passam por máscara).

## Roteiros

| Roteiro | Produto | Papel | Escreve dados? |
| --- | --- | --- | --- |
| `mobile.mjs` | Brizu (+ Beleza opcional) | DONA | não |
| `errorstates.mjs` | Brizu ou Beleza | DONA | não |
| `barber-coupon.mjs` | Brizu | DONA + cupom `percent` 10, `max_uses = 2` preparado | sim: 4 comandas, caixa, consome o cupom (não repete sem recriar o cupom) |
| `barber-journey.mjs` | Brizu | NOVA | sim: cria loja e serviço (a conta deixa de ser nova) |
| `barber-cnpj-e2e.mjs` | Brizu (só host local) | própria: cria conta sintética `cnpj-qa-<sufixo>@exemplo.test` | sim: cria a conta e a loja `Barbearia CNPJ QA <sufixo>` (consulta CNPJ externa) e, ao final, com sucesso ou falha, apaga no banco local só essas duas |
| `beauty-journey.mjs` | Beleza | NOVA | sim: cria salão |
| `beauty-cnpj-e2e.mjs` | Beleza | NOVA | sim: cria salão |
| `onb-valid.mjs` | Beleza | NOVA | sim: o passo 3 cria salão |
| `beauty-modules.mjs` | Beleza | DONA | sim: cria serviço a cada execução |

Os roteiros do Beleza exigem `E2E_BASE` explícito: o padrão local é o Brizu,
onde as telas deles não existem.

No Brizu, conta com mais de um contexto cai em `/escolher-contexto`; o login
do auxiliar escolhe o cartão "(Dono)" quando ele aparece.

## Trava de produção

Hosts aceitos sem confirmação: `localhost`, `127.0.0.1`, `[::1]`,
`*.localhost`, `*.test`. Qualquer outro host (ex.: produção) faz o script
parar antes de abrir o navegador, a menos que `E2E_CONFIRMA_PRODUCAO=sim` **e**
`E2E_CONFIRMA_HOST` igual ao host apontado (ex.: `E2E_CONFIRMA_HOST=app.exemplo.com`).
A confirmação vale só para aquele host: uma variável esquecida no shell ou no CI
não libera outro alvo.
Os roteiros que escrevem dados criam lojas, comandas e serviços **de
verdade** no ambiente apontado.

## Esperas

Não há `waitForTimeout`. As esperas são por condição (URL, seletor, texto
visível, valor de campo, rede ociosa) via `_ambiente.mjs`. Onde a espera é
"tolerante" (`talvez*`), ela só segura até a condição aparecer; a verificação
real continua sendo a do roteiro, que registra `FAIL`/`CHECK` como antes.

## Criar usuário de teste (`mkuser.sh`)

`E2E_SERVICE_ROLE_KEY=... E2E_MKUSER_SENHA=... bash e2e/mkuser.sh <email>` cria o
usuário no auth do Supabase **local** (`E2E_AUTH_URL`, padrão
`http://127.0.0.1:8100/auth/v1`) e imprime o uid. A senha nunca vai no argv: vem
de `E2E_MKUSER_SENHA` ou da entrada padrão. É idempotente e **nunca apaga
usuário**: se o e-mail já existe, imprime o uid dele; trocar a senha de um
usuário existente (atualização administrativa, sem apagar) só com
`E2E_MKUSER_ATUALIZAR=sim`. Mesma trava dos roteiros: host não local só com
`E2E_CONFIRMA_PRODUCAO=sim` **e** `E2E_CONFIRMA_HOST=<host>`; URL com
usuário/senha embutidos (`@`) é recusada. Com auth remoto, o banco da busca por
e-mail precisa vir em `E2E_DB_CONTAINER` (o da MESMA instância). Nenhuma chave
ou URL fica no arquivo. Pré-requisito: `docker exec` sem sudo (o Docker Desktop
local já dá); não há fallback com sudo.
