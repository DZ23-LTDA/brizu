-- R64: a vitrine e a reserva online perguntam à regra do plano, e não mais se plan_status é 'active'.
--
-- A regra (private.brizu_plano_acesso) dá acesso completo a quem está em atraso DENTRO do período pago e a quem tem plano
-- concedido pela plataforma. Doze funções e nove visões exigiam 'active' à parte: esses estabelecimentos saíam da busca e
-- recusavam reserva mesmo com o plano valendo.
--
-- Decisões da dona que não mudam (10-decisoes/2026-11-24-brizu-modelo-gratis-e-pago.md): na carência de 3 dias e depois
-- dela, a página continua no ar e o agendamento online fica pausado. Suspenso ou oculto segue fora (marketplace_visible).
--
-- 1) private.brizu_atende_online: "este estabelecimento atende online agora?", pela prontidão gravada (3150), que já
--    inclui private.brizu_recurso_liberado(loja, 'link_agendamento'). Sem linha válida, a função exata.
-- 2) As funções e visões perdem o 'active'. A troca é feita na definição em vigor e PARA se o trecho não estiver lá.
-- 3) Fotos e números do perfil deixam de olhar o plano: o perfil grátis fica no ar para sempre (20261124001340).
-- App desta versão antes ou depois. Rollback: docs/deploy/rollback/20261124003410-desfaz-vitrine-segue-a-regra-do-plano.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path TO '';

