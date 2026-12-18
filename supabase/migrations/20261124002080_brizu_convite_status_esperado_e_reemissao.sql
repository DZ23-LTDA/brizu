-- Convite do pré-cadastro: o que a tela viu (status e versão do convite)
-- conferido com a linha travada, e reemissão forçada com motivo e auditoria
-- (tarefa do orquestrador, 2026-12-07; fecha o risco residual do lote de tela
-- da 20261124002050).
--
-- Antes: a tela mandava o status que viu e o SERVIDOR DE APP conferia numa
-- leitura anterior à RPC. Entre essa leitura e a função sobrava uma janela: dois
-- super_admins emitindo o mesmo cadastro no mesmo instante, o segundo passava
-- pela leitura antes do commit do primeiro e rotacionava, matando o link
-- recém-gerado (ALTO do Codex, aceito como risco temporário). E não havia como
-- reemitir para quem perdeu um link já aberto.
--
-- Agora:
--   * pre_registered_businesses.invite_version: contador de emissões do
--     convite, somado a cada emissão. A rotação de um cadastro INVITED não muda
--     o status; só a versão distingue "o convite que eu vi" de "um convite que
--     outro operador (ou a minha tentativa anterior, que estourou o prazo da
--     tela) acabou de emitir" (auditoria 002080, rodada 1);
--   * brizu_emitir_convite_pre_cadastro recebe _status_esperado e
--     _versao_esperada (o que a tela viu). Os dois são conferidos DEPOIS das
--     travas (convite e cadastro, na ordem da reivindicação): se a linha
--     travada estiver noutro status ou noutra versão, 'invite_state_changed' e
--     nada muda. Obrigatórios: ninguém emite sem dizer o que viu;
--   * _forcar e _motivo: a reemissão FORÇADA, para o dono que perdeu um link já
--     aberto (LINK_OPENED, ou convite ativo já aberto em qualquer status, como a
--     abertura antiga pela metade em READY_FOR_INVITE ou INVITED). Exige o
--     motivo (5 a 500 caracteres, aparado) e grava a auditoria em
--     platform_audit_log ('pre_registration.invite_force_reissue', quem, o
--     motivo em reason, e no metadata o cadastro, o status anterior, os
--     revogados com os ids e o convite novo). Sem _forcar, link aberto dá
--     'invite_already_opened': nenhum link aberto morre sem motivo auditado.
--     _forcar sem link aberto dá 'forcar_inaplicavel' (a rotação comum basta).
-- Reivindicação começada (convite ativo com claim_started_at) nunca é
-- reemitida, nem forçada: 'invite_claim_in_progress' (o dono está na
-- verificação de posse e o link dele seguiria morto).
-- LINK_OPENED -> INVITED não é transição válida do gatilho: a reemissão forçada
-- passa por READY_FOR_INVITE -> INVITED na mesma transação.
-- A versão de quatro argumentos sai: não sobra caminho que emita sem o que a
-- tela viu. Deploy: esta migração e o servidor novo saem JUNTOS (o servidor
-- antigo chama a versão de quatro argumentos). Só service_role executa.
BEGIN;

ALTER TABLE public.pre_registered_businesses
  ADD COLUMN IF NOT EXISTS invite_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.pre_registered_businesses.invite_version IS
  'Contador de emissões do convite (somado por brizu_emitir_convite_pre_cadastro). A tela manda a versão que viu; o banco recusa (invite_state_changed) se outra emissão passou na frente.';

DROP FUNCTION IF EXISTS public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid);

