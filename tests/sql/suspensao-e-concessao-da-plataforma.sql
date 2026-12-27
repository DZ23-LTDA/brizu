-- R64, A19 e V1 (migração 20261124003333): suspender, ocultar e revogar concessão valem de verdade.
--   * suspenso: acesso restrito e fora da vitrine, mesmo que a cobrança regrave plano ativo e a dona salve Configurações;
--     o horário marcado continua visível para o cliente; reativar não dá plano a quem não paga;
--   * oculto: a dona salva Configurações e segue oculto; quando a plataforma libera, volta a escolha DELA;
--   * o motivo só a dona e a sócia leem; nenhuma medida é gravada pela API;
--   * concessão revogada: o recurso pago volta a ficar bloqueado, e quem paga volta ao plano que paga;
--   * ninguém da equipe, nem o super_admin, lê ou grava subscription_overrides pela API.
-- Cada pedido roda como a API roda (sessão authenticator, papel e JWT da pessoa), por isso o arquivo vai como
-- supabase_admin (ver scripts/test-db-local.mjs).
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

-- devolve a primeira coluna da primeira linha, ou erro:<código ou texto da exceção>
CREATE FUNCTION pg_temp.pede(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql INTO v_ret;
  EXCEPTION
    WHEN raise_exception THEN v_ret := 'erro:' || SQLERRM;
    WHEN OTHERS THEN v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid()
  FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional', 'estranho', 'plataforma', 'cliente',
                    'loja', 'ficha', 'horario']) AS n;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _nome $f$;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'prova-3333-' || id || '@teste.invalid', now(), now(), now()
    FROM ids WHERE nome NOT IN ('loja', 'ficha', 'horario');
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  SET LOCAL session_replication_role = origin;
END $$;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan, plan_status, plan_expires_at, trial_ends_at,
                          marketplace_visible, bookings_enabled)
VALUES (ARRAY['barbearia'], pg_temp.id('loja'), pg_temp.id('owner'), 'Prova 3333', 'prova-3333-' || replace(pg_temp.id('loja')::text, '-', ''),
        'free', 'active', NULL, now() - interval '1 day', true, true);
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id('loja'), id, nome::public.member_role FROM ids
 WHERE nome IN ('admin', 'manager', 'reception', 'professional')
ON CONFLICT DO NOTHING;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
  VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Cliente da prova', '+5511900003333', pg_temp.id('cliente'));
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, status)
  VALUES (pg_temp.id('horario'), pg_temp.id('loja'), pg_temp.id('ficha'), gen_random_uuid(), gen_random_uuid(), now() + interval '2 days',
          now() + interval '2 days 1 hour', 'confirmed');
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.servidor(_sql text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('service_role', NULL, _sql)
$f$;
CREATE FUNCTION pg_temp.acesso() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id('owner'),
                      format('SELECT access FROM public.dz23_plan_state(%L)', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.na_vitrine() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT marketplace_visible FROM public.shops WHERE id = %L', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.a_dona_salva(_visivel boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id('owner'), format(
    'UPDATE public.shops SET name = name, marketplace_visible = %L, bookings_enabled = true WHERE id = %L RETURNING ''salvou''',
    _visivel, pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.revoga(_assinatura text, _preco text, _situacao text, _plano text) RETURNS text
LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format(
    $q$SELECT public.brizu_revogar_override((SELECT id FROM public.subscription_overrides WHERE shop_id = %L
         ORDER BY active DESC, granted_at DESC LIMIT 1), 'fim da cortesia', %L, ARRAY['live', 'sandbox'],
         %L, %L, %L, %L, 'monthly') ->> 'plan'$q$,
    pg_temp.id('loja'), pg_temp.id('plataforma'), _assinatura, _preco, _situacao, _plano))
$f$;
CREATE FUNCTION pg_temp.concede(_plano text DEFAULT 'pro', _acao text DEFAULT 'lifetime', _ate timestamptz DEFAULT NULL)
RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format(
    'SELECT public.brizu_criar_override(%L, %L, ''manual'', %L, ''cortesia'', 0, %L, %L) ->> ''new_plan''',
    pg_temp.id('loja'), _plano, _acao, _ate, pg_temp.id('plataforma')))
