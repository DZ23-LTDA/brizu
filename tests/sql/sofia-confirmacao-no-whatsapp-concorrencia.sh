#!/bin/sh
# Prova de CONCORRÊNCIA da confirmação no WhatsApp (20261124003350): dois "sim" do
# cliente, atendidos ao mesmo tempo por duas sessões de verdade, liberam a proposta
# UMA vez. A sessão A consome numa transação aberta e segura 3 s antes do COMMIT;
# a B só começa depois de ver a trava de A, espera por ela e recebe 'nenhuma'.
# Depois, numa transação aberta enquanto o "sim" de cancelar é executado, a equipe
# assume a conversa, desliga a Sofia ou muda o horário, ou o cliente manda uma ressalva:
# ele espera, vê e não cancela. Marcar passa pelas mesmas disputas, e pela do preço que muda.
# Cada corrida é um docker exec só: não depende da lentidão do Docker.
# Rodar: sh tests/sql/sofia-confirmacao-no-whatsapp-concorrencia.sh   (apaga tudo no fim)
# Limpeza de execução morta: o mesmo comando com --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
# marcadores fixos desta prova: a loja, a dona e tudo o que sai em cascata com elas
DONA=00000000-0000-4000-8000-0000003350d1
LOJA=00000000-0000-4000-8000-0000003350a1
FICHA=00000000-0000-4000-8000-0000003350c1
CONVERSA=00000000-0000-4000-8000-0000003350b1
M1=00000000-0000-4000-8000-0000003350e1
M2=00000000-0000-4000-8000-0000003350e2
PRO=00000000-0000-4000-8000-0000003350f1
SERVICO=00000000-0000-4000-8000-0000003350f2
HORARIO=00000000-0000-4000-8000-0000003350f3

GUARDA=$($DB <<'SQL'
select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
       exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
               where d.datname = current_database() and s.setrole = 0
                 and 'app.ambiente=local' = any(s.setconfig))::text;
SQL
) || GUARDA=erro
[ "$GUARDA" = "true|true" ] || { echo "recusado: o banco não tem as duas marcas de banco local"; exit 2; }

limpar() {
  $DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
delete from private.sofia_propostas_whatsapp where shop_id = '$LOJA';
delete from public.sofia_dispatch_outbox where shop_id = '$LOJA';
delete from public.whatsapp_messages where shop_id = '$LOJA';
delete from public.whatsapp_conversations where shop_id = '$LOJA';
delete from private.brizu_links_do_horario where appointment_id = '$HORARIO';
delete from public.appointments where shop_id = '$LOJA';
delete from public.business_hours where shop_id = '$LOJA';
delete from public.sofia_reserva_da_mensagem where shop_id = '$LOJA';
delete from public.professional_services where shop_id = '$LOJA';
delete from public.professionals where shop_id = '$LOJA';
delete from public.services where shop_id = '$LOJA';
delete from public.clients where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA' and slug = 'conc-confirmacao-whatsapp';
delete from private.brizu_prontidao_loja p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from private.brizu_termos_dona_desde p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from auth.users where id = '$DONA' and email = 'conc-confirmacao-whatsapp@teste.invalid';
commit;
SQL
  echo "limpo: confirmação no WhatsApp (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar >/dev/null

$DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email) values ('$DONA', 'conc-confirmacao-whatsapp@teste.invalid');
insert into public.shops (ramos, id, owner_id, name, slug, ai_auto_reply_enabled)
values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc confirmação', 'conc-confirmacao-whatsapp', true);
insert into public.clients (id, shop_id, name, phone) values ('$FICHA', '$LOJA', 'Cliente', '11955553350');
insert into public.whatsapp_conversations (id, shop_id, phone, client_id)
values ('$CONVERSA', '$LOJA', '5511955553350', '$FICHA');
insert into public.whatsapp_messages (conversation_id, shop_id, direction, body, status, external_id, created_at)
values ('$CONVERSA', '$LOJA', 'outbound', 'resumo', 'sent', 'CONC-PROPOSTA', clock_timestamp());
select public.brizu_sofia_proposta_enviada(
  public.brizu_sofia_proposta_emitir('$LOJA', '$CONVERSA', '$FICHA', '[{"acao":"agendar"}]'), array['CONC-PROPOSTA']);
