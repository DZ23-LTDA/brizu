#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003377: a conta ganha papel no meio do login por código do WhatsApp.
# A grava o papel numa transação aberta; o login B espera por A e, com o papel confirmado, recusa (conta_com_papel).
# O papel entra com o gatilho desligado: é a única forma de uma conta só de telefone ter papel (a recusa do gatilho está em
# papel-so-com-email-verdadeiro.sql).
# Rodar: sh tests/sql/papel-durante-o-login-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/papel-durante-o-login-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3377000-0000-4000-8000-000000000001
FONE=5511973337701

limpar() {
  $DB <<SQL >/dev/null
alter table public.user_roles enable trigger user_roles_05_com_email;
begin;
set local session_replication_role = replica;
delete from public.user_roles where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: papel durante o login (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT
limpar >/dev/null
$DB -c "insert into auth.users (id, email, encrypted_password, email_confirmed_at) values ('$CONTA', 'wa_$FONE@dz23.local', '', now());"

PAPEL="insert into public.user_roles (user_id, role) values ('$CONTA', 'owner');"
LOGIN="select 'r=' || public.brizu_confirmar_telefone_whatsapp('$CONTA', '$FONE');"
# segura a transação até alguém ficar preso numa trava com o texto $1 (sem contar com a pressa do PC)
esperar_preso() {
  cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$1%$CONTA%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
SQL
}
travou() {
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira transação não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
}

$DB -c "alter table public.user_roles disable trigger user_roles_05_com_email;"
( { echo "begin; $PAPEL select 'travou';"; esperar_preso brizu_confirmar_telefone_whatsapp; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
PA=$!
travou
R=$($DB -c "$LOGIN") || { echo "FALHOU: o login deu erro: $R"; exit 1; }
wait $PA || { echo "FALHOU: a gravação do papel deu erro: $(cat "$SAIDA")"; exit 1; }
[ "$R" = "r=conta_com_papel" ] || { echo "FALHOU: papel ganho durante o login, e o login devolveu '$R'"; exit 1; }
$DB -c "delete from public.user_roles where user_id = '$CONTA' and role = 'owner'; alter table public.user_roles enable trigger user_roles_05_com_email;"

echo "ok: papel ganho durante o login é visto, e o login recusa"
