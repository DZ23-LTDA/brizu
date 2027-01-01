-- Prova da 20261124003165 (agendar para outra pessoa, fatia 1: o banco).
--   A) apelido: normalização (apóstrofo tipográfico, espaços) e validação (sem
--      quebra de linha, marcação, dígito, ponto; 2 a 40; ao menos uma letra);
--   B) atendidos_da_ficha: loja da ficha, ficha anonimizada, apelido único por
--      ficha, não muda de ficha, até 6 ativos (criar e desarquivar);
--   C) appointments: atendido só da MESMA ficha e loja, nunca sem nome, arquivado
--      não recebe horário novo (o que já apontava fica), nome inválido recusado;
--   D) reservas: o nome do atendido vai para o horário nas três (web, web com
--      reserva, WhatsApp); nome inválido não cria nada; o nome entra no hash
--      (mesma chave com outro atendido = idempotency_key_reused; sem atendido, o
--      hash é o de antes da migração);
--   E) R4: visitante com o telefone de uma ficha que já existe grava só o nome no
--      horário. A ficha não muda de nome; a lista dela não ganha, não perde e não
--      é ligada (nem com o MESMO apelido); a resposta e a chave gravada não dizem
--      nada da lista: o nome que existe na lista e o que não existe dão a mesma
--      resposta;
--   F) fidelidade: o horário do atendido concluído credita a ficha do responsável;
--   G) anonimização: os atendidos da ficha somem e os horários dela perdem o nome
--      (e não voltam a receber: lista e horário recusam ficha anonimizada);
--      a outra ficha não muda;
--   H) exportação do titular: "atendido" no agendamento e "pessoas_atendidas";
--      no horário que o titular marcou logado na ficha de outra pessoa, o nome do
--      atendido não sai (é dado da ficha dela), mas a prova da confirmação que ele
--      fez sai (quando e a versão, fatia 4); o horário que outra pessoa marcou na
--      ficha alheia não aparece;
--   I) assinaturas e ACL: uma função de cada nome (sem sobrecarga), só
--      service_role executa; a API não lê nem grava a lista fora da equipe.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FALHOU: %', _msg;
  END IF;
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
-- erro de uma instrução, ou NULL se passou (desfeita de todo jeito)
CREATE FUNCTION pg_temp.erro(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _sql;
    RAISE EXCEPTION USING ERRCODE = 'ZA001', MESSAGE = 'passou';
  EXCEPTION
    WHEN SQLSTATE 'ZA001' THEN RETURN NULL;
    WHEN OTHERS THEN RETURN SQLERRM;
  END;
END $f$;

-- A) apelido
DO $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['Pedro', 'Ana Maria', 'D''Ávila', 'João-Pedro', 'Zoë', 'Łukasz', 'Bá', repeat('a', 40)] LOOP
    PERFORM pg_temp.confere(private.brizu_apelido_valido(v), 'apelido válido recusado: ' || v);
  END LOOP;
  FOREACH v IN ARRAY ARRAY['A', repeat('a', 41), E'Pedro\nSilva', E'Pedro\tSilva', '*Pedro*', '_Pedro_', '~Pedro~',
                           '`Pedro`', 'Pedro 2', '11999998888', 'pedro.com', 'Ana  Maria', ' Ana', 'Ana ',
                           '<b>Ana</b>', '😀Ana', '--', '''''', 'Ana/Maria', 'Ana:Maria', '@ana'] LOOP
    PERFORM pg_temp.confere(NOT private.brizu_apelido_valido(v), 'apelido inválido aceito: ' || v);
  END LOOP;
  PERFORM pg_temp.confere(NOT coalesce(private.brizu_apelido_valido(NULL), false), 'apelido NULL aceito');
  PERFORM pg_temp.confere(private.brizu_apelido_normalizar(E'  Ana\n  Maria\t ') = 'Ana Maria', 'normalizar espaços');
  PERFORM pg_temp.confere(private.brizu_apelido_normalizar('D’Ávila') = 'D''Ávila', 'normalizar apóstrofo');
  PERFORM pg_temp.confere(private.brizu_apelido_normalizar(E' \n ') IS NULL, 'normalizar vazio');
END $$;

-- montagem: a loja pronta para agendar da semente, um horário livre, duas fichas
-- (a do João, com atendido, e a de outra pessoa) e uma loja vazia
DO $$
DECLARE
  v_loja uuid; v_prof uuid; v_serv uuid; v_dur int; v_r record; v_ini timestamptz;
  v_joao uuid := gen_random_uuid(); v_dona2 uuid := gen_random_uuid(); v_loja2 uuid;
  v_fj uuid; v_fo uuid; v_t uuid;
