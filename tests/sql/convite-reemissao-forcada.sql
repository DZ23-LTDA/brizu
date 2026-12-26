-- Convite do pré-cadastro: status esperado conferido com a linha travada e
-- reemissão forçada com motivo e auditoria (migração 20261124002080).
-- Como a API chama: sessão authenticator e papel service_role (roda como
-- supabase_admin, no mapa USUARIO de scripts/test-db-local.mjs).
--   * argumentos: status esperado nulo ou fora da lista, _forcar nulo:
--     convite_invalido; forçar sem motivo, curto ou longo: motivo_obrigatorio;
--     nada muda;
--   * status esperado diferente do da linha: invite_state_changed, nada muda;
--   * link aberto sem forçar: invite_already_opened, o convite aberto continua;
--   * reemissão forçada de LINK_OPENED: revoga o aberto, grava o novo, o
--     cadastro volta a INVITED (por READY_FOR_INVITE) e a auditoria registra
--     quem, o motivo, o status anterior e os revogados;
--   * forçada de INVITED com o convite ativo já aberto: idem, auditada;
--   * _forcar numa rotação comum (nada aberto): segue, sem auditoria;
--   * reivindicação começada (claim_started_at): invite_claim_in_progress,
--     mesmo forçada;
--   * quem não é super_admin: 42501, mesmo forçando;
--   * a versão de quatro argumentos não existe mais; a nova só service_role.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;

