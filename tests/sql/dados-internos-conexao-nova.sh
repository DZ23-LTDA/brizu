#!/bin/sh
# Prova da migração 20261124003595 com cada pessoa numa CONEXÃO NOVA, como a API: a equipe lê o estabelecimento como o painel lê,
# nenhuma das 17 colunas fechadas sai para ninguém, e a dona principal segue lendo e gravando o dado fiscal pela porta dela.
# O suporte, os outros caminhos (filtro, ordem, linha inteira) e a trava de coluna nova estão em dados-internos-do-estabelecimento.sql.
# Rodar: sh tests/sql/dados-internos-conexao-nova.sh   (apaga o que criou no fim)
# Limpeza de execução morta: sh tests/sql/dados-internos-conexao-nova.sh --limpar
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
DB="docker exec -i $CT psql -X -U supabase_admin -d postgres -qAt"
P=c3595000-0000-4000-8000-0000000000
DONA=${P}01; SOCIA=${P}02; ADMIN=${P}03; GERENTE=${P}04; RECEPCAO=${P}05; PROF=${P}06; CLIENTE=${P}07; ESTRANHO=${P}08
LOJA=${P}10; FICHA=${P}11
CONTAS="'$DONA', '$SOCIA', '$ADMIN', '$GERENTE', '$RECEPCAO', '$PROF', '$CLIENTE', '$ESTRANHO'"

limpar() {
  $DB -v ON_ERROR_STOP=1 <<SQL >/dev/null
begin;
set local session_replication_role = replica;
delete from public.clients where id = '$FICHA';
delete from public.shop_members where shop_id = '$LOJA';
delete from private.brizu_prontidao_loja where shop_id = '$LOJA';
delete from private.brizu_termos_dona_desde where shop_id = '$LOJA';
delete from private.brizu_testes_gratis where estabelecimento = '$LOJA';
delete from public.shops where id = '$LOJA';
delete from public.user_roles where user_id in ($CONTAS);
delete from public.profiles where id in ($CONTAS);
delete from auth.users where id in ($CONTAS);
commit;
SQL
  echo "limpo: dado interno do estabelecimento (conexão nova)"
}
if [ "${1:-}" = "--limpar" ]; then limpar; exit 0; fi
trap limpar EXIT

limpar >/dev/null
$DB -v ON_ERROR_STOP=1 <<SQL
begin;
set local session_replication_role = replica;
insert into auth.users (id, email, email_confirmed_at, created_at)
select c, 'p3595-' || c || '@teste.invalid', now(), now() from unnest(array[$CONTAS]::uuid[]) c;
insert into public.shops (ramos, id, owner_id, name, slug, plan_status, trial_ends_at, timezone, cnpj, legal_name, email)
values (array['barbearia'], '$LOJA', '$DONA', 'Prova 3595', 'prova-3595', 'active', now() + interval '7 days', 'America/Sao_Paulo',
        '11222333000181', 'SEGREDO', 'SEGREDO@teste.invalid');
insert into public.shop_members (shop_id, user_id, role) values ('$LOJA', '$DONA', 'owner'), ('$LOJA', '$SOCIA', 'owner'),
  ('$LOJA', '$ADMIN', 'admin'), ('$LOJA', '$GERENTE', 'manager'), ('$LOJA', '$RECEPCAO', 'reception'), ('$LOJA', '$PROF', 'professional');
insert into public.clients (id, shop_id, name, phone, auth_user_id) values ('$FICHA', '$LOJA', 'Ficha 3595', '+5511900003595', '$CLIENTE');
commit;
SQL

FECHADAS="cnpj legal_name email mp_preapproval_id plan_origem plan_estado_versao excesso_avisado_em suspensa_em
  oculta_em needs_owner_review import_id source source_platform source_url claim_status claimed_at whatsapp_instance"

# o que o painel pede de verdade (SHOP_SAFE_COLUMNS, em src/hooks/use-current-shop.ts)
PAINEL=$(sed -n '/^const SHOP_SAFE_COLUMNS/,/;$/p' "$(dirname "$0")/../../src/hooks/use-current-shop.ts" | sed -n 's/^ *"\(.*\)".*$/\1/p' | tr -d '\n')
case "$PAINEL" in *owner_id*bookings_enabled*) ;; *) echo "FALHOU: não achei o que o painel pede: $PAINEL"; exit 1 ;; esac

# pedir <conta | anon> <sql>: a pessoa numa conexão nova, sem parar no primeiro erro; cada recusa vira uma linha
pedir() {
  case "$1" in
    anon) PAPEL=anon; DADOS='{"role":"anon"}' ;;
    *) PAPEL=authenticated; DADOS="{\"sub\":\"$1\",\"role\":\"authenticated\"}" ;;
  esac
  $DB 2>&1 <<SQL
select set_config('request.jwt.claims', '$DADOS', false) \\g /dev/null
set session authorization authenticator;
set role $PAPEL;
$2
SQL
}
# confere <pessoa> <o nome que o painel mostra> <recusas esperadas>
confere() {
  SQL_DAS_FECHADAS=$(for COLUNA in $FECHADAS; do echo "select $COLUNA from public.shops where id = '$LOJA';"; done)
  R=$(pedir "$1" "select 'painel=' || coalesce(max(x.name), '') from (select $PAINEL from public.shops where id = '$LOJA') x;
$SQL_DAS_FECHADAS")
  case "$R" in *SEGREDO*|*11222333000181*) echo "FALHOU: $1 leu dado interno: $R"; exit 1 ;; esac
  N=$(printf '%s\n' "$R" | grep -c "permission denied for table shops") || true
  [ "$N" = "$3" ] || { echo "FALHOU: $1: $N recusas, esperadas $3: $R"; exit 1; }
  [ "$(printf '%s\n' "$R" | sed -n 's/^painel=//p')" = "$2" ] || { echo "FALHOU: $1 no painel: $R"; exit 1; }
}
for QUEM in "$DONA" "$SOCIA" "$ADMIN" "$GERENTE" "$RECEPCAO" "$PROF"; do confere "$QUEM" "Prova 3595" 17; done
for QUEM in "$CLIENTE" "$ESTRANHO"; do confere "$QUEM" "" 17; done
confere anon "" 18

# a dona principal grava e lê o dado fiscal, em conexões separadas
pedir "$DONA" "update public.shops set cnpj = '11444777000161', legal_name = 'Nova razão' where id = '$LOJA';" >/dev/null
R=$(pedir "$DONA" "select cnpj || ' ' || legal_name from public.get_shop_sensitive_settings('$LOJA');")
[ "$R" = "11444777000161 Nova razão" ] || { echo "FALHOU: a dona não gravou ou não leu o dado fiscal: $R"; exit 1; }

echo "ok: a equipe lê o estabelecimento, e o dado interno não sai pela API"
