-- Mais de uma forma de pagamento na mesma comanda (PLANO-BRIZU, item 1.205).
--   - a receita continua UMA por comanda. Com duas formas ou mais, payment_method vira 'varias' e o valor de cada uma fica
--     em private.brizu_formas_da_comanda. Uma forma só: nada muda, nem para as comandas antigas;
--   - as formas somam exatamente o que falta: total com desconto e cupom, menos o pago online. Diferente, nada é gravado;
--   - a gaveta soma só a parte em dinheiro;
--   - forma errada: quem fecha comanda troca só a forma, com registro, enquanto o caixa da venda está aberto (sem caixa, no
--     mesmo dia do estabelecimento);
--   - devolver por uma forma mais do que entrou por ela: o banco avisa antes, e só segue com a confirmação.
-- As formas chegam como objeto: {"cash": 6000, "pix": 4000}, em centavos.
-- Desfazer: docs/deploy/rollback/20261124003465-desfaz-formas-da-comanda.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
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

-- 1) onde ficam as partes, e quem corrigiu o quê
ALTER TABLE public.comandas DROP CONSTRAINT comandas_payment_method_check;
ALTER TABLE public.comandas ADD CONSTRAINT comandas_payment_method_check
  CHECK (payment_method = ANY (ARRAY['cash'::text, 'pix'::text, 'credit'::text, 'debit'::text, 'other'::text, 'online'::text, 'varias'::text]));

-- IF NOT EXISTS: o rollback deixa as tabelas quando elas já têm linhas
CREATE TABLE IF NOT EXISTS private.brizu_formas_da_comanda (
  comanda_id uuid NOT NULL REFERENCES public.comandas (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- 'vale' é do vale-presente (item 1.235): a tabela aceita, e private.brizu_soma_das_formas recusa até ele existir
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'credit', 'debit', 'other', 'vale')),
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  PRIMARY KEY (comanda_id, forma)
);
CREATE INDEX IF NOT EXISTS brizu_formas_da_comanda_loja_idx ON private.brizu_formas_da_comanda (shop_id);
ALTER TABLE private.brizu_formas_da_comanda ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_formas_da_comanda FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_formas_da_comanda IS
  'Quanto entrou por cada forma, só nas comandas fechadas com payment_method = varias. A soma é o total menos a parte online. Gravam dz23_close_comanda e brizu_corrigir_formas.';

CREATE TABLE IF NOT EXISTS private.brizu_correcoes_de_forma (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  comanda_id uuid NOT NULL REFERENCES public.comandas (id) ON DELETE CASCADE,
  antes jsonb NOT NULL,
  depois jsonb NOT NULL,
  feita_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  feita_em timestamp with time zone NOT NULL DEFAULT now(),
  -- a comanda fechada só aceita trocar a forma na transação que gravou esta linha
  transacao xid8 NOT NULL DEFAULT pg_current_xact_id()
);
CREATE INDEX IF NOT EXISTS brizu_correcoes_de_forma_comanda_idx ON private.brizu_correcoes_de_forma (comanda_id);
CREATE INDEX IF NOT EXISTS brizu_correcoes_de_forma_loja_idx ON private.brizu_correcoes_de_forma (shop_id);
ALTER TABLE private.brizu_correcoes_de_forma ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_correcoes_de_forma FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_correcoes_de_forma IS
  'Quem trocou a forma de pagamento de uma comanda fechada, quando, e o que era antes. A dona e a sócia leem por brizu_devolucoes_da_comanda.';

-- 2) as contas
CREATE FUNCTION private.brizu_soma_das_formas(_formas jsonb) RETURNS bigint
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p record;
  v_soma bigint := 0;
BEGIN
  IF _formas IS NULL OR jsonb_typeof(_formas) <> 'object' THEN
    RETURN NULL;
  END IF;
  FOR p IN SELECT x.key, x.value::text AS valor FROM jsonb_each(_formas) AS x LOOP
    IF p.key NOT IN ('cash', 'pix', 'credit', 'debit', 'other') OR p.valor !~ '^[1-9][0-9]{0,8}$' THEN
      RETURN NULL;
    END IF;
    v_soma := v_soma + p.valor::bigint;
  END LOOP;
  RETURN nullif(v_soma, 0);
END;
$$;
COMMENT ON FUNCTION private.brizu_soma_das_formas(jsonb) IS
  'A soma, em centavos, de {"cash": 6000, "pix": 4000}. NULL quando há forma desconhecida, valor que não é inteiro positivo, ou nenhuma forma.';
