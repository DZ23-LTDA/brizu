-- Compensação pendente persistente da Evolution (sequência da 20261124002060;
-- decisão do orquestrador, 2026-12-07: obrigatória antes de qualquer produção).
--
-- Fecha o risco residual aceito na 20261124002060: um DELETE enviado à Evolution
-- sem resposta conclusiva pode ser aplicado DEPOIS pelo provedor e apagar a
-- instância de uma geração nova com o mesmo nome. E fecha o achado BAIXO do
-- DeepSeek (instância possivelmente órfã só no log).
--
-- 1. private.evolution_compensacao_pendente: toda compensação AUTORIZADA grava,
--    na mesma transação da reserva (sob FOR UPDATE do lease) e ANTES do delete
--    no provedor, que a instância (loja + nome) tem de sumir. O registro só sai
--    quando a ausência é confirmada (evolution_compensacao_concluir).
-- 2. claim_evolution_instance_operation recusa "present" enquanto houver
--    compensação pendente na loja (motivo compensation_pending). Nenhuma geração
--    nova recria o nome que um delete atrasado ainda pode apagar.
-- 3. Conclusão: só com o lease da própria operação (token e geração) e com a
--    ausência confirmada pelo servidor. Imediata apenas quando o primeiro delete
--    desta mesma compensação respondeu de forma conclusiva (sucesso ou 404) e
--    nada mais tocou no registro; em qualquer outro caso, só depois da
--    QUARENTENA de 120 s desde o último delete enviado (o delete tem tempo-limite
--    de 15 s; as confirmações somam ~75 s). Um 404 recente não prova que um
--    delete na fila do provedor não será aplicado depois; passada a quarentena
--    com a instância ausente, o risco remanescente é o de um provedor que guarda
--    um DELETE por mais de 2 min, e mesmo assim o efeito é recuperável (novo QR).
-- 4. Reconciliação (evolution_compensacao_iniciar_reconciliacao): toma um lease
--    próprio (geração nova) para o nome pendente; o servidor consulta o
--    provedor: ausente = concluir; viva = renovar (evolution_reservar_compensacao,
--    caso (a), que registra o novo delete) e apagar de novo. Roda sob demanda
--    (o claim "present" recusado chama a reconciliação e tenta uma vez de novo)
--    e pela rotina pg_cron a cada 5 min (/api/public/hooks/evolution-compensacoes).
--    Prazo de abandono: 24 h depois da criação, a reconciliação para de apagar e
--    dá baixa cumprida a quarentena (a loja nunca fica presa para sempre se o
--    provedor recusar o delete). O nome abandonado é APOSENTADO
--    (private.evolution_nome_aposentado): nenhum "present" o usa de novo e a loja
--    deixa de estar vinculada a ele; a próxima conexão recebe um nome novo
--    (evolution_nome_instancia). Um DELETE antigo que o provedor aplique depois
--    só alcança o nome aposentado (achado ALTO do Codex na rodada 3).
-- 5. evolution_reservar_compensacao muda em dois pontos:
--    (a) aceita o lease da própria tentativa mesmo VENCIDO, desde que ninguém o
--        tenha tomado (mesmo token e mesma geração: todo claim troca o token).
--        Antes, a tentativa vencida desistia ("lease_vencido") e a instância
--        ficava órfã.
--    (c) NOVO: um DELETE da loja está em curso (lease vivo de outra operação,
--        intenção "absent", mesmo nome): não apaga (o lease não é desta
--        tentativa), mas grava a compensação pendente. Cobre a corrida em que o
--        DELETE preempta uma criação em voo e a criação recria o nome depois do
--        delete do provedor: a reconciliação apaga essa instância. A intenção
--        da loja é "absent", então apagar o nome é o que o dono pediu.
--
-- Reserva indisponível (o banco não respondeu): não há onde gravar. O servidor
-- tenta de novo uma vez e registra no log; o nome da instância é fixo por loja,
-- então a próxima conexão ADOTA a instância que ficou (provisionEvolutionInstance:
-- createInstance falha, a consulta comprova que existe, connectInstance).
BEGIN;

