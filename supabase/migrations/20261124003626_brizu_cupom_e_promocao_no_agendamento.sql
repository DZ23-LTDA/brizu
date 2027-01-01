-- Cupom e promoção valem no AGENDAMENTO ONLINE, não só no fechamento da comanda
-- (PLANO-BRIZU, cupons e promoções da loja). Corrige a divergência: /admin/cupons promete "agendamento
-- online", mas o cupom só saía no fechamento.
-- Desenho (desconto embutido no preço líquido do atendimento, para tudo a jusante herdar o líquido):
--   - o atendimento ganha preco_cheio_cents (o preço antes do desconto) e desconto_cents (o desconto dado
--     no agendamento). price passa a ser o LÍQUIDO (cheio - desconto). abrir_comanda já cria o item com
--     a.price, e a comissão da conclusão (on_appointment_completed) já usa price → ambos ficam sobre o
--     líquido SEM retro-ajuste;
--   - PROMOÇÃO: aplica sozinha no agendamento online (private.brizu_aplicar_promocao, chamada no fim de
--     book_appointment_customer e book_appointment_guest_com_reserva). Não consome nada (promoção não tem
--     teto de uso);
--   - CUPOM (código): o cliente dono (ou a equipe) resgata pela RPC brizu_resgatar_cupom_no_agendamento, com
--     o atendimento ainda não concluído. Não acumula com a promoção: só vale se o cupom bate o desconto
--     atual. Idempotente por appointment (índice único + trava do cupom);
--   - o desconto sai SÓ da receita da loja. O Brizu não arca com o que a loja deu.
-- Vale o maior no fechamento (NÃO acumula): o cupom no fechamento da comanda aplica só o EXCEDENTE sobre o
-- desconto já embutido no atendimento (promoção/cupom do agendamento). Cupom menor ou igual ao embutido não
-- desconta mais nada nem é gasto; o cliente recebe o MAIOR desconto, nunca a soma. Trocar o cupom no agendamento
-- por um melhor devolve o uso do descartado. O cupom segue valendo no fechamento (caminho antigo) da comanda avulsa.
-- Patches por pg_temp.trocar (funções vigentes): dz23_redeem_coupon (schema inicial), book_appointment_customer
-- e book_appointment_guest_com_reserva (20261124003165).
-- Desfazer: docs/deploy/rollback/20261124003626-desfaz-cupom-e-promocao-no-agendamento.sql
-- Prova: tests/sql/cupom-e-promocao-no-agendamento.sql e tests/sql/cupom-agendamento-concorrencia.sh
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

-- 1) o atendimento guarda o preço cheio e o desconto do agendamento. price já é o líquido.
ALTER TABLE public.appointments
  ADD COLUMN preco_cheio_cents integer,
  ADD COLUMN desconto_cents integer NOT NULL DEFAULT 0;
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_desconto_dominio CHECK (
    (desconto_cents >= 0)
    AND ((preco_cheio_cents IS NULL AND desconto_cents = 0)
         OR (preco_cheio_cents IS NOT NULL AND preco_cheio_cents >= 0 AND desconto_cents <= preco_cheio_cents)));
COMMENT ON COLUMN public.appointments.preco_cheio_cents IS
  'Preço antes do desconto do agendamento (centavos). Nulo = sem desconto; aí price é o próprio preço.';
COMMENT ON COLUMN public.appointments.desconto_cents IS
  'Desconto de cupom/promoção dado no agendamento (centavos). price = cheio - desconto. Sai só da receita da loja.';
-- coluna nova de appointments só sai pela API com GRANT próprio (003460); a política de linha decide quem vê, e
-- gravar direto continua fechado
GRANT SELECT (preco_cheio_cents, desconto_cents) ON TABLE public.appointments TO authenticated;

-- 2) idempotência do resgate NO AGENDAMENTO por atendimento. Dois resgates do mesmo cupom no mesmo atendimento
-- não passam. Parcial em comanda_id IS NULL: cobre SÓ a redenção de agendamento — a do FECHAMENTO
-- (dz23_redeem_coupon, comanda_id NOT NULL, que também grava appointment_id) tem o índice próprio
-- coupon_redemptions_coupon_comanda_key e NÃO pode colidir com esta (senão a venda abortaria quando o mesmo
-- cupom é resgatado no agendamento e reaplicado no fechamento sobre itens a mais).
CREATE UNIQUE INDEX IF NOT EXISTS coupon_redemptions_coupon_appointment_key
  ON public.coupon_redemptions (coupon_id, appointment_id) WHERE comanda_id IS NULL AND appointment_id IS NOT NULL;

