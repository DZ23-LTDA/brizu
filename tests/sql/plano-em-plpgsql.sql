-- As funções do plano em PL/pgSQL (20261124003160) respondem o mesmo que as versões SQL de antes.
--
-- As versões em SQL entram aqui como cópias em pg_temp (get_effective_plan, do rollback da 3160; brizu_plano_acesso, da
-- 20261124003333; tests/unit/plano-em-plpgsql.test.ts confere o texto). Uma grade de 3.780 lojas de mentira combina plano, situação,
-- vencimento, teste grátis e ajuste administrativo, e cada uma é comparada:
--   * get_effective_plan e brizu_plano_acesso: a linha inteira, nos dois sentidos;
--   * brizu_recurso_liberado: cada par loja x recurso do catálogo, mais um recurso que não existe (mais
--     de 50.750 pares). A resposta esperada sai do acesso de referência com a mesma junção.
-- Migração que MUDAR a regra do plano atualiza as cópias daqui no mesmo commit.
--
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;
SET LOCAL statement_timeout = '600s';

CREATE OR REPLACE FUNCTION pg_temp.ref_effective_plan(_shop_id uuid) RETURNS TABLE(plan text, source text, expires_at timestamp with time zone, is_override boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT * FROM (
    SELECT o.new_plan AS plan, o.source, o.expires_at, true AS is_override
    FROM public.subscription_overrides o
    WHERE o.shop_id = _shop_id
      AND o.active = true
      AND o.action <> 'cancel'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    ORDER BY o.granted_at DESC
    LIMIT 1
  ) override
  UNION ALL
  SELECT s.plan, 'stripe'::text AS source, NULL::timestamptz AS expires_at, false AS is_override
  FROM public.shops s
  WHERE s.id = _shop_id
    AND NOT EXISTS (
      SELECT 1 FROM public.subscription_overrides o2
      WHERE o2.shop_id = _shop_id AND o2.active = true AND o2.action <> 'cancel'
        AND (o2.expires_at IS NULL OR o2.expires_at > now())
    )
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION pg_temp.ref_plano_acesso(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH s AS (
    SELECT sh.id, sh.business_type, sh.plan_status, sh.trial_ends_at, sh.plan_expires_at,
           sh.suspensa_em IS NOT NULL AS suspensa,
           public.dz23_vertical_for_business_type(sh.business_type) AS vertical
    FROM public.shops sh
    WHERE sh.id = _shop_id
  ),
  eff AS (
    SELECT effective.*
    FROM s
    CROSS JOIN LATERAL pg_temp.ref_effective_plan(s.id) effective
    LIMIT 1
  ),
  cancel_override AS (
    SELECT true AS canceled
    FROM s
    JOIN public.subscription_overrides o ON o.shop_id = s.id
    WHERE o.active
      AND o.action IN ('cancel', 'block')
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  ),
  concessao AS (
    SELECT true AS vigente
    FROM s
    JOIN public.subscription_overrides o ON o.shop_id = s.id
    WHERE o.active
      AND o.action NOT IN ('cancel', 'block', 'trial')
      AND lower(o.new_plan) <> 'free'
      AND (o.expires_at IS NULL OR o.expires_at > now())
    LIMIT 1
  )
  SELECT
    s.vertical,
    lower(coalesce(eff.plan, 'free')) AS tier,
    CASE WHEN s.suspensa OR (SELECT canceled FROM cancel_override) THEN 'canceled'
         WHEN (SELECT vigente FROM concessao) THEN 'active'
         ELSE lower(coalesce(s.plan_status, 'active')) END AS status,
    s.trial_ends_at,
    (s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now()) AS in_trial,
    CASE
      -- suspensa pela plataforma: vale sobre plano pago, concessão e teste
      WHEN s.suspensa THEN 'RESTRICTED'
      WHEN (SELECT canceled FROM cancel_override) THEN 'RESTRICTED'
      -- plano concedido pela plataforma: vale até o prazo dele, seja qual for a situação da cobrança
      WHEN (SELECT vigente FROM concessao) THEN 'FULL'
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('canceled', 'cancelled') THEN 'RESTRICTED'
      -- assinatura sem pagamento confirmado (Stripe unpaid/incomplete/paused):
      -- nem plano nem teste — antes caía no ramo do teste grátis
      WHEN lower(coalesce(s.plan_status, 'active')) IN ('unpaid', 'incomplete', 'paused') THEN 'RESTRICTED'
      -- pagamento atrasado: carência de 3 dias a partir do vencimento. Sem
      -- data de vencimento não há como contar a carência: restringe (o webhook
      -- da Stripe grava o início do atraso quando não vem o fim do período).
      -- (a renovação pode falhar antes do fim do período pago: até o vencimento
      -- o acesso é completo — nada pago é cortado)
      WHEN lower(coalesce(s.plan_status, 'active')) = 'past_due'
        THEN CASE WHEN s.plan_expires_at > now() THEN 'FULL'
                  WHEN s.plan_expires_at > now() - interval '3 days' THEN 'GRACE'
                  ELSE 'RESTRICTED' END
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND (s.plan_expires_at IS NULL OR s.plan_expires_at > now())
        THEN 'FULL'
      -- plano pago vencido que a rotina ainda não marcou: a mesma carência
      WHEN lower(coalesce(eff.plan, 'free')) <> 'free'
           AND lower(coalesce(s.plan_status, 'active')) = 'active'
           AND s.plan_expires_at > now() - interval '3 days'
        THEN 'GRACE'
      WHEN s.trial_ends_at IS NOT NULL AND s.trial_ends_at > now() THEN 'TRIAL'
      ELSE 'RESTRICTED'
    END AS access
  FROM s
  LEFT JOIN eff ON true;
$$;

CREATE TEMP TABLE t_loja ON COMMIT DROP AS
SELECT gen_random_uuid() AS id, row_number() OVER () AS n, p.plano, s.situacao, v.vence, t.teste, a.ajuste
  FROM unnest(ARRAY['free', 'pro', 'PRO', 'premium', 'desconhecido']) AS p(plano)
 CROSS JOIN unnest(ARRAY['active', 'Active', 'trialing', 'past_due', 'canceled', 'cancelled', 'unpaid',
                         'incomplete', 'paused']) AS s(situacao)
 CROSS JOIN unnest(ARRAY[NULL, '10 days', '-1 day', '-5 days']::interval[]) AS v(vence)
 CROSS JOIN unnest(ARRAY[NULL, '5 days', '-5 days']::interval[]) AS t(teste)
 CROSS JOIN unnest(ARRAY['nenhum', 'concedido', 'vencido', 'desligado', 'cancelado', 'bloqueado', 'dois']) AS a(ajuste);

-- sem gatilhos nem chaves estrangeiras: são lojas de mentira, desfeitas no fim
SET LOCAL session_replication_role = replica;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan, plan_status, plan_expires_at, trial_ends_at)
SELECT ARRAY['barbearia'], id, gen_random_uuid(), 'Paridade ' || n, 'paridade-3160-' || n, plano, situacao, now() + vence, now() + teste
  FROM t_loja;
INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by, granted_at, expires_at, active)
SELECT l.id, o.plano, 'manual', o.acao, gen_random_uuid(), now() + o.quando, now() + o.vence, o.ativo
  FROM t_loja AS l
  JOIN (VALUES
    ('concedido', 'premium', 'grant',  interval '-1 day',  NULL::interval,     true),
    ('vencido',   'premium', 'grant',  interval '-9 days', interval '-1 day',  true),
    ('desligado', 'premium', 'grant',  interval '-1 day',  NULL,               false),
    ('cancelado', 'free',    'cancel', interval '-1 day',  NULL,               true),
    ('bloqueado', 'pro',     'block',  interval '-1 day',  NULL,               true),
    -- o mais novo vale; o de cancelar já venceu
    ('dois',      'starter', 'grant',  interval '-3 days', NULL,               true),
    ('dois',      'business', 'renew', interval '-2 days', interval '20 days', true),
    ('dois',      'free',    'cancel', interval '-1 day',  interval '-1 hour', true)
  ) AS o(ajuste, plano, acao, quando, vence, ativo) ON o.ajuste = l.ajuste;
