#!/bin/sh
# Prova do passo 40 do pré-voo (docs/deploy/pre-voo-migracoes.sql, R64): executa o passo com casos plantados e confere
# quais ele aponta e por qual motivo. Sem isto, uma condição errada respondia "nenhuma linha" com estabelecimento
# forjado no banco. O passo é lido do próprio arquivo e roda inteiro, numa transação desfeita no fim (ROLLBACK).
# Rodar: sh tests/sql/pre-voo-passo-40.sh (o contêiner descartável é OBRIGATÓRIO, como no passo 8).
set -eu
. "$(dirname "$0")/../../scripts/db/alvo-do-banco.sh"
CT=$(alvo_do_banco) || exit 2
exigir_descartavel "$CT"
NOME="${BRIZU_DB_NOME:-postgres}"
HOST="${BRIZU_DB_HOST:+-h $BRIZU_DB_HOST}"
if [ "${1:-}" = "--limpar" ]; then
  echo "limpo: passo 40 do pré-voo (a prova roda numa transação desfeita)"
  exit 0
fi
PRE_VOO="$(cd "$(dirname "$0")/../.." && pwd)/docs/deploy/pre-voo-migracoes.sql"
PASSO=$(awk '/^-- [0-9]+[a-z]*\) /{p=($0 ~ /^-- 40\) /)} p' "$PRE_VOO" | sed 's/;[[:space:]]*$//')
[ -n "$PASSO" ] || { echo "FALHOU: passo 40 não encontrado em $PRE_VOO"; exit 1; }