BEGIN
  SELECT s.id, ps.professional_id, sv.id, sv.duration_minutes
    INTO v_loja, v_prof, v_serv, v_dur
    FROM public.shops s
    JOIN public.services sv ON sv.shop_id = s.id AND sv.active
    JOIN public.professional_services ps ON ps.service_id = sv.id
   WHERE public.dz23_shop_ready_for_booking(s.id)
   ORDER BY s.created_at
   LIMIT 1;
  PERFORM pg_temp.confere(v_loja IS NOT NULL, 'sem loja pronta para agendar no banco de teste');
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.clients WHERE shop_id = v_loja AND private.brizu_cadastro_fone_nacional(phone) LIKE '119244400%';
  INSERT INTO auth.users (id, email) VALUES (v_joao, 'prova-atendido-' || v_joao || '@teste.invalid'),
                                            (v_dona2, 'prova-atendido-' || v_dona2 || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova Atendido 2', 'prova-atendido-' || replace(v_dona2::text, '-', ''), now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja2;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'João Titular', '11924440001', v_joao) RETURNING id INTO v_fj;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Outra Pessoa', '11924440002') RETURNING id INTO v_fo;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (v_loja, v_fj, 'Pedro') RETURNING id INTO v_t;
  INSERT INTO ids VALUES ('loja', v_loja), ('prof', v_prof), ('serv', v_serv), ('loja2', v_loja2),
                         ('joao', v_joao), ('fj', v_fj), ('fo', v_fo), ('pedro', v_t);
  FOR v_ini IN
    SELECT g FROM generate_series(
      date_trunc('day', now() + interval '50 days') + interval '9 hours',
      date_trunc('day', now() + interval '53 days') + interval '17 hours',
      interval '15 minutes') g
  LOOP
    SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
      v_loja, v_prof, v_serv, v_ini, v_ini + make_interval(mins => v_dur), 'Sonda', '11924440099', NULL, NULL,
      'atendido-sonda-' || md5(random()::text), NULL);
    EXIT WHEN v_r.ok;
    PERFORM pg_temp.confere(v_r.error IN ('slot_taken', 'outside_business_hours', 'blocked', 'professional_busy_google_calendar'),
      'sonda: erro inesperado ' || coalesce(v_r.error, ''));
  END LOOP;
  PERFORM pg_temp.confere(coalesce(v_r.ok, false), 'nenhum horário livre para a prova');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  DELETE FROM public.clients WHERE id = v_r.client_id;
  CREATE TEMP TABLE horario ON COMMIT DROP AS SELECT v_ini AS ini, v_ini + make_interval(mins => v_dur) AS fim;
  GRANT SELECT ON horario, ids TO PUBLIC;
END $$;

-- B) a lista da ficha
DO $$
DECLARE v_e text; v_n int; v_arq uuid;
BEGIN
  v_e := pg_temp.erro(format('INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (%L, %L, %L)',
                             pg_temp.id('loja2'), pg_temp.id('fj'), 'Maria'));
  PERFORM pg_temp.confere(v_e = 'atendido_de_outra_loja', 'atendido com loja diferente da ficha: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (%L, %L, %L)',
                             pg_temp.id('loja'), pg_temp.id('fj'), 'PEDRO'));
  PERFORM pg_temp.confere(v_e LIKE '%atendidos_da_ficha_apelido_uniq%', 'apelido repetido (maiúsculas) aceito: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (%L, %L, %L)',
                             pg_temp.id('loja'), pg_temp.id('fj'), E'Ma\nria'));
  PERFORM pg_temp.confere(v_e LIKE '%atendidos_da_ficha_apelido_valido%', 'apelido com quebra de linha aceito: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('UPDATE public.atendidos_da_ficha SET client_id = %L WHERE id = %L', pg_temp.id('fo'), pg_temp.id('pedro')));
  PERFORM pg_temp.confere(v_e = 'atendido_nao_muda_de_ficha', 'atendido mudou de ficha: ' || coalesce(v_e, 'passou'));

  -- até 6 ativos: Pedro + 5 = 6; o sétimo não entra; arquivar abre vaga; desarquivar
  -- um sétimo não passa
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido)
  SELECT pg_temp.id('loja'), pg_temp.id('fj'), a FROM unnest(ARRAY['Ana', 'Bia', 'Caio', 'Duda', 'Edu']) a;
  v_e := pg_temp.erro(format('INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (%L, %L, %L)',
                             pg_temp.id('loja'), pg_temp.id('fj'), 'Fabi'));
  PERFORM pg_temp.confere(v_e = 'limite_de_atendidos', 'sétimo atendido ativo aceito: ' || coalesce(v_e, 'passou'));
  UPDATE public.atendidos_da_ficha SET archived_at = now() WHERE client_id = pg_temp.id('fj') AND apelido = 'Edu'
  RETURNING id INTO v_arq;
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (pg_temp.id('loja'), pg_temp.id('fj'), 'Fabi');
  v_e := pg_temp.erro(format('UPDATE public.atendidos_da_ficha SET archived_at = NULL WHERE id = %L', v_arq));
  PERFORM pg_temp.confere(v_e = 'limite_de_atendidos', 'desarquivar o sétimo passou: ' || coalesce(v_e, 'passou'));
  SELECT count(*) INTO v_n FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fj') AND archived_at IS NULL;
  PERFORM pg_temp.confere(v_n = 6, 'a ficha devia ter 6 ativos, tem ' || v_n);
  INSERT INTO ids VALUES ('edu_arquivado', v_arq);
  -- a outra ficha tem a própria conta (o limite é por ficha)
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (pg_temp.id('loja'), pg_temp.id('fo'), 'Pedro');
END $$;

