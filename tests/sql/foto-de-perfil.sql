-- Prova da migração 20261124002010 (foto de perfil do profissional e do cliente).
--   * buckets: fotos-profissionais público, fotos-clientes privado; 2 MB; só WebP;
--   * gravar direto no Storage é recusado para authenticated (inclusive o dono,
--     na própria pasta) e anon: só a server fn grava, como service role;
--   * a foto do cliente é lida SÓ pelo próprio cliente; NÃO pela equipe de loja
--     onde ele tem agendamento recente, nem por outro usuário, nem por equipe de
--     outra loja, nem por anon;
--   * o usuário não marca a própria foto direto (profiles.foto_*_em): 42501;
--   * página pública: foto_propria do profissional ligado à conta, ao lado da
--     photo_url da gerência (que continua como está: nada é sobrescrito);
--   * fotos_proprias_dos_profissionais: só para quem é da loja.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- Cenário: loja X (dona DX, profissional PX com conta, na vitrine) e loja Y
-- (dona DY). Cliente A tem agendamento na loja X; na loja Y tem só ficha.
-- Usuário O não tem vínculo nenhum.
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000e201', 'dona-x-2010@teste.invalid'),
  ('00000000-0000-4000-8000-00000000e202', 'dona-y-2010@teste.invalid'),
  ('00000000-0000-4000-8000-00000000e203', 'cli-a-2010@teste.invalid'),
  ('00000000-0000-4000-8000-00000000e204', 'outro-2010@teste.invalid'),
  ('00000000-0000-4000-8000-00000000e205', 'prof-x-2010@teste.invalid');
INSERT INTO public.profiles (id, full_name) VALUES
  ('00000000-0000-4000-8000-00000000e201', 'Dona X'),
  ('00000000-0000-4000-8000-00000000e202', 'Dona Y'),
  ('00000000-0000-4000-8000-00000000e203', 'Cliente A'),
  ('00000000-0000-4000-8000-00000000e204', 'Outro'),
  ('00000000-0000-4000-8000-00000000e205', 'Pro X')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, marketplace_visible, plan_status, bookings_enabled, city) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000e210', '00000000-0000-4000-8000-00000000e201', 'Loja X 2010', 'loja-x-2010', 'America/Sao_Paulo', true, 'active', true, 'Prova'),
  (ARRAY['barbearia'], '00000000-0000-4000-8000-00000000e211', '00000000-0000-4000-8000-00000000e202', 'Loja Y 2010', 'loja-y-2010', 'America/Sao_Paulo', false, 'active', true, 'Prova');
INSERT INTO public.professionals (id, shop_id, name, active, user_id, photo_url) VALUES
  ('00000000-0000-4000-8000-00000000e220', '00000000-0000-4000-8000-00000000e210', 'Pro X 2010', true,
   '00000000-0000-4000-8000-00000000e205', 'https://exemplo.invalid/foto-da-gerencia.jpg');
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible) VALUES
  ('00000000-0000-4000-8000-00000000e230', '00000000-0000-4000-8000-00000000e210', 'Corte X 2010', 50, 30, true, true);
INSERT INTO public.professional_services (shop_id, professional_id, service_id) VALUES
  ('00000000-0000-4000-8000-00000000e210', '00000000-0000-4000-8000-00000000e220', '00000000-0000-4000-8000-00000000e230');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-00000000e210', '00000000-0000-4000-8000-00000000e205', 'professional');
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  ('00000000-0000-4000-8000-00000000e240', '00000000-0000-4000-8000-00000000e210', 'Cliente A em X', '11900002010', '00000000-0000-4000-8000-00000000e203'),
  ('00000000-0000-4000-8000-00000000e241', '00000000-0000-4000-8000-00000000e211', 'Cliente A em Y', '11900002011', '00000000-0000-4000-8000-00000000e203');
INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, price) VALUES
  ('00000000-0000-4000-8000-00000000e210', '00000000-0000-4000-8000-00000000e240', '00000000-0000-4000-8000-00000000e220',
   '00000000-0000-4000-8000-00000000e230', now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed', 50);
-- a foto do cliente A e a do profissional PX, como a server fn grava
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
  -- nomes opacos: cliente na pasta da conta; profissional na pasta PÚBLICA
  -- aleatória da conta (profiles.foto_pasta_publica), nunca no id da ficha
  ('fotos-clientes', '00000000-0000-4000-8000-00000000e203/0123456789abcdef0123456789abcdef.webp', NULL),
  ('fotos-profissionais', '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp', NULL);
UPDATE public.profiles SET foto_cliente_em = now(), foto_cliente_caminho = '00000000-0000-4000-8000-00000000e203/0123456789abcdef0123456789abcdef.webp'
 WHERE id = '00000000-0000-4000-8000-00000000e203';
UPDATE public.profiles SET foto_pasta_publica = '5a5a5a5a-0000-4000-8000-00000000e2f0', foto_profissional_em = now(), foto_profissional_caminho = '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp'
 WHERE id = '00000000-0000-4000-8000-00000000e205';
SET LOCAL session_replication_role = origin;

-- Leitura da foto do cliente A pelo usuário logado (ignora o resto do bucket)
CREATE FUNCTION pg_temp.ve_foto_de_a() RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM storage.objects
     WHERE bucket_id = 'fotos-clientes'
       AND name = '00000000-0000-4000-8000-00000000e203/0123456789abcdef0123456789abcdef.webp'
  )
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ve_foto_de_a() TO authenticated, anon;

