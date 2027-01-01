-- R64 (migração 20261124003383): "baixar meus dados" traz faltas, comandas, cupons, prêmios resgatados,
-- indicações, interesses pela vitrine, campanhas recebidas e comprovantes por e-mail.
--   * a pessoa dona da ficha recebe as oito, com o que é dela;
--   * quem herdou o número recebe só o que entrou DEPOIS da ligação da conta; confirmada pela gerência,
--     recebe tudo;
--   * nada interno da equipe, de outra pessoa ou técnico sai (marcadores INTERNO-, TERCEIRO- e TECNICO-);
--   * cada seção tem explicação, e o que fica de fora aparece em "nao_incluido".
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
CREATE FUNCTION pg_temp.id(_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-4000-8000-00000338' || lpad(_n::text, 4, '0'))::uuid
$f$;
-- o arquivo, como o servidor o pede
CREATE FUNCTION pg_temp.arquivo(_n integer) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  v := public.exportar_dados_do_titular(('00000000-0000-4000-8000-00000338' || lpad(_n::text, 4, '0'))::uuid);
  RESET ROLE;
  RETURN v -> 'arquivo';
END $f$;
-- uma linha em cada fonte, com a marca e a data dadas; o horário do atendimento pode ser anterior ao registro
CREATE FUNCTION pg_temp.historico(_ficha uuid, _marca text, _em timestamptz, _horario timestamptz DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v_loja constant uuid := pg_temp.id(5010);
  v_horario constant timestamptz := coalesce(_horario, _em);
  v_ag uuid; v_comanda uuid; v_cupom uuid; v_premio uuid; v_campanha uuid; v_pagamento uuid;
BEGIN
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja, pg_temp.id(5011), pg_temp.id(5012), _ficha, v_horario, v_horario + interval '1 hour', 'no_show', 80, _em) RETURNING id INTO v_ag;
  INSERT INTO public.barber_no_show_events (shop_id, appointment_id, client_id, service_id, scheduled_at, service_value,
                                            charge_percent, charge_amount, charge_status, reason, notes, stripe_error,
                                            stripe_payment_intent_id, dispute_status, created_at)
  VALUES (v_loja, v_ag, _ficha, pg_temp.id(5012), v_horario, 80, 50, 40, 'paid', 'INTERNO-MOTIVO', 'INTERNO-FALTA', 'TECNICO-ERRO',
          'TECNICO-PI', _marca || '-FALTA', _em);
  INSERT INTO public.comandas (shop_id, appointment_id, client_id, status, payment_method, total_cents, notes, opened_at, created_at)
  VALUES (v_loja, v_ag, _ficha, 'closed', 'pix', 5000, 'INTERNO-COMANDA', _em, _em) RETURNING id INTO v_comanda;
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
  VALUES (v_comanda, v_loja, 'product', _marca || '-ITEM', 2500, 2, 5000);
  INSERT INTO public.coupons (shop_id, code, kind, value) VALUES (v_loja, _marca || '-CUPOM', 'percent', 10) RETURNING id INTO v_cupom;
  INSERT INTO public.coupon_redemptions (shop_id, coupon_id, comanda_id, client_id, subtotal_cents, discount_cents, redeemed_at)
  VALUES (v_loja, v_cupom, v_comanda, _ficha, 5000, 500, _em);
  INSERT INTO public.loyalty_rewards (shop_id, name) VALUES (v_loja, _marca || '-PREMIO') RETURNING id INTO v_premio;
  INSERT INTO public.loyalty_redemptions (shop_id, client_id, reward_id, appointment_id, points_spent, notes, created_at)
  VALUES (v_loja, _ficha, v_premio, v_ag, 100, 'INTERNO-RESGATE', _em);
  INSERT INTO public.referrals (shop_id, referrer_client_id, referred_client_id, code, created_at) VALUES
    (v_loja, _ficha, pg_temp.id(5022), _marca || '-INDICOU', _em),
    (v_loja, pg_temp.id(5022), _ficha, 'TERCEIRO-CODIGO-' || _marca, _em);
  INSERT INTO public.marketplace_leads (shop_id, client_id, source, city, score, utm, metadata, session_id, created_at)
  VALUES (v_loja, _ficha, 'marketplace', _marca || '-CIDADE', 7, '{"a":"TECNICO-UTM"}', '{"a":"TECNICO-META"}', 'TECNICO-SESSAO', _em);
  INSERT INTO public.whatsapp_campaigns (shop_id, name, message) VALUES (v_loja, _marca || '-CAMPANHA', 'Volte') RETURNING id INTO v_campanha;
  INSERT INTO public.whatsapp_campaign_recipients (campaign_id, shop_id, client_id, phone, status, error, created_at)
  VALUES (v_campanha, v_loja, _ficha, '5561981115020', 'failed', 'TECNICO-ENVIO', _em);
  INSERT INTO public.customer_payments (shop_id, appointment_id, client_id, service_name, amount_cents, method, provider, status, created_at)
  VALUES (v_loja, v_ag, _ficha, _marca || '-COMPROVANTE', 8000, 'PIX', 'STRIPE', 'PAID', _em) RETURNING id INTO v_pagamento;
  INSERT INTO private.brizu_comprovantes_por_email (payment_id, client_id, estado, email_do_pagador, motivo, created_at)
  VALUES (v_pagamento, _ficha, 'enviado', 'terceiro-pagador@teste.invalid', 'TECNICO-COMPROVANTE', _em);
END $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
  (pg_temp.id(5001), 'dona-3383@teste.invalid', now()), (pg_temp.id(5002), 'titular-3383@teste.invalid', now()),
  (pg_temp.id(5003), 'herdeira-3383@teste.invalid', now());
INSERT INTO public.shops (ramos, id, owner_id, name, slug) VALUES (ARRAY['barbearia'], pg_temp.id(5010), pg_temp.id(5001), 'Prova 3383', 'prova-3383');
INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id(5011), pg_temp.id(5010), 'P', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES (pg_temp.id(5012), pg_temp.id(5010), 'Corte', 80, 60);
INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES
  (pg_temp.id(5020), pg_temp.id(5010), 'Titular', '61981115020', pg_temp.id(5002)),
  (pg_temp.id(5021), pg_temp.id(5010), 'ANTIGA-NOME', '61981115021', pg_temp.id(5003)),
  (pg_temp.id(5022), pg_temp.id(5010), 'TERCEIRO-NOME', '61981115022', NULL);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (pg_temp.id(5003), 'phone', '61981115021');
INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone) VALUES
  (pg_temp.id(5020), pg_temp.id(5002), now() - interval '90 days', false),
  (pg_temp.id(5021), pg_temp.id(5003), now() - interval '10 days', true);
