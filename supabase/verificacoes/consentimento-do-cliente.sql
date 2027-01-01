-- Verificação do consentimento do cliente (F27-8, migração 20261124002800).
-- Roda numa transação e DESFAZ tudo. Só em banco local, como supabase_admin
-- (os papéis são trocados): npm run test:db-local
--
-- Prova: só as fichas da própria conta; a equipe não grava aceite (nem pela
-- tabela, nem pela ficha ligada à conta dela); o aceite é do texto em vigor;
-- repetir não duplica; cada mudança fica com quem, quando, de onde e versão; e
-- a campanha enxerga o mesmo que a tela.
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS
  $f$ SELECT ('00000000-0000-4000-9280-' || lpad(n::text, 12, '0'))::uuid $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int) TO authenticated, anon, service_role;

CREATE FUNCTION pg_temp.como(n int) RETURNS void LANGUAGE sql AS
  $f$ SELECT set_config('request.jwt.claims',
        jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(n))::text, true) $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(int) TO authenticated;

-- roda o comando e exige que ele seja recusado com este código e esta mensagem
CREATE FUNCTION pg_temp.recusa(_sql text, _codigo text, _mensagem text, quem text)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = _codigo AND SQLERRM LIKE '%' || _mensagem || '%' THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'FALHOU: % recebeu outro erro: % %', quem, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'FALHOU: % conseguiu', quem;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.recusa(text, text, text, text) TO authenticated, anon;

-- contas: 1 dona A, 2 gerente A, 3 recepção A, 6 dona B, 10 e 11 clientes,
-- 12 conta sem ficha
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'consentimento-' || n || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[1, 2, 3, 6, 10, 11, 12]) AS n;

-- telefone confirmado por código: o cliente 10 (o da ficha) e o 11 e a recepção
UPDATE auth.users u SET phone = v.fone, phone_confirmed_at = now()
  FROM (VALUES (10, '5561990000010'), (11, '5561990000011'), (3, '5561990000003')) AS v(n, fone)
 WHERE u.id = pg_temp.id(v.n);
DELETE FROM private.brizu_cadastro_prova_canal
 WHERE user_id IN (pg_temp.id(10), pg_temp.id(11), pg_temp.id(3));
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
SELECT pg_temp.id(v.n), 'phone', v.fone
  FROM (VALUES (10, '61990000010'), (11, '61990000011'), (3, '61990000003')) AS v(n, fone);

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Aceite A', 'verif-aceite-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(6), 'Aceite B', 'verif-aceite-b', 'active', 'America/Sao_Paulo');

INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  (pg_temp.id(100), pg_temp.id(2), 'manager'),
  (pg_temp.id(100), pg_temp.id(3), 'reception');

-- o cliente 10 tem ficha nas duas lojas; a 1004 só tem o user_id antigo dele
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, user_id) VALUES
  (pg_temp.id(1001), pg_temp.id(100), 'Cliente Dez', '61990000010', pg_temp.id(10), NULL),
  (pg_temp.id(2001), pg_temp.id(200), 'Cliente Dez', '61990000010', pg_temp.id(10), NULL),
  (pg_temp.id(1002), pg_temp.id(100), 'Cliente Onze', '61990000011', pg_temp.id(11), NULL),
  (pg_temp.id(1003), pg_temp.id(100), 'Recepção como cliente', '61990000003', pg_temp.id(3), NULL),
  (pg_temp.id(1004), pg_temp.id(100), 'Ficha de outra pessoa', '61990000099', NULL, pg_temp.id(10));

SET LOCAL ROLE authenticated;
SELECT pg_temp.como(10);

