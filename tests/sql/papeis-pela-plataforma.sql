-- public.brizu_plataforma_mudar_papeis (20261124003380): papéis de uma conta mudados pela plataforma.
-- Como a API chama: sessão authenticator e JWT de service_role (roda como supabase_admin, no mapa
-- USUARIO de scripts/test-db-local.mjs).
--   * ATAQUES que falham e deixam os papéis como estavam: papel que não existe, lista vazia, quem não é
--     super_admin, tirar o último super_admin (nos modos trocar e retirar, e com o outro bloqueado);
--   * auditoria que falha desfaz a mudança; pedido que não muda nada é erro;
--   * trocar, conceder e retirar mudam só o que foi pedido e registram antes e depois;
--   * só service_role executa.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_admin2 uuid := gen_random_uuid();
  v_conta uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  -- só os super_admins desta prova (tudo volta no ROLLBACK)
  DELETE FROM public.user_roles WHERE role = 'super_admin';
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_admin, 'prova-papeis-admin-' || v_admin || '@teste.invalid', now()),
    (v_admin2, 'prova-papeis-admin2-' || v_admin2 || '@teste.invalid', now()),
    (v_conta, 'prova-papeis-conta-' || v_conta || '@teste.invalid', now());
  INSERT INTO public.user_roles (user_id, role) VALUES
    (v_admin, 'super_admin'), (v_admin, 'user'), (v_conta, 'owner'), (v_conta, 'customer');
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('admin', v_admin), ('admin2', v_admin2), ('conta', v_conta), ('ninguem', gen_random_uuid());
END $$;

