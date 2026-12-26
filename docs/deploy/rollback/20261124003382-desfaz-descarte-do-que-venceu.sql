-- Rollback da 20261124003382 (descarte do que venceu). Tira a rotina, as funções, os
-- gatilhos e a chave, e devolve o "Sair", a guarda da avaliação e demo_requests ao que eram.
-- Excluir pelo painel do Supabase a conta de quem escreveu avaliação volta a dar erro.
-- REABRE a falha: códigos, desafios, aparelhos e registros de erro voltam a ficar sem prazo.
-- O que já foi apagado e o nome trocado por "Cliente" NÃO voltam.
-- Volte ANTES o app que tem a tela "Apagar da newsletter": sem a função, ela só dá erro.
-- Para desfazer também a 20261124002880, rode este primeiro.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job
     WHERE jobname = 'brizu-descarte-do-que-venceu';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.lgpd_apagar_da_newsletter(uuid, text, boolean);
COMMENT ON TABLE public.newsletter_subscribers IS 'Newsletter recipients. Public writes must pass through /api/public/newsletter.';
DROP FUNCTION IF EXISTS private.brizu_agendar_descarte_do_que_venceu();
DROP FUNCTION IF EXISTS private.brizu_descartar_vencidos(integer);

DROP TRIGGER IF EXISTS brizu_avaliacao_sem_nome_ao_anonimizar ON public.clients;
DROP FUNCTION IF EXISTS private.brizu_avaliacao_sem_nome_ao_anonimizar();
DROP TRIGGER IF EXISTS brizu_descartar_dados_da_conta ON auth.users;
DROP FUNCTION IF EXISTS private.brizu_descartar_dados_da_conta();

ALTER TABLE private.brizu_r49_provas_antes DROP COLUMN IF EXISTS gravado_em;
ALTER TABLE public.device_tokens DROP CONSTRAINT IF EXISTS device_tokens_user_id_fkey;

-- a guarda como no schema inicial
CREATE OR REPLACE FUNCTION private.enforce_shop_review_update_fields() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin') THEN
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

-- o "Sair" como na 20261124002120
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
  UPDATE public.device_tokens
     SET is_active = false, updated_at = now()
   WHERE token = p_token
     AND user_id = p_user
     AND is_active;
  GET DIAGNOSTICS v_linhas = ROW_COUNT;
  RETURN v_linhas;
END;
$fn$;
COMMENT ON FUNCTION public.desativar_token_aparelho(text, uuid) IS
  'Logout: desativa o token de push do aparelho só nas linhas desta conta, com a mesma trava por token do registro. Devolve quantas linhas desativou. Só service_role.';

GRANT INSERT, UPDATE, DELETE ON TABLE public.demo_requests TO authenticated;
CREATE POLICY "Anyone can request demo" ON public.demo_requests FOR INSERT TO anon WITH CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 120) AND ((length(btrim(phone)) >= 8) AND (length(btrim(phone)) <= 30)) AND ((email IS NULL) OR (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text)) AND (status = 'new'::text)));
CREATE POLICY "Auth can request demo" ON public.demo_requests FOR INSERT TO authenticated WITH CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 120) AND ((length(btrim(phone)) >= 8) AND (length(btrim(phone)) <= 30)) AND ((email IS NULL) OR (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text)) AND (status = 'new'::text)));

COMMIT;
