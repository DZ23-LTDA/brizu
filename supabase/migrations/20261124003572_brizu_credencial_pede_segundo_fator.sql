-- Conta com segundo fator: trocar senha, telefone, login ligado ou o próprio fator pede uma liberação da sessão que o conferiu.
--
-- O Auth só cobra o segundo fator que ele conhece, o aplicativo. Com o código por e-mail do Brizu (003414), quem tinha só a senha era
-- recusado na API, mas chamava o Auth direto. E três liberações que já existiam valiam pela CONTA, por alguns minutos: o primeiro e-mail
-- (003447), a troca de telefone (003497) e o fim do resgate (003445). Quem tinha outra sessão aberta repetia o pedido DELE em laço, e
-- passava quando a pessoa pedia o dela.
--   1. A liberação nasce na sessão que provou o segundo fator há até 15 minutos, nunca numa de suporte. É de uma conta, um tipo e um
--      valor, vale 2 minutos e uma mudança só.
--   2. O Auth não diz ao banco que sessão pediu. Por isso:
--      - senha: a mesma chamada leva um segredo em user_metadata. Um gatilho o tira antes de gravar, certo ou errado, e o último, no fim da
--        transação, desfaz a troca que não o trouxe. Se o Auth passar a gravar os dois em transações separadas, toda troca é recusada;
--      - aplicativo: o segredo vai no nome, também tirado antes de gravar. Depois só aquele fator pode passar a valer, por 10 minutos;
--      - telefone: só o número pedido, no pedido do código e na confirmação, que tem 1 hora. O Auth manda o SMS antes de gravar, então o
--        envio pergunta antes (brizu_sms_da_troca): sem liberação não sai SMS, e cada uma manda um só;
--      - Google e Apple: só o login com o e-mail verificado da própria conta, por 10 minutos.
--   3. Primeiro e-mail e fim do resgate: a liberação nasce no servidor, com o e-mail e o segredo. Ali a pessoa não tem segundo fator.
--      Nos 30 segundos seguintes nenhuma outra transação do Auth muda credencial: um pedido já em andamento chegaria por último e ganharia.
--   4. Conta sem segundo fator não muda, a não ser nesses dois casos e no telefone de quem tem o corte por aparelho.
--   5. Desligar o código por e-mail sem o aplicativo no lugar pede a conferência da própria sessão.
--   6. As funções do banco (resgate, exclusão, número provado) passam: só rodam pelo servidor, que já conferiu.
-- LIMITE: a troca recusada no fim da transação pode já ter mandado o e-mail "sua senha mudou": o Auth o envia antes de concluir.
-- Depois das 20261124003453, 20261124003497, 20261124003513 e 20261124003538.
-- Prova: tests/sql/segundo-fator-na-credencial.sql e scripts/db/prova-segundo-fator-no-auth.sh. Roteiro: item 1.202.
-- Rollback: docs/deploy/rollback/20261124003572-desfaz-credencial-pede-segundo-fator.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_recusa_por_suporte(uuid,text)') IS NULL
     OR to_regprocedure('public.brizu_liberar_troca_de_telefone()') IS NULL
     OR to_regprocedure('private.brizu_guarda_fator_novo()') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003453 (suporte), a 20261124003497 (aparelho) e a 20261124003538 (fator)';
  END IF;
END $$;

-- ── a liberação ──────────────────────────────────────────────────────────────────────────
CREATE TABLE private.brizu_liberacoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- nula quando quem libera é o servidor
  sessao uuid,
  tipo text NOT NULL CHECK (tipo IN ('senha', 'email', 'telefone', 'identidade', 'aplicativo', 'desligar_aplicativo')),
  valor text,
  segredo_hash bytea,
  vale_ate timestamptz NOT NULL,
  usada_em timestamptz,
  -- cada liberação de telefone manda um SMS só
  sms_em timestamptz,
  transacao xid8,
  UNIQUE NULLS NOT DISTINCT (user_id, sessao, tipo)
);
ALTER TABLE private.brizu_liberacoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_liberacoes FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_liberacoes IS
  'Brizu 3572: mudança de credencial liberada, por conta, sessão, tipo e valor. Do segredo, só o resumo.';

