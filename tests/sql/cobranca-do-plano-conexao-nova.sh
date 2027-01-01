#!/bin/sh
# Prova da migração 20261124003584 com cada pessoa numa CONEXÃO NOVA, como a API: a cobrança do plano só abre para a dona e a
# sócia, a assinatura no cartão só para quem contratou, e nenhum código (Pix, provedor, Stripe) sai para ninguém.
# O suporte e os outros caminhos (filtro, ordem, linha inteira) estão em cobranca-do-plano-so-da-dona.sql.
# Rodar: sh tests/sql/cobranca-do-plano-conexao-nova.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/cobranca-do-plano-conexao-nova.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt"
P=c3584000-0000-4000-8000-0000000000
DONA=${P}01; SOCIA=${P}02; ADMIN=${P}03; GERENTE=${P}04; RECEPCAO=${P}05; PROF=${P}06; CLIENTE=${P}07; ESTRANHO=${P}08
LOJA=${P}10; FICHA=${P}11
CONTAS="'$DONA', '$SOCIA', '$ADMIN', '$GERENTE', '$RECEPCAO', '$PROF', '$CLIENTE', '$ESTRANHO'"

limpar() {
  $DB -v ON_ERROR_STOP=1 <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from public.pix_charges where shop_id = '$LOJA';
delete from public.stripe_subscriptions where shop_id = '$LOJA';
delete from public.clients where id = '$FICHA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from public.shops where id = '$LOJA';
delete from public.user_roles where user_id in ($CONTAS);
delete from public.profiles where id in ($CONTAS);
delete from auth.users where id in ($CONTAS);
commit;
SQL
  echo "limpo: cobrança do plano (conexão nova)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null
$DB -v ON_ERROR_STOP=1 <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at, created_at)
select c, 'p3584-' || c || '@teste.invalid', now(), now() from unnest(array[$CONTAS]::uuid[]) c;
insert into public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
values (array['barbearia'], '$LOJA', '$DONA', 'Prova 3584', 'prova-3584', 'active', now() + interval '7 days', 'America/Sao_Paulo');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'owner'),
  ('$LOJA', '$ADMIN', 'admin'), ('$LOJA', '$GERENTE', 'manager'), ('$LOJA', '$RECEPCAO', 'reception'), ('$LOJA', '$PROF', 'professional');
insert into public.clients (id, shop_id, name, phone, auth_user_id) values ('$FICHA', '$LOJA', 'Ficha 3584', '+5511900003584', '$CLIENTE');
insert into public.pix_charges (shop_id, plan_code, amount_cents, status, correlation_id, gateway_charge_id, br_code, qr_code_image)
values ('$LOJA', 'pro_monthly', 9900, 'pending', 'SEGREDO', 'SEGREDO', 'SEGREDO', 'SEGREDO');
insert into public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment)
values ('$DONA', '$LOJA', 'SEGREDO', 'SEGREDO', 'p', 'p', 'active', 'sandbox');
commit;
SQL

# pedir <conta | anon>: a pessoa numa conexão nova, sem parar no primeiro erro; cada recusa vira uma linha
pedir() {
  case "$1" in
    anon) PAPEL=anon; DADOS='{"role":"anon"}' ;;
    *) PAPEL=authenticated; DADOS="{\"sub\":\"$1\",\"role\":\"authenticated\"}" ;;
  esac
  $DB 2>&1 <<SQL
select set_config('request.jwt.claims', '$DADOS', false) \\g /dev/null
set session authorization authenticator;
set role $PAPEL;
select 'pix=' || coalesce(string_agg(plan_code || ':' || amount_cents || ':' || status, ','), '') from public.pix_charges where shop_id = '$LOJA';
select 'cartao=' || coalesce(string_agg(status, ','), '') from public.stripe_subscriptions where shop_id = '$LOJA';
select correlation_id from public.pix_charges;
select gateway_charge_id from public.pix_charges;
select br_code from public.pix_charges;
select qr_code_image from public.pix_charges;
select stripe_customer_id from public.stripe_subscriptions;
select stripe_subscription_id from public.stripe_subscriptions;
SQL
}
# confere <pessoa> <o que lê do Pix> <o que lê do cartão> <recusas esperadas>
confere() {
  R=$(pedir "$1")
  case "$R" in *SEGREDO*) echo "FALHOU: $1 leu um código: $R"; exit 1 ;; esac
  N=$(printf '%s\n' "$R" | grep -c "permission denied for table") || true
  [ "$N" = "$4" ] || { echo "FALHOU: $1: $N recusas, esperadas $4: $R"; exit 1; }
  [ "$(printf '%s\n' "$R" | sed -n 's/^pix=//p')" = "$2" ] || { echo "FALHOU: $1 na cobrança do Pix: $R"; exit 1; }
  [ "$(printf '%s\n' "$R" | sed -n 's/^cartao=//p')" = "$3" ] || { echo "FALHOU: $1 na assinatura do cartão: $R"; exit 1; }
}
confere "$DONA" pro_monthly:9900:pending active 6
confere "$SOCIA" pro_monthly:9900:pending "" 6
for QUEM in "$ADMIN" "$GERENTE" "$RECEPCAO" "$PROF" "$CLIENTE" "$ESTRANHO"; do confere "$QUEM" "" "" 6; done
confere anon "" "" 8

echo "ok: a cobrança do plano só abre para dona e sócia, e nenhum código sai pela API"
