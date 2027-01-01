-- Aprovação do pedido de reivindicação (migração 20261124003632).
-- Roda como supabase_admin (mapa USUARIO de scripts/test-db-local.mjs): a sessão postgres passa por has_role.
--   * só super_admin lista e decide; pessoa comum, dona de outro estabelecimento e anon não;
--   * ninguém aprova o próprio pedido;
--   * aprovar: cria o estabelecimento da solicitante, grava ownership_verified_at/by/method, encerra os
--     outros pedidos do mesmo perfil e deixa auditoria;
--   * recusar: nada é concedido;
--   * e-mail sem confirmação e pedido sem ramo não são aprovados e nada fica gravado;
--   * decidido uma vez, não se decide de novo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_nome text;
  v_id uuid;
  v_import uuid;
  v_cad uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH v_nome IN ARRAY ARRAY['admin', 'dona', 'rival', 'estranha', 'semconfirmar', 'semramo'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at)
    VALUES (v_id, 'prova-reivindica-' || v_id || '@teste.invalid',
            CASE WHEN v_nome = 'semconfirmar' THEN NULL ELSE now() END);
    INSERT INTO ids VALUES (v_nome, v_id);
  END LOOP;
  INSERT INTO public.user_roles (user_id, role) SELECT id, 'super_admin' FROM ids WHERE nome = 'admin';
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  SELECT id, 'prova-reivindica.csv', 'BARBER', 'manual' FROM ids WHERE nome = 'admin'
  RETURNING id INTO v_import;
  FOREACH v_nome IN ARRAY ARRAY['cad', 'cad2'] LOOP
    INSERT INTO public.pre_registered_businesses (
      import_id, source, source_url, slug, status, readiness, identity_classification,
      record_hash, name, normalized_name, city, state, vertical,
      catalog_classification, provenance_status, catalog_visible
    ) VALUES (
      v_import, 'teste', 'https://teste.invalid/' || v_nome || '/' || v_import,
      'prova-' || v_nome || '-' || replace(v_import::text, '-', ''),
      'IMPORTED', 'READY', 'UNIQUE',
      encode(sha256(convert_to(v_nome || v_import::text, 'UTF8')), 'hex'), 'Prova ' || v_nome, 'prova ' || v_nome,
      'Cidade Teste', 'ZZ', 'BARBER', 'READY_FOR_CATALOG', 'APPROVED', true
    ) RETURNING id INTO v_cad;
    INSERT INTO ids VALUES (v_nome, v_cad);
  END LOOP;
  -- os pedidos: a dona e a rival no mesmo perfil; os demais no segundo
  FOREACH v_nome IN ARRAY ARRAY['dona', 'rival', 'semconfirmar', 'semramo', 'admin'] LOOP
    INSERT INTO public.pre_registration_claim_requests (pre_registration_id, requester_id, status, ramos)
    SELECT (SELECT id FROM ids WHERE nome = CASE WHEN v_nome IN ('dona', 'rival') THEN 'cad' ELSE 'cad2' END),
           i.id, 'PENDING', CASE WHEN v_nome = 'semramo' THEN NULL ELSE ARRAY['barbearia'] END
      FROM ids AS i WHERE i.nome = v_nome
    RETURNING id INTO v_id;
    INSERT INTO ids VALUES ('pedido_' || v_nome, v_id);
  END LOOP;
  SET LOCAL session_replication_role = origin;
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- o resultado da decisão, ou o SQLSTATE e a mensagem da recusa
CREATE FUNCTION pg_temp.decidir(_ator text, _pedido text, _decisao text,
  _metodo text DEFAULT 'telefone_do_estabelecimento', _motivo text DEFAULT 'liguei no número da vitrine')
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SELECT d.resultado INTO v FROM public.brizu_plataforma_decidir_reivindicacao(
    pg_temp.id(_ator), pg_temp.id(_pedido), _decisao, _metodo, _motivo) AS d;
  RETURN v;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;
CREATE FUNCTION pg_temp.situacao(_pedido text) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT status FROM public.pre_registration_claim_requests WHERE id = pg_temp.id(_pedido)
$f$;
CREATE FUNCTION pg_temp.sem_posse(_cad text) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT claimed_shop_id IS NULL AND ownership_verified_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.pre_registration_claim_invites i WHERE i.pre_registration_id = p.id)
    FROM public.pre_registered_businesses AS p WHERE p.id = pg_temp.id(_cad)
$f$;

