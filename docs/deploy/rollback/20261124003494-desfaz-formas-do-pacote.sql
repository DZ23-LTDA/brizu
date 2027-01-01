-- Desfaz 20261124003494 (vender pacote com mais de uma forma). Primeiro o app volta, depois este arquivo.
-- Vender volta a aceitar uma forma só. Se já houver pacote vendido com mais de uma, o valor de cada forma FICA em
-- private.brizu_formas_do_pacote, e a gaveta continua lendo dali: sem isso, o dinheiro dessas vendas sumiria da conta do caixa.
-- O registro das correções também fica enquanto tiver linhas.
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

DROP FUNCTION public.brizu_corrigir_formas_do_pacote(uuid, jsonb);
DROP FUNCTION public.brizu_pagamento_do_pacote(uuid);
DROP FUNCTION private.brizu_por_que_nao_corrige_pacote(uuid);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$       v_forma, private.brizu_dia_da_loja(_shop_id, statement_timestamp()), v_uid, v_cp.id)
    RETURNING id INTO v_lancamento;
    IF v_forma = 'varias' THEN
      INSERT INTO private.brizu_formas_do_pacote (receita_id, shop_id, forma, valor_cents)
      SELECT v_lancamento, _shop_id, x.key, x.value::text::integer FROM jsonb_each(_formas) AS x;
    END IF;
$de$,
$para$       _payment_method, private.brizu_dia_da_loja(_shop_id, statement_timestamp()), v_uid, v_cp.id)
    RETURNING id INTO v_lancamento;
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  IF (v_forma = 'cash' OR (v_forma = 'varias' AND _formas ->> 'cash' IS NOT NULL)) AND v_preco > 0 THEN
$de$,
$para$  IF _payment_method = 'cash' AND v_preco > 0 THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  IF _formas IS NOT NULL AND v_soma IS DISTINCT FROM v_preco THEN
    RETURN QUERY SELECT false, 'formas_nao_somam'::text, NULL::uuid, NULL::uuid, false, false;
    RETURN;
  END IF;

  -- dinheiro entra no caixa aberto; sem caixa aberto, a venda em dinheiro não sai
$de$,
$para$  -- dinheiro entra no caixa aberto; sem caixa aberto, a venda em dinheiro não sai
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$                     AND (fe.payment_method IS DISTINCT FROM v_forma
                          OR (v_forma = 'varias' AND _formas IS DISTINCT FROM (
                                SELECT jsonb_object_agg(p.forma, p.valor_cents)
                                  FROM private.brizu_formas_do_pacote AS p WHERE p.receita_id = fe.id))))
       OR (_formas IS NOT NULL AND v_soma IS DISTINCT FROM v_cp.price_paid_cents) THEN
$de$,
$para$                     AND fe.payment_method IS DISTINCT FROM _payment_method) THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  IF _formas IS NOT NULL AND _payment_method IS NULL AND v_soma IS NOT NULL THEN
    v_forma := private.brizu_nome_das_formas(_formas);
  ELSIF _formas IS NOT NULL OR _payment_method IS NULL OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
$de$,
$para$  IF _payment_method IS NULL OR _payment_method NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$  v_lancamento uuid;
  v_forma text := _payment_method;
  v_soma bigint := private.brizu_soma_das_formas(_formas);
BEGIN
$de$,
$para$  v_lancamento uuid;
BEGIN
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
  '_price_paid_cents integer DEFAULT NULL::integer, _formas jsonb DEFAULT NULL::jsonb)',
  '_price_paid_cents integer DEFAULT NULL::integer)');
DROP FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb);
COMMENT ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) IS
  'Vende um pacote e lança a receita na mesma transação (forma de pagamento, quem vendeu, dia da loja; em dinheiro, só com caixa aberto). A gestão (is_shop_manager), a qualquer preço; a recepção, com shops.recepcao_vende_pacote ligada, só pelo preço do catálogo e nunca cortesia. O mesmo _pedido_id devolve a venda já feita.';
REVOKE ALL ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer) TO authenticated;

CREATE FUNCTION pg_temp.sem_pacotes() RETURNS void LANGUAGE sql AS $sem$
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_pacotes_na_gaveta(s.id)
         + coalesce((SELECT sum(m.amount_cents)
$de$,
$para$         + coalesce((SELECT sum(m.amount_cents)
$para$);
SELECT pg_temp.trocar('private.brizu_formas_da_receita(uuid)',
$de$ AS p WHERE p.comanda_id = f.comanda_id), (
             SELECT jsonb_object_agg(q.forma, q.valor_cents)
               FROM private.brizu_formas_do_pacote AS q WHERE q.receita_id = f.id), '{}'::jsonb)$de$,
$para$ AS p WHERE p.comanda_id = f.comanda_id), '{}'::jsonb)$para$);
$sem$;
DO $volta$
BEGIN
  -- travadas antes da pergunta: uma venda em andamento ou já aparece aqui ou falha sem a tabela
  LOCK TABLE private.brizu_formas_do_pacote, private.brizu_correcoes_do_pacote IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_formas_do_pacote) THEN
    RAISE WARNING 'há pacote vendido com mais de uma forma: private.brizu_formas_do_pacote e a conta da gaveta ficam';
  ELSE
    PERFORM pg_temp.sem_pacotes();
    DROP FUNCTION private.brizu_pacotes_na_gaveta(uuid);
    DROP TABLE private.brizu_formas_do_pacote;
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_correcoes_do_pacote) THEN
    RAISE WARNING 'private.brizu_correcoes_do_pacote tem registros e fica';
  ELSE
    DROP TABLE private.brizu_correcoes_do_pacote;
  END IF;
END;
$volta$;

DROP FUNCTION pg_temp.sem_pacotes();
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
