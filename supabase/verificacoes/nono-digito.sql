-- Verificação do nono dígito (R49, migração 20261124002880).
-- Roda numa transação e DESFAZ tudo. Só em banco local.
--
-- Prova: o mesmo celular com e sem o 9 é um só; dois números diferentes não
-- viram um; fichas que colidem vão para conciliação sem fusão; o prefixo 7 (rádio,
-- absorvido pelo celular) converte como 6, 8 e 9; a mensagem que chega sem o 9 acha a ficha com 9; a conta cujo
-- telefone está sem o 9 continua ligada; e o único volta a valer.
BEGIN;
SET LOCAL statement_timeout = '60s';

DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS
  $f$ SELECT ('00000000-0000-4000-9880-' || lpad(n::text, 12, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.fone(n int) RETURNS text LANGUAGE sql AS
  $f$ SELECT phone || CASE WHEN telefone_em_conciliacao THEN ' marcada' ELSE '' END
        FROM public.clients WHERE id = pg_temp.id(n) $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;

-- 1. a regra
DO $regra$
BEGIN
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('556181234567') = '61981234567', 'JID sem o 9');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('61981234567') = '61981234567', 'já com o 9');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('6131234567') = '6131234567', 'fixo intocado');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('6171234567') = '61971234567', 'prefixo 7 ganha o 9');
  PERFORM pg_temp.confere(private.brizu_fone_nacional_valido('6171234567'), 'prefixo 7 sem o 9 é número válido');
  PERFORM pg_temp.confere(NOT private.brizu_fone_nacional_valido('6101234567'), 'prefixo 0 continua inválido');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('+1 618 123 4567') = '16181234567', 'estrangeiro');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('61981234567')
    <> private.brizu_cadastro_fone_nacional('61971234567'), 'dois celulares diferentes');
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_nacional('6131234567')
    <> private.brizu_cadastro_fone_nacional('61931234567'), 'fixo e celular diferentes');
  PERFORM pg_temp.confere(private.brizu_fone_na_conta('61981234567')
    = ARRAY['5561981234567', '556181234567'], 'as duas formas da conta');
  PERFORM pg_temp.confere(private.brizu_fone_na_conta('6131234567') = ARRAY['556131234567'], 'fixo: uma forma');
END $regra$;

-- 2. fichas antigas, gravadas como antes da migração (sem o único e sem gatilhos)
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
SELECT pg_temp.id(n), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'nono-' || n || '@teste.invalid', now(), now(), now()
  FROM unnest(ARRAY[1, 2, 10, 11]) AS n;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, plan_status, timezone) VALUES
  (ARRAY['barbearia'], pg_temp.id(100), pg_temp.id(1), 'Nono A', 'verif-nono-a', 'active', 'America/Sao_Paulo'),
  (ARRAY['barbearia'], pg_temp.id(200), pg_temp.id(2), 'Nono B', 'verif-nono-b', 'active', 'America/Sao_Paulo');

DROP INDEX public.clients_shop_fone_nacional_uniq;
SET LOCAL session_replication_role = replica;
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id, created_at) VALUES
  (pg_temp.id(1001), pg_temp.id(100), 'Sozinha', '6181110001', NULL, now()),
  (pg_temp.id(1002), pg_temp.id(100), 'Par sem o 9, com conta', '6181110002', pg_temp.id(10), now()),
  (pg_temp.id(1003), pg_temp.id(100), 'Par com o 9', '61981110002', NULL, now() - interval '1 day'),
  (pg_temp.id(1004), pg_temp.id(100), 'Sete', '6171110003', NULL, now()),
  (pg_temp.id(1010), pg_temp.id(100), 'Sete sem o 9', '6171110008', NULL, now()),
  (pg_temp.id(1011), pg_temp.id(100), 'Sete com o 9', '61971110008', NULL, now() - interval '1 day'),
  (pg_temp.id(1005), pg_temp.id(100), 'Fixo', '6131110004', NULL, now()),
  (pg_temp.id(1006), pg_temp.id(100), 'Diferente um', '61981110005', NULL, now()),
  (pg_temp.id(1007), pg_temp.id(100), 'Diferente dois', '61971110005', NULL, now()),
  (pg_temp.id(2001), pg_temp.id(200), 'Mesmo número na B', '6181110001', NULL, now());
SET LOCAL session_replication_role = origin;

SELECT private.brizu_r49_normalizar_fichas();
SELECT private.brizu_r49_normalizar_fichas(); -- repetir não muda nada

CREATE UNIQUE INDEX clients_shop_fone_nacional_uniq
  ON public.clients (shop_id, private.brizu_cadastro_fone_nacional(phone))
  WHERE NOT telefone_em_conciliacao;

