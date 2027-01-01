-- Desfaz 20261124003529, ANTES do desfazer da 20261124003527. Primeiro volte o app; depois este SQL, e regere a ACL do corte. O aviso de
-- hora nova que ainda está na fila é encerrado: o app antigo não sabe entregá-lo, e o cliente precisa ser avisado pela equipe. O que
-- já estava saindo termina, ou fica na conferência da fila como qualquer entrega interrompida.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER brizu_enfileirar_hora_nova ON public.appointment_status_history;
DROP FUNCTION private.brizu_enfileirar_hora_nova();
DROP FUNCTION public.brizu_aviso_da_hora_nova(uuid, timestamptz);
UPDATE public.outbox_events SET status = 'DEAD_LETTER', last_error = 'desfeita_20261124003529'
 WHERE channel = 'hora_nova' AND status = 'PENDING';

COMMIT;

NOTIFY pgrst, 'reload schema';
