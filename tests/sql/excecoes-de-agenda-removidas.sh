#!/bin/sh
# Prova da migração 20261124003010 (R52): professional_schedule_exceptions e as
# duas funções que gravavam nela saem do banco, sem apagar dado de dona calado.
#   1. depois das migrações, a tabela, as duas políticas e as funções
#      dz23_upsert_professional_exception e dz23_delete_professional_exception
#      não existem, e o passo 30 do pré-voo aprova ("a tabela já não existe");
#   2. o rollback (docs/deploy/rollback/20261124003010-...) recria tudo como o
#      schema inicial deixava: colunas, RLS, as duas políticas, os grants da
#      tabela e das funções, SECURITY DEFINER com search_path fixo;
#   3. com a tabela de volta e vazia, o passo 30 aprova;
#   4. com UMA linha na tabela, o passo 30 reprova e a migração recusa rodar
#      (a linha e a tabela continuam lá);
#   5. sem a linha, a migração roda e o estado do item 1 volta.
# Os BEGIN;/COMMIT; da migração e do rollback saem na leitura: tudo roda numa
# transação desfeita no fim (ROLLBACK), com SAVEPOINTs nos dois erros
# esperados. Nada fica gravado, e o --limpar não tem o que apagar.
# Rodar: sh tests/sql/excecoes-de-agenda-removidas.sh
# Quebra conferida: a guarda tirada da migração (4), o passo 30 sem o RAISE
# (4) ou uma política esquecida no rollback (2) faz a prova falhar.
# O contêiner é OBRIGATÓRIO (falha fechado antes de tocar em qualquer banco):
# o test-db-local define BRIZU_DB_CONTAINER; à mão, aponte para o banco
# descartável (BRIZU_DB_CONTAINER, BRIZU_DB_NOME, BRIZU_DB_HOST).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
NOME="${BRIZU_DB_NOME:-postgres}"
HOST="${BRIZU_DB_HOST:+-h $BRIZU_DB_HOST}"
if [ "${1:-}" = "--limpar" ]; then
  echo "limpo: exceções de agenda removidas (a prova roda numa transação desfeita)"
  exit 0
fi
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
PRE_VOO="$RAIZ/docs/deploy/pre-voo-migracoes.sql"
MIGRACAO="$RAIZ/supabase/migrations/20261124003010_brizu_remove_excecoes_de_agenda_mortas.sql"
VOLTA="$RAIZ/docs/deploy/rollback/20261124003010-recria-excecoes-de-agenda.sql"
for f in "$MIGRACAO" "$VOLTA"; do
  [ -f "$f" ] || { echo "FALHOU: $f não existe"; exit 1; }
  # a transação do arquivo sai na leitura; sem ela o arquivo não é o esperado
  grep -q '^BEGIN;$' "$f" && grep -q '^COMMIT;$' "$f" \
    || { echo "FALHOU: $f sem BEGIN;/COMMIT;"; exit 1; }
done
# o passo 30: do cabeçalho "-- 30)" até o cabeçalho do passo seguinte (ou o fim)
PASSO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 30\) /)} p' "$PRE_VOO")
[ -n "$PASSO" ] || { echo "FALHOU: passo 30 não encontrado em $PRE_VOO"; exit 1; }
sem_transacao() { sed '/^BEGIN;$/d;/^COMMIT;$/d' "$1"; }

# o estado sem a tabela (depois da 3010), conferido duas vezes
AUSENTE=$(cat <<'SQL'
do $$
begin
  if to_regclass('public.professional_schedule_exceptions') is not null then
    raise exception 'a tabela professional_schedule_exceptions ainda existe';
  end if;
  if exists (select 1 from pg_proc
              where proname in ('dz23_upsert_professional_exception',
                                'dz23_delete_professional_exception')) then
    raise exception 'uma função de exceção de agenda ainda existe';
  end if;
  if exists (select 1 from pg_policies where tablename = 'professional_schedule_exceptions') then
    raise exception 'sobrou política de professional_schedule_exceptions';
  end if;
end $$;
SQL
)

