-- Vender pacote com mais de uma forma de pagamento (PLANO-BRIZU, item 1.236).
--   - a receita continua UMA por venda. Com duas formas ou mais, payment_method vira 'varias' e o valor de cada uma fica em
--     private.brizu_formas_do_pacote, presa à receita: o pacote apagado não leva o dinheiro embora da conta do caixa;
--   - as formas somam exatamente o valor da venda. Diferente, nada é gravado;
--   - a gaveta soma só a parte em dinheiro, e a parte em dinheiro exige caixa aberto;
--   - forma errada: a gestão troca só a forma, com registro, enquanto o caixa da venda está aberto (sem caixa, no mesmo dia do
--     estabelecimento). Dinheiro só entra na conta de um caixa que já estava aberto na hora da venda;
--   - o mesmo pedido com outra divisão não é repetição: recusa, como já fazia com outra forma.
-- As formas chegam como na comanda (003465): {"cash": 6000, "pix": 4000}, em centavos.
-- A tela aberta desde antes não manda _formas e continua vendendo com uma forma.
-- Desfazer: docs/deploy/rollback/20261124003494-desfaz-formas-do-pacote.sql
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

-- 1) onde ficam as partes. IF NOT EXISTS: o rollback deixa a tabela quando ela já tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_formas_do_pacote (
  receita_id uuid NOT NULL REFERENCES public.finance_entries (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  PRIMARY KEY (receita_id, forma)
);
CREATE INDEX IF NOT EXISTS brizu_formas_do_pacote_loja_idx ON private.brizu_formas_do_pacote (shop_id);
ALTER TABLE private.brizu_formas_do_pacote ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_formas_do_pacote FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_formas_do_pacote IS
  'Quanto entrou por cada forma, só nas vendas de pacote com payment_method = varias. A soma é o valor da receita. Grava brizu_vender_pacote.';

CREATE TABLE IF NOT EXISTS private.brizu_correcoes_do_pacote (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  receita_id uuid NOT NULL REFERENCES public.finance_entries (id) ON DELETE CASCADE,
  antes jsonb NOT NULL,
  depois jsonb NOT NULL,
  feita_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  feita_em timestamp with time zone NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS brizu_correcoes_do_pacote_receita_idx ON private.brizu_correcoes_do_pacote (receita_id);
CREATE INDEX IF NOT EXISTS brizu_correcoes_do_pacote_loja_idx ON private.brizu_correcoes_do_pacote (shop_id);
ALTER TABLE private.brizu_correcoes_do_pacote ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_correcoes_do_pacote FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_correcoes_do_pacote IS
  'Quem trocou a forma de pagamento de um pacote vendido, quando, e o que era antes. A dona e a sócia leem por brizu_pagamento_do_pacote.';

-- a conta única de "quanto entrou por cada forma" passa a valer também para o pacote
SELECT pg_temp.trocar('private.brizu_formas_da_receita(uuid)',
$de$ AS p WHERE p.comanda_id = f.comanda_id), '{}'::jsonb)$de$,
$para$ AS p WHERE p.comanda_id = f.comanda_id), (
             SELECT jsonb_object_agg(q.forma, q.valor_cents)
               FROM private.brizu_formas_do_pacote AS q WHERE q.receita_id = f.id), '{}'::jsonb)$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_formas_da_receita(uuid)'::regprocedure), $m$brizu_formas_do_pacote$m$) = 0;

-- 2) a gaveta. É uma parcela à parte, e não uma mudança na das comandas: assim cada rollback desfaz só o seu
CREATE OR REPLACE FUNCTION private.brizu_pacotes_na_gaveta(_session_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(p.valor_cents), 0)::bigint
    FROM public.finance_entries AS e
    JOIN private.brizu_formas_do_pacote AS p ON p.receita_id = e.id AND p.forma = 'cash'
   WHERE e.cash_session_id = _session_id AND e.kind = 'income' AND e.payment_method = 'varias'
$$;
COMMENT ON FUNCTION private.brizu_pacotes_na_gaveta(uuid) IS
  'A parte em dinheiro dos pacotes vendidos com mais de uma forma nesta sessão de caixa. Entra em private.brizu_esperado_do_caixa.';