CREATE FUNCTION private.brizu_nova_liberacao(_usuario uuid, _sessao uuid, _tipo text, _valor text, _prazo interval, _com_segredo boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_segredo constant text := CASE WHEN _com_segredo THEN encode(extensions.gen_random_bytes(32), 'hex') END;
BEGIN
  INSERT INTO private.brizu_liberacoes AS l (user_id, sessao, tipo, valor, segredo_hash, vale_ate)
  VALUES (_usuario, _sessao, _tipo, _valor, sha256(convert_to(v_segredo, 'UTF8')), clock_timestamp() + _prazo)
  ON CONFLICT (user_id, sessao, tipo) DO UPDATE
    SET valor = EXCLUDED.valor, segredo_hash = EXCLUDED.segredo_hash, vale_ate = EXCLUDED.vale_ate,
        usada_em = NULL, sms_em = NULL, transacao = NULL;
  RETURN v_segredo;
END;
$$;

CREATE FUNCTION private.brizu_em_fim_de_resgate(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_resgates r WHERE r.user_id = _usuario AND r.estado = 'liberado' AND r.liberacao_ate > now());
$$;

-- O primeiro e-mail ou o resgate acabou de ser concluído por outra transação. Um pedido de quem tinha sessão, já em andamento no Auth,
-- chega logo depois, quando a conta deixou de pedir liberação: sem isto, a senha dele ficava no lugar da nova
-- 30 segundos: três vezes o tempo máximo de um pedido no Auth (GOTRUE_API_MAX_REQUEST_DURATION, 10 s de fábrica na 2.197)
CREATE FUNCTION private.brizu_acabou_de_concluir(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_liberacoes l
                  WHERE l.user_id = _usuario AND l.tipo = 'email' AND l.usada_em > clock_timestamp() - interval '30 seconds'
                    AND l.transacao IS DISTINCT FROM pg_current_xact_id());
$$;

-- as que ainda servem para esta conta e este tipo. Encerrada a sessão, a liberação dela acaba
-- No fim do resgate só vale a do servidor: quem tomou a conta pode ter sessão e segundo fator nela
CREATE FUNCTION private.brizu_liberacoes_abertas(_usuario uuid, _tipo text)
RETURNS SETOF private.brizu_liberacoes
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT l.* FROM private.brizu_liberacoes l
   WHERE l.user_id = _usuario AND l.tipo = _tipo AND l.usada_em IS NULL AND l.vale_ate > clock_timestamp()
     AND (l.sessao IS NULL OR NOT private.brizu_em_fim_de_resgate(_usuario))
     AND (l.sessao IS NULL OR EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = l.sessao AND s.user_id = l.user_id
                                         AND (s.not_after IS NULL OR s.not_after > now())));
$$;

