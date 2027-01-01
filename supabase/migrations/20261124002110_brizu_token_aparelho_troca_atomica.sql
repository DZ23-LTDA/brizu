-- Troca atômica de dono do token de push nativo (tarefa do orquestrador,
-- 2026-12-08; exigência do Codex antes de religar POST /api/push/register-token,
-- que hoje responde 503).
--
-- O problema: o mesmo aparelho (o mesmo token do FCM/APNs) troca de conta —
-- outro login no mesmo celular — e a gravação em passos soltos (desativar as
-- linhas antigas, depois gravar a nova) deixava duas contas ativas no mesmo
-- token numa corrida, e a notificação de uma pessoa chegava no aparelho de
-- outra.
--
-- Agora:
--   * invariante no banco: no máximo UMA linha ativa por token
--     (device_tokens_token_ativo_unico, índice único parcial). As duplicatas
--     ativas que existirem são TODAS desativadas antes (nenhuma é escolhida:
--     updated_at é gravável pelo próprio dono da linha via RLS, então não
--     serve de desempate; o aparelho volta a registrar no próximo login), com
--     a tabela travada para nenhuma gravação nova entrar entre a limpeza e o
--     índice;
--   * public.registrar_token_aparelho(p_tenant, p_user, p_token, p_platform):
--     numa transação, com a trava consultiva do token
--     (pg_advisory_xact_lock(hashtextextended(p_token, 0))), desativa as
--     outras linhas ativas desse token — de outra conta ou da mesma conta em
--     outra loja (o índice só admite uma ativa) — e grava (upsert) a linha
--     (loja, conta, token) ativa. Confere que a conta pertence à loja
--     (public.user_belongs_to_shop: membro da equipe ou cliente da loja);
--     senão 'forbidden_shop' (42501) e nada muda. Argumentos inválidos:
--     'token_invalido' (22023). Devolve true quando gravou;
--   * só service_role executa (a rota do servidor, depois de conferir a
--     sessão: p_user é a conta da sessão, nunca um valor do corpo).
-- Consequência registrada: um aparelho fica ativo para UMA loja por vez (a do
-- último registro); trocar de loja no app registra de novo.
BEGIN;

-- nenhuma gravação nova entre a limpeza e o índice (SHARE ROW EXCLUSIVE barra
-- INSERT/UPDATE/DELETE de outras transações e deixa a leitura seguir)
LOCK TABLE public.device_tokens IN SHARE ROW EXCLUSIVE MODE;

UPDATE public.device_tokens AS d
   SET is_active = false, updated_at = now()
 WHERE d.is_active
   AND d.token IN (
     SELECT x.token
       FROM public.device_tokens AS x
      WHERE x.is_active
      GROUP BY x.token
     HAVING count(*) > 1
   );

CREATE UNIQUE INDEX IF NOT EXISTS device_tokens_token_ativo_unico
  ON public.device_tokens (token) WHERE is_active;

-- IF NOT EXISTS só compara o nome: um índice homônimo com outra definição
-- (não único, outra coluna, outro predicado) faria a migração passar sem a
-- invariante. Confere a definição efetiva no catálogo e falha se não bater.
DO $confere_indice$
DECLARE
  v_ok boolean;
BEGIN
  SELECT i.indisunique
         AND i.indisvalid
         AND i.indrelid = 'public.device_tokens'::regclass
         AND i.indnatts = 1
         AND i.indexprs IS NULL
         AND a.attname = 'token'
         -- formas equivalentes de "só as ativas" (o schema já usa a segunda
         -- em idx_device_tokens_user); qualquer outro predicado falha
         AND pg_get_expr(i.indpred, i.indrelid) IN ('is_active', '(is_active = true)', '(is_active IS TRUE)')
    INTO v_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_index i ON i.indexrelid = c.oid
    LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
   WHERE c.relname = 'device_tokens_token_ativo_unico';
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'device_tokens_token_ativo_unico existe com definição diferente de UNIQUE (token) WHERE is_active em public.device_tokens';
  END IF;
  -- alvo do ON CONFLICT da função abaixo: índice único sem predicado em
  -- exatamente (tenant_id, user_id, token), em qualquer ordem
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
     WHERE i.indrelid = 'public.device_tokens'::regclass
       AND i.indisunique AND i.indisvalid
       AND i.indpred IS NULL AND i.indexprs IS NULL
       AND i.indnkeyatts = 3
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
              FROM pg_attribute a
             WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey))
           = ARRAY['tenant_id', 'token', 'user_id']
  ) THEN
    RAISE EXCEPTION 'public.device_tokens sem índice único em (tenant_id, user_id, token): o ON CONFLICT de registrar_token_aparelho não tem alvo';
  END IF;
END $confere_indice$;

COMMENT ON INDEX public.device_tokens_token_ativo_unico IS
  'No máximo uma linha ativa por token de push: a notificação de uma conta nunca chega no aparelho que passou para outra (migração 20261124002110).';

CREATE OR REPLACE FUNCTION public.registrar_token_aparelho(
  p_tenant uuid,
  p_user uuid,
  p_token text,
  p_platform text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF p_tenant IS NULL OR p_user IS NULL OR p_token IS NULL
     OR btrim(p_token) = '' OR p_token <> btrim(p_token) OR char_length(p_token) > 4096
     OR p_platform IS NULL OR p_platform NOT IN ('web', 'android', 'ios') THEN
    RAISE EXCEPTION 'token_invalido' USING ERRCODE = '22023';
  END IF;
  -- o mesmo token em fila: duas contas registrando o mesmo aparelho ao mesmo
  -- tempo não ficam as duas ativas
  PERFORM pg_advisory_xact_lock(hashtextextended(p_token, 0));

  -- a conta tem de pertencer à loja (membro da equipe ou cliente), conferido
  -- DEPOIS da trava: quem esperou a fila vê o vínculo de agora, não o de antes
  -- da espera (auditoria 002110, rodada 1)
  IF NOT coalesce(public.user_belongs_to_shop(p_tenant, p_user), false) THEN
    RAISE EXCEPTION 'forbidden_shop' USING ERRCODE = '42501';
  END IF;

  -- as outras linhas ativas deste token (outra conta, ou a mesma conta noutra
  -- loja) deixam de valer
  UPDATE public.device_tokens
     SET is_active = false, updated_at = now()
   WHERE token = p_token
     AND is_active
     AND (user_id <> p_user OR tenant_id <> p_tenant);

  INSERT INTO public.device_tokens (tenant_id, user_id, token, platform, is_active)
  VALUES (p_tenant, p_user, p_token, p_platform, true)
  ON CONFLICT (tenant_id, user_id, token) DO UPDATE
     SET is_active = true, platform = EXCLUDED.platform, updated_at = now();

  RETURN true;
END;
$fn$;

COMMENT ON FUNCTION public.registrar_token_aparelho(uuid, uuid, text, text) IS
  'Registra o token de push do aparelho para (loja, conta) numa transação: confere que a conta pertence à loja, trava o token, desativa as outras linhas ativas dele e grava esta ativa. No máximo uma linha ativa por token. Só service_role.';

REVOKE ALL ON FUNCTION public.registrar_token_aparelho(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_token_aparelho(uuid, uuid, text, text) TO service_role;

COMMIT;
