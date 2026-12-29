-- A mudança na equipe e a troca de dona gravam a auditoria na mesma transação (20261124003515): cada caminho com o autor
-- certo, e nenhuma mudança quando o registro falha. Roda numa transação e DESFAZ tudo. Só em banco local/de teste.
BEGIN;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT i.id FROM ids i WHERE i.nome = _n $f$;
CREATE FUNCTION pg_temp.nome(_id uuid) RETURNS text LANGUAGE sql STABLE AS $f$ SELECT coalesce((SELECT i.nome FROM ids i WHERE i.id = _id), '-') $f$;
CREATE FUNCTION pg_temp.igual(_o_que text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU: % = % (esperado %)', _o_que, _veio, _certo; END IF;
END $f$;
-- roda como a API: a pessoa logada, ou o servidor (sem pessoa). 'feito', a resposta, ou ERRO:SQLSTATE:mensagem
CREATE FUNCTION pg_temp.como(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('brizu.ator_da_equipe', '', true);
  PERFORM set_config('request.jwt.claims', CASE WHEN _quem IS NULL THEN '{"role":"service_role"}'
    ELSE jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(_quem))::text END, true);
  BEGIN
    IF _quem IS NULL THEN SET LOCAL ROLE service_role; ELSE SET LOCAL ROLE authenticated; END IF;
    EXECUTE _sql INTO v;
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v := 'ERRO:' || SQLSTATE || ':' || SQLERRM;
  END;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN coalesce(nullif(v, ''), 'feito');
END $f$;
-- o que ficou registrado e ainda não foi lido: ação autor>conta dados
CREATE TEMP TABLE lidos (id uuid PRIMARY KEY) ON COMMIT DROP;
CREATE FUNCTION pg_temp.registros() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  SELECT string_agg(a.action || ' ' || pg_temp.nome(a.actor_id) || '>' || pg_temp.nome(a.target_user_id) || ' '
           || CASE WHEN a.metadata ?| ARRAY['from', 'dona_anterior'] THEN 'antes=' || pg_temp.nome(coalesce(a.metadata ->> 'from', a.metadata ->> 'dona_anterior')::uuid) ELSE a.metadata::text END, ' | ' ORDER BY a.action)
    INTO v FROM public.platform_audit_log a
   WHERE a.target_shop_id IN (SELECT i.id FROM ids i WHERE i.nome LIKE 'loja%') AND a.id NOT IN (SELECT l.id FROM lidos l);
  INSERT INTO lidos SELECT a.id FROM public.platform_audit_log a ON CONFLICT DO NOTHING;
  RETURN coalesce(v, 'nada');
END $f$;
-- tudo o que as mudanças podem mexer
CREATE FUNCTION pg_temp.estado() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT concat_ws(' / ',
    (SELECT string_agg(pg_temp.nome(m.shop_id) || ':' || pg_temp.nome(m.user_id) || ':' || m.role, ' ' ORDER BY m.shop_id, m.user_id)
       FROM public.shop_members m WHERE m.shop_id IN (SELECT i.id FROM ids i)),
    (SELECT string_agg(pg_temp.nome(s.id) || '=' || pg_temp.nome(s.owner_id) || ':' || coalesce(s.claim_status, ''), ' ' ORDER BY s.id) FROM public.shops s WHERE s.id IN (SELECT i.id FROM ids i)),
    (SELECT string_agg(pg_temp.nome(p.id) || '=' || pg_temp.nome(p.user_id), ' ' ORDER BY p.id) FROM public.professionals p WHERE p.id IN (SELECT i.id FROM ids i)),
    (SELECT count(*) FROM public.convites_de_equipe c WHERE c.shop_id = pg_temp.id('loja')),
    (SELECT string_agg(i.status, ' ') FROM public.shop_claim_invites i WHERE i.shop_id = pg_temp.id('loja_posse')),
    (SELECT count(*) FROM public.platform_audit_log))
$f$;
CREATE FUNCTION pg_temp.trocar_dona(_ator uuid, _loja uuid, _nova text, _esperada text, _caminho text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(NULL, format('SELECT public.brizu_plataforma_trocar_dona(%L, %L, %L, %L, %L, ''venda'', ''p@teste.invalid'', ''10.0.0.1'', ''navegador'')',
    _ator, _loja, pg_temp.id(_nova), pg_temp.id(_esperada), _caminho))
$f$;

INSERT INTO ids (nome) VALUES ('plataforma'), ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('rita'), ('beto'), ('ana'), ('caio'),
  ('bia'), ('pedro'), ('nova'), ('importador'), ('cliente'), ('estranho'), ('ex_membro'), ('loja'), ('loja_posse'), ('loja_fim'), ('ficha');
DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT i.id, 'prova-3515-' || i.nome || '@teste.invalid', now() FROM ids i WHERE i.nome NOT LIKE 'loja%' AND i.nome <> 'ficha';
  INSERT INTO public.user_roles (user_id, role) VALUES (pg_temp.id('plataforma'), 'super_admin');
  INSERT INTO public.shops (ramos, id, owner_id, name, slug, claim_status) VALUES
    (ARRAY['barbearia'], pg_temp.id('loja'), pg_temp.id('dona'), 'Prova 3515', 'prova-3515-a', 'claimed'),
    (ARRAY['barbearia'], pg_temp.id('loja_posse'), pg_temp.id('importador'), 'Prova 3515', 'prova-3515-b', 'invited'),
    (ARRAY['barbearia'], pg_temp.id('loja_fim'), pg_temp.id('estranho'), 'Prova 3515', 'prova-3515-c', 'claimed');
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (pg_temp.id('loja'), pg_temp.id('dona'), 'owner'), (pg_temp.id('loja'), pg_temp.id('socia'), 'owner'), (pg_temp.id('loja'), pg_temp.id('admin'), 'admin'),
    (pg_temp.id('loja'), pg_temp.id('gerente'), 'manager'), (pg_temp.id('loja'), pg_temp.id('recepcao'), 'reception'),
    (pg_temp.id('loja'), pg_temp.id('rita'), 'reception'), (pg_temp.id('loja'), pg_temp.id('beto'), 'professional'),
    (pg_temp.id('loja'), pg_temp.id('pedro'), 'professional'), (pg_temp.id('loja_fim'), pg_temp.id('estranho'), 'owner'),
    (pg_temp.id('loja_fim'), pg_temp.id('cliente'), 'manager');
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (pg_temp.id('ficha'), pg_temp.id('loja'), 'Caio Prova', true);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, status, expires_at) VALUES (pg_temp.id('loja_posse'), 'posse-3515', 'active', now() + interval '1 day');
  PERFORM public.brizu_emitir_convite_de_equipe(pg_temp.id('loja'), 'prova-3515-ana@teste.invalid', 'reception', NULL, 'h-3515-ana', now() + interval '1 day', pg_temp.id('dona'));
  PERFORM public.brizu_emitir_convite_de_equipe(pg_temp.id('loja'), 'prova-3515-caio@teste.invalid', 'professional', pg_temp.id('ficha'), 'h-3515-caio', now() + interval '1 day', pg_temp.id('dona'));
  INSERT INTO lidos SELECT a.id FROM public.platform_audit_log a;
END $$;

-- os caminhos, na ordem: quem chama (nulo = o servidor), o pedido, a resposta e o que fica registrado
CREATE TEMP TABLE passos (n int PRIMARY KEY, o_que text, quem text, pedido text, resposta text, registro text) ON COMMIT DROP;
INSERT INTO passos VALUES
 (1, 'a dona retira alguém', 'dona', format('WITH d AS (DELETE FROM public.shop_members WHERE shop_id = %L AND user_id = %L RETURNING 1) SELECT count(*) FROM d', pg_temp.id('loja'), pg_temp.id('rita')),
  '1', 'equipe.saiu dona>rita {"papel": "reception"}'),
 (2, 'a pessoa sai', 'beto', format('SELECT public.brizu_sair_da_equipe(%L)', pg_temp.id('loja')), 'feito', 'equipe.saiu beto>beto {"papel": "professional"}'),
 (3, 'aceita o convite', NULL, format('SELECT public.brizu_aceitar_convite_de_equipe(''h-3515-ana'', %L) ->> ''ok''', pg_temp.id('ana')), 'true', 'equipe.entrou ana>ana {"papel": "reception"}'),
 (4, 'aceita o convite da ficha', NULL, format('SELECT public.brizu_aceitar_convite_de_equipe(''h-3515-caio'', %L) ->> ''ok''', pg_temp.id('caio')), 'true', 'equipe.entrou caio>caio {"papel": "professional"}'),
 (5, 'a dona solta a conta da ficha', NULL, format('SELECT public.revogar_acesso_do_profissional(%L, %L, %L, %L) ->> ''removeu_membro''', pg_temp.id('loja'), pg_temp.id('ficha'), pg_temp.id('caio'), pg_temp.id('dona')),
  'true', 'equipe.saiu dona>caio {"papel": "professional"}'),
 (6, 'assume por convite de posse', NULL, format('SELECT ok FROM public.redeem_shop_claim_invite(''posse-3515'', %L, ARRAY[''barbearia''])', pg_temp.id('bia')), 'true', 'equipe.entrou bia>bia {"papel": "owner"} | equipe.posse_passou bia>bia antes=importador'),
 (7, 'papel mudado sem ninguém informado', NULL, format('UPDATE public.shop_members SET role = ''manager'' WHERE shop_id = %L AND user_id = %L RETURNING role', pg_temp.id('loja'), pg_temp.id('ana')),
  'manager', 'equipe.papel_mudou ->ana {"de": "reception", "para": "manager"}'),
 (8, 'gravação que não muda nada', NULL, format('UPDATE public.shop_members SET role = role WHERE shop_id = %L AND user_id = %L RETURNING role', pg_temp.id('loja'), pg_temp.id('ana')), 'manager', 'nada'),
 (9, 'a plataforma troca a dona', NULL, format('SELECT public.brizu_plataforma_trocar_dona(%L, %L, %L, %L, ''trocar'', ''venda'', ''p@teste.invalid'', ''10.0.0.1'', ''navegador'')', pg_temp.id('plataforma'), pg_temp.id('loja'), pg_temp.id('nova'), pg_temp.id('dona')),
  'trocada', 'equipe.entrou plataforma>nova {"papel": "owner"} | equipe.posse_passou plataforma>nova antes=dona | equipe.saiu plataforma>dona {"papel": "owner"} | shop.change_owner plataforma>nova antes=dona'),
 (10, 'recria o owner com quem já era da equipe', NULL, format('SELECT public.brizu_plataforma_trocar_dona(%L, %L, %L, %L, ''recuperar'')', pg_temp.id('plataforma'), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('nova')),
  'trocada', 'equipe.papel_mudou plataforma>ana {"de": "manager", "para": "owner"} | equipe.posse_passou plataforma>ana antes=nova | equipe.saiu plataforma>nova {"papel": "owner"} | recovery.recreate_owner plataforma>ana antes=nova'),
 (11, 'recria o owner com a mesma dona', NULL, format('SELECT public.brizu_plataforma_trocar_dona(%L, %L, %L, %L, ''recuperar'')', pg_temp.id('plataforma'), pg_temp.id('loja'), pg_temp.id('ana'), pg_temp.id('ana')),
  'trocada', 'recovery.recreate_owner plataforma>ana antes=ana');

-- 1. cada caminho: com a auditoria fora do ar nada muda, e a pessoa lê isso; com ela de volta, o registro tem o autor certo
DO $$
DECLARE p record; v_antes text; v text;
BEGIN
  FOR p IN SELECT * FROM passos ORDER BY n LOOP
    IF p.registro <> 'nada' THEN
      v_antes := pg_temp.estado();
      ALTER TABLE public.platform_audit_log ADD CONSTRAINT prova_fora_do_ar CHECK (false) NOT VALID;
      v := pg_temp.como(p.quem, p.pedido);
      ALTER TABLE public.platform_audit_log DROP CONSTRAINT prova_fora_do_ar;
      IF p.n = 11 THEN
        PERFORM pg_temp.igual(p.o_que || ', sem auditoria', left(v, 10), 'ERRO:23514');
      ELSE
        PERFORM pg_temp.igual(p.o_que || ', sem auditoria', v, 'ERRO:P0001:Não foi possível registrar a mudança na equipe. Nada mudou. Tente de novo.');
      END IF;
      PERFORM pg_temp.igual(p.o_que || ', sem auditoria: o que mudou', pg_temp.estado(), v_antes);
    END IF;
    PERFORM pg_temp.igual(p.o_que, pg_temp.como(p.quem, p.pedido), p.resposta);
    PERFORM pg_temp.igual(p.o_que || ': registro', pg_temp.registros(), p.registro);
  END LOOP;
END $$;

-- 2. o registro da troca traz motivo, IP e navegador, e nenhum e-mail nos dados
SELECT pg_temp.igual('troca', string_agg(concat_ws(' ', a.reason, a.actor_email, a.ip_address, a.user_agent, (SELECT string_agg(k, ',') FROM jsonb_object_keys(a.metadata) k)), ''),
  'venda p@teste.invalid 10.0.0.1 navegador from') FROM public.platform_audit_log a WHERE a.target_shop_id = pg_temp.id('loja') AND a.action = 'shop.change_owner';
SELECT pg_temp.igual('a nova dona tem a função', count(*)::text, '1') FROM public.user_roles r WHERE r.user_id = pg_temp.id('ana') AND r.role = 'owner';

-- 3. só super_admin troca a dona, seja qual for o papel no estabelecimento. Dona esperada errada, e o que não existe: nada
DO $$
DECLARE x text; v_antes text := pg_temp.estado();
BEGIN
  FOREACH x IN ARRAY ARRAY['ana', 'socia', 'admin', 'gerente', 'recepcao', 'pedro', 'cliente', 'estranho', 'ex_membro', 'ninguem'] LOOP
    PERFORM pg_temp.igual(x || ' troca a dona', pg_temp.trocar_dona(pg_temp.id(x), pg_temp.id('loja'), 'nova', 'ana', 'trocar'), 'ERRO:42501:so_super_admin');
  END LOOP;
  PERFORM pg_temp.igual('dona esperada errada', pg_temp.trocar_dona(pg_temp.id('plataforma'), pg_temp.id('loja'), 'nova', 'dona', 'trocar'), 'dona_mudou');
  PERFORM pg_temp.igual('sem a dona esperada', pg_temp.trocar_dona(pg_temp.id('plataforma'), pg_temp.id('loja'), 'nova', 'ninguem', 'trocar'), 'dona_mudou');
  PERFORM pg_temp.igual('não existe', pg_temp.trocar_dona(pg_temp.id('plataforma'), gen_random_uuid(), 'nova', 'ana', 'trocar'), 'nao_existe');
  PERFORM pg_temp.igual('sem nova dona', pg_temp.trocar_dona(pg_temp.id('plataforma'), pg_temp.id('loja'), 'ninguem', 'ana', 'trocar'), 'ERRO:22023:pedido_invalido');
  PERFORM pg_temp.igual('caminho inventado', pg_temp.trocar_dona(pg_temp.id('plataforma'), pg_temp.id('loja'), 'nova', 'ana', 'outro'), 'ERRO:22023:pedido_invalido');
  PERFORM pg_temp.igual('caminho nulo', pg_temp.trocar_dona(pg_temp.id('plataforma'), pg_temp.id('loja'), 'nova', 'ana', NULL), 'ERRO:22023:pedido_invalido');
  PERFORM pg_temp.igual('nada mudou nas recusas', pg_temp.estado(), v_antes);
END $$;

-- 4. quem está na equipe não grava, não altera e não apaga registro pela API
DO $$
DECLARE x text; v_antes text := pg_temp.estado();
BEGIN
  FOREACH x IN ARRAY ARRAY['ana', 'socia', 'admin', 'gerente', 'recepcao', 'pedro', 'cliente', 'estranho', 'plataforma'] LOOP
    PERFORM pg_temp.igual(x || ' grava', left(pg_temp.como(x, format('INSERT INTO public.platform_audit_log (action, target_shop_id) VALUES (''equipe.saiu'', %L) RETURNING 1', pg_temp.id('loja'))), 10), 'ERRO:42501');
    PERFORM pg_temp.igual(x || ' altera', pg_temp.como(x, 'WITH u AS (UPDATE public.platform_audit_log SET actor_id = NULL RETURNING 1) SELECT count(*) FROM u'), 'ERRO:42501:permission denied for table platform_audit_log');
    PERFORM pg_temp.igual(x || ' apaga', pg_temp.como(x, 'WITH d AS (DELETE FROM public.platform_audit_log RETURNING 1) SELECT count(*) FROM d'), 'ERRO:42501:permission denied for table platform_audit_log');
  END LOOP;
  PERFORM pg_temp.igual('nada mudou pela API', pg_temp.estado(), v_antes);
END $$;

-- 5. conta excluída: a exclusão termina, e a saída diz por quê, sem autor, mesmo com a própria pessoa logada
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('pedro'))::text, true);
  PERFORM set_config('brizu.ator_da_equipe', '', true);
  DELETE FROM auth.users WHERE id = pg_temp.id('pedro');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM pg_temp.igual('conta excluída', pg_temp.registros(), 'equipe.saiu ->pedro {"por": "conta_excluida", "papel": "professional"}');
