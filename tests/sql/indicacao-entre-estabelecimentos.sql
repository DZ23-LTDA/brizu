-- Indicação de um estabelecimento para outro (20261124003760). Como a API vê: session_user = authenticator. Prova:
--   1  papéis: só a dona e a sócia usam as quatro rotinas; gerente (admin e manager), recepção, profissional, cliente,
--      dona de outro, sem sessão, anônimo e servidor são recusados; tabelas fechadas para todos;
--   2  o código nasce uma vez, e o mesmo código sai para as duas;
--   3  indicação registrada uma vez só: repetir o mesmo código responde igual, e outro código não troca;
--   4  recusas com a MESMA resposta da de código que não existe; o motivo fica gravado só para a plataforma;
--   5  prazo de 7 dias, contado de quando passou a ter dona; e limite de 10 tentativas por hora;
--   6  quem indicou vê nome e data, e nada do plano; o indicado vê quem indicou e tira;
--   7  a plataforma vê tudo, e concessão não conta como assinatura; documento igual vira "conferir";
--   8  a recompensa nasce desligada, e não liga sem valor;
--   9  a sessão de suporte aberta na conta da dona é recusada, pela porta da API e por dentro da rotina;
--  10  excluir quem indicou, ou o indicado, leva a linha.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('prof'), ('cliente'), ('dona2'), ('dona3'),
  ('mesmo_email'), ('mesmo_fone'), ('super'), ('super_s'), ('dona_s'), ('suporte_s'),
  ('antiga'), ('nova'), ('outra'), ('da_dona'), ('da_prof'), ('do_admin'), ('do_email'), ('do_fone'), ('catalogo'), ('tardia');
CREATE FUNCTION pg_temp.id(_nome text) RETURNS uuid LANGUAGE sql AS $f$ SELECT i.id FROM ids i WHERE i.nome = _nome $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _esperado text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _esperado THEN RAISE EXCEPTION '%: esperava %, veio %', _o_que, _esperado, _veio; END IF;
END $f$;
CREATE FUNCTION pg_temp.como(_quem text, _sql text, _papel text DEFAULT 'authenticated') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', (jsonb_build_object('role', _papel)
    || CASE WHEN _quem IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('sub', pg_temp.id(_quem)) END)::text, true);
  SET SESSION AUTHORIZATION authenticator;
  PERFORM set_config('role', _papel, true);
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := SQLSTATE || ' ' || SQLERRM;
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.informa(_quem text, _loja text, _codigo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_informar_indicacao(%L, %L)', pg_temp.id(_loja), _codigo)) $f$;
CREATE FUNCTION pg_temp.ve(_quem text, _loja text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_quem, format('SELECT public.brizu_indicacoes_do_estabelecimento(%L)', pg_temp.id(_loja)))::jsonb $f$;
CREATE FUNCTION pg_temp.zera() RETURNS void LANGUAGE sql AS $f$ DELETE FROM public.rate_limit_buckets WHERE key LIKE 'indicacao-codigo:%' $f$;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at)
SELECT i.id, 'prova-3760-' || i.nome || '@teste.invalid', now(), NULL, NULL FROM ids i
 WHERE i.nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'prof', 'cliente', 'dona2', 'dona3', 'mesmo_email', 'mesmo_fone', 'super');