REVOKE ALL ON FUNCTION private.brizu_soma_das_formas(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- 'varias' com duas ou mais; com uma, a própria
CREATE FUNCTION private.brizu_nome_das_formas(_formas jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE WHEN count(*) > 1 THEN 'varias' ELSE min(k) END FROM jsonb_object_keys(_formas) AS k
$$;
REVOKE ALL ON FUNCTION private.brizu_nome_das_formas(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_formas_da_receita(_receita_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN f.payment_method = 'varias' THEN coalesce((
             SELECT jsonb_object_agg(p.forma, p.valor_cents)
               FROM private.brizu_formas_da_comanda AS p WHERE p.comanda_id = f.comanda_id), '{}'::jsonb)
           WHEN f.amount_cents > f.pago_online_cents THEN
             jsonb_build_object(coalesce(f.payment_method, 'other'), f.amount_cents - f.pago_online_cents)
           ELSE '{}'::jsonb
         END
    FROM public.finance_entries AS f
   WHERE f.id = _receita_id AND f.kind = 'income'
$$;
COMMENT ON FUNCTION private.brizu_formas_da_receita(uuid) IS
  'Quanto desta receita entrou no estabelecimento por cada forma, sem a parte online.';
REVOKE ALL ON FUNCTION private.brizu_formas_da_receita(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_devolvido_pela_forma(_receita_id uuid, _forma text) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(d.amount_cents), 0)
    FROM public.finance_entries AS d
   WHERE d.devolve_receita_id = _receita_id AND d.external_ref LIKE 'devolucao:%' AND d.payment_method = _forma
$$;
REVOKE ALL ON FUNCTION private.brizu_devolvido_pela_forma(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- 3) a gaveta: das comandas com mais de uma forma, só a parte em dinheiro. Aqui e no relatório, o trecho pode já estar no
--    lugar: o rollback o deixa quando há comanda com mais de uma forma
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$                                  WHEN 'income' THEN (e.amount_cents - e.pago_online_cents)::bigint$de$,
$para$                                  WHEN 'income' THEN CASE e.payment_method
                                    WHEN 'cash' THEN (e.amount_cents - e.pago_online_cents)::bigint
                                    ELSE coalesce((SELECT p.valor_cents FROM private.brizu_formas_da_comanda AS p
                                                    WHERE p.comanda_id = e.comanda_id AND p.forma = 'cash'), 0)::bigint
                                  END$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$p.forma = 'cash'$m$) = 0;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$                        AND e.payment_method = 'cash'), 0)$de$,
$para$                        AND (e.payment_method = 'cash' OR (e.payment_method = 'varias' AND e.kind = 'income'))), 0)$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$e.payment_method = 'varias'$m$) = 0;

-- 4) o relatório por forma
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$                     WHERE c.payment_method IS DISTINCT FROM 'online'
$de$,
$para$                     WHERE c.payment_method IS DISTINCT FROM 'online' AND c.payment_method IS DISTINCT FROM 'varias'
                    UNION ALL
                    SELECT p.forma, p.valor_cents FROM private.brizu_formas_da_comanda AS p
                     WHERE p.comanda_id = c.id AND c.payment_method = 'varias'
$para$)
 WHERE strpos(pg_get_functiondef('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)'::regprocedure), $m$private.brizu_formas_da_comanda$m$) = 0;

-- 5) fechar. Primeiro a assinatura nova, com o corpo em vigor; a antiga sai, senão a chamada fica ambígua. A tela aberta
--    desde antes não manda _formas e continua fechando com uma forma
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer)',
  '_pago_online_esperado integer DEFAULT NULL::integer)',
  '_pago_online_esperado integer DEFAULT NULL::integer, _formas jsonb DEFAULT NULL::jsonb)');
DROP FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer);

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  v_forma text := _payment_method;
$de$,
$para$  v_forma text := _payment_method;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  -- a ordem das travas é sempre atendimento e depois comanda$de$,
$para$  IF _formas IS NOT NULL THEN
    IF _payment_method IS NOT NULL OR v_soma IS NULL THEN
      RETURN QUERY
        SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida', 0, 0;
      RETURN;
    END IF;
    v_forma := private.brizu_nome_das_formas(_formas);
  END IF;

  -- a ordem das travas é sempre atendimento e depois comanda$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
  'IF _payment_method IS NULL AND v_saldo_online = 0 THEN',
  'IF _payment_method IS NULL AND _formas IS NULL AND v_saldo_online = 0 THEN');
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  v_online := least(v_saldo_online, v_total);
$de$,
$para$  v_online := least(v_saldo_online, v_total);
  -- vale-presente (item 1.235): é uma forma a mais nesta soma, com a baixa do saldo na mesma transação
  -- um erro, e não uma recusa: desfaz tudo, inclusive o resgate do cupom. O detalhe leva a conta certa para a tela
  IF _formas IS NOT NULL AND v_soma <> v_total - v_online THEN
    RAISE EXCEPTION 'formas_nao_somam' USING ERRCODE = '22023',
      DETAIL = jsonb_build_object('total_cents', v_total, 'desconto_cents', v_discount, 'online_cents', v_online,
                                  'falta_cents', v_total - v_online, 'cupom_erro', v_coupon_err)::text;
  END IF;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
  'ELSIF _payment_method IS NULL AND v_total > 0 THEN',
  'ELSIF _payment_method IS NULL AND _formas IS NULL AND v_total > 0 THEN');
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$' (' || v_forma || ')',
             payment_method = v_forma,$de$,
