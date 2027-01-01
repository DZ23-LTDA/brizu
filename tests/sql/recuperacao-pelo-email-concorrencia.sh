#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003577: a entrada com a senha roubada e o link do e-mail no mesmo instante, em conta com
# segundo fator. Nas duas ordens só a sessão do link pode ficar.
#   1. o link trava a conta primeiro: a entrada espera, enxerga a recuperação e é recusada;
#   2. a entrada trava primeiro: o link espera e tira a sessão dela.
# Rodar: sh tests/sql/recuperacao-pelo-email-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/recuperacao-pelo-email-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3577000-0000-4000-8000-000000000001
DONA=c3577000-0000-4000-8000-0000000000d1
INVASOR=c3577000-0000-4000-8000-0000000000e1

limpar() {
  $DB -c "delete from auth.users where id = '$CONTA'"
  echo "limpo: recuperação pelo e-mail (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

AUTH="set session authorization supabase_auth_admin"
# como o Auth faz: a entrada só cria a sessão; o link esvazia o recovery_token antes, na mesma transação
ENTRADA="insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ('$INVASOR', '$CONTA', now(), now(), 'aal1')"
LINK="update auth.users set recovery_token = '' where id = '$CONTA';
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ('$DONA', '$CONTA', now(), now(), 'aal1')"

# corrida <caso> <comando que trava primeiro> <comando que espera>: a resposta de quem esperou fica em R
corrida() {
  limpar >/dev/null
  $DB <<SQL
insert into auth.users (id, email, email_confirmed_at, encrypted_password, recovery_token, recovery_sent_at)
values ('$CONTA', 'conc-3577@teste.invalid', now(), 'x', repeat('a', 56), now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values (gen_random_uuid(), '$CONTA', 'x', 'totp', 'verified', now(), now(), 'x');
SQL
  : >"$SAIDA"
  ( $DB >"$SAIDA" 2>&1 <<SQL
begin;
$AUTH;
$2;
reset session authorization;
select 'travou';
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$CONTA%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
commit;
SQL
  ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: $1: o primeiro não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
  R=$(printf '%s\n' "$AUTH;" "begin;" "$3;" "commit;" | $DB 2>&1) || true
  wait $PA || { echo "FALHOU: $1: o primeiro deu erro: $(cat "$SAIDA")"; exit 1; }
  FICOU=$($DB -c "select string_agg(id::text, ',') from auth.sessions where user_id = '$CONTA'")
  [ "$FICOU" = "$DONA" ] || { echo "FALHOU: $1: ficaram as sessões '$FICOU' ($R)"; exit 1; }
}

corrida "o link primeiro" "$LINK" "$ENTRADA"
case "$R" in *recuperacao_em_andamento*) ;; *) echo "FALHOU: o link primeiro: a entrada parou por outro motivo: $R"; exit 1 ;; esac
corrida "a entrada primeiro" "$ENTRADA" "$LINK"
[ -z "$R" ] || { echo "FALHOU: a entrada primeiro: o link deu erro: $R"; exit 1; }

echo "ok: a entrada com a senha no instante do link do e-mail não fica na conta, nas duas ordens"