-- C) o atendido no horário
DO $$
DECLARE v_r record; h record; v_ag uuid; v_e text; v_outro uuid;
BEGIN
  SELECT * INTO h FROM horario;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'João Titular', '11924440001',
    NULL, NULL, 'atendido-c-' || md5(random()::text), pg_temp.id('joao'));
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('fj'), 'C: reserva da ficha do João: ' || coalesce(v_r.error, ''));
  v_ag := v_r.appointment_id;
  SELECT id INTO v_outro FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fo');
  v_e := pg_temp.erro(format('UPDATE public.appointments SET atendido_id = %L, atendido_nome = %L WHERE id = %L', v_outro, 'Pedro', v_ag));
  PERFORM pg_temp.confere(v_e = 'atendido_de_outra_ficha', 'C: atendido de outra ficha aceito: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('UPDATE public.appointments SET atendido_id = %L WHERE id = %L', pg_temp.id('pedro'), v_ag));
  PERFORM pg_temp.confere(v_e LIKE '%appointments_atendido_com_nome%', 'C: atendido sem nome aceito: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('UPDATE public.appointments SET atendido_nome = %L WHERE id = %L', '*Pedro*', v_ag));
  PERFORM pg_temp.confere(v_e LIKE '%appointments_atendido_nome_valido%', 'C: nome com marcação aceito: ' || coalesce(v_e, 'passou'));
  v_e := pg_temp.erro(format('UPDATE public.appointments SET atendido_id = %L, atendido_nome = %L WHERE id = %L',
                             pg_temp.id('edu_arquivado'), 'Edu', v_ag));
  PERFORM pg_temp.confere(v_e = 'atendido_de_outra_ficha', 'C: atendido arquivado recebeu horário: ' || coalesce(v_e, 'passou'));
  UPDATE public.appointments SET atendido_id = pg_temp.id('pedro'), atendido_nome = 'Pedro' WHERE id = v_ag;
  -- arquivar o Pedro não solta o horário que já apontava para ele
  UPDATE public.atendidos_da_ficha SET archived_at = now() WHERE id = pg_temp.id('pedro');
  UPDATE public.appointments SET notes = 'continua' WHERE id = v_ag;
  PERFORM pg_temp.confere((SELECT atendido_id FROM public.appointments WHERE id = v_ag) = pg_temp.id('pedro'),
    'C: o horário perdeu o atendido arquivado');
  UPDATE public.atendidos_da_ficha SET archived_at = NULL WHERE id = pg_temp.id('pedro');
  -- trocar a ficha do horário com o atendido ligado: recusa (a pessoa é de outra ficha)
  v_e := pg_temp.erro(format('UPDATE public.appointments SET client_id = %L WHERE id = %L', pg_temp.id('fo'), v_ag));
  PERFORM pg_temp.confere(v_e = 'atendido_de_outra_ficha', 'C: trocar a ficha levou o atendido junto: ' || coalesce(v_e, 'passou'));
  DELETE FROM public.appointments WHERE id = v_ag;
END $$;

-- D) e E) as reservas
DO $$
DECLARE
  h record; v_r record; v_r2 record; v_chave text; v_ag record; v_lista_antes text; v_lista_depois text;
  v_resp jsonb; v_hash text;
