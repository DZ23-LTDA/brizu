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
# a guarda comum (scripts/db/alvo-do-banco.sh): uma variável só e nada de banco
# compartilhado; a trava abaixo soma as exigências próprias deste roteiro
. scripts/db/alvo-do-banco.sh
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
# Grava e apaga pelos IDs fixos: só em alvo DESCARTÁVEL, pela mesma regra do
# scripts/test-db-local.mjs, e mais estrita no CI. No CI o banco é o que a action
# banco-descartavel-pronto acabou de subir (e renomeou como o do PC): além das
# variáveis que só o runner define, a prova confere no PRÓPRIO banco a marca desta
# execução (app.ci_execucao = <run_id>-<tentativa>-<32 hex>, sorteada e gravada pela
# action, a mesma de BRIZU_CI_EXECUCAO); imitar as variáveis no PC não basta. No PC,
# o contêiner tem de ser o sorteado pelo
# scripts/db/ensaio-descartavel.sh: o nome REAL (lido pelo docker inspect, para um
# ID não passar por nome) no padrão brizu-ensaio-[sessão-]<12 hex> e o rótulo
# brizu.ensaio igual ao BRIZU_ENSAIO_TOKEN. As marcas de banco local sozinhas não
# bastam: o banco compartilhado também as tem. Vale para o --limpar também.
alvo_descartavel() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "${GITHUB_RUN_ID:-}" | grep -Eq '^[0-9]+$' && [ -n "${RUNNER_TEMP:-}" ] && [ -d "$RUNNER_TEMP" ] || return 1
    # a tentativa também só com dígitos: ela entra no padrão abaixo (um ".*" ali
    # aceitaria a marca de qualquer tentativa)
    echo "${GITHUB_RUN_ATTEMPT:-}" | grep -Eq '^[0-9]+$' || return 1
    # a marca que a action banco-descartavel-pronto sorteou e gravou NESTE banco:
    # do formato <run_id>-<tentativa>-<32 hex> desta execução, e igual à do banco
    echo "${BRIZU_CI_EXECUCAO:-}" \
      | grep -Eq "^${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-x}-[0-9a-f]{32}\$" || return 1
    [ "$(docker exec -i "$CT" psql -X -U postgres -d postgres -qAt -v marca="$BRIZU_CI_EXECUCAO" <<'SQL'
SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                 JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                WHERE d.datname = current_database() AND s.setrole = 0
                  AND ('app.ci_execucao=' || :'marca') = ANY (s.setconfig))::text;
SQL
)" = "true" ]
    return
  fi
  nome_real=$(docker inspect --format '{{.Name}}' "$CT" 2>/dev/null) || return 1
  echo "${nome_real#/}" | grep -Eq '^brizu-ensaio-([a-z0-9]{1,16}-)?[0-9a-f]{12}$' || return 1
  echo "${BRIZU_ENSAIO_TOKEN:-}" | grep -Eq '^[0-9a-f]{24}$' || return 1
  [ "$(docker inspect --format '{{index .Config.Labels "brizu.ensaio"}}' "$CT" 2>/dev/null)" = "$BRIZU_ENSAIO_TOKEN" ]
}
alvo_descartavel || { echo "recusado: $CT não é um alvo descartável (CI ou ensaio-descartavel.sh)"; exit 2; }
T1=a1a1a1a1a1a1
T2=b2b2b2b2b2b2
LOJA=e5c00000-0000-4000-8000-0000000000a0
REAL=e5c0ff00-0000-4000-8000-0000000000a9
OUTRA=e5c0ff00-0000-4000-8000-0000000000aa
DONO_REAL=e5c0ff00-0000-4000-8000-0000000000d9

psql_db() { docker exec -i "$CT" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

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
INSERT INTO auth.users (id, email, aud, role, instance_id)
VALUES ('$DONO_REAL', 'prova-remover-real@exemplo.test', 'authenticated', 'authenticated',
        '00000000-0000-0000-0000-000000000000');
INSERT INTO public.shops (id, owner_id, name, slug, business_type, city, state)
VALUES ('$REAL', '$DONO_REAL', 'Barbearia Exemplo', 'prova-remover-barbearia-real', 'barbearia',
        'Brasília', 'DF'),
       ('$OUTRA', '$DONO_REAL', 'Barbearia Exemplo', 'e2e-homologacao-capturas-$T2', 'barbearia',
        'Brasília', 'DF');
UPDATE public.shops SET source_url = 'https://e2e.exemplo.test/capturas/$T2' WHERE id = '$OUTRA';
SQL
[ "$(contar)" = "1 1 1 2" ] || falhou "preparo: esperava '1 1 1 2', veio '$(contar)'"
echo "ok: preparo (capturas de $T1, loja real e loja de outra execução)"

# 1. token de outra execução: recusa, nada sai
R=$(remover "$T2" || true)
echo "$R" | grep -q "são de outra execução" || falhou "token de outra execução não foi recusado" "$R"
[ "$(contar)" = "1 1 1 2" ] || falhou "token de outra execução apagou algo: '$(contar)'"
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

# 4. sem token: só a loja do ID fixo sai
aplicar_fixture "$T1" 2>/dev/null && falhou "a fixture aceitou rodar com loja de capturas de outra execução no banco"
psql_db -c "DELETE FROM public.shops WHERE id = '$OUTRA'" >/dev/null
aplicar_fixture "$T1"
R=$(remover "") || falhou "a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0" ] || falhou "sem token: esperava '0 1 0 0', veio '$(contar)'"
echo "ok: sem token, só a loja do ID fixo sai; a fixture recusa loja de capturas de outra execução"

# 5. sem a loja, as contas da fixture (sobra): com o token, recusa (não há como
# provar que são desta execução); sem o token, saem; a loja real fica
CONTAS="('e5c00000-0000-4000-8000-0000000000d1', 'e2e-homolog-dona@exemplo.test'),
        ('e5c00000-0000-4000-8000-0000000000d2', 'e2e-homolog-recepcao@exemplo.test')"
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
    FROM (VALUES $CONTAS) v(id, email)" >/dev/null
[ "$(contar)" = "0 1 0 2" ] || falhou "preparo do caso 5: esperava '0 1 0 2', veio '$(contar)'"
R=$(remover "$T1" || true)
echo "$R" | grep -q "há contas das capturas sem a loja" || falhou "sem a loja, o token não foi recusado" "$R"
[ "$(contar)" = "0 1 0 2" ] || falhou "sem a loja, com token: algo saiu: '$(contar)'"
R=$(remover "") || falhou "sem a loja, a limpeza sem token falhou" "$R"
[ "$(contar)" = "0 1 0 0" ] || falhou "sem a loja: esperava '0 1 0 0', veio '$(contar)'"
echo "ok: sem a loja, com token recusa; sem token as contas saem e a loja real fica"

# 6. conta da fixture ligada a outra loja (a real): recusa e nada sai
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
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
psql_db -c "INSERT INTO auth.users (id, email, aud, role, instance_id)
  SELECT v.id::uuid, v.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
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
