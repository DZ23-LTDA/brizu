-- Desfaz 20261124003436. Primeiro o app: o servidor confere o bloqueio antes de responder, e a ficha e o sino chamam as
-- funções daqui. REABRE a brecha: um número volta a segurar quantos horários quiser sem entrar na conta.
-- Perdem-se os bloqueios gravados e a marca de quais reservas vieram pela página. Quem estava bloqueado volta a marcar.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3436: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

DROP TRIGGER a_brizu_bloqueado_sem_chamado ON public.whatsapp_conversations;
DO $$
BEGIN
  IF to_regclass('private.brizu_conta_guardada') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS brizu_conta_nova_sem_bloqueio ON private.brizu_conta_guardada;
  END IF;
END $$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
'(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_bloqueio_da_ficha'', ''vale_ate < pg_catalog.now()''),',
'(''public.device_tokens'', ''NOT is_active''),');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
'como a loja o mantém. Uma ficha por loja. "bloqueio_para_marcar" = a loja decidiu que você marca só falando com ela; você pode pedir revisão à loja.''',
'como a loja o mantém. Uma ficha por loja.''');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$para$           'bloqueio_para_marcar', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN (
             SELECT pg_catalog.jsonb_build_object('motivo', b.motivo, 'desde', b.bloqueado_em, 'vale_ate', b.vale_ate)
               FROM private.brizu_bloqueio_da_ficha AS b WHERE b.client_id = c.id) END,
           'cadastrada_em', CASE WHEN$para$,
$de$           'cadastrada_em', CASE WHEN$de$);

SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
'    DELETE FROM private.brizu_ficha_ligada WHERE client_id = v_ficha.id;
    DELETE FROM private.brizu_bloqueio_da_ficha WHERE client_id = v_ficha.id;',
'    DELETE FROM private.brizu_ficha_ligada WHERE client_id = v_ficha.id;');

SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
'(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),
    (''private.brizu_bloqueio_da_ficha'', ''client_id'', ''apagar''),',
'(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),');

SELECT pg_temp.trocar(
  'public.detect_human_handoff()',
$para$     RETURNING id, shop_id, human_requested INTO _conv;

    -- 20261124003436: número bloqueado não vira chamado
    IF _conv.id IS NOT NULL AND _conv.human_requested THEN$para$,
$de$     RETURNING id, shop_id INTO _conv;

    IF _conv.id IS NOT NULL THEN$de$);

SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$para$  -- 20261124003436: a proposta podia ter sido feita antes do bloqueio
  IF private.brizu_numero_bloqueado(_shop_id, (
       SELECT private.brizu_cadastro_fone_nacional(c.phone) FROM public.clients c WHERE c.id = _client_id), _client_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'numero_bloqueado'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$para$,
$de$  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)',
$para$  -- 20261124003436
  IF private.brizu_numero_bloqueado(_shop_id, (
       SELECT private.brizu_cadastro_fone_nacional(c.phone) FROM public.clients c WHERE c.id = _client_id), _client_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'numero_bloqueado'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
$para$,
$de$  SELECT * INTO _validation
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$para$  -- 20261124003436: o bloqueio vale também para quem entrou na conta e digitou outro telefone
  IF private.brizu_numero_bloqueado(_shop_id, _fone, (
       SELECT c.id FROM public.clients c WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada LIMIT 1)) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'numero_bloqueado'::text;
    RETURN;
  END IF;

  -- 20261124003436: quem entrou na conta, ou escreve$para$,
$de$  -- 20261124003436: quem entrou na conta, ou escreve$de$);

SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$para$  INSERT INTO private.brizu_reserva_sem_login (appointment_id, pela_pagina)
  SELECT _b.appointment_id, false
    FROM public.clients c
   WHERE c.id = _client_id AND c.auth_user_id IS NULL
  ON CONFLICT (appointment_id) DO NOTHING;

  SELECT coalesce(max(s.ordinal), 0) + 1 INTO _ord
