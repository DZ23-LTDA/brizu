#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003445: "não fui eu" no mesmo instante em que o servidor troca o e-mail da conta.
#   1. o cancelamento chega primeiro: a troca espera e é recusada;
#   2. a troca chega primeiro: o cancelamento espera e responde que não cancelou.
# Nunca os dois: conta trocada com o resgate dado como cancelado.
#   3. duas pessoas da super administração confirmam juntas: vale uma, e a outra é avisada;
#   4. cada papel de fora, em conexão nova, é recusado;
#   5. quem confirmou perde o papel e o recupera antes de a rotina passar: a confirmação não revive;
#   6. dois resgates, de contas diferentes, aprovados juntos com o mesmo e-mail novo: vale um só.
# Rodar: sh tests/sql/resgate-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/resgate-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3445000-0000-4000-8000-000000000001
RESGATE=c3445000-0000-4000-8000-0000000000a1
# outra conta, a sócia, com o mesmo e-mail novo
CONTA2=c3445000-0000-4000-8000-000000000014
RESGATE2=c3445000-0000-4000-8000-0000000000a2
LOJA=c3445000-0000-4000-8000-0000000000b1
# quem aprovou, e as duas que confirmam juntas
PLAT1=c3445000-0000-4000-8000-000000000011
PLAT2=c3445000-0000-4000-8000-000000000012
PLAT3=c3445000-0000-4000-8000-000000000013
TROCA="update auth.users set email = 'novo-3445@teste.invalid' where id = '$CONTA'"
CANCELA="select 'c=' || public.brizu_cancelar_resgate_pelo_aviso('$RESGATE', '$CONTA')"

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from public.user_roles where user_id = '$CONTA' or user_id::text like 'c3445000-0000-4000-8000-00000000001%';
delete from public.shop_members where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from private.brizu_avisos_por_email where dados ->> 'resgate' in ('$RESGATE', '$RESGATE2');
delete from auth.users where id::text like 'c3445000-0000-4000-8000-00000000001%';
delete from private.brizu_resgate_avisos where resgate_id in ('$RESGATE', '$RESGATE2');
delete from private.brizu_resgates where id in ('$RESGATE', '$RESGATE2');
delete from private.brizu_resgate_lista where texto like 'Prova 3445 %';
delete from private.brizu_avisos_por_email where tipo = 'resgate.cancelado' and dados ->> 'resgate' = '$RESGATE';
delete from public.platform_audit_log where metadata ->> 'resgate' in ('$RESGATE', '$RESGATE2');
delete from public.profiles where id = '$CONTA' or id::text like 'c3445000-0000-4000-8000-00000000001%';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: resgate (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# o resgate liberado, com os cinco minutos do servidor abertos
preparar() {
  limpar >/dev/null
  $DB <<SQL
insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at) values ('$CONTA', 'velho-3445@teste.invalid', 'x', now(), now());
insert into private.brizu_resgates (id, estado, informado, estabelecimento, email_novo, contato, user_id, libera_em, liberacao_ate)
values ('$RESGATE', 'liberado', 'x', 'x', 'novo-3445@teste.invalid', 'x', '$CONTA', now(), now() + interval '5 minutes');
SQL
}

# segura a transação até outra sessão ficar presa na mesma conta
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

# primeiro <comando> <trecho do segundo>: roda e segura em segundo plano
primeiro() {
  : >"$SAIDA"
  ( { echo "begin; $1; select 'travou';"; esperar_preso "$2"; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira sessão não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
}
situacao() { $DB -c "select (select email from auth.users where id = '$CONTA') || ' ' || (select estado from private.brizu_resgates where id = '$RESGATE');"; }

preparar
primeiro "$CANCELA" "update auth.users"
if R=$($DB -c "$TROCA" 2>&1); then echo "FALHOU: a troca passou depois do cancelamento"; exit 1; fi
wait $PA || { echo "FALHOU: o cancelamento deu erro: $(cat "$SAIDA")"; exit 1; }
case "$R" in *resgate_em_andamento*) ;; *) echo "FALHOU: a troca parou por outro motivo: $R"; exit 1 ;; esac
grep -qx 'c=true' "$SAIDA" || { echo "FALHOU: o cancelamento: $(cat "$SAIDA")"; exit 1; }
[ "$(situacao)" = "velho-3445@teste.invalid cancelado" ] || { echo "FALHOU: ficou '$(situacao)'"; exit 1; }

