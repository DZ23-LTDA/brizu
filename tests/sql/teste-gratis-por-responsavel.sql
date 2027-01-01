-- R64 (migração 20261124003340): o teste grátis é um só por responsável.
--   * segundo estabelecimento, "+sufixo" e pontos do Gmail, conta apagada e refeita com o mesmo e-mail: sem período grátis;
--   * CNPJ (até de filial) ou CPF já usado em outro teste: o deste termina em 3 dias, e o primeiro não perde nada;
--   * só o telefone igual dá o teste e vira caso para a plataforma;
--   * reivindicação de pré-cadastro segue a mesma regra e não falha por causa da equipe do cadastro;
--   * criação pela plataforma e concessão continuam podendo dar teste; importar não gasta o de ninguém;
--   * nenhum dado pessoal guardado, a API não lê as tabelas, e a rotina apaga depois de 24 meses.
-- Cada pedido roda como a API roda (sessão authenticator), por isso o arquivo vai como supabase_admin
-- (ver scripts/test-db-local.mjs). Dois pedidos ao mesmo tempo: teste-gratis-concorrencia.sh.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_caso text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN
    RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _caso, _esperado, _veio;
  END IF;
END $f$;

CREATE FUNCTION pg_temp.pede(_papel text, _uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ret text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_strip_nulls(json_build_object('sub', _uid, 'role', _papel))::text, true);
  EXECUTE format('SET LOCAL ROLE %I', _papel);
  BEGIN
    EXECUTE _sql INTO v_ret;
  EXCEPTION WHEN OTHERS THEN v_ret := 'erro:' || SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_ret;
END $f$;

CREATE TEMP TABLE pessoas (nome text PRIMARY KEY, id uuid DEFAULT gen_random_uuid(), email text, fone text) ON COMMIT DROP;
GRANT SELECT ON pessoas TO authenticator, authenticated, service_role;
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT id FROM pessoas WHERE nome = _nome $f$;
CREATE FUNCTION pg_temp.conta(_nome text, _email text, _fone text DEFAULT NULL, _confirmado boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $f$
BEGIN
  INSERT INTO pessoas (nome, email, fone) VALUES (_nome, _email, _fone);
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, instance_id, aud, role, email, phone, email_confirmed_at, phone_confirmed_at, created_at, updated_at)
  SELECT id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', _email, _fone,
         CASE WHEN _confirmado THEN now() END, CASE WHEN _fone IS NOT NULL THEN now() END, now(), now()
    FROM pessoas WHERE nome = _nome;
  SET LOCAL session_replication_role = origin;
END $f$;

-- cria pela mesma função da tela; devolve 'com teste', 'sem teste' ou o erro
CREATE FUNCTION pg_temp.cria(_quem text, _slug text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  v := pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'SELECT public.brizu_criar_empresa(%L, %L, ARRAY[''barbearia''])::text', 'Prova ' || _slug, 'prova-3340-' || _slug));
  IF v LIKE 'erro:%' THEN RETURN v; END IF;
  RETURN pg_temp.teste(_slug);
