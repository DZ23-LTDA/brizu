-- R64, A1 (migração 20261124003331): a API só altera em public.shops as colunas que uma tela grava. A conexão de
-- WhatsApp, a cobrança e as marcas da plataforma são recusadas para a dona, a sócia e a gerência; o servidor grava.
-- Cada pedido roda como a API roda (sessão authenticator, papel e JWT da pessoa), por isso o arquivo vai como
-- supabase_admin (ver scripts/test-db-local.mjs). No fim, a contraprova: com o UPDATE da tabela devolvido, a dona
-- volta a apontar a conexão, então os casos acima reprovariam sem a migração.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.tenta(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n int; v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql;
    GET DIAGNOSTICS n = ROW_COUNT;
    v_ret := 'ok:' || n;
  EXCEPTION WHEN OTHERS THEN
    v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
INSERT INTO ids SELECT n, gen_random_uuid() FROM unnest(ARRAY['dona', 'admin', 'manager', 'loja']) AS n;
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'prova-3331-' || id || '@teste.invalid', now(), now(), now()
    FROM ids WHERE nome <> 'loja';
  SET LOCAL session_replication_role = origin;
END $$;
INSERT INTO public.shops (ramos, id, owner_id, name, slug)
SELECT ARRAY['barbearia'], l.id, d.id, 'Prova 3331', 'prova-3331-' || replace(l.id::text, '-', '')
  FROM ids l, ids d WHERE l.nome = 'loja' AND d.nome = 'dona';
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT l.id, p.id, p.nome::public.member_role FROM ids l, ids p WHERE l.nome = 'loja' AND p.nome IN ('admin', 'manager')
ON CONFLICT DO NOTHING;
-- lista tirada aqui: o papel authenticator não enxerga o esquema public
CREATE TEMP TABLE fechadas ON COMMIT DROP AS
SELECT a.attname AS coluna FROM pg_attribute a
 WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped
   AND a.attname <> ALL (ARRAY[
     'name', 'phone', 'whatsapp', 'logo_url', 'cover_url', 'address', 'city', 'state', 'codigo_ibge', 'zip',
     'latitude', 'longitude', 'cnpj', 'legal_name', 'ramos', 'instagram_url', 'facebook_url', 'tiktok_url',
     'website_url', 'payment_methods', 'amenities', 'branding', 'marketplace_visible',
     'bookings_enabled', 'ai_auto_reply_enabled', 'ai_voice_enabled', 'ai_voice_mode', 'ai_voice_profile']);
GRANT SELECT ON ids, fechadas TO PUBLIC;
GRANT EXECUTE ON FUNCTION pg_temp.confere(text, text, text), pg_temp.tenta(uuid, text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE
  v_loja constant uuid := (SELECT id FROM ids WHERE nome = 'loja');
  v_quem record;
  v_coluna text;
BEGIN
  FOR v_quem IN SELECT nome, id FROM ids WHERE nome <> 'loja' LOOP
    -- toda coluna fora da lista, inclusive a que uma migração futura criar. Sem WHERE e sem ler a coluna: a falta de
    -- SELECT também dá 42501 e esconderia um UPDATE aberto
    FOR v_coluna IN SELECT coluna FROM fechadas LOOP
      PERFORM pg_temp.confere(format('%s altera %s', v_quem.nome, v_coluna),
        pg_temp.tenta(v_quem.id, format('UPDATE public.shops SET %I = DEFAULT', v_coluna)),
        'erro:42501');
    END LOOP;
  END LOOP;

  -- o que as telas gravam continua passando
  PERFORM pg_temp.confere('dona salva Configurações', pg_temp.tenta((SELECT id FROM ids WHERE nome = 'dona'), format(
    $q$UPDATE public.shops SET name = 'Prova salva', phone = '11999990000', whatsapp = '11988887777', cnpj = NULL,
         legal_name = 'Prova LTDA', payment_methods = ARRAY['pix'], ai_voice_enabled = false, latitude = -23.5
       WHERE id = %L$q$, v_loja)), 'ok:1');
  PERFORM pg_temp.confere('sócia salva o contato', pg_temp.tenta((SELECT id FROM ids WHERE nome = 'admin'),
    format($q$UPDATE public.shops SET whatsapp = '11977776666' WHERE id = %L$q$, v_loja)), 'ok:1');
  -- segunda camada: razão social segue só da dona principal
  PERFORM pg_temp.confere('sócia muda a razão social', pg_temp.tenta((SELECT id FROM ids WHERE nome = 'admin'),
    format($q$UPDATE public.shops SET legal_name = 'Outra' WHERE id = %L$q$, v_loja)), 'erro:42501');
END $$;

RESET SESSION AUTHORIZATION;

DO $$
DECLARE v_loja constant uuid := (SELECT id FROM ids WHERE nome = 'loja');
  v_veio text;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  SET LOCAL ROLE service_role;
  UPDATE public.shops SET whatsapp_instance_name = 'dz23_prova3331', whatsapp_status = 'connected' WHERE id = v_loja;
  RESET ROLE;
  PERFORM pg_temp.confere('servidor grava a conexão',
    (SELECT whatsapp_instance_name || '|' || whatsapp_status FROM public.shops WHERE id = v_loja),
    'dz23_prova3331|connected');
  -- o nome da conexão usa só parte do id: dois estabelecimentos nunca ficam com o mesmo nome gravado
  INSERT INTO public.shops (ramos, id, owner_id, name, slug)
  SELECT ARRAY['barbearia'], gen_random_uuid(), id, 'Prova 3331 B', 'prova-3331-b-' || replace(v_loja::text, '-', '') FROM ids WHERE nome = 'dona';
  BEGIN
    UPDATE public.shops SET whatsapp_instance_name = 'dz23_prova3331'
     WHERE slug = 'prova-3331-b-' || replace(v_loja::text, '-', '');
    v_veio := 'ok';
  EXCEPTION WHEN unique_violation THEN
    v_veio := 'recusado';
  END;
  PERFORM pg_temp.confere('segundo estabelecimento com o mesmo nome de conexão', v_veio, 'recusado');
END $$;

-- contraprova: com o UPDATE da tabela de volta, o ataque passa
GRANT UPDATE ON TABLE public.shops TO authenticated;
SET LOCAL SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('contraprova: a dona aponta a conexão', pg_temp.tenta(d.id,
  format($q$UPDATE public.shops SET whatsapp_instance_name = 'plataforma-otp' WHERE id = %L$q$, l.id)), 'ok:1')
  FROM ids d, ids l WHERE d.nome = 'dona' AND l.nome = 'loja';
RESET SESSION AUTHORIZATION;

ROLLBACK;