-- 1) duas lojas, tudo desligado, com o nome da loja no texto
DO $lista$
BEGIN
  IF (SELECT count(*) FROM public.brizu_meus_consentimentos()) <> 2
     OR (SELECT bool_or(aceito) FROM public.brizu_meus_consentimentos())
     OR EXISTS (SELECT 1 FROM public.brizu_meus_consentimentos() WHERE impedimento IS NOT NULL)
     OR (SELECT count(*) FROM public.brizu_meus_consentimentos()
          WHERE texto LIKE '%de ' || loja || ' pelo WhatsApp%' AND versao = '1'
            AND atualizado_em IS NULL) <> 2 THEN
    RAISE EXCEPTION 'FALHOU: a lista inicial não é duas lojas desligadas com o texto';
  END IF;
END $lista$;

-- 2) texto antigo não vale; aceitar duas vezes grava uma
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(100), '0'),
  '22023', 'texto_desatualizado', 'aceite com texto antigo');
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true)', pg_temp.id(100)),
  '22023', 'texto_desatualizado', 'aceite sem versão');
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
DO $ligou$
BEGIN
  IF (SELECT aceito FROM public.brizu_meus_consentimentos() WHERE shop_id = pg_temp.id(100)) IS NOT TRUE
     OR (SELECT aceito FROM public.brizu_meus_consentimentos() WHERE shop_id = pg_temp.id(200)) IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: o aceite não ligou só a loja escolhida';
  END IF;
END $ligou$;

-- 3) escrita direta na tabela não existe mais, nem para o próprio cliente
SELECT pg_temp.recusa(format(
  'INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
   VALUES (%L, %L, ''marketing'', ''x'', ''1'', ''accepted'', now())', pg_temp.id(100), pg_temp.id(1001)),
  '42501', 'client_consents', 'o cliente escrevendo direto na tabela');

-- 4) conta sem ficha e loja sem ficha
SELECT pg_temp.como(12);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(100), '1'),
  '42501', 'sem_ficha_nesta_loja', 'a conta sem ficha');
DO $vazia$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brizu_meus_consentimentos()) THEN
    RAISE EXCEPTION 'FALHOU: conta sem ficha vê loja';
  END IF;
END $vazia$;

-- 5) outro cliente só mexe na própria ficha
SELECT pg_temp.como(11);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), false);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(200), '1'),
  '42501', 'sem_ficha_nesta_loja', 'o cliente 11 na loja em que não tem ficha');

-- 6) a equipe lê, não grava aceite por cima de recusa: nem na tabela, nem pela
--    ficha ligada à conta dela; recusar pode
SELECT pg_temp.como(1);
SELECT pg_temp.recusa(format(
  'INSERT INTO public.client_consents (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at)
   VALUES (%L, %L, ''marketing'', ''x'', ''1'', ''accepted'', now())', pg_temp.id(100), pg_temp.id(1002)),
  '42501', 'client_consents', 'a dona escrevendo direto na tabela');
DO $le$
BEGIN
  IF (SELECT count(*) FROM public.client_consents WHERE shop_id = pg_temp.id(100)) <> 2 THEN
    RAISE EXCEPTION 'FALHOU: a equipe deixou de ler os registros da loja';
  END IF;
END $le$;
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(100), '1'),
  '42501', 'consentimento_da_equipe', 'a dona aceitando na própria loja');
SELECT pg_temp.como(3);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(100), '1'),
  '42501', 'consentimento_da_equipe', 'a recepção aceitando na própria loja');
DO $sem_oferta$
BEGIN
  IF (SELECT impedimento FROM public.brizu_meus_consentimentos() WHERE shop_id = pg_temp.id(100))
     IS DISTINCT FROM 'equipe' THEN
    RAISE EXCEPTION 'FALHOU: a tela ofereceria aceite a quem é da equipe';
  END IF;
END $sem_oferta$;
-- recusar é direito do titular, mesmo sendo da equipe: só a ficha dela muda
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), false);
DO $so_a_dela$
BEGIN
  IF (SELECT count(*) FROM public.client_consents
       WHERE actor_user_id = pg_temp.id(3) AND client_id = pg_temp.id(1003)
         AND status = 'revoked' AND origem = 'app') <> 1
     OR EXISTS (SELECT 1 FROM public.client_consents
                 WHERE actor_user_id = pg_temp.id(3) AND client_id <> pg_temp.id(1003)) THEN
    RAISE EXCEPTION 'FALHOU: a recusa de quem é da equipe saiu da própria ficha';
  END IF;