-- a mesma caixa de e-mail com "+sufixo", e o mesmo telefone
UPDATE auth.users SET email = 'prova-3760-dona+outra@teste.invalid' WHERE id = pg_temp.id('mesmo_email');
UPDATE auth.users SET phone = '5511987650001', phone_confirmed_at = now() WHERE id IN (pg_temp.id('socia'));
UPDATE auth.users SET phone = '551187650001', phone_confirmed_at = now() WHERE id = pg_temp.id('mesmo_fone');
INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('super'), 'super_admin');
INSERT INTO public.shops (id, ramos, owner_id, name, slug, plan_status, plan, trial_ends_at, timezone, created_at)
SELECT pg_temp.id(l.loja), ARRAY['barbearia'], pg_temp.id(l.dona), 'Prova ' || l.loja, 'prova-3760-' || replace(l.loja, '_', '-') || '-' || left(pg_temp.id(l.loja)::text, 8),
       'active', 'free', now() + interval '7 days', 'America/Sao_Paulo', now() - l.idade
  FROM (VALUES ('antiga', 'dona', interval '90 days'), ('outra', 'dona3', interval '60 days'), ('nova', 'dona2', interval '1 hour'),
               ('da_dona', 'dona', interval '1 hour'), ('da_prof', 'prof', interval '1 hour'), ('do_admin', 'admin', interval '1 hour'),
               ('do_email', 'mesmo_email', interval '1 hour'),
               ('do_fone', 'mesmo_fone', interval '1 hour'), ('catalogo', 'dona2', interval '200 days'), ('tardia', 'dona2', interval '8 days')) AS l(loja, dona, idade);
UPDATE public.shops SET claimed_at = now() - interval '1 day' WHERE id = pg_temp.id('catalogo');
INSERT INTO public.shop_members (shop_id, user_id, role)
SELECT pg_temp.id('antiga'), pg_temp.id(m.quem), m.papel::public.member_role
  FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('admin', 'admin'), ('gerente', 'manager'), ('recepcao', 'reception')) AS m(quem, papel);
-- a profissional só pelo cadastro de quem atende, sem linha na equipe
INSERT INTO public.professionals (shop_id, user_id, name) VALUES (pg_temp.id('antiga'), pg_temp.id('prof'), 'Profissional 3760');
INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (pg_temp.id('antiga'), 'Cliente 3760', '11900003760', pg_temp.id('cliente'));
SET LOCAL session_replication_role = origin;

-- 1) papéis
DO $$
DECLARE
  v_quem text; v_rotina text; v_papel text; v_tabela text;
  v_rotinas constant text[] := ARRAY['brizu_gerar_codigo_de_indicacao(%L)', 'brizu_informar_indicacao(%L, ''ABCDEFGH'')',
                                     'brizu_tirar_indicacao(%L)', 'brizu_indicacoes_do_estabelecimento(%L)'];
BEGIN
  PERFORM pg_temp.zera();
  FOREACH v_rotina IN ARRAY v_rotinas LOOP
    FOREACH v_quem IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'prof', 'cliente', 'dona2', 'super', NULL] LOOP
      PERFORM pg_temp.igual('1) ' || coalesce(v_quem, 'sem sessão') || ' em ' || v_rotina,
        pg_temp.como(v_quem, format('SELECT public.' || v_rotina, pg_temp.id('antiga'))), '42501 forbidden');
    END LOOP;
    -- estabelecimento que não existe responde igual ao de outra pessoa
    PERFORM pg_temp.igual('1) não existe em ' || v_rotina, pg_temp.como('dona', format('SELECT public.' || v_rotina, gen_random_uuid())), '42501 forbidden');
    FOREACH v_papel IN ARRAY ARRAY['anon', 'service_role'] LOOP
      PERFORM pg_temp.igual('1) ' || v_papel || ' em ' || v_rotina,
        left(pg_temp.como(NULL, format('SELECT public.' || v_rotina, pg_temp.id('antiga')), v_papel), 23), '42501 permission denied');
    END LOOP;
  END LOOP;
  PERFORM pg_temp.igual('1) recusa por papel não gasta tentativa', (SELECT count(*)::text FROM public.rate_limit_buckets WHERE key LIKE 'indicacao-codigo:%'), '0');
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    PERFORM pg_temp.igual('1) plataforma por ' || v_papel,
      left(pg_temp.como('super', format('SELECT count(*) FROM public.brizu_plataforma_indicacoes(%L)', pg_temp.id('super')), v_papel), 23), '42501 permission denied');
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY['dona', 'cliente'] LOOP
    PERFORM pg_temp.igual('1) plataforma com ator ' || v_quem,
      pg_temp.como(NULL, format('SELECT count(*) FROM public.brizu_plataforma_indicacoes(%L)', pg_temp.id(v_quem)), 'service_role'), '42501 so_super_admin');
  END LOOP;
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH v_tabela IN ARRAY ARRAY['brizu_codigos_de_indicacao', 'brizu_indicacoes_entre_estabelecimentos', 'brizu_indicacoes_recusadas', 'brizu_indicacao_config'] LOOP
      PERFORM pg_temp.igual('1) ' || v_papel || ' em ' || v_tabela,
        has_table_privilege(v_papel, 'private.' || v_tabela, 'SELECT, INSERT, UPDATE, DELETE')::text, 'false');
    END LOOP;
  END LOOP;
