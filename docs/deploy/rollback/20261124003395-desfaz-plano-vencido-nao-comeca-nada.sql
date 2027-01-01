-- Desfaz a 20261124003395. Com o plano vencido, volta a passar resposta livre e mídia no WhatsApp, cadastro da equipe, convite,
-- expediente, configuração e promoção. Apaga a data em que cada dona viu o aviso de excesso: o prazo recomeça se voltar.
-- O app desta versão chama brizu_aviso_de_excesso: volte o app antes, e o reconciliar-acl-funcoes.sql junto.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER a0_exige_plano ON public.business_hours;
DROP TRIGGER a0_exige_plano ON public.professional_services;
DROP TRIGGER a0_exige_plano ON public.shop_news;
DROP TRIGGER a0_exige_plano ON public.service_categories;
DROP TRIGGER a0_exige_plano ON public.service_packages;
DROP TRIGGER a0_exige_plano ON public.subscription_plans;
DROP TRIGGER a0_exige_plano ON public.suppliers;
DROP TRIGGER a0_exige_plano ON public.equipment;
DROP TRIGGER a0_exige_plano ON public.coupons;
DROP TRIGGER a0_exige_plano ON public.client_groups;
DROP TRIGGER a0_exige_plano ON public.professionals;
DROP TRIGGER a0_exige_plano ON public.barber_waiting_list;
DROP TRIGGER a0_exige_plano ON public.whatsapp_media_pedidos;
DROP TRIGGER a0_exige_plano ON public.shops;
DROP TRIGGER a1_exige_plano ON public.shops;
DROP TRIGGER a0_exige_plano ON public.outbox_events;
DROP TRIGGER a0_exige_plano ON public.convites_de_equipe;
DROP FUNCTION private.brizu_exige_plano();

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
  -- depois de provada a conta; quem recebe não fica sabendo da suspensão
  IF EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = v_convite.shop_id AND s.suspensa_em IS NOT NULL) THEN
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

DROP FUNCTION public.brizu_aviso_de_excesso(uuid);
DROP FUNCTION public.brizu_uso_das_licencas(timestamptz);
CREATE FUNCTION public.brizu_uso_das_licencas(_desde timestamp with time zone)
 RETURNS TABLE(id uuid, name text, plan text, plan_status text, suspensa_em timestamp with time zone, profissionais_ativos integer, profissionais_limite integer, agendamentos integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT s.id, s.name, (SELECT e.plan FROM public.get_effective_plan(s.id) e), s.plan_status, s.suspensa_em,
         (SELECT count(*)::integer FROM public.professionals p WHERE p.shop_id = s.id AND p.active),
         private.brizu_teto_de_profissionais(s.id),
         (SELECT count(*)::integer FROM public.appointments a WHERE a.shop_id = s.id AND a.created_at >= _desde)
    FROM public.shops s
   ORDER BY s.created_at DESC, s.id
$function$
;
REVOKE ALL ON FUNCTION public.brizu_uso_das_licencas(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_uso_das_licencas(timestamptz) TO service_role;
COMMENT ON FUNCTION public.brizu_uso_das_licencas(timestamptz) IS
  'Uso de cada estabelecimento para a tela Licenças e Planos. profissionais_limite NULL = sem limite. Só service_role.';
DROP FUNCTION private.brizu_prazo_do_excesso();
ALTER TABLE public.shops DROP COLUMN excesso_avisado_em;

COMMIT;
