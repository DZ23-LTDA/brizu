#!/bin/sh
# 1.645 (20261124003645): duas entregas ao mesmo tempo. Uma mensagem tem uma resposta só, e nunca a da regra e a da Sofia.
# Só em banco descartável. Rodar: sh tests/sql/resposta-automatica-concorrencia.sh
# Limpeza de execução morta: o mesmo comando com --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i ${PGSEG:-} $CT psql -U postgres -d postgres -qAt -v ON_ERROR_STOP=1"
LOJA=00000000-0000-4000-8000-000000364501
CONV=00000000-0000-4000-8000-000000364502
limpar() {
  $DB -c "delete from public.domain_events where tenant_id='$LOJA';
          delete from public.rate_limit_buckets where key like 'wa:regra:%$CONV' or key = 'wa:regra:loja:$LOJA';
          delete from public.shops where id='$LOJA' and slug='conc-regra';
          delete from auth.users where id='$LOJA' and email='conc-3645@teste.invalid';" >/dev/null
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar
$DB -c "SET session_replication_role = replica;
  insert into auth.users (id, email) values ('$LOJA', 'conc-3645@teste.invalid');
  insert into public.shops (ramos, id, owner_id, name, slug, plan, plan_status, trial_ends_at, plan_expires_at)
  values (array['barbearia'], '$LOJA', '$LOJA', 'Conc', 'conc-regra', 'pro', 'active', now() - interval '60 days', now() + interval '20 days');
  insert into public.whatsapp_conversations (id, shop_id, phone) values ('$CONV', '$LOJA', '5561990003646');
  insert into public.whatsapp_auto_replies (shop_id, name, trigger_keywords, match_type, response_body, priority, active)
  select '$LOJA', k, array[k], 'contains', 'Resposta ' || k, 1, true from unnest(array['um', 'dois', 'tres']) k;
  insert into public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id, status)
  values ('$CONV', '$LOJA', 'inbound', 'dois', 'c-meta', 'delivered');" >/dev/null

# a gravação da Evolution só aceita o servidor
evolution() { echo "set request.jwt.claims = '{\"role\":\"service_role\"}'; select count(*) from public.persist_whatsapp_message_with_sofia_outbox('$LOJA', '$CONV', 'inbound', '$2', null, null, '$1', 'delivered', 'k:$1', '{\"event\":\"messages.upsert\"}');"; }
meta() { echo "select public.brizu_resposta_automatica('$LOJA', 'c-meta');"; }
# $1 com a transação aberta por 4 s; $2 chega no meio e tem de esperar a decisão da primeira
juntas() {
  $DB -c "begin; $1 select pg_sleep(4); commit;" >/dev/null &
  A=$!
  sleep 1
  $DB -c "$2" >/dev/null
  wait "$A"
}
# respostas da regra e vezes da Sofia para as mensagens recebidas em $1
saiu() {
  $DB -c "select (select count(*) from public.outbox_events o join public.whatsapp_messages m on o.aggregate_id = private.brizu_id_da_resposta_automatica(m.id)
                   where m.shop_id = '$LOJA' and m.external_id in ($1)) || ':' ||
                 (select count(*) from public.sofia_dispatch_outbox s join public.whatsapp_messages m on m.id = s.message_id
                   where m.shop_id = '$LOJA' and m.external_id in ($1))"
}
confere() { V=$(saiu "$2"); [ "$V" = "$3" ] || { echo "FALHOU: $1: regra:sofia veio $V, devia $3"; exit 1; }; }

juntas "$(evolution c-um um)" "$(evolution c-um um)"
confere "a mesma mensagem duas vezes pela Evolution" "'c-um'" "1:0"
juntas "$(meta)" "$(meta)"
confere "a mesma mensagem duas vezes pela API oficial" "'c-meta'" "1:0"
juntas "$(evolution c-a tres)" "$(evolution c-b tres)"
confere "duas mensagens da mesma regra: a primeira é da regra, a segunda da Sofia" "'c-a','c-b'" "1:1"
confere "a primeira" "'c-a'" "1:0"
echo "ok: resposta automática concorrência"
