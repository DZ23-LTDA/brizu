CREATE TABLE IF NOT EXISTS public.public_services_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid REFERENCES public.shops(id) ON DELETE CASCADE,
  service text NOT NULL,
  cache_key text NOT NULL,
  payload jsonb NOT NULL,
  source text,
  hits integer NOT NULL DEFAULT 0,
  last_hit_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, service, cache_key)
);
CREATE INDEX IF NOT EXISTS idx_psc_lookup ON public.public_services_cache(service, cache_key, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_psc_shop ON public.public_services_cache(shop_id, service);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.public_services_cache TO authenticated;
GRANT ALL ON public.public_services_cache TO service_role;
ALTER TABLE public.public_services_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "psc_member_select" ON public.public_services_cache FOR SELECT TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_write" ON public.public_services_cache FOR INSERT TO authenticated
  WITH CHECK (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_update" ON public.public_services_cache FOR UPDATE TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
CREATE POLICY "psc_member_delete" ON public.public_services_cache FOR DELETE TO authenticated
  USING (shop_id IS NULL OR public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "Shops: anon read" ON public.shops;
DROP POLICY IF EXISTS "Shops: public read" ON public.shops;
CREATE POLICY "Shops: public read" ON public.shops FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Prof: public read" ON public.professionals;
CREATE POLICY "Prof: public read" ON public.professionals FOR SELECT TO anon, authenticated USING (active = true);
DROP POLICY IF EXISTS "Srv: anon read" ON public.services;
DROP POLICY IF EXISTS "Srv: public read" ON public.services;
CREATE POLICY "Srv: public read" ON public.services FOR SELECT TO anon, authenticated USING (active = true);
GRANT SELECT ON public.shops TO anon;
GRANT SELECT ON public.professionals TO anon;
GRANT SELECT ON public.services TO anon;
GRANT SELECT ON public.business_hours TO anon;
CREATE OR REPLACE FUNCTION public.set_checkin_token()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.check_in_token IS NULL THEN
    NEW.check_in_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  END IF;
  RETURN NEW;
END;
$$;
DROP POLICY IF EXISTS "Members manage shop photos" ON public.shop_photos;
CREATE POLICY "Members manage shop photos"
  ON public.shop_photos AS PERMISSIVE FOR ALL TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
DROP POLICY IF EXISTS "Shop members can reply to reviews" ON public.shop_reviews;
CREATE POLICY "Shop members can reply to reviews"
  ON public.shop_reviews AS PERMISSIVE FOR UPDATE TO authenticated
  USING (public.is_shop_member(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_member(shop_id, auth.uid()));
REVOKE EXECUTE ON FUNCTION public.apply_loyalty_tx()           FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_stock_movement()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.bump_wa_conversation()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.deactivate_prev_overrides()  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.on_appointment_completed()   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.on_comanda_closed()          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recalc_client_reliability()  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recalc_comanda_total()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_checkin_token()          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column()   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_effective_plan(uuid)        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_primary_role(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_active_plan(uuid, text)     FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_appointment_conflict(uuid, timestamptz, timestamptz, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_slot_conflict(uuid, uuid, timestamptz, timestamptz, uuid)  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_effective_plan(uuid)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_primary_role(uuid)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_plan(uuid, text)     TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_active_plan_any(uuid, text) TO authenticated, service_role;
DROP POLICY IF EXISTS "Service role manages asaas subs" ON public.asaas_subscriptions;
DROP POLICY IF EXISTS "Service role manages plans" ON public.stripe_subscriptions;
DROP POLICY IF EXISTS "Anyone can request demo" ON public.demo_requests;
CREATE POLICY "Anyone can request demo"
  ON public.demo_requests FOR INSERT TO anon
  WITH CHECK (
    length(btrim(name)) BETWEEN 2 AND 120
    AND length(btrim(phone)) BETWEEN 8 AND 30
    AND (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    AND status = 'new'
  );
DROP POLICY IF EXISTS "Auth can request demo" ON public.demo_requests;
CREATE POLICY "Auth can request demo"
  ON public.demo_requests FOR INSERT TO authenticated
  WITH CHECK (
    length(btrim(name)) BETWEEN 2 AND 120
    AND length(btrim(phone)) BETWEEN 8 AND 30
    AND (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    AND status = 'new'
  );
DROP POLICY IF EXISTS "Anyone can subscribe" ON public.newsletter_subscribers;
CREATE POLICY "Anyone can subscribe"
  ON public.newsletter_subscribers FOR INSERT TO anon
  WITH CHECK (
    email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    AND confirmed = false
    AND unsubscribed_at IS NULL
  );
DROP POLICY IF EXISTS "Auth can subscribe" ON public.newsletter_subscribers;
CREATE POLICY "Auth can subscribe"
  ON public.newsletter_subscribers FOR INSERT TO authenticated
  WITH CHECK (
    email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    AND confirmed = false
    AND unsubscribed_at IS NULL
  );
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS human_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS human_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS pipeline_status text NOT NULL DEFAULT 'bot_active'
    CHECK (pipeline_status IN ('bot_active','human_active','waiting_customer','closed'));
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS ai_resume_minutes int NOT NULL DEFAULT 30
    CHECK (ai_resume_minutes IN (15,30,60,120));
CREATE INDEX IF NOT EXISTS idx_wa_conv_human_req
  ON public.whatsapp_conversations(shop_id) WHERE human_requested = true;
CREATE OR REPLACE FUNCTION public.detect_human_handoff()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _txt text;
BEGIN
  IF NEW.direction <> 'inbound' OR NEW.body IS NULL THEN
    RETURN NEW;
  END IF;
  _txt := lower(NEW.body);
  IF _txt ~ '(falar.*(humano|atendente|pessoa|responsavel|respons[áa]vel))'
     OR _txt ~ '(quero.*(humano|atendente))'
     OR _txt ~ '(me.*(transfir|transfer).*(humano|atendente|pessoa))'
     OR _txt ~ '(atendimento.*humano)'
     OR _txt = 'humano' OR _txt = 'atendente' THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = COALESCE(human_requested_at, now()),
           ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
           priority = CASE WHEN priority IN ('critico','alto') THEN priority ELSE 'alto' END,
           pipeline_status = CASE WHEN pipeline_status = 'closed' THEN pipeline_status ELSE 'waiting_customer' END,
           updated_at = now()
     WHERE id = NEW.conversation_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.detect_human_handoff() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_detect_human_handoff ON public.whatsapp_messages;
CREATE TRIGGER trg_detect_human_handoff
AFTER INSERT ON public.whatsapp_messages
FOR EACH ROW EXECUTE FUNCTION public.detect_human_handoff();
CREATE OR REPLACE FUNCTION public.assume_conversation(_conversation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _shop uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT shop_id INTO _shop FROM public.whatsapp_conversations WHERE id = _conversation_id;
  IF _shop IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_member(_shop, _uid) THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.whatsapp_conversations
     SET assigned_to = _uid,
         pipeline_status = 'human_active',
         human_requested = false,
         ai_paused_until = GREATEST(COALESCE(ai_paused_until, now()), now() + interval '120 minutes'),
         updated_at = now()
   WHERE id = _conversation_id;
END;
$$;
CREATE OR REPLACE FUNCTION public.release_conversation(_conversation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _shop uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT shop_id INTO _shop FROM public.whatsapp_conversations WHERE id = _conversation_id;
  IF _shop IS NULL THEN RAISE EXCEPTION 'conversation not found'; END IF;
  IF NOT public.is_shop_member(_shop, _uid) THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.whatsapp_conversations
     SET assigned_to = NULL,
         pipeline_status = 'bot_active',
         ai_paused_until = NULL,
         updated_at = now()
   WHERE id = _conversation_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.assume_conversation(uuid)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_conversation(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.assume_conversation(uuid)  TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.release_conversation(uuid) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.auto_resume_sofia_conversations()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _resumed integer;
BEGIN
  WITH updated AS (
    UPDATE public.whatsapp_conversations
       SET ai_paused_until = NULL,
           pipeline_status = 'bot_active',
           human_requested = false,
           assigned_to = NULL,
           updated_at = now()
     WHERE status <> 'closed'
       AND ai_paused_until IS NOT NULL
       AND ai_paused_until <= now()
    RETURNING 1
  )
  SELECT COUNT(*) INTO _resumed FROM updated;
  RETURN COALESCE(_resumed, 0);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.auto_resume_sofia_conversations() FROM PUBLIC, anon, authenticated;