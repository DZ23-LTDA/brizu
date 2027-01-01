-- Quem sai da equipe para de receber os clientes no Google (20261124003390).
--
-- Prova, cada ataque com a conexão ligada antes:
--   * perder a conta (membro removido, revogação, conta trocada, saída pela própria pessoa), ser desativada ou ter a ficha
--     apagada tira a conexão na mesma transação; o servidor não consegue mais iniciar envio nem gravar evento;
--   * reativar não religa; o link de conexão de antes da saída e a conexão no meio do caminho não valem mais;
--   * a chave fica só na fila, que a API e o service_role não leem; desligada, a rotina não entrega nada;
--   * ficha sem conta que ganha uma, edição comum e a ficha da dona desativada NÃO perdem a conexão;
--   * a chave só é revogada se a conta não serve a outra ficha e não há contato a apagar;
--   * dona e sócia veem e desligam ficha sem acesso, só do próprio estabelecimento; gerente e equipe não.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
    v := coalesce(v, 'ok');
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
    v := SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.conectar(_prof uuid, _email text) RETURNS void LANGUAGE sql AS $f$
  INSERT INTO public.professional_calendar_tokens (professional_id, provider, state, email, refresh_token_enc, access_token_enc)
  VALUES (_prof, 'google', 'CONNECTED', _email, 'enc-' || _prof, 'enc-curta')
  ON CONFLICT (professional_id, provider) DO UPDATE SET state = 'CONNECTED', email = excluded.email;
$f$;
CREATE FUNCTION pg_temp.conectado(_prof uuid) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.professional_calendar_tokens WHERE professional_id = _prof);
$f$;
CREATE FUNCTION pg_temp.na_fila(_prof uuid, _motivo text) RETURNS integer LANGUAGE sql AS $f$
  SELECT count(*)::integer FROM private.brizu_google_a_encerrar WHERE professional_id = _prof AND motivo = _motivo;