END $$;

CREATE TEMP TABLE codigo ON COMMIT DROP AS
SELECT pg_temp.como('dona', format('SELECT public.brizu_gerar_codigo_de_indicacao(%L)', pg_temp.id('antiga'))) AS antiga,
       pg_temp.como('dona3', format('SELECT public.brizu_gerar_codigo_de_indicacao(%L)', pg_temp.id('outra'))) AS outra,
       pg_temp.como('dona2', format('SELECT public.brizu_gerar_codigo_de_indicacao(%L)', pg_temp.id('nova'))) AS nova;

DO $$
DECLARE
  k codigo; v_loja record; v jsonb; n integer;
BEGIN
  SELECT * INTO k FROM codigo;
  -- 2) o código
  PERFORM pg_temp.igual('2) formato', (k.antiga ~ '^[B-DF-HJ-NP-TV-XZ]{8}$' AND k.antiga <> k.outra)::text, 'true');
  PERFORM pg_temp.igual('2) a sócia recebe o mesmo', pg_temp.como('socia', format('SELECT public.brizu_gerar_codigo_de_indicacao(%L)', pg_temp.id('antiga'))), k.antiga);

  -- 4) recusas: a mesma resposta de código que não existe
  PERFORM pg_temp.igual('4) código que não existe', pg_temp.informa('dona2', 'nova', 'ZZZZZZZZ'), 'nao_aceito');
  PERFORM pg_temp.igual('4) código vazio', pg_temp.informa('dona2', 'nova', NULL), 'nao_aceito');
  PERFORM pg_temp.igual('4) o próprio código', pg_temp.informa('dona2', 'nova', k.nova), 'nao_aceito');
  FOR v_loja IN SELECT * FROM (VALUES ('dona', 'da_dona', 'mesma_dona'), ('prof', 'da_prof', 'mesma_equipe'), ('admin', 'do_admin', 'mesma_equipe'),
                                      ('mesmo_email', 'do_email', 'mesmo_contato'), ('mesmo_fone', 'do_fone', 'mesmo_contato')) AS x(quem, loja, motivo) LOOP
    PERFORM pg_temp.igual('4) ' || v_loja.loja, pg_temp.informa(v_loja.quem, v_loja.loja, k.antiga), 'nao_aceito');
    PERFORM pg_temp.igual('4) motivo de ' || v_loja.loja,
      (SELECT r.motivo FROM private.brizu_indicacoes_recusadas r WHERE r.indicado = pg_temp.id(v_loja.loja) AND r.indicador = pg_temp.id('antiga')), v_loja.motivo);
  END LOOP;
  PERFORM pg_temp.igual('4) nada registrado', (SELECT count(*)::text FROM private.brizu_indicacoes_entre_estabelecimentos), '0');
  -- contato não confirmado não prova que é a mesma pessoa
  UPDATE auth.users SET email_confirmed_at = NULL WHERE id = pg_temp.id('mesmo_email');
  PERFORM pg_temp.igual('4) e-mail sem confirmação', private.brizu_motivo_da_autoindicacao(pg_temp.id('do_email'), pg_temp.id('antiga')), NULL);
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = pg_temp.id('mesmo_email');
  -- o mais novo não indica o mais antigo
  PERFORM pg_temp.igual('4) mais novo', pg_temp.informa('dona2', 'catalogo',
    pg_temp.como('prof', format('SELECT public.brizu_gerar_codigo_de_indicacao(%L)', pg_temp.id('da_prof')))), 'nao_aceito');
  UPDATE public.shops SET suspensa_em = now() WHERE id = pg_temp.id('outra');
  PERFORM pg_temp.igual('4) suspenso', pg_temp.informa('dona2', 'nova', k.outra), 'nao_aceito');
  PERFORM pg_temp.igual('4) motivo do suspenso', (SELECT r.motivo FROM private.brizu_indicacoes_recusadas r WHERE r.indicado = pg_temp.id('nova')), 'suspenso');
  UPDATE public.shops SET suspensa_em = NULL WHERE id = pg_temp.id('outra');

  -- 3) uma vez só, e como a pessoa digita
  PERFORM pg_temp.igual('3) registra', pg_temp.informa('dona2', 'nova', ' ' || lower(left(k.antiga, 4)) || '-' || lower(right(k.antiga, 4))), 'registrada');
  PERFORM pg_temp.igual('3) repete', pg_temp.informa('dona2', 'nova', k.antiga), 'registrada');
  PERFORM pg_temp.igual('3) outro código não troca', pg_temp.informa('dona2', 'nova', k.outra), 'ja_tem');
  PERFORM pg_temp.igual('3) uma linha', (SELECT string_agg(i.indicador::text, ',') FROM private.brizu_indicacoes_entre_estabelecimentos i), pg_temp.id('antiga')::text);

  -- 5) prazo e limite
  PERFORM pg_temp.zera();
  PERFORM pg_temp.igual('5) criado há 8 dias', pg_temp.informa('dona2', 'tardia', k.antiga), 'fora_do_prazo');
  PERFORM pg_temp.igual('5) do catálogo, reivindicado ontem', pg_temp.informa('dona2', 'catalogo', k.antiga), 'registrada');
  FOR n IN 3..10 LOOP
    PERFORM pg_temp.igual('5) tentativa ' || n, pg_temp.informa('dona2', 'nova', k.outra), 'ja_tem');
  END LOOP;
  PERFORM pg_temp.igual('5) a décima primeira', pg_temp.informa('dona2', 'nova', k.antiga), 'limite');
  PERFORM pg_temp.igual('5) o limite é da conta, não do código', pg_temp.informa('dona3', 'outra', k.antiga), 'fora_do_prazo');
  PERFORM pg_temp.zera();

  -- 6) o que cada lado vê
  v := pg_temp.ve('socia', 'antiga');
  PERFORM pg_temp.igual('6) quem indicou', (SELECT string_agg(e ->> 'nome', ', ' ORDER BY e ->> 'nome') FROM jsonb_array_elements(v -> 'indicados') e), 'Prova catalogo, Prova nova');
  PERFORM pg_temp.igual('6) só nome e data', (SELECT string_agg(DISTINCT c, ',' ORDER BY c) FROM jsonb_array_elements(v -> 'indicados') e, jsonb_object_keys(e) c), 'criada_em,nome');
  PERFORM pg_temp.igual('6) nada além disso', (SELECT string_agg(c, ',' ORDER BY c) FROM jsonb_object_keys(v) c), 'codigo,indicado_por,indicados,pode_informar,total');
  PERFORM pg_temp.igual('6) total e código', (v ->> 'total') || ' ' || (v ->> 'codigo'), '2 ' || k.antiga);
  v := pg_temp.ve('dona2', 'nova');
  PERFORM pg_temp.igual('6) o indicado', (v ->> 'indicado_por') || ' ' || (v ->> 'pode_informar'), 'Prova antiga true');
  PERFORM pg_temp.igual('6) quem não gerou código', coalesce(pg_temp.ve('admin', 'do_admin') ->> 'codigo', 'nenhum'), 'nenhum');
  PERFORM pg_temp.igual('6) quem indicou não tira', pg_temp.como('dona', format('SELECT public.brizu_tirar_indicacao(%L)', pg_temp.id('nova'))), '42501 forbidden');
  PERFORM pg_temp.igual('6) o indicado tira', pg_temp.como('dona2', format('SELECT public.brizu_tirar_indicacao(%L)', pg_temp.id('nova'))), 'true');
  PERFORM pg_temp.igual('6) tirar de novo', pg_temp.como('dona2', format('SELECT public.brizu_tirar_indicacao(%L)', pg_temp.id('nova'))), 'false');
  PERFORM pg_temp.igual('6) sumiu para quem indicou', pg_temp.ve('dona', 'antiga') ->> 'total', '1');
  PERFORM pg_temp.igual('6) e pode informar de novo', pg_temp.informa('dona2', 'nova', k.outra), 'registrada');

  -- 8) recompensa
  PERFORM pg_temp.igual('8) desligada e sem valor', (SELECT c.recompensa_ligada || ' ' || coalesce(c.recompensa_cents::text, 'sem valor') FROM private.brizu_indicacao_config c), 'false sem valor');
  BEGIN
    UPDATE private.brizu_indicacao_config SET recompensa_ligada = true;
    RAISE EXCEPTION '8) ligou sem valor';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- 7) a plataforma
