-- Desfaz 20261124003465 (mais de uma forma de pagamento). Primeiro o app volta, depois este arquivo; antes do desfazer da
-- 20261124003458, que espera a assinatura antiga do fechamento.
-- Fechar, corrigir e devolver voltam a ser como antes. Se já houver comanda fechada com mais de uma forma, o valor de cada
-- uma FICA em private.brizu_formas_da_comanda, e a gaveta e o relatório continuam lendo dali: sem isso, o dinheiro dessas
-- comandas sumiria da conta do caixa. O registro das correções também fica enquanto tiver linhas.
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


-- 1) a comanda deixa de mostrar formas e correções
SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'formas', coalesce((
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
    'devolucoes', coalesce(($de$,
$para$    'devolucoes', coalesce(($para$);

-- 2) devolver sem a pergunta da forma
SELECT pg_temp.trocar('public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean)',
$de$_motivo, _chave, _ciente);$de$,
$para$_motivo, _chave);$para$);
SELECT pg_temp.trocar('public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean)',
  '_chave uuid, _ciente boolean DEFAULT false)', '_chave uuid)');
DROP FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid, boolean);
COMMENT ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) IS
  'Devolve ao cliente o que ele pagou no balcão numa comanda fechada. Dona e sócia (brizu_dona_da_loja). Em dinheiro, exige caixa aberto.';
REVOKE ALL ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_no_balcao(uuid, integer, text, text, uuid) TO authenticated;
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$  v_resta := greatest(coalesce((private.brizu_formas_da_receita(l.id) ->> _forma)::bigint, 0)
                      - private.brizu_devolvido_pela_forma(l.id, _forma), 0);
  IF _valor_cents > v_resta AND _ciente IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_DIFERENTE', 'resta_cents', v_resta);
  END IF;

  IF _forma = 'cash' THEN
$de$,
$para$  IF _forma = 'cash' THEN
$para$);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$  v_saldo integer;
  v_resta bigint;
$de$,
$para$  v_saldo integer;
$para$);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)', '_chave uuid, _ciente boolean)', '_chave uuid)');
DROP FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean);
COMMENT ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid) IS
  'Lança a devolução de balcão de uma receita do livro. NÃO confere papel: quem chama confere quem pede e a loja, e já segura a comanda. _chave identifica o pedido.';
REVOKE ALL ON FUNCTION private.brizu_devolver_da_receita(uuid, integer, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3) a comanda fechada volta a não aceitar troca nenhuma
DROP FUNCTION public.brizu_corrigir_formas(uuid, jsonb);
DROP FUNCTION private.brizu_por_que_nao_corrige(uuid);
SELECT pg_temp.trocar('private.brizu_comanda_fechada_imutavel()',
$de$    OR (NEW.payment_method IS DISTINCT FROM OLD.payment_method
        AND NOT EXISTS (SELECT 1 FROM private.brizu_correcoes_de_forma AS x
                         WHERE x.comanda_id = OLD.id AND x.transacao = pg_current_xact_id() AND x.feita_em = now()))
$de$,
$para$    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
$para$);

-- 4) fechar com uma forma só
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$    IF v_forma = 'varias' THEN
      INSERT INTO private.brizu_formas_da_comanda (comanda_id, shop_id, forma, valor_cents)
      SELECT _comanda_id, _shop_id, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
    END IF;
    -- comissão sobre produto (item 1.226): entra aqui, com a receita já gravada em v_lancamento

    v_cash := v_session IS NOT NULL;
$de$,
$para$    v_cash := v_session IS NOT NULL;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$' (' || (CASE v_forma WHEN 'varias' THEN 'mais de uma forma' ELSE v_forma END) || ')',
         v_forma, v_dia,$de$,
$para$' (' || v_forma || ')',
         v_forma, v_dia,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$' (' || (CASE v_forma WHEN 'varias' THEN 'mais de uma forma' ELSE v_forma END) || ')',
             payment_method = v_forma,$de$,
$para$' (' || v_forma || ')',
             payment_method = v_forma,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$ELSIF _payment_method IS NULL AND _formas IS NULL AND v_total > 0 THEN$de$,
$para$ELSIF _payment_method IS NULL AND v_total > 0 THEN$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  v_online := least(v_saldo_online, v_total);
  -- vale-presente (item 1.235): é uma forma a mais nesta soma, com a baixa do saldo na mesma transação
  -- um erro, e não uma recusa: desfaz tudo, inclusive o resgate do cupom. O detalhe leva a conta certa para a tela
  IF _formas IS NOT NULL AND v_soma <> v_total - v_online THEN
    RAISE EXCEPTION 'formas_nao_somam' USING ERRCODE = '22023',
      DETAIL = jsonb_build_object('total_cents', v_total, 'desconto_cents', v_discount, 'online_cents', v_online,
                                  'falta_cents', v_total - v_online, 'cupom_erro', v_coupon_err)::text;
  END IF;
