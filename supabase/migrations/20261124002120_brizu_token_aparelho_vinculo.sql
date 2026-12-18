-- Brizu: condições para religar o push nativo (PLANO-BRIZU R16), lado do banco.
--
-- A 20261124002110 criou registrar_token_aparelho (troca atômica de dono, trava
-- por token, no máximo uma linha ativa por token). Faltavam:
--   1. só a RPC gravar: authenticated ainda podia INSERT/UPDATE direto em
--      device_tokens pelas políticas do schema inicial, fora da trava (a escrita
--      direta podia fazer a RPC cair com unique_violation ou ocupar um token
--      alheio). Saem as duas políticas de escrita e o privilégio; ficam SELECT e
--      DELETE da própria linha. Nada no app grava direto (o logout passa a usar
--      a RPC abaixo; o registro é pela rota do servidor);
--   2. a remoção no logout com a MESMA trava por token:
--      desativar_token_aparelho(p_token, p_user), só service_role, desativa só
--      as linhas daquela pessoa;
--   3. o token deixa de valer quando o vínculo com a loja cai (membro removido,
--      ficha de cliente desligada da conta, troca de dono): gatilho em
--      shop_members, clients e shops que desativa as linhas da pessoa naquela
--      loja se ela não pertence mais a ela.
-- Corrida registro × perda de vínculo: o registro e o gatilho pegam a mesma
-- trava por (loja, pessoa). Quem chega depois vê o estado de quem saiu: o
-- registro que esperou o gatilho recusa (forbidden_shop); o gatilho que esperou
-- o registro desativa a linha recém-gravada. Ordem das travas no registro:
-- token, depois (loja, pessoa); o gatilho só pega a de (loja, pessoa), então não
-- há ordem inversa.
--
-- O vínculo é conferido direto nas tabelas (a mesma regra de
-- user_belongs_to_shop: membro, dono ou cliente com a conta), e não por
-- is_shop_member, que só responde para o próprio usuário ou o servidor: num
-- gatilho disparado pela dona ao remover um membro, ela diria "não pertence"
-- mesmo para quem ainda pertence.

BEGIN;

-- 1. só a RPC grava ----------------------------------------------------------
DROP POLICY IF EXISTS device_tokens_insert_own ON public.device_tokens;
DROP POLICY IF EXISTS device_tokens_update_own ON public.device_tokens;
REVOKE INSERT, UPDATE ON TABLE public.device_tokens FROM PUBLIC, anon, authenticated;

-- trava por (loja, pessoa), a mesma no registro e no gatilho do vínculo
CREATE OR REPLACE FUNCTION private.trava_token_vinculo(_loja uuid, _pessoa uuid)
RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $fn$
  SELECT pg_advisory_xact_lock(hashtextextended('brizu-token-vinculo:' || _loja::text || ':' || _pessoa::text, 0));
$fn$;
REVOKE ALL ON FUNCTION private.trava_token_vinculo(uuid, uuid) FROM PUBLIC;

-- o vínculo de agora (membro, dono ou cliente com a conta), sem a guarda de
-- quem chama de is_shop_member
CREATE OR REPLACE FUNCTION private.pessoa_tem_vinculo_com_loja(_loja uuid, _pessoa uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $fn$
  SELECT _loja IS NOT NULL AND _pessoa IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = _loja AND m.user_id = _pessoa)
    OR EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _loja AND s.owner_id = _pessoa)
    OR EXISTS (SELECT 1 FROM public.clients c
                WHERE c.shop_id = _loja AND (c.user_id = _pessoa OR c.auth_user_id = _pessoa))
  );
$fn$;
REVOKE ALL ON FUNCTION private.pessoa_tem_vinculo_com_loja(uuid, uuid) FROM PUBLIC;

