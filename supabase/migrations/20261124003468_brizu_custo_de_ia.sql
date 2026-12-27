-- Quanto cada estabelecimento gasta de IA (item 1.208). ai_usage_logs guardava só tokens de texto: áudio transcrito e voz
-- gerada não deixavam rastro, e nenhuma tela somava. Aqui entram as medidas que faltavam e a soma do mês, sem conteúdo de
-- conversa, só para o servidor da plataforma. O teto da Sofia não muda: ele conta em rate_limit_buckets, não aqui.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- vazio = o provedor não informou; a tela diz "sem medida", nunca zero
ALTER TABLE public.ai_usage_logs
  ADD COLUMN cached_tokens integer,
  ADD COLUMN audio_segundos numeric(10, 2),
  ADD COLUMN caracteres integer,
  ADD CONSTRAINT ai_usage_logs_medidas_validas
    CHECK (cached_tokens >= 0 AND audio_segundos >= 0 AND caracteres >= 0);
COMMENT ON COLUMN public.ai_usage_logs.cached_tokens IS
  'Parte de prompt_tokens que o provedor leu do cache dele, cobrada mais barato.';
COMMENT ON COLUMN public.ai_usage_logs.audio_segundos IS 'Duração do áudio transcrito.';
COMMENT ON COLUMN public.ai_usage_logs.caracteres IS 'Tamanho do texto transformado em voz.';

-- a soma do mês e a limpeza leem por data, em todos os estabelecimentos
CREATE INDEX ai_usage_logs_created_idx ON public.ai_usage_logs (created_at);

-- O mês é o de Brasília, como o teto da Sofia. Pedido barrado pelo limite (modelo rate_limited) não chegou ao provedor e
-- fica fora. "perdidos" são as marcas de uso que não pôde ser gravado: o mês delas está incompleto.
CREATE FUNCTION public.brizu_plataforma_uso_de_ia(_mes date)
RETURNS TABLE (
  shop_id uuid,
  feature text,
  provider text,
  model text,
  chamadas bigint,
  sem_medida bigint,
  perdidos bigint,
  prompt_tokens bigint,
  cached_tokens bigint,
  completion_tokens bigint,
  audio_segundos numeric,
  caracteres bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT u.shop_id, u.feature, u.provider, u.model,
         count(*) FILTER (WHERE NOT u.perdido),
         -- chamada que falhou no meio pode ter sido cobrada sem que se saiba quanto
         count(*) FILTER (WHERE NOT u.perdido AND (u.status = 'error' OR (
                            (u.prompt_tokens IS NULL OR u.completion_tokens IS NULL)
                            AND u.audio_segundos IS NULL AND u.caracteres IS NULL))),
         count(*) FILTER (WHERE u.perdido),
         coalesce(sum(u.prompt_tokens), 0)::bigint,
         coalesce(sum(u.cached_tokens), 0)::bigint,
         coalesce(sum(u.completion_tokens), 0)::bigint,
         coalesce(sum(u.audio_segundos), 0),
         coalesce(sum(u.caracteres), 0)::bigint
    FROM (SELECT l.*, l.error_message IS NOT DISTINCT FROM 'registro_perdido' AS perdido
            FROM public.ai_usage_logs AS l
           WHERE l.created_at >= date_trunc('month', _mes::timestamp) AT TIME ZONE 'America/Sao_Paulo'
             AND l.created_at < (date_trunc('month', _mes::timestamp) + interval '1 month') AT TIME ZONE 'America/Sao_Paulo'
             AND l.model IS DISTINCT FROM 'rate_limited') AS u
   GROUP BY u.shop_id, u.feature, u.provider, u.model;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_plataforma_uso_de_ia(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_uso_de_ia(date) TO service_role;

DO $prova$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_plataforma_uso_de_ia(date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_plataforma_uso_de_ia(date)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_plataforma_uso_de_ia(date)', 'EXECUTE') THEN
    RAISE EXCEPTION '3468: a soma do uso de IA é só do servidor';
  END IF;
  IF has_any_column_privilege('authenticated', 'public.ai_usage_logs', 'SELECT, INSERT, UPDATE')
     OR has_any_column_privilege('anon', 'public.ai_usage_logs', 'SELECT, INSERT, UPDATE') THEN
    RAISE EXCEPTION '3468: ai_usage_logs voltou a abrir para o navegador';
  END IF;
END $prova$;

COMMIT;
