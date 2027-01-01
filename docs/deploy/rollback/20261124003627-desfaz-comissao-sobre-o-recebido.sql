-- Desfaz 20261124003627_brizu_comissao_sobre_o_recebido.sql
-- Volta brizu_criar_comissao_do_item a calcular sobre o valor cheio (i.total_cents) e remove
-- private.brizu_base_liquida_do_item. Reverte primeiro as referências a b.base_liq e só depois tira o
-- lateral b, para o CREATE OR REPLACE do trocar continuar válido a cada passo.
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

SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$round(b.base_liq * x.pct / 10000, 2), 'pending', i.id, b.base_liq, x.pct$de$,
$para$round(i.total_cents * x.pct / 10000, 2), 'pending', i.id, i.total_cents, x.pct$para$);
SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$AND round(b.base_liq * x.pct / 10000, 2) > 0$de$,
$para$AND round(i.total_cents * x.pct / 10000, 2) > 0$para$);
SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$   CROSS JOIN LATERAL (SELECT coalesce(s.commission_pct, p.commission_pct) AS pct) AS x
   CROSS JOIN LATERAL (SELECT private.brizu_base_liquida_do_item(i.id) AS base_liq) AS b$de$,
$para$   CROSS JOIN LATERAL (SELECT coalesce(s.commission_pct, p.commission_pct) AS pct) AS x$para$);

SELECT pg_temp.trocar('private.brizu_servicos_sem_dono(uuid, uuid)',
$de$SELECT i.id, i.comanda_id, i.name, private.brizu_base_liquida_do_item(i.id), c.closed_at$de$,
$para$SELECT i.id, i.comanda_id, i.name, i.total_cents, c.closed_at$para$);
SELECT pg_temp.trocar('private.brizu_servicos_sem_dono(uuid, uuid)',
$de$AND i.professional_id IS NULL AND private.brizu_base_liquida_do_item(i.id) > 0$de$,
$para$AND i.professional_id IS NULL AND i.total_cents > 0$para$);

DROP FUNCTION private.brizu_base_liquida_do_item(uuid);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