-- ── quem pode ────────────────────────────────────────────────────────────────
SELECT pg_temp.confere(
  NOT has_function_privilege(papel, f.oid, 'EXECUTE'), papel || ' executa ' || f.proname)
  FROM pg_proc AS f CROSS JOIN unnest(ARRAY['anon', 'authenticated']) AS papel
 WHERE f.pronamespace = 'public'::regnamespace
   AND f.proname IN ('brizu_plataforma_decidir_reivindicacao', 'brizu_plataforma_pedidos_de_reivindicacao');
SELECT pg_temp.confere(
  NOT has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'INSERT')
  AND NOT has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'UPDATE'),
  'a pessoa grava direto na fila de pedidos');

SELECT pg_temp.confere(pg_temp.decidir('estranha', 'pedido_dona', 'aprovar') LIKE '42501 %', 'pessoa comum aprovou');
SELECT pg_temp.confere(pg_temp.decidir('dona', 'pedido_dona', 'aprovar') LIKE '42501 %', 'a solicitante aprovou o próprio pedido sem ser da plataforma');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_admin', 'aprovar') LIKE '42501 %', 'a plataforma aprovou o próprio pedido');
SELECT pg_temp.confere(pg_temp.sem_posse('cad') AND pg_temp.sem_posse('cad2') AND pg_temp.situacao('pedido_dona') = 'PENDING',
  'recusa de permissão deixou algo gravado');
-- as seis pessoas de um estabelecimento alheio, mesmo pelo servidor, não listam nem decidem
DO $$
DECLARE
  v_nome text;
  v_id uuid;
  v_loja uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOREACH v_nome IN ARRAY ARRAY['p_dona', 'p_socia', 'p_recepcao', 'p_profissional', 'p_cliente', 'p_estranho'] LOOP
    v_id := gen_random_uuid();
    INSERT INTO auth.users (id, email, email_confirmed_at)
    VALUES (v_id, 'prova-persona-' || v_id || '@teste.invalid', now());
    INSERT INTO ids VALUES (v_nome, v_id);
  END LOOP;
  INSERT INTO public.shops (owner_id, name, slug, ramos)
  SELECT id, 'Prova Persona', 'prova-persona-' || replace(id::text, '-', ''), ARRAY['barbearia']
    FROM ids WHERE nome = 'p_dona'
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT v_loja, i.id, x.papel::public.member_role
    FROM ids AS i
    JOIN (VALUES ('p_dona', 'owner'), ('p_socia', 'admin'), ('p_recepcao', 'reception'),
                 ('p_profissional', 'professional')) AS x(nome, papel) ON x.nome = i.nome;
  INSERT INTO public.clients (shop_id, user_id, name, phone)
  SELECT v_loja, id, 'Prova Cliente', '+5561900000000' FROM ids WHERE nome = 'p_cliente';
  SET LOCAL session_replication_role = origin;
END $$;
DO $$
DECLARE
  v_nome text;
BEGIN
  FOREACH v_nome IN ARRAY ARRAY['p_dona', 'p_socia', 'p_recepcao', 'p_profissional', 'p_cliente', 'p_estranho'] LOOP
    PERFORM pg_temp.confere(pg_temp.decidir(v_nome, 'pedido_dona', 'aprovar') LIKE '42501 %', v_nome || ' aprovou');
    PERFORM pg_temp.confere(pg_temp.decidir(v_nome, 'pedido_dona', 'recusar') LIKE '42501 %', v_nome || ' recusou');
    BEGIN
      PERFORM * FROM public.brizu_plataforma_pedidos_de_reivindicacao(pg_temp.id(v_nome));
      RAISE EXCEPTION 'FALHOU: % listou os pedidos', v_nome;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;
SELECT pg_temp.confere(pg_temp.sem_posse('cad') AND pg_temp.situacao('pedido_dona') = 'PENDING',
  'recusa por persona deixou algo gravado');
DO $$
BEGIN
  PERFORM * FROM public.brizu_plataforma_pedidos_de_reivindicacao(pg_temp.id('estranha'));
  RAISE EXCEPTION 'FALHOU: pessoa comum listou os pedidos';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
SELECT pg_temp.confere(
  (SELECT count(*) FROM public.brizu_plataforma_pedidos_de_reivindicacao(pg_temp.id('admin'))
    WHERE pre_registration_id IN (pg_temp.id('cad'), pg_temp.id('cad2'))) = 4, 'a plataforma não vê os 4 pendentes dos outros');
SELECT pg_temp.confere(
  (SELECT email_confirmado IS FALSE FROM public.brizu_plataforma_pedidos_de_reivindicacao(pg_temp.id('admin'))
    WHERE id = pg_temp.id('pedido_semconfirmar')), 'a lista não diz que o e-mail não foi confirmado');

