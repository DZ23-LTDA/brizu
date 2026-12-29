-- Pagar comissão pergunta a forma, vira despesa e, em dinheiro, sai do caixa (PLANO-BRIZU, item 1.291).
-- Até aqui, pagar só mudava a situação: o resultado do mês ignorava as comissões, e o dinheiro entregue aparecia como falta no caixa.
--   - um pagamento, um lançamento: despesa na categoria "Comissões", pelo valor CHEIO das comissões pagas, no dia do pagamento;
--   - do caixa sai só o que foi entregue. O desconto do adiantamento já saiu quando ele foi dado, e não é despesa. Por isso o
--     lançamento fica sem sessão de caixa, e a gaveta lê private.brizu_pagamentos_de_comissao;
--   - em dinheiro, exige caixa aberto. Se o adiantamento cobre tudo, nada é entregue e não há forma;
--   - repetir o mesmo pedido (a mesma chave) não paga nem lança de novo;
--   - as rotinas antigas de pagar vão para private, e são elas que pagam por dentro. Chamadas de fora, marcariam como paga sem lançar. No
--     lugar ficam duas portas que não pagam nada: a tela aberta desde antes mostra a frase delas, que manda recarregar a página;
--   - o que foi pago antes daqui NÃO é lançado: a tela diz quanto é, no mês em que foi pago.
-- Depende da 003547. Prova: tests/sql/pagar-comissao-vira-despesa.sql e, nas corridas, tests/sql/caixa-concorrencia.sh.
-- Roteiro: item 1.291. Rollback: docs/deploy/rollback/20261124003555-desfaz-pagar-comissao-vira-despesa.sql.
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

-- 1) onde fica. IF NOT EXISTS: o desfazer deixa a tabela quando ela já tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_pagamentos_de_comissao (
  -- a chave do pedido: repetir não paga outra vez
  id uuid PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  profissional_id uuid NOT NULL,
  comissoes uuid[] NOT NULL,
  -- até quando valia o "Pagar tudo"; nulo quando foram escolhidas. Só para reconhecer o mesmo pedido
  ate timestamptz,
  total_cents integer NOT NULL CHECK (total_cents >= 0),
  -- o que foi descontado do adiantamento; o resto foi entregue
  desconto_cents integer NOT NULL CHECK (desconto_cents BETWEEN 0 AND total_cents),
  forma text CHECK (forma IN ('cash', 'pix', 'other')),
  sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  -- nulo só quando as comissões somam zero
  lancamento_id uuid UNIQUE REFERENCES public.finance_entries (id) ON DELETE SET NULL,
  pago_por uuid NOT NULL,
  pago_em timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((forma IS NULL) = (desconto_cents = total_cents)),
  CHECK (sessao_id IS NULL OR forma = 'cash')
);
COMMENT ON TABLE private.brizu_pagamentos_de_comissao IS
  'Cada pagamento de comissão: quais, quanto, a forma e o lançamento. Do caixa sai total_cents - desconto_cents. Só acrescenta.';
CREATE INDEX IF NOT EXISTS brizu_pagamentos_de_comissao_loja_idx ON private.brizu_pagamentos_de_comissao (shop_id, pago_em);
CREATE INDEX IF NOT EXISTS brizu_pagamentos_de_comissao_sessao_idx ON private.brizu_pagamentos_de_comissao (sessao_id) WHERE sessao_id IS NOT NULL;
ALTER TABLE private.brizu_pagamentos_de_comissao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_pagamentos_de_comissao FROM PUBLIC, anon, authenticated, service_role;

-- 2) a gaveta: menos o entregue em dinheiro. ANTES do termo do adiantamento, para o desfazer da 003547 continuar achando o trecho dele
CREATE OR REPLACE FUNCTION private.brizu_comissoes_na_gaveta(_session_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT -coalesce(sum(p.total_cents - p.desconto_cents), 0)::bigint
    FROM private.brizu_pagamentos_de_comissao AS p WHERE p.sessao_id = _session_id
$$;
COMMENT ON FUNCTION private.brizu_comissoes_na_gaveta(uuid) IS
  'O que saiu desta sessão de caixa em pagamento de comissão, negativo. Entra em private.brizu_esperado_do_caixa.';
REVOKE ALL ON FUNCTION private.brizu_comissoes_na_gaveta(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_adiantamentos_na_gaveta(s.id)
$de$,
$para$         + private.brizu_comissoes_na_gaveta(s.id)
         + private.brizu_adiantamentos_na_gaveta(s.id)
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$brizu_comissoes_na_gaveta$m$) = 0;
-- a linha do fechamento, com a mesma regra do adiantamento: só depois de contar
SELECT pg_temp.trocar('public.brizu_adiantamentos_no_caixa(uuid)', $de$, 'voltou_cents', v_voltou)$de$,
$para$, 'voltou_cents', v_voltou,
                            'comissoes_cents', -private.brizu_comissoes_na_gaveta(_session_id))$para$);
