-- Rollback da 20261124002470 (tela "Repetir": prévia por data e um aviso por série).
-- Rodar como postgres (dono canônico das funções), para o grantor dos GRANTs ser
-- postgres; o bloco abaixo recusa outro papel. Tudo num BEGIN/COMMIT: falha em
-- qualquer passo desfaz o resto.
-- Desfaz:
--   * apaga public.brizu_prever_recorrencia(uuid, text, integer) e os auxiliares
--     private.brizu_recorrencia_pai, private.brizu_recorrencia_datas e
--     private.brizu_recorrencia_motivo;
--   * apaga public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[],
--     timestamptz[]) e recria a da ponta, brizu_criar_recorrencia(uuid, text,
--     integer), com o corpo da 20261124001940, o comentário e a ACL de antes
--     ({postgres=X/postgres,authenticated=X/postgres});
--   * recria public.emit_appointment_event() com o corpo da 20261124001510 (a
--     última que o define antes da 2470): sem a marca brizu.recorrencia_em_curso,
--     cada repetição volta a gravar o próprio push. ACL de antes: só o dono
--     ({postgres=X/postgres}).
--   md5(prosrc) depois do rollback, iguais à ponta antes da 2470:
--     brizu_criar_recorrencia(uuid,text,integer) 78bf84c5e748b5d7f9a0a561a95f6855
--     emit_appointment_event()                   e8c42af0d2f5fd16d4cee0ec381c79b4
-- O que NÃO volta:
--   * o valor 'APPOINTMENT_SERIES_CREATED' do enum public.domain_event_type: o
--     Postgres não remove valor de enum (ALTER TYPE ... DROP VALUE não existe).
--     Ele fica sem uso; os eventos e o outbox já gravados com ele também ficam
--     (o consumidor de realtime da versão anterior do app descarta o tipo que
--     não conhece, no dead-letter);
--   * as séries já criadas (recurrence_parent_id/recurrence_rule) e as chaves de
--     idempotência por série do WhatsApp ficam como estão: são dados.
-- App junto: tirar a tela "Repetir" ANTES (ou junto) deste SQL; sem a prévia e
-- com a assinatura antiga, a tela recebe erro tratado ("Não deu para concluir").
-- Corte de ACL depois deste rollback: scripts/cutover/reconciliar-acl-funcoes.sql
-- da revisão com a 2470 cita brizu_criar_recorrencia(uuid,text,integer,
-- timestamptz[],timestamptz[]) e brizu_prever_recorrencia, que este SQL apaga.
-- Use o da revisão anterior ao commit da 2470 (que cita
-- brizu_criar_recorrencia(uuid,text,integer)) ou regere o roteiro pelo gerador
-- no banco já desfeito; o acl-corte-espelha-migracoes.sh confere.
-- No fim, o bloco de checagem aborta tudo se o md5 dos corpos ou quem tem
-- EXECUTE nas duas funções não for exatamente o da ponta.
BEGIN;

DO $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'rollback 2470: rode como postgres (agora: %)', current_user;
  END IF;
END
$$;