END $f$;
CREATE FUNCTION pg_temp.teste(_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT CASE WHEN trial_ends_at IS NULL THEN 'sem teste'
              WHEN trial_ends_at > now() + interval '29 days' THEN 'com teste'
              WHEN trial_ends_at > now() + interval '6 days' THEN 'sete dias'
              WHEN trial_ends_at > now() + interval '2 days' THEN 'três dias' ELSE 'acabou' END
    FROM public.shops WHERE slug = 'prova-3340-' || _slug
$f$;
CREATE FUNCTION pg_temp.casos(_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT coalesce(string_agg(c.motivo, ',' ORDER BY c.motivo), 'nenhum')
    FROM public.shops s LEFT JOIN private.brizu_casos_do_teste_gratis c ON c.estabelecimento = s.id
   WHERE s.slug = 'prova-3340-' || _slug
$f$;
CREATE FUNCTION pg_temp.loja(_slug text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $f$
  SELECT id FROM public.shops WHERE slug = 'prova-3340-' || _slug
$f$;
CREATE FUNCTION pg_temp.aviso(_quem text, _slug text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id(_quem),
    format('SELECT coalesce(public.brizu_situacao_do_teste_gratis(%L), ''nada'')', pg_temp.loja(_slug)))
$f$;
CREATE FUNCTION pg_temp.documento(_quem text, _slug text, _cnpj text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('authenticated', pg_temp.id(_quem), format(
    'UPDATE public.shops SET cnpj = %L WHERE slug = %L RETURNING ''gravou''', _cnpj, 'prova-3340-' || _slug))
$f$;

SELECT pg_temp.conta('ana', 'ana.prova3340@gmail.com', '5561991230001');
SELECT pg_temp.conta('ana_sufixo', 'a.n.a.prova3340+outra@googlemail.com');
SELECT pg_temp.conta('bia', 'bia-3340@teste.invalid', '5561991230002');
SELECT pg_temp.conta('bia_fone', 'outra-3340@teste.invalid', '556191230002');
SELECT pg_temp.conta('caio', 'caio-3340@teste.invalid');
SELECT pg_temp.conta('davi', 'davi-3340@teste.invalid');
SELECT pg_temp.conta('eva', 'eva-3340@teste.invalid');

SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  -- 1) a primeira tem teste; a segunda unidade, não
  PERFORM pg_temp.confere('ana ainda não usou', pg_temp.pede('authenticated', pg_temp.id('ana'),
    'SELECT public.brizu_ja_usei_o_teste_gratis()'), 'false');
  PERFORM pg_temp.confere('primeira', pg_temp.cria('ana', 'ana1'), 'com teste');
  PERFORM pg_temp.confere('ana já usou', pg_temp.pede('authenticated', pg_temp.id('ana'),
    'SELECT public.brizu_ja_usei_o_teste_gratis()'), 'true');
  PERFORM pg_temp.confere('segunda unidade', pg_temp.cria('ana', 'ana2'), 'sem teste');
  PERFORM pg_temp.confere('a segunda diz por quê', pg_temp.casos('ana2'), 'sem_teste');
  PERFORM pg_temp.confere('aviso da segunda', pg_temp.aviso('ana', 'ana2'), 'sem_teste');
  PERFORM pg_temp.confere('sem aviso na primeira', pg_temp.aviso('ana', 'ana1'), 'nada');
  PERFORM pg_temp.confere('a primeira segue', pg_temp.teste('ana1'), 'com teste');
  -- 2) a mesma caixa de e-mail, escrita de outro jeito
  PERFORM pg_temp.confere('+sufixo, pontos e googlemail', pg_temp.cria('ana_sufixo', 'ana3'), 'sem teste');
  -- 3) só o telefone igual (sem o nono dígito): dá o teste e vira caso, que a dona não vê
  PERFORM pg_temp.confere('bia', pg_temp.cria('bia', 'bia1'), 'com teste');
  PERFORM pg_temp.confere('mesmo telefone', pg_temp.cria('bia_fone', 'bia2'), 'com teste');
  PERFORM pg_temp.confere('caso do telefone', pg_temp.casos('bia2'), 'telefone');
  PERFORM pg_temp.confere('a dona não vê o caso do telefone', pg_temp.aviso('bia_fone', 'bia2'), 'nada');
  -- 4) documento: inválido nem grava (20261124003602); filial do mesmo CNPJ encurta o segundo, não o primeiro
  PERFORM pg_temp.confere('caio', pg_temp.cria('caio', 'caio1'), 'com teste');
  PERFORM pg_temp.confere('davi', pg_temp.cria('davi', 'davi1'), 'com teste');
  PERFORM pg_temp.confere('caio grava', pg_temp.documento('caio', 'caio1', '11.222.333/0001-81'), 'gravou');
  PERFORM pg_temp.confere('inválido não grava', pg_temp.documento('davi', 'davi1', '11.222.333/0001-80'), 'erro:23514');
  PERFORM pg_temp.confere('inválido não corta', pg_temp.teste('davi1'), 'com teste');
  PERFORM pg_temp.confere('filial grava', pg_temp.documento('davi', 'davi1', '11222333000262'), 'gravou');
  PERFORM pg_temp.confere('filial corta em 3 dias', pg_temp.teste('davi1'), 'três dias');
  PERFORM pg_temp.confere('caso do documento', pg_temp.casos('davi1'), 'documento');
  PERFORM pg_temp.confere('o aviso não diz o motivo', pg_temp.aviso('davi', 'davi1'), 'encurtado');
  PERFORM pg_temp.confere('tirar o CNPJ não devolve', pg_temp.documento('davi', 'davi1', NULL), 'gravou');
  PERFORM pg_temp.confere('segue cortado', pg_temp.teste('davi1'), 'três dias');
  PERFORM pg_temp.confere('o primeiro não perde', pg_temp.teste('caio1'), 'com teste');
  PERFORM pg_temp.confere('o primeiro regrava o próprio', pg_temp.documento('caio', 'caio1', '11222333000181'), 'gravou');
  PERFORM pg_temp.confere('e continua inteiro', pg_temp.teste('caio1'), 'com teste');
  -- 5) quem não é do estabelecimento não pergunta, e a API não lê as tabelas nem a lista da plataforma
  PERFORM pg_temp.confere('de fora', pg_temp.aviso('eva', 'davi1'), 'nada');
  PERFORM pg_temp.confere('lista só do servidor', pg_temp.pede('authenticated', pg_temp.id('ana'),
    'SELECT count(*) FROM public.brizu_casos_do_teste_gratis()'), 'erro:42501');
  PERFORM pg_temp.confere('tabela fechada', pg_temp.pede('service_role', NULL,
    'SELECT count(*) FROM private.brizu_testes_gratis'), 'erro:42501');
