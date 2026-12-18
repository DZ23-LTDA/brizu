-- Feriados estaduais e municipais (fatia 2 do G0-feriados-estaduais-e-municipais).
--
-- Fonte: o conjunto aberto feriados-brasil (github.com/joaopbini/feriados-brasil,
-- licença MIT, (c) João Felipe Pizzolotto Bini), arquivos por ano em
-- dados/feriados/{estadual,municipal}/json/AAAA.json. Os nacionais continuam
-- vindo da BrasilAPI e de brizu_feriados_nacionais.
--
-- 1) public.brizu_feriados_regionais: um feriado estadual (UF) ou municipal
--    (código IBGE) por dia. Dado público de referência: authenticated só lê.
--    Nunca fecha a agenda sozinho: a tela oferece como sugestão (fatia 3).
-- 2) public.brizu_feriados_regionais_cargas: o que foi carregado por ano
--    (versão da fonte, contagens), para a tela saber se o ano tem dado.
-- 3) private.brizu_importar_feriados_regionais(ano, fonte, versão, estaduais,
--    municipais): recebe os dois arquivos do ano como vieram (JSON) e, numa
--    transação só, valida tudo e troca o ano inteiro. QUALQUER linha inválida
--    recusa a carga toda (nada muda): formato, data inexistente, ano errado,
--    tipo, UF ou código IBGE que não existem, código de outra UF. Normaliza,
--    contando cada caso:
--      - data que já é feriado nacional sai (a tela já a oferece como nacional);
--      - o mesmo dia repetido no mesmo lugar vira uma linha (nomes juntos);
--      - linha ESTADUAL dentro do arquivo municipal vem com o código de uma
--        cidade: fica como feriado daquele município; se o arquivo estadual já
--        cobre a mesma UF e data, sai (já está lá).
--    Só o dono do banco executa (o roteiro scripts/feriados/importar-feriados-
--    regionais.mjs gera a chamada a partir de um commit fixo da fonte).
--
-- Rollback: docs/deploy/rollback/20261124002740-desfaz-feriados-regionais.sql
-- Prova: tests/sql/feriados-regionais-importacao.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.brizu_feriados_regionais (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ano smallint NOT NULL CHECK (ano BETWEEN 2000 AND 2100),
  data date NOT NULL,
  nome text NOT NULL CHECK (btrim(nome) <> ''),
  tipo text NOT NULL CHECK (tipo IN ('estadual', 'municipal')),
  uf text NOT NULL CHECK (uf ~ '^[A-Z]{2}$'),
  codigo_ibge integer REFERENCES public.brizu_municipios (codigo_ibge),
  CONSTRAINT brizu_feriados_regionais_ano_da_data CHECK (extract(year FROM data)::int = ano),
  CONSTRAINT brizu_feriados_regionais_lugar CHECK (
    (tipo = 'estadual' AND codigo_ibge IS NULL) OR (tipo = 'municipal' AND codigo_ibge IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS brizu_feriados_regionais_um_por_dia
  ON public.brizu_feriados_regionais (tipo, uf, coalesce(codigo_ibge, 0), data);
CREATE INDEX IF NOT EXISTS brizu_feriados_regionais_municipio
  ON public.brizu_feriados_regionais (codigo_ibge, ano) WHERE codigo_ibge IS NOT NULL;
CREATE INDEX IF NOT EXISTS brizu_feriados_regionais_estado
  ON public.brizu_feriados_regionais (uf, ano) WHERE codigo_ibge IS NULL;

CREATE TABLE IF NOT EXISTS public.brizu_feriados_regionais_cargas (
  ano smallint PRIMARY KEY CHECK (ano BETWEEN 2000 AND 2100),
  fonte text NOT NULL,
  versao text NOT NULL,
  estaduais integer NOT NULL CHECK (estaduais >= 0),
  municipais integer NOT NULL CHECK (municipais >= 0),
  descartados jsonb NOT NULL,
  carregado_em timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.brizu_feriados_regionais ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brizu_feriados_regionais_cargas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_feriados_regionais FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.brizu_feriados_regionais_cargas FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.brizu_feriados_regionais TO authenticated, service_role;
GRANT SELECT ON public.brizu_feriados_regionais_cargas TO authenticated, service_role;
DROP POLICY IF EXISTS "feriados regionais: leitura" ON public.brizu_feriados_regionais;
CREATE POLICY "feriados regionais: leitura" ON public.brizu_feriados_regionais
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "cargas de feriados: leitura" ON public.brizu_feriados_regionais_cargas;
CREATE POLICY "cargas de feriados: leitura" ON public.brizu_feriados_regionais_cargas
  FOR SELECT TO authenticated USING (true);

-- DD/MM/AAAA -> date; nulo se fora do formato ou inexistente (31/02)
CREATE OR REPLACE FUNCTION private.brizu_data_br(_s text)
  RETURNS date
  LANGUAGE plpgsql
  IMMUTABLE STRICT
  SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF _s !~ '^\d{2}/\d{2}/\d{4}$' THEN
    RETURN NULL;
  END IF;
  RETURN make_date(substr(_s, 7, 4)::int, substr(_s, 4, 2)::int, substr(_s, 1, 2)::int);
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_importar_feriados_regionais(
  _ano integer, _fonte text, _versao text, _estaduais jsonb, _municipais jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog'
AS $$
DECLARE
  _erros text[] := '{}';
  _resumo jsonb;
  _n_est int;
  _n_mun int;
  _desc_nacional int;
  _desc_repetidos int;
  _desc_estadual_no_municipal int;
BEGIN
  IF _ano IS NULL OR _ano NOT BETWEEN 2000 AND 2100 THEN
    RAISE EXCEPTION 'ano inválido: %', _ano USING ERRCODE = '22023';
  END IF;
  IF nullif(btrim(_fonte), '') IS NULL OR nullif(btrim(_versao), '') IS NULL THEN
    RAISE EXCEPTION 'fonte e versão são obrigatórias' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(_estaduais) IS DISTINCT FROM 'array' OR jsonb_typeof(_municipais) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'os dois arquivos têm de ser listas JSON' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(_estaduais) = 0 OR jsonb_array_length(_municipais) = 0 THEN
    RAISE EXCEPTION 'arquivo vazio: a carga do ano precisa dos estaduais e dos municipais'
      USING ERRCODE = '22023';
  END IF;

  -- uma carga por ano de cada vez
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-feriados-regionais:' || _ano, 0));

  CREATE TEMP TABLE _linhas ON COMMIT DROP AS
  SELECT 'estadual'::text AS arquivo, e.ord, e.item
    FROM jsonb_array_elements(_estaduais) WITH ORDINALITY AS e(item, ord)
  UNION ALL
  SELECT 'municipal', m.ord, m.item
    FROM jsonb_array_elements(_municipais) WITH ORDINALITY AS m(item, ord);

  -- formato de cada linha: objeto com data DD/MM/AAAA do ano, nome, tipo, uf, codigo_ibge
  SELECT coalesce(array_agg(msg ORDER BY arquivo, ord), '{}') INTO _erros FROM (
    SELECT l.arquivo, l.ord,
           l.arquivo || ' #' || l.ord || ': ' || CASE
             WHEN jsonb_typeof(l.item) IS DISTINCT FROM 'object' THEN 'não é um objeto'
             WHEN jsonb_typeof(l.item -> 'data') IS DISTINCT FROM 'string'
                  OR (l.item ->> 'data') !~ '^\d{2}/\d{2}/\d{4}$' THEN 'data fora do formato DD/MM/AAAA'
             WHEN private.brizu_data_br(l.item ->> 'data') IS NULL
               THEN 'data inexistente: ' || (l.item ->> 'data')
             WHEN extract(year FROM private.brizu_data_br(l.item ->> 'data'))::int <> _ano
               THEN 'data de outro ano: ' || (l.item ->> 'data')
             WHEN jsonb_typeof(l.item -> 'nome') IS DISTINCT FROM 'string' OR btrim(l.item ->> 'nome') = ''
               THEN 'sem nome'
             WHEN jsonb_typeof(l.item -> 'uf') IS DISTINCT FROM 'string'
                  OR NOT EXISTS (SELECT 1 FROM public.brizu_municipios mu WHERE mu.uf = l.item ->> 'uf')
               THEN 'UF inexistente: ' || coalesce(l.item ->> 'uf', 'nula')
             WHEN l.arquivo = 'estadual' AND (l.item ->> 'tipo') IS DISTINCT FROM 'ESTADUAL'
               THEN 'tipo ' || coalesce(l.item ->> 'tipo', 'nulo') || ' no arquivo estadual'
             WHEN l.arquivo = 'estadual' AND jsonb_typeof(l.item -> 'codigo_ibge') IS DISTINCT FROM 'null'
                  AND l.item ? 'codigo_ibge'
               THEN 'feriado estadual com código de município'
             WHEN l.arquivo = 'municipal' AND coalesce(l.item ->> 'tipo', '') NOT IN ('MUNICIPAL', 'ESTADUAL')
               THEN 'tipo ' || coalesce(l.item ->> 'tipo', 'nulo') || ' no arquivo municipal'
             WHEN l.arquivo = 'municipal' AND (jsonb_typeof(l.item -> 'codigo_ibge') IS DISTINCT FROM 'number'
                  OR (l.item ->> 'codigo_ibge') !~ '^\d{7}$')
               THEN 'código IBGE ausente ou fora do formato'
             WHEN l.arquivo = 'municipal' AND NOT EXISTS (
                    SELECT 1 FROM public.brizu_municipios mu WHERE mu.codigo_ibge = (l.item ->> 'codigo_ibge')::int)
               THEN 'código IBGE inexistente: ' || (l.item ->> 'codigo_ibge')
             WHEN l.arquivo = 'municipal' AND NOT EXISTS (
                    SELECT 1 FROM public.brizu_municipios mu
                     WHERE mu.codigo_ibge = (l.item ->> 'codigo_ibge')::int AND mu.uf = l.item ->> 'uf')
               THEN 'código IBGE ' || (l.item ->> 'codigo_ibge') || ' não é da UF ' || (l.item ->> 'uf')
           END AS msg
      FROM _linhas l
  ) v WHERE msg IS NOT NULL;

  IF cardinality(_erros) > 0 THEN
    RAISE EXCEPTION 'carga de % recusada inteira (% linha(s) inválida(s)); primeiras: %',
      _ano, cardinality(_erros), array_to_string(_erros[1:10], '; ') USING ERRCODE = '22023';
  END IF;

  CREATE TEMP TABLE _limpas ON COMMIT DROP AS
  SELECT l.arquivo,
         private.brizu_data_br(l.item ->> 'data') AS data,
         btrim(l.item ->> 'nome') AS nome,
         l.item ->> 'tipo' AS tipo,
         l.item ->> 'uf' AS uf,
         CASE WHEN l.arquivo = 'municipal' THEN (l.item ->> 'codigo_ibge')::int END AS codigo_ibge
    FROM _linhas l;

  -- datas que já são feriado nacional saem primeiro (EXISTS, não IN/NOT IN: um
  -- nulo vindo da função não pode esvaziar a carga)
  SELECT count(*) INTO _desc_nacional
    FROM _limpas c
   WHERE EXISTS (SELECT 1 FROM public.brizu_feriados_nacionais(_ano) AS n(dia) WHERE n.dia = c.data);
  DELETE FROM _limpas c
   WHERE EXISTS (SELECT 1 FROM public.brizu_feriados_nacionais(_ano) AS n(dia) WHERE n.dia = c.data);

  -- linha ESTADUAL no arquivo municipal: fica como feriado da cidade dela;
  -- sai se o arquivo estadual já cobre a mesma UF e data
  SELECT count(*) INTO _desc_estadual_no_municipal
    FROM _limpas c
   WHERE c.arquivo = 'municipal' AND c.tipo = 'ESTADUAL'
     AND EXISTS (SELECT 1 FROM _limpas e
                  WHERE e.arquivo = 'estadual' AND e.uf = c.uf AND e.data = c.data);
  DELETE FROM _limpas c
   WHERE c.arquivo = 'municipal' AND c.tipo = 'ESTADUAL'
     AND EXISTS (SELECT 1 FROM _limpas e
                  WHERE e.arquivo = 'estadual' AND e.uf = c.uf AND e.data = c.data);

  CREATE TEMP TABLE _finais ON COMMIT DROP AS
  SELECT CASE WHEN c.arquivo = 'estadual' THEN 'estadual' ELSE 'municipal' END AS tipo,
         c.uf, c.codigo_ibge, c.data,
         string_agg(DISTINCT c.nome, ' / ' ORDER BY c.nome) AS nome,
         count(*) AS linhas
    FROM _limpas c
   GROUP BY 1, c.uf, c.codigo_ibge, c.data;

  SELECT coalesce(sum(linhas - 1), 0) INTO _desc_repetidos FROM _finais;
  SELECT count(*) FILTER (WHERE tipo = 'estadual'), count(*) FILTER (WHERE tipo = 'municipal')
    INTO _n_est, _n_mun FROM _finais;

  -- nunca troca um ano por nada: sem estadual ou sem municipal depois da limpeza, recusa
  IF _n_est = 0 OR _n_mun = 0 THEN
    RAISE EXCEPTION 'carga de % recusada: sobrou % estadual(is) e % municipal(is) depois de tirar os nacionais',
      _ano, _n_est, _n_mun USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.brizu_feriados_regionais WHERE ano = _ano;
  INSERT INTO public.brizu_feriados_regionais (ano, data, nome, tipo, uf, codigo_ibge)
  SELECT _ano, f.data, f.nome, f.tipo, f.uf, f.codigo_ibge FROM _finais f;

  _resumo := jsonb_build_object(
    'ano', _ano, 'estaduais', _n_est, 'municipais', _n_mun,
    'descartados', jsonb_build_object(
      'data_nacional', _desc_nacional,
      'repetidos_no_mesmo_dia', _desc_repetidos,
      'estadual_no_municipal_ja_coberto', _desc_estadual_no_municipal));

  INSERT INTO public.brizu_feriados_regionais_cargas (ano, fonte, versao, estaduais, municipais, descartados, carregado_em)
  VALUES (_ano, btrim(_fonte), btrim(_versao), _n_est, _n_mun, _resumo -> 'descartados', now())
  ON CONFLICT (ano) DO UPDATE SET fonte = EXCLUDED.fonte, versao = EXCLUDED.versao,
    estaduais = EXCLUDED.estaduais, municipais = EXCLUDED.municipais,
    descartados = EXCLUDED.descartados, carregado_em = EXCLUDED.carregado_em;

  DROP TABLE _linhas;
  DROP TABLE _limpas;
  DROP TABLE _finais;
  RETURN _resumo;
END;
$$;

ALTER FUNCTION private.brizu_data_br(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_data_br(text) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION private.brizu_importar_feriados_regionais(integer, text, text, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_importar_feriados_regionais(integer, text, text, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
