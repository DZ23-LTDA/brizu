#!/usr/bin/env bash
# DZ23 nightly logical backup of the Supabase Postgres.
#  - data+schema: custom format (-Fc), gzipped, rotated
#  - GLOBALS: roles + grants (pg_dumpall --globals-only) — SEM isto, um restore
#    do -Fc sobe com dados mas com RLS/grants em grande parte STRIPADOS (as
#    policies referenciam roles anon/authenticated/service_role que não existem
#    num cluster novo) => fail-OPEN. Restore correto: (1) criar extensões
#    (pg_cron/pg_net/supabase_vault) e aplicar os globals; (2) restaurar o -Fc.
set -uo pipefail
OUT=/opt/dz23/backups/auto
LOG=/opt/dz23/backups/auto/backup.log
KEEP=14
mkdir -p "$OUT"
ts=$(date '+%Y%m%d-%H%M%S')
f="$OUT/supabase-$ts.fc"
g="$OUT/globals-$ts.sql"
ok=1
# 1) globals (roles + grants) — texto plano, pequeno
if docker exec dz23-supabase-db pg_dumpall -U supabase_admin --globals-only 2>>"$LOG" > "$g"; then
  gzip -f "$g"
  echo "$(date '+%F %T') OK globals $g.gz $(stat -c %s "$g.gz" 2>/dev/null)B" >>"$LOG"
else
  echo "$(date '+%F %T') FAIL pg_dumpall globals" >>"$LOG"; ok=0
fi
# 2) data+schema (-Fc)
if docker exec dz23-supabase-db pg_dump -U supabase_admin -d postgres -Fc -f /tmp/auto_dump.fc 2>>"$LOG"; then
  docker cp dz23-supabase-db:/tmp/auto_dump.fc "$f" >>"$LOG" 2>&1
  docker exec dz23-supabase-db rm -f /tmp/auto_dump.fc 2>/dev/null
  gzip -f "$f"
  sz=$(stat -c %s "$f.gz" 2>/dev/null || echo 0)
  echo "$(date '+%F %T') OK $f.gz ${sz}B" >>"$LOG"
else
  echo "$(date '+%F %T') FAIL pg_dump" >>"$LOG"; ok=0
fi
# 3) ACL de tabelas — SEM isto o restore fica MAIS PERMISSIVO que a origem.
#    pg_dump só emite GRANT (nunca REVOKE) e assume objeto virgem; num cluster novo o
#    ALTER DEFAULT PRIVILEGES do Supabase já deu ALL a anon/authenticated, então cada
#    tabela restaurada sai com anon=arwdDxtm em vez do anon=m da producao (medido:
#    158 tabelas com DELETE liberado para anon). Aplicar este arquivo DEPOIS do
#    pg_restore devolve o estado da origem (medido: 0 tabelas com DELETE para anon).
a="$OUT/grants-$ts.sql"
if docker exec -i dz23-supabase-db psql -U supabase_admin -d postgres -At -f - < /opt/dz23/backups/gen-grants.sql > "$a" 2>>"$LOG" && [ -s "$a" ]; then
  gzip -f "$a"
  echo "$(date '+%F %T') OK grants $a.gz $(stat -c %s "$a.gz" 2>/dev/null)B" >>"$LOG"
else
  echo "$(date '+%F %T') FAIL grants snapshot" >>"$LOG"; ok=0
fi

# rotation: keep newest $KEEP of each kind
for pat in "supabase-*.fc.gz" "globals-*.sql.gz" "grants-*.sql.gz"; do
  ls -1t "$OUT"/$pat 2>/dev/null | tail -n +$((KEEP+1)) | while read -r old; do rm -f "$old" && echo "$(date '+%F %T') pruned $old" >>"$LOG"; done
done
tail -n 500 "$LOG" > "$LOG.tmp" 2>/dev/null && mv -f "$LOG.tmp" "$LOG" 2>/dev/null || true
[ "$ok" = 1 ] || exit 1
