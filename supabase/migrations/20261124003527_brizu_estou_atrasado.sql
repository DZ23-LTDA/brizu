-- 3527 (item 1.266): "Estou atrasado". O profissional empurra os PRÓPRIOS próximos atendimentos, no mesmo dia de trabalho e
-- só para a frente, e cada cliente recebe um aviso com a hora nova.
--
--  1. O primeiro anda os minutos pedidos (10, 15 ou 30). O seguinte só anda se o anterior passar a invadi-lo, e só o necessário.
--  2. private.brizu_conta_do_atraso é a conta única da prévia e da gravação. Se um não cabe, nenhum anda: nada passa por cima de
--     reserva sendo paga, bloqueio, intervalo, fechamento ou compromisso do Google. Isso continua com a equipe da agenda.
--  3. A gravação só vale para a lista que a pessoa viu (LISTA_MUDOU). Repetir o mesmo pedido não empurra de novo.
--  4. private.brizu_atrasos_do_horario existe só enquanto a hora é a que o atraso pôs: qualquer outra mudança de hora a apaga.
--     É dela que sai o limite de 30 min somados, e na 20261124003528 o que o cliente não perde.
--  5. O trecho que sobra antes do primeiro vira o bloqueio "Atraso": ninguém reserva em cima, e a gestão o vê no sino.
--  6. O aviso é uma linha por pessoa na fila, no canal 'atraso', um minuto depois: ajustes seguidos, ou dois atendimentos da mesma
--     pessoa, viram um aviso. O aviso genérico do aparelho não sai para estes movimentos.
-- Só com a 20261124003528 (o cliente não paga pelo atraso), e com 3256, 3443 e 3464 antes.
-- Desfazer: docs/deploy/rollback/20261124003527-desfaz-estou-atrasado.sql
-- Provas: tests/sql/estou-atrasado.sql e tests/sql/estou-atrasado-concorrencia.sh
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3527: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- ---------------------------------------------------------------- a chave, junto das outras três
ALTER TABLE public.shops ADD COLUMN profissional_atraso boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.shops.profissional_atraso IS
  'O profissional empurra os próprios próximos atendimentos do dia quando atrasa (20261124003527). Só dona e sócia mudam.';

SELECT pg_temp.trocar('private.brizu_chaves_do_profissional_pela_api()',
  $de$     AND (NEW.profissional_pausa, NEW.profissional_folga, NEW.profissional_atende_sem_hora)
         IS DISTINCT FROM (OLD.profissional_pausa, OLD.profissional_folga, OLD.profissional_atende_sem_hora) THEN$de$,
  $para$     AND (NEW.profissional_pausa, NEW.profissional_folga, NEW.profissional_atende_sem_hora, NEW.profissional_atraso)
         IS DISTINCT FROM (OLD.profissional_pausa, OLD.profissional_folga, OLD.profissional_atende_sem_hora, OLD.profissional_atraso) THEN$para$);
DROP TRIGGER brizu_chaves_do_profissional_pela_api ON public.shops;
CREATE TRIGGER brizu_chaves_do_profissional_pela_api
  BEFORE UPDATE OF profissional_pausa, profissional_folga, profissional_atende_sem_hora, profissional_atraso ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_chaves_do_profissional_pela_api();

-- parâmetro novo exige DROP: duas assinaturas deixariam a chamada do app ambígua. A de antes continua servindo ao app antigo
DROP FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean);
CREATE FUNCTION public.brizu_definir_chaves_do_profissional(
  _shop_id uuid, _pausa boolean DEFAULT NULL, _folga boolean DEFAULT NULL, _atende_sem_hora boolean DEFAULT NULL,
  _atraso boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_resposta jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  UPDATE public.shops AS s
     SET profissional_pausa = coalesce(_pausa, s.profissional_pausa),
         profissional_folga = coalesce(_folga, s.profissional_folga),
         profissional_atende_sem_hora = coalesce(_atende_sem_hora, s.profissional_atende_sem_hora),
         profissional_atraso = coalesce(_atraso, s.profissional_atraso)
   WHERE s.id = _shop_id
  RETURNING jsonb_build_object('ok', true, 'pausa', s.profissional_pausa, 'folga', s.profissional_folga,
                               'atende_sem_hora', s.profissional_atende_sem_hora, 'atraso', s.profissional_atraso) INTO v_resposta;
  RETURN coalesce(v_resposta, jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO'));
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean, boolean) IS
  'Liga e desliga o que o profissional faz sozinho. Só dona e sócia; vazio não muda. Código: SEM_PERMISSAO.';
REVOKE ALL ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean, boolean) TO authenticated;