CREATE FUNCTION private.brizu_usar_liberacao(_usuario uuid, _tipo text, _valor text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- "usada_em IS NULL" de novo: de duas mudanças ao mesmo tempo, a segunda espera aqui e não encontra
  UPDATE private.brizu_liberacoes l SET usada_em = clock_timestamp(), transacao = pg_current_xact_id()
   WHERE l.usada_em IS NULL
     AND l.id = (SELECT a.id FROM private.brizu_liberacoes_abertas(_usuario, _tipo) a WHERE a.valor = _valor LIMIT 1);
  RETURN FOUND;
END;
$$;

-- a conta só troca de telefone com liberação. É a mesma pergunta para o gatilho e para o envio do SMS
CREATE FUNCTION private.brizu_telefone_pede_liberacao(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT public.brizu_segundo_fator_da_conta(_usuario) <> 'nenhum' OR private.brizu_em_fim_de_resgate(_usuario)
      OR private.brizu_acabou_de_concluir(_usuario)
      OR private.brizu_conta_so_de_whatsapp(_usuario)
      OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario);
$$;

-- O Auth manda o SMS antes de gravar o pedido: a recusa do gatilho chega depois do envio, e desfaz até a espera de 60 segundos dele. Quem
-- repetisse o pedido gastaria o limite de SMS da pessoa. Por isso o envio pergunta aqui antes de contar e de mandar:
-- "livre": a conta não pede liberação; "pode": gastou a vez de uma liberação deste número; "ja_enviado": a liberação deste número já mandou
-- o dela, e outro código apagaria o que a pessoa vai digitar; "sem_liberacao": o banco recusaria a troca
CREATE FUNCTION public.brizu_sms_da_troca(_usuario uuid, _numero text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.brizu_telefone_pede_liberacao(_usuario) THEN RETURN 'livre'; END IF;
  UPDATE private.brizu_liberacoes l SET sms_em = pg_catalog.clock_timestamp()
   WHERE l.sms_em IS NULL AND l.usada_em IS NULL
     AND l.id = (SELECT a.id FROM private.brizu_liberacoes_abertas(_usuario, 'telefone') a WHERE a.valor = _numero AND a.sms_em IS NULL LIMIT 1);
  IF FOUND THEN RETURN 'pode'; END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(_usuario, 'telefone') a WHERE a.valor = _numero) THEN RETURN 'ja_enviado'; END IF;
  RETURN 'sem_liberacao';
END;
$$;
COMMENT ON FUNCTION public.brizu_sms_da_troca(uuid, text) IS
  'Brizu 3572: o envio do SMS da troca de telefone pergunta antes de contar e de mandar. livre, pode, ja_enviado ou sem_liberacao. Só o servidor.';

-- a sessão provou o segundo fator da conta há até 15 minutos
CREATE FUNCTION private.brizu_sessao_provou_o_fator(_usuario uuid, _sessao uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM auth.sessions s
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM private.brizu_segundo_fator_email e WHERE e.user_id = s.user_id) AS email) f
      CROSS JOIN LATERAL (
        SELECT c.confirmada_em AS em FROM private.brizu_sessao_confirmada c
         WHERE c.session_id = s.id AND c.user_id = s.user_id
           AND (c.meio IN ('chave', 'recuperacao') OR (c.meio = 'codigo_email' AND f.email))
        UNION ALL
        -- como na entrada: com o código por e-mail ligado, o aplicativo sozinho não basta
        SELECT a.updated_at FROM auth.mfa_amr_claims a
         WHERE a.session_id = s.id AND NOT f.email AND a.authentication_method IN ('totp', 'mfa/phone', 'mfa/webauthn')
      ) c
     WHERE s.id = _sessao AND s.user_id = _usuario
       AND c.em > clock_timestamp() - interval '15 minutes'
       AND NOT EXISTS (SELECT 1 FROM private.brizu_sessoes_de_suporte x WHERE x.session_id = s.id));
$$;

