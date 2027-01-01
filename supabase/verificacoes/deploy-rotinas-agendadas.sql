-- Verificação OBRIGATÓRIA do deploy do Brizu (rodar como postgres no banco de
-- produção DEPOIS de configurar o Vault). Termina com ERRO se faltar alguma
-- rotina agendada — o deploy não deve ser liberado enquanto isto falhar.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/verificacoes/deploy-rotinas-agendadas.sql
--
-- Antes de rodar, agende o que for preciso (idempotente):
--   select public.brizu_agendar_faxina_fotos();   -- tem de devolver true
--   select public.brizu_agendar_limpeza_fotos_perfil();   -- tem de devolver true
--   select public.brizu_agendar_lgpd_arquivos();   -- tem de devolver true
--   select public.brizu_agendar_retencao_indicacoes();   -- tem de devolver true
--   select public.brizu_agendar_retencao_remocoes();   -- tem de devolver true
--   select private.brizu_agendar_retencao_telefone_antes();   -- tem de devolver true
--   select private.lgpd_agendar_descarte();   -- tem de devolver true
--   select public.brizu_agendar_limpeza_baldes_vencidos(); -- tem de devolver true
--   select public.brizu_agendar_reavaliacao_prontidao(); -- tem de devolver true
--   select public.brizu_agendar_limpeza_sofia();   -- tem de devolver true
--   select public.brizu_agendar_bloqueios_semanais(); -- tem de devolver true
--   select public.brizu_agendar_reconciliar_evolution();   -- tem de devolver true
--   select public.brizu_agendar_renovacao_google(); -- tem de devolver true
--   select public.brizu_agendar_encerramento_google(); -- tem de devolver true
--   select public.brizu_agendar_rotina_cobranca();  -- tem de devolver true
--   select public.brizu_agendar_expiracao_pedidos_de_midia(); -- tem de devolver true
--   select public.brizu_agendar_conferencia_faltas(); -- tem de devolver true
--   -- as rotinas do app (a migração 20261124002850 já agenda):
--   select public.brizu_agendar_lembretes();            -- tem de devolver true
--   select public.brizu_agendar_pedidos_de_avaliacao(); -- tem de devolver true
--   select public.brizu_agendar_rotinas_da_sofia();     -- tem de devolver true
--   select public.brizu_agendar_fila_da_sofia();        -- tem de devolver true
--   select public.brizu_agendar_blog();                 -- tem de devolver true
--   select public.brizu_agendar_limpeza_plataforma();   -- tem de devolver true
--   select public.brizu_agendar_vigia_aviso();          -- tem de devolver true

