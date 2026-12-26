-- Número herdado, segunda parte (R64): conta parada não abre para quem está com o número hoje, e quem entra só pelo
-- WhatsApp pode pôr e-mail e senha sem perder o que tem.
--
--   1. Conta parada = mais de 90 dias sem uso (private.brizu_parada, da 20261124003279). No login por código ela é
--      GUARDADA, não apagada: perde o número, as sessões e os avisos no aparelho; as fichas dela ficam sem conta, com
--      pontos e pacotes, e o estabelecimento segue vendo tudo. Quem entrou começa numa conta nova e consegue agendar.
--      Uso é entrar, manter a sessão ou marcar pela própria conta. Horário marcado por fora com o número não conta: é o
--      que quem herdou faria.
--   2. A conta do WhatsApp ganha e-mail e senha verdadeiros, com código enviado ao e-mail. O código do WhatsApp
--      continua abrindo a MESMA conta (senão a pessoa cairia numa conta vazia), menos se ela tiver papel (20261124003377).
--   3. A ficha só se liga sozinha à conta que provou o telefone se o número não estiver parado: eram 12 meses, agora é
--      a regra única da 3279 (90 dias, ou o estabelecimento confirmou).
--   4. O telefone guardado sai em "baixar meus dados", some quando uma das fichas é anonimizada e vence em 12 meses.
-- Prova: tests/sql/conta-parada-e-email-na-conta.sql. Roteiro: item 1.134.
-- Rollback: docs/deploy/rollback/20261124003378-desfaz-conta-parada-e-email-na-conta.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_conta_guardada (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  telefone text NOT NULL,
  -- as que estavam ligadas à conta: é o que volta se a plataforma devolver o número
  fichas uuid[] NOT NULL DEFAULT '{}',
  guardada_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_conta_guardada_fichas_idx ON private.brizu_conta_guardada USING gin (fichas);
REVOKE ALL ON TABLE private.brizu_conta_guardada FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_conta_guardada IS
  'Brizu 3378: contas que perderam o número por mais de 90 dias sem uso. O telefone vence em 12 meses (brizu_descartar_vencidos).';

CREATE TABLE private.brizu_email_a_confirmar (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  codigo_hash text NOT NULL,
  tentativas integer NOT NULL DEFAULT 0,
  pedido_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL DEFAULT now() + interval '15 minutes'
);
REVOKE ALL ON TABLE private.brizu_email_a_confirmar FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_email_a_confirmar IS
  'Brizu 3378: o e-mail que a conta do WhatsApp pediu para usar, à espera do código. Só o resumo do código fica gravado.';

CREATE FUNCTION private.brizu_ultimo_uso_da_conta(_user_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT greatest(
           u.created_at,
           u.last_sign_in_at,
           -- a renovação é gravada sem fuso, em UTC
           (SELECT pg_catalog.max(greatest(s.created_at, s.refreshed_at AT TIME ZONE 'UTC'))
              FROM auth.sessions s WHERE s.user_id = u.id),
           (SELECT pg_catalog.max(a.created_at) FROM public.appointments a WHERE a.agendado_por = u.id))
    FROM auth.users u
   WHERE u.id = _user_id;
$$;
REVOKE ALL ON FUNCTION private.brizu_ultimo_uso_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a conta que o código deste número abre: a que nasceu dele, com o endereço interno ou já com e-mail verdadeiro. Conta
-- de e-mail que confirmou o número por SMS não é: ela nunca abriu por aqui
CREATE FUNCTION private.brizu_conta_da_entrada_whatsapp(_fone text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id
    FROM auth.users u
   WHERE u.deleted_at IS NULL
     AND (u.email = 'wa_' || _fone || '@dz23.local'
          OR (u.phone = _fone AND u.phone_confirmed_at IS NOT NULL
              AND EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p
                           WHERE p.user_id = u.id AND p.canal = 'phone' AND p.origem = 'whatsapp'
                             AND p.valor = private.brizu_cadastro_fone_da_conta(_fone))))
   -- a de e-mail verdadeiro primeiro: é a que a pessoa montou
   ORDER BY (u.email = 'wa_' || _fone || '@dz23.local'), u.id
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.brizu_conta_da_entrada_whatsapp(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_whatsapp_de_quem_administra(_fone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(private.brizu_conta_tem_papel(private.brizu_conta_da_entrada_whatsapp(_fone)), false);
$$;

-- depois de conferir o código e antes de criar conta ou sessão: guarda a conta parada e diz qual abrir
CREATE FUNCTION public.brizu_conta_do_whatsapp(_fone text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_interno constant text := 'wa_' || _fone || '@dz23.local';
  v_conta uuid;
  v_email text;
  v_fichas uuid[];
BEGIN
  IF _fone IS NULL OR _fone !~ '^[0-9]{8,15}$' THEN
    RAISE EXCEPTION 'telefone inválido' USING ERRCODE = '22023';
  END IF;
  -- dois códigos do mesmo número: o segundo espera e já encontra a conta guardada
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-entrada-whatsapp:' || _fone, 0));
  -- guardada a primeira, pode haver outra do mesmo número: ela passa pela mesma regra
  LOOP
    v_conta := private.brizu_conta_da_entrada_whatsapp(_fone);
    SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_conta FOR UPDATE OF u;
    IF NOT FOUND THEN
      RETURN v_interno;
    END IF;
    -- papel: não se guarda nem se abre; quem recusa é brizu_confirmar_telefone_whatsapp
    IF private.brizu_conta_tem_papel(v_conta)
       OR NOT private.brizu_parada(private.brizu_ultimo_uso_da_conta(v_conta)) THEN
      RETURN v_email;
    END IF;

    WITH soltas AS (
      UPDATE public.clients c
         SET auth_user_id = CASE WHEN c.auth_user_id = v_conta THEN NULL ELSE c.auth_user_id END,
             user_id = CASE WHEN c.user_id = v_conta THEN NULL ELSE c.user_id END,
             updated_at = pg_catalog.now()
       WHERE c.auth_user_id = v_conta OR c.user_id = v_conta
      RETURNING c.id)
    SELECT coalesce(pg_catalog.array_agg(s.id), '{}') INTO v_fichas FROM soltas s;

    INSERT INTO private.brizu_conta_guardada AS g (user_id, telefone, fichas)
    VALUES (v_conta, _fone, v_fichas)
    ON CONFLICT (user_id) DO UPDATE
      SET telefone = EXCLUDED.telefone, fichas = g.fichas || EXCLUDED.fichas, guardada_em = pg_catalog.now();

    UPDATE auth.users u
       SET phone = NULL, phone_confirmed_at = NULL, updated_at = pg_catalog.now(),
           email = CASE WHEN u.email = v_interno THEN 'wa_guardada_' || u.id || '@dz23.local' ELSE u.email END
     WHERE u.id = v_conta;
    -- o Auth procura o e-mail também na identidade: com o endereço antigo ali, a conta nova não nasceria
    UPDATE auth.identities i
       SET identity_data = pg_catalog.jsonb_set(i.identity_data, '{email}',
             pg_catalog.to_jsonb('wa_guardada_' || v_conta || '@dz23.local'))
     WHERE i.user_id = v_conta AND i.identity_data ->> 'email' = v_interno;
    DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = v_conta AND canal = 'phone';
    DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = v_conta AND canal = 'phone';
    DELETE FROM auth.refresh_tokens WHERE user_id = v_conta::text;
    DELETE FROM auth.sessions WHERE user_id = v_conta;
    -- o aparelho de quem usava o número antes para de receber aviso
    DELETE FROM public.push_subscriptions WHERE user_id = v_conta;
    DELETE FROM public.device_tokens WHERE user_id = v_conta;

    INSERT INTO public.platform_audit_log (action, target_user_id, metadata)
    VALUES ('conta.guardada_por_numero_parado', v_conta,
            pg_catalog.jsonb_build_object('fichas', pg_catalog.cardinality(v_fichas)));
  END LOOP;
END;
$$;
COMMENT ON FUNCTION public.brizu_conta_do_whatsapp(text) IS
  'Brizu 3378: o e-mail da conta que o código deste número abre; antes, guarda a conta parada há mais de 90 dias. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_conta_do_whatsapp(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conta_do_whatsapp(text) TO service_role;

-- só pela plataforma, no SQL, depois de provar quem é (roteiro 1.134)
CREATE FUNCTION private.brizu_devolver_conta_guardada(_user_id uuid, _motivo text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_g private.brizu_conta_guardada%ROWTYPE;
  v_n integer;
BEGIN
  IF pg_catalog.length(pg_catalog.btrim(coalesce(_motivo, ''))) < 10 THEN
    RAISE EXCEPTION 'escreva o motivo e como a pessoa provou quem é' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_g FROM private.brizu_conta_guardada g WHERE g.user_id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conta não está guardada' USING ERRCODE = 'P0002';
  END IF;
  -- o registro antes da ação
  INSERT INTO public.platform_audit_log (action, target_user_id, metadata)
  VALUES ('conta.guardada_devolvida', _user_id, pg_catalog.jsonb_build_object('motivo', _motivo));
  -- só o que continua sem dono: ficha que já é de outra conta não muda de mão
  UPDATE public.clients c
     SET auth_user_id = _user_id, updated_at = pg_catalog.now()
   WHERE c.id = ANY (v_g.fichas) AND c.auth_user_id IS NULL AND c.user_id IS NULL AND c.anonimizada_em IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.clients ja WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- a pessoa provou quem é por outro meio: volta também o histórico, que a ligação só por telefone esconderia (003336)
  UPDATE private.brizu_ficha_ligada l
     SET confirmada_em = pg_catalog.now()
    FROM public.clients c
   WHERE l.user_id = _user_id AND l.client_id = c.id AND c.id = ANY (v_g.fichas) AND c.auth_user_id = _user_id
     AND l.confirmada_em IS NULL;
  DELETE FROM private.brizu_conta_guardada WHERE user_id = _user_id;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION private.brizu_devolver_conta_guardada(uuid, text) IS
  'Brizu 3378: religa à conta guardada as fichas que continuam sem dono. O número não volta: a pessoa entra por e-mail ou chave de acesso.';
REVOKE ALL ON FUNCTION private.brizu_devolver_conta_guardada(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- e-mail e senha na conta do WhatsApp ---------------------------------------------------------------------------------
-- 'enviar' = manda o código; 'ja_existe' = o e-mail é de outra conta (o servidor avisa aquela caixa e responde igual a
-- quem pediu); 'aguarde' = pediu há menos de 1 minuto; 'nao_se_aplica' = a conta já tem e-mail verdadeiro
CREATE FUNCTION public.brizu_pedir_email_da_conta(_user_id uuid, _email text, _codigo_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email constant text := pg_catalog.lower(pg_catalog.btrim(_email));
BEGIN
  IF v_email IS NULL OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR v_email ~ '@dz23\.local$'
     OR pg_catalog.length(v_email) > 254 OR coalesce(_codigo_hash, '') = '' THEN
    RAISE EXCEPTION 'e-mail inválido' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM auth.users u
    WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email ~ '^wa_[0-9]+@dz23\.local$'
      FOR UPDATE OF u;
  IF NOT FOUND THEN
    RETURN 'nao_se_aplica';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_email_a_confirmar e
              WHERE e.user_id = _user_id AND e.pedido_em > pg_catalog.now() - interval '1 minute') THEN
    RETURN 'aguarde';
  END IF;
  INSERT INTO private.brizu_email_a_confirmar AS e (user_id, email, codigo_hash)
  VALUES (_user_id, v_email, _codigo_hash)
  ON CONFLICT (user_id) DO UPDATE
    SET email = EXCLUDED.email, codigo_hash = EXCLUDED.codigo_hash, tentativas = 0,
        pedido_em = pg_catalog.now(), expira_em = pg_catalog.now() + interval '15 minutes';
  IF EXISTS (SELECT 1 FROM auth.users u WHERE u.id <> _user_id AND pg_catalog.lower(u.email) = v_email)
     OR EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id <> _user_id AND i.email = v_email) THEN
    RETURN 'ja_existe';
  END IF;
  RETURN 'enviar';
END;
$$;
COMMENT ON FUNCTION public.brizu_pedir_email_da_conta(uuid, text, text) IS
  'Brizu 3378: guarda o e-mail pedido pela conta do WhatsApp até o código chegar. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_pedir_email_da_conta(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pedir_email_da_conta(uuid, text, text) TO service_role;

-- devolve o e-mail provado, uma vez só; NULL = código errado, vencido ou esgotado (5 tentativas)
CREATE FUNCTION public.brizu_conferir_email_da_conta(_user_id uuid, _codigo_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_e private.brizu_email_a_confirmar%ROWTYPE;
BEGIN
  UPDATE private.brizu_email_a_confirmar e
     SET tentativas = e.tentativas + 1
   WHERE e.user_id = _user_id AND e.tentativas < 5 AND e.expira_em > pg_catalog.now()
  RETURNING * INTO v_e;
  IF NOT FOUND OR v_e.codigo_hash IS DISTINCT FROM _codigo_hash THEN
    RETURN NULL;
  END IF;
  DELETE FROM private.brizu_email_a_confirmar WHERE user_id = _user_id;
  RETURN v_e.email;
END;
$$;
COMMENT ON FUNCTION public.brizu_conferir_email_da_conta(uuid, text) IS
  'Brizu 3378: confere o código do e-mail pedido pela conta do WhatsApp e devolve o e-mail provado. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_conferir_email_da_conta(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conferir_email_da_conta(uuid, text) TO service_role;

-- funções vigentes que mudam por trecho; falha se o trecho não for o esperado --------------------------------------------
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3378: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- a confirmação do número aceita também a conta que já trocou o endereço interno pelo e-mail verdadeiro
SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  'WHERE u.id = _user_id AND u.email = ''wa_'' || _fone || ''@dz23.local''',
  'WHERE u.id = _user_id AND u.id = private.brizu_conta_da_entrada_whatsapp(_fone)');

-- "baixar meus dados": o número que a conta perdeu
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''telefone'', u.phone,',
  '''telefone'', u.phone,
           ''telefone_guardado'', (SELECT g.telefone FROM private.brizu_conta_guardada AS g WHERE g.user_id = u.id),
           ''email_a_confirmar'', (SELECT e.email FROM private.brizu_email_a_confirmar AS e WHERE e.user_id = u.id),');

-- ficha anonimizada: o número dela também sai daqui
CREATE FUNCTION private.brizu_conta_guardada_sem_anonimizada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.brizu_conta_guardada WHERE fichas @> ARRAY[NEW.id];
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_conta_guardada_sem_anonimizada() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_conta_guardada_sem_anonimizada
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (NEW.anonimizada_em IS NOT NULL AND OLD.anonimizada_em IS NULL)
  EXECUTE FUNCTION private.brizu_conta_guardada_sem_anonimizada();

-- a ligação automática: eram 12 meses (20261124002930); agora a regra é a da 3279
CREATE OR REPLACE FUNCTION private.brizu_ficha_liga_sozinha(_client uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  -- vale para toda prova de telefone, por SMS ou por WhatsApp; ficha que está nascendo ainda não está na tabela
  SELECT NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
                      WHERE p.user_id = _uid AND p.canal = 'phone')
      OR NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = _client)
      OR private.brizu_ficha_a_conferir_desde(_client) IS NULL
$$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