preparar
primeiro "$TROCA" "brizu_cancelar_resgate_pelo_aviso"
R=$($DB -c "$CANCELA") || { echo "FALHOU: o cancelamento deu erro: $R"; exit 1; }
wait $PA || { echo "FALHOU: a troca deu erro: $(cat "$SAIDA")"; exit 1; }
[ "$R" = "c=false" ] || { echo "FALHOU: disse que cancelou uma troca já feita: '$R'"; exit 1; }
[ "$(situacao)" = "novo-3445@teste.invalid liberado" ] || { echo "FALHOU: ficou '$(situacao)'"; exit 1; }

# como <conta> <comando>: a pessoa logada, com segundo fator e entrada de agora
como() {
  cat <<SQL
select set_config('request.jwt.claims', json_build_object('sub', '$1', 'role', 'authenticated', 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, false) \\g /dev/null
set session authorization authenticator;
set role authenticated;
$2;
SQL
}
CONFIRMA="select 'c=' || (public.brizu_confirmar_resgate('$RESGATE') is not null) /* $CONTA */"

# as contas, os papéis e o estabelecimento
pessoas() {
  limpar >/dev/null
  $DB <<SQL
insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at)
select ('c3445000-0000-4000-8000-0000000000' || n)::uuid, 'p3445-' || n || '@teste.invalid', 'x', now(), now() from unnest(array['01', '11', '12', '13', '14', '15', '16', '17', '18', '19']) n;
insert into public.user_roles (user_id, role) values ('$PLAT1', 'super_admin'), ('$PLAT2', 'super_admin'), ('$PLAT3', 'super_admin');
insert into public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone) values (array['barbearia'], '$LOJA', '$CONTA', 'Prova', 'prova-3445-conc', 'active', now() + interval '7 days', 'America/Sao_Paulo');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', 'c3445000-0000-4000-8000-000000000014', 'owner'), ('$LOJA', 'c3445000-0000-4000-8000-000000000015', 'admin'),
  ('$LOJA', 'c3445000-0000-4000-8000-000000000016', 'manager'), ('$LOJA', 'c3445000-0000-4000-8000-000000000017', 'reception'), ('$LOJA', 'c3445000-0000-4000-8000-000000000018', 'professional');
SQL
}
pessoas
$DB <<SQL
insert into private.brizu_resgates (id, estado, informado, estabelecimento, email_novo, contato, user_id, decidido_por, decidido_em, libera_em, libera_sem_segunda, rodadas)
values ('$RESGATE', 'em_espera', 'x', 'x', 'novo-3445@teste.invalid', 'x', '$CONTA', '$PLAT1', now(), now() + interval '14 days', now() + interval '14 days', 1);
SQL

# a própria dona, a sócia, a administração, a gerência, a recepção, a profissional, quem é só cliente, e quem aprovou
for N in 01 14 15 16 17 18 19 11; do
  if R=$(como "c3445000-0000-4000-8000-0000000000$N" "$CONFIRMA" | $DB 2>&1); then echo "FALHOU: a conta $N confirmou"; exit 1; fi
  case "$R" in *forbidden*|*"outra pessoa"*) ;; *) echo "FALHOU: a conta $N parou por outro motivo: $R"; exit 1 ;; esac
done
if R=$(printf '%s\n' "set session authorization authenticator;" "set role anon;" "$CONFIRMA;" | $DB 2>&1); then echo "FALHOU: sem entrar, confirmou"; exit 1; fi
case "$R" in *"permission denied"*) ;; *) echo "FALHOU: sem entrar, parou por outro motivo: $R"; exit 1 ;; esac

