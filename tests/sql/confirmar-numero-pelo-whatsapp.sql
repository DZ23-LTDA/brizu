-- Prova da 20261124003448: confirmar o número pelo WhatsApp ao marcar sem conta.
--   O  desligada: a reserva é a de sempre; ligar é de dona, sócia e administração, a gerência vê, os outros não;
--   E  ligada: sem prova nada é gravado, e chamar a função direto não escapa; conta e Sofia não mudam;
--   M  a mensagem: outro número, sem número, estrangeiro com os mesmos dígitos, outro estabelecimento, com e sem o 9;
--   G  a prova é de um navegador, vale uma vez, não é gasta quando o horário já foi, e a repetição devolve a mesma reserva;
--   T  prazos: 10 minutos para mandar, 30 para usar;
--   F  reservas falsas de antes não gastam o limite de quem prova o número;
--   Q  queda: suspende, avisa uma vez por queda a quem gerencia, e volta sozinha;
--   C  a mensagem não soma não lida nem chama a equipe; texto parecido sem pedido é mensagem comum;
--   D  descarte e permissões.
-- Duas reservas ao mesmo tempo com a mesma prova: tests/sql/prova-do-numero-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;

-- Conexão nova: ninguém disse quem é. Tem de vir antes do primeiro set_config
DO $$
DECLARE v_sql text;
BEGIN
  PERFORM pg_temp.confere(current_setting('request.jwt.claims', true) IS NULL, 'a prova da conexão nova precisa vir primeiro');
  PERFORM pg_temp.confere(private.brizu_prova_exigida(NULL) IS FALSE AND private.brizu_prova_exigida(gen_random_uuid()) IS FALSE
    AND private.brizu_e_prova_do_numero(NULL, NULL) IS FALSE AND private.brizu_gastar_prova(NULL, NULL) IS FALSE,
    'conexão nova: não respondeu falso');
  FOREACH v_sql IN ARRAY ARRAY[
    'SELECT public.brizu_confirmacao_do_numero(gen_random_uuid())',
    'SELECT public.brizu_ligar_confirmacao_do_numero(gen_random_uuid(), true)'] LOOP
    BEGIN
      EXECUTE v_sql;
      RAISE EXCEPTION 'FALHOU: conexão nova: aceitou %', v_sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('owner'), ('admin'), ('manager'), ('reception'), ('professional'), ('cliente'), ('estranho'),
  ('dona_de_outro'), ('ex_membro'), ('loja'), ('outra'), ('prof'), ('prof_outra'), ('serv'), ('serv_outra'), ('conversa');
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := 'ERRO: ' || SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN v;
END $f$;
-- a partir das 9h de daqui a 5 dias, no relógio da loja; cada _n é um horário
CREATE FUNCTION pg_temp.hora(_n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $f$
  SELECT (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '5 days 9 hours'
          + make_interval(mins => 30 * _n)) AT TIME ZONE 'America/Sao_Paulo'
$f$;
-- 'marcou' ou o erro; _prova nula = a página sem prova
CREATE FUNCTION pg_temp.pagina(_fone text, _n integer, _prova jsonb DEFAULT NULL, _conta uuid DEFAULT NULL, _chave text DEFAULT NULL,
  _loja text DEFAULT 'loja') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record; v_prof uuid := pg_temp.id(CASE _loja WHEN 'loja' THEN 'prof' ELSE 'prof_outra' END);
        v_serv uuid := pg_temp.id(CASE _loja WHEN 'loja' THEN 'serv' ELSE 'serv_outra' END);
BEGIN
  IF _prova IS NULL THEN
    SELECT * INTO r FROM public.book_appointment_guest_com_reserva(pg_temp.id(_loja), v_prof, v_serv, pg_temp.hora(_n),
      pg_temp.hora(_n) + interval '30 minutes', 'Quem Reservou', _fone, NULL, NULL, _chave, _conta);
  ELSE
    SELECT * INTO r FROM public.brizu_reservar_com_prova((_prova->>'pedido')::uuid, _prova->>'segredo', pg_temp.id(_loja), v_prof, v_serv,
      pg_temp.hora(_n), pg_temp.hora(_n) + interval '30 minutes', 'Quem Reservou', _fone, NULL, NULL, _chave, _conta);
  END IF;
  RETURN coalesce(r.error, 'marcou');
END $f$;
CREATE FUNCTION pg_temp.pedir(_fone text, _loja text DEFAULT 'loja') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT public.brizu_pedir_prova_do_numero(pg_temp.id(_loja), _fone) $f$;
CREATE FUNCTION pg_temp.mandar(_prova jsonb, _de text, _loja text DEFAULT 'loja') RETURNS text LANGUAGE sql AS $f$
  SELECT public.brizu_receber_prova_do_numero(pg_temp.id(_loja), 'Olá! Código: ' || (_prova->>'codigo') || E'\n\nSe não é você, não envie.', _de) $f$;
-- plpgsql, e não sql: embutida na consulta de quem chama, não veria o que a mesma instrução acabou de gravar
CREATE FUNCTION pg_temp.situacao(_prova jsonb) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN public.brizu_situacao_da_prova((_prova->>'pedido')::uuid, _prova->>'segredo');
END $f$;
CREATE FUNCTION pg_temp.provado(_fone text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE p jsonb := pg_temp.pedir(_fone);
BEGIN
  PERFORM pg_temp.confere(pg_temp.mandar(p, '55' || _fone) = 'confirmada', 'a mensagem de ' || _fone || ' não confirmou');
  RETURN p;
END $f$;
CREATE FUNCTION pg_temp.retrato() RETURNS text LANGUAGE sql AS $f$
  SELECT (SELECT count(*) FROM public.appointments WHERE shop_id = pg_temp.id('loja')) || ',' ||
         (SELECT count(*) FROM public.clients WHERE shop_id = pg_temp.id('loja')) $f$;

DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT id, '3448-' || nome || '-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'cliente', 'dona_de_outro', 'ex_membro');
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, marketplace_visible, bookings_enabled, city, ramos)
  SELECT pg_temp.id(l.nome), pg_temp.id(l.dona), 'Teste 3448 ' || l.nome, 'teste-3448-' || pg_temp.id(l.nome), 'America/Sao_Paulo',
         now() + interval '20 days', true, true, 'Prova', ARRAY['barbearia']
    FROM (VALUES ('loja', 'dona'), ('outra', 'dona_de_outro')) AS l (nome, dona);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(p), p::public.member_role FROM unnest(ARRAY['owner', 'admin', 'manager', 'reception', 'professional']) p;
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  SELECT pg_temp.id(l), d, '00:00', '23:59', false FROM generate_series(0, 6) d, unnest(ARRAY['loja', 'outra']) l;
  INSERT INTO public.professionals (id, shop_id, user_id, name) VALUES
    (pg_temp.id('prof'), pg_temp.id('loja'), pg_temp.id('professional'), 'Ana'), (pg_temp.id('prof_outra'), pg_temp.id('outra'), NULL, 'Bia');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes) VALUES
    (pg_temp.id('serv'), pg_temp.id('loja'), 'Corte', 50, 30), (pg_temp.id('serv_outra'), pg_temp.id('outra'), 'Corte', 50, 30);
  INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES
    (pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv')), (pg_temp.id('outra'), pg_temp.id('prof_outra'), pg_temp.id('serv_outra'));
  INSERT INTO public.whatsapp_conversations (id, shop_id, phone) VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), '5511934480001');
  SET LOCAL session_replication_role = origin;