$para$' (' || (CASE v_forma WHEN 'varias' THEN 'mais de uma forma' ELSE v_forma END) || ')',
             payment_method = v_forma,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$' (' || v_forma || ')',
         v_forma, v_dia,$de$,
$para$' (' || (CASE v_forma WHEN 'varias' THEN 'mais de uma forma' ELSE v_forma END) || ')',
         v_forma, v_dia,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$    v_cash := v_session IS NOT NULL;
$de$,
$para$    IF v_forma = 'varias' THEN
      INSERT INTO private.brizu_formas_da_comanda (comanda_id, shop_id, forma, valor_cents)
      SELECT _comanda_id, _shop_id, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
    END IF;
    -- comissão sobre produto (item 1.226): entra aqui, com a receita já gravada em v_lancamento

    v_cash := v_session IS NOT NULL;
$para$);
COMMENT ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) IS
  'Fecha a comanda e grava UMA receita (comanda_id e, com serviço, appointment_id), com a parte paga online em pago_online_cents. Com _formas, a soma tem de dar o que falta (formas_nao_somam). Recusa pago_online_mudou quando o valor não é o que a tela mostrou.';
REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) TO authenticated, service_role;

-- 6) corrigir só a forma
SELECT pg_temp.trocar('private.brizu_comanda_fechada_imutavel()',
$de$    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
$de$,
$para$    OR (NEW.payment_method IS DISTINCT FROM OLD.payment_method
        AND NOT EXISTS (SELECT 1 FROM private.brizu_correcoes_de_forma AS x
                         WHERE x.comanda_id = OLD.id AND x.transacao = pg_current_xact_id() AND x.feita_em = now()))
$para$);

