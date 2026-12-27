-- Conta só de WhatsApp, segunda parte: o que ainda aparecia no aparelho a confirmar da 20261124003479.
--
--   1. "Ser cliente" (eh_cliente_do_usuario) e a lista de fichas valem para a ficha criada, ou em que se marcou horário, depois da entrada:
--      some a lista dos estabelecimentos que a pessoa frequentava, com serviços, profissionais, contatos, recompensas e planos.
--   2. Comprovante do sinal, recibo da comanda (20261124003430), política de cancelamento, consentimentos e confirmações seguem a data da sessão.
--   3. Nome, telefone e foto da conta, conversas com a Sofia e avaliações: políticas restritivas, que nenhuma outra política abre.
--   4. Os avisos da conta não mudam por ali: a escolha vale para a pessoa inteira.
--   5. "Baixar meus dados" entrega só o que o aparelho enxerga (brizu_exportar_deste_aparelho).
-- Sobe JUNTO com a 20261124003479 e a 20261124003497. Aparelho provado, conta com e-mail, equipe e servidor não mudam.
-- Prova: tests/sql/leituras-do-aparelho-a-confirmar.sql. Roteiro: item 1.238.
-- Rollback: docs/deploy/rollback/20261124003496-desfaz-leituras-do-aparelho-a-confirmar.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── de quem é a ficha, para esta sessão ──────────────────────────────────────────────────
CREATE FUNCTION private.brizu_ficha_desta_sessao(_client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT v.desde = '-infinity'
         OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _client AND public.brizu_sessao_ve(c.id, c.created_at))
         OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.client_id = _client AND a.agendado_por = auth.uid() AND a.created_at >= v.desde)
    FROM (SELECT public.brizu_sessao_ve_desde() AS desde) v
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_desta_sessao(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.eh_cliente_do_usuario(_client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT _client_id IS NOT NULL
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.clients c
        WHERE c.id = _client_id
          AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
     )
     AND private.brizu_ficha_desta_sessao(_client_id);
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
     AND private.brizu_ficha_desta_sessao(c.id)
   ORDER BY c.created_at DESC, c.id
$$;

-- ── o que lista os estabelecimentos ──────────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name,
    s.timezone
   FROM public.shops s
  WHERE s.id IN (
     SELECT a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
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
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.service_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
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
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.professional_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND (a.created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(a.client_id, a.created_at))
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

CREATE OR REPLACE FUNCTION public.brizu_minhas_confirmacoes()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('loja', s.name, 'confirmada_em', l.confirmada_em)
                            ORDER BY l.confirmada_em DESC), '[]'::jsonb)
    FROM private.brizu_ficha_ligada l
    JOIN public.clients c ON c.id = l.client_id
    JOIN public.shops s ON s.id = c.shop_id
   WHERE l.user_id = auth.uid() AND l.confirmada_em IS NOT NULL
     AND public.brizu_sessao_ve(c.id, c.created_at)
$$;

-- ── o que é de um horário, e as escolhas da conta ────────────────────────────────────────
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
                     WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
                       AND public.brizu_sessao_ve(ap.client_id, ap.created_at)) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_montar_comprovante(_appointment_id);
END;
$$;

-- funções vigentes que mudam por trecho; falha se o trecho não for o esperado
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003496: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_agendamentos_com_comprovante(uuid[])',
  'AND ap.agendado_por = auth.uid()',
  'AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)');
SELECT pg_temp.trocar(
  'public.brizu_meus_recibos(uuid[])',
  'AND ap.agendado_por = auth.uid()',
  'AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)');