END $$;

-- O e F: desligada, três reservas de um desconhecido no número da vítima; depois, quem liga e quem vê
DO $$
DECLARE v text; v_quem text; v_ve text; i integer;
BEGIN
  PERFORM pg_temp.confere(pg_temp.pedir('11934480001') IS NULL, 'O: desligada, abriu pedido');
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.confere(pg_temp.pagina('11934480001', i) = 'marcou', 'O: desligada, a reserva mudou');
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.pagina('11934480001', 4) = 'limite_do_numero', 'O: desligada, o limite mudou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_reserva_sem_login r JOIN public.appointments a ON a.id = r.appointment_id
    WHERE a.shop_id = pg_temp.id('loja') AND r.numero_provado), 'O: reserva sem prova saiu como provada');

  FOR v_quem, v_ve IN VALUES ('dona', 'true'), ('owner', 'true'), ('admin', 'true'), ('manager', 'false'), ('reception', NULL),
    ('professional', NULL), ('cliente', NULL), ('estranho', NULL), ('dona_de_outro', NULL), ('ex_membro', NULL) LOOP
    v := pg_temp.como(v_quem, format('SELECT public.brizu_confirmacao_do_numero(%L)->>''pode_mudar''', pg_temp.id('loja')));
    PERFORM pg_temp.confere(v = coalesce(v_ve, 'ERRO: forbidden'), format('O: %s vendo recebeu %s', v_quem, v));
    v := pg_temp.como(v_quem, format('SELECT (public.brizu_ligar_confirmacao_do_numero(%L, true)->>''ligada_em'') IS NOT NULL', pg_temp.id('loja')));
    PERFORM pg_temp.confere(v = CASE WHEN v_ve = 'true' THEN 'true' ELSE 'ERRO: forbidden' END, format('O: %s ligando recebeu %s', v_quem, v));
    IF v_ve = 'true' THEN
      PERFORM pg_temp.confere((SELECT ligada_por FROM private.brizu_prova_ligada WHERE shop_id = pg_temp.id('loja')) = pg_temp.id(v_quem), 'O: quem ligou: ' || v_quem);
      PERFORM pg_temp.como(v_quem, format('SELECT public.brizu_ligar_confirmacao_do_numero(%L, false)', pg_temp.id('loja')));
    END IF;
    PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_prova_ligada), 'O: ficou ligada depois de ' || v_quem);
  END LOOP;
  PERFORM pg_temp.confere((SELECT count(*) FROM public.audit_logs WHERE shop_id = pg_temp.id('loja') AND action LIKE 'confirmacao_do_numero.%') = 6, 'O: registro de quem mudou');

  PERFORM pg_temp.como('dona', format('SELECT public.brizu_ligar_confirmacao_do_numero(%L, true)', pg_temp.id('loja')));
  PERFORM pg_temp.confere(pg_temp.pagina('11934480002', 4) = 'marcou', 'O: exigiu antes de ver o WhatsApp conectado');
  PERFORM pg_temp.confere(public.brizu_conexao_da_prova(pg_temp.id('loja')) = '-infinity' AND public.brizu_conexao_da_prova(pg_temp.id('outra')) IS NULL, 'O: conferência da conexão');
  PERFORM public.brizu_gravar_conexao_da_prova(pg_temp.id('loja'), '5511900003448');
