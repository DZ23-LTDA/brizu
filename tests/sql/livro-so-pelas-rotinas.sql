-- O navegador não grava no livro (migração 20261124003562), pela API de verdade (roda como supabase_admin; ver
-- scripts/test-db-local.mjs): nenhum papel insere, altera ou apaga em finance_entries, e a dona e a sócia continuam lançando pela
-- rotina. A dona continua lendo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

-- quem roda precisa poder trocar de sessão (supabase_admin). Sem isso a prova para aqui, em vez de seguir e culpar outra coisa
SET LOCAL SESSION AUTHORIZATION authenticator;
RESET SESSION AUTHORIZATION;

CREATE TEMP TABLE pessoas (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO pessoas (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'), ('cliente'), ('plataforma');

DO $prova$
DECLARE
  p record; v_loja uuid; v_linha uuid; c text; v_veio text; v_esperado text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, 'prova-livro-' || id || '@teste.invalid', now() FROM pessoas;
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at)
  SELECT '{barbearia}', id, 'Prova Livro', 'prova-livro-' || replace(id::text, '-', ''), now() + interval '10 days' FROM pessoas WHERE nome = 'dona' RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT v_loja, id, (CASE nome WHEN 'socia' THEN 'owner' WHEN 'admin' THEN 'admin' WHEN 'gerente' THEN 'manager' WHEN 'recepcao' THEN 'reception' ELSE 'professional' END)::public.member_role
    FROM pessoas WHERE nome IN ('socia', 'admin', 'gerente', 'recepcao', 'profissional');
  INSERT INTO public.user_roles (user_id, role) SELECT id, 'super_admin' FROM pessoas WHERE nome = 'plataforma';
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents) VALUES (v_loja, 'income', 700) RETURNING id INTO v_linha;

  FOR p IN SELECT * FROM pessoas LOOP
    FOREACH c IN ARRAY ARRAY[
      format('INSERT INTO public.finance_entries (shop_id, kind, amount_cents, created_by) VALUES (%L, ''income'', 1, %L)', v_loja, p.id),
      format('UPDATE public.finance_entries SET amount_cents = 1 WHERE id = %L', v_linha),
      format('DELETE FROM public.finance_entries WHERE id = %L', v_linha),
      format('SELECT public.brizu_lancar(%L, ''income'', 1, current_date - 1, ''pix'', NULL, NULL, false, gen_random_uuid())', v_loja)] LOOP
      v_veio := 'passou';
      BEGIN
        PERFORM set_config('request.jwt.claims', json_build_object('sub', p.id, 'role', 'authenticated')::text, true);
        EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticator';
        EXECUTE 'SET LOCAL ROLE authenticated';
        EXECUTE c;
      EXCEPTION WHEN OTHERS THEN v_veio := SQLSTATE;
      END;
      RESET SESSION AUTHORIZATION;
      RESET ROLE;
      v_esperado := CASE WHEN c LIKE 'SELECT public.brizu_lancar%' AND p.nome IN ('dona', 'socia') THEN 'passou' ELSE '42501' END;
      IF v_veio <> v_esperado THEN RAISE EXCEPTION 'FALHOU: %, esperado %, veio %: %', p.nome, v_esperado, v_veio, c; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) || ':' || sum(amount_cents) FROM public.finance_entries WHERE shop_id = v_loja) <> '3:702' THEN
    RAISE EXCEPTION 'FALHOU: o livro devia ter a linha original e as duas lançadas pela rotina';
  END IF;
  IF has_any_column_privilege('anon', 'public.finance_entries', 'INSERT, UPDATE') OR has_any_column_privilege('authenticated', 'public.finance_entries', 'INSERT, UPDATE') THEN
    RAISE EXCEPTION 'FALHOU: sobrou permissão de coluna em finance_entries';
  END IF;
END $prova$;

ROLLBACK;
