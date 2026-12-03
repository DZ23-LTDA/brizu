#!/usr/bin/env bash
# Aplica as 17 migrations quest231-247 em ordem, fail-fast, com ledger.
#
# Uso: aplicar-migrations.sh <container> <dir-migrations>
#
# Regras que este script cumpre, e por que cada uma:
#  - ON_ERROR_STOP=1 em CADA migration: sem isso o psql segue depois do erro e
#    termina com sucesso deixando o banco pela metade.
#  - uma transacao por migration: falha no meio nao deixa a migration parcial.
#  - ledger gravado DENTRO da mesma transacao: um registro so existe se a
#    migration existiu.
#  - hash SHA-256 no ledger: o que foi aplicado fica provado, nao presumido.
#  - para na primeira falha, sem mascarar.
set -uo pipefail
C="${1:?container}"; DIR="${2:?dir das migrations}"

P() { sudo -n docker exec "$C" psql -U supabase_admin -d postgres -tAc "$1"; }

echo "[ledger] garantindo supabase_migrations.schema_migrations"
sudo -n docker exec -i "$C" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q <<'LEDGER'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version     text PRIMARY KEY,
  name        text,
  sha256      text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  applied_by  text NOT NULL DEFAULT current_user
);
COMMENT ON TABLE supabase_migrations.schema_migrations IS
  'Ledger de migrations do projeto. Nao existia antes do cutover de 2026-08-21: '
  'ate entao a unica prova do que estava aplicado era comparar schema.';
LEDGER
[ $? -ne 0 ] && { echo "FALHA ao criar ledger"; exit 1; }

APLICADAS=0; FALHOU=""
for f in $(ls "$DIR" | grep -E 'quest218|quest228|quest229|quest23[1-9]|quest24[0-7]' | sort); do
  ver="${f%%_*}"
  nome="${f#*_}"; nome="${nome%.sql}"
  hash=$(sha256sum "$DIR/$f" | cut -d' ' -f1)

  ja=$(P "select count(*) from supabase_migrations.schema_migrations where version='$ver'" | tr -d ' ')
  if [ "$ja" = "1" ]; then
    echo "  [pulada] $ver $nome (ja no ledger)"
    continue
  fi

  printf '  [aplicando] %s %s ... ' "$ver" "$nome"
  sudo -n docker cp "$DIR/$f" "$C:/tmp/mig.sql" >/dev/null
  saida=$(sudo -n docker exec -i "$C" psql -U supabase_admin -d postgres \
            -v ON_ERROR_STOP=1 --single-transaction -q \
            -c "\\i /tmp/mig.sql" \
            -c "INSERT INTO supabase_migrations.schema_migrations (version, name, sha256)
                VALUES ('$ver', '$nome', '$hash');" 2>&1)
  rc=$?
  if [ $rc -ne 0 ]; then
    echo "FALHOU (rc=$rc)"
    echo "----- erro -----"; echo "$saida" | tail -20; echo "----------------"
    FALHOU="$ver $nome"
    break
  fi
  avisos=$(echo "$saida" | grep -ci 'NOTICE' || true)
  echo "ok (${avisos} notices)"
  APLICADAS=$((APLICADAS+1))
done

echo
echo "MIGRATIONS_APLICADAS=$APLICADAS"
if [ -n "$FALHOU" ]; then
  echo "MIGRATION_FAIL=$FALHOU"
  echo "ESTADO: parado na falha, nada depois dela foi aplicado."
  exit 2
fi
echo "MIGRATION_FAIL=nenhuma"
echo
echo "--- ledger final ---"
P "select version||' | '||name||' | '||substr(sha256,1,12) from supabase_migrations.schema_migrations order by version"