BEGIN
  SELECT * INTO h FROM horario;
  SELECT string_agg(id::text || ':' || apelido || ':' || coalesce(archived_at::text, '-'), ',' ORDER BY id)
    INTO v_lista_antes FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fo');

  -- E1) o telefone de uma ficha sem conta (a da Outra Pessoa, que tem o Pedro na
  --     lista), outro nome de quem agenda, atendido = o MESMO apelido da lista
  v_chave := 'atendido-e1-' || md5(random()::text);
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Nome Diferente', '11924440002',
    NULL, NULL, v_chave, NULL, _atendido_nome => 'Pedro', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('fo'), 'E1: reserva no telefone da ficha: ' || coalesce(v_r.error, ''));
  SELECT a.atendido_nome, a.atendido_id INTO v_ag FROM public.appointments a WHERE a.id = v_r.appointment_id;
  PERFORM pg_temp.confere(v_ag.atendido_nome = 'Pedro', 'E1: o nome do atendido não foi para o horário');
  PERFORM pg_temp.confere(v_ag.atendido_id IS NULL, 'E1: o visitante LIGOU o horário à pessoa da lista (R4)');
  PERFORM pg_temp.confere((SELECT name FROM public.clients WHERE id = pg_temp.id('fo')) = 'Outra Pessoa',
    'E1: a ficha mudou de nome (R4)');
  SELECT response_body INTO v_resp FROM public.idempotency_keys WHERE key = v_chave;
  PERFORM pg_temp.confere(NOT (v_resp::text ILIKE '%pedro%') AND NOT (v_resp ? 'atendido') AND NOT (v_resp ? 'atendido_id'),
    'E1: a chave gravada fala da lista: ' || v_resp::text);
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- E2) o mesmo, com um nome que NÃO está na lista: a lista não ganha ninguém, e a
  --     resposta tem a mesma forma (nada distingue "está na lista" de "não está")
  SELECT * INTO v_r2 FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Nome Diferente', '11924440002',
    NULL, NULL, 'atendido-e2-' || md5(random()::text), NULL, _atendido_nome => 'Mariana', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r2.ok AND v_r2.client_id = v_r.client_id AND v_r2.error IS NULL AND v_r.error IS NULL,
    'E2: a resposta com nome fora da lista difere da com nome na lista');
  SELECT string_agg(id::text || ':' || apelido || ':' || coalesce(archived_at::text, '-'), ',' ORDER BY id)
    INTO v_lista_depois FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fo');
  PERFORM pg_temp.confere(v_lista_depois = v_lista_antes, 'E2: a reserva mexeu na lista da ficha (R4): ' || v_lista_depois);
  DELETE FROM public.appointments WHERE id = v_r2.appointment_id;

  -- I) a resposta das três reservas só tem ok, appointment_id, client_id e error
  PERFORM pg_temp.confere((SELECT bool_and(p.proargnames[p.pronargs + 1:] = ARRAY['ok', 'appointment_id', 'client_id', 'error'])
                             FROM pg_proc p
                            WHERE p.oid IN ('public.book_appointment_guest'::regproc, 'public.book_appointment_guest_com_reserva'::regproc,
                                            'public.book_appointment_whatsapp'::regproc)),
    'I: alguma reserva devolve mais do que ok, appointment_id, client_id e error');

  -- D1) telefone novo, para outra pessoa: a ficha nasce com o nome de quem agenda
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, 'atendido-d1-' || md5(random()::text), _atendido_nome => E'  Dona  Lurdes\n', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok, 'D1: reserva nova: ' || coalesce(v_r.error, ''));
  PERFORM pg_temp.confere((SELECT atendido_nome FROM public.appointments WHERE id = v_r.appointment_id) = 'Dona Lurdes',
    'D1: o nome do atendido não saiu normalizado no horário');
  PERFORM pg_temp.confere((SELECT name FROM public.clients WHERE id = v_r.client_id) = 'Carla Responsável',
    'D1: a ficha nova devia ter o nome de quem agenda');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.atendidos_da_ficha WHERE client_id = v_r.client_id),
    'D1: a reserva criou atendido na ficha nova');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- D2) nome inválido: recusa e nada é criado
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440004',
    NULL, NULL, 'atendido-d2-' || md5(random()::text), _atendido_nome => '*promo* 11999998888', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(NOT v_r.ok AND v_r.error = 'atendido_nome_invalid', 'D2: nome inválido: ' || coalesce(v_r.error, 'ok'));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.clients WHERE shop_id = pg_temp.id('loja')
                                         AND private.brizu_cadastro_fone_nacional(phone) = '11924440004'),
    'D2: o nome inválido criou ficha');

  -- D3) idempotência: o atendido entra no pedido
  v_chave := 'atendido-d3-' || md5(random()::text);
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, v_chave, _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  SELECT * INTO v_r2 FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, v_chave, _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok AND v_r2.ok AND v_r2.appointment_id = v_r.appointment_id, 'D3: a repetição devia devolver o mesmo horário');
  SELECT * INTO v_r2 FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, v_chave, _atendido_nome => 'Outra Pessoa', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(NOT v_r2.ok AND v_r2.error = 'idempotency_key_reused', 'D3: outro atendido com a mesma chave: ' || coalesce(v_r2.error, 'ok'));
  SELECT * INTO v_r2 FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, v_chave);
  PERFORM pg_temp.confere(NOT v_r2.ok AND v_r2.error = 'idempotency_key_reused', 'D3: sem atendido com a chave de um pedido com atendido: ' || coalesce(v_r2.error, 'ok'));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- D4) sem atendido, o hash é o de antes desta migração (repetição de pedido
  --     feito antes do deploy não vira idempotency_key_reused)
  v_chave := 'atendido-d4-' || md5(random()::text);
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, v_chave);
  v_hash := encode(extensions.digest(concat_ws(chr(31), pg_temp.id('loja')::text, pg_temp.id('prof')::text, pg_temp.id('serv')::text,
              h.ini::text, h.fim::text, 'Carla Responsável', '11924440003', '', ''), 'sha256'), 'hex');
  PERFORM pg_temp.confere((SELECT response_body ->> 'request_hash' FROM public.idempotency_keys WHERE key = v_chave) = v_hash,
    'D4: o hash do pedido sem atendido mudou');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- D5) WhatsApp (conversa que não prova o telefone: segue como visitante)
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    gen_random_uuid()::text, NULL, NULL, 'atendido-d5-' || md5(random()::text), NULL, NULL, _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok AND (SELECT atendido_nome FROM public.appointments WHERE id = v_r.appointment_id) = 'Lurdes',
    'D5: WhatsApp não gravou o atendido: ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  -- E3) WhatsApp no telefone da mesma ficha sem conta: só o nome no horário
  SELECT * INTO v_r FROM public.book_appointment_whatsapp(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Nome Diferente', '11924440002',
    gen_random_uuid()::text, NULL, NULL, 'atendido-e3-' || md5(random()::text), NULL, NULL, _atendido_nome => 'Pedro', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('fo'), 'E3: reserva pelo WhatsApp: ' || coalesce(v_r.error, ''));
  PERFORM pg_temp.confere((SELECT atendido_id IS NULL AND atendido_nome = 'Pedro' FROM public.appointments WHERE id = v_r.appointment_id),
    'E3: o WhatsApp sem prova ligou o horário à pessoa da lista (R4)');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;
  SELECT string_agg(id::text || ':' || apelido || ':' || coalesce(archived_at::text, '-'), ',' ORDER BY id)
    INTO v_lista_depois FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fo');
  PERFORM pg_temp.confere(v_lista_depois = v_lista_antes, 'E3: a reserva pelo WhatsApp mexeu na lista (R4)');
  PERFORM pg_temp.confere((SELECT name FROM public.clients WHERE id = pg_temp.id('fo')) = 'Outra Pessoa', 'E3: a ficha mudou de nome');
END $$;

-- H) exportação do titular (o João: ficha ligada à conta)
DO $$
DECLARE h record; v_r record; v_arq jsonb; v_alheio uuid; v_de_outro uuid; v_e jsonb;
  v_quando constant timestamptz := date_trunc('second', now()) - interval '3 days';