END $$;

-- E: ligada e conectada
DO $$
DECLARE v_antes text := pg_temp.retrato(); r record; p jsonb;
BEGIN
  PERFORM pg_temp.confere(pg_temp.pagina('11934480003', 5) = 'confirmar_numero', 'E: marcou sem prova');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480003', 5, jsonb_build_object('pedido', gen_random_uuid(), 'segredo', 'x')) = 'confirmar_numero', 'E: prova inventada');
  -- horário que não dá é recusado antes de pedir a confirmação
  PERFORM pg_temp.confere(pg_temp.pagina('11934480003', 4) = 'slot_taken', 'E: pediu a confirmação de um horário já ocupado');
  PERFORM pg_temp.confere(pg_temp.retrato() = v_antes, 'E: a recusa gravou reserva ou ficha');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480003', 5, NULL, pg_temp.id('cliente')) = 'marcou', 'E: quem entrou na conta teve de confirmar');
  SELECT b.ok, b.error INTO r FROM public.book_appointment_whatsapp(pg_temp.id('loja'), pg_temp.id('prof'), pg_temp.id('serv'), pg_temp.hora(6),
    pg_temp.hora(6) + interval '30 minutes', 'Pela Sofia', '11934480009', pg_temp.id('conversa')::text) b;
  PERFORM pg_temp.confere(r.ok, 'E: pelo WhatsApp, com outro telefone, recebeu ' || coalesce(r.error, 'nada'));
  -- a mesma resposta para número novo e de cliente da casa
  p := pg_temp.pedir('11934480001');
  PERFORM pg_temp.confere((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.pedir('11934480099')) k)
    AND p->>'numero' = '5511900003448' AND p->>'codigo' ~ '^BZ-[2-9A-HJ-NP-Z]{8}$', 'E: o pedido');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_prova_do_numero q WHERE q::text LIKE '%' || (p->>'segredo') || '%'
    OR q::text LIKE '%' || substr(p->>'codigo', 4) || '%'), 'E: segredo ou código guardado em texto');