END $$;
RESET SESSION AUTHORIZATION;

-- 6) apaga o estabelecimento e a conta e volta com o mesmo e-mail
DO $$ BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.shops WHERE slug = 'prova-3340-ana1';
  DELETE FROM auth.users WHERE id = pg_temp.id('ana');
  SET LOCAL session_replication_role = origin;
END $$;
SELECT pg_temp.conta('ana_de_volta', 'ana.prova3340@gmail.com');
SET SESSION AUTHORIZATION authenticator;
SELECT pg_temp.confere('conta refeita', pg_temp.cria('ana_de_volta', 'ana4'), 'sem teste');
RESET SESSION AUTHORIZATION;

-- 7) reivindicação de pré-cadastro com equipe, por quem já usou o teste e por quem não usou
CREATE FUNCTION pg_temp.reivindica(_quem text, _slug text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $f$
DECLARE v_pre uuid := gen_random_uuid(); v_import uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.marketplace_imports (created_by, filename, vertical) VALUES (pg_temp.id(_quem), 'prova.csv', 'BARBER')
  RETURNING id INTO v_import;
  INSERT INTO public.pre_registered_businesses (id, import_id, source, source_url, identity_classification, record_hash,
    name, normalized_name, slug, status, vertical, ownership_verified_at, services, professionals)
  VALUES (v_pre, v_import, 'google', 'https://exemplo.invalid/' || _slug, 'UNIQUE', encode(sha256(convert_to(_slug, 'UTF8')), 'hex'),
    'Prova ' || _slug, 'prova ' || _slug, 'prova-3340-' || _slug, 'INVITED', 'BARBER', now(), '[]', '[{"nome":"Zeca"},{"nome":"Lia"}]');
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, status, expires_at)
  VALUES (v_pre, encode(sha256(convert_to('convite ' || _slug, 'UTF8')), 'hex'), 'ACTIVE', now() + interval '1 day');
  SET LOCAL session_replication_role = origin;
  RETURN encode(sha256(convert_to('convite ' || _slug, 'UTF8')), 'hex');
END $f$;
CREATE TEMP TABLE convites ON COMMIT DROP AS
  SELECT 'ana_de_volta' AS quem, 'reiv1' AS slug, pg_temp.reivindica('ana_de_volta', 'reiv1') AS hash
  UNION ALL SELECT 'eva', 'reiv2', pg_temp.reivindica('eva', 'reiv2');
