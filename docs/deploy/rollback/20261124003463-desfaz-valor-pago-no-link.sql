-- Desfaz a 20261124003463: as duas funções voltam às definições da 20261124003389 e da
-- 20261124003376. Volte o app ANTES. Nenhum dado muda; o pagamento contestado volta a NÃO
-- impedir o cancelamento pelo link.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.brizu_motivo_para_nao_cancelar(_appointment_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _a record;
BEGIN
  SELECT a.shop_id, a.starts_at INTO _a FROM public.appointments a WHERE a.id = _appointment_id;
  IF _a.starts_at <= now() THEN
    RETURN 'iniciado';
  END IF;
  IF private.brizu_pode_encerrar(_a.shop_id) IS NOT TRUE THEN
    RETURN 'loja_indisponivel';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_payments p
     WHERE p.appointment_id = _appointment_id AND p.provider <> 'LOCAL'
       AND p.status IN ('PENDING', 'PROCESSING', 'PAID', 'PARTIALLY_REFUNDED')
  ) THEN
    RETURN 'pago_online';
  END IF;
  -- a mesma conta que o app mostra ao cliente logado
  IF (SELECT c.cobra FROM public.politica_de_cancelamento_do_agendamento(_appointment_id) c) THEN
    RETURN 'janela';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.brizu_horario_pelo_link(_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'loja', s.name, 'slug', s.slug, 'telefone', s.phone, 'whatsapp', s.whatsapp,
    'endereco', s.address, 'bairro', s.neighborhood, 'cidade', s.city, 'uf', s.state,
    'fuso', coalesce(nullif(btrim(s.timezone), ''), 'America/Sao_Paulo'),
    'servico', sv.name, 'profissional', p.name,
    'inicio', a.starts_at, 'fim', a.ends_at,
    'confirmado', a.client_confirmed_at IS NOT NULL,
    'pode_confirmar', a.client_confirmed_at IS NULL AND a.starts_at > now(),
    'nao_cancela', private.brizu_motivo_para_nao_cancelar(a.id),
    'nao_remarca', private.brizu_motivo_para_nao_remarcar(a.id)
  )
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id AND p.shop_id = a.shop_id
   -- (SELECT ...): a função roda uma vez e a busca usa a chave do horário
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash));
$$;

COMMIT;
