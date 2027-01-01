#!/bin/sh
# Prova da trava de scripts/e2e/remover-homologacao-experiencia.sql (D2 da loja vazia
# da D8: o token da execução saiu do nome e foi para o slug e o source_url):
#   1. com o token de OUTRA execução, recusa e não apaga nada (nem a loja vazia,
#      nem os acréscimos na loja da 15a, nem uma loja real chamada "Studio Exemplo
#      Vazio");
#   1b. com o token desta execução mas o slug de outra, recusa e não apaga;
#   2. com o token desta execução mas o source_url de outra, recusa e não apaga;
#   3. com o token desta execução, apaga a loja vazia, a conta e os acréscimos e
#      deixa intactas a loja da 15a, a loja real e uma loja com o slug e o
#      source_url de outra execução;
#   4. sem token (limpeza à mão), apaga só a loja vazia do ID fixo; a fixture recusa
#      loja vazia de outra execução no banco;
#   5. a conta da dona sem a loja: com token recusa, sem token sai (5b: o mesmo
#      com só uma conta do PH-10);
#   6. a conta da dona como membro de outra loja: recusa, com e sem token;
#   7. a conta da dona como cliente de outra loja (clients.user_id é ON DELETE SET
#      NULL): recusa, e o vínculo continua;
#   8. as contas do PH-10 (tests/e2e/fixtures/homologacao-papeis.sql, aplicada no
#      preparo e removida no caso 3): o profissional da 15a como membro de outra
#      loja e o cliente da 15a como cliente dela (clients.auth_user_id, SET NULL):
#      recusa com e sem token, e o vínculo fica.
# Rodar: pelo test-db-local, no ensaio descartável (sh scripts/db/ensaio-descartavel.sh
# remover-homologacao-experiencia). Grava de verdade: recusa alvo que não seja descartável.
set -eu
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/../.."
# Grava e apaga pelos IDs fixos: só em alvo DESCARTÁVEL, pela guarda comum
# (scripts/db/alvo-do-banco.sh), com o token obrigatório. No CI, as variáveis do
# runner E, no próprio banco, a marca desta execução (app.ci_execucao, a mesma de
# BRIZU_CI_EXECUCAO); no PC, o nome sorteado pelo scripts/db/ensaio-descartavel.sh
# e o rótulo brizu.ensaio igual ao BRIZU_ENSAIO_TOKEN. Vale para o --limpar também.
. scripts/db/alvo-do-banco.sh
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT" com-token
T1=a1a1a1a1a1a1
T2=b2b2b2b2b2b2
VAZIA=e5d00000-0000-4000-8000-0000000000a0
DONA=e5d00000-0000-4000-8000-0000000000d1
LOJA15A=e5c00000-0000-4000-8000-0000000000a0
REAL=e5d0ff00-0000-4000-8000-0000000000a9
OUTRA=e5d0ff00-0000-4000-8000-0000000000aa
DONO_REAL=e5d0ff00-0000-4000-8000-0000000000d9
CLI=e5d0ff00-0000-4000-8000-0000000000c9
PROF15A=e5d00000-0000-4000-8000-0000000000d4
CLI15A=e5d00000-0000-4000-8000-0000000000d5
CONTAS_PH10="'e5d00000-0000-4000-8000-0000000000d2', 'e5d00000-0000-4000-8000-0000000000d3', '$PROF15A', '$CLI15A'"