REVOKE ALL ON FUNCTION private.brizu_pacotes_na_gaveta(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + coalesce((SELECT sum(m.amount_cents)
$de$,
$para$         + private.brizu_pacotes_na_gaveta(s.id)
         + coalesce((SELECT sum(m.amount_cents)
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$brizu_pacotes_na_gaveta$m$) = 0;

-- 3) vender. Primeiro a assinatura nova, com o corpo em vigor; a antiga sai, senão a chamada fica ambígua
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer)',
  '_price_paid_cents integer DEFAULT NULL::integer)',
  '_price_paid_cents integer DEFAULT NULL::integer, _formas jsonb DEFAULT NULL::jsonb)');
DROP FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  v_lancamento uuid;
BEGIN
$de$,
$para$  v_lancamento uuid;
  v_forma text := _payment_method;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
BEGIN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  IF _payment_method IS NULL OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
$de$,
$para$  IF _formas IS NOT NULL AND _payment_method IS NULL AND v_soma IS NOT NULL THEN
    v_forma := private.brizu_nome_das_formas(_formas);
  ELSIF _formas IS NOT NULL OR _payment_method IS NULL OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$                     AND fe.payment_method IS DISTINCT FROM _payment_method) THEN
$de$,
$para$                     AND (fe.payment_method IS DISTINCT FROM v_forma
                          OR (v_forma = 'varias' AND _formas IS DISTINCT FROM (
                                SELECT jsonb_object_agg(p.forma, p.valor_cents)
                                  FROM private.brizu_formas_do_pacote AS p WHERE p.receita_id = fe.id))))
       OR (_formas IS NOT NULL AND v_soma IS DISTINCT FROM v_cp.price_paid_cents) THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  -- dinheiro entra no caixa aberto; sem caixa aberto, a venda em dinheiro não sai
$de$,
$para$  IF _formas IS NOT NULL AND v_soma IS DISTINCT FROM v_preco THEN
    RETURN QUERY SELECT false, 'formas_nao_somam'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  -- dinheiro entra no caixa aberto; sem caixa aberto, a venda em dinheiro não sai
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  IF _payment_method = 'cash' AND v_preco > 0 THEN
$de$,
$para$  IF (v_forma = 'cash' OR (v_forma = 'varias' AND _formas ->> 'cash' IS NOT NULL)) AND v_preco > 0 THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$       _payment_method, private.brizu_dia_da_loja(_shop_id, statement_timestamp()), v_uid, v_cp.id)
    RETURNING id INTO v_lancamento;
$de$,
$para$       v_forma, private.brizu_dia_da_loja(_shop_id, statement_timestamp()), v_uid, v_cp.id)
    RETURNING id INTO v_lancamento;
    IF v_forma = 'varias' THEN
      INSERT INTO private.brizu_formas_do_pacote (receita_id, shop_id, forma, valor_cents)
      SELECT v_lancamento, _shop_id, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
    END IF;
$para$);
COMMENT ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb) IS
  'Vende um pacote e lança a receita na mesma transação (quem vendeu, dia da loja; a parte em dinheiro, só com caixa aberto). Uma forma em _payment_method, ou várias em _formas, somando o valor da venda (formas_nao_somam). Só a gestão (is_shop_manager). O mesmo _pedido_id devolve a venda já feita.';
REVOKE ALL ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb) TO authenticated;

-- 4) ver e corrigir a forma
-- NULL = ainda dá para corrigir; senão, o motivo. A mesma regra na tela e na função que corrige
CREATE FUNCTION private.brizu_por_que_nao_corrige_pacote(_receita_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM public.finance_entries AS d WHERE d.devolve_receita_id = f.id) THEN 'TEM_DEVOLUCAO'
           WHEN f.cash_session_id IS NOT NULL THEN (
             SELECT CASE WHEN s.status <> 'open' THEN 'CAIXA_FECHADO' END
               FROM public.cash_register_sessions AS s WHERE s.id = f.cash_session_id)
           WHEN f.entry_date IS DISTINCT FROM private.brizu_dia_da_loja(f.shop_id, clock_timestamp()) THEN 'OUTRO_DIA'
         END
    FROM public.finance_entries AS f
   WHERE f.id = _receita_id
