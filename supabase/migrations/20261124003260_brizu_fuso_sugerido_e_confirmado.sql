-- Brizu: fuso sugerido pelo município e confirmado pela loja (fatia F1a do fuso por estabelecimento).
--
-- G0: 2026-12-24-g0-fuso-por-estabelecimento.md, itens 3.1 e F1.
--
-- 1) public.brizu_municipios.fuso: o fuso IANA de cada um dos 5.571 municípios.
--    - Regra geral por UF: Lei 12.876/2013 (altera o Decreto 2.784/1913):
--      https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/lei/l12876.htm
--      AC e oeste do AM em UTC-5; MT, MS, RO, RR e leste do AM em UTC-4;
--      Fernando de Noronha em UTC-2; o resto (Pará inteiro) em UTC-3.
--    - Oeste do Amazonas: a lei traça uma linha e não lista municípios. Os 11 abaixo são os que o
--      TRE-AM publica como "no fuso horário do Acre" (Eleições 2026, a mesma lista de 2024):
--      https://www.tre-am.jus.br/comunicacao/noticias/2026/Setembro/eleitorado-do-amazonas-deve-ficar-atento-aos-horarios-de-votacao-nas-eleicoes-2026
--    - É só SUGESTÃO: há cidade que na prática segue outro relógio. Vale a confirmação da loja.
--
-- 2) shops.fuso_escolhido (o que a loja respondeu) e shops.fuso_confirmado_em (quando a resposta
--    passou a valer). Só há confirmação quando o relógio escolhido marca a mesma hora que
--    shops.timezone. Loja de Manaus responde e a escolha fica guardada, sem confirmação: o
--    timezone dela só muda na fatia F6 (até lá vale a trava da 20261124001480).
--
-- 3) public.brizu_confirmar_fuso_da_loja: só a dona ou a administradora (is_shop_owner, a mesma
--    regra de quem edita a loja). O gatilho recusa a gravação das duas colunas direto pela API e
--    desfaz a resposta quando a loja muda para um município de outro fuso.
--
-- 4) Lojas que já existem: confirma as que têm município definido com o mesmo relógio de Brasília.
--    As demais ficam sem confirmação, e a tela pergunta.
--
-- Esta migração NÃO bloqueia agendamento de ninguém.
-- Rollback: docs/deploy/rollback/20261124003260-desfaz-fuso-sugerido-e-confirmado.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1) Fuso do município
-- ---------------------------------------------------------------------------
ALTER TABLE public.brizu_municipios ADD COLUMN fuso text;

UPDATE public.brizu_municipios SET fuso =
  CASE
    WHEN codigo_ibge = 2605459 THEN 'America/Noronha'
    WHEN codigo_ibge IN (
      1300060, -- Amaturá
      1300201, -- Atalaia do Norte
      1300607, -- Benjamin Constant
      1301407, -- Eirunepé
      1301506, -- Envira
      1301654, -- Guajará
      1301803, -- Ipixuna
      1301951, -- Itamarati
      1302306, -- Jutaí
      1303908, -- São Paulo de Olivença
      1304062  -- Tabatinga
    ) THEN 'America/Eirunepe'
    ELSE CASE uf
      WHEN 'AC' THEN 'America/Rio_Branco'
      WHEN 'AM' THEN 'America/Manaus'
      WHEN 'RO' THEN 'America/Porto_Velho'
      WHEN 'RR' THEN 'America/Boa_Vista'
      WHEN 'MT' THEN 'America/Cuiaba'
      WHEN 'MS' THEN 'America/Campo_Grande'
      WHEN 'PA' THEN 'America/Belem'
      WHEN 'AP' THEN 'America/Belem'
      WHEN 'TO' THEN 'America/Araguaina'
      WHEN 'MA' THEN 'America/Fortaleza'
      WHEN 'PI' THEN 'America/Fortaleza'
      WHEN 'CE' THEN 'America/Fortaleza'
      WHEN 'RN' THEN 'America/Fortaleza'
      WHEN 'PB' THEN 'America/Fortaleza'
      WHEN 'PE' THEN 'America/Recife'
      WHEN 'AL' THEN 'America/Maceio'
      WHEN 'SE' THEN 'America/Maceio'
      WHEN 'BA' THEN 'America/Bahia'
      WHEN 'MG' THEN 'America/Sao_Paulo'
      WHEN 'ES' THEN 'America/Sao_Paulo'
      WHEN 'RJ' THEN 'America/Sao_Paulo'
      WHEN 'SP' THEN 'America/Sao_Paulo'
      WHEN 'PR' THEN 'America/Sao_Paulo'
      WHEN 'SC' THEN 'America/Sao_Paulo'
      WHEN 'RS' THEN 'America/Sao_Paulo'
      WHEN 'GO' THEN 'America/Sao_Paulo'
      WHEN 'DF' THEN 'America/Sao_Paulo'
    END
  END;

-- UF fora da lista acima deixaria nulo: a migração para aqui em vez de adivinhar
ALTER TABLE public.brizu_municipios ALTER COLUMN fuso SET NOT NULL;
COMMENT ON COLUMN public.brizu_municipios.fuso IS
  'Fuso IANA sugerido para lojas do município (Lei 12.876/2013; oeste do AM pela lista do TRE-AM). Sugestão: vale a confirmação da loja.';

