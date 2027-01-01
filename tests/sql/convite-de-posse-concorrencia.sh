#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003321: dois resgates ao mesmo tempo, com DOIS convites ativos
# da mesma loja (como sobravam antes dela), e a revogação chegando no meio de um resgate.
#   A resgata o convite 1 numa transação aberta e só dá COMMIT quando vê B e C presos na trava;
#   B resgata o convite 2 no meio: espera A e recebe already_claimed (nunca vira dona, nem dá impasse);
#   C revoga no meio: espera A e é recusada (a loja com dona não volta para o catálogo).
# Rodar: sh tests/sql/convite-de-posse-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/convite-de-posse-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
# superusuário: a massa entra e sai sem os gatilhos (session_replication_role)
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
LOJA=c3321000-0000-4000-8000-000000000001
ANA=c3321000-0000-4000-8000-000000000002
BIA=c3321000-0000-4000-8000-000000000003
IMPORTADOR=c3321000-0000-4000-8000-000000000004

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
delete from public.shop_claim_invites where shop_id = '$LOJA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.user_roles where user_id in ('$ANA', '$BIA', '$IMPORTADOR');
delete from public.shops where id = '$LOJA';
delete from auth.users where id in ('$ANA', '$BIA', '$IMPORTADOR');
commit;
SQL
  echo "limpo: convite de posse (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA_A=$(mktemp); SAIDA_C=$(mktemp)
trap 'rm -f "$SAIDA_A" "$SAIDA_C"; limpar' EXIT
limpar >/dev/null

$DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at) values
  ('$ANA', 'posse-conc-ana@teste.invalid', now()), ('$BIA', 'posse-conc-bia@teste.invalid', now()),
  ('$IMPORTADOR', 'posse-conc-imp@teste.invalid', now());
insert into public.shops (ramos, id, owner_id, name, slug, claim_status)
values (ARRAY['barbearia'], '$LOJA', '$IMPORTADOR', 'Prova Posse', 'prova-posse-concorrencia', 'invited');
insert into public.shop_claim_invites (shop_id, token_hash, status, expires_at) values
  ('$LOJA', 'posse-conc-1', 'active', now() + interval '1 day'),
  ('$LOJA', 'posse-conc-2', 'active', now() + interval '1 day');
commit;
SQL

resgate() { echo "set role service_role; select 'r=' || case when ok then 'ok' else error end from public.redeem_shop_claim_invite('$1', '$2', array['$3']);"; }
# segura a transação até haver $1 sessões presas numa trava ao chamar as rotinas (sem contar com a pressa do PC)
esperar_presas() {
  cat <<SQL
reset role;
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if (select count(*) from pg_stat_activity where wait_event_type = 'Lock'
          and query ~ '(posse-conc-2|brizu_revogar_convite_de_posse).*($BIA|$LOJA)') >= $1 then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
SQL
}
( { echo "begin;"; resgate posse-conc-1 "$ANA" tattoo; echo "select 'travou';"; esperar_presas 2; echo "commit;"; } | $DB >"$SAIDA_A" 2>&1 ) &
PA=$!
i=0
until grep -qx 'travou' "$SAIDA_A"; do
  i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: o primeiro resgate não chegou à trava: $(cat "$SAIDA_A")"; exit 1; }
  sleep 0.5
done
( echo "set role service_role; select public.brizu_revogar_convite_de_posse('$LOJA');" | $DB >"$SAIDA_C" 2>&1 || true ) &
PC=$!
B=$(resgate posse-conc-2 "$BIA" salao | $DB) || { echo "FALHOU: o segundo resgate deu erro: $B"; exit 1; }
wait $PA || { echo "FALHOU: o primeiro resgate deu erro: $(cat "$SAIDA_A")"; exit 1; }
wait $PC

grep -qx 'r=ok' "$SAIDA_A" || { echo "FALHOU: o primeiro resgate não valeu ($(cat "$SAIDA_A"))"; exit 1; }
[ "$B" = "r=already_claimed" ] || { echo "FALHOU: o segundo resgate recebeu '$B'"; exit 1; }
grep -q 'já tem dona' "$SAIDA_C" || { echo "FALHOU: a revogação no meio do resgate não foi recusada: $(cat "$SAIDA_C")"; exit 1; }
FIM=$($DB -c "select (owner_id = '$ANA') || ' ' || claim_status || ' ' || ramos[1] || ' ' ||
  (select string_agg(status, ',' order by token_hash) from public.shop_claim_invites where shop_id = '$LOJA')
  from public.shops where id = '$LOJA'")
[ "$FIM" = "true claimed tattoo used,revoked" ] || { echo "FALHOU: estado final '$FIM'"; exit 1; }
echo "ok: convite de posse concorrência (segundo resgate e revogação esperam e são recusados)"
