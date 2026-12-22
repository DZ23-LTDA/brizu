#!/bin/sh
# Prova do roteiro de corte scripts/cutover/reconciliar-acl-funcoes.sql.
# Ele tem de ESPELHAR as migrações: rodado depois delas, não muda o EXECUTE de
# rotina nenhuma (nada de devolver a anon/authenticated o que as migrações
# tiraram, como o redeem_reward_safe). Tudo numa transação desfeita.
#   1) o roteiro do projeto é igual ao que o gerador produz hoje e é uma
#      transação só (BEGIN no começo, COMMIT no fim, ON_ERROR_STOP);
#   2) cobertura independente do gerador: as rotinas que o roteiro toca são
#      EXATAMENTE as de public que não são de extensão (nem uma a menos);
#   3) roda o roteiro sobre o banco migrado e compara, rotina a rotina, quem tem
#      EXECUTE antes e depois: tem de ser igual;
#   4) anon e authenticated não executam redeem_reward_safe; service_role sim.
# Antes do roteiro, a prova simula um banco ANTIGO: grants a mais para anon,
# authenticated, PUBLIC e um papel extra (com GRANT OPTION) e privilégio padrão
# aberto; o roteiro tem de deixar tudo igual ao das migrações.
# Rodar: sh tests/sql/acl-corte-espelha-migracoes.sh
# Prova de mutação: sh tests/sql/acl-corte-espelha-migracoes.sh <roteiro-alterado>
#   (a etapa 1 segue conferindo o roteiro DO PROJETO; as etapas 2 a 4 rodam o
#   arquivo dado).
set -eu
cd "$(dirname "$0")/../.."
# --limpar (chamado pelo test-db-local depois de cada roteiro .sh): nada a
# limpar, tudo aqui roda numa transação desfeita (ROLLBACK, ou a conexão cai)
if [ "${1:-}" = "--limpar" ]; then echo "limpo: acl do corte (nada a limpar)"; exit 0; fi
PROJETO="scripts/cutover/reconciliar-acl-funcoes.sql"
GERADOR="scripts/cutover/gerar-reconciliar-acl-funcoes.sql"
ROTEIRO="${1:-$PROJETO}"
. scripts/db/alvo-do-banco.sh
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"

GUARDA=$(echo "select to_regclass('private.ambiente_local') is not null;" | $DB)
[ "$GUARDA" = "t" ] || { echo "FALHOU: só roda no banco local (o marcado com private.ambiente_local)"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 1) o roteiro do projeto está em dia com as migrações e é uma transação só
$DB < "$GERADOR" > "$TMP/gerado.sql"
if ! diff -q "$TMP/gerado.sql" "$PROJETO" >/dev/null 2>&1; then
  echo "FALHOU: $PROJETO difere do que o gerador produz (regere com $GERADOR)"
  diff "$TMP/gerado.sql" "$PROJETO" | head -20
  exit 1
fi
for f in "$PROJETO" "$ROTEIRO"; do
  if [ "$(grep -c '^BEGIN;$' "$f")" != 1 ] || [ "$(grep -c '^COMMIT;$' "$f")" != 1 ] \
     || [ "$(grep -v '^--' "$f" | head -1)" != '\set ON_ERROR_STOP on' ] || [ "$(tail -1 "$f")" != 'COMMIT;' ]; then
    echo "FALHOU: $f não é uma transação só (\\set ON_ERROR_STOP on, BEGIN; ... COMMIT; no fim)"
    exit 1
  fi
done

# rotinas que o roteiro toca (lidas do texto, não do gerador)
grep -E '^REVOKE EXECUTE ON ROUTINE public\.' "$ROTEIRO" \
  | sed -E 's/^REVOKE EXECUTE ON ROUTINE public\.(.*) FROM PUBLIC, anon, authenticated, service_role;$/\1/' \
  | sed "s/'/''/g; s/.*/('&'),/" > "$TMP/tocadas.txt"
[ -s "$TMP/tocadas.txt" ] || { echo "FALHOU: o roteiro não toca rotina nenhuma"; exit 1; }

# 2) a 4) numa transação desfeita; o BEGIN/COMMIT do roteiro sai (a transação é a da prova)
{
  echo "BEGIN;"
  # search_path fixo: as assinaturas saem como public.f(tipos), iguais às do gerador
  echo "SET LOCAL search_path = pg_catalog;"
  echo "CREATE TEMP TABLE tocadas (assinatura text) ON COMMIT DROP;"
  echo "INSERT INTO tocadas VALUES"
  sed '$ s/,$/;/' "$TMP/tocadas.txt"
  cat <<'SQL'
CREATE TEMP TABLE acl_antes ON COMMIT DROP AS
SELECT p.oid::regprocedure::text AS rotina,
       coalesce(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                             || CASE WHEN a.is_grantable THEN '*' ELSE '' END
                             || '/' || pg_get_userbyid(a.grantor),
                           ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END)
                FILTER (WHERE a.privilege_type = 'EXECUTE'), '') AS quem
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  LEFT JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a ON true
 WHERE n.nspname = 'public'
 GROUP BY p.oid;