$f$;
-- a cobrança grava a loja sem saber de concessão nem de suspensão
CREATE FUNCTION pg_temp.a_cobranca_grava(_plano text, _situacao text, _vence timestamptz, _origem text DEFAULT 'manual')
RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere('a cobrança grava', pg_temp.servidor(format(
    'UPDATE public.shops SET plan = %L, plan_status = %L, plan_expires_at = %L, plan_origem = %L WHERE id = %L '
    'RETURNING ''gravou''',
    _plano, _situacao, _vence, _origem, pg_temp.id('loja'))), 'gravou')
$f$;
CREATE FUNCTION pg_temp.a_stripe_muda(_situacao text) RETURNS void LANGUAGE sql AS $f$
  SELECT pg_temp.confere('o espelho muda', pg_temp.servidor(format(
    'UPDATE public.stripe_subscriptions SET status = %L WHERE shop_id = %L RETURNING ''mudou''',
    _situacao, pg_temp.id('loja'))), 'mudou')
$f$;
CREATE FUNCTION pg_temp.plano() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT tier || ''/'' || access FROM private.brizu_plano_acesso(%L)', pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.assinatura() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(format('SELECT string_agg(to_jsonb(x)::text, '','') FROM public.stripe_subscriptions x WHERE shop_id = %L',
                                 pg_temp.id('loja')))