DO $fichas$
BEGIN
  PERFORM pg_temp.confere(pg_temp.fone(1001) = '61981110001', 'ficha sozinha: ' || pg_temp.fone(1001));
  PERFORM pg_temp.confere(pg_temp.fone(1002) = '61981110002', 'titular é a com conta: ' || pg_temp.fone(1002));
  PERFORM pg_temp.confere(pg_temp.fone(1003) = '61981110002 marcada', 'a outra do par é marcada, sem fusão: ' || pg_temp.fone(1003));
  PERFORM pg_temp.confere(pg_temp.fone(1004) = '61971110003', 'prefixo 7 ganha o 9: ' || pg_temp.fone(1004));
  PERFORM pg_temp.confere(pg_temp.fone(1011) = '61971110008' AND pg_temp.fone(1010) = '6171110008 marcada',
    'prefixo 7 que colide: ' || pg_temp.fone(1011) || ' / ' || pg_temp.fone(1010));
  PERFORM pg_temp.confere(pg_temp.fone(1005) = '6131110004', 'fixo: ' || pg_temp.fone(1005));
  PERFORM pg_temp.confere(pg_temp.fone(1006) = '61981110005' AND pg_temp.fone(1007) = '61971110005',
    'dois números diferentes viraram um');
  PERFORM pg_temp.confere(pg_temp.fone(2001) = '61981110001', 'outra loja é independente: ' || pg_temp.fone(2001));
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clientes_telefone_conciliacao
    WHERE shop_id = pg_temp.id(100) AND motivo = 'duplicada'
      AND titular_id = pg_temp.id(1002) AND client_ids @> ARRAY[pg_temp.id(1003)]) = 1, 'conciliação da dupla');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clientes_telefone_conciliacao
    WHERE shop_id = pg_temp.id(100) AND motivo = 'invalido' AND client_ids @> ARRAY[pg_temp.id(1004)]) = 0,
    'prefixo 7 não vai mais para conciliação por inválido');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.clientes_telefone_conciliacao
    WHERE shop_id = pg_temp.id(100) AND motivo = 'duplicada'
      AND titular_id = pg_temp.id(1011) AND client_ids @> ARRAY[pg_temp.id(1010)]) = 1, 'conciliação do sete que colide');
  PERFORM pg_temp.confere((SELECT count(*) FROM private.brizu_r49_antes
    WHERE client_id IN (pg_temp.id(1001), pg_temp.id(1002), pg_temp.id(1003), pg_temp.id(1004), pg_temp.id(2001))) = 5,
    'o telefone de antes ficou guardado');
END $fichas$;

-- 3. ficha nova sem o 9 nasce com ele, e o único barra o mesmo número
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(1008), pg_temp.id(100), 'Nova', '(61) 8111-0006');
DO $unico$
BEGIN
  PERFORM pg_temp.confere(pg_temp.fone(1008) = '61981110006', 'nova: ' || pg_temp.fone(1008));
  BEGIN
    INSERT INTO public.clients (shop_id, name, phone) VALUES (pg_temp.id(100), 'Repetida', '61981110006');
    RAISE EXCEPTION 'FALHOU: o único deixou passar o mesmo número';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $unico$;

-- 4. a mensagem que chega sem o 9 acha a ficha com 9 (e com 9 também)
DO $entrada$
BEGIN
  PERFORM pg_temp.confere((SELECT client_id FROM public.brizu_ficha_pelo_whatsapp(pg_temp.id(100), '556181110001'))
    = pg_temp.id(1001), 'JID sem o 9 não achou a ficha');
  PERFORM pg_temp.confere((SELECT client_id FROM public.brizu_ficha_pelo_whatsapp(pg_temp.id(100), '5561981110001'))
    = pg_temp.id(1001), 'JID com o 9 não achou a ficha');
  PERFORM pg_temp.confere(public.brizu_sair_das_ofertas(pg_temp.id(100), '556181110006') ->> 'resultado' = 'registrado',
    'SAIR de JID sem o 9');
END $entrada$;

-- 5. conta cujo telefone está sem o 9: a prova e a ligação valem para a ficha com 9
UPDATE auth.users SET phone = '556181110007', phone_confirmed_at = now() WHERE id = pg_temp.id(11);
DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = pg_temp.id(11);
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
VALUES (pg_temp.id(11), 'phone', private.brizu_cadastro_fone_da_conta('556181110007'));
INSERT INTO public.clients (id, shop_id, name, phone)
VALUES (pg_temp.id(1009), pg_temp.id(100), 'Da conta antiga', '61981110007');
SELECT private.brizu_cadastro_ligar_canal(pg_temp.id(11), 'phone');
DO $conta$
BEGIN
  PERFORM pg_temp.confere(private.brizu_cadastro_fone_da_conta('556181110007') = '61981110007', 'telefone da conta');
  PERFORM pg_temp.confere((SELECT auth_user_id FROM public.clients WHERE id = pg_temp.id(1009)) = pg_temp.id(11),
    'a ficha com 9 não ligou à conta sem o 9');
END $conta$;

SELECT 'OK: nono dígito' AS resultado;
ROLLBACK;
