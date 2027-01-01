#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003327: a dona abre o checkout e a loja troca de dona no mesmo instante.
#   1. a sessão está sendo gravada quando a troca chega: a troca espera e põe a sessão na fila de encerramento;
#   2. a troca está em andamento quando a sessão vai ser gravada: a gravação espera, e a posse lida depois dela (é o
#      que o servidor faz antes de entregar o link) já é a da nova dona.
# Rodar: sh tests/sql/cobranca-da-dona-anterior-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/cobranca-da-dona-anterior-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
# superusuário: a massa entra e sai sem os gatilhos (session_replication_role)
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
LOJA=c3327000-0000-4000-8000-000000000001
ANA=c3327000-0000-4000-8000-000000000002
BIA=c3327000-0000-4000-8000-000000000003

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.brizu_cobranca_a_encerrar where shop_id = '$LOJA';
delete from public.brizu_checkout_intencoes where shop_id = '$LOJA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.user_roles where user_id in ('$ANA', '$BIA');
delete from public.shops where id = '$LOJA';
delete from auth.users where id in ('$ANA', '$BIA');
commit;
SQL
  echo "limpo: cobrança da dona anterior (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA_A=$(mktemp)
trap 'rm -f "$SAIDA_A"; limpar' EXIT

preparar() {
  limpar >/dev/null
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at) values
  ('$ANA', 'cobranca-conc-ana@teste.invalid', now()), ('$BIA', 'cobranca-conc-bia@teste.invalid', now());
insert into public.shops (ramos, id, owner_id, name, slug) values (ARRAY['barbearia'], '$LOJA', '$ANA', 'Prova Cobrança', 'prova-cobranca-concorrencia');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$ANA', 'owner');
insert into public.brizu_checkout_intencoes (shop_id, user_id, price_id, caminho, ambiente)
values ('$LOJA', '$ANA', 'price', 'app', 'sandbox');
commit;
SQL
}
TROCAR="update public.shops set owner_id = '$BIA' where id = '$LOJA';"
GRAVAR="update public.brizu_checkout_intencoes set session_id = 'cs_prova_conc' where shop_id = '$LOJA';"
# $1 roda primeiro e só confirma quando $2 estiver preso na trava; o que $2 responde fica em B
disputar() {
  : >"$SAIDA_A"
  ( {
    echo "begin; set local role service_role; $1 select 'travou'; reset role;"
    cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%$LOJA%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
SQL
    echo "commit;"
  } | $DB >"$SAIDA_A" 2>&1 ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA_A"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira não chegou à trava: $(cat "$SAIDA_A")"; exit 1; }
    sleep 0.5
  done
  B=$(echo "set role service_role; $2 select public.is_shop_primary_owner('$LOJA', '$ANA');" | $DB 2>&1) || { echo "FALHOU: a segunda deu erro: $B"; exit 1; }
  wait $PA || { echo "FALHOU: a primeira deu erro: $(cat "$SAIDA_A")"; exit 1; }
}

preparar
disputar "$GRAVAR" "$TROCAR"
FILA=$($DB -c "select string_agg(referencia || ':' || situacao, ' ') from private.brizu_cobranca_a_encerrar where shop_id = '$LOJA'")
[ "$FILA" = "cs_prova_conc:pendente" ] || { echo "FALHOU: a sessão gravada durante a troca ficou fora da fila ('$FILA')"; exit 1; }

preparar
disputar "$TROCAR" "$GRAVAR"
[ "$B" = "f" ] || { echo "FALHOU: depois de gravar a sessão, a anterior ainda consta como dona ('$B')"; exit 1; }
echo "ok: cobrança da dona anterior concorrência (sessão de checkout e troca esperam uma pela outra)"
