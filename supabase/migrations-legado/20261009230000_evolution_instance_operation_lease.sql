-- Serializa operações mutáveis da instância Evolution por loja.
--
-- O lease não tenta manter uma transação aberta durante chamadas HTTP. Cada
-- operação recebe uma geração; a finalização atualiza `shops` somente se o
-- token e a geração ainda forem os donos. DELETE pode substituir um lease
-- `present`, mas não um logout `disconnecting` ativo; `present` também não
-- atravessa DELETE ou logout ativos.

CREATE TABLE IF NOT EXISTS public.evolution_instance_operation_leases (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  generation bigint NOT NULL DEFAULT 0,
  desired_state text NOT NULL DEFAULT 'absent'
    CHECK (desired_state IN ('present', 'absent', 'disconnecting')),
  instance_name text,
  lease_token uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.evolution_instance_operation_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.evolution_instance_operation_leases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.evolution_instance_operation_leases TO service_role;

CREATE OR REPLACE FUNCTION public.claim_evolution_instance_operation(
  _shop_id uuid,
  _intent text,
  _instance_name text,
  _token uuid,
  _lease_seconds integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _intent NOT IN ('present', 'absent', 'disconnecting') OR _token IS NULL
     OR _lease_seconds < 15 OR _lease_seconds > 300 THEN
    RAISE EXCEPTION 'invalid evolution operation claim' USING ERRCODE = '22023';
  END IF;

  SELECT whatsapp_instance_name INTO persisted_instance
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'shop_not_found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.evolution_instance_operation_leases (
    shop_id, desired_state, instance_name
  )
  VALUES (
    _shop_id,
    CASE WHEN persisted_instance IS NULL THEN 'absent' ELSE 'present' END,
    persisted_instance
  )
  ON CONFLICT (shop_id) DO NOTHING;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;

  IF _intent = 'present' THEN
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'generation', op.generation,
        'desired_state', op.desired_state,
        'reason', CASE op.desired_state
          WHEN 'absent' THEN 'delete_in_progress'
          WHEN 'disconnecting' THEN 'disconnect_in_progress'
          ELSE 'operation_in_progress' END
      );
    END IF;
    -- DELETE falhou ou foi interrompido antes de limpar a referência. Um novo
    -- create/refresh não pode ressuscitá-la; somente outro DELETE pode avançar.
    IF op.desired_state = 'absent' AND persisted_instance IS NOT NULL THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'generation', op.generation,
        'desired_state', op.desired_state,
        'reason', 'delete_pending'
      );
    END IF;
  ELSIF _intent = 'absent' THEN
    -- DELETE continua podendo substituir create/refresh (`present`), mas não
    -- atravessa logout: após o provider encerrar a sessão, o finalize precisa
    -- gravar o estado antes que a instância possa ser removida/recriada.
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now()
       AND op.desired_state IN ('absent', 'disconnecting') THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'generation', op.generation,
        'desired_state', op.desired_state,
        'reason', CASE WHEN op.desired_state = 'disconnecting'
          THEN 'disconnect_in_progress' ELSE 'delete_in_progress' END
      );
    END IF;
  ELSE
    -- Logout nunca preempta uma operação: seu efeito remoto não é reversível.
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'generation', op.generation,
        'desired_state', op.desired_state,
        'reason', 'operation_in_progress'
      );
    END IF;
    IF persisted_instance IS NULL OR nullif(btrim(_instance_name), '') IS NULL
       OR persisted_instance IS DISTINCT FROM _instance_name THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'generation', op.generation,
        'desired_state', op.desired_state,
        'reason', 'no_bound_instance'
      );
    END IF;
  END IF;

  UPDATE public.evolution_instance_operation_leases
  SET generation = generation + 1,
      desired_state = _intent,
      instance_name = _instance_name,
      lease_token = _token,
      lease_expires_at = now() + make_interval(secs => _lease_seconds),
      updated_at = now()
  WHERE shop_id = _shop_id
  RETURNING * INTO op;

  RETURN jsonb_build_object(
    'claimed', true,
    'generation', op.generation,
    'desired_state', op.desired_state
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_evolution_instance_operation(
  _shop_id uuid,
  _intent text,
  _instance_name text,
  _token uuid,
  _generation bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE op public.evolution_instance_operation_leases%ROWTYPE;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _intent NOT IN ('present', 'absent', 'disconnecting') THEN
    RAISE EXCEPTION 'invalid evolution operation intent' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('completed', false, 'desired_state', null, 'generation', null);
  END IF;

  IF op.lease_token IS DISTINCT FROM _token
     OR op.generation IS DISTINCT FROM _generation
     OR op.desired_state IS DISTINCT FROM _intent THEN
    RETURN jsonb_build_object(
      'completed', false,
      'desired_state', op.desired_state,
      'generation', op.generation
    );
  END IF;

  IF _intent = 'present' THEN
    IF nullif(btrim(_instance_name), '') IS NULL THEN
      RAISE EXCEPTION 'instance_name_required' USING ERRCODE = '22023';
    END IF;
    UPDATE public.shops
    SET whatsapp_instance_name = _instance_name,
        whatsapp_status = 'connecting'
    WHERE id = _shop_id;
  ELSIF _intent = 'absent' THEN
    UPDATE public.shops
    SET whatsapp_instance_name = NULL,
        whatsapp_status = 'disconnected'
    WHERE id = _shop_id;
  ELSE
    UPDATE public.shops
    SET whatsapp_status = 'disconnected'
    WHERE id = _shop_id
      AND whatsapp_instance_name = _instance_name;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'instance_binding_changed' USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.evolution_instance_operation_leases
  SET desired_state = CASE WHEN _intent = 'disconnecting' THEN 'present' ELSE _intent END,
      lease_token = NULL,
      lease_expires_at = NULL,
      instance_name = _instance_name,
      updated_at = now()
  WHERE shop_id = _shop_id;

  RETURN jsonb_build_object(
    'completed', true,
    'desired_state', CASE WHEN _intent = 'disconnecting' THEN 'present' ELSE _intent END,
    'generation', _generation
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_evolution_instance_operation(
  _shop_id uuid,
  _token uuid,
  _generation bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE op public.evolution_instance_operation_leases%ROWTYPE;
DECLARE released boolean := false;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO op FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('released', false, 'desired_state', null, 'generation', null);
  END IF;

  IF op.lease_token = _token AND op.generation = _generation THEN
    UPDATE public.evolution_instance_operation_leases
    SET desired_state = CASE
          WHEN desired_state = 'disconnecting' THEN
            CASE WHEN EXISTS (
              SELECT 1 FROM public.shops
              WHERE id = _shop_id AND whatsapp_instance_name IS NOT NULL
            ) THEN 'present' ELSE 'absent' END
          ELSE desired_state
        END,
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = now()
    WHERE shop_id = _shop_id
    RETURNING * INTO op;
    released := true;
  END IF;

  RETURN jsonb_build_object(
    'released', released,
    'desired_state', op.desired_state,
    'generation', op.generation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_evolution_instance_operation(uuid,text,text,uuid,integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_evolution_instance_operation(uuid,text,text,uuid,bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_evolution_instance_operation(uuid,uuid,bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_evolution_instance_operation(uuid,text,text,uuid,integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_evolution_instance_operation(uuid,text,text,uuid,bigint)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.release_evolution_instance_operation(uuid,uuid,bigint)
  TO service_role;

-- A consulta ao provider acontece fora da transacao. O snapshot captura a
-- geracao e o vinculo que existiam antes da chamada HTTP; o apply abaixo so
-- publica o resultado se ambos ainda forem atuais e nenhuma operacao mutavel
-- estiver ativa. Assim um probe antigo nunca desfaz logout/delete/recreate.
CREATE OR REPLACE FUNCTION public.capture_evolution_status_probe(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
  persisted_status text;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT whatsapp_instance_name, whatsapp_status
    INTO persisted_instance, persisted_status
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('captured', false, 'reason', 'shop_not_found');
  END IF;

  INSERT INTO public.evolution_instance_operation_leases (
    shop_id, desired_state, instance_name
  )
  VALUES (
    _shop_id,
    CASE WHEN persisted_instance IS NULL THEN 'absent' ELSE 'present' END,
    persisted_instance
  )
  ON CONFLICT (shop_id) DO NOTHING;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;

  -- Rele depois do lock da geracao para obter um par consistente.
  SELECT whatsapp_instance_name, whatsapp_status
    INTO persisted_instance, persisted_status
  FROM public.shops WHERE id = _shop_id;

  RETURN jsonb_build_object(
    'captured', true,
    'generation', op.generation,
    'instance_name', persisted_instance,
    'status', persisted_status,
    'desired_state', op.desired_state,
    'lease_active', op.lease_token IS NOT NULL AND op.lease_expires_at > now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_evolution_status_probe(
  _shop_id uuid,
  _instance_name text,
  _generation bigint,
  _status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
  persisted_status text;
  rejection_reason text;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('supabase_admin', 'postgres')
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _status NOT IN ('connected', 'connecting', 'disconnected')
     OR nullif(btrim(_instance_name), '') IS NULL THEN
    RAISE EXCEPTION 'invalid evolution status probe' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'fence_missing');
  END IF;

  SELECT whatsapp_instance_name, whatsapp_status
    INTO persisted_instance, persisted_status
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'shop_not_found');
  END IF;

  rejection_reason := CASE
    WHEN op.generation IS DISTINCT FROM _generation THEN 'generation_changed'
    WHEN persisted_instance IS DISTINCT FROM _instance_name THEN 'binding_changed'
    WHEN op.desired_state IS DISTINCT FROM 'present' THEN 'desired_state_changed'
    WHEN op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN 'lease_active'
    ELSE NULL
  END;
  IF rejection_reason IS NOT NULL THEN
    RETURN jsonb_build_object(
      'applied', false,
      'reason', rejection_reason,
      'generation', op.generation,
      'instance_name', persisted_instance,
      'status', persisted_status
    );
  END IF;

  UPDATE public.shops
  SET whatsapp_status = _status
  WHERE id = _shop_id
    AND whatsapp_instance_name = _instance_name;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'binding_changed');
  END IF;

  RETURN jsonb_build_object(
    'applied', true,
    'generation', op.generation,
    'instance_name', _instance_name,
    'status', _status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.capture_evolution_status_probe(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_evolution_status_probe(uuid,text,bigint,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.capture_evolution_status_probe(uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_evolution_status_probe(uuid,text,bigint,text)
  TO service_role;

-- A troca de roteador não é evidência de conexão/desconexão da Evolution. A
-- versão anterior também escrevia whatsapp_status diretamente, fora do fence.
-- Mantemos autorização, validação e auditoria atômicas, alterando só o provider.
CREATE OR REPLACE FUNCTION public.switch_whatsapp_provider(
  _shop_id uuid,
  _provider text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _previous text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501'; END IF;
  IF _provider NOT IN ('meta', 'evolution') THEN
    RAISE EXCEPTION 'invalid provider' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_shop_primary_owner(_shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT active_whatsapp_provider INTO _previous
    FROM public.shops WHERE id = _shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop not found' USING ERRCODE = 'P0002'; END IF;
  IF _previous = _provider THEN RETURN; END IF;

  IF _provider = 'meta' AND NOT EXISTS (
    SELECT 1 FROM public.integration_providers p
     WHERE p.shop_id = _shop_id
       AND p.provider = 'cloud_api'
       AND p.kind = 'whatsapp'
       AND p.enabled = true
       AND NULLIF(p.config ->> 'phone_number_id', '') IS NOT NULL
       AND NULLIF(p.secret_refs ->> 'access_token', '') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Meta credentials are incomplete' USING ERRCODE = '55000';
  END IF;

  UPDATE public.shops
     SET active_whatsapp_provider = _provider
   WHERE id = _shop_id;

  INSERT INTO public.whatsapp_audit_logs (
    shop_id, user_id, action, provider, metadata
  ) VALUES (
    _shop_id, _uid, 'switch_provider', _provider,
    jsonb_build_object('previous', _previous)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.switch_whatsapp_provider(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.switch_whatsapp_provider(uuid, text) TO authenticated;
