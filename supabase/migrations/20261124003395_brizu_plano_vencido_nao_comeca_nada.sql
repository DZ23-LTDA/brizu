-- R64: com o plano vencido, nada novo começa. A 20261124003389 deixou encerrar o que já existe; aqui param os caminhos que
-- ainda passavam: resposta livre e mídia no WhatsApp, cadastro da equipe, convite, expediente, configuração e promoção.
-- Apagar e desligar continuam, porque só reduzem. A mensagem que o cliente manda continua chegando e visível.
-- Quem está acima do limite de profissionais do plano é avisado e tem 30 dias; ninguém é desativado sozinho.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- sem argumento, vale para a pessoa que usa o painel; 'todos' vale também para o servidor. A manutenção direta no banco passa
CREATE FUNCTION private.brizu_exige_plano() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_linha jsonb := to_jsonb(NEW);
  v_loja uuid := CASE TG_TABLE_NAME WHEN 'shops' THEN v_linha ->> 'id' WHEN 'outbox_events' THEN v_linha ->> 'tenant_id'
                                    ELSE v_linha ->> 'shop_id' END;
BEGIN
  IF session_user IN ('postgres', 'supabase_admin')
     OR (TG_NARGS = 0 AND coalesce(auth.role(), '') = 'service_role')
     OR private.brizu_loja_aceita_escrita(v_loja)
     -- o estabelecimento que está nascendo nesta transação: sem teste grátis ele nasce só para leitura, mas inteiro
     OR EXISTS (SELECT 1 FROM public.shops s WHERE s.id = v_loja AND s.created_at = now()) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_exige_plano() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.business_hours
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.professional_services
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.shop_news
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.service_categories
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.service_packages
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.equipment
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.coupons
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.client_groups
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.barber_waiting_list
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.whatsapp_media_pedidos
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano();
-- ligar o agendamento online ou a Sofia, e mudar o começo do agendamento. Desligar continua
CREATE TRIGGER a0_exige_plano BEFORE UPDATE OF bookings_enabled, ai_auto_reply_enabled, booking_start_with_professional ON public.shops
  FOR EACH ROW
  WHEN ((NEW.bookings_enabled AND NOT OLD.bookings_enabled) OR (NEW.ai_auto_reply_enabled AND NOT OLD.ai_auto_reply_enabled)
        OR NEW.booking_start_with_professional IS DISTINCT FROM OLD.booking_start_with_professional)
  EXECUTE FUNCTION private.brizu_exige_plano();
-- a troca de provedor do WhatsApp também sai pelo servidor
CREATE TRIGGER a1_exige_plano BEFORE UPDATE OF active_whatsapp_provider ON public.shops
  FOR EACH ROW
  WHEN (NEW.active_whatsapp_provider IS NOT NULL AND NEW.active_whatsapp_provider IS DISTINCT FROM OLD.active_whatsapp_provider)
  EXECUTE FUNCTION private.brizu_exige_plano('todos');
-- o servidor também para: a resposta livre e a mídia saem todas por este evento, e o convite é gravado por ele
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.outbox_events
  FOR EACH ROW WHEN (NEW.event_type = 'WHATSAPP_REPLY_REQUESTED')
  EXECUTE FUNCTION private.brizu_exige_plano('todos');
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.convites_de_equipe
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano('todos');

