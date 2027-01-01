-- Pré-checagens do deploy do Brizu (SOMENTE LEITURA).
--
-- Roteiro que diz quando rodar e o que fazer com cada resultado:
-- docs/deploy/roteiro-de-deploy.md (etapa 1). Complementa o
-- docs/deploy/pre-voo-migracoes.sql (migrações pendentes, Pix pagos, grants);
-- aqui ficam as consultas que aquele não cobre e um resumo de R2, R7 e R9.
--
-- Nada aqui grava: só SELECT, dentro de UMA transação somente leitura que abre
-- na primeira linha (BEGIN TRANSACTION READ ONLY: qualquer escrita daria erro)
-- e é desfeita na última (ROLLBACK). A sessão NÃO fica marcada: depois do
-- arquivo, os passos de escrita do roteiro podem rodar na mesma sessão. O
-- último resultado, nada_gravado = true, prova que a transação não escreveu.
-- Com ON_ERROR_STOP, um erro no meio encerra o psql e a transação é desfeita.
-- Cada passo funciona antes E
-- depois das migrações: tabelas e colunas que podem ainda não existir são lidas
-- por to_regclass + query_to_xml ou por to_jsonb (sem elas, o passo volta vazio
-- ou com "nao_existe_ainda"). Os passos 5 (auth.mfa_factors) e 9
-- (vault.decrypted_secrets) leem os esquemas do próprio Supabase, que existem
-- em todo projeto Supabase, inclusive o local.
--
-- Como rodar:
--   psql -X -v ON_ERROR_STOP=1 -f scripts/deploy/pre-checagens.sql
--   (conexão por PGHOST/PGUSER/PGDATABASE e senha no ~/.pgpass, como postgres;
--   nunca a URL com senha na linha de comando)
-- ou no SQL Editor do Supabase, UM passo por vez (o editor só mostra o último
-- resultado; cada passo é um SELECT).

BEGIN TRANSACTION READ ONLY;

-- 1) R2 — lojas com mais de um Pix pendente (migração 20261124001400 cria o
--    índice único "um Pix pendente por loja"). Qualquer linha = BLOQUEADOR da
--    001400: conferir cada correlation_id na Woovi antes (mesma consulta do
--    passo 1 do pre-voo-migracoes.sql; fica_pendente = o que a migração mantém).
select p.shop_id,
       p.id,
       p.correlation_id,
       p.created_at,
       row_number() over (partition by p.shop_id order by p.created_at desc, p.id desc) = 1
         as fica_pendente
  from public.pix_charges p
 where p.status = 'pending'
   and p.shop_id in (
         select shop_id from public.pix_charges
          where status = 'pending'
          group by shop_id having count(*) > 1
       )
 order by p.shop_id, p.created_at desc;

-- 2) R9 — lojas fora de America/Sao_Paulo (migração 20261124001480). Não
--    bloqueia: a migração segue com WARNING. Confirmar o fuso real com cada
--    loja, corrigir e reaplicar a 001480 (idempotente) para o CHECK entrar.
select id, name, timezone
  from public.shops
 where timezone is distinct from 'America/Sao_Paulo'
 order by name;

-- 3) R7 — checkout da Stripe. Sessões abertas pelo código ANTIGO não ficam no
--    banco (só no painel da Stripe); o que o banco mostra:
--    3a) o marco da 001410 e a hora a partir da qual a Woovi pode reservar o
--        meio (marco + 24 h 10 min). Antes da 001410: "nao_existe_ainda".
--        Tabela existente SEM o marco: "marco_ausente". Não abre cobrança
--        dupla (sem marco, brizu_reservar_meio recusa a Woovi sempre: falha
--        fechada), mas o banco não está como a migração deixou: registrar.
select case
         when to_regclass('public.brizu_marcos') is null then 'nao_existe_ainda'
         when m.marco is null then 'marco_ausente'
         else m.marco::text
       end as marco_checkout_um_meio,
       (m.marco + interval '24 hours 10 minutes')::text as woovi_liberada_a_partir_de
  from (
    select (xpath('/table/row/em/text()',
             case when to_regclass('public.brizu_marcos') is not null
                  then query_to_xml($q$select em from public.brizu_marcos where nome = 'checkout_um_meio'$q$, false, false, '')
                  else '<table/>'::xml end))[1]::text::timestamptz as marco
  ) m;

