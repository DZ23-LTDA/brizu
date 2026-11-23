DROP FUNCTION IF EXISTS public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid);

CREATE OR REPLACE FUNCTION public.redeem_reward_safe(
  p_shop_id uuid,
  p_client_id uuid,
  p_reward_id uuid,
  p_appointment_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_created_by uuid DEFAULT NULL
)
RETURNS TABLE (
  o_redemption_id uuid,
  o_cost_points int,
  o_cost_cashback_cents int,
  o_kind text,
  o_discount_pct numeric,
  o_service_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reward_id uuid; v_reward_shop uuid; v_reward_name text;
  v_cost_points int; v_cost_cashback int;
  v_kind text; v_discount_pct numeric; v_service_id uuid; v_active boolean;
  v_points int; v_cashback int; v_redemption_id uuid;
  v_tx_kind text;
BEGIN
  SELECT lr.id, lr.shop_id, lr.name, lr.cost_points, lr.cost_cashback_cents,
         lr.kind, lr.discount_pct, lr.service_id, lr.active
    INTO v_reward_id, v_reward_shop, v_reward_name, v_cost_points, v_cost_cashback,
         v_kind, v_discount_pct, v_service_id, v_active
  FROM public.loyalty_rewards lr WHERE lr.id = p_reward_id;

  IF v_reward_id IS NULL THEN RAISE EXCEPTION 'recompensa não encontrada' USING ERRCODE='P0002'; END IF;
  IF NOT v_active THEN RAISE EXCEPTION 'recompensa inativa' USING ERRCODE='P0001'; END IF;
  IF v_reward_shop <> p_shop_id THEN RAISE EXCEPTION 'recompensa de outro shop' USING ERRCODE='P0001'; END IF;

  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (p_shop_id, p_client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  SELECT la.points, la.cashback_cents INTO v_points, v_cashback
  FROM public.loyalty_accounts la
  WHERE la.shop_id = p_shop_id AND la.client_id = p_client_id
  FOR UPDATE;

  IF v_points < COALESCE(v_cost_points, 0) THEN
    RAISE EXCEPTION 'saldo insuficiente: % pts, necessário %', v_points, v_cost_points USING ERRCODE='P0001';
  END IF;
  IF v_cashback < COALESCE(v_cost_cashback, 0) THEN
    RAISE EXCEPTION 'cashback insuficiente: % cents, necessário %', v_cashback, v_cost_cashback USING ERRCODE='P0001';
  END IF;

  v_tx_kind := CASE
    WHEN COALESCE(v_cost_cashback,0) > 0 AND COALESCE(v_cost_points,0) = 0 THEN 'redeem_cashback'
    ELSE 'redeem_points'
  END;

  INSERT INTO public.loyalty_transactions (
    shop_id, client_id, kind, points_delta, cashback_delta_cents,
    reason, appointment_id, created_by
  ) VALUES (
    p_shop_id, p_client_id, v_tx_kind,
    -COALESCE(v_cost_points, 0),
    -COALESCE(v_cost_cashback, 0),
    'Resgate: ' || v_reward_name,
    p_appointment_id, p_created_by
  );

  INSERT INTO public.loyalty_redemptions (
    shop_id, client_id, reward_id, appointment_id,
    points_spent, cashback_spent_cents, applied_value_cents,
    notes, created_by
  ) VALUES (
    p_shop_id, p_client_id, v_reward_id, p_appointment_id,
    COALESCE(v_cost_points, 0), COALESCE(v_cost_cashback, 0), 0,
    p_notes, p_created_by
  ) RETURNING id INTO v_redemption_id;

  o_redemption_id := v_redemption_id;
  o_cost_points := COALESCE(v_cost_points, 0);
  o_cost_cashback_cents := COALESCE(v_cost_cashback, 0);
  o_kind := v_kind;
  o_discount_pct := v_discount_pct;
  o_service_id := v_service_id;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_reward_safe(uuid,uuid,uuid,uuid,text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_loyalty_tx()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  INSERT INTO public.loyalty_accounts (shop_id, client_id, points, cashback_cents)
  VALUES (NEW.shop_id, NEW.client_id, 0, 0)
  ON CONFLICT (shop_id, client_id) DO NOTHING;

  UPDATE public.loyalty_accounts
     SET points = points + NEW.points_delta,
         cashback_cents = cashback_cents + NEW.cashback_delta_cents,
         updated_at = now()
   WHERE shop_id = NEW.shop_id AND client_id = NEW.client_id;

  RETURN NEW;
END;
$function$;

ALTER TABLE public.service_packages
  ADD COLUMN IF NOT EXISTS total_sessions INT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.client_packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  package_id UUID NOT NULL REFERENCES public.service_packages(id),
  total_sessions INT NOT NULL,
  sessions_used INT NOT NULL DEFAULT 0,
  purchased_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','depleted','canceled')),
  price_paid_cents INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT client_packages_sessions_valid CHECK (sessions_used >= 0 AND sessions_used <= total_sessions)
);

CREATE INDEX IF NOT EXISTS client_packages_shop_client_idx ON public.client_packages(shop_id, client_id);
CREATE INDEX IF NOT EXISTS client_packages_status_idx ON public.client_packages(status);

GRANT SELECT, INSERT, UPDATE ON public.client_packages TO authenticated;
GRANT ALL ON public.client_packages TO service_role;

ALTER TABLE public.client_packages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ClientPkg: members read" ON public.client_packages;
CREATE POLICY "ClientPkg: members read" ON public.client_packages FOR SELECT TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()));