# shellcheck disable=SC2086
SAIDA=$({
  cat <<'SQL'
begin;
set local session_replication_role = replica;
insert into auth.users (id, email) values ('40000000-0000-4000-8000-0000000000ff', 'pre-voo-passo-40@teste.invalid');
create temp table casos (n int, nome text, plano text, situacao text, vence interval, teste interval, criada interval,
                         esperado text) on commit drop;
insert into casos values
  (1,  'plano forjado',                    'enterprise', 'active',   null,       null,       '0',        'plano pago'),
  (2,  'situação em maiúsculas',           'enterprise', 'ACTIVE',   null,       null,       '0',        'plano pago'),
  (3,  'plano em maiúsculas, em teste',    'PRO',        'Trialing', null,       null,       '0',        'plano pago'),
  (4,  'teste de 60 dias',                 'free',       'active',   null,       '60 days',  '0',        'teste longo'),
  (5,  'teste sem fim, criação no futuro', 'free',       'active',   null,       '70 years', '-69 years', 'teste longo'),
  (6,  'plano e teste forjados',           'pro',        'active',   null,       '1 year',   '0',        'plano pago, teste longo'),
  (7,  'IA forjada',                       'free',       'active',   null,       '7 days',   '0',        'marca da plataforma'),
  (8,  'limite de IA forjado',             'free',       'active',   null,       '7 days',   '0',        'marca da plataforma'),
  (9,  'destaque forjado',                 'free',       'active',   null,       '7 days',   '0',        'marca da plataforma'),
  (10, 'cashback forjado',                 'free',       'active',   null,       '7 days',   '0',        'marca da plataforma'),
  (11, 'nota forjada',                     'free',       'active',   null,       '7 days',   '0',        'marca da plataforma'),
  (12, 'só a reativação no registro',      'pro',        'active',   null,       null,       '1 year',   'plano pago'),
  (13, 'Pix de um mês pago há 90 dias',    'pro',        'active',   null,       null,       '1 year',   'plano pago'),
  (14, 'concessão vencida',                'pro',        'active',   null,       null,       '1 year',   'plano pago'),
  (15, 'concessão revogada',               'pro',        'active',   null,       null,       '1 year',   'plano pago'),
  (16, 'assinatura de teste da Stripe',    'pro',        'active',   null,       null,       '1 year',   'plano pago'),
  (17, 'paga, mas com IA forjada',         'pro',        'active',   null,       null,       '1 year',   'marca da plataforma'),
  (20, 'cadastro comum, teste de 7 dias',  'free',       'active',   null,       '7 days',   '0',        null),
  (21, 'cadastro antigo, teste de 14',     'free',       'active',   null,       '4 days',   '10 days',  null),
  (22, 'assinatura de produção',           'pro',        'active',   null,       null,       '1 year',   null),
  (23, 'Pix anual vigente',                'pro',        'active',   null,       null,       '1 year',   null),
  (24, 'concessão vigente',                'pro',        'active',   null,       null,       '1 year',   null),
  (25, 'teste de 90 dias pela plataforma', 'free',       'active',   null,       '90 days',  '0',        null),
  (26, 'plano trocado pela plataforma',    'pro',        'active',   null,       null,       '1 year',   null),
  (27, 'plano pago vencido há um mês',     'pro',        'active',   '-30 days', null,       '1 year',   null),
  (28, 'plano cancelado',                  'pro',        'CANCELED', null,       null,       '1 year',   null),
  (29, 'importado com nota',               'free',       'active',   null,       null,       '1 year',   null);
create function pg_temp.loja(_n int) returns uuid language sql immutable as
  $f$ select ('40000000-0000-4000-8000-' || lpad(_n::text, 12, '0'))::uuid $f$;
insert into public.shops (ramos, id, owner_id, name, slug, plan, plan_status, plan_expires_at, trial_ends_at, created_at)
select ARRAY['barbearia'], pg_temp.loja(n), '40000000-0000-4000-8000-0000000000ff', 'Prova passo 40', 'prova-passo-40-' || n, plano, situacao,
       now() + vence, now() + teste, now() - criada
  from casos;
update public.shops set ai_plan = 'premium' where id in (pg_temp.loja(7), pg_temp.loja(17));
update public.shops set ai_monthly_limit = 5000 where id = pg_temp.loja(8);
update public.shops set marketplace_premium = true where id = pg_temp.loja(9);
update public.shops set cashback_pct = 50 where id = pg_temp.loja(10);
update public.shops set rating = 5 where id in (pg_temp.loja(11), pg_temp.loja(29));
update public.shops set import_id = gen_random_uuid() where id = pg_temp.loja(29);
insert into public.platform_audit_log (action, target_shop_id)
values ('shop.reactivate', pg_temp.loja(12)), ('shop.create_wizard', pg_temp.loja(25)),
       ('shop.change_plan', pg_temp.loja(26));
insert into public.pix_charges (shop_id, plan_code, amount_cents, correlation_id, status, paid_at)
values (pg_temp.loja(13), 'pro_monthly', 9900, 'prova-40-13', 'paid', now() - interval '90 days'),
       (pg_temp.loja(23), 'pro_yearly', 99000, 'prova-40-23', 'paid', now() - interval '90 days');
insert into public.subscription_overrides (shop_id, new_plan, source, action, granted_by, expires_at, active)
values (pg_temp.loja(14), 'pro', 'manual', 'courtesy', gen_random_uuid(), now() - interval '1 day', true),
       (pg_temp.loja(15), 'pro', 'manual', 'lifetime', gen_random_uuid(), null, false),
       (pg_temp.loja(24), 'pro', 'manual', 'lifetime', gen_random_uuid(), null, true);
insert into public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id,
                                         price_id, status, environment)
select gen_random_uuid(), pg_temp.loja(n), 'sub_prova40_' || n, 'cus_prova40_' || n, 'prod', 'price', 'active', ambiente
  from (values (16, 'sandbox'), (17, 'live'), (22, 'live')) as v(n, ambiente);
set local session_replication_role = origin;
create temp view passo_40 as
SQL
  printf '%s\n' "$PASSO"
  cat <<'SQL'
;
select 'erro|' || c.nome || ': esperado ' || coalesce(c.esperado, 'não apontar') || ', veio ' || coalesce(p.motivo, 'nada')
  from casos c left join passo_40 p on p.id = pg_temp.loja(c.n)
 where p.motivo is distinct from c.esperado order by c.n;
select 'conferidos|' || count(*) from casos;
rollback;
SQL
} | docker exec -i "$CT" psql -X -q -U supabase_admin $HOST -d "$NOME" -At -v ON_ERROR_STOP=1)
printf '%s\n' "$SAIDA" | grep '^erro|' && { echo "FALHOU: o passo 40 não apontou o que devia"; exit 1; }
printf '%s\n' "$SAIDA" | grep -qx 'conferidos|27' || { echo "FALHOU: saída inesperada: $SAIDA"; exit 1; }
echo "OK: passo 40 do pré-voo aponta só os estabelecimentos sem lastro"
