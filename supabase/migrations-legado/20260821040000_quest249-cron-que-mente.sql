-- quest249 — o cron dizia "succeeded" com 100% das entregas falhando
--
-- Medido na produção, em 2 dias:
--
--   cron.job_run_details:  13 jobs, 731 execuções, 731 succeeded
--   net._http_response:    94 respostas, 94 erros, 0 com status HTTP
--                          "Couldn't connect to server" (94x)
--
-- Os dois números são verdadeiros e dizem coisas opostas. `net.http_post` não
-- faz a requisição: ele ENFILEIRA e devolve um id na hora. O `pg_cron` recebe o
-- id, conclui que deu certo e grava `succeeded`. A requisição falha depois, em
-- outro processo, e o erro cai em `net._http_response` — onde nada olha.
--
-- Resultado prático: lembrete de agendamento, pedido de avaliação, reconciliação
-- de cobrança e as rotinas da Sofia não rodam há dias, e o painel de cron mostra
-- verde. Um monitor que lê `cron.job_run_details` confirma a mentira.
--
-- A causa da falha em si é de configuração — `CORE_HOOK_BASE_URL` no vault ainda
-- é `http://127.0.0.1:1`, endereço reservado para "não conecta", usado como
-- placeholder. Isso se corrige no cutover. O que se corrige AQUI é o silêncio:
-- a partir de agora dá para perguntar ao banco se as entregas estão chegando.

CREATE OR REPLACE FUNCTION public.saude_dos_hooks_de_cron(_horas integer DEFAULT 24)
RETURNS TABLE(
  janela_horas       integer,
  respostas          bigint,
  com_status_http    bigint,
  falhas_de_conexao  bigint,
  taxa_de_falha      numeric,
  ultimo_erro        text,
  saudavel           boolean
)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, net, pg_temp
AS $$
  WITH r AS (
    SELECT status_code, error_msg
      FROM net._http_response
     WHERE created > now() - make_interval(hours => GREATEST(1, _horas))
  )
  SELECT
    GREATEST(1, _horas),
    count(*),
    count(*) FILTER (WHERE status_code IS NOT NULL),
    count(*) FILTER (WHERE status_code IS NULL),
    CASE WHEN count(*) = 0 THEN 0
         ELSE round(100.0 * count(*) FILTER (WHERE status_code IS NULL) / count(*), 1) END,
    (SELECT left(error_msg, 200) FROM r WHERE error_msg IS NOT NULL LIMIT 1),
    -- Sem resposta nenhuma na janela também não é saudável: significa que os
    -- jobs pararam de disparar, e isso é tão invisível quanto falhar.
    count(*) > 0 AND count(*) FILTER (WHERE status_code IS NULL) = 0
  FROM r;
$$;

COMMENT ON FUNCTION public.saude_dos_hooks_de_cron(integer) IS
  'Entrega real dos hooks de cron. cron.job_run_details grava succeeded assim '
  'que net.http_post ENFILEIRA — a falha aparece so em net._http_response. '
  'Medido em producao: 731 runs succeeded com 94/94 respostas em erro (quest249).';

REVOKE ALL ON FUNCTION public.saude_dos_hooks_de_cron(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saude_dos_hooks_de_cron(integer) TO service_role, postgres, supabase_admin;
