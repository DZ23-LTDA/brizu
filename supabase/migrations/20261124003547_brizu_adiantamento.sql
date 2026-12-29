-- Adiantamento do profissional, descontado da comissão (PLANO-BRIZU, item 1.280).
--   - a dona ou a sócia adianta um valor ao profissional. O adiantamento não é despesa nem receita: é comissão paga antes;
--   - em dinheiro, sai da gaveta e exige caixa aberto. NUNCA é recusado por falta de dinheiro nela: a recusa diria quanto há,
--     antes da contagem. Nenhuma resposta daqui depende do esperado;
--   - ao pagar comissão, o desconto sai na mesma transação, até o total pago. A comissão consta paga pelo valor cheio, e o que
--     sobra do adiantamento passa para a próxima. Pagar pelas rotinas de sempre continua igual, sem desconto;
--   - adiantamento dado não se edita: cancela com motivo, enquanto nada dele foi acertado. Em dinheiro, volta ao caixa aberto agora;
--   - o que não vai sair de comissão nenhuma (quem saiu da equipe, por exemplo) se encerra com motivo: a pessoa devolveu, e em dinheiro
--     entra no caixa aberto, ou a dona encerra sem receber, e nada entra em lugar nenhum;
--   - desconto, devolução e encerramento são BAIXAS, e abatem do adiantamento mais antigo. O saldo é sempre conta: dados, menos cancelados,
--     menos baixas.
-- O vale-presente do cliente é outra coisa: private.brizu_vales (20261124003493).
-- Ordem das travas: adiantamentos do profissional, ficha, comissões, caixa.
-- Desfazer: docs/deploy/rollback/20261124003547-desfaz-adiantamento.sql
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

-- 1) o que fica guardado. profissional_id sem chave estrangeira e com o nome: a ficha apagada não leva a conta junto.
-- IF NOT EXISTS: o desfazer deixa as tabelas que têm linhas
CREATE TABLE IF NOT EXISTS private.brizu_adiantamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  profissional_id uuid NOT NULL,
  profissional_nome text NOT NULL,
  valor_cents integer NOT NULL CHECK (valor_cents BETWEEN 1 AND 10000000),
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'other')),
  -- só em dinheiro: o caixa de onde saiu
  sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  dado_por uuid NOT NULL,
  dado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- a mesma intenção enviada duas vezes é um adiantamento só
  chave uuid NOT NULL,
  cancelado_em timestamptz,
  cancelado_por uuid,
  cancelado_motivo text CHECK (length(cancelado_motivo) <= 300),
  -- só em dinheiro: o caixa para onde voltou
  cancelado_sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  UNIQUE (shop_id, chave),
  CHECK (num_nonnulls(cancelado_em, cancelado_por, cancelado_motivo) IN (0, 3)),
  CHECK (forma = 'cash' OR (sessao_id IS NULL AND cancelado_sessao_id IS NULL))
);
COMMENT ON TABLE private.brizu_adiantamentos IS
  'Adiantamento de comissão dado ao profissional. Não é despesa. Só as funções brizu_*_adiantamento gravam.';
CREATE INDEX IF NOT EXISTS brizu_adiantamentos_pessoa_idx ON private.brizu_adiantamentos (shop_id, profissional_id, dado_em);
CREATE INDEX IF NOT EXISTS brizu_adiantamentos_sessao_idx ON private.brizu_adiantamentos (sessao_id) WHERE sessao_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS brizu_adiantamentos_cancelado_sessao_idx ON private.brizu_adiantamentos (cancelado_sessao_id) WHERE cancelado_sessao_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS private.brizu_baixas_de_adiantamento (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  profissional_id uuid NOT NULL,
  -- comissao: descontado ao pagar. devolvido: a pessoa devolveu o valor. sem_receber: a dona encerrou
  tipo text NOT NULL CHECK (tipo IN ('comissao', 'devolvido', 'sem_receber')),
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  -- só no desconto: as comissões pagas neste ato, e quanto elas somavam
  comissoes uuid[],
  comissoes_cents bigint,
  -- só na devolução; a sessão, só em dinheiro
  forma text CHECK (forma IN ('cash', 'other')),
  sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  -- só fora do desconto
  motivo text CHECK (length(motivo) <= 300),
  feita_por uuid NOT NULL,
  feita_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((tipo = 'comissao') = (comissoes IS NOT NULL) AND (tipo = 'comissao') = (comissoes_cents IS NOT NULL)),
  CHECK (valor_cents <= comissoes_cents),
  CHECK ((tipo = 'devolvido') = (forma IS NOT NULL)),
  CHECK ((tipo = 'comissao') = (motivo IS NULL)),
  CHECK (sessao_id IS NULL OR forma = 'cash')
);
COMMENT ON TABLE private.brizu_baixas_de_adiantamento IS
  'O que abateu o adiantamento do profissional: desconto na comissão (que continua paga pelo valor cheio), devolução ou encerramento sem receber. Só acrescenta.';
