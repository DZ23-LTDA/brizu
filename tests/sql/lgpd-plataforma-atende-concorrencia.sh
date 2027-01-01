#!/bin/sh
# Prova de CONCORRÊNCIA da migração 20261124003480: a gestão volta a ter acesso enquanto a plataforma responde o pedido.
# Um espera o outro: se a plataforma chegou primeiro, o acesso volta depois da resposta; se o acesso voltou primeiro, a
# plataforma não responde. Vale para conta desbloqueada, pessoa nova na equipe e papel que sobe para gerência.
# A dona trocada no meio é vista, e pede justificativa. E duas mudanças na gestão ao mesmo tempo não se travam.
# Rodar: sh tests/sql/lgpd-plataforma-atende-concorrencia.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/lgpd-plataforma-atende-concorrencia.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
U=c3480000-0000-4000-8000-00000000000
LOJA=c3480000-0000-4000-8000-0000000000aa
FICHA=c3480000-0000-4000-8000-0000000000bb
PEDIDO=c3480000-0000-4000-8000-0000000000cc

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from private.lgpd_atendimentos_da_plataforma where pedido_id = '$PEDIDO';
delete from private.brizu_fora_a_apagar where shop_id = '$LOJA';
delete from private.lgpd_arquivos_a_apagar where pedido_id = '$PEDIDO';
delete from public.platform_audit_log where target_shop_id = '$LOJA' or actor_id::text like '$U%' or target_user_id::text like '$U%';
delete from public.lgpd_pedidos_titular where id = '$PEDIDO';
delete from public.clients where shop_id = '$LOJA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.lgpd_gestao_mudou where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
-- a troca de dona anota desde quando valem os termos, e a linha fica depois do estabelecimento
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.user_roles where user_id::text like '$U%';
delete from public.profiles where id::text like '$U%';
delete from auth.users where id::text like '$U%';
commit;
SQL
  echo "limpo: a plataforma atende (concorrência)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
SAIDA=$(mktemp)
trap 'rm -f "$SAIDA"; limpar' EXIT

# 1 plataforma, 2 dona, 3 profissional da equipe, 4 pessoa de fora, 5 administração. 2 e 5 bloqueadas há 10 dias, com registro
preparar() {
  limpar >/dev/null
  $DB <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at) select ('$U' || g)::uuid, 'c3480-' || g || '@teste.invalid', now() from generate_series(1, 5) g;
update auth.users set banned_until = now() - interval '10 days' + interval '8760 hours' where id in ('${U}2', '${U}5');
insert into public.platform_audit_log (action, actor_id, target_user_id, created_at, metadata)
select 'user.banned', '${U}1', id, now() - interval '10 days', '{"duration": "8760h"}' from auth.users where id in ('${U}2', '${U}5');
insert into public.user_roles (user_id, role) values ('${U}1', 'super_admin');
insert into public.shops (ramos, id, owner_id, name, slug) values (ARRAY['barbearia'], '$LOJA', '${U}2', 'Concorrência 3480', 'concorrencia-3480');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '${U}2', 'owner'), ('$LOJA', '${U}3', 'professional'), ('$LOJA', '${U}5', 'admin');
insert into private.lgpd_gestao_mudou values ('$LOJA', now() - interval '20 days');
insert into public.clients (id, shop_id, name, phone) values ('$FICHA', '$LOJA', 'Cliente', '11973348000');
insert into public.lgpd_pedidos_titular (id, shop_id, loja_nome, client_id, prazo_em, origem, conferencia)
values ('$PEDIDO', '$LOJA', 'Concorrência 3480', '$FICHA', now() + interval '15 days', 'balcao', 'documento');
commit;
SQL
}

ATENDER="select 'r=' || public.lgpd_plataforma_atender('${U}1', '$PEDIDO', 'apagar', null, null, 'Prova de concorrência');"
SEM_JUSTIFICAR="select 'r=' || public.lgpd_plataforma_atender('${U}1', '$PEDIDO', 'apagar');"
DESBLOQUEAR="update auth.users set banned_until = null where id = '${U}2'; select 'r=feito';"
ENTRAR="insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '${U}4', 'manager'); select 'r=feito';"
SUBIR="update public.shop_members set role = 'manager' where shop_id = '$LOJA' and user_id = '${U}3'; select 'r=feito';"
REBAIXAR="update public.shop_members set role = 'reception' where shop_id = '$LOJA' and user_id = '${U}5'; select 'r=feito';"
TROCAR="update public.shops set owner_id = '${U}5' where id = '$LOJA'; select 'r=feito';"