END $$;

-- M e G
DO $$
DECLARE p jsonb; q jsonb; v_antes integer;
BEGIN
  p := pg_temp.pedir('(11) 93448-0010');
  PERFORM pg_temp.confere(pg_temp.situacao(p) = 'esperando', 'M: esperando');
  PERFORM pg_temp.confere(public.brizu_situacao_da_prova((p->>'pedido')::uuid, 'outro') = 'vencida'
    AND public.brizu_situacao_da_prova(gen_random_uuid(), p->>'segredo') = 'vencida', 'M: respondeu sem o segredo');
  PERFORM pg_temp.confere(pg_temp.mandar(p, '5511934480011') = 'outro_numero' AND pg_temp.situacao(p) = 'outro_numero', 'M: outro número');
  PERFORM pg_temp.confere(pg_temp.mandar(p, NULL) = 'sem_numero', 'M: sem número');
  -- estrangeiro com os mesmos dígitos, e o próprio número sem o 55
  PERFORM pg_temp.confere(pg_temp.mandar(p, '+11934480010') = 'outro_numero' AND pg_temp.mandar(p, '11934480010') = 'outro_numero', 'M: sem o DDI do Brasil');
  PERFORM pg_temp.confere(pg_temp.mandar(p, '5511934480010', 'outra') IS NULL, 'M: valeu em outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480010', 7, p) = 'confirmar_numero', 'M: marcou antes de confirmar');
  -- o WhatsApp manda sem o 9; a pessoa pode digitar o código em minúsculas
  PERFORM pg_temp.confere(public.brizu_receber_prova_do_numero(pg_temp.id('loja'), lower(p->>'codigo'), '551134480010') = 'outro_numero'
    AND public.brizu_receber_prova_do_numero(pg_temp.id('loja'), lower(p->>'codigo'), '551193448001') = 'outro_numero', 'M: número parecido');
  PERFORM pg_temp.confere(public.brizu_receber_prova_do_numero(pg_temp.id('loja'), lower(p->>'codigo'),
    '5511934480010') = 'confirmada' AND pg_temp.situacao(p) = 'confirmada', 'M: número certo');
  PERFORM pg_temp.confere(public.brizu_situacao_da_prova((p->>'pedido')::uuid, p->>'segredo', pg_temp.id('loja')) = 'confirmada'
    AND public.brizu_situacao_da_prova((p->>'pedido')::uuid, p->>'segredo', gen_random_uuid()) = 'vencida', 'M: valeu em outro estabelecimento');
  PERFORM pg_temp.confere(pg_temp.mandar(p, '5511934480010') = 'sem_efeito', 'M: a mesma mensagem entregue duas vezes');

  PERFORM pg_temp.confere(pg_temp.pagina('11934480011', 7, p) = 'confirmar_numero', 'G: a prova serviu a outro telefone');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480010', 7, p || '{"segredo":"outro"}') = 'confirmar_numero', 'G: a prova serviu a outro navegador');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480010', 6, p) = 'slot_taken' AND pg_temp.situacao(p) = 'confirmada', 'G: horário ocupado gastou a prova');
  PERFORM pg_temp.confere(pg_temp.pagina('+55 11 93448-0010', 7, p, NULL, 'chave-3448-a') = 'marcou', 'G: a prova não serviu');
  v_antes := split_part(pg_temp.retrato(), ',', 1)::integer;
  PERFORM pg_temp.confere(pg_temp.pagina('+55 11 93448-0010', 7, p, NULL, 'chave-3448-a') = 'marcou'
    AND split_part(pg_temp.retrato(), ',', 1)::integer = v_antes, 'G: a repetição não devolveu a mesma reserva');
  PERFORM pg_temp.confere(pg_temp.situacao(p) = 'vencida' AND pg_temp.pagina('11934480010', 8, p) = 'confirmar_numero', 'G: a prova valeu duas vezes');

  -- celular antigo no WhatsApp: a conta dele não tem o 9
  q := pg_temp.pedir('61993448012');
  PERFORM pg_temp.confere(pg_temp.mandar(q, '556193448012') = 'confirmada', 'M: com o 9 na página e sem ele no WhatsApp');
