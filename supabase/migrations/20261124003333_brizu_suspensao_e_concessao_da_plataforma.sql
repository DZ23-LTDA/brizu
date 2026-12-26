-- R64 (A19 e V1; ALTO): suspender, reativar e revogar concessão valem de verdade.
--
-- Antes:
--   suspender e reativar  gravavam plan_status, que o webhook da Stripe regrava na próxima cobrança: a loja suspensa que
--                         paga voltava sozinha, e reativar dava plano ativo a quem não paga.
--   revogar concessão     só mudava active. O plano gravado em shops ficava: o vitalício revogado continuava com tudo, e
--                         o cancelamento revogado deixava bloqueado quem paga.
--   ler concessão         qualquer membro lia plano, motivo, valor e autor da concessão ativa.
--
--   ocultar da vitrine    usava marketplace_visible, a mesma coluna da dona: ao salvar Configurações com a agenda ligada, o
--                         estabelecimento oculto voltava sozinho.
--
-- Agora:
--   shops.suspensa_em     estado da plataforma, fora do alcance da Stripe e do Pix. Enquanto preenchido, o acesso é
--                         RESTRICTED. Reativar limpa só esta coluna. Horário já marcado não é tocado.
--   shops.oculta_em       fora da vitrine, da busca e da reserva pública por decisão da plataforma; o painel segue normal.
--   marketplace_visible   fica falso enquanto uma das duas estiver preenchida, por gatilho: as visões e funções públicas
--                         já filtram por ele, então nenhuma fica de fora. A vontade da dona é guardada e volta depois.
--   o motivo              fica fora de shops, que toda a equipe lê: só a dona e a sócia o veem, por função. O cliente final
--                         vê apenas que o agendamento está indisponível.
--   brizu_revogar_override desativa a concessão e recalcula a loja, na mesma transação, a partir do que existe: Pix
--                         vigente, assinatura da Stripe ou, sem nenhum dos dois, gratuito.
--   concessão vigente     decide o acesso sozinha. Antes, a cobrança a desfazia: o vitalício dado a quem já tinha vencido ou
--                         cancelado seguia bloqueado, e a Stripe reabria quem a plataforma tinha bloqueado.
--   concessão vencida     a rotina de cobrança a encerra por brizu_revogar_override; antes o plano concedido ficava gravado.
--   subscription_overrides fica sem política e sem privilégio para a API. A plataforma lê e grava pelo servidor.
--
-- Não usei uma concessão 'cancel' para suspender: trg_deactivate_prev_overrides desativa a anterior a cada nova, então
-- suspender apagaria um vitalício, e reativar não teria como devolvê-lo.
-- Rollback: docs/deploy/rollback/20261124003333-desfaz-suspensao-e-concessao-da-plataforma.sql (reabre as falhas).
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

-- ---------------------------------------------------------------------------
-- 1) Suspensão e ocultação pela plataforma
-- ---------------------------------------------------------------------------
ALTER TABLE public.shops ADD COLUMN suspensa_em timestamptz, ADD COLUMN oculta_em timestamptz;
COMMENT ON COLUMN public.shops.suspensa_em IS
  'Suspensa pela plataforma desde este instante; nulo = não suspensa. Só o servidor grava (20261124003333).';
COMMENT ON COLUMN public.shops.oculta_em IS
  'Fora da vitrine por decisão da plataforma desde este instante; nulo = não oculta. Só o servidor grava (20261124003333).';

