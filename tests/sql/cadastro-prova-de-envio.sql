-- Prova de envio tira a barreira de senha da ligação conta-cliente
-- (migração 20261124002130). O GoTrue grava senha aleatória nas contas de
-- código (/otp) e de link mágico; por isso a senha só barra quando NÃO há prova
-- de envio:
--   * conta com senha + código/link enviado e confirmado (envio antes da
--     confirmação) liga, grava a prova e a ficha criada depois pelo titular liga;
--   * conta com senha + confirmação automática (sem envio) não liga, nem pela
--     ficha; um reenvio DEPOIS da confirmação não vira prova;
--   * envio com carimbo posterior à confirmação não é prova;
--   * troca de telefone sem código não liga (a prova antiga não vale para o
--     número novo) e marca "requer prova nova";
--   * troca em duas etapas (número trocado depois do envio do cadastro) não liga;
--   * SSO corporativo nunca liga nem ganha prova;
--   * uma prova nova (código da troca) supera a marca "requer prova nova";
--   * o desarme é só do CADASTRO: a troca de telefone com código liga sem
--     mexer em senha, sessões, refresh tokens, MFA nem vínculos do titular;
--   * a rotina liga pendência de conta com senha que tem prova do valor atual;
--   * desarme que falha: a confirmação segue sem ligar e a PRÓPRIA rotina, com
--     a causa corrigida, refaz prova, desarme e ligação; se o valor mudou, a
--     pendência "desarme falhou" é apagada (não bloqueia o canal);
--   * provas retroativas: só contas sem senha, confirmadas depois do envio e
--     sem marca de troca (o que a 20261124002020 já ligava);
--   * ninguém além do dono executa as funções novas nem lê a tabela de provas.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.sessao(_uid uuid) RETURNS void LANGUAGE plpgsql AS
$s$ BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN '' ELSE json_build_object('sub', _uid, 'role', 'authenticated')::text END, true);
END $s$;
CREATE FUNCTION pg_temp.ligado(_cliente uuid) RETURNS uuid LANGUAGE sql AS
  'SELECT auth_user_id FROM public.clients WHERE id = _cliente';
CREATE FUNCTION pg_temp.prova(_uid uuid, _canal text) RETURNS text LANGUAGE sql AS
  'SELECT valor FROM private.brizu_cadastro_prova_canal WHERE user_id = _uid AND canal = _canal';

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_auto constant uuid := gen_random_uuid();   -- e-mail com senha, confirmação automática
  v_fone constant uuid := gen_random_uuid();   -- telefone com senha, código do cadastro
  v_sso constant uuid := gen_random_uuid();    -- SSO corporativo com link "enviado"
  v_duas constant uuid := gen_random_uuid();   -- troca em duas etapas, com senha
  v_ordem constant uuid := gen_random_uuid();  -- envio depois da confirmação
  v_marca constant uuid := gen_random_uuid();  -- marca "requer prova nova" superada pelo código
  v_rot constant uuid := gen_random_uuid();    -- rotina com prova do valor atual
  v_marca2 constant uuid := gen_random_uuid(); -- marca de troca depois de falha transitória
  v_reenvio constant uuid := gen_random_uuid(); -- sem senha, confirmação automática e reenvio
  v_cmarca2 uuid; v_creenvio uuid;
  v_email constant uuid := gen_random_uuid();    -- cadastro comum por e-mail com senha
  v_semprova constant uuid := gen_random_uuid(); -- pendência sem prova, sem senha
  v_cemail uuid; v_csemprova uuid;
  v_loja uuid; v_loja2 uuid;
  v_cauto uuid; v_cauto2 uuid; v_cauto3 uuid;
  v_cfone uuid; v_cfone2 uuid; v_cnovo uuid; v_cnovo2 uuid;
  v_csso uuid; v_cduas uuid; v_cordem uuid; v_cmarca uuid; v_crot uuid;
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_senha constant text := '$2a$10$abcdefghijklmnopqrstuv';
  v_sess_antes constant uuid := gen_random_uuid();
  v_sess_depois constant uuid := gen_random_uuid();
  v_sess_igual constant uuid := gen_random_uuid();
  v_sess_auto constant uuid := gen_random_uuid();
  v_fator constant uuid := gen_random_uuid();
  v_sess_troca constant uuid := gen_random_uuid();
  v_fator_troca constant uuid := gen_random_uuid();
  v_aviso1 boolean; v_aviso2 boolean; v_aviso3 boolean;
  r record;
