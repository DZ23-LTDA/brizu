-- R45: agenda as rotas de rotina do app que nenhuma migração agendava.
--
-- Sem isto, nada roda no Brizu: lembretes e confirmações de horário
-- (barber-reminders), pedidos de avaliação (review-requests), as rotinas
-- diárias da Sofia (insights, conteúdo, alertas e backtest de retorno), a
-- fila das respostas da Sofia no WhatsApp (sofia-outbox: o webhook da
-- Evolution só ENFILEIRA em sofia_dispatch_outbox, e a rota é o único
-- consumidor), o blog (blog-cron) e a faxina da plataforma (platform-cleanup).
--
-- Todas seguem o padrão das outras rotinas (ex.: 20261124001710): pg_cron +
-- pg_net, URL e segredo lidos do Vault NA HORA da chamada (BARBER_HOOK_BASE_URL
-- e CRON_SECRET, cabeçalho x-cron-secret), idempotentes (desagenda e agenda de
-- novo) e só o servidor agenda. blog-cron e platform-cleanup deixam o segredo
-- próprio por Bearer (BLOG_CRON_SECRET, PLATFORM_CLEANUP_SECRET) e passam ao
-- CRON_SECRET, no mesmo commit das rotas.
--
-- Rotinas do legado com outro nome que chamem a MESMA rota (o dz23barber teve
-- vários nomes para a mesma rotina, alguns duplicados) são desagendadas, para
-- a rota não rodar duas vezes. A busca é pela rota no comando, não pelo nome.
--
-- Horários em UTC (o pg_cron roda em UTC), os mesmos do legado, salvo o blog
-- (08:00 em Brasília, o que o painel mostra).
--
-- A trava supabase/verificacoes/deploy-rotinas-agendadas.sql e o passo 10 de
-- scripts/deploy/pre-checagens.sql guardam o MD5 do comando de cada rotina.
-- Mudou o texto do comando aqui? Atualize os dois no mesmo commit.

BEGIN;