-- 3) aplica a promoção da loja a um atendimento ainda não cobrado. Idempotente (só se desconto_cents = 0).
-- Devolve o desconto aplicado (0 se nenhuma vale). Promoção não consome nada.
CREATE FUNCTION private.brizu_aplicar_promocao(_appointment_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  v_cheio integer;
  v_disc integer;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = _appointment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- só em atendimento ainda cobrável, com preço, e sem desconto já aplicado
  IF a.status IN ('completed', 'canceled', 'no_show')
     OR coalesce(a.desconto_cents, 0) <> 0
     OR coalesce(a.price, 0) <= 0 THEN
    RETURN 0;
  END IF;
  v_cheio := round(a.price * 100)::integer;
  v_disc := private.brizu_promocao_aplicavel(a.shop_id, a.service_id, a.starts_at, v_cheio);
  IF v_disc <= 0 THEN RETURN 0; END IF;
  UPDATE public.appointments
     SET preco_cheio_cents = v_cheio,
         desconto_cents = v_disc,
         price = round((v_cheio - v_disc)::numeric / 100.0, 2),
         updated_at = now()
   WHERE id = _appointment_id;
  RETURN v_disc;
END;
$$;
COMMENT ON FUNCTION private.brizu_aplicar_promocao(uuid) IS
  'Aplica a promoção da loja a um atendimento cobrável sem desconto ainda. Embute no preço líquido. Idempotente.';
REVOKE ALL ON FUNCTION private.brizu_aplicar_promocao(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 5) o cliente dono (ou a equipe) resgata o cupom no agendamento. Consome inline (o redeem de comanda
-- barraria o cliente no is_shop_member). Não acumula com a promoção: só vale se bate o desconto atual.
CREATE FUNCTION public.brizu_resgatar_cupom_no_agendamento(_appointment_id uuid, _code text)
    RETURNS TABLE(ok boolean, discount_cents integer, price numeric, reason text)
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  a public.appointments%ROWTYPE;
  c public.coupons%ROWTYPE;
  v_cheio integer;
  v_atual integer;
  v_cupom integer;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;

  SELECT * INTO a FROM public.appointments WHERE id = _appointment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, NULL::numeric, 'atendimento_nao_encontrado'; RETURN; END IF;

  -- o cliente dono do atendimento, ou a equipe da loja
  IF NOT (public.is_shop_member(a.shop_id, auth.uid())
          OR EXISTS (SELECT 1 FROM public.clients cl
                      WHERE cl.id = a.client_id AND cl.shop_id = a.shop_id
                        AND (cl.auth_user_id = auth.uid() OR cl.user_id = auth.uid())
                        -- aparelho a confirmar não alcança horário que a própria tela não mostra
                        AND public.brizu_horario_mostra(a.id))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- sem plano que aceite escrita, nada novo começa; o motivo é o mesmo do horário encerrado, para o cliente não
  -- ficar sabendo da situação do estabelecimento
  IF a.status IN ('completed', 'canceled', 'no_show') OR NOT private.brizu_loja_aceita_escrita(a.shop_id) THEN
    RETURN QUERY SELECT false, coalesce(a.desconto_cents, 0), a.price, 'agendamento_nao_ajustavel'; RETURN;
  END IF;
  -- Comanda já aberta/fechada para o atendimento: o cupom vai pelo fechamento (dz23_redeem_coupon),
  -- não por aqui. Sem isto, (1) a comanda já copiou appointments.price para os itens e um resgate mudaria
  -- só o atendimento — a comanda fecharia no valor antigo; e (2) a troca de cupom abaixo mexeria na redenção
  -- gravada pelo fechamento (que também tem appointment_id). O resgate no agendamento é só ANTES da comanda.
  IF EXISTS (SELECT 1 FROM public.comandas k WHERE k.appointment_id = _appointment_id AND k.status <> 'canceled') THEN
    RETURN QUERY SELECT false, coalesce(a.desconto_cents, 0), a.price, 'ja_tem_comanda'; RETURN;
  END IF;
  IF coalesce(a.price, 0) <= 0 THEN
    RETURN QUERY SELECT false, 0, a.price, 'sem_valor'; RETURN;
  END IF;

  v_cheio := coalesce(a.preco_cheio_cents, round(a.price * 100)::integer);
  v_atual := coalesce(a.desconto_cents, 0);

  -- trava o cupom: fecha a corrida com o fechamento e com outro resgate
  SELECT * INTO c FROM public.coupons
   WHERE shop_id = a.shop_id AND upper(btrim(code)) = upper(btrim(_code))
   FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 0, a.price, 'nao_encontrado'; RETURN; END IF;
  IF NOT coalesce(c.active, false) THEN RETURN QUERY SELECT false, 0, a.price, 'inativo'; RETURN; END IF;
  IF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN
    RETURN QUERY SELECT false, 0, a.price, 'expirado'; RETURN;
  END IF;

  -- idempotente por atendimento: já resgatado AQUI (no agendamento, comanda_id IS NULL) devolve o mesmo, sem
  -- contar de novo. O escopo comanda_id IS NULL casa o da limpeza/troca e o do índice parcial: uma redenção
  -- de fechamento (comanda_id NOT NULL) nunca é confundida com a de agendamento.
  SELECT r.id INTO v_id
    FROM public.coupon_redemptions r
   WHERE r.coupon_id = c.id AND r.appointment_id = _appointment_id AND r.comanda_id IS NULL
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT true, coalesce(a.desconto_cents, 0), a.price, 'ja_resgatado_neste_agendamento'; RETURN;
  END IF;

  IF c.max_uses IS NOT NULL AND coalesce(c.used_count, 0) >= c.max_uses THEN
    RETURN QUERY SELECT false, 0, a.price, 'limite_atingido'; RETURN;
  END IF;

  v_cupom := public.dz23_coupon_discount(c.kind, c.value, v_cheio);
  -- não acumula: só vale a pena se bate o desconto atual (promoção já aplicada)
  IF v_cupom <= v_atual THEN
    RETURN QUERY SELECT false, v_atual, a.price, 'desconto_atual_maior'; RETURN;
  END IF;

  -- trocar por um cupom melhor: devolve o uso do cupom ANTERIOR deste atendimento (não queima o descartado).
  -- O atendimento está travado (FOR UPDATE), então ninguém mexe nos resgates dele enquanto isto roda; o UPDATE
  -- com greatest(...-1,0) é atômico por linha de cupom. Troca por cupom de agendamento é UX legítima, não gasta dois.
  UPDATE public.coupons AS co
     SET used_count = greatest(coalesce(co.used_count, 0) - 1, 0), updated_at = now()
   WHERE co.id IN (SELECT DISTINCT r.coupon_id FROM public.coupon_redemptions r
                    WHERE r.appointment_id = _appointment_id AND r.comanda_id IS NULL AND r.coupon_id <> c.id);
  DELETE FROM public.coupon_redemptions
   WHERE appointment_id = _appointment_id AND comanda_id IS NULL AND coupon_id <> c.id;

  INSERT INTO public.coupon_redemptions
    (shop_id, coupon_id, comanda_id, appointment_id, client_id, subtotal_cents, discount_cents, redeemed_by)
  VALUES (a.shop_id, c.id, NULL, _appointment_id, a.client_id, v_cheio, v_cupom, auth.uid());
  UPDATE public.coupons SET used_count = coalesce(used_count, 0) + 1, updated_at = now() WHERE id = c.id;

  UPDATE public.appointments
     SET preco_cheio_cents = v_cheio,
         desconto_cents = v_cupom,
         price = round((v_cheio - v_cupom)::numeric / 100.0, 2),
         updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, v_cupom, round((v_cheio - v_cupom)::numeric / 100.0, 2), NULL::text;
END;
$$;
COMMENT ON FUNCTION public.brizu_resgatar_cupom_no_agendamento(uuid, text) IS
  'Resgata um cupom no agendamento (cliente dono ou equipe). Embute no preço líquido. Não acumula com promoção (vale o maior). Idempotente por atendimento.';
REVOKE ALL ON FUNCTION public.brizu_resgatar_cupom_no_agendamento(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_resgatar_cupom_no_agendamento(uuid, text) TO authenticated;

-- 5b) atendimento CANCELADO libera o cupom resgatado NO AGENDAMENTO (comanda_id IS NULL): devolve o uso e apaga a
-- redenção, para um cupom limitado não ficar queimado por um horário que não aconteceu (senão dava para drenar o
-- limite resgatando e cancelando em sequência). A FALTA (no_show) NÃO devolve: o horário foi reservado e perdido por
-- culpa do cliente, e "desfazer falta" (brizu_desfazer_falta) reabre o atendimento para concluir — devolver na falta
-- deixaria concluir COM desconto e o cupom de volta ao estoque. O cancelamento é terminal (nada reativa um cancelado),
-- então não há volta a recontar. Não mexe no price (cancelado não cobra; o price fica como estava). A redenção do
-- FECHAMENTO (comanda_id NOT NULL) não é tocada — o cancelamento da comanda cuida do cupom dela.
CREATE FUNCTION private.brizu_libera_cupom_do_agendamento() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog' AS $$
BEGIN
  UPDATE public.coupons co
     SET used_count = greatest(coalesce(co.used_count, 0) - 1, 0), updated_at = now()
   WHERE co.id IN (SELECT r.coupon_id FROM public.coupon_redemptions r
                    WHERE r.appointment_id = NEW.id AND r.comanda_id IS NULL);
  DELETE FROM public.coupon_redemptions
   WHERE appointment_id = NEW.id AND comanda_id IS NULL;
  RETURN NEW;
END;
$$;
COMMENT ON FUNCTION private.brizu_libera_cupom_do_agendamento() IS
  'Gatilho: atendimento CANCELADO devolve o uso e apaga a redenção do cupom resgatado no agendamento (a falta/no_show não devolve).';
REVOKE ALL ON FUNCTION private.brizu_libera_cupom_do_agendamento() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_libera_cupom_do_agendamento
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'canceled')
  EXECUTE FUNCTION private.brizu_libera_cupom_do_agendamento();

-- 6) vale o maior no fechamento (NÃO acumula): o cupom aplica só o EXCEDENTE sobre o desconto já embutido no
-- atendimento desta comanda (promoção OU cupom do agendamento, em appointments.desconto_cents). Cupom menor ou
-- igual ao embutido não desconta mais nada NEM é gasto — o cliente recebe o MAIOR desconto, nunca a soma.
-- Comanda avulsa/sem atendimento: embutido 0, o cupom aplica normal. (Para comanda com vários itens, a guarda usa
-- o desconto do atendimento daquela comanda; o caso comum é a comanda ser só o serviço do atendimento.)
-- variável para o desconto já embutido no atendimento da comanda
SELECT pg_temp.trocar('public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid)',
$de$DECLARE c public.coupons%ROWTYPE; v_disc integer; v_id uuid;$de$,
$para$DECLARE c public.coupons%ROWTYPE; v_disc integer; v_id uuid; v_embed integer := 0;$para$);
-- calcula o desconto do cupom sobre o CHEIO (subtotal + embutido), não sobre o líquido, para o "vale o maior"
-- fechar em max(embutido, cupom-sobre-o-cheio) também em cupom PERCENTUAL. Aplica só o excedente sobre o embutido.
SELECT pg_temp.trocar('public.dz23_redeem_coupon(uuid, text, integer, uuid, uuid, uuid)',
$de$  v_disc := public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents);$de$,
$para$  -- o embutido só conta se o serviço do atendimento (que carrega o desconto) está NESTA comanda. Comanda ligada
  -- ao atendimento mas só com produto é venda à parte: o desconto do atendimento não está no subtotal, não capa.
  v_embed := CASE WHEN _comanda_id IS NULL THEN 0
                  ELSE coalesce((SELECT a.desconto_cents
                                   FROM public.comandas k
                                   JOIN public.appointments a ON a.id = k.appointment_id
                                  WHERE k.id = _comanda_id
                                    AND EXISTS (SELECT 1 FROM public.comanda_items i
                                                 WHERE i.comanda_id = k.id AND i.kind = 'service'
                                                   AND i.service_id = a.service_id)), 0) END;
  -- cupom sobre o cheio (subtotal + o que a promoção/cupom do agendamento já tirou), menos o embutido
  v_disc := greatest(0, public.dz23_coupon_discount(c.kind, c.value, _subtotal_cents + v_embed) - v_embed);
  IF v_disc = 0 THEN
    RETURN QUERY SELECT true, 0, 'promocao_maior_ou_igual', NULL::uuid; RETURN;
  END IF;$para$);

-- 7) a promoção aplica sozinha no agendamento online (cliente logado e convidado), logo após criar o atendimento
SELECT pg_temp.trocar('public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text)',
$de$  ) RETURNING id INTO _appointment;$de$,
$para$  ) RETURNING id INTO _appointment;

  PERFORM private.brizu_aplicar_promocao(_appointment);$para$);

-- o INSERT do convidado fica no NÚCLEO book_appointment_guest (o _com_reserva é um wrapper que delega a ele)
SELECT pg_temp.trocar('public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text)',
$de$  ) RETURNING id INTO _appointment;$de$,
$para$  ) RETURNING id INTO _appointment;

  PERFORM private.brizu_aplicar_promocao(_appointment);$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