psql_db() { docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

# os aceites da dona das lojas de prova: só aqui, em banco descartável
apagar_aceites_da_prova() {
  psql_db <<SQL >/dev/null
BEGIN;
ALTER TABLE private.brizu_termos_aceites DISABLE TRIGGER brizu_termos_nao_mudam;
DELETE FROM private.brizu_termos_aceites WHERE user_id = '$DONO_REAL';
ALTER TABLE private.brizu_termos_aceites ENABLE TRIGGER brizu_termos_nao_mudam;
COMMIT;
SQL
}
# as lojas de prova (a real e a de outra execução) e a dona delas; IDs fixos só
# apagam o que é da prova: loja de outro dono, ou conta de outro e-mail, aborta
apagar_provas() {
  C=$(psql_db -c "SELECT count(*) FROM public.shops
                   WHERE id IN ('$REAL', '$OUTRA') AND owner_id IS DISTINCT FROM '$DONO_REAL'")
  C2=$(psql_db -c "SELECT count(*) FROM auth.users
                    WHERE id = '$DONO_REAL' AND email IS DISTINCT FROM 'prova-remover-d8-real@exemplo.test'")
  [ "$C" = "0" ] && [ "$C2" = "0" ] \
    || { echo "FALHOU: há loja ou conta alheia com os IDs da prova; nada foi apagado"; return 1; }
  apagar_aceites_da_prova
  psql_db <<SQL >/dev/null
DELETE FROM public.shop_members WHERE shop_id IN ('$REAL', '$OUTRA');
DELETE FROM public.clients WHERE shop_id IN ('$REAL', '$OUTRA');
DELETE FROM public.shops WHERE id IN ('$REAL', '$OUTRA');
DELETE FROM auth.users WHERE id = '$DONO_REAL';
SQL
}
# as provas primeiro (um vínculo da dona com a loja real faria a remoção recusar),
# depois a D8 e a 15a sem token (a limpeza à mão)
# com "estrito" (o --limpar), qualquer falha reprova; no trap, é o melhor possível
limpar() {
  if [ "${1:-}" = estrito ]; then
    apagar_provas \
      && psql_db < scripts/e2e/remover-homologacao-experiencia.sql >/dev/null \
      && psql_db < scripts/e2e/remover-homologacao-capturas.sql >/dev/null
    return
  fi
  apagar_provas || true
  psql_db < scripts/e2e/remover-homologacao-experiencia.sql >/dev/null 2>&1 || true
  psql_db < scripts/e2e/remover-homologacao-capturas.sql >/dev/null 2>&1 || true
}
# nada desta prova nem das fixtures no banco (0 = limpo): lojas, contas e as
# linhas dessas lojas em toda tabela de public e private com shop_id ou tenant_id
sobras() {
  psql_db <<SQL
SELECT (SELECT count(*) FROM public.shops WHERE id IN ('$VAZIA', '$LOJA15A', '$REAL', '$OUTRA'))
    + (SELECT count(*) FROM auth.users WHERE id IN ('$DONA', '$DONO_REAL', $CONTAS_PH10,
                                                    'e5c00000-0000-4000-8000-0000000000d1',
                                                    'e5c00000-0000-4000-8000-0000000000d2'))
    + (SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(
             format('SELECT count(*) AS c FROM %I.%I WHERE %I = ANY (%L::uuid[])',
                    c.table_schema, c.table_name, c.column_name, '{$VAZIA,$LOJA15A,$REAL,$OUTRA}'),
             false, true, '')))[1]::text::bigint), 0)
         FROM information_schema.columns c
         JOIN information_schema.tables tb
           ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
        WHERE c.table_schema IN ('public', 'private') AND tb.table_type = 'BASE TABLE'
          AND c.column_name IN ('shop_id', 'tenant_id') AND c.data_type = 'uuid');
SQL
}
if [ "${1:-}" = "--limpar" ]; then
  limpar estrito || { echo "FALHOU: a limpeza não terminou (remoção recusada ou com erro)"; exit 1; }
  S=$(sobras) || { echo "FALHOU: a limpeza não conseguiu conferir o banco"; exit 1; }
  [ "$S" = "0" ] || { echo "FALHOU: a limpeza deixou $S registro(s) da prova no banco"; exit 1; }
  echo "limpo: remover da D8 (loja vazia, loja da 15a e lojas de prova)"; exit 0
fi
trap limpar EXIT