CREATE TABLE private.brizu_fora_do_ar (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  -- o que a dona escolheu em "Aparecer na vitrine", para devolver quando a plataforma liberar
  vitrine_da_dona boolean NOT NULL,
  motivo_da_suspensao text CHECK (length(btrim(motivo_da_suspensao)) BETWEEN 3 AND 500),
  motivo_da_ocultacao text CHECK (length(btrim(motivo_da_ocultacao)) BETWEEN 3 AND 500)
);
ALTER TABLE private.brizu_fora_do_ar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_fora_do_ar FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_vitrine_fora_do_ar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.suspensa_em IS NOT NULL OR NEW.oculta_em IS NOT NULL THEN
    INSERT INTO private.brizu_fora_do_ar AS f (shop_id, vitrine_da_dona) VALUES (NEW.id, NEW.marketplace_visible)
    ON CONFLICT (shop_id) DO UPDATE SET vitrine_da_dona = EXCLUDED.vitrine_da_dona;
    NEW.marketplace_visible := false;
  ELSIF OLD.suspensa_em IS NOT NULL OR OLD.oculta_em IS NOT NULL THEN
    DELETE FROM private.brizu_fora_do_ar f WHERE f.shop_id = NEW.id
    RETURNING f.vitrine_da_dona INTO NEW.marketplace_visible;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_vitrine_fora_do_ar() FROM PUBLIC, anon, authenticated;

-- a dona mexe na vitrine com o estabelecimento fora do ar
CREATE TRIGGER zz_vitrine_da_dona BEFORE UPDATE OF marketplace_visible ON public.shops
  FOR EACH ROW
  WHEN (NEW.suspensa_em IS NOT DISTINCT FROM OLD.suspensa_em AND NEW.oculta_em IS NOT DISTINCT FROM OLD.oculta_em
        AND (NEW.suspensa_em IS NOT NULL OR NEW.oculta_em IS NOT NULL))
  EXECUTE FUNCTION private.brizu_vitrine_fora_do_ar();
-- entra ou sai do ar; suspender quem já está oculto (e o contrário) não regrava a vontade da dona
CREATE TRIGGER zz_vitrine_fora_do_ar BEFORE UPDATE OF suspensa_em, oculta_em ON public.shops
  FOR EACH ROW
  WHEN ((OLD.suspensa_em IS NULL AND OLD.oculta_em IS NULL) <> (NEW.suspensa_em IS NULL AND NEW.oculta_em IS NULL))
  EXECUTE FUNCTION private.brizu_vitrine_fora_do_ar();

CREATE FUNCTION public.brizu_tirar_do_ar(_shop_id uuid, _medida text, _motivo text)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_em timestamptz := now();
BEGIN
  IF _medida IS NULL OR _medida NOT IN ('suspensao', 'ocultacao') THEN
    RAISE EXCEPTION 'medida_invalida';
  END IF;
  IF coalesce(length(btrim(_motivo)), 0) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'motivo_obrigatorio';
  END IF;
  UPDATE public.shops s
     SET suspensa_em = CASE WHEN _medida = 'suspensao' THEN v_em ELSE s.suspensa_em END,
         oculta_em = CASE WHEN _medida = 'ocultacao' THEN v_em ELSE s.oculta_em END,
         updated_at = now()
   WHERE s.id = _shop_id
     AND CASE WHEN _medida = 'suspensao' THEN s.suspensa_em ELSE s.oculta_em END IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'nada_a_mudar';
  END IF;
  UPDATE private.brizu_fora_do_ar f
     SET motivo_da_suspensao = CASE WHEN _medida = 'suspensao' THEN btrim(_motivo) ELSE f.motivo_da_suspensao END,
         motivo_da_ocultacao = CASE WHEN _medida = 'ocultacao' THEN btrim(_motivo) ELSE f.motivo_da_ocultacao END
   WHERE f.shop_id = _shop_id;
  RETURN v_em;
END;
$$;

