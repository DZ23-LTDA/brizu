-- Confirmação de envio de WhatsApp da Sofia por botão (migração 20261124001930),
-- pelas RPCs reais:
--   * só o servidor executa as funções; a tabela é privada;
--   * emitir exige membro da loja com papel de gestão/recepção e conversa da
--     própria pessoa e da loja; conteúdo inválido é recusado;
--   * consumir: o primeiro vence e devolve o conteúdo GRAVADO; reusado ->
--     ja_usada; vencido -> vencida; de outro usuário, outra loja ou outra
--     conversa -> nao_encontrada (sem consumir); conteúdo trocado no banco ->
--     conteudo_alterado; papel perdido -> sem_permissao;
--   * cancelar queima o nonce (depois, consumir -> ja_usada); cancelar de novo
--     -> false;
--   * a mesma prévia pedida de novo reaproveita o nonce pendente; outro texto,
--     outra conversa ou prévia já usada -> nonce novo;
--   * a mesma prévia perto do vencimento (< 1 min): o nonce antigo é cancelado
--     antes do novo (nunca dois válidos);
--   * consumido nunca volta a valer; a mesma prévia só é emitida de novo se o
--     envio equivalente não pode estar em voo nem ter saído: recusa com trava
--     'enviado'/'reservado'/'enviando'/'incerto' (< 24 h), ou sem
--     trava e consumido há < 2 min (salvo a substituição explícita do próprio
--     nonce pelo servidor, depois de o envio dele terminar); aceita com trava
--     'falhou', enviado/reservado/incerto com mais de 24 h, ou sem trava há
--     mais de 2 min;
--   * reuso de um nonce consumido devolve o substituto pendente equivalente
--     (a prévia nova), para a tela trocar o nonce depois de recarregar.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-00000000f931', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-1930@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f932', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-1930@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f933', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cliente-1930@teste.invalid', now(), now(), now());
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f931","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja 1930', 'loja-1930', ARRAY['salao']) AS loja \gset
SELECT public.brizu_criar_empresa('Outra 1930', 'outra-1930', ARRAY['salao']) AS outra \gset
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'loja', '00000000-0000-4000-8000-00000000f932', 'reception');
INSERT INTO public.sofia_threads (id, shop_id, user_id) VALUES
  ('00000000-0000-4000-8000-00000000f940', :'loja', '00000000-0000-4000-8000-00000000f931'),
  ('00000000-0000-4000-8000-00000000f941', :'loja', '00000000-0000-4000-8000-00000000f931'),
  ('00000000-0000-4000-8000-00000000f942', :'loja', '00000000-0000-4000-8000-00000000f932'),
  ('00000000-0000-4000-8000-00000000f943', :'outra', '00000000-0000-4000-8000-00000000f931'),
  ('00000000-0000-4000-8000-00000000f944', :'loja', '00000000-0000-4000-8000-00000000f933');
SET LOCAL session_replication_role = origin;

-- ACL: só o servidor; a tabela é privada
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_sofia_hash_conteudo_envio(text,text)',
    'public.brizu_sofia_pode_enviar_whatsapp(uuid,uuid,uuid)',
    'public.brizu_sofia_emitir_confirmacao_envio(uuid,uuid,uuid,text,text,uuid)',
    'public.brizu_sofia_consumir_confirmacao_envio(uuid,uuid,uuid,uuid)',
    'public.brizu_sofia_cancelar_confirmacao_envio(uuid,uuid,uuid,uuid)'] LOOP
    IF to_regprocedure('public.brizu_sofia_reabrir_confirmacao_envio(uuid,uuid,uuid,uuid)') IS NOT NULL THEN
      RAISE EXCEPTION 'não pode existir reabertura de nonce consumido';
    END IF;
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'só o servidor pode executar %', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'o servidor precisa executar %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('anon', 'private.sofia_confirmacoes_envio', 'SELECT')
     OR has_table_privilege('authenticated', 'private.sofia_confirmacoes_envio', 'SELECT')
     OR has_table_privilege('authenticated', 'private.sofia_confirmacoes_envio', 'UPDATE') THEN
    RAISE EXCEPTION 'a tabela de confirmações tem de ser privada';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.brizu_sofia_consumir_confirmacao_envio(uuid,uuid,uuid,uuid)'::regprocedure) IS NOT TRUE
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.brizu_sofia_consumir_confirmacao_envio(uuid,uuid,uuid,uuid)'::regprocedure
                     AND proconfig @> ARRAY['search_path=pg_catalog']) THEN
    RAISE EXCEPTION 'consumir tem de ser SECURITY DEFINER com search_path fixo';
  END IF;
