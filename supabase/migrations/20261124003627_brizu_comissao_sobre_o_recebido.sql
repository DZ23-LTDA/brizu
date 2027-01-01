-- Comissão sobre o valor RECEBIDO, não sobre o cheio (PLANO-BRIZU: cupom e promoção da loja, princípio da dona).
-- Decisão da dona (via orquestrador): o desconto da loja (manual, promoção ou cupom antigo da comanda) sai SÓ da
-- receita da loja e reduz a comissão de forma uniforme — a comissão nasce sobre o que a loja de fato recebeu, nunca
-- sobre o valor cheio. Antes daqui, brizu_criar_comissao_do_item (003558) usava i.total_cents (o cheio); agora usa a
-- base líquida, com o desconto rateado entre os serviços incluídos pela equipe.
--   - private.brizu_base_liquida_do_item rateia comandas.discount_cents entre os SERVIÇOS incluídos pela equipe
--     (kind='service' e incluido_por IS NOT NULL), proporcional ao total_cents de cada um; produto e item sem
--     comissão não absorvem; a base nunca fica negativa (greatest(0, ...));
--   - os três caminhos limpos ficam provados sobre o recebido: (1) promoção/cupom no AGENDAMENTO já deixam
--     appointments.price líquido, e a comissão da conclusão (on_appointment_completed) nasce sobre ele sem mudança
--     aqui; (2) serviço incluído na COMANDA pela equipe: base líquida rateada no fechamento, por esta migração;
--     (3) comanda AVULSA: idem, mesmo caminho do fechamento.
-- EXCEÇÃO documentada (comportamento atual mantido, sem retro-ajuste): o serviço que veio do AGENDAMENTO
-- (incluido_por IS NULL) já teve a comissão criada na conclusão, sobre appointments.price. Um desconto manual ou um
-- cupom ANTIGO da comanda aplicado DEPOIS, no fechamento, NÃO reajusta aquela comissão já criada, e esse serviço não
-- entra no rateio (ele tem incluido_por IS NULL, logo fica fora do denominador). O reajuste retroativo desse caso
-- estreito é follow-up próprio do orquestrador; esta migração só o documenta, não o toca. O subsistema de comissão
-- paga/questionada/corrigida/devolvida não é alterado.
-- A base líquida só muda o cálculo da base e do valor; o percentual, o índice único por item, o ON CONFLICT e a regra
-- de "o do serviço vale mesmo quando é zero" seguem como na 003558.
-- Desfazer: docs/deploy/rollback/20261124003627-desfaz-comissao-sobre-o-recebido.sql
-- Prova: tests/sql/comissao-sobre-o-recebido.sql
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

-- a base da comissão de um serviço incluído na comanda: o valor RECEBIDO daquele item
CREATE FUNCTION private.brizu_base_liquida_do_item(_item_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- Base = preço do item menos a parte do desconto da comanda que cabe a ele. O desconto da loja (manual,
  -- promoção ou cupom antigo da comanda) é rateado de forma uniforme entre os SERVIÇOS incluídos pela equipe
  -- (kind='service' e incluido_por IS NOT NULL), proporcional ao total_cents de cada um; produto não absorve;
  -- a base nunca fica negativa. O serviço vindo do agendamento (incluido_por IS NULL) fica FORA do denominador:
  -- a comissão dele já nasceu na conclusão, sobre appointments.price, e não é reajustada aqui (exceção documentada).
  SELECT CASE
           -- produto e serviço fora do rateio (incluído pelo agendamento) não absorvem desconto: devolvem o cheio.
           -- Hoje só serviços da equipe chegam aqui (o WHERE de brizu_criar_comissao_do_item), mas a guarda deixa a
           -- função correta para qualquer chamador e honra o contrato "produto e item sem comissão não absorvem".
           WHEN i.kind <> 'service' OR i.incluido_por IS NULL THEN i.total_cents
           WHEN coalesce(c.discount_cents, 0) <= 0 OR bt.base_total <= 0 THEN i.total_cents
           ELSE greatest(0, i.total_cents - round(c.discount_cents::numeric * i.total_cents / bt.base_total)::integer)
         END
    FROM public.comanda_items AS i
    JOIN public.comandas AS c ON c.id = i.comanda_id
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(j.total_cents), 0)::bigint AS base_total
        FROM public.comanda_items AS j
       WHERE j.comanda_id = i.comanda_id AND j.kind = 'service' AND j.incluido_por IS NOT NULL
    ) AS bt
   WHERE i.id = _item_id
$$;
COMMENT ON FUNCTION private.brizu_base_liquida_do_item(uuid) IS
  'Base líquida (valor recebido) da comissão de um serviço incluído na comanda: o preço do item menos a parte rateada do desconto da comanda entre os serviços incluídos pela equipe. Nunca negativa. Só informa; NÃO confere papel.';
REVOKE ALL ON FUNCTION private.brizu_base_liquida_do_item(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a comissão do item incluído passa a nascer sobre a base líquida, não sobre o cheio (i.total_cents)
SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$   CROSS JOIN LATERAL (SELECT coalesce(s.commission_pct, p.commission_pct) AS pct) AS x$de$,
$para$   CROSS JOIN LATERAL (SELECT coalesce(s.commission_pct, p.commission_pct) AS pct) AS x
   CROSS JOIN LATERAL (SELECT private.brizu_base_liquida_do_item(i.id) AS base_liq) AS b$para$);
SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$round(i.total_cents * x.pct / 10000, 2), 'pending', i.id, i.total_cents, x.pct$de$,
$para$round(b.base_liq * x.pct / 10000, 2), 'pending', i.id, b.base_liq, x.pct$para$);
SELECT pg_temp.trocar('private.brizu_criar_comissao_do_item(uuid, uuid)',
$de$AND round(i.total_cents * x.pct / 10000, 2) > 0$de$,
$para$AND round(b.base_liq * x.pct / 10000, 2) > 0$para$);

-- a lista "quem fez este serviço?" mostra a mesma base da comissão que vai nascer, e não pergunta pelo serviço que o
-- desconto zerou
SELECT pg_temp.trocar('private.brizu_servicos_sem_dono(uuid, uuid)',
$de$SELECT i.id, i.comanda_id, i.name, i.total_cents, c.closed_at$de$,
$para$SELECT i.id, i.comanda_id, i.name, private.brizu_base_liquida_do_item(i.id), c.closed_at$para$);
SELECT pg_temp.trocar('private.brizu_servicos_sem_dono(uuid, uuid)',
$de$AND i.professional_id IS NULL AND i.total_cents > 0$de$,
$para$AND i.professional_id IS NULL AND private.brizu_base_liquida_do_item(i.id) > 0$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