-- ---------------------------------------------------------------- o atraso que está valendo
CREATE TABLE private.brizu_atrasos_do_horario (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments (id) ON DELETE CASCADE,
  -- a hora combinada, antes do primeiro ajuste: o limite se conta dela, por mais ajustes que venham
  inicio_original timestamptz NOT NULL,
  -- a última hora que o cliente recebeu por aviso confirmado; nula, ele só sabe da original
  inicio_avisado timestamptz,
  aviso text NOT NULL DEFAULT 'pendente' CHECK (aviso IN ('pendente', 'enviado', 'incerto', 'sem_canal')),
  mudado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_atrasos_do_horario IS
  'O horário está na hora que o atraso do profissional pôs (20261124003527). Outra mudança de hora apaga a linha. Quem atrasou está no histórico.';
ALTER TABLE private.brizu_atrasos_do_horario ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_atrasos_do_horario FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_atraso_termina() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF coalesce(current_setting('brizu.atraso', true), '') <> 'on' THEN
    DELETE FROM private.brizu_atrasos_do_horario WHERE appointment_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_atraso_termina() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_atraso_termina
  AFTER UPDATE OF starts_at ON public.appointments
  FOR EACH ROW WHEN (NEW.starts_at IS DISTINCT FROM OLD.starts_at)
  EXECUTE FUNCTION private.brizu_atraso_termina();

-- ---------------------------------------------------------------- por onde o cliente pode ser avisado
-- o telefone da ficha só serve quando a ficha é de quem agendou: quem marcou logado para outra pessoa é avisado na própria conta
CREATE FUNCTION private.brizu_telefone_do_destinatario(_appointment_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT f.fone
    FROM public.appointments AS a
    JOIN public.clients AS c ON c.id = a.client_id AND c.shop_id = a.shop_id AND c.anonimizada_em IS NULL
   CROSS JOIN LATERAL (SELECT private.brizu_cadastro_fone_nacional(c.phone) AS fone) AS f
   WHERE a.id = _appointment_id AND f.fone ~ '^[0-9]{10,11}$'
     AND (a.agendado_por IS NULL OR a.agendado_por IN (c.auth_user_id, c.user_id))
$$;
REVOKE ALL ON FUNCTION private.brizu_telefone_do_destinatario(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_tem_como_avisar(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.brizu_destinatario(_appointment_id) AS d
     WHERE (private.brizu_telefone_do_destinatario(_appointment_id) IS NOT NULL
            AND private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'whatsapp') <> 'nunca')
        OR (EXISTS (SELECT 1 FROM public.push_subscriptions AS s WHERE s.user_id = d.usuario_id)
            AND private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'push') <> 'nunca')
        OR (d.email IS NOT NULL AND lower(d.email) NOT LIKE '%@dz23.local'
            AND private.brizu_modo_do_destinatario(d.usuario_id, d.ficha_id, 'email') <> 'nunca'))
$$;
REVOKE ALL ON FUNCTION private.brizu_tem_como_avisar(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- a conta, uma só para a prévia e para a gravação
-- [{id, de, para, fim, impede}], na ordem da agenda. Não confere permissão: quem chama confere
CREATE FUNCTION private.brizu_conta_do_atraso(_professional_id uuid, _minutos integer) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  -- o relógio de agora, não o do início da transação: a espera pela trava pode ter levado tempo
  v_agora timestamptz := clock_timestamp();
  v_loja uuid;
  v_hoje date;
  v_fim_do_dia timestamptz;
  -- quando o anterior passa a terminar; vazio antes do primeiro
  v_livre timestamptz;
  v_para timestamptz;
  v_ate timestamptz;
  v_impede text;
  v_lista jsonb := '[]'::jsonb;
  a record;
BEGIN
  SELECT p.shop_id, (v_agora AT TIME ZONE s.timezone)::date INTO v_loja, v_hoje
    FROM public.professionals AS p JOIN public.shops AS s ON s.id = p.shop_id
   WHERE p.id = _professional_id;
  -- o dia de trabalho em curso: o de ontem, se ainda não fechou (expediente que passa da meia-noite); senão, o de hoje
  SELECT max(j.fim) INTO v_fim_do_dia
    FROM generate_series(0, 1) AS k
   CROSS JOIN LATERAL private.brizu_janelas_do_dia(v_loja, v_hoje - k) AS j
   WHERE j.fim > v_agora
   GROUP BY k ORDER BY k DESC LIMIT 1;

  FOR a IN
    SELECT x.id, x.starts_at, x.ends_at, x.payment_hold_until,
           coalesce(t.inicio_original, x.starts_at) AS combinado
      FROM public.appointments AS x
      LEFT JOIN private.brizu_atrasos_do_horario AS t ON t.appointment_id = x.id
     WHERE x.professional_id = _professional_id AND x.shop_id = v_loja AND x.status IN ('pending', 'confirmed')
       AND x.starts_at > v_agora AND x.starts_at < v_fim_do_dia
     ORDER BY x.starts_at
  LOOP
    IF v_livre IS NULL THEN
      v_para := a.starts_at + make_interval(mins => _minutos);
    ELSIF a.starts_at < v_livre THEN
      v_para := v_livre;
    ELSE
      -- há folga: este e os seguintes ficam onde estão
      EXIT;
    END IF;
    v_ate := v_para + (a.ends_at - a.starts_at);

    v_impede := CASE
      -- o próprio cliente ainda está pagando, ou outro está pagando pelo trecho novo
      WHEN a.payment_hold_until IS NOT NULL OR EXISTS (
        SELECT 1 FROM public.appointment_holds AS h
         WHERE h.professional_id = _professional_id AND h.expires_at > v_agora
           AND h.starts_at < v_ate AND h.ends_at > v_para) THEN 'PAGAMENTO'
      WHEN v_para - a.combinado > interval '30 minutes' THEN 'LIMITE'
      WHEN NOT private.brizu_no_expediente(v_loja, v_para, v_ate) THEN 'FORA_DO_EXPEDIENTE'
      WHEN EXISTS (
        SELECT 1 FROM public.barber_schedule_blocks AS b
         WHERE b.shop_id = v_loja AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
           AND (b.reason IS NULL OR left(b.reason, 5) <> 'gcal:')
           AND b.starts_at < v_ate AND b.ends_at > v_para) THEN 'BLOQUEADO'
      WHEN EXISTS (
        SELECT 1 FROM public.calendar_busy_blocks AS g
         WHERE g.professional_id = _professional_id AND g.start_time < v_ate AND g.end_time > v_para)
        OR EXISTS (
        SELECT 1 FROM public.barber_schedule_blocks AS b
         WHERE b.professional_id = _professional_id AND left(b.reason, 5) = 'gcal:'
           AND b.starts_at < v_ate AND b.ends_at > v_para) THEN 'GOOGLE'
      -- já concluído, mas com a hora ainda à frente: ocupa o lugar e não anda
      WHEN EXISTS (
        SELECT 1 FROM public.appointments AS o
         WHERE o.professional_id = _professional_id AND o.id <> a.id
           AND o.status NOT IN ('pending', 'confirmed', 'canceled', 'no_show')
           AND o.starts_at < v_ate AND o.ends_at > v_para) THEN 'OCUPADO'
    END;

    v_lista := v_lista || jsonb_build_object(
      'id', a.id, 'de', a.starts_at, 'para', v_para, 'fim', v_ate, 'impede', v_impede);
    v_livre := v_ate;
  END LOOP;
  RETURN v_lista;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_conta_do_atraso(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;

-- quem pode: o dono da agenda, ativo e na equipe hoje, com a chave ligada. Devolve o código da recusa, ou vazio
CREATE FUNCTION private.brizu_recusa_do_atraso(_professional_id uuid) RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
BEGIN
  IF auth.uid() IS NULL OR public.owns_professional_record(_professional_id) IS NOT TRUE THEN
    RETURN 'SEM_PERMISSAO';
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id AND p.active;
  IF v_loja IS NULL THEN
    RETURN 'SEM_PERMISSAO';
  END IF;
  IF (SELECT s.profissional_atraso FROM public.shops AS s WHERE s.id = v_loja) IS NOT TRUE THEN
    RETURN 'DESLIGADO';
  END IF;
  -- plano vencido: mudar a hora do que já existe continua valendo, como no mover
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RETURN 'SOMENTE_LEITURA';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_recusa_do_atraso(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a lista com o que a tela mostra: nome e se há por onde avisar, nunca o contato
CREATE FUNCTION private.brizu_lista_do_atraso(_conta jsonb) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(jsonb_agg(l.item || jsonb_build_object(
           'cliente', coalesce(a.atendido_nome, c.name),
           'tem_como_avisar', private.brizu_tem_como_avisar(a.id)) ORDER BY l.ordem), '[]'::jsonb)
    FROM jsonb_array_elements(_conta) WITH ORDINALITY AS l(item, ordem)
    JOIN public.appointments AS a ON a.id = (l.item ->> 'id')::uuid
    LEFT JOIN public.clients AS c ON c.id = a.client_id
$$;
REVOKE ALL ON FUNCTION private.brizu_lista_do_atraso(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_previa_do_atraso(_professional_id uuid, _minutos integer) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_recusa text := private.brizu_recusa_do_atraso(_professional_id);
BEGIN
  IF v_recusa IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_recusa);
  END IF;
  IF _minutos IS NULL OR _minutos NOT IN (10, 15, 30) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MINUTOS');
  END IF;
  RETURN jsonb_build_object('ok', true,
    'lista', private.brizu_lista_do_atraso(private.brizu_conta_do_atraso(_professional_id, _minutos)));
END;
$$;
COMMENT ON FUNCTION public.brizu_previa_do_atraso(uuid, integer) IS
  'Quem anda se o dono da agenda atrasar 10, 15 ou 30 minutos: {id, de, para, fim, impede, cliente, tem_como_avisar}. Não muda nada. Códigos: SEM_PERMISSAO, DESLIGADO, SOMENTE_LEITURA, MINUTOS.';
REVOKE ALL ON FUNCTION public.brizu_previa_do_atraso(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_previa_do_atraso(uuid, integer) TO authenticated;

-- ---------------------------------------------------------------- o aviso genérico do aparelho não sai para o atraso
SELECT pg_temp.trocar('public.emit_appointment_event()',
  $de$  IF NOT (TG_OP = 'INSERT'
          AND coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') = 'on') THEN$de$,
  $para$  -- o atraso do profissional (20261124003527) tem o aviso dele, no canal 'atraso'
  IF coalesce(current_setting('brizu.atraso', true), '') <> 'on'
     AND NOT (TG_OP = 'INSERT'
          AND coalesce(nullif(current_setting('brizu.recorrencia_em_curso', true), ''), 'off') = 'on') THEN$para$);

-- ---------------------------------------------------------------- a gravação
-- _visto: a lista que a pessoa conferiu, [{id, de, para}]
CREATE FUNCTION public.brizu_avisar_atraso(_professional_id uuid, _minutos integer, _visto jsonb) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_recusa text := private.brizu_recusa_do_atraso(_professional_id);
  v_loja uuid;
  v_conta jsonb;
  v_primeiro record;
  a record;
BEGIN
  IF v_recusa IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_recusa);
  END IF;
  IF _minutos IS NULL OR _minutos NOT IN (10, 15, 30) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MINUTOS');
  END IF;
  IF jsonb_typeof(_visto) IS DISTINCT FROM 'array' OR jsonb_array_length(_visto) NOT BETWEEN 1 AND 100 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LISTA');
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id;

  -- a trava das reservas e do mover, antes de qualquer linha; quem perdeu o acesso na espera não grava
  PERFORM private.trava_profissional(_professional_id);
  v_recusa := private.brizu_recusa_do_atraso(_professional_id);
  IF v_recusa IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_recusa);
  END IF;
  -- cancelar e concluir só travam a linha: sem esta trava, um deles entraria entre a conta e a gravação
  PERFORM 1 FROM public.appointments AS x
   WHERE x.professional_id = _professional_id AND x.status IN ('pending', 'confirmed')
     AND x.starts_at > now() AND x.starts_at < now() + interval '2 days'
   ORDER BY x.id FOR UPDATE;

  -- o mesmo pedido de novo (toque duplo, resposta que se perdeu): já está feito
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_to_recordset(_visto) AS v(id uuid, para timestamptz)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.appointments AS x
         JOIN private.brizu_atrasos_do_horario AS t ON t.appointment_id = x.id
        WHERE x.id = v.id AND x.professional_id = _professional_id AND x.starts_at = v.para)
  ) THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true);
  END IF;

  v_conta := private.brizu_conta_do_atraso(_professional_id, _minutos);
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(v_conta) AS c(id uuid, de timestamptz, para timestamptz)
      FULL JOIN jsonb_to_recordset(_visto) AS v(id uuid, de timestamptz, para timestamptz)
        ON v.id = c.id AND v.de = c.de AND v.para = c.para
     WHERE v.id IS NULL OR c.id IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LISTA_MUDOU', 'lista', private.brizu_lista_do_atraso(v_conta));
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_conta) AS c(impede text) WHERE c.impede IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_CABE', 'lista', private.brizu_lista_do_atraso(v_conta));
  END IF;

  PERFORM set_config('brizu.atraso', 'on', true);
  -- do último para o primeiro: appointments_no_overlap é conferida a cada linha
  FOR a IN
    SELECT c.id, c.de, c.para, c.fim, x.status, x.ends_at
      FROM jsonb_to_recordset(v_conta) AS c(id uuid, de timestamptz, para timestamptz, fim timestamptz)
      JOIN public.appointments AS x ON x.id = c.id
     ORDER BY c.de DESC
  LOOP
    UPDATE public.appointments SET starts_at = a.para, ends_at = a.fim, updated_at = now() WHERE id = a.id;

    INSERT INTO private.brizu_atrasos_do_horario AS t (appointment_id, inicio_original, aviso)
    VALUES (a.id, a.de, CASE WHEN private.brizu_tem_como_avisar(a.id) THEN 'pendente' ELSE 'sem_canal' END)
    ON CONFLICT (appointment_id) DO UPDATE SET aviso = EXCLUDED.aviso, mudado_em = now();

    INSERT INTO public.appointment_status_history
      (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
    VALUES (a.id, v_loja, 'horario', a.status, a.status, auth.uid(), 'equipe',
            'atraso de ' || round(extract(epoch FROM a.para - a.de) / 60)::integer || ' min',
            jsonb_build_object(
              'de', jsonb_build_object('starts_at', a.de, 'ends_at', a.ends_at, 'professional_id', _professional_id),
              'para', jsonb_build_object('starts_at', a.para, 'ends_at', a.fim, 'professional_id', _professional_id)));
  END LOOP;
  PERFORM set_config('brizu.atraso', '', true);

  -- uma linha por pessoa avisada (a mesma de private.brizu_destinatario), com todos os horários dela neste ajuste, no evento do primeiro. Um minuto de espera: se vier
  -- outro ajuste, esta linha se cala e vale a dele
  INSERT INTO public.outbox_events
    (tenant_id, event_id, event_type, aggregate_id, channel, status, next_attempt_at, payload)
  SELECT e.tenant_id, e.id, e.event_type, e.aggregate_id, 'atraso', 'PENDING', now() + interval '1 minute',
         jsonb_build_object('horarios', g.horarios)
    FROM (SELECT (array_agg(c.id ORDER BY c.para))[1] AS primeiro,
                 jsonb_agg(jsonb_build_object('id', c.id, 'para', c.para) ORDER BY c.para) AS horarios
            FROM jsonb_to_recordset(v_conta) AS c(id uuid, para timestamptz)
            JOIN public.appointments AS x ON x.id = c.id
            JOIN public.clients AS f ON f.id = x.client_id
           GROUP BY coalesce(x.agendado_por, f.auth_user_id, f.id)) AS g
   CROSS JOIN LATERAL (
     SELECT d.* FROM public.domain_events AS d
      WHERE d.aggregate_type = 'appointment' AND d.aggregate_id = g.primeiro
      ORDER BY d.version DESC LIMIT 1) AS e;

  SELECT c.de, c.para INTO v_primeiro
    FROM jsonb_to_recordset(v_conta) AS c(de timestamptz, para timestamptz) ORDER BY c.de LIMIT 1;
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, pelo_profissional)
  VALUES (v_loja, _professional_id, v_primeiro.de, v_primeiro.para, 'Atraso', true);

  RETURN jsonb_build_object('ok', true, 'idempotente', false, 'movidos', jsonb_array_length(v_conta));