$f$;
CREATE FUNCTION pg_temp.medida(_funcao text, _medida text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.servidor(CASE _funcao
    WHEN 'tirar' THEN format('SELECT ''fez'' FROM public.brizu_tirar_do_ar(%L, %L, ''denúncia em análise'')',
                             pg_temp.id('loja'), _medida)
    ELSE format('SELECT ''fez'' FROM (SELECT public.brizu_devolver_ao_ar(%L, %L)) x', pg_temp.id('loja'), _medida) END)
$f$;
DO $$
DECLARE f regprocedure;
BEGIN
  GRANT SELECT ON ids TO PUBLIC;
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = pg_my_temp_schema() LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', f);
  END LOOP;
END $$;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
  v_loja constant uuid := pg_temp.id('loja');
  v_quem record;
  v_sql text;
  v_assinatura text;
BEGIN
  PERFORM pg_temp.confere('sem plano nem teste', pg_temp.acesso(), 'RESTRICTED');

  -- 1) nada disso se alcança pela API
  FOR v_quem IN SELECT nome, id FROM ids
                 WHERE nome IN ('owner', 'admin', 'manager', 'reception', 'professional', 'estranho', 'plataforma') LOOP
    FOREACH v_sql IN ARRAY ARRAY[
      'UPDATE public.shops SET suspensa_em = DEFAULT', 'UPDATE public.shops SET oculta_em = DEFAULT',
      'SELECT 1 FROM public.subscription_overrides', 'INSERT INTO public.subscription_overrides DEFAULT VALUES',
      'UPDATE public.subscription_overrides SET active = DEFAULT', 'DELETE FROM public.subscription_overrides',
      'SELECT 1 FROM private.brizu_fora_do_ar',
      format('SELECT public.brizu_tirar_do_ar(%L, ''suspensao'', ''golpe'')', v_loja),
      format('SELECT public.brizu_devolver_ao_ar(%L, ''suspensao'')', v_loja)] LOOP
      PERFORM pg_temp.confere(v_quem.nome || ': ' || v_sql, pg_temp.pede('authenticated', v_quem.id, v_sql), 'erro:42501');
    END LOOP;
  END LOOP;

  -- 2) concessão: vitalício revogado volta a bloquear; repetir é erro
  PERFORM pg_temp.confere('concede vitalício', pg_temp.concede(), 'pro');
  PERFORM pg_temp.confere('vitalício libera', pg_temp.acesso(), 'FULL');
  PERFORM pg_temp.confere('revogar com assinatura que não existe', pg_temp.revoga('sub_x', 'p', 'active', 'pro'),
                          'erro:assinatura_mudou');
  PERFORM pg_temp.confere('recusa não muda nada', pg_temp.acesso(), 'FULL');
  PERFORM pg_temp.confere('revoga', pg_temp.revoga(NULL, NULL, NULL, NULL), 'free');
  PERFORM pg_temp.confere('revogado volta a bloquear', pg_temp.acesso(), 'RESTRICTED');
  PERFORM pg_temp.confere('revogar de novo', pg_temp.revoga(NULL, NULL, NULL, NULL), 'erro:concessao_ja_revogada');

  -- vitalício vale mesmo com o plano vencido ou cancelado na cobrança; bloqueio vale mesmo com a cobrança em dia
  PERFORM pg_temp.a_cobranca_grava('starter', 'active', now() - interval '10 days');
  PERFORM pg_temp.confere('concede', pg_temp.concede(), 'pro');
  PERFORM pg_temp.confere('vitalício a quem estava vencido', pg_temp.plano(), 'pro/FULL');
  PERFORM pg_temp.a_cobranca_grava('starter', 'canceled', now() - interval '10 days');
  PERFORM pg_temp.confere('vitalício depois do cancelamento da cobrança', pg_temp.plano(), 'pro/FULL');
  PERFORM pg_temp.confere('concede', pg_temp.concede('pro', 'block'), 'pro');
  PERFORM pg_temp.a_cobranca_grava('pro', 'active', now() + interval '30 days');
  PERFORM pg_temp.confere('bloqueado com a cobrança em dia', pg_temp.plano(), 'pro/RESTRICTED');
  PERFORM pg_temp.confere('bloqueio revogado de quem não paga', pg_temp.revoga(NULL, NULL, NULL, NULL), 'free');

  -- o webhook gravou a loja e o espelho da assinatura ainda não chegou: revogar nesse meio-tempo não tira o plano pago
  PERFORM pg_temp.confere('concede', pg_temp.concede(), 'pro');
  PERFORM pg_temp.a_cobranca_grava('starter', 'active', now() + interval '30 days', 'stripe');
  PERFORM pg_temp.confere('revoga antes do espelho', pg_temp.revoga(NULL, NULL, NULL, NULL), 'starter');
  PERFORM pg_temp.confere('segue no plano que a Stripe gravou', pg_temp.plano(), 'starter/FULL');
  PERFORM pg_temp.confere('concede', pg_temp.concede(), 'pro');
  PERFORM pg_temp.a_cobranca_grava('starter', 'canceled', now(), 'stripe');
  PERFORM pg_temp.confere('revoga depois do cancelamento', pg_temp.revoga(NULL, NULL, NULL, NULL), 'starter');
  PERFORM pg_temp.confere('cancelado segue sem acesso', pg_temp.plano(), 'starter/RESTRICTED');

  -- 3) quem paga volta ao plano que paga; assinatura de plano desconhecido não vira gratuito
  PERFORM pg_temp.confere('assinatura da prova', pg_temp.servidor(format($q$INSERT INTO public.stripe_subscriptions (shop_id, user_id, stripe_subscription_id,
      stripe_customer_id, product_id, price_id, status, environment, current_period_start, current_period_end)
    VALUES (%L, %L, 'sub_3333', 'cus_3333', 'prod_3333', 'starter_monthly', 'active', 'sandbox', now(), now() + interval '20 days')
    RETURNING 'criada'$q$, v_loja, pg_temp.id('owner'))), 'criada');
  v_assinatura := pg_temp.assinatura();
  PERFORM pg_temp.confere('concede', pg_temp.concede('premium', 'change_plan'), 'premium');
  PERFORM pg_temp.confere('concessão sobre assinatura paga', pg_temp.plano(), 'premium/FULL');
  PERFORM pg_temp.confere('preço fora do catálogo', pg_temp.revoga('sub_3333', 'starter_monthly', 'active', NULL),
                          'erro:plano_da_assinatura_desconhecido');
  PERFORM pg_temp.confere('revoga de quem paga', pg_temp.revoga('sub_3333', 'starter_monthly', 'active', 'starter'), 'starter');
  PERFORM pg_temp.confere('quem paga segue no plano pago', pg_temp.plano(), 'starter/FULL');
  -- com prazo: vence sozinha, sem cortar quem paga, e o encerramento devolve o plano pago
  PERFORM pg_temp.confere('concede', pg_temp.concede('premium', 'grant', now() + interval '5 days'), 'premium');
  PERFORM pg_temp.confere('concessão com prazo', pg_temp.plano(), 'premium/FULL');
  PERFORM pg_temp.confere('o prazo passa', pg_temp.servidor(format(
    'UPDATE public.subscription_overrides SET expires_at = now() - interval ''1 hour'' WHERE shop_id = %L AND active '
    'RETURNING ''passou''', v_loja)), 'passou');
  PERFORM pg_temp.confere('vencida, quem paga não é cortado', pg_temp.acesso(), 'FULL');
  PERFORM pg_temp.confere('encerrada', pg_temp.revoga('sub_3333', 'starter_monthly', 'active', 'starter'), 'starter');
  PERFORM pg_temp.confere('volta ao plano pago', pg_temp.plano(), 'starter/FULL');
  PERFORM pg_temp.confere('a assinatura da Stripe não foi tocada', pg_temp.assinatura(), v_assinatura);

  -- atraso no meio do período já pago: revogar não corta os dias pagos
  PERFORM pg_temp.a_cobranca_grava('starter', 'active', now() + interval '20 days');
  PERFORM pg_temp.confere('concede', pg_temp.concede('premium', 'grant'), 'premium');
  PERFORM pg_temp.a_stripe_muda('past_due');
  PERFORM pg_temp.confere('revoga em atraso', pg_temp.revoga('sub_3333', 'starter_monthly', 'past_due', 'starter'), 'starter');
  PERFORM pg_temp.confere('os dias pagos seguem', pg_temp.plano(), 'starter/FULL');
  -- cancelada na Stripe durante a concessão: o acesso continua até a concessão vencer ou ser revogada; depois vale o
  -- cancelamento
  PERFORM pg_temp.confere('concede com prazo', pg_temp.concede('premium', 'grant', now() + interval '30 days'), 'premium');
  PERFORM pg_temp.a_stripe_muda('canceled');
  PERFORM pg_temp.confere('cancelada, com concessão vigente', pg_temp.plano(), 'premium/FULL');
  PERFORM pg_temp.a_cobranca_grava('starter', 'canceled', now(), 'stripe');
  PERFORM pg_temp.confere('cancelada também na loja, com concessão vigente', pg_temp.plano(), 'premium/FULL');
  PERFORM pg_temp.confere('o prazo passa', pg_temp.servidor(format(
    'UPDATE public.subscription_overrides SET expires_at = now() - interval ''1 hour'' WHERE shop_id = %L AND active '
    'RETURNING ''passou''', v_loja)), 'passou');
  PERFORM pg_temp.confere('vencida, vale o cancelamento', pg_temp.acesso(), 'RESTRICTED');
  PERFORM pg_temp.confere('concede sem prazo', pg_temp.concede(), 'pro');
  PERFORM pg_temp.confere('cancelada, com vitalício', pg_temp.plano(), 'pro/FULL');
  PERFORM pg_temp.confere('revoga da cancelada', pg_temp.revoga(NULL, NULL, NULL, NULL), 'free');
  PERFORM pg_temp.confere('revogada, vale o cancelamento', pg_temp.acesso(), 'RESTRICTED');

  -- 4) suspensão
  PERFORM pg_temp.confere('suspende', pg_temp.medida('tirar', 'suspensao'), 'fez');
  PERFORM pg_temp.confere('suspender de novo', pg_temp.medida('tirar', 'suspensao'), 'erro:nada_a_mudar');
  PERFORM pg_temp.a_cobranca_grava('pro', 'active', now() + interval '30 days');
  PERFORM pg_temp.confere('a Stripe grava ativo e segue suspenso', pg_temp.acesso(), 'RESTRICTED');
  PERFORM pg_temp.confere('a dona salva suspensa', pg_temp.a_dona_salva(true), 'salvou');
  PERFORM pg_temp.confere('suspenso fora da vitrine', pg_temp.na_vitrine(), 'false');
  PERFORM pg_temp.confere('o cliente ainda vê o horário marcado', pg_temp.pede('authenticated', pg_temp.id('cliente'),
    format('SELECT name FROM public.client_booked_shops WHERE id = %L', v_loja)), 'Prova 3333');

  -- 5) motivo: dona e sócia leem; a equipe só sabe que está suspenso; quem é de fora, nada
  FOR v_quem IN SELECT i.nome, i.id, e.esperado
                  FROM (VALUES ('owner', 'true/denúncia em análise'), ('admin', 'true/denúncia em análise'),
                               ('manager', 'true/-'), ('reception', 'true/-'), ('professional', 'true/-'),
                               ('estranho', NULL), ('cliente', NULL)) AS e(nome, esperado)
                  JOIN ids i USING (nome) LOOP
    PERFORM pg_temp.confere('motivo para ' || v_quem.nome, pg_temp.pede('authenticated', v_quem.id,
      format('SELECT suspensa || ''/'' || coalesce(motivo_da_suspensao, ''-'') FROM public.brizu_fora_do_ar(%L)', v_loja)),
      v_quem.esperado);
  END LOOP;
  PERFORM pg_temp.confere('visitante', pg_temp.pede('anon', NULL,
    format('SELECT 1 FROM public.brizu_fora_do_ar(%L)', v_loja)), 'erro:42501');

  -- 6) ocultar por cima e reativar: continua fora da vitrine pela ocultação
  PERFORM pg_temp.confere('oculta', pg_temp.medida('tirar', 'ocultacao'), 'fez');
  PERFORM pg_temp.confere('desfaz a suspensão', pg_temp.medida('devolver', 'suspensao'), 'fez');
  PERFORM pg_temp.confere('desfazer de novo', pg_temp.medida('devolver', 'suspensao'), 'erro:nada_a_mudar');
  PERFORM pg_temp.confere('oculto trabalha normalmente', pg_temp.acesso(), 'FULL');
  PERFORM pg_temp.confere('a dona salva Configurações', pg_temp.a_dona_salva(true), 'salvou');
  PERFORM pg_temp.confere('e segue oculto', pg_temp.na_vitrine(), 'false');
  PERFORM pg_temp.confere('mostra de novo', pg_temp.medida('devolver', 'ocultacao'), 'fez');
  PERFORM pg_temp.confere('volta a escolha da dona: aparecer', pg_temp.na_vitrine(), 'true');
  PERFORM pg_temp.confere('medida', pg_temp.medida('tirar', 'ocultacao'), 'fez');
  PERFORM pg_temp.confere('a_dona_salva', pg_temp.a_dona_salva(false), 'salvou');
  PERFORM pg_temp.confere('medida', pg_temp.medida('devolver', 'ocultacao'), 'fez');
  PERFORM pg_temp.confere('volta a escolha da dona: não aparecer', pg_temp.na_vitrine(), 'false');
  PERFORM pg_temp.confere('a dona volta a mandar', pg_temp.a_dona_salva(true) || pg_temp.na_vitrine(), 'salvoutrue');

  -- 7) reativar não dá plano a quem não paga
  PERFORM pg_temp.a_cobranca_grava('free', 'active', NULL);
  PERFORM pg_temp.confere('medida', pg_temp.medida('tirar', 'suspensao'), 'fez');
  PERFORM pg_temp.confere('medida', pg_temp.medida('devolver', 'suspensao'), 'fez');
  PERFORM pg_temp.confere('reativado sem pagar', pg_temp.acesso(), 'RESTRICTED');
  PERFORM pg_temp.confere('sem motivo não suspende', pg_temp.servidor(
    format('SELECT public.brizu_tirar_do_ar(%L, ''suspensao'', ''  '')', v_loja)), 'erro:motivo_obrigatorio');
END $$;

RESET SESSION AUTHORIZATION;
SELECT 'OK: suspensão, ocultação e concessão da plataforma' AS resultado;
ROLLBACK;