GRANT SELECT ON convites TO authenticator;
SET SESSION AUTHORIZATION authenticator;
DO $$ DECLARE c record; BEGIN
  FOR c IN SELECT * FROM convites LOOP
    PERFORM pg_temp.confere('reivindica ' || c.slug, pg_temp.pede('service_role', NULL, format(
      'SELECT ok::text || coalesce(error, '''') FROM public.redeem_pre_registration_claim(%L, %L, ARRAY[''tattoo''])', c.hash, pg_temp.id(c.quem))), 'true');
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.confere('quem reivindica é quem entra', string_agg(a.action || ':' || (a.actor_id = a.target_user_id), ' '), 'equipe.entrou:true equipe.entrou:true')
  FROM public.platform_audit_log a JOIN public.shops s ON s.id = a.target_shop_id WHERE s.slug IN ('prova-3340-reiv1', 'prova-3340-reiv2');
SELECT pg_temp.confere('reivindicação de quem já usou', pg_temp.teste('reiv1'), 'sem teste');
SELECT pg_temp.confere('reivindicação de quem não usou', pg_temp.teste('reiv2'), 'com teste');
SELECT pg_temp.confere('equipe do cadastro', string_agg(s.slug || '=' || p.name || ':' || p.active, ' ' ORDER BY s.slug, p.name),
         'prova-3340-reiv1=Lia:false prova-3340-reiv1=Zeca:false prova-3340-reiv2=Lia:true prova-3340-reiv2=Zeca:true')
  FROM public.professionals p JOIN public.shops s ON s.id = p.shop_id WHERE s.slug IN ('prova-3340-reiv1', 'prova-3340-reiv2');

-- 8) a plataforma concede: o teste volta e o aviso some; Licenças mostra o plano que vale, e não o gravado depois
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('conceder teste', pg_temp.pede('service_role', NULL, format(
    'SELECT public.brizu_criar_override(%L, ''pro'', ''trial'', ''trial'', ''prova'', 0, now() + interval ''7 days'', %L) ->> ''action''',
    pg_temp.loja('davi1'), pg_temp.id('eva'))), 'trial');
  -- a plataforma dá o prazo que pedir (aqui, 7 dias)
  PERFORM pg_temp.confere('teste devolvido', pg_temp.teste('davi1'), 'sete dias');
  PERFORM pg_temp.confere('sem aviso depois de conceder', pg_temp.aviso('davi', 'davi1'), 'nada');
  PERFORM pg_temp.confere('regravar o CNPJ não corta o concedido', pg_temp.documento('davi', 'davi1', '11222333000262'), 'gravou');
  PERFORM pg_temp.confere('segue concedido', pg_temp.teste('davi1'), 'sete dias');
  -- sem data, a plataforma concede o prazo padrão: 30 dias (003619)
  PERFORM pg_temp.confere('conceder sem data', pg_temp.pede('service_role', NULL, format(
    'SELECT public.brizu_criar_override(%L, ''pro'', ''trial'', ''trial'', ''prova'', 0, NULL, %L) ->> ''action''',
    pg_temp.loja('davi1'), pg_temp.id('eva'))), 'trial');
  PERFORM pg_temp.confere('padrão do painel é 30 dias', pg_temp.teste('davi1'), 'com teste');
  PERFORM pg_temp.confere('conceder plano', pg_temp.pede('service_role', NULL, format(
    'SELECT public.brizu_criar_override(%L, ''premium'', ''manual'', ''grant'', ''prova'', 0, NULL, %L) ->> ''action''',
    pg_temp.loja('bia1'), pg_temp.id('eva'))), 'grant');
END $$;
RESET SESSION AUTHORIZATION;
UPDATE public.shops SET plan = 'starter' WHERE slug = 'prova-3340-bia1';
SELECT pg_temp.confere('plano que vale em Licenças', plan, 'premium')
  FROM public.brizu_uso_das_licencas(now()) WHERE id = pg_temp.loja('bia1');

-- 9) nada legível guardado; a exportação diz que existe; a rotina apaga e poupa a linha de controle
SELECT pg_temp.confere('só resumo de 32 bytes', (bool_and(octet_length(resumo) = 32))::text, 'true') FROM private.brizu_testes_gratis;
SELECT pg_temp.confere('sem o segredo não se refaz', count(*)::text, '0') FROM private.brizu_testes_gratis
 WHERE resumo IN (sha256(convert_to('email:caio-3340@teste.invalid', 'UTF8')), sha256(convert_to('caio-3340@teste.invalid', 'UTF8')));
SELECT pg_temp.confere('exportação', string_agg(dado, ',' ORDER BY dado), 'conta,email')
  FROM public.brizu_registro_do_teste_gratis(pg_temp.id('caio'));