CREATE FUNCTION pg_temp.falhar_se_pedido() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF current_setting('brizu_teste.falhar', true) = 'sim' THEN
    RAISE EXCEPTION 'falha forçada de teste';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER prova_falha_forcada BEFORE INSERT ON public.platform_audit_log
  FOR EACH ROW EXECUTE FUNCTION pg_temp.falhar_se_pedido();

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.papeis(_n text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT coalesce(string_agg(role::text, ',' ORDER BY role::text), '')
    FROM public.user_roles WHERE user_id = (SELECT id FROM ids WHERE nome = _n)
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
-- a chamada tem de falhar com o erro esperado e deixar os papéis da conta como estavam
CREATE FUNCTION pg_temp.recusa(_ator text, _conta text, _modo text, _papeis text[], _erro text) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE
  v_antes text := pg_temp.papeis(_conta);
  v_veio text := 'nenhum erro';
BEGIN
  BEGIN
    PERFORM public.brizu_plataforma_mudar_papeis(pg_temp.id(_ator), pg_temp.id(_conta), _modo, _papeis);
  EXCEPTION WHEN OTHERS THEN
    v_veio := SQLERRM;
  END;
  PERFORM pg_temp.confere(v_veio = _erro, format('%s %s em %s por %s: esperava %s, veio %s', _modo, _papeis, _conta, _ator, _erro, v_veio));
  PERFORM pg_temp.confere(pg_temp.papeis(_conta) = v_antes, format('%s %s: os papéis tinham de continuar %s', _modo, _papeis, v_antes));
END $f$;

SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

DO $$
DECLARE r jsonb;
BEGIN
  -- ===== recusas
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', ARRAY['owner', 'professional'], 'papel_invalido');
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', ARRAY['Owner'], 'papel_invalido');
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', ARRAY['owner', NULL], 'papel_invalido');
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', ARRAY[]::text[], 'papeis_vazios');
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', NULL, 'papeis_vazios');
  PERFORM pg_temp.recusa('admin', 'conta', 'apagar', ARRAY['owner'], 'modo_invalido');
  PERFORM pg_temp.recusa('conta', 'conta', 'conceder', ARRAY['super_admin'], 'forbidden');
  PERFORM pg_temp.recusa('ninguem', 'conta', 'conceder', ARRAY['super_admin'], 'forbidden');
  PERFORM pg_temp.recusa('admin', 'ninguem', 'conceder', ARRAY['owner'], 'conta_inexistente');
  PERFORM pg_temp.recusa('admin', 'conta', 'trocar', ARRAY['customer', 'owner'], 'papeis_sem_mudanca');
  PERFORM pg_temp.recusa('admin', 'conta', 'conceder', ARRAY['owner'], 'papeis_sem_mudanca');
  PERFORM pg_temp.recusa('admin', 'conta', 'retirar', ARRAY['manager'], 'papeis_sem_mudanca');
  -- o último super_admin, nos dois caminhos
  PERFORM pg_temp.recusa('admin', 'admin', 'trocar', ARRAY['owner'], 'ultimo_super_admin');
  PERFORM pg_temp.recusa('admin', 'admin', 'retirar', ARRAY['super_admin'], 'ultimo_super_admin');
  -- auditoria que falha: nada muda
  PERFORM set_config('brizu_teste.falhar', 'sim', true);
  PERFORM pg_temp.recusa('admin', 'conta', 'conceder', ARRAY['manager'], 'falha forçada de teste');
  PERFORM set_config('brizu_teste.falhar', '', true);

  -- ===== o que funciona
  r := public.brizu_plataforma_mudar_papeis(pg_temp.id('admin'), pg_temp.id('conta'), 'trocar',
         ARRAY['manager', 'owner', 'manager'], 'quem@teste.invalid', 'prova', '192.0.2.1', 'navegador');
  PERFORM pg_temp.confere(pg_temp.papeis('conta') = 'manager,owner', 'trocar deixa exatamente o pedido');
  PERFORM pg_temp.confere(r = '{"ok": true, "antes": ["customer", "owner"], "depois": ["manager", "owner"]}', 'resposta do trocar, veio ' || r::text);
  PERFORM pg_temp.confere((SELECT count(*) = 1 FROM public.platform_audit_log
     WHERE action = 'recovery.fix_roles' AND actor_id = pg_temp.id('admin') AND target_user_id = pg_temp.id('conta')
       AND actor_email = 'quem@teste.invalid' AND reason = 'prova' AND ip_address = '192.0.2.1' AND user_agent = 'navegador'
       AND metadata = '{"roles": ["manager", "owner"], "antes": ["customer", "owner"], "depois": ["manager", "owner"]}'),
    'a troca fica registrada com quem, por quê, de onde, antes e depois');
  PERFORM public.brizu_plataforma_mudar_papeis(pg_temp.id('admin'), pg_temp.id('conta'), 'retirar', ARRAY['manager']);
  PERFORM pg_temp.confere(pg_temp.papeis('conta') = 'owner', 'retirar tira só o pedido');
  PERFORM public.brizu_plataforma_mudar_papeis(pg_temp.id('admin'), pg_temp.id('admin2'), 'conceder', ARRAY['super_admin']);
  PERFORM pg_temp.confere(pg_temp.papeis('admin2') = 'super_admin', 'conceder acrescenta');
  PERFORM pg_temp.confere((SELECT count(*) = 2 FROM public.platform_audit_log
     WHERE actor_id = pg_temp.id('admin') AND action IN ('user.role_granted', 'user.role_revoked')),
    'conceder e retirar ficam registrados (e nenhuma recusa ficou)');
END $$;

-- ===== com outro super_admin, mas bloqueado: ainda é o último que entra
RESET ROLE;
RESET SESSION AUTHORIZATION;
UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = pg_temp.id('admin2');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM pg_temp.recusa('admin', 'admin', 'retirar', ARRAY['super_admin'], 'ultimo_super_admin');
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
-- ===== com outro super_admin que nunca confirmou a conta: também não entra
UPDATE auth.users SET banned_until = NULL, email_confirmed_at = NULL, phone_confirmed_at = NULL
 WHERE id = pg_temp.id('admin2');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM pg_temp.recusa('admin', 'admin', 'retirar', ARRAY['super_admin'], 'ultimo_super_admin');
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.id('admin2');
SET SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE service_role;
DO $$
BEGIN
  PERFORM public.brizu_plataforma_mudar_papeis(pg_temp.id('admin'), pg_temp.id('admin'), 'retirar', ARRAY['super_admin']);
  PERFORM pg_temp.confere(pg_temp.papeis('admin') = 'user', 'com outro super_admin ativo, o papel pode sair');
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== quem executa
DO $$
DECLARE
  f constant text := 'public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text)';
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa');
  RAISE NOTICE 'OK: papéis pela plataforma numa transação, com o último super_admin protegido';
END $$;

ROLLBACK;
