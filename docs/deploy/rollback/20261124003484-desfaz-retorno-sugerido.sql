-- Desfaz 20261124003484. Primeiro o app: Serviços, a agenda, Automações, a página de agendar e a rotina de envio chamam as
-- funções daqui. As datas de retorno ficam em recommended_returns, fechada como antes. APAGA o prazo de cada serviço, quem ligou o
-- envio e o que já saiu. As datas antigas voltam ao atendimento delas. Guarde antes (roteiro, item 1.225). A campanha deixa de respeitar os 7 dias.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3484: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_registro_gravar(uuid,text,jsonb,text,text,text,date,text,uuid,text)',
$para$  -- 20261124003484: o convite deste atendimento já saiu, e a data nova não valeria. Avisa antes de gravar
  IF _retorno_em IS NOT NULL THEN
    -- a linha fica travada em qualquer situação: o envio que está começando espera, e o que já começou aparece logo abaixo
    PERFORM 1 FROM public.recommended_returns AS r WHERE r.appointment_id = _appointment_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.recommended_returns AS r
                WHERE r.appointment_id = _appointment_id AND r.send_state NOT IN ('pending', 'not_sent')) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RETORNO_JA_ENVIADO');
    END IF;
  END IF;

  INSERT INTO public.procedure_records (
$para$,
$de$  INSERT INTO public.procedure_records (
$de$);
SELECT pg_temp.trocar(
  'public.brizu_registro_gravar(uuid,text,jsonb,text,text,text,date,text,uuid,text)',
$para$    -- 20261124003484: um retorno por atendimento; a data nova substitui a do prazo do serviço e a de antes
    INSERT INTO public.recommended_returns AS r (shop_id, client_id, appointment_id, recommended_for, reason, created_by)
    VALUES (v_a.shop_id, v_a.client_id, _appointment_id, _retorno_em,
            NULLIF(pg_catalog.btrim(_retorno_motivo), ''), v_uid)
    ON CONFLICT (appointment_id) WHERE appointment_id IS NOT NULL DO UPDATE
      SET recommended_for = EXCLUDED.recommended_for, reason = EXCLUDED.reason, status = 'recommended',
          created_by = EXCLUDED.created_by, send_state = 'pending', send_reason = NULL, reserved_until = NULL,
          updated_at = pg_catalog.now()
      WHERE r.send_state IN ('pending', 'not_sent');
$para$,
$de$    -- o retorno novo vale; o que estava só "recomendado" para este atendimento é ignorado (não é imutável)
    UPDATE public.recommended_returns SET status = 'ignored', updated_at = pg_catalog.now()
     WHERE appointment_id = _appointment_id AND shop_id = v_a.shop_id AND status = 'recommended';
    INSERT INTO public.recommended_returns (shop_id, client_id, appointment_id, recommended_for, reason, created_by)
    VALUES (v_a.shop_id, v_a.client_id, _appointment_id, _retorno_em,
            NULLIF(pg_catalog.btrim(_retorno_motivo), ''), v_uid);
$de$);

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  $para$'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'convite_enviado_em', CASE WHEN x.send_state = 'sent' THEN x.send_started_at END,$para$,
  $de$'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,$de$);

SELECT pg_temp.trocar(
  'public.dz23_begin_whatsapp_campaign_delivery(uuid,uuid,uuid,boolean)',
  '  -- uma divulgação por pessoa em 7 dias, somando campanha e retorno (20261124003484)
  PERFORM private.brizu_travar_divulgacao(v_recipient.shop_id, v_recipient.client_id);
  IF private.brizu_divulgacao_recente(v_recipient.shop_id, v_recipient.client_id, v_recipient.id) THEN
    UPDATE public.whatsapp_campaign_recipients
       SET status = ''skipped'',
           error = ''divulgacao_ha_menos_de_7_dias''
     WHERE id = v_recipient.id;
    PERFORM public.dz23_finish_whatsapp_campaign(v_recipient.campaign_id);
    RETURN;
  END IF;

  IF _preflight_only THEN',
  '  IF _preflight_only THEN');

DROP TRIGGER brizu_retorno_ao_concluir ON public.appointments;
DROP TRIGGER brizu_retorno_ao_mudar_prazo ON public.services;
DROP FUNCTION public.brizu_abrir_retorno(text, text);
DROP FUNCTION public.brizu_registrar_envio_do_retorno(uuid, text, text);
DROP FUNCTION public.brizu_retornos_a_enviar(integer);
DROP FUNCTION public.brizu_ligar_retorno_automatico(uuid, boolean);
DROP FUNCTION public.brizu_retorno_automatico(uuid);
DROP FUNCTION public.brizu_ajustar_retorno(uuid, date);
DROP FUNCTION public.brizu_retorno_do_atendimento(uuid);
DROP FUNCTION private.brizu_travar_divulgacao(uuid, uuid);
DROP FUNCTION private.brizu_retorno_barrar(uuid, text);
DROP FUNCTION private.brizu_retorno_pode_mexer(uuid, uuid, uuid);
DROP FUNCTION private.brizu_retorno_impedimento(uuid);
DROP FUNCTION private.brizu_divulgacao_recente(uuid, uuid, uuid);
DROP FUNCTION private.brizu_retorno_ao_mudar_prazo();
DROP FUNCTION private.brizu_retorno_ao_concluir();
DROP TABLE private.brizu_retorno_automatico;

DROP INDEX public.whatsapp_campaign_recipients_client_idx;
DROP INDEX public.recommended_returns_um_por_atendimento;
UPDATE public.recommended_returns r SET appointment_id = v.appointment_id
  FROM private.brizu_retorno_antigo v WHERE v.retorno_id = r.id;
DROP TABLE private.brizu_retorno_antigo;
-- os índices e as travas das colunas saem com elas
ALTER TABLE public.recommended_returns
  DROP COLUMN link_code, DROP COLUMN send_started_at, DROP COLUMN reserved_until, DROP COLUMN send_reason, DROP COLUMN send_state;
ALTER TABLE public.services DROP COLUMN return_after_days;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
