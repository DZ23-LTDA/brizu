-- Lançar com data, forma e caixa; corrigir e cancelar o que foi lançado à mão (item 1.292).
-- 1. brizu_lancar: dona e sócia lançam receita ou despesa com o dia e a forma. "Saiu do caixa?" grava, num ato só, o lançamento e a
--    sangria (ou o suprimento, na receita), ligados por cash_movements.lancamento_id. O lançamento fica SEM sessão de caixa: quem
--    mexe na gaveta é o movimento, e ela conta uma vez só.
-- 2. brizu_despesa_do_caixa: a sangria que pagou uma despesa, por quem opera o caixa. Grava a mesma dupla. Quem não é a dona nem a
--    sócia continua sem ler o livro: a resposta só diz se deu certo.
-- 3. brizu_corrigir_lancamento e brizu_cancelar_lancamento: dona e sócia, com motivo. Só o que nasceu aqui (external_ref
--    'lancamento:<chave>'; a API não grava external_ref). O antes, o depois, quem e quando ficam em brizu_historico_do_livro, que
--    ninguém altera nem apaga. O cancelado sai do livro, e por isso de toda soma, e fica na lista do que mudou.
-- 4. O mês do Financeiro aceita qualquer mês (_mes): o aluguel de dezembro lançado em janeiro precisa ser visto e corrigido. A lista já
--    aceitava, pela página.
-- 5. Passou por um caixa que já fechou: só a categoria e a descrição mudam. A conferência daquela gaveta já foi feita.
-- Travas: o lançamento, depois o caixa (o caixa por último, como nas outras).
-- Depois da 20261124003539. Rollback: docs/deploy/rollback/20261124003556-desfaz-lancar-com-data-e-caixa.sql.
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

-- IF NOT EXISTS: o rollback deixa as colunas quando elas já têm valor
ALTER TABLE public.cash_movements
  ADD COLUMN IF NOT EXISTS lancamento_id uuid REFERENCES public.finance_entries (id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS cash_movements_lancamento_idx ON public.cash_movements (lancamento_id) WHERE lancamento_id IS NOT NULL;
COMMENT ON COLUMN public.cash_movements.lancamento_id IS
  'O lançamento do livro que este movimento pagou ou recebeu. O lançamento não leva a sessão do caixa: a gaveta soma só o movimento. Só o banco grava.';

ALTER TABLE public.brizu_historico_do_livro
  ADD COLUMN IF NOT EXISTS tipo text,
  ADD COLUMN IF NOT EXISTS explicacao text,
  ADD COLUMN IF NOT EXISTS descricao_depois text,
  ADD COLUMN IF NOT EXISTS categoria_depois_id uuid,
  ADD COLUMN IF NOT EXISTS forma_depois text;
COMMENT ON COLUMN public.brizu_historico_do_livro.explicacao IS
  'O motivo que a pessoa escreveu ao corrigir ou cancelar um lançamento manual (20261124003556).';
-- soma os dois motivos à regra em vigor: reescrever a lista apagaria o de outra migração. A volta deixa a regra como está quando já
-- há lançamento corrigido ou cancelado, e por isso ela pode já ter os dois
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                    WHERE c.conrelid = 'public.brizu_historico_do_livro'::regclass AND c.conname = 'brizu_historico_do_livro_motivo_check');
BEGIN
  IF v_regra IS NULL OR v_regra !~ '^CHECK \(\(motivo = ANY \(ARRAY\[(''[a-z_]+''::text(, )?)+\]\)\)\)$' THEN
    RAISE EXCEPTION '3556: a regra dos motivos do livro não é a esperada: %', coalesce(v_regra, 'ausente');
  END IF;
  IF strpos(v_regra, ', ''lancamento_corrigido''::text, ''lancamento_cancelado''::text') > 0 THEN
    RETURN;
  END IF;
  ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
  EXECUTE 'ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check '
    || replace(v_regra, '])))', ', ''lancamento_corrigido''::text, ''lancamento_cancelado''::text])))');
END $$;