CREATE FUNCTION public.brizu_devolver_ao_ar(_shop_id uuid, _medida text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF _medida IS NULL OR _medida NOT IN ('suspensao', 'ocultacao') THEN
    RAISE EXCEPTION 'medida_invalida';
  END IF;
  UPDATE public.shops s
     SET suspensa_em = CASE WHEN _medida = 'suspensao' THEN NULL ELSE s.suspensa_em END,
         oculta_em = CASE WHEN _medida = 'ocultacao' THEN NULL ELSE s.oculta_em END,
         updated_at = now()
   WHERE s.id = _shop_id
     AND CASE WHEN _medida = 'suspensao' THEN s.suspensa_em ELSE s.oculta_em END IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'nada_a_mudar';
  END IF;
  -- a linha só sobra se a outra medida continua valendo
  UPDATE private.brizu_fora_do_ar f
     SET motivo_da_suspensao = CASE WHEN _medida = 'suspensao' THEN NULL ELSE f.motivo_da_suspensao END,
         motivo_da_ocultacao = CASE WHEN _medida = 'ocultacao' THEN NULL ELSE f.motivo_da_ocultacao END
   WHERE f.shop_id = _shop_id;
END;
$$;

-- a equipe vê que está fora do ar; o motivo, só a dona e a sócia
CREATE FUNCTION public.brizu_fora_do_ar(_shop_id uuid)
RETURNS TABLE(suspensa boolean, oculta boolean, motivo_da_suspensao text, motivo_da_ocultacao text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.suspensa_em IS NOT NULL, s.oculta_em IS NOT NULL,
         CASE WHEN d.dona THEN f.motivo_da_suspensao END, CASE WHEN d.dona THEN f.motivo_da_ocultacao END
    FROM public.shops s
    JOIN private.brizu_fora_do_ar f ON f.shop_id = s.id
    CROSS JOIN (SELECT public.is_shop_owner(_shop_id, auth.uid()) AS dona) d
   WHERE s.id = _shop_id
     AND public.is_shop_member(_shop_id, (SELECT auth.uid()));
$$;

REVOKE ALL ON FUNCTION public.brizu_tirar_do_ar(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_devolver_ao_ar(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_fora_do_ar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_tirar_do_ar(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_ao_ar(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_fora_do_ar(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.brizu_plano_acesso(_shop_id uuid)
RETURNS TABLE(vertical text, tier text, status text, trial_ends_at timestamptz, in_trial boolean, access text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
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
    CROSS JOIN LATERAL public.get_effective_plan(s.id) effective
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
END;
$$;

-- a prontidão gravada recalcula também quando a suspensão muda
CREATE OR REPLACE FUNCTION private.brizu_prontidao_apos_mudar_loja()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_recalcular_prontidao(ARRAY(
    SELECT n.id
      FROM nova AS n
      JOIN velha AS v ON v.id = n.id
     WHERE (n.name, n.slug, n.address, n.city, n.plan, n.plan_status, n.plan_expires_at, n.trial_ends_at,
            n.bookings_enabled, n.marketplace_visible, n.business_type, n.suspensa_em)
           IS DISTINCT FROM
           (v.name, v.slug, v.address, v.city, v.plan, v.plan_status, v.plan_expires_at, v.trial_ends_at,
            v.bookings_enabled, v.marketplace_visible, v.business_type, v.suspensa_em)));
  RETURN NULL;
END;
$$;

SELECT private.brizu_invalidar_prontidao();

-- ---------------------------------------------------------------------------
-- 2) Revogar a concessão e recalcular a loja
-- ---------------------------------------------------------------------------
-- O plano de uma assinatura só se conhece pelo catálogo do servidor (o espelho guarda o preço, não o plano). O servidor lê a
-- assinatura e manda o plano dela; aqui, com a loja travada, confere que a assinatura ainda é aquela. Se mudou no meio,
-- nada é gravado e o servidor refaz.
CREATE FUNCTION public.brizu_revogar_override(
  _override_id uuid,
  _motivo text,
  _por uuid,
  _ambientes text[],
  _assinatura text,
  _preco text,
  _situacao text,
  _plano text,
  _ciclo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_loja uuid;
  v_gravado record;
  v_concessao public.subscription_overrides%ROWTYPE;
  v_sub record;
  v_pix record;
  v_plano text := 'free';
  v_ciclo text;
  v_situacao text := 'active';
  v_vence timestamptz;
  v_origem text;
BEGIN
  SELECT o.shop_id INTO v_loja FROM public.subscription_overrides o WHERE o.id = _override_id;
  IF v_loja IS NULL THEN
    RAISE EXCEPTION 'concessao_inexistente';
  END IF;
  -- a loja antes da concessão: a mesma ordem de brizu_criar_override
  SELECT s.plan, s.plan_status, s.plan_cycle, s.plan_expires_at, s.plan_origem INTO v_gravado
    FROM public.shops s WHERE s.id = v_loja FOR UPDATE;

  UPDATE public.subscription_overrides o
     SET active = false,
         metadata = o.metadata || jsonb_build_object('revogada_em', now(), 'revogada_por', _por, 'motivo_da_revogacao', _motivo)
   WHERE o.id = _override_id AND o.active
  RETURNING o.* INTO v_concessao;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'concessao_ja_revogada';
  END IF;

  SELECT ss.stripe_subscription_id, ss.price_id, ss.status, ss.current_period_start, ss.current_period_end
    INTO v_sub
    FROM public.stripe_subscriptions ss
   WHERE ss.shop_id = v_loja
     AND ss.environment = ANY (_ambientes)
     AND ss.status IN ('active', 'trialing', 'past_due')
   ORDER BY (ss.status = 'past_due'), ss.created_at DESC, ss.stripe_subscription_id
   LIMIT 1;
  IF (v_sub.stripe_subscription_id, v_sub.price_id, v_sub.status)
     IS DISTINCT FROM (_assinatura, _preco, _situacao) THEN
    RAISE EXCEPTION 'assinatura_mudou';
  END IF;

  SELECT split_part(pc.plan_code, '_', 1) AS plano, split_part(pc.plan_code, '_', 2) AS ciclo, x.vence
    INTO v_pix
    FROM public.pix_charges pc
    CROSS JOIN LATERAL (
      SELECT coalesce(pc.ativa_ate, coalesce(pc.paid_at, pc.updated_at) + CASE
               WHEN pc.plan_code LIKE '%yearly' THEN interval '366 days'
               WHEN pc.plan_code LIKE '%sixMonth' THEN interval '183 days'
               WHEN pc.plan_code LIKE '%monthly' THEN interval '31 days'
             END) AS vence) x
   WHERE pc.shop_id = v_loja AND pc.status = 'paid' AND x.vence > now()
   ORDER BY x.vence DESC
   LIMIT 1;

  -- conceder sempre grava a origem 'manual'. Se hoje ela é de um gateway, a cobrança escreveu na loja depois da concessão, e
  -- o espelho dela pode ainda não ter chegado (o webhook grava a loja antes): vale o que a cobrança gravou. O vencimento
  -- só é recalculado abaixo quando o espelho já confirma o mesmo plano.
  IF (v_gravado.plan_origem = 'stripe' AND v_pix.vence IS NULL
      AND (v_sub.status IN ('active', 'trialing') AND v_sub.current_period_end > now()
           AND _plano = v_gravado.plan AND _ciclo = v_gravado.plan_cycle) IS NOT TRUE)
     OR (v_gravado.plan_origem = 'woovi' AND v_pix.vence IS NULL AND v_gravado.plan_expires_at > now()) THEN
    v_plano := v_gravado.plan;
    v_ciclo := v_gravado.plan_cycle;
    v_situacao := v_gravado.plan_status;
    v_vence := v_gravado.plan_expires_at;
    v_origem := v_gravado.plan_origem;
  ELSIF v_sub.stripe_subscription_id IS NOT NULL THEN
    IF _plano IS NULL OR _ciclo IS NULL THEN
      RAISE EXCEPTION 'plano_da_assinatura_desconhecido';
    END IF;
    v_plano := _plano;
    v_ciclo := _ciclo;
    v_origem := 'stripe';
    IF v_sub.status = 'past_due' THEN
      -- o espelho não diz qual período ficou sem pagar. Conceder não encurta o vencimento da loja: se ele não é o prazo da
      -- concessão, é o fim do que já foi pago. Sem ele, a carência conta de hoje, e o próximo aviso da Stripe acerta
      v_situacao := 'past_due';
      v_vence := CASE WHEN v_gravado.plan_expires_at <> coalesce(v_concessao.expires_at, 'infinity')
                      THEN least(v_gravado.plan_expires_at, v_sub.current_period_end)
                      ELSE greatest(v_sub.current_period_start, now()) END;
    ELSE
      v_vence := v_sub.current_period_end;
    END IF;
  END IF;
  -- o Pix vale até acabar: enquanto cobre hoje, o plano é o dele (20261124001380)
  IF v_pix.vence IS NOT NULL THEN
    v_vence := CASE WHEN v_origem = 'stripe' AND v_situacao = 'active' THEN greatest(v_pix.vence, v_vence)
                    ELSE v_pix.vence END;
    v_plano := v_pix.plano;
    v_ciclo := v_pix.ciclo;
    v_situacao := 'active';
    v_origem := 'woovi';
  END IF;

  UPDATE public.shops s
     SET plan = v_plano,
         plan_status = v_situacao,
         plan_cycle = coalesce(v_ciclo, s.plan_cycle),
         plan_expires_at = v_vence,
         plan_origem = v_origem,
         -- o teste dado por esta concessão acaba com ela
         trial_ends_at = CASE WHEN v_concessao.action = 'trial' THEN least(s.trial_ends_at, now())
                              ELSE s.trial_ends_at END,
         updated_at = now()
   WHERE s.id = v_loja;

  INSERT INTO public.integration_logs (shop_id, provider, kind, event, status, payload)
  VALUES (v_loja, 'manual', 'billing', 'subscription_state_changed', 'ok',
          jsonb_build_object('status', v_situacao, 'plan', v_plano, 'expiresAt', v_vence, 'source', 'override_revogado',
                             'overrideId', _override_id, 'action', v_concessao.action));

  RETURN jsonb_build_object('shop_id', v_loja, 'plan', v_plano, 'plan_status', v_situacao,
                            'plan_expires_at', v_vence, 'origem', v_origem);
END;
$$;
COMMENT ON FUNCTION public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text) IS
  'Revoga uma concessão manual e recalcula o plano da loja pelo que ela paga de fato (20261124003333).';
REVOKE ALL ON FUNCTION public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 3) Concessões só pelo servidor
-- ---------------------------------------------------------------------------
DROP POLICY "shop members read own active override" ON public.subscription_overrides;
DROP POLICY "super_admin inserts overrides" ON public.subscription_overrides;
DROP POLICY "super_admin reads overrides" ON public.subscription_overrides;
DROP POLICY "super_admin updates overrides" ON public.subscription_overrides;
REVOKE ALL ON TABLE public.subscription_overrides FROM PUBLIC, anon, authenticated;

DO $prova$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = 'public.subscription_overrides'::regclass) THEN
    RAISE EXCEPTION 'subscription_overrides: sobrou política';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS r(papel)
     WHERE has_any_column_privilege(r.papel, 'public.subscription_overrides', 'SELECT, INSERT, UPDATE, REFERENCES')
        OR has_table_privilege(r.papel, 'public.subscription_overrides', 'DELETE, TRUNCATE, TRIGGER')
        OR has_column_privilege(r.papel, 'public.shops', 'suspensa_em', 'UPDATE')
        OR has_column_privilege(r.papel, 'public.shops', 'oculta_em', 'UPDATE')
        OR has_function_privilege(r.papel,
             'public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text)', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'a API ainda alcança a concessão, a suspensão ou a ocultação';
  END IF;
END $prova$;

COMMIT;