END $so_a_dela$;

-- 7) revoga e aceita de novo: três linhas, nada apagado
SELECT pg_temp.como(10);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), false);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), false);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
DO $historico$
DECLARE
  trilha text;
BEGIN
  SELECT string_agg(status || '/' || origem || '/' || document_version, ' ' ORDER BY created_at, id)
    INTO trilha
    FROM public.client_consents
   WHERE client_id = pg_temp.id(1001) AND actor_user_id = pg_temp.id(10)
     AND coalesce(accepted_at, revoked_at) IS NOT NULL;
  IF trilha IS DISTINCT FROM 'accepted/app/1 revoked/app/1 accepted/app/1' THEN
    RAISE EXCEPTION 'FALHOU: histórico errado: %', trilha;
  END IF;
  -- cada aceite guarda o texto exato; a recusa não tem texto
  IF (SELECT count(*) FROM public.client_consents
       WHERE client_id = pg_temp.id(1001) AND status = 'accepted'
         AND texto_apresentado = 'Quero receber ofertas e novidades de Aceite A pelo WhatsApp. '
             'Posso desligar quando quiser, no meu Perfil.') <> 2
     OR EXISTS (SELECT 1 FROM public.client_consents
                 WHERE client_id = pg_temp.id(1001) AND status = 'revoked'
                   AND (texto_apresentado IS NOT NULL
                        OR document_reference <> 'revogacao-de-marketing')) THEN
    RAISE EXCEPTION 'FALHOU: a prova do texto aceito';
  END IF;
  IF NOT private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), clock_timestamp())
     OR private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1002), clock_timestamp())
     OR private.dz23_has_active_marketing_consent(pg_temp.id(200), pg_temp.id(2001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: a campanha não enxerga o mesmo que a tela';
  END IF;
END $historico$;

-- 8) a recusa do balcão diz que veio da equipe; o cliente pode aceitar de novo
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(2);
SELECT public.brizu_nao_chamar_mais(pg_temp.id(100), pg_temp.id(1001));
SELECT pg_temp.como(10);
DO $desligou$
BEGIN
  IF (SELECT aceito FROM public.brizu_meus_consentimentos() WHERE shop_id = pg_temp.id(100)) THEN
    RAISE EXCEPTION 'FALHOU: a recusa do balcão não apareceu para o cliente';
  END IF;
END $desligou$;
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
DO $balcao$
BEGIN
  IF (SELECT count(*) FROM public.client_consents
       WHERE client_id = pg_temp.id(1001) AND origem = 'equipe' AND status = 'revoked'
         AND actor_user_id = pg_temp.id(2)) <> 1
     OR NOT private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: recusa do balcão ou novo aceite';
  END IF;
END $balcao$;

-- 9) versão antiga não autoriza, nem aceite sem origem (só a equipe gravava);
--    a ficha só com user_id nunca foi tocada
INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, origem, created_at)
VALUES
  (pg_temp.id(200), pg_temp.id(2001), 'marketing', 'aceite-de-marketing', '0', 'accepted',
   clock_timestamp(), 'app', clock_timestamp()),
  (pg_temp.id(100), pg_temp.id(1002), 'marketing', 'termo-antigo', '0', 'accepted',
   clock_timestamp(), NULL, clock_timestamp());
DO $versao$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(200), pg_temp.id(2001), clock_timestamp())
     OR private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1002), clock_timestamp())
     OR EXISTS (SELECT 1 FROM public.client_consents WHERE client_id = pg_temp.id(1004)) THEN
    RAISE EXCEPTION 'FALHOU: versão antiga, aceite sem origem ou ficha sem conta';
  END IF;
