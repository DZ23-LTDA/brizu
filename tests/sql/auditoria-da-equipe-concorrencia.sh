#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003515: a auditoria da equipe não trava com o que acontece ao mesmo tempo.
# O caso perigoso: a dona retira alguém enquanto a conta DELA é excluída. A exclusão espera a barreira da equipe, e o
# registro não pode esperar a conta. Também: duas retiradas, e retirada com troca de dona. As duas pontas terminam.
# Rodar: sh tests/sql/auditoria-da-equipe-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/auditoria-da-equipe-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
U=c3515000-0000-4000-8000-00000000000
LOJA=c3515000-0000-4000-8000-0000000000aa

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
-- a rotina agendada brizu-reavaliar-prontidao grava a prontidão de qualquer loja: a trava (só contra escrita) espera a
-- batida em andamento e segura a próxima até o fim, senão sobra a linha ou a rotina falha na chave estrangeira
lock table private.brizu_prontidao_loja in share row exclusive mode;
delete from public.platform_audit_log where target_shop_id = '$LOJA' or actor_id::text like '$U%' or target_user_id::text like '$U%';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.lgpd_gestao_mudou where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
-- com session_replication_role = replica não há cascata
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
-- a troca de dona anota desde quando valem os termos, e a linha fica depois do estabelecimento
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.user_roles where user_id::text like '$U%';
delete from public.profiles where id::text like '$U%';
delete from auth.users where id::text like '$U%';
commit;
SQL
  echo "limpo: auditoria da equipe (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# 1 plataforma, 2 dona, 3 administração (quem retira), 4 e 5 recepção
preparar() {
  limpar >/dev/null
  # a loja já nasce com a prontidão gravada, como em produção: sem isso a linha só aparecia quando a rotina agendada
  # caía no meio da prova, e uma limpeza incompleta passava despercebida na maioria das execuções
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at) select ('$U' || g)::uuid, 'c3515-' || g || '@teste.invalid', now() from generate_series(1, 5) g;
insert into public.user_roles (user_id, role) values ('${U}1', 'super_admin');
insert into public.shops (ramos, id, owner_id, name, slug) values (ARRAY['barbearia'], '$LOJA', '${U}2', 'Concorrência 3515', 'concorrencia-3515');
insert into public.shop_members (shop_id, user_id, role) values
  ('$LOJA', '${U}2', 'owner'), ('$LOJA', '${U}3', 'admin'), ('$LOJA', '${U}4', 'reception'), ('$LOJA', '${U}5', 'reception');
select private.brizu_recalcular_prontidao(ARRAY['$LOJA']::uuid[]);
commit;
SQL
}

# o autor é a conta 3, pelo mesmo contexto que as rotinas do servidor usam
RETIRAR="select set_config('brizu.ator_da_equipe', '${U}3', true) is null; delete from public.shop_members where shop_id = '$LOJA' and user_id = '${U}4'; select 'r=feito';"
RETIRAR_OUTRA="delete from public.shop_members where shop_id = '$LOJA' and user_id = '${U}5'; select 'r=feito';"
EXCLUIR="delete from auth.users where id = '${U}3'; select 'r=feito';"
TROCAR="select 'r=' || replace(public.brizu_plataforma_trocar_dona('${U}1', '$LOJA', '${U}5', '${U}2', 'trocar'), 'trocada', 'feito');"
# a exclusão já tem a linha da conta e ainda não chegou à equipe
SEGURAR_CONTA="select 1 from auth.users where id = '${U}3' for update;"

# corrida <A> <B>: A faz e segura a transação até B ficar preso; deixa a resposta de A em RA e a de B em RB
corrida() {
  : >"$SAIDA"
  ( { echo "begin; $1 select 'travou';"
      cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$U%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
commit;
SQL
    } | $DB >"$SAIDA" 2>&1 ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: A não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
  RB=$($DB -c "$2" 2>&1) || true
  wait $PA || { echo "FALHOU: A deu erro: $(cat "$SAIDA")"; exit 1; }
  RA=$(grep '^r=' "$SAIDA")
}
saidas() { $DB -c "select string_agg(right(target_user_id::text, 1), ',' order by target_user_id) from public.platform_audit_log where target_shop_id = '$LOJA' and action = 'equipe.saiu';"; }
conferir() { # <caso> <saídas esperadas>
  [ "$RA" = "r=feito" ] && [ "$(echo "$RB" | grep '^r=')" = "r=feito" ] || { echo "FALHOU ($1): A=$RA B=$RB"; exit 1; }
  [ "$(saidas)" = "$2" ] || { echo "FALHOU ($1): saídas registradas=$(saidas), esperado $2"; exit 1; }
}

preparar; corrida "$RETIRAR" "$EXCLUIR"; conferir "retirada primeiro, exclusão de quem retirou depois" "3,4"
preparar; corrida "$EXCLUIR" "$RETIRAR"; conferir "exclusão de quem retira primeiro" "3,4"
preparar; corrida "$RETIRAR" "$RETIRAR_OUTRA"; conferir "duas retiradas" "4,5"
preparar; corrida "$RETIRAR" "$TROCAR"; conferir "retirada e troca de dona" "2,4"
preparar; corrida "$TROCAR" "$RETIRAR"; conferir "troca de dona e retirada" "2,4"

# com a conta presa, a retirada não espera: termina, e o registro fica sem autor
preparar
{ echo "begin; $SEGURAR_CONTA select 'preso';"; echo "select pg_sleep(8); rollback;"; } | $DB >"$SAIDA" 2>&1 &
PRESO=$!
i=0
until grep -qx 'preso' "$SAIDA"; do i=$((i + 1)); [ "$i" -le 60 ] || { echo "FALHOU: a conta não ficou presa"; exit 1; }; sleep 0.2; done
R=$($DB -c "set statement_timeout = '4s'; $RETIRAR" 2>&1 | grep '^r=') || true
wait $PRESO || true
[ "$R" = "r=feito" ] || { echo "FALHOU: a retirada esperou a conta que estava sendo excluída: $R"; exit 1; }
R=$($DB -c "select count(*) from public.platform_audit_log where target_shop_id = '$LOJA' and action = 'equipe.saiu' and actor_id is null;")
[ "$R" = "1" ] || { echo "FALHOU: registro sem autor = $R"; exit 1; }

echo "ok: mudança na equipe e exclusão de conta ao mesmo tempo terminam as duas"
