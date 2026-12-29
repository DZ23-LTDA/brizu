-- O profissional bloqueia a própria agenda (R62, agenda da equipe, A1).
--
-- Antes: só a gestão lançava bloqueio (20261124003180). Quem ia ao médico à tarde precisava pedir, e até alguém lançar
-- o horário continuava aberto para reserva.
--
-- Agora:
--   1. brizu_bloquear_minha_agenda lança UM período na agenda do próprio profissional, com motivo, sem aprovação. Nunca
--      na de colega nem na do estabelecimento inteiro. Plano vencido recusa: bloquear é coisa nova.
--   2. atendimento marcado não muda: brizu_meus_marcados_no_periodo mostra antes quem já está lá, e o lançamento devolve
--      de novo, lido com a trava das reservas tomada.
--   3. brizu_desbloquear_minha_agenda remove só o que foi lançado por aqui (pelo_profissional) e ainda não acabou. O que
--      a gestão, o Google ou o feriado fechou continua com eles. Vale também com o plano vencido: só reduz.
--   4. a gestão é avisada: brizu_bloqueios_da_equipe_a_ver conta, para o sino, os lançados nos últimos 3 dias que ainda
--      valem. O motivo aparece na lista de bloqueios, que ela já lê, e ela pode remover.
--   5. pela API ninguém marca um bloqueio como lançado pelo profissional, nem passa o dele para outra pessoa.
--
-- Recria private.brizu_bloqueio_pela_api (20261124003180) com o item 5.
-- Rollback: docs/deploy/rollback/20261124003416-desfaz-profissional-bloqueia-a-propria-agenda.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.barber_schedule_blocks ADD COLUMN pelo_profissional boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.barber_schedule_blocks.pelo_profissional IS
  'Lançado pelo próprio profissional (brizu_bloquear_minha_agenda): só esses ele remove, e a gestão é avisada.';
CREATE INDEX barber_schedule_blocks_pelo_profissional_idx
  ON public.barber_schedule_blocks (shop_id, created_at) WHERE pelo_profissional;

