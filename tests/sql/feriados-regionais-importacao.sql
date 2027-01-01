-- Importação dos feriados estaduais e municipais (20261124002740).
--
-- Arquivos pequenos e sintéticos no formato da fonte (feriados-brasil), no ano
-- 2031, para não depender da carga real. Prova:
--   * carga boa: entra estadual e municipal; sai data nacional, o repetido do
--     mesmo dia vira uma linha (nomes juntos), a linha ESTADUAL do arquivo
--     municipal coberta pelo estadual sai e a não coberta fica como feriado da
--     cidade; o resumo e a tabela de cargas dizem isso;
--   * recarregar o ano troca o ano inteiro;
--   * cada erro (formato, data inexistente, outro ano, UF, código, tipo, vazio,
--     ou nada sobrando depois de tirar os nacionais) recusa a carga INTEIRA e o
--     que havia continua igual;
--   * authenticated lê as tabelas e não executa a importação nem grava.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.carga(_e jsonb, _m jsonb) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r jsonb;
BEGIN
  r := private.brizu_importar_feriados_regionais(2031, 'teste', 'v-teste', _e, _m);
  RETURN r::text;
EXCEPTION WHEN OTHERS THEN
  RETURN 'erro:' || SQLERRM;
END $f$;

CREATE FUNCTION pg_temp.f(_data text, _nome text, _tipo text, _uf text, _cod integer DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('data', _data, 'nome', _nome, 'tipo', _tipo, 'descricao', '',
                            'uf', _uf, 'codigo_ibge', _cod)
$f$;

DO $$
DECLARE
  v_e jsonb;
  v_m jsonb;
  v_res text;
  v_r jsonb;
  v_casos text[][];
  v_i int;
  v_n bigint;
BEGIN
  v_e := jsonb_build_array(
    pg_temp.f('09/07/2031', 'Revolução Constitucionalista', 'ESTADUAL', 'SP'),
    pg_temp.f('23/04/2031', 'Dia de São Jorge', 'ESTADUAL', 'RJ'),
    pg_temp.f('01/01/2031', 'Confraternização', 'ESTADUAL', 'SP'));            -- nacional: sai
  v_m := jsonb_build_array(
    pg_temp.f('08/12/2031', 'Nossa Senhora da Conceição', 'MUNICIPAL', 'SP', 3509502),
    pg_temp.f('08/12/2031', 'Padroeira', 'MUNICIPAL', 'SP', 3509502),          -- mesmo dia: junta
    pg_temp.f('23/04/2031', 'Dia de São Jorge', 'ESTADUAL', 'RJ', 3304557),    -- coberto: sai
    pg_temp.f('19/03/2031', 'São José', 'ESTADUAL', 'CE', 2303709),            -- não coberto: fica
    pg_temp.f('25/12/2031', 'Natal', 'MUNICIPAL', 'SP', 3509502));             -- nacional: sai

  -- 1) carga boa
  v_res := pg_temp.carga(v_e, v_m);
  IF v_res LIKE 'erro:%' THEN
    RAISE EXCEPTION 'a carga boa foi recusada: %', v_res;
  END IF;
  v_r := v_res::jsonb;
  IF v_r <> jsonb_build_object('ano', 2031, 'estaduais', 2, 'municipais', 2, 'descartados',
       jsonb_build_object('data_nacional', 2, 'repetidos_no_mesmo_dia', 1,
                          'estadual_no_municipal_ja_coberto', 1)) THEN
    RAISE EXCEPTION 'resumo errado: %', v_r;
  END IF;
  IF (SELECT nome FROM public.brizu_feriados_regionais
       WHERE ano = 2031 AND codigo_ibge = 3509502 AND data = '2031-12-08')
     IS DISTINCT FROM 'Nossa Senhora da Conceição / Padroeira' THEN
    RAISE EXCEPTION 'o repetido do mesmo dia devia juntar os nomes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                  WHERE ano = 2031 AND tipo = 'municipal' AND codigo_ibge = 2303709 AND data = '2031-03-19')
     OR NOT EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                     WHERE ano = 2031 AND tipo = 'estadual' AND uf = 'SP' AND codigo_ibge IS NULL
                       AND data = '2031-07-09')
     OR EXISTS (SELECT 1 FROM public.brizu_feriados_regionais
                 WHERE ano = 2031 AND data IN ('2031-01-01', '2031-12-25')) THEN
    RAISE EXCEPTION 'linhas da carga boa erradas';
  END IF;
  IF (SELECT versao || '|' || estaduais || '|' || municipais FROM public.brizu_feriados_regionais_cargas
       WHERE ano = 2031) <> 'v-teste|2|2' THEN
    RAISE EXCEPTION 'a tabela de cargas devia registrar a versão e as contagens';
  END IF;

  -- 2) recarregar troca o ano inteiro
  v_res := pg_temp.carga(jsonb_build_array(v_e -> 0), jsonb_build_array(v_m -> 0));
  IF v_res LIKE 'erro:%' OR (SELECT count(*) FROM public.brizu_feriados_regionais WHERE ano = 2031) <> 2 THEN
    RAISE EXCEPTION 'recarregar devia deixar só as 2 linhas novas, veio % / %', v_res,
      (SELECT count(*) FROM public.brizu_feriados_regionais WHERE ano = 2031);
  END IF;

  -- 3) cada erro recusa a carga inteira e não mexe no que havia
  v_casos := ARRAY[
    ARRAY['data fora do formato', jsonb_build_array(pg_temp.f('9/7/2031', 'X', 'ESTADUAL', 'SP'))::text, v_m::text],
    ARRAY['data inexistente', jsonb_build_array(pg_temp.f('31/02/2031', 'X', 'ESTADUAL', 'SP'))::text, v_m::text],
    ARRAY['data de outro ano', jsonb_build_array(pg_temp.f('09/07/2030', 'X', 'ESTADUAL', 'SP'))::text, v_m::text],
    ARRAY['UF inexistente', jsonb_build_array(pg_temp.f('09/07/2031', 'X', 'ESTADUAL', 'ZZ'))::text, v_m::text],
    ARRAY['tipo MUNICIPAL no arquivo estadual', jsonb_build_array(pg_temp.f('09/07/2031', 'X', 'MUNICIPAL', 'SP'))::text, v_m::text],
    ARRAY['feriado estadual com código', jsonb_build_array(pg_temp.f('09/07/2031', 'X', 'ESTADUAL', 'SP', 3509502))::text, v_m::text],
    ARRAY['sem nome', jsonb_build_array(pg_temp.f('09/07/2031', ' ', 'ESTADUAL', 'SP'))::text, v_m::text],
    ARRAY['código IBGE ausente', v_e::text, jsonb_build_array(pg_temp.f('08/12/2031', 'X', 'MUNICIPAL', 'SP'))::text],
    ARRAY['código IBGE inexistente', v_e::text, jsonb_build_array(pg_temp.f('08/12/2031', 'X', 'MUNICIPAL', 'SP', 9999999))::text],
    ARRAY['não é da UF', v_e::text, jsonb_build_array(pg_temp.f('08/12/2031', 'X', 'MUNICIPAL', 'RJ', 3509502))::text],
    ARRAY['tipo FACULTATIVO no arquivo municipal', v_e::text, jsonb_build_array(pg_temp.f('08/12/2031', 'X', 'FACULTATIVO', 'SP', 3509502))::text],
    ARRAY['não é um objeto', v_e::text, '[1]'],
    ARRAY['arquivo vazio', '[]', v_m::text],
    ARRAY['listas JSON', '{}', v_m::text],
    -- só data nacional no estadual: depois da limpeza não sobra nada, e o ano não é trocado por nada
    ARRAY['sobrou 0 estadual', jsonb_build_array(pg_temp.f('01/01/2031', 'Confraternização', 'ESTADUAL', 'SP'))::text, v_m::text]];
  FOR v_i IN 1 .. array_length(v_casos, 1) LOOP
    -- uma linha boa junto da ruim: a boa também não entra
    v_res := pg_temp.carga(v_casos[v_i][2]::jsonb, v_casos[v_i][3]::jsonb);
    IF v_res NOT LIKE 'erro:%' || v_casos[v_i][1] || '%' THEN
      RAISE EXCEPTION 'caso "%": devia recusar com essa mensagem, veio %', v_casos[v_i][1], v_res;
    END IF;
    IF (SELECT count(*) FROM public.brizu_feriados_regionais WHERE ano = 2031) <> 2
       OR (SELECT versao FROM public.brizu_feriados_regionais_cargas WHERE ano = 2031) <> 'v-teste' THEN
      RAISE EXCEPTION 'caso "%": a carga recusada mexeu nos dados', v_casos[v_i][1];
    END IF;
  END LOOP;

  -- 4) authenticated lê e não importa nem grava
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.brizu_feriados_regionais WHERE ano = 2031;
  BEGIN
    PERFORM private.brizu_importar_feriados_regionais(2031, 'x', 'x', '[]', '[]');
    v_res := 'executou';
  EXCEPTION WHEN insufficient_privilege THEN
    v_res := 'barrado';
  END;
  BEGIN
    INSERT INTO public.brizu_feriados_regionais (ano, data, nome, tipo, uf)
    VALUES (2031, '2031-05-05', 'X', 'estadual', 'SP');
    v_res := v_res || ',gravou';
  EXCEPTION WHEN insufficient_privilege THEN
    v_res := v_res || ',barrado';
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_n <> 2 OR v_res <> 'barrado,barrado' THEN
    RAISE EXCEPTION 'authenticated devia ler 2 e não importar nem gravar, veio % e %', v_n, v_res;
  END IF;

  RAISE NOTICE 'feriados-regionais-importacao: OK';
END $$;

ROLLBACK;