END $$;

-- 6. estabelecimento excluído: a exclusão termina, e ninguém "saiu"
DO $$
BEGIN
  DELETE FROM public.shops WHERE id = pg_temp.id('loja_fim');
  PERFORM pg_temp.igual('estabelecimento excluído', (SELECT count(*)::text FROM public.shop_members WHERE shop_id = pg_temp.id('loja_fim')), '0');
  PERFORM pg_temp.igual('estabelecimento excluído: registro', pg_temp.registros(), 'nada');
END $$;

-- 7. quem executa a rotina, e como o gatilho roda
SELECT pg_temp.igual('execução', concat_ws(' ', has_function_privilege('anon', f, 'EXECUTE'), has_function_privilege('authenticated', f, 'EXECUTE'), has_function_privilege('service_role', f, 'EXECUTE')), 'f f t')
  FROM (SELECT 'public.brizu_plataforma_trocar_dona(uuid,uuid,uuid,uuid,text,text,text,text,text)'::regprocedure::oid AS f) x;
SELECT pg_temp.igual('gatilho', concat_ws(' ', p.prosecdef, p.proowner::regrole, p.proconfig::text), 't postgres {"search_path=\"\""}')
  FROM pg_proc p WHERE p.oid = 'private.brizu_auditar_equipe()'::regprocedure;

ROLLBACK;
