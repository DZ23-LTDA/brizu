-- Brizu: fuso único da plataforma (America/Sao_Paulo) garantido no banco.
--
-- As telas do painel e do app formatam data e hora em DEFAULT_TZ
-- (src/lib/datetime.ts), e a visão marketplace_shops não expõe o fuso da loja.
-- O agendamento pelo WhatsApp e o motor de horários já leem shops.timezone.
-- Enquanto as telas não recebem o fuso de cada loja (correção 5 do diagnóstico
-- de desemaranho, "relógio da loja"), uma loja em outro fuso veria horários
-- errados no painel. Ao implementar o fuso por loja nas telas, a correção 5
-- remove o gatilho e a restrição desta migração na mesma entrega.
--
-- Duas camadas:
-- 1) Gatilho, sempre instalado: recusa loja NOVA fora de America/Sao_Paulo e
--    qualquer ALTERAÇÃO do fuso para outro valor. Loja antiga já divergente
--    continua editável (o gatilho só olha quando o fuso muda), então o deploy
--    nunca trava nem bloqueia o painel dessa loja.
-- 2) CHECK validado, só quando nenhuma loja diverge. Havendo divergência, um
--    WARNING lista as lojas a conciliar (roteiro no PLANO-BRIZU.md, risco R9);
--    depois de conciliar, reaplique esta migração (idempotente) e o CHECK entra.

-- Falha rápida no deploy: nenhuma espera por lock além de 5 s, nem consulta
-- além de 60 s.
SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- Padrão explícito (já é este; fixado aqui para o cadastro nunca cair no gatilho)
ALTER TABLE public.shops ALTER COLUMN timezone SET DEFAULT 'America/Sao_Paulo';

CREATE OR REPLACE FUNCTION public.brizu_shops_fuso_unico()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $gatilho$
BEGIN
  IF NEW.timezone IS DISTINCT FROM 'America/Sao_Paulo'
     AND (TG_OP = 'INSERT' OR NEW.timezone IS DISTINCT FROM OLD.timezone) THEN
    RAISE EXCEPTION 'fuso da loja precisa ser America/Sao_Paulo (recebido: %)', NEW.timezone
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$gatilho$;

DROP TRIGGER IF EXISTS trg_shops_fuso_unico ON public.shops;
CREATE TRIGGER trg_shops_fuso_unico
  BEFORE INSERT OR UPDATE OF timezone ON public.shops
  FOR EACH ROW EXECUTE FUNCTION public.brizu_shops_fuso_unico();

ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_timezone_unico_chk;

DO $fuso$
DECLARE
  divergentes integer;
  lista text;
BEGIN
  SELECT count(*), string_agg(id::text || ' (' || coalesce(timezone, 'nulo') || ')', ', ')
    INTO divergentes, lista
    FROM public.shops
   WHERE timezone IS DISTINCT FROM 'America/Sao_Paulo';
  IF divergentes = 0 THEN
    -- IS NOT NULL explícito: a coluna já é NOT NULL, mas o CHECK não depende disso
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_timezone_unico_chk
      CHECK (timezone IS NOT NULL AND timezone = 'America/Sao_Paulo') NOT VALID;
    ALTER TABLE public.shops VALIDATE CONSTRAINT shops_timezone_unico_chk;
    COMMENT ON CONSTRAINT shops_timezone_unico_chk ON public.shops IS
      'Fuso único da plataforma enquanto as telas formatam em DEFAULT_TZ; remover junto com a correção 5 (fuso por loja nas telas).';
  ELSE
    RAISE WARNING
      'shops_timezone_unico_chk NÃO criado (o gatilho já protege novas gravações): % loja(s) fora de America/Sao_Paulo a conciliar e depois reaplicar: %',
      divergentes, lista;
  END IF;
END
$fuso$;

RESET lock_timeout;
RESET statement_timeout;
