-- Conferências do telefone da ficha e da conta (F23, migrações 20261124002390,
-- 20261124002440, 20261124002880 e 20261124002930). SÓ LEITURA: roda numa
-- transação READ ONLY e termina em ROLLBACK. Rodar como postgres (SQL Editor do
-- Supabase, ou psql -v ON_ERROR_STOP=1 -f) SÓ EM BANCO JÁ MIGRADO: em staging
-- (roteiro 1.19) e em produção depois do deploy (6.9f). Antes do corte, em
-- produção, os objetos destas migrações ainda não existem e o arquivo para no
-- primeiro deles: ali vale docs/deploy/f23-antes-do-corte.sql. Um erro no meio
-- aborta a transação: com ON_ERROR_STOP o psql para nele.
-- Nenhum telefone nem e-mail sai daqui. A D2a lista ids de ficha, conta e loja:
-- é dado pessoal pseudonimizado (identifica a pessoa junto com o resto do
-- banco). Não copiar a saída para fora do SQL Editor; para a dona, só pelo
-- canal interno, e apagar depois da conferência. O resto são contagens e nomes
-- de objeto. O esperado de cada consulta está no cabeçalho dela e no roteiro.
BEGIN READ ONLY;

-- D2a) R43: vínculos de ficha com conta de fora do Brasil. DEPOIS do deploy
--      são os que FICARAM (o caso do e-mail, ou sem prova) e batem com o
--      "ficam" da função do R43; ANTES, incluem também os que a 2440 vai
--      desligar (esses o passo 10 do pré-voo conta). Só ids: a dona confere
--      cada um (a ficha é mesmo da pessoa da conta?). Não trava.
select c.id as client_id, c.auth_user_id as user_id, c.shop_id
  from public.clients as c
  join auth.users as u on u.id = c.auth_user_id
 where regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
   and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55'
 order by c.shop_id, c.id;

-- D2b) R43: fichas que a migração 2440 desligou (ids, sem telefone nem e-mail).
--      Esperado: o mesmo número do aviso da migração (NOTICE "R43: ..."), mais
--      as que a segunda rodada (roteiro 6.9f) desligar.
select count(*) as fichas_desligadas_r43,
       max(desligada_em) as ultima
  from private.brizu_r43_fichas_desligadas;

-- D2c) Quem é o GoTrue no banco. O cadastro por telefone só prova o número e
--      liga a ficha quando a confirmação chega pela conexão do Auth
--      (session_user = 'supabase_auth_admin', 20261124002930, B3).
--      É um retrato do instante: com o Auth ocioso pode não haver conexão
--      aberta. Esperado: pelo menos uma linha com usename = supabase_auth_admin.
--      Sem linha, fazer um login por SMS de teste e rodar de novo; a prova
--      que decide é funcional (roteiro 1.19): o cadastro por SMS de teste em
--      staging prova o telefone e liga a ficha de teste.
select usename, application_name, count(*) as conexoes
  from pg_stat_activity
 where usename = 'supabase_auth_admin'
 group by usename, application_name;

-- D3) Ninguém grava clients como anon. A expressão do índice único chama a
--     canônica, e anon não tem EXECUTE nela; a tabela também não dá INSERT,
--     UPDATE nem DELETE a anon (nem em coluna nenhuma), e nenhuma política de
--     escrita vale para anon. Esperado: as cinco colunas false/0.
select has_function_privilege('anon', 'private.brizu_cadastro_fone_nacional(text)', 'EXECUTE')
         as anon_executa_canonica,
       has_any_column_privilege('anon', 'public.clients', 'INSERT') as anon_insere,
       has_any_column_privilege('anon', 'public.clients', 'UPDATE') as anon_altera,
       has_table_privilege('anon', 'public.clients', 'DELETE') as anon_apaga,
       (select count(*)
          from pg_policies
         where schemaname = 'public' and tablename = 'clients'
           and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
           and (roles && array['anon', 'public']::name[])) as politicas_de_escrita_para_anon;

-- D4) Nenhuma ficha nova sem telefone válido. O gatilho a01 recusa (decisão
--     R39) e tem de estar ligado: 'O' (o padrão: dispara sempre, menos em modo
--     réplica) ou 'A' (dispara até em modo réplica). Fichas antigas fora do
--     padrão já estavam listadas no passo 8 do pré-voo; aqui só contam as
--     criadas ou alteradas nos últimos 7 dias (ajuste o intervalo para "desde
--     o deploy"). Esperado: gatilho_a01 = 'O' ou 'A' e fichas_novas_invalidas = 0.
select (select t.tgenabled::text
          from pg_trigger as t
         where t.tgrelid = 'public.clients'::regclass
           and t.tgname = 'a01_brizu_ficha_fone_canonico') as gatilho_a01,
       (select count(*)
          from public.clients as c
         where greatest(c.created_at, c.updated_at) >= now() - interval '7 days'
           and c.anonimizada_em is null
           -- telefone nulo também é inválido (a função pode devolver nulo)
           and not coalesce(private.brizu_fone_nacional_valido(c.phone), false)) as fichas_novas_invalidas;

-- D5) As quatro funções que a 2390 tira, pelo NOME (qualquer assinatura: uma
--     versão mudada à mão escaparia do DROP da migração, que é por
--     assinatura). Depois do deploy: restantes = 0. (Antes do corte, com as
--     chamadas: docs/deploy/f23-antes-do-corte.sql.)
select count(*) as restantes,
       string_agg(p.oid::regprocedure::text, ', ') as quais
  from pg_proc as p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('upsert_public_booking_client', 'link_current_auth_user_clients',
                     'link_my_client_records', 'link_clients_to_auth_user');

-- D6) O índice único da forma canônica: existe, é válido e tem a definição
--     da 2390/2880 (único, por loja e canônica, fora da conciliação); e não há
--     duas fichas da mesma loja com a mesma forma canônica fora da conciliação
--     (o que um corpo novo da canônica sem REINDEX deixaria passar; telefone
--     nulo não conta, como no índice). Esperado: existe = true,
--     indice_valido = true, definicao_certa = true, grupos_duplicados = 0.
select to_regclass('public.clients_shop_fone_nacional_uniq') is not null as existe,
       (select i.indisvalid from pg_index as i
         where i.indexrelid = to_regclass('public.clients_shop_fone_nacional_uniq')) as indice_valido,
       (select i.indisunique
               and right(pg_get_indexdef(i.indexrelid),
                         length('(shop_id, private.brizu_cadastro_fone_nacional(phone)) WHERE (NOT telefone_em_conciliacao)'))
                   = '(shop_id, private.brizu_cadastro_fone_nacional(phone)) WHERE (NOT telefone_em_conciliacao)'
          from pg_index as i
         where i.indexrelid = to_regclass('public.clients_shop_fone_nacional_uniq')) as definicao_certa,
       (select count(*)
          from (select 1
                  from public.clients as c
                 where not c.telefone_em_conciliacao
                   and private.brizu_cadastro_fone_nacional(c.phone) is not null
                 group by c.shop_id, private.brizu_cadastro_fone_nacional(c.phone)
                having count(*) > 1) as g) as grupos_duplicados;

ROLLBACK;
