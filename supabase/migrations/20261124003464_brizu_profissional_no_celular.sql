-- 3464 (item 1.204): o profissional vê quanto ganhou hoje, além do mês.
-- brizu_comissoes_minhas ganha hoje_centavos e hoje_quantidade, na mesma soma de onde sai mes_centavos: mesma tabela, mesmo
-- arredondamento, sem as canceladas. "Hoje" é o dia corrente no relógio do estabelecimento, pela data em que a comissão
-- nasceu (na conclusão), que é a regra do mês. O período pedido em _dias não mexe no hoje, como já não mexe no mês.
-- As funções que já existiam são trocadas por trecho, sobre a versão que estiver no banco.
--
-- E o que o profissional faz sozinho, com a chave da dona (e da sócia):
--   profissional_pausa (ligada de fábrica): bloquear a própria agenda hoje, por até 2 h;
--   profissional_folga (desligada de fábrica): bloquear mais que isso ou outro dia, e só sem atendimento marcado;
--   profissional_atende_sem_hora (ligada): "Atender agora" (brizu_atender_agora), para quem chegou sem hora marcada.
-- O profissional deixa de marcar pela porta geral (book_appointment_admin_authorized e brizu_agendar_com_pacote):
-- marcar para depois é da equipe. Quem é dona ou gerência e também atende continua como operadora.
-- Desfazer: docs/deploy/rollback/20261124003464-desfaz-profissional-no-celular.sql
-- Provas: tests/sql/ganhei-hoje.sql e tests/sql/profissional-no-celular.sql
BEGIN;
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
  $de$  v_mes timestamp with time zone;
$de$,
  $para$  v_mes timestamp with time zone;
  v_hoje timestamp with time zone;
$para$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_minhas(uuid,integer)',
  $de$  -- o primeiro instante do mês corrente no relógio da loja
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    INTO v_mes
$de$,
  $para$  -- o primeiro instante do mês e o do dia correntes no relógio da loja
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone,
         date_trunc('day', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    INTO v_mes, v_hoje
$para$);

SELECT pg_temp.trocar(
  'public.brizu_comissoes_minhas(uuid,integer)',
  $de$             'mes_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_mes), 0)::bigint)
$de$,
  $para$             'mes_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_mes), 0)::bigint,
             'hoje_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_hoje), 0)::bigint,
             'hoje_quantidade', count(*) FILTER (WHERE c.created_at >= v_hoje))
$para$);

-- ---------------------------------------------------------------- as chaves
ALTER TABLE public.shops
  ADD COLUMN profissional_pausa boolean NOT NULL DEFAULT true,
  ADD COLUMN profissional_folga boolean NOT NULL DEFAULT false,
  ADD COLUMN profissional_atende_sem_hora boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.shops.profissional_pausa IS
  'O profissional bloqueia a própria agenda hoje, por até 2 h (20261124003464). Só dona e sócia mudam.';
COMMENT ON COLUMN public.shops.profissional_folga IS
  'O profissional bloqueia mais de 2 h ou outro dia, sem atendimento marcado (20261124003464). Só dona e sócia mudam.';
COMMENT ON COLUMN public.shops.profissional_atende_sem_hora IS
  'O profissional atende agora quem chegou sem hora marcada (20261124003464). Só dona e sócia mudam.';

-- a API tem UPDATE na tabela inteira: sem isto a gerência mudaria a chave direto
CREATE FUNCTION private.brizu_chaves_do_profissional_pela_api() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.profissional_pausa, NEW.profissional_folga, NEW.profissional_atende_sem_hora)
         IS DISTINCT FROM (OLD.profissional_pausa, OLD.profissional_folga, OLD.profissional_atende_sem_hora) THEN
    RAISE EXCEPTION 'chave_so_por_funcao' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_chaves_do_profissional_pela_api() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_chaves_do_profissional_pela_api
  BEFORE UPDATE OF profissional_pausa, profissional_folga, profissional_atende_sem_hora ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_chaves_do_profissional_pela_api();

