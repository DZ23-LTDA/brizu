#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003378: dois códigos do mesmo número parado ao mesmo tempo.
# A guarda a conta e segura a transação; B espera e, quando A confirma, já encontra a conta guardada: as duas abrem a
# mesma conta nova, e a antiga é guardada uma vez só.
# Rodar: sh tests/sql/conta-parada-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/conta-parada-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3378000-0000-4000-8000-000000000001
FONE=5511973337898

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.brizu_conta_guardada where user_id = '$CONTA';
delete from public.platform_audit_log where target_user_id = '$CONTA';
delete from public.user_roles where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: conta parada (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT
limpar >/dev/null
$DB -c "insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at) values ('$CONTA', 'wa_$FONE@dz23.local', '', now(), now() - interval '100 days');"

ENTRAR="select 'r=' || public.brizu_conta_do_whatsapp('$FONE');"
esperar_preso() {
  cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%brizu_conta_do_whatsapp%$FONE%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
SQL
}

( { echo "begin; $ENTRAR select 'travou';"; esperar_preso; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
PA=$!
i=0
until grep -qx 'travou' "$SAIDA"; do
  i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira entrada não chegou à trava: $(cat "$SAIDA")"; exit 1; }
  sleep 0.5
done
R=$($DB -c "$ENTRAR") || { echo "FALHOU: a segunda entrada deu erro: $R"; exit 1; }
wait $PA || { echo "FALHOU: a primeira entrada deu erro: $(cat "$SAIDA")"; exit 1; }
[ "$R" = "r=wa_$FONE@dz23.local" ] && grep -qx "$R" "$SAIDA" || { echo "FALHOU: as duas entradas abriram contas diferentes: '$R' e $(cat "$SAIDA")"; exit 1; }
N=$($DB -c "select count(*) from public.platform_audit_log where target_user_id = '$CONTA' and action = 'conta.guardada_por_numero_parado';")
[ "$N" = "1" ] || { echo "FALHOU: a conta foi guardada $N vezes"; exit 1; }

echo "ok: dois códigos ao mesmo tempo guardam a conta parada uma vez só"
