-- Remover o horário especial de um feriado reaberto fecha o dia de novo (R62 B3; roteiro, item 1.705).
--
-- Reabrir apagava o feriado, e remover o horário deixava o dia aberto como outro qualquer, sem aviso. Agora a data guarda
-- o fechamento que reabriu (feriado nacional, regional ou "Outro dia fechado") e a remoção o devolve, na mesma transação.
-- Dia que era normal volta ao horário da semana. Ninguém é cancelado: quem está marcado no dia que fecha aparece na mesma
-- lista de quem fica de fora, e a gestão confirma.
-- Também recusa o horário cujo intervalo não deixa nenhuma hora para reservar (PAUSA_TODA).
--
-- Desfazer: docs/deploy/rollback/20261124003705-desfaz-remover-especial-fecha-o-feriado.sql
-- Prova: tests/sql/horario-especial.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.brizu_horarios_especiais
  ADD COLUMN fechado_marca text,
  ADD COLUMN fechado_titulo text,
  ADD CONSTRAINT brizu_horarios_especiais_fechado CHECK ((fechado_marca IS NULL) = (fechado_titulo IS NULL));
COMMENT ON COLUMN public.brizu_horarios_especiais.fechado_marca IS
  'Fechamento que este horário reabriu (o reason do bloqueio, 20261124002750). Volta quando o horário é removido.';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para, em vez de apagar outra entrega
CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$  v_marcas text[];
$de$,
  $para$  v_marcas text[];
  v_marca text;
  v_titulo text;
  v_refecha boolean := false;
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
$de$,
  $para$      RETURN jsonb_build_object('ok', false, 'code', 'HORARIO');
    END IF;
    -- 3705: a conta é a das reservas; sem janela nenhuma, o dia abriria sem ninguém conseguir marcar
    IF NOT EXISTS (SELECT 1 FROM private.brizu_janelas_da_faixa(
         v_tz, _dia, (_horario ->> 'abre')::time, (_horario ->> 'fecha')::time,
         (_horario ->> 'pausa_inicio')::time, (_horario ->> 'pausa_fim')::time)) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PAUSA_TODA');
    END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$      DELETE FROM public.brizu_horarios_especiais AS e WHERE e.shop_id = _shop_id AND e.dia = _dia;
$de$,
  $para$      DELETE FROM public.brizu_horarios_especiais AS e WHERE e.shop_id = _shop_id AND e.dia = _dia
      RETURNING e.fechado_marca, e.fechado_titulo INTO v_marca, v_titulo;
      -- 3705: o dia que este horário tinha reaberto volta a fechar, se ninguém já o fechou de novo
      IF v_marca IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.barber_schedule_blocks AS b
         WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas)) THEN
        INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title, reason)
        VALUES (_shop_id, NULL, _dia::timestamp AT TIME ZONE v_tz, (_dia + 1)::timestamp AT TIME ZONE v_tz, v_titulo, v_marca);
        v_refecha := true;
      END IF;
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$      DELETE FROM public.barber_schedule_blocks AS b
       WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas);
$de$,
  $para$      -- 3705: guarda o fechamento (um por dia, 002750) para a remoção devolver
      SELECT b.reason, b.title INTO v_marca, v_titulo
        FROM public.barber_schedule_blocks AS b
       WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas)
       ORDER BY array_position(v_marcas, b.reason) LIMIT 1;
      DELETE FROM public.barber_schedule_blocks AS b
       WHERE b.shop_id = _shop_id AND b.professional_id IS NULL AND b.reason = ANY (v_marcas);
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$        (shop_id, dia, abre, fecha, pausa_inicio, pausa_fim, motivo)
$de$,
  $para$        (shop_id, dia, abre, fecha, pausa_inicio, pausa_fim, motivo, fechado_marca, fechado_titulo)
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$(_horario ->> 'pausa_fim')::time, v_motivo)
$de$,
  $para$(_horario ->> 'pausa_fim')::time, v_motivo, v_marca, v_titulo)
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$            pausa_fim = excluded.pausa_fim, motivo = excluded.motivo;
$de$,
  $para$            pausa_fim = excluded.pausa_fim, motivo = excluded.motivo,
            -- mudar só as horas não esquece o fechamento guardado
            fechado_marca = coalesce(excluded.fechado_marca, e.fechado_marca),
            fechado_titulo = CASE WHEN excluded.fechado_marca IS NULL THEN e.fechado_titulo ELSE excluded.fechado_titulo END;
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$         AND NOT private.brizu_no_expediente(_shop_id, a.professional_id, a.starts_at, a.ends_at)
$de$,
  $para$         AND ((v_refecha AND a.starts_at < ((_dia + 1)::timestamp AT TIME ZONE v_tz))
              OR NOT private.brizu_no_expediente(_shop_id, a.professional_id, a.starts_at, a.ends_at))
$para$);
SELECT pg_temp.trocar('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)',
  $de$       AND a.starts_at >= (_dia::timestamp AT TIME ZONE v_tz)
$de$,
  $para$       -- 3705: quem começou na véspera e passa da meia-noite também está no dia que fecha
       AND a.ends_at > (_dia::timestamp AT TIME ZONE v_tz)
$para$);
-- o fechamento em vigor vence o guardado: é com ele que o dia fica depois de remover
SELECT pg_temp.trocar('public.brizu_dias_especiais(uuid,date,date)',
  $de$             'motivo', e.motivo) ORDER BY$de$,
  $para$             'motivo', e.motivo, 'fica_fechado', coalesce((
               SELECT b.title FROM public.barber_schedule_blocks AS b
                WHERE b.shop_id = v.shop_id AND b.professional_id IS NULL
                  AND b.reason IN ('feriado_nacional:' || v.dia, 'feriado_regional:' || v.dia, 'dia_fechado:' || v.dia)
                LIMIT 1), e.fechado_titulo)) ORDER BY$para$);
COMMENT ON FUNCTION public.brizu_salvar_dia_especial(uuid, date, jsonb, integer, text) IS
  'Salva o horário especial de uma data ou, com _horario nulo, o remove (o dia que ele reabriu volta a fechar): dona, administração e gerência. Não mexe em atendimento marcado. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, DIA_PASSADO, HORARIO, PAUSA_TODA, MUDOU, DIA_FECHADO, FICAM_DE_FORA.';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
