-- "Preços diferentes" sem aviso falso: serviço sem preço fixo, posto direto na comanda, não é preço mudado no balcão.
--
-- A lista da gestão (brizu_precos_diferentes, 20261124003372) comparava todo item com o preço do serviço. Com a
-- 20261124003200, "a combinar" vale zero no cadastro e "a partir de" é só o mínimo: qualquer cobrança normal aparecia como
-- diferença. O mesmo com o preço próprio do profissional da comanda.
--
-- Agora só entra na lista o que sai do anunciado: preço fixo diferente do serviço e do profissional, e "a partir de" cobrado
-- abaixo do mínimo. "A combinar" não tem referência, então nunca entra. O que já foi registrado não muda.
--
-- Desfazer: docs/deploy/rollback/20261124003442-desfaz-preco-sem-valor-fixo-nao-e-diferenca.sql
-- Prova: tests/sql/caixa-e-item-conferidos.sql, bloco 4b
BEGIN;
SET LOCAL lock_timeout = '5s';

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

SELECT pg_temp.trocar('private.brizu_item_da_comanda_registra()', $de$BEGIN
  -- o que veio no pedido$de$, $para$DECLARE
  v_tipo text;
  v_do_profissional integer;
BEGIN
  -- o que veio no pedido$para$);
SELECT pg_temp.trocar('private.brizu_item_da_comanda_registra()', $de$    SELECT round(s.price * 100)::integer, s.name INTO NEW.preco_cadastro_cents, NEW.name
      FROM public.services AS s WHERE s.id = NEW.service_id AND s.shop_id = NEW.shop_id;
$de$, $para$    SELECT s.name, s.preco_tipo, round(s.price * 100)::integer, round(ps.price * 100)::integer
      INTO NEW.name, v_tipo, NEW.preco_cadastro_cents, v_do_profissional
      FROM public.services AS s
      LEFT JOIN public.comandas AS c ON c.id = NEW.comanda_id AND c.shop_id = s.shop_id
      LEFT JOIN public.professional_services AS ps
        ON ps.service_id = s.id AND ps.shop_id = s.shop_id AND ps.professional_id = c.professional_id
     WHERE s.id = NEW.service_id AND s.shop_id = NEW.shop_id;
$para$);
SELECT pg_temp.trocar('private.brizu_item_da_comanda_registra()', $de$'servico_de_outra_loja' USING ERRCODE = '23503';
    END IF;
$de$, $para$'servico_de_outra_loja' USING ERRCODE = '23503';
    END IF;
    -- dentro do que o estabelecimento anuncia não é preço mudado no balcão: o cadastro "daquela hora" é o próprio valor
    IF v_tipo = 'a_combinar'
       OR NEW.unit_price_cents = v_do_profissional
       OR (v_tipo = 'a_partir_de' AND NEW.unit_price_cents >= coalesce(v_do_profissional, NEW.preco_cadastro_cents)) THEN
      NEW.preco_cadastro_cents := NEW.unit_price_cents;
    ELSIF v_tipo = 'a_partir_de' THEN
      -- abaixo do mínimo: a lista mostra o mínimo do profissional da comanda, não o do serviço
      NEW.preco_cadastro_cents := coalesce(v_do_profissional, NEW.preco_cadastro_cents);
    END IF;
$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMENT ON COLUMN public.comanda_items.preco_cadastro_cents IS
  'Preço do serviço ou produto no cadastro quando a equipe incluiu o item. Diferente de unit_price_cents = preço mudado no balcão. Serviço a combinar, a partir de (do mínimo para cima) ou com o preço do profissional da comanda: o próprio valor cobrado. Nulo: item avulso, vindo do agendamento ou anterior à 20261124003372. Só o banco grava.';

COMMIT;