aplicar_capturas() {
  { printf "\\set e2e_token '%s'\n" "$1"
    cat tests/e2e/fixtures/login-por-senha.sql tests/e2e/fixtures/homologacao-capturas.sql
  } | psql_db >/dev/null
}
aplicar_d8() {
  { printf "\\set e2e_token '%s'\n" "$1"
    cat tests/e2e/fixtures/login-por-senha.sql tests/e2e/fixtures/homologacao-experiencia.sql
  } | psql_db >/dev/null
}
aplicar_ph10() {
  { printf "\\set e2e_token '%s'\n" "$1"
    cat tests/e2e/fixtures/login-por-senha.sql tests/e2e/fixtures/homologacao-papeis.sql
  } | psql_db >/dev/null
}
contas_ph10() { psql_db -c "SELECT count(*) FROM auth.users WHERE id IN ($CONTAS_PH10)"; }
remover() { # $1 = token ('' = sem token)
  if [ -n "$1" ]; then
    { printf "\\set e2e_dono '%s'\n" "$1"; cat scripts/e2e/remover-homologacao-experiencia.sql; } | psql_db 2>&1
  else
    psql_db < scripts/e2e/remover-homologacao-experiencia.sql 2>&1
  fi
}
# loja vazia, real, outra, conta da dona, loja da 15a, acréscimos da D8 na 15a
contar() {
  psql_db -c "SELECT (SELECT count(*) FROM public.shops WHERE id = '$VAZIA') || ' '
    || (SELECT count(*) FROM public.shops WHERE id = '$REAL') || ' '
    || (SELECT count(*) FROM public.shops WHERE id = '$OUTRA') || ' '
    || (SELECT count(*) FROM auth.users WHERE id = '$DONA') || ' '
    || (SELECT count(*) FROM public.shops WHERE id = '$LOJA15A') || ' '
    || (SELECT sign(count(*)) FROM public.clients
         WHERE shop_id = '$LOJA15A' AND id::text LIKE 'e5d00000-0000-4000-8000-%')"
}
falhou() { echo "FALHOU: $1"; [ -n "${2:-}" ] && echo "$2" | tail -5; exit 1; }
# quantas linhas das lojas $1 (IDs separados por vírgula) há em toda tabela de public
# e private com shop_id ou tenant_id; com $2, só as de id começando por esse prefixo
linhas() {
  psql_db <<SQL
SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(
         format('SELECT count(*) AS c FROM %I.%I WHERE %I = ANY (%L::uuid[])%s',
                c.table_schema, c.table_name, c.column_name, '{$1}',
                CASE WHEN '${2:-}' = '' THEN ''
                     WHEN EXISTS (SELECT 1 FROM information_schema.columns i
                                   WHERE i.table_schema = c.table_schema
                                     AND i.table_name = c.table_name AND i.column_name = 'id')
                       THEN format(' AND id::text LIKE %L', '${2:-}' || '%')
                     ELSE ' AND false' END),
         false, true, '')))[1]::text::bigint), 0)
  FROM information_schema.columns c
  JOIN information_schema.tables tb
    ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
 WHERE c.table_schema IN ('public', 'private') AND tb.table_type = 'BASE TABLE'
   AND c.column_name IN ('shop_id', 'tenant_id') AND c.data_type = 'uuid';
SQL
}

limpar
aplicar_capturas "$T1"
aplicar_d8 "$T1"
aplicar_ph10 "$T1"
[ "$(contas_ph10)" = "4" ] || falhou "preparo: a fixture do PH-10 não criou as quatro contas"
psql_db <<SQL >/dev/null
INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
VALUES ('$DONO_REAL', 'prova-remover-d8-real@exemplo.test', 'authenticated', 'authenticated',
        '00000000-0000-0000-0000-000000000000', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, business_type, city, state)
VALUES (ARRAY['barbearia'], '$REAL', '$DONO_REAL', 'Studio Exemplo Vazio', 'prova-remover-studio-real', 'barbearia',
        'Brasília', 'DF'),
       (ARRAY['barbearia'], '$OUTRA', '$DONO_REAL', 'Studio Exemplo Vazio', 'e2e-homologacao-vazia-$T2', 'barbearia',
        'Brasília', 'DF');
UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/vazia/$T2' WHERE id = '$OUTRA';
SQL
[ "$(contar)" = "1 1 1 1 1 1" ] || falhou "preparo: esperava '1 1 1 1 1 1', veio '$(contar)'"
echo "ok: preparo (D8, PH-10 e 15a de $T1, loja real e loja vazia de outra execução)"

# quem entrou na homologação já aceitou os termos (pela conta e pela loja), e a loja real também
psql_db -c "INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela)
  VALUES ('$DONA', 1, NULL, 'primeira_entrada'),
         ('$DONA', 1, '$VAZIA', 'primeira_entrada'),
         ('$DONO_REAL', 1, '$REAL', 'primeira_entrada')" >/dev/null
