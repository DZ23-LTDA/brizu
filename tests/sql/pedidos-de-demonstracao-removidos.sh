#!/bin/sh
# Prova da migração 20261124003384 (R64): public.demo_requests sai do banco, sem apagar
# pedido de ninguém calado.
#   1. depois das migrações a tabela não existe, e o passo 118 do pré-voo aprova;
#   2. o rollback a recria vazia, com RLS, e ninguém grava nela pela API;
#   3. com UMA linha, o passo 118 reprova, a migração recusa e a linha continua lá;
#   4. sem a linha, a migração roda e a tabela sai de novo.
# Os BEGIN;/COMMIT; dos arquivos saem na leitura: tudo roda numa transação desfeita no
# fim. Nada fica gravado, e o --limpar não tem o que apagar.
# Rodar: sh tests/sql/pedidos-de-demonstracao-removidos.sh (contêiner OBRIGATÓRIO, o
# test-db-local define BRIZU_DB_CONTAINER).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
NOME="${BRIZU_DB_NOME:-postgres}"
HOST="${BRIZU_DB_HOST:+-h $BRIZU_DB_HOST}"
if [ "${1:-}" = "--limpar" ]; then
  echo "limpo: pedidos de demonstração removidos (a prova roda numa transação desfeita)"
  exit 0
fi
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
MIGRACAO="$RAIZ/supabase/migrations/20261124003384_brizu_remove_pedidos_de_demonstracao.sql"
VOLTA="$RAIZ/docs/deploy/rollback/20261124003384-recria-pedidos-de-demonstracao.sql"
for f in "$MIGRACAO" "$VOLTA"; do
  grep -q '^BEGIN;$' "$f" && grep -q '^COMMIT;$' "$f" \
    || { echo "FALHOU: $f não existe ou está sem BEGIN;/COMMIT;"; exit 1; }
done
PASSO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 118\) /)} p' "$RAIZ/docs/deploy/pre-voo-migracoes.sql")
[ -n "$PASSO" ] || { echo "FALHOU: passo 118 não encontrado no pré-voo"; exit 1; }
sem_transacao() { sed '/^BEGIN;$/d;/^COMMIT;$/d' "$1"; }
AUSENTE="do \$\$ begin
  if to_regclass('public.demo_requests') is not null then raise exception 'demo_requests ainda existe'; end if;
end \$\$;"

# shellcheck disable=SC2086
SAIDA=$({
  echo '\set ON_ERROR_STOP on'
  echo 'begin;'
  printf '%s\n' "$AUSENTE" "$PASSO"
  sem_transacao "$VOLTA"
  cat <<'SQL'
do $$
declare
  v_papel text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.demo_requests'::regclass) then
    raise exception 'RLS não voltou ligado';
  end if;
  foreach v_papel in array array['anon', 'authenticated'] loop
    begin
      execute format('set local role %I', v_papel);
      insert into public.demo_requests (name, phone) values ('Robô', '61900000000');
      raise exception '% gravou em demo_requests', v_papel;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
insert into public.demo_requests (name, phone) values ('Prova 3384', '61900000000');
\set ON_ERROR_STOP off
savepoint passo118;
SQL
  printf '%s\n' "$PASSO"
  echo 'rollback to savepoint passo118;'
  sem_transacao "$MIGRACAO"
  cat <<'SQL'
rollback to savepoint passo118;
\set ON_ERROR_STOP on
do $$
begin
  if (select count(*) from public.demo_requests) <> 1 then
    raise exception 'a linha plantada não ficou depois da recusa';
  end if;
end $$;
delete from public.demo_requests;
SQL
  sem_transacao "$MIGRACAO"
  printf '%s\n' "$AUSENTE"
  echo 'rollback;'
  echo "select 'ok: pedidos de demonstração removidos';"
} | docker exec -i "$CT" psql -X -U postgres -d "$NOME" $HOST -qAt 2>&1) || {
  printf '%s\n' "$SAIDA"
  echo "FALHOU: pedidos de demonstração removidos"
  exit 1
}
tem() {
  printf '%s\n' "$SAIDA" | grep -q "$1" && return 0
  printf '%s\n' "$SAIDA"
  echo "FALHOU: pedidos de demonstração removidos (faltou: $1)"
  exit 1
}
tem '^ok: pedidos de demonstração removidos$'
tem 'APROVADO (passo 118): a tabela já não existe'
tem 'ERROR:  REPROVADO (passo 118): demo_requests tem 1 linha(s)'
tem 'ERROR:  3384: demo_requests tem 1 linha(s) e nada foi apagado'
# só os dois erros esperados (os comandos ignorados até o ROLLBACK TO não contam)
[ "$(printf '%s\n' "$SAIDA" | grep 'ERROR:' | grep -vc 'current transaction is aborted')" = 2 ] \
  || { printf '%s\n' "$SAIDA"; echo "FALHOU: erro fora dos dois esperados"; exit 1; }
echo "ok: pedidos de demonstração removidos (migração, rollback e passo 118 do pré-voo)"
