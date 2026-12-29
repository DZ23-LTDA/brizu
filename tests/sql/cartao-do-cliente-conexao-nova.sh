#!/bin/sh
# Prova da migração 20261124003582 com cada pedido numa CONEXÃO NOVA, como a API: ninguém lê o cartão do cliente
# (stripe_customer_id, default_payment_method_id) nem quem arquivou a ficha (archived_by).
#   1. dona, sócia, administração, gerência, recepção, profissional, o próprio cliente, quem é de fora e quem não entrou
#      são recusados pela COLUNA;
#   2. quem já lia a ficha continua lendo o nome: a recusa não vem da RLS;
#   3. o servidor continua lendo.
# Os outros caminhos (filtro, ordem, RETURNING, linha inteira) estão em cartao-do-cliente-fora-da-api.sql.
# Rodar: sh tests/sql/cartao-do-cliente-conexao-nova.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/cartao-do-cliente-conexao-nova.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1"
P=c3582000-0000-4000-8000-0000000000
DONA=${P}01; SOCIA=${P}02; ADMIN=${P}03; GERENTE=${P}04; RECEPCAO=${P}05; PROF=${P}06; CLIENTE=${P}07; ESTRANHO=${P}08
LOJA=${P}10; FICHA=${P}11
CONTAS="'$DONA', '$SOCIA', '$ADMIN', '$GERENTE', '$RECEPCAO', '$PROF', '$CLIENTE', '$ESTRANHO'"

limpar() {
  $DB <<SQL >/dev/null
begin;
set local session_replication_role = replica;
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
  echo "limpo: cartão do cliente (conexão nova)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null
$DB <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at, created_at)
select c, 'p3582-' || c || '@teste.invalid', now(), now() from unnest(array[$CONTAS]::uuid[]) c;
insert into public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone)
values (array['barbearia'], '$LOJA', '$DONA', 'Prova 3582', 'prova-3582', 'active', now() + interval '7 days', 'America/Sao_Paulo');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'owner'),
  ('$LOJA', '$ADMIN', 'admin'), ('$LOJA', '$GERENTE', 'manager'), ('$LOJA', '$RECEPCAO', 'reception'), ('$LOJA', '$PROF', 'professional');
insert into public.clients (id, shop_id, name, phone, auth_user_id, stripe_customer_id, default_payment_method_id, archived_by)
values ('$FICHA', '$LOJA', 'Ficha 3582', '+5511900003582', '$CLIENTE', 'cus_3582', 'pm_3582', '$DONA');
commit;
SQL

# pedir <conta | anon | service_role> <coluna>: uma conexão nova por pedido
pedir() {
  case "$1" in
    anon | service_role) PAPEL=$1; DADOS="{\"role\":\"$1\"}" ;;
    *) PAPEL=authenticated; DADOS="{\"sub\":\"$1\",\"role\":\"authenticated\"}" ;;
  esac
  $DB 2>&1 <<SQL
select set_config('request.jwt.claims', '$DADOS', false) \\g /dev/null
set session authorization authenticator;
set role $PAPEL;
select ($2)::text from public.clients where id = '$FICHA';
SQL
}

for QUEM in "$DONA" "$SOCIA" "$ADMIN" "$GERENTE" "$RECEPCAO" "$PROF" "$CLIENTE" "$ESTRANHO" anon; do
  for COLUNA in stripe_customer_id default_payment_method_id archived_by; do
    if R=$(pedir "$QUEM" "$COLUNA"); then echo "FALHOU: $QUEM pediu $COLUNA e não foi recusado: '$R'"; exit 1; fi
    case "$R" in *"permission denied for table clients"*) ;; *) echo "FALHOU: $QUEM, $COLUNA: parou por outro motivo: $R"; exit 1 ;; esac
  done
done

for QUEM in "$DONA" "$SOCIA" "$ADMIN" "$GERENTE" "$RECEPCAO" "$CLIENTE"; do
  R=$(pedir "$QUEM" name) || { echo "FALHOU: $QUEM deixou de ler a ficha: $R"; exit 1; }
  [ "$R" = "Ficha 3582" ] || { echo "FALHOU: $QUEM leu '$R' no lugar do nome"; exit 1; }
done
R=$(pedir "$ESTRANHO" name) || { echo "FALHOU: a leitura de quem é de fora deu erro: $R"; exit 1; }
[ -z "$R" ] || { echo "FALHOU: quem é de fora leu a ficha: '$R'"; exit 1; }
if R=$(pedir anon name); then echo "FALHOU: quem não entrou leu a ficha: '$R'"; exit 1; fi

R=$(pedir service_role "stripe_customer_id || ' ' || default_payment_method_id") || { echo "FALHOU: o servidor deixou de ler: $R"; exit 1; }
[ "$R" = "cus_3582 pm_3582" ] || { echo "FALHOU: o servidor leu '$R'"; exit 1; }

echo "ok: ninguém lê o cartão do cliente pela API em conexão nova; a ficha e o servidor continuam"