# aceites da homologação e da loja real, e se a trava deles está ligada
aceites() {
  psql_db -c "SELECT (SELECT count(*) FROM private.brizu_termos_aceites WHERE user_id = '$DONA') || ' '
    || (SELECT count(*) FROM private.brizu_termos_aceites WHERE shop_id = '$REAL') || ' '
    || (SELECT tgenabled::text FROM pg_trigger WHERE tgname = 'brizu_termos_nao_mudam'
         AND tgrelid = 'private.brizu_termos_aceites'::regclass)"
}
[ "$(aceites)" = "2 1 O" ] || falhou "preparo dos aceites: esperava '2 1 O', veio '$(aceites)'"

# 1. token de outra execução: recusa, nada sai
R=$(remover "$T2" || true)
echo "$R" | grep -q "são de outra execução" || falhou "token de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 1 1 1" ] || falhou "token de outra execução apagou algo: '$(contar)'"
[ "$(aceites)" = "2 1 O" ] || falhou "token de outra execução mexeu nos aceites: '$(aceites)'"
echo "ok: token de outra execução recusado, nada apagado"

# 1b. só o slug da loja vazia é de outra execução: recusa, nada sai
psql_db -c "UPDATE public.shops SET slug = 'e2e-homologacao-vazia-c3c3c3c3c3c3' WHERE id = '$VAZIA'" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "são de outra execução" || falhou "slug de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 1 1 1" ] || falhou "slug de outra execução deixou apagar: '$(contar)'"
psql_db -c "UPDATE public.shops SET slug = 'e2e-homologacao-vazia-$T1' WHERE id = '$VAZIA'" >/dev/null
echo "ok: slug de outra execução recusado, nada apagado"

# 2. só o source_url da loja vazia não é exatamente o dela (o token certo seguido de
#    sufixo: um LIKE com prefixo aceitaria): recusa, nada sai
psql_db -c "UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/vazia/$T1-x' WHERE id = '$VAZIA'" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "são de outra execução" || falhou "source_url de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 1 1 1" ] || falhou "source_url de outra execução deixou apagar: '$(contar)'"
psql_db -c "UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/vazia/$T1' WHERE id = '$VAZIA'" >/dev/null
echo "ok: source_url de outra execução recusado, nada apagado"

# 3. token desta execução: a loja vazia, a conta e os acréscimos saem; o resto fica
R=$(remover "$T1") || falhou "a remoção desta execução falhou" "$R"
echo "$R" | grep -q "dados da D8 removidos" || falhou "sem a linha de sucesso" "$R"
[ "$(contar)" = "0 1 1 0 1 0" ] || falhou "esperava '0 1 1 0 1 0' (15a, real e outra intactas), veio '$(contar)'"
[ "$(psql_db -c "SELECT name || '|' || coalesce(source_url, '-') FROM public.shops WHERE id = '$REAL'")" = "Studio Exemplo Vazio|-" ] \
  || falhou "a loja real mudou"
[ "$(contas_ph10)" = "0" ] || falhou "as contas do PH-10 não saíram com o token desta execução"
# nada da loja vazia nem dos acréscimos (D8 e PH-10) na 15a, contado aqui, antes de
# qualquer remoção da 15a inteira
[ "$(linhas "$VAZIA")" = "0" ] || falhou "sobraram linhas da loja vazia"
[ "$(linhas "$LOJA15A" "e5d00000-0000-4000-8000-")" = "0" ] || falhou "sobraram acréscimos da D8/PH-10 na 15a"
[ "$(linhas "$LOJA15A")" -gt 0 ] || falhou "a loja da 15a perdeu as linhas dela"
# apagar a conta do cliente ligado a um cadastro abre pedido LGPD e grava auditoria
# (gatilho brizu_lgpd_pedidos_ao_excluir_conta): o remover desliga antes, e nada disso fica
[ "$(psql_db -c "SELECT count(*) FROM public.platform_audit_log WHERE target_user_id IN ($CONTAS_PH10, '$DONA')")" = "0" ] \
  || falhou "a remoção deixou auditoria de exclusão das contas da D8/PH-10"
[ "$(psql_db -c "SELECT count(*) FROM public.lgpd_pedidos_titular WHERE shop_id = '$LOJA15A'")" = "0" ] \
  || falhou "a remoção abriu pedido LGPD na loja da 15a"
[ "$(psql_db -c "SELECT count(*) FROM public.comandas WHERE shop_id = '$LOJA15A' AND id::text LIKE 'e5d00000-%'")" = "0" ] \
  || falhou "a comanda do PH-10 ficou na 15a"