END $versao$;

-- 9b) o caminho do cúmplice: ficha ligada à conta, mas com o telefone de outra
--     pessoa. Não aceita (nem a tela oferece); recusar pode
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(300), pg_temp.id(1), 'Aceite C', 'verif-aceite-c', 'active', 'America/Sao_Paulo');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(3001), pg_temp.id(300), 'Telefone de terceiro', '61988887777', pg_temp.id(11));
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(11);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(300), '1'),
  '42501', 'telefone_nao_confirmado', 'aceite com telefone de outra pessoa');
DO $cumplice$
BEGIN
  IF (SELECT impedimento FROM public.brizu_meus_consentimentos() WHERE shop_id = pg_temp.id(300))
     IS DISTINCT FROM 'telefone_nao_confirmado' THEN
    RAISE EXCEPTION 'FALHOU: a tela ofereceria aceite para telefone não confirmado';
  END IF;
END $cumplice$;
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(300), false);
RESET ROLE;
-- número igual na conta, mas sem a prova do código: também não
DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = pg_temp.id(10);
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(10);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(200), '1'),
  '42501', 'telefone_nao_confirmado', 'aceite sem prova do telefone');
RESET ROLE;

-- 9c) o caminho inteiro do cúmplice, pelas mãos da equipe: ela não liga a ficha
--     direto, e o e-mail dele que ela põe numa ficha com o telefone de outra pessoa
--     não a liga quando ele confirma o e-mail (20261124003143). Mesmo que a ficha
--     estivesse ligada a ele, o aceite pelo número da vítima é recusado
INSERT INTO auth.users (id, instance_id, aud, role, email, confirmation_sent_at, created_at, updated_at)
VALUES (pg_temp.id(20), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'consentimento-20@teste.invalid', now() - interval '1 minute', now(), now());
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(2);
SELECT pg_temp.recusa(format(
  'INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (%L, ''Vítima'', ''61991110000'', %L)',
  pg_temp.id(100), pg_temp.id(20)), '42501', 'ficha_nasce_sem_conta', 'a equipe criando ficha já ligada');
INSERT INTO public.clients (id, shop_id, name, phone, email) VALUES
  (pg_temp.id(1020), pg_temp.id(100), 'Vítima', '61991110000', 'consentimento-20@teste.invalid');
RESET ROLE;
UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.id(20);
DO $nao_ligou_a_ficha$
BEGIN
  IF (SELECT auth_user_id FROM public.clients WHERE id = pg_temp.id(1020)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o e-mail digitado pela equipe ligou a ficha da vítima ao cúmplice';
  END IF;
END $nao_ligou_a_ficha$;
UPDATE public.clients SET auth_user_id = pg_temp.id(20) WHERE id = pg_temp.id(1020);
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(20);
SELECT pg_temp.recusa(format('SELECT public.brizu_definir_meu_consentimento(%L, true, %L)', pg_temp.id(100), '1'),
  '42501', 'telefone_nao_confirmado', 'o cúmplice aceitando pelo número da vítima');
RESET ROLE;
DO $vitima$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1020), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: a campanha alcançaria o número da vítima';
  END IF;
END $vitima$;

-- 9d) o aceite cai quando a ficha muda de número ou de conta: cúmplice aceita com
--     o número dele, a ficha se solta (conta excluída) e a equipe põe o da vítima
UPDATE public.clients SET phone = '(61) 99000-0011' WHERE id = pg_temp.id(1002);
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(11);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
-- o mesmo número escrito de outro jeito não é troca
UPDATE public.clients SET phone = '61990000011' WHERE id = pg_temp.id(1002);
DO $mesmo_numero$
BEGIN
  IF NOT private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1002), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: mudar só o formato do telefone derrubou o aceite';
  END IF;
