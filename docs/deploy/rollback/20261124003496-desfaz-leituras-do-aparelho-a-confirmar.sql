-- Rollback da 20261124003496 (leituras do aparelho a confirmar). Volte o app ANTES: "baixar meus dados" chama a função daqui.
-- Desfaça a 20261124003497 antes, e esta antes da 20261124003479. Depois dele, quem herdou um número volta a ver nome, estabelecimentos,
-- comprovantes e conversas de quem o usava.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY brizu_aparelho_a_confirmar_le ON public.profiles;
DROP POLICY brizu_aparelho_a_confirmar_muda ON public.profiles;
DROP POLICY brizu_aparelho_a_confirmar ON public.sofia_threads;
DROP POLICY brizu_aparelho_a_confirmar ON public.sofia_messages;
DROP POLICY brizu_aparelho_a_confirmar ON public.shop_reviews;
DROP FUNCTION public.brizu_exportar_deste_aparelho(uuid, text);

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003496: % não é a esperada', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.brizu_agendamentos_com_comprovante(uuid[])',
  'AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)',
  'AND ap.agendado_por = auth.uid()');
SELECT pg_temp.trocar(
  'public.brizu_meus_recibos(uuid[])',
  'AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)',
  'AND ap.agendado_por = auth.uid()');
SELECT pg_temp.trocar(
  'public.brizu_meu_recibo(uuid)',
  'WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)',
  'WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()');
SELECT pg_temp.trocar(
  'public.brizu_contato_das_minhas_lojas()',
  'AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por)
        AND public.brizu_sessao_ve(a.client_id, a.created_at)',
  'AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por)');
SELECT pg_temp.trocar(
  'public.caller_was_served_by_shop(uuid)',
  'AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())
       AND public.brizu_sessao_ve(c.id, a.created_at)',
  'AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())');
SELECT pg_temp.trocar(
  'public.politica_de_cancelamento_do_agendamento(uuid)',
  'ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por)
        AND EXISTS (SELECT 1 FROM public.appointments a
                     WHERE a.id = _appointment_id AND public.brizu_sessao_ve(a.client_id, a.created_at)) THEN',
  'ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por) THEN');
SELECT pg_temp.trocar(
  'public.brizu_meus_consentimentos()',
  'WHERE c.auth_user_id = auth.uid() AND public.brizu_sessao_ve(c.id, c.created_at)',
  'WHERE c.auth_user_id = auth.uid()');
SELECT pg_temp.trocar(
  'public.brizu_definir_meu_consentimento(uuid,boolean,text)',
  'WHERE c.shop_id = _shop_id AND c.auth_user_id = auth.uid() AND public.brizu_sessao_ve(c.id, c.created_at)',
  'WHERE c.shop_id = _shop_id AND c.auth_user_id = auth.uid()');
SELECT pg_temp.trocar(
  'public.brizu_definir_canal_de_aviso(text,text)',
  'IF public.brizu_sessao_ve_desde() <> ''-infinity'' THEN
    RAISE EXCEPTION USING ERRCODE = ''42501'', MESSAGE = ''aparelho_a_confirmar'';
  END IF;
  IF _canal IS NULL OR _canal NOT IN',
  'IF _canal IS NULL OR _canal NOT IN');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

CREATE OR REPLACE FUNCTION public.eh_cliente_do_usuario(_client_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT _client_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.clients c
        WHERE c.id = _client_id
          AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
     );
$$;

CREATE OR REPLACE FUNCTION public.brizu_minhas_fichas()
RETURNS TABLE (id uuid, shop_id uuid, aberta boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT c.id, c.shop_id, public.brizu_ficha_mostra(c.id, NULL)
    FROM public.clients c
   WHERE auth.uid() IS NOT NULL AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
   ORDER BY c.created_at DESC, c.id
$$;

CREATE OR REPLACE FUNCTION public.brizu_minhas_confirmacoes()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('loja', s.name, 'confirmada_em', l.confirmada_em)
                            ORDER BY l.confirmada_em DESC), '[]'::jsonb)
    FROM private.brizu_ficha_ligada l
    JOIN public.clients c ON c.id = l.client_id
    JOIN public.shops s ON s.id = c.shop_id
   WHERE l.user_id = auth.uid() AND l.confirmada_em IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.brizu_comprovante_do_sinal(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR _appointment_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.appointments ap
                     WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_montar_comprovante(_appointment_id);
END;
$$;

CREATE OR REPLACE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name,
    s.timezone
   FROM public.shops s
  WHERE s.id IN (
     SELECT a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

CREATE OR REPLACE VIEW public.client_booked_services WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.shop_id,
    s.name
   FROM public.services s
  WHERE (s.id, s.shop_id) IN (
     SELECT a.service_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.service_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

CREATE OR REPLACE VIEW public.client_booked_professionals WITH (security_barrier='true', security_invoker='false') AS
 SELECT p.id,
    p.shop_id,
    p.name
   FROM public.professionals p
  WHERE (p.id, p.shop_id) IN (
     SELECT a.professional_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.professional_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

DROP FUNCTION private.brizu_ficha_desta_sessao(uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
