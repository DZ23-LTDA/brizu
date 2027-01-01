-- R032 (F23 passo 3; G0 aprovado pelo orquestrador em 2026-12-21, migração
-- 3000): a recepção também vê as "Possíveis duplicadas" da própria loja.
-- A recepção já lê nome e telefone de todas as fichas da loja pela política
-- "Cli: staff read" (is_shop_staff), então ler os grupos não expõe dado novo.
-- O profissional (barber) não está em is_shop_staff: segue sem ver. Quem não é
-- da loja não vê nada. Substitui a decisão de 17/12 ("recepção sem acesso").
--  - a tabela public.clientes_telefone_conciliacao continua lida direto só pela
--    gestão (política da 2390): o array client_ids cru pode ter id órfão ou de
--    ficha de outra loja (P2 do Codex, rodada 1). A recepção lê só pela função,
--    que devolve apenas as fichas vivas da loja;
--  - public.brizu_conciliacao_da_loja aceita a equipe da loja. Só a gestão
--    dispara a revisão sob demanda (private.brizu_conciliacao_rever, que pode
--    tirar a marca de uma ficha e abrir ou fechar grupos); para a recepção a
--    função é só leitura: nenhuma gravação em clients nem nos grupos, e o
--    grupo que já não tem problema (revisão atrasada) não aparece para ela;
--  - public.brizu_ficha_corrigir_telefone não muda: só a gestão corrige.
-- Juntar fichas da mesma pessoa continua fora (G0 próprio, depois do lançamento).
-- Rollback: docs/deploy/rollback/20261124003000-desfaz-duplicadas-para-a-recepcao.sql
-- Prova: tests/sql/conciliacao-das-fichas.sql (bloco R032)
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_conciliacao_da_loja(_loja uuid)
RETURNS TABLE (grupo uuid, motivo text, criado_em timestamptz, fichas jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ficha uuid;
  v_gestao boolean;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  v_gestao := public.is_shop_manager(_loja, auth.uid()) IS TRUE;
  -- revisão sob demanda, só para a gestão: um grupo que ficou aberto porque uma
  -- ficha estava presa por outra transação (SKIP LOCKED) é revisto quando a
  -- gestão abre a lista (MÉDIO do Codex na 2840). A recepção só lê (R032).
  IF v_gestao THEN
    FOR v_ficha IN
      SELECT k.client_ids[1]
        FROM public.clientes_telefone_conciliacao AS k
       WHERE k.shop_id = _loja AND k.resolvido_em IS NULL
         AND public.dz23_can_write(_loja) IS TRUE -- loja em modo de leitura: só mostra
       ORDER BY k.criado_em, k.id
    LOOP
      PERFORM private.brizu_conciliacao_rever(v_ficha, true, _loja);
    END LOOP;
  END IF;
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
     -- sem a revisão (recepção), o grupo que já não tem problema não aparece:
     -- ficha viva marcada, telefone fora do padrão ou número repetido
     AND (v_gestao OR EXISTS (
           SELECT 1
             FROM unnest(k.client_ids) AS p(id)
             JOIN public.clients AS f
               ON f.id = p.id AND f.shop_id = k.shop_id AND f.anonimizada_em IS NULL
            WHERE f.telefone_em_conciliacao
               OR (k.motivo = 'invalido' AND NOT private.brizu_fone_nacional_valido(f.phone)))
       OR (k.motivo <> 'invalido' AND EXISTS (
           SELECT 1
             FROM unnest(k.client_ids) AS p(id)
             JOIN public.clients AS f
               ON f.id = p.id AND f.shop_id = k.shop_id AND f.anonimizada_em IS NULL
            WHERE private.brizu_fone_nacional_valido(f.phone)
            GROUP BY private.brizu_cadastro_fone_nacional(f.phone)
           HAVING count(*) > 1)))
   GROUP BY k.id, k.motivo, k.criado_em
   ORDER BY k.criado_em, k.id;
END;
$$;

COMMENT ON FUNCTION public.brizu_conciliacao_da_loja(uuid) IS
  'Brizu R40/R032: grupos abertos de conciliação da loja com as fichas vivas, para a equipe da loja (dona, admin, gerente e recepção). Só a gestão dispara a revisão; para a recepção é só leitura.';
ALTER FUNCTION public.brizu_conciliacao_da_loja(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_conciliacao_da_loja(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conciliacao_da_loja(uuid) TO authenticated;

COMMIT;
