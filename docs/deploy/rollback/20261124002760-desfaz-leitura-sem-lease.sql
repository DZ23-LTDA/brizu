-- Desfaz 20261124002760 (leitura do status sem lease).
-- Volta as duas funções às versões de antes da 2760: a captura de novo cria o lease 'present' de
-- geração 0 quando a loja tem instância e nenhuma linha (o comportamento que a 2760 corrige), e a
-- aplicação volta a responder 'fence_missing' sem geração. Só o corpo muda: as permissões são as
-- mesmas nas duas versões, então o roteiro de ACL do corte não muda.
-- Ordem: primeiro o app (a versão com a leitura sem lease), depois este SQL. Sem o app antigo,
-- nada quebra por causa deste SQL sozinho; com o app novo e sem a 2760, a leitura sem lease
-- responde "não foi possível conferir" até o SQL voltar.
-- A versão sai do histórico de migrações, se a tabela existir, senão o pré-voo acusaria
-- conformidade falsa. Revert definitivo: tirar o arquivo da migração e a versão 2760 da
-- lista do docs/deploy/pre-voo-migracoes.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.apply_evolution_status_probe(_shop_id uuid, _instance_name text, _generation bigint, _status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
  persisted_status text;
  rejection_reason text;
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

  INSERT INTO public.evolution_instance_operation_leases (shop_id, desired_state, instance_name)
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

-- Histórico de migrações: a 2760 sai, se a tabela existir (senão o pré-voo acusa a versão
-- como aplicada quando o banco já não a tem).
DO $desfazer$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002760';
  END IF;
END
$desfazer$;

COMMIT;
