-- Rollback da 20261124003497 (confirmar o aparelho). Volte o app ANTES: o Perfil, a ficha e a troca de telefone chamam as funções daqui.
-- Desfaça antes da 20261124003496. Depois dele, ninguém confirma um aparelho novo, e quem herdou o número volta a poder excluir a conta em
-- 7 dias e a trocar o telefone dela: não deixe a 20261124003479 no ar sem esta.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_meu_aparelho();
DROP FUNCTION public.brizu_aparelho_novo_na_conta(uuid, text);
DROP FUNCTION public.brizu_responder_aparelho(uuid, boolean);
DROP FUNCTION public.brizu_codigo_deste_aparelho();
DROP FUNCTION public.brizu_confirmar_pelo_codigo(uuid, text, boolean);
DROP FUNCTION public.brizu_liberar_troca_de_telefone();
DROP FUNCTION public.brizu_apagar_deste_aparelho();
DROP FUNCTION public.brizu_nome_neste_horario(uuid, uuid, text, text);

CREATE OR REPLACE FUNCTION public.brizu_responder_pedido_do_numero(_segredo text, _pedido_em timestamptz, _fui_eu boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao constant text := auth.jwt() ->> 'session_id';
  v_fone text;
BEGIN
  IF v_conta IS NULL OR v_sessao IS NULL OR _fui_eu IS NULL THEN RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501'; END IF;
  SELECT pg_catalog.substring(u.email, '^wa_([0-9]+)@dz23\.local$') INTO v_fone FROM auth.users u WHERE u.id = v_conta FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.libera_em > pg_catalog.now()) THEN
    RETURN 'terminou';
  END IF;
  -- a resposta é ao pedido que a pessoa leu: outro aparelho pode ter posto o dele no lugar
  IF NOT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = v_conta AND p.pedido_em = _pedido_em) THEN
    RETURN 'mudou';
  END IF;
  IF NOT private.brizu_responde_pelo_numero(v_conta, _segredo) THEN
    RAISE EXCEPTION 'aparelho_mais_novo' USING ERRCODE = '42501';
  END IF;
  IF _fui_eu THEN
    UPDATE private.brizu_pedidos_do_numero SET libera_em = pg_catalog.now() WHERE user_id = v_conta;
    RETURN 'liberado';
  END IF;

  DELETE FROM private.brizu_pedidos_do_numero WHERE user_id = v_conta;
  DELETE FROM private.brizu_email_a_confirmar WHERE user_id = v_conta;
  IF v_fone IS NOT NULL THEN PERFORM private.brizu_soltar_numero(v_conta, v_fone, 'nao_fui_eu'); END IF;
  -- as chaves de acesso podem ser de quem entrou: caem, e a tela avisa antes
  DELETE FROM public.user_passkeys WHERE user_id = v_conta;
  DELETE FROM auth.refresh_tokens t WHERE t.user_id = v_conta::text AND t.session_id::text IS DISTINCT FROM v_sessao;
  DELETE FROM auth.sessions s WHERE s.user_id = v_conta AND s.id::text <> v_sessao;
  DELETE FROM private.brizu_aparelhos a WHERE a.user_id = v_conta AND a.segredo_hash <> private.brizu_hash_do_aparelho(_segredo);
  DELETE FROM public.push_subscriptions WHERE user_id = v_conta;
  DELETE FROM public.device_tokens WHERE user_id = v_conta;
  RETURN 'numero_solto';
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_liberar_pelo_numero(_user_id uuid, _segredo text, _acao text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash constant text := private.brizu_hash_do_aparelho(_segredo);
  v_email text;
  v_nascida timestamptz;
  v_estreia timestamptz;
  v_libera timestamptz;
  v_novo boolean := false;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('email', 'exclusao') THEN
    RAISE EXCEPTION 'ação inválida' USING ERRCODE = '22023';
  END IF;
  SELECT u.created_at, u.email INTO v_nascida, v_email FROM auth.users u WHERE u.id = _user_id AND u.deleted_at IS NULL FOR UPDATE;
  -- conta com e-mail não tem espera; a já excluída também não: a nova tentativa só fecha o pedido
  IF NOT private.brizu_conta_so_de_whatsapp(_user_id) THEN RETURN NULL; END IF;
  SELECT a.estreia INTO v_estreia FROM private.brizu_aparelhos a WHERE a.user_id = _user_id AND a.segredo_hash = v_hash;
  IF v_estreia IS NULL THEN
    RAISE EXCEPTION 'aparelho_desconhecido' USING ERRCODE = '42501';
  END IF;

  -- sem o número, não há mais quem o herde: quem está dentro põe o e-mail na hora
  IF v_email ~* '^wa_guardada_'
     OR (v_nascida >= v_estreia - interval '1 hour' OR v_estreia < pg_catalog.now() - interval '7 days')
     AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos o
                      WHERE o.user_id = _user_id AND o.segredo_hash <> v_hash AND o.estreia <= v_estreia
                        AND o.visto_em > pg_catalog.now() - interval '90 days') THEN
    v_libera := pg_catalog.now();
  ELSE
    -- o mesmo pedido, do mesmo aparelho, continua contando; outro recomeça
    SELECT p.libera_em INTO v_libera FROM private.brizu_pedidos_do_numero p
     WHERE p.user_id = _user_id AND p.acao = _acao AND p.aparelho_hash = v_hash AND p.libera_em > pg_catalog.now() - interval '7 days';
    v_novo := v_libera IS NULL;
    v_libera := coalesce(v_libera, pg_catalog.now() + interval '7 days');
  END IF;

  INSERT INTO private.brizu_pedidos_do_numero AS p (user_id, acao, aparelho_hash, libera_em, liberacao_ate)
  VALUES (_user_id, _acao, v_hash, v_libera, CASE WHEN v_libera <= pg_catalog.now() THEN pg_catalog.now() + interval '5 minutes' END)
  ON CONFLICT (user_id) DO UPDATE
    SET acao = EXCLUDED.acao, aparelho_hash = EXCLUDED.aparelho_hash, libera_em = EXCLUDED.libera_em, liberacao_ate = EXCLUDED.liberacao_ate,
        pedido_em = CASE WHEN p.acao = EXCLUDED.acao AND p.aparelho_hash = EXCLUDED.aparelho_hash THEN p.pedido_em ELSE pg_catalog.now() END;
  RETURN CASE WHEN v_libera > pg_catalog.now() THEN pg_catalog.jsonb_build_object('libera_em', v_libera, 'novo', v_novo) END;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_recusa_por_numero(_usuario uuid, _mudanca text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN _mudanca NOT IN ('senha', 'email') OR session_user <> 'supabase_auth_admin' THEN NULL
    WHEN NOT private.brizu_conta_so_de_whatsapp(_usuario) THEN NULL
    WHEN EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p WHERE p.user_id = _usuario AND p.acao = 'email' AND p.liberacao_ate > now()) THEN NULL
    -- o fim de um resgate aprovado pela plataforma também troca os dois
    WHEN EXISTS (SELECT 1 FROM private.brizu_resgates r WHERE r.user_id = _usuario AND r.estado = 'liberado' AND r.liberacao_ate > now()) THEN NULL
    ELSE 'confirmacao_do_numero_pendente' END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_titular_marcar(_client uuid, _confirmar boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_loja uuid;
  v_contas uuid[];
BEGIN
  SELECT c.shop_id, ARRAY[c.auth_user_id, c.user_id] INTO v_loja, v_contas
    FROM public.clients c WHERE c.id = _client AND c.anonimizada_em IS NULL FOR UPDATE;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE
     OR public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- ninguém confirma a si mesmo
  IF auth.uid() = ANY (v_contas) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  WITH mudadas AS (
    UPDATE private.brizu_ficha_ligada l
       SET confirmada_em = CASE WHEN _confirmar THEN now() END,
           confirmada_por = CASE WHEN _confirmar THEN auth.uid() END
     WHERE l.client_id = _client AND l.user_id = ANY (v_contas) AND l.so_telefone
       AND (l.confirmada_em IS NULL) = _confirmar
    RETURNING l.user_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT CASE WHEN _confirmar THEN 'ficha.titular_confirmado' ELSE 'ficha.titular_confirmacao_desfeita' END,
         auth.uid(), m.user_id, v_loja, jsonb_build_object('ficha_id', _client)
    FROM mudadas m;
  RETURN private.brizu_titular_da_ficha(_client);
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_titular_da_ficha(_client uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'restrita', COALESCE(bool_or(l.so_telefone AND l.confirmada_em IS NULL), false),
    'confirmada_em', max(l.confirmada_em))
    FROM public.clients c
    LEFT JOIN private.brizu_ficha_ligada l
      ON l.client_id = c.id AND (l.user_id = c.auth_user_id OR l.user_id = c.user_id)
   WHERE c.id = _client
$$;

DROP FUNCTION private.brizu_so_este_aparelho(uuid, text, text);
DROP FUNCTION private.brizu_aparelho_desta_sessao();
DROP TABLE private.brizu_codigos_do_aparelho;
ALTER TABLE private.brizu_contas_por_aparelho DROP COLUMN troca_de_telefone_ate;
-- as fichas que o estabelecimento abriu fecham com a 20261124003479
COMMIT;

NOTIFY pgrst, 'reload schema';
