-- A comanda toda coberta pelo clube ou pelo pacote fecha sem cobrança (item 1.297), e a comanda fechada diz quando o dinheiro ficou fora do
-- caixa (item 1.293).
-- 1. O serviço já pago pelo clube (20261124003486) ou pelo pacote não vira item. Sem outro item, fechar respondia "comanda_sem_itens" e só
--    restava cancelar. Agora fecha com zero e a forma 'clube' ou 'pacote',
--    sem receita. O uso e a sessão já foram contados antes: fechar não conta de novo. Só quando a tela não manda forma, cupom nem
--    desconto: quem escolheu uma forma recebeu dinheiro por um item que saiu da comanda, e a recusa de antes vale.
-- 2. A comanda sem cobrança não é pagamento: fica fora do quadro "Pagamentos dos clientes" e da contagem que faz o ticket médio.
-- 3. brizu_devolucoes_da_comanda ganha 'coberta_por' (na aberta: dá para concluir sem cobrança) e 'fora_do_caixa' (na
--    fechada: recebeu dinheiro com o caixa fechado).
-- Depois da 20261124003486, da 20261124003483 e da 20261124003539. Rollback: docs/deploy/rollback/20261124003560-desfaz-concluir-sem-cobranca.sql.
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

-- soma as duas formas à regra em vigor: reescrever a lista apagaria a forma de outra migração
DO $$
DECLARE
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint AS c
                    WHERE c.conrelid = 'public.comandas'::regclass AND c.conname = 'comandas_payment_method_check');
BEGIN
  IF v_regra IS NULL OR v_regra !~ '^CHECK \(\(payment_method = ANY \(ARRAY\[(''[a-z_]+''::text(, )?)+\]\)\)\)$'
     OR v_regra ~ '''(clube|pacote)''' THEN
    RAISE EXCEPTION '3560: a regra das formas da comanda não é a esperada: %', coalesce(v_regra, 'ausente');
  END IF;
  ALTER TABLE public.comandas DROP CONSTRAINT comandas_payment_method_check;
  EXECUTE 'ALTER TABLE public.comandas ADD CONSTRAINT comandas_payment_method_check '
    || replace(v_regra, '])))', ', ''clube''::text, ''pacote''::text])))');
END $$;
-- separada: a lista de formas segue numa regra de uma coluna só, que é como tests/sql/suporte-texto-livre-tem-decisao.sql reconhece valor fixo
ALTER TABLE public.comandas ADD CONSTRAINT comandas_sem_cobranca_vale_zero
  CHECK (payment_method NOT IN ('clube', 'pacote') OR total_cents = 0);

-- quem já pagou o serviço deste atendimento: 'clube', 'pacote' ou nulo. A mesma regra na tela e no fechamento
CREATE FUNCTION private.brizu_quem_cobre(_appointment_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM private.usos_do_clube AS u WHERE u.appointment_id = _appointment_id) THEN 'clube'
           WHEN private.brizu_sessao_de_pacote(_appointment_id) IS NOT NULL THEN 'pacote'
         END
$$;
COMMENT ON FUNCTION private.brizu_quem_cobre(uuid) IS
  'Quem já pagou o serviço do atendimento: clube, pacote ou nulo. Só leitura: não conta uso nem baixa sessão.';
REVOKE ALL ON FUNCTION private.brizu_quem_cobre(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 1) fechar. O atendimento já está travado aqui: o uso do clube e a sessão não saem no meio
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  v_forma text := _payment_method;
$de$,
$para$  v_forma text := _payment_method;
  v_coberta text;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  IF v_subtotal <= 0 THEN
    RETURN QUERY$de$,
$para$  IF v_subtotal = 0 AND v_forma IS NULL AND v_discount = 0 AND nullif(btrim(_coupon_code), '') IS NULL THEN
    v_coberta := private.brizu_quem_cobre(v_atendimento);
  END IF;
  IF v_coberta IS NOT NULL THEN
    v_forma := v_coberta;
  ELSIF v_subtotal <= 0 THEN
    RETURN QUERY$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
  'IF _payment_method IS NULL AND _formas IS NULL AND v_saldo_online = 0 THEN',
  'IF v_forma IS NULL AND v_saldo_online = 0 THEN');

-- 2) o quadro de formas e o ticket médio
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$                    AND c.status = 'closed'
$de$,
$para$                    AND c.status = 'closed'
                    AND coalesce(c.payment_method, '') NOT IN ('clube', 'pacote')
$para$);
SELECT pg_temp.trocar('public.brizu_financeiro_pagamentos(uuid, timestamp with time zone, timestamp with time zone)',
$de$               AND n.status = 'closed'
$de$,
$para$               AND n.status = 'closed'
               AND coalesce(n.payment_method, '') NOT IN ('clube', 'pacote')
$para$);

-- 3) o que a tela da comanda lê
SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'pode_devolver', v_devolve,
$de$,
$para$    'pode_devolver', v_devolve,
    'coberta_por', CASE WHEN c.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM public.comanda_items AS i WHERE i.comanda_id = c.id AND i.total_cents <> 0)
      THEN private.brizu_quem_cobre(c.appointment_id) END,
    'fora_do_caixa', EXISTS (SELECT 1 FROM public.finance_entries AS f
                              WHERE f.comanda_id = c.id AND f.kind = 'income' AND f.cash_session_id IS NULL
                                AND private.brizu_formas_da_receita(f.id) ? 'cash'),
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