-- NULL = ainda dá para corrigir; senão, o motivo. A mesma regra na tela e na função que corrige
CREATE FUNCTION private.brizu_por_que_nao_corrige(_comanda_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN c.status <> 'closed' THEN 'COMANDA_NAO_FECHADA'
           WHEN f.id IS NULL THEN 'SEM_RECEITA'
           WHEN f.amount_cents <= f.pago_online_cents THEN 'TUDO_ONLINE'
           WHEN EXISTS (SELECT 1 FROM public.finance_entries AS d
                         WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'devolucao:%') THEN 'TEM_DEVOLUCAO'
           WHEN f.cash_session_id IS NOT NULL THEN (
             SELECT CASE WHEN s.status <> 'open' THEN 'CAIXA_FECHADO' END
               FROM public.cash_register_sessions AS s WHERE s.id = f.cash_session_id)
           WHEN private.brizu_dia_da_loja(c.shop_id, c.closed_at)
                IS DISTINCT FROM private.brizu_dia_da_loja(c.shop_id, clock_timestamp()) THEN 'OUTRO_DIA'
         END
    FROM public.comandas AS c
    LEFT JOIN public.finance_entries AS f ON f.comanda_id = c.id AND f.kind = 'income'
   WHERE c.id = _comanda_id
$$;
REVOKE ALL ON FUNCTION private.brizu_por_que_nao_corrige(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_corrigir_formas(_comanda_id uuid, _formas jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  c public.comandas%ROWTYPE;
  l public.finance_entries%ROWTYPE;
  v_nao text;
  v_antes jsonb;
  v_forma text;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
BEGIN
  -- antes de travar. Comanda que não existe e comanda de outro estabelecimento respondem igual
  SELECT k.* INTO c FROM public.comandas AS k WHERE k.id = _comanda_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_staff(c.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- a mesma regra de fechar (20261124003458): plano só vencido corrige, suspenso não
  IF private.brizu_pode_encerrar(c.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_soma IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;

  -- a mesma ordem da devolução no balcão: comanda, receita, sessão. O caixa que fecha ao mesmo tempo espera, ou esta espera
  PERFORM 1 FROM public.comandas AS k WHERE k.id = c.id FOR NO KEY UPDATE;
  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.comanda_id = c.id AND f.kind = 'income' FOR UPDATE;
  PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = l.cash_session_id FOR UPDATE;
  v_nao := private.brizu_por_que_nao_corrige(c.id);
  IF v_nao IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_nao);
  END IF;
  IF v_soma <> l.amount_cents - l.pago_online_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMA_DIFERENTE', 'falta_cents', l.amount_cents - l.pago_online_cents);
  END IF;
  v_antes := private.brizu_formas_da_receita(l.id);
  -- o mesmo pedido de novo (clique duplo, resposta perdida): nada muda nem ganha registro
  IF v_antes = _formas THEN
    RETURN jsonb_build_object('ok', true, 'repetida', true);
  END IF;

  INSERT INTO private.brizu_correcoes_de_forma (shop_id, comanda_id, antes, depois, feita_por)
  VALUES (c.shop_id, c.id, v_antes, _formas, auth.uid());
  v_forma := private.brizu_nome_das_formas(_formas);
  DELETE FROM private.brizu_formas_da_comanda AS p WHERE p.comanda_id = c.id;
  IF v_forma = 'varias' THEN
    INSERT INTO private.brizu_formas_da_comanda (comanda_id, shop_id, forma, valor_cents)
    SELECT c.id, c.shop_id, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
  END IF;
  UPDATE public.finance_entries AS f
     SET payment_method = v_forma,
         description = 'Comanda ' || left(c.id::text, 8) || ' ('
                       || (CASE v_forma WHEN 'varias' THEN 'mais de uma forma' ELSE v_forma END) || ')'
   WHERE f.id = l.id;
  UPDATE public.comandas AS k SET payment_method = v_forma, updated_at = clock_timestamp() WHERE k.id = c.id;
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_corrigir_formas(uuid, jsonb) IS
  'Troca só a forma de pagamento de uma comanda fechada, com registro de quem e quando. Equipe (is_shop_staff), enquanto o caixa da venda está aberto; venda sem caixa, no mesmo dia do estabelecimento.';
REVOKE ALL ON FUNCTION public.brizu_corrigir_formas(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_corrigir_formas(uuid, jsonb) TO authenticated;

-- 7) devolver por forma: mais do que ainda resta naquela forma pede confirmação
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid)',
  '_chave uuid)', '_chave uuid, _ciente boolean)');
DROP FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$  v_saldo integer;
$de$,
$para$  v_saldo integer;
  v_resta bigint;
$para$);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$  IF _forma = 'cash' THEN
$de$,
$para$  v_resta := greatest(coalesce((private.brizu_formas_da_receita(l.id) ->> _forma)::bigint, 0)
                      - private.brizu_devolvido_pela_forma(l.id, _forma), 0);
  IF _valor_cents > v_resta AND _ciente IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_DIFERENTE', 'resta_cents', v_resta);
  END IF;

  IF _forma = 'cash' THEN
$para$);
COMMENT ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean) IS
  'Lança a devolução de balcão de uma receita do livro. NÃO confere papel: quem chama confere quem pede e a loja, e já segura a comanda. _chave identifica o pedido. Sem _ciente, recusa mais do que resta naquela forma (FORMA_DIFERENTE).';
REVOKE ALL ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid)',
  '_chave uuid)', '_chave uuid, _ciente boolean DEFAULT false)');
DROP FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid);
SELECT pg_temp.trocar('public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean)',
  '_motivo, _chave);', '_motivo, _chave, _ciente);');
COMMENT ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean) IS
  'Devolve ao cliente o que ele pagou no balcão, com rastro. Dona e sócia. Por uma forma em que não entrou tanto, responde FORMA_DIFERENTE e só segue com _ciente.';
REVOKE ALL ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean) TO authenticated;

-- 8) o que a comanda mostra: as formas para quem já a lê; quanto resta em cada uma e as correções, só para quem devolve
SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'devolucoes', coalesce(($de$,
$para$    'formas', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'forma', x.key, 'valor_cents', x.value::text::integer,
                 'resta_cents', CASE WHEN v_devolve THEN
                   greatest(x.value::text::bigint - private.brizu_devolvido_pela_forma(f.id, x.key), 0) END)
               ORDER BY x.key)
          FROM public.finance_entries AS f
         CROSS JOIN LATERAL jsonb_each(private.brizu_formas_da_receita(f.id)) AS x
         WHERE f.comanda_id = c.id AND f.kind = 'income'), '[]'::jsonb),
    'nao_corrige', private.brizu_por_que_nao_corrige(c.id),
    'correcoes', CASE WHEN v_devolve THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'antes', x.antes, 'depois', x.depois, 'feita_em', x.feita_em, 'feita_por', nullif(btrim(p.full_name), ''))
               ORDER BY x.feita_em, x.id)
          FROM private.brizu_correcoes_de_forma AS x
          LEFT JOIN public.profiles AS p ON p.id = x.feita_por
         WHERE x.comanda_id = c.id), '[]'::jsonb) END,
    'devolucoes', coalesce(($para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
