-- As listas fechadas (CHECK) das tabelas do dinheiro não perdem valor quando uma migração as regrava.
-- Acrescentar um valor é regravar a lista inteira: quem copia a lista antiga apaga, sem conflito e sem erro, o valor
-- que outra migração acabou de pôr. Foi assim que a 20261124003556 tirou do livro o motivo 'conclusao_desfeita', da
-- 20261124003540, e desfazer a conclusão de um atendimento com receita passou a falhar.
-- Valor novo numa destas listas: acrescente aqui no mesmo commit, senão a próxima perda dele passa sem aviso.
-- Roda numa transação e DESFAZ tudo. Só em banco local/de teste: npm run test:db-local
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE esperado (tabela text, regra text, valores text) ON COMMIT DROP;
INSERT INTO esperado VALUES
    ('private.brizu_adiantamentos', 'brizu_adiantamentos_forma_check', 'cash pix other comissao'),
    ('private.brizu_baixas_de_adiantamento', 'brizu_baixas_de_adiantamento_forma_check', 'cash other'),
    ('private.brizu_baixas_de_adiantamento', 'brizu_baixas_de_adiantamento_tipo_check', 'comissao devolvido sem_receber'),
    ('private.brizu_contagens_do_caixa', 'brizu_contagens_do_caixa_tipo_check', 'contagem fechamento passagem conferencia'),
    ('private.brizu_contestacoes_perdidas', 'brizu_contestacoes_perdidas_tipo_check', 'documento cartao'),
    ('private.brizu_devolucoes_de_balcao', 'brizu_devolucoes_de_balcao_forma_check', 'cash pix credit debit other'),
    ('public.brizu_devolucoes_do_plano', 'brizu_devolucoes_do_plano_ambiente_check', 'sandbox live'),
    ('public.brizu_devolucoes_do_plano', 'brizu_devolucoes_do_plano_escolha_check', 'encerrar fim_do_periodo manter'),
    ('public.brizu_devolucoes_do_plano', 'brizu_devolucoes_do_plano_situacao_check', 'reservada pendente devolvida falhou'),
    ('private.brizu_formas_da_comanda', 'brizu_formas_da_comanda_forma_check', 'cash pix credit debit other vale'),
    ('private.brizu_gorjetas', 'brizu_gorjetas_devolvida_forma_check', 'cash pix credit debit other'),
    ('private.brizu_gorjetas', 'brizu_gorjetas_entregue_forma_check', 'cash pix credit debit other'),
    ('private.brizu_gorjetas', 'brizu_gorjetas_forma_check', 'cash pix credit debit other'),
    ('public.brizu_historico_do_livro', 'brizu_historico_do_livro_motivo_check', 'conclusao_desfeita comanda_assumiu desconto_total comanda_refez_devolucao receita_saiu devolucao_desfeita retido_desfeito retido_corrigido devolucao_de_balcao_desfeita lancamento_corrigido lancamento_cancelado'),
    ('private.brizu_pagamentos_de_comissao', 'brizu_pagamentos_de_comissao_forma_check', 'cash pix other'),
    ('private.brizu_pedidos_de_comissao', 'brizu_pedidos_de_comissao_situacao_check', 'aberto retirado mantido criada encerrado'),
    ('private.brizu_questionamentos_de_comissao', 'brizu_questionamentos_de_comissao_motivo_check', 'valor percentual servico outro'),
    ('private.brizu_questionamentos_de_comissao', 'brizu_questionamentos_de_comissao_situacao_check', 'aberto retirado mantida corrigida encerrado'),
    ('private.brizu_repasses', 'brizu_repasses_situacao_check', 'reservado enviado feito cancelado'),
    ('private.brizu_repasses', 'brizu_repasses_tipo_check', 'tirar devolver'),
    ('public.client_packages', 'client_packages_status_check', 'active expired depleted canceled'),
    ('public.comanda_items', 'comanda_items_kind_check', 'service product other'),
    ('public.comandas', 'comandas_payment_method_check', 'cash pix credit debit other online varias clube pacote'),
    ('public.comandas', 'comandas_status_check', 'open closed canceled'),
    ('public.commissions', 'commissions_motivo_do_cancelamento_check', 'atendimento_desfeito'),
    ('public.commissions', 'commissions_status_check', 'pending paid canceled'),
    ('public.coupons', 'coupons_kind_check', 'percent fixed'),
    ('public.customer_payment_disputes', 'customer_payment_disputes_situacao_check', 'consulta aberta ganha perdida encerrada'),
    ('public.customer_payment_refund_attempts', 'customer_payment_refund_attempts_status_check', 'REQUESTED PROCESSING CONFIRMED REJECTED ERROR'),
    ('public.customer_payment_refunds', 'customer_payment_refunds_origem_check', 'brizu painel'),
    ('public.customer_payment_refunds', 'customer_payment_refunds_status_check', 'RESERVED PENDING SUCCEEDED FAILED CANCELED'),
    ('public.customer_payments', 'customer_payments_method_check', 'CARD PIX LOCAL'),
    ('public.customer_payments', 'customer_payments_provider_check', 'STRIPE WOOVI LOCAL'),
    ('public.customer_payments', 'customer_payments_status_check', 'PENDING PROCESSING PAID FAILED EXPIRED CANCELLED REFUNDED PARTIALLY_REFUNDED CHARGEBACK'),
    ('public.finance_categories', 'finance_categories_kind_check', 'income expense'),
    ('public.finance_entries', 'finance_entries_kind_check', 'income expense'),
    ('public.loyalty_accounts', 'loyalty_accounts_tier_check', 'bronze silver gold vip'),
    ('public.loyalty_rewards', 'loyalty_rewards_kind_check', 'discount service product cashback'),
    ('public.loyalty_rewards', 'loyalty_rewards_min_tier_check', 'bronze silver gold vip'),
    ('public.loyalty_transactions', 'loyalty_transactions_kind_check', 'earn_points redeem_points earn_cashback redeem_cashback adjust'),
    ('public.payment_provider_events', 'payment_provider_events_processing_status_check', 'received processed skipped failed'),
    ('public.payment_refunds', 'payment_refunds_status_check', 'requested processed failed'),
    ('private.periodos_do_clube', 'periodos_do_clube_forma_check', 'cash pix credit debit other'),
    ('public.subscription_overrides', 'subscription_overrides_action_check', 'grant block change_plan trial courtesy lifetime renew cancel'),
    ('public.subscription_overrides', 'subscription_overrides_source_check', 'stripe pix cash manual partner lifetime trial'),
    ('public.subscription_plans', 'subscription_plans_billing_cycle_check', 'monthly quarterly yearly'),
    ('public.subscriptions', 'subscriptions_cycle_check', 'weekly monthly quarterly yearly'),
    ('public.subscriptions', 'subscriptions_payment_provider_valid', 'manual stripe mercadopago woovi'),
    ('public.subscriptions', 'subscriptions_status_check', 'active paused canceled'),
    ('public.tenant_payment_accounts', 'tenant_payment_accounts_deposit_type_check', 'PERCENTAGE FIXED'),
    ('public.tenant_payment_accounts', 'tenant_payment_accounts_policy_type_check', 'NONE FULL DEPOSIT'),
    ('public.tenant_payment_accounts', 'tenant_payment_accounts_stripe_api_check', 'v1 v2'),
    ('public.tenant_payment_accounts', 'tenant_payment_accounts_stripe_status_check', 'NOT_CONNECTED ONBOARDING_PENDING REQUIREMENTS_DUE UNDER_REVIEW ACTIVE RESTRICTED DISABLED');

