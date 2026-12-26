-- =============================================================================
-- BRIZU — LINHA DE CONTROLE OBRIGATÓRIA
--
-- private.serialize_professional_tenant_mutation() (gatilho em shops, shop_members
-- e professionals) atualiza a linha única de private.professional_tenant_mutation_barrier
-- e FALHA se ela não existir. O schema inicial é só estrutura (sem dados), então
-- num banco novo nenhuma empresa conseguiria ser criada. Na produção a linha existe
-- (conferido no backup de 2026-11-23: singleton = true). Aqui ela é criada.
-- Pode rodar de novo.
-- =============================================================================

INSERT INTO private.professional_tenant_mutation_barrier (singleton, revision)
VALUES (true, 0)
ON CONFLICT (singleton) DO NOTHING;