-- 1) o que vale para lançar e para corrigir: nulo, ou o código da recusa
CREATE FUNCTION private.brizu_lancamento_recusado(_shop_id uuid, _tipo text, _valor_cents integer, _dia date, _forma text, _categoria uuid, _descricao text)
    RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN _tipo IS NULL OR _tipo NOT IN ('income', 'expense') THEN 'TIPO_INVALIDO'
           WHEN _valor_cents IS NULL OR _valor_cents NOT BETWEEN 1 AND 100000000 THEN 'VALOR_INVALIDO'
           WHEN _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN 'FORMA_INVALIDA'
           WHEN _dia IS NULL OR _dia > h.hoje THEN 'DATA_FUTURA'
           WHEN _dia < (h.hoje - interval '1 year')::date THEN 'DATA_ANTIGA'
           WHEN length(_descricao) > 300 THEN 'TEXTO_LONGO'
           WHEN _categoria IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM public.finance_categories AS c
              WHERE c.id = _categoria AND c.shop_id = _shop_id AND c.kind = _tipo) THEN 'CATEGORIA_INVALIDA'
         END
    FROM (SELECT private.brizu_dia_da_loja(_shop_id, clock_timestamp()) AS hoje) AS h
$$;
REVOKE ALL ON FUNCTION private.brizu_lancamento_recusado(uuid, text, integer, date, text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- grava. NÃO confere papel: quem chama confere quem pede, e a loja. _sessao preenchida: passa pela gaveta
CREATE FUNCTION private.brizu_gravar_lancamento(
  _shop_id uuid, _tipo text, _valor_cents integer, _dia date, _forma text, _categoria uuid, _descricao text, _sessao uuid, _chave uuid
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_recusa text;
  v_texto text := nullif(btrim(_descricao), '');
  v_movimento jsonb;
BEGIN
  IF _chave IS NULL THEN
    RAISE EXCEPTION 'chave_obrigatoria' USING ERRCODE = '22023';
  END IF;
  -- dois cliques: o segundo espera aqui
  PERFORM pg_advisory_xact_lock(hashtextextended('lancamento:' || _chave::text, 0));
  -- o mesmo pedido, inclusive o que já foi corrigido ou cancelado depois, não lança de novo
  IF EXISTS (SELECT 1 FROM public.finance_entries AS f WHERE f.id = _chave AND f.shop_id = _shop_id)
     OR EXISTS (SELECT 1 FROM public.brizu_historico_do_livro AS h WHERE h.lancamento_id = _chave AND h.shop_id = _shop_id) THEN
    RETURN jsonb_build_object('ok', true, 'repetida', true);
  END IF;
  v_recusa := private.brizu_lancamento_recusado(_shop_id, _tipo, _valor_cents, _dia, _forma, _categoria, v_texto);
  IF v_recusa IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_recusa);
  END IF;
  IF _sessao IS NOT NULL THEN
    IF _forma <> 'cash' OR _dia <> private.brizu_dia_da_loja(_shop_id, clock_timestamp()) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'SO_DINHEIRO_DE_HOJE');
    END IF;
    -- a mesma porta da sangria: trava a sessão e confere papel, plano e caixa aberto
    v_movimento := public.brizu_movimentar_caixa(_sessao, CASE _tipo WHEN 'expense' THEN 'sangria' ELSE 'suprimento' END, _valor_cents, v_texto);
    IF (v_movimento ->> 'ok')::boolean IS NOT TRUE THEN
      RETURN v_movimento;
    END IF;
  END IF;
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, description, payment_method, entry_date, category_id, created_by, external_ref)
  VALUES (_chave, _shop_id, _tipo, _valor_cents, v_texto, _forma, _dia, _categoria, auth.uid(), 'lancamento:' || _chave::text);
  UPDATE public.cash_movements AS m SET lancamento_id = _chave WHERE m.id = (v_movimento ->> 'id')::uuid;
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION private.brizu_gravar_lancamento(uuid, text, integer, date, text, uuid, text, uuid, uuid) IS
  'Grava um lançamento manual, e o movimento da gaveta quando passa por ela. NÃO confere papel: quem chama confere quem pede. _chave identifica o pedido e vira o id.';
