-- Ler o status não cria lease.
--
-- capture_evolution_status_probe fazia INSERT ... ON CONFLICT DO NOTHING quando a loja tinha
-- instância e nenhuma linha em evolution_instance_operation_leases. Uma LEITURA do status
-- criava o lease com desired_state 'present' e geração 0, e isso mudava o que um envio
-- liberado enxerga. Agora a captura só lê. Sem linha, a resposta traz geração e estado
-- desejado nulos, e apply_evolution_status_probe responde 'fence_missing' (nada é gravado).
-- Quem cria o lease continua sendo claim_evolution_instance_operation (conectar, QR,
-- conferir webhook, desconectar e apagar). Só o corpo da função muda: as permissões são as
-- mesmas (CREATE OR REPLACE mantém o ACL), então o roteiro de ACL não muda.

CREATE OR REPLACE FUNCTION public.capture_evolution_status_probe(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
  persisted_status text;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT whatsapp_instance_name, whatsapp_status
  INTO persisted_instance, persisted_status
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('captured', false, 'reason', 'shop_not_found');
  END IF;

  -- só lê: sem linha de lease, a resposta sai com geração e estado desejado nulos
  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;

  RETURN jsonb_build_object(
    'captured', true,
    'generation', op.generation,
    'instance_name', persisted_instance,
    'status', persisted_status,
    'desired_state', op.desired_state,
    'lease_active', coalesce(op.lease_token IS NOT NULL AND op.lease_expires_at > now(), false)
  );
END;
$$;

-- Aplicar o status de uma loja SEM lease (nunca houve operação de instância) não tem cerca a
-- respeitar: não há envio liberado. Com _generation nulo, aplica só o status, desde que o
-- vínculo ainda seja o da leitura, e não cria lease. Com _generation preenchido, a regra de
-- sempre continua: sem a linha, 'fence_missing'. Um claim que criar o lease entre a leitura e
-- esta aplicação é ele quem manda: a cerca dele é a do próximo envio.
CREATE OR REPLACE FUNCTION public.apply_evolution_status_probe(_shop_id uuid, _instance_name text, _generation bigint, _status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
  persisted_status text;
  rejection_reason text;
  tem_lease boolean;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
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
  tem_lease := FOUND;
  IF NOT tem_lease AND _generation IS NOT NULL THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'fence_missing');
  END IF;

  SELECT whatsapp_instance_name, whatsapp_status
  INTO persisted_instance, persisted_status
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'shop_not_found');
  END IF;

  rejection_reason := CASE
    WHEN persisted_instance IS DISTINCT FROM _instance_name THEN 'binding_changed'
    WHEN NOT tem_lease THEN NULL
    WHEN op.generation IS DISTINCT FROM _generation THEN 'generation_changed'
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
  WHERE id = _shop_id AND whatsapp_instance_name = _instance_name;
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