DO $$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_comum uuid := gen_random_uuid();
  v_import uuid;
  v_cad uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'prova-reemissao-admin-' || v_admin || '@teste.invalid'),
    (v_comum, 'prova-reemissao-comum-' || v_comum || '@teste.invalid');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_admin, 'super_admin');
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_admin, 'prova-reemissao.csv', 'BARBER', 'manual') RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (
    import_id, source, source_url, slug, status, readiness, identity_classification,
    record_hash, name, normalized_name, city, state, vertical
  ) VALUES (
    v_import, 'teste', 'https://teste.invalid/reemissao/' || v_admin, 'prova-reemissao-' || replace(v_admin::text, '-', ''),
    'READY_FOR_INVITE', 'READY', 'UNIQUE',
    encode(sha256(convert_to('prova-reemissao-' || v_admin, 'UTF8')), 'hex'), 'Prova Reemissão', 'prova reemissao',
    'Cidade Teste', 'ZZ', 'BARBER'
  ) RETURNING id INTO v_cad;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('admin', v_admin), ('comum', v_comum), ('cad', v_cad);
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.hash(_t text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT encode(sha256(convert_to(_t, 'UTF8')), 'hex')
$f$;
CREATE FUNCTION pg_temp.ativo() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT i.id FROM public.pre_registration_claim_invites AS i
   WHERE i.pre_registration_id = (SELECT id FROM ids WHERE nome = 'cad') AND i.status = 'ACTIVE'
$f$;
CREATE FUNCTION pg_temp.ativos() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.pre_registration_claim_invites
   WHERE pre_registration_id = (SELECT id FROM ids WHERE nome = 'cad') AND status = 'ACTIVE'
$f$;
CREATE FUNCTION pg_temp.situacao_convite(_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status FROM public.pre_registration_claim_invites WHERE id = _id
$f$;
CREATE FUNCTION pg_temp.situacao_cadastro() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status FROM public.pre_registered_businesses WHERE id = (SELECT id FROM ids WHERE nome = 'cad')
$f$;
CREATE FUNCTION pg_temp.auditorias() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.platform_audit_log
   WHERE action = 'pre_registration.invite_force_reissue'
     AND metadata ->> 'pre_registration_id' = (SELECT id FROM ids WHERE nome = 'cad')::text
$f$;
-- a auditoria de UMA reemissão, pelo convite novo (todas nascem nesta mesma
-- transação: created_at = now() é igual e não serve para ordenar)
CREATE FUNCTION pg_temp.auditoria_do(_convite uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT jsonb_build_object('actor_id', actor_id, 'reason', reason, 'metadata', metadata)
    FROM public.platform_audit_log
   WHERE action = 'pre_registration.invite_force_reissue'
     AND metadata ->> 'pre_registration_id' = (SELECT id FROM ids WHERE nome = 'cad')::text
     AND metadata ->> 'invite_id' = _convite::text
$f$;
-- marca a abertura (ou o começo da reivindicação) direto na tabela: simula o
-- caminho antigo pela metade
CREATE FUNCTION pg_temp.marcar(_id uuid, _aberto boolean, _reivindicando boolean) RETURNS void
LANGUAGE sql SECURITY DEFINER AS $f$
  UPDATE public.pre_registration_claim_invites
     SET opened_at = CASE WHEN _aberto THEN now() END,
         claim_started_at = CASE WHEN _reivindicando THEN now() END
   WHERE id = _id
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- a versão do convite que a "tela" vê agora
CREATE FUNCTION pg_temp.versao() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT invite_version FROM public.pre_registered_businesses WHERE id = (SELECT id FROM ids WHERE nome = 'cad')
$f$;
-- emite como a API, com a versão atual (ou a dada, para simular a tela velha);
-- devolve o jsonb ou o código do erro
CREATE FUNCTION pg_temp.emitir(_semente text, _esperado text, _forcar boolean, _motivo text,
  _por text DEFAULT 'admin', _versao integer DEFAULT NULL, _usar_versao boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  RETURN public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash(_semente),
    now() + interval '30 days', pg_temp.id(_por), _esperado,
    CASE WHEN _usar_versao THEN coalesce(_versao, pg_temp.versao()) END, _forcar, _motivo);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('erro', SQLERRM, 'estado', SQLSTATE);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.hash(text), pg_temp.ativo(), pg_temp.ativos(),
  pg_temp.situacao_convite(uuid), pg_temp.situacao_cadastro(), pg_temp.auditorias(), pg_temp.auditoria_do(uuid),
  pg_temp.marcar(uuid, boolean, boolean), pg_temp.confere(boolean, text), pg_temp.versao(),
  pg_temp.emitir(text, text, boolean, text, text, integer, boolean) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator, papel service_role
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;

DO $$
DECLARE r jsonb; v1 uuid; v2 uuid; v3 uuid; v4 uuid;
BEGIN
  -- ===== argumentos inválidos: nada muda (sem convite, READY_FOR_INVITE)
  r := pg_temp.emitir('a1', NULL, false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'convite_invalido', 'status esperado nulo: convite_invalido, veio ' || r::text);
  r := pg_temp.emitir('a2', 'CLAIM_STARTED', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'convite_invalido', 'status esperado fora da lista: convite_invalido, veio ' || r::text);
  r := pg_temp.emitir('a3', 'READY_FOR_INVITE', NULL, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'convite_invalido', '_forcar nulo: convite_invalido, veio ' || r::text);
  r := pg_temp.emitir('a5', 'READY_FOR_INVITE', false, NULL, 'admin', NULL, false);
  PERFORM pg_temp.confere(r ->> 'erro' = 'convite_invalido', 'versão nula: convite_invalido, veio ' || r::text);
  r := pg_temp.emitir('a6', 'READY_FOR_INVITE', false, NULL, 'admin', -1);
  PERFORM pg_temp.confere(r ->> 'erro' = 'convite_invalido', 'versão negativa: convite_invalido, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.ativos() = 0 AND pg_temp.situacao_cadastro() = 'READY_FOR_INVITE',
    'argumento inválido não pode mudar nada');

  -- ===== status esperado diferente do da linha: nada muda
  r := pg_temp.emitir('a4', 'INVITED', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_state_changed', 'esperado INVITED em READY_FOR_INVITE: invite_state_changed, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.ativos() = 0 AND pg_temp.situacao_cadastro() = 'READY_FOR_INVITE',
    'status esperado errado não pode mudar nada');

  -- ===== primeira emissão: INVITED, sem auditoria
  r := pg_temp.emitir('e1', 'READY_FOR_INVITE', false, NULL);
  v1 := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT (r ->> 'forcada')::boolean AND pg_temp.ativo() = v1
    AND pg_temp.situacao_cadastro() = 'INVITED' AND pg_temp.auditorias() = 0,
    'primeira emissão: INVITED, só o novo ativo, sem auditoria, veio ' || r::text);

  -- a tela ainda via READY_FOR_INVITE (outra aba emitiu): recusado, o link da
  -- outra aba continua
  r := pg_temp.emitir('e2', 'READY_FOR_INVITE', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_state_changed' AND pg_temp.ativo() = v1,
    'outra aba: invite_state_changed e o link dela continua, veio ' || r::text);
  -- a versão soma a cada emissão; a rotação de INVITED não muda o status, só a
  -- versão: quem viu a versão velha (outro operador, ou a tentativa que estourou
  -- o prazo da tela) é recusado e o link novo continua (auditoria 002080, rodada 1)
  PERFORM pg_temp.confere(pg_temp.versao() = 1 AND (r IS NOT NULL), 'a primeira emissão devia levar a versão a 1');
  r := pg_temp.emitir('e2b', 'INVITED', false, NULL, 'admin', 0);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_state_changed' AND pg_temp.ativo() = v1 AND pg_temp.versao() = 1,
    'rotação com a versão velha: invite_state_changed e o link novo continua, veio ' || r::text);

  -- _forcar sem link aberto: forcar_inaplicavel, nada muda e nada é auditado
  -- (não existe "forçada" sem auditoria; auditoria 002080, rodada 5)
  r := pg_temp.emitir('e3', 'INVITED', true, 'rotação pedida pelo suporte');
  PERFORM pg_temp.confere(r ->> 'erro' = 'forcar_inaplicavel' AND pg_temp.ativo() = v1
    AND pg_temp.versao() = 1 AND pg_temp.auditorias() = 0,
    'forçar sem nada aberto: forcar_inaplicavel sem mudar nada, veio ' || r::text);
  -- a rotação comum (sem forçar) segue, sem auditoria
  r := pg_temp.emitir('e3b', 'INVITED', false, NULL);
  v2 := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND NOT (r ->> 'forcada')::boolean
    AND pg_temp.situacao_convite(v1) = 'REVOKED' AND pg_temp.ativo() = v2 AND pg_temp.auditorias() = 0,
    'rotação comum: segue sem auditoria, veio ' || r::text);

  -- ===== link aberto (LINK_OPENED)
  r := public.brizu_abrir_convite_pre_cadastro(v2);
  PERFORM pg_temp.confere(r ->> 'status' = 'LINK_OPENED', 'a abertura devia dar LINK_OPENED, veio ' || r::text);
  -- sem forçar: invite_already_opened
  r := pg_temp.emitir('e4', 'LINK_OPENED', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_already_opened' AND pg_temp.ativo() = v2
    AND pg_temp.situacao_cadastro() = 'LINK_OPENED', 'link aberto sem forçar: invite_already_opened, veio ' || r::text);
  -- forçar sem motivo, curto, longo, só espaços: motivo_obrigatorio
  r := pg_temp.emitir('e5', 'LINK_OPENED', true, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'motivo_obrigatorio', 'forçar sem motivo: motivo_obrigatorio, veio ' || r::text);
  r := pg_temp.emitir('e6', 'LINK_OPENED', true, '  oi  ');
  PERFORM pg_temp.confere(r ->> 'erro' = 'motivo_obrigatorio', 'motivo curto: motivo_obrigatorio, veio ' || r::text);
  r := pg_temp.emitir('e7', 'LINK_OPENED', true, repeat('x', 501));
  PERFORM pg_temp.confere(r ->> 'erro' = 'motivo_obrigatorio', 'motivo longo: motivo_obrigatorio, veio ' || r::text);
  r := pg_temp.emitir('e8', 'LINK_OPENED', true, '      ');
  PERFORM pg_temp.confere(r ->> 'erro' = 'motivo_obrigatorio', 'motivo só com espaços: motivo_obrigatorio, veio ' || r::text);
  -- quem não é super_admin, mesmo forçando
  r := pg_temp.emitir('e9', 'LINK_OPENED', true, 'dono perdeu o link', 'comum');
  PERFORM pg_temp.confere(r ->> 'estado' = '42501', 'não super_admin forçando: 42501, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.ativo() = v2 AND pg_temp.situacao_cadastro() = 'LINK_OPENED' AND pg_temp.auditorias() = 0,
    'as recusas não podem mudar nada');

  -- forçada, com motivo: revoga o aberto, novo ativo, INVITED, auditada
  r := pg_temp.emitir('e10', 'LINK_OPENED', true, '  O dono perdeu o link aberto  ');
  v3 := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'forcada')::boolean AND (r ->> 'revogados')::int = 1,
    'reemissão forçada: ok, forcada, 1 revogado, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v2) = 'REVOKED' AND pg_temp.ativo() = v3 AND pg_temp.ativos() = 1
    AND pg_temp.situacao_cadastro() = 'INVITED', 'forçada: o aberto REVOKED, só o novo ACTIVE, cadastro INVITED');
  r := pg_temp.auditoria_do(v3);
  PERFORM pg_temp.confere(pg_temp.auditorias() = 1 AND (r ->> 'actor_id')::uuid = pg_temp.id('admin')
    AND r ->> 'reason' = 'O dono perdeu o link aberto'
    AND r -> 'metadata' ->> 'status_anterior' = 'LINK_OPENED'
    AND (r -> 'metadata' ->> 'revogados')::int = 1 AND (r -> 'metadata' ->> 'invite_id')::uuid = v3
    AND r -> 'metadata' -> 'convites_revogados' = jsonb_build_array(v2),
    'auditoria da reemissão forçada (quem, motivo aparado, status anterior, revogados, convite), veio ' || coalesce(r::text, 'nada'));

  -- ===== INVITED com o convite ativo já aberto (abertura antiga pela metade)
  PERFORM pg_temp.marcar(v3, true, false);
  r := pg_temp.emitir('e11', 'INVITED', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_already_opened' AND pg_temp.ativo() = v3,
    'INVITED com convite aberto sem forçar: invite_already_opened, veio ' || r::text);
  r := pg_temp.emitir('e12', 'INVITED', true, 'abertura antiga pela metade');
  v4 := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'forcada')::boolean AND pg_temp.ativo() = v4
    AND pg_temp.situacao_cadastro() = 'INVITED' AND pg_temp.auditorias() = 2
    AND pg_temp.auditoria_do(v4) -> 'metadata' ->> 'status_anterior' = 'INVITED',
    'INVITED com convite aberto forçada: ok e auditada, veio ' || r::text);

  -- ===== reivindicação começada: nunca, nem forçada
  PERFORM pg_temp.marcar(v4, true, true);
  r := pg_temp.emitir('e13', 'INVITED', true, 'tentando reemitir no meio da posse');
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_claim_in_progress' AND pg_temp.ativo() = v4 AND pg_temp.auditorias() = 2,
    'reivindicação começada: invite_claim_in_progress, nada muda, veio ' || r::text);
  r := pg_temp.emitir('e14', 'INVITED', false, NULL);
  PERFORM pg_temp.confere(r ->> 'erro' = 'invite_claim_in_progress', 'reivindicação começada sem forçar: invite_claim_in_progress, veio ' || r::text);
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== quem executa; a versão de quatro argumentos saiu
DO $$
DECLARE f constant text := 'public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid, text, integer, boolean, text)';
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa ' || f);
  PERFORM pg_temp.confere(to_regprocedure('public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid)') IS NULL,
    'a versão de quatro argumentos (sem status esperado) não pode existir');
  RAISE NOTICE 'OK: status esperado e reemissão forçada do convite';
END $$;

ROLLBACK;