COMMENT ON FUNCTION public.brizu_adiantamentos_no_caixa(uuid) IS
  'Quanto de adiantamento em dinheiro saiu e voltou, e quanto saiu em pagamento de comissão, nesta sessão de caixa, sem dizer de quem. Já está dentro do esperado. Equipe (is_shop_staff), depois de contar.';

-- 3) pagar. A ordem das travas é a do adiantamento: a pessoa, o caixa, as comissões
CREATE FUNCTION public.brizu_pagar_comissoes(
  _shop_id uuid, _profissional_id uuid, _quantidade bigint, _total_cents bigint, _desconto_cents bigint, _chave uuid,
  _saldo_cents bigint DEFAULT NULL, _forma text DEFAULT NULL, _ate timestamptz DEFAULT NULL, _comissoes uuid[] DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p private.brizu_pagamentos_de_comissao%ROWTYPE;
  v_sessao uuid;
  v_lancamento uuid;
  r jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- sem o saldo (a tela não conseguiu ler os adiantamentos), só dá para pagar sem desconto
  IF _profissional_id IS NULL OR _chave IS NULL OR _total_cents IS NULL OR _total_cents NOT BETWEEN 0 AND 2147483647
     OR _desconto_cents IS NULL OR (_saldo_cents IS NULL AND _desconto_cents <> 0) THEN
    RAISE EXCEPTION 'comissoes: pagamento inválido' USING ERRCODE = '22023';
  END IF;
  IF (_forma IS NULL) <> (_desconto_cents = _total_cents) OR _forma NOT IN ('cash', 'pix', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;
  PERFORM private.brizu_travar_adiantamentos(_shop_id, _profissional_id);
  SELECT x.* INTO p FROM private.brizu_pagamentos_de_comissao AS x WHERE x.id = _chave;
  IF FOUND THEN
    IF p.shop_id = _shop_id AND p.profissional_id = _profissional_id AND p.pago_por = auth.uid() AND p.total_cents = _total_cents
       AND p.desconto_cents = _desconto_cents AND p.forma IS NOT DISTINCT FROM _forma AND cardinality(p.comissoes) = _quantidade
       AND (_comissoes IS NULL OR (p.comissoes @> _comissoes AND p.comissoes <@ _comissoes)) AND p.ate IS NOT DISTINCT FROM _ate THEN
      RETURN jsonb_build_object('ok', true, 'repetida', true, 'a_entregar_cents', _total_cents - _desconto_cents);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  -- confere a conta, paga e desconta. Conta que mudou: exceção, e nada fica
  r := public.brizu_pagar_comissoes_com_adiantamento(_shop_id, _profissional_id, _quantidade, _total_cents,
         coalesce(_saldo_cents, private.brizu_saldo_de_adiantamento(_shop_id, _profissional_id)), _desconto_cents, _ate, _comissoes);
  IF _total_cents > 0 THEN
    -- sem nome de ninguém na descrição: o livro não é apagado quando a pessoa pede a exclusão dos dados
    INSERT INTO public.finance_entries (shop_id, category_id, kind, amount_cents, payment_method, description, created_by)
    VALUES (_shop_id, private.brizu_categoria_do_livro(_shop_id, 'Comissões', 'expense', '#a855f7'), 'expense', _total_cents, _forma,
            'Pagamento de comissões', auth.uid())
    RETURNING id INTO v_lancamento;
  END IF;
  INSERT INTO private.brizu_pagamentos_de_comissao
    (id, shop_id, profissional_id, comissoes, ate, total_cents, desconto_cents, forma, sessao_id, lancamento_id, pago_por)
  VALUES (_chave, _shop_id, _profissional_id, ARRAY(SELECT i::uuid FROM jsonb_array_elements_text(r -> 'comissoes') AS i), _ate,
          _total_cents, _desconto_cents, _forma, v_sessao, v_lancamento, auth.uid());
  RETURN jsonb_build_object('ok', true, 'repetida', false, 'a_entregar_cents', _total_cents - _desconto_cents);
END;
$$;
COMMENT ON FUNCTION public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[]) IS
  'Paga as comissões pendentes (todas até _ate, ou as de _comissoes), desconta o adiantamento, lança a despesa cheia e, em dinheiro, tira do caixa aberto o que foi entregue. Dona e sócia. Repetir a mesma _chave não paga de novo. _saldo_cents nulo: a tela não leu os adiantamentos, e só vale sem desconto.';
REVOKE ALL ON FUNCTION public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[]) TO authenticated;