echo "ok: token desta execução apaga só a loja vazia, as contas (D8 e PH-10) e os acréscimos"
[ "$(aceites)" = "0 1 O" ] || falhou "aceites: esperava '0 1 O' (só os da homologação saem, trava ligada), veio '$(aceites)'"
R=$(psql_db -c "DELETE FROM private.brizu_termos_aceites WHERE shop_id = '$REAL'" 2>&1 || true)
echo "$R" | grep -q "aceites não mudam" || falhou "o aceite da loja real pôde ser apagado" "$R"
echo "ok: a homologação que já aceitou os termos sai inteira; o aceite da loja real fica e continua travado"

# 4. sem token: só a loja vazia do ID fixo sai
aplicar_d8 "$T1" 2>/dev/null && falhou "a fixture aceitou rodar com loja vazia de outra execução no banco"
psql_db -c "DELETE FROM public.shops WHERE id = '$OUTRA'" >/dev/null
aplicar_d8 "$T1"
# antes, com a loja no banco: o aceite de quem não é da fixture faz recusar, e nada sai
aceite_alheio_recusa() {
  ANTES=$(contar)
  psql_db -c "INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela)
    VALUES ('$DONO_REAL', 1, '$VAZIA', 'primeira_entrada')" >/dev/null
  R=$(remover "" || true)
  echo "$R" | grep -q "não saíram em 8 passadas" || falhou "aceite de quem não é da fixture não foi recusado" "$R"
  [ "$(psql_db -c "SELECT count(*) FROM private.brizu_termos_aceites WHERE shop_id = '$VAZIA'")" = "1" ] \
    || falhou "o aceite de quem não é da fixture saiu"
  [ "$(contar)" = "$ANTES" ] || falhou "aceite de quem não é da fixture: algo saiu: '$ANTES' -> '$(contar)'"
  apagar_aceites_da_prova
}
[ "$(contar)" = "1 1 0 1 1 1" ] || falhou "preparo do caso 4: esperava '1 1 0 1 1 1', veio '$(contar)'"
aceite_alheio_recusa
R=$(remover "") || falhou "a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0 1 0" ] || falhou "sem token: esperava '0 1 0 0 1 0', veio '$(contar)'"
echo "ok: sem token, só a loja vazia do ID fixo sai; a fixture recusa loja vazia de outra execução"

# 4b. o mesmo sem a loja no banco
aceite_alheio_recusa
echo "ok: aceite de quem não é da fixture faz recusar e fica, com e sem a loja no banco"

# 5. a conta da dona sem a loja: com token recusa; sem token sai
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
  VALUES ('$DONA', 'e2e-homolog-vazia@example.test', 'authenticated', 'authenticated',
          '00000000-0000-0000-0000-000000000000', now())" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "há a conta da D8 sem a loja vazia" || falhou "sem a loja, o token não foi recusado" "$R"
[ "$(contar)" = "0 1 0 1 1 0" ] || falhou "sem a loja, com token: algo saiu: '$(contar)'"
R=$(remover "") || falhou "sem a loja, a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0 1 0" ] || falhou "sem a loja: esperava '0 1 0 0 1 0', veio '$(contar)'"
echo "ok: sem a loja, com token recusa; sem token a conta sai e a loja real fica"