-- a mensagem da proposta existe antes de ela ser marcada; os dois "sim", depois
update public.whatsapp_messages set created_at = clock_timestamp() where external_id = 'CONC-PROPOSTA' and shop_id = '$LOJA';
insert into public.whatsapp_messages (id, conversation_id, shop_id, direction, body, status, external_id, created_at)
select m.id, '$CONVERSA', '$LOJA', 'inbound', 'sim', 'delivered', 'CONC-' || m.id, clock_timestamp()
  from (values ('$M1'::uuid), ('$M2'::uuid)) m(id);
insert into public.sofia_dispatch_outbox (shop_id, conversation_id, message_id, idempotency_key, payload)
select '$LOJA', '$CONVERSA', m.id, 'conc:' || m.id, '{"data":{"key":{"id":"conc"}},"citadas":[]}'
  from (values ('$M1'::uuid), ('$M2'::uuid)) m(id);
commit;
SQL

SAIDA=$(docker exec -i "$CT" sh <<SH
P="psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
CONSOME="select situacao from public.brizu_sofia_proposta_consumir('$LOJA', '$CONVERSA'"
LISTA="array['$M1','$M2']::uuid[], '{}')"
TRAVA="select count(*) from pg_locks l where l.locktype = 'advisory' and l.granted
  and (l.classid::bigint << 32 | l.objid::bigint) = hashtextextended('brizu-sofia-proposta:$CONVERSA', 0)"
A=\$(mktemp)
\$P -c "begin" -c "\$CONSOME, '$M1', \$LISTA" -c "select pg_sleep(3)" -c "commit" > "\$A" 2>&1 &
i=0
until [ "\$(\$P -c "\$TRAVA")" = 1 ]; do
  i=\$((i + 1)); [ "\$i" -le 50 ] || { echo "sem_trava"; break; }
done
echo "B=\$(\$P -c "\$CONSOME, '$M2', \$LISTA")"
wait
echo "A=\$(grep -E '^[a-z_]+\$' "\$A" | head -1)"
rm -f "\$A"
SH
)
case "$SAIDA" in
  *sem_trava*) echo "FALHOU: a sessão A não chegou a segurar a trava"; exit 1 ;;
esac
A=$(echo "$SAIDA" | sed -n 's/^A=//p')
B=$(echo "$SAIDA" | sed -n 's/^B=//p')
[ "$A" = "liberada" ] || { echo "FALHOU: o primeiro \"sim\" não liberou ($A)"; exit 1; }
[ "$B" = "nenhuma" ] || { echo "FALHOU: o segundo \"sim\" recebeu '$B' (executaria de novo)"; exit 1; }

# a proposta de cancelar já foi liberada pelo "sim"; a equipe mexe antes de ela ser feita
$DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
-- o segundo "sim" já provou o que tinha de provar; aqui vale o primeiro, sem outra mensagem depois
delete from public.sofia_dispatch_outbox where message_id = '$M2';
delete from public.whatsapp_messages where id = '$M2';
insert into public.professionals (id, shop_id, name) values ('$PRO', '$LOJA', 'Profissional');
insert into public.services (id, shop_id, name, price, duration_minutes) values ('$SERVICO', '$LOJA', 'Corte', 50, 60);
insert into public.professional_services (shop_id, professional_id, service_id) values ('$LOJA', '$PRO', '$SERVICO');
insert into public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
select '$LOJA', d, '00:00', '23:59', false from generate_series(0, 6) d;
insert into public.appointments (id, shop_id, professional_id, service_id, client_id, starts_at, ends_at, status)
values ('$HORARIO', '$LOJA', '$PRO', '$SERVICO', '$FICHA', current_date + interval '10 days 15 hours',
        current_date + interval '10 days 16 hours', 'confirmed');
update private.sofia_propostas_whatsapp
   set itens = (select jsonb_build_array(jsonb_build_object('acao', 'cancelar', 'agendamento', h.id, 'de', h.starts_at,
                        'servico', h.service_id, 'profissional', h.professional_id))
                  from public.appointments h where h.id = '$HORARIO')
 where consumida_por = '$M1';