EXCEPTION
  -- última barreira: nada foi gravado
  WHEN exclusion_violation THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LISTA_MUDOU',
      'lista', private.brizu_lista_do_atraso(private.brizu_conta_do_atraso(_professional_id, _minutos)));
END;
$$;
COMMENT ON FUNCTION public.brizu_avisar_atraso(uuid, integer, jsonb) IS
  'O dono da agenda empurra os próprios próximos atendimentos do dia, todos ou nenhum, e o aviso aos clientes entra na fila. _visto é a lista da prévia. Códigos: SEM_PERMISSAO, DESLIGADO, SOMENTE_LEITURA, MINUTOS, LISTA, LISTA_MUDOU, NAO_CABE.';
REVOKE ALL ON FUNCTION public.brizu_avisar_atraso(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_avisar_atraso(uuid, integer, jsonb) TO authenticated;

-- ---------------------------------------------------------------- a entrega do aviso, só pelo servidor
-- _horarios é o que está na fila: [{id, para}], os atendimentos da mesma pessoa que andaram no mesmo ajuste
CREATE FUNCTION public.brizu_aviso_do_atraso(_horarios jsonb) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  WITH valem AS (
    SELECT a.id, a.shop_id, a.professional_id, a.client_id, a.starts_at,
           coalesce(t.inicio_avisado, t.inicio_original) AS sabia
      FROM jsonb_to_recordset(_horarios) AS h(id uuid, para timestamptz)
      JOIN private.brizu_atrasos_do_horario AS t ON t.appointment_id = h.id
      JOIN public.appointments AS a ON a.id = h.id AND a.starts_at = h.para
     WHERE a.starts_at > now() AND a.status IN ('pending', 'confirmed')
  )
  SELECT jsonb_build_object(
           'atendimento', v.id, 'telefone', private.brizu_telefone_do_destinatario(v.id), 'cliente', c.name,
           'profissional', p.name, 'estabelecimento', s.name, 'fuso', s.timezone,
           'horarios', (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'de', x.sabia, 'para', x.starts_at) ORDER BY x.starts_at) FROM valem AS x))
    FROM valem AS v
    JOIN public.shops AS s ON s.id = v.shop_id
    JOIN public.professionals AS p ON p.id = v.professional_id
    JOIN public.clients AS c ON c.id = v.client_id
   ORDER BY v.starts_at LIMIT 1
