-- Override "teste grátis" que de fato libera o teste (correção 3, parte b).
--
-- brizu_criar_override gravava plan_status = 'trialing' sem trial_ends_at. A regra
-- de acesso (private.brizu_plano_acesso) só dá TRIAL com trial_ends_at no futuro,
-- então o override "trial" do painel da plataforma deixava a loja RESTRITA.
-- Agora o override também grava trial_ends_at.
begin;

CREATE OR REPLACE FUNCTION public.brizu_criar_override(_shop_id uuid, _new_plan text, _source text, _action text, _reason text, _amount_cents integer, _expires_at timestamp with time zone, _granted_by uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_loja record;
  v_status text;
  v_id uuid;
  v_override jsonb;
  r record;
BEGIN
  SELECT plan, plan_cycle INTO v_loja FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'brizu_criar_override: loja inexistente';
  END IF;

  v_status := CASE
    WHEN _action IN ('block', 'cancel') THEN 'canceled'
    WHEN _action = 'trial' THEN 'trialing'
    ELSE 'active'
  END;

  INSERT INTO public.subscription_overrides
    (shop_id, old_plan, new_plan, source, action, reason, amount_cents, expires_at, granted_by, active)
  VALUES
    (_shop_id, v_loja.plan, _new_plan, _source, _action, _reason, coalesce(_amount_cents, 0),
     _expires_at, _granted_by, true)
  RETURNING id INTO v_id;

  SELECT * INTO r FROM public.brizu_gravar_estado_assinatura(
    _shop_id, v_status, _new_plan,
    -- ciclo atual da loja (nomes antigos normalizados; desconhecido fica como está)
    CASE WHEN v_loja.plan_cycle IN ('monthly', 'sixMonth', 'yearly') THEN v_loja.plan_cycle
         WHEN v_loja.plan_cycle IN ('annual', 'year') THEN 'yearly'
         WHEN v_loja.plan_cycle IN ('semiannual', 'six_month', 'sixmonth') THEN 'sixMonth'
         ELSE v_loja.plan_cycle END,
    _expires_at, _expires_at, NULL, NULL, NULL, 'manual', NULL);
  IF NOT r.gravado THEN
    RAISE EXCEPTION 'brizu_criar_override: estado da loja não gravado';
  END IF;

  -- override 'trial': a regra de acesso (private.brizu_plano_acesso) só libera o
  -- teste com trial_ends_at no futuro; sem isto a loja ficava RESTRITA em vez de
  -- entrar em teste. O override de teste DEFINE o fim (o informado ou o prazo
  -- padrão do teste grátis) — reemitir com outra data corrige um engano. Qualquer
  -- outro override (plano pago, renovação, cancelamento, bloqueio) ENCERRA o
  -- teste: sem isto, vencido o plano pago, a loja voltava a "teste" sozinha.
  IF _action = 'trial' THEN
    UPDATE public.shops
       SET trial_ends_at = coalesce(_expires_at, now() + interval '7 days')
     WHERE id = _shop_id;
  ELSE
    UPDATE public.shops
       SET trial_ends_at = least(trial_ends_at, now())
     WHERE id = _shop_id
       AND trial_ends_at > now();
  END IF;

  INSERT INTO public.integration_logs (shop_id, provider, kind, event, status, payload)
  VALUES (_shop_id, 'manual', 'billing', 'subscription_state_changed',
          CASE WHEN v_status = 'active' THEN 'ok' ELSE 'warn' END,
          jsonb_build_object('status', v_status, 'plan', _new_plan, 'expiresAt', r.vencimento,
                             'source', 'override', 'overrideId', v_id, 'action', _action));
  -- devolve o override gravado: o chamador não precisa ler de novo depois do
  -- commit (uma leitura que falhasse faria o admin repetir e duplicar)
  SELECT to_jsonb(o) INTO v_override FROM public.subscription_overrides o WHERE o.id = v_id;
  RETURN v_override;
END;
$function$;

commit;
