-- Rollback da 20261124003645: as respostas automáticas voltam a não responder. Primeiro volte o app.
-- As regras gravadas e as respostas já enviadas ficam. As que estão na fila saem como mensagem comum, sem a conferência de última hora.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'rollback 3645: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar('public.persist_whatsapp_message_with_sofia_outbox(uuid,uuid,text,text,text,text,text,text,text,jsonb)',
$de$    -- a regra da loja responde no lugar da Sofia (3645); outbox_id é então o envio dela. Só a mensagem nova é decidida
    v_outbox_id := private.brizu_responder_pela_regra(p_shop_id, p_conversation_id, v_message_id, v_message_inserted);
    IF v_outbox_id IS NOT NULL THEN
      RETURN QUERY SELECT v_message_id, v_message_inserted, v_outbox_id, v_message_inserted;
      RETURN;
    END IF;

    INSERT INTO public.sofia_dispatch_outbox ($de$,
$para$    INSERT INTO public.sofia_dispatch_outbox ($para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION public.brizu_resposta_automatica_vale(uuid, uuid);
DROP FUNCTION public.brizu_resposta_automatica(uuid, text);
DROP FUNCTION private.brizu_responder_pela_regra(uuid, uuid, uuid, boolean);
DROP FUNCTION private.brizu_conversa_automatica(uuid, uuid);
DROP FUNCTION private.brizu_id_da_resposta_automatica(uuid);
DROP FUNCTION private.brizu_regra_casa(text, text[], text);
DROP FUNCTION private.brizu_texto_da_regra(text);

COMMIT;
