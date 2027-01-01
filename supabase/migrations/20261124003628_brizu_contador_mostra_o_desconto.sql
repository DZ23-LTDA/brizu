-- O arquivo do contador mostra o desconto da loja: cada receita vira três peças — valor cheio, desconto e valor
-- recebido (PLANO-BRIZU: cupom e promoção da loja; decisão da dona de o desconto nunca ficar invisível).
-- Antes, a receita saía só pelo valor RECEBIDO (líquido): a conclusão lança appointments.price e o fechamento lança
-- comandas.total_cents, ambos já líquidos, então o desconto não aparecia em lugar nenhum do arquivo.
-- Agora cada linha de receita leva 'desconto' e 'cheio' (= recebido + desconto), sem mudar o RECEBIDO nem os totais de
-- receita: o recebido continua sendo o único valor somado, logo nada conta em dobro; cheio e desconto são informativos.
--   - comanda: desconto = comandas.discount_cents + (promoção/cupom do agendamento vinculado, appointments.desconto_cents,
--     que já está embutida no preço dos itens); cheio = recebido + desconto. Assim o arquivo mostra o desconto da comanda
--     E a promoção do agendamento que virou aquela comanda;
--   - atendimento concluído sem comanda: desconto = appointments.desconto_cents; cheio = recebido + desconto
--     (= appointments.preco_cheio_cents, pois recebido = price*100 = cheio - desconto);
--   - receita sem venda (lançamento manual), despesa, devolução e contestação: desconto 0, cheio = o próprio valor.
-- Um total novo e informativo 'descontos_dados_centavos' soma o desconto das receitas do período. Não altera
-- receitas/despesas/devoluções/comissões, nem a régua que o arquivo tem de fechar com os Relatórios.
-- Troca por trecho a definição vigente (só a 003598 a define). Nenhuma coluna nova; nenhuma função pública nova.
-- Desfazer: docs/deploy/rollback/20261124003628-desfaz-contador-mostra-o-desconto.sql
-- Prova: tests/sql/exportar-para-o-contador.sql (seção do desconto)
BEGIN;
SET LOCAL lock_timeout = '10s';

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

-- 1) junta a comanda e o atendimento da receita e calcula o desconto embutido. A promoção/cupom do
--    agendamento (ap.desconto_cents) só entra quando o SERVIÇO do atendimento está NESTA comanda
--    (mesma guarda da 003626): comanda só de produto, ou receita que não inclui o serviço, não herda o
--    desconto do atendimento — senão ele seria mal atribuído ou contado em dobro entre linhas da comanda.
SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$      LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
     WHERE f.shop_id = _shop_id$de$,
$para$      LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
      LEFT JOIN public.comandas cm ON cm.id = f.comanda_id AND cm.shop_id = f.shop_id
      LEFT JOIN public.appointments ap ON ap.id = coalesce(f.appointment_id, cm.appointment_id) AND ap.shop_id = f.shop_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN f.kind <> 'income' OR f.devolve_receita_id IS NOT NULL THEN 0
                 WHEN cm.id IS NOT NULL THEN coalesce(cm.discount_cents, 0) + CASE WHEN EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.comanda_id = cm.id AND i.kind = 'service' AND i.service_id = ap.service_id) THEN coalesce(ap.desconto_cents, 0) ELSE 0 END
                 ELSE coalesce(ap.desconto_cents, 0)
               END AS desconto) AS d
     WHERE f.shop_id = _shop_id$para$);

-- 2) a coluna do desconto no SELECT do livro
SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$           coalesce(f.comanda_id, r.comanda_id) AS comanda
      FROM public.finance_entries f$de$,
$para$           coalesce(f.comanda_id, r.comanda_id) AS comanda,
           d.desconto AS desconto_centavos
      FROM public.finance_entries f$para$);

-- 3) cada receita leva cheio (= recebido + desconto) e desconto, sem mexer no recebido ('centavos')
SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$                      'atendimento', pg_catalog.left(l.atendimento::text, 8), 'comanda', pg_catalog.left(l.comanda::text, 8)$de$,
$para$                      'atendimento', pg_catalog.left(l.atendimento::text, 8), 'comanda', pg_catalog.left(l.comanda::text, 8),
                      'cheio', (l.amount_cents + l.desconto_centavos), 'desconto', l.desconto_centavos$para$);

-- 4) total informativo de descontos dados (só receitas); não entra em nenhuma outra conta
SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$             'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(cp.liquido), 0)::bigint FROM comissoes_pagas cp)))$de$,
$para$             'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(cp.liquido), 0)::bigint FROM comissoes_pagas cp),
             'descontos_dados_centavos', (SELECT coalesce(pg_catalog.sum(l.desconto_centavos) FILTER (WHERE l.kind = 'income'), 0)::bigint FROM livro l)))$para$);

COMMENT ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) IS
  'Receitas, despesas, devoluções e comissões do período (dias no relógio do estabelecimento, as duas pontas incluídas) para o arquivo do contador. Cada receita leva o valor cheio, o desconto e o recebido (só o recebido soma; o desconto da loja nunca fica invisível). Só a dona e a sócia, com login dos últimos 15 minutos; grava o registro e avisa a dona por e-mail. 5 por hora, por pessoa e estabelecimento.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