-- Gravar direto: devolve o SQLSTATE (ou 'ok' se passar, o que é falha)
CREATE FUNCTION pg_temp.tenta_gravar(_bucket text, _nome text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage.objects (bucket_id, name) VALUES (_bucket, _nome);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.tenta_gravar(text, text) TO authenticated, anon;

-- 1) buckets (como postgres)
DO $$
BEGIN
  IF (SELECT public FROM storage.buckets WHERE id = 'fotos-profissionais') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'fotos-profissionais tem de ser público';
  END IF;
  IF (SELECT public FROM storage.buckets WHERE id = 'fotos-clientes') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fotos-clientes tem de ser privado';
  END IF;
  IF EXISTS (
    SELECT 1 FROM storage.buckets
     WHERE id IN ('fotos-profissionais', 'fotos-clientes')
       AND (file_size_limit IS DISTINCT FROM 2097152 OR allowed_mime_types IS DISTINCT FROM ARRAY['image/webp'])
  ) THEN
    RAISE EXCEPTION 'os buckets de foto têm de ter 2 MB e só image/webp';
  END IF;
  -- nenhuma política PERMISSIVA de escrita nos dois buckets
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'storage' AND tablename = 'objects'
       AND permissive = 'PERMISSIVE'
       AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
       AND (coalesce(qual, '') || coalesce(with_check, '')) ~ 'fotos-(profissionais|clientes)'
  ) THEN
    RAISE EXCEPTION 'há política de escrita num bucket de foto';
  END IF;
  -- e as RESTRICTIVE da migração (item 4b) estão lá
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'storage' AND tablename = 'objects'
         AND permissive = 'RESTRICTIVE'
         AND policyname IN ('Fotos de perfil: ninguém grava direto (insert)',
                            'Fotos de perfil: ninguém grava direto (update)',
                            'Fotos de perfil: ninguém apaga direto',
                            'Foto de cliente: só o dono lê (restritiva)',
                            'Foto de cliente: anônimo nunca lê')) <> 5 THEN
    RAISE EXCEPTION 'faltam as políticas RESTRICTIVE dos buckets de foto';
  END IF;
  -- e nenhuma delas vale sem RLS ligado na tabela (a migração já falha sem ele)
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass) THEN
    RAISE EXCEPTION 'storage.objects está com RLS desligado';
  END IF;
END $$;

-- 2) o próprio cliente A: lê a foto dele, mas não grava direto nem na pasta dele
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e203","role":"authenticated"}', true);
DO $$
BEGIN
  IF NOT pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'o cliente A tem de ler a própria foto';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', '00000000-0000-4000-8000-00000000e203/foto2.webp') = 'ok' THEN
    RAISE EXCEPTION 'o dono gravou direto em fotos-clientes';
  END IF;
  IF pg_temp.tenta_gravar('fotos-profissionais', '00000000-0000-4000-8000-00000000e203/foto.webp') = 'ok' THEN
    RAISE EXCEPTION 'o dono gravou direto em fotos-profissionais';
  END IF;
  -- e não marca a própria foto sem passar pela server fn
  BEGIN
    -- (now() é o mesmo instante da transação: anular é uma mudança real)
    UPDATE public.profiles SET foto_cliente_em = NULL WHERE id = auth.uid();
    RAISE EXCEPTION 'o usuário mexeu na própria foto direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- nem aponta o caminho para outro arquivo (de outra pessoa, por exemplo)
  BEGIN
    UPDATE public.profiles SET foto_cliente_caminho = '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp' WHERE id = auth.uid();
    RAISE EXCEPTION 'o usuário trocou o caminho da própria foto direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- mas o resto do perfil continua editável
  UPDATE public.profiles SET full_name = 'Cliente A editada' WHERE id = auth.uid();
END $$;
RESET ROLE;

-- 3) o outro usuário (sem vínculo): não lê, não grava, nem na pasta de A.
--    Ele ainda não tem linha em profiles: a política deixa criar a própria, mas
--    nunca já marcada com foto (o gatilho vale no INSERT também).
DELETE FROM public.profiles WHERE id = '00000000-0000-4000-8000-00000000e204';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e204","role":"authenticated"}', true);
DO $$
BEGIN
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'outro usuário leu a foto do cliente A';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', '00000000-0000-4000-8000-00000000e203/foto.webp') = 'ok'
     OR pg_temp.tenta_gravar('fotos-clientes', '00000000-0000-4000-8000-00000000e204/foto.webp') = 'ok' THEN
    RAISE EXCEPTION 'outro usuário gravou em fotos-clientes';
  END IF;
  IF (SELECT count(*) FROM public.fotos_proprias_dos_profissionais('00000000-0000-4000-8000-00000000e210')) <> 0 THEN
    RAISE EXCEPTION 'outro usuário viu as fotos próprias da equipe da loja X';
  END IF;
  -- criar a própria linha já marcada: recusado (as duas colunas)
  BEGIN
    INSERT INTO public.profiles (id, foto_cliente_em) VALUES (auth.uid(), now());
    RAISE EXCEPTION 'o usuário criou a própria linha com foto de cliente marcada';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles (id, foto_profissional_em) VALUES (auth.uid(), now());
    RAISE EXCEPTION 'o usuário criou a própria linha com foto de profissional marcada';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles (id, foto_profissional_caminho) VALUES (auth.uid(), '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp');
    RAISE EXCEPTION 'o usuário criou a própria linha apontando para uma foto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- criar a linha de OUTRO usuário: recusado pela política
  BEGIN
    INSERT INTO public.profiles (id) VALUES ('00000000-0000-4000-8000-00000000e299');
    RAISE EXCEPTION 'o usuário criou a linha de outro';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- a própria linha sem foto continua permitida
  INSERT INTO public.profiles (id, full_name) VALUES (auth.uid(), 'Outro de novo');
END $$;
RESET ROLE;

-- 4) equipe da loja X (dona e profissional), onde A tem agendamento recente
--    (confirmado, amanhã): NÃO lê. A foto do cliente é só dele: o vínculo
--    ficha-conta pode ser forjado com o e-mail da vítima (decisão 2026-12-07).
SET LOCAL session_replication_role = replica;
UPDATE public.appointments
   SET status = 'confirmed', starts_at = now() + interval '1 day', ends_at = now() + interval '1 day 30 minutes'
 WHERE client_id = '00000000-0000-4000-8000-00000000e240';
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e201","role":"authenticated"}', true);
DO $$
BEGIN
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'a dona da loja X (A tem agendamento recente) NÃO pode ler a foto de A';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', '00000000-0000-4000-8000-00000000e203/foto.webp') = 'ok' THEN
    RAISE EXCEPTION 'a dona da loja X gravou na pasta do cliente A';
  END IF;
  IF (SELECT foto_propria FROM public.fotos_proprias_dos_profissionais('00000000-0000-4000-8000-00000000e210')
       WHERE professional_id = '00000000-0000-4000-8000-00000000e220') IS DISTINCT FROM '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp' THEN
    RAISE EXCEPTION 'a dona da loja X devia ver a foto própria do profissional';
  END IF;