SELECT pg_temp.confere('exportação não conta o que outra conta registrou: ' || q, string_agg(dado, ',' ORDER BY dado), e)
  FROM (VALUES ('bia_fone', 'conta,email'), ('ana_de_volta', 'conta')) AS v(q, e),
       LATERAL public.brizu_registro_do_teste_gratis(pg_temp.id(q)) GROUP BY q, e;
UPDATE private.brizu_testes_gratis SET usado_em = now() - interval '25 months';
SELECT pg_temp.confere('a rotina apaga', (private.brizu_apagar_testes_gratis_antigos() > 0)::text, 'true');
SELECT pg_temp.confere('sobra o controle', string_agg(tipo, ','), 'controle') FROM private.brizu_testes_gratis;
SELECT pg_temp.confere('o segredo é o mesmo', (resumo = private.brizu_resumo_do_teste('controle', 'v1'))::text, 'true')
  FROM private.brizu_testes_gratis;

-- 10) documentos: raiz do CNPJ, alfanumérico, CPF inteiro, inválidos
SELECT pg_temp.confere('documento ' || d.veio, private.brizu_documento_do_responsavel(d.veio), d.esperado)
  FROM (VALUES ('11.222.333/0001-81', 'cnpj:11222333'), ('12.ABC.345/01DE-35', 'cnpj:12ABC345'), ('529.982.247-25', 'cpf:52998224725'),
               ('529.982.247-24', NULL), ('00000000000000', NULL), ('11111111111', NULL), ('', NULL), (NULL, NULL)) AS d(veio, esperado);

-- 11) os outros caminhos por onde o CNPJ entra: a plataforma cria já com ele, e a reivindicação (do pré-cadastro e do
--     estabelecimento importado). Importar não gasta o teste de ninguém: quem importa não é o responsável
CREATE FUNCTION pg_temp.plataforma(_quem text, _slug text, _cnpj text, _plano text, _dias integer) RETURNS text
LANGUAGE plpgsql AS $f$
DECLARE k uuid := gen_random_uuid(); v text;
BEGIN
  v := pg_temp.pede('service_role', NULL, format('SELECT public.brizu_plataforma_iniciar_loja(%L, %L, %L) ->> ''status''', k,
    pg_temp.id('admin'), jsonb_build_object('name', 'Prova ' || _slug, 'slug_base', 'prova-3340-' || _slug, 'cnpj', _cnpj,
      'city', 'Cidade Teste', 'state', 'ZZ', 'zip', null, 'address', null, 'owner_name', 'Prova', 'owner_phone', null,
      'owner_email', (SELECT email FROM pessoas WHERE nome = _quem), 'plan', _plano, 'plan_cycle', 'monthly',
      'trial_days', _dias, 'flags', '[]'::jsonb, 'ramos', '["tattoo"]'::jsonb)));
  IF v <> 'PENDENTE' THEN RETURN v; END IF;
  RETURN pg_temp.pede('service_role', NULL, format('SELECT public.brizu_plataforma_concluir_loja(%L, %L, %L) ->> ''ok''',
    k, pg_temp.id('admin'), pg_temp.id(_quem)));
