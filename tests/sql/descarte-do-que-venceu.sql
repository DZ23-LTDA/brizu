-- R64 (migração 20261124003382): o dado pessoal que perdeu a finalidade sai sozinho.
--   * o descarte apaga só o vencido; o que ainda vale fica;
--   * uma tabela que falha não para as outras e a falha fica na auditoria, uma vez por dia;
--   * sair apaga o aparelho; excluir a conta leva aparelhos, desafios, cópia do telefone,
--     a conta nos registros de erro e o nome da avaliação, também pelo serviço de Auth;
--   * anonimizar a ficha tira o nome só da avaliação daquele estabelecimento;
--   * demo_requests não aceita gravação pela API;
--   * apagar da newsletter: só super_admin, conta antes, zero quando não acha.
-- Roda como supabase_admin, numa transação, e DESFAZ tudo (ROLLBACK):
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
CREATE FUNCTION pg_temp.id(_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $f$
  SELECT ('00000000-0000-4000-8000-00000338' || lpad(_n::text, 4, '0'))::uuid
$f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  (pg_temp.id(1), 'dona-3382@teste.invalid'), (pg_temp.id(2), 'cliente-3382@teste.invalid'),
  (pg_temp.id(3), 'outra-3382@teste.invalid'), (pg_temp.id(4), 'super-3382@teste.invalid');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id(4), 'super_admin');
INSERT INTO public.shops (id, owner_id, name, slug) VALUES
  (pg_temp.id(10), pg_temp.id(1), 'Prova 3382 A', 'prova-3382-a'),
  (pg_temp.id(11), pg_temp.id(1), 'Prova 3382 B', 'prova-3382-b');
INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES
  (pg_temp.id(20), pg_temp.id(10), 'Maria Teste', '61981110020', pg_temp.id(2)),
  (pg_temp.id(21), pg_temp.id(10), 'Joana Teste', '61981110021', pg_temp.id(3));
INSERT INTO public.shop_reviews (id, shop_id, user_id, author_name, rating, comment) VALUES
  (pg_temp.id(30), pg_temp.id(10), pg_temp.id(2), 'Maria Teste', 5, 'Gostei'),
  (pg_temp.id(31), pg_temp.id(11), pg_temp.id(2), 'Maria Teste', 4, 'Bom'),
  (pg_temp.id(32), pg_temp.id(10), pg_temp.id(3), 'Joana Teste', 3, 'Ok');
SET LOCAL session_replication_role = origin;

-- 1. o descarte: o vencido sai, o que vale fica ---------------------------------------
INSERT INTO public.wa_otp_codes (id, phone, code_hash, expires_at) VALUES
  (pg_temp.id(40), '61981110040', 'x', now() - interval '61 minutes'),
  (pg_temp.id(41), '61981110041', 'x', now() - interval '20 minutes'),
  (pg_temp.id(42), '61981110042', 'x', now() + interval '5 minutes');
INSERT INTO public.passkey_challenges (id, challenge, email, kind, expires_at) VALUES
  (pg_temp.id(43), 'velho', 'cliente-3382@teste.invalid', 'authenticate', now() - interval '61 minutes'),
  (pg_temp.id(44), 'novo', 'Cliente-3382@teste.invalid', 'authenticate', now() + interval '5 minutes');
INSERT INTO public.device_tokens (id, tenant_id, user_id, token, platform, is_active) VALUES
  (pg_temp.id(45), pg_temp.id(10), pg_temp.id(2), 'aparelho-velho', 'android', false),
  (pg_temp.id(46), pg_temp.id(10), pg_temp.id(2), 'aparelho-ativo', 'android', true),
  (pg_temp.id(47), pg_temp.id(10), pg_temp.id(3), 'aparelho-outra', 'android', true);
INSERT INTO public.error_logs (id, scope, message, user_id, created_at) VALUES
  (pg_temp.id(48), 'prova-3382', 'velho', pg_temp.id(2), now() - interval '91 days'),
  (pg_temp.id(49), 'prova-3382', 'recente', pg_temp.id(2), now() - interval '89 days');
INSERT INTO private.brizu_r49_antes (client_id, phone_antes, gravado_em) VALUES
  (pg_temp.id(20), '6181110020', now() - interval '31 days'), (pg_temp.id(21), '6181110021', now() - interval '29 days');
INSERT INTO private.brizu_r49_provas_antes (user_id, tabela, valor_antes, valor_depois, gravado_em) VALUES
  (pg_temp.id(3), 'prova', '6181110021', '61981110021', now() - interval '31 days'),
  (pg_temp.id(2), 'prova', '6181110020', '61981110020', now() - interval '29 days');

