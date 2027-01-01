#!/bin/sh
# Prova da 20261124003596 com cada pessoa numa CONEXÃO NOVA e gravação confirmada (COMMIT), como a API: só o suporte deixa rastro
# ('support.change'), os outros papéis gravam ou são recusados como antes, só a plataforma lê o registro, e com o registro falhando nada
# do suporte fica gravado. No fim, encerrar o suporte não espera uma gravação aberta, nem o contrário.
# Cada escrita liberada, uma a uma, está em rastro-do-suporte.sql.
# Rodar: sh tests/sql/rastro-do-suporte-conexao-nova.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/rastro-do-suporte-conexao-nova.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt"
P=c3596000-0000-4000-8000-0000000000
DONA=${P}01; SOCIA=${P}02; ADMIN=${P}03; GERENTE=${P}04; RECEPCAO=${P}05; PROF=${P}06; CLIENTE=${P}07; ESTRANHO=${P}08; EQUIPE=${P}09
LOJA=${P}10; FICHA=${P}11; SERVICO=${P}12; SUPORTE=${P}13; SESSAO_EQUIPE=${P}19; SESSAO_SUPORTE=${P}20
CONTAS="'$DONA', '$SOCIA', '$ADMIN', '$GERENTE', '$RECEPCAO', '$PROF', '$CLIENTE', '$ESTRANHO', '$EQUIPE'"

limpar() {
  $DB -v ON_ERROR_STOP=1 <<SQL >/dev/null
set client_min_messages = warning;
begin;
drop trigger if exists quebra_3596 on public.platform_audit_log;
drop function if exists private.prova_3596_quebra();
set local session_replication_role = replica;
delete from public.platform_audit_log where target_shop_id = '$LOJA';
delete from private.brizu_sessoes_de_suporte where shop_id = '$LOJA';
delete from auth.sessions where user_id in ($CONTAS);
delete from public.services where shop_id = '$LOJA';
delete from public.business_hours where shop_id = '$LOJA';
delete from public.clients where shop_id = '$LOJA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
delete from public.user_roles where user_id in ($CONTAS);
delete from public.profiles where id in ($CONTAS);
delete from auth.users where id in ($CONTAS);
commit;
SQL
  echo "limpo: rastro do suporte (conexão nova)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null 2>&1
$DB -v ON_ERROR_STOP=1 <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at, created_at)
select c, 'p3596-' || c || '@teste.invalid', now(), now() from unnest(array[$CONTAS]::uuid[]) c;
-- a sessão de cada pessoa tem o id dela; a do suporte é outra, na conta da dona
insert into auth.sessions (id, user_id, created_at, updated_at, aal)
select c, c, now(), now(), 'aal1'::auth.aal_level from unnest(array[$CONTAS]::uuid[]) c
union all select '$SESSAO_EQUIPE'::uuid, '$EQUIPE'::uuid, now(), now(), 'aal2'::auth.aal_level union all select '$SESSAO_SUPORTE'::uuid, '$DONA'::uuid, now(), now(), 'aal1'::auth.aal_level;
insert into public.user_roles (user_id, role) values ('$EQUIPE', 'super_admin');
insert into public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at)
values (array['barbearia'], '$LOJA', '$DONA', 'Prova 3596', 'prova-3596', 'active', now() + interval '7 days');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'owner'),
  ('$LOJA', '$ADMIN', 'admin'), ('$LOJA', '$GERENTE', 'manager'), ('$LOJA', '$RECEPCAO', 'reception'), ('$LOJA', '$PROF', 'professional');
insert into public.clients (id, shop_id, name, phone, auth_user_id) values ('$FICHA', '$LOJA', 'Ficha 3596', '+5511900003596', '$CLIENTE');
insert into public.services (id, shop_id, name, price, duration_minutes) values ('$SERVICO', '$LOJA', 'Corte', 50, 30);
insert into private.brizu_sessoes_de_suporte (id, user_id, shop_id, ator, ator_sessao, motivo, session_id, vale_ate)
values ('$SUPORTE', '$DONA', '$LOJA', '$EQUIPE', '$SESSAO_EQUIPE', 'prova', '$SESSAO_SUPORTE', now() + interval '20 minutes');
commit;
SQL

