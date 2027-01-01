-- Criação de loja pela plataforma atômica e idempotente (migração 20261124002070).
-- Como a API chama: sessão authenticator e JWT de service_role (has_role exige
-- o JWT de service_role; roda como supabase_admin, no mapa USUARIO de
-- scripts/test-db-local.mjs).
--   * quem não é super_admin: 42501 no início e na conclusão;
--   * a mesma chave com outros dados ou outro ator: idempotency_key_reused;
--   * dono que não é a conta do e-mail da intenção: dono_invalido, nada gravado;
--   * FALHA FORÇADA no meio da conclusão (gatilho de teste em no_show_rules):
--     nada parcial (sem loja, membro, regra, módulos, auditoria) e a intenção
--     continua PENDENTE; a nova tentativa conclui;
--   * concluída: loja, membro owner, regra de falta, módulos, auditoria e
--     intenção CONCLUIDA; repetir (início ou conclusão) devolve a MESMA loja;
--   * nome que vira slug reservado ("Admin") ganha o próximo candidato;
--   * conta de cadastro NÃO confirmada com o e-mail (sequestro): não vira dono
--     (conta_nao_verificada) e a conclusão com ela é recusada; conta criada
--     por convite (ainda sem aceitar) é o dono;
--   * a loja concluída pode ser apagada depois (a intenção não trava a exclusão);
--   * só service_role executa; a tabela da intenção não é lida por authenticated.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_admin2 uuid := gen_random_uuid();
  v_dono uuid := gen_random_uuid();
  v_comum uuid := gen_random_uuid();
  v_golpe uuid := gen_random_uuid();
  v_convidado uuid := gen_random_uuid();
  v_golpe2 uuid := gen_random_uuid();
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at, invited_at, encrypted_password) VALUES
    (v_admin, 'prova-loja-admin-' || v_admin || '@teste.invalid', now(), NULL, 'x'),
    (v_admin2, 'prova-loja-admin2-' || v_admin2 || '@teste.invalid', now(), NULL, 'x'),
    (v_dono, 'prova-loja-dono-' || v_dono || '@teste.invalid', now(), NULL, 'x'),
    (v_comum, 'prova-loja-comum-' || v_comum || '@teste.invalid', now(), NULL, 'x'),
    -- cadastro NÃO confirmado com o e-mail de outra pessoa (tentativa de sequestro)
    (v_golpe, 'prova-loja-golpe-' || v_golpe || '@teste.invalid', NULL, NULL, 'x'),
    -- conta criada por convite, ainda sem aceitar (sem senha: só quem lê o e-mail a define)
    (v_convidado, 'prova-loja-convidado-' || v_convidado || '@teste.invalid', NULL, now(), ''),
    -- cadastro com senha do atacante que DEPOIS recebeu um convite (invited_at
    -- carimbado por quem enviou): não pode passar por convidada
    (v_golpe2, 'prova-loja-golpe2-' || v_golpe2 || '@teste.invalid', NULL, now(), 'senha-do-atacante');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_admin, 'super_admin'), (v_admin2, 'super_admin');
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('admin', v_admin), ('admin2', v_admin2), ('dono', v_dono), ('comum', v_comum),
    ('golpe', v_golpe), ('convidado', v_convidado), ('golpe2', v_golpe2),
    ('k1', gen_random_uuid()), ('k2', gen_random_uuid()), ('k3', gen_random_uuid()), ('k4', gen_random_uuid()),
    ('k5', gen_random_uuid()), ('k6', gen_random_uuid());
END $$;

-- falha forçada: com brizu_teste.falhar = 'sim', a regra de falta da loja nova
-- não grava (é a 5ª escrita da conclusão: depois de perfil, papel e loja)
CREATE FUNCTION pg_temp.falhar_se_pedido() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF current_setting('brizu_teste.falhar', true) = 'sim' THEN
    RAISE EXCEPTION 'falha forçada de teste';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER prova_falha_forcada BEFORE INSERT ON public.no_show_rules
  FOR EACH ROW EXECUTE FUNCTION pg_temp.falhar_se_pedido();

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.dados(_nome text, _plano text DEFAULT 'starter', _quem text DEFAULT 'dono') RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT jsonb_build_object(
    'name', _nome, 'slug_base', lower(regexp_replace(_nome, '[^A-Za-z0-9]+', '-', 'g')),
    'cnpj', null, 'city', 'Cidade Teste', 'state', 'ZZ', 'zip', null, 'address', null,
    'owner_name', 'Dono Prova', 'owner_email', (SELECT email FROM auth.users WHERE id = (SELECT id FROM ids WHERE nome = _quem)),
    'owner_phone', null, 'plan', _plano, 'plan_cycle', 'monthly', 'trial_days', 7,
    'flags', '["finance","marketplace"]'::jsonb, 'ramos', '["tattoo","salao"]'::jsonb)
