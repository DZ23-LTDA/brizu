-- Item 1.193 (migração 20261124003660): vigia das rotinas automáticas. O defeito é simulado atrasando o último fim.
--   * rotina parada gera UM aviso no sino da plataforma, por mais vezes que a conferência rode;
--   * rotina que volta fecha o aviso; parar de novo gera outro;
--   * rotina só SQL conta o fim lido de cron.job_run_details;
--   * o e-mail é reservado uma vez por aviso, e volta à fila se não sair;
--   * só o servidor do app chama as funções públicas.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.confere(_ok boolean, _o_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _o_que; END IF;
END $f$;
CREATE FUNCTION pg_temp.avisos(_nome text, _abertos boolean) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.platform_notifications
   WHERE kind = 'rotina.parada' AND message LIKE '%(' || _nome || ')%' AND (NOT _abertos OR resolved_at IS NULL)
$f$;

CREATE FUNCTION pg_temp.falhas(_nome text, _abertos boolean) RETURNS bigint LANGUAGE sql AS $f$
  SELECT count(*) FROM public.platform_notifications
   WHERE kind = 'rotina.com_falhas' AND message LIKE '%(' || _nome || ')%' AND (NOT _abertos OR resolved_at IS NULL)
$f$;

-- o banco do ensaio pode estar de pé há mais que o prazo mais curto: todas começam em dia
UPDATE private.brizu_rotinas SET registrada_em = now(), terminou_em = now(), avisada_em = NULL, aviso_id = NULL, email_em = NULL;
DELETE FROM public.platform_notifications WHERE kind = 'rotina.parada';

DO $$
DECLARE
  v_nomes text;
  v_job bigint;
  v_episodio uuid;
BEGIN
  PERFORM pg_temp.confere(private.brizu_vigiar_rotinas() = 0, 'tudo em dia não avisa');

  -- defeito simulado: os lembretes não terminam bem há 2 horas
  UPDATE private.brizu_rotinas SET terminou_em = now() - interval '2 hours' WHERE nome = 'brizu-lembretes';
  PERFORM pg_temp.confere(private.brizu_vigiar_rotinas() = 1, 'rotina parada avisa');
  PERFORM pg_temp.confere(private.brizu_vigiar_rotinas() = 0, 'a conferência seguinte não repete');
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-lembretes', true) = 1, 'um aviso aberto');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_notifications
                                   WHERE kind = 'rotina.parada' AND title = 'Rotina atrasada: Lembretes e confirmações'),
                          'o aviso diz o nome em português');
  PERFORM pg_temp.confere((SELECT titulo = 'Lembretes e confirmações' FROM public.brizu_rotinas_situacao()
                            WHERE nome = 'brizu-lembretes'), 'a lista traz o nome em português');

  -- resolver à mão enquanto continua parada não gera outro
  UPDATE public.platform_notifications SET resolved_at = now() WHERE kind = 'rotina.parada';
  PERFORM pg_temp.confere(private.brizu_vigiar_rotinas() = 0, 'resolvido à mão não volta sozinho');
  UPDATE public.platform_notifications SET resolved_at = NULL WHERE kind = 'rotina.parada';

  -- e-mail: reservado uma vez; o que não saiu volta à fila
  SELECT string_agg(nome, ','), (array_agg(aviso_id))[1] INTO v_nomes, v_episodio FROM public.brizu_rotinas_reservar_email();
  PERFORM pg_temp.confere(v_nomes = 'brizu-lembretes', 'e-mail reservado para a parada: ' || coalesce(v_nomes, 'nenhuma'));
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email()), 'não reserva duas vezes');
  PERFORM public.brizu_rotinas_devolver_email(ARRAY[v_episodio]);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email()), 'devolvido volta à fila');
  -- o processo caiu depois de reservar: a reserva vence
  UPDATE private.brizu_rotinas SET email_em = now() - interval '20 minutes' WHERE nome = 'brizu-lembretes';
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email()), 'reserva vencida volta à fila');
  PERFORM public.brizu_rotinas_email_enviado(ARRAY[v_episodio]);
  UPDATE private.brizu_rotinas SET email_em = now() - interval '20 minutes' WHERE nome = 'brizu-lembretes';
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email()), 'enviado não volta');

  -- a rotina volta: sem e-mail de atraso para quem já voltou, e o aviso fecha sozinho
  UPDATE private.brizu_rotinas SET email_em = NULL, email_enviado_em = NULL WHERE nome = 'brizu-lembretes';
  PERFORM pg_temp.confere(public.brizu_rotina_ok('brizu-lembretes'), 'a rota registra o fim');
  PERFORM pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email()), 'voltou antes do e-mail: não reserva');
  PERFORM private.brizu_vigiar_rotinas();
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-lembretes', true) = 0, 'voltou: aviso fechado');
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-lembretes', false) = 1, 'o aviso fica no histórico');

  -- parou de novo: aviso novo
  UPDATE private.brizu_rotinas SET terminou_em = now() - interval '2 hours' WHERE nome = 'brizu-lembretes';
  PERFORM pg_temp.confere(private.brizu_vigiar_rotinas() = 1, 'parada de novo avisa de novo');
  -- a confirmação do envio ANTERIOR chega só agora, com o atraso novo já aberto: não vale para ele
  PERFORM public.brizu_rotinas_email_enviado(ARRAY[v_episodio]);
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.brizu_rotinas_reservar_email() WHERE nome = 'brizu-lembretes'),
                          'a parada nova tem e-mail');

  -- nunca terminou desde o registro
  UPDATE private.brizu_rotinas SET terminou_em = NULL, registrada_em = now() - interval '2 hours' WHERE nome = 'barber-outbox-process';
  PERFORM private.brizu_vigiar_rotinas();
  PERFORM pg_temp.confere((SELECT message LIKE '%nunca%' FROM public.platform_notifications
                            WHERE kind = 'rotina.parada' AND message LIKE '%(barber-outbox-process)%'), 'nunca terminou é dito');

  -- rotina só SQL: o fim vem do histórico do pg_cron
  SELECT jobid INTO v_job FROM cron.job WHERE jobname = 'brizu-suporte-vencido';
  PERFORM pg_temp.confere(v_job IS NOT NULL, 'a rotina brizu-suporte-vencido está agendada no ensaio');
  -- sem o histórico de execuções reais, que desfaria o atraso simulado
  DELETE FROM cron.job_run_details WHERE jobid = v_job;
  UPDATE private.brizu_rotinas SET terminou_em = now() - interval '2 hours' WHERE nome = 'brizu-suporte-vencido';
  PERFORM private.brizu_vigiar_rotinas();
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-suporte-vencido', true) = 1, 'rotina SQL parada avisa');
  INSERT INTO cron.job_run_details (jobid, job_pid, database, username, command, status, start_time, end_time)
  VALUES (v_job, 1, current_database(), 'postgres', 'x', 'failed', now(), now());
  PERFORM private.brizu_vigiar_rotinas();
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-suporte-vencido', true) = 1, 'execução que falhou não fecha');
  INSERT INTO cron.job_run_details (jobid, job_pid, database, username, command, status, start_time, end_time)
  VALUES (v_job, 1, current_database(), 'postgres', 'x', 'succeeded', now(), now());
  PERFORM private.brizu_vigiar_rotinas();
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-suporte-vencido', true) = 0, 'execução boa fecha');

  -- a lista da tela: confere na hora e traz as atrasadas primeiro
  UPDATE private.brizu_rotinas SET terminou_em = now() - interval '3 hours' WHERE nome = 'brizu-fila-da-sofia';
  PERFORM pg_temp.confere((SELECT atrasada FROM public.brizu_rotinas_situacao() LIMIT 1), 'atrasadas primeiro');
  PERFORM pg_temp.confere(pg_temp.avisos('brizu-fila-da-sofia', true) = 1, 'abrir a lista também confere');
  PERFORM pg_temp.confere((SELECT count(*) FROM public.brizu_rotinas_situacao()) = (SELECT count(*) FROM private.brizu_rotinas),
                          'a lista traz todas');

  -- toda rotina agendada no banco tem linha, e toda linha só SQL tem agendamento
  SELECT string_agg(j.jobname, ', ') INTO v_nomes FROM cron.job j
   WHERE j.jobname ~ '^(brizu|barber)-' AND NOT EXISTS (SELECT 1 FROM private.brizu_rotinas r WHERE r.nome = j.jobname);
  PERFORM pg_temp.confere(v_nomes IS NULL, 'agendada sem linha: ' || v_nomes);
  SELECT string_agg(r.nome, ', ') INTO v_nomes FROM private.brizu_rotinas r
   WHERE NOT r.pela_rota AND NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = r.nome);
  PERFORM pg_temp.confere(v_nomes IS NULL, 'só SQL sem agendamento: ' || v_nomes);

  -- falha parcial: a rotina terminou, mas com itens que falharam. Aparece na lista; avisa na 3ª rodada seguida
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 2);
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM pg_temp.confere((SELECT falhas = 1 AND NOT atrasada FROM public.brizu_rotinas_situacao()
                            WHERE nome = 'brizu-fila-da-sofia'), 'a lista traz as falhas da última rodada');
  PERFORM pg_temp.confere(pg_temp.falhas('brizu-fila-da-sofia', false) = 0, 'duas rodadas com falha não avisam');
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 4);
  PERFORM pg_temp.confere(pg_temp.falhas('brizu-fila-da-sofia', true) = 1, 'a terceira seguida avisa');
  PERFORM pg_temp.confere(EXISTS (SELECT 1 FROM public.platform_notifications
                                   WHERE kind = 'rotina.com_falhas' AND severity = 'warning'
                                     AND title = 'Rotina com falhas: Respostas da Sofia'), 'o aviso é de atenção, em português');
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM pg_temp.confere(pg_temp.falhas('brizu-fila-da-sofia', false) = 1, 'a quarta não repete');
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia');
  PERFORM pg_temp.confere(pg_temp.falhas('brizu-fila-da-sofia', true) = 0, 'rodada limpa fecha o aviso');
  PERFORM pg_temp.confere((SELECT falhas = 0 FROM public.brizu_rotinas_situacao() WHERE nome = 'brizu-fila-da-sofia'),
                          'rodada limpa zera a lista');
  -- só as seguidas contam: a limpa no meio recomeça
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 0);
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM public.brizu_rotina_ok('brizu-fila-da-sofia', 1);
  PERFORM pg_temp.confere(pg_temp.falhas('brizu-fila-da-sofia', false) = 1, 'falhas com rodada limpa no meio não avisam');
  PERFORM pg_temp.confere(public.brizu_rotina_ok('brizu-nao-existe', 5) = false, 'rotina desconhecida não avisa');

  -- portas
  PERFORM pg_temp.confere(NOT has_function_privilege(p, f, 'EXECUTE'), p || ' não executa ' || f)
    FROM unnest(ARRAY['anon', 'authenticated']) AS p,
         unnest(ARRAY['public.brizu_rotina_ok(text,integer)','public.brizu_rotinas_situacao()',
                      'public.brizu_rotinas_reservar_email()', 'public.brizu_rotinas_devolver_email(uuid[])',
                      'public.brizu_rotinas_email_enviado(uuid[])', 'public.brizu_agendar_vigia_aviso()']) AS f;
  PERFORM pg_temp.confere(NOT has_function_privilege('service_role', 'private.brizu_vigiar_rotinas()', 'EXECUTE')
                          AND NOT has_table_privilege('service_role', 'private.brizu_rotinas', 'SELECT'),
                          'o servidor só entra pelas funções públicas');
END $$;

ROLLBACK;