# 5b. só uma conta do PH-10 (o cliente da loja vazia, sem vínculo nenhum) e nem a loja
#     nem a dona: com token recusa (a guarda vale para as cinco contas, não só para a
#     dona); sem token sai
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
  VALUES ('e5d00000-0000-4000-8000-0000000000d3', 'e2e-homolog-cliente-vazio@example.test',
          'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now())" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "há a conta da D8 sem a loja vazia" \
  || falhou "conta do PH-10 sem a loja: o token não foi recusado" "$R"
[ "$(contas_ph10)" = "1" ] || falhou "conta do PH-10 sem a loja, com token: a conta saiu"
R=$(remover "") || falhou "conta do PH-10 sem a loja: a limpeza sem token falhou" "$R"
[ "$(contas_ph10)" = "0" ] || falhou "conta do PH-10 sem a loja: a limpeza sem token não a tirou"
[ "$(contar)" = "0 1 0 0 1 0" ] || falhou "conta do PH-10 sem a loja: esperava '0 1 0 0 1 0', veio '$(contar)'"
echo "ok: só uma conta do PH-10 sem a loja: com token recusa; sem token sai"

# 6. e 7. a conta da dona ligada à loja real (membro; cliente): recusa e o vínculo fica
for caso in membro cliente; do
  psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
    VALUES ('$DONA', 'e2e-homolog-vazia@example.test', 'authenticated', 'authenticated',
            '00000000-0000-0000-0000-000000000000', now())" >/dev/null
  if [ "$caso" = membro ]; then
    psql_db -c "INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$REAL', '$DONA', 'reception')" >/dev/null
    VINCULO="SELECT count(*) FROM public.shop_members WHERE shop_id = '$REAL' AND user_id = '$DONA'"
  else
    psql_db -c "INSERT INTO public.clients (id, shop_id, name, phone, user_id)
      VALUES ('$CLI', '$REAL', 'Cliente Prova', '61900000299', '$DONA')" >/dev/null
    VINCULO="SELECT count(*) FROM public.clients WHERE id = '$CLI' AND user_id = '$DONA'"
  fi
  for tok in "$T1" ""; do
    R=$(remover "$tok" || true)
    echo "$R" | grep -q "há dado fora da D8" || falhou "$caso da loja real não foi recusado (token '$tok')" "$R"
    [ "$(psql_db -c "$VINCULO")" = "1" ] || falhou "o vínculo de $caso com a loja real foi desfeito (token '$tok')"
    [ "$(contar)" = "0 1 0 1 1 0" ] || falhou "$caso da loja real: algo saiu (token '$tok'): '$(contar)'"
  done
  psql_db -c "DELETE FROM public.shop_members WHERE shop_id = '$REAL';
    DELETE FROM public.clients WHERE id = '$CLI';
    DELETE FROM auth.users WHERE id = '$DONA'" >/dev/null
done
echo "ok: a conta da dona como membro ou cliente de outra loja: recusa com e sem token, e o vínculo fica"

# 8. as contas do PH-10 ligadas à loja real: recusa com e sem token, e o vínculo fica
for caso in membro cliente; do
  if [ "$caso" = membro ]; then
    CONTA=$PROF15A; EMAIL=e2e-homolog-prof@example.test
  else
    CONTA=$CLI15A; EMAIL=e2e-homolog-cliente@example.test
  fi
  psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
    VALUES ('$CONTA', '$EMAIL', 'authenticated', 'authenticated',
            '00000000-0000-0000-0000-000000000000', now())" >/dev/null
  if [ "$caso" = membro ]; then
    psql_db -c "INSERT INTO public.shop_members (shop_id, user_id, role) VALUES ('$REAL', '$CONTA', 'reception')" >/dev/null
    VINCULO="SELECT count(*) FROM public.shop_members WHERE shop_id = '$REAL' AND user_id = '$CONTA'"
  else
    psql_db -c "INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
      VALUES ('$CLI', '$REAL', 'Cliente Prova', '61900000299', '$CONTA')" >/dev/null
    VINCULO="SELECT count(*) FROM public.clients WHERE id = '$CLI' AND auth_user_id = '$CONTA'"
  fi
  for tok in "$T1" ""; do
    R=$(remover "$tok" || true)
    echo "$R" | grep -q "há dado fora da D8" || falhou "conta do PH-10 ($caso da loja real) não foi recusada (token '$tok')" "$R"
    [ "$(psql_db -c "$VINCULO")" = "1" ] || falhou "o vínculo da conta do PH-10 ($caso) com a loja real foi desfeito (token '$tok')"
  done
  psql_db -c "DELETE FROM public.shop_members WHERE shop_id = '$REAL';
    DELETE FROM public.clients WHERE id = '$CLI';
    DELETE FROM auth.users WHERE id = '$CONTA'" >/dev/null
done
echo "ok: as contas do PH-10 ligadas a outra loja: recusa com e sem token, e o vínculo fica"

apagar_provas
{ printf "\\set e2e_dono '%s'\n" "$T1"; cat scripts/e2e/remover-homologacao-capturas.sql; } | psql_db >/dev/null 2>&1 \
  || falhou "a remoção da 15a de $T1 no fim falhou"
trap - EXIT
echo "ok: remover da D8 só apaga a loja vazia desta execução"