-- ---------------------------------------------------------------------------
-- 2) A resposta da loja
-- ---------------------------------------------------------------------------
ALTER TABLE public.shops
  ADD COLUMN fuso_escolhido text,
  ADD COLUMN fuso_confirmado_em timestamptz,
  ADD CONSTRAINT shops_fuso_escolhido_chk CHECK (fuso_escolhido IS NULL OR fuso_escolhido IN (
    'America/Noronha', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Araguaina',
    'America/Maceio', 'America/Bahia', 'America/Sao_Paulo', 'America/Santarem',
    'America/Campo_Grande', 'America/Cuiaba', 'America/Porto_Velho', 'America/Boa_Vista',
    'America/Manaus', 'America/Eirunepe', 'America/Rio_Branco')),
  ADD CONSTRAINT shops_fuso_confirmado_chk
    CHECK (fuso_confirmado_em IS NULL OR fuso_escolhido IS NOT NULL);
COMMENT ON COLUMN public.shops.fuso_escolhido IS
  'Fuso que a loja disse usar. Só brizu_confirmar_fuso_da_loja grava. Pode diferir de timezone até a troca do fuso da loja.';
COMMENT ON COLUMN public.shops.fuso_confirmado_em IS
  'Quando a loja confirmou o relógio em uso (shops.timezone). Nulo: ainda não respondeu, ou escolheu um relógio diferente do que está em uso.';

-- ---------------------------------------------------------------------------
-- 3) Quem grava, e quando a resposta deixa de valer
-- ---------------------------------------------------------------------------
-- SECURITY INVOKER de propósito: current_user diz se a gravação veio direto da API
-- (authenticated ou anon) ou de dentro da função abaixo, que roda como a dona do banco.
CREATE FUNCTION private.brizu_shops_fuso_confirmado() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO ''
AS $function$
DECLARE
  _mudou boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    _mudou := NEW.fuso_escolhido IS NOT NULL OR NEW.fuso_confirmado_em IS NOT NULL;
  ELSE
    _mudou := NEW.fuso_escolhido IS DISTINCT FROM OLD.fuso_escolhido
           OR NEW.fuso_confirmado_em IS DISTINCT FROM OLD.fuso_confirmado_em;
  END IF;
  IF _mudou AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'forbidden: o fuso da loja é confirmado por brizu_confirmar_fuso_da_loja'
      USING ERRCODE = '42501';
  END IF;

  -- mudou de município sem responder de novo: a resposta só continua se o fuso for o mesmo
  IF TG_OP = 'UPDATE' AND NOT _mudou
     AND NEW.fuso_escolhido IS NOT NULL
     AND NEW.codigo_ibge IS DISTINCT FROM OLD.codigo_ibge
     AND NOT EXISTS (
       SELECT 1 FROM public.brizu_municipios AS m
        WHERE m.codigo_ibge = NEW.codigo_ibge AND m.fuso = NEW.fuso_escolhido
     ) THEN
    NEW.fuso_escolhido := NULL;
    NEW.fuso_confirmado_em := NULL;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION private.brizu_shops_fuso_confirmado() FROM PUBLIC, anon, authenticated;

-- Sem "UPDATE OF": o código do município também muda por gatilho (trg_shops_codigo_ibge), e a
-- lista de colunas só enxerga o que está no comando. O nome vem depois dele na ordem alfabética,
-- que é a ordem de execução.
CREATE TRIGGER trg_shops_fuso_confirmado
  BEFORE INSERT OR UPDATE ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_shops_fuso_confirmado();

CREATE FUNCTION public.brizu_confirmar_fuso_da_loja(_shop_id uuid, _fuso text)
  RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
AS $function$
DECLARE
  _em_uso text;
  _confirmado timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  IF NOT public.is_shop_owner(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden: só a dona ou a administradora confirma o fuso' USING ERRCODE = '42501';
  END IF;
  IF _fuso IS NULL THEN
    RAISE EXCEPTION 'fuso obrigatório' USING ERRCODE = '22023';
  END IF;

  SELECT s.timezone INTO _em_uso FROM public.shops AS s WHERE s.id = _shop_id FOR UPDATE;

  -- a mesma hora no relógio agora (America/Bahia e America/Sao_Paulo, por exemplo) confirma o que
  -- já está em uso; hora diferente só guarda a escolha
  IF (now() AT TIME ZONE _fuso) = (now() AT TIME ZONE _em_uso) THEN
    _confirmado := now();
  END IF;

  UPDATE public.shops
     SET fuso_escolhido = _fuso, fuso_confirmado_em = _confirmado
   WHERE id = _shop_id;
  RETURN _confirmado;
END
$function$;
COMMENT ON FUNCTION public.brizu_confirmar_fuso_da_loja(uuid, text) IS
  'A dona ou a administradora diz qual é o relógio da loja. Devolve o instante da confirmação, ou nulo quando a escolha difere do fuso em uso (fica guardada em fuso_escolhido).';
REVOKE ALL ON FUNCTION public.brizu_confirmar_fuso_da_loja(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_fuso_da_loja(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4) Lojas que já existem
-- ---------------------------------------------------------------------------
-- sem gatilhos: updated_at e as guardas da loja não têm a ver com este preenchimento (como na 2730)
SET LOCAL session_replication_role = replica;
UPDATE public.shops AS s
   SET fuso_escolhido = m.fuso, fuso_confirmado_em = now()
  FROM public.brizu_municipios AS m
 WHERE m.codigo_ibge = s.codigo_ibge
   AND s.timezone = 'America/Sao_Paulo'
   AND (now() AT TIME ZONE m.fuso) = (now() AT TIME ZONE 'America/Sao_Paulo');
SET LOCAL session_replication_role = origin;

COMMIT;
