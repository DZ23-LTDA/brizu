-- Rotação do convite do pré-cadastro numa transação só (achado MÉDIO do
-- Codex; tarefa do orquestrador, 2026-12-07).
--
-- Antes: issuePreRegistrationInvite (src/lib/pre-registration.server.ts)
-- revogava os convites ativos num passo, criava o novo noutro e marcava o
-- pré-cadastro como INVITED num terceiro. Erros da revogação e da marcação eram
-- ignorados. Se a gravação do convite novo falhasse, o convite anterior já
-- estava revogado e o cadastro ficava sem convite válido.
--
-- Agora brizu_emitir_convite_pre_cadastro faz tudo numa transação:
--   * confere que quem emite é super_admin (o servidor já confere; aqui é a
--     segunda barreira, para o caso de um chamador do servidor esquecer);
--   * trava o convite ativo e depois a linha do pré-cadastro (FOR UPDATE), na
--     MESMA ordem da reivindicação do convite (migração 20261124001360) e
--     da abertura: duas emissões, abertura e reivindicação se enfileiram sem
--     impasse;
--   * exige readiness READY e status READY_FOR_INVITE ou INVITED. Em INVITED
--     é a ROTAÇÃO do convite: também recupera a emissão cuja resposta se
--     perdeu depois do commit. Link aberto, reivindicação em curso e os demais
--     estados são recusados;
--   * revoga o convite ativo e grava o novo (o índice único
--     pre_registration_one_active_invite exige essa ordem);
--   * marca o pré-cadastro como INVITED quando ainda era READY_FOR_INVITE (o
--     gatilho de transição confere).
-- Qualquer erro (hash inválido ou repetido, transição recusada) desfaz a
-- transação inteira: o convite anterior continua ACTIVE e o status não muda.
-- O token em claro nunca chega ao banco: só o hash (sha256 em hex).
-- Só service_role executa.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_emitir_convite_pre_cadastro(
  _pre_registration_id uuid,
  _token_hash text,
  _expires_at timestamptz,
  _emitido_por uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_cadastro record;
  v_revogados integer;
  v_convite uuid;
BEGIN
  IF _emitido_por IS NULL OR NOT coalesce(public.is_super_admin(_emitido_por), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _pre_registration_id IS NULL OR _expires_at IS NULL OR NOT isfinite(_expires_at)
     OR _expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'convite_invalido' USING ERRCODE = '22023';
  END IF;

  -- emissão e abertura do mesmo cadastro em fila (trava consultiva): fecha a
  -- janela em que a revogação pega um convite que nasceu depois da trava de
  -- convites abaixo (auditoria 002050, rodada 5)
  PERFORM pg_advisory_xact_lock(hashtextextended('pre-cadastro-convite:' || _pre_registration_id::text, 0));
  -- ordem das travas: CONVITE e depois CADASTRO, a mesma da reivindicação
  -- do convite (as duas variantes da migração 20261124001360) e da abertura
  -- (abaixo); outra ordem daria impasse com elas (auditoria 002050, rodada 4)
  PERFORM 1
    FROM public.pre_registration_claim_invites AS i
   WHERE i.pre_registration_id = _pre_registration_id
     AND i.status = 'ACTIVE'
   ORDER BY i.id
     FOR UPDATE;
  SELECT b.id, b.status, b.readiness INTO v_cadastro
    FROM public.pre_registered_businesses AS b
   WHERE b.id = _pre_registration_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pre_registration_not_found' USING ERRCODE = 'P0002';
  END IF;
  -- pronto para convidar, ou já convidado (rotação: o anterior é revogado e o
  -- novo vale). A rotação em INVITED também é a recuperação de uma emissão
  -- cuja resposta se perdeu depois do commit (o token só existia na resposta):
  -- emitir de novo revoga o perdido (auditoria 002050, rodada 2). Link aberto,
  -- reivindicação em curso e os demais estados: recusado.
  IF v_cadastro.status IS NULL OR v_cadastro.status NOT IN ('READY_FOR_INVITE', 'INVITED')
     OR v_cadastro.readiness IS DISTINCT FROM 'READY' THEN
    RAISE EXCEPTION 'pre_registration_not_ready' USING ERRCODE = 'P0001';
  END IF;
  -- rotação em INVITED só de convite que ninguém abriu: convite ativo já aberto
  -- ou com reivindicação começada não é revogado, mesmo que o status ainda
  -- diga INVITED (auditoria 002050, rodada 3). Em READY_FOR_INVITE (estado
  -- legado de emissão pela metade) a reemissão é sempre a saída (rodada 5).
  -- A abertura trava o MESMO convite e depois o cadastro, como aqui.
  IF v_cadastro.status = 'INVITED' AND EXISTS (
    SELECT 1 FROM public.pre_registration_claim_invites AS i
     WHERE i.pre_registration_id = _pre_registration_id
       AND i.status = 'ACTIVE'
       AND (i.opened_at IS NOT NULL OR i.claim_started_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'pre_registration_not_ready' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.pre_registration_claim_invites
     SET status = 'REVOKED'
   WHERE pre_registration_id = _pre_registration_id
     AND status = 'ACTIVE';
  GET DIAGNOSTICS v_revogados = ROW_COUNT;

  INSERT INTO public.pre_registration_claim_invites
    (pre_registration_id, token_hash, status, expires_at, created_by)
  VALUES
    (_pre_registration_id, _token_hash, 'ACTIVE', _expires_at, _emitido_por)
  RETURNING id INTO v_convite;

  IF v_cadastro.status = 'READY_FOR_INVITE' THEN
    UPDATE public.pre_registered_businesses
       SET status = 'INVITED'
     WHERE id = _pre_registration_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'invite_id', v_convite, 'revogados', v_revogados,
    'expires_at', _expires_at);
END;
$fn$;

-- Abertura do link do convite numa transação só (auditoria 002050, rodada 3).
-- Antes, inspectPreRegistrationToken marcava opened_at e depois LINK_OPENED em
-- dois passos soltos, ignorando os erros. Uma rotação no meio revogava um link
-- já aberto. Agora trava o convite e depois o cadastro (a mesma ordem da
-- emissão e da reivindicação); marca opened_at e passa INVITED para LINK_OPENED. Convite
-- que não está mais ACTIVE: 'invite_inactive', sem mudar nada. Devolve o
-- status do cadastro depois da abertura. Só service_role.
CREATE OR REPLACE FUNCTION public.brizu_abrir_convite_pre_cadastro(_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_cad uuid;
  v_status text;
  v_convite record;
BEGIN
  -- mesma ordem da emissão e da reivindicação: convite, depois cadastro
  SELECT i.pre_registration_id INTO v_cad
    FROM public.pre_registration_claim_invites AS i WHERE i.id = _invite_id;
  IF v_cad IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_not_found');
  END IF;
  -- em fila com a emissão do mesmo cadastro (trava consultiva, rodada 5)
  PERFORM pg_advisory_xact_lock(hashtextextended('pre-cadastro-convite:' || v_cad::text, 0));
  SELECT i.pre_registration_id, i.status, i.opened_at, i.expires_at INTO v_convite
    FROM public.pre_registration_claim_invites AS i WHERE i.id = _invite_id FOR UPDATE;
  SELECT b.status INTO v_status FROM public.pre_registered_businesses AS b WHERE b.id = v_cad FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pre_registration_not_found');
  END IF;
  IF v_convite.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_inactive');
  END IF;
  IF v_convite.expires_at <= clock_timestamp() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_expired');
  END IF;
  -- só cadastro convidado (ou com o link já aberto, ou com a reivindicação
  -- parada na verificação de posse, que volta pelo link). READY_FOR_INVITE com
  -- convite ACTIVE é emissão antiga pela metade: o link não abre e nada muda;
  -- a plataforma reemite (rodada 5)
  IF v_status IS NULL OR v_status NOT IN ('INVITED', 'LINK_OPENED', 'CLAIM_STARTED') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_inactive');
  END IF;
  IF v_convite.opened_at IS NULL THEN
    UPDATE public.pre_registration_claim_invites SET opened_at = clock_timestamp() WHERE id = _invite_id;
  END IF;
  IF v_status = 'INVITED' THEN
    UPDATE public.pre_registered_businesses SET status = 'LINK_OPENED' WHERE id = v_cad;
    v_status := 'LINK_OPENED';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', v_status);
END;
$fn$;

COMMENT ON FUNCTION public.brizu_abrir_convite_pre_cadastro(uuid) IS
  'Marca a abertura do link do convite numa transação: trava o convite e o cadastro (mesma ordem da emissão e da reivindicação), grava opened_at e passa INVITED para LINK_OPENED. Convite inativo ou vencido não muda nada. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_abrir_convite_pre_cadastro(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_convite_pre_cadastro(uuid) TO service_role;

COMMENT ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid) IS
  'Emite o convite do pré-cadastro numa transação: confere super_admin, trava o convite ativo e o cadastro (ordem da reivindicação), revoga o convite ativo, grava o novo (só o hash) e marca INVITED. Qualquer erro desfaz tudo (o convite anterior continua válido). Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid) TO service_role;

COMMIT;
