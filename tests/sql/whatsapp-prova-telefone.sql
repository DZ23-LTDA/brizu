-- O código do WhatsApp prova o telefone (migração 20261124002870, R48):
--   * só a conta wa_<fone>@dz23.local, e só o service_role;
--   * grava telefone confirmado + prova de origem 'whatsapp' e liga a ficha;
--   * ficha sem atividade há mais de 90 dias NÃO liga sozinha (número
--     reciclado), nem pela rotina; a regra não vale para prova por SMS;
--   * conta registrada antes por outra pessoa é desarmada antes da sessão;
--   * número preso em conta não confirmada é liberado; confirmado em outra
--     conta não é tomado;
--   * a segunda entrada não derruba as sessões.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

CREATE FUNCTION pg_temp.ligado(_cliente uuid) RETURNS uuid LANGUAGE sql AS
  'SELECT auth_user_id FROM public.clients WHERE id = _cliente';
CREATE FUNCTION pg_temp.origem(_uid uuid) RETURNS text LANGUAGE sql AS
  'SELECT origem FROM private.brizu_cadastro_prova_canal WHERE user_id = _uid AND canal = ''phone''';
CREATE FUNCTION pg_temp.conta(_fone text, _senha text DEFAULT '') RETURNS uuid LANGUAGE sql AS
$s$ INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at)
    VALUES (gen_random_uuid(), 'wa_' || _fone || '@dz23.local', _senha, now()) RETURNING id $s$;
CREATE FUNCTION pg_temp.ficha(_loja uuid, _fone text, _idade interval DEFAULT '0') RETURNS uuid LANGUAGE plpgsql AS
$s$ DECLARE v uuid; BEGIN
  INSERT INTO public.clients (shop_id, name, phone) VALUES (_loja, 'F ' || _fone, _fone) RETURNING id INTO v;
  UPDATE private.brizu_ficha_criada SET criado_em = now() - _idade WHERE client_id = v;
  UPDATE public.clients SET created_at = now() - _idade WHERE id = v;
  RETURN v;
END $s$;

DO $$
DECLARE
  v_prof uuid; v_serv uuid;
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_loja3 uuid;
  v_novo uuid; v_cnovo uuid; v_cvelha uuid; v_cvisita uuid;
  v_at uuid; v_preso uuid := gen_random_uuid(); v_outro uuid := gen_random_uuid();
  v_intruso constant uuid := gen_random_uuid();
  v_excluida constant uuid := gen_random_uuid();
  v_w uuid; v_csms uuid; v_sms uuid := gen_random_uuid();
  v_tag constant text := replace(gen_random_uuid()::text, '-', '');
  v_senha constant text := '$2a$10$abcdefghijklmnopqrstuv';
  v_sessao constant uuid := gen_random_uuid();
  v_r text;
  f text := 'public.brizu_confirmar_telefone_whatsapp(uuid,text)';
