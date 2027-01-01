-- G4 (parte 2): "Ainda estamos chegando na sua cidade — indique seu salão
-- favorito". Quem visita uma cidade com poucas lojas no Brizu indica um salão.
--
-- Mínimo necessário (LGPD art. 6º, III):
--  * nome do salão e cidade: dado do estabelecimento, não da pessoa;
--  * contato de quem indica (e-mail ou WhatsApp): OPCIONAL, só com
--    consentimento explícito (art. 7º, I), e só para avisar quando o Brizu
--    chegar à cidade. Sem contato, a indicação é anônima: esta tabela não
--    guarda IP, navegador nem conta. O limite de envios do app conta por uma
--    chave cifrada (HMAC do IP com segredo do servidor e o dia), sem o IP.
--
-- Retenção: a indicação vale 12 meses; o contato, 6 meses (ou até a pessoa
-- pedir a exclusão); o balde pseudonimizado do limite de envios, 2 dias.
-- brizu_aplicar_retencao_indicacoes() apaga o que venceu; roda todo dia pela
-- rotina brizu-retencao-indicacoes e também a cada nova indicação (com
-- contato, a indicação é recusada se a retenção falhar).
--
-- Só o servidor (service_role) lê e grava: o formulário público passa pela
-- função do app (limite por IP) e grava por brizu_indicar_salao.

BEGIN;

CREATE TABLE IF NOT EXISTS public.indicacoes_de_salao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome_do_salao text NOT NULL,
  cidade_slug text NOT NULL,
  cidade_nome text NOT NULL,
  uf text,
  contato text,
  contato_consentido_em timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT indicacoes_de_salao_nome_curto
    CHECK (length(btrim(nome_do_salao)) BETWEEN 2 AND 120),
  CONSTRAINT indicacoes_de_salao_cidade_slug_canonico
    CHECK (cidade_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(cidade_slug) <= 80),
  CONSTRAINT indicacoes_de_salao_cidade_nome_curto
    CHECK (length(btrim(cidade_nome)) BETWEEN 1 AND 80),
  CONSTRAINT indicacoes_de_salao_uf_duas_letras
    CHECK (uf IS NULL OR uf ~ '^[A-Z]{2}$'),
  CONSTRAINT indicacoes_de_salao_contato_curto
    CHECK (contato IS NULL OR length(btrim(contato)) BETWEEN 5 AND 120),
  -- contato só existe com o consentimento registrado (e vice-versa)
  CONSTRAINT indicacoes_de_salao_contato_com_consentimento
    CHECK ((contato IS NULL) = (contato_consentido_em IS NULL))
);

CREATE INDEX IF NOT EXISTS indicacoes_de_salao_por_cidade
  ON public.indicacoes_de_salao (uf, cidade_slug);
CREATE INDEX IF NOT EXISTS indicacoes_de_salao_por_data
  ON public.indicacoes_de_salao (created_at);
-- a retenção do contato acha só as linhas com contato
CREATE INDEX IF NOT EXISTS indicacoes_de_salao_contato_por_aceite
  ON public.indicacoes_de_salao (contato_consentido_em) WHERE contato IS NOT NULL;

ALTER TABLE public.indicacoes_de_salao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.indicacoes_de_salao FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.indicacoes_de_salao TO service_role;

COMMENT ON TABLE public.indicacoes_de_salao IS
  'Indicações de salão em cidades com poucas lojas (G4). Contato opcional, só com consentimento; retenção 12 meses (contato 6). Só service_role.';

-- Retenção: o contato sai em 6 meses; a indicação, em 12.
CREATE OR REPLACE FUNCTION public.brizu_aplicar_retencao_indicacoes()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _contatos integer;
  _indicacoes integer;
  _baldes integer;
