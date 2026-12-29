-- Serviço devolvido ao cliente: a comissão pode ir a zero, ou virar saldo a descontar (PLANO-BRIZU, item 1.296).
--   - pendente: sai da conta, com motivo. A linha fica, cancelada, e o profissional vê o porquê;
--   - paga: continua paga. O valor vira saldo do profissional, no mesmo controle do adiantamento (003547): ninguém desconta sozinho, e ao pagar a
--     próxima a dona decide quanto. Nada sai nem entra no caixa;
--   - nada é automático: quanto voltou ao cliente a lista já diz à dona (003532), e quem decide é ela;
--   - a despesa: a comissão devolvida já tinha entrado cheia. O que for descontado por causa dela sai da despesa do pagamento em que for
--     descontado; senão, os mesmos reais contariam duas vezes. O adiantamento em dinheiro continua fora dessa conta: ele nunca foi despesa.
-- Depende da 003486, da 003516, da 003547 e da 003555. Prova: tests/sql/comissao-de-servico-devolvido.sql.
-- Roteiro: item 1.296. Rollback: docs/deploy/rollback/20261124003559-desfaz-comissao-de-servico-devolvido.sql.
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

-- 1) onde fica
CREATE TABLE private.brizu_comissoes_devolvidas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  comissao_id uuid NOT NULL REFERENCES public.commissions (id) ON DELETE CASCADE,
  -- nulo: estava pendente e foi a zero. Senão, o saldo que nasceu da comissão paga
  adiantamento_id uuid UNIQUE REFERENCES private.brizu_adiantamentos (id) ON DELETE CASCADE,
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 1 AND 300),
  feita_por uuid NOT NULL,
  feita_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE private.brizu_comissoes_devolvidas IS
  'Comissão tirada porque o serviço foi devolvido: quem, por quê e, na que já estava paga, o saldo que nasceu. Só acrescenta.';
CREATE INDEX brizu_comissoes_devolvidas_comissao_idx ON private.brizu_comissoes_devolvidas (comissao_id);
CREATE INDEX brizu_comissoes_devolvidas_loja_idx ON private.brizu_comissoes_devolvidas (shop_id);
ALTER TABLE private.brizu_comissoes_devolvidas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_comissoes_devolvidas FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE private.brizu_adiantamentos
  DROP CONSTRAINT brizu_adiantamentos_forma_check,
  ADD CONSTRAINT brizu_adiantamentos_forma_check CHECK (forma IN ('cash', 'pix', 'other', 'comissao')),
  -- a comissão que deu origem ao saldo já tinha entrado nas despesas
  ADD COLUMN na_despesa boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT brizu_adiantamentos_na_despesa_check CHECK (NOT na_despesa OR forma = 'comissao');
COMMENT ON COLUMN private.brizu_adiantamentos.forma IS
  'Como o adiantamento foi dado. comissao: não foi dado; é a comissão já paga de um serviço devolvido.';
ALTER TABLE private.brizu_pagamentos_de_comissao
  ADD COLUMN devolvida_cents integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT brizu_pagamentos_de_comissao_devolvida_check CHECK (devolvida_cents BETWEEN 0 AND desconto_cents);
COMMENT ON COLUMN private.brizu_pagamentos_de_comissao.devolvida_cents IS
  'Do desconto, quanto era comissão devolvida que já tinha virado despesa. O lançamento é total_cents menos isto.';
COMMENT ON COLUMN private.brizu_pagamentos_de_comissao.lancamento_id IS 'Nulo só quando não sobra o que lançar.';