-- o que está diferente do esperado, um item por valor; nulo quando nada mudou
CREATE FUNCTION pg_temp.diferencas() RETURNS text LANGUAGE sql AS $f$
  WITH quer AS (
    SELECT e.tabela, e.regra, v.valor FROM esperado e, regexp_split_to_table(e.valores, ' ') AS v(valor)
  ), tem AS (
    SELECT e.tabela, e.regra, m.achado[1] AS valor
      FROM esperado e
      JOIN pg_constraint c ON c.conrelid = to_regclass(e.tabela) AND c.conname = e.regra AND c.contype = 'c'
     CROSS JOIN LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') AS m(achado)
  )
  SELECT string_agg(CASE WHEN t.valor IS NULL THEN format('sumiu %L de %s (%s)', valor, tabela, regra)
                         ELSE format('%L é novo em %s (%s): acrescente nesta prova', valor, tabela, regra) END, '; '
                    ORDER BY tabela, regra, valor)
    FROM quer q FULL JOIN tem t USING (tabela, regra, valor)
   WHERE q.valor IS NULL OR t.valor IS NULL
$f$;

DO $prova$
DECLARE v text := pg_temp.diferencas();
BEGIN
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: %', v;
  END IF;
  -- a própria prova enxerga a perda: a lista do livro regravada sem um motivo
  ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
  ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check
    CHECK (motivo IN ('comanda_assumiu', 'desconto_total', 'comanda_refez_devolucao', 'receita_saiu',
                      'devolucao_desfeita', 'retido_desfeito', 'retido_corrigido', 'devolucao_de_balcao_desfeita',
                      'lancamento_corrigido', 'lancamento_cancelado')) NOT VALID;
  v := pg_temp.diferencas();
  IF v IS DISTINCT FROM 'sumiu ''conclusao_desfeita'' de public.brizu_historico_do_livro (brizu_historico_do_livro_motivo_check)' THEN
    RAISE EXCEPTION 'FALHOU: a prova não disse qual motivo sumiu: %', coalesce(v, 'nada');
  END IF;
END $prova$;

ROLLBACK;
