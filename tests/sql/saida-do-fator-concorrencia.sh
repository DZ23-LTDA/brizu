#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003538: o pedido para entrar sem o aplicativo e o que muda a conta no mesmo instante.
#   1. senha, e-mail e telefone que esperaram o pedido ser gravado são recusados;
#   2. concluir e cancelar juntos: vale quem chegou primeiro, nunca os dois.
# Rodar: sh tests/sql/saida-do-fator-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/saida-do-fator-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3538000-0000-4000-8000-000000000001
SESSAO=c3538000-0000-4000-8000-0000000000a1
FATOR=c3538000-0000-4000-8000-0000000000f1
PEDE="select 'r=' || (public.brizu_pedir_saida_do_segundo_fator('$CONTA', '$SESSAO') is not null)"
CONCLUI="select 'r=' || public.brizu_concluir_saida_do_segundo_fator('$CONTA', '$SESSAO')"
CANCELA="select 'r=' || public.brizu_cancelar_saida_do_segundo_fator('$CONTA', true)"

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.brizu_saidas_do_segundo_fator where user_id = '$CONTA';
delete from private.brizu_sessao_confirmada where user_id = '$CONTA';
delete from private.brizu_avisos_por_email where user_id = '$CONTA';
delete from public.platform_audit_log where target_user_id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from auth.mfa_factors where user_id = '$CONTA';
delete from private.brizu_sessoes_do_email where session_id = '$SESSAO';
delete from auth.sessions where user_id = '$CONTA';
delete from public.user_roles where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: saída do segundo fator (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# cliente com e-mail e aplicativo antigo, e a sessão que ainda não passou por ele
preparar() {
  limpar >/dev/null
  $DB <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at) values ('$CONTA', 'conta-3538@teste.invalid', 'x', now(), now());
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ('$SESSAO', '$CONTA', now(), now(), 'aal1');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values ('$FATOR', '$CONTA', 'x', 'totp', 'verified', now() - interval '60 days', now(), 'x');
commit;
SQL
}
# a espera de 7 dias já passou
pronta() {
  preparar
  $DB -c "insert into private.brizu_saidas_do_segundo_fator (user_id, pedido_em, libera_em, fator_recente) values ('$CONTA', now() - interval '8 days', now() - interval '1 day', false)"
}

# roda o comando e segura a transação até a outra sessão ficar presa na trava dele
primeiro() {
  : >"$SAIDA"
  ( $DB >"$SAIDA" 2>&1 <<SQL
begin;
$1;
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
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira sessão não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
}
terminou() { wait $PA || { echo "FALHOU: a primeira sessão deu erro: $(cat "$SAIDA")"; exit 1; }; grep -qx "r=$1" "$SAIDA" || { echo "FALHOU: a primeira sessão: $(cat "$SAIDA")"; exit 1; }; }

for MUDA in "encrypted_password = 'outra'" "email = 'outro-3538@teste.invalid'" "phone = '5511933353801'"; do
  preparar
  primeiro "$PEDE"
  if R=$($DB -c "update auth.users set $MUDA where id = '$CONTA'" 2>&1); then echo "FALHOU: passou durante o pedido: $MUDA"; exit 1; fi
  terminou true
  case "$R" in *saida_do_fator_em_andamento*) ;; *) echo "FALHOU: '$MUDA' parou por outro motivo: $R"; exit 1 ;; esac
done

situacao() { $DB -c "select (select count(*) from auth.mfa_factors where id = '$FATOR') || ' ' || (select count(*) from private.brizu_saidas_do_segundo_fator where user_id = '$CONTA')"; }
pronta
primeiro "$CONCLUI"
R=$($DB -c "$CANCELA") || { echo "FALHOU: o cancelamento deu erro: $R"; exit 1; }
terminou true
[ "$R $(situacao)" = "r=nao_ha 0 0" ] || { echo "FALHOU: cancelou o que já tinha concluído: '$R $(situacao)'"; exit 1; }
pronta
primeiro "$CANCELA"
R=$($DB -c "$CONCLUI") || { echo "FALHOU: a conclusão deu erro: $R"; exit 1; }
terminou cancelada
[ "$R $(situacao)" = "r=false 1 0" ] || { echo "FALHOU: concluiu o que já estava cancelado: '$R $(situacao)'"; exit 1; }

# a limpeza roda sem o ON DELETE CASCADE: o que ela esquece derruba outras provas
limpar >/dev/null
SOBRA=$($DB -c "select (select count(*) from public.user_roles where user_id = '$CONTA') + (select count(*) from public.profiles where id = '$CONTA')")
[ "$SOBRA" = "0" ] || { echo "FALHOU: a limpeza deixou $SOBRA linhas sem conta"; exit 1; }

echo "ok: nada muda na conta no instante do pedido, e concluir e cancelar juntos valem um só"