# a primeira segura a conta; a segunda espera e descobre que já foi
: >"$SAIDA"
( { echo "begin;"; como "$PLAT2" "$CONFIRMA"; echo "reset role; reset session authorization; select 'travou';"; esperar_preso "brizu_confirmar_resgate"; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
PA=$!
i=0
until grep -qx 'travou' "$SAIDA"; do
  i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira confirmação não chegou à trava: $(cat "$SAIDA")"; exit 1; }
  sleep 0.5
done
if R=$(como "$PLAT3" "$CONFIRMA" | $DB 2>&1); then echo "FALHOU: as duas confirmaram"; exit 1; fi
wait $PA || { echo "FALHOU: a primeira confirmação deu erro: $(cat "$SAIDA")"; exit 1; }
case "$R" in *"já foi confirmado"*) ;; *) echo "FALHOU: a segunda parou por outro motivo: $R"; exit 1 ;; esac
R=$($DB -c "select r.confirmado_por || ' ' || (select count(*) from public.platform_audit_log where action = 'resgate.confirmado' and metadata ->> 'resgate' = r.id::text) from private.brizu_resgates r where r.id = '$RESGATE'")
[ "$R" = "$PLAT2 1" ] || { echo "FALHOU: ficou '$R'"; exit 1; }

# a segunda perde o papel e o recupera, cada passo na sua conexão; a data curta já venceu
$DB -c "delete from public.user_roles where user_id = '$PLAT2'"
$DB -c "insert into public.user_roles (user_id, role) values ('$PLAT2', 'super_admin')"
$DB -c "update private.brizu_resgates set libera_em = now() - interval '1 minute' where id = '$RESGATE'"
$DB -c "select public.brizu_tarefas_do_resgate()" >/dev/null
R=$($DB -c "select estado || ' ' || (confirmado_em is null) || ' ' || (libera_em > now() + interval '13 days') from private.brizu_resgates where id = '$RESGATE'")
[ "$R" = "em_espera true true" ] || { echo "FALHOU: a confirmação reviveu com o papel devolvido: '$R'"; exit 1; }

# duas aprovações, de contas diferentes, com o mesmo e-mail novo: a segunda espera a primeira e é recusada
pessoas
$DB <<SQL
insert into private.brizu_resgate_lista (ordem, texto) select 9000 + n, 'Prova 3445 item ' || n from generate_series(1, 3) n;
insert into private.brizu_resgates (id, estado, informado, estabelecimento, email_novo, contato) values
  ('$RESGATE', 'pedido', 'x', 'x', 'novo-3445@teste.invalid', 'x'), ('$RESGATE2', 'pedido', 'x', 'x', 'novo-3445@teste.invalid', 'x');
SQL
aprova() { echo "select 'a=' || (public.brizu_aprovar_resgate('$1', '$2', array['Prova 3445 item 1', 'Prova 3445 item 2', 'Prova 3445 item 3'], 'conferido na prova') is not null) /* $CONTA */"; }
: >"$SAIDA"
( { echo "begin;"; como "$PLAT1" "$(aprova "$RESGATE" "$CONTA")"; echo "reset role; reset session authorization; select 'travou';"; esperar_preso "brizu_aprovar_resgate"; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
PA=$!
i=0
until grep -qx 'travou' "$SAIDA"; do
  i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira aprovação não chegou à trava: $(cat "$SAIDA")"; exit 1; }
  sleep 0.5
done
if R=$(como "$PLAT2" "$(aprova "$RESGATE2" "$CONTA2")" | $DB 2>&1); then echo "FALHOU: dois resgates com o mesmo e-mail novo"; exit 1; fi
wait $PA || { echo "FALHOU: a primeira aprovação deu erro: $(cat "$SAIDA")"; exit 1; }
case "$R" in *"já está em outro resgate"*) ;; *) echo "FALHOU: a segunda aprovação parou por outro motivo: $R"; exit 1 ;; esac
R=$($DB -c "select string_agg(estado, ' ' order by id) || ' ' || (select count(*) from public.platform_audit_log where action = 'resgate.aprovado' and metadata ->> 'resgate' in ('$RESGATE', '$RESGATE2')) from private.brizu_resgates where id in ('$RESGATE', '$RESGATE2')")
[ "$R" = "em_espera pedido 1" ] || { echo "FALHOU: ficou '$R'"; exit 1; }

echo "ok: cancelar e trocar nunca passam os dois; duas confirmações juntas valem uma; papel de fora não confirma; papel devolvido não revive; um resgate por e-mail novo"