BEGIN
  -- ── permissões ───────────────────────────────────────────────────────────
  IF has_function_privilege('anon', 'public.aviso_senha_redefinida(boolean)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.aviso_senha_redefinida(boolean)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.aviso_senha_redefinida(boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'o aviso de senha redefinida é só para authenticated';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('private.brizu_cadastro_registrar_prova(uuid,text,text)'),
      ('private.brizu_cadastro_desarmar_conta(uuid)'),
      ('private.brizu_cadastro_provar(uuid,text,text,boolean)'),
      ('private.brizu_cadastro_reprocessar_desarme()'),
      ('private.brizu_cadastro_religar_pendentes(integer)'),
      ('private.brizu_cadastro_provas_retroativas()'),
      ('private.brizu_cadastro_requer_prova_nova(uuid,text,text)'),
      ('private.brizu_cadastro_tem_prova(uuid,text,text)')) AS t(f) LOOP
    IF has_function_privilege('anon', r.f, 'EXECUTE') OR has_function_privilege('authenticated', r.f, 'EXECUTE')
       OR has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'ninguém além do dono executa %', r.f;
    END IF;
  END LOOP;
  IF has_table_privilege('anon', 'private.brizu_cadastro_prova_canal', 'SELECT')
     OR has_table_privilege('authenticated', 'private.brizu_cadastro_prova_canal', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_cadastro_prova_canal', 'SELECT') THEN
    RAISE EXCEPTION 'a tabela de provas não pode ser lida por anon, authenticated nem service_role';
  END IF;

  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-envio-dona-' || v_tag || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova envio', 'prova-envio-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova envio 2', 'prova-envio-2-' || v_tag) RETURNING id INTO v_loja2;

  -- ── conta com senha + confirmação automática: NÃO liga ───────────────────
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'AUTO', '11988881301', 'prova-envio-auto-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cauto;
  INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data)
  VALUES (v_auto, 'prova-envio-auto-' || v_tag || '@teste.invalid', v_senha, now(), '{"provider":"email"}');
  IF pg_temp.ligado(v_cauto) IS NOT NULL OR pg_temp.prova(v_auto, 'email') IS NOT NULL THEN
    RAISE EXCEPTION 'confirmação automática (sem envio) não é prova: não liga nem grava prova';
  END IF;
  -- e não desarma a conta: a senha e a sessão ficam (sem prova, nada muda)
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
  VALUES (v_sess_auto, v_auto, now() - interval '1 hour', now() - interval '1 hour');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_auto;
  IF (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_auto) = ''
     OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_sess_auto) THEN
    RAISE EXCEPTION 'sem prova de envio a conta não pode ser desarmada';
  END IF;
  PERFORM pg_temp.sessao(v_auto);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja2, 'AUTO2', '11988881302', 'prova-envio-auto-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cauto2;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cauto2) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha criada depois de conta com senha sem prova de envio não pode ligar';
  END IF;
  -- um reenvio DEPOIS da confirmação (o carimbo vem depois) também não é prova
  UPDATE auth.users SET confirmation_sent_at = now() + interval '1 second' WHERE id = v_auto;
  PERFORM pg_temp.sessao(v_auto);
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja2, 'AUTO3', '11988881303', 'prova-envio-auto-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cauto3;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cauto3) IS NOT NULL OR pg_temp.prova(v_auto, 'email') IS NOT NULL THEN
    RAISE EXCEPTION 'reenvio depois da confirmação automática não vira prova';
  END IF;

  -- ── conta com senha + código do cadastro confirmado: LIGA ────────────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'FONE', '(11) 98888-1311') RETURNING id INTO v_cfone;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_fone, '5511988881311', v_senha, now() - interval '1 minute', '{"provider":"phone"}');
  IF pg_temp.ligado(v_cfone) IS NOT NULL THEN
    RAISE EXCEPTION 'telefone ainda não confirmado não pode ligar';
  END IF;
  -- pré-sequestro: o que o atacante pode ter posto ANTES da confirmação — uma
  -- sessão (com refresh token), uma no MESMO instante da confirmação, um
  -- refresh token sem sessão, um fator MFA e uma identidade OAuth vinculada
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
  VALUES (v_sess_antes, v_fone, now() - interval '1 hour', now() - interval '1 hour'),
         (v_sess_igual, v_fone, now(), now());
  INSERT INTO auth.refresh_tokens (token, user_id, revoked, created_at, updated_at, session_id)
  VALUES ('prova-envio-antes-' || v_tag, v_fone::text, false, now() - interval '1 hour', now() - interval '1 hour', v_sess_antes),
         ('prova-envio-igual-' || v_tag, v_fone::text, false, now(), now(), v_sess_igual),
         ('prova-envio-orfao-' || v_tag, v_fone::text, false, now() - interval '1 hour', now() - interval '1 hour', NULL);
  -- fator de antes da 20261124003538, que hoje o banco recusaria
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  VALUES (v_fator, v_fone, 'prova-' || v_tag, 'totp', 'verified', now() - interval '1 hour', now() - interval '1 hour');
  SET LOCAL session_replication_role = origin;
  INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  VALUES ('google-' || v_tag, v_fone, jsonb_build_object('sub', 'google-' || v_tag), 'google', now() - interval '1 hour', now() - interval '1 hour'),
         (v_fone::text, v_fone, jsonb_build_object('sub', v_fone::text, 'phone', '5511988881311'), 'phone', now() - interval '1 hour', now() - interval '1 hour');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_fone;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cfone) IS DISTINCT FROM v_fone
     OR pg_temp.prova(v_fone, 'phone') IS DISTINCT FROM '11988881311'
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_fone) THEN
    RAISE EXCEPTION 'conta com senha e código do cadastro confirmado deveria ligar e gravar a prova';
  END IF;
  -- desarmada na mesma transação: sem senha, sem NADA do que existia antes
  -- (inclusive o carimbo igual ao da confirmação e o refresh token órfão),
  -- sem o fator MFA e sem a identidade Google; a de telefone (o canal) fica
  IF (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_fone) <> ''
     OR EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_fone)
     OR EXISTS (SELECT 1 FROM auth.refresh_tokens WHERE user_id = v_fone::text)
     OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE id = v_fator)
     OR EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_fone AND provider = 'google')
     OR NOT EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_fone AND provider = 'phone')
     OR (SELECT senha_redefinida_em FROM private.brizu_cadastro_prova_canal
          WHERE user_id = v_fone AND canal = 'phone') IS NULL THEN
    RAISE EXCEPTION 'a prova de envio deveria apagar a senha, as sessões, os tokens, o MFA e as identidades OAuth anteriores';
  END IF;
  -- a sessão que o /verify cria DEPOIS da confirmação não é tocada
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (v_sess_depois, v_fone, now(), now());
  IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_sess_depois) THEN
    RAISE EXCEPTION 'a sessão criada depois da confirmação deveria ficar';
  END IF;
  -- o aviso do app: LER não consome (leitura dupla do StrictMode); fechar marca
  PERFORM pg_temp.sessao(v_fone);
  SET LOCAL ROLE authenticated;
  v_aviso1 := public.aviso_senha_redefinida();
  v_aviso2 := public.aviso_senha_redefinida();
  PERFORM public.aviso_senha_redefinida(true);
  v_aviso3 := public.aviso_senha_redefinida();
  RESET ROLE;
  PERFORM pg_temp.sessao(NULL);
  IF v_aviso1 IS NOT TRUE OR v_aviso2 IS NOT TRUE OR v_aviso3 IS NOT FALSE THEN
    RAISE EXCEPTION 'o aviso deveria valer até ser fechado (veio %, %, %)', v_aviso1, v_aviso2, v_aviso3;
  END IF;
  -- outra pessoa logada não vê nem fecha o aviso desta conta
  PERFORM pg_temp.sessao(v_dona);
  SET LOCAL ROLE authenticated;
  v_aviso1 := public.aviso_senha_redefinida();
  RESET ROLE;
  PERFORM pg_temp.sessao(NULL);
  IF v_aviso1 IS NOT FALSE THEN
    RAISE EXCEPTION 'o aviso é só da própria conta';
  END IF;
  -- a ficha criada depois pelo titular, em outra loja, liga (prova do valor atual)
  PERFORM pg_temp.sessao(v_fone);
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja2, 'FONE2', '11988881311') RETURNING id INTO v_cfone2;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cfone2) IS DISTINCT FROM v_fone THEN
    RAISE EXCEPTION 'ficha do titular com o telefone provado deveria ligar, mesmo com senha';
  END IF;

  -- ── troca de telefone SEM código: NÃO liga ───────────────────────────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'NOVO', '11988881312') RETURNING id INTO v_cnovo;
  UPDATE auth.users SET phone = '5511988881312', phone_confirmed_at = now() WHERE id = v_fone;
  IF pg_temp.ligado(v_cnovo) IS NOT NULL
     OR pg_temp.prova(v_fone, 'phone') IS DISTINCT FROM '11988881311'
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_fone AND canal = 'phone' AND desistiu_em IS NOT NULL
                       AND ultimo_erro = 'requer prova nova: troca de telefone sem código') THEN
    RAISE EXCEPTION 'troca de telefone sem código não pode ligar nem provar o número novo';
  END IF;
  PERFORM pg_temp.sessao(v_fone);
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja2, 'NOVO2', '11988881312') RETURNING id INTO v_cnovo2;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_cnovo2) IS NOT NULL THEN
    RAISE EXCEPTION 'a prova do número antigo não vale para a ficha do número novo';
  END IF;

  -- ── a marca "requer prova nova" é superada pelo código da troca; a TROCA
  -- não desarma (decisão do orquestrador, rodada 4): senha, sessões, refresh
  -- tokens, MFA e vínculos do titular ficam ────────────────────────────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'MARCA', '11988881321') RETURNING id INTO v_cmarca;
  INSERT INTO auth.users (id, email, encrypted_password, raw_app_meta_data)
  VALUES (v_marca, 'prova-envio-marca-' || v_tag || '@teste.invalid', v_senha, '{"provider":"email"}');
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at)
  VALUES (v_sess_troca, v_marca, now() - interval '1 hour', now() - interval '1 hour');
  INSERT INTO auth.refresh_tokens (token, user_id, revoked, created_at, updated_at, session_id)
  VALUES ('prova-envio-troca-' || v_tag, v_marca::text, false, now() - interval '1 hour', now() - interval '1 hour', v_sess_troca);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  VALUES (v_fator_troca, v_marca, 'troca-' || v_tag, 'totp', 'verified', now() - interval '1 hour', now() - interval '1 hour');
  SET LOCAL session_replication_role = origin;
  INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  VALUES ('google-troca-' || v_tag, v_marca, jsonb_build_object('sub', 'google-troca-' || v_tag), 'google',
          now() - interval '1 hour', now() - interval '1 hour');
  -- com o segundo fator ligado, trocar o telefone pede a liberação deste número (20261124003572)
  PERFORM private.brizu_nova_liberacao(v_marca, v_sess_troca, 'telefone', '5511988881321', '2 minutes', false);
  PERFORM private.brizu_cadastro_requer_prova_nova(v_marca, 'phone', 'conta com senha');
  SET SESSION AUTHORIZATION supabase_auth_admin;  -- a troca com código vem do GoTrue (R43, 2440)
  UPDATE auth.users SET phone_change = '5511988881321', phone_change_sent_at = now() - interval '1 minute' WHERE id = v_marca;
  UPDATE auth.users SET phone = '5511988881321', phone_confirmed_at = now(), phone_change = '' WHERE id = v_marca;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cmarca) IS DISTINCT FROM v_marca
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_marca AND canal = 'phone') THEN
    RAISE EXCEPTION 'o código da troca é prova nova: deveria superar a marca e ligar';
  END IF;
  IF (SELECT encrypted_password FROM auth.users WHERE id = v_marca) IS DISTINCT FROM v_senha
     OR NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_sess_troca)
     OR NOT EXISTS (SELECT 1 FROM auth.refresh_tokens WHERE token = 'prova-envio-troca-' || v_tag)
     OR NOT EXISTS (SELECT 1 FROM auth.mfa_factors WHERE id = v_fator_troca)
     OR NOT EXISTS (SELECT 1 FROM auth.identities WHERE user_id = v_marca AND provider = 'google')
     OR (SELECT senha_redefinida_em FROM private.brizu_cadastro_prova_canal
          WHERE user_id = v_marca AND canal = 'phone') IS NOT NULL THEN
    RAISE EXCEPTION 'a troca com código não desarma: senha, sessão, refresh token, MFA e vínculo do titular ficam';
  END IF;

  -- ── troca em duas etapas (número trocado depois do envio): NÃO liga ──────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'DUAS', '11988881332') RETURNING id INTO v_cduas;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_duas, '5511988881331', v_senha, now() - interval '1 minute', '{"provider":"phone"}');
  UPDATE auth.users SET phone = '5511988881332' WHERE id = v_duas;
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_duas;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cduas) IS NOT NULL OR pg_temp.prova(v_duas, 'phone') IS NOT NULL THEN
    RAISE EXCEPTION 'o envio do cadastro foi para o número antigo: não prova o novo';
  END IF;

  -- ── a marca de troca resiste a uma falha transitória ─────────────────────
  -- (o handler de falha reescreve ultimo_erro; a marca fica na coluna própria)
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'MARCA2', '11988881372') RETURNING id INTO v_cmarca2;
  INSERT INTO auth.users (id, phone, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_marca2, '5511988881371', now() - interval '1 minute', '{"provider":"phone"}');
  UPDATE auth.users SET phone = '5511988881372' WHERE id = v_marca2;
  UPDATE private.brizu_cadastro_ligacao_pendente
     SET ultimo_erro = '55P03: falha simulada', tentativas = 1
   WHERE user_id = v_marca2 AND canal = 'phone';
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_marca2;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cmarca2) IS NOT NULL OR pg_temp.prova(v_marca2, 'phone') IS NOT NULL THEN
    RAISE EXCEPTION 'a marca de troca não pode se perder quando o texto do erro é reescrito';
  END IF;

  -- ── conta SEM senha, confirmação automática e reenvio depois: a ficha NÃO liga
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_reenvio, '5511988881381', now() - interval '1 hour', '{"provider":"phone"}');
  UPDATE auth.users SET confirmation_sent_at = now() WHERE id = v_reenvio;
  PERFORM pg_temp.sessao(v_reenvio);
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja2, 'REENVIO', '11988881381') RETURNING id INTO v_creenvio;
  PERFORM pg_temp.sessao(NULL);
  IF pg_temp.ligado(v_creenvio) IS NOT NULL OR pg_temp.prova(v_reenvio, 'phone') IS NOT NULL THEN
    RAISE EXCEPTION 'reenvio depois da confirmação automática não prova o canal, nem em conta sem senha';
  END IF;

  -- ── envio com carimbo DEPOIS da confirmação: NÃO é prova ─────────────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'ORDEM', '11988881341') RETURNING id INTO v_cordem;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_ordem, '5511988881341', v_senha, now(), '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() - interval '1 hour' WHERE id = v_ordem;
  RESET SESSION AUTHORIZATION;
  IF pg_temp.ligado(v_cordem) IS NOT NULL OR pg_temp.prova(v_ordem, 'phone') IS NOT NULL THEN
    RAISE EXCEPTION 'envio posterior à confirmação não pode contar como prova';
  END IF;

  -- ── SSO corporativo nunca liga nem ganha prova ───────────────────────────
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'SSO', '11988881351', 'prova-envio-sso-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_csso;
  INSERT INTO auth.users (id, email, is_sso_user, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_sso, 'prova-envio-sso-' || v_tag || '@teste.invalid', true, now() - interval '1 minute', '{"provider":"sso:prova"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_sso;
  IF pg_temp.ligado(v_csso) IS NOT NULL OR pg_temp.prova(v_sso, 'email') IS NOT NULL THEN
    RAISE EXCEPTION 'conta de SSO corporativo nunca liga nem ganha prova';
  END IF;

  -- ── cadastro comum por e-mail COM senha, confirmado pelo link ────────────
  -- (o custo aceito da mitigação: a senha escolhida também é apagada)
  INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente)
  VALUES (v_loja, 'EMAIL', '11988881401', 'prova-envio-email-' || v_tag || '@teste.invalid', true) RETURNING id INTO v_cemail;
  INSERT INTO auth.users (id, email, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_email, 'prova-envio-email-' || v_tag || '@teste.invalid', v_senha, now() - interval '1 minute', '{"provider":"email"}');
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = v_email;
  IF pg_temp.ligado(v_cemail) IS DISTINCT FROM v_email
     OR (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_email) <> ''
     OR (SELECT senha_redefinida_em FROM private.brizu_cadastro_prova_canal
          WHERE user_id = v_email AND canal = 'email') IS NULL THEN
    RAISE EXCEPTION 'e-mail com senha confirmado pelo link deveria ligar e desarmar a conta';
  END IF;

  -- ── a rotina NÃO liga pendência sem prova, nem em conta sem senha ────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'SEMPROVA', '11988881411') RETURNING id INTO v_csemprova;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, phone, phone_confirmed_at, raw_app_meta_data)
  VALUES (v_semprova, '5511988881411', now(), '{"provider":"phone"}');
  SET LOCAL session_replication_role = origin;
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor)
  VALUES (v_semprova, 'phone', 0, '55P03: pendência sem prova', '11988881411');
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_csemprova) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_semprova AND canal = 'phone' AND marca = 'sem prova gravada'
                       AND desistiu_em IS NOT NULL) THEN
    RAISE EXCEPTION 'a rotina não pode ligar pendência sem prova gravada, nem em conta sem senha';
  END IF;

  -- ── a rotina liga conta com senha que tem prova do valor atual ───────────
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'ROT', '11988881361') RETURNING id INTO v_crot;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, phone, encrypted_password, phone_confirmed_at, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_rot, '5511988881361', v_senha, now(), now() - interval '1 minute', '{"provider":"phone"}');
  SET LOCAL session_replication_role = origin;
  -- (a confirmação gravou a prova, mas a ligação caiu numa falha transitória)
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor) VALUES (v_rot, 'phone', '11988881361');
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, valor)
  VALUES (v_rot, 'phone', 0, '55P03: falha simulada', '11988881361');
  PERFORM private.brizu_cadastro_religar_pendentes();
  IF pg_temp.ligado(v_crot) IS DISTINCT FROM v_rot
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_rot) THEN
    RAISE EXCEPTION 'a rotina deveria ligar conta com senha que tem prova do valor atual';
  END IF;
