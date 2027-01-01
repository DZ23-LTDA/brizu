-- Desfaz a 20261124003273 (comprovante por e-mail). Volte o app ANTES. A fila se perde: nenhum pagamento muda.
-- Se a 20261124003275 já estiver aplicada, desfaça-a antes (a lista da anonimização dela cita esta tabela).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS zz_brizu_comprovante_enfileirar ON public.customer_payments;
DROP TRIGGER IF EXISTS zz_brizu_comprovante_email_apagar_na_anonimizacao ON public.clients;
DROP FUNCTION IF EXISTS public.brizu_guardar_email_do_pagador(uuid, text);
DROP FUNCTION IF EXISTS public.brizu_comprovantes_a_enviar(integer);
DROP FUNCTION IF EXISTS public.brizu_registrar_envio_do_comprovante(uuid, text, jsonb, text);
DROP FUNCTION IF EXISTS private.brizu_comprovante_enfileirar();
DROP FUNCTION IF EXISTS private.brizu_comprovante_email_apagar_na_anonimizacao();
DROP TABLE IF EXISTS private.brizu_comprovantes_por_email;

NOTIFY pgrst, 'reload schema';
COMMIT;
