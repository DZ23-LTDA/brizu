-- Renovação dos canais de aviso do Google Agenda.
--
-- O Google encerra cada canal de push em até 7 dias. A rota
-- /api/public/hooks/google-agenda-renovar troca os que vencem nas próximas
-- 48 h e relê a agenda depois; aqui ela é agendada de hora em hora.
--
-- Fila no banco (sem duas execuções na mesma conexão):
--   gcal_renovar_apos      reserva (15 min) enquanto processa; depois de uma
--                          falha, espera de 6 h — conexão com problema
--                          permanente não ocupa a vez das outras.
--   gcal_renovacao_reserva identificador da reserva: só quem reservou solta
--                          (uma execução atrasada não mexe na reserva de outra).
--   gcal_reler_pendente    releitura da agenda por fazer. Marcada JÁ na reserva
--                          de quem vai trocar de canal e limpa só depois de uma
--                          releitura bem-sucedida: se o processo morrer no meio,
--                          a próxima execução relê.
ALTER TABLE public.professional_calendar_tokens
  ADD COLUMN IF NOT EXISTS gcal_renovar_apos timestamptz,
  ADD COLUMN IF NOT EXISTS gcal_renovacao_reserva uuid,
  ADD COLUMN IF NOT EXISTS gcal_reler_pendente boolean NOT NULL DEFAULT false,
  -- Trava da RELEITURA da agenda (vale para todos: rotina, aviso do Google,
  -- sincronização manual): duas releituras da mesma agenda ao mesmo tempo
  -- poderiam gravar fora de ordem (a mais velha apagando o que a nova criou).
  ADD COLUMN IF NOT EXISTS gcal_releitura_id uuid,
  ADD COLUMN IF NOT EXISTS gcal_releitura_ate timestamptz,
  -- alguém pediu releitura enquanto outra rodava: quem segura a trava relê de
  -- novo ao terminar (ou deixa pendente para a rotina)
  ADD COLUMN IF NOT EXISTS gcal_releitura_pedida boolean NOT NULL DEFAULT false,
  -- Quando a pendência nasceu e quando a releitura em curso começou: uma
  -- releitura só consome pendência MAIS ANTIGA que ela (uma que começou antes
  -- da troca de canal não apaga a pendência criada pela troca).
  ADD COLUMN IF NOT EXISTS gcal_reler_pendente_desde timestamptz,
  ADD COLUMN IF NOT EXISTS gcal_releitura_inicio timestamptz;

-- A reserva só olha conexões ativas do Google, pela ordem de vencimento.
CREATE INDEX IF NOT EXISTS professional_calendar_tokens_renovacao_google_idx
  ON public.professional_calendar_tokens (gcal_expiration NULLS FIRST, id)
  WHERE provider = 'google' AND state = 'CONNECTED';
CREATE INDEX IF NOT EXISTS professional_calendar_tokens_releitura_pendente_idx
  ON public.professional_calendar_tokens (id)
  WHERE provider = 'google' AND state = 'CONNECTED' AND gcal_reler_pendente;