END $f$;
CREATE FUNCTION pg_temp.importa(_slug text, _cnpj text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('service_role', NULL, format(
    'INSERT INTO public.shops (ramos, owner_id, name, slug, cnpj, plan, plan_status, claim_status) VALUES (ARRAY[''barbearia''], %L, %L, %L, %L, ''free'', ''active'', ''imported'') RETURNING ''gravou''',
    pg_temp.id('admin'), 'Prova ' || _slug, 'prova-3340-' || _slug, _cnpj))
$f$;
CREATE FUNCTION pg_temp.convida(_slug text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $f$
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at)
  VALUES (pg_temp.loja(_slug), 'prova-' || _slug, 'active', now() + interval '1 day')
$f$;
CREATE FUNCTION pg_temp.assume(_quem text, _slug text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.pede('service_role', NULL, format(
    'SELECT ok::text || coalesce(error, '''') FROM public.redeem_shop_claim_invite(%L, %L, ARRAY[''tattoo''])', 'prova-' || _slug, pg_temp.id(_quem)))
$f$;
SELECT pg_temp.conta(n, n || '-3340@teste.invalid')
  FROM unnest(ARRAY['admin', 'flora', 'gil', 'hugo', 'iris', 'joao', 'lia', 'mara']) AS n;
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('admin'), 'super_admin');
SELECT pg_temp.reivindica('iris', 'iris1');

SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  -- a plataforma cria com CNPJ e teste: o documento conta para o próximo, e o teste que ela deu fica
  PERFORM pg_temp.confere('plataforma cria com CNPJ', pg_temp.plataforma('flora', 'flora1', '22333444000181', 'starter', 30), 'true');
  PERFORM pg_temp.confere('teste dado pela plataforma', pg_temp.teste('flora1'), 'com teste');
  PERFORM pg_temp.confere('gil', pg_temp.cria('gil', 'gil1'), 'com teste');
  PERFORM pg_temp.confere('gil grava o de flora', pg_temp.documento('gil', 'gil1', '22333444000181'), 'gravou');
  PERFORM pg_temp.confere('CNPJ da plataforma encurta o segundo', pg_temp.teste('gil1'), 'três dias');
  PERFORM pg_temp.confere('flora não perde', pg_temp.teste('flora1'), 'com teste');
  -- criado já pago, sem teste: não gasta o teste da pessoa
  PERFORM pg_temp.confere('plataforma cria pago', pg_temp.plataforma('hugo', 'hugo1', NULL, 'pro', 0), 'true');
  PERFORM pg_temp.confere('hugo ainda tem o teste', pg_temp.cria('hugo', 'hugo2'), 'com teste');
  -- pré-cadastro reivindicado: o CNPJ entra depois, pela dona
  PERFORM pg_temp.confere('iris reivindica', pg_temp.pede('service_role', NULL, format(
    'SELECT ok::text || coalesce(error, '''') FROM public.redeem_pre_registration_claim(%L, %L, ARRAY[''tattoo''])',
    encode(sha256(convert_to('convite iris1', 'UTF8')), 'hex'), pg_temp.id('iris'))), 'true');
  PERFORM pg_temp.confere('iris com teste', pg_temp.teste('iris1'), 'com teste');
  PERFORM pg_temp.confere('iris grava o de flora', pg_temp.documento('iris', 'iris1', '22333444000181'), 'gravou');
  PERFORM pg_temp.confere('reivindicado também encurta', pg_temp.teste('iris1'), 'três dias');
  -- importar um CNPJ não o marca como usado: a dona dele, em outra conta, tem o teste inteiro
  PERFORM pg_temp.confere('importa', pg_temp.importa('imp1', '33444555000181'), 'gravou');
  PERFORM pg_temp.confere('importa outro', pg_temp.importa('imp2', '22333444000181'), 'gravou');
  PERFORM pg_temp.confere('importa um terceiro', pg_temp.importa('imp3', NULL), 'gravou');
  PERFORM pg_temp.confere('joao', pg_temp.cria('joao', 'joao1'), 'com teste');
  PERFORM pg_temp.confere('joao grava o importado', pg_temp.documento('joao', 'joao1', '33444555000181'), 'gravou');
  PERFORM pg_temp.confere('importar não gasta', pg_temp.teste('joao1'), 'com teste');
  PERFORM pg_temp.confere('nem o de quem importou', pg_temp.cria('admin', 'admin1'), 'com teste');
END $$;
RESET SESSION AUTHORIZATION;
SELECT pg_temp.convida(s) FROM unnest(ARRAY['imp1', 'imp2', 'imp3']) AS s;
SET SESSION AUTHORIZATION authenticator;
DO $$ BEGIN
  PERFORM pg_temp.confere('lia usa o dela', pg_temp.cria('lia', 'lia1'), 'com teste');
  PERFORM pg_temp.confere('lia assume o importado', pg_temp.assume('lia', 'imp3'), 'true');
  PERFORM pg_temp.confere('importado não é segundo teste', pg_temp.teste('imp3'), 'sem teste');
  PERFORM pg_temp.confere('e explica', pg_temp.aviso('lia', 'imp3'), 'sem_teste');
  PERFORM pg_temp.confere('mara assume com CNPJ usado', pg_temp.assume('mara', 'imp2'), 'true');
  PERFORM pg_temp.confere('importado com CNPJ usado', pg_temp.teste('imp2'), 'três dias');
  PERFORM pg_temp.confere('mara já usou', pg_temp.cria('mara', 'mara1'), 'sem teste');
END $$;
RESET SESSION AUTHORIZATION;

ROLLBACK;