-- ── o que não se aprova ──────────────────────────────────────────────────────
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_semconfirmar', 'aprovar') = 'conta_nao_confirmada', 'e-mail sem confirmação');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_semramo', 'aprovar') = 'sem_ramo', 'pedido sem ramo');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar', NULL) LIKE '22023 %', 'aprovou sem dizer como conferiu');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar', 'documento', '  ') LIKE '22023 %', 'aprovou sem anotar a conferência');
SELECT pg_temp.confere(pg_temp.sem_posse('cad') AND pg_temp.sem_posse('cad2'), 'recusa deixou posse ou convite');

-- o perfil saiu do catálogo depois do pedido: não se aprova, e nada fica
UPDATE public.pre_registered_businesses SET catalog_visible = false WHERE id = pg_temp.id('cad');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar') = 'indisponivel', 'aprovou perfil fora do catálogo');
SELECT pg_temp.confere(pg_temp.sem_posse('cad') AND pg_temp.situacao('pedido_dona') = 'PENDING', 'perfil fora do catálogo deixou algo');
UPDATE public.pre_registered_businesses SET catalog_visible = false, provenance_status = 'REJECTED' WHERE id = pg_temp.id('cad');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar') = 'indisponivel', 'aprovou proveniência rejeitada');
UPDATE public.pre_registered_businesses SET provenance_status = 'APPROVED', catalog_visible = true WHERE id = pg_temp.id('cad');
-- pedido em VERIFIED também está aberto: aparece na fila
UPDATE public.pre_registration_claim_requests SET status = 'VERIFIED' WHERE id = pg_temp.id('pedido_rival');
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM public.brizu_plataforma_pedidos_de_reivindicacao(pg_temp.id('admin'))
           WHERE id = pg_temp.id('pedido_rival')), 'pedido VERIFIED sumiu da fila');

-- ── recusar ──────────────────────────────────────────────────────────────────
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_semramo', 'recusar', NULL, 'não é do estabelecimento') = 'recusado', 'recusa');
SELECT pg_temp.confere(pg_temp.situacao('pedido_semramo') = 'REJECTED' AND pg_temp.sem_posse('cad2'), 'recusado concedeu algo');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_semramo', 'aprovar') = 'ja_decidido', 'recusado foi reaberto');

-- ── aprovar ──────────────────────────────────────────────────────────────────
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar') = 'aprovado', 'aprovação');
SELECT pg_temp.confere(
  (SELECT p.ownership_verified_at IS NOT NULL AND p.ownership_verified_by = pg_temp.id('admin')
      AND p.ownership_verification_method = 'telefone_do_estabelecimento' AND p.claimed_by = pg_temp.id('dona')
      AND p.status = 'CLAIMED'
     FROM public.pre_registered_businesses AS p WHERE p.id = pg_temp.id('cad')), 'verificação não gravada');
SELECT pg_temp.confere(
  (SELECT s.owner_id = pg_temp.id('dona') AND s.claim_status = 'claimed' AND s.ramos = ARRAY['barbearia']
     FROM public.shops AS s JOIN public.pre_registered_businesses AS p ON p.claimed_shop_id = s.id
    WHERE p.id = pg_temp.id('cad')), 'o estabelecimento não é da solicitante');
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM public.shop_members AS m JOIN public.pre_registered_businesses AS p ON p.claimed_shop_id = m.shop_id
           WHERE p.id = pg_temp.id('cad') AND m.user_id = pg_temp.id('dona') AND m.role = 'owner'), 'sem vínculo de dona');
SELECT pg_temp.confere(pg_temp.situacao('pedido_dona') = 'COMPLETED' AND pg_temp.situacao('pedido_rival') = 'REJECTED',
  'os pedidos não foram encerrados');
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM public.pre_registration_events
           WHERE event_type = 'CLAIM_REJECTED' AND metadata->>'request_id' = pg_temp.id('pedido_rival')::text),
  'o pedido rival foi encerrado sem rastro');
SELECT pg_temp.confere(
  EXISTS (SELECT 1 FROM public.platform_audit_log
           WHERE action = 'catalog_claim.approve' AND actor_id = pg_temp.id('admin') AND target_user_id = pg_temp.id('dona')),
  'aprovação sem auditoria');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_rival', 'aprovar') = 'ja_decidido', 'a rival foi aprovada depois');
SELECT pg_temp.confere(pg_temp.decidir('admin', 'pedido_dona', 'aprovar') = 'ja_decidido', 'aprovado duas vezes');

ROLLBACK;
