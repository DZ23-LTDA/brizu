#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003447: o número sai de uma conta uma vez só, e quem entra nesse instante não cai na antiga.
#   1. dois "este e-mail não é meu" ao mesmo tempo, em pedidos diferentes: só um tira o número (e conta no limite de 30 dias);
#   2. a entrada pelo WhatsApp que esperou a saída do número abre a conta vazia, nunca a de quem o usava.
# Rodar: sh tests/sql/segunda-barreira-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/segunda-barreira-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
CONTA=c3447000-0000-4000-8000-000000000001
PEDIDO_1=c3447000-0000-4000-8000-0000000000a1
PEDIDO_2=c3447000-0000-4000-8000-0000000000a2
FONE=5511933344701
APARELHO=$(printf 'e%.0s' $(seq 64))

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.brizu_entradas_a_confirmar where user_id = '$CONTA';
delete from private.brizu_numeros_soltos where user_id = '$CONTA';
delete from private.brizu_aparelhos where user_id = '$CONTA';
delete from private.brizu_avisos_por_email where user_id = '$CONTA';
delete from public.platform_audit_log where target_user_id = '$CONTA';
delete from private.brizu_cadastro_prova_canal where user_id = '$CONTA';
delete from private.brizu_cadastro_ligacao_pendente where user_id = '$CONTA';
delete from public.profiles where id = '$CONTA';
delete from auth.users where id = '$CONTA';
commit;
SQL
  echo "limpo: segunda barreira (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# conta com e-mail e este número, e dois pedidos de entrada de aparelho novo
preparar() {
  limpar >/dev/null
  $DB <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, encrypted_password, email_confirmed_at, phone, phone_confirmed_at, created_at)
values ('$CONTA', 'conta-3447@teste.invalid', 'x', now(), '$FONE', now(), now());
insert into private.brizu_cadastro_prova_canal (user_id, canal, valor, origem)
values ('$CONTA', 'phone', private.brizu_cadastro_fone_da_conta('$FONE'), 'whatsapp');
insert into private.brizu_entradas_a_confirmar (id, user_id, telefone, codigo_hash)
values ('$PEDIDO_1', '$CONTA', '$FONE', 'h'), ('$PEDIDO_2', '$CONTA', '$FONE', 'h');
commit;
SQL
}

# tira o número pelo primeiro pedido e segura a transação até a outra sessão ficar presa na trava dele
primeiro() {
  : >"$SAIDA"
  ( $DB >"$SAIDA" 2>&1 <<SQL
begin;
select 'r=' || coalesce(public.brizu_comecar_conta_vazia('$PEDIDO_1') ->> 'situacao', 'nada');
select 'travou';
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$1%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
commit;
SQL
  ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: a primeira sessão não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
}
terminar() {
  wait $PA || { echo "FALHOU: a primeira sessão deu erro: $(cat "$SAIDA")"; exit 1; }
  grep -qx 'r=solto' "$SAIDA" || { echo "FALHOU: a primeira não tirou o número: $(cat "$SAIDA")"; exit 1; }
}

preparar
primeiro "comecar_conta_vazia(''$PEDIDO_2'')"
R=$($DB -c "select 'r=' || coalesce(public.brizu_comecar_conta_vazia('$PEDIDO_2') ->> 'situacao', 'nada')")
terminar
[ "$R" = "r=nada" ] || { echo "FALHOU: o segundo pedido também tirou o número: $R"; exit 1; }
N=$($DB -c "select count(*) from private.brizu_numeros_soltos where telefone = '$FONE'")
[ "$N" = "1" ] || { echo "FALHOU: o número saiu $N vezes"; exit 1; }

preparar
primeiro "brizu_entrada_whatsapp(''$FONE''"
R=$($DB -c "select r ->> 'situacao' || ' ' || (r ->> 'email') from public.brizu_entrada_whatsapp('$FONE', '$APARELHO', gen_random_uuid(), 'h') r")
terminar
[ "$R" = "abre wa_$FONE@dz23.local" ] || { echo "FALHOU: quem entrou caiu em '$R'"; exit 1; }

echo "ok: o número sai uma vez só, e a entrada ao mesmo tempo abre a conta vazia"