END $$;

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e205","role":"authenticated"}', true);
DO $$
BEGIN
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'o profissional da loja X NÃO pode ler a foto de A';
  END IF;
  -- o agendamento de A na loja X existe (o NÃO acima não é por falta dele)
  IF NOT EXISTS (SELECT 1 FROM public.appointments
                  WHERE client_id = '00000000-0000-4000-8000-00000000e240'
                    AND status = 'confirmed' AND starts_at > now()) THEN
    RAISE EXCEPTION 'faltou o agendamento recente de A na loja X';
  END IF;
END $$;
RESET ROLE;

-- 5) dona da loja Y: A tem só ficha lá, sem agendamento: não lê
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e202","role":"authenticated"}', true);
DO $$
BEGIN
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'a dona da loja Y (sem agendamento de A) leu a foto de A';
  END IF;
  IF (SELECT count(*) FROM public.fotos_proprias_dos_profissionais('00000000-0000-4000-8000-00000000e210')) <> 0 THEN
    RAISE EXCEPTION 'a dona da loja Y viu as fotos próprias da equipe da loja X';
  END IF;
END $$;
RESET ROLE;

-- 6) anon: não lê, não grava, não chama a função da equipe
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
BEGIN
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'anon leu a foto do cliente A';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', 'qualquer/foto.webp') = 'ok'
     OR pg_temp.tenta_gravar('fotos-profissionais', 'qualquer/foto.webp') = 'ok' THEN
    RAISE EXCEPTION 'anon gravou num bucket de foto';
  END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.fotos_proprias_dos_profissionais(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon não pode chamar fotos_proprias_dos_profissionais';
  END IF;
END $$;

-- 6b) defesa em profundidade: com políticas PERMISSIVAS amplas em
--     storage.objects (como as de um template ou do painel), as RESTRICTIVE da
--     migração seguram. Controle: as amplas liberam de fato um outro bucket, o
--     que mostra que a recusa nos buckets de foto não é por outro motivo.
INSERT INTO storage.buckets (id, name, public) VALUES ('prova-2010-amplo', 'prova-2010-amplo', false);
CREATE POLICY "prova 2010: leitura ampla" ON storage.objects
  FOR SELECT TO authenticated, anon USING (true);
CREATE POLICY "prova 2010: escrita ampla" ON storage.objects
  FOR ALL TO authenticated, anon USING (true) WITH CHECK (true);
CREATE FUNCTION pg_temp.mexe_nas_fotos() RETURNS text LANGUAGE plpgsql AS $$
DECLARE n integer; total integer := 0;
BEGIN
  -- O gatilho protect_delete do Storage recusa todo DELETE direto, mas qualquer
  -- sessão pode desligá-lo por esta configuração: ele não é barreira. Desligado
  -- aqui, quem segura o DELETE tem de ser a política RESTRICTIVE da migração.
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  UPDATE storage.objects SET name = name || '.x'
   WHERE bucket_id IN ('fotos-clientes', 'fotos-profissionais');
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM storage.objects WHERE bucket_id IN ('fotos-clientes', 'fotos-profissionais');
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total::text;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.mexe_nas_fotos() TO authenticated, anon;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e204","role":"authenticated"}', true);
DO $$
DECLARE r text;
BEGIN
  IF pg_temp.tenta_gravar('prova-2010-amplo', 'controle/ok.webp') <> 'ok' THEN
    RAISE EXCEPTION 'controle: a política ampla devia liberar o outro bucket';
  END IF;
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'com política ampla, outro usuário leu a foto do cliente A';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', '00000000-0000-4000-8000-00000000e204/amplo.webp') = 'ok'
     OR pg_temp.tenta_gravar('fotos-profissionais', '00000000-0000-4000-8000-00000000e204/amplo.webp') = 'ok' THEN
    RAISE EXCEPTION 'com política ampla, authenticated gravou num bucket de foto';
  END IF;
  r := pg_temp.mexe_nas_fotos();
  IF r <> '0' THEN
    RAISE EXCEPTION 'com política ampla, authenticated alterou ou apagou fotos (%)', r;
  END IF;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e203","role":"authenticated"}', true);
DO $$
BEGIN
  IF NOT pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'com política ampla, o cliente A devia continuar lendo a própria foto';
  END IF;
END $$;
RESET ROLE;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
DECLARE r text;
BEGIN
  IF pg_temp.tenta_gravar('prova-2010-amplo', 'controle/anon.webp') <> 'ok' THEN
    RAISE EXCEPTION 'controle: a política ampla devia liberar o outro bucket para anon';
  END IF;
  IF pg_temp.ve_foto_de_a() THEN
    RAISE EXCEPTION 'com política ampla, anon leu a foto do cliente A';
  END IF;
  IF pg_temp.tenta_gravar('fotos-clientes', 'qualquer/amplo.webp') = 'ok'
     OR pg_temp.tenta_gravar('fotos-profissionais', 'qualquer/amplo.webp') = 'ok' THEN
    RAISE EXCEPTION 'com política ampla, anon gravou num bucket de foto';
  END IF;
  r := pg_temp.mexe_nas_fotos();
  IF r <> '0' THEN
    RAISE EXCEPTION 'com política ampla, anon alterou ou apagou fotos (%)', r;
  END IF;
END $$;
RESET ROLE;