BEGIN
  SELECT * INTO h FROM horario;
  -- o João marcou logado na ficha de outra pessoa, com o nome de quem seria atendido
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por, atendido_nome, atendido_declaracao_em, atendido_declaracao_versao)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('fo'), now() + interval '40 days',
          now() + interval '40 days 30 minutes', 'confirmed', 50, pg_temp.id('joao'), 'Lianara', v_quando, 'r61-v1')
  RETURNING id INTO v_alheio;
  -- outra conta marcou na mesma ficha alheia, com confirmação: nada disso é do João
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por, atendido_nome, atendido_declaracao_em, atendido_declaracao_versao)
  VALUES (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('fo'), now() + interval '41 days',
          now() + interval '41 days 30 minutes', 'confirmed', 50, gen_random_uuid(), 'Ondina', v_quando, 'r61-v1')
  RETURNING id INTO v_de_outro;
  SET LOCAL session_replication_role = origin;
  SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'João Titular', '11924440001',
    NULL, NULL, 'atendido-h-' || md5(random()::text), pg_temp.id('joao'), _atendido_nome => 'Pedro', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok AND v_r.client_id = pg_temp.id('fj'), 'H: reserva do João logado: ' || coalesce(v_r.error, ''));
  UPDATE public.appointments SET atendido_id = pg_temp.id('pedro') WHERE id = v_r.appointment_id;
  v_arq := public.exportar_dados_do_titular(pg_temp.id('joao'), NULL, NULL) -> 'arquivo';
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq -> 'agendamentos') e
                                   WHERE e ->> 'agendamento_id' = v_r.appointment_id::text AND e ->> 'atendido' = 'Pedro'),
    'H: o agendamento exportado não diz o atendido');
  PERFORM pg_temp.confere(jsonb_array_length(v_arq -> 'pessoas_atendidas') = 7
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq -> 'pessoas_atendidas') e WHERE e ->> 'apelido' = 'Pedro'),
    'H: "pessoas_atendidas" devia ter os 7 da ficha do João (6 ativos e 1 arquivado): ' || coalesce((v_arq -> 'pessoas_atendidas')::text, 'nada'));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq -> 'pessoas_atendidas') e
                                       WHERE e ->> 'ficha_id' = pg_temp.id('fo')::text),
    'H: a exportação trouxe atendido de outra ficha');
  PERFORM pg_temp.confere(v_arq -> 'sobre' -> 'secoes' ? 'pessoas_atendidas', 'H: a seção nova não está descrita');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq -> 'agendamentos') e
                                   WHERE e ->> 'agendamento_id' = v_alheio::text AND e ->> 'vinculo' = 'agendado_por_voce'
                                     AND e ->> 'atendido' IS NULL)
      AND position('Lianara' IN v_arq::text) = 0,
    'H: o horário na ficha de outra pessoa levou o nome do atendido para a exportação do João');
  -- fatia 4: quem marcou logado na ficha de outra pessoa recebe a prova da confirmação
  -- que fez (quando e a versão), sem o nome de quem foi atendido nem dado da ficha dela
  SELECT e INTO v_e FROM jsonb_array_elements(v_arq -> 'agendamentos') e
   WHERE e ->> 'agendamento_id' = v_alheio::text;
  PERFORM pg_temp.confere(v_e ->> 'vinculo' = 'agendado_por_voce'
      AND (v_e ->> 'atendido_confirmacao_em')::timestamptz = v_quando
      AND v_e ->> 'atendido_confirmacao_versao' = 'r61-v1'
      AND v_e ->> 'atendido' IS NULL AND v_e ->> 'ficha_id' IS NULL,
    'H: o João não recebeu a prova da confirmação que fez na ficha de outra pessoa (ou recebeu dado dela): '
      || coalesce(v_e::text, 'nada'));
  PERFORM pg_temp.confere(position('Outra Pessoa' IN v_arq::text) = 0,
    'H: o nome da ficha de outra pessoa foi para a exportação do João');
  -- e nas fichas dele a prova segue saindo
  SELECT e INTO v_e FROM jsonb_array_elements(v_arq -> 'agendamentos') e
   WHERE e ->> 'agendamento_id' = v_r.appointment_id::text;
  PERFORM pg_temp.confere(v_e ->> 'vinculo' = 'sua_ficha' AND v_e ->> 'atendido_confirmacao_versao' = 'r61-v1'
      AND v_e ->> 'atendido_confirmacao_em' IS NOT NULL,
    'H: a prova da confirmação sumiu do horário da ficha do João: ' || coalesce(v_e::text, 'nada'));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq -> 'agendamentos') e
                                       WHERE e ->> 'agendamento_id' = v_de_outro::text)
      AND position('Ondina' IN v_arq::text) = 0,
    'H: o horário que outra conta marcou na ficha alheia foi para a exportação do João');
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.appointments WHERE id IN (v_alheio, v_de_outro);
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('ag_h', v_r.appointment_id);
END $$;

-- F) fidelidade: o horário do Pedro concluído credita a ficha do João
DO $$
DECLARE v_n int;
BEGIN
  UPDATE public.appointments SET status = 'completed', price = coalesce(nullif(price, 0), 50) WHERE id = pg_temp.id('ag_h');
  SELECT count(*) INTO v_n FROM public.loyalty_transactions
   WHERE appointment_id = pg_temp.id('ag_h') AND kind = 'earn_points';
  PERFORM pg_temp.confere(v_n = 1, 'F: o atendimento concluído devia gerar um crédito, gerou ' || v_n);
  PERFORM pg_temp.confere((SELECT client_id FROM public.loyalty_transactions
                            WHERE appointment_id = pg_temp.id('ag_h') AND kind = 'earn_points') = pg_temp.id('fj'),
    'F: o crédito do horário do atendido não foi para a ficha do responsável');