-- 2) cobertura: toda rotina de public é tocada pelo roteiro, salvo as de extensão
DO $cobertura$
DECLARE faltam text; sobram text; n int;
BEGIN
  -- comparação por texto da assinatura (search_path = pg_catalog: public.f(tipos))
  CREATE TEMP TABLE publicas ON COMMIT DROP AS
  SELECT p.oid::regprocedure::text AS assinatura
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public'
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');
  SELECT string_agg(pu.assinatura, ', ' ORDER BY pu.assinatura) INTO faltam
    FROM publicas pu WHERE NOT EXISTS (SELECT 1 FROM tocadas t WHERE 'public.' || t.assinatura = pu.assinatura);
  SELECT string_agg(t.assinatura, ', ' ORDER BY t.assinatura) INTO sobram
    FROM tocadas t WHERE NOT EXISTS (SELECT 1 FROM publicas pu WHERE pu.assinatura = 'public.' || t.assinatura);
  IF faltam IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: rotinas de public fora do roteiro: %', faltam;
  END IF;
  IF sobram IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o roteiro cita rotinas que não existem no banco migrado: %', sobram;
  END IF;
  SELECT count(*) INTO n FROM tocadas;
  IF n <> (SELECT count(*) FROM publicas) THEN
    RAISE EXCEPTION 'FALHOU: o roteiro toca % rotinas, com repetição ou faltando', n;
  END IF;
END $cobertura$;
SQL
  cat <<'SQL'
-- banco ANTIGO simulado (depois da foto, antes do roteiro): grants a mais que um
-- banco restaurado traria; o roteiro tem de devolver tudo ao estado das migrações
CREATE TEMP TABLE padrao_antes ON COMMIT DROP AS
SELECT coalesce(string_agg(coalesce(d.defaclnamespace::regnamespace::text, '(global)') || '=' || d.defaclacl::text,
                           ' ' ORDER BY coalesce(d.defaclnamespace::regnamespace::text, '(global)')), '') AS texto
  FROM pg_default_acl d WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'f';
CREATE ROLE acl_corte_papel_antigo NOLOGIN;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text) TO anon, authenticated, acl_corte_papel_antigo;
GRANT EXECUTE ON FUNCTION public.is_shop_manager(uuid,uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,public.app_role) TO acl_corte_papel_antigo WITH GRANT OPTION;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT EXECUTE ON FUNCTIONS TO anon;
SQL
  grep -v -e '^BEGIN;$' -e '^COMMIT;$' -e '^\\set ON_ERROR_STOP on$' "$ROTEIRO"
  cat <<'SQL'
-- o privilégio padrão também voltou ao das migrações
DO $padrao$
BEGIN
  IF (SELECT coalesce(string_agg(coalesce(d.defaclnamespace::regnamespace::text, '(global)') || '=' || d.defaclacl::text,
                                 ' ' ORDER BY coalesce(d.defaclnamespace::regnamespace::text, '(global)')), '')
        FROM pg_default_acl d WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'f')
     IS DISTINCT FROM (SELECT texto FROM padrao_antes) THEN
    RAISE EXCEPTION 'FALHOU: o privilégio padrão de funções do postgres não voltou ao das migrações';
  END IF;
END $padrao$;
SQL
  cat <<'SQL'
DO $confere$
DECLARE
  difs text;
  n int;
BEGIN
  SELECT count(*) INTO n FROM acl_antes;
  WITH depois AS (
    SELECT p.oid::regprocedure::text AS rotina,
           coalesce(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                                 || CASE WHEN a.is_grantable THEN '*' ELSE '' END
                                 || '/' || pg_get_userbyid(a.grantor),
                               ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END)
                    FILTER (WHERE a.privilege_type = 'EXECUTE'), '') AS quem
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      LEFT JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a ON true
     WHERE n.nspname = 'public'
     GROUP BY p.oid
  )
  SELECT string_agg(format('%s: antes [%s], depois [%s]', coalesce(a.rotina, d.rotina), a.quem, d.quem), E'\n'
                    ORDER BY coalesce(a.rotina, d.rotina))
    INTO difs
    FROM acl_antes a FULL JOIN depois d ON d.rotina = a.rotina
   WHERE a.quem IS DISTINCT FROM d.quem;
  IF difs IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: o roteiro de corte muda o EXECUTE de rotinas migradas:\n%', difs;
  END IF;
  IF has_function_privilege('anon', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: anon ou authenticated executam redeem_reward_safe depois do roteiro';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: o servidor perdeu redeem_reward_safe';
  END IF;
  RAISE NOTICE 'OK: roteiro de corte espelha as migrações (% rotinas conferidas)', n;
END $confere$;
ROLLBACK;
SQL
} | $DB