CREATE FUNCTION public.brizu_definir_chaves_do_profissional(
  _shop_id uuid, _pausa boolean DEFAULT NULL, _folga boolean DEFAULT NULL, _atende_sem_hora boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_resposta jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  UPDATE public.shops AS s
     SET profissional_pausa = coalesce(_pausa, s.profissional_pausa),
         profissional_folga = coalesce(_folga, s.profissional_folga),
         profissional_atende_sem_hora = coalesce(_atende_sem_hora, s.profissional_atende_sem_hora)
   WHERE s.id = _shop_id
  RETURNING jsonb_build_object('ok', true, 'pausa', s.profissional_pausa, 'folga', s.profissional_folga,
                               'atende_sem_hora', s.profissional_atende_sem_hora) INTO v_resposta;
  RETURN coalesce(v_resposta, jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO'));
END;
$$;
COMMENT ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean) IS
  'Liga e desliga o que o profissional faz sozinho. Só dona e sócia; vazio não muda. Código: SEM_PERMISSAO.';
REVOKE ALL ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_definir_chaves_do_profissional(uuid, boolean, boolean, boolean) TO authenticated;

-- ---------------------------------------------------------------- bloquear: pausa ou folga
-- pausa = começa e acaba hoje, no relógio do estabelecimento, e dura até 2 h; o resto é folga
CREATE FUNCTION private.brizu_eh_pausa(_shop_id uuid, _starts_at timestamptz, _ends_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(
    _ends_at - _starts_at <= interval '2 hours'
      AND (_starts_at AT TIME ZONE s.timezone)::date = (now() AT TIME ZONE s.timezone)::date
      AND ((_ends_at - interval '1 microsecond') AT TIME ZONE s.timezone)::date = (now() AT TIME ZONE s.timezone)::date,
    false)
    FROM public.shops AS s WHERE s.id = _shop_id
$$;
REVOKE ALL ON FUNCTION private.brizu_eh_pausa(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar(
  'public.brizu_bloquear_minha_agenda(uuid,timestamptz,timestamptz,text,text)',
  $de$    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;
$de$,
  $para$    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;
  IF (SELECT CASE WHEN private.brizu_eh_pausa(v_loja, _starts_at, _ends_at)
                  THEN s.profissional_pausa ELSE s.profissional_folga END
        FROM public.shops AS s WHERE s.id = v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DESLIGADO',
      'pausa', private.brizu_eh_pausa(v_loja, _starts_at, _ends_at));
  END IF;
$para$);

SELECT pg_temp.trocar(
  'public.brizu_bloquear_minha_agenda(uuid,timestamptz,timestamptz,text,text)',
  $de$  PERFORM private.trava_profissional(_professional_id);
$de$,
  $para$  PERFORM private.trava_profissional(_professional_id);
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
$para$);

-- ---------------------------------------------------------------- atender agora
CREATE FUNCTION public.brizu_atender_agora(
  _professional_id uuid, _service_id uuid, _client_id uuid DEFAULT NULL, _nome text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_nome text := nullif(btrim(coalesce(_nome, '')), '');
  v_minutos integer;
  v_preco numeric;
  v_ini timestamptz;
  v_fim timestamptz;
  v_proximo timestamptz;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR public.owns_professional_record(_professional_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id AND p.active;
  IF v_loja IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF (SELECT s.profissional_atende_sem_hora FROM public.shops AS s WHERE s.id = v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DESLIGADO');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(v_loja) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  -- ou a ficha de quem ele já atendeu, ou só o nome de quem chegou; nunca os dois
  IF (_client_id IS NULL) = (v_nome IS NULL)
     OR (v_nome IS NOT NULL AND private.brizu_apelido_valido(v_nome) IS NOT TRUE)
     OR (_client_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.clients AS c
            WHERE c.id = _client_id AND c.shop_id = v_loja AND c.archived_at IS NULL AND c.anonimizada_em IS NULL
              AND EXISTS (SELECT 1 FROM public.appointments AS a
                           WHERE a.client_id = c.id AND a.professional_id = _professional_id))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CLIENTE');
  END IF;
  -- preço e duração do cadastro, os do profissional quando ele tem os dele
  SELECT coalesce(ps.duration_minutes, s.duration_minutes), coalesce(ps.price, s.price)
    INTO v_minutos, v_preco
    FROM public.services AS s
    JOIN public.professional_services AS ps
      ON ps.service_id = s.id AND ps.professional_id = _professional_id AND ps.shop_id = s.shop_id
   WHERE s.id = _service_id AND s.shop_id = v_loja AND s.active;
  IF v_minutos IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SERVICO');
  END IF;

  -- a trava das reservas: o que vale é o que se lê depois dela
  PERFORM private.trava_profissional(_professional_id);
  v_ini := date_trunc('minute', clock_timestamp());
  v_fim := v_ini + make_interval(mins => v_minutos);

  -- sem "confirmar mesmo assim": o que ocupa o horário recusa, e diz quanto há livre
  SELECT min(greatest(x.ini, v_ini)) INTO v_proximo
    FROM (
      SELECT a.starts_at AS ini, a.ends_at AS fim FROM public.appointments AS a
       WHERE a.professional_id = _professional_id AND a.status NOT IN ('canceled', 'no_show')
      UNION ALL
      SELECT h.starts_at, h.ends_at FROM public.appointment_holds AS h
       WHERE h.professional_id = _professional_id AND h.expires_at > clock_timestamp()
      UNION ALL
      SELECT b.starts_at, b.ends_at FROM public.barber_schedule_blocks AS b
       WHERE b.shop_id = v_loja AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      UNION ALL
      SELECT g.start_time, g.end_time FROM public.calendar_busy_blocks AS g
       WHERE g.professional_id = _professional_id
    ) AS x
   WHERE x.ini < v_fim AND x.fim > v_ini;
  IF v_proximo IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OCUPADO',
      'livres', floor(extract(epoch FROM v_proximo - v_ini) / 60)::integer);
  END IF;
  IF NOT private.brizu_no_expediente(v_loja, v_ini, v_fim) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORA_DO_EXPEDIENTE');
  END IF;

  INSERT INTO public.appointments
    (shop_id, professional_id, service_id, client_id, atendido_nome, starts_at, ends_at, status, price, checked_in_at)
  VALUES (v_loja, _professional_id, _service_id, _client_id, v_nome, v_ini, v_fim, 'confirmed', v_preco, clock_timestamp())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
EXCEPTION
  WHEN exclusion_violation OR unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OCUPADO', 'livres', 0);
  WHEN raise_exception THEN
    IF SQLERRM = 'plan_no_agenda' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
    END IF;
    RAISE;
END;
$$;
COMMENT ON FUNCTION public.brizu_atender_agora(uuid, uuid, uuid, text) IS
  'O profissional atende agora quem chegou sem hora, só na própria agenda, com o preço do cadastro. Códigos: SEM_PERMISSAO, DESLIGADO, SOMENTE_LEITURA, CLIENTE, SERVICO, OCUPADO (com os minutos livres), FORA_DO_EXPEDIENTE.';
REVOKE ALL ON FUNCTION public.brizu_atender_agora(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_atender_agora(uuid, uuid, uuid, text) TO authenticated;

-- ---------------------------------------------------------------- a porta geral recusa o profissional
SELECT pg_temp.trocar(
  'public.book_appointment_admin_authorized(uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,boolean,boolean)',
  $de$  perform public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id);
$de$,
  $para$  if public.lock_appointment_actor_scope(_actor_id, _shop_id, _professional_id) = 'professional' then
    return query select false, null::uuid, 'forbidden'::text;
    return;
  end if;
$para$);

SELECT pg_temp.trocar(
  'public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean)',
  $de$    PERFORM public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id);
$de$,
  $para$    IF public.lock_appointment_actor_scope(_uid, _shop_id, _professional_id) = 'professional' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'NAO_AUTORIZADO');
    END IF;
$para$);

-- quem ficou marcado embaixo dos bloqueios que a equipe lançou: só a contagem, feita na hora em que se lê.
-- na_campainha segue o critério de brizu_bloqueios_da_equipe_a_ver (3416).
CREATE FUNCTION public.brizu_marcados_sob_bloqueios_da_equipe(_shop_id uuid)
RETURNS TABLE (bloqueio_id uuid, na_campainha boolean, marcados integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT b.id,
         b.created_at > now() - interval '3 days' AND p.user_id IS DISTINCT FROM auth.uid(),
         (SELECT count(*)::integer
            FROM public.appointments AS a
           WHERE a.professional_id = b.professional_id AND a.status IN ('pending', 'confirmed')
             AND a.ends_at > now() AND a.ends_at > b.starts_at AND a.starts_at < b.ends_at)
    FROM public.barber_schedule_blocks AS b
    JOIN public.professionals AS p ON p.id = b.professional_id
   WHERE b.shop_id = _shop_id AND b.pelo_profissional AND b.ends_at > now()
     AND auth.uid() IS NOT NULL AND public.is_shop_staff(_shop_id, auth.uid())
$$;
COMMENT ON FUNCTION public.brizu_marcados_sob_bloqueios_da_equipe(uuid) IS
  'Quantos atendimentos em aberto estão embaixo de cada bloqueio lançado por profissional. Só para a equipe; para os demais, nada.';
REVOKE ALL ON FUNCTION public.brizu_marcados_sob_bloqueios_da_equipe(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_marcados_sob_bloqueios_da_equipe(uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