DO $$
DECLARE v_r jsonb := private.brizu_descartar_vencidos();
BEGIN
  PERFORM pg_temp.confere(v_r -> 'falhas' = '{}'::jsonb, 'descarte sem falha: ' || v_r::text);
  PERFORM pg_temp.confere(ARRAY(SELECT id FROM public.wa_otp_codes WHERE id IN (pg_temp.id(40), pg_temp.id(41), pg_temp.id(42)) ORDER BY id)
    = ARRAY[pg_temp.id(41), pg_temp.id(42)], 'código de entrada: sai só o vencido há mais de 1 hora');
  PERFORM pg_temp.confere(ARRAY(SELECT id FROM public.passkey_challenges WHERE id IN (pg_temp.id(43), pg_temp.id(44))) = ARRAY[pg_temp.id(44)], 'desafio de passkey');
  PERFORM pg_temp.confere(ARRAY(SELECT id FROM public.device_tokens WHERE id IN (pg_temp.id(45), pg_temp.id(46), pg_temp.id(47)) ORDER BY id)
    = ARRAY[pg_temp.id(46), pg_temp.id(47)], 'aparelho: sai só o inativo');
  PERFORM pg_temp.confere(ARRAY(SELECT id FROM public.error_logs WHERE scope = 'prova-3382') = ARRAY[pg_temp.id(49)], 'registro de erro: 90 dias');
  PERFORM pg_temp.confere(ARRAY(SELECT client_id FROM private.brizu_r49_antes WHERE client_id IN (pg_temp.id(20), pg_temp.id(21))) = ARRAY[pg_temp.id(21)], 'cópia da ficha: 30 dias');
  PERFORM pg_temp.confere(ARRAY(SELECT user_id FROM private.brizu_r49_provas_antes WHERE user_id IN (pg_temp.id(2), pg_temp.id(3))) = ARRAY[pg_temp.id(2)], 'cópia da conta: 30 dias');
END $$;

-- 2. o lote é respeitado, e o resto sai na rodada seguinte
INSERT INTO public.wa_otp_codes (phone, code_hash, expires_at)
SELECT 'lote-3382', 'x', now() - interval '2 hours' FROM generate_series(1, 5);
DO $$
BEGIN
  PERFORM private.brizu_descartar_vencidos(3);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.wa_otp_codes WHERE phone = 'lote-3382') = 2, 'o lote de 3 deixou 2');
  PERFORM private.brizu_descartar_vencidos(3);
  PERFORM pg_temp.confere((SELECT count(*) FROM public.wa_otp_codes WHERE phone = 'lote-3382') = 0, 'a rodada seguinte levou o resto');
END $$;

-- 3. a primeira tabela falha: as outras seguem, e a falha entra na auditoria uma vez
CREATE FUNCTION pg_temp.quebra() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'telefone 61981110040 na mensagem' USING ERRCODE = 'P3382'; END $f$;
CREATE TRIGGER prova_quebra BEFORE DELETE ON public.wa_otp_codes FOR EACH ROW EXECUTE FUNCTION pg_temp.quebra();
INSERT INTO public.wa_otp_codes (phone, code_hash, expires_at) VALUES ('falha-3382', 'x', now() - interval '2 hours');
INSERT INTO public.error_logs (scope, message, created_at) VALUES ('prova-3382-b', 'velho', now() - interval '91 days');
DO $$
DECLARE v_r jsonb;
BEGIN
  v_r := private.brizu_descartar_vencidos();
  PERFORM private.brizu_descartar_vencidos();
  PERFORM pg_temp.confere(v_r -> 'falhas' = '{"public.wa_otp_codes": "P3382"}'::jsonb, 'a falha aparece no resultado: ' || v_r::text);
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.error_logs WHERE scope = 'prova-3382-b'), 'as outras tabelas seguem');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log
    WHERE action = 'lgpd.descarte.falhou' AND metadata = '{"public.wa_otp_codes": "P3382"}'::jsonb) = 1,
    'a falha entra na auditoria uma vez por dia, só com o código');
END $$;
DROP TRIGGER prova_quebra ON public.wa_otp_codes;

-- 4. sair apaga só o aparelho desta conta
INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active) VALUES
  (pg_temp.id(11), pg_temp.id(2), 'aparelho-outra', 'android', false);
DO $$
BEGIN
  PERFORM pg_temp.confere(public.desativar_token_aparelho('aparelho-outra', pg_temp.id(2)) = 1, 'sair apaga a linha da conta');
  PERFORM pg_temp.confere(ARRAY(SELECT user_id FROM public.device_tokens WHERE token = 'aparelho-outra') = ARRAY[pg_temp.id(3)],
    'a linha de outra conta com o mesmo aparelho fica');