# conta_da <conta | anon> <sessão> [sql]...: os pedidos de uma pessoa, em ordem, numa conexão nova. Cada pedido é "caminho método sql",
# numa transação própria que passa pelo gancho; a recusa vira uma linha "ERROR: ..." e não derruba o pedido seguinte.
# O 2>&1 é de dentro do contêiner: de fora, o docker entrega a recusa e a resposta por canais separados, às vezes fora de ordem
conta_da() {
  case "$1" in anon) PAPEL=anon; DADOS='{"role":"anon"}' ;;
    *) PAPEL=authenticated; DADOS="{\"sub\":\"$1\",\"role\":\"authenticated\",\"session_id\":\"$2\",\"aal\":\"${AAL:-aal1}\"}" ;; esac
  shift 2
  { echo "set session authorization authenticator;"
    for PEDIDO in "$@"; do
      CAMINHO=${PEDIDO%% *}; RESTO=${PEDIDO#* }; METODO=${RESTO%% *}
      cat <<SQL
begin;
select from set_config('request.jwt.claims', '$DADOS', true) a, set_config('request.path', '$CAMINHO', true) b, set_config('request.method', '$METODO', true) c;
set local role $PAPEL;
select from public.brizu_barrar_sessao_revogada();
${RESTO#* }
commit;
SQL
    done; } | docker exec -i "$CT" sh -c 'psql -X -U supabase_admin -d postgres -qAt 2>&1' | grep -v 'current transaction is aborted' || true
}
rastros() { echo "select count(*) from public.platform_audit_log where target_shop_id = '$LOJA' and action = 'support.change';" | $DB; }
preco() { echo "select price::int from public.services where id = '$SERVICO';" | $DB; }
falhou() { echo "FALHOU: $1"; exit 1; }

# <nome> <conta> <sessão> <o que responde: serviço, expediente e leitura do registro; "-" é recusa>
DIA=0
confere() {
  R=$(conta_da "$2" "$3" \
    "/services PATCH with m as (update public.services set price = price + 1 where id = '$SERVICO' returning 1) select 's' || count(*) from m;" \
    "/rpc/salvar_expediente_cas POST select 'e' || length(public.salvar_expediente_cas('$LOJA', '[{\"weekday\":$DIA,\"closed\":true,\"antes\":null}]')::text);" \
    "/platform_audit_log GET select 'l' || count(*) from public.platform_audit_log where target_shop_id = '$LOJA';")
  VEIO=$(printf '%s\n' "$R" | sed 's/^ERROR.*/-/' | grep -E '^(-|[sel][0-9]+)$' | tr '\n' ' ')
  [ "$VEIO" = "$4 " ] || falhou "$1: esperado '$4', veio '$VEIO': $R"
  case "$4" in *e0*) DIA=$((DIA + 1)) ;; esac
}
confere suporte       "$DONA"     "$SESSAO_SUPORTE" "s1 e0 l0"
[ "$(rastros)" = 2 ] || falhou "o suporte mudou duas linhas e deixou $(rastros) rastros"
confere dona          "$DONA"     "$DONA"     "s1 e0 l0"
confere sócia         "$SOCIA"    "$SOCIA"    "s1 e0 l0"
confere administração "$ADMIN"    "$ADMIN"    "s1 e0 l0"
confere gerente       "$GERENTE"  "$GERENTE"  "s0 e0 l0"
confere recepção      "$RECEPCAO" "$RECEPCAO" "s0 - l0"
confere profissional  "$PROF"     "$PROF"     "s0 - l0"
confere cliente       "$CLIENTE"  "$CLIENTE"  "s0 - l0"
confere estranho      "$ESTRANHO" "$ESTRANHO" "s0 - l0"
confere visitante     anon        ""          "- - -"
# a plataforma lê o registro, e continuam sendo só os dois do suporte: nenhum outro papel deixou rastro
confere "plataforma sem segundo fator" "$EQUIPE" "$EQUIPE" "s0 - l0"
AAL=aal2; confere plataforma "$EQUIPE" "$SESSAO_EQUIPE" "s0 - l2"; AAL=aal1

# ATAQUE: o registro falha. O pedido do suporte cai inteiro, e outra conexão não acha nada gravado; a dona segue
$DB -v ON_ERROR_STOP=1 <<SQL
create function private.prova_3596_quebra() returns trigger language plpgsql as 'begin raise exception ''registro fora''; end';
create trigger quebra_3596 before insert on public.platform_audit_log for each row
  when (new.target_shop_id = '$LOJA') execute function private.prova_3596_quebra();
SQL
ERA=$(preco); MUDA="update public.services set price = price + 1 where id = '$SERVICO';"
R=$(conta_da "$DONA" "$SESSAO_SUPORTE" "/services PATCH $MUDA")
case "$R" in *"registro fora"*) ;; *) falhou "o suporte gravou com o registro fora: $R" ;; esac
[ "$(preco)" = "$ERA" ] || falhou "o serviço mudou sem rastro"
R=$(conta_da "$DONA" "$DONA" "/services PATCH $MUDA"); [ -z "$R" ] && [ "$(preco)" = "$((ERA + 1))" ] || falhou "a dona dependeu do registro: $R"
$DB -v ON_ERROR_STOP=1 -c "drop trigger quebra_3596 on public.platform_audit_log" -c "drop function private.prova_3596_quebra()"

# sem impasse: com uma gravação do suporte aberta, encerrar não espera; a gravação confirma depois, com o rastro
ANTES=$(rastros)
conta_da "$DONA" "$SESSAO_SUPORTE" "/services PATCH $MUDA select from pg_sleep(8);" > /dev/null & GRAVA=$!
R=$($DB -v ON_ERROR_STOP=1 2>&1 <<SQL
set lock_timeout = '1s';
do \$\$ begin
  for i in 1..100 loop
    perform pg_stat_clear_snapshot();
    exit when exists (select 1 from pg_stat_activity where wait_event = 'PgSleep' and query = 'select from pg_sleep(8);');
    perform pg_sleep(0.1);
  end loop;
end \$\$;
select pg_stat_clear_snapshot() \\g /dev/null
select 'aberta=' || count(*) from pg_stat_activity where wait_event = 'PgSleep' and query = 'select from pg_sleep(8);';
select 'encerrou=' || public.brizu_suporte_encerrar('$SUPORTE', '$EQUIPE');
SQL
) || true
wait "$GRAVA"
[ "$R" = "aberta=1
encerrou=true" ] || falhou "encerrar esperou a gravação aberta: $R"
[ "$(($(rastros) - ANTES))" = 1 ] || falhou "a gravação que estava aberta ficou sem rastro"
# e o pedido seguinte da sessão encerrada já não grava
ERA=$(preco); conta_da "$DONA" "$SESSAO_SUPORTE" "/services PATCH $MUDA" > /dev/null
[ "$(preco)" = "$ERA" ] || falhou "a sessão encerrada gravou"

echo "ok: só o suporte deixa rastro, e sem rastro ele não grava"