--    3b) sessões de checkout gravadas pelo código NOVO nas últimas 24 h (ainda
--        pagáveis). Informativo: não expirar em massa (derruba pagamento em
--        andamento); ver o roteiro, etapa 1.
select x.*
  from xmltable('/table/row'
         passing case when to_regclass('public.brizu_checkout_intencoes') is not null
                      then query_to_xml($q$select shop_id, ambiente, caminho, rodada, atualizada_em
                                             from public.brizu_checkout_intencoes
                                            where session_id is not null
                                              and atualizada_em > now() - interval '24 hours'
                                            order by atualizada_em desc$q$, false, false, '')
                      else '<table/>'::xml end
         columns shop_id uuid path 'shop_id',
                 ambiente text path 'ambiente',
                 caminho text path 'caminho',
                 rodada integer path 'rodada',
                 atualizada_em timestamptz path 'atualizada_em') x;

--    3c) reservas de meio de pagamento ainda válidas (a loja só pode ser
--        cobrada pelo meio reservado até "ate").
select x.*
  from xmltable('/table/row'
         passing case when to_regclass('public.brizu_checkout_meio') is not null
                      then query_to_xml($q$select shop_id, gateway, ate
                                             from public.brizu_checkout_meio
                                            where ate > now()
                                            order by ate$q$, false, false, '')
                      else '<table/>'::xml end
         columns shop_id uuid path 'shop_id',
                 gateway text path 'gateway',
                 ate timestamptz path 'ate') x;

-- 4) Limpeza da Woovi (migração 20261124001600). Mais que 0 = a migração para
--    sem a aprovação da dona na mesma sessão (roteiro, etapa 3). Depois da
--    001600 as colunas não existem mais e a contagem dá 0. O critério é o MESMO
--    da migração (woovi_status IS DISTINCT FROM 'NOT_CONFIGURED', ou seja, nulo
--    também conta como dado): a contagem diz exatamente se ela vai parar.
select count(*) as contas_com_dado_woovi
  from public.tenant_payment_accounts t
 where to_jsonb(t) ->> 'woovi_subaccount_id' is not null
    or to_jsonb(t) ->> 'woovi_pix_key_encrypted' is not null
    or to_jsonb(t) ->> 'woovi_pix_key_last4' is not null
    or (to_jsonb(t) ? 'woovi_status'
        and to_jsonb(t) ->> 'woovi_status' is distinct from 'NOT_CONFIGURED');

-- 5) Super admin sem segundo fator (migração 20261124002100): depois dela, o
--    super_admin só age como tal com o TOTP completado. Linha aqui = essa pessoa
--    perde o acesso à /platform até cadastrar o TOTP. Cadastrar ANTES do deploy.
select r.user_id
  from public.user_roles r
 where r.role::text = 'super_admin'
   and not exists (
         select 1 from auth.mfa_factors f
          where f.user_id = r.user_id
            and f.factor_type::text = 'totp'
            and f.status::text = 'verified'
       )
 order by r.user_id;

-- 6) Tokens de push duplicados (migração 20261124002110): tokens com mais de
--    uma linha ativa. A migração desativa TODAS essas linhas; os aparelhos só
--    voltam a receber push quando registrarem de novo. Informativo.
select count(*) as tokens_duplicados,
       coalesce(sum(n), 0) as linhas_que_serao_desativadas
  from (select token, count(*) as n
          from public.device_tokens
         where is_active
         group by token
        having count(*) > 1) d;

-- 7) Tamanho das tabelas que as migrações travam (janela de escrita parada
--    enquanto a trava dura). Tabelas grandes pedem horário de pouco movimento;
--    a 001910 espera no máximo 10 s pela trava e 30 s no comando. A 002020
--    segura user_roles até o COMMIT enquanto percorre auth.users.
select c.oid::regclass::text as tabela,
       c.reltuples::bigint as linhas_estimadas,
       pg_size_pretty(pg_total_relation_size(c.oid)) as tamanho
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where (n.nspname = 'public'
        and c.relname in ('outbox_events', 'device_tokens', 'domain_events', 'pix_charges',
                          'clients', 'client_groups', 'client_group_members',
                          'finance_entries', 'user_roles'))
    or (n.nspname = 'auth' and c.relname = 'users')
 order by pg_total_relation_size(c.oid) desc;

