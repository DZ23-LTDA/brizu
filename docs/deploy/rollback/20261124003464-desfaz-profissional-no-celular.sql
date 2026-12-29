-- Desfaz 20261124003464. Primeiro volte o app, que chama brizu_atender_agora e brizu_definir_chaves_do_profissional; depois este SQL, e
-- regere a ACL do corte. O profissional deixa de ver quanto ganhou hoje, de atender sem hora por aqui e volta a marcar pela porta geral.
-- Nenhum atendimento ou bloqueio se perde; as três chaves do estabelecimento são apagadas.
BEGIN;
DROP FUNCTION IF EXISTS public.brizu_marcados_sob_bloqueios_da_equipe(uuid);
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3464: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_comissoes_minhas(uuid,integer)',
  $de$             'mes_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_mes), 0)::bigint,
             'hoje_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_hoje), 0)::bigint,
             'hoje_quantidade', count(*) FILTER (WHERE c.created_at >= v_hoje))
$de$,
  $para$             'mes_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_mes), 0)::bigint)
$para$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_minhas(uuid,integer)',
  $de$  -- o primeiro instante do mês e o do dia correntes no relógio da loja
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone,
         date_trunc('day', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    INTO v_mes, v_hoje
$de$,
  $para$  -- o primeiro instante do mês corrente no relógio da loja
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    INTO v_mes
$para$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_minhas(uuid,integer)',
  $de$  v_mes timestamp with time zone;
  v_hoje timestamp with time zone;
$de$,
  $para$  v_mes timestamp with time zone;
$para$);

SELECT pg_temp.trocar(
  'public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  $de$    IF public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id) = 'professional' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
    END IF;
$de$,
  $para$    PERFORM public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id);
$para$);

SELECT pg_temp.trocar(
  'public.book_appointment_admin_authorized(uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)',
  $de$  if public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id) = 'professional' then
    return query select false, null::uuid, 'forbidden'::text;
    return;
  end if;
$de$,
  $para$  perform public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id);
$para$);

SELECT pg_temp.trocar(
  'public.brizu_bloquear_minha_agenda(uuid,timestamptz,timestamptz,text,text)',
  $de$  PERFORM private.trava_profissional(_professional_id);
  -- alguém está pagando por esse horário: bloquear agora poria o cliente embaixo sem ele aparecer na lista
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _professional_id AND h.expires_at > clock_timestamp()
       AND h.ends_at > _starts_at AND h.starts_at < _ends_at) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RESERVA_EM_ANDAMENTO');
  END IF;
  IF NOT private.brizu_eh_pausa(v_loja, _starts_at, _ends_at) AND EXISTS (
    SELECT 1 FROM public.appointments AS a
     WHERE a.professional_id = _professional_id AND a.status IN ('pending', 'confirmed')
       AND a.ends_at > _starts_at AND a.starts_at < _ends_at) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OCUPADO');
  END IF;
$de$,
  $para$  PERFORM private.trava_profissional(_professional_id);
$para$);

SELECT pg_temp.trocar(
  'public.brizu_bloquear_minha_agenda(uuid,timestamptz,timestamptz,text,text)',
  $de$  IF (SELECT CASE WHEN private.brizu_eh_pausa(v_loja, _starts_at, _ends_at)
                  THEN s.profissional_pausa ELSE s.profissional_folga END
        FROM public.shops AS s WHERE s.id = v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DESLIGADO',
      'pausa', private.brizu_eh_pausa(v_loja, _starts_at, _ends_at));
  END IF;
$de$,
  $para$$para$);

DROP FUNCTION public.brizu_atender_agora(uuid, uuid, uuid, text);
DROP FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean);
DROP FUNCTION private.brizu_eh_pausa(uuid, timestamptz, timestamptz);
DROP TRIGGER brizu_chaves_do_profissional_pela_api ON public.shops;
DROP FUNCTION private.brizu_chaves_do_profissional_pela_api();
ALTER TABLE public.shops
  DROP COLUMN profissional_pausa, DROP COLUMN profissional_folga, DROP COLUMN profissional_atende_sem_hora;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