$$;
COMMENT ON FUNCTION public.brizu_aviso_do_atraso(jsonb) IS
  'Só o servidor. O que dizer ao cliente sobre o atraso, com os horários que ainda valem; vazio se todos mudaram de novo, caíram ou começaram. "de" é a última hora que o cliente soube.';
REVOKE ALL ON FUNCTION public.brizu_aviso_do_atraso(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_do_atraso(jsonb) TO service_role;

CREATE FUNCTION public.brizu_anotar_aviso_do_atraso(_horarios jsonb, _aviso text) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  UPDATE private.brizu_atrasos_do_horario AS t
     SET aviso = CASE WHEN a.starts_at = h.para THEN _aviso ELSE t.aviso END,
         -- só o aviso confirmado conta como hora que o cliente soube, mesmo que outro ajuste já tenha vindo
         inicio_avisado = CASE WHEN _aviso = 'enviado' THEN greatest(t.inicio_avisado, h.para) ELSE t.inicio_avisado END
    FROM jsonb_to_recordset(_horarios) AS h(id uuid, para timestamptz)
    JOIN public.appointments AS a ON a.id = h.id
   WHERE t.appointment_id = h.id
$$;
COMMENT ON FUNCTION public.brizu_anotar_aviso_do_atraso(jsonb, text) IS
  'Só o servidor. O que houve com o aviso do atraso: enviado, incerto ou sem_canal.';
REVOKE ALL ON FUNCTION public.brizu_anotar_aviso_do_atraso(jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_anotar_aviso_do_atraso(jsonb, text) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
