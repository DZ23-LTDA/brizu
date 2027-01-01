-- Remove do banco LOCAL o que tests/e2e/fixtures/agenda-repetir.sql criou e o que
-- o e2e da tela "Repetir" gravou (as repetições, a marca da série, o histórico,
-- os eventos e o outbox, e chaves de entrega por série, se o lembrete local
-- chegou a rodar): a loja e os usuários de IDs fixos e2470000-…, numa transação
-- só. Roda no fim de toda execução (também no CI) e é a saída quando uma
-- execução interrompida deixou sobra.
--
-- Com o token da execução (`\set e2e_dono '<token>'`, o que o executor passa), só
-- apaga se a loja for DESTA execução (o token vai no nome dela); sem nada da
-- fixture no banco, não faz nada. Sem o token (limpeza à mão de uma sobra), apaga
-- a fixture inteira pelos IDs.
\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_usuarios uuid[] := ARRAY['e2470000-0000-4000-8000-0000000000d1',
                             'e2470000-0000-4000-8000-0000000000e1']::uuid[];
  v_loja uuid := 'e2470000-0000-4000-8000-0000000000a0';
  v_prof uuid := 'e2470000-0000-4000-8000-0000000000a1';
  v_dono text := current_setting('brizu.e2e_dono');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: loja com o ID fixo E o slug dela; usuário com o ID
  -- fixo E o e-mail dela; usuário dono de outra loja não é só da fixture
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja AND coalesce(slug, '') <> 'e2e-agenda-repetir')
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE id = ANY (v_usuarios) AND coalesce(email, '') NOT LIKE 'e2e-repetir-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE owner_id = ANY (v_usuarios) AND id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e do Repetir com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_usuarios)) THEN
      RAISE NOTICE 'nada do e2e do Repetir no banco: nada a remover';
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name = 'CI E2E Repetir ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados do e2e do Repetir são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  DELETE FROM public.calendar_busy_blocks WHERE professional_id = v_prof;
  DELETE FROM public.appointment_consumption_runs r
   USING public.appointments a
   WHERE r.appointment_id = a.id AND a.shop_id = v_loja;
  -- as repetições apontam para o atendimento de origem (sem cascata): primeiro elas
  DELETE FROM public.appointments WHERE shop_id = v_loja AND recurrence_parent_id IS NOT NULL;
  DELETE FROM public.appointments WHERE shop_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.idempotency_keys
   WHERE key LIKE 'barber-appointment-delivery:v1:' || v_loja::text || ':%';
  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id = ANY (v_usuarios);
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_usuarios))
     OR EXISTS (SELECT 1 FROM public.calendar_busy_blocks WHERE professional_id = v_prof)
     OR EXISTS (SELECT 1 FROM public.outbox_events WHERE tenant_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE tenant_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.idempotency_keys
                 WHERE key LIKE 'barber-appointment-delivery:v1:' || v_loja::text || ':%') THEN
    RAISE EXCEPTION 'a remoção do e2e do Repetir deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e do Repetir removidos';
END $remover$;
COMMIT;