CREATE TABLE private.evolution_compensacao_pendente (
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  instance_name text NOT NULL CHECK (btrim(instance_name) <> ''),
  -- geração do lease quando a pendência foi gravada ou tocada por último
  generation bigint NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT now(),
  -- último delete autorizado (início da quarentena)
  ultimo_delete_em timestamptz NOT NULL DEFAULT now(),
  -- true só enquanto a pendência é a da reserva inicial, sem nenhuma renovação
  pode_concluir_ja boolean NOT NULL DEFAULT true,
  tentativas integer NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, instance_name)
);
COMMENT ON TABLE private.evolution_compensacao_pendente IS
  'Instância da Evolution que tem de sumir do provedor antes de qualquer geração "present" nova da loja. Só as funções evolution_* (service role) mexem. Ver migração 20261124002090.';
REVOKE ALL ON TABLE private.evolution_compensacao_pendente FROM PUBLIC, anon, authenticated, service_role;

-- quarentena desde o último delete enviado, em segundos
CREATE FUNCTION private.evolution_compensacao_quarentena() RETURNS interval
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT interval '120 seconds' $$;
REVOKE ALL ON FUNCTION private.evolution_compensacao_quarentena() FROM PUBLIC, anon, authenticated, service_role;

-- prazo de abandono desde a criação da pendência (achado ALTO do DeepSeek na
-- rodada 1): se o provedor recusar o delete para sempre (chave revogada, 401
-- persistente), a loja não pode ficar presa. Passado o prazo, a reconciliação
-- PARA de apagar e, cumprida a quarentena desde o último delete, dá baixa (log
-- de erro) e APOSENTA o nome: nenhuma geração nova reusa um nome que um DELETE
-- antigo ainda pode alcançar.
CREATE FUNCTION private.evolution_compensacao_prazo_abandono() RETURNS interval
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT interval '24 hours' $$;
REVOKE ALL ON FUNCTION private.evolution_compensacao_prazo_abandono() FROM PUBLIC, anon, authenticated, service_role;

-- nomes aposentados por abandono: "present" recusa o nome (instance_name_retired)
-- e a reserva não autoriza delete dele; evolution_nome_instancia escolhe outro
CREATE TABLE private.evolution_nome_aposentado (
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  instance_name text NOT NULL CHECK (btrim(instance_name) <> ''),
  aposentado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, instance_name)
);
COMMENT ON TABLE private.evolution_nome_aposentado IS
  'Nome de instância da Evolution abandonado com DELETE possivelmente em trânsito: nunca mais usado pela loja. Só as funções evolution_* (service role) mexem. Ver migração 20261124002090.';
REVOKE ALL ON TABLE private.evolution_nome_aposentado FROM PUBLIC, anon, authenticated, service_role;

-- 2. claim: igual ao da migração inicial, mais a recusa de "present" com
-- compensação pendente (depois da checagem do lease vivo, sob o mesmo FOR UPDATE)
CREATE OR REPLACE FUNCTION public.claim_evolution_instance_operation(_shop_id uuid, _intent text, _instance_name text, _token uuid, _lease_seconds integer DEFAULT 120) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  persisted_instance text;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _intent NOT IN ('present', 'absent', 'disconnecting') OR _token IS NULL
     OR _lease_seconds < 15 OR _lease_seconds > 300 THEN
    RAISE EXCEPTION 'invalid evolution operation claim' USING ERRCODE = '22023';
  END IF;

  SELECT whatsapp_instance_name INTO persisted_instance
  FROM public.shops WHERE id = _shop_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop_not_found' USING ERRCODE = 'P0002'; END IF;

  INSERT INTO public.evolution_instance_operation_leases (shop_id, desired_state, instance_name)
  VALUES (
    _shop_id,
    CASE WHEN persisted_instance IS NULL THEN 'absent' ELSE 'present' END,
    persisted_instance
  )
  ON CONFLICT (shop_id) DO NOTHING;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;

  IF _intent = 'present' THEN
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation, 'desired_state', op.desired_state,
        'reason', CASE op.desired_state
          WHEN 'absent' THEN 'delete_in_progress'
          WHEN 'disconnecting' THEN 'disconnect_in_progress'
          ELSE 'operation_in_progress' END
      );
    END IF;
    -- 20261124002090: um delete enviado ao provedor ainda pode ser aplicado
    IF EXISTS (SELECT 1 FROM private.evolution_compensacao_pendente p WHERE p.shop_id = _shop_id) THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation,
        'desired_state', op.desired_state, 'reason', 'compensation_pending'
      );
    END IF;
    -- nome aposentado por abandono: um DELETE antigo ainda pode alcançá-lo
    IF EXISTS (
      SELECT 1 FROM private.evolution_nome_aposentado a
      WHERE a.shop_id = _shop_id AND a.instance_name = _instance_name
    ) THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation,
        'desired_state', op.desired_state, 'reason', 'instance_name_retired'
      );
    END IF;
    IF op.desired_state = 'absent' AND persisted_instance IS NOT NULL THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation,
        'desired_state', op.desired_state, 'reason', 'delete_pending'
      );
    END IF;
  ELSIF _intent = 'absent' THEN
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now()
       AND op.desired_state IN ('absent', 'disconnecting') THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation, 'desired_state', op.desired_state,
        'reason', CASE WHEN op.desired_state = 'disconnecting'
          THEN 'disconnect_in_progress' ELSE 'delete_in_progress' END
      );
    END IF;
  ELSE
    IF op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation,
        'desired_state', op.desired_state, 'reason', 'operation_in_progress'
      );
    END IF;
    IF persisted_instance IS NULL OR nullif(btrim(_instance_name), '') IS NULL
       OR persisted_instance IS DISTINCT FROM _instance_name THEN
      RETURN jsonb_build_object(
        'claimed', false, 'generation', op.generation,
        'desired_state', op.desired_state, 'reason', 'no_bound_instance'
      );
    END IF;
  END IF;

  UPDATE public.evolution_instance_operation_leases
  SET generation = generation + 1,
      desired_state = _intent,
      instance_name = _instance_name,
      lease_token = _token,
      lease_expires_at = now() + make_interval(secs => _lease_seconds),
      updated_at = now()
  WHERE shop_id = _shop_id
  RETURNING * INTO op;

  RETURN jsonb_build_object(
    'claimed', true, 'generation', op.generation, 'desired_state', op.desired_state
  );
