-- Custo de WhatsApp por estabelecimento, ao lado do de IA (20261124003468), para a margem.
--
-- A tarifa por mensagem enviada é cadastrada pela plataforma, por mês de início; o mês usa a última que começou até ele. Sem
-- tarifa cadastrada não há valor: a tela diz "não configurado". Zero é tarifa cadastrada (envio sem custo).
-- Conta as mensagens de saída registradas nas conversas que não falharam. Nenhum conteúdo e nenhum telefone sai daqui.
-- Ordem: ANTES do app. O app antigo continua funcionando.
-- Roteiro: item 1.208. Rollback: docs/deploy/rollback/20261124003741-desfaz-custo-do-whatsapp.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_tarifa_whatsapp (
  desde date PRIMARY KEY CHECK (desde = pg_catalog.date_trunc('month', desde::timestamp)::date),
  centavos_por_mensagem numeric(10, 4) NOT NULL CHECK (centavos_por_mensagem BETWEEN 0 AND 1000),
  definida_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
REVOKE ALL ON TABLE private.brizu_tarifa_whatsapp FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_tarifa_whatsapp IS
  'Tarifa por mensagem de WhatsApp enviada, em centavos, a partir do mês. Quem cadastrou fica na auditoria.';

-- o índice que a soma do mês usa é criado depois do deploy, sem parar as mensagens: docs/deploy/indices-pos-deploy.sql
CREATE FUNCTION public.brizu_plataforma_definir_tarifa_whatsapp(_ator_id uuid, _centavos numeric)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_mes date := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  IF _centavos IS NULL OR _centavos NOT BETWEEN 0 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'tarifa_invalida';
  END IF;
  INSERT INTO private.brizu_tarifa_whatsapp (desde, centavos_por_mensagem) VALUES (v_mes, _centavos)
  ON CONFLICT (desde) DO UPDATE SET centavos_por_mensagem = EXCLUDED.centavos_por_mensagem, definida_em = pg_catalog.now();
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('plataforma.tarifa_whatsapp', _ator_id,
          pg_catalog.jsonb_build_object('desde', v_mes, 'centavos_por_mensagem', _centavos));
END;
$$;

-- O mês é o de Brasília, como o do custo de IA.
CREATE FUNCTION public.brizu_plataforma_whatsapp_do_mes(_mes date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'centavos_por_mensagem', (SELECT t.centavos_por_mensagem FROM private.brizu_tarifa_whatsapp AS t
                               WHERE t.desde <= _mes ORDER BY t.desde DESC LIMIT 1),
    -- um objeto só, e não uma linha por estabelecimento: o PostgREST cortaria em 1000
    'mensagens', (SELECT COALESCE(pg_catalog.jsonb_object_agg(x.shop_id, x.n), '{}')
                    FROM (SELECT m.shop_id, pg_catalog.count(*) AS n
                            FROM public.whatsapp_messages AS m
                           WHERE m.direction = 'outbound' AND m.status <> 'failed'
                             AND m.created_at >= pg_catalog.date_trunc('month', _mes::timestamp) AT TIME ZONE 'America/Sao_Paulo'
                             AND m.created_at < (pg_catalog.date_trunc('month', _mes::timestamp) + interval '1 month') AT TIME ZONE 'America/Sao_Paulo'
                           GROUP BY m.shop_id) AS x));
$$;

REVOKE ALL ON FUNCTION public.brizu_plataforma_definir_tarifa_whatsapp(uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_plataforma_whatsapp_do_mes(date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_definir_tarifa_whatsapp(uuid, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_whatsapp_do_mes(date) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