END $mesmo_numero$;
UPDATE public.clients SET auth_user_id = NULL WHERE id = pg_temp.id(1002);
DO $caiu_pela_conta$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1002), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: ficha solta da conta continua autorizando';
  END IF;
  IF (SELECT count(*) FROM public.client_consents
       WHERE client_id = pg_temp.id(1002) AND document_reference = 'telefone-ou-conta-mudou') <> 1 THEN
    RAISE EXCEPTION 'FALHOU: a queda do aceite não ficou registrada uma vez';
  END IF;
END $caiu_pela_conta$;
-- ligar a ficha a uma conta (vazio para preenchido) também derruba o que houver.
-- Com a ficha solta a campanha já não envia; aqui se confere a linha de recusa
DO $solta$
BEGIN
  IF (SELECT auth_user_id FROM public.clients WHERE id = pg_temp.id(1002)) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: o cenário de ligar a ficha não começou com ela solta';
  END IF;
END $solta$;
INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, origem, created_at, actor_user_id)
VALUES (pg_temp.id(100), pg_temp.id(1002), 'marketing', 'aceite-de-marketing', '1', 'accepted',
        clock_timestamp(), 'app', clock_timestamp(), pg_temp.id(11));
UPDATE public.clients SET auth_user_id = pg_temp.id(12) WHERE id = pg_temp.id(1002);
DO $caiu_ao_ligar$
BEGIN
  IF (SELECT status || '/' || document_reference FROM public.client_consents
       WHERE client_id = pg_temp.id(1002) ORDER BY created_at DESC, id DESC LIMIT 1)
     IS DISTINCT FROM 'revoked/telefone-ou-conta-mudou' THEN
    RAISE EXCEPTION 'FALHOU: ligar a ficha a outra conta não derrubou o aceite';
  END IF;
END $caiu_ao_ligar$;
-- e a troca de número de uma ficha com conta (pelo titular) também derruba
UPDATE public.clients SET phone = '61977776666' WHERE id = pg_temp.id(1001);
DO $caiu_pelo_numero$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: o aceite seguiu para o número novo';
  END IF;
END $caiu_pelo_numero$;

-- 9e) o titular troca o número da conta e a ficha fica no antigo: o aceite cai
UPDATE public.clients SET phone = '61990000010' WHERE id = pg_temp.id(2001);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
VALUES (pg_temp.id(10), 'phone', '61990000010');
INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, origem, created_at, actor_user_id)
VALUES (pg_temp.id(200), pg_temp.id(2001), 'marketing', 'aceite-de-marketing', '1', 'accepted',
        clock_timestamp(), 'app', clock_timestamp(), pg_temp.id(10));
DO $valia$
BEGIN
  IF NOT private.dz23_has_active_marketing_consent(pg_temp.id(200), pg_temp.id(2001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: o cenário da troca de número na conta não começou aceito';
  END IF;
END $valia$;
UPDATE auth.users SET phone = '5561955554444' WHERE id = pg_temp.id(10);
DO $caiu_pela_troca_na_conta$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(200), pg_temp.id(2001), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: o aceite ficou no número que a conta largou';
  END IF;
  -- e o gatilho da conta registrou a queda (a regra de envio sozinha já barraria)
  IF (SELECT status || '/' || document_reference FROM public.client_consents
       WHERE client_id = pg_temp.id(2001) ORDER BY created_at DESC, id DESC LIMIT 1)
     IS DISTINCT FROM 'revoked/telefone-ou-conta-mudou' THEN
    RAISE EXCEPTION 'FALHOU: a troca de número na conta não registrou a recusa';
  END IF;
END $caiu_pela_troca_na_conta$;

-- 9f) conferido na hora do envio: confirmação limpa, conta excluída (marcada ou
--     apagada), anônima ou sem a prova não recebem, mesmo sem mudar o número
INSERT INTO auth.users (id, instance_id, aud, role, email, phone, phone_confirmed_at, created_at, updated_at)
VALUES (pg_temp.id(30), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'consentimento-30@teste.invalid', '5561933332222', now(), now(), now());
DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = pg_temp.id(30);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
VALUES (pg_temp.id(30), 'phone', '61933332222');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id)
VALUES (pg_temp.id(3030), pg_temp.id(300), 'Cliente Trinta', '61933332222', pg_temp.id(30));
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(30);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(300), true, '1');
RESET ROLE;
CREATE FUNCTION pg_temp.recebe() RETURNS boolean LANGUAGE sql AS
  $f$ SELECT private.dz23_has_active_marketing_consent(pg_temp.id(300), pg_temp.id(3030), clock_timestamp()) $f$;