END $$;

-- T
DO $$
DECLARE p jsonb := pg_temp.pedir('11934480020'); q jsonb := pg_temp.provado('11934480021');
BEGIN
  PERFORM pg_temp.confere((SELECT para_confirmar = interval '10 minutes' AND para_usar = interval '30 minutes' FROM private.brizu_prazos_da_prova()), 'T: prazos');
  UPDATE private.brizu_prova_do_numero SET vence_em = now() WHERE id = (p->>'pedido')::uuid;
  PERFORM pg_temp.confere(pg_temp.mandar(p, '5511934480020') = 'sem_efeito' AND pg_temp.situacao(p) = 'vencida', 'T: código vencido confirmou');
  UPDATE private.brizu_prova_do_numero SET vence_em = now() - interval '19 minutes', confirmada_em = now() - interval '29 minutes' WHERE id = (q->>'pedido')::uuid;
  PERFORM pg_temp.confere(pg_temp.situacao(q) = 'confirmada', 'T: aos 29 minutos já não valia');
  UPDATE private.brizu_prova_do_numero SET confirmada_em = now() - interval '30 minutes' WHERE id = (q->>'pedido')::uuid;
  PERFORM pg_temp.confere(pg_temp.situacao(q) = 'vencida' AND pg_temp.pagina('11934480021', 8, q) = 'confirmar_numero', 'T: valeu depois de 30 minutos');
END $$;

-- F: o número 0001 tem três reservas falsas, de antes de ligar
DO $$
DECLARE i integer;
BEGIN
  FOR i IN 1..3 LOOP
    PERFORM pg_temp.confere(pg_temp.pagina('11934480001', 9 + i, pg_temp.provado('11934480001')) = 'marcou', 'F: as reservas falsas travaram o dono do número: ' || i);
  END LOOP;
  PERFORM pg_temp.confere(pg_temp.pagina('11934480001', 13, pg_temp.provado('11934480001')) = 'limite_do_numero', 'F: provado, passou do limite');
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_reserva_sem_login r JOIN public.appointments a ON a.id = r.appointment_id
    WHERE a.shop_id = pg_temp.id('loja') AND r.numero_provado) = 4, 'F: quantas saíram como provadas');
END $$;

-- Q
DO $$
DECLARE v_caiu timestamptz; v_quem text; v text;
BEGIN
  PERFORM public.brizu_gravar_conexao_da_prova(pg_temp.id('loja'), NULL);
  PERFORM pg_temp.confere(pg_temp.pagina('11934480030', 14) = 'marcou' AND pg_temp.pedir('11934480030') IS NULL, 'Q: caída, continuou exigindo');
  UPDATE private.brizu_prova_ligada SET caiu_em = now() - interval '2 hours' WHERE shop_id = pg_temp.id('loja') RETURNING caiu_em INTO v_caiu;
  PERFORM public.brizu_gravar_conexao_da_prova(pg_temp.id('loja'), NULL);
  PERFORM pg_temp.confere((SELECT caiu_em FROM private.brizu_prova_ligada WHERE shop_id = pg_temp.id('loja')) = v_caiu, 'Q: a mesma queda virou outro aviso');
  FOREACH v_quem IN ARRAY ARRAY['dona', 'owner', 'admin', 'manager', 'reception', 'professional', 'cliente', 'estranho', 'dona_de_outro', 'ex_membro'] LOOP
    v := pg_temp.como(v_quem, format('SELECT count(*) FROM public.brizu_avisos_do_sino(%L) WHERE tipo = ''reserva.confirmacao_suspensa''', pg_temp.id('loja')));
    PERFORM pg_temp.confere(v = CASE WHEN v_quem IN ('dona', 'owner', 'admin', 'manager') THEN '1' ELSE '0' END, format('Q: %s recebeu %s avisos', v_quem, v));
  END LOOP;
  PERFORM public.brizu_gravar_conexao_da_prova(pg_temp.id('loja'), '5511900003449');
  PERFORM pg_temp.confere(pg_temp.pagina('11934480031', 15) = 'confirmar_numero' AND pg_temp.pedir('11934480031')->>'numero' = '5511900003449', 'Q: não voltou sozinha');
  PERFORM pg_temp.confere(pg_temp.como('dona', format('SELECT count(*) FROM public.brizu_avisos_do_sino(%L) WHERE tipo = ''reserva.confirmacao_suspensa''', pg_temp.id('loja'))) = '0', 'Q: o aviso ficou depois de voltar');
