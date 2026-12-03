-- Disparo de campanha de WhatsApp pela GESTÃO da loja (dono, admin, gerente).
--
-- public.dz23_start_whatsapp_campaign é o caminho certo de disparo: trava a
-- campanha (FOR UPDATE), exige plano liberado, grava SÓ os clientes com
-- consentimento de marketing ativo (private.dz23_has_active_marketing_consent,
-- LGPD) com ON CONFLICT (repetir não duplica a lista) e enfileira cada
-- destinatário pelo outbox. Ela exigia a dona principal
-- (is_shop_primary_owner); a decisão do orquestrador (02/12/2026) é que
-- campanhas são da gestão da loja: agora exige public.is_shop_manager. A
-- recepção e o profissional continuam recusados (42501).
--
-- Mudanças na função, além do portão:
--   * o laço que enfileira confere o consentimento (e o telefone) DE NOVO, de
--     cada destinatário 'pending' sem evento: sem consentimento ativo, ele vira
--     'skipped' e não entra no outbox (a fila nunca leva quem revogou);
--   * campanha 'completed' com ZERO destinatários (nenhum cliente consentia no
--     disparo anterior) recalcula a lista num novo disparo, em vez de ficar
--     concluída para sempre sem ter enfileirado ninguém.
-- CREATE OR REPLACE mantém a ACL da função (EXECUTE só para authenticated).
--
-- RLS das campanhas: a gestão da loja (is_shop_manager) lê, cria, altera e
-- apaga rascunhos de whatsapp_campaigns e lê whatsapp_campaign_recipients;
-- antes, qualquer membro (is_shop_member), inclusive a recepção e o
-- profissional, fazia isso direto pelo PostgREST, sem as server functions.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE OR REPLACE FUNCTION public.dz23_start_whatsapp_campaign(_campaign_id uuid)
 RETURNS TABLE(queued_count integer, should_process boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_campaign public.whatsapp_campaigns%ROWTYPE;
  v_recipient record;
  v_count integer;
  v_enqueued integer := 0;
  v_recalcular boolean;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'campaign_not_found_or_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT campaign.*
    INTO v_campaign
    FROM public.whatsapp_campaigns AS campaign
   WHERE campaign.id = _campaign_id
   FOR UPDATE;

  IF NOT FOUND OR NOT public.is_shop_manager(v_campaign.shop_id, v_actor) THEN
    RAISE EXCEPTION 'campaign_not_found_or_forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.dz23_plan_state(v_campaign.shop_id) AS plan
     WHERE plan.access IN ('FULL', 'TRIAL', 'GRACE')
  ) THEN
    RAISE EXCEPTION 'campaign_plan_access_restricted' USING ERRCODE = '55000';
  END IF;

  IF v_campaign.status NOT IN ('draft', 'queued', 'sending', 'completed') THEN
    RAISE EXCEPTION 'campaign_status_not_startable:%', v_campaign.status
      USING ERRCODE = '55000';
  END IF;

  -- rascunho, ou concluída sem ninguém (recalcula quem consente agora)
  v_recalcular := v_campaign.status = 'draft'
    OR (v_campaign.status = 'completed' AND coalesce(v_campaign.total_recipients, 0) = 0);

  IF v_recalcular THEN
    INSERT INTO public.whatsapp_campaign_recipients (
      campaign_id,
      shop_id,
      client_id,
      phone,
      status
    )
    SELECT
      v_campaign.id,
      v_campaign.shop_id,
      client.id,
      client.phone,
      'pending'
    FROM public.clients AS client
    WHERE client.shop_id = v_campaign.shop_id
      AND client.phone IS NOT NULL
      AND btrim(client.phone) <> ''
      AND private.dz23_has_active_marketing_consent(
        v_campaign.shop_id,
        client.id,
        transaction_timestamp()
      )
    ORDER BY client.id
    LIMIT 5000
    ON CONFLICT (campaign_id, client_id) WHERE client_id IS NOT NULL
    DO UPDATE SET
      shop_id = EXCLUDED.shop_id,
      phone = EXCLUDED.phone,
      status = CASE
        WHEN public.whatsapp_campaign_recipients.status IN ('pending', 'skipped', 'failed')
          THEN 'pending'
        ELSE public.whatsapp_campaign_recipients.status
      END,
      sent_at = CASE
        WHEN public.whatsapp_campaign_recipients.status IN ('pending', 'skipped', 'failed')
          THEN NULL
        ELSE public.whatsapp_campaign_recipients.sent_at
      END,
      error = CASE
        WHEN public.whatsapp_campaign_recipients.status IN ('pending', 'skipped', 'failed')
          THEN NULL
        ELSE public.whatsapp_campaign_recipients.error
      END;
  END IF;

  FOR v_recipient IN
    SELECT recipient.id, recipient.client_id, recipient.phone
      FROM public.whatsapp_campaign_recipients AS recipient
     WHERE recipient.campaign_id = v_campaign.id
       AND recipient.status = 'pending'
       AND recipient.outbox_event_id IS NULL
     ORDER BY recipient.created_at, recipient.id
  LOOP
    -- confere de novo antes de enfileirar: quem revogou (ou perdeu o
    -- telefone) depois de entrar na lista não vai para o outbox
    IF v_recipient.client_id IS NULL
       OR NULLIF(btrim(coalesce(v_recipient.phone, '')), '') IS NULL
       OR NOT private.dz23_has_active_marketing_consent(
         v_campaign.shop_id, v_recipient.client_id, transaction_timestamp()) THEN
      UPDATE public.whatsapp_campaign_recipients
         SET status = 'skipped',
             error = 'sem_consentimento_de_marketing'
       WHERE id = v_recipient.id;
      CONTINUE;
    END IF;
    PERFORM private.dz23_enqueue_whatsapp_campaign_recipient(v_recipient.id);
    v_enqueued := v_enqueued + 1;
  END LOOP;

  SELECT count(*)::integer
    INTO v_count
    FROM public.whatsapp_campaign_recipients AS recipient
   WHERE recipient.campaign_id = v_campaign.id;

  IF v_count = 0 THEN
    UPDATE public.whatsapp_campaigns
       SET status = 'completed',
           total_recipients = 0,
           sent_count = 0,
           failed_count = 0,
           started_at = COALESCE(started_at, transaction_timestamp()),
           completed_at = transaction_timestamp()
     WHERE id = v_campaign.id;
    RETURN QUERY SELECT 0, false;
    RETURN;
  END IF;

  IF v_campaign.status IN ('draft', 'queued') OR v_recalcular THEN
    UPDATE public.whatsapp_campaigns
       SET status = 'queued',
           total_recipients = v_count,
           sent_count = 0,
           failed_count = 0,
           started_at = COALESCE(started_at, transaction_timestamp()),
           completed_at = NULL
     WHERE id = v_campaign.id;
  END IF;

  RETURN QUERY SELECT v_count, (v_enqueued > 0);
