#!/bin/sh
# Prova da migração 20261124002990 (R50 lote 4): os 14 prazos de retenção da
# Sofia ligados, e as duas ferramentas do deploy que dependem deles.
#   1. a tabela private.brizu_retencao_sofia tem os 14 itens ligados, cada um
#      no prazo decidido pela dona (21/12/2026);
#   2. para cada um dos 14 itens (a fila: o payload), uma
#      linha um dia ALÉM do prazo e outra um dia AQUÉM (mais as exceções da
#      regra: oportunidade convertida, ação pendente e conversa da equipe com
#      mensagem recente);
#   3. o passo 29 do pré-voo conta exatamente as linhas além do prazo (as
#      plantadas a mais por item, sobre o que o banco já tinha);
#   4. a limpeza diária (private.brizu_limpar_sofia) apaga as de além do prazo
#      e mantém as de aquém e as exceções, grava por item quantas linhas
#      tratou (private.brizu_limpeza_sofia_resultado) e a saúde mostra isso;
#   4b. o passo 29b (o portão do push) aprova abaixo do limite e reprova
#      acima dele (limite baixado a 0 na prova), com as contagens do passo 29;
#   5. o roteiro manual em lotes (docs/deploy/limpeza-sofia-em-lotes-
#      20261124002990.sql) apaga o mesmo: depois dele, a limpeza diária não
#      acha mais nada nos 14 itens, e nada dentro do prazo saiu.
# Tudo numa transação desfeita no fim (ROLLBACK), com um SAVEPOINT entre 4 e 5:
# nada fica gravado, e o --limpar não tem o que apagar.
# Rodar: sh tests/sql/retencao-da-sofia-ligada.sh
# Quebra conferida: um prazo trocado na migração (1), um critério trocado no
# passo 29 (3) ou no roteiro em lotes (5) faz a prova falhar.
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
  echo "limpo: retenção da Sofia ligada (a prova roda numa transação desfeita)"
  exit 0
fi
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
PRE_VOO="$RAIZ/docs/deploy/pre-voo-migracoes.sql"
LOTES="$RAIZ/docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql"
# o passo 29: do cabeçalho "-- 29)" até o cabeçalho do passo seguinte (ou o fim)
PASSO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 29\) /)} p' "$PRE_VOO" | sed 's/;[[:space:]]*$//')
[ -n "$PASSO" ] || { echo "FALHOU: passo 29 não encontrado em $PRE_VOO"; exit 1; }
# o passo 29b (o portão que reprova acima de 100 mil): as contagens têm de ser
# as do passo 29, sem mudança
PORTAO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 29b\) /)} p' "$PRE_VOO")
[ -n "$PORTAO" ] || { echo "FALHOU: passo 29b não encontrado em $PRE_VOO"; exit 1; }
CTE29=$(printf '%s\n' "$PASSO" | sed -n '/^with c as ($/,/^)$/p' | sed '1d;$d' | tr -d ' \t\n')
CTE29B=$(printf '%s\n' "$PORTAO" | sed -n '/^  WITH c AS ($/,/^  )$/p' | sed '1d;$d' | tr -d ' \t\n')
[ -n "$CTE29" ] && [ "$CTE29" = "$CTE29B" ] \
  || { echo "FALHOU: as contagens do passo 29b não são as do passo 29"; exit 1; }
# o mesmo portão com o limite em 0: com o plantio, tem de reprovar
PORTAO_BAIXO=$(printf '%s\n' "$PORTAO" | sed 's/> 100000/> 0/g')
[ "$PORTAO_BAIXO" != "$PORTAO" ] || { echo "FALHOU: limite do passo 29b não achado"; exit 1; }
[ -f "$LOTES" ] || { echo "FALHOU: $LOTES não existe"; exit 1; }
LOJA=c2000000-0000-4000-8000-000000002990
DONA=c2000000-0000-4000-8000-000000002991