CREATE FUNCTION public.brizu_liberar_credencial(_tipo text, _valor text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant uuid := (auth.jwt() ->> 'session_id')::uuid;
  v_valor text;
  v_prazo interval := '2 minutes';
  v_tem_fator boolean;
  v_por_aparelho boolean;
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR NOT public.brizu_sessao_viva() OR private.brizu_em_suporte() THEN
    RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501';
  END IF;
  v_valor := CASE
    WHEN _tipo IN ('senha', 'aplicativo') THEN ''
    WHEN _tipo = 'telefone' THEN pg_catalog.substring(pg_catalog.regexp_replace(_valor, '\D', '', 'g'), '^\d{10,15}$')
    WHEN _tipo = 'identidade' THEN pg_catalog.substring(_valor, '^(?:google|apple)$')
    WHEN _tipo = 'desligar_aplicativo' THEN (SELECT f.id::text FROM auth.mfa_factors f WHERE f.user_id = v_conta AND f.id::text = _valor)
  END;
  IF v_valor IS NULL THEN RAISE EXCEPTION 'pedido inválido' USING ERRCODE = '22023'; END IF;

  v_por_aparelho := _tipo = 'telefone' AND (private.brizu_conta_so_de_whatsapp(v_conta)
                    OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = v_conta));
  -- o telefone da conta leva o de todas as fichas: só quem vê a conta toda o troca (20261124003497)
  IF v_por_aparelho AND public.brizu_sessao_ve_desde() <> '-infinity' THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'aparelho');
  END IF;
  v_tem_fator := public.brizu_segundo_fator_da_conta(v_conta) <> 'nenhum';
  IF v_tem_fator AND NOT private.brizu_sessao_provou_o_fator(v_conta, v_sessao) THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'confirmar');
  END IF;
  -- o banco recusaria: a tela diz para esperar, em vez de um erro sem explicação
  IF NOT v_tem_fator AND private.brizu_acabou_de_concluir(v_conta) THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'aguarde');
  END IF;
  IF NOT v_tem_fator AND NOT v_por_aparelho THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'livre');
  END IF;

  IF _tipo = 'identidade' THEN
    v_prazo := '10 minutes';
  ELSIF _tipo = 'telefone' AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_conta AND u.phone_change = v_valor) THEN
    -- o código deste número já foi pedido: falta digitar
    v_prazo := '1 hour';
  ELSIF _tipo = 'aplicativo' THEN
    -- fator por conferir, de quem quer que seja, ocupa a lista e o nome, e o Auth recusaria o novo
    DELETE FROM auth.mfa_factors f WHERE f.user_id = v_conta AND f.status::text <> 'verified';
  END IF;
  RETURN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('situacao', 'liberada', 'segredo',
           private.brizu_nova_liberacao(v_conta, v_sessao, _tipo, v_valor, v_prazo, _tipo IN ('senha', 'aplicativo'))));
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_credencial(text, text) IS
  'Brizu 3572: libera UMA mudança de credencial para a sessão que chama. situacao: livre, liberada, confirmar, aparelho ou aguarde.';