DO $envio$
BEGIN
  IF NOT pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: o cenário do envio não começou aceito'; END IF;

  UPDATE auth.users SET phone_confirmed_at = NULL WHERE id = pg_temp.id(30);
  IF pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: confirmação limpa ainda recebe'; END IF;
  UPDATE auth.users SET phone_confirmed_at = now() WHERE id = pg_temp.id(30);

  UPDATE auth.users SET deleted_at = now() WHERE id = pg_temp.id(30);
  IF pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: conta excluída ainda recebe'; END IF;
  UPDATE auth.users SET deleted_at = NULL WHERE id = pg_temp.id(30);

  UPDATE auth.users SET is_anonymous = true WHERE id = pg_temp.id(30);
  IF pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: conta anônima ainda recebe'; END IF;
  UPDATE auth.users SET is_anonymous = false WHERE id = pg_temp.id(30);

  IF NOT pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: o cenário não voltou ao aceito'; END IF;
  DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = pg_temp.id(30);
  IF pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: sem a prova do número ainda recebe'; END IF;
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
  VALUES (pg_temp.id(30), 'phone', '61933332222');

  DELETE FROM auth.users WHERE id = pg_temp.id(30);
  IF pg_temp.recebe() THEN RAISE EXCEPTION 'FALHOU: conta apagada ainda recebe'; END IF;
END $envio$;

-- 10) empate no mesmo instante: a recusa vence, em qualquer ordem de gravação.
--     Antes, um aceite sozinho desta ficha é elegível: só o empate o barra
INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, created_at, origem, actor_user_id)
VALUES
  (pg_temp.id(100), pg_temp.id(1003), 'marketing', 'antes-do-empate', '1', 'accepted', clock_timestamp(),
   '2098-01-01 00:00:00+00', 'app', pg_temp.id(3));
DO $elegivel$
BEGIN
  IF NOT private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1003), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: o cenário do empate não começou elegível';
  END IF;
END $elegivel$;
INSERT INTO public.client_consents
  (shop_id, client_id, consent_type, document_reference, document_version, status, accepted_at, revoked_at, created_at, origem, actor_user_id)
VALUES
  (pg_temp.id(100), pg_temp.id(1003), 'marketing', 'empate', '1', 'revoked', NULL,
   '2099-01-01 00:00:00+00', '2099-01-01 00:00:00+00', 'app', pg_temp.id(3)),
  (pg_temp.id(100), pg_temp.id(1003), 'marketing', 'empate', '1', 'accepted', clock_timestamp(),
   NULL, '2099-01-01 00:00:00+00', 'app', pg_temp.id(3));
DO $empate$
BEGIN
  IF private.dz23_has_active_marketing_consent(pg_temp.id(100), pg_temp.id(1003), clock_timestamp()) THEN
    RAISE EXCEPTION 'FALHOU: no empate o aceite venceu a recusa';
  END IF;
END $empate$;

-- 11) privilégios
DO $fechada$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_meus_consentimentos()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_definir_meu_consentimento(uuid,boolean,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: anon executa o consentimento';
  END IF;
  IF has_table_privilege('authenticated', 'public.client_consents', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.client_consents', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'FALHOU: a API ainda escreve em client_consents';
  END IF;
END $fechada$;

SELECT 'OK: consentimento do cliente' AS resultado;
ROLLBACK;