-- só esta porta paga: as outras marcariam como paga sem lançar a despesa. Nem o servidor as usa
REVOKE EXECUTE ON FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.dz23_pay_commissions(uuid[]) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.dz23_pay_commissions(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[])',
  'PERFORM public.brizu_comissoes_pagar_todas(', 'PERFORM private.brizu_comissoes_pagar_todas(');
SELECT pg_temp.trocar('public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[])',
  'FROM public.dz23_pay_commissions(', 'FROM private.dz23_pay_commissions(');

-- a tela aberta desde antes chama estas duas e mostra a frase como veio
CREATE FUNCTION public.brizu_comissoes_pagar_todas(_shop_id uuid, _professional_id uuid, _ate timestamptz, _quantidade bigint, _total_centavos bigint)
RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  RAISE EXCEPTION 'O jeito de pagar comissões mudou, e nada foi pago. Recarregue a página e pague de novo.' USING ERRCODE = 'P0001';
END;
$$;
COMMENT ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) IS
  'Não paga: só diz à tela antiga para recarregar a página. Quem paga é brizu_pagar_comissoes.';
REVOKE ALL ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) TO authenticated;

CREATE FUNCTION public.dz23_pay_commissions(_commission_ids uuid[])
RETURNS TABLE(id uuid, status text, paid_at timestamptz)
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  RAISE EXCEPTION 'O jeito de pagar comissões mudou, e nada foi pago. Recarregue a página e pague de novo.' USING ERRCODE = 'P0001';
END;
$$;
COMMENT ON FUNCTION public.dz23_pay_commissions(uuid[]) IS
  'Não paga: só diz à tela antiga para recarregar a página. Quem paga é brizu_pagar_comissoes.';
REVOKE ALL ON FUNCTION public.dz23_pay_commissions(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_pay_commissions(uuid[]) TO authenticated;

-- 4) quanto foi pago neste mês e no anterior, e o que já foi lançado à mão
CREATE FUNCTION public.brizu_comissoes_pagas(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_fuso text;
  v_mes date;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT s.timezone, date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone)::date INTO v_fuso, v_mes
    FROM public.shops AS s WHERE s.id = _shop_id;
  RETURN jsonb_build_object(
    'meses', (
      SELECT jsonb_agg(jsonb_build_object('mes', m.mes, 'pago_cents', t.pago, 'sem_despesa_cents', t.sem_despesa) ORDER BY m.mes DESC)
        FROM unnest(ARRAY[v_mes, (v_mes - interval '1 month')::date]) AS m(mes)
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(round(c.amount * 100)), 0)::bigint AS pago,
                 -- paga antes de o pagamento virar despesa
                 coalesce(sum(round(c.amount * 100)) FILTER (WHERE l.id IS NULL), 0)::bigint AS sem_despesa
            FROM public.commissions AS c
            LEFT JOIN (SELECT DISTINCT i AS id FROM private.brizu_pagamentos_de_comissao AS p, unnest(p.comissoes) AS i WHERE p.shop_id = _shop_id) AS l ON l.id = c.id
           WHERE c.shop_id = _shop_id AND c.status = 'paid'
             AND c.paid_at >= m.mes::timestamp AT TIME ZONE v_fuso
             AND c.paid_at < (m.mes + interval '1 month') AT TIME ZONE v_fuso) AS t),
    -- só um aviso: quem lança a comissão à mão contaria duas vezes
    'a_mao', (
      SELECT jsonb_build_object('quantidade', count(*), 'total_cents', coalesce(sum(f.amount_cents), 0)::bigint)
        FROM public.finance_entries AS f
        LEFT JOIN public.finance_categories AS k ON k.id = f.category_id AND k.shop_id = f.shop_id
       WHERE f.shop_id = _shop_id AND f.kind = 'expense' AND f.devolve_receita_id IS NULL
         AND f.entry_date >= v_mes AND f.entry_date < (v_mes + interval '1 month')::date
         AND concat_ws(' ', k.name, f.description) ILIKE '%comiss%'
         AND NOT EXISTS (SELECT 1 FROM private.brizu_pagamentos_de_comissao AS p WHERE p.lancamento_id = f.id)));
END;
$$;
COMMENT ON FUNCTION public.brizu_comissoes_pagas(uuid) IS
  'Total de comissão paga no mês corrente e no anterior, pelo dia do pagamento no relógio do estabelecimento, quanto disso não virou despesa, e as despesas de comissão lançadas à mão no mês. Dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_comissoes_pagas(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_pagas(uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
