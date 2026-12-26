-- Rollback da 20261124003380 (papéis mudados pela plataforma numa transação).
-- Ordem: primeiro volte o app para uma versão que não chama a função; senão "Corrigir funções" e
-- conceder ou retirar papel dão erro (nada muda). Nenhum dado muda: papéis e auditoria ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_plataforma_mudar_papeis(uuid, uuid, text, text[], text, text, text, text);

COMMIT;
