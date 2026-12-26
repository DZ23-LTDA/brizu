-- Desfaz a 20261124003400: devolve private.lgpd_decisao_por_tabela como a 003368 a deixou (sem ficha_acessos).
-- Só faz sentido junto do rollback da 003176, que apaga a tabela: com a tabela no banco e sem a linha, a decisão
-- LGPD fica incompleta. Para se uma migração posterior tiver mudado a lista.
-- Uso: psql -v ON_ERROR_STOP=1 -f <este arquivo>
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TEMP TABLE brizu_decisao_antes ON COMMIT DROP AS
  SELECT * FROM private.lgpd_decisao_por_tabela();

CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
    ('public.brow_profiles', 'client_id', 'apagar'),
    ('public.client_google_contacts', 'client_id', 'apagar'),
    ('public.client_group_members', 'client_id', 'apagar'),
    ('public.client_photos', 'client_id', 'apagar'),
    ('public.hair_profiles', 'client_id', 'apagar'),
    ('public.lash_profiles', 'client_id', 'apagar'),
    ('public.loyalty_accounts', 'client_id', 'apagar'),
    ('public.loyalty_redemptions', 'client_id', 'apagar'),
    ('public.loyalty_transactions', 'client_id', 'apagar'),
    ('public.nail_profiles', 'client_id', 'apagar'),
    ('public.recommended_returns', 'client_id', 'apagar'),
    ('public.recovery_log', 'client_id', 'apagar'),
    ('public.referrals', 'referrer_client_id', 'apagar'),
    ('public.sofia_actions', 'customer_id', 'apagar'),
    ('public.whatsapp_campaign_recipients', 'client_id', 'apagar'),
    ('public.whatsapp_conversations', 'client_id', 'apagar'),
    ('private.sofia_propostas_whatsapp', 'client_id', 'apagar'),
    ('private.brizu_f23_telefone_antes', 'client_id', 'apagar'),
    ('private.brizu_canais_de_aviso', 'client_id', 'apagar'),
    ('private.brizu_links_de_saida', 'client_id', 'apagar'),
    ('private.brizu_comprovantes_por_email', 'client_id', 'apagar'),
    ('private.brizu_ficha_ligada', 'client_id', 'apagar'),
    ('private.brizu_r49_antes', 'client_id', 'apagar'),
    -- registro clínico, técnico ou de consentimento: imutável (guard_immutable),
    -- fica como está, ligado à ficha sem identificação (decisão (b) do
    -- orquestrador, 15/12/2026). Base: LGPD art. 16, I e art. 7, VI (prova em
    -- eventual ação; CDC art. 27, 5 anos) e art. 8, §2 (prova do consentimento).
    -- Textos livres dentro deles podem conter dado identificador e ficam pela
    -- mesma base. Prazo proposto: 5 anos (pendente de aprovação da dona; a F4 o
    -- usa como parâmetro).
    ('public.aesthetic_anamnesis', 'client_id', 'reter'),
    ('public.brow_mappings', 'client_id', 'reter'),
    ('public.brow_service_records', 'client_id', 'reter'),
    ('public.chemical_history', 'client_id', 'reter'),
    ('public.client_consents', 'client_id', 'reter'),
    ('public.color_formulas', 'client_id', 'reter'),
    ('public.lash_mappings', 'client_id', 'reter'),
    ('public.lash_service_records', 'client_id', 'reter'),
    ('public.nail_extension_records', 'client_id', 'reter'),
    ('public.nail_service_records', 'client_id', 'reter'),
    -- não é imutável, mas apagá-lo levaria junto protocol_executions, que é
    ('public.procedure_records', 'client_id', 'reter'),
    -- registro fiscal ou de negócio: mantido sem texto livre e sem identificação
    ('public.appointments', 'client_id', 'manter'),
    ('public.barber_no_show_events', 'client_id', 'manter'),
    ('public.client_packages', 'client_id', 'manter'),
    ('public.comandas', 'client_id', 'manter'),
    ('public.coupon_redemptions', 'client_id', 'manter'),
    ('public.nps_responses', 'client_id', 'manter'),
    ('public.subscriptions', 'client_id', 'manter'),
    -- ficam, sem o vínculo com a ficha
    ('public.clientes_telefone_conciliacao', 'titular_id', 'desligar'),
    ('public.marketplace_leads', 'client_id', 'desligar'),
    ('public.referrals', 'referred_client_id', 'desligar'),
    -- registro sem dado pessoal (carimbos e marcas internas) ou o próprio pedido
    ('private.brizu_ficha_criada', 'client_id', 'ficha'),
    ('private.brizu_fichas_com_pedido_de_exclusao', 'client_id', 'ficha'),
    -- de definições anteriores que a 003350 não traz (003165: pessoas atendidas)
    ('public.atendidos_da_ficha', 'client_id', 'apagar'),
    ('public.lgpd_pedidos_titular', 'client_id', 'ficha');
$$;

DO $$
BEGIN
  IF EXISTS (
    (SELECT * FROM brizu_decisao_antes WHERE tabela <> 'public.ficha_acessos'
     EXCEPT ALL SELECT * FROM private.lgpd_decisao_por_tabela())
    UNION ALL
    (SELECT * FROM private.lgpd_decisao_por_tabela()
     EXCEPT ALL (SELECT * FROM brizu_decisao_antes WHERE tabela <> 'public.ficha_acessos'))
  ) THEN
    RAISE EXCEPTION '003400 (rollback): a lista LGPD mudou depois; refaça este arquivo a partir da função vigente';
  END IF;
END $$;

COMMIT;
