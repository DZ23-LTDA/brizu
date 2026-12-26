-- Devolver ao cliente o que ele pagou no balcão (PLANO-BRIZU, 3161).
--   - a dona ou a sócia devolve pela comanda fechada: sai uma despesa que aponta para a receita (devolve_receita_id, da
--     20261124003156), no dia da devolução; o dia da venda não muda;
--   - o limite é o da RECEITA gravada, menos a parte online (essa volta pela Stripe) e o que já foi devolvido;
--   - em dinheiro, só com o caixa aberto: a saída entra na sessão e o esperado da gaveta cai. Não confere nem revela
--     quanto há na gaveta, como a sangria;
--   - desfazer: em dinheiro, com a MESMA sessão aberta; nas outras formas, no mesmo dia do estabelecimento;
--   - enquanto houver devolução de balcão, a receita não sai do livro nem muda de valor: a 003156 levaria a saída
--     junto, e o esperado da gaveta subiria sem o dinheiro voltar.
-- Pagamento LOCAL (customer_payments) não existe no app: nada aqui trata dele.
-- Desfazer: docs/deploy/rollback/20261124003161-desfaz-devolver-no-balcao.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.brizu_historico_do_livro DROP CONSTRAINT brizu_historico_do_livro_motivo_check;
ALTER TABLE public.brizu_historico_do_livro ADD CONSTRAINT brizu_historico_do_livro_motivo_check
  CHECK (motivo IN ('comanda_assumiu', 'desconto_total', 'comanda_refez_devolucao', 'receita_saiu',
                    'devolucao_desfeita', 'retido_desfeito', 'retido_corrigido', 'devolucao_de_balcao_desfeita'));

-- 1) quem devolveu, por quê, quem desfez e quando. O dinheiro está em finance_entries; aqui fica o rastro, que
--    continua depois de desfeita. IF NOT EXISTS: o rollback deixa a tabela quando ela já tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_devolucoes_de_balcao (
  -- a chave do pedido: repetir o clique não devolve de novo
  id uuid PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  comanda_id uuid REFERENCES public.comandas (id) ON DELETE SET NULL,
  -- sem FK: desfeita, o lançamento sai do livro e o rastro fica
  receita_id uuid NOT NULL,
  lancamento_id uuid NOT NULL,
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  -- texto livre: some quando a ficha do cliente é anonimizada
  motivo text CHECK (length(motivo) <= 200),
  sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  feita_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  feita_em timestamp with time zone NOT NULL,
  desfeita_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  desfeita_em timestamp with time zone
);
CREATE INDEX IF NOT EXISTS brizu_devolucoes_de_balcao_comanda_idx ON private.brizu_devolucoes_de_balcao (comanda_id);
CREATE INDEX IF NOT EXISTS brizu_devolucoes_de_balcao_loja_idx ON private.brizu_devolucoes_de_balcao (shop_id);
ALTER TABLE private.brizu_devolucoes_de_balcao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_devolucoes_de_balcao FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_devolucoes_de_balcao IS
  'Devoluções feitas no balcão: quem, por quê, quem desfez e quando. Só as funções do banco leem e gravam; a tela lê por brizu_devolucoes_da_comanda.';

CREATE OR REPLACE FUNCTION private.brizu_motivo_da_devolucao_some() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  UPDATE private.brizu_devolucoes_de_balcao AS d SET motivo = NULL
    FROM public.comandas AS c
   WHERE c.id = d.comanda_id AND c.client_id = NEW.id AND d.motivo IS NOT NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_motivo_da_devolucao_some() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER brizu_motivo_da_devolucao_some
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_motivo_da_devolucao_some();