END $$;

-- C
DO $$
DECLARE p jsonb := pg_temp.pedir('11934480001'); r record;
BEGIN
  UPDATE public.whatsapp_conversations SET unread_count = 0, human_requested = false WHERE id = pg_temp.id('conversa');
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), 'inbound', 'Quero confirmar para marcar em Espaço Pessoa, gerente Ana. Código: ' || (p->>'codigo'));
  SELECT unread_count, human_requested INTO r FROM public.whatsapp_conversations WHERE id = pg_temp.id('conversa');
  PERFORM pg_temp.confere(r.unread_count = 0 AND NOT r.human_requested, 'C: a confirmação virou atendimento pendente');
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body)
  VALUES (pg_temp.id('conversa'), pg_temp.id('loja'), 'inbound', 'Oi, meu pedido é BZ-22222222 e o telefone 11934480001');
  SELECT unread_count INTO r FROM public.whatsapp_conversations WHERE id = pg_temp.id('conversa');
  PERFORM pg_temp.confere(r.unread_count = 1, 'C: mensagem comum com um código qualquer não contou');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.client_consents WHERE shop_id = pg_temp.id('loja')), 'C: a confirmação virou aceite de divulgação');
END $$;

-- D
DO $$
DECLARE p jsonb := pg_temp.pedir('11934480040'); q jsonb := pg_temp.pedir('11934480041'); v_f text;
BEGIN
  UPDATE private.brizu_prova_do_numero SET vence_em = now() - interval '91 minutes' WHERE id = (p->>'pedido')::uuid;
  UPDATE private.brizu_prova_do_numero SET vence_em = now() - interval '89 minutes' WHERE id = (q->>'pedido')::uuid;
  PERFORM private.brizu_descartar_vencidos(5000);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_prova_do_numero WHERE id = (p->>'pedido')::uuid)
    AND EXISTS (SELECT 1 FROM private.brizu_prova_do_numero WHERE id = (q->>'pedido')::uuid), 'D: descarte');
  FOREACH v_f IN ARRAY ARRAY['brizu_pedir_prova_do_numero(uuid, text)', 'brizu_receber_prova_do_numero(uuid, text, text)', 'brizu_situacao_da_prova(uuid, text, uuid)',
    'brizu_conexao_da_prova(uuid)', 'brizu_gravar_conexao_da_prova(uuid, text)',
    'brizu_reservar_com_prova(uuid, text, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.' || v_f, 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.' || v_f, 'EXECUTE')
      AND has_function_privilege('service_role', 'public.' || v_f, 'EXECUTE'), 'D: permissão de ' || v_f);
  END LOOP;
  FOREACH v_f IN ARRAY ARRAY['private.brizu_prova_ligada', 'private.brizu_prova_do_numero'] LOOP
    PERFORM pg_temp.confere(NOT has_table_privilege('anon', v_f, 'SELECT') AND NOT has_table_privilege('authenticated', v_f, 'SELECT')
      AND NOT has_table_privilege('service_role', v_f, 'SELECT'), 'D: tabela aberta: ' || v_f);
  END LOOP;
END $$;

ROLLBACK;