# shellcheck disable=SC2086
SAIDA=$({
  echo '\set ON_ERROR_STOP on'
  echo 'begin;'
  echo '-- 1. sem a tabela, e o passo 30 aprova'
  printf '%s\n' "$AUSENTE"
  printf '%s\n' "$PASSO"
  echo '-- 2. o rollback recria tudo como era'
  sem_transacao "$VOLTA"
  cat <<'SQL'
do $$
declare v text;
begin
  select string_agg(column_name || ':' || data_type, ',' order by column_name) into v
    from information_schema.columns
   where table_schema = 'public' and table_name = 'professional_schedule_exceptions';
  if v is distinct from 'created_at:timestamp with time zone,end_time:time without time zone,'
                     || 'exception_date:date,exception_type:text,id:uuid,professional_id:uuid,'
                     || 'reason:text,shop_id:uuid,start_time:time without time zone' then
    raise exception 'colunas recriadas diferentes: %', v;
  end if;
  if not (select relrowsecurity from pg_class
           where oid = 'public.professional_schedule_exceptions'::regclass) then
    raise exception 'RLS não voltou ligado';
  end if;
  select string_agg(policyname || ':' || cmd, ',' order by policyname) into v
    from pg_policies where tablename = 'professional_schedule_exceptions';
  if v is distinct from 'pse: members read:SELECT,pse: owner write:ALL' then
    raise exception 'políticas recriadas diferentes: %', v;
  end if;
  select string_agg(a::text, ',' order by a::text) into v
    from pg_class c, unnest(c.relacl) a
   where c.oid = 'public.professional_schedule_exceptions'::regclass;
  if v is distinct from 'authenticated=arwd/postgres,postgres=arwdDxtm/postgres,service_role=arwd/postgres' then
    raise exception 'grants da tabela diferentes: %', v;
  end if;
  select string_agg(p.proname || ':' || p.prosecdef || ':' || array_to_string(p.proconfig, ';')
                    || ':' || (select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a),
                    ' | ' order by p.proname) into v
    from pg_proc p
   where p.proname in ('dz23_upsert_professional_exception', 'dz23_delete_professional_exception');
  if v is distinct from
       'dz23_delete_professional_exception:true:search_path=pg_catalog:'
       || 'authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres | '
       || 'dz23_upsert_professional_exception:true:search_path=pg_catalog:'
       || 'authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres' then
    raise exception 'funções recriadas diferentes: %', v;
  end if;
end $$;
-- 3. vazia, o passo 30 aprova
SQL
  printf '%s\n' "$PASSO"
  cat <<'SQL'
-- 4. com uma linha: o passo 30 reprova e a migração recusa
do $$
begin
  if not exists (select 1 from public.professionals) then
    raise exception 'o banco de teste não tem profissional para plantar a linha';
  end if;
end $$;
insert into public.professional_schedule_exceptions
  (professional_id, shop_id, exception_date, exception_type, reason)
select p.id, p.shop_id, current_date + 3, 'day_off', 'prova R52'
  from public.professionals p order by p.id limit 1;
\set ON_ERROR_STOP off
savepoint passo30;
SQL
  printf '%s\n' "$PASSO"
  echo 'rollback to savepoint passo30;'
  echo 'savepoint migracao;'
  sem_transacao "$MIGRACAO"
  cat <<'SQL'
rollback to savepoint migracao;
\set ON_ERROR_STOP on
do $$
begin
  if (select count(*) from public.professional_schedule_exceptions) <> 1 then
    raise exception 'a linha plantada não ficou depois da recusa';
  end if;
end $$;
-- 5. sem a linha, a migração roda
delete from public.professional_schedule_exceptions;
SQL
  sem_transacao "$MIGRACAO"
  printf '%s\n' "$AUSENTE"
  echo 'rollback;'
  echo "select 'ok: exceções de agenda removidas';"
} | docker exec -i "$CT" psql -X -U postgres -d "$NOME" $HOST -qAt 2>&1) || {
  printf '%s\n' "$SAIDA"
  echo "FALHOU: exceções de agenda removidas"
  exit 1
}
falha() {
  printf '%s\n' "$SAIDA"
  echo "FALHOU: exceções de agenda removidas ($1)"
  exit 1
}
printf '%s\n' "$SAIDA" | grep -q '^ok: exceções de agenda removidas$' || falha "sem a linha de ok"
printf '%s\n' "$SAIDA" | grep -q 'APROVADO (passo 30): a tabela já não existe' \
  || falha "o passo 30 não aprovou sem a tabela"
printf '%s\n' "$SAIDA" | grep -q 'APROVADO (passo 30): professional_schedule_exceptions vazia' \
  || falha "o passo 30 não aprovou com a tabela vazia"
printf '%s\n' "$SAIDA" | grep -q 'ERROR:  REPROVADO (passo 30): professional_schedule_exceptions tem 1 linha(s)' \
  || falha "o passo 30 não reprovou com uma linha"
printf '%s\n' "$SAIDA" | grep -q 'ERROR:  R52: professional_schedule_exceptions tem 1 linha(s)' \
  || falha "a migração não recusou com uma linha"
# só os dois erros esperados: nenhum outro ERROR na saída (os comandos que o
# psql ignora depois de um erro, até o ROLLBACK TO SAVEPOINT, não contam)
[ "$(printf '%s\n' "$SAIDA" | grep 'ERROR:' | grep -vc 'current transaction is aborted')" = 2 ] \
  || falha "erro fora dos dois esperados"
echo "ok: exceções de agenda removidas (migração, rollback e passo 30 do pré-voo)"
