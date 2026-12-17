-- Remove do banco LOCAL o que tests/e2e/fixtures/profissional-isolado.sql criou e o que
-- o e2e do profissional gravou (atendimento concluído, comissão, eventos): a loja,
-- a dona e os dois profissionais de IDs fixos e3a00000-…, numa transação só. Roda no fim de toda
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
  v_dona uuid := 'e3a00000-0000-4000-8000-0000000000d1';
  v_prof_a uuid := 'e3a00000-0000-4000-8000-0000000000e1';
  v_prof_b uuid := 'e3a00000-0000-4000-8000-0000000000e2';
  v_loja uuid := 'e3a00000-0000-4000-8000-0000000000a0';
  v_dono text := current_setting('brizu.e2e_dono');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: a loja com o ID fixo E o slug dela; a dona com o ID
  -- fixo E o e-mail dela, sem outra loja
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja AND coalesce(slug, '') <> 'e2e-profissional-isolado')
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE (id = v_dona AND coalesce(email, '') <> 'e2e-prof-dona@teste.invalid')
                    OR (id = v_prof_a AND coalesce(email, '') <> 'e2e-prof-a@teste.invalid')
                    OR (id = v_prof_b AND coalesce(email, '') <> 'e2e-prof-b@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id IN (v_dona, v_prof_a, v_prof_b) AND id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e do profissional com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_prof_a, v_prof_b)) THEN
      RAISE NOTICE 'nada do e2e do profissional no banco: nada a remover';
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name LIKE '% ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados do e2e do profissional são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  -- o que tem a loja sem chave estrangeira para ela (eventos), e o resto em
  -- cascata a partir da loja (cliente e agendamento)
  DELETE FROM public.appointment_consumption_runs WHERE shop_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id IN (v_dona, v_prof_a, v_prof_b);
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_prof_a, v_prof_b))
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.professionals WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.services WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja OR user_id IN (v_dona, v_prof_a, v_prof_b))
     OR EXISTS (SELECT 1 FROM public.comandas WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.comanda_items WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.commissions WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.finance_entries WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.cash_register_sessions WHERE shop_id = v_loja) THEN
    RAISE EXCEPTION 'a remoção do e2e do profissional deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e do profissional removidos';
END $remover$;
COMMIT;
