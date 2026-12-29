#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003565, com duas sessões ao mesmo tempo:
#   1. dois cliques em "Começar a conta nova": o número sai uma vez só;
#   2. a conta nova marca dois horários onde a ficha antiga tem o número: nasce uma ficha só, com um grupo para a equipe conferir;
#   3. o mesmo pedido (mesma chave) duas vezes: um horário só.
# Rodar: sh tests/sql/comecar-conta-nova-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/comecar-conta-nova-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
P=c3565000-0000-4000-8000-0000000000
DONA=${P}01; VELHA=${P}02; NOVA=${P}03; LOJA=${P}10; PRO_1=${P}11; PRO_2=${P}12; SERVICO=${P}13; FICHA=${P}14
SESSAO=${P}a1; APARELHO=${P}b1; CHAVE=prova-3565-concorrencia
CONTAS="'$DONA', '$VELHA', '$NOVA'"
FONE=5511933356501
HASH=$(printf 'b%.0s' $(seq 64))

limpar() {
  $DB <<SQL >/dev/null
begin;
delete from public.idempotency_keys where key like '$CHAVE%';
set local session_replication_role = replica;
delete from public.outbox_events where tenant_id = '$LOJA';
delete from public.domain_events where tenant_id = '$LOJA';
delete from public.clientes_telefone_conciliacao where shop_id = '$LOJA';
delete from private.brizu_ficha_numero where client_id in (select id from public.clients where shop_id = '$LOJA');
delete from private.brizu_ficha_ligada where client_id in (select id from public.clients where shop_id = '$LOJA');
delete from private.brizu_ficha_criada where client_id in (select id from public.clients where shop_id = '$LOJA');
delete from public.appointment_status_history where appointment_id in (select id from public.appointments where shop_id = '$LOJA');
delete from public.appointments where shop_id = '$LOJA';
delete from public.clients where shop_id = '$LOJA';
delete from public.professional_services where shop_id = '$LOJA';
delete from public.business_hours where shop_id = '$LOJA';
delete from public.services where shop_id = '$LOJA';
delete from public.professionals where shop_id = '$LOJA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
delete from private.brizu_contas_separadas where conta_antiga in ($CONTAS);
delete from private.brizu_mudancas_de_conta where conta_antiga in ($CONTAS);
delete from private.brizu_numeros_soltos where user_id in ($CONTAS);
delete from private.brizu_sessoes_do_aparelho where user_id in ($CONTAS);
delete from private.brizu_aparelhos where user_id in ($CONTAS);
delete from private.brizu_avisos_por_email where user_id in ($CONTAS);
delete from public.platform_audit_log where target_user_id in ($CONTAS) or target_shop_id = '$LOJA';
delete from private.brizu_cadastro_prova_canal where user_id in ($CONTAS);
delete from private.brizu_cadastro_ligacao_pendente where user_id in ($CONTAS);
delete from auth.sessions where user_id in ($CONTAS);
delete from public.user_roles where user_id in ($CONTAS);
delete from public.profiles where id in ($CONTAS);
delete from auth.users where id in ($CONTAS);
commit;
SQL
  echo "limpo: começar conta nova (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

limpar >/dev/null
$DB <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, created_at) values
  ('$DONA', 'dona-3565@teste.invalid', now(), null, null, now()),
  ('$VELHA', 'wa_$FONE@dz23.local', now(), '$FONE', now(), now() - interval '1 year');
insert into private.brizu_cadastro_prova_canal (user_id, canal, valor, origem) values ('$VELHA', 'phone', private.brizu_cadastro_fone_da_conta('$FONE'), 'whatsapp');
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ('$SESSAO', '$VELHA', now() - interval '1 hour', now(), 'aal1');
insert into private.brizu_aparelhos (id, user_id, segredo_hash, estreia) values ('$APARELHO', '$VELHA', '$HASH', now() - interval '1 hour');
insert into private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) values ('$SESSAO', '$VELHA', '$HASH');
insert into public.shops (id, ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone, bookings_enabled, marketplace_visible, address, city)
values ('$LOJA', array['barbearia'], '$DONA', 'Prova 3565', 'prova-3565-concorrencia', 'active', now() + interval '7 days', 'America/Sao_Paulo', true, true, 'Rua A, 1', 'São Paulo');
insert into public.professionals (id, shop_id, name) values ('$PRO_1', '$LOJA', 'Bia'), ('$PRO_2', '$LOJA', 'Lia');
insert into public.services (id, shop_id, name, price, duration_minutes) values ('$SERVICO', '$LOJA', 'Corte', 50, 30);
insert into public.professional_services (shop_id, professional_id, service_id) values ('$LOJA', '$PRO_1', '$SERVICO'), ('$LOJA', '$PRO_2', '$SERVICO');
insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed) select '$LOJA', d, '08:00', '20:00', false from generate_series(0, 6) d;
insert into public.clients (id, shop_id, name, phone, auth_user_id) values ('$FICHA', '$LOJA', 'Ana Antiga', '11933356501', '$VELHA');
commit;
SQL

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
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$2%') then return; end if;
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
terminar() {
  wait $PA || { echo "FALHOU: a primeira sessão deu erro: $(cat "$SAIDA")"; exit 1; }
  grep -qx "$1" "$SAIDA" || { echo "FALHOU: a primeira sessão respondeu outra coisa: $(cat "$SAIDA")"; exit 1; }
}
conferir() {
  V=$($DB -c "$2")
  [ "$V" = "$3" ] || { echo "FALHOU: $1: esperava '$3', veio '$V'"; exit 1; }
}