CREATE OR REPLACE FUNCTION private.brizu_bloqueio_pela_api()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN coalesce(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.reason ~* '^\s*gcal\s*:' THEN
      RAISE EXCEPTION 'bloqueio_do_google' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:'
     OR (TG_OP = 'UPDATE' AND OLD.reason ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:') THEN
    RAISE EXCEPTION 'motivo_reservado' USING ERRCODE = '42501';
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.serie_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND (NEW.serie_id IS NOT NULL OR OLD.serie_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'ocorrencia_de_serie' USING ERRCODE = '42501';
  END IF;
  -- o que está marcado como lançado pelo profissional foi ele quem lançou, com as palavras dele
  IF (TG_OP = 'INSERT' AND NEW.pelo_profissional)
     OR (TG_OP = 'UPDATE' AND (NEW.pelo_profissional OR OLD.pelo_profissional)) THEN
    RAISE EXCEPTION 'lancado_pelo_profissional' USING ERRCODE = '42501';
  END IF;
  IF NEW.professional_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.professionals AS p
     WHERE p.id = NEW.professional_id AND p.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'profissional_de_outra_loja' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- quem já está marcado na agenda do próprio profissional: total e os 50 primeiros
CREATE FUNCTION public.brizu_meus_marcados_no_periodo(
  _professional_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_resposta jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.owns_professional_record(_professional_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  WITH marcados AS (
    SELECT a.id, a.starts_at, c.name AS cliente, sv.name AS servico
      FROM public.appointments AS a
      LEFT JOIN public.clients AS c ON c.id = a.client_id
      LEFT JOIN public.services AS sv ON sv.id = a.service_id
     WHERE a.professional_id = _professional_id
       AND a.status IN ('pending', 'confirmed')
       AND a.ends_at > _starts_at AND a.starts_at < _ends_at
  )
  SELECT jsonb_build_object(
           'total', (SELECT count(*) FROM marcados),
           'atendimentos', coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.starts_at, m.id)
                                       FROM (SELECT * FROM marcados ORDER BY starts_at, id LIMIT 50) AS m), '[]'::jsonb))
    INTO v_resposta;
  RETURN v_resposta;
END;
$$;
COMMENT ON FUNCTION public.brizu_meus_marcados_no_periodo(uuid, timestamptz, timestamptz) IS
  'Atendimentos em aberto na agenda do PRÓPRIO profissional num período: total e os 50 primeiros, só com o nome do cliente. Só lê.';
REVOKE ALL ON FUNCTION public.brizu_meus_marcados_no_periodo(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_marcados_no_periodo(uuid, timestamptz, timestamptz) TO authenticated;

CREATE FUNCTION public.brizu_bloquear_minha_agenda(
  _professional_id uuid, _starts_at timestamptz, _ends_at timestamptz, _titulo text, _detalhe text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_id uuid;
  v_titulo text := btrim(coalesce(_titulo, ''));
  v_detalhe text := nullif(btrim(coalesce(_detalhe, '')), '');
BEGIN
  IF auth.uid() IS NULL OR public.owns_professional_record(_professional_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id AND p.active;
  IF v_loja IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(v_loja) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  IF char_length(v_titulo) NOT BETWEEN 1 AND 100 OR char_length(v_detalhe) > 500
     OR v_titulo ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:' OR v_detalhe ~* '^\s*(gcal|feriado\w*|dia_fechado)\s*:' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO');
  END IF;
  -- até 366 dias, com a hora que a mudança de horário pode somar (como brizu_criar_bloqueio)
  IF _starts_at IS NULL OR _ends_at IS NULL OR _ends_at <= _starts_at OR _ends_at <= now()
     OR _ends_at - _starts_at > interval '8785 hours' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;

  -- a trava das reservas: a reserva em andamento termina antes, e a próxima já enxerga o bloqueio
  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.professional_id = _professional_id AND b.pelo_profissional
       AND b.starts_at = _starts_at AND b.ends_at = _ends_at) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_EXISTE');
  END IF;
  IF (SELECT count(*) FROM public.barber_schedule_blocks AS b
       WHERE b.professional_id = _professional_id AND b.pelo_profissional AND b.ends_at > now()) >= 100 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LIMITE');
  END IF;
  INSERT INTO public.barber_schedule_blocks
    (shop_id, professional_id, starts_at, ends_at, title, reason, pelo_profissional)
  VALUES (v_loja, _professional_id, _starts_at, _ends_at, v_titulo, v_detalhe, true)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id,
    'marcados', public.brizu_meus_marcados_no_periodo(_professional_id, _starts_at, _ends_at));
END;
$$;
COMMENT ON FUNCTION public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text) IS
  'O profissional bloqueia um período da PRÓPRIA agenda. Não mexe em atendimento marcado: devolve quem ficou embaixo. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, TEXTO, PERIODO, JA_EXISTE, LIMITE.';
REVOKE ALL ON FUNCTION public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text) TO authenticated;

CREATE FUNCTION public.brizu_desbloquear_minha_agenda(_bloqueio_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- a mesma resposta para o que não existe, o de colega e o que não foi ele quem lançou
  DELETE FROM public.barber_schedule_blocks AS b
   WHERE b.id = _bloqueio_id AND b.pelo_profissional AND b.ends_at > now()
     AND auth.uid() IS NOT NULL AND public.owns_professional_record(b.professional_id);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_desbloquear_minha_agenda(uuid) IS
  'O profissional remove um bloqueio que ele mesmo lançou e que ainda não acabou. Código: NAO_ENCONTRADO.';
REVOKE ALL ON FUNCTION public.brizu_desbloquear_minha_agenda(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desbloquear_minha_agenda(uuid) TO authenticated;

-- o sino da gestão. Quem é da gestão E atende não é avisado do que ele mesmo lançou
CREATE FUNCTION public.brizu_bloqueios_da_equipe_a_ver(_shop_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT count(*)::integer
    FROM public.barber_schedule_blocks AS b
    JOIN public.professionals AS p ON p.id = b.professional_id
   WHERE b.shop_id = _shop_id AND b.pelo_profissional
     AND b.created_at > now() - interval '3 days' AND b.ends_at > now()
     AND p.user_id IS DISTINCT FROM auth.uid()
     AND auth.uid() IS NOT NULL AND public.is_shop_manager(_shop_id, auth.uid())
$$;
COMMENT ON FUNCTION public.brizu_bloqueios_da_equipe_a_ver(uuid) IS
  'Quantos bloqueios os profissionais lançaram nos últimos 3 dias e ainda valem. Só para a gestão; para os demais, zero.';
REVOKE ALL ON FUNCTION public.brizu_bloqueios_da_equipe_a_ver(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_bloqueios_da_equipe_a_ver(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
