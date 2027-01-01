#!/bin/sh
# Prova de CONCORRÊNCIA (Supabase local) da migração 20261124002420 (troca de
# telefone da conta leva o número às fichas). Duas sessões de verdade:
#   A (a loja) trava a ficha da conta numa transação aberta;
#   B (a conexão do Auth, supabase_auth_admin) confirma a troca com o código.
# B NÃO espera A até o fim nem falha: a espera pela ficha tem limite (2 s), a
# confirmação passa e a troca vira pendência; depois que A termina, a rotina
# de cadastro (private.brizu_cadastro_religar_pendentes) leva o número à ficha
# e apaga a pendência. (Achado ALTO do Codex, rodada 1.)
# Rodar: sh tests/sql/troca-de-telefone-concorrencia.sh   (apaga os dados no fim)
# Limpeza de execução morta: sh tests/sql/troca-de-telefone-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1"
# a conexão do Auth é simulada com SET SESSION AUTHORIZATION, que pede superusuário
DBA="docker exec -i $CT psql -X -U supabase_admin -d postgres -At -v ON_ERROR_STOP=1"
# marcadores fixos desta prova (nenhum dado real usa estes ids nem este e-mail)
DONA=c2000000-0000-4000-8000-000000002420
CONTA=c2000000-0000-4000-8000-000000002421
LOJA=c2000000-0000-4000-8000-000000002422
FICHA=c2000000-0000-4000-8000-000000002423
EMAIL=conc-troca-2420@teste.invalid

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

