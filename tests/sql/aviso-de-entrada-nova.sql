-- E-mail quando alguém entra por aparelho novo (20261124003434).
--
-- Prova:
--   * o ATAQUE: quem entra direto no Auth, sem abrir o app, gera o aviso; apresentar segredo inventado, uma ou duas vezes, não o cala;
--   * o aparelho já conhecido cancela só o aviso da própria sessão, e só enquanto nada foi enviado;
--   * uma entrada em aparelho novo gera um aviso; a segunda no mesmo aparelho, nenhum;
--   * conta de WhatsApp sem e-mail, conta na primeira hora e a sexta entrada do dia não geram;
--   * a falha do aviso não impede a entrada; ninguém usa a sessão de outra conta; aparelho sem uso há 12 meses sai.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.entra(_u uuid, _quando timestamptz DEFAULT clock_timestamp()) RETURNS uuid LANGUAGE sql AS $f$
  INSERT INTO auth.sessions (id, user_id, created_at, updated_at, user_agent)
  VALUES (gen_random_uuid(), _u, _quando, _quando, 'Mozilla/5.0 (Windows NT 10.0)') RETURNING id;
$f$;
CREATE FUNCTION pg_temp.apresenta(_u uuid, _sessao uuid, _segredo text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := 'ok';
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', _u, 'session_id', _sessao, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN PERFORM public.brizu_reconhecer_aparelho(_segredo); EXCEPTION WHEN OTHERS THEN v := SQLSTATE; END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.aviso(_sessao uuid) RETURNS text LANGUAGE sql VOLATILE AS $f$
  SELECT coalesce((SELECT estado FROM private.brizu_avisos_por_email WHERE dados ->> 'sessao' = _sessao::text), 'nenhum');
$f$;

DO $$
DECLARE
  v_ana uuid := gen_random_uuid(); v_bia uuid := gen_random_uuid(); v_wa uuid := gen_random_uuid(); v_nova uuid := gen_random_uuid();
  v_celular constant text := repeat('a', 64); v_ladrao constant text := repeat('b', 64);
  v_s uuid; v_t uuid; v_j jsonb; v_r text; v_n int;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, created_at) VALUES
    (v_ana, 'ana-' || v_ana || '@teste.invalid', now(), now() - interval '30 days'),
    (v_bia, 'bia-' || v_bia || '@teste.invalid', now(), now() - interval '30 days'),
    (v_wa, 'wa_5511973343400@dz23.local', now(), now() - interval '30 days'),
    (v_nova, 'nova-' || v_nova || '@teste.invalid', now(), now());

  -- primeira entrada no celular: aviso, reservado enquanto o app se apresenta
  v_s := pg_temp.entra(v_ana);
  IF pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'entrada nova sem aviso'; END IF;
  v_j := public.brizu_avisos_a_enviar(50);
  IF v_j::text LIKE '%' || v_s || '%' THEN RAISE EXCEPTION 'o aviso saiu antes de o app se apresentar'; END IF;
  v_r := pg_temp.apresenta(v_ana, v_s, v_celular);
  v_r := v_r || pg_temp.apresenta(v_ana, v_s, v_celular);
  IF v_r <> 'okok' OR pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'aparelho novo calou o próprio aviso: %', v_r; END IF;

  -- de novo no celular: nada chega
  v_t := pg_temp.entra(v_ana);
  v_r := pg_temp.apresenta(v_ana, v_t, v_celular);
  IF pg_temp.aviso(v_t) <> 'desistido' THEN RAISE EXCEPTION 'aparelho conhecido gerou aviso'; END IF;
  IF pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'cancelou o aviso de outra sessão'; END IF;

  -- o ataque: sem app, e depois com segredo inventado
  v_t := pg_temp.entra(v_ana);
  v_r := pg_temp.apresenta(v_ana, v_t, v_ladrao);
  v_r := pg_temp.apresenta(v_ana, v_t, v_ladrao);
  IF pg_temp.aviso(v_t) <> 'pendente' THEN RAISE EXCEPTION 'segredo inventado calou o aviso'; END IF;
  UPDATE private.brizu_avisos_por_email SET reservado_ate = now() - interval '1 second' WHERE dados ->> 'sessao' = v_t::text;
  v_j := public.brizu_avisos_a_enviar(50);
  IF v_j::text NOT LIKE '%' || v_t || '%' OR v_j::text ~* '"ip"' THEN RAISE EXCEPTION 'o aviso do ataque não saiu: %', v_j; END IF;

  -- duas sessões novas, uma avalizando a outra: a primeira avisa sempre
  v_s := pg_temp.entra(v_ana); v_t := pg_temp.entra(v_ana);
  v_r := pg_temp.apresenta(v_ana, v_t, repeat('c', 64));
  v_r := pg_temp.apresenta(v_ana, v_s, repeat('c', 64));
  IF v_r <> 'ok' OR pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'uma sessão nova avalizou a outra'; END IF;
  -- relógio do Auth 1 hora à frente do banco: o aparelho novo continua avisando
  v_s := pg_temp.entra(v_ana, clock_timestamp() + interval '1 hour');
  v_r := pg_temp.apresenta(v_ana, v_s, repeat('d', 64)) || pg_temp.apresenta(v_ana, v_s, repeat('d', 64));
  IF pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'a diferença de relógio calou o aviso'; END IF;
  DELETE FROM private.brizu_avisos_por_email WHERE user_id = v_ana;

  -- já em envio: não dá mais para cancelar
  v_t := pg_temp.entra(v_ana);
  UPDATE private.brizu_avisos_por_email SET primeira_tentativa_em = now() WHERE dados ->> 'sessao' = v_t::text;
  v_r := pg_temp.apresenta(v_ana, v_t, v_celular);
  IF pg_temp.aviso(v_t) <> 'pendente' THEN RAISE EXCEPTION 'cancelou um aviso já em envio'; END IF;

  -- sessão de outra conta, sessão que não existe e segredo torto
  v_t := pg_temp.entra(v_bia);
  IF pg_temp.apresenta(v_ana, v_t, v_celular) <> '42501' OR pg_temp.apresenta(v_ana, gen_random_uuid(), v_celular) <> '42501'
     OR pg_temp.apresenta(v_ana, v_s, 'curto') <> '22023' THEN
    RAISE EXCEPTION 'aceitou sessão alheia ou segredo torto';
  END IF;
  IF pg_temp.aviso(v_t) <> 'pendente' THEN RAISE EXCEPTION 'a Ana calou o aviso da Bia'; END IF;

  -- a sessão que o servidor abre para conferir um código
  PERFORM public.brizu_sessao_da_conferencia(v_t);
  IF pg_temp.aviso(v_t) <> 'pendente' THEN RAISE EXCEPTION 'calou o aviso de uma sessão viva'; END IF;
  DELETE FROM auth.sessions WHERE id = v_t;
  PERFORM public.brizu_sessao_da_conferencia(v_t);
  IF pg_temp.aviso(v_t) <> 'desistido' THEN RAISE EXCEPTION 'a conferência do código gerou aviso'; END IF;

  -- quem não recebe
  v_s := pg_temp.entra(v_wa); v_t := pg_temp.entra(v_nova);
  IF pg_temp.aviso(v_s) <> 'nenhum' OR pg_temp.aviso(v_t) <> 'nenhum' THEN RAISE EXCEPTION 'aviso para quem não tem e-mail ou acabou de criar a conta'; END IF;
  FOR v_n IN 1..5 LOOP
    v_s := pg_temp.entra(v_bia);
    IF (SELECT (dados ->> 'ultimo_do_dia')::boolean FROM private.brizu_avisos_por_email WHERE dados ->> 'sessao' = v_s::text) IS DISTINCT FROM (v_n = 5) THEN
      RAISE EXCEPTION 'só o quinto aviso diz que é o último (%)', v_n;
    END IF;
  END LOOP;
  IF pg_temp.aviso(v_s) <> 'pendente' THEN RAISE EXCEPTION 'a quinta entrada do dia devia avisar'; END IF;
  v_s := pg_temp.entra(v_bia);
  IF pg_temp.aviso(v_s) <> 'nenhum' THEN RAISE EXCEPTION 'a sexta entrada do dia ainda avisou'; END IF;

  -- no máximo 20 aparelhos por conta
  v_s := pg_temp.entra(v_bia);
  FOR v_n IN 1..25 LOOP v_r := pg_temp.apresenta(v_bia, v_s, lpad(to_hex(v_n), 64, '0')); END LOOP;
  IF (SELECT count(*) FROM private.brizu_aparelhos WHERE user_id = v_bia) <> 20 THEN RAISE EXCEPTION 'guardou aparelho demais'; END IF;

  -- prazo e fim da conta
  UPDATE private.brizu_aparelhos SET visto_em = now() - interval '13 months' WHERE user_id = v_ana;
  PERFORM private.brizu_descartar_vencidos();
  IF EXISTS (SELECT 1 FROM private.brizu_aparelhos WHERE user_id = v_ana) THEN RAISE EXCEPTION 'aparelho de 13 meses ficou'; END IF;
  DELETE FROM auth.users WHERE id = v_bia;
  IF EXISTS (SELECT 1 FROM private.brizu_aparelhos WHERE user_id = v_bia) THEN RAISE EXCEPTION 'aparelho sobrou depois da conta'; END IF;

  -- a fila quebrada não impede ninguém de entrar
  ALTER TABLE private.brizu_avisos_por_email ADD CONSTRAINT quebra_3434 CHECK (tipo <> 'conta.entrada_nova') NOT VALID;
  v_s := pg_temp.entra(v_ana);
  IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_s) THEN RAISE EXCEPTION 'a falha do aviso impediu a entrada'; END IF;

  IF has_function_privilege('anon', 'public.brizu_reconhecer_aparelho(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_sessao_da_conferencia(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.brizu_aparelhos', 'SELECT') THEN
    RAISE EXCEPTION 'aparelhos abertos à API';
  END IF;
END $$;

SELECT 'ok: aviso de entrada por aparelho novo' AS resultado;
ROLLBACK;