SELECT pg_temp.trocar(
  'public.brizu_meu_recibo(uuid)',
  'WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()',
  'WHERE ap.id = _appointment_id AND ap.agendado_por = auth.uid()
     AND public.brizu_sessao_ve(ap.client_id, ap.created_at)');
SELECT pg_temp.trocar(
  'public.brizu_contato_das_minhas_lojas()',
  'AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por)',
  'AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por)
        AND public.brizu_sessao_ve(a.client_id, a.created_at)');
SELECT pg_temp.trocar(
  'public.caller_was_served_by_shop(uuid)',
  'AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())',
  'AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())
       AND public.brizu_sessao_ve(c.id, a.created_at)');
SELECT pg_temp.trocar(
  'public.politica_de_cancelamento_do_agendamento(uuid)',
  'ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por) THEN',
  'ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por)
        AND EXISTS (SELECT 1 FROM public.appointments a
                     WHERE a.id = _appointment_id AND public.brizu_sessao_ve(a.client_id, a.created_at)) THEN');
SELECT pg_temp.trocar(
  'public.brizu_meus_consentimentos()',
  'WHERE c.auth_user_id = auth.uid()',
  'WHERE c.auth_user_id = auth.uid() AND public.brizu_sessao_ve(c.id, c.created_at)');
SELECT pg_temp.trocar(
  'public.brizu_definir_meu_consentimento(uuid,boolean,text)',
  'WHERE c.shop_id = _shop_id AND c.auth_user_id = auth.uid()',
  'WHERE c.shop_id = _shop_id AND c.auth_user_id = auth.uid() AND public.brizu_sessao_ve(c.id, c.created_at)');
SELECT pg_temp.trocar(
  'public.brizu_definir_canal_de_aviso(text,text)',
  'IF _canal IS NULL OR _canal NOT IN',
  'IF public.brizu_sessao_ve_desde() <> ''-infinity'' THEN
    RAISE EXCEPTION USING ERRCODE = ''42501'', MESSAGE = ''aparelho_a_confirmar'';
  END IF;
  IF _canal IS NULL OR _canal NOT IN');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- ── a conta, as conversas e as avaliações ────────────────────────────────────────────────
CREATE POLICY brizu_aparelho_a_confirmar_le ON public.profiles AS RESTRICTIVE
  FOR SELECT TO authenticated
  USING (id IS DISTINCT FROM (SELECT auth.uid()) OR (SELECT public.brizu_sessao_ve_desde()) = '-infinity');
CREATE POLICY brizu_aparelho_a_confirmar_muda ON public.profiles AS RESTRICTIVE
  FOR UPDATE TO authenticated
  USING (id IS DISTINCT FROM (SELECT auth.uid()) OR (SELECT public.brizu_sessao_ve_desde()) = '-infinity');
CREATE POLICY brizu_aparelho_a_confirmar ON public.sofia_threads AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (user_id IS DISTINCT FROM (SELECT auth.uid()) OR created_at >= (SELECT public.brizu_sessao_ve_desde()));
-- a mensagem é da conversa: a política dela já olha sofia_threads, com esta regra dentro
CREATE POLICY brizu_aparelho_a_confirmar ON public.sofia_messages AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (created_at >= (SELECT public.brizu_sessao_ve_desde()));
CREATE POLICY brizu_aparelho_a_confirmar ON public.shop_reviews AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (user_id IS DISTINCT FROM (SELECT auth.uid()) OR created_at >= (SELECT public.brizu_sessao_ve_desde()));

-- ── "baixar meus dados" ──────────────────────────────────────────────────────────────────
-- NULL = o aparelho vê tudo: vale o arquivo inteiro (exportar_dados_do_titular)
CREATE FUNCTION public.brizu_exportar_deste_aparelho(_user_id uuid, _sessao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_desde constant timestamptz := private.brizu_sessao_da_conta_ve_desde(_user_id, _sessao);
  v_ultimo timestamptz;
  v_arquivo jsonb;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'titular_obrigatorio'; END IF;
  IF v_desde = '-infinity' THEN RETURN NULL; END IF;
  -- limite próprio, separado do da pessoa: quem herdou o número não gasta os pedidos dela
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lgpd.exportacao_do_aparelho:' || _user_id, 0));
  SELECT l.created_at INTO v_ultimo FROM public.platform_audit_log l
   WHERE l.action = 'lgpd.exportacao_do_aparelho' AND l.target_user_id = _user_id AND l.created_at > pg_catalog.now() - interval '1 hour'
   ORDER BY l.created_at DESC OFFSET 2 LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'limite',
      'tentar_em_segundos', greatest(1, pg_catalog.ceil(extract(epoch FROM v_ultimo + interval '1 hour' - pg_catalog.now())))::integer);
  END IF;

  -- sem o telefone da conta: a pessoa pode já ter outro
  v_arquivo := pg_catalog.jsonb_build_object(
    'sobre', pg_catalog.jsonb_build_object(
      'gerado_em', pg_catalog.now(), 'formato', 2, 'parcial', true,
      'aviso', 'Este arquivo tem só o que foi criado depois da entrada neste aparelho. Para baixar tudo, confirme que é você: abra o Brizu no aparelho antigo e toque em "Fui eu", ou peça ao estabelecimento.',
      'desde', CASE WHEN v_desde <> 'infinity' THEN v_desde END),
    'agendamentos', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'loja', s.name, 'servico', sv.name, 'profissional', p.name, 'atendido', a.atendido_nome, 'inicio', a.starts_at, 'fim', a.ends_at,
        'preco', a.price, 'situacao', a.status::text, 'criado_em', a.created_at) ORDER BY a.starts_at), '[]'::jsonb)
      FROM public.appointments a JOIN public.shops s ON s.id = a.shop_id
      LEFT JOIN public.services sv ON sv.id = a.service_id LEFT JOIN public.professionals p ON p.id = a.professional_id
     WHERE a.agendado_por = _user_id AND a.created_at >= v_desde),
    'avaliacoes', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'loja', s.name, 'nota', r.rating, 'comentario', r.comment, 'escrita_em', r.created_at) ORDER BY r.created_at), '[]'::jsonb)
      FROM public.shop_reviews r JOIN public.shops s ON s.id = r.shop_id
     WHERE r.user_id = _user_id AND r.created_at >= v_desde),
    'conversas_com_a_sofia', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'papel', m.role, 'partes', m.parts, 'em', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
      FROM public.sofia_messages m JOIN public.sofia_threads t ON t.id = m.thread_id
     WHERE t.user_id = _user_id AND t.created_at >= v_desde AND m.created_at >= v_desde));
  INSERT INTO public.platform_audit_log (action, target_user_id, actor_id, metadata)
  VALUES ('lgpd.exportacao_do_aparelho', _user_id, _user_id, pg_catalog.jsonb_build_object('bytes', pg_catalog.octet_length(v_arquivo::text)));
  RETURN pg_catalog.jsonb_build_object('situacao', 'ok', 'arquivo', v_arquivo);
END;
$$;
COMMENT ON FUNCTION public.brizu_exportar_deste_aparelho(uuid, text) IS
  'Brizu 3496: "baixar meus dados" em aparelho a confirmar, só com o que ele enxerga. NULL quando vale o arquivo inteiro. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_exportar_deste_aparelho(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_exportar_deste_aparelho(uuid, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