CREATE FUNCTION public.brizu_liberar_primeiro_email(_user_id uuid, _email text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.brizu_conta_so_de_whatsapp(_user_id)
     OR NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                     WHERE p.user_id = _user_id AND p.acao = 'email' AND p.liberacao_ate > pg_catalog.now()) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_nova_liberacao(_user_id, NULL, 'email', pg_catalog.lower(_email), '2 minutes', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_liberar_primeiro_email(uuid, text) IS
  'Brizu 3572: o segredo que grava este e-mail, já provado, e a senha na conta só de WhatsApp. Só o servidor.';

-- ── o que o Auth grava ───────────────────────────────────────────────────────────────────
-- As rotinas, a manutenção e a API (authenticator) ficam de fora, e isso não reabre a falha: a API não tem privilégio de gravar nas três
-- tabelas do Auth, só chama função nossa. Das que gravam nelas, a pessoa só alcança brizu_liberar_credencial, que tira fator por conferir
-- de quem já provou o dela, e as duas respostas "não fui eu" do WhatsApp, que não agem em conta com segundo fator. As outras são do
-- servidor. A lista é fechada em tests/sql/segundo-fator-na-credencial.sql: função nova que grave ali reprova até ser conferida.
-- A conta desarmada (dz23_identity_verified) muda dentro do Auth, por função nossa
CREATE FUNCTION private.brizu_auth_muda_a_conta(_usuario uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT session_user NOT IN ('authenticator', 'postgres', 'supabase_admin')
     AND current_setting('brizu.desarme', true) IS DISTINCT FROM _usuario::text;
$$;

CREATE FUNCTION private.brizu_recusar_mudanca()
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = 'falta_segundo_fator';
END;
$$;

-- sai sempre, certo ou errado, venha de quem vier
CREATE FUNCTION private.brizu_tira_o_segredo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_segredo text;
BEGIN
  IF NOT coalesce(NEW.raw_user_meta_data ? 'brizu_liberacao', false) THEN RETURN NEW; END IF;
  v_segredo := NEW.raw_user_meta_data ->> 'brizu_liberacao';
  NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'brizu_liberacao';
  IF TG_OP = 'UPDATE' THEN
    UPDATE private.brizu_liberacoes l SET usada_em = clock_timestamp(), transacao = pg_current_xact_id()
     WHERE l.usada_em IS NULL AND l.segredo_hash = sha256(convert_to(v_segredo, 'UTF8'))
       AND l.id IN (SELECT a.id FROM private.brizu_liberacoes_abertas(NEW.id, 'senha') a
                    UNION ALL SELECT a.id FROM private.brizu_liberacoes_abertas(NEW.id, 'email') a);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.brizu_exige_liberacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_fechada boolean;
  v_pedido constant boolean := coalesce(NEW.phone_change, '') <> '' AND NEW.phone_change IS DISTINCT FROM OLD.phone_change;
BEGIN
  IF NOT private.brizu_auth_muda_a_conta(OLD.id) THEN RETURN NEW; END IF;
  v_fechada := public.brizu_segundo_fator_da_conta(OLD.id) <> 'nenhum' OR private.brizu_em_fim_de_resgate(OLD.id)
               OR private.brizu_acabou_de_concluir(OLD.id);

  IF v_fechada OR private.brizu_conta_so_de_whatsapp(OLD.id) THEN
    -- sem liberação aberta, para já aqui. Com ela, quem decide é o segredo, no fim da transação
    IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password
       AND NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(OLD.id, 'senha'))
       AND NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(OLD.id, 'email')) THEN
      PERFORM private.brizu_recusar_mudanca();
    END IF;
    IF (NEW.email IS DISTINCT FROM OLD.email
        AND NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(OLD.id, 'email') l WHERE l.valor = lower(NEW.email)))
       -- nenhuma tela pede a troca de e-mail por link
       OR (coalesce(NEW.email_change, '') <> '' AND NEW.email_change IS DISTINCT FROM OLD.email_change) THEN
      PERFORM private.brizu_recusar_mudanca();
    END IF;
  END IF;

  IF (NEW.phone IS DISTINCT FROM OLD.phone OR v_pedido) AND private.brizu_telefone_pede_liberacao(OLD.id) THEN
    IF NEW.phone IS DISTINCT FROM OLD.phone THEN
      IF NOT private.brizu_usar_liberacao(OLD.id, 'telefone', coalesce(NEW.phone, '')) THEN PERFORM private.brizu_recusar_mudanca(); END IF;
    ELSE
      -- pedido o código, a pessoa tem 1 hora para digitar
      UPDATE private.brizu_liberacoes l SET vale_ate = clock_timestamp() + interval '1 hour'
       WHERE l.id IN (SELECT a.id FROM private.brizu_liberacoes_abertas(OLD.id, 'telefone') a WHERE a.valor = NEW.phone_change);
      IF NOT FOUND THEN PERFORM private.brizu_recusar_mudanca(); END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- fim da transação: a senha ou o e-mail mudou, e o segredo tem de ter vindo junto