# A segura a trava até a prova soltar (pg_sleep de 10 min só para não ficar presa se a prova morrer). Antes eram
# 8 s fixos, a contar de antes do docker exec de B: num PC carregado cada docker exec levou de 10 a 36 s (medido
# em 24/12 e 25/12), A terminava antes de B começar, e a prova falhava sem defeito (sem concorrência nenhuma). O
# prazo do produto é outro, de 2 s (migração 20261124002420): aqui ele é medido no relógio do banco, sem a partida do
# docker exec.
soltar_a() {
  $DB -c "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'conc-troca-2420-a'" >/dev/null
}
a_segura() {
  [ "$($DB -c "select count(*) from pg_stat_activity where application_name = 'conc-troca-2420-a' and state = 'active' and query like '%pg_sleep%'")" = "1" ]
}
limpar() {
  soltar_a || true
  $DB <<SQL >/dev/null
delete from private.brizu_troca_fichas_pendente where user_id = '$CONTA';
delete from public.clients where id = '$FICHA';
delete from public.shops where id = '$LOJA';
delete from auth.users where id in ('$DONA', '$CONTA') and email like 'conc-troca-2420%@teste.invalid';
SQL
  echo "limpo: troca de telefone (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null
$DB <<SQL >/dev/null
insert into auth.users (id, email, email_confirmed_at) values ('$DONA', 'conc-troca-2420-dona@teste.invalid', now());
insert into auth.users (id, email, phone, phone_confirmed_at)
values ('$CONTA', '$EMAIL', '5511977782420', now() - interval '1 day');
insert into public.shops (ramos, id, owner_id, name, slug, trial_ends_at)
values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Prova Concorrência Troca', 'prova-conc-troca-2420', now() + interval '10 days');
insert into public.clients (id, shop_id, name, phone, auth_user_id)
values ('$FICHA', '$LOJA', 'Ficha da conta', '11977782420', '$CONTA');
-- uma pendência velha da mesma conta (outro número), que a sessão A também segura
insert into private.brizu_troca_fichas_pendente (user_id, novo) values ('$CONTA', '11977700000');
SQL

# A: trava a ficha E a pendência velha da conta (conexão marcada pelo
# application_name): a confirmação não pode esperar nem uma nem outra
docker exec -i -e PGAPPNAME=conc-troca-2420-a $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
begin;
select 1 from private.brizu_troca_fichas_pendente where user_id = '$CONTA' for update;
select 1 from public.clients where id = '$FICHA' for update;
select pg_sleep(600);
commit;
SQL
PA=$!
# espera A estar DENTRO do pg_sleep (a trava da ficha já foi pega)
i=0
until a_segura || [ $i -ge 100 ]; do
  sleep 0.1; i=$((i + 1))
done
[ $i -lt 100 ] || { echo "FALHOU: a sessão A não pegou a trava a tempo"; exit 1; }

# B: o /otp e o /verify pela conexão do Auth, com a ficha travada por A
DUROU=$($DBA <<SQL | tail -1
set statement_timeout = '60s';
set session authorization supabase_auth_admin;
select clock_timestamp() as inicio \gset
update auth.users set phone_change = '5511977792420', phone_change_sent_at = now() where id = '$CONTA';
update auth.users set phone = '5511977792420', phone_change = '', phone_confirmed_at = now() where id = '$CONTA';
select round(extract(epoch from clock_timestamp() - :'inicio'::timestamptz) * 1000)::bigint;
SQL
)
a_segura || { echo "FALHOU: a sessão A soltou a ficha antes de a confirmação terminar (sem concorrência)"; exit 1; }

R=$($DB -c "select (select phone from auth.users where id = '$CONTA') || '|' ||
                   (select phone from public.clients where id = '$FICHA') || '|' ||
                   (select count(*) from private.brizu_troca_fichas_pendente where user_id = '$CONTA' and novo = '11977792420')")
[ "$R" = "5511977792420|11977782420|1" ] || { echo "FALHOU: com a ficha travada, esperado conta trocada, ficha igual e 1 pendência; veio $R"; exit 1; }
# (2 s para a ficha e, se ela não chegou, até 3 s ao todo para deixar a pendência: migração 20261124002420. É tempo
# do banco, sem a partida do docker exec: com o PC cheio deu 2,2 s)
[ "$DUROU" -lt 3000 ] || { echo "FALHOU: a confirmação esperou a transação da loja ($DUROU ms)"; exit 1; }

soltar_a
wait $PA || true
$DB -c "select private.brizu_cadastro_religar_pendentes();" >/dev/null
R=$($DB -c "select (select phone from public.clients where id = '$FICHA') || '|' ||
                   (select count(*) from private.brizu_troca_fichas_pendente where user_id = '$CONTA')")
[ "$R" = "11977792420|0" ] || { echo "FALHOU: depois da rotina, esperado ficha com o número novo e 0 pendência (a velha também some); veio $R"; exit 1; }
echo "ok: troca com ficha travada vira pendência em ${DUROU} ms e a rotina completa"

# 2) trava de TABELA (manutenção com ACCESS EXCLUSIVE em public.clients) e
# lock_timeout 0 na conexão: aplicar devolve 'pendente' dentro do prazo, sem
# esperar a manutenção (achado ALTO do Codex, rodada 3)
docker exec -i -e PGAPPNAME=conc-troca-2420-a $CT psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL &
begin;
lock table public.clients in access exclusive mode;
select pg_sleep(600);
commit;
SQL
PA=$!
i=0
until a_segura || [ $i -ge 100 ]; do
  sleep 0.1; i=$((i + 1))
done
[ $i -lt 100 ] || { echo "FALHOU: a sessão A não pegou a trava da tabela a tempo"; exit 1; }
R=$($DB <<SQL | tail -1
set statement_timeout = '60s';
set lock_timeout = 0;
select clock_timestamp() as inicio \gset
select private.brizu_troca_de_telefone_aplicar('$CONTA', '11977792420', clock_timestamp() + interval '2 seconds') as veio \gset
select :'veio' || '|' || round(extract(epoch from clock_timestamp() - :'inicio'::timestamptz) * 1000)::bigint;
SQL
)
a_segura || { echo "FALHOU: a sessão A soltou a tabela antes de aplicar terminar (sem concorrência)"; exit 1; }
DUROU=${R#*|}
R=${R%%|*}
soltar_a
wait $PA || true
[ "$R" = "pendente" ] || { echo "FALHOU: com a tabela travada, esperado pendente; veio $R"; exit 1; }
# (prazo de 2 s, medido no banco; 1 s de folga para os comandos)
[ "$DUROU" -lt 3000 ] || { echo "FALHOU: aplicar esperou a trava da tabela ($DUROU ms)"; exit 1; }
echo "ok: com a tabela travada, aplicar devolve pendente em ${DUROU} ms"
