-- Desfaz 20261124003448. Primeiro o app: a página, o recebimento das mensagens, o sino e Configurações chamam as funções
-- daqui. APAGA quem ligou a confirmação e quais reservas tiveram o número confirmado. As reservas ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3448: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
'
      (''private.brizu_prova_do_numero'', ''vence_em + (SELECT z.para_usar FROM private.brizu_prazos_da_prova() z) < pg_catalog.now() - interval ''''1 hour''''''),',
'');

SELECT pg_temp.trocar(
  'public.detect_human_handoff()',
'IF NEW.direction <> ''inbound'' OR NEW.body IS NULL OR private.brizu_e_prova_do_numero(NEW.shop_id, NEW.body) THEN',
'IF NEW.direction <> ''inbound'' OR NEW.body IS NULL THEN');

SELECT pg_temp.trocar(
  'public.bump_wa_conversation()',
'CASE WHEN NEW.direction = ''inbound'' AND NOT private.brizu_e_prova_do_numero(NEW.shop_id, NEW.body) THEN',
'CASE WHEN NEW.direction = ''inbound'' THEN');

SELECT pg_temp.trocar(
  'public.brizu_avisos_do_sino(uuid)',
'WHERE p.quando IS NOT NULL
  UNION ALL
  SELECT ''reserva.confirmacao_suspensa'', l.caiu_em
    FROM private.brizu_prova_ligada l
   WHERE l.shop_id = _shop_id AND l.caiu_em IS NOT NULL AND public.brizu_gerencia_da_loja(_shop_id, auth.uid());',
'WHERE p.quando IS NOT NULL;');

SELECT pg_temp.trocar(
  'private.brizu_freio_do_numero(uuid,text,uuid,timestamptz,timestamptz)',
$para$     WHERE a.shop_id = _shop AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
       AND (r.numero_provado OR NOT r.pela_pagina OR NOT (SELECT private.brizu_prova_exigida(_shop)))
$para$,
$de$     WHERE a.shop_id = _shop AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$    INSERT INTO private.brizu_reserva_sem_login (appointment_id, numero_provado)
    SELECT _r.appointment_id, coalesce(current_setting('brizu.numero_provado', true), '') = 'sim'
$para$,
$de$    INSERT INTO private.brizu_reserva_sem_login (appointment_id)
    SELECT _r.appointment_id
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$  PERFORM set_config('brizu.agendamento_conta', '', true);
  PERFORM set_config('brizu.confere_numero', '', true);
$para$,
$de$  PERFORM set_config('brizu.agendamento_conta', '', true);
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)',
$para$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  PERFORM set_config('brizu.confere_numero', CASE WHEN _auth_user_id IS NULL THEN 'sim' ELSE '' END, true);
  PERFORM set_config('brizu.numero_provado', '', true);
$para$,
$de$  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
$de$);

SELECT pg_temp.trocar(
  'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)',
$para$    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  -- 20261124003448: só a página, e só para quem não entrou na conta (book_appointment_guest_com_reserva liga o sinal)
  IF coalesce(current_setting('brizu.confere_numero', true), '') = 'sim' THEN
    IF private.brizu_gastar_prova(_shop_id, _fone) THEN
      PERFORM set_config('brizu.numero_provado', 'sim', true);
    ELSIF private.brizu_prova_exigida(_shop_id) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'confirmar_numero'::text;
      RETURN;
    END IF;
  END IF;
$para$,
$de$    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;
$de$);

DROP FUNCTION public.brizu_ligar_confirmacao_do_numero(uuid, boolean);
DROP FUNCTION public.brizu_confirmacao_do_numero(uuid);
DROP FUNCTION public.brizu_gravar_conexao_da_prova(uuid, text);
DROP FUNCTION public.brizu_conexao_da_prova(uuid);
DROP FUNCTION public.brizu_reservar_com_prova(uuid, text, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text);
DROP FUNCTION public.brizu_situacao_da_prova(uuid, text, uuid);
DROP FUNCTION public.brizu_receber_prova_do_numero(uuid, text, text);
DROP FUNCTION public.brizu_pedir_prova_do_numero(uuid, text);
DROP FUNCTION private.brizu_gastar_prova(uuid, text);
DROP FUNCTION private.brizu_prova_exigida(uuid);
DROP FUNCTION private.brizu_e_prova_do_numero(uuid, text);
DROP FUNCTION private.brizu_codigo_da_prova(text);
DROP FUNCTION private.brizu_resumo_da_prova(text);
ALTER TABLE private.brizu_reserva_sem_login DROP COLUMN numero_provado;
DROP TABLE private.brizu_prova_do_numero;
DROP TABLE private.brizu_prova_ligada;
DROP FUNCTION private.brizu_prazos_da_prova();

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
