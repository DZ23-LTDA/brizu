-- Quantos vão receber uma campanha de WhatsApp disparada agora, para a tela
-- pedir confirmação antes do envio ("Enviar para N clientes?").
--
-- Parte do critério do disparo (dz23_start_whatsapp_campaign, 20261124001890:
-- cliente da loja com telefone e consentimento de marketing ativo, no máximo
-- 5000) e tira quem a entrega barra: telefone fora do padrão (paraEnvioWhatsApp,
-- a mesma regra de brizu_fone_nacional_valido) e número que saiu da conta da
-- pessoa (brizu_numero_recebe). Quem recebeu outra divulgação há menos de 7
-- dias é pulado na entrega (20261124003484) e vem separado. Só lê; só a gestão.

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE FUNCTION public.brizu_campanha_publico(_shop_id uuid)
RETURNS TABLE(vao_receber integer, pulados_recentes integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_manager(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'campaign_not_found_or_forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT (count(*) FILTER (WHERE NOT publico.recente))::integer,
         (count(*) FILTER (WHERE publico.recente))::integer
    FROM (
      SELECT private.brizu_divulgacao_recente(_shop_id, fila.id) AS recente
        FROM (
          -- a mesma lista (e o mesmo corte) que o disparo grava
          SELECT client.id, client.phone
            FROM public.clients AS client
           WHERE client.shop_id = _shop_id
             AND client.phone IS NOT NULL
             AND btrim(client.phone) <> ''
             AND private.dz23_has_active_marketing_consent(_shop_id, client.id, transaction_timestamp())
           ORDER BY client.id
           LIMIT 5000
        ) AS fila
       WHERE private.brizu_fone_nacional_valido(fila.phone)
         AND public.brizu_numero_recebe(_shop_id, fila.phone)
    ) AS publico;
END;
$$;

COMMENT ON FUNCTION public.brizu_campanha_publico(uuid) IS
  'Quantos clientes receberiam uma campanha disparada agora, e quantos seriam pulados pela regra dos 7 dias. Só a gestão da loja.';

REVOKE ALL ON FUNCTION public.brizu_campanha_publico(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_campanha_publico(uuid) TO authenticated;

COMMIT;