END $$;

-- emitir: recusas (sem papel, conversa alheia, outra loja, conteúdo inválido)
DO $$
DECLARE loja uuid := (SELECT id FROM public.shops WHERE slug = 'loja-1930');
BEGIN
  BEGIN
    PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, '00000000-0000-4000-8000-00000000f933',
      '00000000-0000-4000-8000-00000000f944', '5511900001930', 'Oi');
    RAISE EXCEPTION 'quem não é membro não emite';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, '00000000-0000-4000-8000-00000000f931',
      '00000000-0000-4000-8000-00000000f942', '5511900001930', 'Oi');
    RAISE EXCEPTION 'conversa de outra pessoa não emite';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, '00000000-0000-4000-8000-00000000f931',
      '00000000-0000-4000-8000-00000000f943', '5511900001930', 'Oi');
    RAISE EXCEPTION 'conversa de outra loja não emite';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, '00000000-0000-4000-8000-00000000f931',
      '00000000-0000-4000-8000-00000000f940', '123', 'Oi');
    RAISE EXCEPTION 'destino inválido não emite';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, '00000000-0000-4000-8000-00000000f931',
      '00000000-0000-4000-8000-00000000f940', '5511900001930', 'x');
    RAISE EXCEPTION 'texto curto demais não emite';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;

