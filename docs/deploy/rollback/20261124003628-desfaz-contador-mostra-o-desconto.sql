-- Desfaz 20261124003628_brizu_contador_mostra_o_desconto.sql
-- Tira do export do contador as peças cheio/desconto e o total descontos_dados_centavos, e remove os joins/lateral
-- que calculam o desconto. Reverte na ordem inversa: primeiro quem usa l.desconto_centavos, depois a coluna, por fim
-- os joins — para o CREATE OR REPLACE do trocar seguir válido a cada passo.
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

SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$             'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(cp.liquido), 0)::bigint FROM comissoes_pagas cp),
             'descontos_dados_centavos', (SELECT coalesce(pg_catalog.sum(l.desconto_centavos) FILTER (WHERE l.kind = 'income'), 0)::bigint FROM livro l)))$de$,
$para$             'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(cp.liquido), 0)::bigint FROM comissoes_pagas cp)))$para$);

SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$                      'atendimento', pg_catalog.left(l.atendimento::text, 8), 'comanda', pg_catalog.left(l.comanda::text, 8),
                      'cheio', (l.amount_cents + l.desconto_centavos), 'desconto', l.desconto_centavos$de$,
$para$                      'atendimento', pg_catalog.left(l.atendimento::text, 8), 'comanda', pg_catalog.left(l.comanda::text, 8)$para$);

SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$           coalesce(f.comanda_id, r.comanda_id) AS comanda,
           d.desconto AS desconto_centavos
      FROM public.finance_entries f$de$,
$para$           coalesce(f.comanda_id, r.comanda_id) AS comanda
      FROM public.finance_entries f$para$);

SELECT pg_temp.trocar('public.brizu_exportar_para_o_contador(uuid, date, date)',
$de$      LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
      LEFT JOIN public.comandas cm ON cm.id = f.comanda_id AND cm.shop_id = f.shop_id
      LEFT JOIN public.appointments ap ON ap.id = coalesce(f.appointment_id, cm.appointment_id) AND ap.shop_id = f.shop_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN f.kind <> 'income' OR f.devolve_receita_id IS NOT NULL THEN 0
                 WHEN cm.id IS NOT NULL THEN coalesce(cm.discount_cents, 0) + CASE WHEN EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.comanda_id = cm.id AND i.kind = 'service' AND i.service_id = ap.service_id) THEN coalesce(ap.desconto_cents, 0) ELSE 0 END
                 ELSE coalesce(ap.desconto_cents, 0)
               END AS desconto) AS d
     WHERE f.shop_id = _shop_id$de$,
$para$      LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
     WHERE f.shop_id = _shop_id$para$);

COMMENT ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) IS
  'Receitas, despesas, devoluções e comissões do período (dias no relógio do estabelecimento, as duas pontas incluídas) para o arquivo do contador. Só a dona e a sócia, com login dos últimos 15 minutos; grava o registro e avisa a dona por e-mail. 5 por hora, por pessoa e estabelecimento.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
