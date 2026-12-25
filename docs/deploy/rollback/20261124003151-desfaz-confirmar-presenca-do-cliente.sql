-- Rollback da 20261124003151 (confirmar presença pela conta sem criar link).
-- Remove a função nova e a de descarte. O descarte dos links órfãos NÃO se desfaz (revogar um
-- link que nunca saiu do servidor é inofensivo e nada foi apagado).
-- Ordem: primeiro volte o app para uma versão que confirma pelo servidor com o link descartável
-- (src/lib/cliente/confirmar-presenca.server.ts da fatia anterior); senão "Vou comparecer" em
-- Meus agendamentos dá erro enquanto a função não existe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_confirmar_presenca_do_cliente(uuid);
DROP FUNCTION IF EXISTS private.brizu_descartar_links_orfaos_de_presenca();

COMMIT;
