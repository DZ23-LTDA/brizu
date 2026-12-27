-- Gatilhos de cadastro em auth.users (migração 20261124002020).
--   * os dois gatilhos existem e estão ligados; ninguém além do dono executa
--     as funções nem lê a fila de pendências (anon, authenticated, service_role);
--   * cadastro novo cria profiles (nome, telefone e avatar saneados) e os
--     papéis fixos 'user' e 'customer'; metadado com role=admin, shop_id,
--     flow=owner ou shop_name NÃO dá papel, loja nem vínculo de equipe;
--   * ligação ao cliente só com prova do canal:
--       - e-mail "confirmado" já no cadastro (confirmação automática) não liga;
--       - OAuth da lista (google) confirmado liga; provedor desconhecido não;
--       - confirmação do e-mail depois do cadastro liga só se o Auth mandou o
--         link para esse e-mail (confirmation_sent_at); sem envio, não liga;
--       - telefone acrescentado e confirmado sem código enviado não liga; com
--         phone_change_sent_at liga pelo telefone;
--       - código enviado para um valor e confirmado em OUTRO não liga; troca de
--         e-mail confirmada no e-mail que recebeu o link liga;
--       - dois clientes compatíveis na mesma loja não ligam e viram pendência
--         ("ambiguo");
--       - telefone só no metadado não liga o cliente daquele telefone;
--   * falha na ligação não derruba cadastro nem confirmação: vira pendência
--     (canal, tentativas, erro), a rotina tenta de novo e, quando volta, liga
--     e limpa; pendência com 50 tentativas não é mais tentada;
--   * o retroativo cria o que falta, não altera perfis nem papéis existentes,
--     trava user_roles enquanto roda, enfileira só OAuth confirmado sem
--     cliente, e rodar de novo não faz nada.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;
-- roda conectado como supabase_admin (superusuário, para a confirmação do
-- cadastro por telefone vir da conexão do Auth, 20261124002930) e trabalha como
-- postgres, o papel do editor SQL e o de sempre deste teste
SET LOCAL ROLE postgres;

CREATE FUNCTION pg_temp.sessao(_uid uuid) RETURNS void LANGUAGE plpgsql AS
$s$ BEGIN
  -- auth.uid() lê request.jwt.claims: simula quem está gravando a ficha
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN '' ELSE json_build_object('sub', _uid, 'role', 'authenticated')::text END, true);
END $s$;
CREATE FUNCTION pg_temp.ligado(_cliente uuid) RETURNS uuid LANGUAGE sql AS
  'SELECT auth_user_id FROM public.clients WHERE id = _cliente';
-- as fichas gravadas aqui com os gatilhos desligados (session_replication_role
-- = replica) fazem o papel das fichas de antes da 20261124002150: ganham o
-- carimbo do created_at, como a migração deu às que já existiam (sem carimbo,
-- o corte da rotina as recusa)
CREATE FUNCTION pg_temp.carimbar_restantes() RETURNS void LANGUAGE sql AS
  'INSERT INTO private.brizu_ficha_criada (client_id, criado_em)
   SELECT c.id, least(coalesce(c.created_at, now()), now()) FROM public.clients AS c
    WHERE NOT EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f WHERE f.client_id = c.id)
   ON CONFLICT (client_id) DO NOTHING';

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_u1 constant uuid := gen_random_uuid();   -- cadastro com metadado malicioso
  v_u2 constant uuid := gen_random_uuid();   -- cadastro com avatar https e telefone curto
  v_u3 constant uuid := gen_random_uuid();   -- e-mail "confirmado" no cadastro: NÃO liga
  v_u4 constant uuid := gen_random_uuid();   -- e-mail com link enviado, confirma depois: liga
  v_u5 constant uuid := gen_random_uuid();   -- e-mail confirmado depois SEM envio: NÃO liga
  v_g1 constant uuid := gen_random_uuid();   -- OAuth google confirmado: liga no cadastro
  v_k1 constant uuid := gen_random_uuid();   -- provedor desconhecido confirmado: NÃO liga
  v_p1 constant uuid := gen_random_uuid();   -- telefone acrescentado sem código: NÃO liga
  v_p2 constant uuid := gen_random_uuid();   -- telefone com código enviado: liga
  v_x1 constant uuid := gen_random_uuid();   -- retroativo: sem perfil e sem papel
  v_x2 constant uuid := gen_random_uuid();   -- retroativo: sem perfil, só 'owner'
  v_x3 constant uuid := gen_random_uuid();   -- retroativo: com perfil e só 'user'
  v_x4 constant uuid := gen_random_uuid();   -- retroativo: e-mail confirmado: não enfileira
  v_x5 constant uuid := gen_random_uuid();   -- retroativo: google confirmado: enfileira e liga
  v_x6 constant uuid := gen_random_uuid();   -- retroativo: google confirmado COM senha: não enfileira
  v_p3 constant uuid := gen_random_uuid();   -- código para um telefone, confirmado em outro
  v_e3 constant uuid := gen_random_uuid();   -- link para um e-mail, confirmado em outro
  v_e4 constant uuid := gen_random_uuid();   -- troca de e-mail: NÃO liga
  v_d1 constant uuid := gen_random_uuid();   -- dois clientes compatíveis: ambíguo
  v_cp3 uuid; v_ce3 uuid; v_ce4 uuid; v_cd1 uuid; v_cd2 uuid;
  v_e5 constant uuid := gen_random_uuid();   -- troca de e-mail confirmada em outro e-mail
  v_j1 constant uuid := gen_random_uuid();   -- telefone sem prova + e-mail com prova
  v_ce5 uuid; v_cj1 uuid;
  v_e6 constant uuid := gen_random_uuid();   -- conta confirmada troca o e-mail: NÃO liga
  v_ce6 uuid; v_ce6b uuid;
  v_s1 constant uuid := gen_random_uuid();   -- conta com senha confirma o link enviado: liga (prova de envio)
  v_s2 constant uuid := gen_random_uuid();   -- conta com senha confirma o código da troca: liga (prova de envio)
  v_cs1 uuid; v_cs2 uuid;
  v_g2 constant uuid := gen_random_uuid();   -- OAuth com senha gravada: NÃO liga
  v_t1 constant uuid := gen_random_uuid();   -- telefone com carimbo do e-mail: NÃO liga
  v_v1 constant uuid := gen_random_uuid();   -- pendente que troca de e-mail sem prova
  v_cg2 uuid; v_ct1 uuid; v_cv2 uuid;
  v_f1 constant uuid := gen_random_uuid();   -- ficha depois de conta OAuth: liga
  v_f2 constant uuid := gen_random_uuid();   -- ficha depois de conta com senha: NÃO liga
  v_f3 constant uuid := gen_random_uuid();   -- duas fichas compatíveis: NÃO liga
  v_f4 constant uuid := gen_random_uuid();   -- erro forçado: ficha gravada, pendente
  v_f5 constant uuid := gen_random_uuid();   -- ficha que troca de e-mail: não liga
  v_f6 constant uuid := gen_random_uuid();   -- conta por telefone: liga pela ficha
  v_cf1 uuid; v_cf2 uuid; v_cf3a uuid; v_cf3b uuid; v_cf4 uuid; v_cf5 uuid; v_cf6 uuid;
  v_k7a constant uuid := gen_random_uuid();  -- conflito: dona do e-mail da ficha
  v_k7b constant uuid := gen_random_uuid();  -- conflito: dono do telefone da ficha
  v_k7c constant uuid := gen_random_uuid();  -- conflito: telefone de conta COM senha
  v_k7d constant uuid := gen_random_uuid();  -- conflito: dona do e-mail da ficha K7C
  v_ck7 uuid; v_ck7c uuid;
  v_a1 constant uuid := gen_random_uuid();   -- confirmada sozinha (sem *_sent_at): a ficha não liga
  v_a2 constant uuid := gen_random_uuid();   -- pendência sem senha; ganha senha; a rotina não liga
  v_a3 constant uuid := gen_random_uuid();   -- cadastro por telefone com código: a confirmação liga
  v_ca1 uuid; v_ca2 uuid; v_ca3 uuid;
  v_a4 constant uuid := gen_random_uuid();   -- telefone confirmado sozinho: a ficha não liga
  v_ca4 uuid;
  v_b1 constant uuid := gen_random_uuid();   -- troca de e-mail em duas etapas: não liga
  v_b2 constant uuid := gen_random_uuid();   -- troca de telefone em duas etapas: não liga
  v_cb1 uuid; v_cb2 uuid;
  v_h1 constant uuid := gen_random_uuid();   -- decisão B: anon e equipe não ligam
  v_h2 constant uuid := gen_random_uuid();   -- a rotina só liga ficha criada até a prova
  v_ch1a uuid; v_ch1b uuid; v_ch2v uuid; v_ch2n uuid;
  v_ft constant uuid := gen_random_uuid();   -- falha transitória no gatilho da ficha
  v_cft uuid;
  v_oauth1 constant uuid := gen_random_uuid();   -- conta Google como o GoTrue grava
  v_sso1 constant uuid := gen_random_uuid();     -- conta de SSO corporativo (SAML)
  v_coauth1 uuid; v_csso1 uuid;
  v_sso2 constant uuid := gen_random_uuid();     -- SSO dona do e-mail da ficha (conflito)
  v_tel2 constant uuid := gen_random_uuid();     -- titular pelo telefone
  v_cconf uuid;
  v_sso3 constant uuid := gen_random_uuid();     -- SSO com metadado google, ficha já existente
  v_x7 constant uuid := gen_random_uuid();       -- SSO antigo (retroativo), ficha já existente
  v_csso3 uuid; v_cx7 uuid;
  v_loja uuid;
  v_c3 uuid; v_c4 uuid; v_c5 uuid; v_cg1 uuid; v_ck1 uuid; v_cp1 uuid; v_cp2 uuid;
  v_cx4 uuid; v_cx5 uuid; v_cf uuid; v_cfone uuid;
  v_falha uuid; v_falha2 uuid;
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_def text;
  r record;
  v_txt text;
