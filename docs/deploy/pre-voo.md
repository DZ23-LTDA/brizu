# Pré-voo do deploy do Brizu

Roteiro para a dona rodar **antes** de aplicar as migrações pendentes em produção
(riscos R2, R7 e R9 do `PLANO-BRIZU.md`). As consultas não alteram dados;
os poucos comandos de escrita citados (a liberação de um Pix da quarentena, no
passo 1d, e a limpeza da Woovi, na seção 2) estão marcados como tal e só
valem nas condições descritas.

A ordem completa do dia do deploy, do preparo ao pós-deploy, com o que fazer
se algo der diferente e como voltar atrás, está em
`docs/deploy/roteiro-de-deploy.md`. Este documento detalha o pré-voo.

## Exigências de ordem do deploy

- **Fidelidade (resgate):** as migrações `20261124001800` a `20261124001840` vão
  **juntas, no mesmo deploy**, e **antes** do código que as acompanha.
  - **Antes do código:** com o código novo e o banco sem a `001800`, o resgate
    pela tela é recusado ("atualização do banco pendente"). É indisponibilidade
    temporária, nunca débito duplo.
  - **Juntas:** um resgate gravado pela `001800`/`001810` sem a `001820` não tem a
    marca de origem (`pela_rpc`). Depois da `001820`, ele deixaria de valer para
    o retry pela chave, e um retry com chave nova debitaria de novo.
  - **Janela de manutenção:** o texto acima não impede a janela por si só.
    Aplique o lote `001800`–`001840` com o resgate parado (tela de fidelidade
    fora do ar ou loja avisada para não resgatar). Só libere o resgate depois de
    conferir as cinco versões em `supabase_migrations.schema_migrations`.