CREATE FUNCTION private.brizu_confere_o_segredo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_email constant boolean := NEW.email IS DISTINCT FROM OLD.email;
BEGIN
  IF NOT private.brizu_auth_muda_a_conta(OLD.id)
     OR (NEW.encrypted_password IS NOT DISTINCT FROM OLD.encrypted_password AND NOT v_email)
     -- a conta como estava antes: o e-mail novo já a tirou do grupo
     OR NOT (coalesce(OLD.email, '') ~* '^wa_.*@dz23\.local$' OR private.brizu_em_fim_de_resgate(OLD.id)
             OR public.brizu_segundo_fator_da_conta(OLD.id) <> 'nenhum') THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes l
                  WHERE l.user_id = OLD.id AND l.transacao = pg_current_xact_id()
                    -- o segredo do e-mail leva a senha junto, mas não vale só para ela: a conta tem de terminar com aquele e-mail
                    AND ((l.tipo = 'email' AND l.valor = (SELECT lower(u.email) FROM auth.users u WHERE u.id = OLD.id))
                         OR (l.tipo = 'senha' AND NOT v_email))) THEN
    PERFORM private.brizu_recusar_mudanca();
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.brizu_exige_liberacao_do_login()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_conta constant uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.user_id ELSE OLD.user_id END;
BEGIN
  -- entrar com um login já ligado só atualiza a linha
  IF TG_OP = 'UPDATE' AND NEW.user_id = OLD.user_id AND NEW.provider = OLD.provider AND NEW.provider_id = OLD.provider_id THEN RETURN NEW; END IF;
  IF NOT private.brizu_auth_muda_a_conta(v_conta)
     -- a conta que está saindo inteira leva os logins junto
     OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_conta)
     OR (public.brizu_segundo_fator_da_conta(v_conta) = 'nenhum' AND NOT private.brizu_em_fim_de_resgate(v_conta)
         AND NOT private.brizu_acabou_de_concluir(v_conta)) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  -- o e-mail e o telefone da própria conta, que o Auth registra ao gravar a senha ou o número: quem decide é o gatilho de auth.users
  IF TG_OP = 'INSERT' AND NEW.provider IN ('email', 'phone') AND NEW.provider_id = NEW.user_id::text THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW.identity_data ->> 'email_verified' = 'true'
     AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_conta AND u.email_confirmed_at IS NOT NULL
                    AND lower(u.email) = lower(NEW.identity_data ->> 'email'))
     AND private.brizu_usar_liberacao(v_conta, 'identidade', NEW.provider) THEN
    RETURN NEW;
  END IF;
  PERFORM private.brizu_recusar_mudanca();
END;
$$;

CREATE FUNCTION private.brizu_exige_liberacao_do_fator()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_conta constant uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.user_id ELSE OLD.user_id END;
  v_segredo text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_segredo := substring(NEW.friendly_name, ' #([0-9a-f]{64})$');
    NEW.friendly_name := regexp_replace(NEW.friendly_name, ' #[0-9a-f]{64}$', '');
  END IF;
  IF NOT private.brizu_auth_muda_a_conta(v_conta)
     OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_conta)
     OR (public.brizu_segundo_fator_da_conta(v_conta) = 'nenhum' AND NOT private.brizu_acabou_de_concluir(v_conta)) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- a liberação passa a ser deste fator, com 10 minutos para digitar o código
    UPDATE private.brizu_liberacoes l
       SET valor = NEW.id::text, segredo_hash = NULL, vale_ate = clock_timestamp() + interval '10 minutes'
     WHERE l.usada_em IS NULL AND l.segredo_hash = sha256(convert_to(v_segredo, 'UTF8'))
       AND l.id IN (SELECT a.id FROM private.brizu_liberacoes_abertas(v_conta, 'aplicativo') a);
    IF NOT FOUND THEN PERFORM private.brizu_recusar_mudanca(); END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id <> OLD.user_id
       OR (NEW.status::text = 'verified' AND OLD.status::text <> 'verified'
           AND NOT private.brizu_usar_liberacao(v_conta, 'aplicativo', OLD.id::text)) THEN
      PERFORM private.brizu_recusar_mudanca();
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status::text = 'verified' THEN
    IF NOT private.brizu_usar_liberacao(v_conta, 'desligar_aplicativo', OLD.id::text) THEN PERFORM private.brizu_recusar_mudanca(); END IF;
  -- o Auth deixa qualquer sessão tirar fator por conferir: o que a pessoa está cadastrando fica. Sem erro, porque a faxina dele, que é
  -- de todas as contas, também passa aqui
  ELSIF EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(v_conta, 'aplicativo') a WHERE a.valor = OLD.id::text) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;