DROP FUNCTION IF EXISTS public.brizu_prever_recorrencia(uuid, text, integer);
DROP FUNCTION IF EXISTS public.brizu_criar_recorrencia(uuid, text, integer, timestamptz[], timestamptz[]);
DROP FUNCTION IF EXISTS private.brizu_recorrencia_pai(uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_recorrencia_datas(uuid, timestamptz, timestamptz, text, integer);
DROP FUNCTION IF EXISTS private.brizu_recorrencia_motivo(uuid, timestamptz, timestamptz, text);

CREATE OR REPLACE FUNCTION public.brizu_criar_recorrencia(_parent_id uuid, _freq text, _count integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _pai record;
  _dias integer;
  _i integer;
  _ini timestamptz;
  _fim timestamptz;
  _res record;
  _criados integer := 0;
  _pulados jsonb := '[]'::jsonb;
BEGIN
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _parent_id IS NULL OR _freq IS NULL OR _freq NOT IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY')
     OR _count IS NULL OR _count < 1 OR _count > 52 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;

  SELECT a.shop_id INTO _shop FROM public.appointments a WHERE a.id = _parent_id;
  IF _shop IS NULL OR NOT (
       public.brizu_operador_da_agenda(_shop, _uid)
    OR public.brizu_profissional_do_atendimento(_parent_id, _uid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- Plano Vitrine: sem agenda, sem recorrência
  IF public.brizu_recurso_liberado(_shop, 'agenda') IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PLANO_SEM_AGENDA');
  END IF;

  SELECT a.id, a.shop_id, a.status, a.starts_at, a.ends_at, a.professional_id, a.service_id,
         a.client_id, a.price, a.notes, a.recurrence_rule
    INTO _pai
    FROM public.appointments a WHERE a.id = _parent_id FOR UPDATE;
  IF NOT FOUND OR _pai.shop_id IS DISTINCT FROM _shop
     OR NOT (public.brizu_operador_da_agenda(_shop, _uid)
             OR public.brizu_profissional_do_atendimento(_parent_id, _uid)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  IF _pai.status IN ('canceled', 'no_show') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ESTADO_INVALIDO', 'status', _pai.status::text);
  END IF;
  IF _pai.service_id IS NULL OR _pai.client_id IS NULL OR _pai.professional_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DADOS_INCOMPLETOS');
  END IF;
  -- uma série por atendimento: repetir o pedido não duplica as repetições
  IF _pai.recurrence_rule IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_RECORRENTE');
  END IF;
  -- atendimento pago por pacote não vira série: cada repetição copiaria o preço 0
  -- sem consumir sessão (auditoria, rodada 3). A ligação é o evento 'pacote' do
  -- histórico, gravado só por brizu_agendar_com_pacote (a tabela não tem escrita
  -- para authenticated), e não o texto da observação.
  IF EXISTS (SELECT 1 FROM public.appointment_status_history h
              WHERE h.appointment_id = _pai.id AND h.evento = 'pacote') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PACOTE_SEM_RECORRENCIA');
  END IF;
  -- e pelo que o PRÓPRIO atendimento carrega (auditoria, rodada 4): a reserva da
  -- Sofia com pacote (sofia_reservar_por_mensagem, 20261124001770) consome a
  -- sessão e zera o preço sem gravar o evento acima; qualquer outro caminho que
  -- pague por pacote também zera o preço. Pai com preço zero (ou sem preço) não
  -- vira série: cada repetição sairia de graça sem gastar sessão. Cortesia em
  -- série, se a loja quiser, é agendada uma a uma.
  IF coalesce(_pai.price, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRECO_ZERO_SEM_RECORRENCIA');
  END IF;

  -- mesma regra de antes (agenda-v2.functions.ts): mensal = 30 dias
  _dias := CASE _freq WHEN 'WEEKLY' THEN 7 WHEN 'BIWEEKLY' THEN 14 ELSE 30 END;
  FOR _i IN 1.._count LOOP
    _ini := _pai.starts_at + make_interval(days => _dias * _i);
    _fim := _pai.ends_at + make_interval(days => _dias * _i);
    -- o mesmo caminho da reserva pela equipe: choque, bloqueio e trava do
    -- profissional conferidos em book_appointment_admin
    SELECT * INTO _res FROM public.book_appointment_admin(
      _pai.shop_id, _pai.professional_id, _pai.service_id, _pai.client_id,
      _ini, _fim, _pai.price, _pai.notes);
    IF _res.ok IS TRUE AND _res.appointment_id IS NOT NULL THEN
      UPDATE public.appointments
         SET recurrence_parent_id = _pai.id, recurrence_rule = 'FREQ=' || _freq
       WHERE id = _res.appointment_id;
      _criados := _criados + 1;
    ELSE
      _pulados := _pulados || jsonb_build_array(jsonb_build_object(
        'starts_at', _ini, 'reason', coalesce(_res.error, 'unknown')));
    END IF;
  END LOOP;

  -- nenhuma repetição criada (todas as datas ocupadas ou bloqueadas): o pai NÃO
  -- fica marcado como recorrente, e a loja pode tentar de novo depois (auditoria,
  -- rodada 1)
  IF _criados = 0 THEN
    RETURN jsonb_build_object('ok', true, 'created', 0, 'skipped', _pulados);
  END IF;

  UPDATE public.appointments
     SET recurrence_rule = 'FREQ=' || _freq || ';COUNT=' || _count
   WHERE id = _pai.id;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_pai.id, _shop, 'recorrencia', _pai.status, _pai.status, _uid, 'equipe', NULL,
     jsonb_build_object('freq', _freq, 'count', _count, 'criados', _criados,
                        'pulados', jsonb_array_length(_pulados)));

  RETURN jsonb_build_object('ok', true, 'created', _criados, 'skipped', _pulados);
END;
$$;

COMMENT ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) IS
  'Cria as repetições de um atendimento (WEEKLY/BIWEEKLY/MONTHLY, 1 a 52) pelo caminho de book_appointment_admin e liga pai e filhos na mesma transação; operadores ou o profissional do atendimento; uma série por atendimento.';

REVOKE ALL ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_criar_recorrencia(uuid, text, integer) TO authenticated;

create or replace function public.emit_appointment_event()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
DECLARE
  ev_type domain_event_type;
  src text;
  correlation uuid;
  ev_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    ev_type := 'APPOINTMENT_CREATED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' AND OLD.status <> NEW.status THEN
    ev_type := 'APPOINTMENT_STATUS_CHANGED';
    src := COALESCE(NEW.source, 'web');
  ELSIF TG_OP = 'UPDATE' THEN
    -- escrita de contabilidade (sync_status, last_synced_at) não é evento de
    -- negócio: sem esta guarda o handler do Google realimentava a fila sem fim
    IF (NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at)
       AND (NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at)
       AND (NEW.professional_id IS NOT DISTINCT FROM OLD.professional_id)
       AND (NEW.service_id IS NOT DISTINCT FROM OLD.service_id)
       AND (NEW.client_id IS NOT DISTINCT FROM OLD.client_id)
       AND (NEW.price IS NOT DISTINCT FROM OLD.price)
       AND (NEW.notes IS NOT DISTINCT FROM OLD.notes)
    THEN
      RETURN NEW;
    END IF;
    ev_type := 'APPOINTMENT_UPDATED';
    src := COALESCE(NEW.source, 'web');
  ELSE
    RETURN NEW;
  END IF;

  correlation := gen_random_uuid();

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, version, source, correlation_id, payload
  ) VALUES (
    NEW.shop_id, 'appointment', NEW.id, ev_type, NEW.version, src, correlation,
    jsonb_build_object(
      'appointment_id', NEW.id,
      'shop_id', NEW.shop_id,
      'professional_id', NEW.professional_id,
      'service_id', NEW.service_id,
      'starts_at', NEW.starts_at,
      'ends_at', NEW.ends_at,
      'status', NEW.status,
      'client_id', NEW.client_id,
      'google_event_id', NEW.google_event_id,
      'version', NEW.version
    )
  ) RETURNING id INTO ev_id;

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'realtime', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'shop_id', NEW.shop_id, 'event_type', ev_type::text));

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'google_sync', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));

  INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
  VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'push', 'PENDING',
    jsonb_build_object('appointment_id', NEW.id, 'event_type', ev_type::text));

  IF ev_type = 'APPOINTMENT_STATUS_CHANGED' THEN
    -- aviso ao cliente: só quando a equipe muda (padrão 'on'); confirmação na
    -- chegada (check-in) não avisa
    IF coalesce(nullif(current_setting('brizu.avisar_cliente', true), ''), 'on') <> 'off'
       AND NEW.client_id IS NOT NULL
       AND (NEW.status = 'canceled'
            OR (NEW.status = 'confirmed' AND NEW.checked_in_at IS NULL)) THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'whatsapp', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'client_id', NEW.client_id,
          'starts_at', NEW.starts_at,
          'status', NEW.status
        ));
    END IF;
    -- vaga aberta por qualquer cancelamento de um horário em aberto
    IF NEW.status = 'canceled' AND OLD.status IN ('pending', 'confirmed') THEN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel, status, payload)
      VALUES (NEW.shop_id, ev_id, ev_type, NEW.id, 'lista_espera', 'PENDING',
        jsonb_build_object(
          'appointment_id', NEW.id,
          'shop_id', NEW.shop_id,
          'slot_start', NEW.starts_at,
          'slot_end', NEW.ends_at,
          'service_id', NEW.service_id,
          'professional_id', NEW.professional_id
        ));
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.emit_appointment_event() FROM PUBLIC, anon, authenticated, service_role;