BEGIN
  -- ── gatilhos, permissões e rotina ────────────────────────────────────────
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'auth.users'::regclass AND tgenabled = 'O'
         AND ((tgname = 'on_auth_user_created' AND tgfoid = 'public.handle_new_user()'::regprocedure)
           OR (tgname = 'dz23_identity_verified' AND tgfoid = 'public.link_newly_verified_auth_user()'::regprocedure))) <> 2 THEN
    RAISE EXCEPTION 'os dois gatilhos de cadastro deveriam existir, ligados, em auth.users';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.handle_new_user()'), ('public.link_newly_verified_auth_user()'),
      ('private.brizu_cadastro_completar_contas()'), ('private.brizu_cadastro_nome(jsonb)'),
      ('private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)'), ('private.brizu_cadastro_ligar(uuid,text,boolean)'), ('private.brizu_cadastro_ficha_liga_conta()'), ('private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)'),
      ('private.brizu_cadastro_religar_pendentes(integer)')) AS t(f) LOOP
    IF has_function_privilege('anon', r.f, 'EXECUTE') OR has_function_privilege('authenticated', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon/authenticated não podem executar %', r.f;
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', 'public.handle_new_user()', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_cadastro_completar_contas()', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role não executa as funções do gatilho';
  END IF;
  -- a ligação antiga (que juntava os canais e comparava o texto do telefone)
  -- saiu na forma canônica do telefone (20261124002390)
  IF to_regprocedure('public.link_clients_to_auth_user(uuid,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'a ligação antiga link_clients_to_auth_user ainda existe';
  END IF;
  IF has_table_privilege('anon', 'private.brizu_cadastro_ligacao_pendente', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_cadastro_ligacao_pendente', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_cadastro_ligacao_pendente', 'SELECT') THEN
    RAISE EXCEPTION 'a fila de pendências de ligação não é lida por anon/authenticated/service_role';
  END IF;
  IF (SELECT prosecdef AND proowner = 'postgres'::regrole::oid
             AND proconfig @> ARRAY['search_path=public, pg_temp']
        FROM pg_proc WHERE oid = 'public.handle_new_user()'::regprocedure) IS NOT TRUE THEN
    RAISE EXCEPTION 'handle_new_user deveria ser SECURITY DEFINER, do postgres, com search_path fixo';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM cron.job WHERE jobname = 'brizu-religar-cadastros' AND active
          AND schedule = '*/10 * * * *' AND command = 'SELECT private.brizu_cadastro_religar_pendentes()') THEN
    RAISE EXCEPTION 'a rotina brizu-religar-cadastros deveria existir, ativa, a cada 10 minutos';
  END IF;

  -- ── dados: uma loja com clientes à espera de conta ───────────────────────
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'prova-cad-dona-' || v_tag || '@teste.invalid');
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova cadastro', 'prova-cadastro-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'C3', '11900000003', 'prova-cad-u3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_c3;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'C4', '11900000004', 'prova-cad-u4-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_c4;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'C5', '11900000014', 'prova-cad-u5-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_c5;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CG1', '11900000006', 'prova-cad-g1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cg1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CK1', '11900000016', 'prova-cad-k1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ck1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CP1', '11977770001', 'cp1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cp1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CP2', '11977770002', 'cp2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cp2;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CX4', '11900000005', 'prova-cad-x4-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cx4;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CX5', '11900000007', 'prova-cad-x5-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cx5;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CF', '11900000008', 'prova-cad-falha-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cf;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'Cliente do telefone', '11955554444', 'outra-pessoa-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cfone;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CP3', '11977770003', 'cp3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cp3;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CE3', '11900000031', 'prova-cad-e3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ce3;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CE4', '11900000041', 'prova-cad-e4-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ce4;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CE5', '11900000061', 'prova-cad-e5-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ce5;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CG2', '11900000091', 'prova-cad-g2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cg2;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CT1', '11977770021', 'ct1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ct1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CV2', '11900000092', 'prova-cad-v2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cv2;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CS1', '11900000081', 'prova-cad-s1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cs1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CS2', '11977770011', 'cs2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cs2;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CE6', '11900000071', 'prova-cad-e6-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ce6;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CJ1', '11977770009', 'cj1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cj1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CD1', '11900000051', 'prova-cad-dup-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cd1;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente) VALUES (v_loja, 'CD2', '11900000052', 'prova-cad-dup-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cd2;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();

  -- ── cadastro com metadado malicioso: nada de papel, loja ou equipe ──────
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (v_u1, 'prova-cad-u1-' || v_tag || '@teste.invalid',
          jsonb_build_object(
            'full_name', E'  Ana\x07  <b>Silva</b>\n\t ',
            'phone', '(11) 9 8765-4321',
            'role', 'admin', 'roles', jsonb_build_array('super_admin', 'owner'),
            'shop_id', v_loja, 'flow', 'owner', 'shop_name', 'Loja Falsa', 'shop_slug', 'loja-falsa-' || v_tag,
            'is_super_admin', true,
            'avatar_url', 'javascript:alert(1)'));
  SELECT * INTO r FROM public.profiles WHERE id = v_u1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cadastro novo deveria criar profiles';
  END IF;
  IF r.full_name IS DISTINCT FROM 'Ana Silva' OR r.phone IS DISTINCT FROM '11987654321' OR r.avatar_url IS NOT NULL THEN
    RAISE EXCEPTION 'nome, telefone e avatar deveriam vir saneados: [%] [%] [%]', r.full_name, r.phone, r.avatar_url;
  END IF;
  SELECT string_agg(role::text, ',' ORDER BY role::text) INTO v_txt FROM public.user_roles WHERE user_id = v_u1;
  IF v_txt IS DISTINCT FROM 'customer,user' THEN
    RAISE EXCEPTION 'cadastro novo deveria ter só os papéis customer e user, tem: %', v_txt;
  END IF;
  IF EXISTS (SELECT 1 FROM public.shops WHERE owner_id = v_u1 OR slug = 'loja-falsa-' || v_tag)
     OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = v_u1)
     OR public.is_shop_member(v_loja, v_u1) THEN
    RAISE EXCEPTION 'metadado não pode criar loja nem pôr a conta na equipe';
  END IF;

  -- OAuth da lista: avatar https mantido; telefone curto vira nulo, nome longo
  -- cortado em 120
  INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_u2, 'prova-cad-u2-' || v_tag || '@teste.invalid', '{"provider":"google"}',
          jsonb_build_object('name', repeat('x', 300), 'phone', '1234',
                             'avatar_url', 'https://lh3.googleusercontent.com/a/foto'));
  SELECT * INTO r FROM public.profiles WHERE id = v_u2;
  IF length(r.full_name) <> 120 OR r.phone IS NOT NULL
     OR r.avatar_url IS DISTINCT FROM 'https://lh3.googleusercontent.com/a/foto' THEN
    RAISE EXCEPTION 'nome longo, telefone curto ou avatar https tratados errado';
  END IF;

  -- ── ligação ao cliente: só com prova do canal ────────────────────────────
  -- e-mail "confirmado" já no cadastro (confirmação automática): NÃO liga
  -- (e o avatar https do cadastro de e-mail não é gravado: quem preenche é a pessoa)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_u3, 'prova-cad-u3-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}',
          jsonb_build_object('avatar_url', 'https://lh3.googleusercontent.com/a/forjado'));
  IF pg_temp.ligado(v_c3) IS NOT NULL THEN
    RAISE EXCEPTION 'conta de e-mail confirmada no próprio cadastro (confirmação automática) não pode ligar o cliente';
  END IF;
  IF (SELECT avatar_url FROM public.profiles WHERE id = v_u3) IS NOT NULL THEN
    RAISE EXCEPTION 'avatar do metadado só vale para OAuth da lista';
  END IF;
  -- OAuth da lista (google) confirmado: liga no cadastro; avatar javascript: cai
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_g1, 'prova-cad-g1-' || v_tag || '@teste.invalid', now(), '{"provider":"google","providers":["google"]}',
          jsonb_build_object('avatar_url', 'https://rastreio.example/pixel.png'));
  IF pg_temp.ligado(v_cg1) IS DISTINCT FROM v_g1 THEN
    RAISE EXCEPTION 'cadastro OAuth (google) confirmado deveria ligar o cliente já cadastrado na loja';
  END IF;
  IF (SELECT avatar_url FROM public.profiles WHERE id = v_g1) IS NOT NULL THEN
    RAISE EXCEPTION 'avatar fora do host de fotos do Google deveria virar nulo também no OAuth';
  END IF;
  -- conta SEM senha já confirmada que troca o e-mail para o da vítima e a
  -- vítima clica no link da troca: NÃO liga, o canal fica "requer prova nova"
  -- e nem a ficha criada depois com esse e-mail liga
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_e6, 'prova-cad-e6-velho-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  UPDATE auth.users SET email_change = 'prova-cad-e6-' || v_tag || '@teste.invalid', email_change_sent_at = now() WHERE id = v_e6;
  UPDATE auth.users SET email = 'prova-cad-e6-' || v_tag || '@teste.invalid', email_change = '' WHERE id = v_e6;
  IF pg_temp.ligado(v_ce6) IS NOT NULL
     OR coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_e6 AND canal = 'email'), '')
        <> 'requer prova nova: troca de e-mail' THEN
    RAISE EXCEPTION 'troca de e-mail não pode ligar (o link prova o e-mail, não quem pediu a troca) e deveria ficar requer prova nova';
  END IF;
  -- a marca nasce SEM pendência anterior (valor nulo) e fica fora da rotina:
  -- a rotina não liga a ficha do e-mail novo
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_ce6) IS NOT NULL
     OR (SELECT desistiu_em FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_e6 AND canal = 'email') IS NULL THEN
    RAISE EXCEPTION 'a rotina não pode ligar o e-mail novo de uma troca sem código (marca sem valor anterior)';
  END IF;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'CE6b', '11900000072', 'prova-cad-e6-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ce6b;
  IF pg_temp.ligado(v_ce6b) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha nova com o e-mail trocado sem prova não pode ser ligada à conta';
  END IF;
  -- OAuth da lista mas com senha gravada (ex.: criado pelo painel): NÃO liga,
  -- requer prova nova
  INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data)
  VALUES (v_g2, 'prova-cad-g2-' || v_tag || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv', now(), '{"provider":"google"}');
  IF pg_temp.ligado(v_cg2) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_g2 AND ultimo_erro LIKE 'requer prova nova%') THEN
    RAISE EXCEPTION 'OAuth com senha gravada não pode ligar no cadastro';
  END IF;
  -- conta com e-mail: confirmation_sent_at (carimbo do link do e-mail) não
  -- prova o telefone
  INSERT INTO auth.users (id, email, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_t1, 'prova-cad-t1-' || v_tag || '@teste.invalid', '5511977770021', now(), '{"provider":"email"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_t1;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  IF pg_temp.ligado(v_ct1) IS NOT NULL THEN
    RAISE EXCEPTION 'o carimbo do link do e-mail não prova o telefone';
  END IF;
  -- provedor fora da lista: NÃO liga
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_k1, 'prova-cad-k1-' || v_tag || '@teste.invalid', now(), '{"provider":"keycloak"}');
  IF pg_temp.ligado(v_ck1) IS NOT NULL THEN
    RAISE EXCEPTION 'provedor OAuth fora da lista não pode ligar o cliente';
  END IF;
  -- e-mail com link enviado (confirmation_sent_at), confirmado depois: liga
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_u4, 'prova-cad-u4-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  IF pg_temp.ligado(v_c4) IS NOT NULL THEN
    RAISE EXCEPTION 'cadastro sem confirmação não pode ligar o cliente';
  END IF;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_u4;
  IF pg_temp.ligado(v_c4) IS DISTINCT FROM v_u4 THEN
    RAISE EXCEPTION 'confirmar o e-mail (com link enviado) deveria ligar o cliente (dz23_identity_verified)';
  END IF;
  -- conta COM senha + link enviado + confirmação: com a PROVA DE ENVIO, a senha
  -- não é barreira (20261124002130; o GoTrue grava senha até no link mágico):
  -- liga e não deixa pendência
  INSERT INTO auth.users (id, email, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_s1, 'prova-cad-s1-' || v_tag || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv', now(), '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_s1;
  IF pg_temp.ligado(v_cs1) IS DISTINCT FROM v_s1
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_s1) THEN
    RAISE EXCEPTION 'conta com senha e link enviado e confirmado deveria ligar (prova de envio)';
  END IF;
  -- o mesmo pelo telefone com o código da troca enviado ao número novo
  INSERT INTO auth.users (id, email, encrypted_password, raw_app_meta_data)
  VALUES (v_s2, 'prova-cad-s2-' || v_tag || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv', '{"provider":"email"}');
  UPDATE auth.users SET phone_change = '5511977770011', phone_change_sent_at = now() WHERE id = v_s2;
  UPDATE auth.users SET phone = '5511977770011', phone_confirmed_at = now() WHERE id = v_s2;
  -- (fora da conexão do Auth, como este arquivo roda: não liga, R43/2440;
  -- pelo Auth, ver tests/sql/prova-do-telefone-da-conta.sql)
  IF pg_temp.ligado(v_cs2) IS NOT NULL
     OR coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_s2 AND canal = 'phone'), '')
        <> 'requer prova nova: troca de telefone sem código' THEN
    RAISE EXCEPTION 'o padrão da troca com código fora da conexão do Auth não pode ligar (R43)';
  END IF;
  -- e-mail confirmado depois SEM link enviado (confirmação automática): NÃO liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_u5, 'prova-cad-u5-' || v_tag || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_u5;
  IF pg_temp.ligado(v_c5) IS NOT NULL THEN
    RAISE EXCEPTION 'confirmação sem link enviado não pode ligar o cliente';
  END IF;
  -- telefone acrescentado e "confirmado" sem código enviado: NÃO liga pelo telefone
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_p1, 'prova-cad-p1-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_p1;
  UPDATE auth.users SET phone = '5511977770001', phone_confirmed_at = now() WHERE id = v_p1;
  IF pg_temp.ligado(v_cp1) IS NOT NULL THEN
    RAISE EXCEPTION 'telefone confirmado sem código enviado não pode ligar o cliente daquele telefone';
  END IF;
  IF coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_p1 AND canal = 'phone'), '')
     <> 'requer prova nova: troca de telefone sem código' THEN
    RAISE EXCEPTION 'telefone trocado sem código deveria deixar o canal em requer prova nova';
  END IF;
  -- telefone com código enviado (phone_change_sent_at) e confirmado: liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_p2, 'prova-cad-p2-' || v_tag || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET phone_change = '5511977770002', phone_change_sent_at = now() WHERE id = v_p2;
  UPDATE auth.users SET phone = '5511977770002', phone_confirmed_at = now() WHERE id = v_p2;
  -- (fora da conexão do Auth: não liga, R43/2440)
  IF pg_temp.ligado(v_cp2) IS NOT NULL THEN
    RAISE EXCEPTION 'o padrão da troca com código fora da conexão do Auth não pode ligar (R43)';
  END IF;
  -- código enviado para UM telefone e confirmado em OUTRO: NÃO liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_p3, 'prova-cad-p3-' || v_tag || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET phone_change = '5511911112222', phone_change_sent_at = now() WHERE id = v_p3;
  UPDATE auth.users SET phone = '5511977770003', phone_confirmed_at = now() WHERE id = v_p3;
  IF pg_temp.ligado(v_cp3) IS NOT NULL THEN
    RAISE EXCEPTION 'código enviado para um telefone e confirmado em outro não pode ligar';
  END IF;
  -- link enviado para UM e-mail e confirmado em OUTRO: NÃO liga
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_e3, 'prova-cad-outro-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  UPDATE auth.users SET email = 'prova-cad-e3-' || v_tag || '@teste.invalid', email_confirmed_at = now() WHERE id = v_e3;
  IF pg_temp.ligado(v_ce3) IS NOT NULL THEN
    RAISE EXCEPTION 'link enviado para um e-mail e confirmado em outro não pode ligar';
  END IF;
  -- troca de e-mail em conta ainda não confirmada: também não liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_e4, 'prova-cad-e4-velho-' || v_tag || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET email_change = 'prova-cad-e4-' || v_tag || '@teste.invalid', email_change_sent_at = now() WHERE id = v_e4;
  UPDATE auth.users SET email = 'prova-cad-e4-' || v_tag || '@teste.invalid', email_confirmed_at = now() WHERE id = v_e4;
  IF pg_temp.ligado(v_ce4) IS NOT NULL THEN
    RAISE EXCEPTION 'troca de e-mail não pode ligar';
  END IF;
  -- troca de e-mail: link enviado para UM e-mail novo e confirmado em OUTRO: NÃO liga
  INSERT INTO auth.users (id, email, raw_app_meta_data)
  VALUES (v_e5, 'prova-cad-e5-velho-' || v_tag || '@teste.invalid', '{"provider":"email"}');
  UPDATE auth.users SET email_change = 'prova-cad-e5-pedido-' || v_tag || '@teste.invalid', email_change_sent_at = now() WHERE id = v_e5;
  UPDATE auth.users SET email = 'prova-cad-e5-' || v_tag || '@teste.invalid', email_confirmed_at = now() WHERE id = v_e5;
  IF pg_temp.ligado(v_ce5) IS NOT NULL THEN
    RAISE EXCEPTION 'troca de e-mail confirmada em e-mail diferente do que recebeu o link não pode ligar';
  END IF;
  -- telefone "confirmado" sem código e, depois, e-mail confirmado de verdade:
  -- a ligação é só pelo e-mail; o cliente daquele telefone não é ligado
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_j1, 'prova-cad-j1-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  UPDATE auth.users SET phone = '5511977770009', phone_confirmed_at = now() WHERE id = v_j1;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_j1;
  IF pg_temp.ligado(v_cj1) IS NOT NULL THEN
    RAISE EXCEPTION 'confirmar o e-mail não pode ligar o cliente do telefone sem prova (canais separados)';
  END IF;
  -- dois clientes compatíveis na mesma loja: nenhum liga, a conta fica pendente
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_d1, 'prova-cad-dup-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_d1;
  IF pg_temp.ligado(v_cd1) IS NOT NULL OR pg_temp.ligado(v_cd2) IS NOT NULL THEN
    RAISE EXCEPTION 'dois clientes compatíveis na mesma loja não podem ser ligados';
  END IF;
  IF coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_d1 AND canal = 'email'), '')
     NOT LIKE 'ambiguo:%' THEN
    RAISE EXCEPTION 'cliente ambíguo deveria virar pendência com motivo ambiguo';
  END IF;
  -- a rotina tenta de novo sem gastar tentativa; a loja junta o duplicado e liga
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF (SELECT tentativas FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_d1 AND canal = 'email')
     IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'pendência ambígua não deveria gastar tentativa';
  END IF;
  UPDATE public.clients SET email = 'outro-' || v_tag || '@teste.invalid' WHERE id = v_cd2;
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_cd1) IS DISTINCT FROM v_d1
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_d1) THEN
    RAISE EXCEPTION 'resolvido o duplicado, a rotina deveria ligar e limpar a pendência ambígua';
  END IF;
  -- telefone de outra pessoa só no metadado não toma o cliente dela
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_user_meta_data, raw_app_meta_data)
  VALUES (gen_random_uuid(), 'prova-cad-fone-' || v_tag || '@teste.invalid', now(),
          jsonb_build_object('phone', '(11) 95555-4444'), '{"provider":"email"}')
  RETURNING id INTO v_falha;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_falha;
  IF pg_temp.ligado(v_cfone) IS NOT NULL THEN
    RAISE EXCEPTION 'telefone só no metadado não pode ligar o cliente de outra pessoa';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
              WHERE user_id IN (v_u1, v_u2, v_u3, v_u4, v_u5, v_g1, v_k1, v_falha)) THEN
    RAISE EXCEPTION 'ligação que deu certo (ou sem cliente a ligar) não deixa pendência';
  END IF;

  -- ── ficha criada DEPOIS da conta (gatilho zz_brizu_ficha_liga_conta) ─────
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.clients'::regclass AND tgname = 'zz_brizu_ficha_liga_conta'
                    AND tgenabled = 'O' AND (tgtype & 2) = 2)   -- BEFORE
     OR NOT EXISTS (SELECT 1 FROM pg_trigger
                     WHERE tgrelid = 'public.clients'::regclass AND tgname = 'clients_self_update_guard'
                       AND (tgtype & 2) = 2)
     OR 'zz_brizu_ficha_liga_conta' <= 'clients_self_update_guard' THEN
    RAISE EXCEPTION 'o gatilho da ficha deveria existir, ligado, BEFORE e depois de clients_self_update_guard';
  END IF;
  -- conta OAuth confirmada sem ficha; a ficha vem depois: liga
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_f1, 'prova-cad-f1-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  PERFORM pg_temp.sessao(v_f1);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F1', '11900000101', 'Prova-Cad-F1-' || v_tag || '@teste.invalid ', true)
  RETURNING id INTO v_cf1;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cf1) IS DISTINCT FROM v_f1 THEN
    RAISE EXCEPTION 'ficha criada depois de conta OAuth deveria ser ligada a ela';
  END IF;
  -- conta Google criada como o GoTrue grava no login OAuth (linha em
  -- auth.users com is_sso_user = false e a identidade em auth.identities):
  -- is_sso_user = true é só do SSO corporativo (SAML), não do OAuth, e a
  -- conta OAuth entra no filtro da ficha
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, is_sso_user, raw_app_meta_data, raw_user_meta_data)
  VALUES (v_oauth1, 'authenticated', 'authenticated', 'prova-cad-oauth1-' || v_tag || '@teste.invalid', now(), false,
          '{"provider":"google","providers":["google"]}',
          jsonb_build_object('sub', 'google-oauth1-' || v_tag, 'email', 'prova-cad-oauth1-' || v_tag || '@teste.invalid', 'email_verified', true));
  INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  VALUES ('google-oauth1-' || v_tag, v_oauth1,
          jsonb_build_object('sub', 'google-oauth1-' || v_tag, 'email', 'prova-cad-oauth1-' || v_tag || '@teste.invalid', 'email_verified', true),
          'google', now(), now(), now());
  IF (SELECT u.is_sso_user FROM auth.users AS u JOIN auth.identities AS i ON i.user_id = u.id AND i.provider = 'google'
       WHERE u.id = v_oauth1) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a conta OAuth (identidade google) deveria ter is_sso_user = false';
  END IF;
  PERFORM pg_temp.sessao(v_oauth1);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'OAUTH1', '11900000108', 'prova-cad-oauth1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_coauth1;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_coauth1) IS DISTINCT FROM v_oauth1 THEN
    RAISE EXCEPTION 'ficha do titular de conta OAuth gravada pelo GoTrue deveria ligar';
  END IF;
  -- conta de SSO corporativo (is_sso_user = true; pode repetir e-mail): não
  -- liga, mesmo com o provedor na lista
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, is_sso_user, raw_app_meta_data)
  VALUES (v_sso1, 'authenticated', 'authenticated', 'prova-cad-sso1-' || v_tag || '@teste.invalid', now(), true,
          '{"provider":"google","providers":["google"]}');
  PERFORM pg_temp.sessao(v_sso1);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'SSO1', '11900000109', 'prova-cad-sso1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_csso1;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_csso1) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha não pode ligar conta de SSO corporativo (is_sso_user = true)';
  END IF;
  -- conflito com conta SSO: a ficha tem o telefone do titular (provado por
  -- código) e o e-mail confirmado de OUTRA conta, de SSO. SSO nunca é alvo,
  -- mas é dona do canal: a ficha não liga, nem pelo gatilho nem por ligar_canal
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, is_sso_user, raw_app_meta_data)
  VALUES (v_sso2, 'authenticated', 'authenticated', 'prova-cad-sso2-' || v_tag || '@teste.invalid', now(), true,
          '{"provider":"sso:prova","providers":["sso:prova"]}');
  -- (o código é confirmado por UPDATE, como o Auth faz: a confirmação grava a
  -- prova de envio, 20261124002130)
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_tel2, '5511977770301', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_tel2;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  PERFORM pg_temp.sessao(v_tel2);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'CONF-SSO', '(11) 97777-0301', 'prova-cad-sso2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cconf;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cconf) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha com o e-mail de uma conta SSO não pode ser ligada ao dono do telefone pelo gatilho';
  END IF;
  PERFORM * FROM private.brizu_cadastro_ligar_canal(v_tel2, 'phone');
  IF pg_temp.ligado(v_cconf) IS NOT NULL THEN
    RAISE EXCEPTION 'ligar_canal não pode ligar a ficha cujo e-mail é de uma conta SSO';
  END IF;
  -- conta SSO cujo metadado diz google, com a ficha JÁ na loja: SSO nunca é
  -- alvo, nem no cadastro, nem pela ligação direta
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'SSO3', '11900000110', 'prova-cad-sso3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_csso3;
  INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, is_sso_user, raw_app_meta_data)
  VALUES (v_sso3, 'authenticated', 'authenticated', 'prova-cad-sso3-' || v_tag || '@teste.invalid', now(), true,
          '{"provider":"google","providers":["google"]}');
  IF pg_temp.ligado(v_csso3) IS NOT NULL THEN
    RAISE EXCEPTION 'cadastro de conta SSO (metadado google) não pode ligar a ficha já existente';
  END IF;
  PERFORM private.brizu_cadastro_ligar(v_sso3, 'email', true);
  PERFORM * FROM private.brizu_cadastro_ligar_canal(v_sso3, 'email');
  IF pg_temp.ligado(v_csso3) IS NOT NULL THEN
    RAISE EXCEPTION 'a ligação direta não pode ligar conta SSO';
  END IF;
  -- a decisão revalida a conta depois da trava: com um e-mail que a conta não
  -- tem mais (troca concorrente), não liga
  IF private.brizu_cadastro_ficha_decidir(v_loja, NULL, NULL, v_f1, 'email',
       'outro-' || v_tag || '@teste.invalid', NULL) IS DISTINCT FROM 'conta mudou' THEN
    RAISE EXCEPTION 'a decisão da ficha deveria revalidar a conta depois da trava';
  END IF;
  -- conta COM senha: a ficha criada depois NÃO liga
  INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_f2, 'prova-cad-f2-' || v_tag || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv', now(), now(), '{"provider":"email"}');
  PERFORM pg_temp.sessao(v_f2);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F2', '11900000102', 'prova-cad-f2-' || v_tag || '@teste.invalid', true)
  RETURNING id INTO v_cf2;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cf2) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha criada depois de conta com senha não pode ser ligada';
  END IF;
  -- duas fichas compatíveis na loja: nenhuma liga, a conta fica pendente
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_f3, 'prova-cad-f3-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F3a', '11900000103', 'prova-cad-f3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cf3a;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  PERFORM pg_temp.sessao(v_f3);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F3b', '11900000104', 'prova-cad-f3-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cf3b;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cf3a) IS NOT NULL OR pg_temp.ligado(v_cf3b) IS NOT NULL
     OR coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_f3), '') NOT LIKE 'ambiguo:%' THEN
    RAISE EXCEPTION 'duas fichas compatíveis na loja não podem ser ligadas e a conta deveria ficar pendente';
  END IF;
  -- troca de e-mail da ficha para o de uma conta sem senha: NÃO liga (o e-mail
  -- trocado perde a origem "informado pelo cliente", 20261124003143)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_f5, 'prova-cad-f5-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F5', '11900000105', 'antigo-f5-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cf5;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  PERFORM pg_temp.sessao(v_f5);
  UPDATE public.clients SET email = 'prova-cad-f5-' || v_tag || '@teste.invalid' WHERE id = v_cf5;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cf5) IS NOT NULL THEN
    RAISE EXCEPTION 'e-mail trocado na ficha não pode ligá-la a uma conta';
  END IF;
  -- conta sem ficha voltaria à fila do retroativo, conferido no fim
  DELETE FROM auth.users WHERE id = v_f5;
  -- conta por telefone (código, sem senha, Auth grava 55...): a ficha com o
  -- telefone nacional liga
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_f6, '5511977770031', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_f6;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  PERFORM pg_temp.sessao(v_f6);
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'F6', '(11) 97777-0031') RETURNING id INTO v_cf6;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cf6) IS DISTINCT FROM v_f6 THEN
    RAISE EXCEPTION 'ficha com o telefone de uma conta por código deveria ser ligada';
  END IF;
  -- decisão B: ficha com o e-mail de uma conta que provou o canal, gravada
  -- SEM sessão (agendamento público) ou pela EQUIPE (sessão de outra conta),
  -- não liga
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_h1, 'prova-cad-h1-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  -- a EQUIPE da loja (a dona, autenticada) grava a ficha de um cliente cujo
  -- e-mail é de uma conta que provou o canal: não liga, nem na gravação nem
  -- depois pela rotina (a pendência viva da conta é de ANTES da ficha). É a
  -- primeira ficha com esse e-mail na loja: só a guarda da sessão segura
  PERFORM pg_temp.sessao((SELECT s.owner_id FROM public.shops AS s WHERE s.id = v_loja));
  IF auth.uid() IS NULL OR auth.uid() = v_h1
     OR NOT public.is_shop_member(v_loja, auth.uid()) THEN
    RAISE EXCEPTION 'a sessão simulada deveria ser de um membro da loja, diferente do cliente';
  END IF;
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'H1b', '11900000302', 'prova-cad-h1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ch1b;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_ch1b) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha gravada pela equipe (membro logado) não pode ligar a conta do cliente';
  END IF;
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor, criado_em)
  VALUES (v_h1, 'email', 1, 'P0001: falha simulada', 'prova-cad-h1-' || v_tag || '@teste.invalid', now() - interval '1 hour');
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_ch1b) IS NOT NULL THEN
    RAISE EXCEPTION 'a rotina não pode ligar a ficha gravada pela equipe depois da prova';
  END IF;
  PERFORM pg_temp.sessao(NULL);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'H1a', '11900000301', 'prova-cad-h1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ch1a;
  IF pg_temp.ligado(v_ch1a) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha gravada sem sessão (anon) não pode ligar a conta de outra pessoa';
  END IF;
  -- a rotina (sem prova nova) só liga fichas criadas ATÉ a prova: a ficha
  -- antiga liga; a gravada depois, sem sessão, não
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_h2, 'prova-cad-h2-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  INSERT INTO public.clients (shop_id, name, phone, email, created_at, email_informado_pelo_cliente)
  VALUES (v_loja, 'H2velha', '11900000303', 'prova-cad-h2-' || v_tag || '@teste.invalid', now() - interval '2 hours', true)
  RETURNING id INTO v_ch2v;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor, criado_em)
  VALUES (v_h2, 'email', 1, 'P0001: falha simulada', 'prova-cad-h2-' || v_tag || '@teste.invalid', now() - interval '1 hour');
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'H2nova', '11900000304', 'prova-cad-h2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ch2n;
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_ch2v) IS DISTINCT FROM v_h2 OR pg_temp.ligado(v_ch2n) IS NOT NULL THEN
    RAISE EXCEPTION 'a rotina deveria ligar só a ficha criada até a prova (velha %, nova %)',
      pg_temp.ligado(v_ch2v), pg_temp.ligado(v_ch2n);
  END IF;
  -- identidade em conflito: ficha com o e-mail de A e o telefone de B (as duas
  -- confirmadas, sem senha) não liga a ninguém, nem pelo gatilho da ficha, nem
  -- por ligar_canal de A ou de B
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_k7a, 'prova-cad-k7a-' || v_tag || '@teste.invalid', now() - interval '1 minute', '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_k7a;
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_k7b, '5511977770071', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_k7b;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  PERFORM pg_temp.sessao(v_k7a);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'K7', '(11) 97777-0071', 'prova-cad-k7a-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ck7;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_ck7) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha com e-mail de uma conta e telefone de outra não pode ser ligada pelo gatilho';
  END IF;
  SELECT * INTO r FROM private.brizu_cadastro_ligar_canal(v_k7a, 'email');
  IF pg_temp.ligado(v_ck7) IS NOT NULL THEN
    RAISE EXCEPTION 'ligar_canal pelo e-mail não pode ligar a ficha cujo telefone é de outra conta';
  END IF;
  SELECT * INTO r FROM private.brizu_cadastro_ligar_canal(v_k7b, 'phone');
  IF pg_temp.ligado(v_ck7) IS NOT NULL THEN
    RAISE EXCEPTION 'ligar_canal pelo telefone não pode ligar a ficha cujo e-mail é de outra conta';
  END IF;
  -- e o mesmo quando o outro canal é de uma conta COM senha (outra dona de
  -- e-mail, para a ficha K7 não tornar o caso ambíguo)
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_k7d, 'prova-cad-k7d-' || v_tag || '@teste.invalid', now() - interval '1 minute', '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_k7d;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, encrypted_password, raw_app_meta_data)
  VALUES (v_k7c, '5511977770072', now(), 'hash-de-teste', '{"provider":"phone"}');
  PERFORM pg_temp.sessao(v_k7d);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'K7C', '(11) 97777-0072', 'prova-cad-k7d-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ck7c;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_ck7c) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha cujo telefone é de uma conta com senha não pode ser ligada à dona do e-mail';
  END IF;
  SELECT * INTO r FROM private.brizu_cadastro_ligar_canal(v_k7d, 'email');
  IF pg_temp.ligado(v_ck7c) IS NOT NULL THEN
    RAISE EXCEPTION 'ligar_canal não pode ligar a ficha cujo telefone é de uma conta com senha';
  END IF;
  -- conta "confirmada" pelo Auth sozinho (confirmação automática: nenhum
  -- *_sent_at), sem senha: a ficha com o e-mail dela NÃO liga (sem prova)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_a1, 'prova-cad-a1-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  PERFORM pg_temp.sessao(v_a1);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'A1', '11900000201', 'prova-cad-a1-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ca1;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_ca1) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha não pode ligar conta confirmada sem evidência de posse do canal';
  END IF;
  IF private.brizu_cadastro_ficha_decidir(v_loja, NULL, NULL, v_a1, 'email',
       'prova-cad-a1-' || v_tag || '@teste.invalid', NULL) IS DISTINCT FROM 'conta mudou' THEN
    RAISE EXCEPTION 'a decisão da ficha deveria recusar conta sem evidência de posse do canal';
  END IF;
  -- o mesmo pelo telefone: confirmado sem código enviado não liga a ficha
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_a4, '5511977770204', now(), '{"provider":"phone"}');
  PERFORM pg_temp.sessao(v_a4);
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'A4', '(11) 97777-0204') RETURNING id INTO v_ca4;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_ca4) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha não pode ligar conta de telefone confirmada sem código enviado';
  END IF;
  -- troca de e-mail em DUAS etapas (o e-mail muda ainda sem confirmação; a
  -- confirmação vem depois, com o carimbo de envio do e-mail antigo): não liga
  -- e o canal fica "requer prova nova"
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_b1, 'prova-cad-b1-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}');
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'B1', '11900000211', 'prova-cad-b1novo-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cb1;
  UPDATE auth.users SET email = 'prova-cad-b1novo-' || v_tag || '@teste.invalid' WHERE id = v_b1;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_b1;
  IF pg_temp.ligado(v_cb1) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_b1 AND canal = 'email' AND desistiu_em IS NOT NULL
                       AND ultimo_erro = 'requer prova nova: troca de e-mail') THEN
    RAISE EXCEPTION 'troca de e-mail em duas etapas não pode ligar pelo carimbo de envio antigo';
  END IF;
  -- o mesmo pelo telefone: número trocado antes da confirmação não liga
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_b2, '5511977770212', now(), '{"provider":"phone"}');
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'B2', '(11) 97777-0213') RETURNING id INTO v_cb2;
  UPDATE auth.users SET phone = '5511977770213' WHERE id = v_b2;
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_b2;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  IF pg_temp.ligado(v_cb2) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_b2 AND canal = 'phone' AND desistiu_em IS NOT NULL) THEN
    RAISE EXCEPTION 'troca de telefone em duas etapas não pode ligar pelo carimbo de envio antigo';
  END IF;
  -- pendência aberta numa conta SEM senha; a conta ganha senha antes da
  -- rotina: a rotina não liga e o canal passa a "requer prova nova"
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_a2, 'prova-cad-a2-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'A2', '11900000202', 'prova-cad-a2-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_ca2;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor)
  VALUES (v_a2, 'email', 1, '55P03: falha simulada', 'prova-cad-a2-' || v_tag || '@teste.invalid');
  UPDATE auth.users SET encrypted_password = 'hash-de-teste' WHERE id = v_a2;
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_ca2) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_a2 AND canal = 'email' AND desistiu_em IS NOT NULL
                       AND ultimo_erro LIKE 'requer prova nova: conta com senha%') THEN
    RAISE EXCEPTION 'conta que ganhou senha depois da pendência não pode ser ligada pela rotina';
  END IF;
  -- cadastro por telefone com código (confirmation_sent_at, sem e-mail, sem
  -- senha): a confirmação do SMS liga a ficha com o mesmo número
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_a3, '5511977770203', now(), '{"provider":"phone"}');
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'A3', '(11) 97777-0203') RETURNING id INTO v_ca3;
  IF pg_temp.ligado(v_ca3) IS NOT NULL THEN
    RAISE EXCEPTION 'telefone ainda não confirmado não pode ligar';
  END IF;
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_a3;
  RESET SESSION AUTHORIZATION;
  SET LOCAL ROLE postgres;
  IF pg_temp.ligado(v_ca3) IS DISTINCT FROM v_a3 THEN
    RAISE EXCEPTION 'a confirmação do SMS do cadastro por telefone deveria ligar a ficha';
  END IF;
  -- erro forçado na ligação: a ficha é gravada e a pendência fica registrada
  -- (a função é trocada SÓ nesta transação e devolvida)
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_f4, 'prova-cad-f4-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  v_def := pg_get_functiondef('private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)'::regprocedure);
  CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
    _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $f$ BEGIN RAISE EXCEPTION 'falha simulada da ficha'; END $f$;
  PERFORM pg_temp.sessao(v_f4);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'F4', '11900000106', 'prova-cad-f4-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cf4;
  PERFORM pg_temp.sessao(NULL);
  EXECUTE v_def;
  IF v_cf4 IS NULL OR pg_temp.ligado(v_cf4) IS NOT NULL
     OR coalesce((SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_f4), '')
        NOT LIKE 'P0001: falha simulada da ficha%' THEN
    RAISE EXCEPTION 'com erro na ligação, a ficha deveria ser gravada sem conta e a pendência registrada';
  END IF;
  -- a rotina liga depois
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_cf4) IS DISTINCT FROM v_f4 THEN
    RAISE EXCEPTION 'a rotina deveria ligar a ficha que falhou no gatilho';
  END IF;
  -- falha transitória (tempo de trava esgotado) no gatilho da ficha: a ficha é
  -- gravada e a pendência entra SEM gastar tentativa, como na rotina
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_ft, 'prova-cad-ft-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
    _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $f$ BEGIN RAISE EXCEPTION 'trava simulada da ficha' USING ERRCODE = '55P03'; END $f$;
  PERFORM pg_temp.sessao(v_ft);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'FT', '11900000107', 'prova-cad-ft-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cft;
  PERFORM pg_temp.sessao(NULL);
  EXECUTE v_def;
  SELECT * INTO r FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_ft;
  IF v_cft IS NULL OR pg_temp.ligado(v_cft) IS NOT NULL
     OR r.tentativas IS DISTINCT FROM 0 OR r.desistiu_em IS NOT NULL
     OR coalesce(r.ultimo_erro, '') NOT LIKE '55P03: trava simulada da ficha%' THEN
    RAISE EXCEPTION 'falha transitória no gatilho da ficha não deveria gastar tentativa: %', r;
  END IF;
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_cft) IS DISTINCT FROM v_ft THEN
    RAISE EXCEPTION 'a rotina deveria ligar a ficha que teve falha transitória no gatilho';
  END IF;

  -- ── retroativo ────────────────────────────────────────────────────────────
  SET LOCAL session_replication_role = replica;   -- contas "antigas", sem gatilho
  INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data, email_confirmed_at) VALUES
    (v_x1, 'prova-cad-x1-' || v_tag || '@teste.invalid', jsonb_build_object('full_name', 'Xis Um', 'role', 'super_admin'), '{"provider":"email"}', NULL),
    (v_x2, 'prova-cad-x2-' || v_tag || '@teste.invalid', '{}'::jsonb, '{"provider":"email"}', NULL),
    (v_x3, 'prova-cad-x3-' || v_tag || '@teste.invalid', jsonb_build_object('full_name', 'Nome Novo'), '{"provider":"email"}', NULL),
    (v_x4, 'prova-cad-x4-' || v_tag || '@teste.invalid', '{}'::jsonb, '{"provider":"email"}', now()),
    (v_x5, 'prova-cad-x5-' || v_tag || '@teste.invalid', '{}'::jsonb, '{"provider":"google"}', now());
  INSERT INTO auth.users (id, email, raw_app_meta_data, email_confirmed_at, encrypted_password)
  VALUES (v_x6, 'prova-cad-x6-' || v_tag || '@teste.invalid', '{"provider":"google"}', now(), 'hash-de-teste');
  INSERT INTO auth.users (id, email, raw_app_meta_data, email_confirmed_at, is_sso_user)
  VALUES (v_x7, 'prova-cad-x7-' || v_tag || '@teste.invalid', '{"provider":"google"}', now(), true);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'X7', '11900000111', 'prova-cad-x7-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cx7;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_x2, 'owner'), (v_x3, 'user');
  INSERT INTO public.profiles (id, full_name) VALUES (v_x3, 'Nome Antigo');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();

  SELECT * INTO r FROM private.brizu_cadastro_completar_contas();
  IF r.perfis_criados IS NULL OR r.perfis_criados < 4
     OR r.contas_com_papel IS NULL OR r.contas_com_papel < 3
     OR r.ligacoes_enfileiradas IS NULL OR r.ligacoes_enfileiradas < 1 THEN
    RAISE EXCEPTION 'o retroativo deveria criar perfis, papéis e enfileirar a ligação OAuth: %', r;
  END IF;
  -- o retroativo segura user_roles até o fim da transação: nenhuma concessão
  -- de papel corre no meio dele
  IF NOT EXISTS (SELECT 1 FROM pg_locks
                  WHERE pid = pg_backend_pid() AND relation = 'public.user_roles'::regclass
                    AND mode = 'ShareRowExclusiveLock' AND granted) THEN
    RAISE EXCEPTION 'o retroativo deveria travar user_roles (SHARE ROW EXCLUSIVE)';
  END IF;
  IF (SELECT full_name FROM public.profiles WHERE id = v_x1) IS DISTINCT FROM 'Xis Um'
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_x2)
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_x4) THEN
    RAISE EXCEPTION 'o retroativo deveria criar os perfis que faltam';
  END IF;
  IF (SELECT full_name FROM public.profiles WHERE id = v_x3) IS DISTINCT FROM 'Nome Antigo' THEN
    RAISE EXCEPTION 'o retroativo não pode alterar perfil existente';
  END IF;
  IF (SELECT string_agg(role::text, ',' ORDER BY role::text) FROM public.user_roles WHERE user_id = v_x1) IS DISTINCT FROM 'customer,user'
     OR (SELECT string_agg(role::text, ',' ORDER BY role::text) FROM public.user_roles WHERE user_id = v_x2) IS DISTINCT FROM 'owner'
     OR (SELECT string_agg(role::text, ',' ORDER BY role::text) FROM public.user_roles WHERE user_id = v_x3) IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'o retroativo dá user/customer só a quem não tem papel, sem tocar nos existentes nem promover';
  END IF;
  -- e-mail confirmado antigo não entra na fila nem é ligado; OAuth entra e a
  -- rotina liga
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x4)
     OR pg_temp.ligado(v_cx4) IS NOT NULL THEN
    RAISE EXCEPTION 'conta antiga de e-mail não pode ser enfileirada nem ligada pelo retroativo';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x5 AND canal = 'email')
     OR pg_temp.ligado(v_cx5) IS NOT NULL THEN
    RAISE EXCEPTION 'conta OAuth antiga deveria entrar na fila, sem ligar dentro da trava';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x6) THEN
    RAISE EXCEPTION 'conta OAuth antiga COM senha não pode entrar na fila (opção A: requer prova nova)';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x7) THEN
    RAISE EXCEPTION 'conta SSO antiga (metadado google) não pode entrar na fila do retroativo';
  END IF;
  -- mesmo enfileirada por fora, a rotina não liga conta SSO (só perde a pendência)
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor, criado_em)
  VALUES (v_x7, 'email', 1, 'P0001: semente', 'prova-cad-x7-' || v_tag || '@teste.invalid', now());
  v_txt := private.brizu_cadastro_religar_pendentes()::text;
  IF v_txt::integer < 1 OR pg_temp.ligado(v_cx5) IS DISTINCT FROM v_x5
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x5) THEN
    RAISE EXCEPTION 'a rotina deveria ligar a conta OAuth enfileirada e limpar a pendência (ligou %, cliente %)',
      v_txt, pg_temp.ligado(v_cx5);
  END IF;
  IF pg_temp.ligado(v_cx7) IS NOT NULL
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_x7) THEN
    RAISE EXCEPTION 'a rotina não pode ligar conta SSO (e a pendência dela deveria sair)';
  END IF;

  -- rodar de novo não faz nada
  SELECT * INTO r FROM private.brizu_cadastro_completar_contas();
  IF r.perfis_criados IS DISTINCT FROM 0 OR r.contas_com_papel IS DISTINCT FROM 0
     OR r.ligacoes_enfileiradas IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'o retroativo deveria ser idempotente: %', r;
  END IF;

  -- conciliação manual (roteiro do handoff), como postgres — o papel do editor
  -- SQL: conta antiga de e-mail conferida por alguém é ligada pela mesma regra
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'a conciliação manual roda como postgres (o roteiro diz isso)';
  END IF;
  SELECT * INTO r FROM private.brizu_cadastro_ligar_canal(v_x4, 'email');
  IF r.ligados IS DISTINCT FROM 1 OR pg_temp.ligado(v_cx4) IS DISTINCT FROM v_x4 THEN
    RAISE EXCEPTION 'a conciliação manual por ligar_canal deveria ligar o candidato conferido: %', r;
  END IF;

  -- ── falha na ligação: não derruba cadastro nem confirmação; fica pendente e
  -- a nova tentativa liga (a função é trocada SÓ nesta transação e devolvida)
  v_def := pg_get_functiondef('private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)'::regprocedure);
  CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
  RETURNS TABLE(ligados integer, lojas_ambiguas integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $f$ BEGIN RAISE EXCEPTION 'falha simulada da ligação'; END $f$;
  -- cadastro OAuth com a ligação falhando
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (gen_random_uuid(), 'prova-cad-falha-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}')
  RETURNING id INTO v_falha;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_falha)
     OR (SELECT count(*) FROM public.user_roles WHERE user_id = v_falha) <> 2 THEN
    RAISE EXCEPTION 'com a ligação falhando, o cadastro ainda deveria criar perfil e papéis';
  END IF;
  SELECT * INTO r FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha;
  IF r.tentativas IS DISTINCT FROM 1 OR r.canal IS DISTINCT FROM 'email'
     OR r.ultimo_erro NOT LIKE 'P0001: falha simulada%' THEN
    RAISE EXCEPTION 'a falha na ligação do cadastro deveria virar pendência (1 tentativa, canal, erro): %', r;
  END IF;
  -- confirmação com a ligação falhando também não dá erro e fica pendente
  INSERT INTO auth.users (id, email, confirmation_sent_at, raw_app_meta_data)
  VALUES (gen_random_uuid(), 'prova-cad-falha2-' || v_tag || '@teste.invalid', now(), '{"provider":"email"}')
  RETURNING id INTO v_falha2;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_falha2;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha2) THEN
    RAISE EXCEPTION 'a falha na ligação da confirmação deveria virar pendência';
  END IF;
  -- a rotina tenta de novo com a ligação ainda falhando: conta a tentativa
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF (SELECT tentativas FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'nova tentativa que falha deveria somar a tentativa na pendência';
  END IF;
  -- na 50ª falha a rotina desiste: marca desistiu_em e não tenta mais
  UPDATE private.brizu_cadastro_ligacao_pendente SET tentativas = 49 WHERE user_id = v_falha2;
  PERFORM private.brizu_cadastro_religar_pendentes();
  SELECT * INTO r FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha2;
  IF r.tentativas IS DISTINCT FROM 50 OR r.desistiu_em IS NULL THEN
    RAISE EXCEPTION 'na 50ª falha a pendência deveria ser marcada como desistida: %', r;
  END IF;
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF (SELECT tentativas FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha2) IS DISTINCT FROM 50 THEN
    RAISE EXCEPTION 'pendência desistida não deveria ser tentada de novo';
  END IF;
  -- nem uma chamada com prova nova (como a do gatilho de Auth) tenta a
  -- desistida: só a reabertura manual (se tentasse, o ultimo_erro mudaria)
  UPDATE private.brizu_cadastro_ligacao_pendente SET ultimo_erro = 'marcador-desistida' WHERE user_id = v_falha2;
  PERFORM private.brizu_cadastro_ligar(v_falha2, 'email', true);
  IF (SELECT tentativas FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha2) IS DISTINCT FROM 50
     OR (SELECT ultimo_erro FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha2) IS DISTINCT FROM 'marcador-desistida' THEN
    RAISE EXCEPTION 'evento de Auth não pode tentar uma pendência desistida';
  END IF;
  -- falha transitória (tempo de trava esgotado) fica pendente SEM gastar
  -- tentativa; depois a falha comum volta
  CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
  RETURNS TABLE(ligados integer, lojas_ambiguas integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $f$ BEGIN RAISE EXCEPTION 'trava simulada' USING ERRCODE = '55P03'; END $f$;
  v_txt := (SELECT tentativas FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha)::text;
  PERFORM private.brizu_cadastro_religar_pendentes();
  SELECT * INTO r FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha;
  IF v_txt IS NULL OR r.tentativas IS DISTINCT FROM v_txt::integer OR r.ultimo_erro NOT LIKE '55P03: trava simulada%' THEN
    RAISE EXCEPTION 'falha transitória não deveria gastar tentativa: %', r;
  END IF;
  CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
  RETURNS TABLE(ligados integer, lojas_ambiguas integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $f$ BEGIN RAISE EXCEPTION 'falha simulada da ligação'; END $f$;
  -- conta OAuth que fica pendente (falha) e depois troca de e-mail SEM prova:
  -- a pendência guarda o valor provado e não liga pelo valor novo
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data)
  VALUES (v_v1, 'prova-cad-v1-' || v_tag || '@teste.invalid', now(), '{"provider":"google"}');
  IF (SELECT valor FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_v1)
     IS DISTINCT FROM 'prova-cad-v1-' || v_tag || '@teste.invalid' THEN
    RAISE EXCEPTION 'a pendência deveria guardar o valor provado';
  END IF;
  -- a ligação volta a funcionar: a rotina liga e limpa a pendência
  EXECUTE v_def;
  -- (troca por um caminho que não passa pelo gatilho de Auth: a defesa é o
  -- valor guardado na pendência)
  SET LOCAL session_replication_role = replica;
  UPDATE auth.users SET email = 'prova-cad-v2-' || v_tag || '@teste.invalid' WHERE id = v_v1;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.carimbar_restantes();
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_cf) IS DISTINCT FROM v_falha
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha) THEN
    RAISE EXCEPTION 'quando a ligação volta, a rotina deveria ligar o cliente e limpar a pendência';
  END IF;
  IF pg_temp.ligado(v_cv2) IS NOT NULL
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_v1) THEN
    RAISE EXCEPTION 'e-mail trocado sem prova não pode ligar pela pendência antiga (que deveria cair)';
  END IF;
END;
$$;

-- anon não chama as funções (a chamada falha por permissão)
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM * FROM private.brizu_cadastro_completar_contas();
    RAISE EXCEPTION 'anon não pode executar o retroativo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;

ROLLBACK;