- **Grupos do cliente:** a migração `20261124001850` vai **antes** do código
  que chama `brizu_atualizar_grupos_do_cliente` (o diálogo "Grupos de
  <cliente>"). Com o código novo e o banco sem a `001850`, salvar os grupos dá
  erro (a função não existe) e nada é gravado. É indisponibilidade temporária
  dessa tela, nunca vínculo pela metade.
  - **Janela curta:** a `001850` trava `clients`, `client_groups` e
    `client_group_members` contra escrita até terminar (leitura continua).
    Aplique fora do movimento ou com as lojas avisadas. Se ela falhar com
    `lock_timeout` (10 s), alguma transação longa segurava as tabelas: confira
    `pg_stat_activity` e aplique de novo (nada foi gravado).

## 1. Consultas no banco (somente leitura)

Abra `docs/deploy/pre-voo-migracoes.sql` no SQL Editor do Supabase de produção
e rode **um passo por vez** (selecione o bloco do passo e clique em Run): o
editor só mostra o resultado do último comando. Cada passo é um único `select`;
nada grava.

| Passo  | O que mostra                                                                                                         | O que fazer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0      | cada migração esperada como `aplicada` ou `faltando`; `inesperada` para versão no banco sem arquivo aqui             | aplicar as que faltam, na ordem dos arquivos de `supabase/migrations/`. **BLOQUEADOR** se aparecer `inesperada` ou se faltar a tabela de histórico: conferir à mão antes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 1 (R2) | lojas com mais de um Pix pendente, cada Pix com seu `correlation_id` (`fica_pendente` marca o que a migração mantém) | **BLOQUEADOR** se houver qualquer linha: conferir cada `correlation_id` na Woovi. Só aplicar a 001400 depois de saber se algum foi pago; se foi, rodar a reconciliação logo depois, que registra o pagamento e manda duplicados para a fila de estorno                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 1c     | papéis fora do servidor com escrita em `pix_charges`                                                                 | antes da 001530 é esperado ver `authenticated`; **depois dela tem de voltar vazio** (a própria migração falha se sobrar alguém). Linha depois da 001530 = BLOQUEADOR                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 1d     | **todos** os Pix `paid` (suspeitos primeiro)                                                                         | até a 001530 qualquer membro podia inserir um Pix "pago" com dados inventados. Rode antes (para saber o tamanho) e **de novo logo depois de aplicar a 001530**: essa é a lista que vale, porque a partir dali ninguém mais forja e o que entra vem do webhook da Woovi. Conferir **cada** linha na Woovi pelo `correlation_id`; se a cobrança não existir lá ou o valor não bater, é fraude, e o plano que ela liberou tem de ser revisto à mão. A 001530 põe em quarentena (`ativacao_resultado = 'conferir_manual'`) todo Pix pago ainda não ativado, para nada ser liberado sozinho durante a conferência; um Pix **verdadeiro** em quarentena volta para a ativação automática com `update public.pix_charges set ativado_em = null, ativacao_resultado = null, ativa_ate = null where id = '<id conferido>' and ativacao_resultado = 'conferir_manual';` (a guarda impede mexer num Pix já ativado ou em outra fila) |
| 2 (R9) | lojas fora de `America/Sao_Paulo`                                                                                    | a migração 001480 segue e só avisa; confirmar o fuso real com cada loja, corrigir e reaplicar a migração (idempotente)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 4      | vínculos de grupo de cliente que misturam lojas                                                                      | **BLOQUEADOR** se houver linha: a 001850 para sem aplicar nada. Corrigir cada vínculo à mão (apagar ou regravar na loja certa) e repetir até vir vazio                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5      | políticas permissivas de escrita em `client_group_members`                                                           | antes da 001850, só `client_group_members shop members`; **outro nome = BLOQUEADOR** (a 001850 para): conferir a origem e remover antes. Depois dela, só as três `client_group_members gestao ...`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 7      | lojas com comanda fechada sem `closed_at` (20261124002160, 20261124002180)                                           | não bloqueia: os indicadores de Recebimentos e o total de Pagamentos dessas lojas ficam "Indisponível" até cada comanda receber a data real do fechamento, conferida com a dona                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Barreira contra Pix novo na janela:** a conferência do passo 1 é uma fotografia.
O código novo (desde 2026-11-27, só Stripe) não cria Pix pela Woovi. Pix novo só
pode nascer de uma instância da versão ANTIGA ainda no ar, e só se ela estiver com
`CHECKOUT_GATEWAY=woovi`. Para nenhum Pix nascer entre a fotografia e a 001400:
ou já esteja com a versão nova em todas as instâncias, ou deixe
`CHECKOUT_GATEWAY` diferente de `woovi` nas antigas (o padrão é `stripe`),
reinicie **todas** e espere 5 minutos, para as requisições em andamento
terminarem, antes do passo 1.
Imediatamente antes de aplicar a 001400, rode o script de novo: o passo 1 tem de
dar o mesmo resultado já conferido e o passo 1b (`ultimo_pix_criado`) tem de
continuar anterior à pausa. Se mudou, conferir os Pix novos antes de seguir.
Volte o valor depois do deploy.

Rede de segurança, se mesmo assim escapar algum: a 001400 mantém o Pix **mais
novo** pendente; um Pix antigo cancelado que tenha sido pago é aceito pelo
webhook (`cancelled → paid`), e pagamento duplicado do mesmo período vai para a
fila de estorno (`ativacao_resultado = 'duplicado_manual'`). Nenhum dinheiro fica
sem registro. (Evidência: `transicaoPermitida` e a ativação do Pix pago em
`src/lib/financeiro/billing.server.ts`.)

Aplique as migrações em horário de pouco movimento.
A reconciliação de Pix e o cuidado com `WOOVI_APP_ID` estão em
`docs/deploy/coolify-variaveis.md` (seção da Woovi).

## 2. Stripe (R7)

Sessões de checkout abertas pelo código antigo vencem sozinhas em até 24 h, e a
migração 001410 já impede a Woovi de reservar o meio antes de 24 h + 10 min dela.
**Não expire sessões em massa**: isso derruba pagamentos legítimos em andamento.
Expire só uma sessão identificada como obsoleta, por exemplo de uma loja que já
pagou o período por outro meio, depois de confirmar no painel da Stripe que ela
não foi paga.

**Limpeza da Woovi (20261124001600, aprovada pela dona em 2026-11-28):** apaga de
vez as colunas `woovi_*` de `tenant_payment_accounts` (os metadados vão para
`private.arquivo_woovi_conta_loja`; a chave Pix cifrada não é guardada).
Antes, confira no banco de produção (somente leitura):

```sql
select count(*) from public.tenant_payment_accounts
 where woovi_subaccount_id is not null or woovi_pix_key_encrypted is not null
    or woovi_pix_key_last4 is not null or woovi_status is distinct from 'NOT_CONFIGURED';
```

Se der 0, o push normal aplica a 001600 sozinho. Se der mais que 0, a SQL falha
fechada sem a aprovação na mesma sessão, e o push PARA nela, com as
migrações anteriores já aplicadas e a ordem dos arquivos preservada. Nesse
caso, em janela de manutenção, com o push parado na 001600 (etapa 3.3 de
`docs/deploy/roteiro-de-deploy.md`):

1. Numa sessão `psql` própria (que termina logo depois), rode
   `SET brizu.aprovacao_limpeza_woovi = 'aprovado-pela-dona';` e em seguida
   `\i supabase/migrations/20261124001600_brizu_limpa_woovi_conta_loja.sql`.
   O próprio arquivo roda numa transação; ou tudo é aplicado, ou nada.
2. Registre a versão: `supabase migration repair --status applied 20261124001600`.
3. Rode o push de novo, para as migrações seguintes.

Se o passo 2 for esquecido, o push seguinte tenta de novo, para na trava e não
apaga nada; uma segunda execução aprovada também não faz nada (já não há
colunas). Basta rodar o passo 2 e o push.

**Cobrança online do cliente final (B11):** os eventos no webhook da plataforma, o
Pix, a taxa, `NODE_ENV=production` e a conferência da varredura a cada minuto
estão em `docs/deploy/cobranca-cliente-final.md`.

## Travas de lançamento (abrir ao público só depois)

- **Política de Privacidade, parágrafo da denúncia de perfil** (1.206): é texto legal novo e precisa da
  aprovação da dona. Pode subir com o app; o lançamento espera o "aprovado".

## 3. Depois do deploy

- Rodar `docs/deploy/pos-voo-migracoes.sql`: no SQL Editor, um passo por vez;
  ou inteiro com
  `psql -v ON_ERROR_STOP=1 -f docs/deploy/pos-voo-migracoes.sql`, com a conexão em
  PGHOST/PGUSER/PGDATABASE e a senha no `~/.pgpass` (nunca a URL com senha na
  linha de comando)
  (os passos "trava" dão erro e o psql sai com código diferente de zero se algo
  estiver errado). Passo 1: a permissão do `is_super_admin` depois da 001690;
  qualquer `certo = false` é BLOQUEADOR, e a coluna `motivo` diz por quê.
- Antes do pós-voo, rodar `docs/deploy/indices-pos-deploy.sql` com
  `psql -v ON_ERROR_STOP=1 -f docs/deploy/indices-pos-deploy.sql` (sem `-1`: cada
  `CREATE INDEX CONCURRENTLY` roda fora de transação e não bloqueia a agenda). Só pelo psql:
  o SQL Editor do Supabase roda tudo em transação e o comando falha. O passo 2 do pós-voo confere que cada índice existe e
  está válido; índice inválido é BLOQUEADOR e a coluna `motivo` diz como refazer.
- `npm run test:e2e:api-autorizacao` só roda contra localhost; em produção,
  conferir à mão o login, a agenda e um agendamento público.
- Conferir no console do navegador se o aviso de `worker-src` (R8) aparece no
  build de produção.
