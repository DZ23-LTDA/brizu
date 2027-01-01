-- Desfaz a 20261124003701 (horário especial de uma data). Volte o app antes: a tela, o motor e a Sofia leem o que sai aqui.
-- PERDE os horários especiais: todas as datas voltam ao horário da semana. Para guardar, copie antes as linhas de
-- brizu_horarios_especiais. Nenhum atendimento muda.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- a versão da 20261124003700: só a semana
CREATE OR REPLACE FUNCTION private.brizu_janelas_do_dia(_shop_id uuid, _dia date)
RETURNS TABLE(inicio timestamptz, fim timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $janelas$
DECLARE
  _tz text;
BEGIN
  SELECT nullif(pg_catalog.btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _shop_id;
  -- fuso vazio é erro, nunca Brasília; nome que não existe dá erro sozinho no AT TIME ZONE
  IF _tz IS NULL THEN
    RAISE EXCEPTION 'estabelecimento sem fuso' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT j.inicio, j.fim
      FROM public.business_hours AS h   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
     CROSS JOIN LATERAL private.brizu_janelas_da_faixa(_tz, _dia, h.opens_at, h.closes_at, h.break_start, h.break_end) AS j
     WHERE h.shop_id = _shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false;
END
$janelas$;

DROP FUNCTION public.brizu_salvar_dia_especial(uuid, date, jsonb, integer, text);
DROP FUNCTION public.brizu_dias_especiais_publicos(uuid);
DROP FUNCTION public.brizu_dias_especiais(uuid, date, date);
DROP TABLE private.brizu_versao_do_dia_especial;
DROP TABLE public.brizu_horarios_especiais;

COMMIT;