SET LOCAL session_replication_role = replica;
-- pagamento atrasado dentro do período pago: continua assinante
UPDATE public.shops SET plan_status = 'past_due', plan = 'pro', plan_origem = 'stripe', plan_expires_at = now() + interval '5 days',
       cnpj = '11222333000181' WHERE id = pg_temp.id('nova');
UPDATE public.shops SET plan_status = 'active', plan = 'pro', plan_origem = 'manual' WHERE id = pg_temp.id('catalogo');
UPDATE public.shops SET cnpj = '11222333000262' WHERE id = pg_temp.id('outra');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.igual('7) a filial é do mesmo responsável', private.brizu_documento_do_responsavel('11222333000262'), 'cnpj:11222333');
CREATE TEMP TABLE visto ON COMMIT DROP AS
SELECT * FROM jsonb_to_recordset(pg_temp.como(NULL, format('SELECT jsonb_agg(to_jsonb(x)) FROM public.brizu_plataforma_indicacoes(%L) x', pg_temp.id('super')), 'service_role')::jsonb)
  AS t(indicado text, indicador text, criada_em timestamptz, situacao text, motivo text, assinou boolean);
SELECT pg_temp.igual('7) registradas', (SELECT string_agg(concat_ws('|', indicado, indicador, situacao, coalesce(motivo, '-'), assinou), ' ; ' ORDER BY indicado) FROM visto WHERE situacao <> 'recusada'),
  'Prova catalogo|Prova antiga|registrada|-|f ; Prova nova|Prova outra|conferir|mesmo_documento|t');
