-- Promoção da loja: desconto em serviços escolhidos, em dias escolhidos, numa janela de datas
-- (PLANO-BRIZU, cupons e promoções para os clientes da loja).
--   - a dona/sócia/gerência cadastra a promoção em /admin/promocoes (antes só avisos em shop_news);
--   - percentual ou valor fixo, como o cupom (public.dz23_coupon_discount decide o desconto);
--   - serviços escolhidos (service_ids vazio = todos) e dias da semana escolhidos (weekdays vazio = todos),
--     avaliados no RELÓGIO DA LOJA (private.brizu_dia_da_loja), não no do servidor;
--   - janela opcional starts_on/ends_on (nulo = sem limite daquele lado);
--   - o desconto sai SÓ da receita da loja. A base da comissão passa a ser o valor recebido onde a promoção
--     se aplica (ver migração do rateio no fechamento e o resgate no agendamento);
--   - não acumula com cupom: vale o maior desconto (decidido pelo orquestrador). A escolha de qual aplicar
--     é de quem chama (agendamento/fechamento), não desta tabela.
-- service_ids sem chave estrangeira (um serviço apagado só deixa de casar; não trava a promoção).
-- RLS espelha public.coupons: gerência lê; gerência com plano ativo cria/edita; ninguém apaga pela sessão
-- (desative em vez de apagar). O service_role faz tudo.
-- Desfazer: docs/deploy/rollback/20261124003625-desfaz-promocao-por-servico-e-dia.sql
-- Prova: tests/sql/cupom-e-promocao-no-agendamento.sql (seção P: RLS da tabela com
--   todas as personas, INSERT/UPDATE/DELETE, e a aplicabilidade por serviço/dia/janela)
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) o que fica guardado. IF NOT EXISTS: o desfazer deixa a tabela se ela tiver linhas
CREATE TABLE IF NOT EXISTS public.shop_promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'percent',
  value numeric NOT NULL,
  -- serviços a que a promoção vale; vazio = todos os serviços da loja
  service_ids uuid[] NOT NULL DEFAULT '{}',
  -- dias da semana (0=domingo ... 6=sábado, como extract(dow)); vazio = todos os dias
  weekdays integer[] NOT NULL DEFAULT '{}',
  starts_on date,
  ends_on date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT shop_promotions_name_length CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120))),
  CONSTRAINT shop_promotions_kind_check CHECK ((kind = ANY (ARRAY['percent'::text, 'fixed'::text]))),
  CONSTRAINT shop_promotions_value_domain CHECK (
    (((kind = 'percent'::text) AND (value > (0)::numeric) AND (value <= (100)::numeric))
     OR ((kind = 'fixed'::text) AND (value > (0)::numeric)))),
  -- só dias válidos (0..6); como conjunto, repetição é inofensiva
  CONSTRAINT shop_promotions_weekdays_domain CHECK ((weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6])),
  CONSTRAINT shop_promotions_janela_coerente CHECK (((starts_on IS NULL) OR (ends_on IS NULL) OR (ends_on >= starts_on)))
);
COMMENT ON TABLE public.shop_promotions IS
  'Promoção da loja: desconto em serviços e dias escolhidos, numa janela de datas. service_ids/weekdays vazios = todos. Dias no relógio da loja.';
CREATE INDEX IF NOT EXISTS shop_promotions_shop_idx ON public.shop_promotions (shop_id) WHERE active;

ALTER TABLE public.shop_promotions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "managers read promotions" ON public.shop_promotions
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));
CREATE POLICY "managers create promotions" ON public.shop_promotions
  FOR INSERT TO authenticated
  WITH CHECK ((public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id)));
CREATE POLICY "managers update promotions" ON public.shop_promotions
  FOR UPDATE TO authenticated
  USING ((public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id)))
  WITH CHECK ((public.is_shop_manager(shop_id, auth.uid()) AND public.dz23_can_write(shop_id)));

GRANT SELECT, INSERT, UPDATE ON TABLE public.shop_promotions TO authenticated;
GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.shop_promotions TO service_role;
-- tabela nova nasce fechada à sessão de suporte da plataforma (003453)
SELECT private.brizu_suporte_fechar_tabelas();

-- 2) o desconto aplicável a um serviço numa data, no relógio da loja. Helper privado: só as rotinas de
-- agendamento e fechamento chamam (ambas SECURITY DEFINER). Devolve o MAIOR desconto entre as promoções que
-- valem (não acumula entre promoções); quem chama decide cupom x promoção (o maior).
CREATE FUNCTION private.brizu_promocao_aplicavel(
  _shop_id uuid, _service_id uuid, _quando timestamp with time zone, _subtotal_cents integer
) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(max(public.dz23_coupon_discount(p.kind, p.value, greatest(_subtotal_cents, 0))), 0)
    FROM public.shop_promotions AS p
   CROSS JOIN LATERAL (SELECT private.brizu_dia_da_loja(_shop_id, _quando) AS dia) AS d
   WHERE p.shop_id = _shop_id
     AND p.active
     AND (cardinality(p.service_ids) = 0 OR _service_id = ANY (p.service_ids))
     AND (cardinality(p.weekdays) = 0 OR extract(dow FROM d.dia)::integer = ANY (p.weekdays))
     AND (p.starts_on IS NULL OR d.dia >= p.starts_on)
     AND (p.ends_on IS NULL OR d.dia <= p.ends_on)
$$;
COMMENT ON FUNCTION private.brizu_promocao_aplicavel(uuid, uuid, timestamp with time zone, integer) IS
  'Maior desconto de promoção da loja para um serviço numa data (relógio da loja). 0 se nenhuma vale. Não acumula promoções.';
REVOKE ALL ON FUNCTION private.brizu_promocao_aplicavel(uuid, uuid, timestamp with time zone, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
