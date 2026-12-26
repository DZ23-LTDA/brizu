-- R64 (LGPD, art. 6º, III, e art. 16): o dado pessoal que perdeu a finalidade sai sozinho.
--
-- Ficavam para sempre: o telefone nos códigos de entrada (wa_otp_codes), o e-mail nos
-- desafios de passkey que ninguém concluiu, o aparelho de quem saiu ou excluiu a conta
-- (device_tokens), os registros de erro (error_logs) e o telefone antigo guardado só
-- para desfazer a 20261124002880. E a avaliação pública mantinha o nome de quem excluiu
-- a conta ou teve a ficha anonimizada.
--
--  1. private.brizu_descartar_vencidos(): UMA lista de tabelas e prazos, em lotes, de
--     hora em hora. Cada tabela numa subtransação: uma falha não para as outras e fica
--     em platform_audit_log, só com o SQLSTATE (a mensagem pode citar dado).
--       wa_otp_codes            1 hora depois de vencer (o limite de envios olha 10 minutos)
--       passkey_challenges      1 hora depois de vencer
--       device_tokens           a linha inativa (troca de dono, vínculo que caiu)
--       error_logs              90 dias
--       brizu_r49_antes e brizu_r49_provas_antes   30 dias, a janela de desfazer a 2880
--         (como a 20261124002650 já faz com a cópia da 2390). As tabelas ficam, vazias.
--  2. Sair da conta apaga o aparelho, em vez de marcar inativo.
--  3. Excluir a conta apaga aparelhos, desafios e a cópia do telefone, tira a conta dos
--     registros de erro e troca o nome da avaliação por "Cliente". Anonimizar a ficha
--     troca o nome da avaliação daquele estabelecimento. Nota e comentário ficam.
--  4. demo_requests: ninguém mais grava pela API. O app não usa a tabela.
--  5. public.lgpd_apagar_da_newsletter(): apaga a pedido. SEM prazo automático, por decisão
--     da dona (26/12/2026): o e-mail fica até a pessoa sair da lista.
--
-- Limite: a resposta pública do estabelecimento pode citar o nome da pessoa. O texto é
-- do estabelecimento e não é alterado.
-- A cópia da 2880 não tem data em brizu_r49_provas_antes: conta a partir desta migração.
--
-- Rollback: docs/deploy/rollback/20261124003382-desfaz-descarte-do-que-venceu.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. o descarte ---------------------------------------------------------------
ALTER TABLE private.brizu_r49_provas_antes
  ADD COLUMN gravado_em timestamptz NOT NULL DEFAULT pg_catalog.now();

