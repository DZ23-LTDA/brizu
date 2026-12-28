-- A dona e as sócias veem quem entrou, saiu ou mudou de papel na equipe.
--
-- A auditoria continua aberta só para super_admin: a leitura passa por uma rotina do servidor, que devolve campos escolhidos, de
-- um estabelecimento. A administração não vê, por isso is_shop_owner não serve aqui.
-- Os nomes são os de hoje; de quem saiu, só o nome. Quem é da plataforma, e não da equipe, aparece como o Brizu.
-- Ordem: depois da 20261124003515, que grava os registros, e ANTES do app.
-- Roteiro: item 1.262. Rollback: docs/deploy/rollback/20261124003523-desfaz-historico-da-equipe.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE INDEX platform_audit_log_equipe_idx ON public.platform_audit_log (target_shop_id, created_at DESC, id DESC)
  WHERE action IN ('equipe.entrou', 'equipe.saiu', 'equipe.papel_mudou', 'equipe.posse_passou');

-- {"quem": "pessoa" | "sem_nome" | "conta_excluida" | "brizu", "nome": ...}
CREATE FUNCTION private.brizu_quem_no_historico(_shop_id uuid, _conta uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT COALESCE((
    SELECT CASE
             WHEN EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = u.id AND r.role = 'super_admin')
                  AND NOT EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id = u.id)
                  AND NOT EXISTS (SELECT 1 FROM public.shop_members AS m WHERE m.shop_id = _shop_id AND m.user_id = u.id)
               THEN '{"quem": "brizu"}'::jsonb
             WHEN n.nome IS NULL THEN '{"quem": "sem_nome"}'::jsonb
             ELSE pg_catalog.jsonb_build_object('quem', 'pessoa', 'nome', n.nome) END
      FROM auth.users AS u
      LEFT JOIN public.profiles AS p ON p.id = u.id
     CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''),
                                         NULLIF(pg_catalog.btrim(u.raw_user_meta_data ->> 'full_name'), '')) AS nome) AS n
     WHERE u.id = _conta AND u.deleted_at IS NULL), '{"quem": "conta_excluida"}'::jsonb);
$$;

-- 20 por vez, da mais nova para a mais antiga. "proximo" é o cursor da página seguinte, ou nulo.
CREATE FUNCTION public.brizu_historico_da_equipe(
  _ator uuid, _shop_id uuid, _antes_de timestamptz DEFAULT NULL, _antes_do_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_comecou timestamptz;
  v_itens jsonb;
  v_ha_mais boolean;
BEGIN
  -- quem não é dona nem sócia e estabelecimento que não existe respondem igual
  IF _ator IS NULL OR _shop_id IS NULL OR NOT (
       EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id = _ator)
    OR EXISTS (SELECT 1 FROM public.shop_members AS m WHERE m.shop_id = _shop_id AND m.user_id = _ator AND m.role = 'owner')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF (_antes_de IS NULL) <> (_antes_do_id IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cursor_invalido';
  END IF;

  -- desde a última vez que o registro passou a valer, ou desde a criação do estabelecimento. Sem a marca, nulo: a tela não
  -- inventa a data
  SELECT GREATEST(pg_catalog.max(a.created_at), (SELECT s.created_at FROM public.shops AS s WHERE s.id = _shop_id)) INTO v_comecou
    FROM public.platform_audit_log AS a WHERE a.action = 'equipe.historico_comecou' AND a.target_shop_id IS NULL
  HAVING pg_catalog.max(a.created_at) IS NOT NULL;

  WITH linhas AS MATERIALIZED (
    SELECT a.id, a.created_at, a.action, a.actor_id, a.target_user_id, a.metadata
      FROM public.platform_audit_log AS a
     WHERE a.target_shop_id = _shop_id
       AND a.action IN ('equipe.entrou', 'equipe.saiu', 'equipe.papel_mudou', 'equipe.posse_passou')
       AND (v_comecou IS NULL OR a.created_at >= v_comecou)
       AND (_antes_de IS NULL OR (a.created_at, a.id) < (_antes_de, _antes_do_id))
       -- a posse que passou já diz quem deixou e quem assumiu: a saída e a entrada das mesmas pessoas, gravadas na mesma
       -- transação (a mesma hora), não aparecem soltas
       AND NOT EXISTS (
         SELECT 1 FROM public.platform_audit_log AS p
          WHERE p.target_shop_id = _shop_id AND p.action = 'equipe.posse_passou' AND p.created_at = a.created_at
            AND ((a.action = 'equipe.saiu' AND a.metadata ->> 'papel' = 'owner'
                  AND a.target_user_id::text = p.metadata ->> 'dona_anterior')
              OR (a.action = 'equipe.entrou' AND a.metadata ->> 'papel' = 'owner' AND a.target_user_id = p.target_user_id)
              OR (a.action = 'equipe.papel_mudou' AND a.metadata ->> 'para' = 'owner' AND a.target_user_id = p.target_user_id)))
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 21
  ), pagina AS (
    SELECT * FROM linhas ORDER BY created_at DESC, id DESC LIMIT 20
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', l.id, 'quando', l.created_at, 'acao', pg_catalog.replace(l.action, 'equipe.', ''),
           'pessoa', private.brizu_quem_no_historico(_shop_id, l.target_user_id),
           'de', CASE l.action WHEN 'equipe.papel_mudou' THEN l.metadata ->> 'de' WHEN 'equipe.saiu' THEN l.metadata ->> 'papel' END,
           'para', CASE l.action WHEN 'equipe.papel_mudou' THEN l.metadata ->> 'para' WHEN 'equipe.entrou' THEN l.metadata ->> 'papel' END,
           'dona_anterior', CASE l.action WHEN 'equipe.posse_passou'
                                          THEN private.brizu_quem_no_historico(_shop_id, (l.metadata ->> 'dona_anterior')::uuid) END,
           'por', CASE WHEN l.metadata ->> 'por' = 'conta_excluida' THEN '{"quem": "exclusao"}'::jsonb
                       WHEN l.actor_id IS NULL THEN '{"quem": "sem_autor"}'::jsonb
                       WHEN l.actor_id = l.target_user_id AND l.action <> 'equipe.posse_passou' THEN '{"quem": "propria"}'::jsonb
                       ELSE private.brizu_quem_no_historico(_shop_id, l.actor_id) END)
           ORDER BY l.created_at DESC, l.id DESC), '[]'::jsonb),
         (SELECT pg_catalog.count(*) > 20 FROM linhas)
    INTO v_itens, v_ha_mais
    FROM pagina AS l;

  RETURN pg_catalog.jsonb_build_object('comecou_em', v_comecou, 'itens', v_itens,
    'proximo', CASE WHEN v_ha_mais THEN pg_catalog.jsonb_build_object('antes_de', v_itens -> -1 -> 'quando', 'antes_do_id', v_itens -> -1 -> 'id') END);
END;
$$;

REVOKE ALL ON FUNCTION private.brizu_quem_no_historico(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_historico_da_equipe(uuid, uuid, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_historico_da_equipe(uuid, uuid, timestamptz, uuid) TO service_role;
COMMENT ON FUNCTION public.brizu_historico_da_equipe(uuid, uuid, timestamptz, uuid) IS
  'Só o servidor, em nome da dona ou de uma sócia: quem entrou, saiu ou mudou de papel naquele estabelecimento (20261124003523).';

COMMIT;