-- 2) as contas
CREATE FUNCTION private.brizu_devolvivel_no_balcao(_receita_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT (f.amount_cents - f.pago_online_cents
          - (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries AS d
              WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'devolucao:%'))::integer
    FROM public.finance_entries AS f
   WHERE f.id = _receita_id AND f.kind = 'income'
$$;
COMMENT ON FUNCTION private.brizu_devolvivel_no_balcao(uuid) IS
  'Quanto ainda se pode devolver no balcão desta receita: o lançado, menos a parte online, menos o já devolvido no balcão.';
REVOKE ALL ON FUNCTION private.brizu_devolvivel_no_balcao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- NULL = ainda dá para desfazer; senão, o motivo. A mesma regra na tela e na função que desfaz
CREATE FUNCTION private.brizu_por_que_nao_desfaz(_devolucao_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN d.desfeita_em IS NOT NULL THEN 'JA_DESFEITA'
           WHEN d.forma = 'cash' AND s.status IS DISTINCT FROM 'open' THEN 'CAIXA_FECHADO'
           WHEN d.forma <> 'cash' AND private.brizu_dia_da_loja(d.shop_id, d.feita_em)
                <> private.brizu_dia_da_loja(d.shop_id, statement_timestamp()) THEN 'OUTRO_DIA'
         END
    FROM private.brizu_devolucoes_de_balcao AS d
    LEFT JOIN public.cash_register_sessions AS s ON s.id = d.sessao_id
   WHERE d.id = _devolucao_id
$$;
REVOKE ALL ON FUNCTION private.brizu_por_que_nao_desfaz(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3) devolver de uma receita. Serve a qualquer receita do livro: quem chama confere o papel e a loja, e segura antes
--    a comanda (se houver). Travas: receita e depois a sessão do caixa, como no fechamento da comanda
CREATE FUNCTION private.brizu_devolver_da_receita(_receita_id uuid, _valor_cents integer, _forma text, _motivo text, _chave uuid)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  l public.finance_entries%ROWTYPE;
  d private.brizu_devolucoes_de_balcao%ROWTYPE;
  v_motivo text := btrim(_motivo);
  v_saldo integer;
  v_sessao uuid;
  v_id uuid;
  v_agora timestamptz;
BEGIN
  IF _chave IS NULL THEN
    RAISE EXCEPTION 'chave_obrigatoria' USING ERRCODE = '22023';
  END IF;
  IF _valor_cents IS NULL OR _valor_cents <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) NOT BETWEEN 3 AND 200 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_INVALIDO');
  END IF;

  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.id = _receita_id AND f.kind = 'income' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_RECEITA');
  END IF;

  -- o mesmo pedido de novo (clique duplo, resposta perdida): nada sai duas vezes
  SELECT x.* INTO d FROM private.brizu_devolucoes_de_balcao AS x WHERE x.id = _chave;
  IF FOUND THEN
    IF (d.receita_id, d.valor_cents, d.forma, d.motivo) IS DISTINCT FROM (l.id, _valor_cents, _forma, v_motivo) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CHAVE_DE_OUTRO_PEDIDO');
    END IF;
    IF d.desfeita_em IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'JA_DESFEITA');
    END IF;
    RETURN jsonb_build_object('ok', true, 'id', d.id, 'repetida', true);
  END IF;

  v_saldo := private.brizu_devolvivel_no_balcao(l.id);
  IF _valor_cents > v_saldo THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACIMA_DO_SALDO', 'saldo_cents', v_saldo);
  END IF;

  IF _forma = 'cash' THEN
    -- fechando ao mesmo tempo, esta linha espera e a sessão já fechada sai do resultado
    SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s
     WHERE s.shop_id = l.shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;

  v_agora := clock_timestamp();
  INSERT INTO public.finance_entries
    (shop_id, cash_session_id, category_id, kind, amount_cents, payment_method, description, entry_date, created_by,
     external_ref, devolve_receita_id)
  VALUES
    (l.shop_id, v_sessao, private.brizu_categoria_do_livro(l.shop_id, 'Devoluções', 'expense', '#f97316'), 'expense',
     _valor_cents, _forma, 'Devolução ao cliente no balcão', private.brizu_dia_da_loja(l.shop_id, v_agora), auth.uid(),
     'devolucao:' || _chave, l.id)
  RETURNING id INTO v_id;
  INSERT INTO private.brizu_devolucoes_de_balcao
    (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, motivo, sessao_id, feita_por, feita_em)
  VALUES
    (_chave, l.shop_id, l.comanda_id, l.id, v_id, _valor_cents, _forma, v_motivo, v_sessao, auth.uid(), v_agora);
  RETURN jsonb_build_object('ok', true, 'id', _chave, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid) IS
  'Lança a devolução de balcão de uma receita do livro. NÃO confere papel: quem chama confere quem pede e a loja, e já segura a comanda. _chave identifica o pedido.';
