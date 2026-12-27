-- O livro bate com o dinheiro (migrações 20261124003156 e 20261124003161). A regra, em QUALQUER ordem de passos:
--
--   receitas menos devoluções = o que ficou online com o estabelecimento + o que entrou no balcão
--
-- Sorteia sequências de pagar online, abrir a comanda, incluir, cancelar, faltar, desfazer a falta, reativar, concluir,
-- fechar (com desconto), devolver online (confirma, falha, falha depois de confirmar), ficar com o valor, devolver no
-- balcão, desfazer, contestar, ganhar e perder a contestação, estornar no painel da Stripe (sem reverter o repasse, com parte e com tudo) e pagar depois da falta, pelas funções de verdade e com os papéis de verdade. A semente é fixa: a mesma rodada sempre sorteia o mesmo.
-- Depois de CADA passo compara o livro com uma conta feita aqui, só com o que a pessoa fez; no fim, todo valor pendente
-- recebe uma decisão, e a regra acima vale sem exceção. Quando reprova, diz a semente e os passos.
--
-- Pendente é o online que ainda não é receita de ninguém: o sinal de um atendimento em aberto, o que passou do preço (a
-- devolver) e o que chegou depois de concluir ou cobrar, até a dona decidir.
-- O estorno criado na Stripe que falha deixa o valor com a PLATAFORMA (docs.stripe.com/connect/destination-charges,
-- "Failed refunds"): o livro não volta, e estornar de novo espera o repasse ser refeito (20261124003396).
-- O passo "repasse" é a varredura: tira o repasse da contestação perdida, devolve o da que virou ganha e refaz o do estorno que
-- falhou. Em parte das sementes as duas regras estão desligadas, e então nada disso pode acontecer.
-- Fora do sorteio: pagamento que chega depois de cancelado, que a varredura devolve.
-- Roda como supabase_admin, numa transação, e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.servidor() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  EXECUTE 'SET LOCAL ROLE service_role';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
-- 0 a _n - 1, sempre o mesmo para a mesma chave
CREATE FUNCTION pg_temp.sorteia(_chave text, _n integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $f$
  SELECT ((hashtextextended(_chave, 3156) & 2147483647) % _n)::integer
$f$;
CREATE FUNCTION pg_temp.livro() RETURNS integer LANGUAGE sql STABLE AS $f$
  SELECT coalesce(sum(CASE f.kind WHEN 'income' THEN f.amount_cents ELSE -f.amount_cents END), 0)::integer
    FROM public.finance_entries AS f WHERE f.shop_id = pg_temp.id('loja')
$f$;
CREATE TEMP TABLE feitos (passo text) ON COMMIT DROP;
-- quanto da receita saiu com cada contestação
CREATE TEMP TABLE tirados (dp text PRIMARY KEY, valor integer) ON COMMIT DROP;
-- os termos aceitos, como a frente do aceite vai responder
CREATE OR REPLACE FUNCTION private.brizu_termos_aceitos(_shop_id uuid, _quando timestamptz) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
    AS $f$ SELECT nullif(current_setting('prova.termos', true), '')::integer $f$;
-- o repasse deste pagamento ainda está na mão da varredura
CREATE FUNCTION pg_temp.fora_de_casa(_pag uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT private.brizu_repasse_em_movimento(_pag)
$f$;

DO $$
DECLARE
  n text; v uuid; v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH n IN ARRAY ARRAY['dona', 'recepcao'] LOOP
    v := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v, 'prova-livro-' || v || '@teste.invalid', now());
    INSERT INTO ids VALUES (n, v);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], pg_temp.id('dona'), 'Prova Livro', 'prova-livro-' || gen_random_uuid(), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO ids VALUES ('loja', v_loja);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja, pg_temp.id('dona'), 'owner'), (v_loja, pg_temp.id('recepcao'), 'reception') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Prova', '61900000078') RETURNING id INTO v;
  INSERT INTO ids VALUES ('cliente', v);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana Prova') RETURNING id INTO v;
  INSERT INTO ids VALUES ('prof', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte Prova', 50, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('corte', v);
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Barba Prova', 13, 30) RETURNING id INTO v;
  INSERT INTO ids VALUES ('barba', v);
  INSERT INTO public.products (shop_id, name, price_cents) VALUES (v_loja, 'Pomada Prova', 700) RETURNING id INTO v;
  INSERT INTO ids VALUES ('pomada', v);
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status)
  VALUES (v_loja, pg_temp.id('dona'), 1000, 'open');
END $$;

