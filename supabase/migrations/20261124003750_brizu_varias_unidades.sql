-- Várias unidades (PLANO-BRIZU 1.231): a dona vê somados os estabelecimentos dos quais é dona.
--
--   * brizu_resumo_das_unidades(_de, _ate) NÃO recebe loja: as lojas saem de auth.uid() pela regra de
--     dona (shops.owner_id ou membro 'owner', brizu_dona_da_loja). Os números de cada uma são os de
--     brizu_relatorio_da_loja. Não devolve nome de cliente, profissional nem serviço, e não soma
--     clientes entre lojas. Loja que falha vem marcada e fora do total. Período de até 366 dias.
--   * teste grátis: nada muda (regra da 20261124003340): quem já usou o seu cria a unidade sem teste.
--
-- Ordem: banco antes do app. Desfazer: docs/deploy/rollback/20261124003750-desfaz-varias-unidades.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

CREATE FUNCTION public.brizu_resumo_das_unidades(_de date, _ate date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_loja record;
  v_rel jsonb;
  v_vencida boolean;
  v_lojas jsonb := '[]'::jsonb;
  v_faltaram integer := 0;
  v_atendimentos jsonb := '{"total":0,"concluidos":0,"cancelados":0,"faltas":0,"concluidos_centavos":0}'::jsonb;
  v_livro jsonb := '{"receitas_centavos":0,"despesas_centavos":0,"devolucoes_centavos":0}'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unidades: entre na sua conta' USING ERRCODE = '42501';
  END IF;
  IF _de IS NULL OR _ate IS NULL OR _de > _ate OR _ate - _de >= 366 THEN
    RAISE EXCEPTION 'unidades: período inválido (até 366 dias)' USING ERRCODE = '22023';
  END IF;

  FOR v_loja IN
    SELECT s.id, s.name
      FROM public.shops s
     WHERE s.business_type = 'barbearia'
       AND s.id IN (SELECT x.id FROM public.shops x WHERE x.owner_id = v_uid
                    UNION SELECT m.shop_id FROM public.shop_members m WHERE m.user_id = v_uid AND m.role = 'owner')
       AND public.brizu_dona_da_loja(s.id, v_uid)
     ORDER BY s.name, s.id
  LOOP
    BEGIN
      v_rel := public.brizu_relatorio_da_loja(v_loja.id, _de, _ate);
      SELECT p.access = 'RESTRICTED' INTO v_vencida FROM public.dz23_plan_state(v_loja.id) p;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'unidades: a loja % não entrou na soma (%)', v_loja.id, SQLSTATE;
      v_faltaram := v_faltaram + 1;
      v_lojas := v_lojas || jsonb_build_object('id', v_loja.id, 'nome', v_loja.name, 'erro', true);
      CONTINUE;
    END;
    v_lojas := v_lojas || jsonb_build_object(
      'id', v_loja.id, 'nome', v_loja.name, 'erro', false, 'vencida', coalesce(v_vencida, false),
      'atendimentos', v_rel->'atendimentos', 'livro', v_rel->'livro',
      'clientes', jsonb_build_object('total', v_rel->'clientes'->'total', 'novos', v_rel->'clientes'->'novos'));
    SELECT jsonb_object_agg(k.key, k.value::bigint + coalesce((v_rel->'atendimentos'->>k.key)::bigint, 0))
      INTO v_atendimentos FROM jsonb_each_text(v_atendimentos) k;
    SELECT jsonb_object_agg(k.key, k.value::bigint + coalesce((v_rel->'livro'->>k.key)::bigint, 0))
      INTO v_livro FROM jsonb_each_text(v_livro) k;
  END LOOP;

  RETURN jsonb_build_object('lojas', v_lojas, 'faltaram', v_faltaram,
    'total', jsonb_build_object('atendimentos', v_atendimentos, 'livro', v_livro));
END;
$$;

COMMENT ON FUNCTION public.brizu_resumo_das_unidades(date, date) IS
  'Brizu: atendimentos e livro somados das lojas de quem pergunta como dona (principal ou sócia), sem nome de cliente, profissional ou serviço. Loja que falha vem marcada e fora do total. Até 366 dias. PLANO-BRIZU 1.231.';
REVOKE ALL ON FUNCTION public.brizu_resumo_das_unidades(date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_resumo_das_unidades(date, date) TO authenticated;

COMMIT;
