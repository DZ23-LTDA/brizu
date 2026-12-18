-- Desfaz 20261124002640 (entregas do Send SMS Hook do Auth).
-- Primeiro o app (a versão sem o hook de SMS), depois este SQL: o app novo
-- chama as duas funções e, sem elas, o hook responde 503 (nenhum SMS sai).
-- O estado das entregas é descartável (vale 5 minutos).
BEGIN;
DROP FUNCTION IF EXISTS public.brizu_auth_sms_concluir(text, text);
DROP FUNCTION IF EXISTS public.brizu_auth_sms_reservar(text);
DROP TABLE IF EXISTS private.brizu_auth_sms_entregas;
COMMIT;