$f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_ana constant uuid := gen_random_uuid();
  v_bia constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_cliente uuid; v_serv uuid;
  f_ana uuid; f_bia uuid; f_dona uuid; f_sem uuid; f_apagar uuid; f_fora uuid; f_fila uuid; f_volta uuid; f_papel uuid;
  v_res text; v_n integer; v_item record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3390-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_socia, v_gerente, v_ana, v_bia, v_dona2]) u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova 3390 A', 'prova-3390-a-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days',
          'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova 3390 B', 'prova-3390-b-' || replace(v_dona2::text, '-', ''), 'active', now() + interval '7 days',
          'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_dona, 'owner'), (v_loja, v_socia, 'owner'), (v_loja, v_gerente, 'manager'), (v_loja, v_ana, 'professional'),
    (v_loja, v_bia, 'professional'), (v_loja2, v_dona2, 'owner');
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Ana 3390', v_ana) RETURNING id INTO f_ana;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Bia 3390', v_bia) RETURNING id INTO f_bia;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Dona 3390', v_dona) RETURNING id INTO f_dona;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Sem conta 3390') RETURNING id INTO f_sem;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Apagar 3390') RETURNING id INTO f_apagar;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja2, 'De fora 3390') RETURNING id INTO f_fora;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente 3390', '+5511900003390') RETURNING id INTO v_cliente;
  -- um atendimento que já está na agenda da Ana, criado antes de existir a marca da ficha
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte 3390', 80, 60) RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, google_event_id)
  VALUES (v_loja, v_cliente, f_ana, v_serv, now() - interval '2 days', now() - interval '47 hours', 'completed', 'evento-3390');
  SET LOCAL session_replication_role = origin;

  -- 1. o que NÃO corta
  PERFORM pg_temp.conectar(f_ana, 'Ana@Prova.invalid'), pg_temp.conectar(f_sem, 'sem@prova.invalid'),
          pg_temp.conectar(f_dona, 'dona@prova.invalid');
  UPDATE public.professionals SET name = 'Ana 3390 nova', commission_pct = 10 WHERE id = f_ana;
  UPDATE public.professionals SET active = false WHERE id = f_dona;
  UPDATE public.professionals SET active = true WHERE id = f_dona;
  IF NOT (pg_temp.conectado(f_ana) AND pg_temp.conectado(f_sem) AND pg_temp.conectado(f_dona)) THEN
    RAISE EXCEPTION 'edição comum ou a ficha da dona perdeu o Google';
  END IF;

  -- 2. ATAQUE: a dona tira a pessoa em Acessos (DELETE do membro) e o próximo cliente iria para o Google dela
  INSERT INTO public.google_connect_invites (shop_id, professional_id, token_hash, expires_at)
  VALUES (v_loja, f_ana, 'convite-3390', now() + interval '1 day');
  PERFORM public.brizu_registrar_tentativa_google(f_ana, 'tentativa-3390');
  INSERT INTO public.calendar_busy_blocks (professional_id, start_time, end_time, source)
  VALUES (f_ana, now() + interval '1 day', now() + interval '25 hours', 'GOOGLE');
  v_res := pg_temp.como(v_dona, format('DELETE FROM public.shop_members WHERE shop_id = %L AND user_id = %L RETURNING ''ok''', v_loja, v_ana));
  IF v_res <> 'ok' OR pg_temp.conectado(f_ana) OR pg_temp.na_fila(f_ana, 'saiu') <> 1 THEN
    RAISE EXCEPTION 'quem saiu continua conectada: %', v_res;
  END IF;
  IF public.brizu_iniciar_envio_google(f_ana, 'enc-' || f_ana) IS NOT NULL THEN
    RAISE EXCEPTION 'o servidor ainda inicia envio para quem saiu';
  END IF;
  IF EXISTS (SELECT 1 FROM public.calendar_busy_blocks WHERE professional_id = f_ana) THEN
    RAISE EXCEPTION 'a agenda pessoal de quem saiu ainda bloqueia horário';
  END IF;
  IF (SELECT conta FROM private.brizu_google_a_encerrar WHERE professional_id = f_ana) <> 'ana@prova.invalid' THEN
    RAISE EXCEPTION 'a conta devia ir normalizada para a fila';
  END IF;

  IF (SELECT array_agg(v.event_id) FROM private.brizu_google_eventos_a_limpar v
        JOIN private.brizu_google_a_encerrar e ON e.id = v.encerramento_id WHERE e.professional_id = f_ana)
     IS DISTINCT FROM ARRAY['evento-3390'] THEN
    RAISE EXCEPTION 'o evento antigo não foi para a limpeza';
  END IF;

  -- 3. ATAQUE: religar pelo link de antes da saída, ou terminar a conexão que estava aberta
  IF public.brizu_aceitar_convite_google('convite-3390', f_ana, 'x') IS NOT NULL THEN
    RAISE EXCEPTION 'o convite de antes da saída ainda abre conexão';
  END IF;
  v_res := public.brizu_gravar_conexao_google(f_ana, 'tentativa-3390', 'a', 'r', now() + interval '1 hour', 's', 'ana@prova.invalid');
  IF v_res <> 'obsoleta' OR pg_temp.conectado(f_ana) THEN RAISE EXCEPTION 'a conexão no meio do caminho gravou: %', v_res; END IF;

  -- 4. ATAQUE: desativar e reativar religaria sozinho
  PERFORM pg_temp.conectar(f_bia, 'bia@prova.invalid');
  UPDATE public.professionals SET active = false WHERE id = f_bia;
  UPDATE public.professionals SET active = true WHERE id = f_bia;
  IF pg_temp.conectado(f_bia) OR pg_temp.na_fila(f_bia, 'desativado') <> 1 THEN RAISE EXCEPTION 'reativar religou o Google'; END IF;

  -- 5. a própria pessoa sai; a dona não; quem não é da equipe também não
  PERFORM pg_temp.conectar(f_bia, 'bia2@prova.invalid');
  v_res := pg_temp.como(v_dona2, format('SELECT public.brizu_sair_da_equipe(%L)::text', v_loja));
  IF v_res <> 'forbidden' THEN RAISE EXCEPTION 'quem não é da equipe saiu dela: %', v_res; END IF;
  v_res := pg_temp.como(v_dona, format('SELECT public.brizu_sair_da_equipe(%L)::text', v_loja));
  IF v_res <> 'DONA_NAO_SAI' OR NOT EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_dona) THEN
    RAISE EXCEPTION 'a dona saiu do próprio estabelecimento: %', v_res;
  END IF;
  PERFORM pg_temp.como(v_bia, format('SELECT public.brizu_sair_da_equipe(%L)::text', v_loja));
  IF EXISTS (SELECT 1 FROM public.shop_members WHERE shop_id = v_loja AND user_id = v_bia)
     OR (SELECT user_id FROM public.professionals WHERE id = f_bia) IS NOT NULL OR pg_temp.conectado(f_bia) THEN
    RAISE EXCEPTION 'a pessoa não conseguiu sair por inteiro';
  END IF;

  -- 6. ficha trocada direto pela API (sócia grava user_id) e ficha apagada
  UPDATE public.professionals SET user_id = v_socia WHERE id = f_sem;
  IF NOT pg_temp.conectado(f_sem) THEN RAISE EXCEPTION 'ganhar acesso não devia desligar o Google'; END IF;
  UPDATE public.professionals SET user_id = v_gerente WHERE id = f_sem;
  IF pg_temp.conectado(f_sem) THEN RAISE EXCEPTION 'quem assumiu a ficha herdou o Google da anterior'; END IF;
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Fila 3390') RETURNING id INTO f_fila;
  PERFORM pg_temp.conectar(f_fila, 'fila@prova.invalid');
  DELETE FROM public.professionals WHERE id = f_fila;
  PERFORM pg_temp.conectar(f_apagar, 'apagar@prova.invalid');
  DELETE FROM public.professionals WHERE id = f_apagar;
  IF pg_temp.na_fila(f_apagar, 'excluido') <> 1 THEN RAISE EXCEPTION 'apagar a ficha perdeu a chave sem limpar'; END IF;

  -- 7. a lista e o botão da dona
  UPDATE public.professionals SET user_id = NULL WHERE id = f_sem;
  PERFORM pg_temp.conectar(f_sem, 'sem@prova.invalid'), pg_temp.conectar(f_fora, 'fora@prova.invalid');
  v_res := pg_temp.como(v_socia, format('SELECT string_agg(nome, '','') FROM public.brizu_google_sem_acesso(%L)', v_loja));
  IF v_res <> 'Sem conta 3390' THEN RAISE EXCEPTION 'lista errada para a sócia: %', v_res; END IF;
  FOREACH v_res IN ARRAY ARRAY[
    pg_temp.como(v_gerente, format('SELECT count(*)::text FROM public.brizu_google_sem_acesso(%L)', v_loja)),
    pg_temp.como(v_gerente, format('SELECT public.brizu_desligar_google_sem_acesso(%L, %L)::text', v_loja, f_sem)),
    pg_temp.como(v_dona, format('SELECT public.brizu_desligar_google_sem_acesso(%L, %L)::text', v_loja, f_fora)),
    pg_temp.como(v_dona, format('SELECT public.brizu_desligar_google_sem_acesso(%L, %L)::text', v_loja, f_dona))
  ] LOOP
    IF v_res <> 'forbidden' THEN RAISE EXCEPTION 'recusa esperada, veio %', v_res; END IF;
  END LOOP;
  IF NOT (pg_temp.conectado(f_sem) AND pg_temp.conectado(f_fora) AND pg_temp.conectado(f_dona)) THEN
    RAISE EXCEPTION 'uma tentativa recusada desligou o Google de alguém';
  END IF;
  PERFORM pg_temp.como(v_dona, format('SELECT public.brizu_desligar_google_sem_acesso(%L, %L)::text', v_loja, f_sem));
  IF pg_temp.conectado(f_sem) OR pg_temp.na_fila(f_sem, 'pedido') <> 1 THEN RAISE EXCEPTION 'a dona não conseguiu desligar'; END IF;

  -- 7b. cada papel nas três funções: a lista e o botão são da dona, da sócia e da administração; sair é de quem é da equipe
  CREATE TEMP TABLE papeis ON COMMIT DROP AS
  SELECT x.quem, x.papel, gen_random_uuid() AS id
    FROM (VALUES ('sócia', 'owner'), ('administração', 'admin'), ('gerência', 'manager'), ('recepção', 'reception'),
                 ('profissional', 'professional'), ('cliente', NULL), ('plataforma', NULL), ('estranho', NULL)) x (quem, papel);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT x.id, 'prova-3390-' || x.id || '@teste.invalid', now() FROM papeis x;
  INSERT INTO public.shop_members (shop_id, user_id, role) SELECT v_loja, x.id, x.papel::public.member_role FROM papeis x WHERE x.papel IS NOT NULL;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  SELECT v_loja, 'Cliente com conta 3390', '+5511900013390', x.id FROM papeis x WHERE x.quem = 'cliente';
  INSERT INTO public.user_roles (user_id, role) SELECT x.id, 'super_admin' FROM papeis x WHERE x.quem = 'plataforma';
  SET LOCAL session_replication_role = origin;
  FOR v_item IN SELECT x.quem, x.id, coalesce(x.papel IN ('owner', 'admin'), false) AS pode FROM papeis x
                UNION ALL SELECT 'dona', v_dona, true LOOP
    INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Papel 3390') RETURNING id INTO f_papel;
    PERFORM pg_temp.conectar(f_papel, 'papel@prova.invalid');
    v_res := pg_temp.como(v_item.id, format('SELECT string_agg(nome, '','') FROM public.brizu_google_sem_acesso(%L)', v_loja));
    IF v_res <> (CASE WHEN v_item.pode THEN 'Papel 3390' ELSE 'forbidden' END) THEN RAISE EXCEPTION 'a lista, para %: %', v_item.quem, v_res; END IF;
    v_res := pg_temp.como(v_item.id, format('SELECT public.brizu_desligar_google_sem_acesso(%L, %L)::text', v_loja, f_papel));
    IF pg_temp.conectado(f_papel) = v_item.pode OR (v_res = 'forbidden') = v_item.pode THEN
      RAISE EXCEPTION 'o botão de desligar, para %: %', v_item.quem, v_res;
    END IF;
    DELETE FROM public.professionals WHERE id = f_papel;
    DELETE FROM private.brizu_google_a_encerrar WHERE professional_id = f_papel;
  END LOOP;
  FOR v_item IN SELECT x.quem, x.id, x.papel IS NOT NULL AS da_equipe FROM papeis x LOOP
    v_res := pg_temp.como(v_item.id, format('SELECT public.brizu_sair_da_equipe(%L)::text', v_loja));
    IF (v_res IN ('forbidden', 'DONA_NAO_SAI')) = v_item.da_equipe
       OR EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = v_loja AND m.user_id = v_item.id) THEN
      RAISE EXCEPTION 'sair da equipe, para %: %', v_item.quem, v_res;
    END IF;
    -- o ex-membro perde a lista na hora, qualquer que fosse o papel
    v_res := pg_temp.como(v_item.id, format('SELECT count(*)::text FROM public.brizu_google_sem_acesso(%L)', v_loja));
    IF v_res <> 'forbidden' THEN RAISE EXCEPTION 'a lista, para quem já saiu (%): %', v_item.quem, v_res; END IF;
  END LOOP;

  -- 8. a fila: fechada, desligada por padrão, e o destino de cada chave
  FOREACH v_res IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_res, 'private.brizu_google_a_encerrar', 'SELECT') THEN RAISE EXCEPTION '% lê a fila de chaves', v_res; END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.brizu_reservar_encerramento_google(20);
  IF v_n <> 0 THEN RAISE EXCEPTION 'a rotina nasceu ligada'; END IF;
  UPDATE private.brizu_apagar_em_terceiros SET ligada = true;
  -- ATAQUE: ligar antes de existir quem apaga os contatos. A função de faz de conta abaixo some com o ROLLBACK
  IF NOT private.brizu_apaga_contatos_do_google() THEN
    BEGIN
      PERFORM public.brizu_reservar_encerramento_google(20);
      RAISE EXCEPTION 'rodou sem ter quem apague os contatos';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'falta_quem_apaga_os_contatos' THEN RAISE; END IF;
    END;
    CREATE FUNCTION public.brizu_contatos_do_encerramento_google(uuid, uuid, text[]) RETURNS SETOF text LANGUAGE sql AS 'SELECT NULL::text WHERE false';
  END IF;

  -- a mesma conta de volta na mesma ficha: não limpa o que voltou a ser dela
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_ana, 'professional');
  UPDATE public.professionals SET user_id = v_ana WHERE id = f_ana;
  PERFORM pg_temp.conectar(f_ana, 'ana@prova.invalid');
  -- o mesmo, com contatos de quando era a dona: os eventos ficam, a lista de contatos a apagar não se perde
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Volta 3390') RETURNING id INTO f_volta;
  PERFORM pg_temp.conectar(f_volta, 'volta@prova.invalid');
  UPDATE public.professionals SET active = false WHERE id = f_volta;
  INSERT INTO private.brizu_google_contatos_a_apagar (encerramento_id, resource_name)
  SELECT e.id, 'people/volta' FROM private.brizu_google_a_encerrar e WHERE e.professional_id = f_volta;
  UPDATE public.professionals SET active = true WHERE id = f_volta;
  PERFORM pg_temp.conectar(f_volta, 'volta@prova.invalid');
  -- a conta de "bia2" também atende em outro estabelecimento
  UPDATE public.professional_calendar_tokens SET email = 'BIA2@prova.invalid' WHERE professional_id = f_fora;
  -- a dona transfere: os contatos dos clientes estão no Google dela
  INSERT INTO public.client_google_contacts (client_id, shop_id, professional_id, resource_name, conta_google)
  VALUES (v_cliente, v_loja, f_dona, 'people/c3390', 'dona@prova.invalid');
  UPDATE public.professionals SET user_id = NULL WHERE id = f_dona;

  CREATE TEMP TABLE reservados ON COMMIT DROP AS SELECT * FROM public.brizu_reservar_encerramento_google(20);
  IF EXISTS (SELECT 1 FROM reservados WHERE professional_id = f_ana OR (professional_id = f_volta AND NOT so_contatos)) THEN RAISE EXCEPTION 'limparia a agenda de quem voltou'; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar WHERE professional_id = f_ana) THEN RAISE EXCEPTION 'a chave antiga de quem voltou ficou guardada à toa'; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e JOIN private.brizu_google_contatos_a_apagar c ON c.encerramento_id = e.id
                  WHERE e.professional_id = f_volta AND e.refresh_token_enc IS NOT NULL) THEN
    RAISE EXCEPTION 'reconectar perdeu os contatos a apagar';
  END IF;
  SELECT count(*) INTO v_n FROM public.brizu_reservar_encerramento_google(20);
  IF v_n <> 0 THEN RAISE EXCEPTION 'a mesma conexão saiu duas vezes da fila'; END IF;
  FOR v_item IN
    SELECT r.id, r.reserva, e.conta, public.brizu_destino_da_chave_google(r.id, r.reserva) AS destino
      FROM reservados r JOIN private.brizu_google_a_encerrar e ON e.id = r.id
  LOOP
    IF v_item.destino <> (CASE v_item.conta WHEN 'dona@prova.invalid' THEN 'guardar' WHEN 'volta@prova.invalid' THEN 'guardar' WHEN 'bia2@prova.invalid' THEN 'descartar'
                                           WHEN 'sem@prova.invalid' THEN 'descartar' ELSE 'revogar' END) THEN
      RAISE EXCEPTION 'destino errado para %: %', v_item.conta, v_item.destino;
    END IF;
  END LOOP;
  -- a reserva de outro não dá baixa; repetir adia; encerrar apaga a chave
  SELECT * INTO v_item FROM reservados WHERE professional_id = f_apagar;
  IF public.brizu_concluir_encerramento_google(v_item.id, gen_random_uuid(), 'encerrado') THEN RAISE EXCEPTION 'baixa com reserva alheia'; END IF;
  IF NOT public.brizu_concluir_encerramento_google(v_item.id, v_item.reserva, 'repetir', 'agenda_500') THEN
    RAISE EXCEPTION 'a reserva certa devia dar baixa';
  END IF;
  -- em outra instrução: a mesma não enxerga o que a função gravou
  IF (SELECT proxima_em <= clock_timestamp() OR tentativas <> 1 FROM private.brizu_google_a_encerrar WHERE id = v_item.id) THEN
    RAISE EXCEPTION 'repetir devia adiar';
  END IF;
  -- os eventos conhecidos saem em lotes, com baixa, e só para quem tem a reserva
  SELECT * INTO v_item FROM reservados WHERE professional_id = f_fila;
  INSERT INTO private.brizu_google_eventos_a_limpar VALUES (v_item.id, 'e1'), (v_item.id, 'e2');
  IF (SELECT count(*) FROM public.brizu_eventos_do_encerramento_google(v_item.id, v_item.reserva)) <> 2 THEN RAISE EXCEPTION 'lote errado'; END IF;
  IF (SELECT array_agg(x) FROM public.brizu_eventos_do_encerramento_google(v_item.id, v_item.reserva, ARRAY['e1']) x) <> ARRAY['e2'] THEN
    RAISE EXCEPTION 'a baixa do lote não valeu';
  END IF;
  BEGIN
    PERFORM public.brizu_eventos_do_encerramento_google(v_item.id, gen_random_uuid());
    RAISE EXCEPTION 'leu eventos sem a reserva';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'reserva_perdida' THEN RAISE; END IF;
  END;
  -- a pessoa retirou o acesso: a chave sai, o registro fica e não volta para a fila
  PERFORM public.brizu_concluir_encerramento_google(v_item.id, v_item.reserva, 'sem_acesso');
  IF NOT EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar e
                  WHERE e.id = v_item.id AND e.sem_acesso_em IS NOT NULL AND e.refresh_token_enc IS NULL AND e.access_token_enc IS NULL)
     OR (SELECT s.sem_acesso FROM public.brizu_situacao_encerramento_google() s) <> 1 THEN
    RAISE EXCEPTION 'sem acesso devia guardar o registro, sem a chave';
  END IF;
  IF EXISTS (SELECT 1 FROM public.brizu_reservar_encerramento_google(20) r WHERE r.id = v_item.id) THEN
    RAISE EXCEPTION 'sem acesso voltou para a fila';
  END IF;
  SELECT * INTO v_item FROM reservados r JOIN private.brizu_google_a_encerrar e USING (id) WHERE e.conta = 'bia@prova.invalid';
  PERFORM public.brizu_concluir_encerramento_google(v_item.id, (SELECT reserva FROM reservados WHERE id = v_item.id), 'encerrado');
  IF EXISTS (SELECT 1 FROM private.brizu_google_a_encerrar WHERE conta = 'bia@prova.invalid') THEN RAISE EXCEPTION 'a chave ficou guardada depois de encerrar'; END IF;

  RAISE NOTICE 'saida-da-equipe-corta-google OK';
END $$;

ROLLBACK;