END $$;

-- G) anonimização da ficha do João: atendidos somem, horários perdem o nome; a
--    outra ficha não muda
DO $$
BEGIN
  UPDATE public.clients SET anonimizada_em = now(), name = 'Cliente removido' WHERE id = pg_temp.id('fj');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fj')),
    'G: a ficha anonimizada ainda tem atendidos');
  PERFORM pg_temp.confere((SELECT atendido_nome IS NULL AND atendido_id IS NULL FROM public.appointments WHERE id = pg_temp.id('ag_h')),
    'G: o horário da ficha anonimizada ainda tem o nome do atendido');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.atendidos_da_ficha WHERE client_id = pg_temp.id('fo') AND apelido = 'Pedro'),
    'G: a anonimização apagou atendido de OUTRA ficha');
  PERFORM pg_temp.confere(pg_temp.erro(format('INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (%L, %L, %L)',
                                              pg_temp.id('loja'), pg_temp.id('fj'), 'Novo')) = 'ficha_anonimizada',
    'G: ficha anonimizada recebeu atendido');
  -- e nenhum horário dela volta a receber nome (o caminho da conta e o da equipe
  -- chegam com o client_id pronto)
  PERFORM pg_temp.confere(pg_temp.erro(format('UPDATE public.appointments SET atendido_nome = %L WHERE id = %L',
                                              'Novo', pg_temp.id('ag_h'))) = 'ficha_anonimizada',
    'G: horário da ficha anonimizada recebeu nome');
  PERFORM pg_temp.confere(pg_temp.erro(format(
      'INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, atendido_nome) '
      'SELECT %L, %L, %L, %L, h.ini + interval ''5 hours'', h.fim + interval ''5 hours'', ''confirmed'', 40, %L FROM horario h',
      pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.id('fj'), 'Novo')) = 'ficha_anonimizada',
    'G: horário novo com nome na ficha anonimizada');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM private.lgpd_decisao_por_tabela()
                                   WHERE tabela = 'public.atendidos_da_ficha' AND coluna = 'client_id' AND decisao = 'apagar'),
    'G: a tabela nova não está na decisão da anonimização como "apagar"');
END $$;

-- I) assinaturas, ACL e a API
DO $$
DECLARE f text; v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace
     AND proname IN ('book_appointment_guest', 'book_appointment_guest_com_reserva', 'book_appointment_whatsapp');
  PERFORM pg_temp.confere(v_n = 3, 'I: devia haver uma função de cada reserva (sem sobrecarga), há ' || v_n);
  FOREACH f IN ARRAY ARRAY[
    'public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text)',
    'public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)',
    'public.book_appointment_whatsapp(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, uuid, uuid, text, text)']
  LOOP
    PERFORM pg_temp.confere(has_function_privilege('service_role', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE'), 'I: ACL de ' || f);
    PERFORM pg_temp.confere((SELECT prosecdef FROM pg_proc WHERE oid = f::regprocedure), 'I: ' || f || ' sem SECURITY DEFINER');
  END LOOP;
  -- a validação entra nos CHECK: a equipe que grava o horário (authenticated) precisa executá-la; anon não
  PERFORM pg_temp.confere(has_function_privilege('authenticated', 'private.brizu_apelido_valido(text)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'private.brizu_apelido_valido(text)', 'EXECUTE'),
    'I: ACL da private.brizu_apelido_valido (authenticated sim, anon não)');
  FOREACH f IN ARRAY ARRAY['private.brizu_apelido_normalizar(text)',
                           'private.brizu_atendido_confere()', 'private.brizu_atendido_da_mesma_ficha()',
                           'private.brizu_atendidos_da_ficha_anonimizada()']
  LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND NOT has_function_privilege('anon', f, 'EXECUTE'), 'I: a API executa ' || f);
  END LOOP;
  -- a lista: só leitura para authenticated (a RLS diz quem); anon nada; ninguém grava pela API
  PERFORM pg_temp.confere(NOT has_table_privilege('anon', 'public.atendidos_da_ficha', 'SELECT'), 'I: anon lê a lista');
  PERFORM pg_temp.confere(NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) r(papel), unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
       WHERE has_table_privilege(r.papel, 'public.atendidos_da_ficha', p.priv)),
    'I: a API grava na lista');
  PERFORM pg_temp.confere((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.atendidos_da_ficha'::regclass),
    'I: a lista sem RLS');
END $$;

-- I) a conta do cliente (titular da ficha, sem papel na loja) não lê a lista
DO $$
DECLARE v_n int; v_uid uuid := gen_random_uuid(); v_f uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_uid, 'prova-atendido-cli-' || v_uid || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (pg_temp.id('loja'), 'Cliente Conta', '11924440005', v_uid, v_uid) RETURNING id INTO v_f;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (pg_temp.id('loja'), v_f, 'Filipe');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.atendidos_da_ficha;
  RESET ROLE;
  PERFORM pg_temp.confere(v_n = 0, 'I: a conta do cliente leu ' || v_n || ' atendidos pela API');
END $$;

