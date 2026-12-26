-- "Usar sessão", em Pacotes vendidos, passa a dizer quem atendeu, e a sessão gera comissão como a do
-- atendimento agendado (20261124003179). Sem profissional, a sessão é usada e nenhuma comissão nasce.
-- Com profissional, a sessão guarda quem atendeu mesmo quando não há comissão (taxa zero ou regra desligada).
--
-- 1. brizu_usar_sessao_do_pacote: baixa de uma sessão pela equipe. Usa consume_package_session por dentro (quem pode,
--    modo leitura, vencido e esgotado continuam sendo decididos lá), dá o número da sessão e cria a comissão. O
--    pacote não diz o serviço, e a taxa pode ser a dele: com profissional, o serviço é obrigatório.
-- 2. _pedido_id: a mesma baixa enviada duas vezes (clique duplo, resposta perdida) gasta uma sessão só.
-- 3. consume_package_session sai do navegador: por ela a sessão era usada sem número nem profissional. O servidor
--    continua, e a reserva da Sofia (sofia_reservar_por_mensagem) não muda: gasta ao reservar e gera ao concluir.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE private.sessoes_atendidas_do_pacote ADD COLUMN pedido_id uuid UNIQUE;

CREATE FUNCTION public.brizu_usar_sessao_do_pacote(
  _client_package_id uuid, _pedido_id uuid, _professional_id uuid DEFAULT NULL, _service_id uuid DEFAULT NULL
)
RETURNS TABLE (ok boolean, sessions_left integer, error text, ja_usada boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  p record;
  b record;
  v_numero integer;
BEGIN
  SELECT cp.shop_id INTO p FROM public.client_packages cp WHERE cp.id = _client_package_id;
  IF auth.uid() IS NULL OR (FOUND AND public.brizu_operador_da_agenda(p.shop_id, auth.uid()) IS NOT TRUE) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT cp.shop_id, cp.total_sessions - cp.sessions_used AS restantes, sp.service_ids
    INTO p
    FROM public.client_packages cp JOIN public.service_packages sp ON sp.id = cp.package_id
   WHERE cp.id = _client_package_id
     FOR UPDATE OF cp;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 'not_found'::text, false; RETURN;
  END IF;
  IF _pedido_id IS NULL THEN
    RETURN QUERY SELECT false, 0, 'pedido_obrigatorio'::text, false; RETURN;
  END IF;
  -- com o pacote travado: o mesmo pedido, enviado junto, já terminou ou ainda não começou
  IF EXISTS (SELECT 1 FROM private.sessoes_atendidas_do_pacote s
              WHERE s.pedido_id = _pedido_id AND s.client_package_id = _client_package_id) THEN
    RETURN QUERY SELECT true, p.restantes, NULL::text, true; RETURN;
  END IF;

  IF _professional_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.professionals pr
                    WHERE pr.id = _professional_id AND pr.shop_id = p.shop_id AND pr.active) THEN
      RETURN QUERY SELECT false, 0, 'profissional_invalido'::text, false; RETURN;
    END IF;
    -- pacote sem lista de serviços vale para todos
    IF NOT EXISTS (SELECT 1 FROM public.services sv
                    WHERE sv.id = _service_id AND sv.shop_id = p.shop_id AND sv.active
                      AND (coalesce(cardinality(p.service_ids), 0) = 0 OR sv.id = ANY (p.service_ids))) THEN
      RETURN QUERY SELECT false, 0, 'servico_invalido'::text, false; RETURN;
    END IF;
  END IF;

  SELECT c.ok, c.sessions_left, c.error INTO b FROM public.consume_package_session(_client_package_id) c;
  IF NOT b.ok THEN
    RETURN QUERY SELECT false, 0, b.error, false; RETURN;
  END IF;
  v_numero := private.brizu_numerar_sessao_do_pacote(_client_package_id, NULL, _professional_id);
  UPDATE private.sessoes_atendidas_do_pacote s SET pedido_id = _pedido_id
   WHERE s.client_package_id = _client_package_id AND s.numero = v_numero;
  PERFORM private.brizu_comissao_da_sessao(_client_package_id, v_numero, _professional_id, _service_id, NULL);
  RETURN QUERY SELECT true, b.sessions_left, NULL::text, false;
END;
$$;
COMMENT ON FUNCTION public.brizu_usar_sessao_do_pacote(uuid, uuid, uuid, uuid) IS
  'Usa uma sessão do pacote sem agendamento, uma vez por pedido. Com profissional e serviço, gera a comissão da sessão. Quem: dona, administração, gerência e recepção (42501).';
REVOKE ALL ON FUNCTION public.brizu_usar_sessao_do_pacote(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_usar_sessao_do_pacote(uuid, uuid, uuid, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.consume_package_session(uuid) FROM authenticated;
COMMENT ON FUNCTION public.consume_package_session(uuid) IS
  'Gasta uma sessão do pacote. Só o servidor e as rotinas do banco chamam (reserva da Sofia e brizu_usar_sessao_do_pacote); a tela usa brizu_usar_sessao_do_pacote.';

COMMIT;
