-- Vigia das rotinas automáticas (item 1.193).
--
-- Rotina parada não avisava ninguém. O pg_cron marca "succeeded" assim que o pedido HTTP entra na fila, então isso
-- não serve como "terminou bem" para as rotinas que chamam o app: elas passam a registrar o fim pela própria rota
-- (public.brizu_rotina_ok). As que são só SQL têm o fim lido de cron.job_run_details, onde "succeeded" é verdade.
--
-- A conferência (private.brizu_vigiar_rotinas, só SQL, a cada 5 min) põe UM aviso por rotina atrasada no sino da
-- plataforma e o fecha quando ela volta: não depende do app no ar. A lista da tela e a rota do e-mail também conferem,
-- então o pg_cron inteiro parado aparece quando a plataforma abre a tela. Ninguém é avisado sozinho nesse caso.
--
-- registrada_em é o início da contagem: sem fim até registrada_em + prazo, a rotina está atrasada (inclusive a que
-- nunca rodou ou não foi agendada). Rotina nova precisa de linha aqui; tests/unit/vigia-das-rotinas.test.ts cobra.
--
-- Desfazer: docs/deploy/rollback/20261124003660-desfaz-vigia-das-rotinas.sql

BEGIN;

CREATE TABLE private.brizu_rotinas (
  nome text PRIMARY KEY CHECK (nome ~ '^(brizu|barber)-[a-z0-9-]+$'),
  prazo interval NOT NULL CHECK (prazo > interval '0'),
  pela_rota boolean NOT NULL,
  perde text NOT NULL CHECK (length(perde) BETWEEN 10 AND 200),
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 5 AND 60),
  registrada_em timestamptz NOT NULL DEFAULT pg_catalog.now(),
  terminou_em timestamptz,
  -- aberto enquanto a rotina está atrasada: quando ela volta, tudo daqui para baixo volta a nulo
  avisada_em timestamptz,
  aviso_id uuid,
  -- email_em é a reserva do envio (vence se o processo cair); email_enviado_em, a confirmação
  email_em timestamptz,
  email_enviado_em timestamptz,
  -- falha parcial: itens que falharam na última rodada que terminou, e há quantas rodadas seguidas isso acontece
  falhas integer NOT NULL DEFAULT 0,
  falhas_seguidas integer NOT NULL DEFAULT 0,
  falhas_aviso_id uuid
);
ALTER TABLE private.brizu_rotinas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_rotinas FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.brizu_rotinas (nome, prazo, pela_rota, perde, titulo) VALUES
  ('barber-outbox-process', interval '10 minutes', true, 'Avisos de agendamento deixam de sair.', 'Fila de avisos de agendamento'),
  ('brizu-fila-da-sofia', interval '10 minutes', true, 'As respostas da Sofia deixam de ser enviadas.', 'Respostas da Sofia'),
  ('brizu-varredura-cobranca-cliente', interval '10 minutes', true, 'Cobranças de clientes e reservas vencidas deixam de ser conferidas.', 'Cobranças de clientes'),
  ('brizu-lembretes', interval '45 minutes', true, 'Clientes deixam de receber lembretes e confirmações.', 'Lembretes e confirmações'),
  ('brizu-conferencia-faltas', interval '45 minutes', true, 'Cobranças de falta ficam sem conferência.', 'Cobranças de falta'),
  ('brizu-encerrar-cobrancas', interval '45 minutes', true, 'Cobranças que deviam ser encerradas continuam abertas.', 'Encerramento de cobranças'),
  ('brizu-evolution-compensacoes', interval '45 minutes', true, 'Falhas de envio do WhatsApp ficam sem correção.', 'Correção de envios do WhatsApp'),
  ('brizu-limpeza-fotos-perfil', interval '45 minutes', true, 'Fotos de perfil trocadas ou apagadas continuam guardadas.', 'Limpeza de fotos de perfil'),
  ('brizu-lgpd-arquivos', interval '45 minutes', true, 'Arquivos de quem pediu para apagar os dados continuam guardados.', 'Apagamento de arquivos pedidos'),
  ('brizu-encerrar-google', interval '45 minutes', true, 'A agenda do Google de quem saiu da equipe continua ligada.', 'Desligamento da agenda Google'),
  ('brizu-apagar-fora', interval '45 minutes', true, 'Dados apagados aqui continuam guardados na Stripe e no Google.', 'Apagamento na Stripe e no Google'),
  ('brizu-importar-contatos-google', interval '45 minutes', false, 'Contatos do Google deixam de entrar na agenda de clientes.', 'Importação de contatos do Google'),
  ('brizu-religar-cadastros', interval '45 minutes', false, 'Cadastros novos ficam sem ligação com a ficha do cliente.', 'Ligação de cadastros às fichas'),
  ('brizu-reavaliar-prontidao', interval '45 minutes', false, 'A situação de cada loja para receber agendamentos fica desatualizada.', 'Situação das lojas para agendar'),
  ('brizu-reconferir-dominios', interval '3 hours', true, 'Os domínios próprios deixam de ser conferidos e podem parar de responder.', 'Conferência dos domínios próprios'),
  ('brizu-renovar-canais-google', interval '3 hours', true, 'Mudanças feitas no Google Agenda deixam de chegar.', 'Conexão com o Google Agenda'),
  ('brizu-pedidos-de-avaliacao', interval '3 hours', true, 'Clientes deixam de receber o pedido de avaliação.', 'Pedidos de avaliação'),
  ('brizu-expirar-pedidos-de-midia', interval '3 hours', false, 'Pedidos antigos de foto ou áudio do WhatsApp ficam pendurados.', 'Vencimento de pedidos de mídia'),
  ('brizu-limpeza-baldes-vencidos', interval '3 hours', false, 'Registros vencidos de limite de uso se acumulam.', 'Limpeza dos limites de uso'),
  ('brizu-descarte-do-que-venceu', interval '3 hours', false, 'Dados com prazo vencido continuam guardados.', 'Descarte de dados vencidos'),
  ('brizu-rotina-cobranca', interval '26 hours', true, 'Mensalidades deixam de ser conferidas e as suspensões não são aplicadas.', 'Mensalidades e suspensões'),
  ('brizu-faxina-fotos-assistente', interval '26 hours', true, 'Fotos enviadas ao assistente continuam guardadas além do prazo.', 'Limpeza de fotos do assistente'),
  ('brizu-sofia-insights', interval '26 hours', true, 'As sugestões diárias da Sofia param de ser atualizadas.', 'Sugestões diárias da Sofia'),
  ('brizu-sofia-conteudo', interval '26 hours', true, 'A Sofia deixa de preparar os conteúdos do dia.', 'Conteúdos da Sofia'),
  ('brizu-sofia-alertas-retorno', interval '26 hours', true, 'Os alertas de clientes que não voltaram param de ser criados.', 'Alertas de clientes sumidos'),
  ('brizu-blog', interval '26 hours', true, 'Publicações programadas do blog não saem.', 'Publicações do blog'),
  ('brizu-limpeza-plataforma', interval '26 hours', true, 'Registros técnicos e conversas vencidas continuam guardados.', 'Limpeza dos registros da plataforma'),
  ('brizu-varrer-contatos-google', interval '26 hours', false, 'Contatos do Google que ficaram para trás não são recuperados.', 'Recuperação de contatos do Google'),
  ('brizu-retencao-indicacoes', interval '26 hours', false, 'Indicações com prazo vencido continuam guardadas.', 'Prazo das indicações'),
  ('brizu-retencao-remocoes', interval '26 hours', false, 'Pedidos de remoção antigos continuam guardados.', 'Prazo dos pedidos de remoção'),
  ('brizu-retencao-telefone-antes', interval '26 hours', false, 'Telefones antigos das fichas continuam guardados.', 'Prazo dos telefones antigos'),
  ('brizu-retencao-teste-gratis', interval '26 hours', false, 'Registros antigos de teste grátis continuam guardados.', 'Prazo dos testes grátis'),
  ('brizu-lgpd-descarte', interval '26 hours', false, 'Dados de quem pediu exclusão continuam guardados após o prazo.', 'Descarte de dados de quem pediu exclusão'),
  ('brizu-limpeza-sofia', interval '26 hours', false, 'Conversas antigas da Sofia continuam guardadas.', 'Limpeza das conversas da Sofia'),
  ('brizu-bloqueios-semanais', interval '26 hours', false, 'Bloqueios que se repetem toda semana deixam de ser estendidos.', 'Bloqueios que se repetem na semana'),
  ('brizu-sofia-backtest-retorno', interval '8 days', true, 'A conferência semanal dos alertas de retorno não é feita.', 'Conferência semanal dos alertas'),
  ('brizu-avisos-de-exclusao', interval '45 minutes', true, 'Os e-mails de exclusão de conta deixam de sair.', 'E-mails de exclusão de conta'),
  ('brizu-lista-de-apagamentos', interval '3 hours', true, 'A lista do que foi apagado deixa de ser guardada fora do banco.', 'Lista de apagamentos fora do banco'),
  ('brizu-notas-fiscais', interval '45 minutes', true, 'Notas fiscais deixam de ser enviadas ou ficam presas sem conferência.', 'Notas fiscais'),
  ('brizu-suporte-vencido', interval '10 minutes', false, 'Acessos de suporte vencidos continuam abertos.', 'Fim dos acessos de suporte'),
  ('brizu-vigia-das-rotinas', interval '30 minutes', false, 'Rotinas paradas deixam de ser avisadas no sino.', 'Vigia das rotinas'),
  ('brizu-vigia-aviso', interval '45 minutes', true, 'O e-mail que avisa de rotina parada deixa de sair.', 'E-mail da vigia');