CREATE INDEX IF NOT EXISTS brizu_baixas_de_adiantamento_sessao_idx ON private.brizu_baixas_de_adiantamento (sessao_id) WHERE sessao_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS brizu_baixas_de_adiantamento_pessoa_idx ON private.brizu_baixas_de_adiantamento (shop_id, profissional_id, feita_em);

ALTER TABLE private.brizu_adiantamentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_baixas_de_adiantamento ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_adiantamentos, private.brizu_baixas_de_adiantamento FROM PUBLIC, anon, authenticated, service_role;

-- 2) as contas
CREATE FUNCTION private.brizu_saldo_de_adiantamento(_shop_id uuid, _profissional_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT (coalesce((SELECT sum(v.valor_cents) FROM private.brizu_adiantamentos AS v
                     WHERE v.shop_id = _shop_id AND v.profissional_id = _profissional_id AND v.cancelado_em IS NULL), 0)
        - coalesce((SELECT sum(d.valor_cents) FROM private.brizu_baixas_de_adiantamento AS d
                     WHERE d.shop_id = _shop_id AND d.profissional_id = _profissional_id), 0))::bigint
$$;
COMMENT ON FUNCTION private.brizu_saldo_de_adiantamento(uuid, uuid) IS 'Quanto do adiantamento do profissional ainda está em aberto.';

-- as baixas abatem do adiantamento mais antigo para o mais novo
CREATE FUNCTION private.brizu_situacao_dos_adiantamentos(_shop_id uuid, _profissional_id uuid)
    RETURNS TABLE (id uuid, valor_cents integer, forma text, dado_em timestamptz, dado_por uuid, cancelado_em timestamptz,
                   cancelado_motivo text, baixado_cents bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT v.id, v.valor_cents, v.forma, v.dado_em, v.dado_por, v.cancelado_em, v.cancelado_motivo,
         CASE WHEN v.cancelado_em IS NOT NULL THEN 0
              ELSE least(v.valor_cents, greatest(0, t.baixado - (
                     sum(v.valor_cents) FILTER (WHERE v.cancelado_em IS NULL) OVER (ORDER BY v.dado_em, v.id) - v.valor_cents))) END::bigint
    FROM private.brizu_adiantamentos AS v
   CROSS JOIN (SELECT coalesce(sum(d.valor_cents), 0) AS baixado FROM private.brizu_baixas_de_adiantamento AS d
                WHERE d.shop_id = _shop_id AND d.profissional_id = _profissional_id) AS t
   WHERE v.shop_id = _shop_id AND v.profissional_id = _profissional_id
$$;
COMMENT ON FUNCTION private.brizu_situacao_dos_adiantamentos(uuid, uuid) IS 'Os adiantamentos do profissional e quanto de cada um já teve baixa.';

-- dar, cancelar, descontar e encerrar, um de cada vez por profissional: o mesmo saldo não é usado duas vezes
CREATE FUNCTION private.brizu_travar_adiantamentos(_shop_id uuid, _profissional_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('brizu_adiantamento:' || _shop_id || ':' || _profissional_id, 0))
$$;

-- 3) a gaveta: menos o adiantamento dado em dinheiro, mais o cancelado e o devolvido. O desfazer deixa a função e o trecho quando há adiantamento gravado:
--    reaplicar não pode descontar duas vezes
CREATE OR REPLACE FUNCTION private.brizu_adiantamentos_na_gaveta(_session_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT (coalesce((SELECT sum(v.valor_cents) FROM private.brizu_adiantamentos AS v WHERE v.cancelado_sessao_id = _session_id), 0)
        + coalesce((SELECT sum(d.valor_cents) FROM private.brizu_baixas_de_adiantamento AS d WHERE d.sessao_id = _session_id), 0)
        - coalesce((SELECT sum(v.valor_cents) FROM private.brizu_adiantamentos AS v WHERE v.sessao_id = _session_id), 0))::bigint
$$;
COMMENT ON FUNCTION private.brizu_adiantamentos_na_gaveta(uuid) IS
  'Quanto os adiantamentos mexeram na gaveta desta sessão de caixa. Entra em private.brizu_esperado_do_caixa.';
REVOKE ALL ON FUNCTION private.brizu_saldo_de_adiantamento(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_situacao_dos_adiantamentos(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_travar_adiantamentos(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_adiantamentos_na_gaveta(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_diferenca_na_passagem(s.id)
$de$,
$para$         + private.brizu_adiantamentos_na_gaveta(s.id)
         + private.brizu_diferenca_na_passagem(s.id)
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$brizu_adiantamentos_na_gaveta$m$) = 0;

-- 4) dar
CREATE FUNCTION public.brizu_dar_adiantamento(_shop_id uuid, _profissional_id uuid, _valor_cents integer, _forma text, _chave uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v private.brizu_adiantamentos%ROWTYPE;
  v_nome text;
  v_sessao uuid;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _profissional_id IS NULL OR _chave IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;
  IF _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;
  IF _valor_cents IS NULL OR _valor_cents NOT BETWEEN 1 AND 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  PERFORM private.brizu_travar_adiantamentos(_shop_id, _profissional_id);
  SELECT x.* INTO v FROM private.brizu_adiantamentos AS x WHERE x.shop_id = _shop_id AND x.chave = _chave;
  IF FOUND THEN
    -- o mesmo pedido de novo (dois toques, resposta perdida): um adiantamento só
    IF v.profissional_id = _profissional_id AND v.valor_cents = _valor_cents AND v.forma = _forma AND v.dado_por = auth.uid() AND v.cancelado_em IS NULL THEN
      RETURN jsonb_build_object('ok', true, 'repetida', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  -- presa: quem está saindo da equipe ou excluindo a conta não ganha adiantamento no meio
  SELECT p.name INTO v_nome FROM public.professionals AS p
   WHERE p.id = _profissional_id AND p.shop_id = _shop_id AND p.active FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_INVALIDO');
  END IF;
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  INSERT INTO private.brizu_adiantamentos (shop_id, profissional_id, profissional_nome, valor_cents, forma, sessao_id, dado_por, chave)
  VALUES (_shop_id, _profissional_id, v_nome, _valor_cents, _forma, v_sessao, auth.uid(), _chave);
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_dar_adiantamento(uuid, uuid, integer, text, uuid) IS
  'Registra um adiantamento ao profissional ativo. Dona e sócia. Em dinheiro, exige caixa aberto; nunca responde conforme o saldo do caixa. Mesma _chave = um adiantamento só.';
REVOKE ALL ON FUNCTION public.brizu_dar_adiantamento(uuid, uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_dar_adiantamento(uuid, uuid, integer, text, uuid) TO authenticated;

-- 5) cancelar
CREATE FUNCTION public.brizu_cancelar_adiantamento(_adiantamento_id uuid, _motivo text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v private.brizu_adiantamentos%ROWTYPE;
  v_motivo text := nullif(btrim(_motivo), '');
  v_sessao uuid;
BEGIN
  SELECT x.* INTO v FROM private.brizu_adiantamentos AS x WHERE x.id = _adiantamento_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(v.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- cancelar encerra o que já existe: plano só vencido cancela, suspenso não
  IF private.brizu_pode_encerrar(v.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_INVALIDO');
  END IF;
  PERFORM private.brizu_travar_adiantamentos(v.shop_id, v.profissional_id);
  SELECT x.* INTO v FROM private.brizu_adiantamentos AS x WHERE x.id = _adiantamento_id FOR UPDATE;
  IF v.cancelado_em IS NOT NULL THEN
    IF v.cancelado_por = auth.uid() AND v.cancelado_motivo = v_motivo THEN
      RETURN jsonb_build_object('ok', true, 'repetida', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'JA_CANCELADO');
  END IF;
  IF (SELECT s.baixado_cents FROM private.brizu_situacao_dos_adiantamentos(v.shop_id, v.profissional_id) AS s WHERE s.id = _adiantamento_id) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_ACERTADO');
  END IF;
  IF v.forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(v.shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  UPDATE private.brizu_adiantamentos AS x
     SET cancelado_em = clock_timestamp(), cancelado_por = auth.uid(), cancelado_motivo = v_motivo, cancelado_sessao_id = v_sessao
   WHERE x.id = _adiantamento_id;
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_cancelar_adiantamento(uuid, text) IS
  'Cancela, com motivo, um adiantamento sem baixa nenhuma. Dona e sócia. Em dinheiro, o valor volta ao caixa aberto agora.';
REVOKE ALL ON FUNCTION public.brizu_cancelar_adiantamento(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_adiantamento(uuid, text) TO authenticated;

-- 6) pagar comissão descontando o adiantamento. As rotinas de sempre pagam; aqui entram a conta e o desconto, tudo ou nada
CREATE FUNCTION public.brizu_pagar_comissoes_com_adiantamento(
  _shop_id uuid, _profissional_id uuid, _quantidade bigint, _total_cents bigint, _saldo_cents bigint, _desconto_cents bigint,
  _ate timestamptz DEFAULT NULL, _comissoes uuid[] DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_ids uuid[];
  v_total bigint;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- ou todas até um instante, ou as escolhidas
  IF _profissional_id IS NULL OR num_nonnulls(_ate, _comissoes) <> 1 OR _quantidade IS NULL OR _total_cents IS NULL
     OR _saldo_cents IS NULL OR _desconto_cents IS NULL OR _desconto_cents < 0 OR _desconto_cents > least(_saldo_cents, _total_cents, 2147483647) THEN
    RAISE EXCEPTION 'adiantamento: pagamento inválido' USING ERRCODE = '22023';
  END IF;
  PERFORM private.brizu_travar_adiantamentos(_shop_id, _profissional_id);
  IF private.brizu_saldo_de_adiantamento(_shop_id, _profissional_id) <> _saldo_cents THEN
    RAISE EXCEPTION 'adiantamento_mudou' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(t.id), coalesce(sum(round(t.amount * 100)), 0)::bigint INTO v_ids, v_total
    FROM (SELECT c.id, c.amount FROM public.commissions AS c
           WHERE c.shop_id = _shop_id AND c.professional_id = _profissional_id AND c.status = 'pending'
             AND (c.created_at <= _ate OR c.id = ANY (_comissoes))
           ORDER BY c.id FOR UPDATE) AS t;
  -- também a já paga: ela não está pendente, e a conta não fecha
  IF coalesce(cardinality(v_ids), 0) <> _quantidade OR v_total <> _total_cents
     OR (_comissoes IS NOT NULL AND (SELECT count(DISTINCT i) FROM unnest(_comissoes) AS i) <> _quantidade) THEN
    RAISE EXCEPTION 'comissoes_mudaram' USING ERRCODE = 'P0001';
  END IF;
  IF _ate IS NOT NULL THEN
    PERFORM public.brizu_comissoes_pagar_todas(_shop_id, _profissional_id, _ate, _quantidade, _total_cents);
  ELSE
    PERFORM 1 FROM public.dz23_pay_commissions(v_ids);
  END IF;
  IF _desconto_cents > 0 THEN
    INSERT INTO private.brizu_baixas_de_adiantamento (shop_id, profissional_id, tipo, valor_cents, comissoes, comissoes_cents, feita_por)
    VALUES (_shop_id, _profissional_id, 'comissao', _desconto_cents, v_ids, v_total, auth.uid());
  END IF;
  RETURN jsonb_build_object('pagas', cardinality(v_ids), 'comissoes', to_jsonb(v_ids), 'total_cents', v_total, 'desconto_cents', _desconto_cents,
                            'a_entregar_cents', v_total - _desconto_cents);
END;
$$;
COMMENT ON FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]) IS
  'Paga as comissões pendentes (todas até _ate, ou as de _comissoes) e desconta _desconto_cents do adiantamento, na mesma transação. Dona e sócia. Recusa adiantamento_mudou ou comissoes_mudaram quando a conta não é a que a tela mostrou.';
REVOKE ALL ON FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]) TO authenticated;

-- 7) encerrar o que falta, inteiro ou em parte
CREATE FUNCTION public.brizu_encerrar_adiantamento(
  _shop_id uuid, _profissional_id uuid, _tipo text, _valor_cents bigint, _saldo_cents bigint, _motivo text, _forma text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_motivo text := nullif(btrim(_motivo), '');
  v_sessao uuid;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_INVALIDO');
  END IF;
  -- encerrar sem receber é sempre o que falta, inteiro
  IF NOT coalesce((_tipo = 'devolvido' AND _forma IN ('cash', 'other') AND _valor_cents BETWEEN 1 AND least(_saldo_cents, 2147483647))
                  OR (_tipo = 'sem_receber' AND _forma IS NULL AND _valor_cents BETWEEN 1 AND 2147483647 AND _valor_cents = _saldo_cents), false) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  PERFORM private.brizu_travar_adiantamentos(_shop_id, _profissional_id);
  -- também o segundo toque: o saldo já caiu
  IF private.brizu_saldo_de_adiantamento(_shop_id, _profissional_id) <> _saldo_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SALDO_MUDOU');
  END IF;
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  INSERT INTO private.brizu_baixas_de_adiantamento (shop_id, profissional_id, tipo, valor_cents, forma, sessao_id, motivo, feita_por)
  VALUES (_shop_id, _profissional_id, _tipo, _valor_cents, _forma, v_sessao, v_motivo, auth.uid());
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_encerrar_adiantamento(uuid, uuid, text, bigint, bigint, text, text) IS
  'Encerra o adiantamento que não vai sair de comissão: devolvido (em dinheiro, entra no caixa aberto) ou sem_receber (o saldo inteiro, sem mexer no caixa). Dona e sócia, com motivo.';
REVOKE ALL ON FUNCTION public.brizu_encerrar_adiantamento(uuid, uuid, text, bigint, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_encerrar_adiantamento(uuid, uuid, text, bigint, bigint, text, text) TO authenticated;

-- 8) o que a dona e a sócia veem: a equipe ativa e quem saiu com adiantamento. Os adiantamentos em aberto vêm todos; dos outros, os 20 últimos
CREATE FUNCTION public.brizu_adiantamentos_da_equipe(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'profissional_id', e.id, 'nome', e.nome, 'na_equipe', e.na_equipe,
             'saldo_cents', private.brizu_saldo_de_adiantamento(_shop_id, e.id),
             -- o que a dona decidiu não cobrar: não passa por despesa nenhuma, e a tela mostra o total
             'nao_cobrado_cents', (SELECT coalesce(sum(d.valor_cents), 0)::bigint FROM private.brizu_baixas_de_adiantamento AS d
                                    WHERE d.shop_id = _shop_id AND d.profissional_id = e.id AND d.tipo = 'sem_receber'),
             'pendente_cents', (SELECT coalesce(sum(round(c.amount * 100)), 0)::bigint FROM public.commissions AS c
                                 WHERE c.shop_id = _shop_id AND c.professional_id = e.id AND c.status = 'pending'),
             'adiantamentos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                'id', v.id, 'valor_cents', v.valor_cents, 'forma', v.forma, 'dado_em', v.dado_em,
                                'dado_por', nullif(btrim(u.full_name), ''), 'baixado_cents', v.baixado_cents,
                                'cancelado_em', v.cancelado_em, 'cancelado_motivo', v.cancelado_motivo) ORDER BY v.dado_em DESC, v.id), '[]'::jsonb)
                         FROM (SELECT x.*, row_number() OVER (ORDER BY x.dado_em DESC, x.id) AS n
                                 FROM private.brizu_situacao_dos_adiantamentos(_shop_id, e.id) AS x) AS v
                         LEFT JOIN public.profiles AS u ON u.id = v.dado_por
                        WHERE v.n <= 20 OR (v.cancelado_em IS NULL AND v.baixado_cents < v.valor_cents)),
             'baixas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'tipo', d.tipo, 'valor_cents', d.valor_cents, 'motivo', d.motivo, 'em', d.feita_em)
                                                     ORDER BY d.feita_em DESC, d.id), '[]'::jsonb)
                             FROM (SELECT x.* FROM private.brizu_baixas_de_adiantamento AS x
                                    WHERE x.shop_id = _shop_id AND x.profissional_id = e.id
                                    ORDER BY x.feita_em DESC, x.id LIMIT 20) AS d)) ORDER BY e.nome, e.id)
      FROM (SELECT i.id, coalesce(private.brizu_nome_para_o_acerto(p.id),
                                  (SELECT v.profissional_nome FROM private.brizu_adiantamentos AS v
                                    WHERE v.shop_id = _shop_id AND v.profissional_id = i.id ORDER BY v.dado_em DESC, v.id LIMIT 1)) AS nome,
                   coalesce(p.active, false) AS na_equipe
              FROM (SELECT p.id FROM public.professionals AS p WHERE p.shop_id = _shop_id AND p.active
                    UNION SELECT v.profissional_id FROM private.brizu_adiantamentos AS v WHERE v.shop_id = _shop_id) AS i
              LEFT JOIN public.professionals AS p ON p.id = i.id AND p.shop_id = _shop_id) AS e), '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION public.brizu_adiantamentos_da_equipe(uuid) IS
  'Adiantamentos, baixas, saldo e comissão pendente de cada profissional, também de quem saiu com adiantamento. Dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_adiantamentos_da_equipe(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_adiantamentos_da_equipe(uuid) TO authenticated;

