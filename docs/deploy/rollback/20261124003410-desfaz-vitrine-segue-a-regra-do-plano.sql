-- Desfaz a 20261124003410: a vitrine e a reserva online voltam a exigir plan_status = 'active', e quem está em atraso dentro
-- do período pago volta a sumir da busca. Não mexe em nenhum dado. Serve com qualquer versão do app.
-- Vale enquanto nada depois da 3410 recriar estas funções e visões. Se um trecho não estiver exatamente como ela deixou, para
-- com erro e desfaz tudo: nada fica pela metade. CREATE OR REPLACE mantém dono e permissões.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path TO '';

DO $troca$
DECLARE
  r record;
  v_texto text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.dz23_shop_ready_for_booking(uuid)', E'        AND public_shop.marketplace_visible = true\n',
       E'        AND public_shop.marketplace_visible = true\n        AND public_shop.plan_status = ''active''\n'),
      ('public.shop_ready_for_bookings(uuid)', E'  IF v_plan_status <> ''active'' AND NOT private.brizu_recurso_liberado(_shop_id, ''link_agendamento'') THEN\n',
       E'  IF v_plan_status <> ''active'' THEN\n'),
      ('private.shop_is_bookable(uuid)', E'       AND s.marketplace_visible = true\n',
       E'       AND s.marketplace_visible = true\n       AND s.plan_status = ''active''\n'),
      ('private.storage_asset_is_public(text)', E'       AND s.marketplace_visible = true\n',
       E'       AND s.marketplace_visible = true\n       AND s.plan_status = ''active''\n'),
      ('public.book_appointment_safe(uuid, uuid, uuid, uuid, timestamptz, timestamptz, numeric, text)', E'marketplace_visible = true AND private.brizu_recurso_liberado(id, ''link_agendamento'')\n',
       E'marketplace_visible = true AND plan_status = ''active''\n'),
      ('public.dz23_validate_public_booking(uuid, uuid, uuid, timestamptz, timestamptz)', E'    AND sh.bookings_enabled = true\n',
       E'    AND sh.plan_status = ''active''\n    AND sh.bookings_enabled = true\n'),
      ('public.list_public_booking_professionals(uuid, uuid)', E'    AND (SELECT private.brizu_recurso_liberado(_shop_id, ''link_agendamento''))\n',
       E'    AND sh.plan_status = ''active''\n'),
      ('public.list_public_booking_prices(uuid)', E'    AND (SELECT private.brizu_recurso_liberado(_shop_id, ''link_agendamento''))\n',
       E'    AND sh.plan_status = ''active''\n'),
      ('public.resolve_public_booking_window(uuid, uuid, date, time)', E'    AND (SELECT private.brizu_recurso_liberado(_shop_id, ''link_agendamento''))\n',
       E'    AND sh.plan_status = ''active''\n'),
      ('public.list_public_booking_team(uuid)', E'    AND sh.bookings_enabled = true\n',
       E'    AND sh.plan_status = ''active''\n    AND sh.bookings_enabled = true\n'),
      ('public.brizu_catalogo_atende_no_dia(uuid, date, text)', E'       AND s.bookings_enabled = true\n',
       E'       AND s.bookings_enabled = true\n       AND (s.plan_status = ''active'' OR s.claim_status = ''claimed'')\n'),
      ('public.complete_beauty_onboarding(uuid)', E'     OR NOT coalesce(_shop.bookings_enabled, false)\n',
       E'     OR _shop.plan_status IS DISTINCT FROM ''active''\n     OR NOT coalesce(_shop.bookings_enabled, false)\n')
    ) AS t(nome, de, para)
  LOOP
    v_texto := pg_catalog.pg_get_functiondef(r.nome::pg_catalog.regprocedure);
    IF (length(v_texto) - length(replace(v_texto, r.de, ''))) / length(r.de) <> 1 THEN
      RAISE EXCEPTION '3410: o trecho esperado não está uma vez em %', r.nome USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(v_texto, r.de, r.para);
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
      (1, 'dz23_public_projection.marketplace_shops', '(shop.marketplace_visible = true) AND',
       '(shop.marketplace_visible = true) AND (shop.plan_status = ''active''::text) AND'),
      (2, 'dz23_public_projection.barber_catalog_profiles', '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND',
       '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = ''active''::text) AND'),
      (3, 'dz23_public_projection.marketplace_shop_stats', 'private.brizu_atende_online(shop.id)',
       '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)'),
      (4, 'dz23_public_projection.public_professionals', 'private.brizu_atende_online(shop.id)',
       '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)'),
      (5, 'dz23_public_projection.public_services', 'private.brizu_atende_online(shop.id)',
       '(shop.plan_status = ''active''::text) AND public.dz23_shop_ready_for_booking(shop.id)'),
      (6, 'dz23_public_projection.marketplace_top_professionals', 'private.brizu_atende_online(shop.id)',
       '(shop.plan_status = ''active''::text)'),
      (7, 'dz23_public_projection.marketplace_top_services', 'private.brizu_atende_online(shop.id)',
       '(shop.plan_status = ''active''::text)'),
      (8, 'dz23_public_projection.shop_public_kpis', '(marketplace_visible = true)',
       '((marketplace_visible = true) AND (plan_status = ''active''::text))'),
      (9, 'public.barber_catalog_profiles', '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND',
       '(s.bookings_enabled = true) AND (s.marketplace_visible = true) AND (s.plan_status = ''active''::text) AND'),
      (10, 'public.barber_catalog_profiles', '(s.marketplace_visible = true) AND (s.claim_status =',
       '(s.marketplace_visible = true) AND (s.plan_status = ''active''::text) AND (s.claim_status =')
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

DROP FUNCTION private.brizu_atende_online(uuid);
SELECT private.brizu_invalidar_prontidao();
COMMIT;