$$;
REVOKE ALL ON FUNCTION private.brizu_por_que_nao_corrige_pacote(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_pagamento_do_pacote(_client_package_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
  l public.finance_entries%ROWTYPE;
BEGIN
  -- pacote que não existe e pacote de outro estabelecimento respondem igual
  SELECT cp.shop_id INTO v_loja FROM public.client_packages AS cp WHERE cp.id = _client_package_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.client_package_id = _client_package_id AND f.kind = 'income';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('formas', '[]'::jsonb, 'nao_corrige', 'SEM_RECEITA', 'correcoes', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object(
    'formas', (SELECT coalesce(jsonb_agg(jsonb_build_object('forma', x.key, 'valor_cents', x.value) ORDER BY x.key), '[]'::jsonb)
                 FROM jsonb_each(private.brizu_formas_da_receita(l.id)) AS x),
    'nao_corrige', private.brizu_por_que_nao_corrige_pacote(l.id),
    'correcoes', CASE WHEN public.brizu_dona_da_loja(v_loja, auth.uid()) THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'antes', x.antes, 'depois', x.depois, 'feita_em', x.feita_em, 'feita_por', nullif(btrim(p.full_name), ''))
               ORDER BY x.feita_em, x.id)
          FROM private.brizu_correcoes_do_pacote AS x
          LEFT JOIN public.profiles AS p ON p.id = x.feita_por
         WHERE x.receita_id = l.id), '[]'::jsonb) ELSE '[]'::jsonb END);
END;
$$;
COMMENT ON FUNCTION public.brizu_pagamento_do_pacote(uuid) IS
  'Quanto entrou por cada forma num pacote vendido e se ainda dá para corrigir. Só a gestão (is_shop_manager). As correções, só para dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_pagamento_do_pacote(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pagamento_do_pacote(uuid) TO authenticated;

CREATE FUNCTION public.brizu_corrigir_formas_do_pacote(_client_package_id uuid, _formas jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_loja uuid;
  l public.finance_entries%ROWTYPE;
  v_nao text;
  v_antes jsonb;
  v_forma text;
  v_sessao uuid;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
BEGIN
  SELECT cp.shop_id INTO v_loja FROM public.client_packages AS cp WHERE cp.id = _client_package_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- a mesma regra da comanda: plano só vencido corrige, suspenso não
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_soma IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;

  -- receita e depois sessão, como na comanda. O caixa que fecha ao mesmo tempo espera, ou esta espera
  SELECT f.* INTO l FROM public.finance_entries AS f WHERE f.client_package_id = _client_package_id AND f.kind = 'income' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_RECEITA');
  END IF;
  PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = l.cash_session_id FOR UPDATE;
  v_nao := private.brizu_por_que_nao_corrige_pacote(l.id);
  IF v_nao IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_nao);
  END IF;
  IF v_soma <> l.amount_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMA_DIFERENTE', 'falta_cents', l.amount_cents);
  END IF;
  v_antes := private.brizu_formas_da_receita(l.id);
  IF v_antes = _formas THEN
    RETURN jsonb_build_object('ok', true, 'repetida', true);
  END IF;

  -- a venda sem dinheiro não guarda o caixa. Para o dinheiro entrar agora, só num caixa que já estava aberto na hora da venda:
  -- num aberto depois, a conta dele esperaria um dinheiro que ficou no anterior
  v_sessao := l.cash_session_id;
  IF v_sessao IS NULL AND _formas ->> 'cash' IS NOT NULL THEN
    SELECT s.id INTO v_sessao
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = v_loja AND s.status = 'open' AND s.opened_at <= l.created_at
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'SEM_CAIXA_DA_VENDA');
    END IF;
  END IF;

  INSERT INTO private.brizu_correcoes_do_pacote (shop_id, receita_id, antes, depois, feita_por)
  VALUES (v_loja, l.id, v_antes, _formas, auth.uid());
  v_forma := private.brizu_nome_das_formas(_formas);
  DELETE FROM private.brizu_formas_do_pacote AS p WHERE p.receita_id = l.id;
  IF v_forma = 'varias' THEN
    INSERT INTO private.brizu_formas_do_pacote (receita_id, shop_id, forma, valor_cents)
    SELECT l.id, v_loja, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
  END IF;
  UPDATE public.finance_entries AS f SET payment_method = v_forma, cash_session_id = v_sessao WHERE f.id = l.id;
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_corrigir_formas_do_pacote(uuid, jsonb) IS
  'Troca só a forma de pagamento de um pacote vendido, com registro. Só a gestão, com o caixa da venda aberto ou, sem caixa, no mesmo dia. O valor não muda.';
REVOKE ALL ON FUNCTION public.brizu_corrigir_formas_do_pacote(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_corrigir_formas_do_pacote(uuid, jsonb) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