$de$,
$para$  v_online := least(v_saldo_online, v_total);
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$IF _payment_method IS NULL AND _formas IS NULL AND v_saldo_online = 0 THEN$de$,
$para$IF _payment_method IS NULL AND v_saldo_online = 0 THEN$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  IF _formas IS NOT NULL THEN
    IF _payment_method IS NOT NULL OR v_soma IS NULL THEN
      RETURN QUERY
        SELECT false, 0, 0, NULL::text, false, 'forma_de_pagamento_invalida', 0, 0;
      RETURN;
    END IF;
    v_forma := private.brizu_nome_das_formas(_formas);
  END IF;

  -- a ordem das travas é sempre atendimento e depois comanda$de$,
$para$  -- a ordem das travas é sempre atendimento e depois comanda$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
$de$  v_forma text := _payment_method;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
$de$,
$para$  v_forma text := _payment_method;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
  '_pago_online_esperado integer DEFAULT NULL::integer, _formas jsonb DEFAULT NULL::jsonb)',
  '_pago_online_esperado integer DEFAULT NULL::integer)');
DROP FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb);
COMMENT ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) IS
  'Fecha a comanda e grava UMA receita (comanda_id e, com serviço, appointment_id), com a parte paga online em pago_online_cents. Recusa pago_online_mudou quando o valor não é o que a tela mostrou.';
REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer) TO authenticated, service_role;
DROP FUNCTION private.brizu_devolvido_pela_forma(uuid, text);
DROP FUNCTION private.brizu_formas_da_receita(uuid);
DROP FUNCTION private.brizu_nome_das_formas(jsonb);
DROP FUNCTION private.brizu_soma_das_formas(jsonb);

-- 5) a gaveta, o relatório, a regra da coluna e as tabelas: só sem nenhuma comanda com mais de uma forma. As trocas vêm
--    por fora do bloco, em funções temporárias, para o texto delas não precisar de outra camada de aspas
CREATE FUNCTION pg_temp.sem_varias() RETURNS void LANGUAGE sql AS $sem$
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$                     WHERE c.payment_method IS DISTINCT FROM 'online' AND c.payment_method IS DISTINCT FROM 'varias'
                    UNION ALL
                    SELECT p.forma, p.valor_cents FROM private.brizu_formas_da_comanda AS p
                     WHERE p.comanda_id = c.id AND c.payment_method = 'varias'
$de$,
$para$                     WHERE c.payment_method IS DISTINCT FROM 'online'
$para$);
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$                        AND (e.payment_method = 'cash' OR (e.payment_method = 'varias' AND e.kind = 'income'))), 0)$de$,
$para$                        AND e.payment_method = 'cash'), 0)$para$);
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$                                  WHEN 'income' THEN CASE e.payment_method
                                    WHEN 'cash' THEN (e.amount_cents - e.pago_online_cents)::bigint
                                    ELSE coalesce((SELECT p.valor_cents FROM private.brizu_formas_da_comanda AS p
                                                    WHERE p.comanda_id = e.comanda_id AND p.forma = 'cash'), 0)::bigint
                                  END$de$,
$para$                                  WHEN 'income' THEN (e.amount_cents - e.pago_online_cents)::bigint$para$);
$sem$;
DO $volta$
BEGIN
  -- travadas antes da pergunta: um fechamento em andamento ou já aparece aqui ou falha sem a tabela
  LOCK TABLE public.comandas, private.brizu_formas_da_comanda, private.brizu_correcoes_de_forma IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.comandas WHERE payment_method = 'varias')
     OR EXISTS (SELECT 1 FROM private.brizu_formas_da_comanda) THEN
    RAISE WARNING 'há comanda com mais de uma forma: private.brizu_formas_da_comanda, a gaveta e o relatório ficam como estão';
  ELSE
    PERFORM pg_temp.sem_varias();
    DROP TABLE private.brizu_formas_da_comanda;
    ALTER TABLE public.comandas DROP CONSTRAINT comandas_payment_method_check;
    ALTER TABLE public.comandas ADD CONSTRAINT comandas_payment_method_check
      CHECK (payment_method = ANY (ARRAY['cash'::text, 'pix'::text, 'credit'::text, 'debit'::text, 'other'::text, 'online'::text]));
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_correcoes_de_forma) THEN
    RAISE WARNING 'private.brizu_correcoes_de_forma tem registros e fica';
  ELSE
    DROP TABLE private.brizu_correcoes_de_forma;
  END IF;
END;
$volta$;

DROP FUNCTION pg_temp.sem_varias();
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
