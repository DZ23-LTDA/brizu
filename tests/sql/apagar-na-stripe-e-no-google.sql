-- O que foi apagado aqui sai também da Stripe e do Google (20261124003391).
--
-- Prova:
--   * anonimizar a ficha guarda, antes de limpá-la, o cadastro da Stripe, o contato no Google e os eventos que ainda mostram o
--     nome; a ficha vizinha não entra; a fila não tem nome, telefone nem e-mail, e a API não a lê;
--   * o cadastro da Stripe que não foi gravado na ficha vai para a fila, e sai dela se for gravado depois;
--   * excluir a conta guarda o cadastro de quem pagava; apagar a assinatura com a conta de pé não guarda;
--   * as rotinas nascem desligadas, cada uma com a sua chave; nada sai na primeira hora, nem duas vezes;
--   * cadastro usado por outra ficha ou conta é apontado; sem a reserva, ninguém dá baixa; só 'feito' tira da fila;
--   * a conexão cortada leva os eventos e os contatos para a limpeza dela, e quem volta a ser a dona fica com os seus;
--   * ficha anonimizada não ganha contato novo; a mesma conta que volta sem ser a dona leva os contatos parados para a fila geral;
--   * a conta que volta antes da limpeza não traz de volta o nome de quem foi anonimizado.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.conectar(_prof uuid, _email text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.professional_calendar_tokens (professional_id, provider, state, email, refresh_token_enc)
  VALUES (_prof, 'google', 'CONNECTED', _email, 'enc-' || _prof)
  ON CONFLICT (professional_id, provider) DO UPDATE SET state = 'CONNECTED', email = excluded.email;
$f$;
CREATE FUNCTION pg_temp.liga(_rotina text, _ligada boolean) RETURNS void LANGUAGE sql AS $f$
  UPDATE private.brizu_apagar_em_terceiros SET ligada = _ligada WHERE rotina = _rotina;
$f$;
-- o que a rotina recebe agora: tipo=referência
CREATE FUNCTION pg_temp.reserva() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(r.tipo || '=' || coalesce(r.referencia, '?'), ',' ORDER BY r.tipo, r.referencia), 'nada')
    FROM public.brizu_reservar_apagar_fora(100) r;
$f$;
CREATE FUNCTION pg_temp.solta() RETURNS void LANGUAGE sql AS $f$
  UPDATE private.brizu_fora_a_apagar SET reserva = NULL, reservado_ate = NULL, proxima_em = clock_timestamp() - interval '1 second';
