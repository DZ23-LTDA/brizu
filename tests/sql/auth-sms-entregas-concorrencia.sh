#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002640 (entregas
# do Send SMS Hook do Auth). Duas sessões de verdade reservam a MESMA entrega:
#   A reserva numa transação aberta e segura 3 s antes do COMMIT;
#   B reserva a mesma entrega no meio desse tempo.
# B espera a linha de A e, quando A confirma, recebe 'em_andamento' (nunca
# 'reservado'): dois pedidos simultâneos nunca mandam dois SMS.
# Rodar: sh tests/sql/auth-sms-entregas-concorrencia.sh   (apaga a linha no fim)
# Limpeza de execução morta: sh tests/sql/auth-sms-entregas-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
# marcador fixo desta prova (resumo que nenhuma entrega real produz por acaso)
ENTREGA=2460246024602460246024602460246024602460246024602460246024602460

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  echo "delete from private.brizu_auth_sms_entregas where entrega = '$ENTREGA';" | $DB >/dev/null
  echo "limpo: entregas do hook de SMS (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar >/dev/null

SAIDA_A=$(mktemp)
(
  printf "begin;\nselect public.brizu_auth_sms_reservar('%s');\nselect pg_sleep(3);\ncommit;\n" "$ENTREGA" \
    | $DB > "$SAIDA_A" 2>&1
) &
PA=$!
sleep 1
INICIO=$(date +%s)
B=$(echo "select public.brizu_auth_sms_reservar('$ENTREGA');" | $DB)
DUROU=$(( $(date +%s) - INICIO ))
wait $PA
A=$(grep -E '^(reservado|em_andamento|ja_enviado)$' "$SAIDA_A" | head -1)
rm -f "$SAIDA_A"

[ "$A" = "reservado" ] || { echo "FALHOU: a sessão A não reservou ($A)"; exit 1; }
[ "$B" = "em_andamento" ] || { echo "FALHOU: a sessão B recebeu '$B' com A ainda enviando (dois SMS)"; exit 1; }
# B esperou o COMMIT de A (cerca de 2 s), não respondeu antes de saber
[ "$DUROU" -ge 1 ] || { echo "FALHOU: B respondeu sem esperar a reserva de A ($DUROU s)"; exit 1; }
echo "ok: duas reservas simultâneas da mesma entrega, só uma vale (B esperou ${DUROU}s)"
