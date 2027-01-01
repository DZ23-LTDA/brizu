-- Desfaz 20261124003411. Primeiro o app (ele chama brizu_aviso_da_reserva_liberado e as duas funções de mover horário).
-- REABRE a brecha: a reserva sem login volta a recusar só o número de quem tem conta. As fichas a conferir e os horários
-- já movidos ficam como estão; perde-se o registro de quais reservas foram feitas sem login. A lista de eventos do
-- histórico perde só esses dois; se já houver 'aviso_segurado' ou 'ficha' gravado, continua aceitando os dois, para não recusar essas linhas.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text, _vezes integer DEFAULT 1) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> _vezes THEN
    RAISE EXCEPTION '3411: trecho não encontrado % vez(es) em %', _vezes, _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
    -- 20261124003411: o limite de mensagens vale para quem marcou sem entrar na conta
    INSERT INTO private.brizu_reserva_sem_login (appointment_id)
    SELECT _r.appointment_id
     WHERE _auth_user_id IS NULL
        OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _r.client_id AND c.telefone_em_conciliacao);
$para$,
$de$  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
$de$);

SELECT pg_temp.trocar(
  'public.brizu_confirmar_presenca(uuid,text)',
$para$  SELECT max(a.client_confirmed_at) INTO _ultima_confirmacao
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha;

  IF (SELECT count(*) > 1
        FROM public.appointments a
       WHERE a.shop_id = _shop_id AND a.client_id = _ficha
         AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
         AND a.client_confirmed_at IS NULL
         AND NOT private.brizu_horario_a_conferir(a.id)
         AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
         AND (_ultima_confirmacao IS NULL
              OR greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) > _ultima_confirmacao)) THEN
    UPDATE public.whatsapp_conversations
       SET human_requested = true,
           human_requested_at = coalesce(CASE WHEN human_requested THEN human_requested_at END, now()),
           aviso_para_equipe = 'Respondeu 1 com mais de um horário marcado: pergunte qual confirma.',
           aviso_para_equipe_em = now()
     WHERE shop_id = _shop_id AND phone = _telefone;
    RETURN jsonb_build_object('resultado', 'duvida');
  END IF;
$para$,
$de$  SELECT max(a.client_confirmed_at) INTO _ultima_confirmacao
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha;
$de$);

SELECT pg_temp.trocar(
  'public.brizu_clientes_que_sumiram(uuid,date,uuid,integer)',
'AND c.shop_id = _shop_id AND c.archived_at IS NULL AND NOT c.telefone_em_conciliacao',
'AND c.shop_id = _shop_id AND c.archived_at IS NULL');

SELECT pg_temp.trocar(
  'private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)',
'IF _canal = ''phone'' AND (NOT private.brizu_ficha_liga_sozinha(_ficha, _uid)
     OR EXISTS (SELECT 1 FROM public.clients AS m WHERE m.id = _ficha AND m.telefone_em_conciliacao)) THEN',
'IF _canal = ''phone'' AND NOT private.brizu_ficha_liga_sozinha(_ficha, _uid) THEN');

SELECT pg_temp.trocar(
  'private.brizu_cadastro_ficha_decidir(uuid,uuid,uuid,uuid,text,text,text)',
'OR (_canal = ''phone'' AND NOT c.telefone_em_conciliacao
                      AND private.brizu_cadastro_fone_nacional(c.phone) = _fone)))',
'OR (_canal = ''phone'' AND private.brizu_cadastro_fone_nacional(c.phone) = _fone)))');

SELECT pg_temp.trocar(
  'private.brizu_cadastro_ligar_canal(uuid,text,timestamptz)',
'OR (_fone IS NOT NULL AND NOT c.telefone_em_conciliacao
             AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))',
'OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))', 2);

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$para$    -- 20261124003411: o número é de ficha com conta e quem agenda não provou ser ela. A reserva entra numa ficha a
    -- conferir e a resposta é a mesma de qualquer número: recusar diria que a pessoa é cliente da loja
    IF _client IS NULL THEN
      _client := private.brizu_ficha_pendente_da_reserva(_shop_id, _fone, _guest_name);
    END IF;