-- 2) tirar
CREATE FUNCTION public.brizu_tirar_comissao_devolvida(_comissao_id uuid, _situacao text, _valor_cents bigint, _motivo text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  c public.commissions%ROWTYPE;
  v_motivo text := nullif(btrim(_motivo), '');
  v_valor bigint;
  v_adiantamento uuid;
BEGIN
  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(c.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(c.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_INVALIDO');
  END IF;
  -- a mesma ordem de quem paga: a pessoa e depois a comissão
  PERFORM private.brizu_travar_adiantamentos(c.shop_id, c.professional_id);
  SELECT x.* INTO c FROM public.commissions AS x WHERE x.id = _comissao_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  -- já tirada: o mesmo pedido de novo responde igual; outro é avisado. O saldo cancelado não conta
  IF EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas AS d
               LEFT JOIN private.brizu_adiantamentos AS v ON v.id = d.adiantamento_id
              WHERE d.comissao_id = c.id AND CASE WHEN d.adiantamento_id IS NULL THEN c.status = 'canceled' ELSE v.cancelado_em IS NULL END
                AND d.feita_por = auth.uid() AND d.motivo = v_motivo) THEN
    RETURN jsonb_build_object('ok', true, 'repetida', true);
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas AS d
               JOIN private.brizu_adiantamentos AS v ON v.id = d.adiantamento_id
              WHERE d.comissao_id = c.id AND v.cancelado_em IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_TIRADA');
  END IF;
  v_valor := round(c.amount * 100)::bigint;
  -- a tela mostrou outra coisa: pendente que foi paga no meio teria outro efeito
  IF c.status NOT IN ('pending', 'paid') OR c.status IS DISTINCT FROM _situacao OR v_valor IS DISTINCT FROM _valor_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  IF c.status = 'pending' THEN
    INSERT INTO private.brizu_comissoes_devolvidas (shop_id, comissao_id, motivo, feita_por) VALUES (c.shop_id, c.id, v_motivo, auth.uid());
    UPDATE public.commissions AS x SET status = 'canceled' WHERE x.id = c.id;
    RETURN jsonb_build_object('ok', true, 'repetida', false);
  END IF;
  IF v_valor NOT BETWEEN 1 AND 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  INSERT INTO private.brizu_adiantamentos (shop_id, profissional_id, profissional_nome, valor_cents, forma, dado_por, chave, na_despesa)
  SELECT c.shop_id, c.professional_id, p.name, v_valor, 'comissao', auth.uid(), gen_random_uuid(),
         EXISTS (SELECT 1 FROM private.brizu_pagamentos_de_comissao AS g WHERE g.shop_id = c.shop_id AND c.id = ANY (g.comissoes))
    FROM public.professionals AS p WHERE p.id = c.professional_id
  RETURNING id INTO STRICT v_adiantamento;
  INSERT INTO private.brizu_comissoes_devolvidas (shop_id, comissao_id, adiantamento_id, motivo, feita_por)
  VALUES (c.shop_id, c.id, v_adiantamento, v_motivo, auth.uid());
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text) IS
  'Serviço devolvido: a comissão pendente vai a zero; a paga vira saldo a descontar, que só a dona desconta. Com motivo. Dona e sócia. Recusa MUDOU se a comissão não é a que a tela mostrou.';
REVOKE ALL ON FUNCTION public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text) TO authenticated;

-- a sessão de pacote refeita recalcula a comissão cancelada (003179). A que a dona tirou não volta sozinha, como na do
-- atendimento comum
-- VOLATILE de propósito: a pergunta vem depois de travar a linha, e tem de ver a retirada confirmada durante a espera
CREATE FUNCTION private.brizu_comissao_foi_tirada(_comissao_id uuid) RETURNS boolean
    LANGUAGE sql VOLATILE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas AS d WHERE d.comissao_id = _comissao_id AND d.adiantamento_id IS NULL)
$$;
REVOKE ALL ON FUNCTION private.brizu_comissao_foi_tirada(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_comissao_da_sessao(uuid, integer, uuid, uuid, uuid)',
$de$   WHERE c.status = 'canceled';$de$,
$para$   WHERE c.status = 'canceled'
     AND NOT private.brizu_comissao_foi_tirada(c.id);$para$);
-- o uso do clube (003486), do mesmo jeito
SELECT pg_temp.trocar('private.brizu_comissao_segue_o_clube()',
$de$     WHERE c.status = 'canceled';$de$,
$para$     WHERE c.status = 'canceled'
       AND NOT private.brizu_comissao_foi_tirada(c.id);$para$);
-- e o atendimento dela não aparece como "sem comissão" (003516), onde o motivo seria falso e daria para pedi-la de novo
SELECT pg_temp.trocar('private.brizu_atendimentos_sem_comissao(uuid, timestamptz, uuid)',
$de$     AND NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.appointment_id = a.id AND c.status <> 'canceled')$de$,
$para$     AND NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.appointment_id = a.id
                       AND (c.status <> 'canceled'
                            OR EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas AS d WHERE d.comissao_id = c.id)))$para$);

