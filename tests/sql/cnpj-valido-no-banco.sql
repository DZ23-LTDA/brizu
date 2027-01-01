-- R66 (20261124003602): o banco recusa CNPJ inválido, com a mesma regra da tela, e cadastro antigo não trava outra edição.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: sem o gatilho, sem a lista de caracteres da máscara, ou conferindo também o CNPJ que não mudou, este
-- arquivo REPROVA.
BEGIN;

-- O erro de um comando, ou 'ok'. Como a API: papel authenticated, com a conta de quem edita.
CREATE FUNCTION pg_temp.tenta(_uid uuid, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  PERFORM set_config('request.jwt.claim.sub', _uid::text, true);
  SET LOCAL ROLE authenticated;
  EXECUTE _sql;
  RESET ROLE;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_loja uuid;
  c record;
  v_r text;
BEGIN
  -- 1. a regra (a mesma lista de tests/fixtures/cnpjs.json)
  FOR c IN
    SELECT * FROM (VALUES
      -- casos:inicio
      ('11222333000181', true),
      ('11.222.333/0001-81', true),
      ('11 222 333 0001 81', true),
      (' 11222333000181 ', true),
      (E'\u00a011222333000181', true),
      (E'\ufeff11.222.333/0001-81\t', true),
      (E'11222333\u200b000181', false),
      (E'\u00a0', false),
      ('11444777000161', true),
      ('12ABC34501DE35', true),
      ('12.ABC.345/01DE-35', true),
      ('12abc34501de35', true),
      ('11222333000182', false),
      ('11222333000191', false),
      ('12.ABC.345/01DE-36', false),
      ('12ABC34501DE3', false),
      ('12ABC34501DEA5', false),
      ('1122233300018', false),
      ('112223330001811', false),
      ('00000000000000', false),
      ('11111111111111', false),
      ('52998224725', false),
      ('11.222.333/0001-81!', false),
      ('11.222.333/0001-81"', false),
      ('11_222_333_0001_81', false),
      ('./-', false),
      ('123', false),
      ('', false)
      -- casos:fim
    ) AS t(cnpj, valido) LOOP
    IF private.brizu_cnpj_valido(c.cnpj) IS DISTINCT FROM c.valido THEN
      RAISE EXCEPTION 'FALHOU: a regra do banco discorda da tela em "%"', c.cnpj;
    END IF;
  END LOOP;

  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_dona, 'cnpj-' || v_dona || '@teste.invalid');
  INSERT INTO public.shops (owner_id, name, slug, claim_status, ramos)
  VALUES (v_dona, 'Estúdio CNPJ', 'prova-cnpj-' || replace(v_dona::text, '-', ''), 'claimed', ARRAY['salao']) RETURNING id INTO v_loja;
  SET LOCAL session_replication_role = origin;

  -- 2. o ataque: a dona grava CNPJ torto direto pela API
  FOREACH v_r IN ARRAY ARRAY['11222333000182', '123', '11.222.333/0001-81!', './-'] LOOP
    IF pg_temp.tenta(v_dona, format('UPDATE public.shops SET cnpj = %L WHERE id = %L', v_r, v_loja)) NOT LIKE '23514 CNPJ inválido%' THEN
      RAISE EXCEPTION 'FALHOU: gravou o CNPJ "%"', v_r;
    END IF;
  END LOOP;
  -- os que valem, e o vazio
  FOREACH v_r IN ARRAY ARRAY['11222333000181', '12ABC34501DE35', '', E' \t\u00a0', NULL] LOOP
    IF pg_temp.tenta(v_dona, format('UPDATE public.shops SET cnpj = %L WHERE id = %L', v_r, v_loja)) IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'FALHOU: recusou o CNPJ "%"', v_r;
    END IF;
    -- num IF à parte: no mesmo, a subconsulta leria o banco de antes do UPDATE
    IF (SELECT s.cnpj FROM public.shops s WHERE s.id = v_loja) IS DISTINCT FROM v_r THEN
      RAISE EXCEPTION 'FALHOU: não gravou o CNPJ "%"', v_r;
    END IF;
  END LOOP;

  -- 3. nascer com CNPJ torto também não
  BEGIN
    INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos)
    VALUES (v_dona, 'Torto', 'prova-cnpj-t-' || replace(v_dona::text, '-', ''), '11222333000182', ARRAY['salao']);
    RAISE EXCEPTION 'FALHOU: criou com CNPJ inválido';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- 4. cadastro antigo inválido: outra edição passa, com o CNPJ igual ou sem a máscara; trocar por outro inválido não
  SET LOCAL session_replication_role = replica;
  UPDATE public.shops SET cnpj = '11.222.333/0001-82' WHERE id = v_loja;
  SET LOCAL session_replication_role = origin;
  IF pg_temp.tenta(v_dona, format('UPDATE public.shops SET name = %L WHERE id = %L', 'Nome novo', v_loja)) IS DISTINCT FROM 'ok'
     OR pg_temp.tenta(v_dona, format('UPDATE public.shops SET name = %L, cnpj = %L WHERE id = %L', 'Nome dois', '11.222.333/0001-82', v_loja)) IS DISTINCT FROM 'ok'
     OR pg_temp.tenta(v_dona, format('UPDATE public.shops SET name = %L, cnpj = %L WHERE id = %L', 'Nome três', '11222333000182', v_loja)) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: o CNPJ antigo travou outra edição';
  END IF;
  IF pg_temp.tenta(v_dona, format('UPDATE public.shops SET cnpj = %L WHERE id = %L', '11222333000183', v_loja)) NOT LIKE '23514%'
     OR pg_temp.tenta(v_dona, format('UPDATE public.shops SET cnpj = %L WHERE id = %L', '11222333000182!', v_loja)) NOT LIKE '23514%' THEN
    RAISE EXCEPTION 'FALHOU: trocou um CNPJ inválido por outro';
  END IF;
END $$;

ROLLBACK;
