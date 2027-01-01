#!/bin/sh
# Prova da trava de scripts/e2e/remover-homologacao-capturas.sql (D2 do PH-18: o
# token da execução saiu do nome da loja e foi para o slug e o source_url):
#   1. com o token de OUTRA execução, recusa e não apaga nada (nem a loja das
#      capturas, nem uma loja real chamada "Barbearia Exemplo");
#   1b. com o token desta execução mas o slug de outra, recusa e não apaga;
#   2. com o token desta execução mas o source_url de outra, recusa e não apaga;
#   3. com o token desta execução, apaga a loja das capturas e as duas contas e
#      deixa intactas a loja real "Barbearia Exemplo" (sem source_url) e uma loja
#      com o source_url e o slug de outra execução;
#   4. sem token (limpeza à mão), apaga só a loja do ID fixo, mais nada;
#   5. sem a loja, as contas da fixture (sobra): com token recusa, sem token saem;
#   6. conta da fixture ligada a outra loja: recusa, com e sem token, e nada sai;
#   7. conta da fixture como cliente de outra loja: recusa e o vínculo continua
#      (clients.user_id é ON DELETE SET NULL).
# Rodar: pelo test-db-local, no ensaio descartável (sh scripts/db/ensaio-descartavel.sh
# remover-homologacao-capturas). Grava de verdade: recusa alvo que não seja descartável.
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
LOJA=e5c00000-0000-4000-8000-0000000000a0
REAL=e5c0ff00-0000-4000-8000-0000000000a9
OUTRA=e5c0ff00-0000-4000-8000-0000000000aa
DONO_REAL=e5c0ff00-0000-4000-8000-0000000000d9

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
# as lojas de prova (a real e a de outra execução) e a dona delas
apagar_provas() {
  # IDs fixos só apagam o que é da prova: loja de outro dono, ou conta de outro
  # e-mail, com esses IDs aborta a limpeza
  C=$(psql_db -c "SELECT count(*) FROM public.shops
                   WHERE id IN ('$REAL', '$OUTRA') AND owner_id IS DISTINCT FROM '$DONO_REAL'")
  C2=$(psql_db -c "SELECT count(*) FROM auth.users
                    WHERE id = '$DONO_REAL' AND email IS DISTINCT FROM 'prova-remover-real@exemplo.test'")
  [ "$C" = "0" ] && [ "$C2" = "0" ] \
    || { echo "FALHOU: há loja ou conta alheia com os IDs da prova; nada foi apagado"; return 1; }
  apagar_aceites_da_prova
  psql_db <<SQL >/dev/null
DELETE FROM public.shop_members WHERE shop_id IN ('$REAL', '$OUTRA');
DELETE FROM public.professionals WHERE shop_id IN ('$REAL', '$OUTRA');
DELETE FROM public.clients WHERE shop_id IN ('$REAL', '$OUTRA');
DELETE FROM public.shops WHERE id IN ('$REAL', '$OUTRA');
DELETE FROM auth.users WHERE id = '$DONO_REAL';
SQL
}
# as provas primeiro (um vínculo de conta da fixture com a loja real faria a
# remoção recusar), depois a loja das capturas sem token (a limpeza à mão)
# com "estrito" (o --limpar), qualquer falha reprova; no trap, é o melhor possível
limpar() {
  if [ "${1:-}" = estrito ]; then
    apagar_provas && psql_db < scripts/e2e/remover-homologacao-capturas.sql >/dev/null
    return
  fi
  apagar_provas || true
  psql_db < scripts/e2e/remover-homologacao-capturas.sql >/dev/null 2>&1 || true
}
# nada desta prova nem da fixture no banco (0 = limpo): lojas, contas e as linhas
# dessas lojas em toda tabela de public e private com shop_id ou tenant_id
sobras() {
  psql_db <<SQL
SELECT (SELECT count(*) FROM public.shops WHERE id IN ('$LOJA', '$REAL', '$OUTRA'))
    + (SELECT count(*) FROM auth.users WHERE id IN ('$DONO_REAL', 'e5c00000-0000-4000-8000-0000000000d1',
                                                    'e5c00000-0000-4000-8000-0000000000d2'))
    + (SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(
             format('SELECT count(*) AS c FROM %I.%I WHERE %I = ANY (%L::uuid[])',
                    c.table_schema, c.table_name, c.column_name, '{$LOJA,$REAL,$OUTRA}'),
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
  echo "limpo: remover das capturas (loja das capturas e lojas de prova)"; exit 0
fi
trap limpar EXIT

aplicar_fixture() {
  { printf "\\set e2e_token '%s'\n" "$1"
    cat tests/e2e/fixtures/login-por-senha.sql tests/e2e/fixtures/homologacao-capturas.sql
  } | psql_db >/dev/null
}
remover() { # $1 = token ('' = sem token)
  if [ -n "$1" ]; then
    { printf "\\set e2e_dono '%s'\n" "$1"; cat scripts/e2e/remover-homologacao-capturas.sql; } | psql_db 2>&1
  else
    psql_db < scripts/e2e/remover-homologacao-capturas.sql 2>&1
  fi
}
contar() { # quantas das lojas e contas existem: capturas, real, outra, contas das capturas
  psql_db -c "SELECT (SELECT count(*) FROM public.shops WHERE id = '$LOJA') || ' '
    || (SELECT count(*) FROM public.shops WHERE id = '$REAL') || ' '
    || (SELECT count(*) FROM public.shops WHERE id = '$OUTRA') || ' '
    || (SELECT count(*) FROM auth.users WHERE id IN ('e5c00000-0000-4000-8000-0000000000d1',
                                                    'e5c00000-0000-4000-8000-0000000000d2'))"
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
aplicar_fixture "$T1"
# a loja real (nome igual, sem source_url, outra dona) e uma loja com o slug e o
# source_url de outra execução, criadas DEPOIS da fixture (ela recusaria a segunda)
psql_db <<SQL >/dev/null
INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
VALUES ('$DONO_REAL', 'prova-remover-real@exemplo.test', 'authenticated', 'authenticated',
        '00000000-0000-0000-0000-000000000000', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug, business_type, city, state)
VALUES (ARRAY['barbearia'], '$REAL', '$DONO_REAL', 'Barbearia Exemplo', 'prova-remover-barbearia-real', 'barbearia',
        'Brasília', 'DF'),
       (ARRAY['barbearia'], '$OUTRA', '$DONO_REAL', 'Barbearia Exemplo', 'e2e-homologacao-capturas-$T2', 'barbearia',
        'Brasília', 'DF');
UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/capturas/$T2' WHERE id = '$OUTRA';
SQL
[ "$(contar)" = "1 1 1 2" ] || falhou "preparo: esperava '1 1 1 2', veio '$(contar)'"
echo "ok: preparo (capturas de $T1, loja real e loja de outra execução)"

# quem entrou na homologação já aceitou os termos (pela conta e pela loja), e a loja real também
psql_db -c "INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela)
  VALUES ('e5c00000-0000-4000-8000-0000000000d1', 1, NULL, 'primeira_entrada'),
         ('e5c00000-0000-4000-8000-0000000000d1', 1, '$LOJA', 'primeira_entrada'),
         ('$DONO_REAL', 1, '$REAL', 'primeira_entrada')" >/dev/null
# aceites da homologação e da loja real, e se a trava deles está ligada
aceites() {
  psql_db -c "SELECT (SELECT count(*) FROM private.brizu_termos_aceites WHERE user_id = 'e5c00000-0000-4000-8000-0000000000d1') || ' '
    || (SELECT count(*) FROM private.brizu_termos_aceites WHERE shop_id = '$REAL') || ' '
    || (SELECT tgenabled::text FROM pg_trigger WHERE tgname = 'brizu_termos_nao_mudam'
         AND tgrelid = 'private.brizu_termos_aceites'::regclass)"
}
[ "$(aceites)" = "2 1 O" ] || falhou "preparo dos aceites: esperava '2 1 O', veio '$(aceites)'"

# 1. token de outra execução: recusa, nada sai
R=$(remover "$T2" || true)
echo "$R" | grep -q "são de outra execução" || falhou "token de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 2" ] || falhou "token de outra execução apagou algo: '$(contar)'"
[ "$(aceites)" = "2 1 O" ] || falhou "token de outra execução mexeu nos aceites: '$(aceites)'"
echo "ok: token de outra execução recusado, nada apagado"

# 1b. só o slug é de outra execução (o source_url é desta): recusa, nada sai
psql_db -c "UPDATE public.shops SET slug = 'e2e-homologacao-capturas-c3c3c3c3c3c3' WHERE id = '$LOJA'" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "são de outra execução" || falhou "slug de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 2" ] || falhou "slug de outra execução deixou apagar: '$(contar)'"
psql_db -c "UPDATE public.shops SET slug = 'e2e-homologacao-capturas-$T1' WHERE id = '$LOJA'" >/dev/null
echo "ok: slug de outra execução recusado, nada apagado"

# 2. token desta execução, mas o source_url da loja não é exatamente o dela (o token
#    certo seguido de sufixo: um LIKE com prefixo aceitaria): recusa, nada sai
psql_db -c "UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/capturas/$T1-x' WHERE id = '$LOJA'" >/dev/null
R=$(remover "$T1" || true)
echo "$R" | grep -q "são de outra execução" || falhou "source_url de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 2" ] || falhou "source_url de outra execução deixou apagar: '$(contar)'"
psql_db -c "UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/capturas/$T1' WHERE id = '$LOJA'" >/dev/null
echo "ok: source_url de outra execução recusado, nada apagado"

# 3. token desta execução: só a loja das capturas e as contas dela saem
R=$(remover "$T1") || falhou "a remoção desta execução falhou" "$R"
echo "$R" | grep -q "dados das capturas da homologação removidos" || falhou "sem a linha de sucesso" "$R"
[ "$(contar)" = "0 1 1 0" ] || falhou "esperava '0 1 1 0' (real e outra intactas), veio '$(contar)'"
[ "$(psql_db -c "SELECT name || '|' || coalesce(source_url, '-') FROM public.shops WHERE id = '$REAL'")" = "Barbearia Exemplo|-" ] \
  || falhou "a loja real mudou"
[ "$(linhas "$LOJA")" = "0" ] || falhou "sobraram $(linhas "$LOJA") linha(s) da loja das capturas"
echo "ok: token desta execução apaga só a loja das capturas; a real e a de outra execução ficam"
[ "$(aceites)" = "0 1 O" ] || falhou "aceites: esperava '0 1 O' (só os da homologação saem, trava ligada), veio '$(aceites)'"
R=$(psql_db -c "DELETE FROM private.brizu_termos_aceites WHERE shop_id = '$REAL'" 2>&1 || true)
echo "$R" | grep -q "aceites não mudam" || falhou "o aceite da loja real pôde ser apagado" "$R"
echo "ok: a homologação que já aceitou os termos sai inteira; o aceite da loja real fica e continua travado"

# 4. sem token: só a loja do ID fixo sai
aplicar_fixture "$T1" 2>/dev/null && falhou "a fixture aceitou rodar com loja de capturas de outra execução no banco"
psql_db -c "DELETE FROM public.shops WHERE id = '$OUTRA'" >/dev/null
aplicar_fixture "$T1"
# antes, com a loja no banco: o aceite de quem não é da fixture faz recusar, e nada sai
aceite_alheio_recusa() {
  ANTES=$(contar)
  psql_db -c "INSERT INTO private.brizu_termos_aceites (user_id, versao, shop_id, tela)
    VALUES ('$DONO_REAL', 1, '$LOJA', 'primeira_entrada')" >/dev/null
  R=$(remover "" || true)
  echo "$R" | grep -q "não saíram em 8 passadas" || falhou "aceite de quem não é da fixture não foi recusado" "$R"
  [ "$(psql_db -c "SELECT count(*) FROM private.brizu_termos_aceites WHERE shop_id = '$LOJA'")" = "1" ] \
    || falhou "o aceite de quem não é da fixture saiu"
  [ "$(contar)" = "$ANTES" ] || falhou "aceite de quem não é da fixture: algo saiu: '$ANTES' -> '$(contar)'"
  apagar_aceites_da_prova
}
[ "$(contar)" = "1 1 0 2" ] || falhou "preparo do caso 4: esperava '1 1 0 2', veio '$(contar)'"
aceite_alheio_recusa
R=$(remover "") || falhou "a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0" ] || falhou "sem token: esperava '0 1 0 0', veio '$(contar)'"
echo "ok: sem token, só a loja do ID fixo sai; a fixture recusa loja de capturas de outra execução"

# 4b. o mesmo sem a loja no banco
aceite_alheio_recusa
echo "ok: aceite de quem não é da fixture faz recusar e fica, com e sem a loja no banco"

# 5. sem a loja, as contas da fixture (sobra): com o token, recusa (não há como
# provar que são desta execução); sem o token, saem; a loja real fica
CONTAS="('e5c00000-0000-4000-8000-0000000000d1', 'e2e-homolog-dona@exemplo.test'),
        ('e5c00000-0000-4000-8000-0000000000d2', 'e2e-homolog-recepcao@exemplo.test')"
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()
    FROM (VALUES $CONTAS) v(id, email)" >/dev/null
[ "$(contar)" = "0 1 0 2" ] || falhou "preparo do caso 5: esperava '0 1 0 2', veio '$(contar)'"
R=$(remover "$T1" || true)
echo "$R" | grep -q "há contas das capturas sem a loja" || falhou "sem a loja, o token não foi recusado" "$R"
[ "$(contar)" = "0 1 0 2" ] || falhou "sem a loja, com token: algo saiu: '$(contar)'"
R=$(remover "") || falhou "sem a loja, a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0" ] || falhou "sem a loja: esperava '0 1 0 0', veio '$(contar)'"
echo "ok: sem a loja, com token recusa; sem token as contas saem e a loja real fica"

# 6. conta da fixture ligada a outra loja (a real): recusa e nada sai
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()
    FROM (VALUES $CONTAS) v(id, email);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES ('$REAL', 'e5c00000-0000-4000-8000-0000000000d2', 'reception')" >/dev/null
for tok in "$T1" ""; do
  R=$(remover "$tok" || true)
  echo "$R" | grep -q "há dado fora das capturas" || falhou "conta ligada a outra loja não foi recusada (token '$tok')" "$R"
  [ "$(contar)" = "0 1 0 2" ] || falhou "conta ligada a outra loja: algo saiu (token '$tok'): '$(contar)'"
  [ "$(psql_db -c "SELECT count(*) FROM public.shop_members WHERE shop_id = '$REAL'")" = "1" ] \
    || falhou "o vínculo com a loja real sumiu (token '$tok')"
done
psql_db -c "DELETE FROM public.shop_members WHERE shop_id = '$REAL';
  DELETE FROM auth.users WHERE id IN ('e5c00000-0000-4000-8000-0000000000d1',
                                      'e5c00000-0000-4000-8000-0000000000d2')" >/dev/null
echo "ok: conta da fixture ligada a outra loja: recusa com e sem token, nada sai"

# 7. conta da fixture como cliente de outra loja (clients.user_id é ON DELETE SET
# NULL): recusa, e o vínculo continua. (Profissional de outra loja exige ser membro
# dela, pelo gatilho professional_user_must_belong_to_shop: é o caso 6.)
CLI=e5c0ff00-0000-4000-8000-0000000000c9
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id, email_confirmed_at)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', now()
    FROM (VALUES $CONTAS) v(id, email);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id)
  VALUES ('$CLI', '$REAL', 'Cliente Prova', '61900000199', 'e5c00000-0000-4000-8000-0000000000d1')" >/dev/null
for tok in "$T1" ""; do
  R=$(remover "$tok" || true)
  echo "$R" | grep -q "há dado fora das capturas.*clients" \
    || falhou "cliente de outra loja ligado à conta não foi recusado (token '$tok')" "$R"
  [ "$(psql_db -c "SELECT count(*) FROM public.clients WHERE id = '$CLI' AND user_id = 'e5c00000-0000-4000-8000-0000000000d1'")" = "1" ] \
    || falhou "o vínculo do cliente de outra loja foi desfeito (token '$tok')"
  [ "$(contar)" = "0 1 0 2" ] || falhou "cliente de outra loja: algo saiu (token '$tok'): '$(contar)'"
done
psql_db -c "DELETE FROM public.clients WHERE id = '$CLI';
  DELETE FROM auth.users WHERE id IN ('e5c00000-0000-4000-8000-0000000000d1',
                                      'e5c00000-0000-4000-8000-0000000000d2')" >/dev/null
echo "ok: conta da fixture como cliente de outra loja: recusa com e sem token, e o vínculo fica"

apagar_provas
trap - EXIT
echo "ok: remover das capturas só apaga a loja desta execução"