CREATE OR REPLACE FUNCTION public.brizu_aceitar_convite_de_equipe(_token_hash text, _user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_id uuid;
  v_ids uuid[];
  v_convite public.convites_de_equipe%ROWTYPE;
  v_email text;
BEGIN
  SELECT c.shop_id, c.id INTO v_loja, v_id FROM public.convites_de_equipe AS c WHERE c.token_hash = _token_hash;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  v_ids := private.brizu_travar_convites_da_pessoa(v_id);
  SELECT c.* INTO v_convite FROM public.convites_de_equipe AS c WHERE c.token_hash = _token_hash FOR UPDATE;
  IF v_convite.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_invalido');
  END IF;
  IF v_convite.expira_em <= now() THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_vencido');
  END IF;

  -- a conta provou ser dona do e-mail convidado
  SELECT lower(btrim(u.email)) INTO v_email
    FROM auth.users AS u
   WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
     AND (u.banned_until IS NULL OR u.banned_until <= statement_timestamp());
  IF v_email IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'email_nao_confirmado');
  END IF;
  IF v_email <> v_convite.email THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'outra_conta');
  END IF;
  IF NOT private.brizu_pode_convidar(v_convite.shop_id, v_convite.criado_por, v_convite.professional_id IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_invalido');
  END IF;
  -- depois de provada a conta; quem recebe não fica sabendo do plano nem da suspensão, e o convite continua valendo
  IF private.brizu_loja_aceita_escrita(v_convite.shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'indisponivel_agora');
  END IF;

  IF v_convite.professional_id IS NULL THEN
    -- quem entrou por outro caminho nesse meio-tempo fica com o papel que tem
    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (v_convite.shop_id, _user_id, v_convite.papel)
    ON CONFLICT (shop_id, user_id) DO NOTHING;
  ELSE
    BEGIN
      PERFORM public.ligar_conta_ao_profissional(
        v_convite.shop_id, v_convite.professional_id, _user_id, v_convite.criado_por);
    EXCEPTION
      -- ficha desativada, já com conta, ou conta já ligada a outra ficha daqui
      WHEN no_data_found OR object_not_in_prerequisite_state OR unique_violation OR invalid_parameter_value THEN
        RETURN jsonb_build_object('ok', false, 'erro', 'ficha_indisponivel');
    END;
  END IF;

  -- aceito por um link, o anterior ou o reenvio em curso não continua valendo
  DELETE FROM public.convites_de_equipe AS c WHERE c.id = ANY (v_ids);
  RETURN jsonb_build_object('ok', true, 'shop_id', v_convite.shop_id);
END;
$$;

-- acima do limite de profissionais: a contagem começa quando a dona vê o aviso pela primeira vez
ALTER TABLE public.shops ADD COLUMN excesso_avisado_em timestamptz;
COMMENT ON COLUMN public.shops.excesso_avisado_em IS
  'Quando a dona viu pela primeira vez que tem mais profissionais ativos do que o plano permite. Nulo = dentro do limite.';
CREATE FUNCTION private.brizu_prazo_do_excesso() RETURNS interval
  LANGUAGE sql IMMUTABLE
  SET search_path TO ''
  AS $$ SELECT interval '30 days' $$;
REVOKE ALL ON FUNCTION private.brizu_prazo_do_excesso() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_aviso_de_excesso(_shop_id uuid)
  RETURNS TABLE(ativos integer, limite integer, prazo timestamptz, vencido boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_ativos integer;
  v_limite integer;
  v_desde timestamptz;
BEGIN
  -- plano vencido tem o próprio aviso, e o prazo não anda para trás nem recomeça por causa dele
  IF auth.uid() IS NULL OR public.is_shop_owner(_shop_id, auth.uid()) IS NOT TRUE
     OR private.brizu_loja_aceita_escrita(_shop_id) IS NOT TRUE THEN
    RETURN;
  END IF;
  v_limite := private.brizu_teto_de_profissionais(_shop_id);
  SELECT count(*)::integer INTO v_ativos FROM public.professionals p WHERE p.shop_id = _shop_id AND p.active;
  IF v_limite IS NULL OR v_ativos <= v_limite THEN
    UPDATE public.shops SET excesso_avisado_em = NULL WHERE id = _shop_id AND excesso_avisado_em IS NOT NULL;
    RETURN;
  END IF;
  UPDATE public.shops SET excesso_avisado_em = now() WHERE id = _shop_id AND excesso_avisado_em IS NULL;
  SELECT s.excesso_avisado_em INTO v_desde FROM public.shops s WHERE s.id = _shop_id;
  RETURN QUERY SELECT v_ativos, v_limite, v_desde + private.brizu_prazo_do_excesso(),
                      v_desde + private.brizu_prazo_do_excesso() <= now();
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_aviso_de_excesso(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_de_excesso(uuid) TO authenticated;

DROP FUNCTION public.brizu_uso_das_licencas(timestamptz);
CREATE FUNCTION public.brizu_uso_das_licencas(_desde timestamp with time zone)
 RETURNS TABLE(id uuid, name text, plan text, plan_status text, suspensa_em timestamp with time zone, profissionais_ativos integer,
               profissionais_limite integer, agendamentos integer, excesso_ate timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT s.id, s.name, (SELECT e.plan FROM public.get_effective_plan(s.id) e), s.plan_status, s.suspensa_em,
         (SELECT count(*)::integer FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         private.brizu_teto_de_profissionais(s.id),
         (SELECT count(*)::integer FROM public.appointments a WHERE a.shop_id = s.id AND a.created_at >= _desde),
         s.excesso_avisado_em + private.brizu_prazo_do_excesso()
    FROM public.shops s
   ORDER BY s.created_at DESC, s.id
$function$
;
REVOKE ALL ON FUNCTION public.brizu_uso_das_licencas(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_uso_das_licencas(timestamptz) TO service_role;
COMMENT ON FUNCTION public.brizu_uso_das_licencas(timestamptz) IS
  'Uso de cada estabelecimento para a tela Licenças e Planos. profissionais_limite NULL = sem limite. excesso_ate = fim do prazo para voltar ao limite. Só service_role.';

COMMIT;