-- falha alto se sobrou alguma peça da 2470 ou se a função da ponta não voltou
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.proname IN ('brizu_prever_recorrencia', 'brizu_recorrencia_pai',
                                  'brizu_recorrencia_datas', 'brizu_recorrencia_motivo')) THEN
    RAISE EXCEPTION 'rollback 2470: sobrou a prévia ou um auxiliar';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_proc p
       WHERE p.proname = 'brizu_criar_recorrencia' AND p.pronamespace = 'public'::regnamespace) <> 1
     OR to_regprocedure('public.brizu_criar_recorrencia(uuid, text, integer)') IS NULL THEN
    RAISE EXCEPTION 'rollback 2470: brizu_criar_recorrencia não ficou só com a assinatura da ponta';
  END IF;
  IF position('recorrencia_em_curso' IN (SELECT prosrc FROM pg_catalog.pg_proc
        WHERE oid = 'public.emit_appointment_event()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'rollback 2470: emit_appointment_event ainda pula o push da série';
  END IF;
  -- os corpos restaurados são EXATAMENTE os da ponta (md5 do texto)
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.brizu_criar_recorrencia(uuid, text, integer)'::regprocedure)
     IS DISTINCT FROM '78bf84c5e748b5d7f9a0a561a95f6855' THEN
    RAISE EXCEPTION 'rollback 2470: o corpo de brizu_criar_recorrencia não é o da ponta';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.emit_appointment_event()'::regprocedure)
     IS DISTINCT FROM 'e8c42af0d2f5fd16d4cee0ec381c79b4' THEN
    RAISE EXCEPTION 'rollback 2470: o corpo de emit_appointment_event não é o da ponta';
  END IF;
  -- quem executa: brizu_criar_recorrencia só o dono e authenticated;
  -- emit_appointment_event só o dono (PUBLIC aparece como 'PUBLIC'). Grant
  -- option marca o papel com '*': nenhum pode ter (a ponta não tem)
  IF (SELECT array_agg(DISTINCT coalesce(r.rolname, 'PUBLIC') || CASE WHEN a.is_grantable THEN '*' ELSE '' END
                        ORDER BY coalesce(r.rolname, 'PUBLIC') || CASE WHEN a.is_grantable THEN '*' ELSE '' END)
        FROM pg_catalog.pg_proc p
        CROSS JOIN LATERAL aclexplode(p.proacl) a
        LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
       WHERE p.oid = 'public.brizu_criar_recorrencia(uuid, text, integer)'::regprocedure
         AND a.privilege_type = 'EXECUTE')
     IS DISTINCT FROM ARRAY['authenticated', 'postgres']::text[] THEN
    RAISE EXCEPTION 'rollback 2470: EXECUTE de brizu_criar_recorrencia diferente da ponta';
  END IF;
  IF (SELECT array_agg(DISTINCT coalesce(r.rolname, 'PUBLIC') || CASE WHEN a.is_grantable THEN '*' ELSE '' END
                        ORDER BY coalesce(r.rolname, 'PUBLIC') || CASE WHEN a.is_grantable THEN '*' ELSE '' END)
        FROM pg_catalog.pg_proc p
        CROSS JOIN LATERAL aclexplode(p.proacl) a
        LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
       WHERE p.oid = 'public.emit_appointment_event()'::regprocedure
         AND a.privilege_type = 'EXECUTE')
     IS DISTINCT FROM ARRAY['postgres']::text[] THEN
    RAISE EXCEPTION 'rollback 2470: EXECUTE de emit_appointment_event diferente da ponta';
  END IF;
END
$$;

COMMIT;