END;
$$;

-- 5. reserva: a mesma da 20261124002060, com o caso (a) aceitando o lease
-- vencido e intocado, o caso (c) novo e a pendência gravada em toda autorização
CREATE OR REPLACE FUNCTION public.evolution_reservar_compensacao(
  _shop_id uuid,
  _token uuid,
  _generation bigint,
  _instance_name text,
  _lease_seconds integer DEFAULT 30
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  vinculo text;
  caso text;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _shop_id IS NULL OR _token IS NULL OR _generation IS NULL
     OR nullif(btrim(_instance_name), '') IS NULL
     OR _lease_seconds IS NULL OR _lease_seconds < 15 OR _lease_seconds > 60 THEN
    RAISE EXCEPTION 'invalid evolution compensation' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('pode_apagar', false, 'motivo', 'sem_operacao');
  END IF;
  SELECT whatsapp_instance_name INTO vinculo FROM public.shops WHERE id = _shop_id;

  -- prazo de abandono vencido: nenhum delete é autorizado para esse nome, nem
  -- por uma reconciliação que começou antes do prazo e cruzou o limite no meio
  -- (achado ALTO do Codex na rodada 2); resta só a baixa por abandono
  IF EXISTS (
    SELECT 1 FROM private.evolution_compensacao_pendente p
    WHERE p.shop_id = _shop_id AND p.instance_name = _instance_name
      AND p.criada_em + private.evolution_compensacao_prazo_abandono() <= now()
  ) THEN
    RETURN jsonb_build_object('pode_apagar', false, 'motivo', 'prazo_de_abandono');
  END IF;
  -- nome aposentado: nenhuma pendência nova nasce para ele
  IF EXISTS (
    SELECT 1 FROM private.evolution_nome_aposentado a
    WHERE a.shop_id = _shop_id AND a.instance_name = _instance_name
  ) THEN
    RETURN jsonb_build_object('pode_apagar', false, 'motivo', 'nome_aposentado');
  END IF;

  IF op.lease_token = _token AND op.generation = _generation
     AND op.instance_name IS NOT DISTINCT FROM _instance_name THEN
    -- (a) o lease é desta tentativa: vivo, ou vencido sem que ninguém o tomasse
    -- (todo claim troca o token). Prazo: exatamente now() + _lease_seconds.
    UPDATE public.evolution_instance_operation_leases
    SET lease_expires_at = now() + make_interval(secs => _lease_seconds),
        updated_at = now()
    WHERE shop_id = _shop_id;
    caso := 'lease_proprio';
  ELSIF op.desired_state = 'absent'
     AND (op.lease_token IS NULL OR op.lease_expires_at <= now())
     AND vinculo IS NULL
     AND op.instance_name IS NOT DISTINCT FROM _instance_name THEN
    -- (b) um DELETE já terminou e ninguém tomou a loja: lease "absent" próprio
    UPDATE public.evolution_instance_operation_leases
    SET generation = generation + 1,
        lease_token = _token,
        lease_expires_at = now() + make_interval(secs => _lease_seconds),
        updated_at = now()
    WHERE shop_id = _shop_id
    RETURNING * INTO op;
    caso := 'apos_delete';
  ELSIF op.desired_state = 'absent'
     AND op.lease_token IS NOT NULL AND op.lease_expires_at > now()
     AND op.instance_name IS NOT DISTINCT FROM _instance_name THEN
    -- (c) um DELETE do mesmo nome está em curso: não apaga, mas o nome fica
    -- pendente até a reconciliação confirmar a ausência
    INSERT INTO private.evolution_compensacao_pendente AS p
      (shop_id, instance_name, generation, pode_concluir_ja)
    VALUES (_shop_id, _instance_name, op.generation, false)
    ON CONFLICT (shop_id, instance_name) DO UPDATE
      SET generation = EXCLUDED.generation,
          pode_concluir_ja = false;
    RETURN jsonb_build_object('pode_apagar', false, 'motivo', 'pendente_registrada');
  ELSE
    RETURN jsonb_build_object(
      'pode_apagar', false,
      'motivo', CASE
        WHEN op.lease_token = _token AND op.generation = _generation THEN 'nome_diferente'
        WHEN op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN 'outra_operacao_em_curso'
        WHEN op.desired_state = 'present' THEN 'nova_geracao_present'
        WHEN vinculo IS NOT NULL THEN 'vinculo_presente'
        ELSE 'nome_diferente'
      END
    );
  END IF;

  -- autorizado: a pendência é gravada ANTES do delete no provedor. Primeira vez
  -- desta compensação: pode concluir já (se o delete responder de forma
  -- conclusiva). Renovação (o servidor só renova depois de um resultado incerto)
  -- ou pendência anterior: só depois da quarentena.
  INSERT INTO private.evolution_compensacao_pendente AS p
    (shop_id, instance_name, generation, pode_concluir_ja)
  VALUES (_shop_id, _instance_name, op.generation, true)
  ON CONFLICT (shop_id, instance_name) DO UPDATE
    SET generation = EXCLUDED.generation,
        ultimo_delete_em = now(),
        pode_concluir_ja = false;

  RETURN jsonb_build_object('pode_apagar', true, 'generation', op.generation, 'caso', caso);
END;
$$;

COMMENT ON FUNCTION public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer) IS
  'Autoriza (sob FOR UPDATE do lease) o delete da instância de uma tentativa que falhou e grava a compensação pendente antes do delete. Só service_role. Ver migrações 20261124002060 e 20261124002090.';