SELECT pg_temp.historico(pg_temp.id(5020), 'MINHA', now() - interval '40 days');
SELECT pg_temp.historico(pg_temp.id(5021), 'ANTIGA', now() - interval '40 days');
SELECT pg_temp.historico(pg_temp.id(5021), 'NOVA', now() - interval '5 days');
-- horário da pessoa anterior, com a falta e a comanda registradas só depois da ligação
SELECT pg_temp.historico(pg_temp.id(5021), 'ATRASADA', now() - interval '5 days', now() - interval '40 days');
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_secoes constant text[] := ARRAY['faltas', 'comandas', 'cupons', 'premios_resgatados', 'indicacoes',
                                    'interesses_pela_vitrine', 'campanhas_recebidas', 'comprovantes_por_email'];
  v_s text;
  v_a jsonb;
BEGIN
  -- a dona da ficha recebe as oito
  v_a := pg_temp.arquivo(5002);
  FOREACH v_s IN ARRAY v_secoes LOOP
    PERFORM pg_temp.confere(jsonb_array_length(v_a -> v_s) = CASE v_s WHEN 'indicacoes' THEN 2 ELSE 1 END, 'titular recebe ' || v_s);
    PERFORM pg_temp.confere((v_a -> v_s)::text ~ 'MINHA-', 'o conteúdo de ' || v_s || ' é o dela');
    PERFORM pg_temp.confere(length(v_a #>> ARRAY['sobre', 'secoes', v_s]) > 20, v_s || ' tem explicação');
  END LOOP;
  PERFORM pg_temp.confere(v_a #>> '{comandas,0,itens,0,item}' = 'MINHA-ITEM' AND (v_a #>> '{comandas,0,total_centavos}')::int = 5000, 'a comanda vem com os itens');
  PERFORM pg_temp.confere(v_a #>> '{comandas,0,horario}' IS NOT NULL AND v_a #>> '{faltas,0,horario}' IS NOT NULL, 'comanda e falta dizem o horário');
  PERFORM pg_temp.confere(v_a::text !~ '(INTERNO|TERCEIRO|TECNICO)-|terceiro-pagador|ANTIGA-|NOVA-', 'nada interno, de outra pessoa ou técnico');
  PERFORM pg_temp.confere(v_a #>> '{comprovantes_por_email,0,enviado_para}' = 'outro e-mail, informado no pagamento', 'o e-mail de quem pagou não sai');
  PERFORM pg_temp.confere(v_a #>> '{campanhas_recebidas,0,telefone}' = '5561981115020', 'a campanha diz para qual número foi');
  PERFORM pg_temp.confere((v_a #> '{sobre,nao_incluido}')::text ~ 'indicação' AND (v_a #> '{sobre,nao_incluido}')::text ~ 'vitrine'
    AND (v_a #> '{sobre,nao_incluido}')::text ~ 'faltas, nas comandas', 'o que fica de fora está dito');

  -- quem herdou o número: só o que entrou depois da ligação
  v_a := pg_temp.arquivo(5003);
  FOREACH v_s IN ARRAY v_secoes LOOP
    PERFORM pg_temp.confere((v_a -> v_s)::text ~ 'NOVA-' AND (v_a -> v_s)::text !~ 'ANTIGA-', 'herdeira: ' || v_s || ' só depois da ligação');
  END LOOP;
  FOREACH v_s IN ARRAY ARRAY['faltas', 'comandas', 'cupons', 'premios_resgatados'] LOOP
    PERFORM pg_temp.confere((v_a -> v_s)::text !~ 'ATRASADA-', 'herdeira: ' || v_s || ' de horário anterior à ligação não sai, mesmo registrado depois');
  END LOOP;
  PERFORM pg_temp.confere(v_a::text !~ 'ANTIGA-', 'nada da pessoa anterior no arquivo inteiro');

  -- confirmada pela gerência, recebe o histórico todo
  UPDATE private.brizu_ficha_ligada SET confirmada_em = now() WHERE client_id = pg_temp.id(5021);
  v_a := pg_temp.arquivo(5003);
  FOREACH v_s IN ARRAY v_secoes LOOP
    PERFORM pg_temp.confere((v_a -> v_s)::text ~ 'ANTIGA-' AND (v_a -> v_s)::text ~ 'NOVA-', 'confirmada: ' || v_s || ' inteira');
  END LOOP;
  FOREACH v_s IN ARRAY ARRAY['faltas', 'comandas', 'cupons', 'premios_resgatados'] LOOP
    PERFORM pg_temp.confere((v_a -> v_s)::text ~ 'ATRASADA-', 'confirmada: ' || v_s || ' registrado depois também');
  END LOOP;

  -- pagou com o e-mail da própria conta: aí o endereço sai, com maiúscula ou não
  UPDATE private.brizu_comprovantes_por_email SET email_do_pagador = 'Titular-3383@teste.invalid' WHERE client_id = pg_temp.id(5020);
  v_a := pg_temp.arquivo(5002);
  PERFORM pg_temp.confere(v_a #>> '{comprovantes_por_email,0,enviado_para}' = 'Titular-3383@teste.invalid', 'o próprio e-mail sai');

  -- as migrações seguintes acrescentam seção por estas âncoras: cada uma aparece uma vez só
  FOREACH v_s IN ARRAY ARRAY['/* [encaixe:secao] */', '/* [encaixe:explicacao] */'] LOOP
    PERFORM pg_temp.confere(array_length(string_to_array(pg_get_functiondef('public.exportar_dados_do_titular'::regproc), v_s), 1) = 2,
      'a âncora ' || v_s || ' aparece uma vez');
  END LOOP;

  -- a função das oito não é chamada pela API
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS p
    WHERE has_function_privilege(p, 'private.brizu_exportar_oito_fontes(uuid, uuid[])', 'EXECUTE')), 'só a exportação chama');
END $$;

-- Horário que o titular marcou para outra pessoa, na ficha dele: a conta é dele e sai inteira. Da outra pessoa, só o nome que
-- ele digitou; da equipe, nenhuma observação. Outra ficha do mesmo
-- estabelecimento tem comanda própria, e nada dela aparece.
SET LOCAL session_replication_role = replica;
SELECT pg_temp.historico(pg_temp.id(5020), 'FILHO', now() - interval '3 days');
INSERT INTO public.atendidos_da_ficha (id, shop_id, client_id, apelido) VALUES (pg_temp.id(5030), pg_temp.id(5010), pg_temp.id(5020), 'Digitado');
UPDATE public.appointments SET atendido_id = pg_temp.id(5030), atendido_nome = 'Digitado', atendido_declaracao_em = now(),
       atendido_declaracao_versao = 'r61-v1'
 WHERE id = (SELECT c.appointment_id FROM public.comandas c JOIN public.comanda_items i ON i.comanda_id = c.id WHERE i.name = 'FILHO-ITEM');
WITH c AS (INSERT INTO public.comandas (shop_id, client_id, status, payment_method, total_cents, notes, opened_at, created_at)
  VALUES (pg_temp.id(5010), pg_temp.id(5022), 'closed', 'pix', 700, 'TERCEIRO-NOTA', now(), now()) RETURNING id)
INSERT INTO public.comanda_items (comanda_id, shop_id, kind, name, unit_price_cents, quantity, total_cents)
SELECT id, pg_temp.id(5010), 'product', 'TERCEIRO-ITEM', 700, 1, 700 FROM c;
SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  v_a jsonb := pg_temp.arquivo(5002);
  v_c jsonb;
BEGIN
  SELECT c INTO v_c FROM jsonb_array_elements(v_a -> 'comandas') c WHERE c #>> '{itens,0,item}' = 'FILHO-ITEM';
  PERFORM pg_temp.confere(v_c IS NOT NULL AND (v_c ->> 'total_centavos')::int = 5000, 'a comanda do horário marcado para outra pessoa sai com os itens');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM jsonb_array_elements(v_a -> 'agendamentos') g
    WHERE g ->> 'agendamento_id' = v_c ->> 'agendamento_id' AND g ->> 'atendido' = 'Digitado'), 'o nome que o titular digitou está no horário');
  -- campo novo na comanda só entra depois de passar por aqui
  PERFORM pg_temp.confere((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_c) k) = ARRAY['aberta_em', 'agendamento_id', 'comanda_id',
    'desconto_centavos', 'fechada_em', 'forma_de_pagamento', 'horario', 'itens', 'loja', 'pago_online_centavos', 'profissional', 'situacao',
    'total_centavos'], 'campos da comanda: ' || v_c::text);
  PERFORM pg_temp.confere((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_c #> '{itens,0}') k)
    = ARRAY['item', 'quantidade', 'tipo', 'total_centavos', 'valor_unitario_centavos'], 'campos do item: ' || v_c::text);
  PERFORM pg_temp.confere(v_c::text !~ 'Digitado|INTERNO-|TERCEIRO-|TECNICO-', 'nem observação da equipe nem dado da outra pessoa na comanda');
  PERFORM pg_temp.confere(v_a::text !~ '(INTERNO|TERCEIRO|TECNICO)-', 'nada da outra pessoa nem da equipe no arquivo inteiro');
END $$;

ROLLBACK;
