-- Brizu 1.255: o recibo do cliente leva o preço de cada item, o pago no local por forma (003465) e a gorjeta
-- (003483). A gorjeta é do profissional: fica fora do subtotal e do total do serviço. Nada novo é exposto a quem
-- não podia ler o recibo: a posse continua a da 003430.
-- Depende de 003430, 003465 e 003483. A tela antiga ignora os campos novos; a nova aguenta a resposta sem eles.
-- Rollback: docs/deploy/rollback/20261124003517-desfaz-recibo-formas-e-gorjeta.sql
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

SELECT pg_temp.trocar('public.brizu_meu_recibo(uuid)',
  $de$jsonb_build_object('name', i.name, 'quantity', i.quantity, 'total_cents', i.total_cents)$de$,
  $para$jsonb_build_object('name', i.name, 'quantity', i.quantity, 'total_cents', i.total_cents,
                                          'unit_price_cents', i.unit_price_cents)$para$);

SELECT pg_temp.trocar('public.brizu_meu_recibo(uuid)',
  $de$'devolucoes', coalesce(($de$,
  $para$'formas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('forma', y.forma, 'centavos', y.centavos) ORDER BY y.forma)
        FROM (SELECT x.key AS forma, sum(x.value::text::integer) AS centavos
                FROM public.finance_entries f
               CROSS JOIN LATERAL jsonb_each(private.brizu_formas_da_receita(f.id)) x
               WHERE f.comanda_id = k.id AND f.shop_id = k.shop_id AND f.kind = 'income'
               GROUP BY x.key) y), '[]'::jsonb),
    'gorjetas', coalesce((
      SELECT jsonb_agg(jsonb_build_object('nome', g.profissional_nome, 'centavos', g.valor_cents, 'forma', g.forma,
                                          'devolvida', g.devolvida_em IS NOT NULL) ORDER BY g.registrada_em, g.id)
        FROM private.brizu_gorjetas g
       WHERE g.comanda_id = k.id AND g.shop_id = k.shop_id), '[]'::jsonb),
    'devolucoes', coalesce(($para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
