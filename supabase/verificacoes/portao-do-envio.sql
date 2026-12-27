-- Verificação do portão do envio (F27-10, migração 20261124002920).
-- Roda numa transação e DESFAZ tudo. Só em banco local, como supabase_admin.
--
-- Prova: a oferta só passa com o aceite do próprio cliente vigente NO INSTANTE
-- do envio (recusa, SAIR, troca de telefone, outra loja ou ficha de outra pessoa
-- = não); o pedido de avaliação não exige aceite, mas quem pediu para sair não
-- recebe; e as duas funções são só do servidor.
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS
  $f$ SELECT ('00000000-0000-4000-9290-' || lpad(n::text, 12, '0'))::uuid $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(int) TO authenticated, anon, service_role;
CREATE FUNCTION pg_temp.como(n int) RETURNS void LANGUAGE sql AS
  $f$ SELECT set_config('request.jwt.claims',
        jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(n))::text, true) $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(int) TO authenticated;
CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF; END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.confere(boolean, text) TO authenticated, anon, service_role;

-- contas: 1 dona A, 6 dona B, 10 cliente com telefone confirmado, 11 outro cliente
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'portao-' || n || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[1, 6, 10, 11]) AS n;
UPDATE auth.users u SET phone = v.fone, phone_confirmed_at = now()
  FROM (VALUES (10, '5561990000010'), (11, '5561990000011')) AS v(n, fone)
 WHERE u.id = pg_temp.id(v.n);
DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id IN (pg_temp.id(10), pg_temp.id(11));
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
SELECT pg_temp.id(v.n), 'phone', v.fone FROM (VALUES (10, '61990000010'), (11, '61990000011')) AS v(n, fone);

INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Portao A', 'verif-portao-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(6), 'Portao B', 'verif-portao-b', 'active', 'America/Sao_Paulo');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  (pg_temp.id(1001), pg_temp.id(100), 'Cliente Dez', '61990000010', pg_temp.id(10)),
  (pg_temp.id(1002), pg_temp.id(100), 'Cliente Onze', '61990000011', pg_temp.id(11)),
  (pg_temp.id(1003), pg_temp.id(100), 'Sem conta', '61990000012', NULL),
  (pg_temp.id(2001), pg_temp.id(200), 'Cliente Dez B', '61990000010', pg_temp.id(10));

-- as funções são só do servidor
DO $acl$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_pode_enviar_oferta(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_pode_enviar_oferta(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_pode_pedir_avaliacao(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_pode_pedir_avaliacao(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_pode_enviar_oferta(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_pode_pedir_avaliacao(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: ACL do portão (só service_role)';
  END IF;
END $acl$;

-- 1) sem nenhuma decisão: oferta NÃO; avaliação pode
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001)), 'oferta sem aceite');
SELECT pg_temp.confere(public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001)), 'avaliação sem decisão deve poder');
-- ficha de outra loja, id inexistente e nulos: nunca
SELECT pg_temp.confere(NOT public.brizu_pode_pedir_avaliacao(pg_temp.id(200), pg_temp.id(1001)), 'avaliação: ficha de outra loja');
SELECT pg_temp.confere(NOT public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(9999)), 'avaliação: ficha inexistente');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(9999)), 'oferta: ficha inexistente');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(NULL, NULL) AND NOT public.brizu_pode_pedir_avaliacao(NULL, NULL), 'nulos');
RESET ROLE;

-- 2) o cliente aceita na loja A
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(10);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001)), 'oferta com aceite vigente');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(200), pg_temp.id(2001)), 'aceite da loja A não vale na B');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(2001)), 'ficha de outra loja com a loja errada');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1002)), 'outra pessoa não herda o aceite');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1003)), 'ficha sem conta nunca recebe oferta');
SELECT pg_temp.confere(public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001)), 'avaliação com aceite');
RESET ROLE;

-- 3) a pessoa revoga no app: some na hora, nas duas
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(10);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), false);
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001)), 'oferta depois de revogar');
SELECT pg_temp.confere(NOT public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001)), 'avaliação depois de revogar');
RESET ROLE;

-- 4) aceita de novo e depois responde SAIR no WhatsApp: some na hora, nas duas
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(10);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001))
                       AND public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001)), 'aceite de novo');
SELECT public.brizu_sair_das_ofertas(pg_temp.id(100), '5561990000010');
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001)), 'oferta depois do SAIR');
SELECT pg_temp.confere(NOT public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001)), 'avaliação depois do SAIR');
RESET ROLE;

-- 5) quem recusou no balcão (equipe registra): nem oferta nem avaliação
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(1);
SELECT public.brizu_nao_chamar_mais(pg_temp.id(100), pg_temp.id(1003));
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(NOT public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1003)), 'avaliação depois da recusa no balcão');
RESET ROLE;

-- 6) troca de telefone derruba a oferta, mas NÃO conta como recusa da pessoa
SET LOCAL ROLE authenticated;
SELECT pg_temp.como(11);
SELECT public.brizu_definir_meu_consentimento(pg_temp.id(100), true, '1');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1002)), 'oferta do cliente onze');
RESET ROLE;
UPDATE public.clients SET phone = '61990000077' WHERE id = pg_temp.id(1002);
SET LOCAL ROLE service_role;
SELECT pg_temp.confere(NOT public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1002)), 'oferta depois da troca de telefone');
SELECT pg_temp.confere(public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1002)), 'troca de telefone não é recusa da pessoa');
RESET ROLE;

-- 7) quem não é do servidor não chama
SET LOCAL ROLE authenticated;
DO $neg$
BEGIN
  BEGIN
    PERFORM public.brizu_pode_enviar_oferta(pg_temp.id(100), pg_temp.id(1001));
    RAISE EXCEPTION 'FALHOU: authenticated chamou o portão da oferta';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_pode_pedir_avaliacao(pg_temp.id(100), pg_temp.id(1001));
    RAISE EXCEPTION 'FALHOU: authenticated chamou o portão da avaliação';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $neg$;
RESET ROLE;

SELECT 'OK: portão do envio' AS resultado;
ROLLBACK;