CREATE FUNCTION private.brizu_descartar_vencidos(_lote integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
SET lock_timeout TO '5s'
AS $fn$
DECLARE
  v_alvo record;
  v_n integer;
  v_estado text;
  v_apagados jsonb := '{}'::jsonb;
  v_falhas jsonb := '{}'::jsonb;
BEGIN
  IF _lote IS NULL OR _lote < 1 OR _lote > 50000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'lote_invalido';
  END IF;

  FOR v_alvo IN
    SELECT * FROM (VALUES
      ('public.wa_otp_codes', 'expires_at < pg_catalog.now() - interval ''1 hour'''),
      ('public.passkey_challenges', 'expires_at < pg_catalog.now() - interval ''1 hour'''),
      ('public.device_tokens', 'NOT is_active'),
      ('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),
      ('private.brizu_r49_antes', 'gravado_em < pg_catalog.now() - interval ''30 days'''),
      ('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days''')
    ) AS a (tabela, vencido)
  LOOP
    BEGIN
      -- SKIP LOCKED: a linha em uso fica para a próxima hora, sem fazer ninguém esperar
      EXECUTE pg_catalog.format(
        'DELETE FROM %1$s WHERE ctid = ANY (ARRAY(SELECT ctid FROM %1$s WHERE %2$s LIMIT $1 FOR UPDATE SKIP LOCKED))',
        v_alvo.tabela, v_alvo.vencido) USING _lote;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        v_apagados := v_apagados || pg_catalog.jsonb_build_object(v_alvo.tabela, v_n);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
      v_falhas := v_falhas || pg_catalog.jsonb_build_object(v_alvo.tabela, v_estado);
    END;
  END LOOP;

  -- a mesma falha entra uma vez por dia, não de hora em hora
  IF v_falhas <> '{}'::jsonb THEN
    INSERT INTO public.platform_audit_log (action, actor_id, metadata)
    SELECT 'lgpd.descarte.falhou', NULL, v_falhas
     WHERE NOT EXISTS (
       SELECT 1 FROM public.platform_audit_log AS l
        WHERE l.action = 'lgpd.descarte.falhou' AND l.metadata = v_falhas
          AND l.created_at > pg_catalog.now() - interval '1 day');
  END IF;
  RETURN pg_catalog.jsonb_build_object('apagados', v_apagados, 'falhas', v_falhas);
END;
$fn$;
COMMENT ON FUNCTION private.brizu_descartar_vencidos(integer) IS
  'LGPD (R64): apaga, em lotes, o dado pessoal que venceu. A lista de tabelas e prazos é a desta função. Tabela que falha não para as outras e vira lgpd.descarte.falhou em platform_audit_log.';
ALTER FUNCTION private.brizu_descartar_vencidos(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_descartar_vencidos(integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_agendar_descarte_do_que_venceu()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_descarte_do_que_venceu: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-descarte-do-que-venceu') THEN
    PERFORM cron.unschedule('brizu-descarte-do-que-venceu');
  END IF;
  PERFORM cron.schedule(
    'brizu-descarte-do-que-venceu',
    '33 * * * *',
    'SELECT private.brizu_descartar_vencidos();'
  );
  RETURN true;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_agendar_descarte_do_que_venceu() IS
  'LGPD (R64): agenda a rotina brizu-descarte-do-que-venceu (minuto 33 de cada hora). Devolve false, com aviso, se o pg_cron faltar.';
ALTER FUNCTION private.brizu_agendar_descarte_do_que_venceu() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_agendar_descarte_do_que_venceu() FROM PUBLIC, anon, authenticated, service_role;

-- 2. sair da conta apaga o aparelho --------------------------------------------
-- Igual à da 20261124002120, com DELETE no lugar de is_active = false.
CREATE OR REPLACE FUNCTION public.desativar_token_aparelho(p_token text, p_user uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_linhas integer;
BEGIN
  IF p_user IS NULL OR p_token IS NULL
     OR btrim(p_token) = '' OR p_token <> btrim(p_token) OR char_length(p_token) > 4096 THEN
    RAISE EXCEPTION 'token_invalido' USING ERRCODE = '22023';
  END IF;
  -- a mesma fila do registro: o logout e um registro do mesmo aparelho não se
  -- cruzam (quem chega depois vale)
  PERFORM pg_advisory_xact_lock(hashtextextended(p_token, 0)); -- fila do token (logout)

  -- só as linhas desta pessoa; linha de outra conta com o mesmo token (tablet
  -- compartilhado) não é tocada: quem a tira é a troca de dono no registro
  DELETE FROM public.device_tokens
   WHERE token = p_token
     AND user_id = p_user;
  GET DIAGNOSTICS v_linhas = ROW_COUNT;
  RETURN v_linhas;
END;
$fn$;
COMMENT ON FUNCTION public.desativar_token_aparelho(text, uuid) IS
  'Logout: apaga o token de push do aparelho só nas linhas desta conta, com a mesma trava por token do registro. Devolve quantas linhas apagou. Só service_role.';

-- o aparelho cai com a conta. Antes, sai o que já ficou sem conta
LOCK TABLE public.device_tokens IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM public.device_tokens AS d
 WHERE NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = d.user_id);
ALTER TABLE public.device_tokens
  ADD CONSTRAINT device_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE;

-- 3. excluir a conta e anonimizar a ficha -----------------------------------------
-- A guarda da avaliação recusava a conta apagada pelo próprio serviço de Auth (painel
-- do Supabase): lá não há papel de API, e até o SET NULL da chave dava erro. O resto é
-- igual ao schema inicial.
CREATE OR REPLACE FUNCTION private.enforce_shop_review_update_fields() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'review_identity_is_immutable' USING ERRCODE = '42501';
  END IF;

  IF public.is_shop_manager(OLD.shop_id, caller) THEN
    IF ROW(NEW.author_name, NEW.rating, NEW.comment,
           NEW.customer_reply, NEW.customer_replied_at)
       IS DISTINCT FROM
       ROW(OLD.author_name, OLD.rating, OLD.comment,
           OLD.customer_reply, OLD.customer_replied_at) THEN
      RAISE EXCEPTION 'manager_may_only_change_owner_reply' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF caller IS NOT NULL AND caller = OLD.user_id THEN
    IF ROW(NEW.owner_reply, NEW.owner_replied_at)
       IS DISTINCT FROM ROW(OLD.owner_reply, OLD.owner_replied_at) THEN
      RAISE EXCEPTION 'reviewer_may_not_change_owner_reply' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'review_update_forbidden' USING ERRCODE = '42501';
END;
$$;

CREATE FUNCTION private.brizu_descartar_dados_da_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  UPDATE public.shop_reviews SET author_name = 'Cliente'
   WHERE user_id = OLD.id AND author_name <> 'Cliente';
  DELETE FROM public.passkey_challenges
   WHERE user_id = OLD.id OR pg_catalog.lower(email) = pg_catalog.lower(NULLIF(OLD.email, ''));
  -- sem chave estrangeira de propósito: gravar um erro não pode falhar porque a conta sumiu
  UPDATE public.error_logs SET user_id = NULL WHERE user_id = OLD.id;
  DELETE FROM private.brizu_r49_provas_antes WHERE user_id = OLD.id;
  RETURN OLD;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_descartar_dados_da_conta() IS
  'LGPD (R64): ao excluir a conta, tira o nome da avaliação e apaga o que não tem chave para auth.users.';
ALTER FUNCTION private.brizu_descartar_dados_da_conta() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_descartar_dados_da_conta() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_descartar_dados_da_conta
  BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_descartar_dados_da_conta();

-- Gatilho, e não mais uma linha em lgpd_anonimizar_ficha: vale mesmo que a função seja
-- recriada a partir de um texto antigo (como brizu_r49_apagar_copia, 20261124002880).
-- A conta vem de OLD: a anonimização desliga a ficha no mesmo comando.
CREATE FUNCTION private.brizu_avaliacao_sem_nome_ao_anonimizar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  UPDATE public.shop_reviews SET author_name = 'Cliente'
   WHERE shop_id = NEW.shop_id AND user_id IN (OLD.auth_user_id, OLD.user_id) AND author_name <> 'Cliente';
  RETURN NEW;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_avaliacao_sem_nome_ao_anonimizar() IS
  'LGPD (R64): ficha anonimizada, a avaliação daquele estabelecimento fica sem o nome.';
ALTER FUNCTION private.brizu_avaliacao_sem_nome_ao_anonimizar() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_avaliacao_sem_nome_ao_anonimizar() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_avaliacao_sem_nome_ao_anonimizar
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_avaliacao_sem_nome_ao_anonimizar();

-- o que já aconteceu: avaliação de conta excluída antes desta migração
UPDATE public.shop_reviews SET author_name = 'Cliente'
 WHERE user_id IS NULL AND author_name <> 'Cliente';
UPDATE public.error_logs AS e SET user_id = NULL
 WHERE e.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = e.user_id);
DELETE FROM private.brizu_r49_provas_antes AS p
 WHERE NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p.user_id);

-- 4. demo_requests só pelo servidor --------------------------------------------------
DROP POLICY "Anyone can request demo" ON public.demo_requests;
DROP POLICY "Auth can request demo" ON public.demo_requests;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.demo_requests FROM PUBLIC, anon, authenticated;

-- 5. newsletter: apagar a pedido -------------------------------------------------------
CREATE FUNCTION public.lgpd_apagar_da_newsletter(_ator_id uuid, _email text, _so_contar boolean)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_email text := pg_catalog.lower(pg_catalog.btrim(_email));
  v_n integer;
BEGIN
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  IF COALESCE(v_email, '') = '' OR _so_contar IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'email_obrigatorio';
  END IF;
  IF _so_contar THEN
    SELECT pg_catalog.count(*) INTO v_n FROM public.newsletter_subscribers AS n
     WHERE pg_catalog.lower(pg_catalog.btrim(n.email)) = v_email;
    RETURN v_n;
  END IF;
  DELETE FROM public.newsletter_subscribers AS n
   WHERE pg_catalog.lower(pg_catalog.btrim(n.email)) = v_email;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- a auditoria diz quem e quantas linhas; o e-mail apagado não volta por ela
  IF v_n > 0 THEN
    INSERT INTO public.platform_audit_log (action, actor_id, metadata)
    VALUES ('lgpd.newsletter.apagada', _ator_id, pg_catalog.jsonb_build_object('linhas', v_n));
  END IF;
  RETURN v_n;
END;
$fn$;
COMMENT ON FUNCTION public.lgpd_apagar_da_newsletter(uuid, text, boolean) IS
  'LGPD (R64): apaga da newsletter, a pedido, as linhas de um e-mail; com _so_contar, só conta. Zero = não encontrado. Só service_role, e confere super_admin.';
ALTER FUNCTION public.lgpd_apagar_da_newsletter(uuid, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lgpd_apagar_da_newsletter(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_apagar_da_newsletter(uuid, text, boolean) TO service_role;
COMMENT ON TABLE public.newsletter_subscribers IS
  'Inscritos na newsletter do blog; só o servidor inscreve. O e-mail fica até a pessoa sair, sem prazo automático (decisão da dona, 26/12/2026). O Brizu ainda não envia newsletter: hoje se sai pedindo, e a plataforma apaga em Pedidos LGPD (public.lgpd_apagar_da_newsletter). Quem criar o envio: todo e-mail leva o link de saída, e sair APAGA a linha (unsubscribed_at só marcaria); para não reinscrever por engano, guarde no máximo um resumo irreversível do e-mail.';

-- prova na própria transação: falha aqui desfaz tudo ------------------------------------
DO $prova$
DECLARE
  v_r jsonb;
BEGIN
  -- em dois comandos: na mesma expressão, o EXISTS leria o banco de antes do agendamento
  PERFORM private.brizu_agendar_descarte_do_que_venceu();
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-descarte-do-que-venceu' AND active) THEN
    RAISE EXCEPTION '3382: a rotina brizu-descarte-do-que-venceu não ficou agendada';
  END IF;
  v_r := private.brizu_descartar_vencidos();
  IF v_r -> 'falhas' <> '{}'::jsonb THEN
    RAISE EXCEPTION '3382: o descarte falhou em %', v_r -> 'falhas';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_reviews WHERE user_id IS NULL AND author_name <> 'Cliente') THEN
    RAISE EXCEPTION '3382: sobrou avaliação de conta excluída com nome';
  END IF;
  IF has_any_column_privilege('anon', 'public.demo_requests', 'INSERT, UPDATE')
     OR has_any_column_privilege('authenticated', 'public.demo_requests', 'INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.demo_requests', 'DELETE') THEN
    RAISE EXCEPTION '3382: demo_requests ainda aceita gravação pela API';
  END IF;
END $prova$;

COMMIT;