END $$;

-- 5. anonimizar a ficha de Joana: a avaliação dela fica sem nome; a de Maria não muda
UPDATE public.clients SET anonimizada_em = now(), user_id = NULL WHERE id = pg_temp.id(21);
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT author_name || '|' || rating || '|' || comment FROM public.shop_reviews WHERE id = pg_temp.id(32)) = 'Cliente|3|Ok',
    'ficha anonimizada: nome vira Cliente, nota e comentário ficam');
  PERFORM pg_temp.confere((SELECT author_name FROM public.shop_reviews WHERE id = pg_temp.id(30)) = 'Maria Teste', 'a avaliação de outra pessoa não muda');
END $$;

-- 6. excluir a conta de Maria pelo serviço de Auth, o caminho que a guarda recusava
SET SESSION AUTHORIZATION supabase_auth_admin;
DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000003380002';
RESET SESSION AUTHORIZATION;
DO $$
BEGIN
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM auth.users WHERE id = pg_temp.id(2)), 'a conta saiu');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.shop_reviews WHERE id IN (pg_temp.id(30), pg_temp.id(31))
    AND author_name = 'Cliente' AND user_id IS NULL AND comment IS NOT NULL) = 2, 'as duas avaliações ficam sem nome');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.device_tokens WHERE user_id = pg_temp.id(2)), 'o aparelho cai com a conta');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.passkey_challenges WHERE id = pg_temp.id(44)), 'o desafio cai pelo e-mail, sem diferença de maiúsculas');
  PERFORM pg_temp.confere((SELECT user_id IS NULL FROM public.error_logs WHERE id = pg_temp.id(49)), 'o registro de erro fica sem a conta');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM private.brizu_r49_provas_antes WHERE user_id = pg_temp.id(2)), 'a cópia do telefone cai com a conta');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.device_tokens WHERE id = pg_temp.id(47)), 'o aparelho de outra conta fica');
END $$;

-- 7. ninguém grava em demo_requests nem chama as rotinas pela API
DO $$
DECLARE v_papel text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_papel);
      INSERT INTO public.demo_requests (name, phone) VALUES ('Robô', '61900000000');
      RAISE EXCEPTION 'FALHOU: % gravou em demo_requests', v_papel;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
    PERFORM pg_temp.confere(NOT has_function_privilege(v_papel, 'public.lgpd_apagar_da_newsletter(uuid, text, boolean)', 'EXECUTE')
      AND NOT has_function_privilege(v_papel, 'private.brizu_descartar_vencidos(integer)', 'EXECUTE'), v_papel || ' não executa as rotinas');
  END LOOP;
END $$;

-- 8. newsletter: conta, apaga, não acha; quem não é super_admin é recusado
INSERT INTO public.newsletter_subscribers (email) VALUES ('Leitora-3382@teste.invalid'), ('fica-3382@teste.invalid');
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM pg_temp.confere(public.lgpd_apagar_da_newsletter(pg_temp.id(4), ' leitora-3382@TESTE.invalid ', true) = 1, 'conta antes, sem diferença de maiúsculas');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.newsletter_subscribers WHERE email LIKE '%-3382@teste.invalid') = 2, 'contar não apaga');
  BEGIN
    PERFORM public.lgpd_apagar_da_newsletter(pg_temp.id(1), 'leitora-3382@teste.invalid', false);
    RAISE EXCEPTION 'FALHOU: dona de estabelecimento apagou da newsletter';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_temp.confere(public.lgpd_apagar_da_newsletter(pg_temp.id(4), 'leitora-3382@teste.invalid', false) = 1, 'apaga uma linha');
  PERFORM pg_temp.confere(public.lgpd_apagar_da_newsletter(pg_temp.id(4), 'leitora-3382@teste.invalid', false) = 0, 'a segunda vez diz zero');
  PERFORM pg_temp.confere(ARRAY(SELECT email FROM public.newsletter_subscribers WHERE email ILIKE '%-3382@teste.invalid') = ARRAY['fica-3382@teste.invalid'], 'o e-mail de outra pessoa fica');
END $$;
RESET ROLE;
DO $$
BEGIN
  PERFORM pg_temp.confere((SELECT count(*) FROM public.platform_audit_log WHERE action = 'lgpd.newsletter.apagada'
    AND actor_id = pg_temp.id(4) AND metadata = '{"linhas": 1}'::jsonb) = 1, 'a auditoria diz quem e quantas, sem o e-mail');
END $$;

ROLLBACK;
