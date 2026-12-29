-- Desfaz 20261124003555 (pagar comissão vira despesa). Primeiro o app volta, depois este arquivo, ANTES do da 003547.
-- As despesas já lançadas FICAM no livro: são pagamentos que aconteceram. Havendo pagamento gravado, a tabela e a conta da gaveta também
-- ficam: sem elas, o caixa aberto passaria a cobrar de quem o fecha o dinheiro que já foi entregue. Daqui em diante, pagar comissão volta
-- a não lançar nada, até aplicar de novo.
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

DROP FUNCTION public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[]);
DROP FUNCTION public.brizu_comissoes_pagas(uuid);
-- as portas saem, e as rotinas de pagar voltam ao lugar delas
DROP FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint);
DROP FUNCTION public.dz23_pay_commissions(uuid[]);
ALTER FUNCTION private.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) SET SCHEMA public;
ALTER FUNCTION private.dz23_pay_commissions(uuid[]) SET SCHEMA public;
SELECT pg_temp.trocar('public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[])',
  'FROM private.dz23_pay_commissions(', 'FROM public.dz23_pay_commissions(');
SELECT pg_temp.trocar('public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[])',
  'PERFORM private.brizu_comissoes_pagar_todas(', 'PERFORM public.brizu_comissoes_pagar_todas(');
GRANT EXECUTE ON FUNCTION public.brizu_pagar_comissoes_com_adiantamento(uuid, uuid, bigint, bigint, bigint, bigint, timestamptz, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamptz, bigint, bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_pay_commissions(uuid[]) TO authenticated, service_role;

SELECT pg_temp.trocar('public.brizu_adiantamentos_no_caixa(uuid)',
$de$, 'voltou_cents', v_voltou,
                            'comissoes_cents', -private.brizu_comissoes_na_gaveta(_session_id))$de$,
$para$, 'voltou_cents', v_voltou)$para$);
COMMENT ON FUNCTION public.brizu_adiantamentos_no_caixa(uuid) IS
  'Quanto de adiantamento em dinheiro saiu e voltou nesta sessão de caixa, sem dizer de quem. Já está dentro do esperado. Equipe (is_shop_staff), depois de contar.';

DO $volta$
BEGIN
  -- travada antes da pergunta: um pagamento em andamento ou já aparece aqui ou falha sem a função
  LOCK TABLE private.brizu_pagamentos_de_comissao IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_pagamentos_de_comissao) THEN
    RAISE WARNING 'há pagamento gravado: a tabela e a conta da gaveta ficam';
  ELSE
    PERFORM pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_comissoes_na_gaveta(s.id)
         + private.brizu_adiantamentos_na_gaveta(s.id)
$de$,
$para$         + private.brizu_adiantamentos_na_gaveta(s.id)
$para$);
    DROP FUNCTION private.brizu_comissoes_na_gaveta(uuid);
    DROP TABLE private.brizu_pagamentos_de_comissao;
  END IF;
END;
$volta$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
