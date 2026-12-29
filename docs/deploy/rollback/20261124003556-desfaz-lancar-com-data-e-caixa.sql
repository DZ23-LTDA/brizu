-- Desfaz 20261124003556 (lançar com data, forma e caixa). Com o app parado, na mesma janela em que ele volta; ANTES do da 20261124003539 e
-- DEPOIS do da 20261124003562: sem ela desfeita, a tela antiga não consegue lançar.
-- O dinheiro não muda: os lançamentos ficam no livro, e a sangria deles, na gaveta. O histórico não se apaga: se alguém já corrigiu ou
-- cancelou, as colunas e os motivos novos ficam. A ligação entre lançamento e sangria também fica enquanto houver alguma.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer)',
$de$                 'dia', p.entry_date,
                 'origem', p.origem,
                 'forma', CASE WHEN p.origem = 'manual' THEN p.payment_method END,
                 'categoria_id', p.category_id,
                 'quem', CASE WHEN p.origem = 'manual' THEN
                   (SELECT nullif(btrim(q.full_name), '') FROM public.profiles q WHERE q.id = p.created_by) END,
                 'caixa', CASE WHEN p.origem = 'manual' THEN
                   (SELECT s.status FROM public.cash_movements m JOIN public.cash_register_sessions s ON s.id = m.session_id
                     WHERE m.lancamento_id = p.id) END
$de$,
$para$                 'dia', p.entry_date
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer)',
$de$      SELECT f.id, f.kind, f.amount_cents, f.description, f.entry_date, f.created_at, f.category_id, f.payment_method, f.created_by,
             -- lançado aqui; à mão, antes da 20261124003556; ou nascido de uma venda, devolução ou cobrança
             CASE WHEN f.external_ref = 'lancamento:' || f.id THEN 'manual'
                  WHEN f.external_ref IS NULL AND f.created_by IS NOT NULL AND f.payment_method IS NULL
                       AND num_nonnulls(f.appointment_id, f.comanda_id, f.client_package_id, f.devolve_receita_id, f.cash_session_id) = 0
                    THEN 'antigo' END AS origem,
$de$,
$para$      SELECT f.id, f.kind, f.amount_cents, f.description, f.entry_date, f.created_at, f.category_id,
$para$);
DO $mes$
DECLARE
  v_def text := pg_get_functiondef('public.brizu_financeiro_do_mes(uuid, date)'::regprocedure);
  v_novo text;
  v_limite constant text := $t$  -- a tela mostra até 24 meses para trás, e mês que ainda não começou não tem livro
  IF _mes IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.shops AS s
         CROSS JOIN LATERAL (SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AS atual) AS m
        WHERE s.id = _shop_id AND v_mes BETWEEN (m.atual - interval '24 months')::date AND m.atual::date) THEN
    RAISE EXCEPTION 'MES_FORA_DO_LIMITE' USING ERRCODE = '22023';
  END IF;
$t$;
BEGIN
  v_novo := replace(replace(replace(v_def, v_limite, ''), '(_shop_id uuid, _mes date DEFAULT NULL::date)', '(_shop_id uuid)'),
    'coalesce(_mes::timestamp, statement_timestamp() AT TIME ZONE s.timezone)', 'statement_timestamp() AT TIME ZONE s.timezone');
  IF v_novo ~ '\m_mes\M' OR length(v_def) = length(v_novo) THEN
    RAISE EXCEPTION 'brizu_financeiro_do_mes não é a esperada';
  END IF;
  DROP FUNCTION public.brizu_financeiro_do_mes(uuid, date);
  EXECUTE v_novo;
END;
$mes$;
COMMENT ON FUNCTION public.brizu_financeiro_do_mes(uuid) IS
  'Brizu: receitas, despesas (com as devoluções dentro), devoluções e total por categoria do mês corrente no fuso da loja, somados no banco a partir de finance_entries. Só a dona (42501). PLANO-BRIZU R63.';
REVOKE ALL ON FUNCTION public.brizu_financeiro_do_mes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_do_mes(uuid) TO authenticated, service_role;

DROP FUNCTION public.brizu_lancamentos_mudados(uuid, timestamp with time zone, uuid);
DROP FUNCTION public.brizu_cancelar_lancamento(uuid, text);
DROP FUNCTION public.brizu_corrigir_lancamento(uuid, integer, date, text, uuid, text, text);
DROP FUNCTION private.brizu_mudar_lancamento(uuid, integer, date, text, uuid, text, text);
DROP FUNCTION public.brizu_despesa_do_caixa(uuid, integer, text, uuid);
DROP FUNCTION public.brizu_lancar(uuid, text, integer, date, text, uuid, text, boolean, uuid);
DROP FUNCTION private.brizu_gravar_lancamento(uuid, text, integer, date, text, uuid, text, uuid, uuid);
DROP FUNCTION private.brizu_lancamento_recusado(uuid, text, integer, date, text, uuid, text);

DO $fica$
DECLARE
  v_regra text;
BEGIN
  -- travadas antes da pergunta: um pedido em andamento ou já aparece aqui ou falha sem a função
  LOCK TABLE public.cash_movements, public.brizu_historico_do_livro IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.cash_movements WHERE lancamento_id IS NOT NULL) THEN
    RAISE WARNING 'há sangria ligada a lançamento: cash_movements.lancamento_id fica';
  ELSE
    ALTER TABLE public.cash_movements DROP COLUMN lancamento_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.brizu_historico_do_livro WHERE motivo IN ('lancamento_corrigido', 'lancamento_cancelado')) THEN
    RAISE WARNING 'há lançamento corrigido ou cancelado: o histórico fica como está';
  ELSE
    ALTER TABLE public.brizu_historico_do_livro
      DROP COLUMN tipo, DROP COLUMN explicacao, DROP COLUMN descricao_depois, DROP COLUMN categoria_depois_id, DROP COLUMN forma_depois;
    -- tira só os dois motivos da regra em vigor: o de outra migração fica
    v_regra := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                 WHERE c.conrelid = 'public.brizu_historico_do_livro'::regclass AND c.conname = 'brizu_historico_do_livro_motivo_check');
    IF v_regra IS NULL OR strpos(v_regra, ', ''lancamento_corrigido''::text, ''lancamento_cancelado''::text') = 0 THEN
      RAISE EXCEPTION '3556: a regra dos motivos do livro não é a esperada: %', coalesce(v_regra, 'ausente');
    END IF;
    ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
    EXECUTE 'ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check '
      || replace(v_regra, ', ''lancamento_corrigido''::text, ''lancamento_cancelado''::text', '');
  END IF;
END $fica$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