$f$;
CREATE FUNCTION pg_temp.lojas_do_dono() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.shops WHERE owner_id = (SELECT id FROM ids WHERE nome = 'dono')
$f$;
CREATE FUNCTION pg_temp.situacao(_k text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status FROM public.platform_shop_creations WHERE chave = (SELECT id FROM ids WHERE nome = _k)
$f$;
CREATE FUNCTION pg_temp.conta(_sql text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $f$
DECLARE n integer;
BEGIN
  EXECUTE _sql INTO n;
  RETURN n;
END $f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE FUNCTION pg_temp.apagar_loja(_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  DELETE FROM public.shops WHERE id = _id
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.apagar_loja(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.dados(text, text, text), pg_temp.lojas_do_dono(),
  pg_temp.situacao(text), pg_temp.conta(text), pg_temp.confere(boolean, text) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator, JWT e papel service_role
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;

-- ===== quem não é super_admin
DO $$
BEGIN
  BEGIN
    PERFORM public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('comum'), pg_temp.dados('Prova Loja Atomica'));
    RAISE EXCEPTION 'FALHOU: quem não é super_admin iniciou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.brizu_plataforma_concluir_loja(pg_temp.id('k1'), pg_temp.id('comum'), pg_temp.id('dono'));
    RAISE EXCEPTION 'FALHOU: quem não é super_admin concluiu';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_temp.confere(pg_temp.situacao('k1') IS NULL AND pg_temp.lojas_do_dono() = 0, 'nada podia ser gravado');
END $$;

-- ===== início: intenção durável, dono achado por e-mail; a mesma chave com
-- outros dados ou outro ator recusa
DO $$
DECLARE r jsonb;
BEGIN
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.dados('Prova Loja Atomica'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'PENDENTE' AND (r ->> 'owner_id')::uuid = pg_temp.id('dono'),
    'o início devia gravar PENDENTE com o dono do e-mail, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao('k1') = 'PENDENTE', 'a intenção devia estar PENDENTE');
  -- repetir igual: o mesmo
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.dados('Prova Loja Atomica'));
  PERFORM pg_temp.confere(r ->> 'status' = 'PENDENTE', 'repetir o início devia continuar PENDENTE');
  BEGIN
    PERFORM public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.dados('Outra Loja'));
    RAISE EXCEPTION 'FALHOU: a mesma chave aceitou outros dados';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'idempotency_key_reused', 'outros dados: devia ser idempotency_key_reused, veio ' || SQLERRM);
  END;
  BEGIN
    PERFORM public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('admin2'), pg_temp.dados('Prova Loja Atomica'));
    RAISE EXCEPTION 'FALHOU: a mesma chave aceitou outro ator';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'idempotency_key_reused', 'outro ator: devia ser idempotency_key_reused, veio ' || SQLERRM);
  END;
END $$;

-- ===== sem ramo, com ramo vazio, inexistente ou que não é lista: recusado antes do convite, sem intenção gravada (3451)
DO $$
DECLARE v_ruim jsonb;
BEGIN
  FOREACH v_ruim IN ARRAY ARRAY['null', '[]', '["padaria"]', '["tattoo","padaria"]', '"tattoo"', '{}']::jsonb[] LOOP
    BEGIN
      PERFORM public.brizu_plataforma_iniciar_loja(pg_temp.id('k2'), pg_temp.id('admin'),
        pg_temp.dados('Prova Sem Ramo') || jsonb_build_object('ramos', v_ruim));
      RAISE EXCEPTION 'FALHOU: iniciou com ramos %', v_ruim;
    EXCEPTION WHEN invalid_parameter_value THEN
      PERFORM pg_temp.confere(SQLERRM = 'ramo_required', 'ramos ' || v_ruim::text || ': devia ser ramo_required, veio ' || SQLERRM);
    END;
  END LOOP;
  BEGIN
    PERFORM public.brizu_plataforma_iniciar_loja(pg_temp.id('k2'), pg_temp.id('admin'), pg_temp.dados('Prova Sem Ramo') - 'ramos');
    RAISE EXCEPTION 'FALHOU: iniciou sem a chave ramos';
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM pg_temp.confere(SQLERRM = 'ramo_required', 'sem a chave: devia ser ramo_required, veio ' || SQLERRM);
  END;
  PERFORM pg_temp.confere(pg_temp.situacao('k2') IS NULL, 'a recusa não podia gravar a intenção');
END $$;