-- 2. registro com a trava do vínculo -----------------------------------------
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
  -- tempo não ficam as duas ativas; o logout do mesmo token também entra aqui
  PERFORM pg_advisory_xact_lock(hashtextextended(p_token, 0));
  -- e o vínculo (loja, conta) em fila com o gatilho que desativa quando ele cai
  -- (20261124002120): quem esperou vê o vínculo de agora
  PERFORM private.trava_token_vinculo(p_tenant, p_user);

  -- a conta tem de pertencer à loja (membro da equipe ou cliente), conferido
  -- DEPOIS das travas: quem esperou a fila vê o vínculo de agora, não o de antes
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
  'Registra o token de push do aparelho para (loja, conta) numa transação: trava o token e o vínculo (loja, conta), confere que a conta pertence à loja, desativa as outras linhas ativas do token e grava esta ativa. No máximo uma linha ativa por token. Só service_role.';

REVOKE ALL ON FUNCTION public.registrar_token_aparelho(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_token_aparelho(uuid, uuid, text, text) TO service_role;

-- 3. logout com a mesma trava por token --------------------------------------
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

REVOKE ALL ON FUNCTION public.desativar_token_aparelho(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.desativar_token_aparelho(text, uuid) TO service_role;

-- 4. vínculo caiu: o token daquela loja deixa de valer -----------------------
CREATE OR REPLACE FUNCTION private.desativar_tokens_sem_vinculo(_loja uuid, _pessoa uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF _loja IS NULL OR _pessoa IS NULL THEN
    RETURN;
  END IF;
  -- em fila com o registro da mesma (loja, pessoa): o UPDATE abaixo começa
  -- depois da trava e vê a linha que um registro em andamento acabou de gravar
  PERFORM private.trava_token_vinculo(_loja, _pessoa);
  IF private.pessoa_tem_vinculo_com_loja(_loja, _pessoa) THEN
    RETURN;
  END IF;
  UPDATE public.device_tokens
     SET is_active = false, updated_at = now()
   WHERE tenant_id = _loja
     AND user_id = _pessoa
     AND is_active;
END;
$fn$;
REVOKE ALL ON FUNCTION private.desativar_tokens_sem_vinculo(uuid, uuid) FROM PUBLIC;

-- Gatilho por COMANDO (não por linha): uma exclusão ou atualização em massa de
-- equipe, clientes ou lojas junta os pares (loja, pessoa) afetados pelas
-- tabelas de transição e trata cada par uma vez só, em ordem fixa (dois
-- comandos em massa simultâneos pegam as travas na mesma ordem, sem impasse).
-- O PostgreSQL não aceita tabela de transição com lista de colunas nem com mais
-- de um evento, então há um gatilho para DELETE e outro para UPDATE, e o de
-- UPDATE filtra as linhas em que loja/conta mudaram.
CREATE OR REPLACE FUNCTION private.token_aparelho_vinculo_caiu()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_pares uuid[][] := '{}';
  i integer;
BEGIN
  -- cada ramo tem a sua consulta: o plpgsql só planeja o ramo que roda (no
  -- gatilho de DELETE não existe a tabela "novas")
  IF TG_TABLE_NAME = 'shop_members' AND TG_OP = 'DELETE' THEN
    SELECT coalesce(array_agg(ARRAY[p.loja, p.pessoa] ORDER BY p.loja, p.pessoa), '{}') INTO v_pares
      FROM (SELECT DISTINCT v.shop_id AS loja, v.user_id AS pessoa FROM velhas v) p
     WHERE p.loja IS NOT NULL AND p.pessoa IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'shop_members' AND TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(ARRAY[p.loja, p.pessoa] ORDER BY p.loja, p.pessoa), '{}') INTO v_pares
      FROM (SELECT DISTINCT v.shop_id AS loja, v.user_id AS pessoa
              FROM velhas v JOIN novas n ON n.id = v.id
             WHERE v.shop_id IS DISTINCT FROM n.shop_id OR v.user_id IS DISTINCT FROM n.user_id) p
     WHERE p.loja IS NOT NULL AND p.pessoa IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'clients' AND TG_OP = 'DELETE' THEN
    SELECT coalesce(array_agg(ARRAY[p.loja, p.pessoa] ORDER BY p.loja, p.pessoa), '{}') INTO v_pares
      FROM (SELECT DISTINCT v.shop_id AS loja, x.pessoa
              FROM velhas v CROSS JOIN LATERAL (VALUES (v.user_id), (v.auth_user_id)) AS x(pessoa)) p
     WHERE p.loja IS NOT NULL AND p.pessoa IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'clients' AND TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(ARRAY[p.loja, p.pessoa] ORDER BY p.loja, p.pessoa), '{}') INTO v_pares
      FROM (SELECT DISTINCT v.shop_id AS loja, x.pessoa
              FROM velhas v JOIN novas n ON n.id = v.id
             CROSS JOIN LATERAL (VALUES (v.user_id), (v.auth_user_id)) AS x(pessoa)
             WHERE v.shop_id IS DISTINCT FROM n.shop_id OR v.user_id IS DISTINCT FROM n.user_id
                OR v.auth_user_id IS DISTINCT FROM n.auth_user_id) p
     WHERE p.loja IS NOT NULL AND p.pessoa IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'shops' AND TG_OP = 'UPDATE' THEN
    -- troca de dono (a exclusão da loja apaga os tokens pela FK em cascata)
    SELECT coalesce(array_agg(ARRAY[p.loja, p.pessoa] ORDER BY p.loja, p.pessoa), '{}') INTO v_pares
      FROM (SELECT DISTINCT v.id AS loja, v.owner_id AS pessoa
              FROM velhas v JOIN novas n ON n.id = v.id
             WHERE v.owner_id IS DISTINCT FROM n.owner_id) p
     WHERE p.loja IS NOT NULL AND p.pessoa IS NOT NULL;
  END IF;
  FOR i IN 1 .. coalesce(array_length(v_pares, 1), 0) LOOP
    PERFORM private.desativar_tokens_sem_vinculo(v_pares[i][1], v_pares[i][2]);
  END LOOP;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION private.token_aparelho_vinculo_caiu() FROM PUBLIC;

DROP TRIGGER IF EXISTS zz_token_aparelho_vinculo ON public.shop_members;
DROP TRIGGER IF EXISTS zz_token_aparelho_vinculo ON public.clients;
DROP TRIGGER IF EXISTS zz_token_aparelho_vinculo ON public.shops;

DROP TRIGGER IF EXISTS zz_token_vinculo_exclusao ON public.shop_members;
CREATE TRIGGER zz_token_vinculo_exclusao
  AFTER DELETE ON public.shop_members REFERENCING OLD TABLE AS velhas
  FOR EACH STATEMENT EXECUTE FUNCTION private.token_aparelho_vinculo_caiu();
DROP TRIGGER IF EXISTS zz_token_vinculo_troca ON public.shop_members;
CREATE TRIGGER zz_token_vinculo_troca
  AFTER UPDATE ON public.shop_members REFERENCING OLD TABLE AS velhas NEW TABLE AS novas
  FOR EACH STATEMENT EXECUTE FUNCTION private.token_aparelho_vinculo_caiu();

DROP TRIGGER IF EXISTS zz_token_vinculo_exclusao ON public.clients;
CREATE TRIGGER zz_token_vinculo_exclusao
  AFTER DELETE ON public.clients REFERENCING OLD TABLE AS velhas
  FOR EACH STATEMENT EXECUTE FUNCTION private.token_aparelho_vinculo_caiu();
DROP TRIGGER IF EXISTS zz_token_vinculo_troca ON public.clients;
CREATE TRIGGER zz_token_vinculo_troca
  AFTER UPDATE ON public.clients REFERENCING OLD TABLE AS velhas NEW TABLE AS novas
  FOR EACH STATEMENT EXECUTE FUNCTION private.token_aparelho_vinculo_caiu();

DROP TRIGGER IF EXISTS zz_token_vinculo_troca ON public.shops;
CREATE TRIGGER zz_token_vinculo_troca
  AFTER UPDATE ON public.shops REFERENCING OLD TABLE AS velhas NEW TABLE AS novas
  FOR EACH STATEMENT EXECUTE FUNCTION private.token_aparelho_vinculo_caiu();

-- 5. tokens que já perderam o vínculo antes desta migração -------------------
UPDATE public.device_tokens AS d
   SET is_active = false, updated_at = now()
 WHERE d.is_active
   AND NOT private.pessoa_tem_vinculo_com_loja(d.tenant_id, d.user_id);

COMMIT;
