#!/bin/sh
# Prova de CONCORRÊNCIA de enqueue_whatsapp_reply (20261124003386): dois pedidos da MESMA chave ao
# mesmo tempo (dois toques em "Tentar novamente", duas abas) viram uma mensagem e um envio só.
# A primeira conexão grava e só confirma depois de ver a segunda PARADA na trava dela; sem essa
# espera, a prova falha. Controle: com chaves diferentes, as duas mensagens entram.
# Rodar: sh tests/sql/resposta-do-atendimento-concorrencia.sh   (apaga tudo no fim)
# Limpeza de execução morta: o mesmo comando com --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
DONA=00000000-0000-4000-8000-0000003386d1
LOJA=00000000-0000-4000-8000-0000003386a1
CONVERSA=00000000-0000-4000-8000-0000003386b1
TMP=""

limpar() {
  [ -z "$TMP" ] || rm -rf "$TMP"
  $DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
delete from public.outbox_events where tenant_id = '$LOJA';
delete from public.domain_events where tenant_id = '$LOJA';
delete from public.whatsapp_message_logs where shop_id = '$LOJA';
delete from public.whatsapp_messages where shop_id = '$LOJA';
delete from public.whatsapp_conversations where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA' and slug = 'conc-resposta-atendimento';
delete from private.brizu_prontidao_loja p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from private.brizu_termos_dona_desde p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from auth.users where id = '$DONA' and email = 'conc-resposta-atendimento@teste.invalid';
delete from public.rate_limit_buckets where key in ('wa:fila:conta:$DONA', 'wa:fila:loja:$LOJA');
commit;
SQL
  echo "limpo: resposta do atendimento (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar >/dev/null

$DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email) values ('$DONA', 'conc-resposta-atendimento@teste.invalid');
insert into public.shops (ramos, id, owner_id, name, slug) values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc resposta', 'conc-resposta-atendimento');
insert into public.whatsapp_conversations (id, shop_id, phone, pipeline_status, assigned_to)
values ('$CONVERSA', '$LOJA', '5511955553386', 'human_active', '$DONA');
commit;
SQL

COMO_A_DONA="set role authenticated;
select set_config('request.jwt.claims', '{\"sub\":\"$DONA\",\"role\":\"authenticated\"}', false) \\g /dev/null"

# $1 e $2: as chaves da primeira e da segunda conexão
ao_mesmo_tempo() {
  TMP=$(mktemp -d)
  docker exec -i -e PGAPPNAME=conc3386a "$CT" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 >"$TMP/a" 2>&1 <<SQL &
$COMO_A_DONA
begin;
select * from public.enqueue_whatsapp_reply('$CONVERSA', '$1', 'Olá!', null);
reset role;
do \$\$
begin
  for i in 1..600 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity
                where application_name = 'conc3386b' and wait_event_type = 'Lock') then
      return;
    end if;
    perform pg_sleep(0.1);
  end loop;
  raise exception 'a segunda conexão não chegou a esperar a primeira';
end \$\$;
commit;
SQL
  A=$!
  for _ in $(seq 1 120); do
    N=$($DB -c "select count(*) from pg_stat_activity where application_name = 'conc3386a' and wait_event = 'PgSleep'")
    [ "$N" = 1 ] && break
    kill -0 "$A" 2>/dev/null || break
  done
  RB=0
  docker exec -i -e PGAPPNAME=conc3386b "$CT" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 >"$TMP/b" 2>&1 <<SQL || RB=$?
$COMO_A_DONA
select * from public.enqueue_whatsapp_reply('$CONVERSA', '$2', 'Olá!', null);
SQL
  RA=0
  wait "$A" || RA=$?
  SA=$(cat "$TMP/a"); SB=$(cat "$TMP/b"); rm -rf "$TMP"; TMP=""
  [ "$RA" = 0 ] && [ "$RB" = 0 ] || { echo "FALHOU: primeira ($RA): $SA; segunda ($RB): $SB"; exit 1; }
}

# mensagens|eventos|envios na fila
contar() {
  $DB -c "select (select count(*) from public.whatsapp_messages where shop_id = '$LOJA') || '|' ||
    (select count(*) from public.domain_events where tenant_id = '$LOJA') || '|' ||
    (select count(*) from public.outbox_events where tenant_id = '$LOJA')"
}

CHAVE=00000000-0000-4000-8000-0000003386c1
ao_mesmo_tempo "$CHAVE" "$CHAVE"
[ -n "$SA" ] && [ "$SA" = "$SB" ] || { echo "FALHOU: as duas respostas diferem (primeira: $SA; segunda: $SB)"; exit 1; }
R=$(contar)
[ "$R" = "1|1|1" ] || { echo "FALHOU: a mesma chave ao mesmo tempo deixou $R (esperado 1|1|1)"; exit 1; }

ao_mesmo_tempo 00000000-0000-4000-8000-0000003386c2 00000000-0000-4000-8000-0000003386c3
R=$(contar)
[ "$R" = "3|3|3" ] || { echo "FALHOU: controle com chaves diferentes deixou $R (esperado 3|3|3)"; exit 1; }
echo "ok: resposta do atendimento concorrência"