REVOKE ALL ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_devolver_no_balcao(_comanda_id uuid, _valor_cents integer, _forma text, _motivo text, _chave uuid)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  c public.comandas%ROWTYPE;
  v_receita uuid;
BEGIN
  -- antes de travar: quem não pode devolver não segura a comanda de ninguém. Comanda que não existe e comanda de
  -- outra loja respondem igual
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(c.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(c.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id FOR NO KEY UPDATE;
  IF c.status IS DISTINCT FROM 'closed' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'COMANDA_NAO_FECHADA');
  END IF;
  SELECT f.id INTO v_receita FROM public.finance_entries AS f WHERE f.comanda_id = c.id AND f.kind = 'income';
  RETURN private.brizu_devolver_da_receita(v_receita, _valor_cents, _forma, _motivo, _chave);
END;
$$;
COMMENT ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) IS
  'Devolve ao cliente o que ele pagou no balcão numa comanda fechada. Dona e sócia (brizu_dona_da_loja). Em dinheiro, exige caixa aberto.';
REVOKE ALL ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) TO authenticated;

-- 4) desfazer. As mesmas travas, na mesma ordem: comanda, receita, sessão
CREATE FUNCTION public.brizu_desfazer_devolucao(_devolucao_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  d private.brizu_devolucoes_de_balcao%ROWTYPE;
  v_nao text;
BEGIN
  SELECT x.* INTO d FROM private.brizu_devolucoes_de_balcao AS x WHERE x.id = _devolucao_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(d.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(d.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.finance_entries AS f WHERE f.id = d.receita_id FOR UPDATE;
  PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = d.sessao_id FOR UPDATE;
  -- lido depois das travas: quem espera outro desfazer ou o fechamento do caixa vê o resultado deles
  v_nao := private.brizu_por_que_nao_desfaz(d.id);
  IF v_nao IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_nao);
  END IF;
  PERFORM private.brizu_tirar_do_livro(d.lancamento_id, NULL, d.comanda_id, 0, 'devolucao_de_balcao_desfeita');
  UPDATE private.brizu_devolucoes_de_balcao AS x
     SET desfeita_por = auth.uid(), desfeita_em = clock_timestamp()
   WHERE x.id = d.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_desfazer_devolucao(uuid) IS
  'Desfaz uma devolução de balcão, com rastro. Dona e sócia. Em dinheiro, com a mesma sessão de caixa aberta; nas outras formas, no mesmo dia do estabelecimento.';
REVOKE ALL ON FUNCTION public.brizu_desfazer_devolucao(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_devolucao(uuid) TO authenticated;

-- 5) o que a comanda mostra. Lê quem já lê a comanda (as duas políticas da 20261124002210); o saldo, só quem devolve
CREATE FUNCTION public.brizu_devolucoes_da_comanda(_comanda_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  c public.comandas%ROWTYPE;
  v_devolve boolean;
BEGIN
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id;
  IF NOT FOUND OR auth.uid() IS NULL
     OR (public.is_shop_manager(c.shop_id, auth.uid())
         OR (public.is_shop_staff(c.shop_id, auth.uid())
             AND (c.status = 'open'
                  OR (c.closed_at >= public.brizu_inicio_do_dia_da_loja(c.shop_id)
                      AND c.closed_at <= statement_timestamp())))) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_devolve := public.brizu_dona_da_loja(c.shop_id, auth.uid()) IS TRUE;
  RETURN jsonb_build_object(
    'pode_devolver', v_devolve,
    'saldo_cents', CASE WHEN v_devolve AND c.status = 'closed' THEN coalesce((
        SELECT private.brizu_devolvivel_no_balcao(f.id) FROM public.finance_entries AS f
         WHERE f.comanda_id = c.id AND f.kind = 'income'), 0) END,
    'devolucoes', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', d.id, 'valor_cents', d.valor_cents, 'forma', d.forma, 'motivo', d.motivo,
                 'feita_em', d.feita_em, 'feita_por', nullif(btrim(p.full_name), ''),
                 'desfeita_em', d.desfeita_em, 'desfeita_por', nullif(btrim(q.full_name), ''),
                 'nao_desfaz', private.brizu_por_que_nao_desfaz(d.id))
               ORDER BY d.feita_em, d.id)
          FROM private.brizu_devolucoes_de_balcao AS d
          LEFT JOIN public.profiles AS p ON p.id = d.feita_por
          LEFT JOIN public.profiles AS q ON q.id = d.desfeita_por
         WHERE d.comanda_id = c.id), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_devolucoes_da_comanda(uuid) IS
  'As devoluções de balcão de uma comanda, inclusive as desfeitas, para quem já lê a comanda (gestão; recepção, só aberta ou fechada hoje). O saldo a devolver só vai para a dona e a sócia.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_da_comanda(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_da_comanda(uuid) TO authenticated;

-- 6) com devolução de balcão, a receita não sai do livro nem muda de valor. A comanda fechada já não reabre, não
--    cancela e não muda (private.brizu_comanda_fechada_imutavel); faltava o livro. O nome vem antes de
--    brizu_devolucoes_saem_*: a recusa tem de chegar antes de a 003156 levar a devolução junto. Apagar a loja inteira
--    continua passando: receita e devolução saem no mesmo comando, e não sobra devolução para achar aqui
CREATE OR REPLACE FUNCTION private.brizu_receita_devolvida_nao_muda() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.finance_entries AS d
              WHERE d.devolve_receita_id = OLD.id AND d.external_ref LIKE 'devolucao:%') THEN
    RAISE EXCEPTION 'receita_com_devolucao_de_balcao' USING ERRCODE = '55000',
      DETAIL = 'Esta venda tem devolução ao cliente feita no balcão.',
      HINT = 'Desfaça a devolução na comanda antes de mudar a venda.';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_receita_devolvida_nao_muda() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER brizu_a_receita_devolvida_nao_muda
  AFTER UPDATE OF kind, amount_cents, pago_online_cents, comanda_id ON public.finance_entries
  FOR EACH ROW WHEN (OLD.kind = 'income'
    AND (OLD.kind, OLD.amount_cents, OLD.pago_online_cents, OLD.comanda_id)
        IS DISTINCT FROM (NEW.kind, NEW.amount_cents, NEW.pago_online_cents, NEW.comanda_id))
  EXECUTE FUNCTION private.brizu_receita_devolvida_nao_muda();
