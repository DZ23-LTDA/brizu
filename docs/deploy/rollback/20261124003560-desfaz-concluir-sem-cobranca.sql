-- Desfaz 20261124003560 (concluir sem cobrança). Com o app parado, na mesma janela em que ele volta; ANTES dos da 20261124003539,
-- 20261124003486, 20261124003483 e 20261124003465, que esperam os trechos e as formas de antes.
-- A comanda já concluída sem cobrança continua fechada com zero, sem forma: a de antes não conhecia 'clube' nem 'pacote'. O uso do
-- clube segue em private.usos_do_clube, e a sessão do pacote, no histórico do atendimento.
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

SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'pode_devolver', v_devolve,
    'coberta_por', CASE WHEN c.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM public.comanda_items AS i WHERE i.comanda_id = c.id AND i.total_cents <> 0)
      THEN private.brizu_quem_cobre(c.appointment_id) END,
    'fora_do_caixa', EXISTS (SELECT 1 FROM public.finance_entries AS f
                              WHERE f.comanda_id = c.id AND f.kind = 'income' AND f.cash_session_id IS NULL
                                AND private.brizu_formas_da_receita(f.id) ? 'cash'),
$de$,
$para$    'pode_devolver', v_devolve,
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$               AND n.status = 'closed'
               AND coalesce(n.payment_method, '') NOT IN ('clube', 'pacote')
$de$,
$para$               AND n.status = 'closed'
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$                    AND c.status = 'closed'
                    AND coalesce(c.payment_method, '') NOT IN ('clube', 'pacote')
$de$,
$para$                    AND c.status = 'closed'
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$IF v_forma IS NULL AND v_saldo_online = 0 THEN$de$,
$para$IF _payment_method IS NULL AND _formas IS NULL AND v_saldo_online = 0 THEN$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  IF v_subtotal = 0 AND v_forma IS NULL AND v_discount = 0 AND nullif(btrim(_coupon_code), '') IS NULL THEN
    v_coberta := private.brizu_quem_cobre(v_atendimento);
  END IF;
  IF v_coberta IS NOT NULL THEN
    v_forma := v_coberta;
  ELSIF v_subtotal <= 0 THEN
    RETURN QUERY$de$,
$para$  IF v_subtotal <= 0 THEN
    RETURN QUERY$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  v_forma text := _payment_method;
  v_coberta text;
$de$,
$para$  v_forma text := _payment_method;
$para$);
DROP FUNCTION private.brizu_quem_cobre(uuid);

-- a comanda fechada não muda de forma: só aqui, e só a sem cobrança
ALTER TABLE public.comandas DISABLE TRIGGER brizu_comanda_fechada_imutavel;
UPDATE public.comandas SET payment_method = NULL WHERE payment_method IN ('clube', 'pacote');
ALTER TABLE public.comandas ENABLE TRIGGER brizu_comanda_fechada_imutavel;
ALTER TABLE public.comandas DROP CONSTRAINT comandas_sem_cobranca_vale_zero;
-- tira só as duas formas da regra em vigor: a de outra migração fica
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                    WHERE c.conrelid = 'public.comandas'::regclass AND c.conname = 'comandas_payment_method_check');
BEGIN
  IF strpos(v_regra, ', ''clube''::text, ''pacote''::text') = 0 OR v_regra IS NULL THEN
    RAISE EXCEPTION '3560: a regra das formas da comanda não é a esperada: %', coalesce(v_regra, 'ausente');
  END IF;
  ALTER TABLE public.comandas DROP CONSTRAINT comandas_payment_method_check;
  EXECUTE 'ALTER TABLE public.comandas ADD CONSTRAINT comandas_payment_method_check '
    || replace(v_regra, ', ''clube''::text, ''pacote''::text', '');
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