SELECT pg_temp.igual('7) recusadas', (SELECT string_agg(indicado || '|' || motivo, ' ; ' ORDER BY indicado) FROM visto WHERE situacao = 'recusada'),
  'Prova catalogo|mais_novo ; Prova da_dona|mesma_dona ; Prova da_prof|mesma_equipe ; Prova do_admin|mesma_equipe ; Prova do_email|mesmo_contato ; Prova do_fone|mesmo_contato ; Prova nova|suspenso');

-- 7) assinou: só com plano pago valendo
CREATE FUNCTION pg_temp.assinou(_mudanca text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  EXECUTE 'UPDATE public.shops SET ' || _mudanca || ' WHERE id = pg_temp.id(''nova'')';
  SET LOCAL session_replication_role = origin;
  RETURN pg_temp.como(NULL, format('SELECT bool_or(x.assinou) FROM public.brizu_plataforma_indicacoes(%L) x WHERE x.indicado = ''Prova nova'' AND x.situacao <> ''recusada''', pg_temp.id('super')), 'service_role');
END $$;
SELECT pg_temp.igual('7) atraso na carência', pg_temp.assinou('plan_expires_at = now() - interval ''1 day'''), 'true');
SELECT pg_temp.igual('7) atraso além da carência', pg_temp.assinou('plan_expires_at = now() - interval ''9 days'''), 'false');
SELECT pg_temp.igual('7) em dia', pg_temp.assinou('plan_status = ''active'', plan_expires_at = now() + interval ''9 days'''), 'true');
SELECT pg_temp.igual('7) cancelada', pg_temp.assinou('plan_status = ''canceled'''), 'false');
SELECT pg_temp.igual('7) só no teste grátis', pg_temp.assinou('plan_status = ''active'', plan = ''free'', plan_origem = NULL, plan_expires_at = NULL'), 'false');

-- 9) suporte
SET LOCAL session_replication_role = replica;
INSERT INTO auth.sessions (id, user_id, created_at, updated_at, aal) VALUES
  (pg_temp.id('super_s'), pg_temp.id('super'), now(), now(), 'aal2'), (pg_temp.id('dona_s'), pg_temp.id('dona'), now(), now(), 'aal1'),
  (pg_temp.id('suporte_s'), pg_temp.id('dona'), now(), now(), 'aal1');
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE aberta ON COMMIT DROP AS
SELECT (public.brizu_suporte_preparar(pg_temp.id('super'), pg_temp.id('super_s'), pg_temp.id('dona'), pg_temp.id('antiga'), 'prova') ->> 'id')::uuid AS id;
SELECT public.brizu_suporte_ligar(id, pg_temp.id('suporte_s')) FROM aberta;
DO $$
DECLARE
  v_rotina text; v_sessao text; v text; v_porta text; v_sql text;