DROP POLICY "prova 2010: leitura ampla" ON storage.objects;
DROP POLICY "prova 2010: escrita ampla" ON storage.objects;
-- (o bucket de controle some no ROLLBACK do fim)
DO $$
BEGIN
  IF (SELECT count(*) FROM storage.objects
       WHERE bucket_id IN ('fotos-clientes', 'fotos-profissionais')
         AND name IN ('00000000-0000-4000-8000-00000000e203/0123456789abcdef0123456789abcdef.webp',
                      '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp')) <> 2 THEN
    RAISE EXCEPTION 'as fotos de prova deviam continuar intactas depois do 6b';
  END IF;
END $$;

-- 7) página pública: foto própria ao lado da da gerência (nada sobrescrito).
--    A loja de prova não está "pronta para agendar" (dz23_shop_ready_for_booking
--    pede horários etc.): usa um profissional que JÁ aparece na página pública
--    do banco local e o liga, nesta transação, à conta de PX com foto própria.
CREATE TEMP TABLE prova_publico AS
  SELECT pp.id, pro.shop_id, pro.name
    FROM public.public_professionals pp
    JOIN public.professionals pro ON pro.id = pp.id
   ORDER BY pp.id LIMIT 1;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM prova_publico) THEN
    RAISE EXCEPTION 'cenário inválido: nenhum profissional na página pública do banco local';
  END IF;
END $$;
SET LOCAL session_replication_role = replica;
UPDATE public.professionals
   SET user_id = '00000000-0000-4000-8000-00000000e205',
       photo_url = 'https://exemplo.invalid/foto-da-gerencia.jpg'
 WHERE id = (SELECT id FROM prova_publico);
SET LOCAL session_replication_role = origin;
GRANT SELECT ON prova_publico TO anon;
SET LOCAL ROLE anon;
DO $$
DECLARE r record;
BEGIN
  SELECT photo_url, foto_propria INTO r FROM public.public_professionals
   WHERE id = (SELECT id FROM prova_publico);
  IF r.foto_propria IS DISTINCT FROM '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp' THEN
    RAISE EXCEPTION 'foto_propria devia ser o caminho da foto do profissional; veio %', r.foto_propria;
  END IF;
  IF r.photo_url IS DISTINCT FROM 'https://exemplo.invalid/foto-da-gerencia.jpg' THEN
    RAISE EXCEPTION 'a foto da gerência não pode mudar; veio %', r.photo_url;
  END IF;
  -- a página /<slug> lê os profissionais da projeção do catálogo
  IF NOT EXISTS (
    SELECT 1
      FROM public.barber_catalog_profiles_scoped c,
           jsonb_array_elements(c.professionals) pro
     WHERE c.shop_id = (SELECT shop_id FROM prova_publico)
       AND pro ->> 'name' = (SELECT name FROM prova_publico)
       AND pro ->> 'foto_propria' = '5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp'
       AND pro ->> 'photo_url' = 'https://exemplo.invalid/foto-da-gerencia.jpg'
  ) THEN
    RAISE EXCEPTION 'a projeção do catálogo devia trazer foto_propria ao lado da foto da gerência';
  END IF;
END $$;
RESET ROLE;

-- 8) sem foto própria: foto_propria nula (vale a da gerência)
SET LOCAL session_replication_role = replica;
UPDATE public.profiles SET foto_profissional_em = NULL, foto_profissional_caminho = NULL
 WHERE id = '00000000-0000-4000-8000-00000000e205';
SET LOCAL session_replication_role = origin;
DO $$
BEGIN
  IF (SELECT foto_propria FROM public.public_professionals WHERE id = (SELECT id FROM prova_publico)) IS NOT NULL THEN
    RAISE EXCEPTION 'sem foto própria, foto_propria tem de ser nula';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.barber_catalog_profiles_scoped c,
           jsonb_array_elements(c.professionals) pro
     WHERE c.shop_id = (SELECT shop_id FROM prova_publico)
       AND pro ->> 'foto_propria' IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'sem foto própria, o catálogo não pode trazer foto_propria';
  END IF;
END $$;

-- 9) exclusão de conta, decisão C: a conferência (_so_conferir) usa as mesmas
--    regras e não apaga nada (conta, pedido e auditoria intactos)
INSERT INTO public.account_deletion_requests (id, user_id, email, tipo) VALUES
  ('00000000-0000-4000-8000-00000000e2a1', '00000000-0000-4000-8000-00000000e203', NULL, 'imediata'),
  ('00000000-0000-4000-8000-00000000e2a2', '00000000-0000-4000-8000-00000000e201', NULL, 'pendente');
DO $$
DECLARE
  _auditoria bigint := (SELECT count(*) FROM public.platform_audit_log);
  _real text;
