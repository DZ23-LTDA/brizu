-- Rollback da 20261124003000 (R032, "Possíveis duplicadas" para a recepção):
-- a leitura dos grupos volta a ser só da gestão, como na 2840.
-- Ordem: primeiro volte o app para uma versão em que a aba "Possíveis
-- duplicadas" só aparece para a gestão; senão a recepção vê a aba com erro de
-- permissão. Nenhum dado muda: só a função (a política da tabela não mudou na 3000).
BEGIN;

-- a função como na 20261124002840
CREATE OR REPLACE FUNCTION public.brizu_conciliacao_da_loja(_loja uuid)
RETURNS TABLE (grupo uuid, motivo text, criado_em timestamptz, fichas jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ficha uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- revisão sob demanda: um grupo que ficou aberto porque uma ficha estava
  -- presa por outra transação (SKIP LOCKED) é revisto quando a gestão abre a
  -- lista, e o que já não tem problema não aparece (MÉDIO do Codex, rodada de
  -- confirmação). Por isso a função não é STABLE: chamar por POST.
  FOR v_ficha IN
    SELECT k.client_ids[1]
      FROM public.clientes_telefone_conciliacao AS k
     WHERE k.shop_id = _loja AND k.resolvido_em IS NULL
       AND public.dz23_can_write(_loja) IS TRUE -- loja em modo de leitura: só mostra
     ORDER BY k.criado_em, k.id
  LOOP
    PERFORM private.brizu_conciliacao_rever(v_ficha, true, _loja);
  END LOOP;
  RETURN QUERY
  SELECT k.id, k.motivo, k.criado_em,
         jsonb_agg(jsonb_build_object(
           'id', c.id,
           'nome', c.name,
           'telefone', c.phone,
           'marcada', c.telefone_em_conciliacao,
           'titular', c.id IS NOT DISTINCT FROM k.titular_id,
           'arquivada', c.archived_at IS NOT NULL,
           'atendimentos', coalesce(c.total_completed, 0),
           'ultima_visita', (SELECT max(a.starts_at) FROM public.appointments AS a
                              WHERE a.client_id = c.id AND a.status = 'completed')
         ) ORDER BY u.ordem)
    FROM public.clientes_telefone_conciliacao AS k
    CROSS JOIN LATERAL unnest(k.client_ids) WITH ORDINALITY AS u(id, ordem)
    JOIN public.clients AS c
      ON c.id = u.id AND c.shop_id = k.shop_id AND c.anonimizada_em IS NULL
   WHERE k.shop_id = _loja AND k.resolvido_em IS NULL
   GROUP BY k.id, k.motivo, k.criado_em
   ORDER BY k.criado_em, k.id;
END;
$$;

COMMENT ON FUNCTION public.brizu_conciliacao_da_loja(uuid) IS
  'Brizu R40: grupos abertos de conciliação da loja com as fichas vivas, só para a gestão (dona, admin, gerente).';
ALTER FUNCTION public.brizu_conciliacao_da_loja(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_conciliacao_da_loja(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conciliacao_da_loja(uuid) TO authenticated;

COMMIT;
