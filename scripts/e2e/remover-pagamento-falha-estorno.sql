-- Remove do banco LOCAL o que tests/e2e/fixtures/pagamento-falha-estorno.sql criou e o que
-- o e2e das falhas do estorno gravou (a cobrança, a reserva do estorno, as respostas
-- guardadas pela rota do estorno, os alertas de conciliação): a
-- loja e a dona de IDs fixos e3600000-…, numa transação só. Roda no fim de toda
-- execução (também no CI) e é a saída quando uma execução interrompida deixou sobra.
--
-- Com o token da execução (`\set e2e_dono '<token>'`, o que o executor passa), só
-- apaga se a loja for DESTA execução (o token vai no nome dela); sem nada da
-- fixture no banco, não faz nada. Sem o token (limpeza à mão de uma sobra), apaga a
-- fixture inteira pelos IDs.
\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_dona uuid := 'e3600000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e3600000-0000-4000-8000-0000000000d2';
  v_loja uuid := 'e3600000-0000-4000-8000-0000000000a0';
  v_pagamento uuid := 'e3600000-0000-4000-8000-0000000000c1';
  v_dono text := current_setting('brizu.e2e_dono');
  v_eventos text;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: a loja com o ID fixo, o slug dela E a dona dela; a dona
  -- com o ID fixo E o e-mail dela, sem outra loja (nem como dona, nem como membro);
  -- a cobrança com o ID fixo, só da loja da fixture
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') <> 'e2e-pagamento-falha' OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE (id = v_dona AND coalesce(email, '') <> 'e2e-pagfalha-dona@teste.invalid')
                    OR (id = v_recepcao AND coalesce(email, '') <> 'e2e-pagfalha-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id IN (v_dona, v_recepcao) AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members
                 WHERE user_id IN (v_dona, v_recepcao) AND shop_id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.customer_payments
                 WHERE id = v_pagamento AND shop_id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e das falhas do estorno com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao)) THEN
      RAISE NOTICE 'nada do e2e das falhas do estorno no banco: nada a remover';
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name LIKE '% ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados do e2e das falhas do estorno são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  -- os alertas de conciliação do webhook (a chave estrangeira da loja vira nula ao
  -- apagar a loja: saem antes): os da loja da fixture e, com o token, os eventos
  -- DESTA execução (evt_e2efalha_<token>_…). Sem o token (limpeza à mão), só os da
  -- loja: nunca os de outra execução deste e2e, que pode estar em andamento
  v_eventos := CASE WHEN v_dono <> '' THEN 'evt\_e2efalha\_' || v_dono || '\_%' END;
  DELETE FROM public.payment_provider_events
   WHERE provider = 'stripe_cliente_alerta'
     AND (shop_id = v_loja OR (v_eventos IS NOT NULL AND event_id LIKE v_eventos));
  -- as respostas guardadas pela rota do estorno (chave "<escopo>:<usuário>:<chave>",
  -- escopo "payments:refund:<pagamento>:…"): o pagamento de ID fixo só existe aqui
  DELETE FROM public.idempotency_keys
   WHERE key LIKE 'payments:refund:' || v_pagamento::text || ':%';
  DELETE FROM public.customer_payment_refunds WHERE shop_id = v_loja;
  DELETE FROM public.appointment_consumption_runs WHERE shop_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id IN (v_dona, v_recepcao);
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao))
     OR EXISTS (SELECT 1 FROM public.customer_payments WHERE id = v_pagamento OR shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.customer_payment_refunds WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.idempotency_keys
                 WHERE key LIKE 'payments:refund:' || v_pagamento::text || ':%')
     OR EXISTS (SELECT 1 FROM public.payment_provider_events
                 WHERE provider = 'stripe_cliente_alerta'
                   AND (shop_id = v_loja OR (v_eventos IS NOT NULL AND event_id LIKE v_eventos)))
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.professionals WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.services WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members
                 WHERE shop_id = v_loja OR user_id IN (v_dona, v_recepcao)) THEN
    RAISE EXCEPTION 'a remoção do e2e das falhas do estorno deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e das falhas do estorno removidos';
END $remover$;
COMMIT;
