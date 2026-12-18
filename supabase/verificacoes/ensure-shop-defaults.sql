-- Verificação de public.ensure_shop_defaults (antes: tests/integration/
-- ensure-shop-defaults.test.ts, que só rodava com SUPABASE_TEST_URL e a chave de
-- serviço e no resto do tempo era pulado em silêncio). Roda numa transação e
-- DESFAZ tudo. Só em banco local/de teste: npm run test:db-local.
--
-- O que prova:
--  - loja vazia ganha os serviços padrão e "Profissional da casa", e a loja fica
--    marcada para revisão da dona (needs_owner_review);
--  - é idempotente: a segunda chamada não cria nada nem duplica.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

-- chamada como o servidor (service_role), como a rota que usa a função
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- no Brizu toda loja tem dona (shops.owner_id é obrigatório)
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'dona-defaults@teste.invalid', now(), now(), now());

-- o id da loja vai numa configuração da transação (a role do servidor não lê
-- tabela temporária do postgres)
WITH nova AS (
  INSERT INTO public.shops (owner_id, name, slug, business_type, marketplace_visible, plan_status)
  VALUES ('00000000-0000-4000-8000-0000000000d1', 'Teste Defaults',
          'verif-defaults-' || txid_current(), 'barbearia', false, 'trial')
  RETURNING id
)
SELECT set_config('verif.loja', id::text, true) FROM nova;

SET LOCAL ROLE service_role;

DO $t$
DECLARE
  v_loja uuid := current_setting('verif.loja')::uuid;
  r jsonb;
  n_serv int;
  n_prof int;
  v_revisar boolean;
BEGIN
  -- 1ª chamada: loja vazia
  r := to_jsonb(public.ensure_shop_defaults(v_loja));
  IF NOT (r @> '{"ok": true, "created_services": 2, "created_professionals": 1, "needs_owner_review": true}') THEN
    RAISE EXCEPTION 'FALHOU: 1a chamada devolveu % (esperado 2 servicos, 1 profissional, revisar)', r;
  END IF;
  SELECT count(*) INTO n_serv FROM public.services WHERE shop_id = v_loja AND active;
  SELECT count(*) INTO n_prof FROM public.professionals WHERE shop_id = v_loja AND active;
  SELECT needs_owner_review INTO v_revisar FROM public.shops WHERE id = v_loja;
  IF n_serv <> 2 OR n_prof <> 1 OR v_revisar IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: depois da 1a chamada: % servicos, % profissionais, revisar=% (esperado 2, 1, true)',
      n_serv, n_prof, v_revisar;
  END IF;

  -- 2ª chamada: idempotente
  r := to_jsonb(public.ensure_shop_defaults(v_loja));
  IF NOT (r @> '{"ok": true, "created_services": 0, "created_professionals": 0, "needs_owner_review": false}') THEN
    RAISE EXCEPTION 'FALHOU: 2a chamada devolveu % (esperado nada criado)', r;
  END IF;
  SELECT count(*) INTO n_serv FROM public.services WHERE shop_id = v_loja AND active;
  SELECT count(*) INTO n_prof FROM public.professionals WHERE shop_id = v_loja AND active;
  IF n_serv <> 2 OR n_prof <> 1 THEN
    RAISE EXCEPTION 'FALHOU: 2a chamada duplicou: % servicos, % profissionais (esperado 2, 1)', n_serv, n_prof;
  END IF;

  RAISE NOTICE 'ensure_shop_defaults OK (cria os padrões e é idempotente)';
END $t$;

ROLLBACK;