-- emite e diz se aceitou (false = recusou por envio equivalente em andamento)
CREATE FUNCTION pg_temp.emite(_loja uuid, _dona uuid, _t uuid, _texto text, _subst uuid DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.brizu_sofia_emitir_confirmacao_envio(_loja, _dona, _t, '5511900001930', _texto, _subst);
  RETURN true;
EXCEPTION WHEN object_in_use THEN
  RETURN false;
END $f$;

-- consumir: o caminho feliz e as recusas
DO $$
DECLARE
  loja uuid := (SELECT id FROM public.shops WHERE slug = 'loja-1930');
  outra uuid := (SELECT id FROM public.shops WHERE slug = 'outra-1930');
  dona uuid := '00000000-0000-4000-8000-00000000f931';
  rec uuid := '00000000-0000-4000-8000-00000000f932';
  t1 uuid := '00000000-0000-4000-8000-00000000f940';
  t2 uuid := '00000000-0000-4000-8000-00000000f941';
  tr uuid := '00000000-0000-4000-8000-00000000f942';
  e record;
  c record;
  n uuid;
  v text;
BEGIN
  -- emite: nonce, prazo de 10 min, destino normalizado, hash conferível
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '+55 (11) 90000-1930', 'Seu horário está confirmado!');
  IF e.nonce IS NULL OR e.destino <> '5511900001930'
     OR e.vence_em NOT BETWEEN now() + interval '9 minutes' AND now() + interval '11 minutes'
     OR e.conteudo_hash <> encode(sha256(convert_to('5511900001930' || E'\n' || 'Seu horário está confirmado!', 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'emissão errada: %', row_to_json(e);
  END IF;
  -- a mesma prévia pedida de novo (o modelo repetiu): o MESMO nonce pendente
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Seu horário está confirmado!');
  IF n <> e.nonce THEN RAISE EXCEPTION 'a mesma prévia devia reaproveitar o nonce pendente'; END IF;
  IF (SELECT count(*) FROM private.sofia_confirmacoes_envio WHERE thread_id = t1) <> 1 THEN
    RAISE EXCEPTION 'a mesma prévia não pode criar dois nonces válidos';
  END IF;
  -- outro texto ou outra conversa: nonce novo (aleatório)
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Outro texto');
  IF n = e.nonce THEN RAISE EXCEPTION 'outro texto devia ter outro nonce'; END IF;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t2, '5511900001930', 'Seu horário está confirmado!');
  IF n = e.nonce THEN RAISE EXCEPTION 'outra conversa devia ter outro nonce'; END IF;

  -- de outro usuário, outra loja ou outra conversa: não acha e NÃO consome
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, rec, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outro usuário: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, outra, dona, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outra loja: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outra conversa: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(gen_random_uuid(), loja, dona, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'nonce inventado: %', row_to_json(c); END IF;
  IF (SELECT consumido_em FROM private.sofia_confirmacoes_envio WHERE nonce = e.nonce) IS NOT NULL THEN
    RAISE EXCEPTION 'tentativa recusada não pode consumir';
  END IF;

  -- o dono do nonce consome: devolve o conteúdo gravado, uma vez só
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF NOT c.ok OR c.destino <> '5511900001930' OR c.texto <> 'Seu horário está confirmado!' OR c.conteudo_hash <> e.conteudo_hash THEN
    RAISE EXCEPTION 'consumo errado: %', row_to_json(c);
  END IF;
  SELECT desfecho INTO v FROM private.sofia_confirmacoes_envio WHERE nonce = e.nonce;
  IF v <> 'confirmado' THEN RAISE EXCEPTION 'desfecho: %', v; END IF;
  -- consumido sem trava há < 2 min (o servidor ainda vai reservar): recusa;
  -- a substituição explícita de OUTRO nonce não libera
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN
    RAISE EXCEPTION 'consumido agora, sem trava: não pode emitir outro';
  END IF;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!', gen_random_uuid()) THEN
    RAISE EXCEPTION 'substituir outro nonce não libera';
  END IF;
  -- o servidor, depois de o envio deste nonce falhar sem reservar, substitui-o: aceita
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!', e.nonce) THEN
    RAISE EXCEPTION 'substituição explícita do próprio nonce sem trava devia emitir';
  END IF;
  -- sem trava há mais de 2 min (o processo caiu antes de reservar): aceita
  UPDATE private.sofia_confirmacoes_envio SET consumido_em = now() - interval '3 minutes' WHERE nonce = e.nonce;
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN
    RAISE EXCEPTION 'sem trava há 3 min devia emitir';
  END IF;
  -- trava reservada recente, enviando, incerto: recusa (pode estar em voo ou ter saído)
  INSERT INTO private.whatsapp_envios (shop_id, external_id, situacao)
  VALUES (loja, 'sofia-confirmacao:' || e.nonce, 'reservado');
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'reservado recente: recusa'; END IF;
  -- reservado velho (o processo pode ter postado sem gravar): recusa até 24 h
  UPDATE private.whatsapp_envios SET reservado_em = now() - interval '11 minutes', atualizado_em = now() - interval '11 minutes'
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'reservado de 11 min: recusa'; END IF;
  -- reservado com trava: nem a substituição explícita libera
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!', e.nonce) THEN RAISE EXCEPTION 'reservado + substituição: recusa'; END IF;
  UPDATE private.whatsapp_envios SET atualizado_em = now() - interval '25 hours'
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'reservado de 25 h: aceita'; END IF;
  UPDATE private.whatsapp_envios SET situacao = 'enviando', atualizado_em = now()
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'enviando: recusa'; END IF;
  UPDATE private.whatsapp_envios SET situacao = 'incerto', motivo = 'send_error'
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'incerto: recusa'; END IF;
  -- outro conteúdo não é afetado
  IF NOT pg_temp.emite(loja, dona, t1, 'Outra mensagem') THEN RAISE EXCEPTION 'outro conteúdo devia emitir'; END IF;
  UPDATE private.whatsapp_envios SET atualizado_em = now() - interval '25 hours'
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'incerto antigo: aceita'; END IF;
  -- falhou (nada saiu) ou enviado: aceita
  UPDATE private.whatsapp_envios SET situacao = 'falhou', atualizado_em = now()
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'falhou: aceita'; END IF;
  -- enviado: a mesma mensagem não sai de novo nesta conversa no mesmo dia
  UPDATE private.whatsapp_envios SET situacao = 'enviado', provider_message_id = 'wamid.x', atualizado_em = now()
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'enviado: recusa'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!', e.nonce) THEN RAISE EXCEPTION 'enviado + substituição: recusa'; END IF;
  -- reuso do nonce consumido devolve o substituto pendente (a prévia nova)
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' OR c.substituto IS NULL OR c.substituto_vence_em <= now()
     OR c.substituto = e.nonce
     OR (SELECT consumido_em FROM private.sofia_confirmacoes_envio WHERE nonce = c.substituto) IS NOT NULL THEN
    RAISE EXCEPTION 'reuso devia devolver o substituto pendente: %', row_to_json(c);
  END IF;
  -- enviado há mais de 24 h: um novo aviso igual vale
  UPDATE private.whatsapp_envios SET atualizado_em = now() - interval '25 hours'
   WHERE shop_id = loja AND external_id = 'sofia-confirmacao:' || e.nonce;
  IF NOT pg_temp.emite(loja, dona, t1, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'enviado de 25 h: aceita'; END IF;
  -- outra conversa com o mesmo texto não é afetada
  IF NOT pg_temp.emite(loja, dona, t2, 'Seu horário está confirmado!') THEN RAISE EXCEPTION 'outra conversa: aceita'; END IF;
  -- tantas emissões aceitas e nunca dois válidos para a mesma prévia; o
  -- consumido segue consumido
  IF (SELECT count(*) FROM private.sofia_confirmacoes_envio
       WHERE thread_id = t1 AND consumido_em IS NULL AND vence_em > now()
         AND conteudo_hash = e.conteudo_hash) <> 1 THEN
    RAISE EXCEPTION 'tem de sobrar exatamente um nonce válido para a prévia';
  END IF;
  -- duas falhas seguidas antes de reservar (Meta/Evolution sem configuração):
  -- N1 -> substituta N2 -> consumida e falha -> substituta N3 (a cadeia anda;
  -- N1 já foi substituída depois do consumo dela). Sem a substituição, N2 (sem
  -- trava, consumida agora) ainda bloqueia.
  DECLARE
    n1 uuid; n2 uuid; n3 uuid;
  BEGIN
    SELECT nonce INTO n1 FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t2, '5511900001931', 'Cadeia');
    SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(n1, loja, dona, t2);
    IF NOT c.ok THEN RAISE EXCEPTION 'cadeia: n1 consome'; END IF;
    -- cada passo é uma requisição própria: horários distintos (aqui é uma
    -- transação só, onde now() não muda)
    UPDATE private.sofia_confirmacoes_envio
       SET criado_em = now() - interval '60 seconds', consumido_em = now() - interval '50 seconds'
     WHERE nonce = n1;
    SELECT nonce INTO n2 FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t2, '5511900001931', 'Cadeia', n1);
    UPDATE private.sofia_confirmacoes_envio SET criado_em = now() - interval '40 seconds' WHERE nonce = n2;
    SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(n2, loja, dona, t2);
    IF NOT c.ok THEN RAISE EXCEPTION 'cadeia: n2 consome'; END IF;
    UPDATE private.sofia_confirmacoes_envio SET consumido_em = now() - interval '30 seconds' WHERE nonce = n2;
    BEGIN
      PERFORM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t2, '5511900001931', 'Cadeia');
      RAISE EXCEPTION 'cadeia: sem substituição, n2 em voo devia bloquear';
    EXCEPTION WHEN object_in_use THEN NULL; END;
    SELECT nonce INTO n3 FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t2, '5511900001931', 'Cadeia', n2);
    IF n3 IS NULL OR n3 IN (n1, n2) THEN RAISE EXCEPTION 'cadeia: n3 devia ser novo'; END IF;
  END;

  -- reusado: recusado sem devolver conteúdo
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' OR c.texto IS NOT NULL THEN RAISE EXCEPTION 'reuso: %', row_to_json(c); END IF;

  -- a mesma prévia perto do vencimento: o antigo é cancelado antes do novo
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Quase vencendo');
  UPDATE private.sofia_confirmacoes_envio
     SET criado_em = now() - interval '10 minutes', vence_em = now() + interval '30 seconds'
   WHERE nonce = e.nonce;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Quase vencendo');
  IF n = e.nonce THEN RAISE EXCEPTION 'perto do fim devia emitir nonce novo'; END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' THEN RAISE EXCEPTION 'o antigo devia estar cancelado: %', row_to_json(c); END IF;
  IF (SELECT count(*) FROM private.sofia_confirmacoes_envio
       WHERE thread_id = t1 AND consumido_em IS NULL AND vence_em > now()
         AND conteudo_hash = public.brizu_sofia_hash_conteudo_envio('5511900001930', 'Quase vencendo')) <> 1 THEN
    RAISE EXCEPTION 'tem de sobrar exatamente um nonce válido para a prévia';
  END IF;

  -- vencido
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Vence');
  UPDATE private.sofia_confirmacoes_envio
     SET criado_em = now() - interval '20 minutes', vence_em = now() - interval '10 minutes'
   WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'vencida' THEN RAISE EXCEPTION 'vencido: %', row_to_json(c); END IF;

  -- conteúdo trocado depois da prévia (no banco): recusado
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Original');
  UPDATE private.sofia_confirmacoes_envio SET texto = 'Trocado' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'conteudo_alterado' THEN RAISE EXCEPTION 'conteúdo trocado: %', row_to_json(c); END IF;
  UPDATE private.sofia_confirmacoes_envio SET destino = '5511999999999', texto = 'Original' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'conteudo_alterado' THEN RAISE EXCEPTION 'destino trocado: %', row_to_json(c); END IF;

  -- a recepção emite na própria conversa; perde o papel antes do clique
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, rec, tr, '5511900001930', 'Da recepção');
  DELETE FROM public.shop_members WHERE shop_id = loja AND user_id = rec;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, rec, tr);
  IF c.ok OR c.motivo <> 'sem_permissao' THEN RAISE EXCEPTION 'papel perdido: %', row_to_json(c); END IF;

  -- cancelar queima o nonce; depois não envia; cancelar de novo não muda nada
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_envio(loja, dona, t1, '5511900001930', 'Cancela');
  IF public.brizu_sofia_cancelar_confirmacao_envio(e.nonce, loja, rec, t1) THEN
    RAISE EXCEPTION 'outro usuário não cancela';
  END IF;
  IF NOT public.brizu_sofia_cancelar_confirmacao_envio(e.nonce, loja, dona, t1) THEN
    RAISE EXCEPTION 'o dono cancela';
  END IF;
  IF public.brizu_sofia_cancelar_confirmacao_envio(e.nonce, loja, dona, t1) THEN
    RAISE EXCEPTION 'cancelar de novo devia ser false';
  END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_envio(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' THEN RAISE EXCEPTION 'cancelado e depois confirmado: %', row_to_json(c); END IF;
  SELECT desfecho INTO v FROM private.sofia_confirmacoes_envio WHERE nonce = e.nonce;
  IF v <> 'cancelado' THEN RAISE EXCEPTION 'desfecho do cancelado: %', v; END IF;
END $$;

ROLLBACK;