BEGIN
  FOREACH v_rotina IN ARRAY ARRAY['brizu_gerar_codigo_de_indicacao(%L)', 'brizu_informar_indicacao(%L, ''ABCDEFGH'')',
                                  'brizu_tirar_indicacao(%L)', 'brizu_indicacoes_do_estabelecimento(%L)'] LOOP
    v_sql := format('SELECT public.' || v_rotina, pg_temp.id('antiga'));
    FOREACH v_sessao IN ARRAY ARRAY['suporte_s', 'dona_s'] LOOP
      PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('dona'), 'session_id', pg_temp.id(v_sessao))::text, true);
      SET SESSION AUTHORIZATION authenticator;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM private.brizu_barrar_porta_no_suporte('/rpc/' || split_part(v_rotina, '(', 1), 'POST');
        v_porta := 'passou';
      EXCEPTION WHEN OTHERS THEN v_porta := SQLERRM;
      END;
      BEGIN
        EXECUTE v_sql;
        v := 'passou';
      EXCEPTION WHEN OTHERS THEN v := SQLERRM;
      END;
      RESET ROLE;
      RESET SESSION AUTHORIZATION;
      PERFORM set_config('request.jwt.claims', '', true);
      PERFORM pg_temp.igual('9) ' || v_sessao || ' em ' || v_rotina, (v_porta <> 'passou')::text || ' ' || v,
        CASE v_sessao WHEN 'dona_s' THEN 'false passou' ELSE 'true forbidden' END);
    END LOOP;
  END LOOP;
END $$;

-- 10) exclusão
SELECT pg_temp.igual('10) as chaves levam a linha', (SELECT string_agg(DISTINCT c.confdeltype::text, '') FROM pg_constraint c
  WHERE c.contype = 'f' AND c.confrelid = 'public.shops'::regclass
    AND c.conrelid IN ('private.brizu_codigos_de_indicacao'::regclass, 'private.brizu_indicacoes_entre_estabelecimentos'::regclass, 'private.brizu_indicacoes_recusadas'::regclass)), 'c');

ROLLBACK;