-- ===== dono errado e FALHA FORÇADA no meio: nada parcial
DO $$
BEGIN
  BEGIN
    PERFORM public.brizu_plataforma_concluir_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.id('comum'));
    RAISE EXCEPTION 'FALHOU: concluiu com um dono que não é o do e-mail';
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM pg_temp.confere(SQLERRM = 'dono_invalido', 'devia ser dono_invalido, veio ' || SQLERRM);
  END;
  PERFORM set_config('brizu_teste.falhar', 'sim', true);
  BEGIN
    PERFORM public.brizu_plataforma_concluir_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.id('dono'));
    RAISE EXCEPTION 'FALHOU: a falha forçada não interrompeu';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'falha forçada de teste', 'devia ser a falha forçada, veio ' || SQLERRM);
  END;
  PERFORM set_config('brizu_teste.falhar', 'nao', true);
  PERFORM pg_temp.confere(pg_temp.lojas_do_dono() = 0, 'a falha no meio não podia deixar loja');
  PERFORM pg_temp.confere(pg_temp.conta(format(
    'SELECT count(*) FROM public.shop_members WHERE user_id = %L', pg_temp.id('dono'))) = 0, 'nem membro');
  PERFORM pg_temp.confere(pg_temp.conta(format(
    'SELECT count(*) FROM public.platform_audit_log WHERE target_user_id = %L', pg_temp.id('dono'))) = 0, 'nem auditoria');
  PERFORM pg_temp.confere(pg_temp.conta(format(
    'SELECT count(*) FROM public.profiles WHERE id = %L', pg_temp.id('dono'))) = 0, 'nem perfil');
  PERFORM pg_temp.confere(pg_temp.situacao('k1') = 'PENDENTE', 'a intenção devia continuar PENDENTE');
END $$;

-- ===== nova tentativa conclui; repetir não duplica
DO $$
DECLARE r jsonb; r2 jsonb; v_loja uuid;
BEGIN
  r := public.brizu_plataforma_concluir_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.id('dono'));
  v_loja := (r ->> 'shop_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND v_loja IS NOT NULL AND r ->> 'slug' = 'prova-loja-atomica'
    AND (r ->> 'repetida')::boolean IS FALSE, 'a conclusão devia criar a loja, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.shop_members WHERE shop_id = %L AND user_id = %L AND role = ''owner''', v_loja, pg_temp.id('dono'))) = 1, 'membro owner');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.no_show_rules WHERE shop_id = %L', v_loja)) = 1, 'regra de falta');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.feature_flags WHERE shop_id = %L', v_loja)) = 2, 'módulos');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.platform_audit_log WHERE target_shop_id = %L AND action = ''shop.create_wizard''', v_loja)) = 1, 'auditoria');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.platform_audit_log WHERE target_shop_id = %L AND action = ''equipe.entrou'' AND actor_id = %L AND target_user_id = %L', v_loja, pg_temp.id('admin'), pg_temp.id('dono'))) = 1, 'entrada na equipe com quem criou');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.user_roles WHERE user_id = %L AND role = ''owner''', pg_temp.id('dono'))) = 1, 'papel owner');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.shops WHERE id = %L AND plan_status = ''trialing'' AND trial_ends_at > now() AND marketplace_visible', v_loja)) = 1, 'plano em teste');
  -- nasce com os ramos do pedido, esperando a dona confirmar (20261124003451)
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.shops WHERE id = %L AND ramos = ARRAY[''tattoo'', ''salao''] AND ramos_a_confirmar', v_loja)) = 1, 'ramos do pedido, a confirmar');
  PERFORM pg_temp.confere(pg_temp.situacao('k1') = 'CONCLUIDA', 'a intenção devia estar CONCLUIDA');
  -- repetir a conclusão e o início: a MESMA loja
  r2 := public.brizu_plataforma_concluir_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.id('dono'));
  PERFORM pg_temp.confere((r2 ->> 'shop_id')::uuid = v_loja AND (r2 ->> 'repetida')::boolean, 'repetir a conclusão devia devolver a mesma loja, veio ' || r2::text);
  r2 := public.brizu_plataforma_iniciar_loja(pg_temp.id('k1'), pg_temp.id('admin'), pg_temp.dados('Prova Loja Atomica'));
  PERFORM pg_temp.confere(r2 ->> 'status' = 'CONCLUIDA' AND (r2 ->> 'shop_id')::uuid = v_loja, 'repetir o início devia devolver a loja concluída, veio ' || r2::text);
  PERFORM pg_temp.confere(pg_temp.lojas_do_dono() = 1, 'repetir não pode duplicar a loja');
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.no_show_rules WHERE shop_id = %L', v_loja)) = 1, 'repetir não pode duplicar a regra');
END $$;