CREATE OR REPLACE TRIGGER brizu_a_receita_devolvida_nao_sai
  AFTER DELETE ON public.finance_entries
  FOR EACH ROW WHEN (OLD.kind = 'income')
  EXECUTE FUNCTION private.brizu_receita_devolvida_nao_muda();

-- 7) para a Sofia dizer o que foi devolvido ao lado do faturamento
CREATE FUNCTION public.brizu_sofia_devolvido(_shop_id uuid, _desde timestamp with time zone) RETURNS bigint
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'financeiro: restrito ao dono da loja' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(sum(f.amount_cents), 0) FROM public.finance_entries AS f
           WHERE f.shop_id = _shop_id AND f.devolve_receita_id IS NOT NULL
             AND f.entry_date BETWEEN private.brizu_dia_da_loja(_shop_id, _desde)
                                  AND private.brizu_dia_da_loja(_shop_id, statement_timestamp()));
END;
$$;
COMMENT ON FUNCTION public.brizu_sofia_devolvido(uuid, timestamp with time zone) IS
  'Quanto foi devolvido a clientes (online e balcão) desde a data, em centavos, pelo dia da devolução no estabelecimento. Dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_sofia_devolvido(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_devolvido(uuid, timestamp with time zone) TO authenticated;

COMMIT;
