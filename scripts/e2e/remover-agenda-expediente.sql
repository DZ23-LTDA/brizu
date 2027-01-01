-- Remove do banco LOCAL o que tests/e2e/fixtures/agenda-expediente.sql criou e o
-- que o e2e da agenda gravou: as lojas e os usuários de IDs fixos e2a00000-…,
-- numa transação só. Roda no fim de toda execução (também no CI) e é a saída
-- quando uma execução interrompida deixou sobra.
--
-- Com o token da execução (`\set e2e_dono '<token>'`, o que o executor passa),
-- só apaga se as lojas forem DESTA execução (o token vai no nome delas); sem nada
-- da fixture no banco, não faz nada. Sem o token (limpeza à mão de uma sobra),
-- apaga a fixture inteira pelos IDs.
\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_usuarios uuid[] := ARRAY['e2a00000-0000-4000-8000-0000000000d1',
                             'e2a00000-0000-4000-8000-0000000000e1']::uuid[];
  v_lojas uuid[] := ARRAY['e2a00000-0000-4000-8000-0000000000a0',
                          'e2a00000-0000-4000-8000-0000000000b0']::uuid[];
  v_dono text := current_setting('brizu.e2e_dono');
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: loja com o ID fixo E o slug dela; usuário com o
  -- ID fixo E o e-mail dela; usuário dono de outra loja não é só da fixture
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = ANY (v_lojas)
                AND coalesce(slug, '') NOT IN ('e2e-agenda-com-horario', 'e2e-agenda-sem-horario'))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE id = ANY (v_usuarios) AND coalesce(email, '') NOT LIKE 'e2e-agenda-%@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE owner_id = ANY (v_usuarios) AND NOT (id = ANY (v_lojas))) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e da agenda com estes IDs';
  END IF;
  -- com o token: só o que esta execução criou (a fixture cria usuários e lojas
  -- juntos, numa transação; loja de outro token é sobra de outra execução)
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = ANY (v_lojas))
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_usuarios)) THEN
      RAISE NOTICE 'nada do e2e da agenda no banco: nada a remover';
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.shops
         WHERE id = ANY (v_lojas) AND name LIKE '% ' || v_dono) <> 2 THEN
      RAISE EXCEPTION 'recusado: os dados do e2e da agenda são de outra execução; remova à mão sem o token';
    END IF;
  END IF;
  -- compromissos do Google dos profissionais da fixture: explícito, sem depender da
  -- cascata a partir de professionals
  DELETE FROM public.calendar_busy_blocks
   WHERE professional_id IN ('e2a00000-0000-4000-8000-0000000000a1',
                             'e2a00000-0000-4000-8000-0000000000b1');
  DELETE FROM public.appointment_consumption_runs r
   USING public.appointments a
   WHERE r.appointment_id = a.id AND a.shop_id = ANY (v_lojas);
  DELETE FROM public.appointments WHERE shop_id = ANY (v_lojas);
  -- eventos das lojas (sem chave estrangeira para a loja; o outbox sai em
  -- cascata com o domain_events e o que sobrar, direto)
  DELETE FROM public.domain_events WHERE tenant_id = ANY (v_lojas);
  DELETE FROM public.outbox_events WHERE tenant_id = ANY (v_lojas);
  DELETE FROM public.shops WHERE id = ANY (v_lojas);
  DELETE FROM auth.users WHERE id = ANY (v_usuarios);
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = ANY (v_lojas))
     OR EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_usuarios))
     OR EXISTS (SELECT 1 FROM public.calendar_busy_blocks
                 WHERE professional_id IN ('e2a00000-0000-4000-8000-0000000000a1',
                                           'e2a00000-0000-4000-8000-0000000000b1')) THEN
    RAISE EXCEPTION 'a remoção do e2e da agenda deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e da agenda removidos';
END $remover$;
COMMIT;
