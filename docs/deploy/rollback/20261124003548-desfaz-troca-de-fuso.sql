-- Desfaz 20261124003548. Primeiro o app: Configurações e a rotina de lembretes chamam as funções daqui.
-- PARA se houver estabelecimento fora de America/Sao_Paulo: a trava do fuso único volta, e ele não caberia nela. A dona desfaz pela
-- própria tela (troca de volta, que leva os horários junto), e aí este arquivo roda. APAGA a trilha das trocas: guarde antes
-- (roteiro, item 1.110).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(id::text || ' (' || timezone || ')', ', ') INTO v FROM public.shops WHERE timezone <> 'America/Sao_Paulo';
  IF v IS NOT NULL THEN
    RAISE EXCEPTION '3548: há estabelecimento em outro fuso, e a volta não pode mover horários sozinha: %', v;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3548: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- a trava antiga entra antes de a nova sair
CREATE FUNCTION public.brizu_shops_fuso_unico()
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
GRANT EXECUTE ON FUNCTION public.brizu_shops_fuso_unico() TO service_role;
CREATE TRIGGER trg_shops_fuso_unico
  BEFORE INSERT OR UPDATE OF timezone ON public.shops
  FOR EACH ROW EXECUTE FUNCTION public.brizu_shops_fuso_unico();
ALTER TABLE public.shops
  ADD CONSTRAINT shops_timezone_unico_chk CHECK (timezone IS NOT NULL AND timezone = 'America/Sao_Paulo');
COMMENT ON CONSTRAINT shops_timezone_unico_chk ON public.shops IS
  'Fuso único da plataforma enquanto as telas formatam em DEFAULT_TZ; remover junto com a correção 5 (fuso por loja nas telas).';
ALTER TABLE public.shops DROP CONSTRAINT shops_fuso_chk;
DROP TRIGGER brizu_fuso_so_pela_troca ON public.shops;
DROP TRIGGER a0_fuso_antigo ON public.appointments;
DROP TRIGGER a0_fuso_antigo ON public.appointment_holds;
DROP TRIGGER a0_fuso_antigo ON public.barber_schedule_blocks;
DROP TRIGGER a0_fuso_antigo ON public.barber_waiting_list;

SELECT pg_temp.trocar('private.brizu_agenda_exige_plano()',
$de$  -- 20261124003548: a troca de fuso leva junto o que já estava marcado, com ou sem plano
  IF TG_OP = 'UPDATE' AND private.brizu_fuso_em_troca(NEW.shop_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at$de$,
$para$  IF TG_OP = 'UPDATE'
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at$para$);
SELECT pg_temp.trocar('private.brizu_exige_plano()',
$de$     OR private.brizu_loja_aceita_escrita(v_loja)
     OR private.brizu_fuso_em_troca(v_loja)
$de$,
$para$     OR private.brizu_loja_aceita_escrita(v_loja)
$para$);
DROP FUNCTION public.brizu_lembretes_da_troca();
DROP FUNCTION public.brizu_trocar_fuso_da_loja(uuid, text, text);
DROP FUNCTION public.brizu_previa_da_troca_de_fuso(uuid, text);
DROP FUNCTION private.brizu_fuso_porta(uuid, text);
DROP FUNCTION private.brizu_fuso_previa(uuid, text, text);
DROP FUNCTION private.brizu_fuso_impedimento(uuid, text, text);
DROP FUNCTION private.brizu_voltas_pendentes(uuid);
DROP FUNCTION private.brizu_fuso_o_que_muda(uuid, text, text);
DROP FUNCTION private.brizu_horario_no_fuso_antigo();
DROP FUNCTION private.brizu_fuso_so_pela_troca();
DROP FUNCTION private.brizu_fuso_no_aviso(jsonb, text, text, boolean);
DROP FUNCTION private.brizu_mesma_hora(timestamptz, text, text);
DROP FUNCTION private.brizu_fuso_trocado_desde(uuid, timestamptz);
DROP FUNCTION private.brizu_fuso_em_troca(uuid);
DROP TABLE private.brizu_troca_de_fuso;
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
