-- Importar e exportar, fatia C: a dona leva a lista de clientes num arquivo, e a saída fica registrada.
--
-- Uma função só confere quem pede, grava o registro e devolve a lista inteira, na mesma transação:
--   * quem: dona ou sócia com papel owner (brizu_dona_da_loja, a régua do Financeiro); os outros recebem forbidden,
--     sem saber se o estabelecimento existe;
--   * o registro (audit_logs, clientes.exportados) sai junto com a lista: se ele falha, nada volta. Leva quem, quando,
--     o filtro e a quantidade, nunca dado de cliente;
--   * a lista vem de uma vez, num valor só: o corte de linhas da API (max_rows) não se aplica, e não há página que falhe
--     no meio;
--   * fora: observação da equipe e ficha anonimizada;
--   * teto: 5 arquivos por hora, por pessoa e estabelecimento, contados no próprio registro;
--   * funciona com o plano vencido: os dados são do estabelecimento, e sair com eles não depende de pagar.
-- A dona e a sócia leem os registros por brizu_exportacoes_de_clientes (audit_logs segue fechada à API desde a 3159).
-- Roteiro: item 1.147. Rollback: docs/deploy/rollback/20261124003324-desfaz-exportar-clientes.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.brizu_exportar_clientes(_shop_id uuid, _so_ativos boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := auth.uid();
  v_quantos integer;
  v_lista jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _so_ativos IS NULL THEN
    RAISE EXCEPTION 'invalid filter' USING ERRCODE = '22023';
  END IF;

  -- dois pedidos juntos da mesma pessoa: o segundo espera e já conta o registro do primeiro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('exportar-clientes:' || _shop_id::text || ':' || v_quem::text, 0));
  IF (SELECT pg_catalog.count(*)
        FROM public.audit_logs a
       WHERE a.shop_id = _shop_id
         AND a.actor_id = v_quem
         AND a.action = 'clientes.exportados'
         AND a.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'LIMITE_DE_EXPORTACOES' USING ERRCODE = 'P0001';
  END IF;

  -- a posse vai de novo na leitura: ela pode ter mudado durante a espera
  SELECT pg_catalog.count(*)::integer,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'nome', c.name,
           'telefone', c.phone,
           'email', c.email,
           'aniversario', c.birthday,
           'cliente_desde', c.created_at,
           -- sem conta ligada não há aceite que valha: poupa a conta na maioria das fichas
           'aceita_ofertas', c.auth_user_id IS NOT NULL
             AND private.dz23_has_active_marketing_consent(c.shop_id, c.id, pg_catalog.clock_timestamp())
         ) ORDER BY pg_catalog.lower(c.name), c.id)
    INTO v_quantos, v_lista
    FROM public.clients c
   WHERE c.shop_id = _shop_id
     AND c.anonimizada_em IS NULL
     AND (NOT _so_ativos OR c.archived_at IS NULL)
     AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem));

  -- sem cliente não há arquivo, e não há o que registrar; quem perdeu a posse durante a espera ouve a recusa, não "vazio"
  IF v_quantos = 0 THEN
    IF public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    RETURN pg_catalog.jsonb_build_object('quantidade', 0, 'clientes', '[]'::jsonb);
  END IF;

  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (_shop_id, v_quem, 'clientes.exportados', 'clients',
          pg_catalog.jsonb_build_object('filtro', CASE WHEN _so_ativos THEN 'ativos' ELSE 'todos' END,
                                        'quantidade', v_quantos),
          pg_catalog.clock_timestamp());

  RETURN pg_catalog.jsonb_build_object('quantidade', v_quantos, 'clientes', v_lista);
END;
$$;

COMMENT ON FUNCTION public.brizu_exportar_clientes(uuid, boolean) IS
  'Lista inteira de clientes para o arquivo da dona ou da sócia, gravando antes o registro da saída em audit_logs. 5 por hora, por pessoa e estabelecimento.';

REVOKE ALL ON FUNCTION public.brizu_exportar_clientes(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_exportar_clientes(uuid, boolean) TO authenticated;

CREATE FUNCTION public.brizu_exportacoes_de_clientes(_shop_id uuid)
RETURNS TABLE(id uuid, quando timestamp with time zone, quem text, filtro text, quantidade integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT a.id, a.created_at, p.full_name, a.metadata ->> 'filtro', (a.metadata ->> 'quantidade')::integer
    FROM public.audit_logs a
    LEFT JOIN public.profiles p ON p.id = a.actor_id
   WHERE a.shop_id = _shop_id
     AND a.action = 'clientes.exportados'
   ORDER BY a.created_at DESC, a.id DESC
   LIMIT 20;
END;
$$;

COMMENT ON FUNCTION public.brizu_exportacoes_de_clientes(uuid) IS
  'As 20 últimas exportações de clientes do estabelecimento, para a dona e a sócia: quem, quando, filtro e quantidade.';

REVOKE ALL ON FUNCTION public.brizu_exportacoes_de_clientes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_exportacoes_de_clientes(uuid) TO authenticated;

COMMIT;
