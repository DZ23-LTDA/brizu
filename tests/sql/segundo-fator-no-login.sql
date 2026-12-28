-- Segundo fator cobrado no banco, em toda entrada (20261124003414).
--
-- Prova:
--   * o ATAQUE: com a senha de quem usa o autenticador ou o código por e-mail, a sessão não vale na API nem no gancho;
--   * cadastrar um autenticador direto no Auth não pula o código por e-mail, e ele cai quando a dona confirma;
--   * o código por e-mail nunca serve a quem usa o autenticador; erra 5 vezes, vence em 10 minutos e vale uma vez;
--   * tirar o segundo fator encerra as sessões que esperavam por ele;
--   * chave de acesso confirma só a própria sessão, e o registro morre com ela;
--   * quem não ativou nada, quem está no meio do cadastro e a sessão com o fator em dia não notam diferença;
--   * a última chave não sai de conta sem outro meio de entrar; ninguém além do servidor chama as funções.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.entra(_u uuid, _aal text DEFAULT 'aal1') RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal)
  VALUES (gen_random_uuid(), _u, now(), now(), _aal::auth.aal_level) RETURNING id;
$f$;
-- o que a API responde a esta sessão: 'passa' ou a mensagem do gancho
CREATE FUNCTION pg_temp.api(_u uuid, _sessao uuid) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := 'passa';
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _u, 'session_id', _sessao, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN PERFORM public.brizu_barrar_sessao_revogada(); EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.fator(_u uuid, _estado text) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  VALUES (gen_random_uuid(), _u, 'app-' || gen_random_uuid(), 'totp', _estado::auth.factor_status, now(), now(), 'x') RETURNING id;
$f$;
CREATE FUNCTION pg_temp.confere(_quando text, _tem text, _espera text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _tem IS DISTINCT FROM _espera THEN RAISE EXCEPTION '%: esperava %, veio %', _quando, _espera, _tem; END IF;
END $f$;

DO $$
DECLARE
  v_ana uuid := gen_random_uuid(); v_bia uuid := gen_random_uuid(); v_eva uuid := gen_random_uuid(); v_wa uuid := gen_random_uuid();
  v_h constant text := repeat('a', 64); v_outro constant text := repeat('b', 64);
  v_s uuid; v_t uuid; v_l uuid; v_f uuid; v_k1 uuid := gen_random_uuid(); v_k2 uuid := gen_random_uuid(); v_ok boolean; v_n int;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, encrypted_password, phone, phone_confirmed_at, created_at) VALUES
    (v_ana, 'ana-' || v_ana || '@teste.invalid', now(), 'x', NULL, NULL, now()),
    (v_bia, 'bia-' || v_bia || '@teste.invalid', now(), 'x', NULL, NULL, now()),
    (v_eva, 'eva-' || v_eva || '@teste.invalid', now(), '', NULL, NULL, now()),
    (v_wa, 'wa_5511973341400@dz23.local', now(), '', NULL, NULL, now());

  -- sem segundo fator: nada muda, nem com um cadastro pela metade
  v_s := pg_temp.entra(v_ana);
  PERFORM pg_temp.confere('conta sem fator', pg_temp.api(v_ana, v_s), 'passa');
  v_f := pg_temp.fator(v_ana, 'unverified');
  PERFORM pg_temp.confere('cadastro pela metade', pg_temp.api(v_ana, v_s), 'passa');

  -- ativou: a sessão que digitou o código vale, a que já estava aberta passa a dever o código
  v_t := pg_temp.entra(v_ana, 'aal2');
  UPDATE auth.mfa_factors SET status = 'verified' WHERE id = v_f;
  PERFORM pg_temp.confere('sessão com o autenticador', pg_temp.api(v_ana, v_t), 'passa');
  PERFORM pg_temp.confere('sessão só com a senha', pg_temp.api(v_ana, v_s), 'falta_segundo_fator');
  PERFORM pg_temp.confere('sessão inventada', pg_temp.api(v_ana, gen_random_uuid()), 'sessao_encerrada');
  PERFORM pg_temp.confere('sessão de outra conta', pg_temp.api(v_bia, v_t), 'sessao_encerrada');
  PERFORM pg_temp.confere('que fator', public.brizu_segundo_fator_da_conta(v_ana), 'aplicativo');

  -- o e-mail não é atalho para quem usa o aplicativo, nem com o registro gravado à força
  PERFORM pg_temp.confere('código por e-mail com aplicativo', public.brizu_pedir_codigo_do_segundo_fator(v_ana, v_s, v_h), 'nao_se_aplica');
  v_ok := private.brizu_gravar_confirmacao(v_ana, v_s, 'codigo_email');
  PERFORM pg_temp.confere('confirmação por e-mail com aplicativo', pg_temp.api(v_ana, v_s), 'falta_segundo_fator');

  -- chave de acesso: só a sessão dela, só da mesma conta
  v_l := pg_temp.entra(v_ana);
  v_ok := public.brizu_sessao_por_chave(v_bia, v_l);
  IF v_ok THEN RAISE EXCEPTION 'confirmou a sessão de outra conta'; END IF;
  v_ok := public.brizu_sessao_por_chave(v_ana, v_l);
  PERFORM pg_temp.confere('sessão aberta com a chave', pg_temp.api(v_ana, v_l), 'passa');
  PERFORM pg_temp.confere('a outra sessão', pg_temp.api(v_ana, v_s), 'falta_segundo_fator');
  UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = v_ana;
  PERFORM pg_temp.confere('conta bloqueada', pg_temp.api(v_ana, v_s), 'sessao_encerrada');
  UPDATE auth.users SET banned_until = NULL WHERE id = v_ana;

  -- tirou o autenticador: a sessão da senha não passa a valer, as outras continuam
  DELETE FROM auth.mfa_factors WHERE id = v_f;
  PERFORM pg_temp.confere('esperava o código', pg_temp.api(v_ana, v_s), 'sessao_encerrada');
  PERFORM pg_temp.confere('tinha o autenticador', pg_temp.api(v_ana, v_t), 'passa');
  PERFORM pg_temp.confere('tinha a chave', pg_temp.api(v_ana, v_l), 'passa');
  -- o registro morre com a sessão
  DELETE FROM auth.sessions WHERE id = v_l;
  PERFORM pg_temp.confere('sessão apagada', pg_temp.api(v_ana, v_l), 'sessao_encerrada');
  v_ok := public.brizu_sessao_por_chave(v_ana, v_l);
  IF v_ok THEN RAISE EXCEPTION 'confirmou sessão que não existe'; END IF;
  v_ok := public.brizu_sessao_por_chave(v_ana, v_t);
  SELECT count(*) INTO v_n FROM private.brizu_sessao_confirmada WHERE user_id = v_ana;
  PERFORM pg_temp.confere('sobras de sessões mortas', v_n::text, '1');

  -- código por e-mail: ligar
  v_s := pg_temp.entra(v_bia); v_t := pg_temp.entra(v_bia);
  PERFORM pg_temp.confere('pedido', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_s, v_h), 'enviar');
  PERFORM pg_temp.confere('segundo pedido', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_s, v_h), 'aguarde');
  PERFORM pg_temp.confere('sessão de outra conta', public.brizu_pedir_codigo_do_segundo_fator(v_ana, v_s, v_h), 'nao_se_aplica');
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_s, v_outro, true);
  IF v_ok THEN RAISE EXCEPTION 'aceitou código errado'; END IF;
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_t, v_h, true);
  IF v_ok THEN RAISE EXCEPTION 'o código de uma sessão serviu em outra'; END IF;
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_s, v_h, true);
  IF NOT v_ok THEN RAISE EXCEPTION 'recusou o código certo'; END IF;
  PERFORM pg_temp.confere('ligou', public.brizu_segundo_fator_da_conta(v_bia), 'email');
  PERFORM pg_temp.confere('quem ligou', pg_temp.api(v_bia, v_s), 'passa');
  PERFORM pg_temp.confere('a outra sessão aberta', pg_temp.api(v_bia, v_t), 'falta_segundo_fator');

  -- o ataque: só com a senha, cadastra um autenticador direto no Auth
  v_l := pg_temp.entra(v_bia, 'aal2');
  v_f := pg_temp.fator(v_bia, 'verified');
  PERFORM pg_temp.confere('autenticador do ladrão', pg_temp.api(v_bia, v_l), 'falta_segundo_fator');
  v_ok := public.brizu_desligar_codigo_por_email(v_bia, v_l);
  IF v_ok THEN RAISE EXCEPTION 'desligou sem ter passado pelo código'; END IF;
  -- 5 erros travam o código, mesmo com o certo na sexta
  PERFORM pg_temp.confere('pedido do ladrão', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_l, v_h), 'enviar');
  FOR v_n IN 1..5 LOOP v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_l, v_outro, false); END LOOP;
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_l, v_h, false);
  IF v_ok THEN RAISE EXCEPTION 'aceitou depois de 5 erros'; END IF;
  -- a dona entra e confirma: vence, depois vale, uma vez só, e o autenticador do ladrão cai
  PERFORM pg_temp.confere('pedido da dona', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_t, v_h), 'enviar');
  UPDATE private.brizu_codigo_do_segundo_fator SET criado_em = now() - interval '11 minutes' WHERE session_id = v_t;
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_t, v_h, false);
  IF v_ok THEN RAISE EXCEPTION 'aceitou código vencido'; END IF;
  PERFORM pg_temp.confere('novo pedido', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_t, v_h), 'enviar');
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_t, v_h, false);
  PERFORM pg_temp.confere('a dona', pg_temp.api(v_bia, v_t), 'passa');
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_t, v_h, false);
  IF v_ok THEN RAISE EXCEPTION 'o código valeu duas vezes'; END IF;
  IF EXISTS (SELECT 1 FROM auth.mfa_factors WHERE user_id = v_bia) THEN RAISE EXCEPTION 'o autenticador do ladrão ficou'; END IF;

  -- desligar: a sessão do ladrão é encerrada, as confirmadas ficam
  v_ok := public.brizu_desligar_codigo_por_email(v_bia, v_t);
  PERFORM pg_temp.confere('desligou', public.brizu_segundo_fator_da_conta(v_bia), 'nenhum');
  PERFORM pg_temp.confere('o ladrão', pg_temp.api(v_bia, v_l), 'sessao_encerrada');
  PERFORM pg_temp.confere('a dona, sem fator', pg_temp.api(v_bia, v_s), 'passa');
  -- código pedido para entrar não liga nada sozinho
  PERFORM pg_temp.confere('pedido', public.brizu_pedir_codigo_do_segundo_fator(v_bia, v_t, v_h), 'enviar');
  v_ok := public.brizu_conferir_codigo_do_segundo_fator(v_bia, v_t, v_h, false);
  PERFORM pg_temp.confere('não ligou', public.brizu_segundo_fator_da_conta(v_bia), 'nenhum');
  -- WhatsApp sem e-mail não tem para onde mandar
  PERFORM pg_temp.confere('conta de WhatsApp', public.brizu_pedir_codigo_do_segundo_fator(v_wa, pg_temp.entra(v_wa), v_h), 'nao_se_aplica');

  -- última chave: conta com e-mail e sem senha, Google nem número
  INSERT INTO public.user_passkeys (id, user_id, credential_id, public_key, counter) VALUES
    (v_k1, v_eva, 'cred-' || v_k1, 'x', 0), (v_k2, v_eva, 'cred-' || v_k2, 'x', 0);
  PERFORM pg_temp.confere('chave de outra conta', public.brizu_remover_chave(v_ana, v_k1, NULL), 'nao_encontrada');
  PERFORM pg_temp.confere('sobra outra chave', public.brizu_remover_chave(v_eva, v_k1, NULL), 'removida');
  PERFORM pg_temp.confere('a última', public.brizu_remover_chave(v_eva, v_k2, NULL), 'ultimo_meio');
  UPDATE auth.users SET encrypted_password = 'x', email_confirmed_at = NULL WHERE id = v_eva;
  PERFORM pg_temp.confere('senha sem e-mail confirmado', public.brizu_remover_chave(v_eva, v_k2, NULL), 'ultimo_meio');
  UPDATE auth.users SET encrypted_password = '', email_confirmed_at = now(), phone = '5511973341499', phone_confirmed_at = now() WHERE id = v_eva;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_eva, 'super_admin');
  PERFORM pg_temp.confere('número de quem tem papel', public.brizu_remover_chave(v_eva, v_k2, NULL), 'ultimo_meio');
  UPDATE auth.users SET encrypted_password = 'x' WHERE id = v_eva;
  PERFORM pg_temp.confere('com senha', public.brizu_remover_chave(v_eva, v_k2, NULL), 'removida');

  -- conta desarmada perde o segundo fator que outra pessoa ligou
  INSERT INTO private.brizu_segundo_fator_email (user_id) VALUES (v_ana);
  PERFORM private.brizu_cadastro_desarmar_conta(v_ana);
  PERFORM pg_temp.confere('desarmada', public.brizu_segundo_fator_da_conta(v_ana), 'nenhum');
END $$;

DO $$
DECLARE f regprocedure; p text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_sessao_por_chave(uuid,uuid)', 'public.brizu_segundo_fator_da_conta(uuid)',
    'public.brizu_pedir_codigo_do_segundo_fator(uuid,uuid,text)',
    'public.brizu_conferir_codigo_do_segundo_fator(uuid,uuid,text,boolean)',
    'public.brizu_desligar_codigo_por_email(uuid,uuid)', 'public.brizu_remover_chave(uuid,uuid,uuid)']::regprocedure[]
  LOOP
    FOREACH p IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(p, f, 'EXECUTE') THEN RAISE EXCEPTION '% executa %', p, f; END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN RAISE EXCEPTION 'o servidor não executa %', f; END IF;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(p, 'private.brizu_sessao_confirmada', 'SELECT, INSERT, UPDATE, DELETE')
       OR has_table_privilege(p, 'private.brizu_segundo_fator_email', 'SELECT, INSERT, UPDATE, DELETE')
       OR has_table_privilege(p, 'private.brizu_codigo_do_segundo_fator', 'SELECT, INSERT, UPDATE, DELETE') THEN
      RAISE EXCEPTION '% lê ou grava nas tabelas do segundo fator', p;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