CREATE OR REPLACE FUNCTION public.brizu_emitir_convite_pre_cadastro(
  _pre_registration_id uuid,
  _token_hash text,
  _expires_at timestamptz,
  _emitido_por uuid,
  _status_esperado text,
  _versao_esperada integer,
  _forcar boolean,
  _motivo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_cadastro record;
  v_revogados integer;
  v_revogados_ids jsonb;
  v_convite uuid;
  v_aberto boolean;
  v_reivindicando boolean;
  v_forcada boolean := false;
  v_motivo text := nullif(btrim(coalesce(_motivo, '')), '');
BEGIN
  IF _emitido_por IS NULL OR NOT coalesce(public.is_super_admin(_emitido_por), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _pre_registration_id IS NULL OR _expires_at IS NULL OR NOT isfinite(_expires_at)
     OR _expires_at <= clock_timestamp() OR _forcar IS NULL
     OR _versao_esperada IS NULL OR _versao_esperada < 0
     OR _status_esperado IS NULL
     OR _status_esperado NOT IN ('READY_FOR_INVITE', 'INVITED', 'LINK_OPENED') THEN
    RAISE EXCEPTION 'convite_invalido' USING ERRCODE = '22023';
  END IF;
  IF _forcar AND (v_motivo IS NULL OR char_length(v_motivo) < 5 OR char_length(v_motivo) > 500) THEN
    RAISE EXCEPTION 'motivo_obrigatorio' USING ERRCODE = '22023';
  END IF;

  -- emissão e abertura do mesmo cadastro em fila (trava consultiva, 002050)
  PERFORM pg_advisory_xact_lock(hashtextextended('pre-cadastro-convite:' || _pre_registration_id::text, 0));
  -- ordem das travas: CONVITE e depois CADASTRO, a da reivindicação (001360)
  -- e da abertura (002050)
  PERFORM 1
    FROM public.pre_registration_claim_invites AS i
   WHERE i.pre_registration_id = _pre_registration_id
     AND i.status = 'ACTIVE'
   ORDER BY i.id
     FOR UPDATE;
  SELECT b.id, b.status, b.readiness, b.invite_version INTO v_cadastro
    FROM public.pre_registered_businesses AS b
   WHERE b.id = _pre_registration_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pre_registration_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- o que a tela viu, conferido com a linha TRAVADA: outra emissão (ou
  -- abertura) que passou na frente é vista aqui, sem janela. A versão pega a
  -- rotação, que não muda o status
  IF v_cadastro.status IS DISTINCT FROM _status_esperado
     OR v_cadastro.invite_version IS DISTINCT FROM _versao_esperada THEN
    RAISE EXCEPTION 'invite_state_changed' USING ERRCODE = 'P0001';
  END IF;
  IF v_cadastro.readiness IS DISTINCT FROM 'READY' THEN
    RAISE EXCEPTION 'pre_registration_not_ready' USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(bool_or(i.opened_at IS NOT NULL OR i.claim_started_at IS NOT NULL), false),
         coalesce(bool_or(i.claim_started_at IS NOT NULL), false)
    INTO v_aberto, v_reivindicando
    FROM public.pre_registration_claim_invites AS i
   WHERE i.pre_registration_id = _pre_registration_id
     AND i.status = 'ACTIVE';

  -- reivindicação começada: nunca, nem forçada
  IF v_reivindicando THEN
    RAISE EXCEPTION 'invite_claim_in_progress' USING ERRCODE = 'P0001';
  END IF;
  -- link aberto (LINK_OPENED, ou convite ativo aberto em qualquer status): só
  -- forçada, com motivo auditado
  IF v_cadastro.status = 'LINK_OPENED' OR v_aberto THEN
    IF NOT _forcar THEN
      RAISE EXCEPTION 'invite_already_opened' USING ERRCODE = 'P0001';
    END IF;
    v_forcada := true;
  ELSIF _forcar THEN
    -- forçar só vale para link aberto: fora disso a rotação comum basta, e
    -- "forçada" sem auditoria não existe (auditoria 002080, rodada 5)
    RAISE EXCEPTION 'forcar_inaplicavel' USING ERRCODE = '22023';
  END IF;

  -- os ids revogados vão para a auditoria: qual link morreu, não só quantos
  WITH r AS (
    UPDATE public.pre_registration_claim_invites
       SET status = 'REVOKED'
     WHERE pre_registration_id = _pre_registration_id
       AND status = 'ACTIVE'
    RETURNING id
  )
  SELECT count(*)::integer, coalesce(jsonb_agg(r.id ORDER BY r.id), '[]'::jsonb)
    INTO v_revogados, v_revogados_ids
    FROM r;

  INSERT INTO public.pre_registration_claim_invites
    (pre_registration_id, token_hash, status, expires_at, created_by)
  VALUES
    (_pre_registration_id, _token_hash, 'ACTIVE', _expires_at, _emitido_por)
  RETURNING id INTO v_convite;

  -- LINK_OPENED -> INVITED não é transição do gatilho: passa por READY_FOR_INVITE
  IF v_cadastro.status = 'LINK_OPENED' THEN
    UPDATE public.pre_registered_businesses SET status = 'READY_FOR_INVITE' WHERE id = _pre_registration_id;
  END IF;
  UPDATE public.pre_registered_businesses
     SET status = 'INVITED', invite_version = v_cadastro.invite_version + 1
   WHERE id = _pre_registration_id;

  IF v_forcada THEN
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, reason, metadata)
    VALUES ('pre_registration.invite_force_reissue', _emitido_por, NULL, NULL, v_motivo,
      jsonb_build_object('pre_registration_id', _pre_registration_id,
        'status_anterior', v_cadastro.status, 'revogados', v_revogados,
        'convites_revogados', v_revogados_ids, 'invite_id', v_convite));
  END IF;

  RETURN jsonb_build_object('ok', true, 'invite_id', v_convite, 'revogados', v_revogados,
    'expires_at', _expires_at, 'forcada', v_forcada, 'versao', v_cadastro.invite_version + 1);
END;
$fn$;

COMMENT ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid, text, integer, boolean, text) IS
  'Emite o convite do pré-cadastro numa transação: confere super_admin, trava o convite ativo e o cadastro (ordem da reivindicação), confere o status e a versão que a tela viu com a linha travada (invite_state_changed), revoga o ativo, grava o novo (só o hash), marca INVITED e soma a versão. Link aberto só com _forcar e motivo (auditado em platform_audit_log); reivindicação começada nunca. Qualquer erro desfaz tudo. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid, text, integer, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emitir_convite_pre_cadastro(uuid, text, timestamptz, uuid, text, integer, boolean, text) TO service_role;

COMMIT;
