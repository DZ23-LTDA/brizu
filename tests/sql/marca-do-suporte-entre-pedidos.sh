#!/bin/sh
# Prova da 20261124003453: a marca do gancho (brizu.sem_suporte), que poupa a consulta por linha, não passa de um
# pedido para o outro na MESMA conexão, como no pool do PostgREST. Precisa de transações confirmadas (COMMIT): num
# roteiro .sql, que só desfaz, a marca sumiria de qualquer jeito. Nada fica gravado no banco.
# Rodar: sh tests/sql/marca-do-suporte-entre-pedidos.sh
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
# nada a limpar: nenhuma tabela é escrita
if [ "${1:-}" = "--limpar" ]; then exit 0; fi

SAIDA=$(docker exec -i "$CT" psql -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 <<'SQL'
create function pg_temp.pedido(_sessao text) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'session_id', _sessao)::text, true)
$f$;
create function pg_temp.diz(_o text) returns text language sql as $f$
  select _o || '=' || coalesce(private.brizu_sem_suporte()::text, 'nulo') || '/' || pg_backend_pid()
$f$;
-- 1º pedido: o gancho confere e marca
begin;
select from pg_temp.pedido('00000000-0000-4000-8453-0000000000a1');
select from private.brizu_barrar_porta_no_suporte('/clients', 'GET');
select pg_temp.diz('primeiro');
commit;
-- 2º pedido na mesma conexão, outro token, antes de o gancho rodar
begin;
select from pg_temp.pedido('00000000-0000-4000-8453-0000000000a2');
select pg_temp.diz('segundo');
commit;
-- 3º: o mesmo token do primeiro também começa sem marca
begin;
select from pg_temp.pedido('00000000-0000-4000-8453-0000000000a1');
select pg_temp.diz('terceiro');
commit;
-- sem token nenhum, vazio não é igual a vazio
begin;
select pg_temp.diz('sem_token');
commit;
SQL
)
PID=$(printf '%s\n' "$SAIDA" | sed -n 's|^primeiro=true/||p')
QUERO="primeiro=true/$PID
segundo=false/$PID
terceiro=false/$PID
sem_token=false/$PID"
if [ -z "$PID" ] || [ "$SAIDA" != "$QUERO" ]; then
  echo "FALHOU: a marca do gancho passou de um pedido para o outro"
  printf '%s\n' "$SAIDA"
  exit 1
fi

# Cada papel numa conexão NOVA, em que nenhum pedido rodou antes: a resposta é sim ou não, nunca vazia, sem o gancho e com ele.
# Cada conexão monta os próprios dados e desfaz tudo. Na ordem: membro, dona ou administração, gestão, balcão, dona principal,
# dona ou sócia, estoque; "/" separa o estabelecimento da conta e o outro da mesma dona.
papel() {
  docker exec -i "$CT" psql -X -U postgres -d postgres -qAt -v ON_ERROR_STOP=1 -v papel="$1" -v gancho="$2" <<'SQL'
begin;
set local session_replication_role = replica;
create temp table p (chave text primary key, id uuid default gen_random_uuid());
insert into p (chave) values ('dona'), ('suporte'), ('socia'), ('admin'), ('gerencia'), ('recepcao'), ('profissional'), ('cliente'), ('estranho'),
  ('a'), ('b'), ('sessao'), ('ator_sessao');
create function pg_temp.id(_c text) returns uuid language sql as 'select id from p where chave = _c';
insert into auth.users (id, email, email_confirmed_at) select id, chave || '.conexao@prova.invalid', now() from p
 where chave not in ('a', 'b', 'sessao', 'ator_sessao');
insert into public.user_roles (user_id, role) values (pg_temp.id('suporte'), 'super_admin');
insert into public.shops (ramos, id, name, slug, owner_id)
values (array['barbearia'], pg_temp.id('a'), 'Conexão A', 'prova-conexao-a', pg_temp.id('dona')), (array['barbearia'], pg_temp.id('b'), 'Conexão B', 'prova-conexao-b', pg_temp.id('dona'));
insert into public.shop_members (shop_id, user_id, role) values
  (pg_temp.id('a'), pg_temp.id('dona'), 'owner'), (pg_temp.id('b'), pg_temp.id('dona'), 'owner'), (pg_temp.id('a'), pg_temp.id('socia'), 'owner'),
  (pg_temp.id('a'), pg_temp.id('admin'), 'admin'), (pg_temp.id('a'), pg_temp.id('gerencia'), 'manager'),
  (pg_temp.id('a'), pg_temp.id('recepcao'), 'reception'), (pg_temp.id('a'), pg_temp.id('profissional'), 'professional');
insert into public.clients (shop_id, name, phone, auth_user_id) values (pg_temp.id('a'), 'Cliente', '11900000426', pg_temp.id('cliente'));
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values
  (pg_temp.id('sessao'), pg_temp.id(case :'papel' when 'suporte' then 'dona' else :'papel' end), now(), now(), 'aal1'),
  (pg_temp.id('ator_sessao'), pg_temp.id('suporte'), now(), now(), 'aal2');
insert into private.brizu_sessoes_de_suporte (user_id, shop_id, ator, ator_sessao, motivo, session_id, vale_ate)
select pg_temp.id('dona'), pg_temp.id('a'), pg_temp.id('suporte'), pg_temp.id('ator_sessao'), 'prova', pg_temp.id('sessao'), now() + interval '5 minutes'
 where :'papel' = 'suporte';
set local session_replication_role = origin;
grant select on p to authenticated;
select case when current_setting('brizu.sem_suporte', true) is null then '' else 'CONEXAO-USADA ' end as nova \gset
select from set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'session_id', pg_temp.id('sessao'),
  'sub', pg_temp.id(case :'papel' when 'suporte' then 'dona' else :'papel' end))::text, true) a,
  set_config('request.path', '/clients', true) b, set_config('request.method', 'GET', true) c;
set local role authenticated;
\if :gancho
select from public.brizu_barrar_sessao_revogada();
\endif
select :'nova' || :'papel' || '=' || string_agg((select string_agg(coalesce(left(r::text, 1), 'NULO'), '' order by n) from unnest(array[
         public.is_shop_member(l.id, auth.uid()), public.is_shop_owner(l.id, auth.uid()), public.is_shop_manager(l.id, auth.uid()),
         public.is_shop_staff(l.id, auth.uid()), public.is_shop_primary_owner(l.id, auth.uid()), public.brizu_dona_da_loja(l.id, auth.uid()),
         public.can_manage_inventory(l.id)]) with ordinality u (r, n)), '/' order by l.chave)
  from p l where l.chave in ('a', 'b');
rollback;
SQL
}
for GANCHO in 0 1; do
  for QUERO in suporte=ttttttt/fffffff dona=ttttttt/ttttttt socia=ttttftt/fffffff admin=ttttfft/fffffff gerencia=tfttfft/fffffff \
               recepcao=tfftfff/fffffff profissional=tffffff/fffffff cliente=fffffff/fffffff estranho=fffffff/fffffff; do
    VEIO=$(papel "${QUERO%%=*}" "$GANCHO")
    [ "$VEIO" = "$QUERO" ] || { echo "FALHOU: em conexão nova (gancho=$GANCHO) esperado $QUERO, veio $VEIO"; exit 1; }
  done
done
echo "ok: a marca do suporte vale só no pedido em que o gancho conferiu"
