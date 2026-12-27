-- O link do horário diz o que está em jogo antes de cancelar (item 1.203).
--
-- Quem marcou sem conta já não cancelava nem remarcava com pagamento on-line, mas a página não dizia
-- quanto tinha sido pago. E o pagamento contestado no cartão (CHARGEBACK) não estava na lista:
-- o link, o QR do check-in e o WhatsApp deixavam cancelar com o dinheiro em disputa.
--   * private.brizu_motivo_para_nao_cancelar: CHARGEBACK também devolve 'pago_online'. O resto é a
--     definição da 20261124003389.
--   * public.brizu_horario_pelo_link: passa a devolver 'pago_online_centavos' (a conta única de
--     private.brizu_pago_online_do_atendimento) e 'em_contestacao'. O resto é a da 20261124003376.
-- As permissões não mudam (CREATE OR REPLACE). Desfazer:
-- docs/deploy/rollback/20261124003463-desfaz-valor-pago-no-link.sql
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
       AND p.status IN ('PENDING', 'PROCESSING', 'PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK')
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
    'nao_remarca', private.brizu_motivo_para_nao_remarcar(a.id),
    -- a conta única do que foi pago on-line e ainda vale (a da comanda e do caixa)
    -- com contestação, aberta ou perdida, nenhum valor vai para a tela: na perdida o banco já
    -- devolveu o dinheiro ao cliente
    'pago_online_centavos',
      CASE WHEN x.contestado THEN 0 ELSE private.brizu_pago_online_do_atendimento(a.id) END,
    'em_contestacao', x.contestado
  )
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
    LEFT JOIN public.services sv ON sv.id = a.service_id AND sv.shop_id = a.shop_id
    LEFT JOIN public.professionals p ON p.id = a.professional_id AND p.shop_id = a.shop_id
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT 1 FROM public.customer_payments c
        WHERE c.appointment_id = a.id AND c.provider <> 'LOCAL' AND c.status = 'CHARGEBACK') AS contestado
   ) x
   -- (SELECT ...): a função roda uma vez e a busca usa a chave do horário
   WHERE a.id = (SELECT private.brizu_horario_do_hash(_hash));
$$;

COMMIT;
