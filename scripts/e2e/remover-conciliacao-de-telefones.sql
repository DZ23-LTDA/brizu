-- Remove do banco LOCAL o que tests/e2e/fixtures/conciliacao-de-telefones.sql criou e o
-- que o e2e da conciliação gravou (o telefone corrigido e o grupo fechado): a loja, a
-- dona e a recepção de IDs fixos e5c00000-…, numa transação só. Roda no fim de toda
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
  v_dona uuid := 'e5c00000-0000-4000-8000-0000000000d1';
  v_recepcao uuid := 'e5c00000-0000-4000-8000-0000000000e1';
  v_loja uuid := 'e5c00000-0000-4000-8000-0000000000a0';
  v_dono text := current_setting('brizu.e2e_dono');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: a loja com o ID fixo, o slug dela E a dona dela; a dona
  -- e a recepção com o ID fixo E o e-mail delas, sem outra loja (nem como dona, nem
  -- como membro): a limpeza sem token não apaga usuário de fora
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') <> 'e2e-conciliacao-de-telefones' OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE (id = v_dona AND coalesce(email, '') <> 'e2e-conciliacao-dona@teste.invalid')
                    OR (id = v_recepcao AND coalesce(email, '') <> 'e2e-conciliacao-recepcao@teste.invalid'))
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id IN (v_dona, v_recepcao) AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members
                 WHERE user_id IN (v_dona, v_recepcao) AND shop_id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e da conciliação com estes IDs';
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao)) THEN
      RAISE NOTICE 'nada do e2e da conciliação no banco: nada a remover';
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name LIKE '% ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados do e2e da conciliação são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  -- os grupos apontam para fichas da loja (titular_id): saem antes; o resto
  -- (fichas, membros) vai em cascata a partir da loja; eventos não têm chave
  -- estrangeira para ela
  DELETE FROM public.clientes_telefone_conciliacao WHERE shop_id = v_loja;
  DELETE FROM public.appointment_consumption_runs WHERE shop_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id IN (v_dona, v_recepcao);
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM auth.users WHERE id IN (v_dona, v_recepcao))
     OR EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.domain_events WHERE tenant_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.outbox_events WHERE tenant_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.appointment_consumption_runs WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja OR user_id IN (v_dona, v_recepcao)) THEN
    RAISE EXCEPTION 'a remoção do e2e da conciliação deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e da conciliação removidos';
END $remover$;
COMMIT;