-- 8) Transações abertas há mais de 1 minuto: seguram travas e fazem migração
--    com lock_timeout falhar (ou esperar, nas que não têm). Linha aqui = esperar
--    terminar ou conferir a origem antes de aplicar as migrações.
select pid, usename, application_name, state,
       now() - xact_start as aberta_ha,
       left(query, 80) as comando
  from pg_stat_activity
 where xact_start is not null
   and now() - xact_start > interval '1 minute'
   and pid <> pg_backend_pid()
 order by xact_start;

-- 9) Segredos do Vault das rotinas agendadas. Só diz se estão válidos, nunca o
--    valor. Precisa ser "ok" antes das migrações: sem eles, as migrações que
--    agendam rotinas só avisam e não agendam (a trava do pós-deploy pega).
--    As regras são AS MESMAS da trava supabase/verificacoes/deploy-rotinas-
--    agendadas.sql (tests/unit/pre-checagens-deploy.test.ts cobra o texto).
select s.nome,
       case
         when s.linhas = 0 or s.valor is null then 'faltando'
         when s.linhas > 1 then 'duplicado (deixe uma linha só)'
         when s.nome = 'CRON_SECRET' and (s.valor <> btrim(s.valor, E' \t\r\n') OR s.valor ~ '\s')
           then 'com espaço ou quebra de linha'
         when s.nome = 'CRON_SECRET' and length(s.valor) < 32 then 'curto (mínimo 32)'
         when s.nome = 'BARBER_HOOK_BASE_URL'
              and (s.valor !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(:[0-9]{1,5})?$'
     OR coalesce(substring(s.valor FROM ':([0-9]{1,5})$')::int BETWEEN 1 AND 65535, true) IS NOT TRUE
     OR length(substring(s.valor FROM '^https://([^:]+)')) > 253)
           then 'inválido (só https://dominio, porta 1 a 65535, sem barra no fim)'
         else 'ok'
       end as situacao
  from (
    select v.nome,
           (select count(*) from vault.decrypted_secrets d where d.name = v.nome) as linhas,
           (select d.decrypted_secret from vault.decrypted_secrets d where d.name = v.nome limit 1) as valor
      from (values ('CRON_SECRET'), ('BARBER_HOOK_BASE_URL')) v(nome)
  ) s
 order by s.nome;