BEGIN
  IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'a confirmação por WhatsApp é só do service_role';
  END IF;

  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'r48-dona-' || v_tag || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_dona, 'R48', 'r48-' || v_tag) RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_dona, 'R48b', 'r48b-' || v_tag) RETURNING id INTO v_loja2;
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES (ARRAY['barbearia'], v_dona, 'R48c', 'r48c-' || v_tag) RETURNING id INTO v_loja3;

  -- ficha recente liga; a de 13 meses sem visita não; a antiga sem intervalo de mais de 90 dias liga (20261124003378)
  v_cnovo := pg_temp.ficha(v_loja, '11977770001');
  v_cvelha := pg_temp.ficha(v_loja2, '11977770001', '13 months');
  v_cvisita := pg_temp.ficha(v_loja3, '11977770001', '150 days');
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja3, 'Pro') RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja3, 'Corte', 50, 30) RETURNING id INTO v_serv;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, created_at)
  VALUES (v_loja3, v_prof, v_serv, v_cvisita, now() - interval '70 days', now() - interval '69 days 23 hours', 'completed', 50, now() - interval '75 days');
  SET LOCAL session_replication_role = origin;
  v_novo := pg_temp.conta('5511977770001');
  v_r := public.brizu_confirmar_telefone_whatsapp(v_novo, '5511977770001');
  IF v_r <> 'confirmado' THEN RAISE EXCEPTION 'esperava confirmado, veio %', v_r; END IF;
  IF (SELECT phone FROM auth.users WHERE id = v_novo) <> '5511977770001'
     OR (SELECT phone_confirmed_at FROM auth.users WHERE id = v_novo) IS NULL
     OR pg_temp.origem(v_novo) IS DISTINCT FROM 'whatsapp' THEN
    RAISE EXCEPTION 'o telefone deveria ficar confirmado com prova de origem whatsapp';
  END IF;
  IF pg_temp.ligado(v_cnovo) IS DISTINCT FROM v_novo OR pg_temp.ligado(v_cvisita) IS DISTINCT FROM v_novo THEN
    RAISE EXCEPTION 'ficha recente e ficha com visita recente deveriam ligar';
  END IF;
  IF pg_temp.ligado(v_cvelha) IS NOT NULL THEN
    RAISE EXCEPTION 'ficha sem atividade há 13 meses não pode ligar sozinha';
  END IF;
  PERFORM private.brizu_cadastro_ligar(v_novo, 'phone', true);
  IF pg_temp.ligado(v_cvelha) IS NOT NULL THEN
    RAISE EXCEPTION 'a rotina não pode ligar a ficha parada';
  END IF;
  -- o que o aceite de marketing (F27-8) exige do telefone da conta
  IF NOT private.brizu_cadastro_tem_prova(v_novo, 'phone', '11977770001')
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal
                  WHERE user_id = v_novo AND senha_redefinida_em IS NOT NULL AND aviso_visto_em IS NULL) THEN
    RAISE EXCEPTION 'a prova deveria valer e sem aviso de senha apagada';
  END IF;

  -- segunda entrada: sem derrubar sessões nem mexer na senha
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (v_sessao, v_novo, now(), now());
  UPDATE auth.users SET encrypted_password = v_senha WHERE id = v_novo;
  IF public.brizu_confirmar_telefone_whatsapp(v_novo, '5511977770001') <> 'confirmado' THEN
    RAISE EXCEPTION 'a segunda entrada deveria confirmar';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_sessao)
     OR (SELECT encrypted_password FROM auth.users WHERE id = v_novo) <> v_senha THEN
    RAISE EXCEPTION 'a segunda entrada não desarma a conta';
  END IF;

  -- conta registrada antes por outra pessoa: senha e sessões caem na 1ª prova
  v_at := pg_temp.conta('5511977770002', v_senha);
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES (gen_random_uuid(), v_at, now(), now());
  PERFORM public.brizu_confirmar_telefone_whatsapp(v_at, '5511977770002');
  IF (SELECT encrypted_password FROM auth.users WHERE id = v_at) <> ''
     OR EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = v_at) THEN
    RAISE EXCEPTION 'a 1ª prova deveria apagar a senha e as sessões anteriores';
  END IF;

  -- número preso em conta NÃO confirmada: liberado
  INSERT INTO auth.users (id, phone, encrypted_password) VALUES (v_preso, '5511977770003', v_senha);
  v_w := pg_temp.conta('5511977770003');
  v_r := public.brizu_confirmar_telefone_whatsapp(v_w, '5511977770003');
  IF v_r <> 'confirmado'
     OR (SELECT phone FROM auth.users WHERE id = v_preso) IS NOT NULL
     OR (SELECT phone FROM auth.users WHERE id = v_w) <> '5511977770003' THEN
    RAISE EXCEPTION 'o número preso em conta não confirmada deveria passar para quem provou';
  END IF;

  -- número confirmado em OUTRA conta: não toma, não liga
  INSERT INTO auth.users (id, phone, phone_confirmed_at) VALUES (v_outro, '5511977770004', now());
  v_csms := pg_temp.ficha(v_loja, '11977770004');
  v_w := pg_temp.conta('5511977770004');
  v_r := public.brizu_confirmar_telefone_whatsapp(v_w, '5511977770004');
  IF v_r <> 'numero_de_outra_conta'
     OR (SELECT phone FROM auth.users WHERE id = v_outro) <> '5511977770004'
     OR (SELECT phone FROM auth.users WHERE id = v_w) IS NOT NULL
     OR pg_temp.origem(v_w) IS NOT NULL OR pg_temp.ligado(v_csms) IS NOT NULL THEN
    RAISE EXCEPTION 'número confirmado em outra conta não pode ser tomado';
  END IF;

  -- número que ficou numa conta EXCLUÍDA passa para quem provou
  INSERT INTO auth.users (id, phone, phone_confirmed_at, deleted_at)
  VALUES (v_excluida, '5511977770008', now(), now());
  v_w := pg_temp.conta('5511977770008');
  v_r := public.brizu_confirmar_telefone_whatsapp(v_w, '5511977770008');
  IF v_r <> 'confirmado' OR (SELECT phone FROM auth.users WHERE id = v_w) <> '5511977770008' THEN
    RAISE EXCEPTION 'número de conta excluída deveria passar para quem provou, veio %', v_r;
  END IF;

  -- registrada por outra pessoa (e-mail nunca confirmado) com o número já de
  -- outra conta: entra sem prova, mas a senha cai do mesmo jeito
  INSERT INTO auth.users (id, email, encrypted_password)
  VALUES (v_intruso, 'wa_5511977770007@dz23.local', v_senha);
  INSERT INTO auth.users (id, phone, phone_confirmed_at) VALUES (gen_random_uuid(), '5511977770007', now());
  v_r := public.brizu_confirmar_telefone_whatsapp(v_intruso, '5511977770007');
  IF v_r <> 'numero_de_outra_conta' OR (SELECT encrypted_password FROM auth.users WHERE id = v_intruso) <> '' THEN
    RAISE EXCEPTION 'conta registrada por outra pessoa deveria ser desarmada também neste caminho';
  END IF;

  -- só a identidade wa_<fone> daquele número
  BEGIN
    PERFORM public.brizu_confirmar_telefone_whatsapp(v_dona, '5511977770005');
    RAISE EXCEPTION 'conta que não é do WhatsApp foi aceita';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_confirmar_telefone_whatsapp(v_at, '5511977770005');
    RAISE EXCEPTION 'número diferente do da identidade foi aceito';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- a regra da ficha parada vale também para a prova por SMS (20261124002930,
  -- decisão Q3 do orquestrador): ficha parada há 13 meses não liga sozinha
  INSERT INTO auth.users (id, phone, phone_confirmed_at) VALUES (v_sms, '5511977770006', now());
  v_csms := pg_temp.ficha(v_loja2, '11977770006', '13 months');
  PERFORM private.brizu_cadastro_registrar_prova(v_sms, 'phone', '11977770006');
  PERFORM private.brizu_cadastro_ligar(v_sms, 'phone', true);
  IF pg_temp.origem(v_sms) IS DISTINCT FROM 'auth' OR pg_temp.ligado(v_csms) IS NOT NULL THEN
    RAISE EXCEPTION 'a prova por SMS não pode ligar sozinha a ficha parada há 13 meses';
  END IF;
  -- uma prova nova pelo Auth supera a origem whatsapp
  PERFORM private.brizu_cadastro_registrar_prova(v_novo, 'phone', '11977770001');
  IF pg_temp.origem(v_novo) IS DISTINCT FROM 'auth' THEN
    RAISE EXCEPTION 'a prova pelo Auth deveria regravar a origem';
  END IF;
END;
$$;

ROLLBACK;