BEGIN
  UPDATE public.indicacoes_de_salao
     SET contato = NULL, contato_consentido_em = NULL
   WHERE contato IS NOT NULL
     AND contato_consentido_em < now() - interval '6 months';
  GET DIAGNOSTICS _contatos = ROW_COUNT;

  DELETE FROM public.indicacoes_de_salao
   WHERE created_at < now() - interval '12 months';
  GET DIAGNOSTICS _indicacoes = ROW_COUNT;

  -- os baldes do limite de envios desta rota (chave pseudonimizada por IP e
  -- dia) só servem à janela de 1 h: saem depois de 2 dias. Baldes de outras
  -- rotas não são tocados (prefixo próprio).
  DELETE FROM public.rate_limit_buckets
   WHERE key LIKE 'indicacao-salao:%'
     AND updated_at < now() - interval '2 days';
  GET DIAGNOSTICS _baldes = ROW_COUNT;

  RETURN jsonb_build_object(
    'contatos_apagados', _contatos,
    'indicacoes_apagadas', _indicacoes,
    'baldes_apagados', _baldes
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_aplicar_retencao_indicacoes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aplicar_retencao_indicacoes() TO service_role;

-- Grava uma indicação. Regras no banco (a tela e o servidor não são fronteira):
--  * contato sem consentimento é recusado (nunca gravado);
--  * UF só entre as 27; a cidade tem de ter MENOS de 3 lojas ativas na vitrine
--    (a mesma regra do convite e do noindex, LOJAS_MINIMAS_PARA_INDICE);
--  * a mesma indicação (salão + cidade + UF, sem contato) nos últimos 30 dias
--    não vira linha nova: devolve a que já existe;
--  * teto global de 500 indicações por dia contra abuso distribuído.
-- Códigos: 22023 contato sem consentimento; P0001 com 'uf_invalida',
-- 'cidade_atendida' ou 'limite_global' na mensagem.
CREATE OR REPLACE FUNCTION public.brizu_indicar_salao(
  _nome_do_salao text,
  _cidade_slug text,
  _cidade_nome text,
  _uf text,
  _contato text,
  _consentimento boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  _contato_limpo text := nullif(btrim(coalesce(_contato, '')), '');
  _uf_limpa text := nullif(upper(btrim(coalesce(_uf, ''))), '');
  _nome_limpo text := btrim(coalesce(_nome_do_salao, ''));
  _lojas integer;
  _id uuid;
BEGIN
  IF _contato_limpo IS NOT NULL AND coalesce(_consentimento, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'contato sem consentimento' USING ERRCODE = '22023';
  END IF;

  -- a retenção também corre aqui (além da rotina diária), ANTES da trava global
  -- para não enfileirar as indicações atrás dela. Se ela falhar, a indicação
  -- COM contato é recusada (não se coleta dado pessoal novo com a retenção
  -- quebrada); a anônima segue (a rotina diária refaz).
  BEGIN
    PERFORM public.brizu_aplicar_retencao_indicacoes();
  EXCEPTION WHEN OTHERS THEN
    IF _contato_limpo IS NOT NULL THEN
      RAISE EXCEPTION 'retencao_falhou';
    END IF;
    RAISE WARNING 'brizu_indicar_salao: retenção não rodou (%); a rotina diária refaz', SQLSTATE;
  END;

  -- uma indicação por vez (volume baixo): o teto diário e a deduplicação valem
  -- também com envios simultâneos (leitura e gravação na mesma vez)
  PERFORM pg_advisory_xact_lock(hashtext('brizu_indicar_salao'));

  IF _uf_limpa IS NOT NULL AND _uf_limpa NOT IN (
    'AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR',
    'PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'
  ) THEN
    RAISE EXCEPTION 'uf_invalida';
  END IF;

  SELECT count(*) INTO _lojas
    FROM public.marketplace_shops m
   WHERE m.city_slug = _cidade_slug
     AND (_uf_limpa IS NULL OR upper(m.state) = _uf_limpa);
  IF _lojas >= 3 THEN
    RAISE EXCEPTION 'cidade_atendida';
  END IF;

  IF _contato_limpo IS NULL THEN
    SELECT i.id INTO _id
      FROM public.indicacoes_de_salao i
     WHERE i.cidade_slug = _cidade_slug
       AND i.uf IS NOT DISTINCT FROM _uf_limpa
       AND lower(i.nome_do_salao) = lower(_nome_limpo)
       AND i.contato IS NULL
       AND i.created_at > now() - interval '30 days'
     LIMIT 1;
    IF _id IS NOT NULL THEN
      RETURN _id;
    END IF;
  END IF;

  -- teto depois da repetição: repetir uma indicação nunca é recusado pelo teto
  IF (SELECT count(*) FROM public.indicacoes_de_salao
       WHERE created_at > now() - interval '1 day') >= 500 THEN
    RAISE EXCEPTION 'limite_global';
  END IF;

  INSERT INTO public.indicacoes_de_salao (
    nome_do_salao, cidade_slug, cidade_nome, uf, contato, contato_consentido_em
  ) VALUES (
    _nome_limpo,
    _cidade_slug,
    btrim(_cidade_nome),
    _uf_limpa,
    _contato_limpo,
    CASE WHEN _contato_limpo IS NULL THEN NULL ELSE now() END
  )
  RETURNING id INTO _id;
  RETURN _id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_indicar_salao(text, text, text, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_indicar_salao(text, text, text, text, text, boolean)
  TO service_role;

-- Rotina diária da retenção (só SQL, sem segredo). Sem pg_cron, só avisa
-- (passo do checklist de deploy: supabase/verificacoes/deploy-rotinas-agendadas.sql).
CREATE OR REPLACE FUNCTION public.brizu_agendar_retencao_indicacoes()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_retencao_indicacoes: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-retencao-indicacoes') THEN
    PERFORM cron.unschedule('brizu-retencao-indicacoes');
  END IF;

  PERFORM cron.schedule(
    'brizu-retencao-indicacoes',
    '17 4 * * *',
    'SELECT public.brizu_aplicar_retencao_indicacoes();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_retencao_indicacoes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_retencao_indicacoes() TO service_role;

-- Com pg_cron (PC e produção), a rotina TEM de ficar ativa: a promessa de
-- retenção da tela depende dela. Sem pg_cron (banco de teste), só avisa; o
-- deploy é travado por supabase/verificacoes/deploy-rotinas-agendadas.sql.
DO $agenda$
BEGIN
  IF public.brizu_agendar_retencao_indicacoes() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-retencao-indicacoes não ficou agendada';
  END IF;
END $agenda$;

COMMIT;