-- 9) o profissional vê os próprios, e só eles
CREATE FUNCTION public.brizu_meus_adiantamentos(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_meus uuid[];
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_member(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(array_agg(p.id), '{}') INTO v_meus
    FROM public.professionals AS p WHERE p.shop_id = _shop_id AND p.user_id = auth.uid();
  RETURN jsonb_build_object(
    'saldo_cents', (SELECT coalesce(sum(private.brizu_saldo_de_adiantamento(_shop_id, i)), 0)::bigint FROM unnest(v_meus) AS i),
    'adiantamentos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', v.id, 'valor_cents', v.valor_cents, 'forma', v.forma, 'dado_em', v.dado_em, 'baixado_cents', v.baixado_cents,
               'cancelado_em', v.cancelado_em, 'cancelado_motivo', v.cancelado_motivo) ORDER BY v.dado_em DESC, v.id)
        FROM (SELECT x.*, row_number() OVER (ORDER BY x.dado_em DESC, x.id) AS n
                FROM unnest(v_meus) AS i CROSS JOIN LATERAL private.brizu_situacao_dos_adiantamentos(_shop_id, i) AS x) AS v
       WHERE v.n <= 20 OR (v.cancelado_em IS NULL AND v.baixado_cents < v.valor_cents)), '[]'::jsonb),
    'baixas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', d.id, 'tipo', d.tipo, 'valor_cents', d.valor_cents, 'motivo', d.motivo, 'em', d.feita_em) ORDER BY d.feita_em DESC, d.id)
        FROM (SELECT x.* FROM private.brizu_baixas_de_adiantamento AS x
               WHERE x.shop_id = _shop_id AND x.profissional_id = ANY (v_meus)
               ORDER BY x.feita_em DESC, x.id LIMIT 20) AS d), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_meus_adiantamentos(uuid) IS 'Os adiantamentos, as baixas e o saldo de quem pede. Nada dos colegas.';