$f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid(); v_paga constant uuid := gen_random_uuid(); v_fica constant uuid := gen_random_uuid();
  v_loja uuid; v_serv uuid; f_dona uuid; f_ana uuid; f_sem uuid; c_sai uuid; c_fica uuid; c_nasce uuid; v_pedido uuid; v_evento uuid;
  v_enc uuid; v_reserva uuid; v_res text; q text; v_linha record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3391-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_paga, v_fica]) u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3391', 'prova-3391-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Dona 3391', v_dona) RETURNING id INTO f_dona;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Ana 3391') RETURNING id INTO f_ana;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Sem Google 3391') RETURNING id INTO f_sem;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte 3391', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, stripe_customer_id) VALUES (v_loja, 'Maria Que Sai', '+5511900003391', 'cus_sai') RETURNING id INTO c_sai;
  INSERT INTO public.clients (shop_id, name, phone, stripe_customer_id) VALUES (v_loja, 'Joana Que Fica', '+5511900003392', 'cus_fica') RETURNING id INTO c_fica;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Contato Nascendo', '+5511900003393') RETURNING id INTO c_nasce;
  INSERT INTO public.client_google_contacts (client_id, shop_id, professional_id, resource_name, conta_google) VALUES
    (c_sai, v_loja, f_dona, 'people/sai', 'Dona@prova.invalid'), (c_fica, v_loja, f_dona, 'people/fica', 'dona@prova.invalid'),
    (c_nasce, v_loja, f_dona, NULL, 'dona@prova.invalid');
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, google_event_id) VALUES
    (v_loja, c_sai, f_ana, v_serv, now() - interval '2 days', now() - interval '47 hours', 'completed', 'ev-sai'),
    (v_loja, c_sai, f_ana, v_serv, now() - interval '3 days', now() - interval '71 hours', 'completed', NULL),
    (v_loja, c_sai, f_sem, v_serv, now() - interval '4 days', now() - interval '95 hours', 'completed', 'ev-sem-conexao'),
    (v_loja, c_fica, f_ana, v_serv, now() - interval '5 days', now() - interval '119 hours', 'completed', 'ev-fica');
  SELECT a.id INTO v_evento FROM public.appointments a WHERE a.google_event_id = 'ev-sai' AND a.shop_id = v_loja;
  INSERT INTO public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status, environment) VALUES
    (v_paga, v_loja, 'sub_paga_3391', 'cus_paga', 'p', 'p', 'canceled', 'live'),
    (v_fica, v_loja, 'sub_fica_3391', 'cus_assina', 'p', 'p', 'canceled', 'sandbox');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.conectar(f_dona, 'dona@prova.invalid'), pg_temp.conectar(f_ana, 'ana@prova.invalid');

  -- já estava na fila, com a espera longa: o pedido da pessoa não espera por ela
  PERFORM public.brizu_cadastro_da_stripe_nao_gravado(c_sai, v_loja, 'cus_sai');

  -- 1. ATAQUE: anonimizar e o resto seguir lá fora, sem ninguém aqui saber de quem era
  FOREACH v_res IN ARRAY ARRAY[c_sai::text, c_nasce::text] LOOP
    INSERT INTO public.lgpd_pedidos_titular (shop_id, client_id, user_id, loja_nome, prazo_em) VALUES (v_loja, v_res::uuid, v_fica, 'Prova 3391', now() + interval '15 days') RETURNING id INTO v_pedido;
    PERFORM pg_temp.confere(public.lgpd_anonimizar_ficha(v_dona, v_pedido)->>'situacao' = 'anonimizado', 'a ficha não foi anonimizada');
  END LOOP;
  PERFORM pg_temp.confere((SELECT c.stripe_customer_id IS NULL AND c.name = 'Cliente removido' FROM public.clients c WHERE c.id = c_sai), 'a ficha devia estar limpa');
  PERFORM pg_temp.confere((SELECT string_agg(f.tipo || '=' || coalesce(f.referencia, '?'), ',' ORDER BY f.tipo, f.referencia) FROM private.brizu_fora_a_apagar f WHERE f.sem_acesso_em IS NULL)
    = 'google_contato=people/sai,google_contato=?,google_evento=' || v_evento || ',stripe_ficha=cus_sai', 'a fila não tem exatamente o que saiu');
  PERFORM pg_temp.confere((SELECT f.motivo = 'anonimizada' AND f.proxima_em < clock_timestamp() + interval '2 hours' FROM private.brizu_fora_a_apagar f WHERE f.referencia = 'cus_sai'), 'o pedido da pessoa esperaria 25 h');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(f.tipo = 'google_evento' AND f.professional_id = f_sem AND f.conta IS NULL) FROM private.brizu_fora_a_apagar f WHERE f.sem_acesso_em IS NOT NULL),
    'evento na agenda de quem já desconectou: ninguém aqui alcança, e tem de aparecer');
  PERFORM pg_temp.confere((SELECT bool_and(f.tipo <> 'google_contato' OR f.conta = encode(sha256('dona@prova.invalid'), 'hex')) FROM private.brizu_fora_a_apagar f), 'a conta devia ir normalizada e em código');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar f WHERE f::text ~* 'maria|nascendo|90000339|@'), 'a fila guarda dado pessoal');
  FOREACH q IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege(q, 'private.brizu_fora_a_apagar', 'SELECT, INSERT, UPDATE, DELETE'), q || ' alcança a fila');
  END LOOP;
  -- ninguém entra pela API, com nenhum papel: quem confere a pessoa é a tela da plataforma, e estas são só do servidor
  FOREACH q IN ARRAY ARRAY['brizu_cadastro_da_stripe_nao_gravado(uuid, uuid, text)', 'brizu_reservar_apagar_fora(integer)', 'brizu_apagar_fora_em_uso(uuid, uuid)',
    'brizu_concluir_apagar_fora(uuid, uuid, text, text)', 'brizu_situacao_apagar_fora()', 'brizu_falhas_apagar_fora()', 'brizu_agendar_apagar_fora()',
    'brizu_contatos_do_encerramento_google(uuid, uuid, text[])', 'brizu_reservar_encerramento_google(integer)', 'brizu_situacao_encerramento_google()',
    'brizu_reservar_contato_google(uuid, uuid, uuid, text)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.' || q, 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.' || q, 'EXECUTE')
                            AND has_function_privilege('service_role', 'public.' || q, 'EXECUTE'), q || ': só o servidor executa');
  END LOOP;

  -- 1b. ATAQUE: o cadastro nasce na Stripe durante a anonimização e ninguém guarda a referência
  BEGIN
    UPDATE public.clients SET stripe_customer_id = 'cus_nascendo' WHERE id = c_nasce;
    RAISE EXCEPTION 'gravou na ficha anonimizada';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.brizu_cadastro_da_stripe_nao_gravado(c_nasce, v_loja, 'cus_nascendo'), public.brizu_cadastro_da_stripe_nao_gravado(c_fica, v_loja, 'cus_perdido');
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(f.proxima_em > clock_timestamp() + interval '24 hours') FROM private.brizu_fora_a_apagar f WHERE f.motivo = 'nao_gravado'),
    'o cadastro não gravado espera a chave de idempotência da Stripe vencer');
  -- a nova tentativa gravou um deles: é da ficha, e apagá-lo levaria o cartão de quem está ativo
  UPDATE public.clients SET stripe_customer_id = 'cus_perdido' WHERE id = c_fica;
  PERFORM pg_temp.liga('cliente_na_stripe', true), pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() = 'stripe_ficha=cus_nascendo,stripe_ficha=cus_sai', 'sai só o cadastro que ninguém gravou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar f WHERE f.referencia = 'cus_perdido'), 'o cadastro gravado devia sair da fila');
  UPDATE public.clients SET stripe_customer_id = 'cus_fica' WHERE id = c_fica;
  DELETE FROM private.brizu_fora_a_apagar f WHERE f.motivo = 'nao_gravado';
  UPDATE private.brizu_fora_a_apagar SET reserva = NULL, reservado_ate = NULL, proxima_em = clock_timestamp() + interval '1 hour';

  -- 2. a conta excluída leva o cadastro de quem pagava; a assinatura apagada com a conta de pé, não
  DELETE FROM public.stripe_subscriptions WHERE stripe_subscription_id = 'sub_fica_3391';
  DELETE FROM auth.users WHERE id = v_paga;
  PERFORM pg_temp.confere((SELECT string_agg(f.referencia || ':' || f.ambiente, ',') FROM private.brizu_fora_a_apagar f WHERE f.tipo = 'stripe_conta') = 'cus_paga:live',
    'o cadastro de quem excluiu a conta');

  -- 3. nasce desligada; ligada, espera uma hora; cada chave liga só o seu serviço
  UPDATE private.brizu_apagar_em_terceiros SET ligada = false;
  PERFORM pg_temp.confere((SELECT bool_and(f.proxima_em > clock_timestamp() + interval '50 minutes') FROM private.brizu_fora_a_apagar f WHERE f.tipo = 'stripe_conta'), 'a primeira tentativa espera uma hora');
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() = 'nada', 'desligada, a rotina entregou trabalho');
  PERFORM pg_temp.liga('cliente_na_stripe', true);
  UPDATE private.brizu_fora_a_apagar SET proxima_em = clock_timestamp() + interval '1 hour';
  PERFORM pg_temp.confere(pg_temp.reserva() = 'nada', 'entregou antes da hora');
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() = 'stripe_conta=cus_paga,stripe_ficha=cus_sai', 'a chave da Stripe liga só a Stripe');
  PERFORM pg_temp.confere(pg_temp.reserva() = 'nada', 'a mesma linha saiu duas vezes');

  -- 4. ATAQUE: apagar o cadastro que outra pessoa usa; dar baixa sem ter a reserva; "não deu" valer como apagado
  SELECT f.id, f.reserva INTO v_linha FROM private.brizu_fora_a_apagar f WHERE f.referencia = 'cus_sai';
  PERFORM pg_temp.confere(NOT public.brizu_apagar_fora_em_uso(v_linha.id, v_linha.reserva), 'ninguém mais usa este cadastro');
  UPDATE public.clients SET stripe_customer_id = 'cus_sai' WHERE id = c_fica;
  PERFORM pg_temp.confere(public.brizu_apagar_fora_em_uso(v_linha.id, v_linha.reserva), 'outra ficha usa o mesmo cadastro');
  UPDATE public.clients SET stripe_customer_id = 'cus_fica' WHERE id = c_fica;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.stripe_subscriptions (user_id, shop_id, stripe_subscription_id, stripe_customer_id, product_id, price_id, status)
  VALUES (v_fica, v_loja, 'sub_outra_3391', 'cus_sai', 'p', 'p', 'active');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.confere(public.brizu_apagar_fora_em_uso(v_linha.id, v_linha.reserva), 'uma assinatura usa o mesmo cadastro');
  BEGIN
    PERFORM public.brizu_apagar_fora_em_uso(v_linha.id, gen_random_uuid());
    RAISE EXCEPTION 'conferiu sem a reserva';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'reserva_perdida' THEN RAISE; END IF;
  END;
  PERFORM pg_temp.confere(NOT public.brizu_concluir_apagar_fora(v_linha.id, gen_random_uuid(), 'feito'), 'baixa com reserva alheia');
  PERFORM public.brizu_concluir_apagar_fora(v_linha.id, v_linha.reserva, 'esperar', 'contestacao');
  PERFORM pg_temp.confere((SELECT f.esperando_desde IS NOT NULL AND f.proxima_em > clock_timestamp() + interval '23 hours' AND f.reserva IS NULL
                             FROM private.brizu_fora_a_apagar f WHERE f.id = v_linha.id), 'esperar devia manter a linha e voltar amanhã');
  PERFORM pg_temp.confere((SELECT s.stripe_ligada AND NOT s.google_ligada AND s.esperando = 1 AND s.na_fila = 4 AND s.com_falha = 0
                             FROM public.brizu_situacao_apagar_fora() s), 'a situação para a plataforma');
  FOR i IN 1..5 LOOP
    PERFORM pg_temp.solta();
    PERFORM pg_temp.reserva();
    SELECT f.reserva INTO v_reserva FROM private.brizu_fora_a_apagar f WHERE f.id = v_linha.id;
    PERFORM public.brizu_concluir_apagar_fora(v_linha.id, v_reserva, 'repetir', 'resource_missing');
  END LOOP;
  PERFORM pg_temp.confere((SELECT s.com_falha = 1 AND s.esperando = 0 FROM public.brizu_situacao_apagar_fora() s), 'cinco falhas têm de aparecer');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(x.tipo = 'stripe_ficha' AND x.cadastro = 'cus_sai' AND x.estabelecimento = 'Prova 3391' AND x.motivo = 'resource_missing')
                             FROM public.brizu_falhas_apagar_fora() x), 'a plataforma precisa saber onde olhar');
  UPDATE private.brizu_fora_a_apagar SET tentativas = 5;
  PERFORM pg_temp.confere((SELECT count(*) = 5 AND bool_and(x::text !~* 'maria|nascendo|90000339|@|people') AND bool_and(x.estabelecimento IS NULL) FILTER (WHERE x.cadastro = 'cus_paga')
                             FROM public.brizu_falhas_apagar_fora() x), 'a lista de falhas diz de quem é');
  UPDATE private.brizu_fora_a_apagar SET tentativas = 0 WHERE id <> v_linha.id;
  PERFORM pg_temp.solta();
  PERFORM pg_temp.reserva();
  SELECT f.reserva INTO v_reserva FROM private.brizu_fora_a_apagar f WHERE f.id = v_linha.id;
  PERFORM public.brizu_concluir_apagar_fora(v_linha.id, v_reserva, 'feito');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar f WHERE f.id = v_linha.id), 'confirmado, sai da fila');

  -- 5. o Google: sem conexão fica o registro, e volta sozinho quando a mesma conta é conectada
  PERFORM pg_temp.liga('cliente_na_stripe', false), pg_temp.liga('cliente_no_google', true), pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() = 'google_contato=people/sai,google_contato=?,google_evento=' || v_evento, 'a chave do Google liga só o Google');
  SELECT f.id, f.reserva INTO v_linha FROM private.brizu_fora_a_apagar f WHERE f.referencia = 'people/sai';
  UPDATE public.professional_calendar_tokens SET email = 'outra@prova.invalid' WHERE professional_id = f_dona;
  PERFORM public.brizu_concluir_apagar_fora(v_linha.id, v_linha.reserva, 'sem_acesso', 'conexao_retirada');
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() !~ 'people/sai', 'sem acesso não volta com outra conta');
  UPDATE public.professional_calendar_tokens SET email = 'dona@prova.invalid' WHERE professional_id = f_dona;
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() ~ 'people/sai', 'a mesma conta de volta devia retomar');

  -- 6. a conexão cortada leva os eventos da ficha (com a chave dela) e o contato que ainda esperava
  UPDATE public.professionals SET active = false WHERE id = f_ana;
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar f WHERE f.tipo = 'google_evento' AND f.sem_acesso_em IS NULL), 'o evento ficou nas duas filas');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_google_eventos_a_limpar v WHERE v.event_id = 'ev-sai'), 'o evento sumiu das duas filas');
  UPDATE public.professionals SET user_id = NULL WHERE id = f_dona;
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() = 'nada', 'o contato de uma conexão em encerramento é da rotina dela');
  PERFORM pg_temp.liga('google_saida_da_equipe', true);
  SELECT r.id, r.reserva INTO v_enc, v_reserva FROM public.brizu_reservar_encerramento_google(20) r WHERE r.professional_id = f_dona AND NOT r.so_contatos;
  PERFORM pg_temp.confere((SELECT string_agg(x, ',' ORDER BY x) FROM public.brizu_contatos_do_encerramento_google(v_enc, v_reserva) x) = 'people/fica,people/sai',
    'os contatos da conta retirada, inclusive o que esperava na outra fila');
  PERFORM pg_temp.confere(public.brizu_destino_da_chave_google(v_enc, v_reserva) = 'guardar', 'com contato a apagar, a chave fica');
  PERFORM pg_temp.confere((SELECT string_agg(x, ',') FROM public.brizu_contatos_do_encerramento_google(v_enc, v_reserva, ARRAY['people/fica']) x) = 'people/sai', 'a baixa do lote');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.client_google_contacts g WHERE g.client_id = c_fica), 'o vínculo do contato apagado devia sair');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_contatos_do_encerramento_google(v_enc, v_reserva, ARRAY['people/sai'])), 'acabaram os contatos');
  PERFORM pg_temp.confere(public.brizu_destino_da_chave_google(v_enc, v_reserva) = 'revogar', 'sem contato, a chave é devolvida');
  BEGIN
    PERFORM public.brizu_contatos_do_encerramento_google(v_enc, gen_random_uuid());
    RAISE EXCEPTION 'leu contatos sem a reserva';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'reserva_perdida' THEN RAISE; END IF;
  END;

  -- 7. só os contatos: volta à fila mesmo com os eventos já limpos; quem é a dona de novo, com a mesma conta, fica com eles
  INSERT INTO private.brizu_google_contatos_a_apagar (encerramento_id, resource_name) VALUES (v_enc, 'people/resto');
  PERFORM public.brizu_concluir_encerramento_google(v_enc, v_reserva, 'guardar');
  PERFORM pg_temp.confere((SELECT r.so_contatos FROM public.brizu_reservar_encerramento_google(20) r WHERE r.id = v_enc), 'quem só espera os contatos não voltou à fila');
  UPDATE private.brizu_google_a_encerrar SET reserva = NULL, reservado_ate = NULL WHERE id = v_enc;
  UPDATE public.professionals SET user_id = v_dona WHERE id = f_dona;
  PERFORM pg_temp.conectar(f_dona, 'dona@prova.invalid');
  PERFORM public.brizu_reservar_encerramento_google(20);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e WHERE e.id = v_enc), 'apagaria os contatos de quem é a dona de novo');

  -- 8. ATAQUE: a limpeza terminou e uma anonimização futura diria que o nome ainda está lá; e o corte de outra conta leva o que não abre
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_fora_a_apagar f WHERE f.professional_id = f_sem AND f.sem_acesso_em IS NOT NULL), 'o registro do que ninguém alcança sumiu');
  UPDATE private.brizu_google_a_encerrar SET reserva = v_reserva WHERE professional_id = f_ana RETURNING id INTO v_enc;
  PERFORM public.brizu_eventos_do_encerramento_google(v_enc, v_reserva, ARRAY['ev-sai', 'ev-fica']);
  PERFORM public.brizu_concluir_encerramento_google(v_enc, v_reserva, 'encerrado');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = f_ana AND a.google_event_id IS NOT NULL), 'evento limpo seguiu ligado ao atendimento');
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, professional_id, conta, sem_acesso_em) VALUES
    ('google_evento', 'anonimizada', 'da-antiga', f_sem, private.brizu_conta_em_codigo('antiga@prova.invalid'), clock_timestamp()),
    ('google_evento', 'anonimizada', 'da-nova', f_sem, private.brizu_conta_em_codigo('nova@prova.invalid'), NULL);
  PERFORM pg_temp.conectar(f_sem, 'Nova@prova.invalid');
  UPDATE public.professionals SET active = false WHERE id = f_sem;
  PERFORM pg_temp.confere((SELECT count(*) = 2 AND bool_and(f.referencia <> 'da-nova') FROM private.brizu_fora_a_apagar f WHERE f.professional_id = f_sem), 'o corte só leva os eventos da conta dele');

  -- 9. ATAQUE: a sincronização leu a ficha, ela foi anonimizada, e só então o contato seria criado com o nome antigo
  PERFORM pg_temp.confere(public.brizu_reservar_contato_google(c_nasce, v_loja, f_dona, 'dona@prova.invalid') = 'negado', 'reservou contato de ficha anonimizada');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.client_google_contacts g WHERE g.client_id = c_nasce), 'gravou vínculo de ficha anonimizada');

  -- 10. ATAQUE: a chave antiga não abre mais, a mesma conta volta com quem já não é a dona, e os contatos ficariam parados
  UPDATE public.professionals SET user_id = NULL WHERE id = f_dona;
  SELECT e.id INTO STRICT v_enc FROM private.brizu_google_a_encerrar e WHERE e.professional_id = f_dona;
  INSERT INTO private.brizu_google_contatos_a_apagar (encerramento_id, resource_name) VALUES (v_enc, 'people/parado');
  UPDATE private.brizu_google_a_encerrar SET sem_acesso_em = clock_timestamp(), refresh_token_enc = NULL, access_token_enc = NULL WHERE id = v_enc;
  PERFORM public.brizu_reservar_encerramento_google(20);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.brizu_google_contatos_a_apagar c WHERE c.encerramento_id = v_enc), 'sem conexão nova, o registro tem de ficar');
  PERFORM pg_temp.conectar(f_dona, 'dona@prova.invalid');
  PERFORM public.brizu_reservar_encerramento_google(20);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e WHERE e.id = v_enc), 'a conexão antiga devia sair');
  PERFORM pg_temp.solta();
  PERFORM pg_temp.confere(pg_temp.reserva() ~ 'google_contato=people/parado', 'o contato parado devia sair pela conexão nova');

  -- 11. ATAQUE: a pessoa sai, a mesma conta volta antes da limpeza, e o evento de quem foi anonimizado voltaria com o nome
  UPDATE public.professionals SET active = true WHERE id = f_ana;
  PERFORM pg_temp.conectar(f_ana, 'ana@prova.invalid');
  UPDATE public.appointments SET google_event_id = 'ev-volta-sai' WHERE id = v_evento;
  UPDATE public.appointments SET google_event_id = 'ev-volta-fica' WHERE client_id = c_fica;
  UPDATE public.professionals SET active = false WHERE id = f_ana;
  PERFORM pg_temp.conectar(f_ana, 'ana@prova.invalid');
  PERFORM public.brizu_reservar_encerramento_google(20);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e WHERE e.professional_id = f_ana), 'a conta voltou: a limpeza dela devia sair');
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(f.referencia = v_evento::text AND f.sem_acesso_em IS NULL AND f.conta = private.brizu_conta_em_codigo('ana@prova.invalid'))
                             FROM private.brizu_fora_a_apagar f WHERE f.tipo = 'google_evento' AND f.professional_id = f_ana), 'só o evento de quem foi anonimizado vai para a fila geral');
  -- e se a conexão nova também some nesse instante: fica o registro, e o vínculo de evento que não foi limpo não é solto
  DELETE FROM private.brizu_fora_a_apagar WHERE tipo = 'google_evento' AND professional_id = f_ana;
  UPDATE public.professionals SET active = true WHERE id = f_ana;
  UPDATE public.professionals SET active = false WHERE id = f_ana;
  DELETE FROM private.brizu_google_a_encerrar WHERE professional_id = f_ana;
  PERFORM pg_temp.confere((SELECT count(*) = 1 AND bool_and(f.referencia = v_evento::text AND f.sem_acesso_em IS NOT NULL)
                             FROM private.brizu_fora_a_apagar f WHERE f.tipo = 'google_evento' AND f.professional_id = f_ana), 'sem conexão, o evento anonimizado sumiu sem registro');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.appointments a WHERE a.id = v_evento AND a.google_event_id = 'ev-volta-sai'), 'soltou evento que não foi limpo');

  RAISE NOTICE 'apagar-na-stripe-e-no-google OK';
END $$;

ROLLBACK;