BEGIN
  IF public.excluir_conta_de_cliente('00000000-0000-4000-8000-00000000e203', '00000000-0000-4000-8000-00000000e2a1', true) <> 'livre' THEN
    RAISE EXCEPTION 'cliente sem vínculo devia sair livre na conferência';
  END IF;
  IF public.excluir_conta_de_cliente('00000000-0000-4000-8000-00000000e201', '00000000-0000-4000-8000-00000000e2a2', true) <> 'vinculo' THEN
    RAISE EXCEPTION 'dona de loja devia dar vinculo na conferência';
  END IF;
  IF public.concluir_pedido_de_exclusao('00000000-0000-4000-8000-00000000e2a2', '00000000-0000-4000-8000-00000000e201', NULL, true) <> 'loja' THEN
    RAISE EXCEPTION 'dona de loja devia dar loja na conferência da plataforma';
  END IF;
  IF public.concluir_pedido_de_exclusao('00000000-0000-4000-8000-00000000e2a1', '00000000-0000-4000-8000-00000000e201', NULL, true) <> 'livre' THEN
    RAISE EXCEPTION 'cliente sem impedimento devia sair livre na conferência da plataforma';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000e203')
     OR EXISTS (SELECT 1 FROM public.account_deletion_requests
                 WHERE id IN ('00000000-0000-4000-8000-00000000e2a1', '00000000-0000-4000-8000-00000000e2a2')
                   AND status <> 'pendente')
     OR (SELECT count(*) FROM public.platform_audit_log) <> _auditoria THEN
    RAISE EXCEPTION 'a conferência apagou, fechou ou auditou algo';
  END IF;
  -- sem o parâmetro, segue apagando como antes (resultado guardado antes de
  -- conferir: o OR não garante a ordem de avaliação)
  _real := public.excluir_conta_de_cliente('00000000-0000-4000-8000-00000000e203', '00000000-0000-4000-8000-00000000e2a1');
  IF _real <> 'excluida'
     OR EXISTS (SELECT 1 FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000e203') THEN
    RAISE EXCEPTION 'a exclusão real devia apagar a conta';
  END IF;
END $$;

-- 10) reserva das fotos: uma troca de cada vez, por usuário
DO $$
DECLARE _a uuid; _b uuid; _c uuid;
BEGIN
  _a := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  _b := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  IF _a IS NULL OR _b IS NOT NULL THEN
    RAISE EXCEPTION 'a segunda reserva tinha de ser recusada (a=%, b=%)', _a, _b;
  END IF;
  -- outro usuário reserva as dele normalmente
  IF public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e201') IS NULL THEN
    RAISE EXCEPTION 'a reserva de um usuário travou a de outro';
  END IF;
  -- liberar com token errado não solta
  PERFORM public.liberar_foto_de_perfil('00000000-0000-4000-8000-00000000e205', gen_random_uuid());
  IF public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205') IS NOT NULL THEN
    RAISE EXCEPTION 'token errado soltou a reserva';
  END IF;
  PERFORM public.liberar_foto_de_perfil('00000000-0000-4000-8000-00000000e205', _a);
  _c := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  IF _c IS NULL THEN
    RAISE EXCEPTION 'depois de liberar, a reserva tinha de voltar a valer';
  END IF;
  -- reserva vencida (processo que morreu) não trava para sempre
  UPDATE public.profiles SET foto_reserva_ate = clock_timestamp() - interval '1 second'
   WHERE id = '00000000-0000-4000-8000-00000000e205';
  IF public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205') IS NULL THEN
    RAISE EXCEPTION 'reserva vencida devia poder ser tomada';
  END IF;
  -- conta inexistente: a reserva falha (chave estrangeira)
  BEGIN
    PERFORM public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e2ff');
    RAISE EXCEPTION 'reservou para conta que não existe';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- pasta pública: criada na primeira reserva e estável depois
  IF (SELECT foto_pasta_publica FROM public.profiles WHERE id = '00000000-0000-4000-8000-00000000e205') IS NULL THEN
    RAISE EXCEPTION 'a reserva devia criar a pasta pública da conta';
  END IF;
  -- marca só com a reserva válida: token certo grava; errado, não
  _a := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e201');
  IF _a IS NOT NULL THEN
    RAISE EXCEPTION 'a reserva de e201 ainda estava de pé';
  END IF;
  UPDATE public.profiles SET foto_reserva = NULL, foto_reserva_ate = NULL
   WHERE id = '00000000-0000-4000-8000-00000000e201';
  _a := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e201');
  IF NOT public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _a, 'cliente', now(),
         '00000000-0000-4000-8000-00000000e201/abababababababababababababababab.webp') THEN
    RAISE EXCEPTION 'marca com a reserva válida devia gravar';
  END IF;
  IF public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', gen_random_uuid(), 'cliente', NULL, NULL) THEN
    RAISE EXCEPTION 'marca com token errado gravou';
  END IF;
  -- reserva vencida: a operação lenta perdeu a vez e não grava (nem prorroga)
  UPDATE public.profiles SET foto_reserva_ate = clock_timestamp() - interval '1 second'
   WHERE id = '00000000-0000-4000-8000-00000000e201';
  IF public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _a, 'cliente', NULL, NULL)
     OR public.prorrogar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _a) THEN
    RAISE EXCEPTION 'reserva vencida ainda gravou ou prorrogou';
  END IF;
  IF (SELECT foto_cliente_caminho FROM public.profiles WHERE id = '00000000-0000-4000-8000-00000000e201')
     IS DISTINCT FROM '00000000-0000-4000-8000-00000000e201/abababababababababababababababab.webp' THEN
    RAISE EXCEPTION 'a marca mudou sem reserva válida';
  END IF;
  -- outra operação tomou a reserva vencida: a antiga continua sem gravar
  _b := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e201');
  IF _b IS NULL OR public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _a, 'cliente', NULL, NULL) THEN
    RAISE EXCEPTION 'depois de outra tomar a reserva, a antiga não pode gravar';
  END IF;
  IF NOT public.prorrogar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _b) THEN
    RAISE EXCEPTION 'a dona atual devia conseguir prorrogar';
  END IF;
  BEGIN
    PERFORM public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e201', _b, 'ambas', now(), NULL);
    RAISE EXCEPTION 'ambas só serve para limpar';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF has_function_privilege('authenticated', 'public.marcar_foto_de_perfil(uuid,uuid,text,timestamptz,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.marcar_foto_de_perfil(uuid,uuid,text,timestamptz,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.prorrogar_foto_de_perfil(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.prorrogar_foto_de_perfil(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'marca e prorrogação só para o servidor';
  END IF;
  IF has_function_privilege('authenticated', 'public.reservar_foto_de_perfil(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.reservar_foto_de_perfil(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.liberar_foto_de_perfil(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.liberar_foto_de_perfil(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'reserva das fotos só para o servidor';
  END IF;
END $$;

-- 11) limpeza das fotos DEPOIS da conta excluída (itens 10 e 11 da migração)
DO $$
DECLARE _baixou boolean;
BEGIN
  -- o gatilho em auth.users registrou sozinho a limpeza da conta e203, apagada
  -- no item 9 pela função do banco (que não chama o registro)
  IF NOT EXISTS (
    SELECT 1 FROM private.limpeza_de_fotos_pendente
     WHERE user_id = '00000000-0000-4000-8000-00000000e203'
       AND '00000000-0000-4000-8000-00000000e203/0123456789abcdef0123456789abcdef.webp' = ANY (caminhos)
  ) THEN
    RAISE EXCEPTION 'apagar a conta por qualquer caminho tem de registrar a limpeza das fotos';
  END IF;
  UPDATE public.profiles
     SET foto_pasta_publica = '00000000-0000-4000-8000-00000000e2b1',
         foto_profissional_caminho = '00000000-0000-4000-8000-00000000e2b1/cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd.webp',
         foto_cliente_caminho = '00000000-0000-4000-8000-00000000e204/efefefefefefefefefefefefefefefef.webp'
   WHERE id = '00000000-0000-4000-8000-00000000e204';
  PERFORM public.registrar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204');
  -- registrar de novo é idempotente (uma linha só)
  PERFORM public.registrar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204');
  IF (SELECT count(*) FROM private.limpeza_de_fotos_pendente
       WHERE user_id = '00000000-0000-4000-8000-00000000e204') <> 1
     OR (SELECT pasta_publica FROM private.limpeza_de_fotos_pendente
          WHERE user_id = '00000000-0000-4000-8000-00000000e204') <> '00000000-0000-4000-8000-00000000e2b1'
     OR (SELECT cardinality(caminhos) FROM private.limpeza_de_fotos_pendente
          WHERE user_id = '00000000-0000-4000-8000-00000000e204') <> 2 THEN
    RAISE EXCEPTION 'o registro devia guardar a pasta pública e os dois caminhos, uma vez só';
  END IF;
  -- conta viva: não aparece para limpar, e baixa "feita" não vale
  IF EXISTS (SELECT 1 FROM public.limpezas_de_fotos_pendentes() WHERE user_id = '00000000-0000-4000-8000-00000000e204')
     OR public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204', true) THEN
    RAISE EXCEPTION 'conta viva não pode ter as fotos apagadas pela limpeza';
  END IF;
  -- conta apagada: o registro sobrevive (sem FK), aparece para limpar, e a baixa "cancelada" não vale
  DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000e204';
  IF NOT EXISTS (SELECT 1 FROM public.limpezas_de_fotos_pendentes()
                  WHERE user_id = '00000000-0000-4000-8000-00000000e204'
                    AND pasta_publica = '00000000-0000-4000-8000-00000000e2b1')
     OR public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204', false) THEN
    RAISE EXCEPTION 'conta apagada devia aparecer para limpar (e não ser cancelada)';
  END IF;
  PERFORM public.falhou_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204');
  IF (SELECT tentativas FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e204') <> 1 THEN
    RAISE EXCEPTION 'a tentativa que falhou devia ser contada';
  END IF;
  -- (resultado guardado antes de conferir: o OR não garante a ordem)
  _baixou := public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e204', true);
  IF NOT _baixou
     OR EXISTS (SELECT 1 FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e204') THEN
    RAISE EXCEPTION 'a baixa da limpeza feita devia tirar o registro';
  END IF;
  -- fila: a pendência que já falhou muitas vezes não passa na frente da nova
  INSERT INTO private.limpeza_de_fotos_pendente (user_id, registrada_em, tentativas) VALUES
    ('00000000-0000-4000-8000-00000000e2d1', now() - interval '3 days', 40),
    ('00000000-0000-4000-8000-00000000e2d2', now(), 0);
  -- (a ordem relativa das duas: a fila tem outras pendências desta prova)
  IF (SELECT l.user_id
        FROM public.limpezas_de_fotos_pendentes(500) WITH ORDINALITY
               AS l(user_id, pasta_publica, caminhos, registrada_em, tentativas, n)
       WHERE l.user_id IN ('00000000-0000-4000-8000-00000000e2d1', '00000000-0000-4000-8000-00000000e2d2')
       ORDER BY l.n LIMIT 1) <> '00000000-0000-4000-8000-00000000e2d2' THEN
    RAISE EXCEPTION 'a pendência nova tinha de vir antes da que falha sempre';
  END IF;
  -- a conta alvo sai mesmo com mais de 50 pendências na frente (filtro antes do limite)
  INSERT INTO private.limpeza_de_fotos_pendente (user_id, registrada_em, tentativas)
  SELECT gen_random_uuid(), now() - interval '10 days', 0 FROM generate_series(1, 60);
  IF NOT EXISTS (SELECT 1 FROM public.limpezas_de_fotos_pendentes(50, '00000000-0000-4000-8000-00000000e2d1'))
     OR (SELECT count(*) FROM public.limpezas_de_fotos_pendentes(50, '00000000-0000-4000-8000-00000000e2d1')) <> 1 THEN
    RAISE EXCEPTION 'a limpeza da conta alvo não pode ficar de fora do lote';
  END IF;
  -- baixa idempotente: registro já ausente, conta já apagada = sucesso
  IF NOT public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e2d3', true) THEN
    RAISE EXCEPTION 'baixa de registro já ausente tinha de ser sucesso';
  END IF;
  -- conta mantida: cancelar tira o registro sem nada apagado
  PERFORM public.registrar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205');
  IF NOT public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205', false) THEN
    RAISE EXCEPTION 'conta mantida devia poder cancelar a limpeza';
  END IF;
  IF has_function_privilege('authenticated', 'public.registrar_limpeza_de_fotos(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.registrar_limpeza_de_fotos(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.limpezas_de_fotos_pendentes(integer,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.limpezas_de_fotos_pendentes(integer,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.baixar_limpeza_de_fotos(uuid,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.baixar_limpeza_de_fotos(uuid,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.falhou_limpeza_de_fotos(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.limpeza_de_fotos_pendente', 'SELECT')
     OR has_table_privilege('anon', 'private.limpeza_de_fotos_pendente', 'SELECT') THEN
    RAISE EXCEPTION 'a limpeza das fotos é só do servidor';
  END IF;
END $$;

-- 11a) o gatilho só registra quando há o que apagar: conta que nunca enviou
--      foto (sem pasta pública nem caminho) sai sem pendência; com pasta, fica.
RESET ROLE;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000e2a1', 'sem-foto-2010@teste.invalid'),
  ('00000000-0000-4000-8000-00000000e2a2', 'com-pasta-2010@teste.invalid');
INSERT INTO public.profiles (id, full_name) VALUES
  ('00000000-0000-4000-8000-00000000e2a1', 'Sem foto'),
  ('00000000-0000-4000-8000-00000000e2a2', 'Com pasta')
ON CONFLICT (id) DO NOTHING;
UPDATE public.profiles SET foto_pasta_publica = gen_random_uuid()
 WHERE id = '00000000-0000-4000-8000-00000000e2a2';
DELETE FROM auth.users WHERE id IN ('00000000-0000-4000-8000-00000000e2a1', '00000000-0000-4000-8000-00000000e2a2');
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e2a1') THEN
    RAISE EXCEPTION 'conta sem foto deixou limpeza pendente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e2a2') THEN
    RAISE EXCEPTION 'conta com pasta pública saiu sem registrar a limpeza';
  END IF;
END $$;

-- 11b) exclusão em andamento (limpeza registrada há menos de 15 min): ninguém
--      reserva nem marca foto nova, mesmo com a reserva da exclusão vencida
DO $$
DECLARE _r uuid; _r2 uuid; _estado text;
BEGIN
  -- parte de e205 sem reserva nem limpeza de itens anteriores
  UPDATE public.profiles SET foto_reserva = NULL, foto_reserva_ate = NULL
   WHERE id = '00000000-0000-4000-8000-00000000e205';
  DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e205';
  _r := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  IF _r IS NULL THEN
    SELECT format('perfil=%s usuario=%s', EXISTS (SELECT 1 FROM public.profiles WHERE id = '00000000-0000-4000-8000-00000000e205'),
                  EXISTS (SELECT 1 FROM auth.users WHERE id = '00000000-0000-4000-8000-00000000e205'))
      INTO _estado;
    RAISE EXCEPTION 'e205 devia conseguir reservar antes da exclusão (%)', _estado;
  END IF;
  PERFORM public.registrar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205');
  IF public.marcar_foto_de_perfil('00000000-0000-4000-8000-00000000e205', _r, 'cliente', now(),
       '00000000-0000-4000-8000-00000000e205/0123456789abcdef0123456789abcdef.webp') THEN
    RAISE EXCEPTION 'com a exclusão em andamento, a marca não pode gravar foto nova';
  END IF;
  -- a reserva da exclusão venceu no meio: ainda assim ninguém reserva
  UPDATE public.profiles SET foto_reserva_ate = clock_timestamp() - interval '1 second'
   WHERE id = '00000000-0000-4000-8000-00000000e205';
  IF public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205') IS NOT NULL THEN
    RAISE EXCEPTION 'com a exclusão em andamento, ninguém pode reservar (mesmo com a reserva vencida)';
  END IF;
  -- conta mantida: a baixa solta a trava na hora
  IF NOT public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205', false) THEN
    RAISE EXCEPTION 'conta mantida devia poder cancelar a limpeza';
  END IF;
  _r2 := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  IF _r2 IS NULL THEN
    RAISE EXCEPTION 'depois da baixa, a conta mantida devia voltar a reservar';
  END IF;
  PERFORM public.liberar_foto_de_perfil('00000000-0000-4000-8000-00000000e205', _r2);
  -- registro preso há mais de 15 min (baixa que falhou): não trava para sempre
  INSERT INTO private.limpeza_de_fotos_pendente (user_id, registrada_em)
  VALUES ('00000000-0000-4000-8000-00000000e205', now() - interval '16 minutes');
  _r2 := public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205');
  IF _r2 IS NULL THEN
    RAISE EXCEPTION 'registro preso há mais de 15 min não pode travar as fotos';
  END IF;
  PERFORM public.liberar_foto_de_perfil('00000000-0000-4000-8000-00000000e205', _r2);
  -- nova exclusão sobre o registro antigo: a trava vale de novo
  PERFORM public.registrar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205');
  IF public.reservar_foto_de_perfil('00000000-0000-4000-8000-00000000e205') IS NOT NULL THEN
    RAISE EXCEPTION 'nova exclusão sobre registro antigo tem de travar de novo';
  END IF;
  PERFORM public.baixar_limpeza_de_fotos('00000000-0000-4000-8000-00000000e205', false);