SET LOCAL session_replication_role = origin;
ANALYZE public.shops;
ANALYZE public.subscription_overrides;

DO $teste$
DECLARE
  v_n bigint;
  v_texto text;
  v_loja uuid;
BEGIN
  -- as três são PL/pgSQL, com os atributos e as permissões de antes
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_texto
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
   WHERE p.oid IN ('public.get_effective_plan(uuid)'::regprocedure, 'private.brizu_plano_acesso(uuid)'::regprocedure,
                   'private.brizu_recurso_liberado(uuid,text)'::regprocedure)
     AND (l.lanname <> 'plpgsql' OR NOT p.prosecdef OR p.provolatile <> 's'
          OR p.proowner <> 'postgres'::regrole OR p.proconfig IS NULL
          OR has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));
  IF v_texto IS NOT NULL THEN
    RAISE EXCEPTION 'linguagem, atributo ou permissão mudou em: %', v_texto;
  END IF;

  -- plano efetivo
  CREATE TEMP TABLE t_efetivo_ref ON COMMIT DROP AS
    SELECT l.id, r.* FROM t_loja AS l CROSS JOIN LATERAL pg_temp.ref_effective_plan(l.id) AS r;
  CREATE TEMP TABLE t_efetivo ON COMMIT DROP AS
    SELECT l.id, r.* FROM t_loja AS l CROSS JOIN LATERAL public.get_effective_plan(l.id) AS r;
  SELECT count(*) INTO v_n
    FROM ((TABLE t_efetivo_ref EXCEPT ALL TABLE t_efetivo) UNION ALL (TABLE t_efetivo EXCEPT ALL TABLE t_efetivo_ref)) AS d;
  IF v_n <> 0 THEN RAISE EXCEPTION 'get_effective_plan: % diferença(s) com a versão SQL', v_n; END IF;

  -- acesso
  CREATE TEMP TABLE t_acesso_ref ON COMMIT DROP AS
    SELECT l.id, r.* FROM t_loja AS l CROSS JOIN LATERAL pg_temp.ref_plano_acesso(l.id) AS r;
  CREATE TEMP TABLE t_acesso ON COMMIT DROP AS
    SELECT l.id, r.* FROM t_loja AS l CROSS JOIN LATERAL private.brizu_plano_acesso(l.id) AS r;
  SELECT count(*) INTO v_n
    FROM ((TABLE t_acesso_ref EXCEPT ALL TABLE t_acesso) UNION ALL (TABLE t_acesso EXCEPT ALL TABLE t_acesso_ref)) AS d;
  IF v_n <> 0 THEN RAISE EXCEPTION 'brizu_plano_acesso: % diferença(s) com a versão SQL', v_n; END IF;

  -- a grade não pode ser vazia nem de um caso só: uma linha por loja e as quatro respostas
  SELECT string_agg(DISTINCT access, ',' ORDER BY access) INTO v_texto FROM t_acesso;
  IF (SELECT count(*) FROM t_acesso) <> 3780 OR (SELECT count(*) FROM t_efetivo) <> 3780
     OR v_texto IS DISTINCT FROM 'FULL,GRACE,RESTRICTED,TRIAL' THEN
    RAISE EXCEPTION 'grade incompleta: % loja(s), respostas %', (SELECT count(*) FROM t_acesso), v_texto;
  END IF;

  -- recurso: cada par loja x recurso
  CREATE TEMP TABLE t_recurso ON COMMIT DROP AS
    SELECT a.id, f.feature, private.brizu_recurso_liberado(a.id, f.feature) AS veio,
           coalesce((a.access IN ('FULL', 'TRIAL') OR (a.access = 'GRACE' AND f.feature <> 'link_agendamento'))
                    AND e.included, false) AS esperado
      FROM t_acesso_ref AS a
     CROSS JOIN (SELECT DISTINCT feature FROM public.plan_entitlements UNION ALL SELECT 'recurso_que_nao_existe') AS f
      LEFT JOIN public.plan_entitlements AS e
        ON e.vertical = a.vertical AND e.feature = f.feature
       AND e.tier = CASE WHEN a.access = 'TRIAL' THEN 'trial' ELSE a.tier END;
  SELECT count(*) INTO v_n FROM t_recurso WHERE veio IS DISTINCT FROM esperado;
  IF v_n <> 0 THEN RAISE EXCEPTION 'brizu_recurso_liberado: % par(es) com resposta diferente', v_n; END IF;
  SELECT count(*) INTO v_n FROM t_recurso;
  IF v_n < 50750 OR (SELECT count(DISTINCT veio) FROM t_recurso) <> 2 THEN
    RAISE EXCEPTION 'grade de recursos incompleta: % par(es)', v_n;
  END IF;

  -- loja que não existe, loja nula e recurso nulo: nenhuma linha e "não liberado"
  SELECT id INTO STRICT v_loja FROM t_loja
   WHERE plano = 'pro' AND situacao = 'active' AND vence IS NULL AND teste IS NULL AND ajuste = 'nenhum';
  IF EXISTS (SELECT 1 FROM public.get_effective_plan(gen_random_uuid()))
     OR EXISTS (SELECT 1 FROM private.brizu_plano_acesso(gen_random_uuid()))
     OR EXISTS (SELECT 1 FROM private.brizu_plano_acesso(NULL))
     OR private.brizu_recurso_liberado(gen_random_uuid(), 'agenda') IS DISTINCT FROM false
     OR private.brizu_recurso_liberado(NULL, 'agenda') IS DISTINCT FROM false
     OR private.brizu_recurso_liberado(v_loja, NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'loja inexistente, loja nula ou recurso nulo mudou de resposta';
  END IF;

  -- o plano guardado na sessão é o da CONSULTA, não o da resposta: a loja que muda, muda na hora
  IF private.brizu_recurso_liberado(v_loja, 'agenda') IS NOT TRUE THEN
    RAISE EXCEPTION 'controle: a loja pro ativa deveria ter agenda';
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET plan_status = 'canceled' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF private.brizu_recurso_liberado(v_loja, 'agenda') IS NOT FALSE THEN
    RAISE EXCEPTION 'a loja cancelada continuou liberada na mesma sessão';
  END IF;

  RAISE NOTICE 'ok: plano em PL/pgSQL igual ao SQL em 3780 lojas e % pares loja x recurso', v_n;
END
$teste$;

ROLLBACK;