-- A rota chama isto depois de terminar, com quantos itens falharam pelo caminho. Três rodadas seguidas com falha
-- põem um aviso; a primeira sem falha o fecha. Só o servidor do app (service_role).
CREATE FUNCTION public.brizu_rotina_ok(_nome text, _falhas integer DEFAULT 0)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r private.brizu_rotinas%ROWTYPE;
  v_aviso uuid;
BEGIN
  -- o UPDATE trava a linha: duas rodadas juntas não duplicam o aviso
  UPDATE private.brizu_rotinas
     SET terminou_em = pg_catalog.now(),
         falhas = GREATEST(COALESCE(_falhas, 0), 0),
         falhas_seguidas = CASE WHEN _falhas > 0 THEN falhas_seguidas + 1 ELSE 0 END
   WHERE nome = _nome AND pela_rota
  RETURNING * INTO r;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF r.falhas_seguidas >= 3 AND r.falhas_aviso_id IS NULL THEN
    INSERT INTO public.platform_notifications (kind, severity, title, message)
    VALUES ('rotina.com_falhas', 'warning', 'Rotina com falhas: ' || r.titulo,
            'As últimas 3 rodadas terminaram com itens que falharam; na mais recente, ' || r.falhas
            || ' (' || r.nome || ').')
    RETURNING id INTO v_aviso;
    UPDATE private.brizu_rotinas SET falhas_aviso_id = v_aviso WHERE nome = r.nome;
  ELSIF r.falhas_seguidas = 0 AND r.falhas_aviso_id IS NOT NULL THEN
    UPDATE public.platform_notifications SET resolved_at = pg_catalog.now()
     WHERE id = r.falhas_aviso_id AND resolved_at IS NULL;
    UPDATE private.brizu_rotinas SET falhas_aviso_id = NULL WHERE nome = r.nome;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_rotina_ok(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_rotina_ok(text, integer) TO service_role;

-- Copia o último fim bom das rotinas só SQL. Chamada pela conferência.
CREATE FUNCTION private.brizu_rotinas_ler_cron()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- sem pg_cron (banco de teste) não há o que ler
  IF pg_catalog.to_regclass('cron.job_run_details') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE $q$
    UPDATE private.brizu_rotinas AS r SET terminou_em = s.fim
      FROM (SELECT j.jobname, pg_catalog.max(d.end_time) AS fim
              FROM cron.job_run_details AS d
              JOIN cron.job AS j ON j.jobid = d.jobid
             -- o histórico do pg_cron não é podado; o prazo mais longo é de 8 dias
             WHERE d.status = 'succeeded' AND d.end_time > pg_catalog.now() - interval '9 days'
             GROUP BY j.jobname) AS s
     WHERE r.nome = s.jobname AND NOT r.pela_rota
       AND (r.terminou_em IS NULL OR s.fim > r.terminou_em)
  $q$;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_rotinas_ler_cron() FROM PUBLIC, anon, authenticated, service_role;

-- Avisa quem atrasou e fecha quem voltou. Devolve quantos avisos novos. Duas conferências juntas não duplicam:
-- cada linha é travada antes de decidir.
CREATE FUNCTION private.brizu_vigiar_rotinas()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r private.brizu_rotinas%ROWTYPE;
  v_atrasada boolean;
  v_aviso uuid;
  v_novos integer := 0;
BEGIN
  PERFORM private.brizu_rotinas_ler_cron();
  FOR r IN SELECT * FROM private.brizu_rotinas ORDER BY nome FOR UPDATE SKIP LOCKED LOOP
    v_atrasada := COALESCE(r.terminou_em, r.registrada_em) + r.prazo < pg_catalog.now();
    IF v_atrasada AND r.avisada_em IS NULL THEN
      INSERT INTO public.platform_notifications (kind, severity, title, message)
      VALUES ('rotina.parada', 'error', 'Rotina atrasada: ' || r.titulo,
              r.perde || ' Última vez que terminou bem: '
              || COALESCE(pg_catalog.to_char(r.terminou_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), 'nunca')
              || ' (' || r.nome || ').')
      RETURNING id INTO v_aviso;
      -- atraso novo, e-mail novo: nada do envio anterior vale para ele
      UPDATE private.brizu_rotinas
         SET avisada_em = pg_catalog.now(), aviso_id = v_aviso, email_em = NULL, email_enviado_em = NULL
       WHERE nome = r.nome;
      v_novos := v_novos + 1;
    ELSIF NOT v_atrasada AND r.avisada_em IS NOT NULL THEN
      UPDATE public.platform_notifications SET resolved_at = pg_catalog.now()
       WHERE id = r.aviso_id AND resolved_at IS NULL;
      UPDATE private.brizu_rotinas SET avisada_em = NULL, aviso_id = NULL, email_em = NULL, email_enviado_em = NULL
       WHERE nome = r.nome;
    END IF;
  END LOOP;
  RETURN v_novos;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_vigiar_rotinas() FROM PUBLIC, anon, authenticated, service_role;

-- A tela da plataforma: confere na hora e lista todas, as atrasadas primeiro.
CREATE FUNCTION public.brizu_rotinas_situacao()
RETURNS TABLE (nome text, titulo text, perde text, prazo_minutos integer, terminou_em timestamptz, atrasada boolean,
               falhas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM private.brizu_vigiar_rotinas();
  RETURN QUERY
    SELECT r.nome, r.titulo, r.perde, (EXTRACT(EPOCH FROM r.prazo) / 60)::integer, r.terminou_em,
           COALESCE(r.terminou_em, r.registrada_em) + r.prazo < pg_catalog.now(), r.falhas
      FROM private.brizu_rotinas AS r
     ORDER BY 6 DESC, (r.falhas > 0) DESC, r.titulo;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_rotinas_situacao() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_rotinas_situacao() TO service_role;

-- O e-mail: reserva as que seguem atrasadas e sem envio confirmado (um envio por atraso), confirma o que saiu e devolve
-- à fila o que não saiu. Confirmar e devolver vão pelo aviso_id, a identidade do atraso: um envio que termina depois
-- de a rotina voltar (e até de parar de novo) não mexe no atraso seguinte.
CREATE FUNCTION public.brizu_rotinas_reservar_email()
RETURNS TABLE (nome text, titulo text, perde text, terminou_em timestamptz, aviso_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_rotinas AS r SET email_em = pg_catalog.now()
   WHERE r.avisada_em IS NOT NULL AND r.email_enviado_em IS NULL
     AND (r.email_em IS NULL OR r.email_em < pg_catalog.now() - interval '15 minutes')
     AND COALESCE(r.terminou_em, r.registrada_em) + r.prazo < pg_catalog.now()
  RETURNING r.nome, r.titulo, r.perde, r.terminou_em, r.aviso_id
$$;
REVOKE ALL ON FUNCTION public.brizu_rotinas_reservar_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_rotinas_reservar_email() TO service_role;

CREATE FUNCTION public.brizu_rotinas_email_enviado(_avisos uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_rotinas SET email_enviado_em = pg_catalog.now() WHERE aviso_id = ANY (_avisos)
$$;
REVOKE ALL ON FUNCTION public.brizu_rotinas_email_enviado(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_rotinas_email_enviado(uuid[]) TO service_role;

CREATE FUNCTION public.brizu_rotinas_devolver_email(_avisos uuid[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_rotinas SET email_em = NULL WHERE aviso_id = ANY (_avisos)
$$;
REVOKE ALL ON FUNCTION public.brizu_rotinas_devolver_email(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_rotinas_devolver_email(uuid[]) TO service_role;

SELECT cron.schedule('brizu-vigia-das-rotinas', '*/5 * * * *', 'SELECT private.brizu_vigiar_rotinas();');

CREATE FUNCTION public.brizu_agendar_vigia_aviso()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.brizu_agendar_rotina_do_app('brizu-vigia-aviso', '*/10 * * * *', 'vigia-das-rotinas');
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_agendar_vigia_aviso() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_vigia_aviso() TO service_role;
SELECT public.brizu_agendar_vigia_aviso();

-- Notas cujo XML ou PDF não veio depois de 5 tentativas (dali em diante a fila só volta a cada 6 h). A rotina das notas
-- informa este número a cada rodada: sem isto, a falha aparecia numa volta e sumia na seguinte.
CREATE FUNCTION public.brizu_notas_sem_arquivo()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT count(*)::integer FROM private.brizu_nota_arquivos a
    JOIN private.brizu_notas n ON n.id = a.nota_id
   WHERE (a.xml IS NULL OR a.pdf IS NULL) AND a.tentativas >= 5 AND n.chave_cifrada IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.brizu_notas_sem_arquivo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_notas_sem_arquivo() TO service_role;

COMMIT;