-- 9b) Chave que cifra os tokens guardados (Google Agenda e WhatsApp oficial):
--     QUEST_TOKEN_ENCRYPTION_KEY, no Vault. Nunca mostra o valor. formato: o app
--     aceita 64 hex ou um texto livre (deriva a chave); uma chave gerada com
--     openssl tem de aparecer como '64 hex'. valores_cifrados conta o que já foi
--     cifrado com ela ('nao_existe_ainda' antes das migrações): se for maior que
--     zero, a chave tem de ser A MESMA de antes. Ver o roteiro, 0.2.
select case
         when c.linhas > 1 and c.distintas > 1
           then 'duplicado com valores DIFERENTES: não apagar nenhum sem saber qual abre os tokens'
         when c.linhas > 1 then 'duplicado com o mesmo valor (deixe uma linha só)'
         when c.linhas = 0 or coalesce(c.valor, '') = '' then 'faltando'
         when c.valor <> btrim(c.valor, E' \t\r\n') then 'com espaço ou quebra de linha nas pontas'
         else 'ok'
       end as situacao,
       case
         when c.linhas <> 1 or coalesce(c.valor, '') = '' then null
         when c.valor ~ '^[0-9a-fA-F]{64}$' then '64 hex'
         else 'texto livre'
       end as formato,
       case
         when t.calendario is null and t.whatsapp is null then 'nao_existe_ainda'
         else (coalesce((xpath('/row/n/text()', query_to_xml(
                 coalesce('select count(*) as n from public.professional_calendar_tokens
                            where ' || t.calendario || ' is not null', 'select 0 as n'),
                 false, true, '')))[1]::text::int, 0)
               + coalesce((xpath('/row/n/text()', query_to_xml(
                 coalesce('select count(*) as n from public.integration_providers
                            where ' || t.whatsapp || ' is not null and '
                            || t.whatsapp || '::text <> ''{}''', 'select 0 as n'),
                 false, true, '')))[1]::text::int, 0))::text
       end as valores_cifrados
  from (
    select count(*) as linhas,
           count(distinct d.decrypted_secret) as distintas,
           min(d.decrypted_secret) as valor
      from vault.decrypted_secrets d
     where d.name = 'QUEST_TOKEN_ENCRYPTION_KEY'
  ) c
 cross join (
    -- a coluna (não só a tabela) pode não existir ainda
    select (select 'coalesce(access_token_enc, refresh_token_enc)'
              from information_schema.columns
             where table_schema = 'public' and table_name = 'professional_calendar_tokens'
               and column_name = 'access_token_enc') as calendario,
           (select 'credentials_enc'
              from information_schema.columns
             where table_schema = 'public' and table_name = 'integration_providers'
               and column_name = 'credentials_enc') as whatsapp
  ) t;

-- 10) Rotinas pg_cron esperadas (portão por MD5 do lote C11): cada uma única,
--     ativa, no horário e com o comando exato. Antes das migrações é normal
--     faltar rotina; DEPOIS, qualquer coisa diferente de "ok" é BLOQUEADOR e a
--     trava supabase/verificacoes/deploy-rotinas-agendadas.sql falha. A lista é
--     a MESMA da trava (tests/unit/pre-checagens-deploy.test.ts cobra).
with esperadas(nome, agenda, md5_comando) as (
  values
    ('barber-outbox-process', '* * * * *', '5157e594e00e6914f71310b7ad01613d'),
    -- rotinas do app (20261124002850)
    ('brizu-blog', '0 11 * * *', 'c9ee36a9d74c8228d367d456f0bf9274'),
    ('brizu-fila-da-sofia', '* * * * *', '3c81f3314846a8faff1dd704b9c74e19'),
    ('brizu-lembretes', '*/15 * * * *', '47cb60365ec87cd20359672b033c572b'),
    ('brizu-limpeza-plataforma', '0 3 * * *', '4c9eed6c129903c9038cee1e3a1d138e'),
    ('brizu-pedidos-de-avaliacao', '0 * * * *', 'f9814c4de1d1be1e36e0a74d1a71f7f0'),
    ('brizu-sofia-alertas-retorno', '15 3 * * *', 'dbf2139f910ded2fe1f5d5d28cf28d0c'),
    ('brizu-sofia-backtest-retorno', '45 4 * * 0', '5a0a2bd098e1da0117abb19b015265d7'),
    ('brizu-sofia-conteudo', '0 4 * * *', '31911de9542d7fd80389c83ac4a3740b'),
    ('brizu-sofia-insights', '0 3 * * *', '448f24c36e711b434670cd1507621f1e'),
    ('brizu-bloqueios-semanais', '7 5 * * *', '8cbb3ed9ebe9c990bc73e4d86f23457e'),
    ('brizu-conferencia-faltas', '*/10 * * * *', 'c77b65da1554547148c4ed3402a86806'),
    ('brizu-descarte-do-que-venceu', '33 * * * *', 'dd4c61b932c1fd6a9180040f3dd4442c'),
    ('brizu-encerrar-cobrancas', '*/10 * * * *', '8c9325249aa4bbf05c838616e55fb758'),
    ('brizu-avisos-de-exclusao', '*/5 * * * *', '2a9d8d01fff112de3df8037035b6d32c'),
    ('brizu-apagar-fora', '*/10 * * * *', '30e45f36d5e039afeed3c98868a59d71'),
    ('brizu-encerrar-google', '*/10 * * * *', '6ea77b75b1aed59e60acc4a04dbbdf38'),
    ('brizu-evolution-compensacoes', '*/5 * * * *', '70cbc77169c413ed974479aebcea3d26'),
    ('brizu-faxina-fotos-assistente', '30 4 * * *', 'abae848a574a1a9066f8e72d50d6e67c'),
    ('brizu-importar-contatos-google', '*/2 * * * *', 'c9a64b682910e307785ce2305b78869d'),
    ('brizu-lgpd-arquivos', '*/10 * * * *', 'a7b27ff55a8a8b323f4f25db722c6976'),
    ('brizu-lgpd-descarte', '47 4 * * *', '9101d39365e574ac38c4dde3bfafe4d9'),
    ('brizu-limpeza-baldes-vencidos', '53 * * * *', '108b430fc01631ef3d6b1a25065a9d21'),
    ('brizu-limpeza-fotos-perfil', '*/10 * * * *', '6d25a5a14149d06f0378572e915b7d8e'),
    ('brizu-limpeza-sofia', '30 3 * * *', 'b1c1cadce2ba2200085e9cce89e20cea'),
    -- lista de apagamentos fora do banco (20261124003437)
    ('brizu-lista-de-apagamentos', '7 * * * *', '7fa2492809f6de11f6717f3581e0a4e3'),
    ('brizu-notas-fiscais', '* * * * *', 'c5ff02958c6f3292e2d903f3ede4831a'),
    -- reconferência do domínio próprio (20261124003755)
    ('brizu-reconferir-dominios', '17 * * * *', 'f5a0bac62be78d017339f561f2cd3723'),
    ('brizu-religar-cadastros', '*/10 * * * *', '9cb758278b2747fa430b5ebd6fe547da'),
    ('brizu-renovar-canais-google', '15 * * * *', 'be155a1d7cba692f9439de45c39f460c'),
    ('brizu-reavaliar-prontidao', '*/15 * * * *', '6a332f4bd6f0e9d82bc0c4003e2277d2'),
    ('brizu-rotina-cobranca', '0 12,13 * * *', '6b941a6552c5a197a17992f355a3f3e0'),
    ('brizu-retencao-contagens', '57 4 * * *', 'd0e1ac52ec8d70367bf1cddfb05531bb'),
    ('brizu-retencao-indicacoes', '17 4 * * *', '36adc04c5240a5c3804f776e55623fab'),
    ('brizu-retencao-remocoes', '27 4 * * *', '43475d3a98ae3674a69a53f72aec705e'),
    ('brizu-retencao-telefone-antes', '37 4 * * *', 'bb874bfd871bf37b112ebf40cc4372c4'),
    ('brizu-varredura-cobranca-cliente', '* * * * *', '04c462ee92a17aa827d564586fe22a2e'),
    ('brizu-varrer-contatos-google', '17 3 * * *', 'fcb98990e3da936c72ddc2def3e45444'),
    -- vigia das rotinas: a conferência só SQL e o e-mail (20261124003660)
    ('brizu-vigia-das-rotinas', '*/5 * * * *', '5c7c18fb4967b164f2c31c1bff416aff'),
    ('brizu-vigia-aviso', '*/10 * * * *', '498337182488698057cd9483311ce345'),
    -- poda do histórico do pg_cron (20261124003665)
    ('brizu-podar-historico-do-cron', '47 4 * * *', 'c8f8bafb5af488d821024eec780c71b3')
),
reais as (
  select x.*
    from xmltable('/table/row'
           passing case when to_regclass('cron.job') is not null
                        then query_to_xml($q$select jobname, schedule, active,
                                                    md5(replace(command, chr(13) || chr(10), chr(10))) as md5_comando
                                               from cron.job$q$, false, false, '')
                        else '<table/>'::xml end
           columns jobname text path 'jobname',
                   schedule text path 'schedule',
                   active boolean path 'active',
                   md5_comando text path 'md5_comando') x
)
select e.nome,
       case
         when to_regclass('cron.job') is null
           or not exists (select 1 from pg_extension where extname = 'pg_cron') then 'sem pg_cron'
         -- as rotinas chamam as rotas pelo pg_net; sem ele os agendadores
         -- devolvem false e a trava do pós-deploy bloqueia
         when not exists (select 1 from pg_extension where extname = 'pg_net') then 'sem pg_net'
         when (select count(*) from reais r where r.jobname = e.nome) = 0 then 'faltando'
         when (select count(*) from reais r where r.jobname = e.nome) > 1 then 'duplicada'
         when exists (select 1 from reais r where r.jobname = e.nome and not r.active) then 'inativa'
         when exists (select 1 from reais r where r.jobname = e.nome and r.schedule <> e.agenda) then 'horário diferente'
         when exists (select 1 from reais r where r.jobname = e.nome and r.md5_comando <> e.md5_comando) then 'comando diferente'
         else 'ok'
       end as situacao
  from esperadas e
 order by e.nome;

-- 11) Prova de que nada foi gravado: a transação não recebeu id (true).
select txid_current_if_assigned() is null as nada_gravado;

ROLLBACK;