-- 3. conclusão: dá baixa na pendência quando a ausência foi confirmada e solta o
-- lease, tudo na mesma transação. Sem a quarentena cumprida, só solta o lease.
-- _abandonar: baixa SEM confirmar a ausência, só depois do prazo de abandono
-- (24 h desde a criação) e da quarentena desde o último delete.
CREATE FUNCTION public.evolution_compensacao_concluir(
  _shop_id uuid,
  _token uuid,
  _generation bigint,
  _instance_name text,
  _abandonar boolean DEFAULT false
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  pend private.evolution_compensacao_pendente%ROWTYPE;
  tem_pendencia boolean;
  liberar_em timestamptz;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _shop_id IS NULL OR _token IS NULL OR _generation IS NULL OR _abandonar IS NULL
     OR nullif(btrim(_instance_name), '') IS NULL THEN
    RAISE EXCEPTION 'invalid evolution compensation' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;
  -- só a dona do lease (mesmo token, geração e nome) confirma; vencido mas
  -- intocado vale. O nome impede dar baixa na pendência de outro nome da loja.
  IF NOT FOUND OR op.lease_token IS DISTINCT FROM _token OR op.generation IS DISTINCT FROM _generation
     OR op.instance_name IS DISTINCT FROM _instance_name THEN
    RETURN jsonb_build_object('concluida', false, 'liberado', false, 'motivo', 'lease_perdido');
  END IF;

  SELECT * INTO pend
  FROM private.evolution_compensacao_pendente
  WHERE shop_id = _shop_id AND instance_name = _instance_name
  FOR UPDATE;
  tem_pendencia := FOUND;

  UPDATE public.evolution_instance_operation_leases
  SET lease_token = NULL, lease_expires_at = NULL, updated_at = now()
  WHERE shop_id = _shop_id;

  IF NOT tem_pendencia THEN
    RETURN jsonb_build_object('concluida', true, 'liberado', true, 'motivo', 'sem_pendencia');
  END IF;

  liberar_em := pend.ultimo_delete_em + private.evolution_compensacao_quarentena();
  IF _abandonar THEN
    IF pend.criada_em + private.evolution_compensacao_prazo_abandono() <= now()
       AND liberar_em <= now() THEN
      DELETE FROM private.evolution_compensacao_pendente
      WHERE shop_id = _shop_id AND instance_name = _instance_name;
      -- o nome é aposentado na mesma transação: um DELETE antigo que o provedor
      -- aplique depois não alcança nenhuma geração nova (achado ALTO do Codex)
      INSERT INTO private.evolution_nome_aposentado (shop_id, instance_name)
      VALUES (_shop_id, _instance_name)
      ON CONFLICT (shop_id, instance_name) DO NOTHING;
      -- a loja deixa de estar vinculada ao nome aposentado (como um DELETE concluído)
      UPDATE public.shops
      SET whatsapp_instance_name = NULL, whatsapp_status = 'disconnected'
      WHERE id = _shop_id AND whatsapp_instance_name = _instance_name;
      IF FOUND THEN
        UPDATE public.evolution_instance_operation_leases
        SET desired_state = 'absent', updated_at = now()
        WHERE shop_id = _shop_id;
      END IF;
      RETURN jsonb_build_object(
        'concluida', true, 'liberado', true, 'abandonada', true, 'nome_aposentado', true
      );
    END IF;
    RETURN jsonb_build_object(
      'concluida', false, 'liberado', true, 'motivo', 'prazo_de_abandono',
      'liberar_em', greatest(liberar_em, pend.criada_em + private.evolution_compensacao_prazo_abandono())
    );
  END IF;
  IF (pend.pode_concluir_ja AND pend.generation = _generation) OR liberar_em <= now() THEN
    DELETE FROM private.evolution_compensacao_pendente
    WHERE shop_id = _shop_id AND instance_name = _instance_name;
    RETURN jsonb_build_object('concluida', true, 'liberado', true);
  END IF;
  RETURN jsonb_build_object(
    'concluida', false, 'liberado', true, 'motivo', 'quarentena', 'liberar_em', liberar_em
  );
END;
$$;

-- 4. início da reconciliação: lease próprio (geração nova) para o nome
-- pendente mais antigo da loja, só se nenhuma operação estiver em curso
CREATE FUNCTION public.evolution_compensacao_iniciar_reconciliacao(
  _shop_id uuid,
  _token uuid,
  _lease_seconds integer DEFAULT 60
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  pend private.evolution_compensacao_pendente%ROWTYPE;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _shop_id IS NULL OR _token IS NULL
     OR _lease_seconds IS NULL OR _lease_seconds < 15 OR _lease_seconds > 60 THEN
    RAISE EXCEPTION 'invalid evolution reconciliation' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('iniciada', false, 'motivo', 'sem_operacao');
  END IF;
  IF op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN
    RETURN jsonb_build_object('iniciada', false, 'motivo', 'operacao_em_curso');
  END IF;

  SELECT * INTO pend
  FROM private.evolution_compensacao_pendente
  WHERE shop_id = _shop_id
  ORDER BY criada_em, instance_name
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('iniciada', false, 'motivo', 'sem_pendencia');
  END IF;

  -- o lease passa a ser desta reconciliação, para o nome pendente: a renovação
  -- (evolution_reservar_compensacao, caso (a)) e a conclusão exigem esse nome
  UPDATE public.evolution_instance_operation_leases
  SET generation = generation + 1,
      instance_name = pend.instance_name,
      lease_token = _token,
      lease_expires_at = now() + make_interval(secs => _lease_seconds),
      updated_at = now()
  WHERE shop_id = _shop_id
  RETURNING * INTO op;

  UPDATE private.evolution_compensacao_pendente
  SET tentativas = tentativas + 1
  WHERE shop_id = _shop_id AND instance_name = pend.instance_name;

  RETURN jsonb_build_object(
    'iniciada', true,
    'generation', op.generation,
    'instance_name', pend.instance_name,
    'liberar_em', pend.ultimo_delete_em + private.evolution_compensacao_quarentena(),
    -- passado o prazo de abandono, o servidor não apaga mais: só dá baixa
    'expirada', pend.criada_em + private.evolution_compensacao_prazo_abandono() <= now()
  );
END;
$$;

-- lista para a rotina: as mais antigas primeiro, com a idade para o alerta
CREATE FUNCTION public.evolution_compensacoes_pendentes(_limite integer DEFAULT 20)
RETURNS TABLE (shop_id uuid, instance_name text, criada_em timestamptz, tentativas integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _limite IS NULL OR _limite < 1 OR _limite > 100 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.shop_id, p.instance_name, p.criada_em, p.tentativas
    FROM private.evolution_compensacao_pendente p
    ORDER BY p.criada_em, p.shop_id
    LIMIT _limite;
END;
$$;

-- nome para uma instância nova da loja: o nome-base (derivado do tenant pelo
-- servidor) ou, se ele estiver aposentado, base_r2, base_r3... O claim "present"
-- confere de novo, atomicamente, que o nome não está aposentado.
CREATE FUNCTION public.evolution_nome_instancia(_shop_id uuid, _base text) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  n integer := 1;
  candidato text;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _shop_id IS NULL OR nullif(btrim(_base), '') IS NULL OR length(_base) > 60 THEN
    RAISE EXCEPTION 'invalid instance name base' USING ERRCODE = '22023';
  END IF;
  LOOP
    candidato := CASE WHEN n = 1 THEN _base ELSE _base || '_r' || n END;
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM private.evolution_nome_aposentado a
      WHERE a.shop_id = _shop_id AND a.instance_name = candidato
    );
    n := n + 1;
  END LOOP;
  RETURN candidato;
END;
$$;

COMMENT ON FUNCTION public.evolution_compensacao_concluir(uuid, uuid, bigint, text, boolean) IS
  'Dá baixa na compensação pendente (ausência confirmada pelo servidor, quarentena de 120 s salvo o primeiro delete conclusivo) e solta o lease. Só service_role. Ver migração 20261124002090.';
COMMENT ON FUNCTION public.evolution_compensacao_iniciar_reconciliacao(uuid, uuid, integer) IS
  'Toma um lease próprio para reconciliar a compensação pendente mais antiga da loja. Só service_role. Ver migração 20261124002090.';
COMMENT ON FUNCTION public.evolution_compensacoes_pendentes(integer) IS
  'Compensações pendentes da Evolution para a rotina de reconciliação. Só service_role. Ver migração 20261124002090.';

REVOKE EXECUTE ON FUNCTION public.evolution_compensacao_concluir(uuid, uuid, bigint, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evolution_compensacao_concluir(uuid, uuid, bigint, text, boolean)
  TO service_role;
REVOKE EXECUTE ON FUNCTION public.evolution_compensacao_iniciar_reconciliacao(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evolution_compensacao_iniciar_reconciliacao(uuid, uuid, integer)
  TO service_role;
REVOKE EXECUTE ON FUNCTION public.evolution_compensacoes_pendentes(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evolution_compensacoes_pendentes(integer)
  TO service_role;
COMMENT ON FUNCTION public.evolution_nome_instancia(uuid, text) IS
  'Nome para uma instância nova da Evolution que não esteja aposentado por abandono. Só service_role. Ver migração 20261124002090.';
REVOKE EXECUTE ON FUNCTION public.evolution_nome_instancia(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evolution_nome_instancia(uuid, text)
  TO service_role;

-- rotina pg_cron a cada 5 min: reconcilia as pendências mesmo sem ninguém abrir
-- a tela de WhatsApp (mesmo padrão da 20261124002010)
CREATE FUNCTION public.brizu_agendar_reconciliar_evolution() RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public
    AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_reconciliar_evolution: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-evolution-compensacoes') THEN
    PERFORM cron.unschedule('brizu-evolution-compensacoes');
  END IF;

  PERFORM cron.schedule(
    'brizu-evolution-compensacoes',
    '*/5 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/evolution-compensacoes',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb
      );
    $job$
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_reconciliar_evolution() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_reconciliar_evolution() TO service_role;

-- Banco com os segredos (PC e produção) já sai agendado; banco novo só avisa.
SELECT public.brizu_agendar_reconciliar_evolution();

COMMIT;
