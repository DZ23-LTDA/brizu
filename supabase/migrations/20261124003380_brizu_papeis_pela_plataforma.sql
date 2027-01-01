-- Papéis de uma conta mudados pela plataforma numa transação só (R64, V6).
--
-- Antes, "Corrigir funções" apagava TODOS os papéis da conta e depois gravava os novos, em duas
-- chamadas e sem ler o erro: um nome errado deixava a conta sem papel nenhum (inclusive a da própria
-- plataforma) e a tela dizia "Funções corrigidas". Conceder e retirar um papel na tela de usuários
-- também não conferiam se algo mudou nem se era o último super_admin.
--
-- public.brizu_plataforma_mudar_papeis(...), só para o servidor (service_role):
--   * confere que quem pede é super_admin, DEPOIS de pegar a trava única dos papéis (dois
--     super_admins que tiram o papel um do outro ao mesmo tempo: o segundo já não é, e é recusado);
--   * _modo 'trocar' (o conjunto passa a ser exatamente o pedido, nunca vazio), 'conceder' ou
--     'retirar' (um papel ou mais);
--   * papel fora do tipo app_role: recusa, e os papéis antigos continuam;
--   * a plataforma nunca fica sem um super_admin que consiga entrar (conta viva e sem bloqueio);
--   * pedido que não muda nada é recusado: a tela não diz "corrigido" sem ter corrigido;
--   * só o que muda é apagado e inserido, e a auditoria sai na MESMA transação: sem registro, sem mudança.
-- Desfazer: docs/deploy/rollback/20261124003380-desfaz-papeis-pela-plataforma.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_plataforma_mudar_papeis(
  _ator uuid,
  _conta uuid,
  _modo text,
  _papeis text[],
  _ator_email text DEFAULT NULL,
  _motivo text DEFAULT NULL,
  _ip text DEFAULT NULL,
  _navegador text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
DECLARE
  v_pedidos text[];
  v_antes text[];
  v_depois text[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('plataforma-papeis', 0));
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _modo IS NULL OR _modo NOT IN ('trocar', 'conceder', 'retirar') THEN
    RAISE EXCEPTION 'modo_invalido' USING ERRCODE = '22023';
  END IF;

  IF coalesce(cardinality(_papeis), 0) = 0 THEN
    RAISE EXCEPTION 'papeis_vazios' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(_papeis) AS p(papel)
     WHERE p.papel IS NULL
        OR p.papel <> ALL (enum_range(NULL::public.app_role)::text[])
  ) THEN
    RAISE EXCEPTION 'papel_invalido' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT p.papel ORDER BY p.papel) INTO v_pedidos FROM unnest(_papeis) AS p(papel);

  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = _conta AND u.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'conta_inexistente' USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(array_agg(r.role::text ORDER BY r.role::text), '{}') INTO v_antes
    FROM public.user_roles AS r WHERE r.user_id = _conta;

  IF _modo IN ('trocar', 'conceder') THEN
    INSERT INTO public.user_roles (user_id, role)
    SELECT _conta, p.papel::public.app_role FROM unnest(v_pedidos) AS p(papel)
    ON CONFLICT (user_id, role) DO NOTHING;
  END IF;
  IF _modo = 'trocar' THEN
    DELETE FROM public.user_roles AS r WHERE r.user_id = _conta AND r.role::text <> ALL (v_pedidos);
  ELSIF _modo = 'retirar' THEN
    DELETE FROM public.user_roles AS r WHERE r.user_id = _conta AND r.role::text = ANY (v_pedidos);
  END IF;

  SELECT coalesce(array_agg(r.role::text ORDER BY r.role::text), '{}') INTO v_depois
    FROM public.user_roles AS r WHERE r.user_id = _conta;
  IF v_depois = v_antes THEN
    RAISE EXCEPTION 'papeis_sem_mudanca' USING ERRCODE = 'P0001';
  END IF;

  -- a mudança acima já vale dentro desta transação; o erro a desfaz inteira
  IF 'super_admin' = ANY (v_antes) AND NOT 'super_admin' = ANY (v_depois) AND NOT EXISTS (
    SELECT 1
      FROM public.user_roles AS r
      JOIN auth.users AS u ON u.id = r.user_id
     WHERE r.role = 'super_admin'::public.app_role
       AND u.deleted_at IS NULL
       AND (u.banned_until IS NULL OR u.banned_until <= now())
       AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'ultimo_super_admin' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, reason, metadata, ip_address, user_agent)
  VALUES (
    CASE _modo WHEN 'trocar' THEN 'recovery.fix_roles' WHEN 'conceder' THEN 'user.role_granted' ELSE 'user.role_revoked' END,
    _ator, _ator_email, _conta, _motivo,
    jsonb_build_object('roles', to_jsonb(v_pedidos), 'antes', to_jsonb(v_antes), 'depois', to_jsonb(v_depois)),
    _ip, _navegador
  );

  RETURN jsonb_build_object('ok', true, 'antes', to_jsonb(v_antes), 'depois', to_jsonb(v_depois));
END;
$fn$;

COMMENT ON FUNCTION public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text) IS
  'Troca, concede ou retira papéis de uma conta numa transação, com auditoria: só super_admin pede, papel fora de app_role é recusado, a plataforma nunca fica sem super_admin e pedido que não muda nada é erro. Só service_role (R64 V6, 20261124003380).';
ALTER FUNCTION public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text)
  TO service_role;

DO $$
DECLARE
  f constant text := 'public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text)';
BEGIN
  IF has_function_privilege('anon', f, 'EXECUTE')
     OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas em brizu_plataforma_mudar_papeis';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_index AS i
     WHERE i.indrelid = 'public.user_roles'::regclass AND i.indisunique AND i.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
              FROM pg_attribute AS a
             WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])) = ARRAY['role', 'user_id']
  ) THEN
    RAISE EXCEPTION 'user_roles sem a chave única (user_id, role)';
  END IF;
END $$;

COMMIT;
