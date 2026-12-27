-- Toda função que decide permissão responde sim ou não, nunca NULO: "IF NOT is_shop_owner(...)" com nulo deixa passar.
-- Este arquivo roda numa conexão nova, sem nenhum pedido anterior: a primeira conferência prova isso.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
-- dz23_can_write fica de fora: ela libera de propósito a manutenção direta no banco, que é como este arquivo roda. A decisão dela para a
-- API é a de brizu_loja_aceita_escrita, conferida aqui.
BEGIN;

DO $$
DECLARE
  f record;
  s record;
  a record;
  v_resposta boolean;
  v_total integer := 0;
  v_erros text := '';
  v_loja uuid := gen_random_uuid();
  v_pessoa uuid := gen_random_uuid();
BEGIN
  IF current_setting('brizu.sem_suporte', true) IS NOT NULL OR current_setting('request.jwt.claims', true) IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: a conexão não é nova';
  END IF;
  FOR s IN SELECT * FROM (VALUES
      ('conexão nova, sem token', NULL),
      ('token vazio', ''),
      ('visitante', '{"role": "anon"}'),
      ('pessoa logada sem estabelecimento', jsonb_build_object('role', 'authenticated', 'sub', v_pessoa, 'session_id', gen_random_uuid())::text)
    ) x (situacao, claims)
  LOOP
    IF s.claims IS NOT NULL THEN
      PERFORM set_config('request.jwt.claims', s.claims, true);
    END IF;
    FOR f IN
      SELECT p.oid::regprocedure AS nome, p.oid::regproc AS chama, p.pronargs AS n,
             (SELECT string_agg(CASE t WHEN 'uuid'::regtype THEN CASE i WHEN 1 THEN '$1' ELSE '$2' END ELSE '$3' END, ', ' ORDER BY i)
                FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY u (t, i)) AS argumentos
        FROM pg_proc p JOIN pg_namespace e ON e.oid = p.pronamespace
       WHERE e.nspname IN ('public', 'private') AND p.prorettype = 'boolean'::regtype AND p.prokind = 'f' AND NOT p.proretset
         AND (p.proname ~ '^is_shop_' OR p.proname LIKE 'brizu\_pode\_%' OR p.proname LIKE 'can\_manage%'
              OR p.proname IN ('brizu_dona_da_loja', 'is_super_admin', 'brizu_loja_aceita_escrita'))
         AND p.proargtypes::oid[] <@ ARRAY['uuid'::regtype::oid, 'boolean'::regtype::oid]
    LOOP
      FOR a IN SELECT * FROM (VALUES
          ('tudo nulo', NULL::uuid, NULL::uuid), ('estabelecimento nulo', NULL, v_pessoa), ('pessoa nula', v_loja, NULL),
          ('os dois inexistentes', v_loja, v_pessoa)) y (caso, loja, pessoa)
      LOOP
        BEGIN
          EXECUTE format('SELECT %s(%s)', f.chama, f.argumentos) INTO v_resposta USING a.loja, a.pessoa, true;
        EXCEPTION WHEN insufficient_privilege THEN
          -- recusar com erro também não deixa passar
          v_resposta := false;
        END;
        v_total := v_total + 1;
        IF v_resposta IS DISTINCT FROM false THEN
          v_erros := v_erros || format(E'\n  %s, %s, %s: %s', f.nome, s.situacao, a.caso, coalesce(v_resposta::text, 'NULO'));
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF v_erros <> '' THEN
    RAISE EXCEPTION 'FALHOU: função de permissão que não respondeu falso:%', v_erros;
  END IF;
  -- 12 funções no mínimo, em 4 situações e 4 casos: se o filtro deixar de achar, a prova não vale
  IF v_total < 12 * 16 THEN
    RAISE EXCEPTION 'FALHOU: só % conferências; o filtro perdeu função', v_total;
  END IF;
END $$;

ROLLBACK;
