#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003548: a troca de fuso e o que se marca no mesmo instante. Em cada caso, A fica com a
# transação aberta e só confirma quando vê B parada, esperando por ela.
#   1. A reserva, B troca: B espera, vê que a prévia mudou e não troca nada; com a prévia nova, o horário recém-marcado vai junto;
#   2. A entra na lista de espera (sem a trava do profissional), B troca: o mesmo;
#   3. A troca, B reserva: B espera e recebe "tente de novo", e nada fica marcado na hora antiga;
#   4. A e B trocam para o mesmo fuso: uma troca só, uma linha na trilha;
#   5. A e B trocam para fusos diferentes: vale a primeira, e a segunda vê a prévia nova antes de decidir.
# Rodar: sh tests/sql/troca-de-fuso-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/troca-de-fuso-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
# superusuário: a massa entra e sai sem os gatilhos (session_replication_role)
conectar() { docker exec -i -e PGAPPNAME="conc-fuso-$1" "$CT" psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1; }
LOJA=c3548000-0000-4000-8000-000000000001
DONA=c3548000-0000-4000-8000-000000000002
PROF=c3548000-0000-4000-8000-000000000003
SERV=c3548000-0000-4000-8000-000000000004
FICHA=c3548000-0000-4000-8000-000000000005

GUARDA=$(conectar guarda <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  conectar limpeza <<SQL >/dev/null
begin;
set local session_replication_role = replica;
-- sem os gatilhos não há exclusão em cascata: sai de toda tabela que aponta para esta loja
do \$\$
declare r record;
begin
  for r in select c.oid::regclass t, a.attname from pg_class c join pg_namespace n on n.oid = c.relnamespace
             join pg_attribute a on a.attrelid = c.oid and a.attname in ('shop_id', 'tenant_id') and a.atttypid = 'uuid'::regtype
            where c.relkind = 'r' and n.nspname in ('public', 'private') loop
    execute format('delete from %s where %I = %L', r.t, r.attname, '$LOJA');
  end loop;
end \$\$;
delete from public.shops where id = '$LOJA';
delete from auth.users where id = '$DONA';
commit;
SQL
  echo "limpo: troca de fuso (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA_A=$(mktemp)
trap 'rm -f "$SAIDA_A"; limpar' EXIT
trap 'exit 130' INT TERM HUP
limpar >/dev/null

conectar massa <<SQL >/dev/null
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at) values ('$DONA', 'fuso-conc@teste.invalid', now());
insert into public.shops (id, owner_id, name, slug, timezone, trial_ends_at, bookings_enabled, ramos)
  values ('$LOJA', '$DONA', 'Prova Fuso', 'prova-fuso-concorrencia', 'America/Sao_Paulo', now() + interval '20 days', true, ARRAY['barbearia']);
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$DONA', 'owner');
insert into public.professionals (id, shop_id, name, active) values ('$PROF', '$LOJA', 'P', true);
insert into public.services (id, shop_id, name, price, duration_minutes, active) values ('$SERV', '$LOJA', 'Corte', 50, 30, true);
insert into public.professional_services (shop_id, professional_id, service_id) values ('$LOJA', '$PROF', '$SERV');
insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  select '$LOJA', d, '00:00', '23:59', false from generate_series(0, 6) d;
insert into public.clients (id, shop_id, name, phone) values ('$FICHA', '$LOJA', 'Ana', '11933335482');
commit;
SQL

COMO_DONA="select set_config('request.jwt.claims', '{\"sub\":\"$DONA\",\"role\":\"authenticated\"}', false) \\g /dev/null
set role authenticated;"
COMO_SERVIDOR="select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) \\g /dev/null
set role service_role;"
# $1 = dia (a partir de hoje), $2 = hora do relógio de São Paulo
em() { echo "((date_trunc('day', now() at time zone 'America/Sao_Paulo') + interval '$1 days $2') at time zone 'America/Sao_Paulo')"; }
reservar() {
  echo "$COMO_SERVIDOR"
  echo "select 'r=' || coalesce(v.error, 'marcou') from public.book_appointment_admin_authorized('$DONA', '$LOJA', '$PROF', '$SERV', '$FICHA', $(em 5 "$1"), $(em 5 "$1") + interval '30 minutes', 50, null, false, false) v;"
}
esperar_vaga() {
  echo "$COMO_SERVIDOR"
  echo "insert into public.barber_waiting_list (shop_id, client_id, service_id, window_start, window_end, status) values ('$LOJA', '$FICHA', '$SERV', $(em 5 14:00), $(em 5 18:00), 'waiting') returning 'r=entrou';"
}
# a prévia sai antes, como na tela: o que a outra ainda não confirmou não aparece nela
trocar() {
  echo "$COMO_DONA"
  echo "select public.brizu_previa_da_troca_de_fuso('$LOJA', '$1')->>'versao' as versao \\gset"
  echo "select 'r=' || coalesce(v->>'code', case when (v->>'ja_estava')::boolean then 'ja_estava' else 'trocou' end) from public.brizu_trocar_fuso_da_loja('$LOJA', '$1', :'versao') v;"
}
# o que ficou, no relógio do estabelecimento: fuso, horários, lista de espera e trocas feitas
COMO_FICOU="reset role;
select concat_ws(' ', 'fim=' || s.timezone,
  (select string_agg(to_char(a.starts_at at time zone s.timezone, 'HH24:MI'), ',' order by a.starts_at) from public.appointments a where a.shop_id = s.id),
  (select string_agg(to_char(w.window_start at time zone s.timezone, 'HH24:MI'), ',') from public.barber_waiting_list w where w.shop_id = s.id),
  (select count(*) from private.brizu_troca_de_fuso t where t.shop_id = s.id)) from public.shops s where s.id = '$LOJA';"