-- 3) a lista: a dona e o profissional veem que foi tirada, quando e por quê
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamptz, uuid, integer)',
$de$                 'atendimento', p.appointment_id,
$de$,
$para$                 'atendimento', p.appointment_id,
                 'devolvida', (
                   SELECT jsonb_build_object('motivo', d.motivo, 'em', to_char(d.feita_em AT TIME ZONE v_fuso, 'DD/MM/YYYY'))
                     FROM private.brizu_comissoes_devolvidas AS d
                     LEFT JOIN private.brizu_adiantamentos AS v ON v.id = d.adiantamento_id
                    WHERE d.comissao_id = p.id AND CASE WHEN d.adiantamento_id IS NULL THEN p.status = 'canceled' ELSE v.cancelado_em IS NULL END
                    ORDER BY d.feita_em DESC LIMIT 1),
$para$);

-- 4) pagar: o desconto que vem de comissão devolvida já é despesa, e sai do lançamento
CREATE FUNCTION private.brizu_comissao_devolvida_ja_descontada(_shop_id uuid, _profissional_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(s.baixado_cents), 0)::bigint
    FROM private.brizu_situacao_dos_adiantamentos(_shop_id, _profissional_id) AS s
    JOIN private.brizu_adiantamentos AS v ON v.id = s.id
   WHERE v.na_despesa
$$;
COMMENT ON FUNCTION private.brizu_comissao_devolvida_ja_descontada(uuid, uuid) IS
  'Quanto dos saldos vindos de comissão devolvida, e já lançada em despesa, teve baixa. A diferença antes e depois de pagar é a parte do desconto que não é despesa nova.';
REVOKE ALL ON FUNCTION private.brizu_comissao_devolvida_ja_descontada(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$  v_lancamento uuid;
$de$, $para$  v_lancamento uuid;
  v_devolvida bigint;
$para$);
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$  r := public.brizu_pagar_comissoes_com_adiantamento($de$,
$para$  v_devolvida := private.brizu_comissao_devolvida_ja_descontada(_shop_id, _profissional_id);
  r := public.brizu_pagar_comissoes_com_adiantamento($para$);
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$  IF _total_cents > 0 THEN
$de$, $para$  -- a parte do desconto que é comissão devolvida já entrou nas despesas quando foi paga
  v_devolvida := private.brizu_comissao_devolvida_ja_descontada(_shop_id, _profissional_id) - v_devolvida;
  IF _total_cents > v_devolvida THEN
$para$);
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$'expense', '#a855f7'), 'expense', _total_cents, _forma,$de$,
$para$'expense', '#a855f7'), 'expense', _total_cents - v_devolvida, _forma,$para$);
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$total_cents, desconto_cents, forma, sessao_id, lancamento_id, pago_por)
$de$, $para$total_cents, desconto_cents, forma, sessao_id, lancamento_id, pago_por, devolvida_cents)
$para$);
SELECT pg_temp.trocar('public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])',
$de$          _total_cents, _desconto_cents, _forma, v_sessao, v_lancamento, auth.uid());$de$,
$para$          _total_cents, _desconto_cents, _forma, v_sessao, v_lancamento, auth.uid(), v_devolvida);$para$);
-- o total do mês acompanha as despesas, e diz quanto saiu dele
SELECT pg_temp.trocar('public.brizu_comissoes_pagas(uuid)', $de$'pago_cents', t.pago, $de$,
$para$'pago_cents', t.pago - g.devolvida, 'devolvida_cents', g.devolvida, $para$);
SELECT pg_temp.trocar('public.brizu_comissoes_pagas(uuid)', $de$ AT TIME ZONE v_fuso) AS t),$de$,
$para$ AT TIME ZONE v_fuso) AS t
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(x.devolvida_cents), 0)::bigint AS devolvida FROM private.brizu_pagamentos_de_comissao AS x
           WHERE x.shop_id = _shop_id AND x.pago_em >= m.mes::timestamp AT TIME ZONE v_fuso
             AND x.pago_em < (m.mes + interval '1 month') AT TIME ZONE v_fuso) AS g),$para$);

-- 5) os dados do profissional: ao excluir a conta, o motivo sai. O saldo ele já leva junto com os adiantamentos
SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  UPDATE private.brizu_comissoes_devolvidas AS dv SET motivo = 'Apagado'
    FROM public.commissions AS c WHERE c.id = dv.comissao_id AND c.professional_id IN (SELECT private.brizu_fichas_da_conta(_user_id));
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents, 'adiantamento' AS tipo,$de$,
$para$               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents,
                            CASE v.forma WHEN 'comissao' THEN 'comissão de serviço devolvido' ELSE 'adiantamento' END AS tipo,$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
