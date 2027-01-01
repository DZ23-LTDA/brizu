#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003414: duas chaves de acesso, nenhum outro meio de entrar, e dois pedidos de remoção ao
# mesmo tempo. A remove uma e segura a transação; B espera e, quando A confirma, é recusada: a conta fica com uma chave.
# Rodar: sh tests/sql/ultima-chave-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/ultima-chave-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3414000-0000-4000-8000-000000000001
K1=c3414000-0000-4000-8000-0000000000a1
K2=c3414000-0000-4000-8000-0000000000a2

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from public.user_passkeys where user_id = '$CONTA';
delete from public.user_roles where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: última chave (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT
limpar >/dev/null
$DB <<SQL
insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at) values ('$CONTA', 'chave-3414@teste.invalid', '', now(), now());
insert into public.user_passkeys (id, user_id, credential_id, public_key, counter) values ('$K1', '$CONTA', 'c3414-1', 'x', 0), ('$K2', '$CONTA', 'c3414-2', 'x', 0);
SQL

esperar_preso() {
  cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%brizu_remover_chave%$K2%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
SQL
}

( { echo "begin; select 'r=' || public.brizu_remover_chave('$CONTA', '$K1', null); select 'travou';"; esperar_preso; echo "commit;"; } | $DB >"$SAIDA" 2>&1 ) &
PA=$!
i=0
until grep -qx 'travou' "$SAIDA"; do
  i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira remoção não chegou à trava: $(cat "$SAIDA")"; exit 1; }
  sleep 0.5
done
R=$($DB -c "select 'r=' || public.brizu_remover_chave('$CONTA', '$K2', null);") || { echo "FALHOU: a segunda remoção deu erro: $R"; exit 1; }
wait $PA || { echo "FALHOU: a primeira remoção deu erro: $(cat "$SAIDA")"; exit 1; }
grep -qx 'r=removida' "$SAIDA" || { echo "FALHOU: a primeira remoção: $(cat "$SAIDA")"; exit 1; }
[ "$R" = "r=ultimo_meio" ] || { echo "FALHOU: a segunda remoção devia ser recusada, veio '$R'"; exit 1; }
N=$($DB -c "select count(*) from public.user_passkeys where user_id = '$CONTA';")
[ "$N" = "1" ] || { echo "FALHOU: a conta ficou com $N chaves"; exit 1; }

echo "ok: duas remoções ao mesmo tempo deixam a última chave de acesso"