# até 40 s por: $1 = a outra conexão, $2 = o que se espera dela
quando() {
  cat <<SQL
reset role;
do \$espera\$
begin
  for i in 1..400 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where application_name = 'conc-fuso-$1' and $2) then return; end if;
    perform pg_sleep(0.1);
  end loop;
  raise exception 'a outra conexão ($1) não chegou ao ponto da prova em 40 s';
end \$espera\$;
SQL
}

# caso NOME ESPERA A B DEU_A DEU_B FICOU: a resposta de cada uma e o que ficou depois das duas.
# As duas abrem juntas: B só age quando A já fez a parte dela, e A só confirma quando B está esperando. Assim B começa logo antes
# do COMMIT, como na vida real, e não segundos depois (abrir a conexão demora mais do que a margem de 5 s da migração).
caso() {
  {
    quando b "true"
    echo "begin;"; echo "$3"
    echo "set application_name = 'conc-fuso-a-fez';"
    quando b "$2"
    echo "commit;"
  } | conectar a >"$SAIDA_A" 2>&1 &
  PA=$!
  # a recusa é uma das respostas esperadas: a conexão segue e lê como ficou
  SAIDA_B=$({ quando a-fez true
    echo "\\set ON_ERROR_STOP off"; echo "$4"; echo "$COMO_FICOU"; } | conectar b 2>&1) || true
  wait "$PA" || { echo "FALHOU ($1): a primeira deu erro: $(cat "$SAIDA_A"); a segunda: $SAIDA_B"; exit 1; }
  grep -qx "r=$5" "$SAIDA_A" || { echo "FALHOU ($1): a primeira devia receber '$5': $(cat "$SAIDA_A")"; exit 1; }
  case "$SAIDA_B" in *"$6"*) ;; *) echo "FALHOU ($1): a segunda devia receber '$6': $SAIDA_B"; exit 1 ;; esac
  printf '%s\n' "$SAIDA_B" | grep -qx "fim=$7" || { echo "FALHOU ($1): devia ficar '$7': $SAIDA_B"; exit 1; }
}
NA_TRAVA="wait_event_type = 'Lock'"
TENTANDO="wait_event = 'PgSleep' and query like '%brizu_trocar_fuso_da_loja%'"

caso "reserva e troca" "$NA_TRAVA" "$(reservar 09:00)" "$(trocar America/Manaus)" \
  marcou r=PREVIA_MUDOU "America/Sao_Paulo 09:00 0"
caso "lista de espera e troca" "$TENTANDO" "$(esperar_vaga)" "$(trocar America/Manaus)" \
  entrou r=PREVIA_MUDOU "America/Sao_Paulo 09:00 14:00 0"
caso "troca e reserva" "$NA_TRAVA" "$(trocar America/Manaus)" "$(reservar 11:00)" \
  trocou r=try_again "America/Manaus 09:00 14:00 1"
caso "duas trocas" "($NA_TRAVA or $TENTANDO)" "$(trocar America/Sao_Paulo)" "$(trocar America/Sao_Paulo)" \
  trocou r=ja_estava "America/Sao_Paulo 09:00 14:00 2"
caso "duas trocas diferentes" "($NA_TRAVA or $TENTANDO)" "$(trocar America/Manaus)" "$(trocar America/Rio_Branco)" \
  trocou r=PREVIA_MUDOU "America/Manaus 09:00 14:00 3"
echo "ok: troca de fuso concorrência (reserva e lista de espera antes da troca, reserva durante a troca, e duas trocas)"
