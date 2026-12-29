#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003572: o pedido do invasor que já está dentro do Auth quando o e-mail novo entra.
# A senha dele começa antes de a conclusão terminar, espera na linha da conta e só anda depois: tem de ser recusada.
#   1. a pessoa conclui o primeiro e-mail da conta de WhatsApp;
#   2. o servidor fecha o resgate.
# Rodar: sh tests/sql/conclusao-do-email-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/conclusao-do-email-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3572000-0000-4000-8000-000000000001
RESGATE=c3572000-0000-4000-8000-0000000000a1
NOVO=novo-3572-conc@teste.invalid
LINK=$(printf '%064d' 3572)

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.brizu_avisos_por_email where dados ->> 'resgate' = '$RESGATE' or user_id = '$CONTA';
delete from private.brizu_resgate_avisos where resgate_id = '$RESGATE';
delete from private.brizu_resgates where id = '$RESGATE';
delete from public.platform_audit_log where metadata ->> 'resgate' = '$RESGATE' or target_user_id = '$CONTA';
delete from private.brizu_liberacoes where user_id = '$CONTA';
delete from private.brizu_pedidos_do_numero where user_id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from private.brizu_contas_por_aparelho where user_id = '$CONTA';
delete from public.user_roles where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: conclusão do e-mail (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# corrida <caso> <comando da conclusão>: ela segura a conta até a senha do invasor ficar presa na mesma linha
corrida() {
  : >"$SAIDA"
  ( $DB >"$SAIDA" 2>&1 <<SQL
begin;
$2;
select 'travou';
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%do-invasor%$CONTA%') then return; end if;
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
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: $1: a conclusão não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
  if R=$(printf '%s\n' "set session authorization supabase_auth_admin;" "update auth.users set encrypted_password = 'do-invasor' where id = '$CONTA';" | $DB 2>&1); then
    echo "FALHOU: $1: a senha do invasor passou depois da conclusão"; exit 1
  fi
  wait $PA || { echo "FALHOU: $1: a conclusão deu erro: $(cat "$SAIDA")"; exit 1; }
  case "$R" in *falta_segundo_fator*) ;; *) echo "FALHOU: $1: a senha parou por outro motivo: $R"; exit 1 ;; esac
  R=$($DB -c "select encrypted_password || ' ' || email from auth.users where id = '$CONTA'")
  [ "$R" = "da-dona $NOVO" ] || { echo "FALHOU: $1: a conta ficou '$R'"; exit 1; }
}
# o que o servidor manda ao Auth, com o segredo da liberação
troca() { echo "update auth.users set email = '$NOVO', encrypted_password = 'da-dona', raw_user_meta_data = '{\"brizu_liberacao\": \"$1\"}' where id = '$CONTA'"; }

limpar >/dev/null
$DB <<SQL
insert into auth.users (id, email, email_confirmed_at, encrypted_password) values ('$CONTA', 'wa_3572conc@dz23.local', now(), 'dela');
insert into private.brizu_pedidos_do_numero (user_id, acao, aparelho_hash, libera_em, liberacao_ate) values ('$CONTA', 'email', 'h', now(), now() + interval '5 minutes');
SQL
SEGREDO=$($DB -c "select public.brizu_liberar_primeiro_email('$CONTA', '$NOVO')")
corrida "primeiro e-mail" "set session authorization supabase_auth_admin; $(troca "$SEGREDO"); reset session authorization"

limpar >/dev/null
$DB <<SQL
insert into auth.users (id, email, email_confirmed_at, encrypted_password) values ('$CONTA', 'velho-3572-conc@teste.invalid', now(), 'dela');
insert into private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, estado, user_id, libera_em, link_hash, link_expira)
values ('$RESGATE', 'x', 'Prova', '$NOVO', '11987654321', 'liberado', '$CONTA', now() - interval '1 minute', '$LINK', now() + interval '1 hour');
SQL
SEGREDO=$($DB -c "select public.brizu_abrir_conclusao_do_resgate('$LINK') ->> 'segredo'")
printf '%s\n' "set session authorization supabase_auth_admin;" "$(troca "$SEGREDO");" | $DB
corrida "resgate" "select public.brizu_fechar_resgate('$RESGATE')"

echo "ok: a senha que já estava em andamento é recusada depois do primeiro e-mail e do resgate"
