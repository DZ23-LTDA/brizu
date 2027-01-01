#!/bin/sh
# 1.274 (20261124003535): com o descarte aberto numa sessão, a fila continua reivindicando o que está pendente.
# Só em banco descartável. Rodar: sh tests/sql/filas-prazo-concorrencia.sh
# Limpeza de execução morta: o mesmo comando com --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i ${PGSEG:-} $CT psql -U postgres -d postgres -At -v ON_ERROR_STOP=1"
LOJA=00000000-0000-4000-8000-000000353501
limpar() {
  $DB -c "delete from public.domain_events where tenant_id='$LOJA';
          delete from public.shops where id='$LOJA' and slug='conc-filas-prazo';
          delete from auth.users where id='$LOJA' and email='conc-3535@teste.invalid';" >/dev/null
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar
$DB -c "SET session_replication_role = replica;
  insert into auth.users (id, email) values ('$LOJA', 'conc-3535@teste.invalid');
  insert into public.shops (ramos, id, owner_id, name, slug) values (array['barbearia'], '$LOJA', '$LOJA', 'Conc', 'conc-filas-prazo');
  with e as (
    insert into public.domain_events (tenant_id, aggregate_type, aggregate_id, event_type, payload, created_at)
    select '$LOJA', 'whatsapp_message', gen_random_uuid(), 'WHATSAPP_REPLY_REQUESTED', '{}',
           now() - case when g <= 2000 then interval '100 days' else interval '0' end
      from generate_series(1, 2003) g returning id, aggregate_id, created_at)
  insert into public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload, created_at, processed_at)
  select '$LOJA', id, 'WHATSAPP_REPLY_REQUESTED', aggregate_id, 'whatsapp',
         (case when created_at < now() - interval '1 day' then 'DELIVERED' else 'PENDING' end)::public.outbox_status,
         '{}', created_at, case when created_at < now() - interval '1 day' then created_at end from e;" >/dev/null
# A: o descarte, com a transação aberta por 8 s
$DB -c "begin; select private.brizu_descartar_vencidos(); select pg_sleep(8); rollback;" >/dev/null &
A=$!
sleep 3
# B: a fila, com prazo curto: se esperasse o descarte, o prazo estouraria
PEGOU=$($DB -c "set statement_timeout = '3s'; begin;
  select count(*) from public.claim_outbox_events(100) where tenant_id = '$LOJA'; rollback;" | grep -E '^[0-9]+$')
wait "$A"
[ "$PEGOU" = "3" ] || { echo "FALHOU: a fila pegou $PEGOU de 3 com o descarte aberto"; exit 1; }
echo "ok: a fila anda durante o descarte"