-- ===== mesmo nome em outro envio: o ON CONFLICT da unicidade do slug leva ao -1
DO $$
DECLARE r jsonb;
BEGIN
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k5'), pg_temp.id('admin'), pg_temp.dados('Prova Loja Atomica', 'growth'));
  PERFORM pg_temp.confere((r ->> 'convite_pendente')::boolean IS FALSE, 'dono confirmado: sem convite pendente, veio ' || r::text);
  r := public.brizu_plataforma_concluir_loja(pg_temp.id('k5'), pg_temp.id('admin'), pg_temp.id('dono'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'slug' = 'prova-loja-atomica-1',
    'mesmo nome devia ganhar prova-loja-atomica-1, veio ' || r::text);
END $$;

-- ===== slug reservado: "Admin" vira admin-1
DO $$
DECLARE r jsonb;
BEGIN
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k2'), pg_temp.id('admin'), pg_temp.dados('Admin'));
  r := public.brizu_plataforma_concluir_loja(pg_temp.id('k2'), pg_temp.id('admin'), pg_temp.id('dono'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'slug' = 'admin-1', 'nome Admin devia ganhar o slug admin-1, veio ' || r::text);
END $$;

-- ===== conta NÃO confirmada com o e-mail do dono (sequestro): não vira dono
DO $$
DECLARE r jsonb;
BEGIN
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k3'), pg_temp.id('admin'), pg_temp.dados('Loja Golpe', 'starter', 'golpe'));
  PERFORM pg_temp.confere(NOT (r ->> 'ok')::boolean AND r ->> 'error' = 'conta_nao_verificada' AND r ->> 'owner_id' IS NULL,
    'conta não confirmada devia dar conta_nao_verificada sem dono, veio ' || r::text);
  BEGIN
    PERFORM public.brizu_plataforma_concluir_loja(pg_temp.id('k3'), pg_temp.id('admin'), pg_temp.id('golpe'));
    RAISE EXCEPTION 'FALHOU: concluiu com uma conta não confirmada';
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM pg_temp.confere(SQLERRM = 'dono_invalido', 'conta não confirmada: devia ser dono_invalido, veio ' || SQLERRM);
  END;
  PERFORM pg_temp.confere(pg_temp.conta(format('SELECT count(*) FROM public.shops WHERE owner_id = %L', pg_temp.id('golpe'))) = 0,
    'nenhuma loja para a conta não confirmada');
  -- cadastro com senha própria que depois recebeu convite: também não vira dono
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k6'), pg_temp.id('admin'), pg_temp.dados('Loja Golpe Dois', 'starter', 'golpe2'));
  PERFORM pg_temp.confere(NOT (r ->> 'ok')::boolean AND r ->> 'error' = 'conta_nao_verificada',
    'conta com senha e invited_at devia dar conta_nao_verificada, veio ' || r::text);
  BEGIN
    PERFORM public.brizu_plataforma_concluir_loja(pg_temp.id('k6'), pg_temp.id('admin'), pg_temp.id('golpe2'));
    RAISE EXCEPTION 'FALHOU: concluiu com conta de senha própria marcada como convidada';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- conta criada por convite (sem senha, ainda sem aceitar): é o dono, com o
  -- convite pendente (o servidor reenvia antes de concluir)
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k4'), pg_temp.id('admin'), pg_temp.dados('Loja Convidado', 'starter', 'convidado'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'owner_id')::uuid = pg_temp.id('convidado')
    AND (r ->> 'convite_pendente')::boolean,
    'conta criada por convite devia ser o dono com convite pendente, veio ' || r::text);
  r := public.brizu_plataforma_concluir_loja(pg_temp.id('k4'), pg_temp.id('admin'), pg_temp.id('convidado'));
  PERFORM pg_temp.confere((r ->> 'ok')::boolean, 'a loja do convidado devia ser criada, veio ' || r::text);
  -- a loja concluída pode ser apagada depois (a intenção não trava) e repetir avisa
  PERFORM pg_temp.apagar_loja((r ->> 'shop_id')::uuid);
  r := public.brizu_plataforma_iniciar_loja(pg_temp.id('k4'), pg_temp.id('admin'), pg_temp.dados('Loja Convidado', 'starter', 'convidado'));
  PERFORM pg_temp.confere(r ->> 'status' = 'CONCLUIDA' AND r ->> 'shop_id' IS NULL,
    'depois de apagar a loja, a intenção segue CONCLUIDA sem loja, veio ' || r::text);
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== quem executa
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.brizu_plataforma_iniciar_loja(uuid, uuid, jsonb)',
                           'public.brizu_plataforma_concluir_loja(uuid, uuid, uuid)'] LOOP
    PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
      AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa ' || f);
  END LOOP;
  PERFORM pg_temp.confere(NOT has_table_privilege('authenticated', 'public.platform_shop_creations', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.platform_shop_creations', 'SELECT'),
    'a intenção não é lida por anon nem authenticated');
  RAISE NOTICE 'OK: criação de loja pela plataforma atômica e idempotente';
END $$;

ROLLBACK;