$para$,
$de$  SELECT coalesce(max(s.ordinal), 0) + 1 INTO _ord
$de$);

SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
$para$  IF EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.id = _client_id AND c.shop_id = _shop_id AND c.auth_user_id IS NULL
       AND private.brizu_freio_do_numero(
             _shop_id, private.brizu_cadastro_fone_nacional(c.phone), _professional_id, _starts_at, _ends_at) IS NOT NULL
  ) THEN
    PERFORM private.brizu_limite_passa_para_a_equipe(
      (SELECT w.conversation_id FROM public.whatsapp_messages w WHERE w.id = _message_id), _shop_id);
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'limite_do_numero'::text,
      'nova'::text, NULL::text, false, NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  IF _professional_id IS NOT NULL THEN
    SELECT b.ok, b.appointment_id, _professional_id AS professional_id, b.error
$para$,
$de$  IF _professional_id IS NOT NULL THEN
    SELECT b.ok, b.appointment_id, _professional_id AS professional_id, b.error
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid,text,text)',
$para$  IF _r.error = 'limite_do_numero' THEN
    PERFORM private.brizu_limite_passa_para_a_equipe(
      (SELECT w.id FROM public.whatsapp_conversations w WHERE w.id::text = trim(_conversation_id)), _shop_id);
  END IF;

  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
    -- 20261124003436: sem conta, conta no teto do número; ficha a conferir segue também o limite de mensagens
    INSERT INTO private.brizu_reserva_sem_login (appointment_id, pela_pagina)
    SELECT _r.appointment_id, c.telefone_em_conciliacao
      FROM public.clients c
     WHERE c.id = _r.client_id AND c.auth_user_id IS NULL
    ON CONFLICT DO NOTHING;
$para$,
$de$  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$para$  -- 20261124003436: quem entrou na conta, ou escreve do WhatsApp de uma ficha com conta, não passa pelo teto. Antes da
  -- trava do profissional, na mesma ordem da Sofia: na ordem trocada, as duas portas esperariam uma pela outra
  IF _conta_logada IS NULL
     AND NOT (coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim'
              AND EXISTS (SELECT 1 FROM public.clients c
                           WHERE c.shop_id = _shop_id AND c.auth_user_id IS NOT NULL AND NOT c.telefone_em_conciliacao
                             AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
     AND private.brizu_freio_do_numero(_shop_id, _fone, _professional_id, _starts_at, _ends_at) IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'limite_do_numero'::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));
$para$,
$de$  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));
$de$);

SELECT pg_temp.trocar(
  'public.brizu_aviso_da_reserva_liberado(uuid,text)',
'WHERE r.appointment_id = _appointment_id AND r.pela_pagina;',
'WHERE r.appointment_id = _appointment_id;');

DROP FUNCTION public.brizu_avisos_do_sino(uuid);
DROP FUNCTION private.brizu_muita_reserva(uuid);
DROP FUNCTION private.brizu_conta_nova_sem_bloqueio();
DROP FUNCTION private.brizu_bloqueado_sem_chamado();
DROP FUNCTION public.brizu_bloquear_ficha(uuid, text);
DROP FUNCTION public.brizu_bloqueio_da_ficha(uuid);
DROP FUNCTION public.brizu_numero_bloqueado(uuid, text);
DROP FUNCTION private.brizu_numero_bloqueado(uuid, text, uuid);
DROP TABLE private.brizu_bloqueio_da_ficha;
DROP FUNCTION private.brizu_limite_passa_para_a_equipe(uuid, uuid);
DROP FUNCTION private.brizu_freio_do_numero(uuid, text, uuid, timestamptz, timestamptz);
DROP FUNCTION private.brizu_deixou_vencer(uuid);
DROP FUNCTION private.brizu_freios();
DROP INDEX public.appointments_loja_criado_idx;
DROP INDEX public.customer_payments_appointment_idx;
ALTER TABLE private.brizu_reserva_sem_login DROP COLUMN pela_pagina;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