END;
$$;

-- ── desarme que FALHA: a confirmação segue, nada liga (falha fechada); depois
-- de corrigida a causa, o reprocesso liga e desarma ────────────────────────
-- (a função é trocada só dentro desta transação, que é desfeita no fim, e a
-- definição verdadeira volta antes do reprocesso)
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_falha constant uuid := gen_random_uuid();
  v_mudou constant uuid := gen_random_uuid();
  v_senha2 constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_loja uuid; v_cfalha uuid; v_loja2 uuid; v_cdepois uuid; v_csenha uuid;
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_def text := pg_get_functiondef('private.brizu_cadastro_desarmar_conta(uuid)'::regprocedure);
  v_ligou integer;
BEGIN
  EXECUTE $f$CREATE OR REPLACE FUNCTION private.brizu_cadastro_desarmar_conta(_user_id uuid)
    RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
    AS $g$ BEGIN RAISE EXCEPTION 'falha simulada do desarme' USING ERRCODE = '42501'; END $g$ $f$;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-envio-dona2-' || v_tag || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Prova envio 3', 'prova-envio-3-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'FALHA', '11988881391') RETURNING id INTO v_cfalha;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_falha, '5511988881391', '$2a$10$abcdefghijklmnopqrstuv', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_falha;
  RESET SESSION AUTHORIZATION;
  IF (SELECT phone_confirmed_at FROM auth.users WHERE id = v_falha) IS NULL THEN
    RAISE EXCEPTION 'a falha do desarme não pode derrubar a confirmação';
  END IF;
  IF pg_temp.ligado(v_cfalha) IS NOT NULL
     OR pg_temp.prova(v_falha, 'phone') IS NOT NULL
     OR (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_falha) = ''
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_falha AND canal = 'phone' AND marca = 'desarme falhou'
                       AND desistiu_em IS NOT NULL AND valor = '11988881391') THEN
    RAISE EXCEPTION 'sem desarme, nada liga: a prova é desfeita e o canal fica requer prova nova (com o valor guardado)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                  WHERE user_id = v_falha AND desarme_falhou_em IS NOT NULL
                    AND senha_na_falha = md5('$2a$10$abcdefghijklmnopqrstuv')) THEN
    RAISE EXCEPTION 'a falha deveria guardar o instante e a marca da senha que havia';
  END IF;
  -- ficha do mesmo número criada DEPOIS da falha, noutra loja (o relógio da
  -- transação não anda: o carimbo do banco, que é o corte desde a
  -- 20261124002150, vai um minuto à frente)
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona2, 'prova-envio-dona4-' || v_tag || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona2, 'Prova envio 4', 'prova-envio-4-' || v_tag) RETURNING id INTO v_loja2;
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja2, 'DEPOIS', '11988881391') RETURNING id INTO v_cdepois;
  UPDATE private.brizu_ficha_criada SET criado_em = now() + interval '1 minute' WHERE client_id = v_cdepois;
  -- uma terceira conta cai na mesma falha e a senha muda antes do reprocesso
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'SENHA', '11988881396') RETURNING id INTO v_csenha;
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_senha2, '5511988881396', '$2a$10$abcdefghijklmnopqrstuv', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_senha2;
  RESET SESSION AUTHORIZATION;
  UPDATE auth.users SET encrypted_password = '$2a$10$zyxwvutsrqponmlkjihgfe' WHERE id = v_senha2;
  -- uma segunda conta cai na mesma falha e é apagada antes do reprocesso
  INSERT INTO auth.users (id, phone, encrypted_password, confirmation_sent_at, raw_app_meta_data)
  VALUES (v_mudou, '5511988881392', '$2a$10$abcdefghijklmnopqrstuv', now() - interval '1 minute', '{"provider":"phone"}');
  -- 20261124002930 (R43): a confirmação do cadastro por telefone vem do GoTrue
  SET SESSION AUTHORIZATION supabase_auth_admin;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = v_mudou;
  RESET SESSION AUTHORIZATION;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                  WHERE user_id = v_mudou AND marca = 'desarme falhou' AND valor = '11988881392') THEN
    RAISE EXCEPTION 'a segunda conta deveria cair em desarme falhou';
  END IF;
  -- conta apagada (soft delete; deleted_at não dispara o gatilho de confirmação)
  UPDATE auth.users SET deleted_at = now() WHERE id = v_mudou;
  -- corrigida a causa (a função verdadeira de volta), a PRÓPRIA rotina refaz
  -- prova, desarme e ligação (sem chamada manual)
  EXECUTE v_def;
  v_ligou := private.brizu_cadastro_religar_pendentes();
  IF v_ligou < 1 OR pg_temp.ligado(v_cfalha) IS DISTINCT FROM v_falha
     OR (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_falha) <> ''
     OR pg_temp.prova(v_falha, 'phone') IS DISTINCT FROM '11988881391'
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_falha) THEN
    RAISE EXCEPTION 'a rotina deveria gravar a prova, desarmar e ligar (ligou %)', v_ligou;
  END IF;
  -- a ficha criada depois da falha não é ligada pelo reprocesso
  IF pg_temp.ligado(v_cdepois) IS NOT NULL THEN
    RAISE EXCEPTION 'o reprocesso só liga fichas que já existiam no instante da falha';
  END IF;
  -- a senha mudou depois da falha: não é apagada, nada liga, sai do reprocesso
  IF (SELECT encrypted_password FROM auth.users WHERE id = v_senha2) IS DISTINCT FROM '$2a$10$zyxwvutsrqponmlkjihgfe'
     OR pg_temp.ligado(v_csenha) IS NOT NULL
     OR pg_temp.prova(v_senha2, 'phone') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                     WHERE user_id = v_senha2 AND marca = 'senha mudou depois da falha do desarme'
                       AND desistiu_em IS NOT NULL) THEN
    RAISE EXCEPTION 'senha trocada depois da falha não pode ser apagada pelo reprocesso nem ligar';
  END IF;
  -- o valor deixou de ser o atual: a prova antiga não vale, nada liga e a pendência some
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_mudou)
     OR pg_temp.prova(v_mudou, 'phone') IS NOT NULL
     OR (SELECT coalesce(encrypted_password, '') FROM auth.users WHERE id = v_mudou) = '' THEN
    RAISE EXCEPTION 'pendência de valor que mudou deveria ser apagada sem prova nem desarme';
  END IF;