commit;
SQL
AGE="public.brizu_sofia_proposta_agir('$LOJA', '$CONVERSA', '$M1', 0)"
RESERVA="(select coalesce(r.erro, r.situacao) from public.brizu_sofia_proposta_reservar('$LOJA', '$CONVERSA', '$M1', 0, gen_random_uuid(), 'conc', null) r)"
# $1 = o que muda numa transação aberta; $2 = a resposta que o "sim" tem de receber; $3 = a ação
corrida() {
  SAIDA=$(docker exec -i "$CT" sh <<SH
P="psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
PRESA="select count(*) from pg_stat_activity where application_name = 'conc3350equipe' and wait_event = 'PgSleep'"
PGAPPNAME=conc3350equipe \$P -c "begin" -c "$1" -c "select pg_sleep(3)" -c "commit" >/dev/null 2>&1 &
i=0
until [ "\$(\$P -c "\$PRESA")" = 1 ]; do
  i=\$((i + 1)); [ "\$i" -le 50 ] || { echo "sem_trava"; break; }
done
\$P -c "select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', false) is null" \
  -c "select 'C=' || $3"
wait
echo "D=\$(\$P -c "select string_agg(status::text, ',') from public.appointments where shop_id = '$LOJA'")"
SH
)
  case "$SAIDA" in
    *sem_trava*) echo "FALHOU: a equipe não chegou a prender a linha"; exit 1 ;;
  esac
  C=$(echo "$SAIDA" | sed -n 's/^C=//p')
  D=$(echo "$SAIDA" | sed -n 's/^D=//p')
  [ "$C" = "$2" ] && [ "$D" = "confirmed" ] || {
    echo "FALHOU: o \"sim\" devia receber '$2' e recebeu '$C' (agenda: $D), com: $1"; exit 1; }
}
RESSALVA="insert into public.whatsapp_messages (conversation_id, shop_id, direction, body, status, external_id) values ('$CONVERSA', '$LOJA', 'inbound', 'mas às 15h', 'delivered', 'CONC-RESSALVA')"
# a equipe assume, ou a Sofia é desligada, enquanto a proposta é gravada: ela não nasce
EMITE="coalesce(public.brizu_sofia_proposta_emitir('$LOJA', '$CONVERSA', '$FICHA', jsonb_build_array(jsonb_build_object('acao', 'agendar')))::text, 'com_a_equipe')"
for ACAO in "$EMITE" "$AGE" "$RESERVA"; do
  corrida "update public.whatsapp_conversations set assigned_to = '$DONA' where id = '$CONVERSA'" com_a_equipe "$ACAO"
  $DB -c "update public.whatsapp_conversations set assigned_to = null where id = '$CONVERSA'"
  corrida "update public.shops set ai_auto_reply_enabled = false where id = '$LOJA'" com_a_equipe "$ACAO"
  $DB -c "update public.shops set ai_auto_reply_enabled = true where id = '$LOJA'"
  [ "$ACAO" = "$EMITE" ] && continue
  corrida "$RESSALVA" mensagem_superada "$ACAO"
  $DB -c "delete from public.whatsapp_messages where external_id = 'CONC-RESSALVA' and shop_id = '$LOJA'"
  if [ "$ACAO" = "$RESERVA" ]; then
    # o preço muda enquanto a reserva é feita: ela espera, vê o novo e não marca com o velho
    corrida "update public.services set price = 60 where id = '$SERVICO'" mudou "$ACAO"
    break
  fi
  corrida "update public.appointments set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = '$HORARIO'" mudou "$ACAO"
  # a mesma proposta, agora de marcar outro horário
  $DB >/dev/null <<SQL
update private.sofia_propostas_whatsapp
   set itens = jsonb_build_array(jsonb_build_object('acao', 'agendar', 'servico', '$SERVICO', 'profissional', '$PRO',
                 'inicio', current_date + interval '11 days 15 hours', 'preco', 50, 'preco_tipo', 'fixo', 'minutos', 60, 'pessoa', 1))
 where consumida_por = '$M1';
SQL
done
echo "ok: confirmação no WhatsApp concorrência (dois sim, uma liberação; a equipe assume, a Sofia é desligada, o horário ou o preço muda ou o cliente faz ressalva: nada é proposto nem feito)"