# corrida <A> <B>: A faz e segura a transação até B ficar preso; deixa a resposta de A em RA e a de B em RB
corrida() {
  : >"$SAIDA"
  ( { echo "begin; $1 select 'travou';"
      cat <<SQL
do \$espera\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query like '%$U%') then return; end if;
    perform pg_sleep(0.2);
  end loop;
  raise exception 'ninguém ficou preso na trava em 60 s';
end \$espera\$;
commit;
SQL
    } | $DB >"$SAIDA" 2>&1 ) &
  PA=$!
  i=0
  until grep -qx 'travou' "$SAIDA"; do
    i=$((i + 1)); [ "$i" -le 120 ] || { echo "FALHOU: A não chegou à trava: $(cat "$SAIDA")"; exit 1; }
    sleep 0.5
  done
  RB=$($DB -c "$2" 2>&1) || true
  wait $PA || { echo "FALHOU: A deu erro: $(cat "$SAIDA")"; exit 1; }
  RA=$(grep '^r=' "$SAIDA")
}
situacao() { $DB -c "select status || ' ' || pela_plataforma from public.lgpd_pedidos_titular where id = '$PEDIDO';"; }

for caso in DESBLOQUEAR ENTRAR SUBIR; do
  eval "VOLTA=\$$caso"
  # a plataforma primeiro: responde, e o acesso volta depois
  preparar
  corrida "$ATENDER" "$VOLTA"
  [ "$RA" = "r=anonimizado" ] && [ "$RB" = "r=feito" ] && [ "$(situacao)" = "anonimizado true" ] ||
    { echo "FALHOU ($caso, plataforma primeiro): A=$RA B=$RB pedido=$(situacao)"; exit 1; }
  # o acesso primeiro: a plataforma espera, vê a gestão e não responde
  preparar
  corrida "$VOLTA" "$ATENDER"
  case "$RB" in
    "r=gestao_com_acesso" | *tente_de_novo*) ;;
    *) echo "FALHOU ($caso, acesso primeiro): B=$RB"; exit 1 ;;
  esac
  [ "$(situacao)" = "aberto false" ] || { echo "FALHOU ($caso, acesso primeiro): pedido=$(situacao)"; exit 1; }
  # e, tentando de novo, a resposta é sempre a mesma
  R=$($DB -c "$ATENDER")
  [ "$R" = "r=gestao_com_acesso" ] || { echo "FALHOU ($caso, segunda tentativa): $R"; exit 1; }
done

# a dona trocada no meio: quem chega depois da troca precisa justificar; quem chegou antes já respondeu
preparar
corrida "$TROCAR" "$SEM_JUSTIFICAR"
case "$RB" in *justificativa_obrigatoria*) ;; *) echo "FALHOU (troca primeiro): B=$RB"; exit 1 ;; esac
[ "$(situacao)" = "aberto false" ] || { echo "FALHOU (troca primeiro): pedido=$(situacao)"; exit 1; }
preparar
corrida "$SEM_JUSTIFICAR" "$TROCAR"
[ "$RA" = "r=anonimizado" ] && [ "$RB" = "r=feito" ] || { echo "FALHOU (plataforma primeiro, troca depois): A=$RA B=$RB"; exit 1; }

# duas mudanças no mesmo estabelecimento: uma espera a outra, e as duas terminam
for par in SUBIR:REBAIXAR REBAIXAR:SUBIR TROCAR:SUBIR SUBIR:TROCAR TROCAR:REBAIXAR REBAIXAR:TROCAR; do
  eval "UM=\$${par%:*}; DOIS=\$${par#*:}"
  preparar
  corrida "$UM" "$DOIS"
  [ "$RA" = "r=feito" ] && [ "$RB" = "r=feito" ] || { echo "FALHOU ($par): A=$RA B=$RB"; exit 1; }
  R=$($DB -c "select mudou_em > now() - interval '5 minutes' from private.lgpd_gestao_mudou where shop_id = '$LOJA';")
  [ "$R" = "t" ] || { echo "FALHOU ($par): a data não andou"; exit 1; }
done

echo "ok: gestão que volta a ter acesso e plataforma que responde esperam uma pela outra"
