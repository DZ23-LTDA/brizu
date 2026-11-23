#!/usr/bin/env bash
# DZ23 — restaurar o Postgres do Supabase a partir do backup noturno.
#
# A versão anterior deste script procurava `*.sql.gz` em
# /opt/dz23/backups/postgres/ — diretório que NÃO EXISTE. O backup noturno
# escreve `.fc.gz` em /opt/dz23/backups/auto/. Numa emergência real o script
# não acharia backup nenhum, e esse é o pior momento possível para descobrir.
#
# A ORDEM abaixo foi medida num ensaio completo (28/08/2026). Cada passo existe
# por um motivo que já falhou antes:
#
#  1. EXTENSÕES antes de tudo (pg_cron, pg_net, supabase_vault): o dump assume
#     que existem.
#  2. `supabase_realtime_admin` criado como supabase_admin. Como `postgres` a
#     criação é recusada ("reserved role"). Sem o papel, 12 GRANTs do schema
#     `realtime` falham em bloco — e junto vão os GRANT USAGE para anon e
#     authenticated. Resultado medido: schema realtime SEM ACL NENHUMA, ou seja,
#     Realtime morto no cluster restaurado (agenda sem atualização ao vivo).
#  3. GLOBALS (roles). Sem eles as policies referenciam papéis inexistentes.
#  4. pg_restore como supabase_admin — NÃO como postgres.
#  5. SNAPSHOT DE GRANTS por último. O pg_dump só emite GRANT, nunca REVOKE, e
#     o ALTER DEFAULT PRIVILEGES do Supabase já deu ALL a anon num cluster novo.
#     Medido no ensaio: 187 tabelas com DELETE liberado para anon ANTES do
#     snapshot, 0 DEPOIS — igual à produção. Pular este passo é restaurar
#     fail-OPEN.
#
# Uso:  sudo /opt/dz23/pg-restore.sh [carimbo]     ex.: 20260828-033020
#       sem argumento, usa o backup mais recente.
set -uo pipefail

DIR=/opt/dz23/backups/auto
CONTAINER="${DZ23_DB_CONTAINER:-dz23-supabase-db}"

ts="${1:-}"
if [ -z "$ts" ]; then
  ultimo=$(ls -1t "$DIR"/supabase-*.fc.gz 2>/dev/null | head -1)
  [ -z "$ultimo" ] && { echo "ERRO: nenhum backup em $DIR"; exit 1; }
  ts=$(basename "$ultimo" | sed -E 's/supabase-(.*)\.fc\.gz/\1/')
fi

dump="$DIR/supabase-$ts.fc.gz"
globals="$DIR/globals-$ts.sql.gz"
grants="$DIR/grants-$ts.sql.gz"
for f in "$dump" "$globals" "$grants"; do
  [ -r "$f" ] || { echo "ERRO: faltando $f"; exit 1; }
done

echo "Restaurando o carimbo: $ts"
echo "  dump:    $(du -h "$dump" | cut -f1)"
echo "  globals: $(du -h "$globals" | cut -f1)"
echo "  grants:  $(du -h "$grants" | cut -f1)"
echo "  destino: container $CONTAINER"
echo
echo "ATENÇÃO: isto SUBSTITUI os dados do banco de destino."
read -r -p "Continuar? (digite SIM) " resp
[ "$resp" = "SIM" ] || { echo "cancelado"; exit 1; }

psql_admin() { docker exec -i "$CONTAINER" psql -U supabase_admin -d postgres "$@"; }

echo "[1/5] extensões"
psql_admin -q <<'SQL'
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS supabase_vault CASCADE;
SQL

echo "[2/5] papel reservado do realtime (como supabase_admin — postgres é recusado)"
psql_admin -q -c "DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_realtime_admin') THEN
    CREATE ROLE supabase_realtime_admin NOLOGIN;
  END IF;
END \$\$;"

echo "[3/5] globals (roles)"
gunzip -c "$globals" | psql_admin -q 2>&1 | grep -viE 'already exists|skipping|reserved role' | head -5

echo "[4/5] dados + esquema"
gunzip -c "$dump" > /tmp/dz23-restore.fc
docker cp /tmp/dz23-restore.fc "$CONTAINER":/tmp/dz23-restore.fc
docker exec "$CONTAINER" pg_restore -U supabase_admin -d postgres --no-owner --clean --if-exists /tmp/dz23-restore.fc 2>&1 | grep '^pg_restore: error' | head -10
docker exec "$CONTAINER" rm -f /tmp/dz23-restore.fc; rm -f /tmp/dz23-restore.fc

echo "[5/5] snapshot de ACL (sem isto o restore fica MAIS permissivo que a origem)"
gunzip -c "$grants" | psql_admin -q

echo
echo "=== conferência ==="
psql_admin -Atc "
select 'tabelas='||count(*) from information_schema.tables where table_schema='public'
union all select 'RLS='||count(*) filter (where relrowsecurity)||'/'||count(*)
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='r'
union all select 'anon_DELETE='||count(*) from information_schema.role_table_grants
  where grantee='anon' and privilege_type='DELETE' and table_schema='public'
union all select 'realtime_acl='||coalesce(array_length(nspacl,1),0)::text
  from pg_namespace where nspname='realtime';"
echo
echo "Esperado: anon_DELETE=0 e realtime_acl=6. Qualquer outra coisa exige investigação."
echo
echo "Erros 'cannot drop inherited constraint messages_YYYY_MM_DD_pkey' são BENIGNOS:"
echo "são partições do log efêmero do realtime, que o --clean tenta derrubar quando"
echo "o destino já tem dados. Num destino vazio não aparecem. Não são dados do produto."