END;
$function$;

COMMENT ON FUNCTION public.dz23_start_whatsapp_campaign(uuid) IS
  'Dispara a campanha: exige a gestão da loja (is_shop_manager), plano liberado e status iniciável; grava só clientes com consentimento de marketing ativo (idempotente) e enfileira pelo outbox. Repetir é seguro.';

-- RLS: campanhas e destinatários só para a gestão da loja
DROP POLICY IF EXISTS wa_campaigns_member_read ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_member_insert_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_member_update_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_member_delete_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaign_recipients_member_read ON public.whatsapp_campaign_recipients;
DROP POLICY IF EXISTS wa_campaigns_gestao_read ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_gestao_insert_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_gestao_update_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaigns_gestao_delete_draft ON public.whatsapp_campaigns;
DROP POLICY IF EXISTS wa_campaign_recipients_gestao_read ON public.whatsapp_campaign_recipients;

CREATE POLICY wa_campaigns_gestao_read ON public.whatsapp_campaigns
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY wa_campaigns_gestao_insert_draft ON public.whatsapp_campaigns
  FOR INSERT TO authenticated
  WITH CHECK (status = 'draft' AND public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY wa_campaigns_gestao_update_draft ON public.whatsapp_campaigns
  FOR UPDATE TO authenticated
  USING (status = 'draft' AND public.is_shop_manager(shop_id, auth.uid()))
  WITH CHECK (status = 'draft' AND public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY wa_campaigns_gestao_delete_draft ON public.whatsapp_campaigns
  FOR DELETE TO authenticated
  USING (status = 'draft' AND public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY wa_campaign_recipients_gestao_read ON public.whatsapp_campaign_recipients
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

-- nenhuma política permissiva antiga pode sobrar (somaria por OR)
DO $guarda$
DECLARE v_sobra text;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO v_sobra
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('whatsapp_campaigns', 'whatsapp_campaign_recipients')
     AND permissive = 'PERMISSIVE'
     AND policyname NOT IN ('wa_campaigns_gestao_read', 'wa_campaigns_gestao_insert_draft',
       'wa_campaigns_gestao_update_draft', 'wa_campaigns_gestao_delete_draft',
       'wa_campaign_recipients_gestao_read');
  IF v_sobra IS NOT NULL THEN
    RAISE EXCEPTION 'política permissiva inesperada nas campanhas: %', v_sobra;
  END IF;
END
$guarda$;

COMMIT;
