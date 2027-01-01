-- =============================================================================
-- F27-10: o portão do envio de marketing e o limite do pedido de avaliação.
--
-- Todo envio de WhatsApp passa a declarar a finalidade (código). Envio de
-- OFERTA (marketing) só sai se o aceite do PRÓPRIO cliente estiver vigente NO
-- INSTANTE do envio; qualquer erro ou ausência = não envia. As duas funções
-- abaixo são só do servidor (service_role):
--
--  * brizu_pode_enviar_oferta(_shop_id, _client_id): a mesma regra da campanha
--    (private.dz23_has_active_marketing_consent: aceite do cliente, texto em
--    vigor, telefone confirmado na conta; SAIR, recusa do balcão ou troca de
--    telefone derrubam na hora);
--  * brizu_pode_pedir_avaliacao(_shop_id, _client_id): o pedido de avaliação é
--    operacional (não exige aceite de marketing), mas quem pediu para sair
--    (SAIR, recusa no app ou no balcão) não recebe mais pedido. A revogação
--    automática por troca de telefone não conta como pedido da pessoa.
--
-- Sem coluna nova, sem dado novo.
-- Rollback: docs/deploy/rollback/20261124002920-desfaz-portao-do-envio.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_pode_enviar_oferta(_shop_id uuid, _client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT COALESCE(
    private.dz23_has_active_marketing_consent(_shop_id, _client_id, pg_catalog.clock_timestamp()),
    false);
$$;

CREATE OR REPLACE FUNCTION public.brizu_pode_pedir_avaliacao(_shop_id uuid, _client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.clients AS c
            WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.anonimizada_em IS NULL)
     AND NOT COALESCE((
           -- a última decisão registrada: recusa da pessoa = não pede
           SELECT m.status = 'revoked' AND m.document_reference IS DISTINCT FROM 'telefone-ou-conta-mudou'
             FROM public.client_consents AS m
            WHERE m.shop_id = _shop_id AND m.client_id = _client_id
              AND m.consent_type = 'marketing'
            ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
            LIMIT 1), false);
$$;

COMMENT ON FUNCTION public.brizu_pode_enviar_oferta(uuid, uuid) IS
  'Portão do envio de marketing (F27-10): true só com o aceite do cliente vigente agora. Só service_role.';
COMMENT ON FUNCTION public.brizu_pode_pedir_avaliacao(uuid, uuid) IS
  'Pedido de avaliação (F27-10): operacional, mas false para quem pediu para sair. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_pode_enviar_oferta(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_pode_pedir_avaliacao(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pode_enviar_oferta(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pode_pedir_avaliacao(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