REVOKE ALL ON FUNCTION public.brizu_meus_adiantamentos(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_adiantamentos(uuid) TO authenticated;

-- 10) a linha própria no caixa, para quem confere, e só depois de contar: antes, entregaria parte do esperado
CREATE FUNCTION public.brizu_adiantamentos_no_caixa(_session_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_shop uuid;
  v_voltou bigint;
BEGIN
  SELECT s.shop_id INTO v_shop FROM public.cash_register_sessions AS s WHERE s.id = _session_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_staff(v_shop, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_contagens_do_caixa AS c WHERE c.sessao_id = _session_id AND c.contado_por = auth.uid()) THEN
    RAISE EXCEPTION 'conte_primeiro' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce((SELECT sum(v.valor_cents) FROM private.brizu_adiantamentos AS v WHERE v.cancelado_sessao_id = _session_id), 0)
       + coalesce((SELECT sum(d.valor_cents) FROM private.brizu_baixas_de_adiantamento AS d WHERE d.sessao_id = _session_id), 0) INTO v_voltou;
  RETURN jsonb_build_object('saiu_cents', v_voltou - private.brizu_adiantamentos_na_gaveta(_session_id), 'voltou_cents', v_voltou);
END;
$$;
COMMENT ON FUNCTION public.brizu_adiantamentos_no_caixa(uuid) IS
  'Quanto de adiantamento em dinheiro saiu e voltou nesta sessão de caixa, sem dizer de quem. Já está dentro do esperado. Equipe (is_shop_staff), depois de contar.';
REVOKE ALL ON FUNCTION public.brizu_adiantamentos_no_caixa(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_adiantamentos_no_caixa(uuid) TO authenticated;

-- 11) os dados do profissional: ele leva os adiantamentos em "Baixar meus dados"; ao excluir a conta, o nome e o motivo saem e o valor fica.
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'lojas_de_que_e_dono', ($de$,
$para$           -- os adiantamentos de comissão que a pessoa recebeu e o que já abateu deles (20261124003547)
           'adiantamentos_do_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'valor_centavos', x.valor_cents,
                      'tipo', x.tipo,
                      'em', x.em,
                      'cancelado_em', x.cancelado_em,
                      'motivo', x.motivo) ORDER BY x.em, x.id), '[]'::jsonb)
               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents, 'adiantamento' AS tipo, v.dado_em AS em, v.cancelado_em, v.cancelado_motivo AS motivo
                       FROM private.brizu_adiantamentos AS v
                     UNION ALL
                     SELECT d.id, d.shop_id, d.profissional_id, d.valor_cents,
                            CASE d.tipo WHEN 'comissao' THEN 'desconto' WHEN 'devolvido' THEN 'devolvido por você' ELSE 'encerrado sem receber' END,
                            d.feita_em, NULL, d.motivo
                       FROM private.brizu_baixas_de_adiantamento AS d) AS x
               JOIN public.professionals AS pr ON pr.id = x.profissional_id AND pr.shop_id = x.shop_id
               JOIN public.shops AS s ON s.id = x.shop_id
              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           'lojas_de_que_e_dono', ($para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$as suas comissões e as suas gorjetas que passaram pelo caixa.'$de$,
$para$as suas comissões, os seus adiantamentos e as suas gorjetas que passaram pelo caixa.'$para$);
SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  UPDATE private.brizu_adiantamentos AS v
     SET profissional_nome = 'Profissional que saiu', cancelado_motivo = CASE WHEN v.cancelado_em IS NOT NULL THEN 'Apagado' END
    FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND v.profissional_id = pr.id;
  UPDATE private.brizu_baixas_de_adiantamento AS b SET motivo = 'Apagado'
    FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND b.profissional_id = pr.id AND b.motivo IS NOT NULL;
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_tirar_dados_do_profissional(uuid, uuid)'::regprocedure), $m$brizu_adiantamentos$m$) = 0;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