END;
$$;

-- ── provas retroativas (confirmações de antes da migração) ─────────────────
DO $$
DECLARE
  v_ok_email constant uuid := gen_random_uuid();   -- sem senha, link confirmado: ganha
  v_ok_fone constant uuid := gen_random_uuid();    -- sem senha, código do cadastro: ganha
  v_senha constant uuid := gen_random_uuid();      -- com senha: não ganha
  v_auto constant uuid := gen_random_uuid();       -- confirmação automática: não ganha
  v_depois constant uuid := gen_random_uuid();     -- envio depois da confirmação: não ganha
  v_troca constant uuid := gen_random_uuid();      -- marca de troca: não ganha
  v_sso constant uuid := gen_random_uuid();        -- SSO: não ganha
  v_trocou constant uuid := gen_random_uuid();     -- troca de e-mail registrada: não ganha
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_n integer;
BEGIN
  -- contas já confirmadas, inseridas assim (o gatilho de confirmação é do
  -- UPDATE): é o estado de quem confirmou antes da migração
  INSERT INTO auth.users (id, email, confirmation_sent_at, email_confirmed_at) VALUES
    (v_ok_email, 'retro-ok-' || v_tag || '@teste.invalid', now() - interval '2 days', now() - interval '1 day');
  INSERT INTO auth.users (id, phone, confirmation_sent_at, phone_confirmed_at) VALUES
    (v_ok_fone, '5511988881394', now() - interval '2 days', now() - interval '1 day');
  INSERT INTO auth.users (id, email, encrypted_password, confirmation_sent_at, email_confirmed_at) VALUES
    (v_senha, 'retro-senha-' || v_tag || '@teste.invalid', '$2a$10$abcdefghijklmnopqrstuv',
     now() - interval '2 days', now() - interval '1 day');
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_auto, 'retro-auto-' || v_tag || '@teste.invalid', now() - interval '1 day');
  INSERT INTO auth.users (id, email, confirmation_sent_at, email_confirmed_at) VALUES
    (v_depois, 'retro-depois-' || v_tag || '@teste.invalid', now() - interval '1 hour', now() - interval '1 day');
  INSERT INTO auth.users (id, phone, confirmation_sent_at, phone_confirmed_at) VALUES
    (v_troca, '5511988881395', now() - interval '2 days', now() - interval '1 day');
  INSERT INTO auth.users (id, email, confirmation_sent_at, email_confirmed_at, is_sso_user) VALUES
    (v_sso, 'retro-sso-' || v_tag || '@teste.invalid', now() - interval '2 days', now() - interval '1 day', true);
  INSERT INTO auth.users (id, email, confirmation_sent_at, email_confirmed_at, email_change_sent_at) VALUES
    (v_trocou, 'retro-trocou-' || v_tag || '@teste.invalid', now() - interval '2 days', now() - interval '1 day',
     now() - interval '36 hours');
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, tentativas, ultimo_erro, desistiu_em, marca)
  VALUES (v_troca, 'phone', 0, 'requer prova nova: troca de telefone sem código', now(), 'troca de telefone sem código');

  v_n := private.brizu_cadastro_provas_retroativas();
  IF v_n < 2
     OR pg_temp.prova(v_ok_email, 'email') IS DISTINCT FROM 'retro-ok-' || v_tag || '@teste.invalid'
     OR pg_temp.prova(v_ok_fone, 'phone') IS DISTINCT FROM '11988881394' THEN
    RAISE EXCEPTION 'contas sem senha confirmadas depois do envio deveriam ganhar a prova (gravou %)', v_n;
  END IF;
  IF pg_temp.prova(v_senha, 'email') IS NOT NULL OR pg_temp.prova(v_auto, 'email') IS NOT NULL
     OR pg_temp.prova(v_depois, 'email') IS NOT NULL OR pg_temp.prova(v_troca, 'phone') IS NOT NULL
     OR pg_temp.prova(v_sso, 'email') IS NOT NULL OR pg_temp.prova(v_trocou, 'email') IS NOT NULL THEN
    RAISE EXCEPTION 'com senha, confirmação automática, envio depois, marca ou registro de troca, ou SSO não ganham prova retroativa';
  END IF;
  -- rodar de novo não duplica nem muda nada
  IF private.brizu_cadastro_provas_retroativas() <> 0 THEN
    RAISE EXCEPTION 'as provas retroativas deveriam ser idempotentes';
  END IF;
END;
$$;

ROLLBACK;