$para$,
$de$    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      -- 20261124002390: qualquer ficha da loja com o número, em qualquer
      -- formato gravado (trocar "11…" por "5511…" não contorna a recusa)
      -- Só fichas com número válido: a estrangeira "+7 999…" não bloqueia o
      -- brasileiro "79…" de mesmos dígitos (decisão do orquestrador)
      WHERE c.shop_id = _shop_id
        AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
        AND private.brizu_fone_nacional_valido(c.phone)
        -- 20261124002930 (F23, rodadas 5 a 8): a irmã marcada para conciliação,
        -- sem conta, não recusa o número (a titular trocou de número e ela
        -- ficou com o antigo); a ficha nova entra e a conciliação a revê
        AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
$de$);

CREATE OR REPLACE FUNCTION public.brizu_horarios_a_conferir(_appointment_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id FROM unnest(_appointment_ids) AS id WHERE private.brizu_horario_a_conferir(id)
$$;

CREATE OR REPLACE FUNCTION public.brizu_resposta_a_conferir(
  _shop_id uuid,
  _telefone text,
  _conversation_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _ficha uuid;
BEGIN
  SELECT f.client_id INTO _ficha FROM public.brizu_ficha_pelo_whatsapp(_shop_id, _telefone) f;
  IF _ficha IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.appointments a
     WHERE a.shop_id = _shop_id AND a.client_id = _ficha
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
       AND private.brizu_horario_a_conferir(a.id)
  ) THEN
    RETURN false;
  END IF;
  UPDATE public.whatsapp_conversations
     SET human_requested = true,
         human_requested_at = coalesce(CASE WHEN human_requested THEN human_requested_at END, now()),
         aviso_para_equipe = 'Conferir identidade: confirme quem é antes de mexer no horário.',
         aviso_para_equipe_em = now()
   WHERE id = _conversation_id AND shop_id = _shop_id AND phone = _telefone;
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION public.recalc_client_reliability() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _client_id UUID;
  _completed INT;
  _no_shows INT;
  _canceled INT;
  _score INT;
BEGIN
  _client_id := COALESCE(NEW.client_id, OLD.client_id);
  IF _client_id IS NULL THEN RETURN NEW; END IF;

  SELECT
    COUNT(*) FILTER (WHERE status = 'completed'),
    COUNT(*) FILTER (WHERE status = 'no_show'),
    COUNT(*) FILTER (WHERE status = 'canceled')
  INTO _completed, _no_shows, _canceled
  FROM public.appointments WHERE client_id = _client_id;

  -- Score: start 100, -15 per no-show, -3 per cancel, +1 per completed (max 100)
  _score := GREATEST(0, LEAST(100, 100 - (_no_shows * 15) - (_canceled * 3) + LEAST(_completed, 20)));

  UPDATE public.clients SET
    reliability_score = _score,
    total_no_shows = _no_shows,
    total_completed = _completed,
    total_canceled = _canceled,
    updated_at = now()
  WHERE id = _client_id;

  RETURN NEW;
END;
$$;

DROP FUNCTION public.brizu_mover_horario_para_a_ficha(uuid, uuid);
DROP FUNCTION public.brizu_horarios_da_ficha_a_conferir(uuid);
DROP FUNCTION private.brizu_horario_nao_move(uuid);
DROP FUNCTION private.brizu_ficha_recontar(uuid);
DROP FUNCTION public.brizu_aviso_da_reserva_liberado(uuid, text);
DROP FUNCTION private.brizu_ficha_pendente_da_reserva(uuid, text, text);
DROP TABLE private.brizu_aviso_da_reserva;
DROP TABLE private.brizu_reserva_sem_login;

LOCK TABLE public.appointment_status_history IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_meus constant text := ', ''aviso_segurado''::text, ''ficha''::text';
  v_regra text := (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
                    WHERE c.conrelid = 'public.appointment_status_history'::regclass AND c.conname = 'appointment_status_history_evento_check');
BEGIN
  IF v_regra IS NULL OR strpos(v_regra, v_meus) = 0 THEN
    RAISE EXCEPTION '3411: a regra de eventos do histórico não tem o que a 3411 somou: %', coalesce(v_regra, 'ausente');
  END IF;
  IF EXISTS (SELECT 1 FROM public.appointment_status_history WHERE evento IN ('aviso_segurado', 'ficha')) THEN
    RAISE NOTICE '3411: há aviso segurado ou troca de ficha no histórico; a lista de eventos fica como está';
    RETURN;
  END IF;
  ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
  -- tira só o que a 3411 somou
  EXECUTE 'ALTER TABLE public.appointment_status_history ADD CONSTRAINT appointment_status_history_evento_check '
    || replace(v_regra, v_meus, '');
END $$;

COMMIT;
