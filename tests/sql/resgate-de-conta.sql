-- Resgate de conta (20261124003445).
--
-- Prova:
--   * o ATAQUE: ninguém aprova sem segundo fator, sem entrada recente, sem a lista ou sem o papel; a conta da plataforma não é resgatada
--     por aqui; a espera não se pula; link inventado, vencido ou de pedido cancelado não vale; estranho não cancela;
--   * durante a espera, a conta não muda senha, e-mail, telefone, chaves nem segundo fator, e não é excluída; login continua gravando;
--   * o estabelecimento não troca a conta de recebimento, não exporta e não troca de dona, nem pelo dono do banco; e por 72 horas depois;
--   * havendo outra pessoa na super administração, ela confirma; sem isso a espera dobra. Quem aprovou não confirma, ninguém confirma duas
--     vezes, e a confirmação de quem perdeu o papel cai antes do fim; cada papel de fora é recusado;
--   * três avisos à conta e à sócia, um à plataforma; o que falha aparece como falha; sem canal nenhum são 14 dias;
--   * o fim derruba sessões, chaves e segundo fator; se o servidor cair no meio, a rotina fecha;
--   * conta guardada: com e-mail volta na hora; sem e-mail, só pelo resgate, 7 dias ou a segunda pessoa, e as fichas voltam no fim;
--   * excluir conta sem resgate, e o descarte, continuam passando; só quem deve chama cada função.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _sql text, _aal text DEFAULT 'aal2', _idade integer DEFAULT 60) RETURNS jsonb
LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated', 'aal', _aal,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch FROM clock_timestamp())::bigint - _idade)))::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
-- devolve o erro, ou "passou"
CREATE FUNCTION pg_temp.tenta(_sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE _sql;
  RETURN 'passou';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.quer(_nome text, _veio text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS NULL OR _veio NOT LIKE _espera THEN RAISE EXCEPTION '%: esperava "%", veio "%"', _nome, _espera, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.pedido(_informado text, _novo text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid := gen_random_uuid();
BEGIN
  IF NOT public.brizu_abrir_pedido_de_resgate(v, _informado, 'Prova 3445', _novo, '11987654321', 'h' || v) THEN RETURN NULL; END IF;
  IF NOT public.brizu_confirmar_pedido_de_resgate(v, 'h' || v) THEN RAISE EXCEPTION 'não confirmou o pedido'; END IF;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.aprova(_quem uuid, _pedido uuid, _conta uuid, _itens text[] DEFAULT ARRAY['documento visto', 'vídeo feito', 'telefone antigo confere'],
                               _sei boolean DEFAULT false, _aal text DEFAULT 'aal2', _idade integer DEFAULT 60) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(r ->> 'erro', 'passou') FROM pg_temp.como(_quem, format(
    'SELECT to_jsonb(public.brizu_aprovar_resgate(%L, %L, %L, ''conferi por vídeo'', %L))', _pedido, _conta, _itens, _sei), _aal, _idade) r;
$f$;

DO $$
DECLARE
  v_plat constant uuid := gen_random_uuid(); v_plat2 constant uuid := gen_random_uuid(); v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid(); v_equipe constant uuid := gen_random_uuid(); v_cliente constant uuid := gen_random_uuid();
  v_muda constant uuid := gen_random_uuid(); v_livre constant uuid := gen_random_uuid(); v_wa constant uuid := gen_random_uuid(); v_ficha uuid;
  v_gerencia constant uuid := gen_random_uuid(); v_prof constant uuid := gen_random_uuid(); v_adm constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_p uuid; v_p2 uuid; v_n integer; v_j jsonb; v_s uuid; v_x text; v_velho text; v_b boolean;
BEGIN
  DELETE FROM public.user_roles WHERE role = 'super_admin';
  DELETE FROM private.brizu_resgate_lista;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, encrypted_password, created_at)
  SELECT u, 'p3445-' || u || '@teste.invalid', now(), CASE WHEN u = v_dona THEN '5511933344501' END, CASE WHEN u = v_dona THEN now() END, 'x', now() - interval '1 year'
    FROM unnest(ARRAY[v_plat, v_plat2, v_dona, v_socia, v_equipe, v_cliente, v_livre, v_gerencia, v_prof, v_adm]) u;
  -- sem e-mail confirmado, sem telefone, sem aparelho e sem sócia
  INSERT INTO auth.users (id, email, encrypted_password, created_at) VALUES (v_muda, 'p3445-' || v_muda || '@teste.invalid', 'x', now() - interval '1 year');
  INSERT INTO public.profiles (id, full_name) VALUES (v_dona, 'Dona Prova'), (v_plat, 'Plataforma Prova')
    ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_plat, 'super_admin'), (v_plat2, 'super_admin');
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_dona, 'Prova 3445', 'prova-3445-' || replace(v_dona::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, plan_status, trial_ends_at, timezone) VALUES
    (ARRAY['barbearia'], v_muda, 'Prova 3445 só', 'prova-3445-b-' || replace(v_muda::text, '-', ''), 'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_socia, 'owner'), (v_loja, v_equipe, 'reception'),
    (v_loja, v_gerencia, 'manager'), (v_loja, v_prof, 'professional'), (v_loja, v_adm, 'admin');
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (v_dona, 'https://push.invalid/' || v_dona, 'k', 'a');
  SET LOCAL session_replication_role = origin;
  v_s := gen_random_uuid();
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES (v_s, v_dona, now(), now(), 'aal1');
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (v_dona, 'c3445-' || v_dona, 'k', 0);
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  VALUES (gen_random_uuid(), v_dona, 'a', 'totp', 'verified', now(), now(), 'x');
  -- quem tomou a caixa antiga ligou o Google dela e pediu "esqueci a senha"
  INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
  VALUES (gen_random_uuid(), v_dona, 'google', 'g-' || v_dona, '{}', now(), now());
  INSERT INTO auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to, created_at, updated_at)
  VALUES (gen_random_uuid(), v_dona, 'recovery_token', 't-' || v_dona, 'x', now(), now());
  UPDATE auth.users SET recovery_token = 't-' || v_dona WHERE id = v_dona;
  PERFORM public.brizu_gravar_codigos_de_recuperacao(v_dona, (SELECT array_agg(encode(sha256(convert_to('r' || n, 'UTF8')), 'hex')) FROM generate_series(1, 10) n));
  v_velho := 'p3445-' || v_dona || '@teste.invalid';

  -- ── o pedido
  v_p := gen_random_uuid();
  PERFORM public.brizu_abrir_pedido_de_resgate(v_p, 'ninguem@teste.invalid', 'Loja', 'novo-x@teste.invalid', '11987654321', 'certo');
  FOR v_n IN 1..5 LOOP
    IF public.brizu_confirmar_pedido_de_resgate(v_p, 'errado') THEN RAISE EXCEPTION 'aceitou código errado'; END IF;
  END LOOP;
  IF public.brizu_confirmar_pedido_de_resgate(v_p, 'certo') THEN RAISE EXCEPTION 'aceitou o código depois de cinco erros'; END IF;
  -- o limite é da caixa de e-mail, não da conta informada (20261124003538)
  FOR v_n IN 1..5 LOOP PERFORM public.brizu_abrir_pedido_de_resgate(gen_random_uuid(), 'cheio' || v_n || '@teste.invalid', 'Loja', 'cheio@teste.invalid', '11987654321', 'h'); END LOOP;
  IF public.brizu_abrir_pedido_de_resgate(gen_random_uuid(), 'cheio6@teste.invalid', 'Loja', 'CHEIO@teste.invalid ', '11987654321', 'h') THEN
    RAISE EXCEPTION 'passou do limite por caixa de e-mail';
  END IF;
  -- com a caixa cheia por um estranho, quem abriu o link do e-mail pede assim mesmo, e só o pedido dela anda (20261124003576)
  v_p := gen_random_uuid();
  IF NOT public.brizu_abrir_pedido_de_resgate(v_p, 'cheio7@teste.invalid', 'Loja', 'cheio@teste.invalid', '11987654321', 'h', true) THEN
    RAISE EXCEPTION 'ATAQUE: o estranho calou quem provou a caixa';
  END IF;
  IF (SELECT array_agg(r.estado || ':' || (r.codigo_hash IS NULL) ORDER BY r.estado) FROM private.brizu_resgates r WHERE r.email_novo = 'cheio@teste.invalid')
     <> ARRAY['a_confirmar:false', 'a_confirmar:false', 'a_confirmar:false', 'a_confirmar:false', 'a_confirmar:false', 'pedido:true'] THEN
    RAISE EXCEPTION 'ATAQUE: o pedido do estranho andou junto com o da pessoa';
  END IF;
  IF public.brizu_confirmar_pedido_de_resgate(v_p, 'h') THEN RAISE EXCEPTION 'pedido já confirmado aceitou código'; END IF;
  -- o e-mail que não saiu devolve a vez; pedido já confirmado não some por aqui
  PERFORM public.brizu_desistir_do_resgate_sem_envio(v_p);
  IF NOT EXISTS (SELECT 1 FROM private.brizu_resgates r WHERE r.id = v_p) THEN RAISE EXCEPTION 'apagou um pedido confirmado'; END IF;
  v_p2 := gen_random_uuid();
  FOR v_n IN 1..5 LOOP
    PERFORM public.brizu_abrir_pedido_de_resgate(v_p2, 'sem-envio@teste.invalid', 'Loja', 'sem-envio@teste.invalid', '11987654321', 'h');
    PERFORM public.brizu_desistir_do_resgate_sem_envio(v_p2);
  END LOOP;
  IF NOT public.brizu_abrir_pedido_de_resgate(v_p2, 'sem-envio@teste.invalid', 'Loja', 'sem-envio@teste.invalid', '11987654321', 'h') THEN
    RAISE EXCEPTION 'e-mail que não saiu gastou a caixa';
  END IF;
  FOREACH v_x IN ARRAY ARRAY['false', 'NULL'] LOOP
    EXECUTE format('SELECT public.brizu_abrir_pedido_de_resgate(gen_random_uuid(), ''cheio8@teste.invalid'', ''Loja'', ''cheio@teste.invalid'', ''11987654321'', ''h'', %s)', v_x) INTO v_b;
    IF v_b THEN RAISE EXCEPTION 'sem a caixa provada (%), o teto não valeu', v_x; END IF;
  END LOOP;
  v_p := pg_temp.pedido(v_velho, 'novo-dona@teste.invalid');

  -- ── quem aprova
  PERFORM pg_temp.quer('sem lista', pg_temp.aprova(v_plat, v_p, v_dona), '%pelo menos 3 itens%');
  FOREACH v_x IN ARRAY ARRAY['ARRAY[''documento visto'', ''vídeo feito'', '' '']', 'ARRAY[''documento visto'', ''vídeo feito'', ''Vídeo feito'']'] LOOP
    PERFORM pg_temp.quer('lista fraca', pg_temp.como(v_plat, 'SELECT to_jsonb(1) FROM public.brizu_gravar_lista_do_resgate(' || v_x || ')') ->> 'erro', 'A lista precisa de 3%');
  END LOOP;
  -- lista curta gravada por fora da tela também não aprova
  INSERT INTO private.brizu_resgate_lista VALUES (1, 'documento visto'), (2, 'vídeo feito');
  PERFORM pg_temp.quer('dois itens', pg_temp.aprova(v_plat, v_p, v_dona), '%pelo menos 3 itens%');
  v_j := pg_temp.como(v_plat, $q$SELECT to_jsonb(1) FROM public.brizu_gravar_lista_do_resgate(ARRAY['documento visto', ' vídeo feito ', '', 'telefone antigo confere'])$q$);
  IF v_j ? 'erro' OR pg_temp.como(v_plat, 'SELECT to_jsonb(public.brizu_lista_do_resgate())') <> '["documento visto", "vídeo feito", "telefone antigo confere"]'::jsonb THEN
    RAISE EXCEPTION 'lista errada: %', v_j;
  END IF;
  PERFORM pg_temp.quer('item faltando', pg_temp.aprova(v_plat, v_p, v_dona, ARRAY['documento visto']), 'Marque todos%');
  PERFORM pg_temp.quer('sem segundo fator', pg_temp.aprova(v_plat, v_p, v_dona, _aal => 'aal1'), 'forbidden');
  PERFORM pg_temp.quer('entrada antiga', pg_temp.aprova(v_plat, v_p, v_dona, _idade => 960), 'LOGIN_RECENTE_NECESSARIO');
  PERFORM pg_temp.quer('dona se aprova', pg_temp.aprova(v_dona, v_p, v_dona), 'forbidden');
  PERFORM pg_temp.quer('conta da plataforma', pg_temp.aprova(v_plat, v_p, v_plat2), 'Conta da plataforma%');
  PERFORM pg_temp.quer('conta de cliente', pg_temp.aprova(v_plat, v_p, v_cliente), 'Esta conta é de cliente%');
  FOREACH v_x IN ARRAY ARRAY['brizu_lista_do_resgate()', 'brizu_resgates_da_plataforma()', 'brizu_encerrar_resgate(''' || v_p || ''', ''motivo comprido'')',
                             'brizu_buscar_conta_guardada(''5511933344599'', NULL, NULL)', 'brizu_reenviar_link_do_resgate(''' || v_p || ''')', 'brizu_confirmar_resgate(''' || v_p || ''')',
                             'brizu_devolver_conta_pela_plataforma(''' || v_dona || ''', ''{}'', ''motivo comprido'')'] LOOP
    PERFORM pg_temp.quer('estranha em ' || v_x, pg_temp.como(v_socia, 'SELECT to_jsonb(1) FROM public.' || v_x) ->> 'erro', 'forbidden');
  END LOOP;
  -- a tela acha a conta pelo que foi escrito, e diz o que impede
  v_j := pg_temp.como(v_plat, 'SELECT public.brizu_resgates_da_plataforma()');
  SELECT c INTO v_j FROM jsonb_array_elements(v_j) r, jsonb_array_elements(r -> 'candidatas') c WHERE r ->> 'id' = v_p::text AND c ->> 'id' = v_dona::text;
  IF v_j IS NULL OR v_j ->> 'pelo_que_escreveu' <> 'true' OR v_j -> 'lojas' <> '["Prova 3445"]'::jsonb OR v_j ->> 'telefone_final' <> '01'
     OR v_j -> 'canais' <> '["aparelhos", "email", "socia", "tela", "telefone"]'::jsonb OR v_j::text LIKE '%' || v_velho || '%' THEN
    RAISE EXCEPTION 'candidata errada: %', v_j;
  END IF;

  PERFORM pg_temp.quer('aprovação', pg_temp.aprova(v_plat, v_p, v_dona), 'passou');
  PERFORM pg_temp.quer('duas vezes', pg_temp.aprova(v_plat, v_p, v_dona), 'Este pedido já foi decidido%');
  v_p2 := pg_temp.pedido(v_velho, 'outro-novo@teste.invalid');
  PERFORM pg_temp.quer('segundo resgate', pg_temp.aprova(v_plat, v_p2, v_dona), 'Esta conta já tem um resgate%');
  -- ── a segunda pessoa
  IF (SELECT libera_em FROM private.brizu_resgates WHERE id = v_p) <> now() + interval '14 days' THEN RAISE EXCEPTION 'uma pessoa sozinha encurtou a espera'; END IF;
  v_x := format('SELECT to_jsonb(public.brizu_confirmar_resgate(%L))', v_p);
  PERFORM pg_temp.quer('quem aprovou confirma', pg_temp.como(v_plat, v_x) ->> 'erro', 'Quem confirma tem de ser outra pessoa%');
  FOREACH v_s IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_equipe, v_prof, v_cliente, v_livre] LOOP
    PERFORM pg_temp.quer('confirma sem ser da plataforma: ' || v_s, pg_temp.como(v_s, v_x) ->> 'erro', 'forbidden');
  END LOOP;
  PERFORM pg_temp.quer('segunda sem segundo fator', pg_temp.como(v_plat2, v_x, 'aal1') ->> 'erro', 'forbidden');
  PERFORM pg_temp.quer('segunda com entrada antiga', pg_temp.como(v_plat2, v_x, 'aal2', 960) ->> 'erro', 'LOGIN_RECENTE_NECESSARIO');
  SELECT r INTO v_j FROM jsonb_array_elements(pg_temp.como(v_plat, 'SELECT public.brizu_resgates_da_plataforma()')) r WHERE r ->> 'id' = v_p::text;
  IF v_j ->> 'falta_segunda' <> 'true' OR v_j ->> 'fui_eu_que_aprovei' <> 'true' OR v_j ->> 'ha_outra_pessoa' <> 'true' THEN RAISE EXCEPTION 'a tela de quem aprovou: %', v_j; END IF;
  -- tarde: a pessoa avisada de 14 dias ainda tem 48 horas, e recebe a data nova
  BEGIN
    UPDATE private.brizu_resgates SET decidido_em = now() - interval '9 days', libera_em = now() + interval '5 days', libera_sem_segunda = now() + interval '5 days', rodadas = 2 WHERE id = v_p;
    PERFORM pg_temp.quer('confirmação tardia', coalesce(pg_temp.como(v_plat2, v_x) ->> 'erro', 'passou'), 'passou');
    IF (SELECT libera_em <> now() + interval '48 hours' OR rodadas <> 3 FROM private.brizu_resgates WHERE id = v_p)
       OR NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email e WHERE e.user_id = v_dona AND e.estado = 'pendente' AND (e.dados ->> 'libera_em')::timestamptz = now() + interval '48 hours') THEN
      RAISE EXCEPTION 'a confirmação tardia não deu 48 horas com aviso';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  PERFORM pg_temp.quer('confirmação', coalesce(pg_temp.como(v_plat2, v_x) ->> 'erro', 'passou'), 'passou');
  PERFORM pg_temp.quer('a mesma pessoa duas vezes', pg_temp.como(v_plat2, v_x) ->> 'erro', 'Este resgate já foi confirmado%');
  IF (SELECT libera_em <> now() + interval '7 days' OR confirmado_por IS DISTINCT FROM v_plat2 FROM private.brizu_resgates WHERE id = v_p) THEN RAISE EXCEPTION 'a espera não é de 7 dias'; END IF;
  IF (SELECT count(*) FROM public.platform_audit_log WHERE action = 'resgate.confirmado' AND actor_id = v_plat2 AND metadata ->> 'aprovado_por' = v_plat::text) <> 1 THEN
    RAISE EXCEPTION 'quem confirmou não ficou no registro';
  END IF;
  -- quem confirmou perde o papel, é bloqueada ou some antes do fim, mesmo com a espera curta já vencida: nada libera
  FOREACH v_x IN ARRAY ARRAY['DELETE FROM public.user_roles WHERE user_id = %L', 'UPDATE auth.users SET banned_until = now() + interval ''1 year'' WHERE id = %L',
                             'DELETE FROM auth.users WHERE id = %L'] LOOP
    BEGIN
      UPDATE private.brizu_resgates SET libera_em = now() - interval '1 minute', rodadas = 3 WHERE id = v_p;
      EXECUTE format(v_x, v_plat2);
      PERFORM public.brizu_tarefas_do_resgate();
      IF (SELECT estado <> 'em_espera' OR libera_em <> now() + interval '14 days' OR confirmado_em IS NOT NULL OR rodadas <> 2 FROM private.brizu_resgates WHERE id = v_p)
         OR NOT EXISTS (SELECT 1 FROM public.platform_audit_log WHERE action = 'resgate.confirmacao_caiu' AND metadata ->> 'resgate' = v_p::text)
         OR NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email e WHERE e.user_id = v_dona AND e.estado = 'pendente'
                         AND (e.dados ->> 'libera_em')::timestamptz = now() + interval '14 days') THEN
        RAISE EXCEPTION 'ATAQUE: a confirmação valeu depois de %', v_x;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0098';
    EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
    END;
  END LOOP;
  -- perdeu o papel e o recuperou antes de a rotina passar: a confirmação não revive. Sem interrupção, libera
  FOREACH v_x IN ARRAY ARRAY['sem interrupção', 'perdeu e recuperou'] LOOP
    BEGIN
      UPDATE public.user_roles SET created_at = now() - interval '9 days' WHERE user_id = v_plat2;
      UPDATE private.brizu_resgates SET confirmado_em = now() - interval '8 days', libera_em = now() - interval '1 minute', rodadas = 3 WHERE id = v_p;
      IF v_x = 'perdeu e recuperou' THEN
        DELETE FROM public.user_roles WHERE user_id = v_plat2;
        INSERT INTO public.user_roles (user_id, role) VALUES (v_plat2, 'super_admin');
      END IF;
      PERFORM public.brizu_tarefas_do_resgate();
      IF (SELECT estado FROM private.brizu_resgates WHERE id = v_p) <> (CASE v_x WHEN 'sem interrupção' THEN 'liberado' ELSE 'em_espera' END) THEN
        RAISE EXCEPTION 'papel de quem confirmou, %: ficou errado', v_x;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'P0098';
    EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
    END;
  END LOOP;
  -- uma pessoa só na super administração: a regra de antes
  BEGIN
    UPDATE auth.users SET banned_until = now() + interval '1 year' WHERE id = v_plat2;
    PERFORM pg_temp.quer('desfaz', coalesce(pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_encerrar_resgate(%L, ''motivo comprido''))', v_p)) ->> 'erro', 'passou'), 'passou');
    PERFORM pg_temp.quer('sozinha', pg_temp.aprova(v_plat, v_p2, v_dona), 'passou');
    IF (SELECT libera_em <> now() + interval '7 days' OR libera_sem_segunda IS NOT NULL FROM private.brizu_resgates WHERE id = v_p2) THEN RAISE EXCEPTION 'com uma pessoa só, são 7 dias'; END IF;
    PERFORM pg_temp.quer('confirmar o que não pede', pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_confirmar_resgate(%L))', v_p2)) ->> 'erro', 'Este resgate não espera%');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  SELECT string_agg(canal || ' ' || n, ', ' ORDER BY canal) INTO v_x FROM (SELECT canal, count(*) n FROM private.brizu_resgate_avisos WHERE resgate_id = v_p GROUP BY 1) q;
  IF v_x IS DISTINCT FROM 'aparelhos 1, email 1, plataforma 2, socia 1, tela 1, telefone 1' THEN RAISE EXCEPTION 'avisos da aprovação: %', v_x; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE tipo = 'resgate.em_espera' AND dados::text ~ 'novo-dona|987654321|conferi') THEN
    RAISE EXCEPTION 'o aviso conta quem pediu';
  END IF;

  -- ── a trava da conta, inclusive para o dono do banco; login continua
  FOREACH v_x IN ARRAY ARRAY['encrypted_password = ''y''', 'email = ''ladrao@teste.invalid''', 'phone = ''5511900000000''', 'email_change = ''ladrao@teste.invalid'''] LOOP
    PERFORM pg_temp.quer(v_x, pg_temp.tenta(format('UPDATE auth.users SET %s WHERE id = %L', v_x, v_dona)), 'resgate_em_andamento');
  END LOOP;
  PERFORM pg_temp.quer('ligar outro login', pg_temp.tenta(format('INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (gen_random_uuid(), %L, ''apple'', ''a-3445'', ''{}'')', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('trazer login de outra conta', pg_temp.tenta(format('UPDATE auth.identities SET provider_id = ''ladrao'' WHERE user_id = %L AND provider = ''google''', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('desligar o login', pg_temp.tenta(format('DELETE FROM auth.identities WHERE user_id = %L', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('entrar com o Google já ligado', pg_temp.tenta(format('UPDATE auth.identities SET last_sign_in_at = now(), identity_data = ''{"a":1}'' WHERE user_id = %L', v_dona)), 'passou');
  PERFORM pg_temp.quer('ligar login em conta livre', pg_temp.tenta(format('INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data) VALUES (gen_random_uuid(), %L, ''google'', ''g-3445-livre'', ''{}'')', v_livre)), 'passou');
  PERFORM pg_temp.quer('excluir a conta', pg_temp.tenta(format('DELETE FROM auth.users WHERE id = %L', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('login', pg_temp.tenta(format('UPDATE auth.users SET last_sign_in_at = now(), email = email, encrypted_password = encrypted_password, phone = phone, email_change = '''' WHERE id = %L', v_dona)), 'passou');
  PERFORM pg_temp.quer('criar chave', pg_temp.tenta(format('INSERT INTO public.user_passkeys (user_id, credential_id, public_key, counter) VALUES (%L, ''nova-3445'', ''k'', 0)', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('remover chave', pg_temp.tenta(format('DELETE FROM public.user_passkeys WHERE user_id = %L', v_dona)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('entrar com a chave', pg_temp.tenta(format('UPDATE public.user_passkeys SET counter = 1 WHERE user_id = %L', v_dona)), 'passou');
  PERFORM pg_temp.quer('gerar códigos', pg_temp.tenta(format('SELECT public.brizu_gravar_codigos_de_recuperacao(%L, (SELECT array_agg(encode(sha256(convert_to(''s'' || n, ''UTF8'')), ''hex'')) FROM generate_series(1, 10) n))', v_dona)), 'resgate_em_andamento');
  -- a sócia não está em resgate
  PERFORM pg_temp.quer('senha da sócia', pg_temp.tenta(format('UPDATE auth.users SET encrypted_password = ''y'' WHERE id = %L', v_socia)), 'passou');

  -- ── a trava do estabelecimento
  PERFORM pg_temp.quer('conta que recebe', pg_temp.tenta(format('INSERT INTO public.tenant_payment_accounts (shop_id, stripe_connected_account_id) VALUES (%L, ''acct_ladrao'')', v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('opções de cobrança', pg_temp.tenta(format('INSERT INTO public.tenant_payment_accounts (shop_id) VALUES (%L) ON CONFLICT DO NOTHING', v_loja)), 'passou');
  PERFORM pg_temp.quer('levar o recebimento para outra loja', pg_temp.tenta(format('UPDATE public.tenant_payment_accounts SET shop_id = gen_random_uuid(), stripe_connected_account_id = ''acct_ladrao'' WHERE shop_id = %L', v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('conta que recebe depois', pg_temp.tenta(format('UPDATE public.tenant_payment_accounts SET stripe_connected_account_id = ''acct_ladrao'' WHERE shop_id = %L', v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('trocar a dona', pg_temp.tenta(format('UPDATE public.shops SET owner_id = %L WHERE id = %L', v_socia, v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('apagar o estabelecimento', pg_temp.tenta(format('DELETE FROM public.shops WHERE id = %L', v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('tirar a sócia', pg_temp.tenta(format('DELETE FROM public.shop_members WHERE shop_id = %L AND user_id = %L', v_loja, v_socia)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('rebaixar a sócia', pg_temp.tenta(format('UPDATE public.shop_members SET role = ''manager'' WHERE shop_id = %L AND user_id = %L', v_loja, v_socia)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('pôr outra dona', pg_temp.tenta(format('INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (%L, %L, ''owner'')', v_loja, v_livre)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('equipe entra', pg_temp.tenta(format('INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (%L, %L, ''reception'')', v_loja, v_livre)), 'passou');
  BEGIN
    PERFORM pg_temp.quer('a sócia exclui a própria conta', pg_temp.tenta(format('DELETE FROM auth.users WHERE id = %L', v_socia)), 'passou');
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL; -- só a prova: a sócia segue no resto do teste
  END;
  PERFORM pg_temp.quer('exportar', pg_temp.como(v_socia, format('SELECT public.brizu_exportar_clientes(%L, true)', v_loja)) ->> 'erro', 'resgate_em_andamento');
  IF pg_temp.como(v_equipe, format('SELECT to_jsonb(public.brizu_loja_em_resgate(%L))', v_loja)) IN ('null'::jsonb)
     OR pg_temp.como(v_cliente, format('SELECT to_jsonb(coalesce(public.brizu_loja_em_resgate(%L)::text, ''nada''))', v_loja)) <> '"nada"'::jsonb THEN
    RAISE EXCEPTION 'a trava contou para quem não devia, ou calou para a equipe';
  END IF;

  -- ── avisos: rodadas e falha
  v_j := public.brizu_tarefas_do_resgate();
  IF jsonb_array_length(v_j -> 'mensagens') <> 2 OR v_j -> 'links' <> '[]'::jsonb THEN RAISE EXCEPTION 'tarefas da aprovação: %', v_j; END IF;
  IF public.brizu_tarefas_do_resgate() -> 'mensagens' <> '[]'::jsonb THEN RAISE EXCEPTION 'a mesma mensagem saiu duas vezes na reserva'; END IF;
  SELECT (m ->> 'id')::uuid INTO v_s FROM jsonb_array_elements(v_j -> 'mensagens') m WHERE m ->> 'canal' = 'telefone';
  FOR v_n IN 1..2 LOOP
    PERFORM public.brizu_registrar_mensagem_do_resgate(v_s, false);
    UPDATE private.brizu_resgate_avisos SET reservado_ate = NULL WHERE id = v_s;
    PERFORM public.brizu_tarefas_do_resgate();
  END LOOP;
  PERFORM public.brizu_registrar_mensagem_do_resgate(v_s, false);
  IF (SELECT estado FROM private.brizu_resgate_avisos WHERE id = v_s) <> 'falhou' THEN RAISE EXCEPTION 'a falha não ficou registrada'; END IF;
  UPDATE private.brizu_resgates SET decidido_em = now() - interval '73 hours' WHERE id = v_p;
  PERFORM public.brizu_tarefas_do_resgate(); PERFORM public.brizu_tarefas_do_resgate();
  UPDATE private.brizu_resgates SET libera_em = now() + interval '40 hours' WHERE id = v_p;
  PERFORM public.brizu_tarefas_do_resgate(); PERFORM public.brizu_tarefas_do_resgate();
  SELECT string_agg(rodada || ':' || n, ' ' ORDER BY rodada) INTO v_x FROM (SELECT rodada, count(*) n FROM private.brizu_resgate_avisos WHERE resgate_id = v_p AND canal IN ('email', 'socia', 'plataforma') GROUP BY 1) q;
  IF v_x IS DISTINCT FROM '1:4 2:2 3:2' THEN RAISE EXCEPTION 'rodadas erradas: %', v_x; END IF;

  -- ── ninguém pula a espera
  UPDATE private.brizu_resgates SET link_hash = repeat('a', 64), link_expira = now() + interval '1 day' WHERE id = v_p;
  IF public.brizu_abrir_conclusao_do_resgate(repeat('a', 64)) IS NOT NULL THEN RAISE EXCEPTION 'concluiu antes da hora'; END IF;
  UPDATE private.brizu_resgates SET link_hash = NULL WHERE id = v_p;
  PERFORM pg_temp.quer('link antes da hora', pg_temp.como(v_plat, format('SELECT to_jsonb(1) FROM public.brizu_reenviar_link_do_resgate(%L)', v_p)) ->> 'erro', 'A espera deste pedido%');

  -- ── cancelar: estranho não; a sócia sim, e tudo destrava
  IF public.brizu_cancelar_resgate_pelo_aviso(v_p, v_cliente) OR pg_temp.como(v_equipe, format('SELECT to_jsonb(public.brizu_cancelar_resgate_da_conta(%L))', v_p)) <> 'false'::jsonb THEN
    RAISE EXCEPTION 'quem não é dona cancelou';
  END IF;
  IF jsonb_array_length(pg_temp.como(v_socia, 'SELECT public.brizu_resgates_para_mim()')) <> 1 OR pg_temp.como(v_equipe, 'SELECT public.brizu_resgates_para_mim()') <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a faixa apareceu para quem não devia, ou não apareceu para a sócia';
  END IF;
  IF pg_temp.como(v_socia, format('SELECT to_jsonb(public.brizu_cancelar_resgate_da_conta(%L))', v_p)) <> 'true'::jsonb THEN RAISE EXCEPTION 'a sócia não cancelou'; END IF;
  PERFORM pg_temp.quer('senha depois do cancelamento', pg_temp.tenta(format('UPDATE auth.users SET encrypted_password = ''z'' WHERE id = %L', v_dona)), 'passou');
  IF EXISTS (SELECT 1 FROM private.brizu_avisos_por_email e JOIN private.brizu_resgate_avisos a ON a.aviso_id = e.id WHERE a.resgate_id = v_p AND e.estado = 'pendente') THEN
    RAISE EXCEPTION 'aviso de resgate cancelado ainda sai';
  END IF;

  -- ── o fim
  PERFORM pg_temp.quer('segunda aprovação', pg_temp.aprova(v_plat, v_p2, v_dona), 'passou');
  UPDATE private.brizu_resgates SET libera_em = now() - interval '1 minute' WHERE id = v_p2;
  v_j := public.brizu_tarefas_do_resgate();
  IF v_j -> 'links' <> jsonb_build_array(jsonb_build_object('id', v_p2, 'para', 'outro-novo@teste.invalid')) THEN RAISE EXCEPTION 'link a enviar: %', v_j; END IF;
  IF NOT public.brizu_gravar_link_do_resgate(v_p2, repeat('b', 64)) THEN RAISE EXCEPTION 'não gravou o link'; END IF;
  PERFORM public.brizu_link_do_resgate_enviado(v_p2, repeat('b', 64));
  IF public.brizu_gravar_link_do_resgate(v_p2, repeat('c', 64)) THEN RAISE EXCEPTION 'gravou outro link sem pedido'; END IF;
  IF public.brizu_abrir_conclusao_do_resgate(repeat('x', 64)) IS NOT NULL THEN RAISE EXCEPTION 'aceitou link inventado'; END IF;
  UPDATE private.brizu_resgates SET link_expira = now() - interval '1 second' WHERE id = v_p2;
  IF public.brizu_abrir_conclusao_do_resgate(repeat('b', 64)) IS NOT NULL THEN RAISE EXCEPTION 'aceitou link vencido'; END IF;
  UPDATE private.brizu_resgates SET link_expira = now() + interval '1 hour' WHERE id = v_p2;
  IF public.brizu_fechar_resgate(v_p2) THEN RAISE EXCEPTION 'fechou sem a pessoa abrir'; END IF;
  v_j := public.brizu_abrir_conclusao_do_resgate(repeat('b', 64));
  IF v_j ->> 'conta' <> v_dona::text THEN RAISE EXCEPTION 'conclusão: %', v_j; END IF;
  IF public.brizu_fechar_resgate(v_p2) THEN RAISE EXCEPTION 'fechou sem o e-mail novo na conta'; END IF;
  -- cancelaram com a troca a caminho: a troca para
  BEGIN
    IF NOT public.brizu_cancelar_resgate_pelo_aviso(v_p2, v_dona) THEN RAISE EXCEPTION 'não cancelou com a conclusão aberta'; END IF;
    v_x := pg_temp.tenta(format('UPDATE auth.users SET email = ''outro-novo@teste.invalid'' WHERE id = %L', v_dona));
    RAISE EXCEPTION 'desfaz' USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
  END;
  PERFORM pg_temp.quer('troca depois do cancelamento', v_x, 'resgate_em_andamento');
  UPDATE auth.users SET email = 'outro-novo@teste.invalid', encrypted_password = 'nova' WHERE id = v_dona;
  IF public.brizu_cancelar_resgate_pelo_aviso(v_p2, v_dona) THEN RAISE EXCEPTION 'disse que cancelou depois da troca'; END IF;
  IF public.brizu_abrir_conclusao_do_resgate(repeat('b', 64)) IS NOT NULL THEN RAISE EXCEPTION 'o link serviu de novo antes do fechamento'; END IF;
  -- o servidor caiu aqui: a liberação venceu e a rotina fecha
  UPDATE private.brizu_resgates SET liberacao_ate = now() - interval '1 second' WHERE id = v_p2;
  v_j := public.brizu_tarefas_do_resgate();
  -- o último aviso vai ao endereço que saiu, e insiste até sair
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'mensagens') x WHERE x ->> 'canal' = 'email_saiu' AND x ->> 'email' = v_velho) THEN
    RAISE EXCEPTION 'o e-mail que saiu não foi avisado: %', v_j;
  END IF;
  FOR v_n IN 2..12 LOOP
    PERFORM public.brizu_registrar_mensagem_do_resgate(a.id, false) FROM private.brizu_resgate_avisos a WHERE a.resgate_id = v_p2 AND a.canal = 'email_saiu';
    UPDATE private.brizu_resgate_avisos SET reservado_ate = now() - interval '1 second' WHERE resgate_id = v_p2 AND canal = 'email_saiu';
    IF NOT public.brizu_tarefas_do_resgate() -> 'mensagens' @> '[{"canal": "email_saiu"}]' THEN RAISE EXCEPTION 'desistiu do último aviso na tentativa %', v_n; END IF;
  END LOOP;
  PERFORM public.brizu_registrar_mensagem_do_resgate(a.id, false) FROM private.brizu_resgate_avisos a WHERE a.resgate_id = v_p2 AND a.canal = 'email_saiu';
  IF (SELECT a.estado FROM private.brizu_resgate_avisos a WHERE a.resgate_id = v_p2 AND a.canal = 'email_saiu') <> 'falhou' THEN
    RAISE EXCEPTION 'a falha do último aviso não aparece na tela';
  END IF;
  IF (SELECT estado FROM private.brizu_resgates WHERE id = v_p2) <> 'concluido' OR EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_dona)
     OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_dona) OR EXISTS (SELECT 1 FROM public.user_passkeys WHERE user_id = v_dona)
     OR EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_dona AND provider = 'google')
     OR EXISTS (SELECT 1 FROM auth.one_time_tokens WHERE user_id = v_dona) OR (SELECT recovery_token FROM auth.users WHERE id = v_dona) <> ''
     OR public.brizu_codigos_de_recuperacao_restantes(v_dona) <> 0 OR EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_dona) THEN
    RAISE EXCEPTION 'o fim deixou entrada antiga de pé';
  END IF;
  IF public.brizu_abrir_conclusao_do_resgate(repeat('b', 64)) IS NOT NULL THEN RAISE EXCEPTION 'o link serviu duas vezes'; END IF;
  PERFORM pg_temp.quer('recebimento nas 72 horas', pg_temp.tenta(format('UPDATE public.tenant_payment_accounts SET stripe_connected_account_id = ''acct_x'' WHERE shop_id = %L', v_loja)), 'resgate_em_andamento');
  PERFORM pg_temp.quer('senha depois do fim', pg_temp.tenta(format('UPDATE auth.users SET encrypted_password = ''w'' WHERE id = %L', v_dona)), 'passou');
  UPDATE private.brizu_resgates SET trava_ate = now() WHERE id = v_p2;
  PERFORM pg_temp.quer('recebimento depois', pg_temp.tenta(format('UPDATE public.tenant_payment_accounts SET stripe_connected_account_id = ''acct_x'' WHERE shop_id = %L', v_loja)), 'passou');

  -- ── ninguém para avisar: 14 dias, e só com a confirmação
  v_p := pg_temp.pedido('p3445-' || v_muda || '@teste.invalid', 'novo-muda@teste.invalid');
  PERFORM pg_temp.quer('sem aviso', pg_temp.aprova(v_plat, v_p, v_muda), 'Ninguém pode ser avisado%');
  PERFORM pg_temp.quer('sem aviso, ciente', pg_temp.aprova(v_plat, v_p, v_muda, _sei => true), 'passou');
  IF (SELECT libera_em FROM private.brizu_resgates WHERE id = v_p) <> now() + interval '14 days' THEN RAISE EXCEPTION 'sem canal, a espera é de 14 dias'; END IF;
  PERFORM pg_temp.quer('confirmar sem canal não encurta', pg_temp.como(v_plat2, format('SELECT to_jsonb(public.brizu_confirmar_resgate(%L))', v_p)) ->> 'erro', 'Este resgate não espera%');
  v_p := pg_temp.pedido('outra-coisa@teste.invalid', 'p3445-' || v_livre || '@teste.invalid');
  PERFORM pg_temp.quer('e-mail novo ocupado', pg_temp.aprova(v_plat, v_p, v_equipe), 'O e-mail novo já é de uma conta%');
  IF pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_encerrar_resgate(%L, ''a pessoa não provou'')) ', v_p)) <> '"recusado"'::jsonb THEN RAISE EXCEPTION 'não recusou'; END IF;

  -- ── conta guardada
  INSERT INTO public.profiles (id, full_name) VALUES (v_cliente, 'Carla Souza Lima') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO private.brizu_conta_guardada (user_id, telefone) VALUES (v_cliente, '5511933344577');
  v_j := pg_temp.como(v_plat, $q$SELECT public.brizu_buscar_conta_guardada('(11) 93334-4577', NULL, NULL)$q$);
  IF v_j -> 0 ->> 'nome' <> 'Carla L.' OR v_j -> 0 ->> 'telefone_final' <> '77' OR (v_j #- '{0,id}')::text ~ '3334|Souza|@' THEN RAISE EXCEPTION 'busca mostrou demais ou de menos: %', v_j; END IF;
  PERFORM pg_temp.quer('busca vaga', pg_temp.como(v_plat, $q$SELECT public.brizu_buscar_conta_guardada('4577', 'ca', '')$q$) ->> 'erro', 'Informe o telefone inteiro%');
  IF pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_devolver_conta_pela_plataforma(%L, ARRAY[''documento visto'', ''vídeo feito'', ''telefone antigo confere''], ''provou pelo vídeo''))', v_cliente)) <> '0'::jsonb THEN
    RAISE EXCEPTION 'não devolveu a conta guardada';
  END IF;

  -- guardada, mas com e-mail: continua abrindo por ele, então o resgate espera e avisa
  INSERT INTO private.brizu_conta_guardada (user_id, telefone) VALUES (v_cliente, '5511933344577');
  v_p := pg_temp.pedido('5511933344577', 'outro-livre@teste.invalid');
  PERFORM pg_temp.quer('guardada com e-mail', pg_temp.aprova(v_plat, v_p, v_cliente), 'passou');
  IF (SELECT r.libera_em < now() + interval '6 days' FROM private.brizu_resgates r WHERE r.id = v_p) THEN RAISE EXCEPTION 'a guardada com e-mail pulou a espera'; END IF;

  -- só WhatsApp: a devolução direta deixaria a pessoa sem porta. Vira resgate, e as fichas voltam no fim
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password, created_at)
  VALUES (v_wa, 'wa_guardada_' || v_wa || '@dz23.local', now(), '', now() - interval '1 year');
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Só WhatsApp', '11933344588') RETURNING id INTO v_ficha;
  SET LOCAL session_replication_role = origin;
  INSERT INTO private.brizu_conta_guardada (user_id, telefone, fichas) VALUES (v_wa, '5511933344588', ARRAY[v_ficha]);
  PERFORM pg_temp.quer('devolver sem e-mail', pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_devolver_conta_pela_plataforma(%L, ARRAY[''documento visto'', ''vídeo feito'', ''telefone antigo confere''], ''provou pelo vídeo''))', v_wa)) ->> 'erro', 'Esta conta não tem e-mail%');
  v_p := pg_temp.pedido('5511933344588', 'novo-wa@teste.invalid');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.como(v_plat, 'SELECT public.brizu_resgates_da_plataforma()')) r, jsonb_array_elements(r -> 'candidatas') c
                  WHERE r ->> 'id' = v_p::text AND c ->> 'id' = v_wa::text AND (c ->> 'guardada')::boolean) THEN RAISE EXCEPTION 'a guardada não apareceu na conferência'; END IF;
  PERFORM pg_temp.quer('mesmo e-mail novo em dois resgates', pg_temp.aprova(v_plat, pg_temp.pedido('5511933344588', 'outro-livre@teste.invalid'), v_wa), 'O e-mail novo já está em outro resgate%');
  UPDATE auth.users SET last_sign_in_at = now() + interval '1 minute' WHERE id = v_wa;
  IF private.brizu_resgate_sem_espera(v_wa) THEN RAISE EXCEPTION 'conta usada depois de guardada ficou sem espera'; END IF;
  UPDATE auth.users SET last_sign_in_at = NULL WHERE id = v_wa;
  -- de antes da 20261124003538, que hoje recusaria
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.user_passkeys (user_id, credential_id, public_key) VALUES (v_wa, 'chave-da-guardada', 'k');
  SET LOCAL session_replication_role = origin;
  IF private.brizu_resgate_sem_espera(v_wa) THEN RAISE EXCEPTION 'conta guardada com chave de acesso ficou sem espera'; END IF;
  DELETE FROM public.user_passkeys WHERE user_id = v_wa;
  -- com uma pessoa só na plataforma também são 7 dias, e ela não confirma a si mesma
  BEGIN
    UPDATE auth.users SET banned_until = now() + interval '1 year' WHERE id = v_plat2;
    PERFORM pg_temp.quer('guardada, sozinha', pg_temp.aprova(v_plat, v_p, v_wa), 'passou');
    IF (SELECT libera_em <> now() + interval '7 days' OR libera_sem_segunda IS NOT NULL FROM private.brizu_resgates WHERE id = v_p) THEN RAISE EXCEPTION 'ATAQUE: sozinha, liberou a guardada antes de 7 dias'; END IF;
    PERFORM pg_temp.quer('confirmar a própria', pg_temp.como(v_plat, format('SELECT to_jsonb(public.brizu_confirmar_resgate(%L))', v_p)) ->> 'erro', 'Este resgate não espera%');
    PERFORM public.brizu_tarefas_do_resgate();
    IF (SELECT estado FROM private.brizu_resgates WHERE id = v_p) <> 'em_espera' THEN RAISE EXCEPTION 'ATAQUE: a rotina liberou a guardada antes da hora'; END IF;
    IF NOT EXISTS (SELECT 1 FROM private.brizu_avisos_por_email WHERE user_id = v_plat AND tipo = 'resgate.em_espera' AND dados ->> 'resgate' = v_p::text) THEN
      RAISE EXCEPTION 'a aprovação sozinha não deixou aviso'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  PERFORM pg_temp.quer('resgate da guardada', pg_temp.aprova(v_plat, v_p, v_wa), 'passou');
  IF (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS NOT NULL THEN RAISE EXCEPTION 'a ficha voltou antes de a pessoa entrar'; END IF;
  IF (SELECT libera_em FROM private.brizu_resgates WHERE id = v_p) <> now() + interval '7 days' THEN RAISE EXCEPTION 'ATAQUE: uma pessoa sozinha liberou a guardada na hora'; END IF;
  PERFORM pg_temp.quer('segunda na guardada', coalesce(pg_temp.como(v_plat2, format('SELECT to_jsonb(public.brizu_confirmar_resgate(%L))', v_p)) ->> 'erro', 'passou'), 'passou');
  PERFORM public.brizu_tarefas_do_resgate();
  PERFORM public.brizu_gravar_link_do_resgate(v_p, repeat('d', 64));
  PERFORM public.brizu_abrir_conclusao_do_resgate(repeat('d', 64));
  UPDATE auth.users SET email = 'novo-wa@teste.invalid', encrypted_password = 'n' WHERE id = v_wa;
  IF NOT public.brizu_fechar_resgate(v_p) THEN RAISE EXCEPTION 'não fechou o resgate da guardada'; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_resgate_avisos WHERE resgate_id = v_p AND canal = 'email_saiu') THEN RAISE EXCEPTION 'endereço interno tratado como e-mail'; END IF;
  IF (SELECT auth_user_id FROM public.clients WHERE id = v_ficha) IS DISTINCT FROM v_wa
     OR EXISTS (SELECT 1 FROM private.brizu_conta_guardada WHERE user_id = v_wa) THEN RAISE EXCEPTION 'a guardada não voltou com as fichas'; END IF;

  -- ── o que continua passando
  PERFORM pg_temp.quer('excluir conta sem resgate', pg_temp.tenta(format('DELETE FROM auth.users WHERE id = %L', v_livre)), 'passou');
  UPDATE private.brizu_resgates SET encerrado_em = now() - interval '7 months', trava_ate = NULL WHERE id = v_p2;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.brizu_resgates WHERE id = v_p2) THEN RAISE EXCEPTION 'resgate de 7 meses não foi descartado'; END IF;

  -- quem chama o quê
  SELECT string_agg(p.oid::regprocedure || ' ' || r, ', ') INTO v_x
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role']) r
   WHERE n.nspname IN ('public', 'private') AND (p.proname ~ 'resgate' OR p.proname IN ('brizu_lojas_e_donas', 'brizu_recusa_credencial',
         'brizu_guarda_credencial', 'brizu_guarda_identidade', 'brizu_exigir_plataforma', 'brizu_exigir_motivo', 'brizu_exigir_lista', 'brizu_plataforma_ativa', 'brizu_mascarar_email', 'brizu_buscar_conta_guardada', 'brizu_devolver_conta_pela_plataforma'))
     AND has_function_privilege(r, p.oid, 'EXECUTE')
     AND NOT (r = 'authenticated' AND n.nspname = 'public' AND p.proname IN ('brizu_loja_em_resgate', 'brizu_lista_do_resgate', 'brizu_gravar_lista_do_resgate',
              'brizu_resgates_da_plataforma', 'brizu_aprovar_resgate', 'brizu_confirmar_resgate', 'brizu_encerrar_resgate', 'brizu_reenviar_link_do_resgate',
              'brizu_cancelar_resgate_da_conta', 'brizu_resgates_para_mim', 'brizu_buscar_conta_guardada', 'brizu_devolver_conta_pela_plataforma'))
     AND NOT (r = 'service_role' AND n.nspname = 'public' AND p.proname IN ('brizu_abrir_pedido_de_resgate', 'brizu_confirmar_pedido_de_resgate',
              'brizu_cancelar_resgate_pelo_aviso', 'brizu_abrir_conclusao_do_resgate', 'brizu_fechar_resgate', 'brizu_tarefas_do_resgate',
              'brizu_registrar_mensagem_do_resgate', 'brizu_gravar_link_do_resgate', 'brizu_link_do_resgate_enviado',
              'brizu_desistir_do_resgate_sem_envio'));
  IF v_x IS NOT NULL THEN RAISE EXCEPTION 'função aberta demais: %', v_x; END IF;
END $$;

SELECT 'ok: resgate de conta' AS resultado;
ROLLBACK;