-- sem permissão para um dos gatilhos a migração para aqui, e nada muda: um aviso deixaria a brecha aberta em silêncio
CREATE TRIGGER ab_brizu_exige_liberacao BEFORE UPDATE OF encrypted_password, email, phone, email_change, phone_change ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_liberacao();
CREATE TRIGGER ab_brizu_tira_o_segredo BEFORE INSERT OR UPDATE OF raw_user_meta_data ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_tira_o_segredo();
CREATE CONSTRAINT TRIGGER zz_brizu_confere_o_segredo AFTER UPDATE OF encrypted_password, email ON auth.users
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.brizu_confere_o_segredo();
CREATE TRIGGER ab_brizu_exige_liberacao BEFORE INSERT OR UPDATE OR DELETE ON auth.identities
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_liberacao_do_login();
CREATE TRIGGER ab_brizu_exige_liberacao BEFORE INSERT OR UPDATE OR DELETE ON auth.mfa_factors
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_liberacao_do_fator();

-- ── o que já existia ─────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3572: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
-- o telefone de quem tem o corte por aparelho: da conta por 1 hora para o número e a sessão
SELECT pg_temp.trocar(
  'private.brizu_recusa_por_numero(uuid,text)',
  'NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _usuario AND c.troca_de_telefone_ate > now())',
  'NOT EXISTS (SELECT 1 FROM private.brizu_liberacoes_abertas(_usuario, ''telefone''))');
DROP FUNCTION public.brizu_liberar_troca_de_telefone();
ALTER TABLE private.brizu_contas_por_aparelho DROP COLUMN troca_de_telefone_ate;
SELECT pg_temp.trocar(
  'public.brizu_abrir_conclusao_do_resgate(text)',
  '''email_novo'', v_r.email_novo)',
  '''email_novo'', v_r.email_novo,
    ''segredo'', private.brizu_nova_liberacao(v_r.user_id, NULL, ''email'', pg_catalog.lower(v_r.email_novo), ''2 minutes'', true))');
-- o dono verdadeiro provou o e-mail de uma conta que outra pessoa abriu: a senha e os fatores dela caem, dentro do Auth
SELECT pg_temp.trocar(
  'private.brizu_cadastro_desarmar_conta(uuid)',
  '  UPDATE auth.users SET encrypted_password = '''' WHERE',
  '  PERFORM pg_catalog.set_config(''brizu.desarme'', _user_id::text, true);
  UPDATE auth.users SET encrypted_password = '''' WHERE');
-- desligar o código por e-mail é do servidor, que só pedia login recente
SELECT pg_temp.trocar(
  'public.brizu_desligar_codigo_por_email(uuid,uuid)',
  'DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;',
  '-- 003572: sem o aplicativo no lugar, a conta fica só com a senha
  IF public.brizu_segundo_fator_da_conta(_user_id) = ''email''
     AND NOT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'')
     AND NOT private.brizu_sessao_provou_o_fator(_user_id, _sessao) THEN
    PERFORM private.brizu_recusar_mudanca();
  END IF;
  DELETE FROM private.brizu_segundo_fator_email e WHERE e.user_id = _user_id;');
-- o prazo, na lista única (20261124003382)
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_liberacoes'', ''vale_ate < pg_catalog.now() - interval ''''1 day''''''),');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

REVOKE ALL ON FUNCTION private.brizu_nova_liberacao(uuid, uuid, text, text, interval, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_liberacoes_abertas(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_usar_liberacao(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_sessao_provou_o_fator(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_auth_muda_a_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_acabou_de_concluir(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_em_fim_de_resgate(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_recusar_mudanca() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_tira_o_segredo() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_exige_liberacao() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_confere_o_segredo() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_exige_liberacao_do_login() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_exige_liberacao_do_fator() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_liberar_credencial(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_credencial(text, text) TO authenticated;
REVOKE ALL ON FUNCTION private.brizu_telefone_pede_liberacao(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_sms_da_troca(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sms_da_troca(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_liberar_primeiro_email(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_primeiro_email(uuid, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