# 1. dois cliques
COMECA="select 'r=' || (public.brizu_comecar_conta_nova('$VELHA', '$SESSAO', '$FONE') ->> 'situacao')"
primeiro "$COMECA" "brizu_comecar_conta_nova"
R=$($DB -c "$COMECA")
terminar 'r=solto'
[ "$R" = "r=nao_se_aplica" ] || { echo "FALHOU: o segundo clique respondeu $R"; exit 1; }
conferir "o número saiu uma vez" "select count(*) from private.brizu_numeros_soltos where telefone = '$FONE'" 1

# a conta nova, como o servidor a cria
$DB >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at, created_at) values ('$NOVA', public.brizu_conta_do_whatsapp('$FONE'), now(), now());
select public.brizu_confirmar_telefone_whatsapp('$NOVA', '$FONE');
SQL

# marca pela função inteira, como a rota: profissional, hora do dia e chave
marca() {
  cat <<SQL
select set_config('brizu.agendamento_conta', '$NOVA', $4) is null;
select 'r=' || ok || ' ' || coalesce(error, '-') from (select (current_date + 3 + time '$2') at time zone 'America/Sao_Paulo' as em) h,
  lateral public.book_appointment_guest('$LOJA', '$1', '$SERVICO', h.em, h.em + interval '30 minutes', 'Bruno', '$FONE', null, null, '$CHAVE-$3', null, null)
SQL
}

# 2. dois horários, com profissionais diferentes, para as duas sessões chegarem juntas à ficha
primeiro "$(marca "$PRO_1" 10:00 um true)" "book_appointment_guest"
R=$(marca "$PRO_2" 11:00 dois false | $DB | tail -1)
terminar 'r=true -'
# a segunda pode ouvir "tente de novo", que a tela repete; nunca outra ficha nem a antiga
case "$R" in 'r=true -') ;; 'r=false client_conflict')
  R=$(marca "$PRO_2" 11:00 dois false | $DB | tail -1); [ "$R" = 'r=true -' ] || { echo "FALHOU: ao tentar de novo: $R"; exit 1; } ;;
  *) echo "FALHOU: o segundo horário respondeu $R"; exit 1 ;; esac
conferir "uma ficha nova só" "select count(*) from public.clients where shop_id = '$LOJA' and auth_user_id = '$NOVA'" 1
conferir "os dois horários na ficha nova" "select count(*) from public.appointments a join public.clients c on c.id = a.client_id where a.shop_id = '$LOJA' and c.auth_user_id = '$NOVA'" 2
conferir "nada na ficha antiga" "select count(*) from public.appointments where client_id = '$FICHA'" 0
conferir "um grupo para a equipe" "select string_agg(motivo || ' ' || cardinality(client_ids), ',') from public.clientes_telefone_conciliacao where shop_id = '$LOJA' and resolvido_em is null" "troca_conflito 2"

# 3. o mesmo pedido, duas vezes ao mesmo tempo
primeiro "$(marca "$PRO_1" 14:00 tres true)" "book_appointment_guest"
R=$(marca "$PRO_1" 14:00 tres false | $DB | tail -1)
terminar 'r=true -'
[ "$R" = 'r=true -' ] || { echo "FALHOU: o pedido repetido respondeu $R"; exit 1; }
conferir "pedido repetido não marca de novo" "select count(*) from public.appointments where shop_id = '$LOJA'" 3

# a limpeza não deixa sobra: a próxima execução parte do zero
limpar >/dev/null
conferir "sem órfãos" "select (select count(*) from public.user_roles where user_id in ($CONTAS)) + (select count(*) from public.profiles where id in ($CONTAS))
  + (select count(*) from public.clients where shop_id = '$LOJA') + (select count(*) from private.brizu_ficha_criada f where not exists (select 1 from public.clients c where c.id = f.client_id))
  + (select count(*) from private.brizu_ficha_ligada where user_id in ($CONTAS))" 0

echo "ok: dois cliques tiram o número uma vez só, e dois horários ao mesmo tempo abrem uma ficha só"