REVOKE ALL ON FUNCTION private.brizu_gravar_lancamento(uuid, text, integer, date, text, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_lancar(
  _shop_id uuid, _tipo text, _valor_cents integer, _dia date, _forma text, _categoria uuid, _descricao text, _pelo_caixa boolean, _chave uuid
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_sessao uuid;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _pelo_caixa IS TRUE THEN
    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  RETURN private.brizu_gravar_lancamento(_shop_id, _tipo, _valor_cents, _dia, _forma, _categoria, _descricao, v_sessao, _chave);
END;
$$;
COMMENT ON FUNCTION public.brizu_lancar(uuid, text, integer, date, text, uuid, text, boolean, uuid) IS
  'Lança receita ou despesa à mão, com dia (até um ano atrás) e forma. _pelo_caixa: só em dinheiro, hoje e com caixa aberto; a gaveta muda no mesmo ato. Dona e sócia (brizu_dona_da_loja). _chave identifica o pedido.';
REVOKE ALL ON FUNCTION public.brizu_lancar(uuid, text, integer, date, text, uuid, text, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_lancar(uuid, text, integer, date, text, uuid, text, boolean, uuid) TO authenticated;

-- 2) a sangria que pagou uma despesa. A sessão é a que a pessoa tem na tela, como em brizu_movimentar_caixa
CREATE FUNCTION public.brizu_despesa_do_caixa(_session_id uuid, _valor_cents integer, _descricao text, _chave uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT s.shop_id INTO v_loja FROM public.cash_register_sessions AS s WHERE s.id = _session_id;
  -- sessão que não existe e sessão de outra loja respondem igual
  IF v_loja IS NULL OR auth.uid() IS NULL OR public.is_shop_staff(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(_descricao), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DIGA_O_QUE_FOI');
  END IF;
  RETURN private.brizu_gravar_lancamento(v_loja, 'expense', _valor_cents, private.brizu_dia_da_loja(v_loja, clock_timestamp()),
                                         'cash', NULL, _descricao, _session_id, _chave);
END;
$$;
COMMENT ON FUNCTION public.brizu_despesa_do_caixa(uuid, integer, text, uuid) IS
  'A sangria que pagou uma despesa: tira da gaveta e lança no livro, em nome de quem respondeu, sem categoria. Equipe do caixa (is_shop_staff), que continua sem ler o livro.';
REVOKE ALL ON FUNCTION public.brizu_despesa_do_caixa(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_despesa_do_caixa(uuid, integer, text, uuid) TO authenticated;

-- 3) corrigir e cancelar. Nulo em _valor_cents = cancelar
CREATE FUNCTION private.brizu_mudar_lancamento(
  _lancamento_id uuid, _valor_cents integer, _dia date, _forma text, _categoria uuid, _descricao text, _motivo text
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  l public.finance_entries%ROWTYPE;
  m public.cash_movements%ROWTYPE;
  v_cancela boolean := _valor_cents IS NULL;
  v_texto text := nullif(btrim(_descricao), '');
  v_porque text := nullif(btrim(_motivo), '');
  v_recusa text;
BEGIN
  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.id = _lancamento_id FOR UPDATE;
  -- o que não existe e o de outra loja respondem igual
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(l.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- com o plano só vencido, acertar o que já existe continua; lançar coisa nova (brizu_lancar), não (20261124003389)
  IF private.brizu_pode_encerrar(l.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF l.external_ref IS DISTINCT FROM 'lancamento:' || l.id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_E_MANUAL');
  END IF;
  IF v_porque IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESCREVA_O_MOTIVO');
  END IF;
  IF length(v_porque) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;

  SELECT c.* INTO m FROM public.cash_movements AS c WHERE c.lancamento_id = l.id;
  IF FOUND AND (v_cancela OR (_valor_cents, _dia, _forma) IS DISTINCT FROM (l.amount_cents, l.entry_date, l.payment_method)) THEN
    -- a mesma trava do fechamento: quem chega depois dele vê a sessão fechada
    PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = m.session_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.cash_register_sessions AS s WHERE s.id = m.session_id AND s.status = 'open') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_JA_FECHOU');
    END IF;
    IF NOT v_cancela AND (_dia, _forma) IS DISTINCT FROM (l.entry_date, l.payment_method) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'SO_DINHEIRO_DE_HOJE');
    END IF;
  END IF;

  IF NOT v_cancela THEN
    IF (_valor_cents, _dia, _forma, _categoria, v_texto)
       IS NOT DISTINCT FROM (l.amount_cents, l.entry_date, l.payment_method, l.category_id, l.description) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'NADA_MUDOU');
    END IF;
    -- o dia que não mudou não é recusado por ter ficado antigo
    v_recusa := private.brizu_lancamento_recusado(l.shop_id, l.kind, _valor_cents,
      CASE WHEN _dia = l.entry_date THEN private.brizu_dia_da_loja(l.shop_id, clock_timestamp()) ELSE _dia END, _forma, _categoria, v_texto);
    IF v_recusa IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', v_recusa);
    END IF;
  END IF;

  INSERT INTO public.brizu_historico_do_livro
    (shop_id, lancamento_id, motivo, tipo, explicacao,
     valor_antes_cents, dia_antes, descricao_antes, categoria_antes_id, forma_antes, sessao_antes_id,
     valor_depois_cents, dia_depois, descricao_depois, categoria_depois_id, forma_depois, feito_por, feito_em)
  VALUES
    (l.shop_id, l.id, CASE WHEN v_cancela THEN 'lancamento_cancelado' ELSE 'lancamento_corrigido' END, l.kind, v_porque,
     l.amount_cents, l.entry_date, l.description, l.category_id, l.payment_method, m.session_id,
     coalesce(_valor_cents, 0), CASE WHEN NOT v_cancela THEN _dia END, CASE WHEN NOT v_cancela THEN v_texto END,
     CASE WHEN NOT v_cancela THEN _categoria END, CASE WHEN NOT v_cancela THEN _forma END, auth.uid(), clock_timestamp());

  IF v_cancela THEN
    -- o movimento da gaveta sai junto (ON DELETE CASCADE)
    DELETE FROM public.finance_entries AS f WHERE f.id = l.id;
  ELSE
    UPDATE public.finance_entries AS f
       SET amount_cents = _valor_cents, entry_date = _dia, payment_method = _forma, category_id = _categoria, description = v_texto
     WHERE f.id = l.id;
    UPDATE public.cash_movements AS c SET amount_cents = _valor_cents, reason = v_texto WHERE c.lancamento_id = l.id;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION private.brizu_mudar_lancamento(uuid, integer, date, text, uuid, text, text) IS
  'Corrige ou, com _valor_cents nulo, cancela um lançamento nascido em brizu_lancar ou brizu_despesa_do_caixa. Dona e sócia, com motivo. O que havia vai para brizu_historico_do_livro.';
REVOKE ALL ON FUNCTION private.brizu_mudar_lancamento(uuid, integer, date, text, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_corrigir_lancamento(
  _lancamento_id uuid, _valor_cents integer, _dia date, _forma text, _categoria uuid, _descricao text, _motivo text
) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- valor nulo aqui é campo vazio, nunca um cancelamento
  SELECT private.brizu_mudar_lancamento(_lancamento_id, coalesce(_valor_cents, 0), _dia, _forma, _categoria, _descricao, _motivo)
$$;
COMMENT ON FUNCTION public.brizu_corrigir_lancamento(uuid, integer, date, text, uuid, text, text) IS
  'Corrige um lançamento manual: valor, dia, forma, categoria e descrição. Dona e sócia, com motivo. Se passou por um caixa já fechado, só categoria e descrição.';
CREATE FUNCTION public.brizu_cancelar_lancamento(_lancamento_id uuid, _motivo text) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT private.brizu_mudar_lancamento(_lancamento_id, NULL, NULL, NULL, NULL, NULL, _motivo)
$$;
COMMENT ON FUNCTION public.brizu_cancelar_lancamento(uuid, text) IS
  'Tira um lançamento manual do livro, e da gaveta se ela ainda estiver aberta. Dona e sócia, com motivo. Fica em brizu_historico_do_livro.';
REVOKE ALL ON FUNCTION public.brizu_corrigir_lancamento(uuid, integer, date, text, uuid, text, text),
  public.brizu_cancelar_lancamento(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_corrigir_lancamento(uuid, integer, date, text, uuid, text, text),
  public.brizu_cancelar_lancamento(uuid, text) TO authenticated;

-- 4) a lista do mês diz o que dá para fazer com cada linha e quem lançou, e a do que mudou
SELECT pg_temp.trocar('public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer)',
$de$      SELECT f.id, f.kind, f.amount_cents, f.description, f.entry_date, f.created_at, f.category_id,
$de$,
$para$      SELECT f.id, f.kind, f.amount_cents, f.description, f.entry_date, f.created_at, f.category_id, f.payment_method, f.created_by,
             -- lançado aqui; à mão, antes da 20261124003556; ou nascido de uma venda, devolução ou cobrança
             CASE WHEN f.external_ref = 'lancamento:' || f.id THEN 'manual'
                  WHEN f.external_ref IS NULL AND f.created_by IS NOT NULL AND f.payment_method IS NULL
                       AND num_nonnulls(f.appointment_id, f.comanda_id, f.client_package_id, f.devolve_receita_id, f.cash_session_id) = 0
                    THEN 'antigo' END AS origem,
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_lancamentos(uuid, date, timestamp with time zone, uuid, integer)',
$de$                 'dia', p.entry_date
$de$,
$para$                 'dia', p.entry_date,
                 'origem', p.origem,
                 'forma', CASE WHEN p.origem = 'manual' THEN p.payment_method END,
                 'categoria_id', p.category_id,
                 'quem', CASE WHEN p.origem = 'manual' THEN
                   (SELECT nullif(btrim(q.full_name), '') FROM public.profiles q WHERE q.id = p.created_by) END,
                 'caixa', CASE WHEN p.origem = 'manual' THEN
                   (SELECT s.status FROM public.cash_movements m JOIN public.cash_register_sessions s ON s.id = m.session_id
                     WHERE m.lancamento_id = p.id) END
$para$);

-- a assinatura muda (parâmetro com padrão): quem chama só com a loja continua recebendo o mês corrente
SELECT pg_temp.trocar('public.brizu_financeiro_do_mes(uuid)', '(_shop_id uuid)', '(_shop_id uuid, _mes date DEFAULT NULL)');
DROP FUNCTION public.brizu_financeiro_do_mes(uuid);
SELECT pg_temp.trocar('public.brizu_financeiro_do_mes(uuid, date)',
$de$date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone)$de$,
$para$date_trunc('month', coalesce(_mes::timestamp, statement_timestamp() AT TIME ZONE s.timezone))$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_do_mes(uuid, date)',
$de$    FROM public.shops s WHERE s.id = _shop_id;
$de$,
$para$    FROM public.shops s WHERE s.id = _shop_id;
  -- a tela mostra até 24 meses para trás, e mês que ainda não começou não tem livro
  IF _mes IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.shops AS s
         CROSS JOIN LATERAL (SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AS atual) AS m
        WHERE s.id = _shop_id AND v_mes BETWEEN (m.atual - interval '24 months')::date AND m.atual::date) THEN
    RAISE EXCEPTION 'MES_FORA_DO_LIMITE' USING ERRCODE = '22023';
  END IF;
$para$);
COMMENT ON FUNCTION public.brizu_financeiro_do_mes(uuid, date) IS
  'Receitas, despesas, devoluções e total por categoria do mês de _mes (nulo = o corrente no relógio da loja; até 24 meses para trás). Só dona e sócia (brizu_dona_da_loja).';
REVOKE ALL ON FUNCTION public.brizu_financeiro_do_mes(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_financeiro_do_mes(uuid, date) TO authenticated, service_role;

CREATE FUNCTION public.brizu_lancamentos_mudados(_shop_id uuid, _antes_de timestamp with time zone DEFAULT NULL, _antes_id uuid DEFAULT NULL)
    RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'cancelado', x.motivo = 'lancamento_cancelado', 'tipo', x.tipo, 'explicacao', x.explicacao,
             'quando', x.feito_em, 'quem', nullif(btrim(p.full_name), ''),
             'antes', jsonb_build_object('centavos', x.valor_antes_cents, 'dia', x.dia_antes, 'forma', x.forma_antes,
                                         'categoria', a.name, 'descricao', x.descricao_antes),
             'depois', CASE WHEN x.motivo = 'lancamento_corrigido' THEN
               jsonb_build_object('centavos', x.valor_depois_cents, 'dia', x.dia_depois, 'forma', x.forma_depois,
                                  'categoria', d.name, 'descricao', x.descricao_depois) END
           ) ORDER BY x.feito_em DESC, x.id DESC), '[]'::jsonb)
      FROM (SELECT h.* FROM public.brizu_historico_do_livro AS h
             WHERE h.shop_id = _shop_id AND h.motivo IN ('lancamento_corrigido', 'lancamento_cancelado')
               AND (_antes_de IS NULL OR (h.feito_em, h.id) < (_antes_de, _antes_id))
             ORDER BY h.feito_em DESC, h.id DESC LIMIT 50) AS x
      LEFT JOIN public.profiles AS p ON p.id = x.feito_por
      LEFT JOIN public.finance_categories AS a ON a.id = x.categoria_antes_id AND a.shop_id = x.shop_id
      LEFT JOIN public.finance_categories AS d ON d.id = x.categoria_depois_id AND d.shop_id = x.shop_id
  );
END;
$$;
COMMENT ON FUNCTION public.brizu_lancamentos_mudados(uuid, timestamp with time zone, uuid) IS
  'Lançamentos manuais corrigidos e cancelados, do mais novo ao mais antigo, 50 por vez: antes, depois, quem, quando e o motivo. Dona e sócia (brizu_dona_da_loja).';
REVOKE ALL ON FUNCTION public.brizu_lancamentos_mudados(uuid, timestamp with time zone, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_lancamentos_mudados(uuid, timestamp with time zone, uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