-- J) fatia 2: a confirmação de quem agenda para outra pessoa. O ATAQUE: cada
--    reserva alcançável (convidado, web com reserva, WhatsApp e cliente logado)
--    com o nome e SEM a confirmação, com versão antiga e com versão inventada:
--    nada é gravado. Com a versão vigente, o horário guarda a data e a versão.
DO $$
DECLARE
  h record; v_r record; v_v text; v_uid uuid := gen_random_uuid(); v_f uuid; v_ag record; v_n int;
  v_antes int;
BEGIN
  SELECT * INTO h FROM horario;
  -- o horário da prova livre de novo (seções anteriores deixam o do H; tudo é desfeito no fim)
  DELETE FROM public.appointments
   WHERE professional_id = pg_temp.id('prof') AND tstzrange(starts_at, ends_at, '[)') && tstzrange(h.ini, h.fim, '[)');
  DELETE FROM public.appointment_holds
   WHERE professional_id = pg_temp.id('prof') AND tstzrange(starts_at, ends_at, '[)') && tstzrange(h.ini, h.fim, '[)');
  SELECT count(*) INTO v_antes FROM public.appointments WHERE starts_at = h.ini AND professional_id = pg_temp.id('prof');
  FOREACH v_v IN ARRAY ARRAY[NULL, 'r61-v0', 'inventada', ''] LOOP
    SELECT * INTO v_r FROM public.book_appointment_guest(
      pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
      NULL, NULL, 'atendido-j1-' || md5(random()::text), _atendido_nome => 'Lurdes', _declaracao_versao => v_v);
    PERFORM pg_temp.confere(NOT v_r.ok AND v_r.error = CASE WHEN v_v IS NULL THEN 'declaracao_obrigatoria' ELSE 'declaracao_desatualizada' END,
      'J1: convidado com versão ' || coalesce(v_v, 'nula') || ' passou: ' || coalesce(v_r.error, 'ok'));
    SELECT * INTO v_r FROM public.book_appointment_guest_com_reserva(
      pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
      NULL, NULL, 'atendido-j2-' || md5(random()::text), NULL, _atendido_nome => 'Lurdes', _declaracao_versao => v_v);
    PERFORM pg_temp.confere(NOT v_r.ok AND v_r.error LIKE 'declaracao_%',
      'J2: web com reserva e versão ' || coalesce(v_v, 'nula') || ' passou: ' || coalesce(v_r.error, 'ok'));
    SELECT * INTO v_r FROM public.book_appointment_whatsapp(
      pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
      gen_random_uuid()::text, NULL, NULL, 'atendido-j3-' || md5(random()::text), NULL, NULL,
      _atendido_nome => 'Lurdes', _declaracao_versao => v_v);
    PERFORM pg_temp.confere(NOT v_r.ok AND v_r.error LIKE 'declaracao_%',
      'J3: WhatsApp com versão ' || coalesce(v_v, 'nula') || ' passou: ' || coalesce(v_r.error, 'ok'));
  END LOOP;
  SELECT count(*) INTO v_n FROM public.appointments WHERE starts_at = h.ini AND professional_id = pg_temp.id('prof');
  PERFORM pg_temp.confere(v_n = v_antes, 'J: reserva recusada deixou horário gravado');

  -- J4) o cliente logado (o pai na própria conta), pela API, como authenticated
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_uid, 'prova-atendido-j-' || v_uid || '@teste.invalid');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id, user_id)
  VALUES (pg_temp.id('loja'), 'Pai Logado', '11924440006', v_uid, v_uid) RETURNING id INTO v_f;
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  FOREACH v_v IN ARRAY ARRAY[NULL, 'r61-v0', 'inventada'] LOOP
    SELECT * INTO v_r FROM public.book_appointment_customer(
      pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), v_f, h.ini, h.fim,
      _atendido_nome => 'Filho', _declaracao_versao => v_v);
    PERFORM pg_temp.confere(NOT v_r.ok AND v_r.error LIKE 'declaracao_%',
      'J4: cliente logado com versão ' || coalesce(v_v, 'nula') || ' passou: ' || coalesce(v_r.error, 'ok'));
  END LOOP;
  SELECT * INTO v_r FROM public.book_appointment_customer(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), v_f, h.ini, h.fim,
    _atendido_nome => '  Filho ', _declaracao_versao => 'r61-v1');
  RESET ROLE;
  PERFORM pg_temp.confere(v_r.ok, 'J4: cliente logado com a versão vigente recusado: ' || coalesce(v_r.error, ''));
  SELECT a.atendido_nome, a.atendido_declaracao_em, a.atendido_declaracao_versao INTO v_ag
    FROM public.appointments a WHERE a.id = v_r.appointment_id;
  PERFORM pg_temp.confere(v_ag.atendido_nome = 'Filho' AND v_ag.atendido_declaracao_versao = 'r61-v1'
      AND v_ag.atendido_declaracao_em = now(), 'J4: o horário não guardou a confirmação');

  -- J5) remarcar mantém a confirmação; trocar o nome sem confirmação nova a tira;
  --     trocar com confirmação nova a mantém
  UPDATE public.appointments SET starts_at = starts_at + interval '1 minute', ends_at = ends_at + interval '1 minute'
   WHERE id = v_r.appointment_id;
  PERFORM pg_temp.confere((SELECT atendido_declaracao_versao = 'r61-v1' FROM public.appointments WHERE id = v_r.appointment_id),
    'J5: remarcar apagou a confirmação');
  UPDATE public.appointments SET atendido_nome = 'Filha' WHERE id = v_r.appointment_id;
  PERFORM pg_temp.confere((SELECT atendido_declaracao_em IS NULL AND atendido_declaracao_versao IS NULL
                             FROM public.appointments WHERE id = v_r.appointment_id),
    'J5: trocar o nome manteve a confirmação do nome antigo');
  UPDATE public.appointments SET atendido_nome = 'Filho', atendido_declaracao_em = now() + interval '1 second',
         atendido_declaracao_versao = 'r61-v1' WHERE id = v_r.appointment_id;
  PERFORM pg_temp.confere((SELECT atendido_declaracao_versao = 'r61-v1' FROM public.appointments WHERE id = v_r.appointment_id),
    'J5: trocar o nome com confirmação nova a perdeu');

  -- J6) o banco amarra data, versão e nome
  PERFORM pg_temp.confere(pg_temp.erro(format('UPDATE public.appointments SET atendido_declaracao_em = NULL WHERE id = %L', v_r.appointment_id))
      LIKE '%appointments_atendido_declaracao_coerente%', 'J6: versão sem data aceita');
  UPDATE public.appointments SET atendido_nome = NULL WHERE id = v_r.appointment_id;
  PERFORM pg_temp.confere((SELECT atendido_declaracao_em IS NULL AND atendido_declaracao_versao IS NULL
                             FROM public.appointments WHERE id = v_r.appointment_id),
    'J6: o nome sumiu e a confirmação ficou');
  PERFORM pg_temp.confere(pg_temp.erro(format('UPDATE public.appointments SET atendido_declaracao_em = now(), atendido_declaracao_versao = %L WHERE id = %L', 'r61-v1', v_r.appointment_id))
      LIKE '%appointments_atendido_declaracao_coerente%', 'J6: confirmação sem nome aceita');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- J7) sem o nome, a versão mandada é ignorada (o horário é de quem agenda)
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, 'atendido-j7-' || md5(random()::text), _declaracao_versao => 'inventada');
  PERFORM pg_temp.confere(v_r.ok AND (SELECT atendido_declaracao_em IS NULL AND atendido_declaracao_versao IS NULL
                                        FROM public.appointments WHERE id = v_r.appointment_id),
    'J7: versão sem nome gravada ou recusada: ' || coalesce(v_r.error, ''));
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- J8) a anonimização da ficha leva o nome e a confirmação juntos
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Mãe Visitante', '11924440007',
    NULL, NULL, 'atendido-j8-' || md5(random()::text), _atendido_nome => 'Filho', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok, 'J8: reserva: ' || coalesce(v_r.error, ''));
  UPDATE public.clients SET anonimizada_em = now(), name = 'Cliente removido' WHERE id = v_r.client_id;
  PERFORM pg_temp.confere((SELECT atendido_nome IS NULL AND atendido_declaracao_em IS NULL AND atendido_declaracao_versao IS NULL
                             FROM public.appointments WHERE id = v_r.appointment_id),
    'J8: a anonimização deixou a confirmação');
  DELETE FROM public.appointments WHERE id = v_r.appointment_id;

  -- J9) a versão sai das aceitas depois de uma reserva gravada: a repetição do
  --     MESMO pedido (mesma chave) recebe a resposta gravada; um pedido novo com a
  --     versão antiga é recusado
  SELECT * INTO v_r FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, 'atendido-j9-chave', _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_r.ok, 'J9: reserva: ' || coalesce(v_r.error, ''));
  CREATE OR REPLACE FUNCTION private.brizu_declaracao_versao_aceita(_versao text)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$ SELECT false $f$;
  SELECT * INTO v_ag FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini, h.fim, 'Carla Responsável', '11924440003',
    NULL, NULL, 'atendido-j9-chave', _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(v_ag.ok AND v_ag.appointment_id = v_r.appointment_id,
    'J9: a repetição do pedido gravado foi recusada: ' || coalesce(v_ag.error, ''));
  SELECT * INTO v_ag FROM public.book_appointment_guest(
    pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), h.ini + interval '1 day', h.fim + interval '1 day',
    'Carla Responsável', '11924440003', NULL, NULL, 'atendido-j9-outra', _atendido_nome => 'Lurdes', _declaracao_versao => 'r61-v1');
  PERFORM pg_temp.confere(NOT v_ag.ok AND v_ag.error = 'declaracao_desatualizada',
    'J9: pedido novo com a versão retirada passou: ' || coalesce(v_ag.error, 'ok'));
END $$;

-- H2) depois da 20261124003431, as âncoras da 20261124003383 seguem na exportação, uma vez cada:
--     a 20261124003453 (acessos do suporte) e as seções seguintes entram por elas. Só vale com a
--     3383 aplicada (a função das oito fontes existe)
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('public.exportar_dados_do_titular(uuid, text, text)'::regprocedure);
  v_ancora text;
BEGIN
  IF pg_catalog.to_regprocedure('private.brizu_exportar_oito_fontes(uuid, uuid[])') IS NULL THEN
    RETURN;
  END IF;
  FOREACH v_ancora IN ARRAY ARRAY['/* [encaixe:secao] */', '/* [encaixe:explicacao] */'] LOOP
    PERFORM pg_temp.confere(
      (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_ancora, ''))) = pg_catalog.length(v_ancora),
      'H2: a âncora ' || v_ancora || ' não aparece uma única vez na exportação');
  END LOOP;
END $$;

ROLLBACK;
