-- Convite do pré-cadastro numa transação só (migração 20261124002050).
-- Como a API chama: sessão authenticator e papel service_role (has_role libera
-- a sessão postgres, por isso a prova NÃO roda como postgres; roda como
-- supabase_admin, no mapa USUARIO de scripts/test-db-local.mjs).
--   * quem não é super_admin: 42501, nada muda;
--   * falha forçada na gravação do convite novo (hash inválido, hash repetido):
--     o convite anterior continua ACTIVE e o status não muda;
--   * vencimento no passado: recusado antes de mexer em nada;
--   * estado legado (READY_FOR_INVITE com convite ACTIVE): o link não abre e
--     nada muda; mesmo com o convite marcado como aberto, a reemissão FORÇADA
--     (com motivo auditado, desde a 20261124002080) recupera;
--   * emissão válida: revoga o anterior, grava o novo, marca INVITED;
--   * de novo (já INVITED): rotação, que também recupera a resposta perdida
--     depois do commit: revoga o emitido, o novo vale, segue INVITED;
--   * status INVITED com o convite ativo já aberto: rotação recusada;
--   * abertura (brizu_abrir_convite_pre_cadastro): convite revogado não muda
--     nada; o ativo ganha opened_at e o cadastro vira LINK_OPENED;
--   * link aberto (LINK_OPENED): invite_already_opened (desde a 20261124002080),
--     o ativo continua;
--   * pré-cadastro inexistente: pre_registration_not_found;
--   * só service_role executa.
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
  v_conv uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, 'prova-convite-admin-' || v_admin || '@teste.invalid'),
    (v_comum, 'prova-convite-comum-' || v_comum || '@teste.invalid');
  INSERT INTO public.user_roles (user_id, role) VALUES (v_admin, 'super_admin');
  INSERT INTO public.marketplace_imports (created_by, filename, vertical, source)
  VALUES (v_admin, 'prova-convite.csv', 'BARBER', 'manual') RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (
    import_id, source, source_url, slug, status, readiness, identity_classification,
    record_hash, name, normalized_name, city, state, vertical
  ) VALUES (
    v_import, 'teste', 'https://teste.invalid/convite/' || v_admin, 'prova-convite-' || replace(v_admin::text, '-', ''),
    'READY_FOR_INVITE', 'READY', 'UNIQUE',
    encode(sha256(convert_to('prova-convite-' || v_admin, 'UTF8')), 'hex'), 'Prova Convite', 'prova convite',
    'Cidade Teste', 'ZZ', 'BARBER'
  ) RETURNING id INTO v_cad;
  -- o convite que já existia (o "anterior")
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, status, expires_at, created_by)
  VALUES (v_cad, encode(sha256(convert_to('anterior-' || v_cad, 'UTF8')), 'hex'), 'ACTIVE', now() + interval '10 days', v_admin)
  RETURNING id INTO v_conv;
  SET LOCAL session_replication_role = origin;
  INSERT INTO ids VALUES ('admin', v_admin), ('comum', v_comum), ('cad', v_cad), ('anterior', v_conv);
END $$;

CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE FUNCTION pg_temp.situacao_convite(_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status FROM public.pre_registration_claim_invites WHERE id = _id
$f$;
CREATE FUNCTION pg_temp.ativos() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT count(*)::int FROM public.pre_registration_claim_invites
   WHERE pre_registration_id = (SELECT id FROM ids WHERE nome = 'cad') AND status = 'ACTIVE'
$f$;
CREATE FUNCTION pg_temp.situacao_cadastro() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT status FROM public.pre_registered_businesses WHERE id = (SELECT id FROM ids WHERE nome = 'cad')
$f$;
-- marca (ou desfaz) a abertura de um convite direto na tabela: simula a
-- abertura feita pela metade pelo caminho antigo
CREATE FUNCTION pg_temp.marcar_aberto(_id uuid, _aberto boolean) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  UPDATE public.pre_registration_claim_invites SET opened_at = CASE WHEN _aberto THEN now() END WHERE id = _id
$f$;
CREATE FUNCTION pg_temp.foi_aberto(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT opened_at IS NOT NULL FROM public.pre_registration_claim_invites WHERE id = _id
$f$;
-- a versão do convite que a "tela" vê agora (20261124002080)
CREATE FUNCTION pg_temp.versao() RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT coalesce((SELECT invite_version FROM public.pre_registered_businesses
                    WHERE id = (SELECT id FROM ids WHERE nome = 'cad')), 0)
$f$;
CREATE FUNCTION pg_temp.hash(_t text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT encode(sha256(convert_to(_t, 'UTF8')), 'hex')
$f$;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
-- o anterior intacto e o cadastro como estava
CREATE FUNCTION pg_temp.nada_mudou(_caso text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM pg_temp.confere(pg_temp.situacao_convite(pg_temp.id('anterior')) = 'ACTIVE' AND pg_temp.ativos() = 1
    AND pg_temp.situacao_cadastro() = 'READY_FOR_INVITE',
    _caso || ': o convite anterior tinha de continuar ACTIVE e o cadastro READY_FOR_INVITE');
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.id(text), pg_temp.situacao_convite(uuid), pg_temp.ativos(),
  pg_temp.situacao_cadastro(), pg_temp.marcar_aberto(uuid, boolean), pg_temp.foi_aberto(uuid), pg_temp.versao(), pg_temp.hash(text), pg_temp.confere(boolean, text), pg_temp.nada_mudou(text) TO PUBLIC;

-- daqui em diante, como a API: sessão authenticator, papel service_role
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) \g /dev/null
SET LOCAL ROLE service_role;

-- ===== quem não é super_admin: 42501
DO $$
BEGIN
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-1'), now() + interval '30 days', pg_temp.id('comum'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: quem não é super_admin emitiu convite';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_temp.nada_mudou('não super_admin');
END $$;

-- ===== falha forçada na gravação do convite novo: nada muda
DO $$
BEGIN
  -- hash inválido (a restrição do token recusa a gravação)
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), 'nao-e-hash', now() + interval '30 days', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: hash inválido foi gravado';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM pg_temp.nada_mudou('hash inválido');
  -- hash repetido (o do convite anterior: a unicidade recusa a gravação)
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('anterior-' || pg_temp.id('cad')),
      now() + interval '30 days', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: hash repetido foi gravado';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  PERFORM pg_temp.nada_mudou('hash repetido');
  -- vencimento no passado: recusado antes de mexer em nada
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-2'), now() - interval '1 minute', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: convite já vencido foi gravado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM pg_temp.nada_mudou('vencimento no passado');
END $$;

-- ===== emissão válida: revoga o anterior, grava o novo, marca INVITED
DO $$
DECLARE r jsonb; v_novo uuid;
BEGIN
  -- estado LEGADO (emissão antiga pela metade): READY_FOR_INVITE com convite
  -- ACTIVE. O link não abre e nada muda (rodada 5)...
  r := public.brizu_abrir_convite_pre_cadastro(pg_temp.id('anterior'));
  PERFORM pg_temp.confere(r ->> 'error' = 'invite_inactive' AND pg_temp.situacao_cadastro() = 'READY_FOR_INVITE'
    AND NOT pg_temp.foi_aberto(pg_temp.id('anterior')),
    'abrir em READY_FOR_INVITE devia dar invite_inactive sem mudar nada, veio ' || r::text);
  -- ...e mesmo com o convite marcado como aberto pelo caminho antigo, a
  -- reemissão é a saída (não fica preso)
  PERFORM pg_temp.marcar_aberto(pg_temp.id('anterior'), true);
  -- (desde a 20261124002080, só pela reemissão forçada, com motivo auditado:
  -- nenhum link aberto morre sem rastro; sem forçar, invite_already_opened)
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-3a'), now() + interval '30 days', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: rodou sem forçar um convite já aberto em READY_FOR_INVITE';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'invite_already_opened', 'legado aberto sem forçar: devia ser invite_already_opened, veio ' || SQLERRM);
  END;
  r := public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-3'), now() + interval '30 days', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), true, 'abertura antiga pela metade');
  v_novo := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'revogados')::int = 1, 'a emissão válida devia dar ok com 1 revogado, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao_convite(pg_temp.id('anterior')) = 'REVOKED', 'o anterior devia ficar REVOKED');
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v_novo) = 'ACTIVE' AND pg_temp.ativos() = 1, 'só o novo devia ficar ACTIVE');
  PERFORM pg_temp.confere(pg_temp.situacao_cadastro() = 'INVITED', 'o cadastro devia ficar INVITED');
  -- de novo, já INVITED: ROTAÇÃO (e recuperação da resposta perdida depois do
  -- commit): o convite emitido acima é revogado, o novo vale, o status fica INVITED
  r := public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-4'), now() + interval '30 days', pg_temp.id('admin'), 'INVITED', pg_temp.versao(), false, NULL);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND (r ->> 'revogados')::int = 1, 'a rotação devia dar ok com 1 revogado, veio ' || r::text);
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v_novo) = 'REVOKED', 'na rotação, o convite anterior devia ficar REVOKED');
  v_novo := (r ->> 'invite_id')::uuid;
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v_novo) = 'ACTIVE' AND pg_temp.ativos() = 1
    AND pg_temp.situacao_cadastro() = 'INVITED', 'na rotação, só o novo ACTIVE e o cadastro segue INVITED');
  -- status ainda INVITED mas o convite ativo JÁ ABERTO (abertura antiga feita
  -- pela metade): a rotação é recusada e o convite aberto continua
  PERFORM pg_temp.marcar_aberto(v_novo, true);
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-7'), now() + interval '30 days', pg_temp.id('admin'), 'INVITED', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: rodou um convite já aberto';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'invite_already_opened', 'convite aberto: devia ser invite_already_opened (migração 20261124002080), veio ' || SQLERRM);
  END;
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v_novo) = 'ACTIVE' AND pg_temp.ativos() = 1, 'o convite aberto devia continuar ACTIVE');
  PERFORM pg_temp.marcar_aberto(v_novo, false);
  -- abrir um convite REVOGADO: nada muda
  r := public.brizu_abrir_convite_pre_cadastro(pg_temp.id('anterior'));
  PERFORM pg_temp.confere(r ->> 'error' = 'invite_inactive' AND pg_temp.situacao_cadastro() = 'INVITED',
    'abrir convite revogado devia dar invite_inactive sem mudar o cadastro, veio ' || r::text);
  -- abrir o convite ativo: numa transação só, marca a abertura e LINK_OPENED
  r := public.brizu_abrir_convite_pre_cadastro(v_novo);
  PERFORM pg_temp.confere((r ->> 'ok')::boolean AND r ->> 'status' = 'LINK_OPENED'
    AND pg_temp.situacao_cadastro() = 'LINK_OPENED' AND pg_temp.foi_aberto(v_novo),
    'a abertura devia marcar opened_at e LINK_OPENED, veio ' || r::text);
  -- link aberto (LINK_OPENED): não roda mais; o convite ativo continua
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(pg_temp.id('cad'), pg_temp.hash('novo-6'), now() + interval '30 days', pg_temp.id('admin'), 'LINK_OPENED', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: emitiu para cadastro com o link já aberto';
  EXCEPTION WHEN raise_exception THEN
    PERFORM pg_temp.confere(SQLERRM = 'invite_already_opened', 'devia ser invite_already_opened (migração 20261124002080), veio ' || SQLERRM);
  END;
  PERFORM pg_temp.confere(pg_temp.situacao_convite(v_novo) = 'ACTIVE' AND pg_temp.ativos() = 1, 'o convite ativo devia continuar');
  -- pré-cadastro inexistente
  BEGIN
    PERFORM public.brizu_emitir_convite_pre_cadastro(gen_random_uuid(), pg_temp.hash('novo-5'), now() + interval '30 days', pg_temp.id('admin'), 'READY_FOR_INVITE', pg_temp.versao(), false, NULL);
    RAISE EXCEPTION 'FALHOU: emitiu para pré-cadastro inexistente';
  EXCEPTION WHEN no_data_found THEN
    PERFORM pg_temp.confere(SQLERRM = 'pre_registration_not_found', 'devia ser pre_registration_not_found, veio ' || SQLERRM);
  END;
END $$;

RESET ROLE;
RESET SESSION AUTHORIZATION;

-- ===== quem executa
DO $$
DECLARE f constant text := 'public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid, text, integer, boolean, text)';
BEGIN
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', f, 'EXECUTE')
    AND NOT has_function_privilege('authenticated', f, 'EXECUTE')
    AND has_function_privilege('service_role', f, 'EXECUTE'), 'só service_role executa ' || f);
  PERFORM pg_temp.confere(NOT has_function_privilege('anon', 'public.brizu_abrir_convite_pre_cadastro(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.brizu_abrir_convite_pre_cadastro(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.brizu_abrir_convite_pre_cadastro(uuid)', 'EXECUTE'),
    'só service_role executa brizu_abrir_convite_pre_cadastro');
  RAISE NOTICE 'OK: convite do pré-cadastro numa transação só';
END $$;

ROLLBACK;
