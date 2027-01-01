-- Prova da migração 20261124001750: brizu_agendar_renovacao_google NÃO agenda
-- com segredo vazio, só com espaços, curto, com espaço no meio ou URL inválida
-- no Vault (devolve false e não
-- cria nem altera rotina nenhuma). Tudo em transação desfeita no fim; os
-- segredos reais nunca aparecem na saída. Sem pg_cron/pg_net ou sem os
-- segredos configurados (banco descartável), confere só o "não agenda".

BEGIN;

DO $prova$
DECLARE
  v_antes text;
  v_depois text;
  v_nome text;
  v_valor text;
  v_id uuid;
  v_segredos text;
  v_rotina text;
BEGIN
  IF NOT (EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
          AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
          AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
          AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')) THEN
    IF public.brizu_agendar_renovacao_google() THEN
      RAISE EXCEPTION 'sem a configuração, agendar deveria devolver false';
    END IF;
    RAISE NOTICE 'banco sem configuração do Vault: conferido só o "não agenda"';
    RETURN;
  END IF;

  -- foto (só o hash) dos dois segredos, para conferir no fim que voltaram iguais
  SELECT md5(string_agg(name || '=' || decrypted_secret, '|' ORDER BY name)) INTO v_segredos
    FROM vault.decrypted_secrets WHERE name IN ('CRON_SECRET', 'BARBER_HOOK_BASE_URL');

  -- controle: com os segredos de verdade, agenda
  IF NOT public.brizu_agendar_renovacao_google() THEN
    RAISE EXCEPTION 'controle: com os segredos do Vault, agendar deveria dar certo';
  END IF;

  FOREACH v_nome IN ARRAY ARRAY['CRON_SECRET', 'BARBER_HOOK_BASE_URL'] LOOP
    FOREACH v_valor IN ARRAY CASE v_nome
      WHEN 'CRON_SECRET' THEN ARRAY[
        '', '   ',
        'curto-demais',                                         -- menos de 32
        'aaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbb',           -- espaço no meio
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || chr(10)   -- quebra de linha
      ]
      ELSE ARRAY[
        '', '   ',
        'ftp://exemplo.com.br',                                 -- esquema errado
        'http://exemplo.com.br',                                -- http público
        'https://exemplo.com.br/caminho',                       -- com caminho
        'https://exemplo .com.br',                              -- espaço
        'https://exemplo.com.br' || chr(10),                    -- quebra de linha
        'https://exemplo.com.br/',                              -- barra final
        'https://exemplo.com.br?x=1',                           -- query
        'https://exemplo.com.br#x',                             -- fragmento
        'https://exemplo.com.br:0',                             -- porta 0
        'https://exemplo.com.br:99999',                         -- porta fora da faixa
        'https://user@exemplo.com.br',                          -- credencial na URL
        'http://localhost:0',                                   -- local, porta 0
        'http://localhost:99999',                               -- local, porta fora da faixa
        'http://host.docker.internal:0',
        'http://host.docker.internal:99999'                     -- local, porta fora da faixa
      ]
    END LOOP
      BEGIN
        SELECT id INTO v_id FROM vault.secrets WHERE name = v_nome;
        PERFORM vault.update_secret(v_id, v_valor);
        SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, ''))
          INTO v_antes FROM cron.job j;
        IF public.brizu_agendar_renovacao_google() THEN
          RAISE EXCEPTION 'com % inválido, agendar deveria devolver false', v_nome;
        END IF;
        SELECT md5(coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.jobid)::text, ''))
          INTO v_depois FROM cron.job j;
        IF v_antes IS DISTINCT FROM v_depois THEN
          RAISE EXCEPTION 'com % inválido, agendar não pode criar nem alterar rotinas', v_nome;
        END IF;
        RAISE EXCEPTION USING ERRCODE = 'BRZ01';  -- desfaz a troca do segredo
      EXCEPTION WHEN SQLSTATE 'BRZ01' THEN
        NULL;
      END;
    END LOOP;
    -- (duplicado não é testado: o Vault tem índice único no nome do segredo,
    --  vault.secrets_name_idx; então o LIMIT 1 do reparo lê a única linha)
  END LOOP;

  -- REPARO: rotina já agendada + segredo inválido = rotina DESAGENDADA
  BEGIN
    SELECT id INTO v_id FROM vault.secrets WHERE name = 'CRON_SECRET';
    PERFORM vault.update_secret(v_id, 'curto');
    -- desagenda E diz o porquê (nunca calado)
    IF public.brizu_reparar_rotina_renovacao_google() IS DISTINCT FROM 'desagendada:cron_secret_curto' THEN
      RAISE EXCEPTION 'com segredo curto, o reparo deveria desagendar e dizer o motivo';
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
      RAISE EXCEPTION 'a rotina não pode seguir agendada com segredo inválido';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'BRZ01';  -- desfaz a troca e o desagendamento
  EXCEPTION WHEN SQLSTATE 'BRZ01' THEN
    NULL;
  END;
  -- URL com barra final: desagenda dizendo o motivo
  BEGIN
    SELECT id INTO v_id FROM vault.secrets WHERE name = 'BARBER_HOOK_BASE_URL';
    PERFORM vault.update_secret(v_id, 'https://exemplo.com.br/');
    IF public.brizu_reparar_rotina_renovacao_google() IS DISTINCT FROM 'desagendada:url_com_barra_final' THEN
      RAISE EXCEPTION 'com URL de barra final, o reparo deveria desagendar e dizer o motivo';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'BRZ01';
  EXCEPTION WHEN SQLSTATE 'BRZ01' THEN
    NULL;
  END;
  -- sem a rotina agendada e com segredo inválido: não agenda e diz sem_rotina:<motivo>
  BEGIN
    PERFORM cron.unschedule('brizu-renovar-canais-google');
    SELECT id INTO v_id FROM vault.secrets WHERE name = 'CRON_SECRET';
    PERFORM vault.update_secret(v_id, 'curto');
    IF public.brizu_reparar_rotina_renovacao_google() IS DISTINCT FROM 'sem_rotina:cron_secret_curto' THEN
      RAISE EXCEPTION 'sem rotina e com segredo curto, o reparo deveria devolver sem_rotina com o motivo';
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
      RAISE EXCEPTION 'com segredo inválido, o reparo não pode agendar';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'BRZ01';
  EXCEPTION WHEN SQLSTATE 'BRZ01' THEN
    NULL;
  END;
  -- com os segredos válidos e a rotina AUSENTE de verdade, o reparo a recria
  -- igual à de antes (nome, horário, ativa e o mesmo comando)
  SELECT md5(schedule || '|' || active::text || '|' || command) INTO v_rotina
    FROM cron.job WHERE jobname = 'brizu-renovar-canais-google';
  IF v_rotina IS NULL THEN
    RAISE EXCEPTION 'controle: a rotina deveria estar agendada antes do reparo';
  END IF;
  PERFORM cron.unschedule('brizu-renovar-canais-google');
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') THEN
    RAISE EXCEPTION 'controle: a rotina deveria ter saído';
  END IF;
  IF public.brizu_reparar_rotina_renovacao_google() IS DISTINCT FROM 'agendada' THEN
    RAISE EXCEPTION 'com os segredos válidos, o reparo deveria (re)agendar';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') <> 1
     OR (SELECT md5(schedule || '|' || active::text || '|' || command)
           FROM cron.job WHERE jobname = 'brizu-renovar-canais-google') IS DISTINCT FROM v_rotina THEN
    RAISE EXCEPTION 'o reparo deveria recriar UMA rotina igual à de antes (horário, ativa, comando)';
  END IF;

  -- os segredos voltaram como eram
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') <> 1
     OR (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') <> 1
     OR (SELECT md5(string_agg(name || '=' || decrypted_secret, '|' ORDER BY name))
           FROM vault.decrypted_secrets WHERE name IN ('CRON_SECRET', 'BARBER_HOOK_BASE_URL'))
        IS DISTINCT FROM v_segredos THEN
    RAISE EXCEPTION 'os sub-blocos deveriam ter devolvido os segredos';
  END IF;
  RAISE NOTICE 'renovação do Google: segredos vazios e inválidos recusados';
END;
$prova$;

ROLLBACK;