CREATE FUNCTION private.brizu_atende_online(_shop_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
AS $$
  SELECT coalesce(
    (SELECT pr.pronta FROM private.brizu_prontidao_loja AS pr
      WHERE pr.shop_id = _shop_id AND pr.reavaliar_em > pg_catalog.now()),
    public.dz23_shop_ready_for_booking(_shop_id))
$$;
COMMENT ON FUNCTION private.brizu_atende_online(uuid) IS
  'O estabelecimento atende online agora? Prontidão gravada (20261124003150) ou, sem linha válida, a função exata. As visões públicas a chamam (20261124003410).';
ALTER FUNCTION private.brizu_atende_online(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_atende_online(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.brizu_atende_online(uuid) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION '3410: o trecho esperado não está uma vez em %', _funcao USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.dz23_shop_ready_for_booking(uuid)',
$de$        AND public_shop.marketplace_visible = true
        AND public_shop.plan_status = 'active'
$de$,
$para$        AND public_shop.marketplace_visible = true
$para$);
SELECT pg_temp.trocar('public.shop_ready_for_bookings(uuid)',
$de$  IF v_plan_status <> 'active' THEN
$de$,
$para$  IF v_plan_status <> 'active' AND NOT private.brizu_recurso_liberado(_shop_id, 'link_agendamento') THEN
$para$);
SELECT pg_temp.trocar('private.shop_is_bookable(uuid)',
$de$       AND s.marketplace_visible = true
       AND s.plan_status = 'active'
$de$,
$para$       AND s.marketplace_visible = true
$para$);
SELECT pg_temp.trocar('private.storage_asset_is_public(text)',
$de$       AND s.marketplace_visible = true
       AND s.plan_status = 'active'
$de$,
$para$       AND s.marketplace_visible = true
$para$);
SELECT pg_temp.trocar('public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text)',
$de$marketplace_visible = true AND plan_status = 'active'
$de$,
$para$marketplace_visible = true AND private.brizu_recurso_liberado(id, 'link_agendamento')
$para$);
SELECT pg_temp.trocar('public.dz23_validate_public_booking(uuid, uuid, uuid, timestamptz, timestamptz)',
$de$    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
$de$,
$para$    AND sh.bookings_enabled = true
$para$);
SELECT pg_temp.trocar('public.list_public_booking_professionals(uuid, uuid)',
$de$    AND sh.plan_status = 'active'
$de$,
$para$    AND (SELECT private.brizu_recurso_liberado(_shop_id, 'link_agendamento'))
$para$);
SELECT pg_temp.trocar('public.list_public_booking_prices(uuid)',
$de$    AND sh.plan_status = 'active'
$de$,
$para$    AND (SELECT private.brizu_recurso_liberado(_shop_id, 'link_agendamento'))
$para$);
SELECT pg_temp.trocar('public.resolve_public_booking_window(uuid, uuid, date, time)',
$de$    AND sh.plan_status = 'active'
$de$,
$para$    AND (SELECT private.brizu_recurso_liberado(_shop_id, 'link_agendamento'))
$para$);
SELECT pg_temp.trocar('public.list_public_booking_team(uuid)',
$de$    AND sh.plan_status = 'active'
    AND sh.bookings_enabled = true
$de$,
$para$    AND sh.bookings_enabled = true
$para$);
SELECT pg_temp.trocar('public.brizu_catalogo_atende_no_dia(uuid, date, text)',
$de$       AND s.bookings_enabled = true
       AND (s.plan_status = 'active' OR s.claim_status = 'claimed')
$de$,
$para$       AND s.bookings_enabled = true
$para$);
SELECT pg_temp.trocar('public.complete_beauty_onboarding(uuid)',
$de$     OR _shop.plan_status IS DISTINCT FROM 'active'
     OR NOT coalesce(_shop.bookings_enabled, false)
$de$,
$para$     OR NOT coalesce(_shop.bookings_enabled, false)
$para$);

DO $troca$
DECLARE
  r record;
  v_texto text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      (1, 'dz23_public_projection.marketplace_shops', '(shop.marketplace_visible = true) AND (shop.plan_status = ''active''::text) AND',
       '(shop.marketplace_visible = true) AND'),
      (2, 'dz23_public_projection.barber_catalog_profiles', '(s.marketplace_visible = true) AND (s.plan_status = ''active''::text) AND',
       '(s.marketplace_visible = true) AND'),
      (3, 'dz23_public_projection.marketplace_shop_stats', '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)',
       'private.brizu_atende_online(shop.id)'),
      (4, 'dz23_public_projection.public_professionals', '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)',
       'private.brizu_atende_online(shop.id)'),
      (5, 'dz23_public_projection.public_services', '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)',
       'private.brizu_atende_online(shop.id)'),
      (6, 'dz23_public_projection.marketplace_top_professionals', '(shop.plan_status = ''active''::text)',
       'private.brizu_atende_online(shop.id)'),
      (7, 'dz23_public_projection.marketplace_top_services', '(shop.plan_status = ''active''::text)',
       'private.brizu_atende_online(shop.id)'),
      (8, 'dz23_public_projection.shop_public_kpis', '((marketplace_visible = true) AND (plan_status = ''active''::text))',
       '(marketplace_visible = true)'),
      (9, 'public.barber_catalog_profiles', '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = ''active''::text) AND',
       '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND'),
      (10, 'public.barber_catalog_profiles', '(s.plan_status = ''active''::text) AND (s.claim_status = ''claimed''::text)',
       '(s.claim_status = ''claimed''::text)')
    ) AS t(ordem, nome, de, para) ORDER BY ordem
  LOOP
    v_texto := pg_catalog.pg_get_viewdef(r.nome::pg_catalog.regclass);
    IF (length(v_texto) - length(replace(v_texto, r.de, ''))) / length(r.de) <> 1 THEN
      RAISE EXCEPTION '3410: o trecho esperado não está uma vez em %', r.nome USING ERRCODE = '55000';
    END IF;
    -- CREATE OR REPLACE VIEW zera as opções que não forem repetidas
    EXECUTE format('CREATE OR REPLACE VIEW %s %s AS %s', r.nome,
      (SELECT 'WITH (' || array_to_string(c.reloptions, ', ') || ')' FROM pg_catalog.pg_class c
        WHERE c.oid = r.nome::pg_catalog.regclass AND c.reloptions IS NOT NULL),
      replace(v_texto, r.de, r.para));
  END LOOP;
END $troca$;

SELECT private.brizu_invalidar_prontidao();

DO $$
DECLARE
  v_sobrou text;
BEGIN
  SELECT string_agg(x.nome, ', ') INTO v_sobrou FROM (
      SELECT p.oid::regprocedure::text AS nome
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f'
         AND p.prosrc ~ 'plan_status\s*(=|<>|!=|IS DISTINCT FROM|IS NOT DISTINCT FROM)\s*''active'''
      UNION ALL
      SELECT c.oid::regclass::text
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'dz23_public_projection') AND c.relkind IN ('v', 'm')
         AND pg_catalog.pg_get_viewdef(c.oid) ~ 'plan_status = ''active'''
    ) AS x
   -- shop_ready_for_bookings: só escolhe o motivo que a dona lê; quem decide é a regra do plano, na mesma linha
   WHERE x.nome <> 'public.shop_ready_for_bookings(uuid)';
  IF v_sobrou IS NOT NULL THEN
    RAISE EXCEPTION '3410: ainda decide por plan_status = active: %', v_sobrou;
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
