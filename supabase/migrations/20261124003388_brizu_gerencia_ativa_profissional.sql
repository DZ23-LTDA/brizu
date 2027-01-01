-- R64-F (V10): a gerente desativa e reativa profissional.
--
-- A escrita em professionals é da dona e da sócia (política "Pro: owner write", is_shop_owner). A gerente
-- abria a tela, desativava, a RLS mudava zero linhas e a tela dizia "Profissional desativado". Decisão da
-- dona: a gerente PODE desativar e reativar, e nada além disso. Por isso a política fica como está (nome,
-- comissão, conta ligada e foto seguem fechados para a gerente) e esta função muda UMA coluna, active:
--   * quem: is_shop_manager (dona, sócia ou gerente DAQUELA loja); os outros recebem forbidden, também para
--     profissional de outra loja, sem dizer se ele existe;
--   * loja em modo de leitura (plano vencido) recusa com LOJA_SOMENTE_LEITURA, como a política dz23_write_gate;
--   * reativar respeita o limite de profissionais do plano (dz23_within_professional_limit, a mesma conta da
--     política de inclusão), com a loja travada: duas reativações ao mesmo tempo não passam do limite;
--   * repetir o mesmo estado é ok e não grava.
-- Roteiro: item 1.88. Rollback: docs/deploy/rollback/20261124003388-desfaz-gerencia-ativa-profissional.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.brizu_ativar_profissional(_shop_id uuid, _professional_id uuid, _ativo boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ativo boolean;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _ativo IS NULL THEN
    RAISE EXCEPTION 'invalid state' USING ERRCODE = '22023';
  END IF;
  -- primeiro a linha, depois a trava da loja: a mesma ordem de um UPDATE direto (o Postgres trava a linha antes
  -- do gatilho). Na ordem contrária, a dona editando o mesmo profissional daria impasse (deadlock)
  SELECT p.active INTO v_ativo
    FROM public.professionals p
   WHERE p.id = _professional_id AND p.shop_id = _shop_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- a trava que os gatilhos de professionals tomam em toda gravação da loja
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('barber-onboarding:' || _shop_id::text, 0));

  -- conferido com a trava na mão: o papel ou o plano podem ter caído durante a espera
  IF public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'LOJA_SOMENTE_LEITURA' USING ERRCODE = '42501';
  END IF;

  IF v_ativo IS NOT DISTINCT FROM _ativo THEN RETURN; END IF;

  IF _ativo AND public.dz23_within_professional_limit(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'LIMITE_DE_PROFISSIONAIS' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.professionals
     SET active = _ativo
   WHERE id = _professional_id AND shop_id = _shop_id;
END
$$;

COMMENT ON FUNCTION public.brizu_ativar_profissional(uuid, uuid, boolean) IS
  'A dona, a sócia ou a gerente da loja desativa ou reativa um profissional. Muda só active; reativar respeita o limite do plano.';

REVOKE ALL ON FUNCTION public.brizu_ativar_profissional(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ativar_profissional(uuid, uuid, boolean) TO authenticated;

-- prova: só quem está logado executa, e a escrita direta da tabela continua sendo da dona e da sócia
DO $$
DECLARE
  v_fn oid := 'public.brizu_ativar_profissional(uuid,uuid,boolean)'::regprocedure;
BEGIN
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_fn)
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'R64-F: a permissão de brizu_ativar_profissional não é a esperada';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'professionals' AND permissive = 'PERMISSIVE'
                AND cmd <> 'SELECT' AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%is_shop_manager%') THEN
    RAISE EXCEPTION 'R64-F: a gerente ganhou escrita direta em professionals';
  END IF;
END
$$;

COMMIT;