DROP POLICY IF EXISTS "ClientPkg: members write" ON public.client_packages;
CREATE POLICY "ClientPkg: members write" ON public.client_packages FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid())) WITH CHECK (public.is_shop_member(shop_id, auth.uid()));

DROP TRIGGER IF EXISTS trg_client_packages_uat ON public.client_packages;
CREATE TRIGGER trg_client_packages_uat BEFORE UPDATE ON public.client_packages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION public.consume_package_session(_client_package_id uuid)
RETURNS TABLE(ok boolean, sessions_left int, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE _row public.client_packages%ROWTYPE;
BEGIN
  SELECT * INTO _row FROM public.client_packages WHERE id = _client_package_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, 'not_found'::text; RETURN; END IF;
  IF _row.status <> 'active' THEN RETURN QUERY SELECT false, 0, 'not_active'::text; RETURN; END IF;
  IF _row.expires_at IS NOT NULL AND _row.expires_at < now() THEN
    UPDATE public.client_packages SET status = 'expired' WHERE id = _client_package_id;
    RETURN QUERY SELECT false, 0, 'expired'::text; RETURN;
  END IF;
  IF _row.sessions_used >= _row.total_sessions THEN
    UPDATE public.client_packages SET status = 'depleted' WHERE id = _client_package_id AND status = 'active';
    RETURN QUERY SELECT false, 0, 'depleted'::text; RETURN;
  END IF;
  UPDATE public.client_packages
    SET sessions_used = sessions_used + 1,
        status = CASE WHEN sessions_used + 1 >= total_sessions THEN 'depleted' ELSE status END
    WHERE id = _client_package_id;
  RETURN QUERY SELECT true, (_row.total_sessions - _row.sessions_used - 1), NULL::text;
END;
$fn$;

GRANT EXECUTE ON FUNCTION public.consume_package_session(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.book_appointment_admin(
  _shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamptz, _ends_at timestamptz, _price numeric, _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _id uuid;
BEGIN
  IF _shop_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.shops WHERE id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'shop_not_found'::text; RETURN;
  END IF;
  IF _client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = _client_id AND shop_id = _shop_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_found'::text; RETURN;
  END IF;
  IF _professional_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.professionals WHERE id = _professional_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_required'::text; RETURN;
  END IF;
  IF _service_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.services WHERE id = _service_id AND shop_id = _shop_id AND active = true) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'service_required'::text; RETURN;
  END IF;
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments
    WHERE professional_id = _professional_id
      AND status NOT IN ('canceled','no_show')
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
    WHERE shop_id = _shop_id AND (professional_id IS NULL OR professional_id = _professional_id)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'blocked'::text; RETURN;
  END IF;

  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, notes)
  VALUES (_shop_id, _professional_id, _service_id, _client_id, _starts_at, _ends_at, 'confirmed', COALESCE(_price, 0), _notes)
  RETURNING id INTO _id;

  RETURN QUERY SELECT true, _id, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, NULL::uuid, 'internal_error'::text;
END; $$;

REVOKE ALL ON FUNCTION public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_admin(uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.book_appointment_any_professional_admin(
  _shop_id uuid, _service_id uuid, _client_id uuid,
  _starts_at timestamptz, _ends_at timestamptz, _price numeric, _notes text DEFAULT NULL
) RETURNS TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _pro record; _res record;
BEGIN
  FOR _pro IN
    SELECT p.id FROM public.professionals p
    WHERE p.shop_id = _shop_id AND p.active = true
    ORDER BY random()
  LOOP
    SELECT * INTO _res FROM public.book_appointment_admin(
      _shop_id, _pro.id, _service_id, _client_id, _starts_at, _ends_at, _price, _notes
    );
    IF _res.ok THEN
      RETURN QUERY SELECT true, _res.appointment_id, _pro.id, NULL::text; RETURN;
    END IF;
    IF _res.error NOT IN ('slot_taken','blocked') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _res.error; RETURN;
    END IF;
  END LOOP;
  RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
END; $$;

REVOKE ALL ON FUNCTION public.book_appointment_any_professional_admin(uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_any_professional_admin(uuid,uuid,uuid,timestamptz,timestamptz,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.detect_human_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _txt text;
  _conv record;
  _who text;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.body IS NULL THEN
    RETURN NEW;
  END IF;

  _txt := lower(translate(
    COALESCE(NEW.body, ''),
    'áàãâäéèêëíìîïóòõôöúùûüçÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC'
  ));

  IF _txt ~ '(falar|fala|chama|chamar|quero|preciso|passa|passar|transferir|transfere|atendimento|suporte).*(humano|atendente|pessoa|responsavel|gerente|dono)'
     OR _txt ~ '(humano|atendente|gerente|responsavel)'
     OR _txt = 'suporte' THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = COALESCE(human_requested_at, now()),
           ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
           priority = CASE WHEN priority IN ('critico','alto') THEN priority ELSE 'alto' END,
           pipeline_status = CASE WHEN pipeline_status = 'closed' THEN pipeline_status ELSE 'waiting_customer' END,
           updated_at = now()
     WHERE id = NEW.conversation_id
     RETURNING id, shop_id, phone, contact_name, last_message_preview INTO _conv;

    IF _conv.id IS NOT NULL THEN
      _who := COALESCE(NULLIF(_conv.contact_name, ''), _conv.phone, 'Cliente');

      IF NOT EXISTS (
        SELECT 1
          FROM public.platform_notifications pn
         WHERE pn.kind = 'whatsapp.human_handoff'
           AND pn.source_shop_id = _conv.shop_id
           AND pn.metadata->>'conversation_id' = _conv.id::text
           AND pn.created_at > now() - interval '10 minutes'
      ) THEN
        INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id, metadata)
        VALUES (
          'whatsapp.human_handoff',
          'warning',
          'Cliente pediu atendente humano',
          _who || ' pediu para falar com um atendente no WhatsApp.',
          _conv.shop_id,
          jsonb_build_object(
            'conversation_id', _conv.id,
            'phone', _conv.phone,
            'contact_name', _conv.contact_name,
            'preview', COALESCE(NEW.body, _conv.last_message_preview)
          )
        );
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.detect_human_handoff() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_human_handoff() TO service_role;

DROP POLICY IF EXISTS "shop members read source platform notifications" ON public.platform_notifications;
CREATE POLICY "shop members read source platform notifications" ON public.platform_notifications
  FOR SELECT TO authenticated
  USING (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()));

DROP POLICY IF EXISTS "shop members update source platform notifications" ON public.platform_notifications;
CREATE POLICY "shop members update source platform notifications" ON public.platform_notifications
  FOR UPDATE TO authenticated
  USING (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()))
  WITH CHECK (source_shop_id IS NOT NULL AND public.is_shop_member(source_shop_id, auth.uid()));