DO $$
DECLARE
  v_faltando text[] := '{}';
  v_rotina record;
  v_sobras text;
  v_cron_secret text;
  v_base_url text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    v_faltando := array_append(v_faltando, 'extensao pg_cron');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    v_faltando := array_append(v_faltando, 'extensao pg_net');
  END IF;
  -- Não basta o segredo EXISTIR: vazio ou curto deixa toda rotina chamar a rota
  -- com um cabeçalho que ela recusa (ou, pior, que qualquer um adivinha), e uma
  -- URL torta faz o pg_net chamar endereço errado em silêncio. Só o NOME aparece
  -- na mensagem; o valor nunca.
  -- As rotinas usam o valor CRU (sem aparar): a trava confere o valor cru. A
  -- rota de cobrança compara o cabeçalho exatamente, então espaço ou quebra de
  -- linha nas pontas faria a cobrança voltar 401 em silêncio.
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET') > 1 THEN
    v_faltando := array_append(v_faltando, 'segredo CRON_SECRET duplicado no Vault (deixe uma linha só)');
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL') > 1 THEN
    v_faltando := array_append(v_faltando, 'segredo BARBER_HOOK_BASE_URL duplicado no Vault (deixe uma linha só)');
  END IF;
  SELECT decrypted_secret INTO v_cron_secret
    FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1;
  IF v_cron_secret IS NULL THEN
    v_faltando := array_append(v_faltando, 'segredo CRON_SECRET no Vault');
  ELSIF v_cron_secret <> btrim(v_cron_secret, E' \t\r\n') OR v_cron_secret ~ '\s' THEN
    v_faltando := array_append(v_faltando,
      'segredo CRON_SECRET no Vault com espaço ou quebra de linha (grave sem espaços, igual à variável CRON_SECRET do app)');
  ELSIF length(v_cron_secret) < 32 THEN
    v_faltando := array_append(v_faltando,
      'segredo CRON_SECRET no Vault vazio ou curto (mínimo 32 caracteres, gere com: openssl rand -hex 32, e use o MESMO valor na variável CRON_SECRET do app)');
  END IF;
  SELECT decrypted_secret INTO v_base_url
    FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1;
  IF v_base_url IS NULL THEN
    v_faltando := array_append(v_faltando, 'segredo BARBER_HOOK_BASE_URL no Vault');
  -- as rotinas fazem BARBER_HOOK_BASE_URL || '/api/public/hooks/...': tem de ser
  -- só https + domínio (rótulos DNS válidos, com ponto) e porta opcional 1–65535,
  -- sem caminho, sem barra no fim, sem espaço
  ELSIF v_base_url !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?$'
     OR coalesce(substring(v_base_url FROM ':([0-9]{1,5})$')::int BETWEEN 1 AND 65535, true) IS NOT TRUE
     -- nome DNS inteiro tem no máximo 253 caracteres
     OR length(substring(v_base_url FROM '^https://([^:]+)')) > 253 THEN
    v_faltando := array_append(v_faltando,
      'segredo BARBER_HOOK_BASE_URL no Vault inválido (use só https://dominio-publico, porta opcional 1 a 65535, sem barra no fim nem caminho)');
  END IF;
  -- Não basta existir: tem de estar ATIVA, no horário certo e chamando a rota
  -- certa com os segredos do Vault (o comando gravado por
  -- brizu_agendar_faxina_fotos()).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-faxina-fotos-assistente'
         AND active
         AND schedule = '30 4 * * *'
         AND command LIKE '%/api/public/hooks/faxina-fotos%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-faxina-fotos-assistente ativa e correta (chame brizu_agendar_faxina_fotos())');
  END IF;
  -- Fotos de perfil de conta excluída (LGPD, migração 20261124002010): a rotina
  -- refaz a limpeza que ficou pendente. Sem ela, uma falha do Storage logo
  -- depois da exclusão deixaria a foto (pública, no caso do profissional) no ar.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-limpeza-fotos-perfil'
         AND active
         AND schedule = '*/10 * * * *'
         AND command LIKE '%/api/public/hooks/limpeza-fotos-perfil%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-limpeza-fotos-perfil ativa e correta (chame brizu_agendar_limpeza_fotos_perfil())');
  END IF;
  -- Arquivos de fichas anonimizadas (LGPD, migração 20261124002620): a rotina
  -- esvazia a fila que a anonimização deixa (fotos de antes e depois e mídia
  -- das conversas). Sem ela, o que falhar logo depois da anonimização fica no
  -- Storage até a próxima anonimização.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-lgpd-arquivos'
         AND active
         AND schedule = '*/10 * * * *'
         AND command LIKE '%/api/public/hooks/lgpd-arquivos%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-lgpd-arquivos ativa e correta (chame brizu_agendar_lgpd_arquivos())');
  END IF;
  -- Retenção das indicações de salão (LGPD, migração 20261124002190): apaga o
  -- contato em 6 meses e a indicação em 12. Sem ela, a promessa de retenção da
  -- tela não se cumpre quando ninguém faz indicação nova.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-retencao-indicacoes'
         AND active
         AND schedule = '17 4 * * *'
         AND command LIKE '%brizu_aplicar_retencao_indicacoes()%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-retencao-indicacoes ativa e correta (chame brizu_agendar_retencao_indicacoes())');
  END IF;
  -- Retenção dos pedidos de remoção do catálogo (LGPD, migração
  -- 20261124002200): apaga o contato do pedido em 6 meses.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-retencao-remocoes'
         AND active
         AND schedule = '27 4 * * *'
         AND command LIKE '%brizu_aplicar_retencao_remocoes()%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-retencao-remocoes ativa e correta (chame brizu_agendar_retencao_remocoes())');
  END IF;
  -- Retenção da cópia dos telefones antigos da F23 (LGPD, migração
  -- 20261124002650): apaga cada telefone guardado para o rollback da 2390
  -- 30 dias depois de gravado.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-retencao-telefone-antes'
         AND active
         AND schedule = '37 4 * * *'
         AND command LIKE '%brizu_aplicar_retencao_telefone_antes()%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-retencao-telefone-antes ativa e correta (chame private.brizu_agendar_retencao_telefone_antes())');
  END IF;
  -- Descarte depois do prazo (LGPD, migração 20261124002780): apaga os
  -- registros retidos das fichas anonimizadas e os pedidos encerrados quando o
  -- prazo APROVADO vence. Sem ela, o dado fica guardado além do prazo.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-lgpd-descarte'
         AND active
         AND schedule = '47 4 * * *'
         AND command LIKE '%private.lgpd_aplicar_descarte()%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-lgpd-descarte ativa e correta (chame private.lgpd_agendar_descarte())');
  END IF;
  -- Dado pessoal vencido (LGPD, migração 20261124003382): sem ela, códigos de
  -- entrada, aparelhos e registros de erro ficam guardados sem prazo.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-descarte-do-que-venceu'
         AND active
         AND schedule = '33 * * * *'
         AND command = 'SELECT private.brizu_descartar_vencidos();'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-descarte-do-que-venceu ativa e correta (chame private.brizu_agendar_descarte_do_que_venceu())');
  END IF;
  -- Os contadores de limite (migração 20261124003322): muitos guardam IP; sem a rotina os vencidos nunca saem da tabela.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-limpeza-baldes-vencidos'
         AND active
         AND schedule = '53 * * * *'
         AND command = 'SELECT public.brizu_limpar_baldes_vencidos();'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-limpeza-baldes-vencidos ativa e correta (chame brizu_agendar_limpeza_baldes_vencidos())');
  END IF;
  -- Prontidão gravada (migração 20261124003150): sem a rotina, a linha de uma loja
  -- que vence (fim de teste, de plano, de carência) não é regravada e a vitrine
  -- cai na função a cada leitura (o valor é exato, o custo volta ao de antes).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-reavaliar-prontidao'
         AND active
         AND schedule = '*/15 * * * *'
         AND command = 'SELECT public.brizu_reavaliar_prontidao();'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-reavaliar-prontidao ativa e correta (chame brizu_agendar_reavaliacao_prontidao())');
  END IF;
  -- Limpeza diária da Sofia (migração 20261124002960, R50): sem ela, a cópia
  -- das mensagens dos clientes fica na fila sem prazo.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-limpeza-sofia'
         AND active
         AND schedule = '30 3 * * *'
         AND command = 'SELECT private.brizu_limpar_sofia();'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-limpeza-sofia ativa e correta (chame brizu_agendar_limpeza_sofia())');
  END IF;
  -- Compensações pendentes da Evolution (migração 20261124002090): a rotina
  -- confirma a ausência da instância e libera a loja para conectar; sem ela, a
  -- loja só sai da pendência quando o dono tenta conectar de novo.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-evolution-compensacoes'
         AND active
         AND schedule = '*/5 * * * *'
         AND command LIKE '%/api/public/hooks/evolution-compensacoes%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-evolution-compensacoes ativa e correta (chame brizu_agendar_reconciliar_evolution())');
  END IF;
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'barber-outbox-process') THEN
    v_faltando := array_append(v_faltando, 'rotina barber-outbox-process (fila de eventos)');
  END IF;

  -- Contatos do Google: conclui importações em lotes e recupera falhas.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-importar-contatos-google'
         AND active
         AND command LIKE '%brizu_importar_contatos_pendentes(false)%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-importar-contatos-google (Contatos do Google)');
  END IF;
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-varrer-contatos-google'
         AND active
         AND command LIKE '%brizu_importar_contatos_pendentes(true)%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-varrer-contatos-google (varredura diaria dos Contatos)');
  END IF;

  -- Google Agenda: canais de aviso vencem em 7 dias e precisam ser renovados.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-renovar-canais-google'
         AND active
         AND schedule = '15 * * * *'
         AND command LIKE '%/api/public/hooks/google-agenda-renovar%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-renovar-canais-google ativa e correta (chame brizu_agendar_renovacao_google())');
  END IF;

  -- Google de quem saiu da equipe: sem a rotina, os dados dos clientes ficam na agenda dela.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-encerrar-google'
         AND active
         AND schedule = '*/10 * * * *'
         AND command LIKE '%/api/public/hooks/google-encerrar%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-encerrar-google ativa e correta (chame brizu_agendar_encerramento_google())');
  END IF;

  -- Stripe e Google: sem a rotina, o que foi apagado no Brizu segue gravado lá fora.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-apagar-fora'
         AND active
         AND schedule = '*/10 * * * *'
         AND command LIKE '%/api/public/hooks/apagar-fora%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-apagar-fora ativa e correta (chame brizu_agendar_apagar_fora())');
  END IF;

  -- Cobrança (09:00 e 10:00): registra o atraso após a carência e envia os lembretes (2 dias antes
  -- e nos 3 dias de carência).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-rotina-cobranca'
         AND active
         AND schedule = '0 12,13 * * *'
         AND command LIKE '%/api/public/hooks/billing-reconcile%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-rotina-cobranca ativa e correta (chame brizu_agendar_rotina_cobranca())');
  END IF;

  -- Faltas presas em cobrança: conferidas na Stripe a cada 10 minutos (sem isso,
  -- uma falta 'pending' nunca vira 'paid' nem libera nova tentativa).
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-conferencia-faltas'
         AND active
         AND schedule = '*/10 * * * *'
         AND command LIKE '%/api/public/hooks/faltas-conferencia%'
         AND command LIKE '%BARBER_HOOK_BASE_URL%'
         AND command LIKE '%CRON_SECRET%'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-conferencia-faltas ativa e correta (chame brizu_agendar_conferencia_faltas())');
  END IF;

  -- O comando INTEIRO de cada rotina, BYTE A BYTE (achado do Codex): o MD5 do
  -- comando gravado, só com a quebra de linha \r\n normalizada para \n (o
  -- texto vem das migrações que agendam cada rotina). Normalizar espaços ou
  -- tirar comentários esconderia adulteração dentro de literais (ex.: 'Bearer '
  -- virando 'Bearer  '). Uma rotina adulterada trava o deploy. Quem mudar o
  -- comando de uma rotina numa migração atualiza o MD5 aqui no mesmo commit.
  FOR v_rotina IN
    SELECT * FROM (VALUES
      ('barber-outbox-process', '* * * * *', '5157e594e00e6914f71310b7ad01613d'),
      -- rotinas do app: lembretes, avaliações, Sofia, blog e faxina (20261124002850)
      ('brizu-blog', '0 11 * * *', 'c9ee36a9d74c8228d367d456f0bf9274'),
      ('brizu-fila-da-sofia', '* * * * *', '3c81f3314846a8faff1dd704b9c74e19'),
      ('brizu-lembretes', '*/15 * * * *', '47cb60365ec87cd20359672b033c572b'),
      ('brizu-limpeza-plataforma', '0 3 * * *', '4c9eed6c129903c9038cee1e3a1d138e'),
      ('brizu-pedidos-de-avaliacao', '0 * * * *', 'f9814c4de1d1be1e36e0a74d1a71f7f0'),
      ('brizu-sofia-alertas-retorno', '15 3 * * *', 'dbf2139f910ded2fe1f5d5d28cf28d0c'),
      ('brizu-sofia-backtest-retorno', '45 4 * * 0', '5a0a2bd098e1da0117abb19b015265d7'),
      ('brizu-sofia-conteudo', '0 4 * * *', '31911de9542d7fd80389c83ac4a3740b'),
      ('brizu-sofia-insights', '0 3 * * *', '448f24c36e711b434670cd1507621f1e'),
      -- folgas que repetem toda semana (20261124003180)
      ('brizu-bloqueios-semanais', '7 5 * * *', '8cbb3ed9ebe9c990bc73e4d86f23457e'),
      ('brizu-conferencia-faltas', '*/10 * * * *', 'c77b65da1554547148c4ed3402a86806'),
      -- dado pessoal vencido (20261124003382)
      ('brizu-descarte-do-que-venceu', '33 * * * *', 'dd4c61b932c1fd6a9180040f3dd4442c'),
      -- cobrança de quem deixou de ser a dona (20261124003327)
      ('brizu-encerrar-cobrancas', '*/10 * * * *', '8c9325249aa4bbf05c838616e55fb758'),
      -- aviso de exclusão de conta por e-mail (20261124003522)
      ('brizu-avisos-de-exclusao', '*/5 * * * *', '2a9d8d01fff112de3df8037035b6d32c'),
      -- compensações pendentes da Evolution (20261124002090)
      -- limpeza do Google de quem saiu da equipe (20261124003390)
      ('brizu-apagar-fora', '*/10 * * * *', '30e45f36d5e039afeed3c98868a59d71'),
      ('brizu-encerrar-google', '*/10 * * * *', '6ea77b75b1aed59e60acc4a04dbbdf38'),
      ('brizu-evolution-compensacoes', '*/5 * * * *', '70cbc77169c413ed974479aebcea3d26'),
      ('brizu-faxina-fotos-assistente', '30 4 * * *', 'abae848a574a1a9066f8e72d50d6e67c'),
      ('brizu-importar-contatos-google', '*/2 * * * *', 'c9a64b682910e307785ce2305b78869d'),
      -- arquivos de fichas anonimizadas (20261124002620)
      ('brizu-lgpd-arquivos', '*/10 * * * *', 'a7b27ff55a8a8b323f4f25db722c6976'),
      -- descarte depois do prazo aprovado (20261124002780)
      ('brizu-lgpd-descarte', '47 4 * * *', '9101d39365e574ac38c4dde3bfafe4d9'),
      -- todo contador de limite vencido (20261124003322)
      ('brizu-limpeza-baldes-vencidos', '53 * * * *', '108b430fc01631ef3d6b1a25065a9d21'),
      ('brizu-limpeza-fotos-perfil', '*/10 * * * *', '6d25a5a14149d06f0378572e915b7d8e'),
      -- limpeza diária da Sofia (20261124002960)
      ('brizu-limpeza-sofia', '30 3 * * *', 'b1c1cadce2ba2200085e9cce89e20cea'),
      -- lista de apagamentos fora do banco (20261124003437)
      ('brizu-lista-de-apagamentos', '7 * * * *', '7fa2492809f6de11f6717f3581e0a4e3'),
      -- nota fiscal das comandas (20261124003601)
      ('brizu-notas-fiscais', '* * * * *', 'c5ff02958c6f3292e2d903f3ede4831a'),
      -- reconferência do domínio próprio (20261124003755)
      ('brizu-reconferir-dominios', '17 * * * *', 'f5a0bac62be78d017339f561f2cd3723'),
      -- ligação conta-cliente que falhou no cadastro/confirmação (20261124002020)
      ('brizu-religar-cadastros', '*/10 * * * *', '9cb758278b2747fa430b5ebd6fe547da'),
      ('brizu-renovar-canais-google', '15 * * * *', 'be155a1d7cba692f9439de45c39f460c'),
      -- prontidão gravada vencida (20261124003150)
      ('brizu-reavaliar-prontidao', '*/15 * * * *', '6a332f4bd6f0e9d82bc0c4003e2277d2'),
      ('brizu-rotina-cobranca', '0 12,13 * * *', '6b941a6552c5a197a17992f355a3f3e0'),
      -- retenção das contagens do site e do agendamento (20261124003775)
      ('brizu-retencao-contagens', '57 4 * * *', 'd0e1ac52ec8d70367bf1cddfb05531bb'),
      -- retenção das indicações de salão (20261124002190)
      ('brizu-retencao-indicacoes', '17 4 * * *', '36adc04c5240a5c3804f776e55623fab'),
      -- retenção dos pedidos de remoção do catálogo (20261124002200)
      ('brizu-retencao-remocoes', '27 4 * * *', '43475d3a98ae3674a69a53f72aec705e'),
      -- retenção da cópia dos telefones antigos da F23 (20261124002650)
      ('brizu-retencao-telefone-antes', '37 4 * * *', 'bb874bfd871bf37b112ebf40cc4372c4'),
      ('brizu-varredura-cobranca-cliente', '* * * * *', '04c462ee92a17aa827d564586fe22a2e'),
      ('brizu-varrer-contatos-google', '17 3 * * *', 'fcb98990e3da936c72ddc2def3e45444'),
      -- vigia das rotinas: a conferência só SQL e o e-mail (20261124003660)
      ('brizu-vigia-das-rotinas', '*/5 * * * *', '5c7c18fb4967b164f2c31c1bff416aff'),
      ('brizu-vigia-aviso', '*/10 * * * *', '498337182488698057cd9483311ce345'),
      -- poda do histórico do pg_cron (20261124003665)
      ('brizu-podar-historico-do-cron', '47 4 * * *', 'c8f8bafb5af488d821024eec780c71b3')
    ) AS e(nome, agenda, md5_comando)
  LOOP
    -- sem pg_cron não há o que conferir (a falta da extensão já foi registrada)
    EXIT WHEN to_regclass('cron.job') IS NULL;
    IF (SELECT count(*) FROM cron.job j WHERE j.jobname = v_rotina.nome) <> 1
       OR NOT EXISTS (
         SELECT 1 FROM cron.job j
          WHERE j.jobname = v_rotina.nome
            AND j.active
            AND j.schedule = v_rotina.agenda
            AND md5(replace(j.command, chr(13) || chr(10), chr(10))) = v_rotina.md5_comando
       ) THEN
      v_faltando := array_append(v_faltando,
        format('rotina %s ativa, única, às %s e com o comando exato esperado', v_rotina.nome, v_rotina.agenda));
    END IF;
  END LOOP;

  -- Nenhuma OUTRA rotina chamando as rotas do app (20261124002850): uma sobra do
  -- legado que monte a URL de outro jeito (ex.: concatenando '/hooks/' com o
  -- nome) escaparia da limpeza da migração e a rota rodaria duas vezes
  -- (lembrete ou resposta da Sofia em dobro). A busca é pelo nome da rota com
  -- borda dos dois lados em qualquer lugar do comando: uma rota de nome
  -- parecido (barber-reminders-extra) não conta. A mensagem diz quais são.
  IF to_regclass('cron.job') IS NOT NULL THEN
    SELECT string_agg(format('%s (jobid %s)', coalesce(j.jobname, '(sem nome)'), j.jobid), ', ' ORDER BY j.jobid)
      INTO v_sobras
      FROM cron.job j
     WHERE j.command ~ '(^|[^a-z0-9-])(barber-reminders|review-requests|sofia-auto-insights|sofia-content|sofia-return-drift-alerts|sofia-return-drift-backtest|sofia-outbox|blog-cron|platform-cleanup)([^a-z0-9-]|$)'
       -- rotina sem nome (jobname nulo) também conta: NULL NOT IN (...) não é true
       AND coalesce(j.jobname, '') NOT IN ('brizu-lembretes', 'brizu-pedidos-de-avaliacao', 'brizu-sofia-insights',
                             'brizu-sofia-conteudo', 'brizu-sofia-alertas-retorno', 'brizu-sofia-backtest-retorno',
                             'brizu-fila-da-sofia', 'brizu-blog', 'brizu-limpeza-plataforma');
    IF v_sobras IS NOT NULL THEN
      v_faltando := array_append(v_faltando,
        'nenhuma outra rotina chamando as rotas do app (lembretes, avaliações, Sofia, blog, faxina); sobra: '
        || v_sobras || ' (desagende com cron.unschedule(jobid))');
    END IF;
  END IF;

  -- Contatos exigem o token criptografado (o texto puro não é usado).
  IF EXISTS (
    SELECT 1 FROM public.professional_calendar_tokens
     WHERE provider = 'google'
       AND state = 'CONNECTED'
       AND 'https://www.googleapis.com/auth/contacts' = ANY (string_to_array(coalesce(scope, ''), ' '))
       AND refresh_token_enc IS NULL
  ) THEN
    v_faltando := array_append(v_faltando, 'conexoes Google com Contatos sem token criptografado (pedir reconexao)');
  END IF;

  -- Pedidos de mídia do atendimento abertos há mais de 24 h (migração
  -- 20261124002410): a rotina só SQL é agendada pela própria migração; sem
  -- ela, um pedido abandonado barra a pessoa naquela conversa até descartar.
  IF to_regclass('cron.job') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM cron.job
       WHERE jobname = 'brizu-expirar-pedidos-de-midia'
         AND active
         AND schedule = '41 * * * *'
         AND command = 'SELECT public.brizu_expirar_pedidos_de_midia_whatsapp();'
     ) THEN
    v_faltando := array_append(v_faltando, 'rotina brizu-expirar-pedidos-de-midia ativa e correta (chame brizu_agendar_expiracao_pedidos_de_midia())');
  END IF;
  IF cardinality(v_faltando) > 0 THEN
    RAISE EXCEPTION 'DEPLOY BLOQUEADO: falta %', array_to_string(v_faltando, '; ');
  END IF;
  RAISE NOTICE 'Rotinas agendadas OK';
  -- O banco não enxerga a variável CRON_SECRET do app: a igualdade com o Vault só
  -- se prova pela rota. Depois do deploy, espere a próxima execução de uma rotina
  -- (a renovação do Google roda a cada hora, no minuto 15) e confira em
  -- net._http_response que a chamada voltou 200, sem colar o segredo em lugar nenhum.
  RAISE NOTICE 'Falta só o teste de fumaça: confira que a próxima chamada do pg_net às rotas /api/public/hooks voltou 200 (CRON_SECRET do Vault igual ao do app)';
  -- a conferência das faltas devolve 200 só com tudo resolvido; 401 = segredo
  -- do Vault diferente do app (faltas presas em pending sem conferência)
  RAISE NOTICE 'Inclua /api/public/hooks/faltas-conferencia no teste de fumaça (roda a cada 10 min): 401 significa CRON_SECRET do Vault diferente do app';
END $$;