# shellcheck disable=SC2086
SAIDA=$({
  cat <<SQL
\set ON_ERROR_STOP on
begin;

-- 1. os prazos decididos
do \$\$
begin
  if (select array_agg(item || ':' || dias order by item) from private.brizu_retencao_sofia where ligado)
     is distinct from array[
       'action_recommendations:180', 'audit_log:180', 'confirmacoes:30',
       'customer_profiles:365', 'fila_payload:7', 'manager_snapshots:365',
       'opportunities:180', 'quality_events:90', 'relationship_health:365',
       'relationship_hint_events:180', 'return_drift_snapshots:365',
       'return_predictions:365', 'sofia_actions:365', 'threads_equipe:365']
     or (select count(*) from private.brizu_retencao_sofia) <> 14 then
    raise exception 'prazos ligados errados: %',
      (select array_agg(item || ':' || dias || ':' || ligado order by item) from private.brizu_retencao_sofia);
  end if;
end \$\$;

-- 3 (antes): o que o passo 29 já conta no banco
create temp view passo_29 as
SQL
  printf '%s\n' "$PASSO"
  cat <<SQL
;
create temp table antes as select item, linhas from passo_29;

-- 2. plantio: item, tabela, se tem de sair (fora do prazo) e o id
-- modo 'linha': sai = a linha some; 'payload' (fila): sai = o payload vira {}
create temp table plantio (item text, tabela text, sai boolean, id uuid, chave text default 'id',
                           modo text default 'linha');
insert into auth.users (id, email, email_confirmed_at) values ('$DONA', 'retencao-sofia-2990@teste.invalid', now());
insert into public.shops (ramos, id, owner_id, name, slug, trial_ends_at)
values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Prova retenção 2990', 'prova-retencao-2990', now() + interval '10 days');

-- fichas reais para as análises da Sofia que exigem ficha existente
-- (trigger exige_ficha_que_existe da 20261124003599): cada tabela com customer_id
-- planta uma linha "sai" (ficha A) e uma "fica" (ficha B), e UNIQUE(shop_id, customer_id) exige ids distintos
insert into public.clients (id, shop_id, name, phone) values
  ('c2000000-0000-4000-8000-0000000029a1', '$LOJA', 'Ficha prova 2990 A', '5523900029901'),
  ('c2000000-0000-4000-8000-0000000029a2', '$LOJA', 'Ficha prova 2990 B', '5523900029902');

-- fila: o payload da entregue há mais de 7 dias (da chegada) é zerado; o da
-- de 6 dias fica
insert into public.whatsapp_conversations (id, shop_id, phone, contact_name)
values ('c2000000-0000-4000-8000-000000002993', '$LOJA', '5523900002990', 'Prova 2990');
insert into public.whatsapp_messages (id, conversation_id, shop_id, direction, body) values
  ('c2000000-0000-4000-8000-000000002994', 'c2000000-0000-4000-8000-000000002993', '$LOJA', 'inbound', 'oi 8d'),
  ('c2000000-0000-4000-8000-000000002995', 'c2000000-0000-4000-8000-000000002993', '$LOJA', 'inbound', 'oi 6d');
with ins as (
  insert into public.sofia_dispatch_outbox
    (shop_id, conversation_id, message_id, idempotency_key, payload, status, attempts,
     dispatched_at, created_at, updated_at)
  values
    ('$LOJA', 'c2000000-0000-4000-8000-000000002993', 'c2000000-0000-4000-8000-000000002994',
     'prova-2990-8d', '{"data": {"texto": "oi"}}'::jsonb, 'succeeded', 1,
     now() - interval '8 days', now() - interval '8 days', now() - interval '8 days'),
    ('$LOJA', 'c2000000-0000-4000-8000-000000002993', 'c2000000-0000-4000-8000-000000002995',
     'prova-2990-6d', '{"data": {"texto": "oi"}}'::jsonb, 'succeeded', 1,
     now() - interval '6 days', now() - interval '6 days', now() - interval '6 days')
  returning id, created_at < now() - interval '7 days' as sai)
insert into plantio (item, tabela, sai, id, modo)
select 'fila_payload', 'public.sofia_dispatch_outbox', sai, id, 'payload' from ins;

-- d = prazo do item; cada um ganha uma linha d+1 dias atrás (sai) e d-1 (fica)
with ins as (
  insert into public.sofia_quality_events (shop_id, event_name, created_at) values
    ('$LOJA', 'prova', now() - interval '91 days'), ('$LOJA', 'prova', now() - interval '89 days')
  returning id, created_at < now() - interval '90 days' as sai)
insert into plantio select 'quality_events', 'public.sofia_quality_events', sai, id from ins;

with ins as (
  insert into public.sofia_audit_log (shop_id, action, created_at) values
    ('$LOJA', 'prova', now() - interval '181 days'), ('$LOJA', 'prova', now() - interval '179 days')
  returning id, created_at < now() - interval '180 days' as sai)
insert into plantio select 'audit_log', 'public.sofia_audit_log', sai, id from ins;

with ins as (
  insert into public.sofia_action_recommendations (shop_id, action_type, priority, confidence, created_at) values
    ('$LOJA', 'recommend_return_contact', 'low', 50, now() - interval '181 days'),
    ('$LOJA', 'recommend_return_contact', 'low', 50, now() - interval '179 days')
  returning id, created_at < now() - interval '180 days' as sai)
insert into plantio select 'action_recommendations', 'public.sofia_action_recommendations', sai, id from ins;

-- a convertida fica mesmo velha (regra da cleanup_sofia_opportunities)
with ins as (
  insert into public.sofia_opportunities (shop_id, opportunity_type, band, status, created_at) values
    ('$LOJA', 'beard_combo', 'low', 'detected', now() - interval '181 days'),
    ('$LOJA', 'beard_combo', 'low', 'detected', now() - interval '179 days'),
    ('$LOJA', 'beard_combo', 'low', 'converted', now() - interval '400 days')
  returning id, status <> 'converted' and created_at < now() - interval '180 days' as sai)
insert into plantio select 'opportunities', 'public.sofia_opportunities', sai, id from ins;

with ins as (
  insert into public.sofia_relationship_hint_events
    (shop_id, event_name, hint_type, priority, suggested_moment, created_at) values
    ('$LOJA', 'relationship_hint_generated', 'reengage_client', 'low', 'now', now() - interval '181 days'),
    ('$LOJA', 'relationship_hint_generated', 'reengage_client', 'low', 'now', now() - interval '179 days')
  returning id, created_at < now() - interval '180 days' as sai)
insert into plantio select 'relationship_hint_events', 'public.sofia_relationship_hint_events', sai, id from ins;

with ins as (
  insert into public.sofia_customer_profiles (shop_id, customer_id, updated_at) values
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a1', now() - interval '366 days'),
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a2', now() - interval '364 days')
  returning id, updated_at < now() - interval '365 days' as sai)
insert into plantio select 'customer_profiles', 'public.sofia_customer_profiles', sai, id from ins;

with ins as (
  insert into public.sofia_manager_snapshots (shop_id, overall_score, overall_status, created_at) values
    ('$LOJA', 50, 'healthy', now() - interval '366 days'),
    ('$LOJA', 50, 'healthy', now() - interval '364 days')
  returning id, created_at < now() - interval '365 days' as sai)
insert into plantio select 'manager_snapshots', 'public.sofia_manager_snapshots', sai, id from ins;

with ins as (
  insert into public.sofia_relationship_health
    (shop_id, customer_id, relationship_score, relationship_band, updated_at) values
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a1', 50, 'good', now() - interval '366 days'),
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a2', 50, 'good', now() - interval '364 days')
  returning id, updated_at < now() - interval '365 days' as sai)
insert into plantio select 'relationship_health', 'public.sofia_relationship_health', sai, id from ins;

with ins as (
  insert into public.sofia_return_drift_snapshots (shop_id, computed_at) values
    ('$LOJA', now() - interval '366 days'), ('$LOJA', now() - interval '364 days')
  returning id, computed_at < now() - interval '365 days' as sai)
insert into plantio select 'return_drift_snapshots', 'public.sofia_return_drift_snapshots', sai, id from ins;

with ins as (
  insert into public.sofia_return_predictions
    (shop_id, customer_id, predicted_return_date, prediction_confidence, created_at) values
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a1', current_date, 50, now() - interval '366 days'),
    ('$LOJA', 'c2000000-0000-4000-8000-0000000029a2', current_date, 50, now() - interval '364 days')
  returning id, created_at < now() - interval '365 days' as sai)
insert into plantio select 'return_predictions', 'public.sofia_return_predictions', sai, id from ins;

-- a pendente fica mesmo velha (só as terminadas saem)
with ins as (
  insert into public.sofia_actions (shop_id, kind, title, status, executed_at, updated_at) values
    ('$LOJA', 'custom', 'prova', 'succeeded', now() - interval '366 days', now() - interval '366 days'),
    ('$LOJA', 'custom', 'prova', 'canceled', now() - interval '364 days', now() - interval '364 days'),
    ('$LOJA', 'custom', 'prova', 'pending', null, now() - interval '400 days')
  returning id, status in ('succeeded', 'failed', 'canceled')
            and coalesce(executed_at, updated_at) < now() - interval '365 days' as sai)
insert into plantio select 'sofia_actions', 'public.sofia_actions', sai, id from ins;

-- confirmações (30 dias depois de usadas ou vencidas), numa conversa recente
insert into public.sofia_threads (id, shop_id, user_id) values
  ('c2000000-0000-4000-8000-000000002992', '$LOJA', '$DONA');
with ins as (
  insert into private.sofia_confirmacoes_envio
    (nonce, shop_id, user_id, thread_id, destino, texto, conteudo_hash, criado_em, vence_em, consumido_em, desfecho)
  values
    (gen_random_uuid(), '$LOJA', '$DONA', 'c2000000-0000-4000-8000-000000002992', '5523900002990', 'usada velha',
     repeat('a', 64), now() - interval '40 days', now() - interval '40 days' + interval '10 minutes',
     now() - interval '31 days', 'confirmado'),
    (gen_random_uuid(), '$LOJA', '$DONA', 'c2000000-0000-4000-8000-000000002992', '5523900002990', 'vencida recente',
     repeat('b', 64), now() - interval '40 days', now() - interval '29 days', null, null)
  returning nonce, coalesce(consumido_em, vence_em) < now() - interval '30 days' as sai)
insert into plantio select 'confirmacoes', 'private.sofia_confirmacoes_envio', sai, nonce, 'nonce' from ins;
with ins as (
  insert into private.sofia_confirmacoes_acao
    (nonce, shop_id, user_id, thread_id, contexto, acao, pedido, pedido_hash, criado_em, vence_em, consumido_em, desfecho)
  values
    (gen_random_uuid(), '$LOJA', '$DONA', 'c2000000-0000-4000-8000-000000002992', 'owner', 'agendar', '{}'::jsonb,
     repeat('c', 64), now() - interval '40 days', now() - interval '31 days', null, null),
    (gen_random_uuid(), '$LOJA', '$DONA', 'c2000000-0000-4000-8000-000000002992', 'owner', 'agendar', '{}'::jsonb,
     repeat('d', 64), now() - interval '40 days', now() - interval '35 days', now() - interval '29 days', 'cancelado')
  returning nonce, coalesce(consumido_em, vence_em) < now() - interval '30 days' as sai)
insert into plantio select 'confirmacoes', 'private.sofia_confirmacoes_acao', sai, nonce, 'nonce' from ins;

-- conversa da equipe: a velha sem mensagem sai; a velha com mensagem recente e
-- a recente ficam
with ins as (
  insert into public.sofia_threads (shop_id, user_id, created_at, updated_at) values
    ('$LOJA', '$DONA', now() - interval '366 days', now() - interval '366 days'),
    ('$LOJA', '$DONA', now() - interval '400 days', now() - interval '400 days'),
    ('$LOJA', '$DONA', now() - interval '364 days', now() - interval '364 days')
  returning id, created_at)
insert into plantio
select 'threads_equipe', 'public.sofia_threads',
       created_at < now() - interval '365 days' and created_at > now() - interval '390 days', id
  from ins;
insert into public.sofia_messages (thread_id, role, created_at)
select id, 'user', now() - interval '10 days' from plantio
 where item = 'threads_equipe' and not sai
   and id = (select t.id from public.sofia_threads t join plantio p on p.id = t.id
              where p.item = 'threads_equipe' order by t.created_at limit 1);
-- a conversa que sai leva 3 mensagens antigas junto (CASCADE): o passo 29
-- conta as 4 linhas, e o roteiro em lotes apaga as mensagens antes dela
with ins as (
  insert into public.sofia_messages (thread_id, role, created_at)
  select p.id, 'user', now() - make_interval(days => 366 + g)
    from plantio p, generate_series(0, 2) g
   where p.item = 'threads_equipe' and p.sai
  returning id)
insert into plantio select 'threads_equipe', 'public.sofia_messages', true, id from ins;

do \$\$
begin
  if (select count(distinct item) from plantio) <> 14
     or exists (select 1 from plantio group by item having count(*) filter (where sai) < 1
                                                       or count(*) filter (where not sai) < 1) then
    raise exception 'plantio errado: %', (select array_agg(item || ':' || sai order by item) from plantio);
  end if;
end \$\$;

-- 3. o passo 29 conta exatamente as linhas plantadas fora do prazo, por item
do \$\$
declare v text[];
begin
  select array_agg(d.item || ':' || (d.linhas - coalesce(a.linhas, 0)) order by d.item) into v
    from passo_29 d left join antes a using (item)
   where d.item in (select item from plantio);
  if v is distinct from (select array_agg(item || ':' || n order by item)
                          from (select item, count(*) filter (where sai) as n from plantio group by item) s) then
    raise exception 'o passo 29 do pré-voo não conta o que a limpeza apaga: %', v;
  end if;
  if (select count(*) from passo_29) <> 15 then
    raise exception 'o passo 29 não traz os 14 itens e o total';
  end if;
  if (select linhas from passo_29 where item = 'total (uma transação)')
     <> (select sum(linhas) from passo_29 where item <> 'total (uma transação)') then
    raise exception 'o total do passo 29 não é a soma dos itens';
  end if;
end \$\$;

create function pg_temp.fica(p plantio) returns boolean language plpgsql as \$f\$
declare v boolean;
begin
  if p.modo = 'payload' then
    execute format('select exists (select 1 from %s where %I = \$1 and payload <> ''{}''::jsonb)',
                   p.tabela, p.chave) into v using p.id;
  else
    execute format('select exists (select 1 from %s where %I = \$1)', p.tabela, p.chave) into v using p.id;
  end if;
  return v;
end \$f\$;

savepoint antes_da_limpeza;

-- 4. a limpeza diária
do \$\$
declare v_res jsonb := private.brizu_limpar_sofia(); v_saude jsonb;
begin
  if (select count(*) from jsonb_object_keys(v_res)) <> 14 then
    raise exception 'a limpeza não rodou os 14 itens: %', v_res;
  end if;
  -- a execução grava, por item, quantas linhas tratou (uma linha por item)
  if (select count(*) from private.brizu_limpeza_sofia_resultado) <> 14
     or exists (select 1 from jsonb_each_text(v_res) e
                 left join private.brizu_limpeza_sofia_resultado x on x.item = e.key
                 where x.linhas is distinct from e.value::bigint
                    or x.em is distinct from now()) then
    raise exception 'a limpeza não gravou o resultado da execução: % / %', v_res,
      (select jsonb_object_agg(item, linhas) from private.brizu_limpeza_sofia_resultado);
  end if;
  if exists (select 1 from plantio p join private.brizu_limpeza_sofia_resultado x on x.item = p.item
              where x.linhas < 1) then
    raise exception 'item com linha plantada fora do prazo gravou 0: %',
      (select jsonb_object_agg(item, linhas) from private.brizu_limpeza_sofia_resultado);
  end if;
  -- e a saúde mostra o mesmo número por item
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  v_saude := public.brizu_saude_da_fila_da_sofia();
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  if exists (select 1 from jsonb_array_elements(v_saude->'itens') i
              where (i->>'ultimas_linhas')::bigint is distinct from (v_res->>(i->>'item'))::bigint
                 or i->>'ultima_execucao_em' is null) then
    raise exception 'a saúde não mostra o resultado da última execução: %', v_saude->'itens';
  end if;
  if exists (select 1 from plantio p where pg_temp.fica(p) = p.sai) then
    raise exception 'a limpeza diária errou o prazo: %',
      (select array_agg(p.item || ':' || case when p.sai then 'ficou' else 'saiu' end)
         from plantio p where pg_temp.fica(p) = p.sai);
  end if;
end \$\$;

rollback to savepoint antes_da_limpeza;

-- 4b. o portão (passo 29b): com o plantio (poucas linhas) aprova sem erro;
-- com o limite em 0, reprova com REPROVADO
$PORTAO
do \$t\$
begin
  begin
    execute \$q\$
$PORTAO_BAIXO
\$q\$;
    raise exception 'o passo 29b não reprovou acima do limite';
  exception when raise_exception then
    if sqlerrm not like 'REPROVADO (passo 29b)%' then
      raise;
    end if;
  end;
end \$t\$;
SQL
  # 5. o roteiro manual em lotes, como o deploy roda (os \gexec), dentro da
  #    mesma transação
  grep -v '^\\set AUTOCOMMIT' "$LOTES"
  cat <<SQL

do \$\$
declare v_res jsonb;
begin
  if exists (select 1 from plantio p where pg_temp.fica(p) = p.sai) then
    raise exception 'o roteiro em lotes errou o prazo: %',
      (select array_agg(p.item || ':' || case when p.sai then 'ficou' else 'saiu' end)
         from plantio p where pg_temp.fica(p) = p.sai);
  end if;
  -- depois dele, a limpeza diária não acha nada nos 14 itens
  v_res := private.brizu_limpar_sofia();
  if exists (select 1 from jsonb_each_text(v_res) e
              where e.key in (select item from plantio) and e.value::int <> 0) then
    raise exception 'o roteiro em lotes deixou linhas que a limpeza diária apaga: %', v_res;
  end if;
end \$\$;

rollback;
select 'ok: retenção da Sofia ligada';
SQL
} | docker exec -i "$CT" psql -X -U postgres -d "$NOME" $HOST -qAt 2>&1) || {
  printf '%s\n' "$SAIDA"
  echo "FALHOU: retenção da Sofia ligada"
  exit 1
}
printf '%s\n' "$SAIDA" | grep -q '^ok: retenção da Sofia ligada$' || {
  printf '%s\n' "$SAIDA"
  echo "FALHOU: retenção da Sofia ligada (sem a linha de ok)"
  exit 1
}
echo "ok: retenção da Sofia ligada (prazos, passo 29, limpeza diária e roteiro em lotes)"