END $$;

-- 12) a rotina que a migração agenda é EXATAMENTE a que o portão de deploy
-- exige: supabase/verificacoes/deploy-rotinas-agendadas.sql guarda o MD5 do
-- comando inteiro (tests/unit/foto-de-perfil.test.ts confere que o portão traz
-- este mesmo MD5). Mudou o comando na migração? Atualize os dois juntos.
DO $$
DECLARE r record;
BEGIN
  -- banco novo sem os segredos do deploy: sentinelas NESTA transação (desfeita)
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') THEN
    PERFORM vault.create_secret('https://hook.invalid', 'BARBER_HOOK_BASE_URL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') THEN
    PERFORM vault.create_secret('sentinela-de-teste', 'CRON_SECRET');
  END IF;
  -- job já existente: estraga horário, comando e ativo, para provar que é a
  -- função que o deixa certo
  PERFORM cron.alter_job(j.jobid, schedule := '0 0 1 1 *', command := 'SELECT 1', active := false)
     FROM cron.job j WHERE j.jobname = 'brizu-limpeza-fotos-perfil';
  IF public.brizu_agendar_limpeza_fotos_perfil() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'brizu_agendar_limpeza_fotos_perfil() não agendou (pg_cron ou pg_net ausentes?)';
  END IF;
  SELECT j.active, j.schedule, j.command INTO STRICT r
    FROM cron.job j WHERE j.jobname = 'brizu-limpeza-fotos-perfil';
  IF r.active IS DISTINCT FROM true OR r.schedule IS DISTINCT FROM '*/10 * * * *'
     OR md5(replace(r.command, chr(13) || chr(10), chr(10))) IS DISTINCT FROM '6d25a5a14149d06f0378572e915b7d8e' THEN
    RAISE EXCEPTION 'brizu-limpeza-fotos-perfil não é a rotina que o portão de deploy exige (ativa=%, horário=%, md5=%)',
      r.active, r.schedule, md5(replace(r.command, chr(13) || chr(10), chr(10)));
  END IF;
