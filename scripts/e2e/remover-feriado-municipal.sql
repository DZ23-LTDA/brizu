-- Remove do banco LOCAL o que tests/e2e/fixtures/feriado-municipal.sql criou e o que
-- o e2e do feriado municipal gravou: a loja e a dona de IDs fixos e5f00000-… (o
-- bloqueio do feriado sai em cascata com a loja), o feriado "Feriado E2E <token>" e a
-- marca de carga do ano, se foi a fixture que a criou (fonte 'e2e-feriado-municipal'),
-- numa transação só. Roda no fim de toda execução (também no CI) e é a saída quando
-- uma execução interrompida deixou sobra.
--
-- Com o token da execução (`\set e2e_dono '<token>'`, o que o executor passa), só
-- apaga se a loja for DESTA execução (o token vai no nome dela); sem nada da fixture
-- no banco, não faz nada. Sem o token (limpeza à mão de uma sobra), o token vem do
-- nome da loja de ID fixo; sem a loja e com feriado ou carga do e2e no banco, RECUSA
-- sem apagar nada (rode de novo com o token). O feriado e a carga só saem pelo token
-- exato ("Feriado E2E <token>" e versão = token), nunca por prefixo.
-- O formato do nome da loja ("CI E2E Feriado <token>", tests/e2e/fixtures/feriado-
-- municipal.sql) é o que liga a loja ao token: mudou lá, muda aqui.
\set ON_ERROR_STOP 1
\if :{?e2e_dono}
\else
  \set e2e_dono ''
\endif
SELECT set_config('brizu.e2e_dono', :'e2e_dono', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_dona uuid := 'e5f00000-0000-4000-8000-0000000000d1';
  v_loja uuid := 'e5f00000-0000-4000-8000-0000000000a0';
  v_dono text := current_setting('brizu.e2e_dono');
  v_nome text;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  -- só o que é desta fixture: a loja com o ID fixo, o slug dela E a dona dela; a dona
  -- com o ID fixo E o e-mail dela, sem outra loja (nem como dona, nem como membro)
  IF EXISTS (SELECT 1 FROM public.shops
              WHERE id = v_loja
                AND (coalesce(slug, '') <> 'e2e-feriado-municipal' OR owner_id IS DISTINCT FROM v_dona))
     OR EXISTS (SELECT 1 FROM auth.users
                 WHERE id = v_dona AND coalesce(email, '') <> 'e2e-feriado-dona@teste.invalid')
     OR EXISTS (SELECT 1 FROM public.shops WHERE owner_id = v_dona AND id <> v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = v_dona AND shop_id <> v_loja) THEN
    RAISE EXCEPTION 'recusado: há dado fora do e2e do feriado municipal com estes IDs';
  END IF;
  IF v_dono = '' THEN
    -- limpeza à mão: o token é o do nome da loja de ID fixo (a fixture grava loja,
    -- feriado e carga numa transação só, então sem a loja não há sobra dela)
    SELECT name INTO v_nome FROM public.shops WHERE id = v_loja;
    IF v_nome IS NOT NULL THEN
      IF v_nome !~ '^CI E2E Feriado [0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'recusado: a loja de ID fixo não tem o nome da fixture';
      END IF;
      v_dono := right(v_nome, 12);
    ELSIF EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                   WHERE nome ~ '^Feriado E2E [0-9a-f]{12}$')
       OR EXISTS (SELECT 1 FROM public.brizu_feriados_regionais_cargas
                   WHERE fonte = 'e2e-feriado-municipal') THEN
      -- o token está no nome do feriado ("Feriado E2E <token>") e na versão da carga;
      -- recusa (nada sai): a remoção só termina "removidos" quando não sobra nada
      RAISE EXCEPTION 'recusado: há feriado ou carga do e2e sem a loja; nada foi apagado. '
        'O token está em brizu_feriados_regionais_cargas.versao (fonte e2e-feriado-municipal) ou no nome do feriado; '
        'rode de novo com \set e2e_dono ''<token>''';
    END IF;
  END IF;
  IF v_dono <> '' THEN
    IF v_dono !~ '^[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'recusado: token da execução inválido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_dona)
       AND NOT EXISTS (SELECT 1 FROM public.brizu_feriados_regionais WHERE nome = 'Feriado E2E ' || v_dono)
       AND NOT EXISTS (SELECT 1 FROM public.brizu_feriados_regionais_cargas
                        WHERE fonte = 'e2e-feriado-municipal' AND versao = v_dono) THEN
      RAISE NOTICE 'nada do e2e do feriado municipal no banco: nada a remover';
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
       AND NOT EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND name = 'CI E2E Feriado ' || v_dono) THEN
      RAISE EXCEPTION 'recusado: os dados do e2e do feriado municipal são de outra execução; remova à mão sem o token';
    END IF;
    DELETE FROM public.brizu_feriados_regionais WHERE nome = 'Feriado E2E ' || v_dono;
    DELETE FROM public.brizu_feriados_regionais_cargas
     WHERE fonte = 'e2e-feriado-municipal' AND versao = v_dono;
  END IF;
  -- o que tem a loja sem chave estrangeira para ela (eventos), e o resto em cascata
  -- a partir da loja (bloqueios, profissional, serviço, horário)
  DELETE FROM public.appointment_consumption_runs WHERE shop_id = v_loja;
  DELETE FROM public.domain_events WHERE tenant_id = v_loja;
  DELETE FROM public.outbox_events WHERE tenant_id = v_loja;
  DELETE FROM public.shops WHERE id = v_loja;
  DELETE FROM auth.users WHERE id = v_dona;
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja)
     OR EXISTS (SELECT 1 FROM auth.users WHERE id = v_dona)
     OR EXISTS (SELECT 1 FROM public.barber_schedule_blocks WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.clients WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.professionals WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.services WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja OR user_id = v_dona)
     OR (v_dono <> '' AND EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                                   WHERE nome = 'Feriado E2E ' || v_dono))
     OR (v_dono <> '' AND EXISTS (SELECT 1 FROM public.brizu_feriados_regionais_cargas
                                   WHERE fonte = 'e2e-feriado-municipal' AND versao = v_dono)) THEN
    RAISE EXCEPTION 'a remoção do e2e do feriado municipal deixou sobra';
  END IF;
  RAISE NOTICE 'dados do e2e do feriado municipal removidos';
END $remover$;
COMMIT;