-- Trava da releitura. Devolve o id da trava, 'ocupada' ou 'sem_conexao'.
-- Ocupada: o pedido fica registrado de forma DURÁVEL — gcal_releitura_pedida
-- (quem segura a trava relê de novo) e gcal_reler_pendente (se quem segura
-- não puder ou cair, a rotina horária relê).
CREATE OR REPLACE FUNCTION public.brizu_iniciar_releitura_google(
  _professional_id uuid,
  _segundos integer
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
  v_agora timestamptz := clock_timestamp();
BEGIN
  -- Serializa com o término da trava: sem isto, entre "está ocupada" e
  -- "registra o pedido" a trava poderia ser solta e o pedido ficaria sem dono.
  PERFORM 1 FROM public.professional_calendar_tokens
   WHERE professional_id = _professional_id
     AND provider = 'google'
   FOR UPDATE;
  UPDATE public.professional_calendar_tokens
     SET gcal_releitura_id = gen_random_uuid(),
         gcal_releitura_ate = now() + make_interval(secs => least(greatest(coalesce(_segundos, 60), 1), 600)),
         gcal_releitura_pedida = false,
         gcal_releitura_inicio = v_agora,
         -- A releitura começa MARCANDO a pendência: só o término bem-sucedido
         -- a consome. Se o processo cair no meio (ou o término falhar), ela
         -- fica e a rotina horária relê.
         gcal_reler_pendente = true,
         gcal_reler_pendente_desde = greatest(coalesce(gcal_reler_pendente_desde, v_agora), v_agora)
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND state = 'CONNECTED'
     AND (gcal_releitura_ate IS NULL OR gcal_releitura_ate < now())
  RETURNING gcal_releitura_id INTO v_id;
  IF v_id IS NOT NULL THEN
    RETURN v_id::text;
  END IF;
  UPDATE public.professional_calendar_tokens
     SET gcal_releitura_pedida = true,
         gcal_reler_pendente = true,
         gcal_reler_pendente_desde = clock_timestamp()
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND state = 'CONNECTED';
  IF FOUND THEN
    RETURN 'ocupada';
  END IF;
  RETURN 'sem_conexao';
END;
$fn$;

-- Solta a trava (só a mesma) e devolve se AINDA RESTA releitura por fazer
-- (NULL = trava não era esta): houve pedido enquanto ela estava presa, ou a
-- pendência nasceu depois que esta releitura começou (ex.: troca de canal). Releitura bem-sucedida SEM pedido no meio
-- consome a pendência; com pedido, a pendência fica (quem chamou relê de novo
-- ou a rotina horária relê).
-- Mantém a trava durante uma gravação longa. false = a trava não é mais
-- desta releitura (venceu e outra pegou): quem grava tem de parar.
CREATE OR REPLACE FUNCTION public.brizu_manter_releitura_google(
  _professional_id uuid,
  _id uuid,
  _segundos integer
)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH atual AS (
    UPDATE public.professional_calendar_tokens
       SET gcal_releitura_ate = now() + make_interval(secs => least(greatest(coalesce(_segundos, 60), 1), 600))
     WHERE professional_id = _professional_id
       AND provider = 'google'
       AND gcal_releitura_id = _id
       AND gcal_releitura_ate >= now()
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM atual);
$fn$;

DROP FUNCTION IF EXISTS public.brizu_terminar_releitura_google(uuid, uuid, boolean);
CREATE OR REPLACE FUNCTION public.brizu_terminar_releitura_google(
  _professional_id uuid,
  _id uuid,
  _ok boolean
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_pedida boolean;
  v_inicio timestamptz;
  v_desde timestamptz;
  v_resta boolean;
BEGIN
  -- lê o pedido ANTES de limpar, com a linha travada
  SELECT gcal_releitura_pedida, gcal_releitura_inicio, gcal_reler_pendente_desde
    INTO v_pedida, v_inicio, v_desde
    FROM public.professional_calendar_tokens
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND gcal_releitura_id = _id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE public.professional_calendar_tokens
     SET gcal_releitura_id = NULL,
         gcal_releitura_ate = NULL,
         gcal_releitura_pedida = false,
         gcal_releitura_inicio = NULL,
         -- OK sem pedido e sem pendência mais nova: consome. Falhou: fica
         -- pendente (durável — a rotina horária relê, venha de onde vier).
         gcal_reler_pendente = CASE
           WHEN coalesce(_ok, false) AND NOT v_pedida
                AND (v_desde IS NULL OR v_inicio >= v_desde) THEN false
           WHEN NOT coalesce(_ok, false) THEN true
           ELSE gcal_reler_pendente
         END,
         gcal_reler_pendente_desde = CASE
           WHEN NOT coalesce(_ok, false) THEN coalesce(gcal_reler_pendente_desde, clock_timestamp())
           ELSE gcal_reler_pendente_desde
         END
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND gcal_releitura_id = _id
  RETURNING gcal_reler_pendente INTO v_resta;
  -- releitura que falhou: só interessa se houve pedido (quem chamou já sabe
  -- que falhou); releitura OK: resta se a pendência não foi consumida
  RETURN CASE WHEN coalesce(_ok, false) THEN v_pedida OR v_resta ELSE v_pedida END;
END;
$fn$;

-- Grava o canal novo e, NO MESMO COMANDO, marca a releitura que cobre a troca
-- como pendente (hora do banco): uma queda entre as duas coisas não deixa a
-- troca sem releitura. Só grava na mesma conexão (mesma chave cifrada, ainda
-- CONNECTED) e se o canal registrado ainda é o lido (compare-and-swap).
-- Devolve o professional_id gravado, ou NULL se nada foi gravado.
DROP FUNCTION IF EXISTS public.brizu_marcar_releitura_pendente_google(uuid);
CREATE OR REPLACE FUNCTION public.brizu_gravar_canal_google(
  _professional_id uuid,
  _conexao text,
  _canal_anterior text,
  _canal text,
  _recurso text,
  _expira timestamptz
)
RETURNS uuid
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.professional_calendar_tokens
     SET gcal_channel_id = _canal,
         gcal_resource_id = _recurso,
         gcal_expiration = _expira,
         gcal_reler_pendente = true,
         gcal_reler_pendente_desde = clock_timestamp()
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND state = 'CONNECTED'
     AND refresh_token_enc IS NOT DISTINCT FROM _conexao
     AND gcal_channel_id IS NOT DISTINCT FROM _canal_anterior
  RETURNING professional_id;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_gravar_canal_google(uuid, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_canal_google(uuid, text, text, text, text, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.brizu_iniciar_releitura_google(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_iniciar_releitura_google(uuid, integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_manter_releitura_google(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_manter_releitura_google(uuid, uuid, integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_terminar_releitura_google(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_terminar_releitura_google(uuid, uuid, boolean) TO service_role;

-- Reserva até _limite conexões (no máximo 50) que precisam de canal novo ou de
-- releitura. FOR UPDATE SKIP LOCKED + prazo: outra execução não pega as mesmas.
DROP FUNCTION IF EXISTS public.brizu_reservar_renovacao_google(timestamptz, integer);
DROP FUNCTION IF EXISTS public.brizu_reservar_renovacao_google(timestamptz, integer, boolean);
CREATE OR REPLACE FUNCTION public.brizu_reservar_renovacao_google(
  _vence_antes_de timestamptz,
  _limite integer,
  -- true: só conexões que precisam de canal novo (sem releitura só pendente)
  _so_canal boolean DEFAULT false
)
RETURNS TABLE (professional_id uuid, reserva uuid, precisa_canal boolean)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  WITH alvo AS (
    SELECT t.id
    FROM public.professional_calendar_tokens t
    WHERE t.provider = 'google'
      AND t.state = 'CONNECTED'
      AND (t.gcal_renovar_apos IS NULL OR t.gcal_renovar_apos <= now())
      AND (t.gcal_expiration IS NULL
           OR t.gcal_expiration < _vence_antes_de
           OR (t.gcal_reler_pendente AND NOT coalesce(_so_canal, false)))
    -- Canal vencendo SEMPRE primeiro (sem canal, nenhum aviso chega); depois
    -- as releituras pendentes. Assim uma releitura que falha sempre nunca
    -- atrasa a renovação de ninguém.
    ORDER BY (t.gcal_expiration IS NULL OR t.gcal_expiration < _vence_antes_de) DESC,
             t.gcal_reler_pendente DESC,
             t.gcal_expiration ASC NULLS FIRST,
             t.id
    LIMIT least(greatest(coalesce(_limite, 1), 1), 50)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.professional_calendar_tokens t
     SET gcal_renovar_apos = now() + interval '15 minutes',
         gcal_renovacao_reserva = gen_random_uuid(),
         gcal_reler_pendente = t.gcal_reler_pendente
           OR t.gcal_expiration IS NULL
           OR t.gcal_expiration < _vence_antes_de,
         gcal_reler_pendente_desde = CASE
           WHEN t.gcal_expiration IS NULL OR t.gcal_expiration < _vence_antes_de THEN clock_timestamp()
           ELSE t.gcal_reler_pendente_desde
         END
    FROM alvo
   WHERE t.id = alvo.id
  RETURNING t.professional_id,
            t.gcal_renovacao_reserva,
            (t.gcal_expiration IS NULL OR t.gcal_expiration < _vence_antes_de);
$fn$;

-- Solta a reserva com a espera pedida (0 = volta já; o servidor usa 10 min
-- depois de um sucesso e 6 h depois de uma falha; teto de 1 dia).
-- _reler_pendente NULL mantém o valor atual. Só vale para a MESMA reserva.
DROP FUNCTION IF EXISTS public.brizu_liberar_renovacao_google(uuid, boolean, boolean);
DROP FUNCTION IF EXISTS public.brizu_liberar_renovacao_google(uuid, uuid, boolean, boolean);
CREATE OR REPLACE FUNCTION public.brizu_liberar_renovacao_google(
  _professional_id uuid,
  _reserva uuid,
  _espera_s integer,
  _reler_pendente boolean
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  UPDATE public.professional_calendar_tokens
     SET gcal_renovar_apos = CASE WHEN coalesce(_espera_s, 0) > 0
           THEN now() + make_interval(secs => least(_espera_s, 86400)) END,
         gcal_renovacao_reserva = NULL,
         gcal_reler_pendente = coalesce(_reler_pendente, gcal_reler_pendente),
         gcal_reler_pendente_desde = CASE
           WHEN _reler_pendente THEN clock_timestamp()
           ELSE gcal_reler_pendente_desde
         END
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND gcal_renovacao_reserva = _reserva;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_reservar_renovacao_google(timestamptz, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_reservar_renovacao_google(timestamptz, integer, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_liberar_renovacao_google(uuid, uuid, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_liberar_renovacao_google(uuid, uuid, integer, boolean) TO service_role;

-- Gravações da releitura COM a trava conferida no mesmo comando ("fencing"):
-- cada bloqueio gravado ou removido confere, dentro da mesma transação, que
-- a trava da releitura ainda é desta execução e não venceu, e segura a linha
-- da conexão (FOR SHARE) — outra releitura não consegue pegar a trava no meio
-- de uma gravação. Trava perdida → exceção 'calendar_trava_perdida' e nada é
-- gravado: uma releitura velha não sobrescreve nem apaga o que a nova gravou.
CREATE OR REPLACE FUNCTION private.brizu_conferir_trava_releitura_google(
  _professional_id uuid,
  _trava uuid
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  PERFORM 1
    FROM public.professional_calendar_tokens
   WHERE professional_id = _professional_id
     AND provider = 'google'
     AND gcal_releitura_id = _trava
     AND gcal_releitura_ate >= clock_timestamp()
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'calendar_trava_perdida' USING ERRCODE = 'P0001';
  END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION private.brizu_conferir_trava_releitura_google(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Grava um bloqueio vindo do Google. _existente: atualiza só o bloqueio já
-- importado deste evento (mesmo id, loja, profissional e motivo); senão cria
-- (id estável derivado do evento; conflito de id atualiza). Devolve o id.
CREATE OR REPLACE FUNCTION public.brizu_aplicar_bloqueio_google(
  _professional_id uuid,
  _trava uuid,
  _id uuid,
  _shop_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _title text,
  _reason text,
  _existente boolean
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  PERFORM private.brizu_conferir_trava_releitura_google(_professional_id, _trava);
  IF _reason IS NULL OR left(_reason, 5) <> 'gcal:' THEN
    RAISE EXCEPTION 'calendar_bloqueio_invalido' USING ERRCODE = 'P0001';
  END IF;
  IF _existente THEN
    UPDATE public.barber_schedule_blocks
       SET starts_at = _starts_at,
           ends_at = _ends_at,
           title = _title
     WHERE id = _id
       AND shop_id = _shop_id
       AND professional_id = _professional_id
       AND reason = _reason
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.barber_schedule_blocks (id, shop_id, professional_id, starts_at, ends_at, title, reason)
    VALUES (_id, _shop_id, _professional_id, _starts_at, _ends_at, _title, _reason)
    ON CONFLICT (id) DO UPDATE
       SET starts_at = EXCLUDED.starts_at,
           ends_at = EXCLUDED.ends_at,
           title = EXCLUDED.title
     WHERE barber_schedule_blocks.shop_id = EXCLUDED.shop_id
       AND barber_schedule_blocks.professional_id = EXCLUDED.professional_id
       AND barber_schedule_blocks.reason = EXCLUDED.reason
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_aplicar_bloqueio_google(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aplicar_bloqueio_google(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) TO service_role;

-- Remove bloqueios do Google que sumiram da agenda (só os desta loja,
-- profissional e janela, e só com motivo 'gcal:'). Devolve os ids removidos.
CREATE OR REPLACE FUNCTION public.brizu_remover_bloqueios_google(
  _professional_id uuid,
  _trava uuid,
  _shop_id uuid,
  _ids uuid[],
  _time_min timestamptz,
  _time_max timestamptz
)
RETURNS uuid[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_ids uuid[];
BEGIN
  PERFORM private.brizu_conferir_trava_releitura_google(_professional_id, _trava);
  WITH apagados AS (
    DELETE FROM public.barber_schedule_blocks
     WHERE id = ANY (coalesce(_ids, '{}'::uuid[]))
       AND shop_id = _shop_id
       AND professional_id = _professional_id
       AND reason LIKE 'gcal:%'
       AND ends_at > _time_min
       AND starts_at < _time_max
    RETURNING id
  )
  SELECT coalesce(array_agg(id), '{}'::uuid[]) INTO v_ids FROM apagados;
  RETURN v_ids;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_remover_bloqueios_google(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_remover_bloqueios_google(uuid, uuid, uuid, uuid[], timestamptz, timestamptz) TO service_role;

-- Agendamento repetível, como o da faxina de fotos: pode ser chamado de novo
-- depois que pg_cron, pg_net e os segredos do Vault existirem (passo do
-- checklist de deploy). Devolve true quando a rotina ficou agendada.
CREATE OR REPLACE FUNCTION public.brizu_agendar_renovacao_google()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_renovacao_google: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
    PERFORM cron.unschedule('brizu-renovar-canais-google');
  END IF;

  PERFORM cron.schedule(
    'brizu-renovar-canais-google',
    '15 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/google-agenda-renovar',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 300000
      );
    $job$
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_renovacao_google() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_renovacao_google() TO service_role;

DO $$
BEGIN
  IF NOT public.brizu_agendar_renovacao_google() THEN
    RAISE WARNING 'brizu_google_renovar_canais: renovação NAO agendada ainda; passo obrigatorio do deploy';
  END IF;
END $$;
