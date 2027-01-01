-- As três perguntas do cadastro (como agenda hoje, maior problema, quantas pessoas atendem). A resposta só
-- ordena o "Comece por aqui" do painel. Nada de texto livre: três listas fechadas de códigos. Fica em
-- shop_onboarding_state.integrations_state->'primeiras_respostas', sem tabela nem coluna nova; as outras chaves
-- não são tocadas. Só a dona principal, na própria sessão (nem sócia, nem suporte, nem plataforma). Não depende
-- do plano. Rollback: docs/deploy/rollback/20261124003770-desfaz-primeiras-respostas.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION private.brizu_exige_dona_principal_no_comeco(_shop_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF auth.uid() IS NULL OR private.brizu_em_suporte() IS NOT FALSE
     OR public.is_shop_primary_owner(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_exige_dona_principal_no_comeco(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_responder_cadastro(_shop_id uuid, _agenda text, _problema text, _pessoas text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_respostas jsonb;
BEGIN
  PERFORM private.brizu_exige_dona_principal_no_comeco(_shop_id);
  -- NULL = pergunta não respondida; código fora da lista é recusado
  IF _agenda NOT IN ('caderno', 'whatsapp', 'outro_sistema', 'nao_agendo')
     OR _problema NOT IN ('faltas', 'mensagens', 'comissoes_caixa', 'poucos_clientes')
     OR _pessoas NOT IN ('so_eu', 'de_2_a_5', 'mais_de_5')
     OR (_agenda IS NULL AND _problema IS NULL AND _pessoas IS NULL) THEN
    RAISE EXCEPTION 'invalid answer' USING ERRCODE = '22023';
  END IF;
  v_respostas := pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object('agenda', _agenda, 'problema', _problema, 'pessoas', _pessoas));
  -- o ON CONFLICT trava a linha: duas gravações ao mesmo tempo não se atropelam
  INSERT INTO public.shop_onboarding_state AS s (shop_id, integrations_state)
  VALUES (_shop_id, pg_catalog.jsonb_build_object('primeiras_respostas', v_respostas))
  ON CONFLICT (shop_id) DO UPDATE
    SET integrations_state = pg_catalog.jsonb_set(
          s.integrations_state, '{primeiras_respostas}',
          coalesce(s.integrations_state -> 'primeiras_respostas', '{}'::jsonb) || v_respostas, true),
        updated_at = pg_catalog.now()
    WHERE NOT coalesce(s.integrations_state -> 'primeiras_respostas' @> v_respostas, false);
END;
$$;
COMMENT ON FUNCTION public.brizu_responder_cadastro(uuid, text, text, text) IS
  'Guarda as respostas das perguntas do cadastro (listas fechadas). Só a dona principal.';

CREATE FUNCTION public.brizu_dispensar_comece_por_aqui(_shop_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_exige_dona_principal_no_comeco(_shop_id);
  -- só quem respondeu tem o bloco: sem resposta não há o que dispensar
  UPDATE public.shop_onboarding_state AS s
     SET integrations_state = pg_catalog.jsonb_set(s.integrations_state, '{primeiras_respostas,dispensado}', 'true'::jsonb, true),
         updated_at = pg_catalog.now()
   WHERE s.shop_id = _shop_id
     AND s.integrations_state -> 'primeiras_respostas' IS NOT NULL
     AND NOT coalesce(s.integrations_state -> 'primeiras_respostas' @> '{"dispensado": true}'::jsonb, false);
END;
$$;
COMMENT ON FUNCTION public.brizu_dispensar_comece_por_aqui(uuid) IS
  'Esconde para sempre o "Comece por aqui" do painel. Só a dona principal.';

REVOKE ALL ON FUNCTION public.brizu_responder_cadastro(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_responder_cadastro(uuid, text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_dispensar_comece_por_aqui(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dispensar_comece_por_aqui(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
