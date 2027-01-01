-- Rollback da 20261124003690 (ajustes de períodos já enviados, item 1.294): o arquivo do
-- contador volta ao corpo EXATO de antes da 003690 — o da 003598 já com a nota da 003606 e o
-- desconto da 003628 — sem chamar a subfunção nem gravar o retrato; e saem as funções e tabelas
-- do recurso. O corpo abaixo foi capturado do banco com pg_get_functiondef (byte a byte). Depois:
--   supabase migration repair --status reverted 20261124003690
-- (sempre com a versão: sem ela o CLI reaplica a migração).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) o envelope volta ao corpo em vigor antes da 003690 (com nota e desconto; sem retrato)
CREATE OR REPLACE FUNCTION public.brizu_exportar_para_o_contador(_shop_id uuid, _de date, _ate date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_quem constant uuid := auth.uid();
  v_quantos integer;
  v_resposta jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_login_recente() IS NOT TRUE THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  IF _de IS NULL OR _ate IS NULL OR NOT pg_catalog.isfinite(_de) OR NOT pg_catalog.isfinite(_ate) OR _de > _ate THEN
    RAISE EXCEPTION 'PERIODO_INVALIDO' USING ERRCODE = '22023';
  END IF;
  IF _ate - _de > 365 THEN
    RAISE EXCEPTION 'PERIODO_LONGO' USING ERRCODE = '22023';
  END IF;

  -- dois pedidos juntos da mesma pessoa: o segundo espera e já conta o registro do primeiro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('exportar-contador:' || _shop_id::text || ':' || v_quem::text, 0));
  IF (SELECT pg_catalog.count(*)
        FROM public.audit_logs a
       WHERE a.shop_id = _shop_id
         AND a.actor_id = v_quem
         AND a.action = 'financeiro.exportado'
         AND a.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'LIMITE_DE_EXPORTACOES' USING ERRCODE = 'P0001';
  END IF;

  WITH livro AS MATERIALIZED (
    SELECT f.id, f.entry_date, f.created_at, f.amount_cents, f.payment_method, f.kind,
           f.devolve_receita_id IS NOT NULL AS devolve,
           CASE WHEN f.devolve_receita_id IS NOT NULL AND f.external_ref LIKE 'contestacao:%' THEN 'contestacao'
                WHEN f.devolve_receita_id IS NOT NULL THEN 'devolucao'
                WHEN f.kind = 'income' THEN 'receita'
                ELSE 'despesa' END AS tipo,
           k.name AS categoria,
           CASE WHEN f.kind = 'expense' AND f.devolve_receita_id IS NULL THEN f.description END AS descricao,
           -- a devolução leva o código da venda que ela devolve
           coalesce(f.appointment_id, r.appointment_id) AS atendimento,
           coalesce(f.comanda_id, r.comanda_id) AS comanda,
           d.desconto AS desconto_centavos
      FROM public.finance_entries f
      LEFT JOIN public.finance_categories k ON k.id = f.category_id AND k.shop_id = f.shop_id
      LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
      LEFT JOIN public.comandas cm ON cm.id = f.comanda_id AND cm.shop_id = f.shop_id
      LEFT JOIN public.appointments ap ON ap.id = coalesce(f.appointment_id, cm.appointment_id) AND ap.shop_id = f.shop_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN f.kind <> 'income' OR f.devolve_receita_id IS NOT NULL THEN 0
                 WHEN cm.id IS NOT NULL THEN coalesce(cm.discount_cents, 0) + CASE WHEN EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.comanda_id = cm.id AND i.kind = 'service' AND i.service_id = ap.service_id) THEN coalesce(ap.desconto_cents, 0) ELSE 0 END
                 ELSE coalesce(ap.desconto_cents, 0)
               END AS desconto) AS d
     WHERE f.shop_id = _shop_id
       AND f.entry_date BETWEEN _de AND _ate
       -- comissão paga virou despesa no livro desde a 003555; ela sai daqui porque
       -- já é relatada à parte na lista de comissões, senão entraria em dobro no arquivo
       AND NOT EXISTS (SELECT 1 FROM private.brizu_pagamentos_de_comissao p WHERE p.lancamento_id = f.id)
       -- a posse vai de novo na leitura: ela pode ter mudado durante a espera
       AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem))
  ), comissoes AS MATERIALIZED (
    SELECT c.id, c.created_at, (c.created_at AT TIME ZONE s.timezone)::date AS dia,
           pg_catalog.round(c.amount * 100)::bigint AS centavos, c.status, c.appointment_id,
           CASE WHEN c.status = 'paid' THEN (c.paid_at AT TIME ZONE s.timezone)::date END AS paga_em,
           p.name AS profissional
      FROM public.shops s
      JOIN public.commissions c ON c.shop_id = s.id
      LEFT JOIN public.professionals p ON p.id = c.professional_id AND p.shop_id = c.shop_id
     WHERE s.id = _shop_id
       AND c.status IN ('pending', 'paid')
       AND c.created_at >= _de::timestamp AT TIME ZONE s.timezone
       AND c.created_at < (_ate + 1)::timestamp AT TIME ZONE s.timezone
       AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem))
  ), comissoes_pagas AS MATERIALIZED (
    -- os pagamentos de comissão lançados no período, pela DATA DO PAGAMENTO, com bruto, devolvido e
    -- líquido: a comissão sai das despesas comuns (não some nem dobra) e aparece aqui, no mês do lançamento.
    -- lancamento_id nulo (comissão toda devolvida, sem o que lançar, 003559) não tem despesa a mostrar
    -- o líquido é o PRÓPRIO lançamento (f.amount_cents): a DESPESA de comissão reconhecida, que a 003559 fixa em
    -- total_cents - devolvida_cents (o serviço devolvido reduz a despesa). O desconto de adiantamento NÃO entra aqui:
    -- é tesouraria, já lançado quando o adiantamento saiu. É este valor que o contador registra e que, somado às
    -- despesas comuns, fecha com as despesas do Financeiro. Não recalcular por fórmula — ler do lançamento
    SELECT f.entry_date AS dia, pr.name AS profissional,
           p.total_cents AS bruto, p.devolvida_cents AS devolvido,
           f.amount_cents AS liquido, p.id, p.pago_em
      FROM private.brizu_pagamentos_de_comissao p
      JOIN public.finance_entries f ON f.id = p.lancamento_id AND f.shop_id = _shop_id
      LEFT JOIN public.professionals pr ON pr.id = p.profissional_id AND pr.shop_id = _shop_id
     WHERE p.shop_id = _shop_id
       AND f.entry_date BETWEEN _de AND _ate
       AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem))
  )
  SELECT (SELECT pg_catalog.count(*) FROM livro)::integer + (SELECT pg_catalog.count(*) FROM comissoes)::integer
         + (SELECT pg_catalog.count(*) FROM comissoes_pagas)::integer,
         pg_catalog.jsonb_build_object(
           'lancamentos', coalesce((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'dia', l.entry_date, 'tipo', l.tipo, 'categoria', l.categoria, 'descricao', l.descricao,
                      'forma', l.payment_method, 'centavos', l.amount_cents,
                      'atendimento', pg_catalog.left(l.atendimento::text, 8), 'comanda', pg_catalog.left(l.comanda::text, 8),
                      'cheio', (l.amount_cents + l.desconto_centavos), 'desconto', l.desconto_centavos
                    ) || CASE WHEN l.tipo = 'receita' AND l.comanda IS NOT NULL
                              THEN pg_catalog.jsonb_build_object('nota', private.brizu_nota_no_arquivo(_shop_id, l.comanda))
                              ELSE '{}'::jsonb END ORDER BY l.entry_date, l.created_at, l.id)
               FROM livro l), '[]'::jsonb),
           'comissoes', coalesce((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'dia', c.dia, 'profissional', c.profissional, 'centavos', c.centavos, 'paga', c.status = 'paid',
                      'paga_em', c.paga_em, 'atendimento', pg_catalog.left(c.appointment_id::text, 8)
                    ) ORDER BY c.created_at, c.id)
               FROM comissoes c), '[]'::jsonb),
           'comissoes_pagas', coalesce((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'dia', cp.dia, 'profissional', cp.profissional,
                      'bruto', cp.bruto, 'devolvido', cp.devolvido, 'liquido', cp.liquido
                    ) ORDER BY cp.dia, cp.pago_em, cp.id)
               FROM comissoes_pagas cp), '[]'::jsonb),
           -- a conta de brizu_relatorio_da_loja, sem passar pelo "tipo" das linhas: é ela que o arquivo tem de fechar
           'totais', pg_catalog.jsonb_build_object(
             'receitas_centavos', (SELECT coalesce(pg_catalog.sum(l.amount_cents) FILTER (WHERE l.kind = 'income'), 0)::bigint FROM livro l),
             'despesas_centavos', (SELECT coalesce(pg_catalog.sum(l.amount_cents) FILTER (WHERE l.kind = 'expense'), 0)::bigint FROM livro l),
             'devolucoes_centavos', (SELECT coalesce(pg_catalog.sum(l.amount_cents) FILTER (WHERE l.devolve), 0)::bigint FROM livro l),
             'comissoes_centavos', (SELECT coalesce(pg_catalog.sum(c.centavos), 0)::bigint FROM comissoes c),
             'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(cp.liquido), 0)::bigint FROM comissoes_pagas cp),
             'descontos_dados_centavos', (SELECT coalesce(pg_catalog.sum(l.desconto_centavos) FILTER (WHERE l.kind = 'income'), 0)::bigint FROM livro l)))
    INTO v_quantos, v_resposta;

  -- sem linha não há arquivo, e não há o que registrar; quem perdeu a posse durante a espera ouve a recusa, não "vazio"
  IF v_quantos = 0 THEN
    IF public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    RETURN v_resposta;
  END IF;

  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (_shop_id, v_quem, 'financeiro.exportado', 'finance_entries',
          pg_catalog.jsonb_build_object('de', _de, 'ate', _ate, 'quantidade', v_quantos),
          pg_catalog.clock_timestamp());

  -- a dona recebe quem, quando e qual período, também quando a saída foi pela conta dela: pode não ter sido ela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, 'financeiro.exportado',
         pg_catalog.jsonb_build_object(
           'estabelecimento', s.name, 'fuso', s.timezone, 'quando', pg_catalog.clock_timestamp(), 'quantidade', v_quantos,
           'de', _de, 'ate', _ate, 'pela_dona', s.owner_id = v_quem,
           'quem', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;

  RETURN v_resposta;
END;
$function$
;

COMMENT ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) IS
  'Receitas, despesas, devoluções e comissões do período (dias no relógio do estabelecimento, as duas pontas incluídas) para o arquivo do contador. Cada receita leva o valor cheio, o desconto e o recebido (só o recebido soma; o desconto da loja nunca fica invisível). Só a dona e a sócia, com login dos últimos 15 minutos; grava o registro e avisa a dona por e-mail. 5 por hora, por pessoa e estabelecimento.';
REVOKE ALL ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) TO authenticated;

-- 2) as funções novas saem (o envelope já não as usa)
DROP FUNCTION public.brizu_ajustes_do_contador(uuid);
DROP FUNCTION private.brizu_livro_do_contador(uuid, date, date);
DROP FUNCTION private.brizu_linhas_do_contador(uuid, date, date);

-- 3) as tabelas do retrato
DROP TABLE private.brizu_retrato_do_contador;
DROP TABLE private.brizu_arquivos_do_contador;

COMMIT;
NOTIFY pgrst, 'reload schema';