END $$;

-- 13) o caminho da server fn COMO service_role (a role que ela usa), com as
--     permissões reais: reserva, objeto gravado no bucket, prorrogação, marca,
--     remoção do objeto, desmarca e liberação; depois registro e baixa da
--     limpeza. Os itens 10 e 11 chamam as mesmas rotinas como superusuário;
--     aqui um GRANT perdido ou uma assinatura trocada quebra a prova.
RESET ROLE;
UPDATE public.profiles SET foto_reserva = NULL, foto_reserva_ate = NULL
 WHERE id = '00000000-0000-4000-8000-00000000e202';
DELETE FROM private.limpeza_de_fotos_pendente WHERE user_id = '00000000-0000-4000-8000-00000000e202';
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $$
DECLARE
  _u constant uuid := '00000000-0000-4000-8000-00000000e202';
  _r uuid; _pasta uuid; _caminho text; n integer;
BEGIN
  _r := public.reservar_foto_de_perfil(_u);
  IF _r IS NULL THEN RAISE EXCEPTION 'service_role: não reservou'; END IF;
  SELECT foto_pasta_publica INTO _pasta FROM public.profiles WHERE id = _u;
  IF _pasta IS NULL THEN RAISE EXCEPTION 'service_role: a reserva não criou a pasta pública'; END IF;
  _caminho := _pasta || '/' || md5(_r::text) || '.webp';
  -- o que o upload da server fn faz no Storage (service_role ignora RLS)
  INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('fotos-profissionais', _caminho, NULL);
  IF NOT public.prorrogar_foto_de_perfil(_u, _r) THEN
    RAISE EXCEPTION 'service_role: não prorrogou a própria reserva';
  END IF;
  IF NOT public.marcar_foto_de_perfil(_u, _r, 'profissional', now(), _caminho) THEN
    RAISE EXCEPTION 'service_role: não marcou a foto';
  END IF;
  IF (SELECT foto_profissional_caminho FROM public.profiles WHERE id = _u) IS DISTINCT FROM _caminho THEN
    RAISE EXCEPTION 'service_role: a marca não gravou o caminho';
  END IF;
  -- remoção: apaga o objeto (pelo Storage, que desliga o protect_delete) e desmarca
  PERFORM set_config('storage.allow_delete_query', 'true', true);
  DELETE FROM storage.objects WHERE bucket_id = 'fotos-profissionais' AND name = _caminho;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'service_role: não apagou o objeto (%)', n; END IF;
  IF NOT public.marcar_foto_de_perfil(_u, _r, 'profissional', NULL, NULL) THEN
    RAISE EXCEPTION 'service_role: não desmarcou a foto';
  END IF;
  PERFORM public.liberar_foto_de_perfil(_u, _r);
  _r := public.reservar_foto_de_perfil(_u);
  IF _r IS NULL THEN RAISE EXCEPTION 'service_role: a liberação não soltou a reserva'; END IF;
  PERFORM public.liberar_foto_de_perfil(_u, _r);
  -- limpeza: registrar (antes de excluir a conta) e cancelar (conta mantida).
  -- A listagem só mostra contas já excluídas: a conta viva não aparece nela, e
  -- quem prova o registro é a trava que ele põe na reserva.
  PERFORM public.registrar_limpeza_de_fotos(_u);
  IF EXISTS (SELECT 1 FROM public.limpezas_de_fotos_pendentes(10, _u)) THEN
    RAISE EXCEPTION 'service_role: conta viva apareceu na lista de limpezas a fazer';
  END IF;
  -- registrada há menos de 15 min, ela é a trava: nenhuma troca começa
  IF public.reservar_foto_de_perfil(_u) IS NOT NULL THEN
    RAISE EXCEPTION 'service_role: reservou com a exclusão em andamento';
  END IF;
  IF NOT public.baixar_limpeza_de_fotos(_u, false) THEN
    RAISE EXCEPTION 'service_role: não cancelou a limpeza registrada da conta mantida';
  END IF;
  -- cancelada, a trava sai e a reserva volta a valer
  _r := public.reservar_foto_de_perfil(_u);
  IF _r IS NULL THEN
    RAISE EXCEPTION 'service_role: a limpeza cancelada continuou travando a conta';
  END IF;
  PERFORM public.liberar_foto_de_perfil(_u, _r);