-- Agenda UMA rotina do app. Privada: só os agendadores públicos abaixo a
-- chamam (com nome, horário e rota fixos). Devolve false, com aviso, se faltar
-- pg_cron/pg_net ou um segredo válido no Vault; nesse caso não mexe em nada.
CREATE OR REPLACE FUNCTION private.brizu_agendar_rotina_do_app(p_nome text, p_agenda text, p_rota text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_job record;
  v_sobras text;
BEGIN
  -- os três vão para o texto do comando: só formatos fixos
  IF p_nome IS NULL OR p_nome !~ '^brizu-[a-z0-9-]+$'
     OR p_rota IS NULL OR p_rota !~ '^[a-z0-9-]+$'
     OR p_agenda IS NULL OR p_agenda !~ '^[0-9*/,-]+( [0-9*/,-]+){4}$' THEN
    RAISE EXCEPTION 'brizu_agendar_rotina_do_app: nome, horário ou rota fora do formato';
  END IF;
  -- duas chamadas ao mesmo tempo (operador e roteiro) não limpam e agendam a
  -- mesma rota em paralelo: a segunda espera a primeira terminar
  PERFORM pg_advisory_xact_lock(hashtext('brizu_agendar_rotina_do_app:' || p_rota));

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     -- UMA linha de cada segredo: com duplicata, a linha validada aqui poderia
     -- não ser a que o job lê depois
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') <> 1
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') <> 1
     -- o mesmo mínimo que a trava do deploy exige: 32 caracteres, sem espaço
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'CRON_SECRET' AND length(decrypted_secret) >= 32
          AND decrypted_secret !~ '\s')
     -- o segredo vai no cabeçalho para BARBER_HOOK_BASE_URL || '/api/...': a
     -- MESMA regra da trava do deploy (só https + domínio com rótulos DNS
     -- válidos, nome de até 253 caracteres, porta opcional 1 a 65535, sem
     -- caminho, barra no fim, espaço ou caractere de controle), para a migração
     -- não agendar um destino que a trava recusaria. Fora dela, só o host local
     -- de desenvolvimento, também sem caminho.
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'BARBER_HOOK_BASE_URL'
          AND ((decrypted_secret ~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?$'
                AND length(substring(decrypted_secret FROM '^https://([^:]+)')) <= 253)
               OR decrypted_secret ~ '^http://(localhost|127\.0\.0\.1|host\.docker\.internal)(:[0-9]{1,5})?$')
          AND coalesce(substring(decrypted_secret FROM ':([0-9]{1,5})$')::int BETWEEN 1 AND 65535, true))
  THEN
    RAISE WARNING 'brizu_agendar_rotina_do_app(%): pg_cron/pg_net ou segredos do Vault ausentes ou inválidos; NÃO agendada. Configure e chame de novo.', p_nome;
    RETURN false;
  END IF;

  -- a rotina deste nome (inclusive duplicatas) e as do legado que chamam a
  -- mesma rota com outro nome; a rota termina onde termina o nome dela.
  -- Atômico: o pg_cron guarda as rotinas na tabela cron.job, e unschedule e
  -- schedule correm na transação de quem chama (cada chamada é ao menos uma
  -- instrução). Se o schedule falhar, o unschedule é desfeito junto e a rotina
  -- antiga continua (tests/sql/rotinas-do-app.sql prova); o pg_cron só vê o
  -- estado depois do COMMIT, então não há instante sem rotina.
  FOR v_job IN
    SELECT j.jobid FROM cron.job j
     WHERE j.jobname = p_nome
        OR j.command ~ ('/api/public/hooks/' || p_rota || '([^a-z0-9-]|$)')
  LOOP
    PERFORM cron.unschedule(v_job.jobid);
  END LOOP;

  -- sobrou outra rotina citando esta rota (URL montada por concatenação,
  -- outro formato)? Ela rodaria junto com a nova: recusa sem agendar, e a
  -- transação desfaz a limpeza acima. Mesma busca da trava do deploy.
  SELECT string_agg(format('%s (jobid %s)', coalesce(j.jobname, '(sem nome)'), j.jobid), ', ')
    INTO v_sobras
    FROM cron.job j
   WHERE j.command ~ ('(^|[^a-z0-9-])' || p_rota || '([^a-z0-9-]|$)');
  IF v_sobras IS NOT NULL THEN
    RAISE EXCEPTION 'brizu_agendar_rotina_do_app(%): outra rotina chama a rota %: %; desagende-a e aplique de novo',
      p_nome, p_rota, v_sobras;
  END IF;

  PERFORM cron.schedule(
    p_nome,
    p_agenda,
    format($job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/%s',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 55000
      );
    $job$, p_rota)
  );
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION private.brizu_agendar_rotina_do_app(text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Lembretes e confirmações de horário, a cada 15 min.
CREATE OR REPLACE FUNCTION public.brizu_agendar_lembretes()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-lembretes', '*/15 * * * *', 'barber-reminders');
END;
$fn$;

-- Pedidos de avaliação, de hora em hora.
CREATE OR REPLACE FUNCTION public.brizu_agendar_pedidos_de_avaliacao()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-pedidos-de-avaliacao', '0 * * * *', 'review-requests');
END;
$fn$;

-- As quatro rotinas diárias/semanais da Sofia. A validação é a mesma para as
-- quatro: se a primeira não agenda, nenhuma agenda.
CREATE OR REPLACE FUNCTION public.brizu_agendar_rotinas_da_sofia()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT private.brizu_agendar_rotina_do_app('brizu-sofia-insights', '0 3 * * *', 'sofia-auto-insights') THEN
    RETURN false;
  END IF;
  IF NOT private.brizu_agendar_rotina_do_app('brizu-sofia-conteudo', '0 4 * * *', 'sofia-content') THEN
    RETURN false;
  END IF;
  IF NOT private.brizu_agendar_rotina_do_app('brizu-sofia-alertas-retorno', '15 3 * * *', 'sofia-return-drift-alerts') THEN
    RETURN false;
  END IF;
  RETURN private.brizu_agendar_rotina_do_app('brizu-sofia-backtest-retorno', '45 4 * * 0', 'sofia-return-drift-backtest');
END;
$fn$;

-- A fila das respostas da Sofia no WhatsApp, a cada minuto: a cliente espera a
-- resposta. Com a fila vazia, a rota faz uma consulta (claim) e sai; duas
-- execuções seguidas não pegam a mesma linha (claim_sofia_dispatch_outbox
-- marca processing com lock_token e FOR UPDATE SKIP LOCKED).
CREATE OR REPLACE FUNCTION public.brizu_agendar_fila_da_sofia()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-fila-da-sofia', '* * * * *', 'sofia-outbox');
END;
$fn$;

-- Blog: publica os agendados vencidos (a geração só com BLOG_GENERATION_ENABLED).
-- 11:00 UTC = 08:00 em Brasília, o horário que o painel mostra
-- (BLOG_GENERATION_TIME, padrão 08:00 America/Sao_Paulo, é só informativo).
CREATE OR REPLACE FUNCTION public.brizu_agendar_blog()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-blog', '0 11 * * *', 'blog-cron');
END;
$fn$;

-- Faxina da plataforma (retenção de chaves de idempotência, eventos de
-- pagamento e auditoria do WhatsApp).
CREATE OR REPLACE FUNCTION public.brizu_agendar_limpeza_plataforma()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-limpeza-plataforma', '0 3 * * *', 'platform-cleanup');
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_agendar_lembretes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_agendar_pedidos_de_avaliacao() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_agendar_rotinas_da_sofia() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_agendar_fila_da_sofia() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_agendar_blog() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_agendar_limpeza_plataforma() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_lembretes() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_pedidos_de_avaliacao() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_rotinas_da_sofia() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_fila_da_sofia() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_blog() TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_limpeza_plataforma() TO service_role;

-- A fila da Sofia nunca teve consumidor agendado: o que ficou pendente nela é
-- resposta de horas ou dias atrás, fora de contexto. Na ativação, o que tem
-- mais de 15 minutos vira 'dead' (com o motivo) em vez de sair em rajada para
-- clientes reais quando a rotina rodar pela primeira vez. Privada: só esta
-- migração chama; devolve quantas expirou.
CREATE OR REPLACE FUNCTION private.brizu_expirar_fila_da_sofia_antiga(p_idade interval)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n integer;
BEGIN
  IF p_idade IS NULL OR p_idade < interval '5 minutes' THEN
    RAISE EXCEPTION 'brizu_expirar_fila_da_sofia_antiga: idade mínima de 5 minutos';
  END IF;
  UPDATE public.sofia_dispatch_outbox
     SET status = 'dead',
         next_attempt_at = NULL,
         last_error = 'SOFIA_EXPIRADA_NA_ATIVACAO_DA_FILA',
         lock_token = NULL,
         locked_at = NULL,
         updated_at = now()
   WHERE created_at < now() - p_idade
     AND (status IN ('pending', 'retry')
          OR (status = 'processing' AND locked_at < now() - interval '5 minutes'));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

REVOKE ALL ON FUNCTION private.brizu_expirar_fila_da_sofia_antiga(interval) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_n integer;
BEGIN
  v_n := private.brizu_expirar_fila_da_sofia_antiga(interval '15 minutes');
  RAISE NOTICE 'R45: % resposta(s) antiga(s) da Sofia expirada(s) antes de ligar a fila', v_n;
END;
$$;

-- Sem estas rotinas o app não manda lembrete, não responde pela Sofia nem
-- faz a faxina: a migração falha fechada, como a 20261124001710.
DO $$
BEGIN
  IF NOT public.brizu_agendar_lembretes()
     OR NOT public.brizu_agendar_pedidos_de_avaliacao()
     OR NOT public.brizu_agendar_rotinas_da_sofia()
     OR NOT public.brizu_agendar_fila_da_sofia()
     OR NOT public.brizu_agendar_blog()
     OR NOT public.brizu_agendar_limpeza_plataforma() THEN
    RAISE EXCEPTION 'R45: pg_cron, pg_net ou segredos do Vault (CRON_SECRET, BARBER_HOOK_BASE_URL) ausentes; configure e aplique de novo';
  END IF;
END;
$$;

COMMIT;
