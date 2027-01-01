#!/bin/sh
# Prova de CONCORRÊNCIA do apagamento por prazo (20261124003367): o cliente escreve enquanto a
# rotina apaga a única mensagem (vencida) da conversa. A mensagem nova está numa transação aberta
# quando a rotina roda; a equipe não pode perder a prévia, o contador nem o nome.
# Rodar: sh tests/sql/retencao-das-conversas-concorrencia.sh   (apaga tudo no fim)
# Limpeza de execução morta: o mesmo comando com --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
DONA=00000000-0000-4000-8000-0000003367d1
LOJA=00000000-0000-4000-8000-0000003367a1
CONVERSA=00000000-0000-4000-8000-0000003367b1

limpar() {
  $DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
delete from public.whatsapp_messages where shop_id = '$LOJA';
delete from public.whatsapp_conversations where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA' and slug = 'conc-retencao-conversas';
delete from private.brizu_prontidao_loja p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from private.brizu_termos_dona_desde p where not exists (select 1 from public.shops s where s.id = p.shop_id);
delete from auth.users where id = '$DONA' and email = 'conc-retencao-conversas@teste.invalid';
commit;
SQL
  echo "limpo: retenção das conversas (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT
limpar >/dev/null

$DB >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email) values ('$DONA', 'conc-retencao-conversas@teste.invalid');
insert into public.shops (ramos, id, owner_id, name, slug) values (ARRAY['barbearia'], '$LOJA', '$DONA', 'Conc retenção', 'conc-retencao-conversas');
set local session_replication_role = origin;
insert into public.whatsapp_conversations (id, shop_id, phone, contact_name)
values ('$CONVERSA', '$LOJA', '5511955553367', 'Conc');
insert into public.whatsapp_messages (conversation_id, shop_id, direction, body, created_at)
values ('$CONVERSA', '$LOJA', 'inbound', 'velha', now() - interval '13 months');
commit;
SQL

SAIDA=$(docker exec -i "$CT" sh <<SH
P="psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1"
PRESA="select count(*) from pg_stat_activity where application_name = 'conc3367cliente' and wait_event = 'PgSleep'"
PGAPPNAME=conc3367cliente \$P -c "begin" -c "insert into public.whatsapp_messages (conversation_id, shop_id, direction, body) values ('$CONVERSA', '$LOJA', 'inbound', 'nova')" -c "select pg_sleep(5)" -c "commit" >/dev/null 2>&1 &
i=0
until [ "\$(\$P -c "\$PRESA")" = 1 ]; do
  i=\$((i + 1)); [ "\$i" -le 50 ] || { echo "sem_sessao"; break; }
done
\$P -c "select public.brizu_apagar_conversas_vencidas(1000)" >/dev/null
wait
SH
)
case "$SAIDA" in *sem_sessao*) echo "FALHOU: a sessão do cliente não chegou a ficar aberta"; exit 1 ;; esac

conferir() {
  R=$($DB <<SQL
select coalesce(contact_name, '-') || '|' || coalesce(last_message_preview, '-') || '|' || (unread_count > 0)::text || '|' ||
       (select string_agg(body, ',' order by created_at) from public.whatsapp_messages m where m.conversation_id = c.id)
  from public.whatsapp_conversations c where c.id = '$CONVERSA';
SQL
)
  [ "$R" = "Conc|nova|true|$1" ] || { echo "FALHOU ($2): a conversa ficou '$R'"; exit 1; }
}
R=$($DB -c "select (contact_name is not null and unread_count > 0)::text from public.whatsapp_conversations where id = '$CONVERSA'")
[ "$R" = "true" ] || { echo "FALHOU: a mensagem que chegou durante o apagamento sumiu da conversa (nome ou contador zerado)"; exit 1; }

# a rodada seguinte apaga a vencida e não mexe no que é da mensagem nova
$DB -c "select public.brizu_apagar_conversas_vencidas(1000)" >/dev/null
conferir "nova" "segunda rodada"
echo "ok: retenção das conversas concorrência"