-- _roteiro: os passos na ordem dada (caso fixo). Sem ele, sorteia pela semente
CREATE FUNCTION pg_temp.sequencia(_semente integer, _roteiro text[] DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  -- o que a pessoa fez, sem olhar o livro
  v_situacao text := 'confirmed';      -- do atendimento
  v_online integer := 0;               -- pago online menos o repasse que saiu do estabelecimento
  v_voltando integer := 0;             -- devoluções pedidas e sem resposta
  v_balcao integer := 0;               -- cobrado no balcão pelo atendimento
  v_avulso integer := 0;               -- vendas da comanda que não são o atendimento
  v_saiu integer := 0;                 -- devolvido no balcão
  v_fechadas uuid[] := '{}'; v_pagas integer[] := '{}'; -- cada comanda fechada e o que ainda há dela no balcão
  v_chaves uuid[] := '{}'; v_de integer[] := '{}'; v_quanto integer[] := '{}'; -- as devoluções de pé
  -- a receita do atendimento: nenhuma, retido, conclusao, comanda ou mantido (só o que a dona decidiu manter)
  v_receita text := 'nenhuma';
  v_teto integer := 0;                 -- online que já foi reconhecido como receita
  v_reconhecido integer := 0;          -- o mesmo, menos o que foi devolvido
  v_cobrado boolean := false;          -- a comanda do atendimento já fechou (mesmo com 100% de desconto)
  v_comanda text := 'nenhuma';         -- nenhuma, do_atendimento ou avulsa (só as abertas)
  v_itens integer := 0; v_servico integer := 0; v_barbas integer := 0;
  --
  c_preco constant integer := 5000;
  v_base integer := pg_temp.livro();
  v_atend uuid := gen_random_uuid(); v_comanda_id uuid; v_pag uuid; v_id uuid;
  v_inicio timestamptz := now() - interval '1 hour' - _semente * interval '2 minutes';
  v_feito text := ''; v_passo text; v_arg integer; v_i integer := 0; v_total_passos integer;
  v_valor integer; v_fora integer; v_total integer; v_saldo integer; v_falta_no_balcao integer; v_ok boolean; v_txt text;
  r record; v_devido integer; v_acertando boolean := false; v_deu text;
  v_regra constant boolean := _semente % 4 <> 0; -- contestação perdida sai do estabelecimento
  v_refaz constant boolean := _semente % 5 <> 0; -- o repasse do estorno que falhou volta
BEGIN
  PERFORM set_config('prova.termos', CASE WHEN v_regra THEN '1' ELSE '' END, true);
  UPDATE private.brizu_regra_da_contestacao SET ligada = v_regra, versao_dos_termos = 1, ligada_em = now() - interval '1 day', refazer_ligado = v_refaz;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v_atend, pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('prof'), pg_temp.id('corte'),
          v_inicio, v_inicio + interval '1 minute', c_preco / 100, 'confirmed');
  SET LOCAL session_replication_role = origin;
  v_total_passos := coalesce(cardinality(_roteiro), 8 + pg_temp.sorteia(_semente || ':quantos', 16));

  LOOP
    v_i := v_i + 1;
    v_deu := NULL;
    EXIT WHEN v_i > 60;
    v_arg := pg_temp.sorteia(_semente || ':' || v_i || ':valor', 1000);
    IF v_i <= v_total_passos THEN
      v_passo := coalesce(split_part(_roteiro[v_i], ' ', 1), (ARRAY[
        'pagar', 'pagar', 'abrir', 'abrir', 'produto', 'barba', 'cancelar', 'faltar', 'desfazer', 'reativar', 'reativar',
        'concluir', 'fechar', 'fechar', 'produto', 'devolver', 'devolver', 'confirma', 'confirma', 'falha', 'falha', 'desfaz_devolucao',
        'desfaz_devolucao', 'ficar', 'ficar', 'cancelar_e_devolver', 'cancelar_e_devolver', 'devolver_no_balcao',
        'devolver_no_balcao', 'devolver_no_balcao', 'desfazer_no_balcao', 'contestar', 'contestar', 'contesta_ganha', 'contesta_ganha',
        'contesta_perde', 'painel', 'painel', 'painel', 'pagar_tarde', 'pagar_tarde', 'repasse', 'repasse', 'repasse'])[1 + pg_temp.sorteia(_semente || ':' || v_i, 44)]);
      -- a devolução desfeita pela Stripe depois de confirmada é rara no sorteio: metade das confirmadas passa por ela
      IF _roteiro IS NULL AND _semente % 2 = 0 AND v_feito LIKE '%confirma%' AND v_feito NOT LIKE '%desfaz_devolucao%' THEN
        v_passo := 'desfaz_devolucao';
      ELSIF _roteiro IS NULL AND v_feito LIKE '%fechar%' AND v_feito NOT LIKE '%devolver_no_balcao%' THEN
        v_passo := 'devolver_no_balcao';
      ELSIF _roteiro IS NULL AND _semente % 3 = 0 AND v_feito LIKE '%devolver_no_balcao%' AND v_feito NOT LIKE '%desfazer_no_balcao%' THEN
        v_passo := 'desfazer_no_balcao';
      END IF;
      IF split_part(_roteiro[v_i], ' ', 2) <> '' THEN v_arg := split_part(_roteiro[v_i], ' ', 2)::integer; END IF;
    ELSE
      -- o acerto: cada valor pendente recebe uma decisão, até não sobrar nenhum
      v_acertando := true;
      PERFORM pg_temp.servidor();
      PERFORM public.brizu_repasses_a_fazer(500);
      RESET ROLE;
      IF EXISTS (SELECT 1 FROM public.customer_payment_disputes d JOIN public.customer_payments p ON p.id = d.payment_id
                  WHERE p.appointment_id = v_atend AND d.situacao = 'aberta') THEN
        v_passo := CASE WHEN v_arg % 2 = 0 THEN 'contesta_ganha' ELSE 'contesta_perde' END;
      ELSIF v_voltando > 0 THEN
        v_passo := CASE WHEN v_arg % 2 = 0 THEN 'falha' ELSE 'confirma' END;
      ELSIF EXISTS (SELECT 1 FROM private.brizu_repasses m JOIN public.customer_payments p ON p.id = m.payment_id
                     WHERE p.appointment_id = v_atend AND m.situacao IN ('reservado', 'enviado')) THEN
        v_passo := 'repasse';
      ELSIF EXISTS (SELECT 1 FROM public.customer_payment_refunds e JOIN public.customer_payments p ON p.id = e.payment_id
                     WHERE p.appointment_id = v_atend AND e.status IN ('FAILED', 'CANCELED') AND e.stripe_refund_id IS NULL AND e.conferida_em IS NULL) THEN
        v_passo := 'ficar';
      ELSIF v_situacao = 'confirmed' AND NOT v_cobrado THEN
        v_passo := CASE WHEN v_arg % 2 = 0 THEN 'cancelar' ELSE 'concluir' END;
      ELSIF v_comanda = 'avulsa' AND v_itens > 0 THEN
        v_passo := 'fechar';
      ELSIF v_online > v_reconhecido AND EXISTS (SELECT 1 FROM public.customer_payments p
              WHERE p.appointment_id = v_atend AND p.status <> 'CHARGEBACK' AND p.amount_cents > p.refunded_cents
                AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds e WHERE e.payment_id = p.id AND e.stripe_refund_id IS NOT NULL AND e.status IN ('FAILED', 'CANCELED') AND e.repasse_refeito_em IS NULL)) THEN
        v_passo := 'devolver'; v_arg := 999;
      ELSE
        EXIT;
      END IF;
    END IF;

    CASE v_passo
    WHEN 'pagar' THEN
      CONTINUE WHEN v_situacao IN ('canceled', 'no_show');
      -- 1 a 60 reais: abaixo, igual e acima do preço
      v_valor := CASE WHEN _roteiro IS NOT NULL THEN v_arg WHEN v_arg % 5 = 0 THEN c_preco ELSE 100 + v_arg * 6 END;
      INSERT INTO public.customer_payments
        (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
      VALUES (pg_temp.id('loja'), v_atend, pg_temp.id('cliente'), v_valor, 0, 'CARD', 'PAID', 'STRIPE',
              'pi_prova' || replace(gen_random_uuid()::text, '-', ''));
      v_online := v_online + v_valor;
      v_deu := v_valor::text;

    WHEN 'abrir' THEN
      PERFORM pg_temp.como(pg_temp.id('recepcao'));
      SELECT * INTO r FROM public.brizu_abrir_comanda_do_atendimento(pg_temp.id('loja'), v_atend);
      RESET SESSION AUTHORIZATION;
      CONTINUE WHEN r.situacao IS DISTINCT FROM 'nova';
      -- uma aberta por vez: a avulsa que ficou para trás fecha antes, na conta do sorteio
      IF v_comanda = 'avulsa' THEN
        PERFORM pg_temp.como(pg_temp.id('recepcao'));
        SELECT * INTO r FROM (SELECT f.ok, f.reason, r.comanda_id FROM public.dz23_close_comanda(pg_temp.id('loja'), v_comanda_id, 'pix', 0, NULL, NULL, 0) AS f) AS f;
        RESET SESSION AUTHORIZATION;
        IF r.ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: semente %: a avulsa não fechou (%) %', _semente, r.reason, v_feito; END IF;
        v_avulso := v_avulso + v_itens;
        v_fechadas := v_fechadas || v_comanda_id; v_pagas := v_pagas || v_itens;
      END IF;
      v_comanda := 'do_atendimento'; v_comanda_id := r.comanda_id;
      v_itens := c_preco; v_servico := c_preco; v_barbas := 0;
      v_deu := 'ok';

    WHEN 'produto', 'barba' THEN
      CONTINUE WHEN v_comanda = 'nenhuma';
      PERFORM pg_temp.como(pg_temp.id('recepcao'));
      INSERT INTO public.comanda_items (comanda_id, shop_id, kind, product_id, service_id, name, unit_price_cents, quantity, total_cents)
      SELECT v_comanda_id, pg_temp.id('loja'), CASE v_passo WHEN 'barba' THEN 'service' ELSE 'product' END,
             CASE v_passo WHEN 'barba' THEN NULL ELSE pg_temp.id('pomada') END,
             CASE v_passo WHEN 'barba' THEN pg_temp.id('barba') END,
             CASE v_passo WHEN 'barba' THEN 'Barba Prova' ELSE 'Pomada Prova' END, x, 1, x
        FROM (SELECT CASE v_passo WHEN 'barba' THEN 1300 ELSE 700 END AS x) AS x;
      RESET SESSION AUTHORIZATION;
      v_itens := v_itens + CASE v_passo WHEN 'barba' THEN 1300 ELSE 700 END;
      IF v_passo = 'barba' THEN v_barbas := v_barbas + 1; END IF;
      v_deu := 'ok';

    WHEN 'cancelar', 'faltar', 'cancelar_e_devolver' THEN
      CONTINUE WHEN v_situacao <> 'confirmed';
      IF v_passo = 'cancelar' THEN
        PERFORM pg_temp.como(pg_temp.id('recepcao'));
        SELECT x.ok INTO v_ok FROM public.cancel_appointment(v_atend, 'prova') AS x;
      ELSIF v_passo = 'faltar' THEN
        PERFORM pg_temp.como(pg_temp.id('recepcao'));
        v_ok := (public.brizu_mudar_status_atendimento(v_atend, 'no_show') ->> 'ok')::boolean;
      ELSE
        SELECT p.id, p.amount_cents - p.refunded_cents INTO v_pag, v_valor FROM public.customer_payments AS p
         WHERE p.appointment_id = v_atend AND p.amount_cents > p.refunded_cents AND p.status <> 'CHARGEBACK'
           AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds e WHERE e.payment_id = p.id) AND NOT pg_temp.fora_de_casa(p.id)
         ORDER BY p.provider_payment_id LIMIT 1;
        CONTINUE WHEN v_pag IS NULL;
        PERFORM pg_temp.como(pg_temp.id('dona'));
        v_ok := (public.brizu_cancelar_e_devolver(v_atend, v_pag, v_valor) ->> 'ok')::boolean;
        IF v_ok THEN v_voltando := v_voltando + v_valor; END IF;
        v_pag := NULL;
      END IF;
      RESET SESSION AUTHORIZATION;
      IF v_ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: semente %: % recusado depois de %', _semente, v_passo, v_feito; END IF;
      v_situacao := CASE v_passo WHEN 'faltar' THEN 'no_show' ELSE 'canceled' END;
      -- o serviço do atendimento sai da comanda; o resto vira venda avulsa
      IF v_comanda = 'do_atendimento' THEN
        v_itens := v_itens - v_servico; v_servico := 0;
        v_comanda := CASE WHEN v_itens > 0 THEN 'avulsa' ELSE 'nenhuma' END;
      END IF;
      -- o que ficou com a loja é receita
      IF v_receita = 'nenhuma' AND v_online > v_voltando THEN
        v_receita := 'retido'; v_teto := v_online - v_voltando; v_reconhecido := v_teto;
      END IF;
      v_deu := 'ok';

    WHEN 'desfazer', 'reativar' THEN
      CONTINUE WHEN v_situacao <> CASE v_passo WHEN 'desfazer' THEN 'no_show' ELSE 'canceled' END;
      IF v_passo = 'desfazer' THEN
        PERFORM pg_temp.como(pg_temp.id('dona'));
        v_txt := public.brizu_desfazer_falta(v_atend, 'marcada por engano') ->> 'code';
        RESET SESSION AUTHORIZATION;
        IF v_txt IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: semente %: desfazer recusado (%) depois de %', _semente, v_txt, v_feito; END IF;
      ELSE
        UPDATE public.appointments SET status = 'confirmed' WHERE id = v_atend;
      END IF;
      v_situacao := 'confirmed';
      IF v_receita = 'retido' THEN v_receita := 'nenhuma'; v_teto := 0; v_reconhecido := 0; END IF;
      v_deu := 'ok';

    WHEN 'concluir' THEN
      CONTINUE WHEN v_situacao <> 'confirmed';
      PERFORM pg_temp.servidor();
      PERFORM public.complete_appointment_with_consumption(v_atend, pg_temp.id('dona'));
      RESET ROLE;
      v_situacao := 'completed';
      IF NOT v_cobrado THEN
        v_receita := 'conclusao';
        v_teto := least(v_online - v_voltando, c_preco); v_reconhecido := v_teto;
        v_balcao := c_preco - v_teto;
      END IF;
      v_deu := 'ok';

    WHEN 'fechar' THEN
      CONTINUE WHEN v_comanda = 'nenhuma';
      -- nada, uma parte, quase tudo ou tudo de desconto
      v_valor := CASE WHEN _roteiro IS NOT NULL THEN v_arg
        ELSE (ARRAY[0, 0, v_itens / 3, v_itens - 300, v_itens])[1 + v_arg % 5] END;
      v_saldo := CASE WHEN v_comanda = 'do_atendimento' AND v_servico + v_barbas > 0 THEN v_online - v_voltando ELSE 0 END;
      PERFORM pg_temp.como(pg_temp.id('recepcao'));
      -- a tela manda o que leu, não o que esta conta espera
      SELECT * INTO r FROM public.dz23_close_comanda(pg_temp.id('loja'), v_comanda_id, 'pix', v_valor, NULL, NULL,
        coalesce((SELECT x.pago_cents FROM public.brizu_pago_online_da_comanda(pg_temp.id('loja'), v_comanda_id) AS x), 0),
        -- em metade dos fechamentos, com gorjeta: a conta do livro, conferida a cada passo, não pode mudar (20261124003483)
        _gorjetas => CASE WHEN v_arg % 2 = 1 THEN jsonb_build_array(jsonb_build_object('profissional', pg_temp.id('prof'), 'forma', CASE WHEN v_arg % 4 = 1 THEN 'cash' ELSE 'pix' END, 'valor_cents', 1 + v_arg)) END);
      RESET SESSION AUTHORIZATION;
      IF v_arg % 2 = 1 AND r.ok AND (SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.comanda_id = v_comanda_id) IS DISTINCT FROM 1 + v_arg THEN
        RAISE EXCEPTION 'FALHOU: semente %: a gorjeta não ficou registrada depois de %', _semente, v_feito;
      END IF;
      IF r.ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: semente %: fechar recusado (%) depois de %', _semente, r.reason, v_feito; END IF;
      v_total := v_itens - v_valor;
      IF v_comanda = 'do_atendimento' THEN
        -- a comanda assume a receita do atendimento: vale o que ela cobrou, e o online até esse total
        v_teto := least(v_saldo, v_total); v_reconhecido := v_teto;
        v_balcao := v_total - v_teto;
        v_receita := CASE WHEN v_total > 0 THEN 'comanda' ELSE 'nenhuma' END;
        v_cobrado := true;
        v_pagas := v_pagas || v_balcao;
      ELSE
        v_avulso := v_avulso + v_total;
        v_pagas := v_pagas || v_total;
      END IF;
      v_fechadas := v_fechadas || v_comanda_id;
      v_comanda := 'nenhuma'; v_itens := 0; v_servico := 0; v_barbas := 0;
      v_deu := v_valor::text;

    WHEN 'devolver' THEN
      SELECT p.id, p.amount_cents - p.refunded_cents - coalesce((SELECT sum(e.amount_cents) FROM public.customer_payment_refunds e
               WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0) AS saldo
        INTO r FROM public.customer_payments AS p WHERE p.appointment_id = v_atend AND p.status <> 'CHARGEBACK'
         AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds e WHERE e.payment_id = p.id AND e.stripe_refund_id IS NOT NULL AND e.status IN ('FAILED', 'CANCELED') AND e.repasse_refeito_em IS NULL)
         AND NOT pg_temp.fora_de_casa(p.id)
       ORDER BY 2 DESC, p.provider_payment_id LIMIT 1;
      CONTINUE WHEN r.saldo IS NULL OR r.saldo <= 0;
      v_valor := CASE WHEN _roteiro IS NOT NULL AND NOT v_acertando THEN v_arg WHEN v_arg % 3 = 0 THEN r.saldo
        ELSE greatest(1, r.saldo * v_arg / 1000) END;
      PERFORM pg_temp.servidor();
      PERFORM public.brizu_reservar_estorno(r.id, v_valor, 'prova-livro-' || gen_random_uuid(), pg_temp.id('dona'), true);
      RESET ROLE;
      v_voltando := v_voltando + v_valor;
      -- no acerto, a Stripe recusa: é o caso em que alguém precisa decidir
      v_deu := v_valor::text;

    WHEN 'confirma', 'falha', 'desfaz_devolucao' THEN
      SELECT e.id, e.amount_cents, e.stripe_refund_id, p.provider_payment_id INTO r
        FROM public.customer_payment_refunds AS e JOIN public.customer_payments AS p ON p.id = e.payment_id
       WHERE p.appointment_id = v_atend
         AND e.status = CASE v_passo WHEN 'desfaz_devolucao' THEN 'SUCCEEDED' ELSE 'RESERVED' END
       ORDER BY e.amount_cents, e.origem, e.idempotency_key LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      v_txt := CASE v_passo WHEN 'confirma' THEN 'succeeded' WHEN 'falha' THEN 'nao_criado' ELSE 'failed' END;
      PERFORM pg_temp.servidor();
      PERFORM public.brizu_aplicar_estorno(r.id, CASE WHEN v_passo <> 'falha' THEN coalesce(r.stripe_refund_id, 're_' || replace(r.id::text, '-', '')) END,
        v_txt, NULL, NULL, CASE WHEN v_passo <> 'falha' THEN r.provider_payment_id END);
      RESET ROLE;
      -- desfeita depois de criada na Stripe: o repasse que saiu está com a plataforma, e aqui nada muda
      IF v_passo <> 'desfaz_devolucao' THEN
        v_voltando := v_voltando - r.amount_cents;
        IF v_passo = 'confirma' THEN v_online := v_online - r.amount_cents; END IF;
      END IF;
      v_devido := 0;
      IF v_receita <> 'nenhuma' THEN v_reconhecido := least(v_teto, v_online); v_devido := v_teto - v_reconhecido; END IF;
      -- não saiu, num cancelado ou falta: ficou com a loja, é receita
      IF v_passo <> 'confirma' AND v_situacao IN ('canceled', 'no_show') AND v_receita IN ('nenhuma', 'retido')
         AND v_online - v_voltando + v_devido > v_teto THEN
        v_receita := 'retido'; v_teto := v_online - v_voltando + v_devido; v_reconhecido := v_teto - v_devido;
      END IF;
      v_deu := r.amount_cents::text;

    WHEN 'ficar' THEN
      SELECT e.id, e.amount_cents INTO r
        FROM public.customer_payment_refunds AS e JOIN public.customer_payments AS p ON p.id = e.payment_id
       WHERE p.appointment_id = v_atend AND e.status IN ('FAILED', 'CANCELED') AND e.stripe_refund_id IS NULL AND e.conferida_em IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.customer_payment_disputes d WHERE d.payment_id = p.id AND d.situacao = 'aberta')
       ORDER BY e.amount_cents, e.idempotency_key LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      PERFORM pg_temp.como(pg_temp.id('dona'));
      SELECT public.brizu_ficar_com_o_valor(r.id) INTO v_ok;
      RESET SESSION AUTHORIZATION;
      IF v_ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: semente %: ficar recusado depois de %', _semente, v_feito; END IF;
      -- o sinal de um atendimento em aberto continua sinal; o resto que ninguém reconheceu vira receita
      IF v_receita <> 'nenhuma' OR v_cobrado THEN
        v_fora := greatest(least(r.amount_cents, v_online - v_voltando - v_reconhecido), 0);
        IF v_fora > 0 AND v_receita = 'nenhuma' THEN v_receita := 'mantido'; END IF;
        v_teto := v_teto + v_fora; v_reconhecido := v_reconhecido + v_fora;
        -- concluído sem comanda: o preço foi pago online, e não no balcão como o livro supunha
        IF v_receita = 'conclusao' THEN v_balcao := v_balcao - least(v_fora, v_balcao); END IF;
      END IF;
      v_deu := r.amount_cents::text;

    WHEN 'painel' THEN
      SELECT p.id, p.provider_payment_id AS pi, p.amount_cents - p.refunded_cents - coalesce((SELECT sum(e.amount_cents) FROM public.customer_payment_refunds e
               WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0) AS saldo
        INTO r FROM public.customer_payments AS p WHERE p.appointment_id = v_atend AND p.status <> 'CHARGEBACK' AND NOT pg_temp.fora_de_casa(p.id)
       ORDER BY 3 DESC, p.provider_payment_id LIMIT 1;
      CONTINUE WHEN r.saldo IS NULL OR r.saldo <= 0;
      v_valor := CASE WHEN v_arg % 2 = 0 THEN r.saldo ELSE greatest(1, r.saldo * v_arg / 1000) END;
      -- quanto do repasse voltou: nada (o padrão do painel), uma parte ou tudo
      v_total := (ARRAY[0, v_valor / 3, v_valor])[1 + v_arg % 3];
      PERFORM pg_temp.servidor();
      SELECT x.situacao INTO v_txt FROM public.brizu_registrar_estorno_do_painel('re_painel' || replace(gen_random_uuid()::text, '-', ''),
        r.pi, v_valor, 'succeeded', v_total, NULL) AS x;
      RESET ROLE;
      IF v_txt IS DISTINCT FROM 'SUCCEEDED' THEN RAISE EXCEPTION 'FALHOU: semente %: painel deu % depois de %', _semente, v_txt, v_feito; END IF;
      v_online := v_online - v_total;
      IF v_receita <> 'nenhuma' THEN v_reconhecido := least(v_teto, v_online); END IF;
      v_deu := v_valor || ' com repasse ' || v_total;

    WHEN 'pagar_tarde' THEN
      CONTINUE WHEN v_situacao <> 'no_show';
      v_valor := 100 + v_arg * 6;
      INSERT INTO public.customer_payments
        (shop_id, appointment_id, client_id, amount_cents, deposit_amount_cents, method, status, provider, provider_payment_id)
      VALUES (pg_temp.id('loja'), v_atend, pg_temp.id('cliente'), v_valor, 0, 'CARD', 'PAID', 'STRIPE',
              'pi_prova' || replace(gen_random_uuid()::text, '-', ''));
      v_online := v_online + v_valor;
      -- quem age é a varredura, e só no que a fila dela mostra
      PERFORM pg_temp.servidor();
      PERFORM public.brizu_reter_pagamento_tardio(x.agendamento_id) FROM public.brizu_cobranca_pendencias(200) AS x
        WHERE x.tipo = 'reter' AND x.agendamento_id = v_atend;
      RESET ROLE;
      v_devido := v_teto - v_reconhecido;
      IF v_receita IN ('nenhuma', 'retido') AND v_online - v_voltando + v_devido > v_teto THEN
        v_receita := 'retido'; v_teto := v_online - v_voltando + v_devido; v_reconhecido := v_teto - v_devido;
      END IF;
      v_deu := v_valor::text;

    WHEN 'contestar', 'contesta_ganha', 'contesta_perde' THEN
      -- nenhum dos três mexe no dinheiro do estabelecimento: quem move o repasse é a varredura
      IF v_passo = 'contestar' THEN
        SELECT p.provider_payment_id AS pi, p.amount_cents AS valor, 'dp_' || replace(gen_random_uuid()::text, '-', '') AS dp INTO r
          FROM public.customer_payments AS p WHERE p.appointment_id = v_atend AND p.status IN ('PAID', 'PARTIALLY_REFUNDED')
           AND NOT pg_temp.fora_de_casa(p.id)
         ORDER BY p.amount_cents, p.provider_payment_id LIMIT 1;
      ELSE
        -- a perdida que vira ganha semanas depois entra aqui
        SELECT p.provider_payment_id AS pi, d.amount_cents AS valor, d.stripe_dispute_id AS dp INTO r
          FROM public.customer_payment_disputes AS d JOIN public.customer_payments AS p ON p.id = d.payment_id
         WHERE p.appointment_id = v_atend AND (d.situacao = 'aberta' OR (v_passo = 'contesta_ganha' AND d.situacao = 'perdida'))
         ORDER BY d.situacao, d.amount_cents, d.stripe_dispute_id LIMIT 1;
      END IF;
      CONTINUE WHEN NOT FOUND;
      PERFORM pg_temp.servidor();
      SELECT x.situacao INTO v_txt FROM public.brizu_registrar_contestacao(r.dp, r.pi, NULL, r.valor,
        CASE v_passo WHEN 'contestar' THEN 'needs_response' WHEN 'contesta_ganha' THEN 'won' ELSE 'lost' END,
        NULL, now(), clock_timestamp()) AS x;
      RESET ROLE;
      v_deu := v_txt;

    WHEN 'repasse' THEN
      PERFORM pg_temp.servidor();
      PERFORM public.brizu_repasses_a_fazer(500);
      RESET ROLE;
      SELECT m.id, m.tipo, m.bruto_cents AS valor, m.stripe_dispute_id AS dp INTO r
        FROM private.brizu_repasses AS m JOIN public.customer_payments AS p ON p.id = m.payment_id
       WHERE p.appointment_id = v_atend AND m.situacao IN ('reservado', 'enviado')
       ORDER BY m.tipo DESC, m.bruto_cents, m.stripe_dispute_id NULLS LAST, m.id LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      IF NOT (CASE WHEN r.dp IS NULL THEN v_refaz ELSE v_regra END) THEN
        RAISE EXCEPTION 'FALHOU: semente %: repasse com a regra desligada, depois de %', _semente, v_feito;
      END IF;
      PERFORM pg_temp.servidor();
      v_ok := public.brizu_repasse_vai_sair(r.id);
      IF v_ok THEN
        -- a confirmação chega duas vezes: a segunda não muda nada
        IF NOT public.brizu_repasse_feito(r.id, 'tr_prova' || replace(r.id::text, '-', ''), r.valor, 0)
           OR public.brizu_repasse_feito(r.id, 'tr_prova' || replace(r.id::text, '-', ''), r.valor, 0) THEN
          RAISE EXCEPTION 'FALHOU: semente %: a confirmação do repasse não valeu uma vez só, depois de %', _semente, v_feito;
        END IF;
      END IF;
      RESET ROLE;
      -- o banco mudou de ideia antes de sair: nada se moveu
      CONTINUE WHEN NOT v_ok;
      v_online := v_online + CASE r.tipo WHEN 'tirar' THEN -r.valor ELSE r.valor END;
      v_fora := v_reconhecido;
      IF r.tipo = 'tirar' OR r.dp IS NULL THEN
        IF v_receita <> 'nenhuma' THEN v_reconhecido := least(v_teto, v_online); END IF;
        IF r.tipo = 'tirar' THEN INSERT INTO tirados VALUES (r.dp, v_fora - v_reconhecido); END IF;
      ELSIF v_receita <> 'nenhuma' OR v_cobrado THEN
        v_fora := greatest(least(r.valor, v_online - v_voltando - v_reconhecido), 0);
        IF v_fora > 0 AND v_receita = 'nenhuma' THEN v_receita := 'mantido'; END IF;
        v_teto := v_teto + v_fora; v_reconhecido := v_reconhecido + v_fora;
        -- o que passa da despesa desta contestação e cabe no preço da conclusão foi pago online, e não no balcão
        IF v_receita = 'conclusao' THEN
          v_balcao := v_balcao - least(v_fora - least(v_fora, (SELECT x.valor FROM tirados AS x WHERE x.dp = r.dp)), v_balcao);
        END IF;
      END IF;
      v_devido := v_teto - v_reconhecido;
      IF r.tipo = 'devolver' AND v_situacao IN ('canceled', 'no_show') AND v_receita IN ('nenhuma', 'retido')
         AND v_online - v_voltando + v_devido > v_teto THEN
        v_receita := 'retido'; v_teto := v_online - v_voltando + v_devido; v_reconhecido := v_teto - v_devido;
      END IF;
      v_deu := r.tipo || ' ' || r.valor;

    WHEN 'devolver_no_balcao' THEN
      CONTINUE WHEN v_fechadas = '{}';
      v_valor := 1 + v_arg % cardinality(v_fechadas);
      PERFORM pg_temp.como(pg_temp.id('dona'));
      v_saldo := (public.brizu_devolucoes_da_comanda(v_fechadas[v_valor]) ->> 'saldo_cents')::integer;
      -- nem um centavo a mais do que entrou no balcão por ESTA comanda
      v_txt := public.brizu_devolver_no_balcao(v_fechadas[v_valor], v_pagas[v_valor] + 1, 'cash', 'prova', gen_random_uuid(), true) ->> 'code';
      RESET SESSION AUTHORIZATION;
      IF v_saldo IS DISTINCT FROM v_pagas[v_valor] OR v_txt IS NULL THEN
        RAISE EXCEPTION 'FALHOU: semente %, depois de: %a comanda diz que pode devolver %, entraram e ficaram %, e devolver um centavo a mais deu %',
          _semente, v_feito, v_saldo, v_pagas[v_valor], coalesce(v_txt, 'certo');
      END IF;
      CONTINUE WHEN v_saldo = 0;
      v_total := CASE WHEN v_arg % 3 = 0 THEN v_saldo ELSE greatest(1, v_saldo * v_arg / 1000) END;
      v_id := gen_random_uuid();
      PERFORM pg_temp.como(pg_temp.id('dona'));
      v_txt := public.brizu_devolver_no_balcao(v_fechadas[v_valor], v_total, CASE WHEN v_arg % 2 = 0 THEN 'cash' ELSE 'pix' END, 'prova', v_id, true) ->> 'code';
      RESET SESSION AUTHORIZATION;
      IF v_txt IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: semente %: devolver no balcão recusado (%) depois de %', _semente, v_txt, v_feito; END IF;
      v_pagas[v_valor] := v_pagas[v_valor] - v_total;
      v_saiu := v_saiu + v_total;
      v_chaves := v_chaves || v_id; v_de := v_de || v_valor; v_quanto := v_quanto || v_total;
      v_deu := v_total::text;

    WHEN 'desfazer_no_balcao' THEN
      CONTINUE WHEN v_chaves = '{}';
      v_valor := cardinality(v_chaves);
      PERFORM pg_temp.como(pg_temp.id('dona'));
      v_txt := public.brizu_desfazer_devolucao(v_chaves[v_valor]) ->> 'code';
      RESET SESSION AUTHORIZATION;
      IF v_txt IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: semente %: desfazer no balcão recusado (%) depois de %', _semente, v_txt, v_feito; END IF;
      v_pagas[v_de[v_valor]] := v_pagas[v_de[v_valor]] + v_quanto[v_valor];
      v_saiu := v_saiu - v_quanto[v_valor];
      v_deu := v_quanto[v_valor]::text;
      v_chaves := trim_array(v_chaves, 1); v_de := trim_array(v_de, 1); v_quanto := trim_array(v_quanto, 1);
    END CASE;

    v_feito := v_feito || v_passo || ' ' || coalesce(v_deu, '-') || ', ';
    INSERT INTO feitos VALUES (v_passo);
    IF pg_temp.livro() - v_base <> v_balcao + v_avulso - v_saiu + v_reconhecido THEN
      RAISE EXCEPTION 'FALHOU: semente %, depois de: %o livro tem %, e o esperado é % (balcão % + avulso % - devolvido no balcão % + online %; pendente %)',
        _semente, v_feito, pg_temp.livro() - v_base, v_balcao + v_avulso - v_saiu + v_reconhecido, v_balcao, v_avulso, v_saiu, v_reconhecido,
        v_online - v_reconhecido;
    END IF;
  END LOOP;

  -- a regra inteira, sem o que esta prova sabe sobre reconhecer: só o dinheiro
  IF v_i > 60 THEN RAISE EXCEPTION 'FALHOU: semente %: o acerto não terminou: %', _semente, v_feito; END IF;
  SELECT coalesce(sum(p.amount_cents - coalesce((SELECT sum(coalesce(e.repasse_cents, e.amount_cents)) FROM public.customer_payment_refunds e
           WHERE e.payment_id = p.id AND (e.status = 'SUCCEEDED' OR (e.stripe_refund_id IS NOT NULL AND e.status IN ('FAILED', 'CANCELED') AND e.repasse_refeito_em IS NULL))), 0)
           - coalesce((SELECT sum(CASE m.tipo WHEN 'tirar' THEN m.bruto_cents ELSE -m.bruto_cents END) FROM private.brizu_repasses m
                        WHERE m.payment_id = p.id AND m.stripe_dispute_id IS NOT NULL AND m.situacao = 'feito'), 0)), 0) INTO v_online
    FROM public.customer_payments AS p WHERE p.appointment_id = v_atend;
  -- com a regra desligada, a sobra de um pagamento cuja contestação se perdeu ninguém consegue devolver: fica com a loja, fora
  -- do livro. Com ela ligada, só sobra o que estava voltando ao cliente na hora da perda e acabou não saindo
  -- o mesmo vale para a sobra que o Brizu já devolveu ao cliente sem reverter o repasse, e para a que espera o repasse refeito
  IF EXISTS (SELECT 1 FROM public.customer_payments p WHERE p.appointment_id = v_atend AND ((p.status = 'CHARGEBACK'
         AND (NOT v_regra OR EXISTS (SELECT 1 FROM public.customer_payment_refunds e WHERE e.payment_id = p.id AND e.status IN ('FAILED', 'CANCELED'))))
       OR EXISTS (SELECT 1 FROM public.customer_payment_refunds e WHERE e.payment_id = p.id AND (e.origem = 'painel'
            OR e.stripe_refund_id IS NOT NULL AND e.status IN ('FAILED', 'CANCELED') AND e.repasse_refeito_em IS NULL)))) THEN
    v_online := least(v_online, v_reconhecido);
  END IF;
  IF pg_temp.livro() - v_base <> v_online + v_balcao + v_avulso - v_saiu THEN
    RAISE EXCEPTION 'FALHOU: semente %, acertado tudo (%): o livro tem %, ficou online % e entrou no balcão %',
      _semente, v_feito, pg_temp.livro() - v_base, v_online, v_balcao + v_avulso - v_saiu;
  END IF;
END $f$;

-- os dois casos do ataque de 26/12, na ordem em que foram achados
DO $$
BEGIN
  PERFORM pg_temp.sequencia(100001, ARRAY['pagar 2000', 'abrir', 'produto', 'cancelar', 'fechar 700']);
  PERFORM pg_temp.sequencia(100002, ARRAY['pagar 2000', 'abrir', 'produto', 'cancelar', 'fechar 400']);
  PERFORM pg_temp.sequencia(100003, ARRAY['pagar 2000', 'abrir', 'barba', 'faltar', 'fechar 1300']);
  PERFORM pg_temp.sequencia(100004, ARRAY['concluir', 'pagar 5000', 'devolver 5000', 'falha', 'ficar']);
  PERFORM pg_temp.sequencia(100006, ARRAY['pagar 2000', 'contestar', 'abrir', 'fechar 0', 'contesta_perde']);
  PERFORM pg_temp.sequencia(100007, ARRAY['pagar 2000', 'devolver 2000', 'concluir', 'falha', 'contestar', 'contesta_perde', 'ficar']);
  PERFORM pg_temp.sequencia(100008, ARRAY['pagar 2000', 'contestar', 'faltar', 'desfazer', 'contesta_ganha', 'concluir']);
  -- a contestação perdida sai do repasse e volta: concluído, ainda sinal, retido, na comanda, com sobra
  PERFORM pg_temp.sequencia(100009, ARRAY['pagar 2000', 'concluir', 'contestar', 'contesta_perde', 'repasse', 'contesta_ganha', 'repasse']);
  PERFORM pg_temp.sequencia(100011, ARRAY['pagar 2000', 'contestar', 'contesta_perde', 'repasse', 'concluir', 'contesta_ganha', 'repasse']);
  PERFORM pg_temp.sequencia(100013, ARRAY['pagar 2000', 'cancelar', 'contestar', 'contesta_perde', 'repasse', 'contesta_ganha', 'repasse', 'reativar', 'concluir']);
  PERFORM pg_temp.sequencia(100014, ARRAY['pagar 2000', 'contestar', 'contesta_perde', 'repasse', 'faltar', 'contesta_ganha', 'repasse', 'desfazer', 'abrir', 'fechar 0']);
  PERFORM pg_temp.sequencia(100017, ARRAY['pagar 5999', 'abrir', 'fechar 0', 'contestar', 'contesta_perde', 'repasse', 'contesta_ganha', 'repasse']);
  PERFORM pg_temp.sequencia(100018, ARRAY['pagar 2000', 'pagar 1000', 'concluir', 'contestar', 'contesta_perde', 'devolver 500', 'repasse', 'confirma', 'contesta_ganha', 'repasse']);
  -- o estorno que saiu e falhou: o repasse volta uma vez, e o estabelecimento pode devolver de novo
  PERFORM pg_temp.sequencia(100019, ARRAY['pagar 2000', 'concluir', 'devolver 2000', 'confirma', 'desfaz_devolucao', 'repasse', 'devolver 2000', 'confirma']);
  PERFORM pg_temp.sequencia(100021, ARRAY['pagar 2000', 'cancelar_e_devolver', 'confirma', 'desfaz_devolucao', 'repasse', 'reativar', 'concluir']);
  PERFORM pg_temp.sequencia(100005, ARRAY['pagar 2000', 'abrir', 'fechar 5000', 'devolver 2000', 'falha', 'ficar']);
END $$;

DO $$
DECLARE v_pouco text;
BEGIN
  FOR i IN 1..240 LOOP
    PERFORM pg_temp.sequencia(i);
  END LOOP;
  RAISE NOTICE 'passos: %', (SELECT string_agg(passo || '=' || n, ' ' ORDER BY passo) FROM (SELECT passo, count(*) AS n FROM feitos GROUP BY passo) AS x);
  -- a prova só vale se cada passo aconteceu de verdade (nenhum foi sempre pulado)
  SELECT string_agg(p || '=' || (SELECT count(*) FROM feitos WHERE passo = p), ' ') INTO v_pouco
    FROM unnest(ARRAY['pagar', 'abrir', 'produto', 'barba', 'cancelar', 'faltar', 'desfazer', 'reativar', 'concluir', 'fechar',
                      'devolver', 'confirma', 'falha', 'desfaz_devolucao', 'ficar', 'cancelar_e_devolver', 'devolver_no_balcao', 'desfazer_no_balcao',
                      'contestar', 'contesta_ganha', 'contesta_perde', 'painel', 'pagar_tarde', 'repasse']) AS p
   WHERE (SELECT count(*) FROM feitos WHERE passo = p) < 5;
  IF v_pouco IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o sorteio quase não passou por: %', v_pouco;
  END IF;
END $$;

ROLLBACK;