END $$;
-- e o authenticated não chama nenhuma das rotinas só do servidor
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000e202","role":"authenticated"}', true);
DO $$
DECLARE
  _u constant uuid := '00000000-0000-4000-8000-00000000e202';
  _sql text;
  _chamadas text[] := ARRAY[
    format('SELECT public.reservar_foto_de_perfil(%L)', _u),
    format('SELECT public.prorrogar_foto_de_perfil(%L, gen_random_uuid())', _u),
    format('SELECT public.marcar_foto_de_perfil(%L, gen_random_uuid(), ''cliente'', now(), NULL)', _u),
    format('SELECT public.liberar_foto_de_perfil(%L, gen_random_uuid())', _u),
    format('SELECT public.registrar_limpeza_de_fotos(%L)', _u),
    format('SELECT public.baixar_limpeza_de_fotos(%L, true)', _u),
    format('SELECT public.falhou_limpeza_de_fotos(%L)', _u),
    'SELECT * FROM public.limpezas_de_fotos_pendentes(10, NULL)',
    'SELECT public.brizu_agendar_limpeza_fotos_perfil()'
  ];
BEGIN
  FOREACH _sql IN ARRAY _chamadas LOOP
    BEGIN
      EXECUTE _sql;
      RAISE EXCEPTION 'authenticated conseguiu: %', _sql;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;
RESET ROLE;

ROLLBACK;
