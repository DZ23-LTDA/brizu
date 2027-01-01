-- Pós-voo do deploy das migrações do Brizu (SOMENTE LEITURA).
-- Rodar no banco de PRODUÇÃO DEPOIS de aplicar as migrações; nada aqui altera
-- dados. Antes das migrações o resultado é outro, e este arquivo não vale (o
-- que se roda antes é docs/deploy/pre-voo-migracoes.sql). Roteiro: pre-voo.md,
-- seção "Depois do deploy".
--
-- Duas formas de rodar:
--   * SQL Editor do Supabase: cole e rode UM passo por vez (o editor só mostra
--     o resultado do último comando).
--   * psql: com a conexão em PGHOST/PGPORT/PGUSER/PGDATABASE e a senha no
--     ~/.pgpass (nunca a URL com senha na linha de comando: fica no histórico),
--     psql -v ON_ERROR_STOP=1 -f docs/deploy/pos-voo-migracoes.sql
--     Os passos "trava" dão ERRO quando algo está errado: com ON_ERROR_STOP o
--     psql para e sai com código diferente de zero (uma automação que só olha o
--     código de saída também pega o bloqueador).

-- 1) Permissão do is_super_admin (20261124001690). Cada linha tem de sair com
--    "certo" = true: authenticated e service_role executam E têm o grant direto
--    na própria função (ver abaixo); anon não executa; PUBLIC sem grant.
--    Qualquer "certo" = false é BLOQUEADOR: as 7 políticas TO authenticated que
--    chamam a função voltam a recusar tudo, ou o anônimo passa a executá-la.
--    "motivo" diz por quê.
--    De onde vem cada expectativa: a 001690 faz REVOKE de PUBLIC e anon e GRANT
--    EXECUTE a authenticated; o grant a service_role vem do schema inicial
--    (20261124000000, ACL de is_super_admin). Exigir o grant DIRETO não é regra
--    do PostgreSQL (herança também executaria): é conferir que a ACL da função
--    é a que as migrações gravam, e não um acesso que veio por outro caminho.
--    Os GRANT/REVOKE explícitos gravam a ACL da função (proacl); a ACL padrão
--    só entra se a função nunca teve grant explícito.
with fn as (
  select to_regprocedure('public.is_super_admin(uuid)') as oid
),
acl as (
  select a.grantee, a.privilege_type
    from fn
    join pg_proc p on p.oid = fn.oid
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
),
esperado(papel, deve_executar) as (
  values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)
),
medido as (
  select e.papel,
         e.deve_executar,
         (select oid from fn) is not null as tem_funcao,
         e.papel = 'PUBLIC' or r.oid is not null as tem_papel,
         case
           when (select oid from fn) is null then null
           when e.papel = 'PUBLIC' then exists (select 1 from acl where grantee = 0::oid and privilege_type = 'EXECUTE')
           when r.oid is null then null
           else has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
         end as executa,
         exists (select 1 from acl
                  where privilege_type = 'EXECUTE'
                    and grantee = case when e.papel = 'PUBLIC' then 0::oid else r.oid end) as grant_direto
    from esperado e
    left join pg_roles r on r.rolname = e.papel
)
select papel,
       deve_executar,
       executa,
       grant_direto,
       coalesce(tem_funcao and tem_papel
                and executa = deve_executar
                and (not deve_executar or grant_direto), false) as certo,
       case
         when not tem_funcao then 'função is_super_admin(uuid) não existe'
         when not tem_papel then 'papel não existe neste banco'
         when deve_executar and not executa then 'não executa a função (falta o GRANT da 001690)'
         when deve_executar and not grant_direto then 'executa só por herança, sem grant direto'
         when not deve_executar and executa then 'executa a função e não devia (grant direto, PUBLIC ou herança)'
       end as motivo
  from medido
 order by 1;

-- 1b) TRAVA do passo 1: mesmo cálculo; dá ERRO (e, no psql com ON_ERROR_STOP,
--     código de saída diferente de zero) se alguma das 4 linhas não estiver
--     certa. O erro mostra papel e motivo. Tudo certo = uma linha "ok".
select case
         when count(*) = 4 and bool_and(certo) then 'ok: permissão do is_super_admin conferida'
         else ('BLOQUEADOR is_super_admin: ' ||
               coalesce(string_agg(case when not certo then papel || ' (' || coalesce(motivo, 'sem motivo') || ')' end, ', '),
                        'esperadas 4 linhas, vieram ' || count(*)))::int::text
       end as resultado
  from (
with fn as (
  select to_regprocedure('public.is_super_admin(uuid)') as oid
),
acl as (
  select a.grantee, a.privilege_type
    from fn
    join pg_proc p on p.oid = fn.oid
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
),
esperado(papel, deve_executar) as (
  values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)
),
medido as (
  select e.papel,
         e.deve_executar,
         (select oid from fn) is not null as tem_funcao,
         e.papel = 'PUBLIC' or r.oid is not null as tem_papel,
         case
           when (select oid from fn) is null then null
           when e.papel = 'PUBLIC' then exists (select 1 from acl where grantee = 0::oid and privilege_type = 'EXECUTE')
           when r.oid is null then null
           else has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
         end as executa,
         exists (select 1 from acl
                  where privilege_type = 'EXECUTE'
                    and grantee = case when e.papel = 'PUBLIC' then 0::oid else r.oid end) as grant_direto
    from esperado e
    left join pg_roles r on r.rolname = e.papel
)
select papel,
       deve_executar,
       executa,
       grant_direto,
       coalesce(tem_funcao and tem_papel
                and executa = deve_executar
                and (not deve_executar or grant_direto), false) as certo,
       case
         when not tem_funcao then 'função is_super_admin(uuid) não existe'
         when not tem_papel then 'papel não existe neste banco'
         when deve_executar and not executa then 'não executa a função (falta o GRANT da 001690)'
         when deve_executar and not grant_direto then 'executa só por herança, sem grant direto'
         when not deve_executar and executa then 'executa a função e não devia (grant direto, PUBLIC ou herança)'
       end as motivo
  from medido
  ) passo1;

-- 2) Índices criados depois do deploy (docs/deploy/indices-pos-deploy.sql).
--    Cada linha tem de sair com "certo" = true: o índice existe, é da tabela
--    certa, tem a definição esperada (pg_get_indexdef: colunas, ordem, DESC e
--    predicado) e está VÁLIDO (pg_index.indisvalid). Um CREATE INDEX CONCURRENTLY que
--    falha no meio deixa o índice inválido, e o IF NOT EXISTS passa a pular sem
--    avisar; "motivo" diz o que fazer. Qualquer "certo" = false é BLOQUEADOR:
--    a agenda volta a varrer a tabela de agendamentos, ou Pagamentos e
--    Recebimentos voltam a ler e ordenar todas as comandas da loja a cada página.
with esperado(indice, tabela, definicao) as (
  values ('appt_cliente_loja_concluidos_idx', 'public.appointments',
          'CREATE INDEX appt_cliente_loja_concluidos_idx ON public.appointments USING btree (client_id, shop_id, starts_at DESC) WHERE (status = ''completed''::appointment_status)'),
         ('comandas_loja_fechadas_cursor_idx', 'public.comandas',
          'CREATE INDEX comandas_loja_fechadas_cursor_idx ON public.comandas USING btree (shop_id, closed_at, id) WHERE (status = ''closed''::text)'),
         ('comandas_loja_abertura_idx', 'public.comandas',
          'CREATE INDEX comandas_loja_abertura_idx ON public.comandas USING btree (shop_id, opened_at, id)'),
         ('whatsapp_messages_apagada_em_idx', 'public.whatsapp_messages',
          'CREATE INDEX whatsapp_messages_apagada_em_idx ON public.whatsapp_messages USING btree (apagada_em) WHERE (apagada_em IS NOT NULL)'),
         ('whatsapp_messages_saida_created_idx', 'public.whatsapp_messages',
          'CREATE INDEX whatsapp_messages_saida_created_idx ON public.whatsapp_messages USING btree (created_at) WHERE (direction = ''outbound''::text)')
),
medido as (
  select e.indice,
         e.tabela,
         c.oid is not null as existe,
         i.indrelid = to_regclass(e.tabela) as na_tabela,
         i.indisvalid as valido,
         i.indisready as pronto,
         -- definição efetiva e TIPADA (colunas, ordem, DESC, predicado com o cast
         -- do enum appointment_status, que vem das migrações); só o prefixo public.
         -- sai, porque o PostgreSQL o põe ou não conforme o search_path
         replace(pg_get_indexdef(c.oid), 'public.', '') = replace(e.definicao, 'public.', '') as mesma_definicao,
         pg_get_indexdef(c.oid) as definicao_atual
    from esperado e
    left join pg_class c on c.relname = e.indice
                        and c.relnamespace = 'public'::regnamespace
                        and c.relkind = 'i'
    left join pg_index i on i.indexrelid = c.oid
)
select indice,
       existe,
       valido,
       coalesce(existe and na_tabela and valido and pronto and mesma_definicao, false) as certo,
       case
         when not existe then 'índice não existe (falta rodar docs/deploy/indices-pos-deploy.sql)'
         when not coalesce(na_tabela, false) then 'existe, mas não é de ' || tabela
         when not coalesce(valido, false) or not coalesce(pronto, false)
           then 'INVÁLIDO (CONCURRENTLY falhou): DROP INDEX CONCURRENTLY IF EXISTS ' || indice || '; e rodar o arquivo de novo'
         when not coalesce(mesma_definicao, false)
           then 'definição diferente da esperada (' || definicao_atual || '): confira com docs/deploy/indices-pos-deploy.sql; se estiver mesmo errada, DROP INDEX CONCURRENTLY IF EXISTS ' || indice || '; e rodar o arquivo de novo'
       end as motivo
  from medido
 order by 1;

-- 2b) TRAVA do passo 2: mesmo cálculo; dá ERRO (e, no psql com ON_ERROR_STOP,
--     código de saída diferente de zero) se algum índice não estiver certo
--     ou se faltar linha (são 5 índices). Tudo certo = uma linha "ok".
select case
         when count(*) = 5 and bool_and(certo) then 'ok: índices pós-deploy válidos'
         else ('BLOQUEADOR índices: ' ||
               coalesce(string_agg(case when not certo then indice || ' (' || coalesce(motivo, 'sem motivo') || ')' end, ', '),
                        'esperadas 5 linhas, vieram ' || count(*)))::int::text
       end as resultado
  from (
with esperado(indice, tabela, definicao) as (
  values ('appt_cliente_loja_concluidos_idx', 'public.appointments',
          'CREATE INDEX appt_cliente_loja_concluidos_idx ON public.appointments USING btree (client_id, shop_id, starts_at DESC) WHERE (status = ''completed''::appointment_status)'),
         ('comandas_loja_fechadas_cursor_idx', 'public.comandas',
          'CREATE INDEX comandas_loja_fechadas_cursor_idx ON public.comandas USING btree (shop_id, closed_at, id) WHERE (status = ''closed''::text)'),
         ('comandas_loja_abertura_idx', 'public.comandas',
          'CREATE INDEX comandas_loja_abertura_idx ON public.comandas USING btree (shop_id, opened_at, id)'),
         ('whatsapp_messages_apagada_em_idx', 'public.whatsapp_messages',
          'CREATE INDEX whatsapp_messages_apagada_em_idx ON public.whatsapp_messages USING btree (apagada_em) WHERE (apagada_em IS NOT NULL)'),
         ('whatsapp_messages_saida_created_idx', 'public.whatsapp_messages',
          'CREATE INDEX whatsapp_messages_saida_created_idx ON public.whatsapp_messages USING btree (created_at) WHERE (direction = ''outbound''::text)')
),
medido as (
  select e.indice,
         e.tabela,
         c.oid is not null as existe,
         i.indrelid = to_regclass(e.tabela) as na_tabela,
         i.indisvalid as valido,
         i.indisready as pronto,
         -- definição efetiva e TIPADA (colunas, ordem, DESC, predicado com o cast
         -- do enum appointment_status, que vem das migrações); só o prefixo public.
         -- sai, porque o PostgreSQL o põe ou não conforme o search_path
         replace(pg_get_indexdef(c.oid), 'public.', '') = replace(e.definicao, 'public.', '') as mesma_definicao,
         pg_get_indexdef(c.oid) as definicao_atual
    from esperado e
    left join pg_class c on c.relname = e.indice
                        and c.relnamespace = 'public'::regnamespace
                        and c.relkind = 'i'
    left join pg_index i on i.indexrelid = c.oid
)
select indice,
       existe,
       valido,
       coalesce(existe and na_tabela and valido and pronto and mesma_definicao, false) as certo,
       case
         when not existe then 'índice não existe (falta rodar docs/deploy/indices-pos-deploy.sql)'
         when not coalesce(na_tabela, false) then 'existe, mas não é de ' || tabela
         when not coalesce(valido, false) or not coalesce(pronto, false)
           then 'INVÁLIDO (CONCURRENTLY falhou): DROP INDEX CONCURRENTLY IF EXISTS ' || indice || '; e rodar o arquivo de novo'
         when not coalesce(mesma_definicao, false)
           then 'definição diferente da esperada (' || definicao_atual || '): confira com docs/deploy/indices-pos-deploy.sql; se estiver mesmo errada, DROP INDEX CONCURRENTLY IF EXISTS ' || indice || '; e rodar o arquivo de novo'
       end as motivo
  from medido
  ) passo2;

-- 3) TRAVA: passkeys só do servidor (20261124002500, R111). Dá ERRO se anon ou
--    authenticated tiver qualquer privilégio em public.user_passkeys ou em
--    public.passkey_challenges (os desafios do cadastro), se
--    sobrar política nela, se o service_role perder a leitura ou se o
--    gatilho do teto (brizu_passkeys_teto) faltar, ou se a busca da conta por
--    e-mail (brizu_passkey_conta_por_email) faltar ou tiver EXECUTE fora do
--    service_role. Tudo certo = uma linha "ok".
select case
         when not navegador and politicas = 0 and servidor and gatilho and busca
           then 'ok: user_passkeys só do servidor, com teto e busca por e-mail'
         else ('BLOQUEADOR user_passkeys: navegador_com_acesso=' || navegador
               || ', politicas=' || politicas || ', service_role_le=' || servidor
               || ', gatilho_do_teto=' || gatilho
               || ', busca_por_email_so_do_servidor=' || busca)::int::text
       end as resultado
  from (
    select exists (
             select 1
               from unnest(array['anon', 'authenticated']) as r(papel)
               cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as v(priv)
              cross join unnest(array['public.user_passkeys', 'public.passkey_challenges']) as t(tabela)
              where has_table_privilege(r.papel, t.tabela, v.priv)
           ) as navegador,
           (select count(*) from pg_policies
             where schemaname = 'public'
               and tablename in ('user_passkeys', 'passkey_challenges')) as politicas,
           has_table_privilege('service_role', 'public.user_passkeys', 'SELECT') as servidor,
           exists (select 1 from pg_trigger
                    where tgrelid = 'public.user_passkeys'::regclass
                      and tgname = 'brizu_passkeys_teto' and tgenabled <> 'D') as gatilho,
           coalesce((select has_function_privilege('service_role', f, 'EXECUTE')
                            and not has_function_privilege('anon', f, 'EXECUTE')
                            and not has_function_privilege('authenticated', f, 'EXECUTE')
                       from to_regprocedure('public.brizu_passkey_conta_por_email(text)') as f
                      where f is not null), false) as busca
  ) passo3;

-- 4) TRAVA: rotinas sem chamador sem EXECUTE para o navegador (20261124003140; 5 delas saíram na 003731). Dá ERRO se qualquer
--    uma das 14 ainda for executável por anon, authenticated ou PUBLIC, ou se alguma faltar no banco.
--    Tudo certo = uma linha "ok".
select case
         when total = 14 and expostas = 0
           then 'ok: 14 rotinas sem chamador sem EXECUTE para anon, authenticated e PUBLIC'
         else ('BLOQUEADOR rotinas sem chamador: encontradas=' || total || ' (esperadas 14), expostas=' || expostas)::int::text
       end as resultado
  from (
    select count(*) as total,
           count(*) filter (
             where has_function_privilege('anon', p.oid, 'EXECUTE')
                or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                            where a.grantee = 0 and a.privilege_type = 'EXECUTE')
           ) as expostas
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
             'dz23_beauty_record_eye_service', 'dz23_beauty_record_nail_extension',
             'dz23_beauty_record_nail_service', 'dz23_beauty_record_procedure',
             'dz23_queue_whatsapp_message', 'dz23_reconcile_whatsapp_campaign_delivery',
             'dz23_record_cash_entry', 
             'dz23_set_client_archived',
             'dz23_set_club_subscription_status', 'dz23_start_club_subscription',
             'dz23_whatsapp_conversation_action',
             'check_slot_conflict', 'request_refund',
             'complete_barber_onboarding')
  ) passo4;


-- 5) TRAVA: fichas de saúde fechadas para o navegador (20261124003142). Dá ERRO se anon ou authenticated
--    tiver qualquer privilégio em uma das 19 tabelas, se o service_role perder o acesso, se faltar tabela ou
--    se uma das quatro políticas do bucket before-after ainda abrir acesso. Tudo certo = uma linha "ok".
select case
         when encontradas = 19 and abertas = 0 and servidor_sem_acesso = 0 and politicas_abertas = 0 and politicas = 4 and politicas_outras = 0 and not bucket_publico
           then 'ok: 19 tabelas de ficha fechadas ao navegador e bucket before-after fechado'
         else ('BLOQUEADOR fichas de saúde: encontradas=' || encontradas || ' (esperadas 19), abertas=' || abertas
               || ', service_role_sem_acesso=' || servidor_sem_acesso || ', politicas_do_bucket=' || politicas
               || ', politicas_abertas=' || politicas_abertas || ', outras_politicas_do_bucket=' || politicas_outras || ', bucket_publico=' || bucket_publico)::int::text
       end as resultado
  from (
    select (select count(*) from pg_class c
             where c.relnamespace = 'public'::regnamespace
               and c.relname in ('aesthetic_anamnesis',
             'before_after_photos',
             'brow_mappings',
             'brow_profiles',
             'brow_service_records',
             'chemical_history',
             'client_photos',
             'color_formulas',
             'hair_profiles',
             'lash_mappings',
             'lash_profiles',
             'lash_service_records',
             'nail_extension_records',
             'nail_profiles',
             'nail_service_records',
             'procedure_records',
             'protocol_executions',
             'protocol_templates',
             'recommended_returns')) as encontradas,
           (select count(*) from pg_class c
             where c.relnamespace = 'public'::regnamespace
               and c.relname in ('aesthetic_anamnesis',
             'before_after_photos',
             'brow_mappings',
             'brow_profiles',
             'brow_service_records',
             'chemical_history',
             'client_photos',
             'color_formulas',
             'hair_profiles',
             'lash_mappings',
             'lash_profiles',
             'lash_service_records',
             'nail_extension_records',
             'nail_profiles',
             'nail_service_records',
             'procedure_records',
             'protocol_executions',
             'protocol_templates',
             'recommended_returns')
               and (has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                    or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
                    or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                    or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE, TRIGGER'))) as abertas,
           (select count(*) from pg_class c
             where c.relnamespace = 'public'::regnamespace
               and c.relname in ('aesthetic_anamnesis',
             'before_after_photos',
             'brow_mappings',
             'brow_profiles',
             'brow_service_records',
             'chemical_history',
             'client_photos',
             'color_formulas',
             'hair_profiles',
             'lash_mappings',
             'lash_profiles',
             'lash_service_records',
             'nail_extension_records',
             'nail_profiles',
             'nail_service_records',
             'procedure_records',
             'protocol_executions',
             'protocol_templates',
             'recommended_returns')
               and not (has_table_privilege('service_role', c.oid, 'SELECT') AND has_table_privilege('service_role', c.oid, 'INSERT') AND has_table_privilege('service_role', c.oid, 'UPDATE') AND has_table_privilege('service_role', c.oid, 'DELETE'))) as servidor_sem_acesso,
           (select count(*) from pg_policy p
             where p.polrelid = 'storage.objects'::regclass and p.polname like 'DZ23 before-after member %') as politicas,
           (select count(*) from pg_policy p
             where p.polrelid = 'storage.objects'::regclass and p.polname like 'DZ23 before-after member %'
               and (coalesce(pg_get_expr(p.polqual, p.polrelid), 'false') <> 'false'
                    or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), 'false') <> 'false')) as politicas_abertas,
           (select count(*) from pg_policy p
             where p.polrelid = 'storage.objects'::regclass and p.polname not like 'DZ23 before-after member %'
               and (coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%before-after%'
                    or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%before-after%')) as politicas_outras,
           exists (select 1 from storage.buckets b where b.id = 'before-after' and b.public) as bucket_publico
  ) passo5;

-- 6) TRAVA: a observação saiu de clients (20261124003143). Dá ERRO se sobrou texto em clients.notes,
--    se o cliente, o anônimo ou qualquer um lê a tabela nova sem a política da equipe, se a API pode
--    marcar a origem do e-mail ou se um dos gatilhos está desligado. Tudo certo = uma linha "ok".
select case
         when sobraram = 0 and rls and politicas = 4 and total = 4 and not anonimo and not marca and gatilhos = 3
           then 'ok: observação só da equipe (' || movidas || ' fichas com observação)'
         else ('BLOQUEADOR observação da ficha: sobraram=' || sobraram || ' rls=' || rls || ' politicas=' || politicas || '/' || total
               || ' anonimo=' || anonimo || ' marca=' || marca || ' gatilhos=' || gatilhos)::int::text
       end as resultado
  from (
    select (select count(*) from public.clients where notes is not null) as sobraram,
           (select count(*) from public.brizu_observacoes_da_ficha) as movidas,
           (select relrowsecurity from pg_class
             where oid = 'public.brizu_observacoes_da_ficha'::regclass) as rls,
           (select count(*) from pg_policies
             where schemaname = 'public' and tablename = 'brizu_observacoes_da_ficha'
               and roles = '{authenticated}'
               and coalesce(qual, with_check) like '%is_shop_staff%') as politicas,
           (select count(*) from pg_policies
             where schemaname = 'public' and tablename = 'brizu_observacoes_da_ficha' and permissive = 'PERMISSIVE') as total,
           has_any_column_privilege('anon', 'public.brizu_observacoes_da_ficha', 'SELECT') as anonimo,
           has_column_privilege('authenticated', 'public.clients', 'email_informado_pelo_cliente', 'UPDATE') as marca,
           (select count(*) from pg_trigger
             where tgenabled <> 'D' and not tgisinternal
               and (tgrelid, tgname) in (
                 ('public.clients'::regclass, 'a1_brizu_nota_saiu_da_ficha'),
                 ('public.clients'::regclass, 'a2_brizu_origem_do_email'),
                 ('public.brizu_observacoes_da_ficha'::regclass, 'brizu_observacao_da_ficha'))) as gatilhos
  ) passo6;

-- 7) TRAVA: cinco tabelas de dado de cliente sem uso, fechadas ao navegador (20261124003144). Dá ERRO se anon ou
--    authenticated tiver qualquer privilégio nelas, se o service_role perder o acesso ou se faltar tabela.
select case
         when encontradas = 5 and abertas = 0 and servidor_sem_acesso = 0
           then 'ok: 5 tabelas (cupom usado, lead, recuperação, indicação, assinatura) fechadas ao navegador'
         else ('BLOQUEADOR cinco tabelas: encontradas=' || encontradas || ' (esperadas 5), abertas=' || abertas
               || ', service_role_sem_acesso=' || servidor_sem_acesso)::int::text
       end as resultado
  from (
    select count(*) as encontradas,
           count(*) filter (
             where has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
                or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE, TRIGGER')) as abertas,
           count(*) filter (
             where not (has_table_privilege('service_role', c.oid, 'SELECT') and has_table_privilege('service_role', c.oid, 'INSERT')
                    and has_table_privilege('service_role', c.oid, 'UPDATE') and has_table_privilege('service_role', c.oid, 'DELETE'))) as servidor_sem_acesso
      from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relname in ('coupon_redemptions',
             'marketplace_leads',
             'recovery_log',
             'referrals',
             'subscriptions')
  ) passo7;

-- 8) TRAVA: prontidão gravada (20261124003150, roteiro item 1.49). Dá ERRO se a
--    tabela private.brizu_prontidao_loja tiver qualquer privilégio de anon,
--    authenticated ou service_role, se faltar um dos 26 gatilhos (ou estiver
--    desligado), se sobrar loja sem linha (acima de 2.000 lojas: rode antes o
--    laço do item 1.49) ou se alguma linha válida diferir da função. Tudo certo
--    = uma linha "ok". A conferência da paridade chama a função por loja: com
--    10 mil lojas leva cerca de 1 minuto.
select case
         when not api and gatilhos = 26 and sem_linha = 0 and diferentes = 0
           then 'ok: prontidão gravada fechada, com os 26 gatilhos, completa e igual à função'
         else ('BLOQUEADOR prontidão gravada: privilegio_de_api=' || api
               || ', gatilhos_ligados=' || gatilhos || ' (esperado 26)'
               || ', lojas_sem_linha=' || sem_linha
               || ', linhas_diferentes_da_funcao=' || diferentes)::int::text
       end as resultado
  from (
    select exists (
             select 1
               from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
               cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as v(priv)
              where has_table_privilege(r.papel, 'private.brizu_prontidao_loja', v.priv)
           ) as api,
           (select count(*) from pg_trigger
             where not tgisinternal and tgname like 'zz\_prontidao\_%' and tgenabled <> 'D'
               and tgrelid in ('public.shops'::regclass, 'public.services'::regclass, 'public.professionals'::regclass,
                               'public.professional_services'::regclass, 'public.business_hours'::regclass,
                               'public.subscription_overrides'::regclass, 'public.plan_entitlements'::regclass)) as gatilhos,
           (select count(*) from public.shops s
             where not exists (select 1 from private.brizu_prontidao_loja pr where pr.shop_id = s.id)) as sem_linha,
           (select count(*) from private.brizu_prontidao_loja pr
             where pr.reavaliar_em > now()
               and pr.pronta is distinct from public.dz23_shop_ready_for_booking(pr.shop_id)) as diferentes
  ) passo8;

-- 9) TRAVA: bloqueio semanal (20261124003180). Dá ERRO se a escrita de bloqueio não é só da gerência,
--    se a tabela das repetições aceita escrita da API ou leitura anônima, se o gatilho está desligado,
--    ou se a rotina diária não está agendada e ativa. Tudo certo = uma linha "ok".
select case
         when politica = 1 and antiga = 0 and rls and not escreve and not anonimo and gatilho = 1 and rotina = 1
           then 'ok: bloqueio semanal e bloqueio pela gerência'
         else ('BLOQUEADOR bloqueio semanal: politica=' || politica || ' antiga=' || antiga || ' rls=' || rls
               || ' escreve=' || escreve || ' anonimo=' || anonimo || ' gatilho=' || gatilho || ' rotina=' || rotina)::int::text
       end as resultado
  from (
    select (select count(*) from pg_policies
             where schemaname = 'public' and tablename = 'barber_schedule_blocks'
               and policyname = 'gerencia escreve bloqueios' and roles = '{authenticated}'
               and qual like '%is_shop_manager%' and with_check like '%is_shop_manager%') as politica,
           (select count(*) from pg_policies
             where schemaname = 'public' and tablename = 'barber_schedule_blocks'
               and policyname = 'owners write blocks') as antiga,
           (select relrowsecurity from pg_class
             where oid = 'public.brizu_bloqueios_semanais'::regclass) as rls,
           (has_any_column_privilege('authenticated', 'public.brizu_bloqueios_semanais', 'INSERT, UPDATE')
             or has_table_privilege('authenticated', 'public.brizu_bloqueios_semanais', 'DELETE')) as escreve,
           has_any_column_privilege('anon', 'public.brizu_bloqueios_semanais', 'SELECT, INSERT, UPDATE') as anonimo,
           (select count(*) from pg_trigger
             where tgrelid = 'public.barber_schedule_blocks'::regclass
               and tgname = 'brizu_bloqueio_pela_api' and tgenabled <> 'D') as gatilho,
           (select count(*) from cron.job
             where jobname = 'brizu-bloqueios-semanais' and active) as rotina
  ) passo9;

-- 10) TRAVA: registros internos fechados ao navegador (20261124003159). Dá ERRO se anon ou authenticated tiver qualquer privilégio
--    (tabela ou coluna) em alguma das seis, se PUBLIC tiver privilégio, se sobrar política, se a RLS estiver desligada, se o
--    service_role perder o acesso, se alguma estiver numa publicação (realtime) ou se faltar tabela.
select case
         when encontradas = 6 and abertas = 0 and servidor_sem_acesso = 0 and com_politica = 0 and sem_rls = 0
              and para_public = 0 and na_publicacao = 0
           then 'ok: 6 registros internos fechados ao navegador (sem privilégio, sem política, fora do realtime)'
         else ('BLOQUEADOR registros internos: encontradas=' || encontradas || ' (esperadas 6), abertas=' || abertas
               || ', service_role_sem_acesso=' || servidor_sem_acesso || ', com_politica=' || com_politica
               || ', sem_rls=' || sem_rls || ', para_public=' || para_public || ', na_publicacao=' || na_publicacao)::int::text
       end as resultado
  from (
    select count(*) as encontradas,
           count(*) filter (
             where has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
                or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE, TRIGGER')) as abertas,
           count(*) filter (
             where not (has_table_privilege('service_role', c.oid, 'SELECT') and has_table_privilege('service_role', c.oid, 'INSERT')
                    and has_table_privilege('service_role', c.oid, 'UPDATE') and has_table_privilege('service_role', c.oid, 'DELETE'))) as servidor_sem_acesso,
           count(*) filter (
             where exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)) as com_politica,
           count(*) filter (where not c.relrowsecurity) as sem_rls,
           count(*) filter (
             where exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where a.grantee = 0)
                or exists (select 1 from pg_attribute at, aclexplode(at.attacl) a
                            where at.attrelid = c.oid and at.attacl is not null and a.grantee = 0)) as para_public,
           count(*) filter (
             where exists (select 1 from pg_publication_tables pt where pt.schemaname = 'public' and pt.tablename = c.relname)) as na_publicacao
      from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relname in ('ai_usage_logs',
             'integration_logs',
             'audit_logs',
             'error_logs',
             'whatsapp_message_logs',
             'whatsapp_audit_logs')
  ) passo10;

-- 11) TRAVA: estabelecimento só pelo servidor (20261124003330). Dá ERRO se a API ainda insere ou apaga em
--     public.shops, se sobrou política de INSERT ou DELETE, se o gatilho está desligado ou se o servidor perdeu o
--     acesso. Tudo certo = uma linha "ok".
select case
         when not api and politicas = 0 and gatilho = 1 and servidor
           then 'ok: a API não cria nem apaga estabelecimento'
         else ('BLOQUEADOR estabelecimento: api_grava=' || api || ' politicas=' || politicas
               || ' gatilho=' || gatilho || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select (has_any_column_privilege('authenticated', 'public.shops', 'INSERT')
             or has_any_column_privilege('anon', 'public.shops', 'INSERT')
             or has_table_privilege('authenticated', 'public.shops', 'DELETE, TRUNCATE')
             or has_table_privilege('anon', 'public.shops', 'DELETE, TRUNCATE')) as api,
           (select count(*) from pg_policies
             where schemaname = 'public' and tablename = 'shops' and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'DELETE', 'ALL')) as politicas,
           (select count(*) from pg_trigger
             where tgrelid = 'public.shops'::regclass
               and tgname = 'shops_00_so_pelo_servidor' and tgenabled in ('O', 'A')) as gatilho,
           (has_table_privilege('service_role', 'public.shops', 'INSERT')
             and has_table_privilege('service_role', 'public.shops', 'DELETE')) as servidor
  ) passo10;

-- 12) TRAVA: a API só altera em public.shops as colunas que uma tela grava (20261124003331). Dá ERRO e mostra as
--     colunas abertas a mais (a conexão do WhatsApp e a cobrança nunca podem estar aqui), as que faltam para as telas
--     salvarem, ou servidor=false se ele perdeu o UPDATE. Tudo certo = uma linha "ok".
select case
         when a_mais is null and faltando is null and servidor then 'ok: a API só altera as colunas das telas'
         else ('BLOQUEADOR colunas de shops: a_mais=' || coalesce(a_mais, '-') || ' faltando=' || coalesce(faltando, '-')
               || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select string_agg(c.nome, ', ') filter (where c.anonimo or (c.logado and not c.da_tela)) as a_mais,
           string_agg(c.nome, ', ') filter (where c.da_tela and not c.logado) as faltando,
           has_table_privilege('service_role', 'public.shops', 'UPDATE') as servidor
      from (
        select a.attname::text as nome,
               has_column_privilege('anon', a.attrelid, a.attnum, 'UPDATE') as anonimo,
               has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE') as logado,
               a.attname = any (array[
             'name', 'phone', 'whatsapp', 'logo_url', 'cover_url', 'address', 'city', 'state', 'codigo_ibge', 'zip',
             'latitude', 'longitude', 'cnpj', 'legal_name', 'ramos', 'instagram_url', 'facebook_url', 'tiktok_url',
             'website_url', 'payment_methods', 'amenities', 'branding', 'marketplace_visible',
             'bookings_enabled', 'ai_auto_reply_enabled', 'ai_voice_enabled', 'ai_voice_mode', 'ai_voice_profile']) as da_tela
          from pg_attribute a
         where a.attrelid = 'public.shops'::regclass and a.attnum > 0 and not a.attisdropped
      ) c
  ) passo11;

-- 13) TRAVA: a fila de eventos é só do servidor (20261124003332). Dá ERRO e mostra as tabelas em que a API ainda tem
--     acesso, que ainda têm política ou em que o servidor perdeu acesso. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: a fila de eventos é só do servidor'
            else ('BLOQUEADOR fila de eventos: ' || abertas)::int::text end as resultado
  from (
    select string_agg(t.tabela::text, ', ') as abertas
      from unnest(array['public.outbox_events', 'public.domain_events',
                        'public.dead_letter_events']::regclass[]) as t(tabela)
     where exists (select 1 from unnest(array['anon', 'authenticated']) as r(papel)
                    where has_any_column_privilege(r.papel, t.tabela, 'SELECT, INSERT, UPDATE')
                       or has_table_privilege(r.papel, t.tabela, 'DELETE, TRUNCATE'))
        or exists (select 1 from pg_policy p where p.polrelid = t.tabela)
        or not (has_table_privilege('service_role', t.tabela, 'SELECT')
                and has_table_privilege('service_role', t.tabela, 'INSERT')
                and has_table_privilege('service_role', t.tabela, 'UPDATE')
                and has_table_privilege('service_role', t.tabela, 'DELETE'))
  ) passo13;

-- 72) TRAVA: devolver ao cliente no balcão, e desfazer (20261124003161, roteiro item 1.72). Dá ERRO se falta uma das quatro
--     funções das telas, se anon ou o servidor chama alguma, se a equipe perdeu alguma, se a API lê a tabela das devoluções ou se falta
--     um dos três gatilhos ligados. Tudo certo = uma linha "ok".
select case when funcoes = 4 and tabela_fechada and gatilhos = 3 then 'ok: devolução no balcão só pelas funções'
            else ('BLOQUEADOR 003161: funcoes_certas=' || funcoes || ' (esperado 4), tabela_fechada=' || tabela_fechada
                  || ', gatilhos=' || gatilhos || ' (esperado 3)')::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.brizu_devolver_no_balcao(uuid,integer,text,text,uuid,boolean)',
                                'public.brizu_desfazer_devolucao(uuid)',
                                'public.brizu_devolucoes_da_comanda(uuid)',
                                'public.brizu_sofia_devolvido(uuid,timestamptz)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           coalesce((select bool_and(not has_any_column_privilege(r.papel, to_regclass('private.brizu_devolucoes_de_balcao'),
                                                                  'SELECT, INSERT, UPDATE')
                                     and not has_table_privilege(r.papel, to_regclass('private.brizu_devolucoes_de_balcao'),
                                                                 'DELETE, TRUNCATE, REFERENCES, TRIGGER'))
                       from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)), false) as tabela_fechada,
           (select count(*) from pg_trigger t
             -- por linha, depois de gravar: 17 = UPDATE, 9 = DELETE; e só nas colunas da migração
             where (t.tgrelid, t.tgname::text, t.tgfoid, t.tgtype::integer,
                    (select coalesce(string_agg(a.attname::text, ',' order by a.attname::text), '')
                       from pg_attribute a
                      where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::smallint[]))) in (
                     ('public.clients'::regclass, 'brizu_motivo_da_devolucao_some',
                      to_regprocedure('private.brizu_motivo_da_devolucao_some()'), 17, 'anonimizada_em'),
                     ('public.finance_entries'::regclass, 'brizu_a_receita_devolvida_nao_muda',
                      to_regprocedure('private.brizu_receita_devolvida_nao_muda()'), 17,
                      'amount_cents,comanda_id,kind,pago_online_cents'),
                     ('public.finance_entries'::regclass, 'brizu_a_receita_devolvida_nao_sai',
                      to_regprocedure('private.brizu_receita_devolvida_nao_muda()'), 9, ''))
               and t.tgenabled in ('O', 'A') and not t.tgisinternal) as gatilhos
  ) passo72;

-- 79) TRAVA: excluir serviço ou produto já vendido (20261124003374, roteiro item 1.79). Dá ERRO se os dois gatilhos do total
--     da comanda não estão ligados ou voltaram a disparar quando só o cadastro sai do item, ou se a trava da comanda
--     fechada sumiu. Tudo certo = uma linha "ok".
select case when gatilhos = 2 and trava then 'ok: excluir cadastro já vendido não mexe no total'
            else ('BLOQUEADOR 003374: gatilhos_do_total=' || gatilhos || ' (esperado 2), trava_da_comanda_fechada='
                  || trava)::int::text end as resultado
  from (
    select (select count(*) from pg_trigger t
             where t.tgrelid = 'public.comanda_items'::regclass and t.tgenabled in ('O', 'A')
               and (t.tgname::text, t.tgfoid) in (
                     ('comanda_items_recalc', to_regprocedure('public.recalc_comanda_total()')),
                     ('refresh_open_comanda_total', to_regprocedure('private.refresh_open_comanda_total()')))
               -- por linha, depois de gravar, em INSERT, DELETE e UPDATE
               and t.tgtype = 1 + 4 + 8 + 16
               and (select array_agg(a.attname::text order by a.attname::text)
                      from pg_attribute a
                     where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::smallint[]))
                   = array['comanda_id', 'quantity', 'shop_id', 'total_cents', 'unit_price_cents']) as gatilhos,
           exists (select 1 from pg_trigger t
                    where t.tgrelid = 'public.comanda_items'::regclass and t.tgenabled in ('O', 'A')
                      and t.tgfoid = to_regprocedure('private.guard_open_comanda_item_mutation()')
                      -- por linha, ANTES de gravar, em INSERT, DELETE e UPDATE de qualquer coluna
                      and t.tgtype = 1 + 2 + 4 + 8 + 16 and t.tgattr::text = '') as trava
  ) passo79;

-- 73) TRAVA: agendar para outra pessoa (20261124003165, roteiro item 1.73). Dá ERRO se alguma das
--    três reservas ficou com mais de uma versão (sobrecarga) ou sem a assinatura
--    nova (com o argumento novo opcional, para o app antigo seguir chamando),
--    se alguma delas é executável por anon ou authenticated ou perdeu o
--    service_role, se public.atendidos_da_ficha está sem RLS ou com política
--    diferente da única de leitura pela equipe, se a API grava nela (também por
--    coluna) ou se anon a lê (também por coluna), se faltar uma das duas colunas de appointments
--    ou um dos três CHECKs validados com a expressão da migração, ou se faltar um dos três
--    gatilhos ligados em sessão comum com o evento, o momento e a função da migração.
--    Fatia 2 (confirmação de quem agenda): também se a reserva do cliente logado
--    (book_appointment_customer) ficou com sobrecarga, sem a assinatura nova, sem o
--    logado ou aberta a anon; se faltar uma das colunas da confirmação, o CHECK que
--    as amarra ao nome, ou a função das versões aceitas.
--    Tudo certo = uma linha "ok".
select case
         when versoes = 3 and assinaturas and opcional and acl and lista and rls and politica and not grava
              and not anon_le and colunas and checks = 4 and gatilhos = 3
              and cliente and versoes_aceitas
           then 'ok: reservas com o atendido, lista dos atendidos só lida pela equipe'
         else ('BLOQUEADOR 003165: versoes_das_reservas=' || versoes || ' (esperado 3)'
               || ', assinaturas_novas=' || assinaturas || ', atendido_opcional=' || opcional
               || ', acl_so_service_role=' || acl || ', lista_existe=' || lista || ', rls_na_lista=' || rls
               || ', politica_so_equipe_le=' || politica || ', api_grava_na_lista=' || grava
               || ', anon_le_a_lista=' || anon_le || ', colunas_do_horario=' || colunas
               || ', checks_validados=' || checks || ' (esperado 4)'
               || ', reserva_do_cliente=' || cliente || ', versoes_aceitas=' || versoes_aceitas
               || ', gatilhos=' || gatilhos || ' (esperado 3)')::int::text
       end as resultado
  from (
    select (select count(*) from pg_proc
             where pronamespace = 'public'::regnamespace
               and proname in ('book_appointment_guest', 'book_appointment_guest_com_reserva',
                               'book_appointment_whatsapp')) as versoes,
           (to_regprocedure('public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)') is not null
            and to_regprocedure('public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)') is not null
            and to_regprocedure('public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid,text,text)') is not null) as assinaturas,
           -- o último argumento (_atendido_nome) tem valor padrão nas três assinaturas novas
           coalesce((select count(*) = 3 and bool_and(p.pronargdefaults >= 1)
                       from pg_proc p
                      where p.oid in (to_regprocedure('public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)'),
                                      to_regprocedure('public.book_appointment_guest_com_reserva(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,uuid,text,text)'),
                                      to_regprocedure('public.book_appointment_whatsapp(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,uuid,uuid,text,text)'))),
                    false) as opcional,
           coalesce((select bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')
                                     and not has_function_privilege('anon', p.oid, 'EXECUTE')
                                     and not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                       from pg_proc p
                      where p.pronamespace = 'public'::regnamespace
                        and p.proname in ('book_appointment_guest', 'book_appointment_guest_com_reserva',
                                          'book_appointment_whatsapp')), false) as acl,
           to_regclass('public.atendidos_da_ficha') is not null as lista,
           coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.atendidos_da_ficha')), false) as rls,
           -- uma política só, de leitura, com o predicado exato da migração (sem OR nem escrita)
           coalesce((select count(*) = 1
                            and bool_and(permissive = 'PERMISSIVE' and cmd = 'SELECT'
                                         and roles = array['authenticated']::name[] and with_check is null
                                         -- sem espaços e sem public./auth.: o texto da expressão
                                         -- qualifica só o que está fora do search_path de quem roda
                                         and regexp_replace(qual, '\s|public\.|auth\.', '', 'g')
                                             = 'is_shop_staff(shop_id,(SELECTuid()ASuid))')
                       from pg_policies
                      where schemaname = 'public' and tablename = 'atendidos_da_ficha' and policyname <> 'brizu_no_suporte'), false) as politica,
           coalesce((select bool_or(has_table_privilege(r.papel, 'public.atendidos_da_ficha', v.priv)
                                    or case when v.priv in ('INSERT', 'UPDATE')
                                            then has_any_column_privilege(r.papel, 'public.atendidos_da_ficha', v.priv)
                                            else false end)
                       from unnest(array['anon', 'authenticated']) as r(papel)
                       cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as v(priv)
                      where to_regclass('public.atendidos_da_ficha') is not null), true) as grava,
           coalesce((select has_table_privilege('anon', 'public.atendidos_da_ficha', 'SELECT')
                            or has_any_column_privilege('anon', 'public.atendidos_da_ficha', 'SELECT')
                      where to_regclass('public.atendidos_da_ficha') is not null), true) as anon_le,
           (select count(*) = 4 from pg_attribute
             where attrelid = to_regclass('public.appointments') and not attisdropped
               and attname in ('atendido_nome', 'atendido_id',
                               'atendido_declaracao_em', 'atendido_declaracao_versao')) as colunas,
           -- uma só reserva do cliente logado, a nova, executável pelo logado e não por anon
           coalesce((select count(*) = 1
                            and bool_and(p.oid = to_regprocedure('public.book_appointment_customer(uuid,uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text)')
                                         and has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                         and has_function_privilege('service_role', p.oid, 'EXECUTE')
                                         and not has_function_privilege('anon', p.oid, 'EXECUTE'))
                       from pg_proc p
                      where p.pronamespace = 'public'::regnamespace
                        and p.proname = 'book_appointment_customer'), false) as cliente,
           -- existe e não aceita qualquer coisa (nula, vazia ou inventada); a versão vigente
           -- muda com o tempo e não é fixada aqui. A chamada vai por query_to_xml (texto
           -- montado na hora): sem a função, o passo responde BLOQUEADOR em vez de parar
           -- o roteiro com "função não existe"
           coalesce(case when to_regprocedure('private.brizu_declaracao_versao_aceita(text)') is not null
                         then (xpath('/row/aceita/text()', query_to_xml(
                                 $q$select coalesce(private.brizu_declaracao_versao_aceita(NULL), false)
                                            or coalesce(private.brizu_declaracao_versao_aceita(''), false)
                                            or coalesce(private.brizu_declaracao_versao_aceita('versao-inventada-pos-voo'), false)
                                           as aceita$q$, false, true, '')))[1]::text = 'false'
                    end, false) as versoes_aceitas,
           -- a expressão de cada CHECK como o banco a escreve, sem public./private. (dependem do
           -- search_path de quem roda): um CHECK homônimo mais frouxo não conta
           (select count(*) from pg_constraint
             where contype = 'c' and convalidated
               and (conrelid, conname, regexp_replace(pg_get_constraintdef(oid), 'public\.|private\.', '', 'g')) in (
                 (to_regclass('public.atendidos_da_ficha'), 'atendidos_da_ficha_apelido_valido',
                  'CHECK (brizu_apelido_valido(apelido))'),
                 (to_regclass('public.appointments'), 'appointments_atendido_nome_valido',
                  'CHECK (((atendido_nome IS NULL) OR brizu_apelido_valido(atendido_nome)))'),
                 (to_regclass('public.appointments'), 'appointments_atendido_com_nome',
                  'CHECK (((atendido_id IS NULL) OR (atendido_nome IS NOT NULL)))'),
                 (to_regclass('public.appointments'), 'appointments_atendido_declaracao_coerente',
                  'CHECK ((((atendido_declaracao_em IS NULL) = (atendido_declaracao_versao IS NULL)) AND ((atendido_declaracao_em IS NULL) OR (atendido_nome IS NOT NULL))))'))) as checks,
           -- 'O' (sempre) ou 'A' (sempre, até em réplica); 'R' só dispara em réplica
           (select count(*) from pg_trigger
             where not tgisinternal and tgenabled in ('O', 'A')
               -- o nome, a função (tgfoid) e a definição inteira (evento, momento, colunas, WHEN), como o
               -- banco a escreve e sem public./private.: um gatilho homônimo diferente não conta
               and regexp_replace(pg_get_triggerdef(oid), 'public\.|private\.', '', 'g') in (
                 'CREATE TRIGGER brizu_atendido_confere BEFORE INSERT OR UPDATE ON atendidos_da_ficha'
                   || ' FOR EACH ROW EXECUTE FUNCTION brizu_atendido_confere()',
                 'CREATE TRIGGER brizu_atendido_da_mesma_ficha BEFORE INSERT OR UPDATE OF atendido_id,'
                   || ' atendido_nome, client_id, shop_id ON appointments FOR EACH ROW EXECUTE FUNCTION'
                   || ' brizu_atendido_da_mesma_ficha()',
                 'CREATE TRIGGER brizu_atendidos_da_ficha_anonimizada AFTER UPDATE OF anonimizada_em ON clients'
                   || ' FOR EACH ROW WHEN (((old.anonimizada_em IS NULL) AND (new.anonimizada_em IS NOT NULL)))'
                   || ' EXECUTE FUNCTION brizu_atendidos_da_ficha_anonimizada()')
               and (tgrelid, tgname, tgfoid) in (
                 (to_regclass('public.atendidos_da_ficha'), 'brizu_atendido_confere',
                  to_regprocedure('private.brizu_atendido_confere()')),
                 (to_regclass('public.appointments'), 'brizu_atendido_da_mesma_ficha',
                  to_regprocedure('private.brizu_atendido_da_mesma_ficha()')),
                 (to_regclass('public.clients'), 'brizu_atendidos_da_ficha_anonimizada',
                  to_regprocedure('private.brizu_atendidos_da_ficha_anonimizada()')))) as gatilhos
  ) passo73;

-- 56) TRAVA: valor a confirmar (20261124003200, roteiro item 1.56). Dá ERRO se o gatilho que segura a conclusão
--    sem valor final faltar ou estiver desligado, ou se a sessão puder gravar direto em appointments (pularia a
--    confirmação). Tudo certo = uma linha "ok".
select case
         when gatilho and not grava
           then 'ok: sem valor final o atendimento não conclui'
         else ('BLOQUEADOR valor a confirmar: gatilho_ligado=' || gatilho || ', sessao_grava_em_appointments=' || grava)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger
                    where tgrelid = 'public.appointments'::regclass and tgname = 'brizu_preco_a_confirmar'
                      and not tgisinternal and tgenabled in ('O', 'A')) as gatilho,
           has_any_column_privilege('authenticated', 'public.appointments', 'UPDATE')
             or has_any_column_privilege('anon', 'public.appointments', 'UPDATE') as grava
  ) passo56;

-- 74) TRAVA: conversas só da equipe de atendimento e avisos da plataforma sem escrita do navegador (20261124003360). Dá ERRO se
--     a política de conversa ou de aviso não for exatamente a de leitura esperada (uma só, sem OR, true nem is_shop_member), se a
--     RLS estiver desligada, ou se o navegador puder escrever (ou anon tiver qualquer privilégio).
select case
         when tabelas = 3 and sem_rls = 0 and politicas_erradas = 0 and privilegios_errados = 0
           then 'ok: conversas só da equipe de atendimento e avisos sem escrita pelo navegador'
         else ('BLOQUEADOR conversas/avisos: tabelas=' || tabelas || ' (esperadas 3), sem_rls=' || sem_rls
               || ', politicas_erradas=' || politicas_erradas || ', privilegios_errados=' || privilegios_errados)::int::text
       end as resultado
  from (
    select count(*) as tabelas,
           count(*) filter (where not c.relrowsecurity) as sem_rls,
           count(*) filter (
             where (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.policyname <> 'brizu_no_suporte') <> 1
                or exists (select 1 from pg_policies p
                            where p.schemaname = 'public' and p.tablename = c.relname and p.policyname <> 'brizu_no_suporte'
                              and (p.cmd <> 'SELECT' or p.roles <> array['authenticated']::name[] or p.qual is null
                                   or p.qual ~* 'is_shop_member|\m(or|true)\M'
                                   or p.qual !~* (case when c.relname = 'platform_notifications' then 'super_admin' else 'is_shop_staff' end)))
           ) as politicas_erradas,
           count(*) filter (
             where has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE, REFERENCES')
                or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
                or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE, TRIGGER')
                or not has_any_column_privilege('authenticated', c.oid, 'SELECT')) as privilegios_errados
      from pg_class c
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
       and c.relname in ('whatsapp_conversations', 'whatsapp_messages', 'platform_notifications')
  ) passo74;

-- 74b) TRAVA: o bucket da mídia do WhatsApp é privado e nenhuma política de storage o abre (lido só pelo servidor)
select case
         when midia_aberta = 0 and bucket_privado = 1 then 'ok: mídia do WhatsApp sem acesso pelo navegador'
         else ('BLOQUEADOR mídia do WhatsApp: politicas_de_midia=' || midia_aberta
               || ' bucket_privado=' || bucket_privado)::int::text
       end as resultado
  from (
    select (select count(*) from pg_policies s
             where s.schemaname = 'storage' and s.tablename = 'objects'
               and (coalesce(s.qual, '') || coalesce(s.with_check, '')) like '%whatsapp-media%') as midia_aberta,
           (select count(*) from storage.buckets b where b.id = 'whatsapp-media' and not b.public) as bucket_privado
  ) passo74b;

-- 127) TRAVA: o aviso de "pediu atendente" não guarda dado do cliente e a fila da Sofia encerrada não guarda texto (20261124003361)
select case
         when avisos = 0 and fila = 0 and gatilho = 1 then 'ok: avisos e fila sem dado de cliente'
         else ('BLOQUEADOR cópias de dado de cliente: avisos=' || avisos || ' fila=' || fila || ' gatilho=' || gatilho)::int::text
       end as resultado
  from (
    select (select count(*) from public.platform_notifications n
             where n.kind = 'whatsapp.human_handoff' and n.metadata - 'conversation_id' <> '{}'::jsonb) as avisos,
           (select count(*) from public.sofia_dispatch_outbox o
             where o.status in ('succeeded', 'dead') and o.payload ? 'confirmacao_pendente') as fila,
           (select count(*) from pg_trigger g
             where g.tgrelid = 'public.sofia_dispatch_outbox'::regclass
               and g.tgname = 'trg_sofia_fila_encerrada_sem_texto' and g.tgenabled <> 'D') as gatilho
  ) passo127;

-- 80) TRAVA: papéis de conta mudados pela plataforma (20261124003380). Dá ERRO se a função não existir, se o navegador
--    (anon, authenticated) puder executá-la ou se o servidor não puder.
select case
         when f is not null and not anonimo and not logado and servidor
           then 'ok: só o servidor muda papéis de conta pela plataforma'
         else ('BLOQUEADOR papéis pela plataforma: existe=' || (f is not null) || ', anon=' || coalesce(anonimo::text, '-')
               || ', authenticated=' || coalesce(logado::text, '-') || ', service_role=' || coalesce(servidor::text, '-'))::int::text
       end as resultado
  from (
    select f, has_function_privilege('anon', f, 'EXECUTE') as anonimo,
           has_function_privilege('authenticated', f, 'EXECUTE') as logado,
           has_function_privilege('service_role', f, 'EXECUTE') as servidor
      from (select to_regprocedure('public.brizu_plataforma_mudar_papeis(uuid,uuid,text,text[],text,text,text,text)')::oid as f) alvo
  ) passo80;

-- 81) TRAVA: conta bloqueada ou excluída não usa o token que já tinha (20261124003381). Dá ERRO se a função vigente não
--    ler o bloqueio e a exclusão, se deixar de ser SECURITY DEFINER ou se algum dos três papéis da API não puder executá-la
--    (sem permissão, toda chamada logada pararia).
select case
         when le_bloqueio and definer and papeis then 'ok: conta bloqueada ou excluída não usa o token que já tinha'
         else ('BLOQUEADOR sessão de conta bloqueada: lê_bloqueio=' || coalesce(le_bloqueio::text, '-') || ', definer='
               || coalesce(definer::text, '-') || ', papéis=' || coalesce(papeis::text, '-'))::int::text
       end as resultado
  from (
    select p.prosrc like '%AND (u.banned_until IS NULL OR u.banned_until <= now())%'
             and p.prosrc like '%AND u.deleted_at IS NULL%' as le_bloqueio, p.prosecdef as definer,
           has_function_privilege('anon', f, 'EXECUTE') and has_function_privilege('authenticated', f, 'EXECUTE')
             and has_function_privilege('service_role', f, 'EXECUTE') as papeis
      from (select to_regprocedure('public.brizu_sessao_viva()')::oid as f) alvo
      left join pg_proc p on p.oid = f
  ) passo81;

-- 85) TRAVA: trocar para a Meta aceita o token cifrado e exige a posse do número (20261124003385). Dá ERRO se a função voltou ao
--     corpo antigo (a troca pela tela falha sempre) ou se a permissão mudou.
select case
         when corpo and definidora and not anonimo and autenticado and servidor
           then 'ok: a troca para a Meta usa o token cifrado e exige a posse do número'
         else ('BLOQUEADOR troca para a Meta: corpo=' || corpo || ', definer=' || definidora || ', anon=' || anonimo
               || ', authenticated=' || autenticado || ', service_role=' || servidor)::int::text
       end as resultado
  from (
    select p.prosrc like '%phone_ownership_verified_at%credentials_enc%' as corpo,
           p.prosecdef as definidora,
           has_function_privilege('anon', p.oid, 'EXECUTE') as anonimo,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as autenticado,
           has_function_privilege('service_role', p.oid, 'EXECUTE') as servidor
      from pg_proc p
     where p.oid = 'public.switch_whatsapp_provider(uuid,text)'::regprocedure
  ) passo85;

-- 86) TRAVA: o teto da resposta do WhatsApp vale na função e a credencial das integrações não sai pela API (20261124003386). Dá ERRO se
--     a função voltou ao corpo sem teto ou se o navegador lê credentials_enc, secret_refs ou config.
select case
         when teto and not cifrada and not segredo and not antigo and situacao and servidor
           then 'ok: teto da resposta na função e credencial fora da API'
         else ('BLOQUEADOR teto e credencial: teto=' || teto || ', credentials_enc=' || cifrada || ', secret_refs=' || segredo || ', config=' || antigo
               || ', last_status=' || situacao || ', service_role=' || servidor)::int::text
       end as resultado
  from (
    select p.prosrc like '%wa:fila:conta:%wa:fila:loja:%' as teto,
           has_column_privilege('authenticated', 'public.integration_providers', 'credentials_enc', 'SELECT') as cifrada,
           has_column_privilege('authenticated', 'public.integration_providers', 'secret_refs', 'SELECT') as segredo,
           has_column_privilege('authenticated', 'public.integration_providers', 'config', 'SELECT') as antigo,
           has_column_privilege('authenticated', 'public.integration_providers', 'last_status', 'SELECT') as situacao,
           has_column_privilege('service_role', 'public.integration_providers', 'credentials_enc', 'SELECT') as servidor
      from pg_proc p
     where p.oid = 'public.enqueue_whatsapp_reply(uuid,uuid,text,uuid)'::regprocedure
  ) passo86;

-- 87) TRAVA: logo e capa só do próprio estabelecimento (20261124003387). Dá ERRO se o gatilho falta ou está desligado.
select case
         when ligado then 'ok: logo e capa só da pasta do próprio estabelecimento'
         else ('BLOQUEADOR logo e capa: gatilho=' || ligado)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger
                    where tgrelid = 'public.shops'::regclass and tgname = 'brizu_logo_e_capa_da_propria_loja' and tgenabled = 'O') as ligado
  ) passo87;

-- 88) TRAVA: a gerente desativa e reativa profissional só pela função (20261124003388). Dá ERRO se a função falta, se a permissão
--     mudou ou se a gerente ganhou escrita direta em professionals.
select case
         when existe and not anonimo and not servidor and autenticado and not escrita_direta
           then 'ok: a gerente ativa e desativa profissional só pela função'
         else ('BLOQUEADOR ativar profissional: existe=' || existe || ', anon=' || anonimo || ', service_role=' || servidor
               || ', authenticated=' || autenticado || ', escrita_direta=' || escrita_direta)::int::text
       end as resultado
  from (
    select f.oid is not null as existe,
           coalesce(has_function_privilege('anon', f.oid, 'EXECUTE'), false) as anonimo,
           coalesce(has_function_privilege('service_role', f.oid, 'EXECUTE'), false) as servidor,
           coalesce(has_function_privilege('authenticated', f.oid, 'EXECUTE'), false) as autenticado,
           exists (select 1 from pg_policies
                    where schemaname = 'public' and tablename = 'professionals' and permissive = 'PERMISSIVE' and cmd <> 'SELECT'
                      and coalesce(qual, '') || coalesce(with_check, '') like '%is_shop_manager%') as escrita_direta
      from (select to_regprocedure('public.brizu_ativar_profissional(uuid,uuid,boolean)')::oid as oid) f
  ) passo88;

-- 96) TRAVA: telefone fora das listas públicas (20261124003352). Dá ERRO se uma das visões públicas ainda traz telefone
--     (na definição ou nos dados), se a chave pública ou uma conta pode chamar a função do telefone ou se o servidor não
--     pode. Tudo certo = uma linha "ok". Que o app novo a usa se vê na tela: a página de um estabelecimento reivindicado
--     mostra o telefone.
select case
         when not lista and not api and servidor then 'ok: telefone fora das listas, função só do servidor'
         else ('BLOQUEADOR telefone: lista=' || lista || ' api_chama=' || api || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select (exists (select 1 from public.barber_catalog_profiles_scoped where phone is not null)
             or exists (select 1 from public.marketplace_shops where phone is not null)
             or exists (select 1 from (values ('barber_catalog_profiles_scoped'), ('marketplace_shops')) v(nome)
                         where coalesce(pg_get_viewdef(to_regclass('dz23_public_projection.' || v.nome)), '') !~ 'NULL::text AS phone\M'))
             as lista,
           (has_function_privilege('anon', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE')
             or has_function_privilege('authenticated', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE')) as api,
           has_function_privilege('service_role', 'public.brizu_telefone_da_vitrine(uuid)', 'EXECUTE') as servidor
  ) passo96;

-- 14) TRAVA: suspensão, ocultação e concessão só pelo servidor (20261124003333). Dá ERRO e mostra o que a API ainda
--     alcança, ou o gatilho da vitrine que falta. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: suspensão, ocultação e concessão só pelo servidor'
            else ('BLOQUEADOR suspensão e concessão: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'subscription_overrides para ' || r.papel as que
          from unnest(array['anon', 'authenticated']) as r(papel)
         where has_any_column_privilege(r.papel, 'public.subscription_overrides', 'SELECT, INSERT, UPDATE')
            or has_table_privilege(r.papel, 'public.subscription_overrides', 'DELETE, TRUNCATE')
        union all
        select c.coluna || ' para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel), unnest(array['suspensa_em', 'oculta_em']) as c(coluna)
         where has_column_privilege(r.papel, 'public.shops', c.coluna, 'UPDATE')
        union all
        select f.assinatura || ' para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel),
               unnest(array['public.brizu_tirar_do_ar(uuid, text, text)', 'public.brizu_devolver_ao_ar(uuid, text)',
                            'public.brizu_revogar_override(uuid, text, uuid, text[], text, text, text, text, text)'])
                 as f(assinatura)
         where has_function_privilege(r.papel, f.assinatura, 'EXECUTE')
        union all
        select 'falta o gatilho ' || g.nome
          from unnest(array['zz_vitrine_da_dona', 'zz_vitrine_fora_do_ar']) as g(nome)
         where not exists (select 1 from pg_trigger t
                            where t.tgrelid = 'public.shops'::regclass and t.tgname = g.nome and t.tgenabled = 'O')
      ) o
  ) passo14;

-- 105) TRAVA: o limite de profissionais vale em todo caminho (20261124003335). Dá ERRO e mostra o gatilho que falta, a
--      função aberta à API ou o plano vendido sem limite cadastrado. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: o limite de profissionais vale em todo caminho'
            else ('BLOQUEADOR limite de profissionais: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'falta o gatilho ' || g.nome as que
          from unnest(array['teto_de_profissionais_ao_cadastrar', 'teto_de_profissionais_ao_ativar']) as g(nome)
         where not exists (select 1 from pg_trigger t
                            where t.tgrelid = 'public.professionals'::regclass and t.tgname = g.nome and t.tgenabled = 'O')
        union all
        select 'brizu_uso_das_licencas para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel)
         where has_function_privilege(r.papel, 'public.brizu_uso_das_licencas(timestamptz)', 'EXECUTE')
        union all
        select 'sem limite cadastrado: ' || v.ramo || '/' || p.plano
          from unnest(array['BARBER', 'BEAUTY']) as v(ramo),
               unnest(array['starter', 'pro', 'premium', 'enterprise']) as p(plano)
         where not exists (select 1 from public.plan_entitlements e
                            where e.vertical = v.ramo and e.tier = p.plano and e.feature = 'profissionais_limite'
                              and e.included)
      ) o
  ) passo105;

-- 83) TRAVA: confirmação no WhatsApp pelo programa (20261124003350). Dá ERRO se a chave pública ou uma conta pode chamar
--     as funções da proposta, se alguém da API tem qualquer acesso à tabela, se o servidor não pode chamá-las, ou se falta um dos dois gatilhos que
--     derrubam a proposta quando a equipe assume a conversa ou a Sofia é desligada. Tudo certo = uma linha "ok".
select case
         when not api and servidor and gatilhos = 2 then 'ok: a Sofia só age no WhatsApp depois do "sim"'
         else ('BLOQUEADOR confirmação no WhatsApp: api=' || api || ' servidor=' || servidor
               || ' gatilhos=' || gatilhos)::int::text
       end as resultado
  from (
    select (bool_or(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE'))
             or bool_or(has_table_privilege(papel, 'private.sofia_propostas_whatsapp',
                                            'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'))) as api,
           bool_and(has_function_privilege('service_role', f, 'EXECUTE')) as servidor,
           (select count(distinct tgrelid) from pg_trigger
             where tgname = 'brizu_sofia_proposta_cai' and tgenabled in ('O', 'A')
               and tgrelid in ('public.whatsapp_conversations'::regclass, 'public.shops'::regclass)) as gatilhos
      from unnest(array['public.brizu_sofia_proposta_emitir(uuid,uuid,uuid,jsonb)',
                        'public.brizu_sofia_proposta_enviada(uuid,text[])',
                        'public.brizu_sofia_proposta_consumir(uuid,uuid,uuid,uuid[],uuid[])',
                        'public.brizu_sofia_proposta_agir(uuid,uuid,uuid,integer)',
                        'public.brizu_sofia_proposta_reservar(uuid,uuid,uuid,integer,uuid,text,text)']) f,
           unnest(array['anon', 'authenticated', 'service_role']) papel
  ) passo83;

-- 114) TRAVA: o servidor confere o arquivo da mídia (20261124003353). Dá ERRO se o servidor não lê as cinco colunas da
--      comparação (sem elas, imagem, vídeo e documento do Atendimento não saem), se lê o resto do pedido ou se a chave
--      pública lê alguma. Tudo certo = uma linha "ok".
select case
         when le and not resto and not publica then 'ok: o servidor confere o nome e o tipo do arquivo'
         else ('BLOQUEADOR arquivo da mídia: le=' || le || ' resto=' || resto || ' publica=' || publica)::int::text
       end as resultado
  from (
    select count(*) filter (where conferida and has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT')) = 5 as le,
           bool_or(has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT')) filter (where not conferida) as resto,
           bool_or(has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')) as publica
      from pg_attribute a
     cross join lateral (select a.attname in ('id', 'shop_id', 'conversation_id', 'file_name', 'mime_type')) c(conferida)
     where a.attrelid = 'public.whatsapp_media_pedidos'::regclass and a.attnum > 0 and not a.attisdropped
  ) passo114;

-- 120) TRAVA: quem sai da equipe para de receber no Google (20261124003390). Dá ERRO se falta um dos dois gatilhos, se a fila
--      com as chaves é lida pela API ou se a rotina que escreve no Google está ligada sem existir quem apague os contatos
--      (a chave ficaria guardada para sempre). Tudo certo = uma linha "ok".
select case
         when gatilhos = 2 and not fila_aberta and not ligada_sem_contatos then 'ok: a saída da equipe corta o Google'
         else ('BLOQUEADOR saída da equipe: gatilhos=' || gatilhos || ' fila_aberta=' || fila_aberta
               || ' ligada_sem_contatos=' || ligada_sem_contatos)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger
             where tgrelid = 'public.professionals'::regclass and tgenabled = 'O'
               and tgname in ('zz_saida_corta_google', 'zz_exclusao_corta_google')) as gatilhos,
           (select bool_or(has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) r,
                   unnest(array['private.brizu_google_a_encerrar', 'private.brizu_google_contatos_a_apagar',
                                'private.brizu_google_eventos_a_limpar',
                                'private.brizu_apagar_em_terceiros']) t) as fila_aberta,
           exists (select 1 from private.brizu_apagar_em_terceiros where ligada)
             and not private.brizu_apaga_contatos_do_google() as ligada_sem_contatos
  ) passo120;

-- 121) TRAVA: o que foi apagado aqui entra na fila da Stripe e do Google (20261124003391). Dá ERRO se falta um dos quatro
--      gatilhos ou uma das três chaves gerais, ou se a fila é lida pela API. Tudo certo = uma linha "ok", que diz também
--      quais rotinas estão ligadas.
select case
         when gatilhos = 4 and chaves = 3 and not fila_aberta then 'ok: o que é apagado aqui vai para a fila de fora; ligadas: ' || ligadas
         else ('BLOQUEADOR apagar fora: gatilhos=' || gatilhos || ' chaves=' || chaves || ' fila_aberta=' || fila_aberta)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger
             where tgenabled = 'O'
               and (tgrelid, tgname) in (('public.lgpd_pedidos_titular'::regclass, 'zz_anonimizada_apaga_fora'),
                                         ('public.stripe_subscriptions'::regclass, 'zz_conta_excluida_apaga_fora'),
                                         ('private.brizu_google_a_encerrar'::regclass, 'corte_assume_os_eventos'),
                                         ('private.brizu_google_a_encerrar'::regclass, 'limpeza_solta_os_eventos'))) as gatilhos,
           (select bool_or(has_table_privilege(r, 'private.brizu_fora_a_apagar', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) r) as fila_aberta,
           (select count(*) from private.brizu_apagar_em_terceiros) as chaves,
           (select coalesce(string_agg(rotina, ', ' order by rotina), 'nenhuma')
              from private.brizu_apagar_em_terceiros where ligada) as ligadas
  ) passo121;

-- 122) TRAVA: pedido de quem não tem conta (20261124003392, roteiro item 1.122). Dá ERRO se a API executa uma das três rotinas, se
--      falta a trava que exige a conferência, se as origens novas não são aceitas, se apagar aceita pedido que não é
--      de exclusão ou se o código do login não se separa do daqui. Tudo certo = uma linha "ok".
select case
         when rotinas = 3 and abertas = 0 and travas = 3 and so_exclusao then 'ok: o pedido de quem não tem conta só é atendido depois da conferência'
         else ('BLOQUEADOR pedido sem conta: rotinas=' || rotinas || ' abertas=' || abertas || ' travas=' || travas || ' so_exclusao=' || so_exclusao)::int::text
       end as resultado
  from (
    select count(f) as rotinas,
           -- a trava inteira, logo antes da checagem da situação: a palavra solta num comentário não vale
           (select coalesce(bool_or(strpos(replace(p.prosrc, chr(13), ''), $trava$  IF (SELECT p.tipo FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id) IS DISTINCT FROM 'exclusao_na_loja' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_nao_e_de_exclusao';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL$trava$) > 0), false) from pg_proc p
             where p.oid = to_regprocedure('public.lgpd_anonimizar_ficha(uuid,uuid)')) as so_exclusao,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           (select count(*) from pg_constraint c
             where c.convalidated
               and ((c.conrelid, c.conname) in (('public.lgpd_pedidos_titular'::regclass, 'lgpd_pedidos_titular_conferencia_check'),
                                                ('public.wa_otp_codes'::regclass, 'wa_otp_codes_finalidade_check'))
                    -- esta já existia com menos origens: o nome sozinho não prova nada
                    or (c.conrelid = 'public.lgpd_pedidos_titular'::regclass and c.conname = 'lgpd_pedidos_titular_origem_check'
                        and pg_get_constraintdef(c.oid) like '%balcao%' and pg_get_constraintdef(c.oid) like '%telefone%'))) as travas
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.lgpd_registrar_pedido_no_balcao(uuid,uuid,text,text,text[])', 'public.lgpd_pedir_pelo_telefone(text,text,text,text[])',
                                'public.lgpd_registrar_conferencia(uuid,uuid,text)']) n) x
  ) passo122;

-- 75) TRAVA: ninguém entra na equipe sem aceitar, e fotos só da gestão (20261124003370, roteiro item 1.75). Dá ERRO se
--     a API ainda grava em shop_members ou enxerga convite, se sobrou papel global sem vínculo, ou se a gravação em
--     shop_photos e shop-assets ainda aceita a equipe inteira. Tudo certo = uma linha "ok".
select case
         when not grava_membro and not ve_convite and papeis_sobrando = 0 and fotos_abertas = 0 and dona_remove
           then 'ok: entrada na equipe só com aceite; fotos só da gestão'
         else ('BLOQUEADOR equipe: grava_membro=' || grava_membro || ' ve_convite=' || ve_convite || ' papeis_sobrando='
               || papeis_sobrando || ' fotos_abertas=' || fotos_abertas || ' dona_remove=' || dona_remove)::int::text
       end as resultado
  from (
    select has_any_column_privilege('anon', 'public.shop_members', 'INSERT, UPDATE')
             or has_any_column_privilege('authenticated', 'public.shop_members', 'INSERT, UPDATE') as grava_membro,
           has_any_column_privilege('anon', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
             or has_any_column_privilege('authenticated', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
             or has_table_privilege('authenticated', 'public.convites_de_equipe', 'DELETE') as ve_convite,
           (select count(*) from public.user_roles r
             where r.role::text in ('owner', 'admin', 'manager', 'reception')
               and not exists (select 1 from public.shop_members m
                                where m.user_id = r.user_id and m.role::text = r.role::text)
               and not (r.role::text = 'owner'
                        and exists (select 1 from public.shops s where s.owner_id = r.user_id))) as papeis_sobrando,
           (select count(*) from pg_policies
             where permissive = 'PERMISSIVE' and cmd <> 'SELECT' and concat(qual, with_check) like '%is_shop_member%'
               and ((schemaname = 'public' and tablename = 'shop_photos')
                 or (schemaname = 'storage' and tablename = 'objects'
                     and concat(qual, with_check) like '%shop-assets%'))) as fotos_abertas,
           has_table_privilege('authenticated', 'public.shop_members', 'DELETE') as dona_remove
  ) passo75;

-- 107) TRAVA: com o plano vencido, o que já existe é encerrado (20261124003389). Dá ERRO e mostra o que falta. Também prova
--      que suspenso ou bloqueado pela plataforma não entra na exceção, e que fechar comanda confere isso (20261124003458).
--      Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: o plano vencido encerra o que existe'
            else ('BLOQUEADOR plano vencido: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select f.nome || ' não usa a exceção' as que
          from unnest(array['public.brizu_mudar_status_atendimento', 'public.brizu_checkin_atendimento',
                            'public.brizu_mover_atendimento', 'private.brizu_remarcar_nucleo', 'public.dz23_cancel_comanda',
                            'public.brizu_confirmar_preco_do_atendimento',
                            'public.consume_package_session', 'private.brizu_agenda_exige_plano']) as f(nome)
         where (select p.prosrc from pg_proc p where p.oid = f.nome::regproc) !~ 'brizu_pode_encerrar|brizu_so_vencido'
        union all
        -- só brizu_pode_encerrar recusa o suspenso: aqui brizu_so_vencido não basta
        select 'dz23_close_comanda não confere a suspensão'
         where (select p.prosrc from pg_proc p where p.oid = 'public.dz23_close_comanda'::regproc)
               !~ 'IF private\.brizu_pode_encerrar\(_shop_id\) IS NOT TRUE'
        union all
        select 'falta o gatilho brizu_vencido_so_desativa'
         where not exists (select 1 from pg_trigger t where t.tgrelid = 'public.professionals'::regclass
                              and t.tgname = 'brizu_vencido_so_desativa' and t.tgenabled = 'O')
        union all
        select count(*) || ' suspenso(s) ou bloqueado(s) na exceção'
          from public.shops s
         where private.brizu_so_vencido(s.id)
           and (s.suspensa_em is not null
                or exists (select 1 from public.subscription_overrides v
                            where v.shop_id = s.id and v.active and v.action in ('cancel', 'block')
                              and (v.expires_at is null or v.expires_at > now())))
        having count(*) > 0
      ) o
  ) passo107;

-- 205) TRAVA: mais de uma forma na mesma comanda (20261124003465, roteiro item 1.205). Dá ERRO se falta uma função, se sobrou a
--      assinatura antiga, se anon chama, se a API lê uma das tabelas, ou se as partes de alguma comanda não somam o que ela recebeu
--      no local. Tudo certo = uma linha "ok".
select case when funcoes = 3 and assinaturas = 3 and tabelas_fechadas and nao_somam = 0 then 'ok: cada forma de pagamento conta no lugar certo'
            else ('BLOQUEADOR 003465: funcoes_certas=' || funcoes || ' (esperado 3), assinaturas=' || assinaturas || ' (esperado 3), tabelas_fechadas='
                  || tabelas_fechadas || ', nao_somam=' || nao_somam)::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.dz23_close_comanda(uuid,uuid,text,integer,text,uuid,integer,jsonb,jsonb)',
                                'public.brizu_corrigir_formas(uuid,jsonb)',
                                'public.brizu_devolver_no_balcao(uuid,integer,text,text,uuid,boolean)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('dz23_close_comanda', 'brizu_corrigir_formas', 'brizu_devolver_no_balcao')) as assinaturas,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass(q.tabela), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                   unnest(array['private.brizu_formas_da_comanda', 'private.brizu_correcoes_de_forma']) as q(tabela)) as tabelas_fechadas,
           (select count(*) from public.finance_entries f
             where f.kind = 'income' and f.payment_method = 'varias'
               and not exists (select 1 from private.brizu_formas_do_pacote p where p.receita_id = f.id) -- pacote: passo 236
               and f.amount_cents - f.pago_online_cents is distinct from
                   (select sum(p.valor_cents) from private.brizu_formas_da_comanda p where p.comanda_id = f.comanda_id)) as nao_somam
  ) passo205;

-- 224) TRAVA: gorjeta (20261124003483, roteiro item 1.224). Dá ERRO se falta uma função das telas, se anon ou o servidor chama
--      alguma, se a API lê a tabela, se a gaveta não conta a gorjeta, ou se alguma gorjeta apareceu como receita. Tudo certo =
--      uma linha "ok".
select case when funcoes = 6 and tabela_fechada and na_gaveta and no_livro = 0 then 'ok: a gorjeta é do profissional'
            else ('BLOQUEADOR 003483: funcoes_certas=' || funcoes || ' (esperado 6), tabela_fechada=' || tabela_fechada
                  || ', na_gaveta=' || na_gaveta || ', no_livro=' || no_livro)::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.brizu_gorjetas_da_loja(uuid)', 'public.brizu_entregar_gorjetas(uuid,uuid[],text)',
                                'public.brizu_desfazer_entrega_da_gorjeta(uuid)', 'public.brizu_devolver_gorjeta(uuid,text)',
                                'public.brizu_minhas_gorjetas(uuid)', 'public.brizu_gorjetas_do_caixa(uuid)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_gorjetas'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as tabela_fechada,
           coalesce((select p.prosrc ~ 'brizu_gorjetas_na_gaveta' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_esperado_do_caixa(uuid)')), false) as na_gaveta,
           (select count(*) from public.finance_entries f where f.description ~* 'gorjeta' and f.external_ref is not null) as no_livro
  ) passo224;

-- 285) TRAVA: o que falta para receber agendamento responde à gestão (20261124003546, roteiro item 1.285). Dá ERRO se a função
--      ainda exige a dona, ou se anon a executa. Tudo certo = uma linha "ok".
select case when gestao and fechada then 'ok: a gestão lê o que falta'
            else ('BLOQUEADOR 003546: gestao=' || gestao || ', fechada_para_anon=' || fechada)::int::text end as resultado
  from (select p.prosrc ~ 'is_shop_manager\(s\.id, _uid\)' as gestao,
               not has_function_privilege('anon', p.oid, 'EXECUTE') as fechada
          from pg_proc p where p.oid = 'public.barber_onboarding_readiness(uuid)'::regprocedure) passo285;

-- 236) TRAVA: pacote com mais de uma forma (20261124003494, roteiro item 1.236). Dá ERRO se a função da tela falta ou tem duas
--      versões, se anon ou o servidor a chama, se a API lê a tabela, se a gaveta não conta os pacotes, ou se as partes de alguma
--      venda não somam a receita. Tudo certo = uma linha "ok".
select case when funcao and versoes = 1 and tabela_fechada and na_gaveta and nao_somam = 0 then 'ok: cada forma do pacote conta no lugar certo'
            else ('BLOQUEADOR 003494: funcao=' || funcao || ', versoes=' || versoes || ' (esperado 1), tabela_fechada=' || tabela_fechada
                  || ', na_gaveta=' || na_gaveta || ', nao_somam=' || nao_somam)::int::text end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_vender_pacote(uuid,uuid,uuid,text,uuid,integer,jsonb)'), 'EXECUTE')
                    and not has_function_privilege('anon', to_regprocedure('public.brizu_vender_pacote(uuid,uuid,uuid,text,uuid,integer,jsonb)'), 'EXECUTE')
                    and not has_function_privilege('service_role', to_regprocedure('public.brizu_vender_pacote(uuid,uuid,uuid,text,uuid,integer,jsonb)'), 'EXECUTE'),
                    false) as funcao,
           (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'brizu_vender_pacote') as versoes,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass(q.tabela), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                   unnest(array['private.brizu_formas_do_pacote', 'private.brizu_correcoes_do_pacote']) as q(tabela)) as tabela_fechada,
           coalesce((select p.prosrc ~ 'brizu_pacotes_na_gaveta' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_esperado_do_caixa(uuid)')), false) as na_gaveta,
           (select count(*) from public.finance_entries f
             where f.kind = 'income' and f.payment_method = 'varias'
               and (f.client_package_id is not null or exists (select 1 from private.brizu_formas_do_pacote p where p.receita_id = f.id))
               and f.amount_cents is distinct from
                   (select sum(p.valor_cents) from private.brizu_formas_do_pacote p where p.receita_id = f.id)) as nao_somam
  ) passo236;

-- 249) TRAVA: as comissões e as gorjetas em "Baixar meus dados" (20261124003511, roteiro item 1.249). Dá ERRO se uma das duas falta
--      no arquivo do titular: uma migração que recrie a função inteira as tiraria sem aviso. Tudo certo = uma linha "ok".
select case when comissoes and gorjetas then 'ok: o profissional leva só as próprias comissões e gorjetas'
            else ('BLOQUEADOR 003511: comissoes=' || comissoes || ', gorjetas=' || gorjetas)::int::text end as resultado
  from (
    select p.prosrc ~ 'FROM public\.commissions AS k((?!SELECT).)*WHERE pr\.(user_id = _user_id|id IN \(SELECT private\.brizu_fichas_da_conta\(_user_id\)\))' as comissoes,
           p.prosrc ~ 'FROM private\.brizu_gorjetas AS g((?!SELECT).)*WHERE pr\.(user_id = _user_id|id IN \(SELECT private\.brizu_fichas_da_conta\(_user_id\)\))' as gorjetas
      from pg_proc p where p.oid = 'public.exportar_dados_do_titular(uuid, text, text)'::regprocedure
  ) t;

-- 258) TRAVA: devolver o valor de um pacote (20261124003519, roteiro item 1.258). Dá ERRO se a tela não alcança as duas funções, se
--      alguém além dela alcança, se a API lê a tabela, se desfazer não devolve o status do pacote, ou se há devolução de pacote de pé
--      com o pacote ainda valendo. Tudo certo = uma linha "ok".
select case when funcoes = 2 and fechada and desfaz and valendo = 0 then 'ok: devolver o pacote'
            else ('BLOQUEADOR 003519: funcoes=' || funcoes || ' (esperado 2), fechada=' || fechada || ', desfaz=' || desfaz
                  || ', valendo=' || valendo)::int::text end as resultado
  from (
    select (select count(*) from unnest(array['public.brizu_devolucoes_do_pacote(uuid)',
                                              'public.brizu_devolver_do_pacote(uuid,integer,text,text,uuid,boolean)']) as f(nome)
             where has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.nome), 'EXECUTE')) as funcoes,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_devolucoes_do_pacote'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as fechada,
           coalesce((select p.prosrc ~ 'status_antes' from pg_proc p where p.oid = to_regprocedure('public.brizu_desfazer_devolucao(uuid)')), false) as desfaz,
           (select count(*) from private.brizu_devolucoes_do_pacote x
              join private.brizu_devolucoes_de_balcao d on d.id = x.devolucao_id and d.desfeita_em is null
              join public.client_packages cp on cp.id = x.client_package_id and cp.status <> 'canceled') as valendo
  ) passo258;

-- 260) TRAVA: os dados de quem excluiu a conta (20261124003521, roteiro item 1.260). Dá ERRO se um gatilho falta, se alguém além do
--      banco alcança uma tabela à parte, ou se a conclusão não apaga os dados do profissional. Tudo certo = uma linha "ok".
select case when gatilhos = 3 and abertas = 0 and apaga
            then 'ok: guarda do nome ' || case when ligada then 'LIGADA (confira o prazo decidido)' else 'desligada, prazo por decidir' end
            else ('BLOQUEADOR 003521: gatilhos=' || gatilhos || ', tabelas abertas=' || abertas || ', apaga=' || apaga)::int::text end as resultado
  from (
    select (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O'
              and t.tgname in ('zz_lembrar_de_quem_era', 'brizu_quem_saiu_nao_recebe_horario', 'brizu_quem_saiu_nao_volta_na_ficha')) as gatilhos,
           (select count(*) from unnest(array['brizu_nomes_de_quem_saiu', 'brizu_guarda_do_nome', 'brizu_saidas_da_ficha',
                                              'brizu_cancelados_na_saida', 'brizu_avisos_de_saida']) as tabela
             cross join unnest(array['anon', 'authenticated', 'service_role']) as papel
             where has_table_privilege(papel, 'private.' || tabela, 'SELECT, INSERT, UPDATE, DELETE')) as abertas,
           (select p.prosrc ~ 'brizu_tirar_dados_do_profissional' from pg_proc p
             where p.oid = 'public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)'::regprocedure) as apaga,
           (select g.ligada from private.brizu_guarda_do_nome g) as ligada
  ) t;

-- 273) TRAVA: quem fez e quem já foi avisado (20261124003534 e 20261124003536, roteiro item 1.273). Dá ERRO se um dos três que criam
--      evento não anota a pessoa, se a API alcança as tabelas ou as funções, se soltar a reserva não devolve o aviso à fila, ou se o
--      registro ficou fora do descarte. Tudo certo = uma linha "ok".
select case when anotam = 3 and fechadas and servidor and solta and descarte then 'ok: avisos uma vez'
            else ('BLOQUEADOR 003536: anotam=' || anotam || ' (esperado 3), fechadas=' || fechadas || ', servidor=' || servidor
                  || ', solta=' || solta || ', descarte=' || descarte)::int::text end as resultado
  from (
    select (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc ~ 'brizu_anotar_autor'
              and p.proname in ('emit_appointment_event', 'book_appointment_admin_authorized', 'brizu_criar_recorrencia')) as anotam,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass(t.nome), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                   unnest(array['private.brizu_avisos_enviados', 'private.brizu_anuncios_a_equipe']) as t(nome)) as fechadas,
           (select bool_and(coalesce(has_function_privilege('service_role', to_regprocedure(f.nome), 'EXECUTE')
                             and not has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE')
                             and not has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE'), false))
              from unnest(array['public.brizu_anunciar_horario(uuid)', 'public.brizu_reservar_avisos(uuid,uuid[])',
                                'public.brizu_anotar_avisos(uuid,jsonb)']) as f(nome)) as servidor,
           coalesce((select p.prosrc ~ 'brizu_anuncios_a_equipe' from pg_proc p
                      where p.oid = to_regprocedure('public.brizu_soltar_reserva_sem_cobranca(uuid,uuid,uuid)')), false) as solta,
           coalesce((select p.prosrc ~ 'brizu_avisos_enviados' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_descartar_vencidos(integer)')), false) as descarte
  ) passo273;

-- 216) TRAVA: passar o turno do caixa (20261124003539, roteiro item 1.216). Dá ERRO se uma das quatro funções da tela falta ou está aberta
--      demais, se a prévia sem contagem voltou, se a API lê as contagens, se a recepção voltou a ler a diferença dos colegas, se a gaveta
--      esqueceu a diferença na passagem, ou se alguma função procura o caixa aberto sem passar por private.brizu_travar_caixa_aberto:
--      durante a troca, o dinheiro dela ficaria sem caixa. Tudo certo = uma linha "ok".
select case when funcoes = 4 and sem_previa and tabela_fechada and so_os_proprios and na_gaveta and busca_propria is null
            then 'ok: turno do caixa'
            else ('BLOQUEADOR 003539: funcoes_certas=' || funcoes || ' (esperado 4), sem_previa=' || sem_previa || ', tabela_fechada='
                  || tabela_fechada || ', so_os_proprios=' || so_os_proprios || ', na_gaveta=' || na_gaveta
                  || ', busca_propria=' || coalesce(busca_propria, 'nenhuma'))::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.brizu_contar_caixa(uuid,integer)', 'public.brizu_passar_o_caixa(uuid,integer,uuid,text)',
                                'public.brizu_conferir_o_caixa(uuid,integer)', 'public.brizu_turnos_do_caixa(uuid)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           to_regprocedure('public.brizu_previa_do_caixa(uuid)') is null as sem_previa,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_contagens_do_caixa'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as tabela_fechada,
           (select count(*) = 1 and bool_and(pg_get_expr(p.polqual, p.polrelid) ~ 'is_shop_manager')
              from pg_policy p where p.polrelid = 'public.cash_register_sessions'::regclass and p.polpermissive and p.polcmd in ('r', '*')) as so_os_proprios,
           coalesce((select p.prosrc ~ 'brizu_diferenca_na_passagem' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_esperado_do_caixa(uuid)')), false) as na_gaveta,
           (select string_agg(p.oid::regprocedure::text, ', ')
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname in ('public', 'private')
               and p.oid is distinct from to_regprocedure('private.brizu_travar_caixa_aberto(uuid)')
               and p.prosrc ~ 'cash_register_sessions[^;]*status = ''open''[^;]*FOR UPDATE'
               -- corrigir a forma do pacote exige, de propósito, um caixa que já estava aberto na hora da venda
               and p.prosrc !~ 'cash_register_sessions[^;]*status = ''open'' AND s\.opened_at <= [^;]*FOR UPDATE') as busca_propria
  ) passo216;

-- 289) TRAVA: cancelar a saída de 7 dias sem o código do e-mail só vale uma vez (20261124003552, roteiro item 1.289). Dá ERRO se o
--      cancelamento não fica gravado, se o pedido seguinte não o lê, ou se a API alcança as tabelas. Tudo certo = uma linha "ok".
select case when grava and le and abertas = 0 then 'ok: a saída não se cancela para sempre sem o e-mail'
            else ('BLOQUEADOR 003552: grava=' || grava || ', le=' || le || ', abertas=' || abertas)::int::text end as resultado
  from (
    select coalesce(pg_get_functiondef(to_regprocedure('public.brizu_cancelar_saida_do_segundo_fator(uuid,boolean)'))
             ~ '\n  IF _provou_email IS NOT TRUE THEN\n    INSERT INTO private\.brizu_saidas_canceladas_sem_codigo ', false) as grava,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_pedir_saida_do_segundo_fator(uuid,uuid)'))
             ~ '\n      OR EXISTS \(SELECT 1 FROM private\.brizu_saidas_canceladas_sem_codigo c WHERE c\.user_id = _user_id\)', false) as le,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                                 unnest(array['private.brizu_saidas_canceladas_sem_codigo', 'private.brizu_saidas_do_segundo_fator']) as t(nome)
             where has_table_privilege(r.papel, to_regclass(t.nome), 'SELECT, INSERT, UPDATE, DELETE') is not false) as abertas
  ) passo289;

-- 286) TRAVA: começar uma conta nova num número que já tinha conta (20261124003565, roteiro item 1.286). Dá ERRO se a API alcança a
--      função ou as tabelas, se a conta antiga ainda vê o horário que foi junto, se a prova do telefone não termina a troca, ou se a
--      marcação ainda cai na ficha de quem usava o número. Tudo certo = uma linha "ok".
select case when fechada and abertas = 0 and separa and termina and marca = 4 then 'ok: a conta nova começa vazia e marca horário'
            else ('BLOQUEADOR 003565: fechada=' || fechada || ', abertas=' || abertas || ', separa=' || separa || ', termina=' || termina
                  || ', marca=' || marca)::int::text end as resultado
  from (
    select coalesce(has_function_privilege('service_role', f.oid, 'EXECUTE') and not has_function_privilege('authenticated', f.oid, 'EXECUTE')
                    and not has_function_privilege('anon', f.oid, 'EXECUTE'), false) as fechada,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                                 unnest(array['private.brizu_mudancas_de_conta', 'private.brizu_contas_separadas']) as t(nome)
             where has_table_privilege(r.papel, to_regclass(t.nome), 'SELECT, INSERT, UPDATE, DELETE') is not false) as abertas,
           coalesce(pg_get_functiondef(to_regprocedure('public.eh_agendamento_do_usuario(uuid,uuid)'))
             like '%AND NOT private.brizu_marcado_por_quem_saiu(_agendado_por)%', false) as separa,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_confirmar_telefone_whatsapp(uuid,text)'))
             like '%PERFORM private.brizu_levar_para_a_conta_nova(_user_id, _fone);%', false) as termina,
           (select count(*) from regexp_matches(pg_get_functiondef(to_regprocedure(
              'public.book_appointment_guest(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,text,text,text,text)')),
              '(ALL|ANY) \(_do_anterior\)|unnest\(_do_anterior\)|_guest_name, _do_anterior\)', 'g')) as marca
      from (select to_regprocedure('public.brizu_comecar_conta_nova(uuid,uuid,text)') as oid) f
  ) passo286;

-- 297) TRAVA: concluir sem cobrança (20261124003560, roteiro item 1.297). Dá ERRO se a API alcança a rotina que diz quem cobre, se o
--      fechamento ou a comanda deixaram de usá-la, se o quadro de formas voltou a contar a comanda sem cobrança, ou se há comanda
--      do clube ou do pacote com valor ou com receita. Tudo certo = uma linha "ok".
select case when interna and usam = 2 and fora_do_quadro and com_dinheiro = 0
            then 'ok: concluir sem cobrança'
            else ('BLOQUEADOR 003560: interna=' || interna || ', usam=' || usam || ' (esperado 2), fora_do_quadro=' || fora_do_quadro
                  || ', com_dinheiro=' || com_dinheiro)::int::text end as resultado
  from (
    select (select bool_and(coalesce(not has_function_privilege(r.papel, to_regprocedure('private.brizu_quem_cobre(uuid)'), 'EXECUTE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as interna,
           (select count(*) from pg_proc p
             where p.oid in (to_regprocedure('public.dz23_close_comanda(uuid,uuid,text,integer,text,uuid,integer,jsonb,jsonb)'),
                             to_regprocedure('public.brizu_devolucoes_da_comanda(uuid)'))
               and p.prosrc ~ 'brizu_quem_cobre') as usam,
           -- os dois filtros: o do quadro e o da contagem do ticket médio
           coalesce((select p.prosrc ~ 'c\.payment_method, ''''\) NOT IN \(''clube'', ''pacote''\)'
                        and p.prosrc ~ 'n\.payment_method, ''''\) NOT IN \(''clube'', ''pacote''\)' from pg_proc p
                      where p.oid = to_regprocedure('public.brizu_financeiro_pagamentos(uuid,timestamptz,timestamptz)')), false) as fora_do_quadro,
           (select count(*) from public.comandas c
             where c.payment_method in ('clube', 'pacote')
               and (c.total_cents <> 0 or exists (select 1 from public.finance_entries f where f.comanda_id = c.id))) as com_dinheiro
  ) passo297;

-- 292) TRAVA: lançar, corrigir e cancelar (20261124003556, roteiro item 1.292). Dá ERRO se falta uma rotina, se alguém fora da conta
--      logada a chama, se a API alcança as de dentro do banco, ou se um lançamento e a retirada ligada a ele têm valores ou
--      estabelecimentos diferentes. Tudo certo = uma linha "ok".
select case when abertas = 5 and internas = 0 and soltas = 0
            then 'ok: lançar, corrigir e cancelar'
            else ('BLOQUEADOR 003556: abertas=' || abertas || ' (esperado 5), internas=' || internas || ', soltas=' || soltas)::int::text end as resultado
  from (
    select (select count(*) from unnest(array['public.brizu_lancar(uuid,text,integer,date,text,uuid,text,boolean,uuid)', 'public.brizu_despesa_do_caixa(uuid,integer,text,uuid)',
                    'public.brizu_corrigir_lancamento(uuid,integer,date,text,uuid,text,text)', 'public.brizu_cancelar_lancamento(uuid,text)',
                    'public.brizu_lancamentos_mudados(uuid,timestamptz,uuid)']) as r(rotina)
             where has_function_privilege('authenticated', to_regprocedure(r.rotina), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(r.rotina), 'EXECUTE')) as abertas,
           (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join unnest(array['anon', 'authenticated', 'service_role']) as q(papel)
             where n.nspname = 'private' and p.proname in ('brizu_gravar_lancamento', 'brizu_mudar_lancamento', 'brizu_lancamento_recusado')
               and has_function_privilege(q.papel, p.oid, 'EXECUTE')) as internas,
           (select count(*) from public.cash_movements m join public.finance_entries f on f.id = m.lancamento_id
             where (m.amount_cents, m.shop_id, m.kind) is distinct from (f.amount_cents, f.shop_id, case f.kind when 'expense' then 'sangria' else 'suprimento' end)) as soltas
  ) passo292;

-- 259) TRAVA: quadro com pacote e clube (20261124003520, roteiro item 1.259). Dá ERRO se o quadro deixou de somar o pacote ou o clube, se
--      perdeu o devolvido, ou se alguém fora da conta logada o lê. Tudo certo = uma linha "ok".
select case when p.prosrc ~ 'clube_periodo_id' and p.prosrc ~ 'client_package_id' and p.prosrc ~ 'devolvido_cents'
              and not has_function_privilege('anon', p.oid, 'EXECUTE')
            then 'ok: quadro com pacote e clube' else ('BLOQUEADOR 003520: ' || p.proname || ' não é a esperada')::int::text end as resultado
  from pg_proc p where p.oid = 'public.brizu_financeiro_pagamentos(uuid,timestamptz,timestamptz)'::regprocedure;
-- 295) TRAVA: quem fez o serviço da comanda (20261124003558, roteiro item 1.295). Dá ERRO se falta o índice que impede duas comissões do mesmo
--      serviço, se fechar a comanda não cria as comissões ou cria duas vezes, se quem está logado não executa uma das três rotinas, se
--      visitante ou servidor executa, ou se a API alcança uma das de dentro. Tudo certo = "ok".
select case
         when indice and fechamento = 1 and logada = 3 and outros = 0 and dentro = 0 then 'ok: quem fez o serviço da comanda'
         else ('BLOQUEADOR 003558: indice=' || indice || ' fechamento=' || fechamento || ' logada=' || logada || ' outros=' || outros
               || ' dentro=' || dentro)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                    where i.indrelid = 'public.commissions'::regclass and i.indisunique and i.indisvalid and i.indnatts = 1
                      and i.indpred is null and a.attname = 'comanda_item_id') as indice,
           (select coalesce(sum(regexp_count(p.prosrc, 'PERFORM private\.brizu_comissoes_da_comanda\(')), 0) from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.proname = 'dz23_close_comanda') as fechamento,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) papel,
                   unnest(array['private.brizu_criar_comissao_do_item(uuid,uuid)', 'private.brizu_comissoes_da_comanda(uuid)',
                                'private.brizu_servicos_sem_dono(uuid,uuid)', 'private.brizu_faz_servico_aqui(uuid,uuid)',
                                'private.brizu_devolvido_da_comissao_do_item(uuid,uuid)']) d
             where has_function_privilege(papel, d, 'EXECUTE')) as dentro
      from unnest(array['public.brizu_marcar_quem_fez(uuid,uuid)', 'public.brizu_servicos_sem_quem_fez(uuid)',
                        'public.brizu_dizer_quem_fez(uuid,uuid)']) r
  ) passo295;

-- 280) TRAVA: adiantamento do profissional (20261124003547, roteiro item 1.280). Dá ERRO se uma das seis funções das telas falta ou está aberta
--      demais (a de pagar é do passo 291), se a API lê uma das tabelas, se a gaveta não conta os adiantamentos, se a pessoa não os leva nos dados dela, se o nome não sai com a
--      conta, ou se alguém teve mais baixa do que adiantamento. Tudo certo = uma linha "ok".
select case when funcoes = 6 and tabelas_fechadas and na_gaveta and exporta and apaga and negativos = 0 then 'ok: adiantamento do profissional'
            else ('BLOQUEADOR 003547: funcoes_certas=' || funcoes || ' (esperado 6), tabelas_fechadas=' || tabelas_fechadas || ', na_gaveta='
                  || na_gaveta || ', exporta=' || exporta || ', apaga=' || apaga || ', negativos=' || negativos)::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.brizu_dar_adiantamento(uuid,uuid,integer,text,uuid)', 'public.brizu_cancelar_adiantamento(uuid,text)',
                                'public.brizu_adiantamentos_da_equipe(uuid)', 'public.brizu_meus_adiantamentos(uuid)', 'public.brizu_adiantamentos_no_caixa(uuid)',
                                'public.brizu_encerrar_adiantamento(uuid,uuid,text,bigint,bigint,text,text)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass(t.nome), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel),
                   unnest(array['private.brizu_adiantamentos', 'private.brizu_baixas_de_adiantamento']) as t(nome)) as tabelas_fechadas,
           coalesce((select p.prosrc ~ 'brizu_adiantamentos_na_gaveta' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_esperado_do_caixa(uuid)')), false) as na_gaveta,
           coalesce((select p.prosrc ~ 'brizu_adiantamentos' from pg_proc p
                      where p.oid = to_regprocedure('public.exportar_dados_do_titular(uuid,text,text)')), false) as exporta,
           coalesce((select p.prosrc ~ 'brizu_adiantamentos' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_tirar_dados_do_profissional(uuid,uuid)')), false) as apaga,
           (select count(*) from (select distinct d.shop_id, d.profissional_id from private.brizu_baixas_de_adiantamento d) d
             where private.brizu_saldo_de_adiantamento(d.shop_id, d.profissional_id) < 0) as negativos
  ) passo280;

-- 291) TRAVA: pagar comissão vira despesa (20261124003555, roteiro item 1.291). Dá ERRO se uma das duas funções das telas falta ou está
--      aberta demais, se a API ou o servidor ainda pagam por uma das antigas (constaria paga sem despesa), se a tela antiga não é avisada, se a API lê a tabela, se a gaveta
--      não conta o que saiu, se um pagamento está sem a despesa cheia (menos o serviço devolvido, 003559), ou se o arquivo do contador ainda
--      não separa esses pagamentos. Certo = "ok".
select case when funcoes = 2 and antigas_fechadas = 3 and portas = 2 and tabela_fechada and na_gaveta and sem_despesa = 0 and contador then 'ok: pagar comissão vira despesa'
            else ('BLOQUEADOR 003555: funcoes_certas=' || funcoes || ' (esperado 2), antigas_fechadas=' || antigas_fechadas || ' (esperado 3), portas=' || portas || ' (esperado 2), tabela_fechada=' || tabela_fechada
                  || ', na_gaveta=' || na_gaveta || ', pagamentos_sem_despesa=' || sem_despesa || ', contador=' || contador)::int::text end as resultado
  from (
    select (select count(*)
              from unnest(array['public.brizu_pagar_comissoes(uuid,uuid,bigint,bigint,bigint,uuid,bigint,text,timestamptz,uuid[])', 'public.brizu_comissoes_pagas(uuid)']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and has_function_privilege('authenticated', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.assinatura), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.assinatura), 'EXECUTE')) as funcoes,
           -- uma que falte também conta como erro
           (select count(*)
              from unnest(array['public.brizu_pagar_comissoes_com_adiantamento(uuid,uuid,bigint,bigint,bigint,bigint,timestamptz,uuid[])',
                                'private.brizu_comissoes_pagar_todas(uuid,uuid,timestamptz,bigint,bigint)', 'private.dz23_pay_commissions(uuid[])']) as f(assinatura)
             where to_regprocedure(f.assinatura) is not null
               and not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
                                where has_function_privilege(r.papel, to_regprocedure(f.assinatura), 'EXECUTE'))) as antigas_fechadas,
           -- no lugar delas, duas portas que só mandam a tela antiga recarregar a página
           (select count(*) from pg_proc p
             where p.oid in (to_regprocedure('public.brizu_comissoes_pagar_todas(uuid,uuid,timestamptz,bigint,bigint)'), to_regprocedure('public.dz23_pay_commissions(uuid[])'))
               and not p.prosecdef and p.prosrc ~ '^\s*BEGIN\s+RAISE EXCEPTION ''[^'']*Recarregue a página[^'']*'' USING ERRCODE = ''P0001'';\s*END;\s*$') as portas,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_pagamentos_de_comissao'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as tabela_fechada,
           coalesce((select p.prosrc ~ 'brizu_comissoes_na_gaveta' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_esperado_do_caixa(uuid)')), false) as na_gaveta,
           (select count(*) from private.brizu_pagamentos_de_comissao p
              left join public.finance_entries f on f.id = p.lancamento_id and f.shop_id = p.shop_id and f.kind = 'expense'
             where p.total_cents > p.devolvida_cents and f.amount_cents is distinct from p.total_cents - p.devolvida_cents) as sem_despesa,
           -- sem o arquivo do contador (003598) no banco, nada a conferir
           -- desde a 003690 quem separa é a fonte única das linhas, e não mais o corpo da função da tela
           coalesce((select p.prosrc ~ 'brizu_pagamentos_de_comissao' from pg_proc p
                      where p.oid = coalesce(to_regprocedure('private.brizu_linhas_do_contador(uuid,date,date)'),
                                             to_regprocedure('public.brizu_exportar_para_o_contador(uuid,date,date)'))), true) as contador
  ) passo291;

-- 296) TRAVA: comissão de serviço devolvido (20261124003559, roteiro item 1.296). Dá ERRO se a função da tela falta ou está aberta demais, se
--      a API lê a tabela, se pagar não tira da despesa o que já foi despesa, se a sessão de pacote refeita traz de volta a comissão tirada,
--      se o motivo não sai com a conta, ou se uma comissão tirada continua a pagar. Certo = "ok".
select case when funcao and tabela_fechada and pagar and pacote and apaga and pendentes = 0 then 'ok: comissão de serviço devolvido'
            else ('BLOQUEADOR 003559: funcao=' || funcao || ', tabela_fechada=' || tabela_fechada || ', pagar=' || pagar || ', pacote=' || pacote
                  || ', apaga=' || apaga || ', tiradas_ainda_pendentes=' || pendentes)::int::text end as resultado
  from (
    select coalesce((select has_function_privilege('authenticated', f.oid, 'EXECUTE') and not has_function_privilege('anon', f.oid, 'EXECUTE')
                        and not has_function_privilege('service_role', f.oid, 'EXECUTE')
                       from pg_proc f where f.oid = to_regprocedure('public.brizu_tirar_comissao_devolvida(uuid,text,bigint,text)')), false) as funcao,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_comissoes_devolvidas'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as tabela_fechada,
           coalesce((select p.prosrc ~ 'brizu_comissao_devolvida_ja_descontada' from pg_proc p
                      where p.oid = to_regprocedure('public.brizu_pagar_comissoes(uuid,uuid,bigint,bigint,bigint,uuid,bigint,text,timestamptz,uuid[])')), false) as pagar,
           coalesce((select p.prosrc ~ 'brizu_comissao_foi_tirada' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_comissao_da_sessao(uuid,integer,uuid,uuid,uuid)')), false) as pacote,
           coalesce((select p.prosrc ~ 'brizu_comissoes_devolvidas' from pg_proc p
                      where p.oid = to_regprocedure('private.brizu_tirar_dados_do_profissional(uuid,uuid)')), false) as apaga,
           (select count(*) from private.brizu_comissoes_devolvidas d join public.commissions c on c.id = d.comissao_id
             where d.adiantamento_id is null and c.status <> 'canceled') as pendentes
  ) passo296;

-- 109) TRAVA: o teste grátis é um só por responsável (20261124003340). Dá ERRO e mostra o que falta: gatilho, segredo que
--      sumiu ou mudou (o resumo de controle não bate), rotina de 24 meses parada ou lista da plataforma aberta à API.
--      Rode também depois de restaurar uma cópia. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: o teste grátis é um só por responsável'
            else ('BLOQUEADOR teste grátis: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'falta o gatilho ' || g.nome as que
          from unnest(array['zz_teste_gratis_ao_criar', 'zz_teste_gratis_registrado', 'zz_teste_gratis_reivindicado',
                            'zz_teste_gratis_documento']) as g(nome)
         where not exists (select 1 from pg_trigger t
                            where t.tgrelid = 'public.shops'::regclass and t.tgname = g.nome and t.tgenabled = 'O')
        union all
        select 'o segredo do Vault sumiu ou não é o mesmo'
         where not exists (select 1 from private.brizu_testes_gratis t
                            where t.tipo = 'controle' and t.resumo = private.brizu_resumo_do_teste('controle', 'v1'))
        union all
        select 'rotina brizu-retencao-teste-gratis fora do ar'
         where not exists (select 1 from cron.job j where j.jobname = 'brizu-retencao-teste-gratis' and j.active)
        union all
        select f.nome || ' para ' || r.papel
          from unnest(array['public.brizu_casos_do_teste_gratis()', 'public.brizu_registro_do_teste_gratis(uuid)']) as f(nome),
               unnest(array['anon', 'authenticated']) as r(papel)
         where has_function_privilege(r.papel, f.nome, 'EXECUTE')
      ) o
  ) passo109;

-- 76) TRAVA: escrita que nenhuma tela usa fechada à API (20261124003371, roteiro item 1.76). Dá ERRO se anon ou
--     authenticated grava numa das 52 tabelas, lê uma das 34 fechadas por completo, ou se falta a guarda
--     do cupom sem uso. Tudo certo = uma linha "ok".
select case
         when gravam = 0 and leem = 0 and guardas = 1 then 'ok: 52 tabelas sem escrita pela API; cupom guardado'
         else ('BLOQUEADOR escrita pela API: gravam=' || gravam || ' leem=' || leem || ' guardas=' || guardas)::int::text
       end as resultado
  from (
    select count(*) filter (where has_any_column_privilege(r.papel, ('public.' || t.nome)::regclass, 'INSERT, UPDATE')
                               or has_table_privilege(r.papel, ('public.' || t.nome)::regclass, 'DELETE, TRUNCATE')) as gravam,
           count(*) filter (where t.ordem <= 34
                              and has_any_column_privilege(r.papel, ('public.' || t.nome)::regclass, 'SELECT')) as leem,
           (select count(*) from pg_trigger where tgenabled = 'O'
              and tgname = 'coupons_00_nasce_sem_uso') as guardas
      from unnest(array[
        'idempotency_records', 'platform_health_checks', 'financial_ledger_entries', 'payment_refunds',
        'professional_calendar_tokens', 'shop_secrets', 'push_subscriptions', 'device_tokens',
        'pre_registered_businesses', 'pre_registration_claim_invites', 'pre_registration_claim_requests',
        'shop_claim_invites', 'public_services_cache', 'sofia_action_recommendations',
        'sofia_action_review_log', 'sofia_global_config', 'sofia_audit_log', 'shop_portfolio',
        'support_departments', 'conversation_tags', 'automations', 'campaigns', 'activation_campaigns',
        'activation_campaign_recipients', 'professional_regular_schedule', 'appointment_holds', 'blog_tags',
        'blog_post_tags', 'platform_settings', 'user_messages', 'calendar_busy_blocks',
        'payment_provider_events', 'payment_settlements', 'tenant_payment_accounts', 'plan_entitlements',
        'integration_providers', 'sofia_actions', 'shop_onboarding_state', 'pix_charges',
        'stripe_subscriptions', 'pre_registration_events', 'review_notifications', 'sales_hint_events',
        'sofia_customer_profiles', 'sofia_manager_snapshots', 'sofia_opportunities', 'sofia_quality_events',
        'sofia_relationship_health', 'sofia_relationship_hint_events', 'sofia_return_drift_snapshots',
        'sofia_return_predictions', 'whatsapp_campaign_recipients']) with ordinality as t(nome, ordem)
     cross join unnest(array['anon', 'authenticated']) as r(papel)
  ) passo76;

-- 77) TRAVA: comissão e cancelamento só do próprio (20261124003373, roteiro item 1.77). Dá ERRO se a API lê
--     commission_pct de professionals, se a equipe perdeu a leitura do nome, ou se uma das duas rotinas do
--     cancelamento ainda aceita qualquer pessoa da equipe. Tudo certo = uma linha "ok".
select case
         when not le_comissao and le_nome and abertas = 0 then 'ok: comissão e cancelamento só do próprio profissional'
         else ('BLOQUEADOR comissão e cancelamento: le_comissao=' || le_comissao || ' le_nome=' || le_nome
               || ' rotinas_abertas=' || abertas)::int::text
       end as resultado
  from (
    select has_column_privilege('authenticated', 'public.professionals', 'commission_pct', 'SELECT')
             or has_column_privilege('anon', 'public.professionals', 'commission_pct', 'SELECT') as le_comissao,
           has_column_privilege('authenticated', 'public.professionals', 'name', 'SELECT') as le_nome,
           (select count(*) from pg_proc p
             where p.oid in ('public.cancel_appointment(uuid, text)'::regprocedure,
                             'public.politica_de_cancelamento_do_agendamento(uuid)'::regprocedure)
               and (p.prosrc like '%is_shop_member%' or p.prosrc not like '%brizu_equipe_do_atendimento%')) as abertas
  ) passo77;

-- 116) Descarte do que venceu (20261124003382). Dá "ok" quando nada passou de 2 horas do prazo; senão, a rotina
--      brizu-descarte-do-que-venceu não está rodando ou uma tabela está falhando (veja lgpd.descarte.falhou na
--      auditoria da plataforma). Só vale 2 horas ou mais depois da migração.
select case when codigos + desafios + aparelhos + erros + fichas + contas = 0 then 'ok: nada vencido parado'
            else 'CONFERIR a rotina brizu-descarte-do-que-venceu: codigos=' || codigos || ' desafios=' || desafios
                 || ' aparelhos=' || aparelhos || ' erros=' || erros || ' fichas=' || fichas || ' contas=' || contas end as resultado
  from (
    select (select count(*) from public.wa_otp_codes where expires_at < now() - interval '3 hours') as codigos,
           (select count(*) from public.passkey_challenges where expires_at < now() - interval '3 hours') as desafios,
           (select count(*) from public.device_tokens where not is_active and updated_at < now() - interval '2 hours') as aparelhos,
           (select count(*) from public.error_logs where created_at < now() - interval '90 days 2 hours') as erros,
           (select count(*) from private.brizu_r49_antes where gravado_em < now() - interval '30 days 2 hours') as fichas,
           (select count(*) from private.brizu_r49_provas_antes where gravado_em < now() - interval '30 days 2 hours') as contas
  ) passo116;

-- 116b) TRAVA: só o servidor apaga da newsletter
select case
         when f is not null and not has_function_privilege('anon', f, 'EXECUTE')
              and not has_function_privilege('authenticated', f, 'EXECUTE') and has_function_privilege('service_role', f, 'EXECUTE')
           then 'ok: newsletter só pelo servidor'
         else ('BLOQUEADOR passo 116b: funcao=' || (f is not null))::int::text
       end as resultado
  from (select to_regprocedure('public.lgpd_apagar_da_newsletter(uuid,text,boolean)')::oid as f) passo116b;

-- 117) TRAVA: "baixar meus dados" com as oito seções da 20261124003383. Dá ERRO se a função das seções não existir, se
--      a exportação não a chamar ou se alguém puder chamá-la direto pela API.
select case
         when f is not null and chamada and not exposta then 'ok: baixar meus dados traz as oito seções'
         else ('BLOQUEADOR baixar meus dados: existe=' || (f is not null) || ', chamada=' || chamada
               || ', exposta=' || coalesce(exposta::text, '-'))::int::text
       end as resultado
  from (
    select f,
           exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.exportar_dados_do_titular(uuid,text,text)')
                      and p.prosrc like '%private.brizu_exportar_oito_fontes(%') as chamada,
           (select bool_or(has_function_privilege(papel, f, 'EXECUTE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel) as exposta
      from (select to_regprocedure('private.brizu_exportar_oito_fontes(uuid,uuid[])')::oid as f) alvo
  ) passo117;

-- 118) TRAVA: a tabela de pedidos de demonstração saiu (20261124003384)
select case when to_regclass('public.demo_requests') is null then 'ok: sem tabela de pedidos de demonstração'
            else ('BLOQUEADOR passo 118: ainda existe ' || to_regclass('public.demo_requests')::text)::int::text end as resultado;

-- 128) TRAVA: apagamento das conversas por prazo só pelo servidor (20261124003367)
select case
         when f is not null and not anonimo and not logado and servidor then 'ok: só o servidor apaga conversas por prazo'
         else ('BLOQUEADOR retenção de conversas: existe=' || (f is not null) || ', anon=' || coalesce(anonimo::text, '-')
               || ', authenticated=' || coalesce(logado::text, '-') || ', service_role=' || coalesce(servidor::text, '-'))::int::text
       end as resultado
  from (
    select f, has_function_privilege('anon', f, 'EXECUTE') as anonimo, has_function_privilege('authenticated', f, 'EXECUTE') as logado,
           has_function_privilege('service_role', f, 'EXECUTE') as servidor
      from (select to_regprocedure('public.brizu_apagar_conversas_vencidas(integer)') as f) x
  ) passo128;

-- 129) WhatsApp de contato e contato das lojas do cliente (20261124003376)
select case
         when to_regprocedure('public.brizu_contato_das_minhas_lojas()') is not null
          and not has_function_privilege('anon', 'public.brizu_contato_das_minhas_lojas()', 'EXECUTE')
          and has_function_privilege('authenticated', 'public.brizu_contato_das_minhas_lojas()', 'EXECUTE')
          and pg_get_functiondef('public.brizu_horario_pelo_link(text)'::regprocedure) like '%''whatsapp'', s.whatsapp%'
         then 'ok: cliente com horário marcado recebe o WhatsApp do estabelecimento'
         else ('BLOQUEADOR passo 129: a 20261124003376 não está como esperado em ' || current_database())::int::text
       end as resultado;

-- 203) TRAVA: o link do horário mostra o valor pago e recusa com pagamento contestado (20261124003463, item 1.203)
select case
         when pg_get_functiondef('private.brizu_motivo_para_nao_cancelar(uuid)'::regprocedure) like '%''PARTIALLY_REFUNDED'', ''CHARGEBACK'')%'
          and pg_get_functiondef('public.brizu_horario_pelo_link(text)'::regprocedure) like '%''pago_online_centavos''%'
          and pg_get_functiondef('public.brizu_horario_pelo_link(text)'::regprocedure) like '%CASE WHEN x.contestado THEN 0%'
          and not has_function_privilege('authenticated', 'public.brizu_horario_pelo_link(text)', 'EXECUTE')
         then 'ok: o link do horário mostra o valor pago e recusa com contestação'
         else ('BLOQUEADOR passo 203: a 20261124003463 não está como esperado em ' || current_database())::int::text
       end as resultado;

-- 143) TRAVA: a observação do cliente é só da equipe e só o servidor grava (20261124003405, roteiro item 1.143)
select case
         when to_regclass('public.brizu_observacoes_do_cliente') is not null
          and not has_table_privilege('anon', 'public.brizu_observacoes_do_cliente', 'SELECT')
          and not has_table_privilege('authenticated', 'public.brizu_observacoes_do_cliente', 'INSERT')
          and not has_function_privilege('authenticated', 'public.brizu_gravar_observacao_do_cliente(uuid,text,uuid,text)', 'EXECUTE')
          and pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid,uuid)'::regprocedure) like '%DELETE FROM public.brizu_observacoes_do_cliente%'
          and pg_get_functiondef('public.exportar_dados_do_titular(uuid,text,text)'::regprocedure) like '%SELECT o.texto FROM public.brizu_observacoes_do_cliente%'
          and pg_get_functiondef('private.brizu_descartar_vencidos(integer)'::regprocedure) like '%''public.brizu_observacoes_do_cliente'', ''appointment_id IN%'
         then 'ok: observação do cliente fechada, exportada, anonimizada e com prazo'
         else ('BLOQUEADOR passo 143: a 20261124003405 não está como esperado em ' || current_database())::int::text
       end as resultado;

-- 130) TRAVA: a anonimização alcança o que fica fora da ficha, e a lista de decisão tem a ligação da conta (20261124003368)
select case
         when fora and lista then 'ok: a anonimização alcança avaliação, aviso, agendado por, faltas e a ligação da conta'
         else ('BLOQUEADOR anonimização: fora_da_ficha=' || fora || ', ligacao_na_lista=' || lista)::int::text
       end as resultado
  from (
    select prosrc like '%UPDATE public.shop_reviews%' and prosrc like '%DELETE FROM private.brizu_ficha_ligada%' as fora,
           exists (select 1 from private.lgpd_decisao_por_tabela() d where d.tabela = 'private.brizu_ficha_ligada')
             and exists (select 1 from private.lgpd_decisao_por_tabela() d where d.tabela = 'public.atendidos_da_ficha') as lista
      from pg_proc where oid = 'public.lgpd_anonimizar_ficha(uuid,uuid)'::regprocedure
  ) passo130;

-- 139) TRAVA: a ficha do estabelecimento para o suporte (20261124003401, roteiro item 1.139). Dá ERRO se a sessão alcança uma das três
--      funções, se a ficha não confere a abertura e o papel, ou se as aberturas não saem em "Baixar meus dados".
select case
         when servidor and not api and trava and exporta then 'ok: o suporte só lê com abertura registrada, e quem é responsável vê'
         else ('BLOQUEADOR ficha do suporte: servidor=' || coalesce(servidor::text, 'sem rotina') || ' api=' || coalesce(api::text, 'sem rotina')
               || ' trava=' || coalesce(trava::text, 'sem rotina') || ' exporta=' || coalesce(exporta::text, 'sem rotina'))::int::text
       end as resultado
  from (
    select bool_and(has_function_privilege('service_role', f.rotina, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', f.rotina, 'EXECUTE') or has_function_privilege('authenticated', f.rotina, 'EXECUTE')) as api,
           pg_get_functiondef(to_regprocedure('public.brizu_suporte_ficha(uuid,uuid)')) like '%brizu_suporte_exigir_papel%SUPORTE_SEM_ABERTURA%' as trava,
           pg_get_functiondef(to_regprocedure('public.exportar_dados_do_titular(uuid,text,text)')) like '%brizu_exportar_fichas_abertas%' as exporta
      from (values (to_regprocedure('public.brizu_suporte_ficha(uuid,uuid)')::oid),
                   (to_regprocedure('public.brizu_suporte_abrir(uuid,uuid,text,text,text)')::oid),
                   (to_regprocedure('public.brizu_fichas_da_conta(uuid)')::oid)) as f (rotina)
  ) passo139;

-- 142) TRAVA: só a equipe cria ficha direto pela API (20261124003404). Dá ERRO e mostra a política a mais, ou se a da equipe falta ou a RLS está desligada
select case
         when a_mais is null and equipe and rls then 'ok: só a equipe cria ficha direto pela API'
         else ('BLOQUEADOR ficha pela API: a_mais=' || coalesce(a_mais, 'nenhuma') || ', equipe=' || equipe || ', rls=' || rls)::int::text
       end as resultado
  from (
    select string_agg(polname::text, ', ') filter (where polname <> 'Cli: staff write') as a_mais,
           coalesce(bool_or(polname = 'Cli: staff write'), false) as equipe,
           (select relrowsecurity from pg_class where oid = 'public.clients'::regclass) as rls
      from pg_policy
     where polrelid = 'public.clients'::regclass and polpermissive and polcmd in ('a', '*')
  ) passo142;

-- 125) TRAVA: reenviar convite não perde o anterior (20261124003375, roteiro item 1.125). Dá ERRO se a rotina que conclui
--      o envio falta ou é da API, ou se os índices ainda proíbem dois convites da mesma pessoa durante o envio.
--      Tudo certo = uma linha "ok".
select case
         when servidor and not api and indices = 2 then 'ok: o convite anterior só cai quando o e-mail do novo é aceito'
         else ('BLOQUEADOR convite: servidor=' || coalesce(servidor::text, 'sem rotina') || ' api='
               || coalesce(api::text, 'sem rotina') || ' indices=' || indices)::int::text
       end as resultado
  from (
    select has_function_privilege('service_role', r.rotina, 'EXECUTE') as servidor,
           has_function_privilege('anon', r.rotina, 'EXECUTE')
             or has_function_privilege('authenticated', r.rotina, 'EXECUTE') as api,
           (select count(*) from pg_indexes
             where schemaname = 'public' and indexname in ('convites_de_equipe_um_por_email', 'convites_de_equipe_um_por_ficha')
               and indexdef like '%enviado_em IS NOT NULL%') as indices
      from (select to_regprocedure('public.brizu_concluir_envio_do_convite(uuid, boolean)') as rotina) as r
  ) passo125;

-- 178) TRAVA: foto só entra pelo servidor, que tira a localização (20261124003438, roteiro item 1.178). Dá ERRO se alguma
--      política ainda deixa a API gravar ou apagar em shop-assets. A que nega tudo (expressão "false", como as do
--      balde before-after, 3142) não conta. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: as fotos do estabelecimento só são gravadas pelo servidor'
            else ('BLOQUEADOR fotos: a API ainda grava por ' || abertas)::int::text end as resultado
  from (
    select string_agg(policyname, ', ') as abertas
      from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE' and cmd <> 'SELECT'
       -- a que cita shop-assets, e também a que não se prende a balde nenhum
       and (concat(qual, with_check) like '%shop-assets%' or concat(qual, with_check) not like '%bucket_id = %')
       -- negar é julgado pela expressão que vale para cada comando: sem expressão, nada é negado
       and not case cmd
             when 'INSERT' then with_check is not distinct from 'false'
             when 'DELETE' then qual is not distinct from 'false'
             when 'UPDATE' then qual is not distinct from 'false' or with_check is not distinct from 'false'
             else qual is not distinct from 'false' and coalesce(with_check, 'false') = 'false'
           end
  ) passo178;

-- 182) TRAVA: serviço sem preço fixo na comanda não vira aviso falso (20261124003442, roteiro item 1.182). Tudo certo = "ok".
select case when prosrc like '%a_combinar%' and prosrc like '%v_do_profissional%'
              then 'ok: preços diferentes só mostra o que saiu do anunciado'
            else ('BLOQUEADOR: a função da 20261124003372 continua em uso, tamanho=' || length(prosrc))::int::text end as resultado
  from pg_proc where oid = 'private.brizu_item_da_comanda_registra()'::regprocedure;

-- 183) TRAVA: trocar o profissional pergunta antes de mexer no preço (20261124003443, roteiro item 1.183). Tudo certo = "ok".
select case when count(*) = 1 and bool_and(p.prosrc like '%VALOR_DIFERENTE%' and p.pronargs = 10)
              then 'ok: a troca de profissional pergunta o valor'
            else ('BLOQUEADOR: brizu_mover_atendimento sem a pergunta, ou assinaturas demais: ' || count(*))::int::text end as resultado
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'brizu_mover_atendimento';

-- 162) TRAVA: trocar só o serviço (20261124003549, roteiro item 1.162). Dá ERRO se a rotina falta, se abre para quem não entrou, se
--      as internas ficaram ao alcance da API ou se o histórico não aceita o evento. Tudo certo = "ok".
select case when porta = 1 and internas = 0 and evento
              then 'ok: a troca de serviço está no ar'
            else ('BLOQUEADOR troca de serviço: porta=' || porta || ', internas abertas=' || internas || ', evento=' || evento)::int::text end as resultado
  from (
    select (select count(*) from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.proname = 'brizu_trocar_servico'
               and has_function_privilege('authenticated', p.oid, 'EXECUTE') and not has_function_privilege('anon', p.oid, 'EXECUTE')) as porta,
           (select 2 - count(*) from pg_proc p
             where p.pronamespace = 'private'::regnamespace and p.proname in ('brizu_dinheiro_em_aberto', 'brizu_item_do_atendimento')
               and not has_function_privilege('authenticated', p.oid, 'EXECUTE') and not has_function_privilege('anon', p.oid, 'EXECUTE')) as internas,
           (select bool_or(pg_get_constraintdef(c.oid) like '%''servico''%') is true from pg_constraint c
             where c.conrelid = 'public.appointment_status_history'::regclass and c.conname = 'appointment_status_history_evento_check') as evento
  ) passo162;

-- 168) TRAVA: a chave do emissor de nota só passa pelo servidor (20261124003600, roteiro item 1.168). Dá ERRO se a API lê
--      uma das três tabelas ou executa uma das seis funções, ou se o servidor não as executa. Tudo certo = uma linha "ok".
select case
         when funcoes = 6 and servidor and not api and not tabelas then 'ok: a chave do emissor de nota só passa pelo servidor'
         else ('BLOQUEADOR emissor de nota: funcoes=' || funcoes || ' servidor=' || coalesce(servidor::text, '-')
               || ' api=' || coalesce(api::text, '-') || ' tabelas=' || coalesce(tabelas::text, '-'))::int::text
       end as resultado
  from (
    select count(*) as funcoes,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select bool_or(has_table_privilege(papel, tabela, 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel,
                   unnest(array['private.brizu_emissor_da_loja', 'private.brizu_emissor_historico',
                                'private.brizu_servico_na_nota']) as tabela) as tabelas
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_emissor_ver', 'brizu_emissor_gravar', 'brizu_emissor_para_testar', 'brizu_emissor_testado',
                         'brizu_emissor_remover', 'brizu_servico_na_nota_gravar')
  ) passo168;
-- 169) TRAVA: a nota da comanda só passa pelo servidor e a rotina está no ar (20261124003601, roteiro item 1.169). Dá ERRO
--      se a API lê uma das três tabelas ou executa uma das doze funções, se o servidor não as executa, se falta o índice
--      que impede duas notas da mesma comanda, ou se a rotina não está ativa. Tudo certo = uma linha "ok".
select case
         when funcoes = 12 and servidor and not api and not tabelas and uma_viva and rotina
           then 'ok: a nota da comanda só passa pelo servidor'
         else ('BLOQUEADOR nota da comanda: funcoes=' || funcoes || ' servidor=' || coalesce(servidor::text, '-')
               || ' api=' || coalesce(api::text, '-') || ' tabelas=' || coalesce(tabelas::text, '-')
               || ' uma_viva=' || uma_viva || ' rotina=' || rotina)::int::text
       end as resultado
  from (
    select count(*) as funcoes,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select bool_or(has_table_privilege(papel, tabela, 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel,
                   unnest(array['private.brizu_notas', 'private.brizu_nota_arquivos',
                                'private.brizu_emissor_aviso']) as tabela) as tabelas,
           exists (select 1 from pg_index i
                    where i.indexrelid = to_regclass('private.brizu_notas_uma_viva') and i.indisunique and i.indisvalid) as uma_viva,
           exists (select 1 from cron.job j where j.jobname = 'brizu-notas-fiscais' and j.active) as rotina
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_nota_ver', 'brizu_nota_pedir', 'brizu_notas_reservar', 'brizu_nota_resultado',
                         'brizu_notas_a_baixar', 'brizu_nota_guardar', 'brizu_notas_presas', 'brizu_nota_presa_avisada',
                         'brizu_emissor_aviso_gravar', 'brizu_emissor_aviso_segredo', 'brizu_notas_conferir_ja',
                         'brizu_agendar_notas_fiscais')
  ) passo169;

-- 196) TRAVA: o banco recusa CNPJ inválido (20261124003602, roteiro item 1.196). Dá ERRO se falta o gatilho ou se a regra
--      responde errado. Tudo certo = uma linha "ok".
select case
         when gatilho and regra then 'ok: o banco recusa CNPJ inválido'
         -- o texto leva os valores: sozinho seria constante, e o Postgres daria o erro mesmo com tudo certo
         else ('BLOQUEADOR CNPJ inválido: gatilho=' || gatilho || ' regra=' || coalesce(regra::text, '-'))::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger t where t.tgrelid = 'public.shops'::regclass
                      and t.tgname = 'brizu_shops_cnpj_valido' and t.tgenabled = 'O') as gatilho,
           private.brizu_cnpj_valido('12.ABC.345/01DE-35') and private.brizu_cnpj_valido('11222333000181')
             and not private.brizu_cnpj_valido('11222333000182') and not private.brizu_cnpj_valido('11222333000181!') as regra
  ) passo196;

-- 201) TRAVA: a nota só sai com registro, e nunca para a sessão do suporte (20261124003603, roteiro item 1.201). Dá ERRO se
--      quem não entrou executa as duas funções, se a API lê o registro, se uma delas não confere o suporte, ou se o descarte
--      de 12 meses não está na rotina. Tudo certo = uma linha "ok".
select case
         when funcoes = 2 and pessoa and not outros and suporte and not tabela and descarte
           then 'ok: a nota só sai com registro'
         else ('BLOQUEADOR entrega da nota: funcoes=' || funcoes || ' pessoa=' || coalesce(pessoa::text, '-')
               || ' outros=' || coalesce(outros::text, '-') || ' suporte=' || coalesce(suporte::text, '-')
               || ' tabela=' || coalesce(tabela::text, '-') || ' descarte=' || coalesce(descarte::text, '-'))::int::text
       end as resultado
  from (
    select count(*) as funcoes,
           bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as pessoa,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('service_role', p.oid, 'EXECUTE')) as outros,
           bool_and(p.prosrc like '%private.brizu_em_suporte() IS NOT FALSE%') as suporte,
           (select bool_or(has_table_privilege(papel, 'private.brizu_nota_downloads', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel) as tabela,
           (select position($l$('private.brizu_nota_downloads', 'baixada_em < pg_catalog.now() - interval ''12 months'''),$l$ in d.prosrc) > 0
              from pg_proc d
             where d.oid = 'private.brizu_descartar_vencidos(integer)'::regprocedure) as descarte
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname in ('brizu_nota_baixar', 'brizu_minhas_notas')
  ) passo201;

-- 222) TRAVA: cancelar a nota só passa pelo servidor, e a cancelada libera outra (20261124003604, roteiro item 1.222). Dá ERRO
--      se a API executa ou lê o cancelamento, se pedir cancelamento não confere dona e sócia, ou se o índice e o pedido da
--      nota não usam a mesma regra. Tudo certo = uma linha "ok".
select case
         when funcoes = 5 and servidor and not api and not tabela and dona and um_vivo and mesma_regra
           then 'ok: cancelar a nota só passa pelo servidor'
         else ('BLOQUEADOR cancelar a nota: funcoes=' || funcoes || ' servidor=' || coalesce(servidor::text, '-')
               || ' api=' || coalesce(api::text, '-') || ' tabela=' || coalesce(tabela::text, '-')
               || ' dona=' || coalesce(dona::text, '-') || ' um_vivo=' || um_vivo
               || ' mesma_regra=' || coalesce(mesma_regra::text, '-'))::int::text
       end as resultado
  from (
    select count(*) as funcoes,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select bool_or(has_table_privilege(papel, 'private.brizu_nota_cancelamentos', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel) as tabela,
           bool_or(p.proname = 'brizu_cancelamento_pedir'
                   and p.prosrc like '%public.brizu_dona_da_loja(_shop_id, _quem) IS NOT TRUE%') as dona,
           exists (select 1 from pg_index i where i.indexrelid = to_regclass('private.brizu_nota_cancelamentos_um_vivo')
                      and i.indisunique and i.indisvalid) as um_vivo,
           (select pg_get_indexdef(to_regclass('private.brizu_notas_uma_viva')) like '%cancelada%'
                   and d.prosrc like '%NOT IN (''recusada'', ''cancelada'') DO NOTHING%'
              from pg_proc d
             where d.oid = 'public.brizu_nota_pedir(uuid,uuid,uuid,text,text)'::regprocedure) as mesma_regra
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_cancelamento_pedir', 'brizu_cancelamentos_reservar', 'brizu_cancelamento_resultado',
                         'brizu_cancelamentos_sem_definicao', 'brizu_cancelamento_avisado')
  ) passo222;

-- 222b) TRAVA: profissional parceiro (20261124003605, roteiro item 1.222). Dá ERRO se o pedido da nota não confere a resposta,
--      se a nota da fila não espera por ela, se a emissão de verdade pode ligar sem ela, ou se a API lê ou grava as respostas. Tudo certo = uma linha "ok".
select case
         when conta and fila and gatilho and funcoes = 2 and servidor and not api and not tabela
           then 'ok: com profissional parceiro a comanda não emite'
         else ('BLOQUEADOR profissional parceiro: conta=' || coalesce(conta::text, '-') || ' fila=' || coalesce(fila::text, '-') || ' gatilho=' || gatilho
               || ' funcoes=' || funcoes || ' servidor=' || coalesce(servidor::text, '-')
               || ' api=' || coalesce(api::text, '-') || ' tabela=' || coalesce(tabela::text, '-'))::int::text
       end as resultado
  from (
    select (select d.prosrc like '%THEN ''parceiro''%' and d.prosrc like '%WHEN private.brizu_falta_parceiro(c.shop_id) THEN ''responda_parceiro''%'
                   and p2.prosrc like '%private.brizu_nota_conta(%'
              from pg_proc d, pg_proc p2
             where d.oid = 'private.brizu_nota_conta(uuid)'::regprocedure
               and p2.oid = 'public.brizu_nota_pedir(uuid,uuid,uuid,text,text)'::regprocedure) as conta,
           (select d.prosrc like '%OR NOT private.brizu_falta_parceiro(n.shop_id)%'
              from pg_proc d where d.oid = 'public.brizu_notas_reservar(integer)'::regprocedure) as fila,
           exists (select 1 from pg_trigger t join pg_proc g on g.oid = t.tgfoid and g.prosrc like '%r.parceiro IS FALSE%'
                    where t.tgrelid = 'private.brizu_emissor_da_loja'::regclass
                      and t.tgname = 'brizu_producao_exige_resposta' and t.tgenabled = 'O') as gatilho,
           count(*) as funcoes,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select bool_or(has_table_privilege(papel, 'private.brizu_nota_respostas', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel) as tabela
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_nota_resposta_ver', 'brizu_nota_resposta_gravar')
  ) passo222b;

-- 298) TRAVA: Notas do mês (20261124003606, roteiro item 1.298). Dá ERRO se a comanda resolvida fora ainda aceita nota, se o
--      arquivo do contador não diz a nota, se a leitura não confere dona, sócia ou administração, ou se a API executa as funções
--      ou lê a tabela. Tudo certo = uma linha "ok".
select case
         when conta and arquivo and papel and funcoes = 4 and servidor and not api and not tabela
           then 'ok: Notas do mês só pelo servidor, e a comanda resolvida fora não emite'
         else ('BLOQUEADOR notas do mês: conta=' || coalesce(conta::text, '-') || ' arquivo=' || coalesce(arquivo::text, '-')
               || ' papel=' || coalesce(papel::text, '-') || ' funcoes=' || funcoes || ' servidor=' || coalesce(servidor::text, '-')
               || ' api=' || coalesce(api::text, '-') || ' tabela=' || coalesce(tabela::text, '-'))::int::text
       end as resultado
  from (
    select (select d.prosrc like '%f.desfeita_em IS NULL) THEN ''resolvida_fora''%'
              from pg_proc d where d.oid = 'private.brizu_nota_conta(uuid)'::regprocedure) as conta,
           -- a nota no arquivo do contador: até a 003690 ficava no envelope (l.comanda); a 003690 extraiu o
           -- cômputo para private.brizu_livro_do_contador (x.comanda_id). Aceita a nota em qualquer um dos dois.
           (coalesce((select d.prosrc like '%private.brizu_nota_no_arquivo(%'
              from pg_proc d where d.oid = to_regprocedure('private.brizu_livro_do_contador(uuid, date, date)')), false)
            or coalesce((select d.prosrc like '%private.brizu_nota_no_arquivo(_shop_id, l.comanda)%'
              from pg_proc d where d.oid = 'public.brizu_exportar_para_o_contador(uuid,date,date)'::regprocedure), false)) as arquivo,
           bool_and(p.prosrc like '%public.is_shop_owner(_shop_id, _quem) IS NOT TRUE%') as papel,
           count(*) as funcoes,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select bool_or(has_table_privilege(papel, 'private.brizu_nota_resolvida_fora', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as papel) as tabela
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_notas_do_mes', 'brizu_nota_resolver_fora', 'brizu_nota_resolver_fora_desfazer',
                         'brizu_nota_dia_do_contador_gravar')
  ) passo298;

-- 299) TRAVA: a nota guarda a chave com que saiu (20261124003607, roteiro item 1.299). Dá ERRO se quem confere, baixa ou cancela
--      não usa a chave da nota, se a chave de outra conta alcança nota já enviada,
--      se a das notas encerradas não é apagada, ou se a API executa as funções. Tudo certo = uma linha "ok".
select case
         when filas = 4 and pedido and limpeza and servidor and not api
           then 'ok: a nota em aberto usa a chave com que saiu'
         else ('BLOQUEADOR chave na nota: filas=' || filas || ' pedido=' || coalesce(pedido::text, '-') || ' limpeza=' || coalesce(limpeza::text, '-')
               || ' servidor=' || coalesce(servidor::text, '-') || ' api=' || coalesce(api::text, '-'))::int::text
       end as resultado
  from (
    select count(distinct p.proname) filter (where p.prosrc like '%n.chave_cifrada IS NOT NULL%' and p.prosrc not like '%e.chave_cifrada%'
                                                    or p.prosrc like '%WHEN t.nova THEN e.chave_cifrada ELSE n.chave_cifrada END%'
                                                    or p.prosrc like '%(n.conta_no_emissor = v_e.conta_no_emissor%') as filas,
           bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as api,
           (select d.prosrc like '%ELSE e.conta_no_emissor = n.conta_no_emissor END;%IF NOT FOUND AND n.chave_cifrada IS NULL THEN%'
              from pg_proc d where d.oid = 'public.brizu_cancelamento_pedir(uuid,uuid,uuid,text,text)'::regprocedure) as pedido,
           (select d.prosrc like '%SET chave_cifrada = NULL%'
              from pg_proc d where d.oid = 'public.brizu_notas_presas()'::regprocedure) as limpeza
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_notas_reservar', 'brizu_notas_a_baixar', 'brizu_cancelamentos_reservar', 'brizu_emissor_testado')
  ) passo299;

-- 102) Contadores de limite vencidos (20261124003322). Dá "ok" quando nenhum contador passou de 2 horas do vencimento;
--      senão, a rotina brizu-limpeza-baldes-vencidos não está rodando. A folga é de 2 horas
--      porque ela roda de hora em hora. Só vale 2 horas ou mais depois da migração.
select case when count(*) = 0 then 'ok: nenhum contador vencido parado na tabela'
            else 'CONFERIR a rotina brizu-limpeza-baldes-vencidos: ' || count(*) || ' contador(es) vencido(s)' end as resultado
  from public.rate_limit_buckets
 where expira_em < now() - interval '2 hours'
    or (expira_em is null and updated_at < now() - interval '33 days 2 hours');

-- 115) TRAVA: com o plano vencido nada novo começa (20261124003395). Dá ERRO e mostra o gatilho que falta ou a função aberta.
--      Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: o plano vencido não começa nada'
            else ('BLOQUEADOR plano vencido: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'falta o gatilho em ' || t.nome as que
          from unnest(array['business_hours', 'professional_services',
                            'shop_news', 'service_categories', 'service_packages',
                            'subscription_plans', 'suppliers', 'equipment', 'coupons', 'client_groups', 'professionals',
                            'barber_waiting_list', 'whatsapp_media_pedidos', 'shops', 'outbox_events',
                            'convites_de_equipe']) as t(nome)
         where not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t.nome)::regclass
                              and g.tgname = 'a0_exige_plano' and g.tgenabled = 'O')
        union all
        select 'falta o gatilho da troca de provedor'
         where not exists (select 1 from pg_trigger g where g.tgrelid = 'public.shops'::regclass
                              and g.tgname = 'a1_exige_plano' and g.tgenabled = 'O')
        union all
        select f.nome || ' não confere o plano'
          from (values ('public.brizu_aceitar_convite_de_equipe', 'brizu_loja_aceita_escrita')) as f(nome, regra)
         where position(f.regra in (select p.prosrc from pg_proc p where p.oid = f.nome::regproc)) = 0
        union all
        select 'brizu_aviso_de_excesso para anon'
         where has_function_privilege('anon', 'public.brizu_aviso_de_excesso(uuid)', 'EXECUTE')
        union all
        select 'brizu_uso_das_licencas para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel)
         where has_function_privilege(r.papel, 'public.brizu_uso_das_licencas(timestamptz)', 'EXECUTE')
      ) o
  ) passo115;

-- 148) TRAVA: as portas que a 20261124003395 deixou de fora também exigem plano, e honrar o combinado passa (20261124003409). Dá ERRO
--      e mostra o que falta. Tudo certo = uma linha "ok".
select case when falta is null then 'ok: consumo, prêmio, mensagem da equipe e arquivo exigem plano em dia'
            else ('BLOQUEADOR plano na gravação: ' || falta)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as falta
      from (
        select 'gatilho em ' || t.nome as que
          from unnest(array['service_consumption_templates', 'loyalty_rewards', 'loyalty_redemptions', 'whatsapp_messages']) as t(nome)
         where not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t.nome)::regclass
                              and g.tgname = 'a0_exige_plano' and g.tgenabled = 'O')
        union all
        select 'política ' || n.nome
          from unnest(array['Brizu plano em dia para enviar arquivo', 'Brizu plano em dia para trocar arquivo']) as n(nome)
         where not exists (select 1 from pg_policies y where y.schemaname = 'storage' and y.tablename = 'objects'
                              and y.policyname = n.nome and y.permissive = 'RESTRICTIVE')
        union all
        select 'private.brizu_exige_plano sem a exceção do combinado (a equipe não responde a quem tem horário)'
         where (select y.prosrc from pg_proc y where y.oid = to_regprocedure('private.brizu_exige_plano()'))
               not like '%private.brizu_honra_o_combinado(%'
      ) o
  ) passo148;

-- 135) TRAVA: com o plano vencido, o dinheiro do cliente volta (20261124003397). Dá ERRO e mostra a função que ainda recusa.
--      Tudo certo = uma linha "ok".
select case when erradas is null then 'ok: o plano vencido devolve ao cliente'
            else ('BLOQUEADOR devolução: ' || erradas)::int::text end as resultado
  from (
    select string_agg(f.nome, ', ') as erradas
      from unnest(array['brizu_devolver_no_balcao', 'brizu_desfazer_devolucao', 'brizu_abrir_caixa',
                        'brizu_movimentar_caixa', 'brizu_ficar_com_o_valor']) as f(nome)
     where (select p.prosrc from pg_proc p where p.oid = ('public.' || f.nome)::regproc) !~ 'private\.brizu_pode_encerrar'
  ) passo135;

-- 138) A decisão LGPD tem a linha de ficha_acessos (20261124003400). Dá ERRO se uma migração posterior recriou a
--      lista sem ela.
select case when count(*) = 1 then 'ok: ficha_acessos na decisão LGPD'
            else ('BLOQUEADOR decisão LGPD: ficha_acessos aparece ' || count(*) || ' vez(es)')::int::text end as resultado
  from private.lgpd_decisao_por_tabela()
 where tabela = 'public.ficha_acessos' and coluna = 'client_id' and decisao = 'manter';

-- 184) A leitura da ficha pelo profissional tem prazo (20261124003444). Dá ERRO se uma migração posterior
--      recriou a função do papel sem os 90 dias.
select case when p.prosrc ~ 'days => 90' then 'ok: profissional com prazo de 90 dias na ficha'
            else ('BLOQUEADOR ficha: profissional sem prazo de leitura em ' || p.proname)::int::text end as resultado
  from pg_proc p
 where p.oid = 'private.brizu_ficha_papel(uuid,uuid,uuid)'::regprocedure;

-- 136) TRAVA: a função que criava "Corte" e "Barba" de graça saiu (20261124003398, roteiro item 1.136). Tudo certo = "ok".
select case when rotina is null then 'ok: nada cria serviço pelo estabelecimento'
            else ('BLOQUEADOR, ainda existe: ' || rotina)::int::text end as resultado
  from (select to_regprocedure('public.ensure_shop_defaults(uuid)') as rotina) passo136;

-- 132) TRAVA: papel só nasce em conta com e-mail verdadeiro, e o login por código recusa quem tem papel (20261124003377). Dá ERRO
--      se falta um dos seis gatilhos, se algum está desligado ou se a pergunta do login ficou aberta à API.
select case when ligados = 6 and not aberta and confere
            then 'ok: papel só com e-mail verdadeiro; código do WhatsApp não abre conta de quem administra'
            else ('BLOQUEADOR papel por telefone: gatilhos=' || ligados || ' aberta=' || aberta || ' confere=' || confere)::int::text
       end as resultado
  from (
    -- pelo nome e pela tabela: um gatilho a mais em outro lugar não cobre o que falta aqui
    select (select count(*)
              from (values ('shops_05_dona_com_email_inclusao', 'public.shops'), ('shops_05_dona_com_email_troca', 'public.shops'),
                           ('shop_members_05_com_email', 'public.shop_members'),
                           ('professionals_05_com_email_inclusao', 'public.professionals'),
                           ('professionals_05_com_email_troca', 'public.professionals'),
                           ('user_roles_05_com_email', 'public.user_roles')) as e(nome, tabela)
              join pg_trigger t on t.tgname = e.nome and t.tgrelid = to_regclass(e.tabela)
             where t.tgfoid = to_regprocedure('private.brizu_exigir_email_para_papel()') and t.tgenabled = 'O') as ligados,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_whatsapp_de_quem_administra(text)'), 'EXECUTE')
             or has_function_privilege('authenticated', to_regprocedure('public.brizu_whatsapp_de_quem_administra(text)'), 'EXECUTE'),
             true) as aberta,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_confirmar_telefone_whatsapp(uuid,text)'))
             like '%brizu_conta_tem_papel%', false) as confere
  ) passo132;

-- 134) TRAVA: conta parada é guardada no login por código, e o e-mail entra na conta do WhatsApp (20261124003378). Dá ERRO se uma
--      das funções falta ou ficou aberta à API, ou se a confirmação do número e a ligação da ficha seguem a regra antiga.
select case when faltam = 0 and abertas = 0 and confirma and liga
            then 'ok: conta parada fica guardada e a ficha parada não se liga sozinha'
            else ('BLOQUEADOR conta parada: faltam=' || faltam || ' abertas=' || abertas || ' confirma=' || confirma
                  || ' liga=' || liga)::int::text
       end as resultado
  from (
    select count(*) filter (where n.oid is null) as faltam,
           count(*) filter (where has_function_privilege('anon', n.oid, 'EXECUTE')
                               or has_function_privilege('authenticated', n.oid, 'EXECUTE')) as abertas,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_confirmar_telefone_whatsapp(uuid,text)'))
             like '%brizu_conta_da_entrada_whatsapp%', false) as confirma,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_ficha_liga_sozinha(uuid,uuid)'))
             like '%brizu_ficha_a_conferir_desde%', false) as liga
      from (values (to_regprocedure('public.brizu_conta_do_whatsapp(text)')),
                   (to_regprocedure('public.brizu_pedir_email_da_conta(uuid,text,text)')),
                   (to_regprocedure('public.brizu_conferir_email_da_conta(uuid,text)')),
                   (to_regprocedure('private.brizu_devolver_conta_guardada(uuid,text)'))) n(oid)
  ) passo134;

-- 147) TRAVA: a lista de clientes só sai pela função que registra (20261124003324). Dá ERRO se uma das duas funções falta ou
--      se outro papel além de authenticated pode chamá-las.
select case
         when count(*) = 2 and bool_and(autenticado and not anonimo and not servidor)
           then 'ok: exportar clientes só pela função com registro'
         else ('BLOQUEADOR exportar clientes: ' || coalesce(string_agg(nome || ' anon=' || anonimo || ' service_role=' || servidor
               || ' authenticated=' || autenticado, '; '), 'funções ausentes'))::int::text
       end as resultado
  from (
    select n.nome,
           has_function_privilege('anon', n.oid, 'EXECUTE') as anonimo,
           has_function_privilege('service_role', n.oid, 'EXECUTE') as servidor,
           has_function_privilege('authenticated', n.oid, 'EXECUTE') as autenticado
      from (values ('exportar', to_regprocedure('public.brizu_exportar_clientes(uuid,boolean)')),
                   ('exportacoes', to_regprocedure('public.brizu_exportacoes_de_clientes(uuid)'))) n(nome, oid)
     where n.oid is not null
  ) passo147;

-- 108) TRAVA: uma régua só para o expediente (20261124003256, roteiro item 1.108). Dá ERRO se a função das janelas faltar ou
--      estiver ao alcance da API, ou se a reserva pública ou a remarcação voltarem a ler business_hours por conta própria.
select case
         when regua = 1 and copias = 0 and not exposta then 'ok: uma régua só para o expediente'
         else ('BLOQUEADOR expediente: regua=' || regua || ', copias=' || copias || ', exposta=' || exposta)::int::text
       end as resultado
  from (
    select count(*) filter (where p.proname = 'brizu_janelas_do_dia') as regua,
           count(*) filter (where p.proname <> 'brizu_janelas_do_dia'
                              and (p.prosrc ~* 'public\.business_hours'
                                   or p.prosrc not like '%brizu_%expediente(%' and p.proname <> 'brizu_no_expediente')) as copias,
           coalesce(bool_or(p.proname = 'brizu_janelas_do_dia'
                            and (has_function_privilege('anon', p.oid, 'EXECUTE')
                                 or has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                 or has_function_privilege('service_role', p.oid, 'EXECUTE'))), false) as exposta
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname, p.proname) in (('private', 'brizu_janelas_do_dia'), ('private', 'brizu_no_expediente'),
                                      ('private', 'brizu_remarcar_nucleo'), ('public', 'dz23_validate_public_booking'))
  ) passo108;

-- 119) TRAVA: comissão por sessão de pacote (20261124003179, roteiro item 1.119). Dá ERRO se o gatilho não está ligado, se
--      a API grava a chave ou lê a numeração, ou se algum pacote tem mais sessões numeradas que usadas. Tudo certo = "ok".
select case
         when gatilho and not api and sobras = 0 then 'ok: sessão de pacote gera comissão'
         else ('BLOQUEADOR comissão de pacote: gatilho=' || gatilho || ' api=' || api || ' sobras=' || sobras)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'zz_comissao_da_sessao_de_pacote' and tgenabled in ('O', 'A')
                      and tgrelid = 'public.appointments'::regclass) as gatilho,
           bool_or(has_column_privilege(papel, 'public.shops', 'comissao_em_pacote', 'UPDATE')
                   or has_table_privilege(papel, 'private.sessoes_atendidas_do_pacote',
                                          'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')) as api,
           (select count(*) from public.client_packages cp
             where cp.sessions_used < (select count(*) from private.sessoes_atendidas_do_pacote s
                                        where s.client_package_id = cp.id)) as sobras
      from unnest(array['anon', 'authenticated']) papel
  ) passo119;

-- 181) TRAVA: metas por profissional (20261124003441, roteiro item 1.181). Dá ERRO se a API lê ou grava a tabela ou
--      executa uma rotina interna, se visitante ou servidor executa uma das quatro rotinas da tela ou se quem está logado
--      não executa. Tudo certo = "ok".
select case
         when not tabela and internas = 0 and logada = 4 and outros = 0 then 'ok: metas por profissional'
         else ('BLOQUEADOR metas: tabela=' || tabela || ' internas=' || internas || ' logada=' || logada || ' outros=' || outros)::int::text
       end as resultado
  from (
    select (select bool_or(has_table_privilege(papel, 'private.metas_dos_profissionais',
                                               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel) as tabela,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) papel,
                   unnest(array['private.brizu_meta_vigente(uuid, date, text)', 'private.brizu_realizado_no_mes(uuid, date, uuid)',
                                'private.brizu_bloqueio_das_metas(uuid, date)', 'private.brizu_exigir_metas_abertas(uuid, date)']) i
             where has_function_privilege(papel, i, 'EXECUTE')) as internas,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros
      from unnest(array['public.brizu_metas_da_equipe(uuid, date)', 'public.brizu_minha_meta(uuid)',
                        'public.brizu_definir_meta(uuid, uuid, date, integer, integer)',
                        'public.brizu_repetir_metas(uuid, date)']) r
  ) passo181;

-- 191) TRAVA: nenhum estabelecimento nasce com ramo chutado (20261124003451, roteiro item 1.191). Dá ERRO se shops.ramos
--      ainda tem valor padrão, se alguém está sem ramo, se a busca põe ramo em pré-cadastro que ninguém reivindicou, se as
--      rotinas que saíram continuam no banco, ou se visitante ou quem está logado resgata convite. Tudo certo = "ok".
select case
         when not padrao and sem_ramo = 0 and inventados = 0 and antigas = 0 and resgate = 2 and abertos = 0
           then 'ok: ramo sem chute'
         else ('BLOQUEADOR ramo: padrao=' || padrao || ' sem_ramo=' || sem_ramo || ' inventados=' || inventados
               || ' antigas=' || antigas || ' resgate=' || resgate || ' abertos=' || abertos)::int::text
       end as resultado
  from (
    select (select a.atthasdef from pg_attribute a
             where a.attrelid = 'public.shops'::regclass and a.attname = 'ramos') as padrao,
           (select count(*) from public.shops where cardinality(ramos) = 0) as sem_ramo,
           (select count(*) from dz23_public_projection.barber_catalog_profiles
             where shop_id is null and cardinality(ramos) > 0) as inventados,
           (select count(*) from unnest(array['public.create_shop_with_owner(text, text, text)',
                                              'private.create_shop_with_owner(text, text, text)',
                                              'public.redeem_pre_registration_claim(text, uuid)',
                                              'public.redeem_pre_registration_claim_scoped(text, uuid, text)',
                                              'public.redeem_shop_claim_invite(text, uuid)']) r
             where to_regprocedure(r) is not null) as antigas,
           count(*) filter (where has_function_privilege('service_role', r, 'EXECUTE')) as resgate,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('authenticated', r, 'EXECUTE')) as abertos
      from unnest(array['public.redeem_pre_registration_claim(text, uuid, text[])',
                        'public.redeem_shop_claim_invite(text, uuid, text[])']) r
  ) passo191;
-- 145) TRAVA: a anonimização leva o registro do número (20261124003279 e 003407, roteiro itens 1.131 e 1.145).
--      Dá ERRO se a regra do número parado falta, está aberta à API, ou se a tabela saiu da lista. Certo = "ok".
select case
         when regra and not api and lista then 'ok: ficha a conferir em vigor e na lista da anonimização'
         else ('BLOQUEADOR numero: regra=' || regra || ' api=' || api || ' lista=' || lista)::int::text
       end as resultado
  from (
    select to_regprocedure('public.brizu_fichas_a_conferir(uuid[])') is not null as regra,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_fichas_a_conferir(uuid[])'), 'EXECUTE')
             or has_function_privilege('authenticated', to_regprocedure('public.brizu_fichas_a_conferir(uuid[])'), 'EXECUTE'),
             false) as api,
           exists (select 1 from private.lgpd_decisao_por_tabela() d where d.tabela = 'private.brizu_ficha_numero') as lista
  ) passo145;

-- 170) TRAVA: o recibo do cliente só para quem tem conta (20261124003430, roteiro item 1.170). Certo = "ok".
select case
         when conta and not anonimo then 'ok: recibo do cliente só com conta'
         else ('BLOQUEADOR recibo: conta=' || conta || ' anonimo=' || anonimo)::int::text
       end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_meu_recibo(uuid)'), 'EXECUTE'),
                    false) as conta,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_meu_recibo(uuid)'), 'EXECUTE'), false)
             or coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_meus_recibos(uuid[])'), 'EXECUTE'),
                         false) as anonimo
  ) passo170;

-- 167) TRAVA: o emitente do cupom só para quem tem conta, e o ajudante fechado (20261124003427, roteiro item
-- 1.167). Certo = "ok".
select case
         when conta and not anonimo and not ajudante then 'ok: emitente do cupom fechado'
         else ('BLOQUEADOR emitente: conta=' || conta || ' anonimo=' || anonimo || ' ajudante=' || ajudante)::int::text
       end as resultado
  from (
    select coalesce(has_function_privilege('authenticated',
             to_regprocedure('public.brizu_emitente_da_comanda(uuid)'), 'EXECUTE'), false) as conta,
           coalesce(has_function_privilege('anon',
             to_regprocedure('public.brizu_emitente_da_comanda(uuid)'), 'EXECUTE'), false) as anonimo,
           coalesce(has_function_privilege('authenticated',
             to_regprocedure('private.brizu_emitente(uuid)'), 'EXECUTE'), false) as ajudante
  ) passo167;

-- 200) TRAVA: a anotação do horário e a observação da fila de espera fora da API (20261124003460, 20261124003514 e 20261124003590, roteiro item 1.200)
--      e o código de chegada só para a equipe (20261124003580, item 1.308).
--      Dá ERRO se authenticated ou anon lê a coluna notes de uma das duas ou o código, se a função dele falta ou não recusa o suporte, se o servidor deixou de ler, se alguma outra coluna ficou
--      sem leitura (coluna nova sem GRANT: a tela que a pede mostra erro), se a visão da equipe falta ou aceita gravação,
--      ou se a definição dela não é a esperada (mostraria a observação ao suporte ou a quem não é da equipe).
--      O texto esperado foi tirado no Postgres 17. Em outra versão, texto diferente não é erro: o passo pede para CONFERIR À MÃO.
--      Sem a condição da equipe, sem a do suporte ou com OR ou UNION, é erro em qualquer versão.
select case when not aberta and codigo and servidor and faltam is null and visao and not texto and versao <> 17
            then 'CONFERIR À MÃO: o Postgres aqui é o ' || versao || ' e pode escrever a visão fila_de_espera de outro jeito. Compare o '
                 || 'pg_get_viewdef dela com a 20261124003590: só a equipe, e a observação vazia para o suporte'
            when not aberta and codigo and servidor and faltam is null and visao and texto
            then 'ok: anotação do horário só no servidor, observação da fila e código de chegada só para a equipe; as outras colunas continuam lendo'
            else ('BLOQUEADOR anotação do horário e da fila: aberta=' || aberta || ' codigo=' || codigo || ' servidor=' || servidor || ' visao=' || visao || ' texto=' || texto
                  || ' colunas sem leitura=' || coalesce(faltam, 'nenhuma'))::int::text
       end as resultado
  from (
    select bool_or(has_column_privilege('authenticated', t.tabela, 'notes', 'SELECT')
                   or has_any_column_privilege('anon', t.tabela, 'SELECT'))
             or has_column_privilege('authenticated', 'public.appointments', 'check_in_token', 'SELECT') as aberta,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_codigo_do_checkin(uuid)')) like '%OR private.brizu_em_suporte()%'
                    and has_function_privilege('authenticated', to_regprocedure('public.brizu_codigo_do_checkin(uuid)'), 'EXECUTE')
                    and not has_function_privilege('anon', to_regprocedure('public.brizu_codigo_do_checkin(uuid)'), 'EXECUTE'), false) as codigo,
           bool_and(has_column_privilege('service_role', t.tabela, 'notes', 'SELECT')) as servidor,
           coalesce(has_table_privilege('authenticated', to_regclass('public.fila_de_espera'), 'SELECT')
                    and not has_any_column_privilege('authenticated', to_regclass('public.fila_de_espera'), 'INSERT, UPDATE')
                    and not has_any_column_privilege('anon', to_regclass('public.fila_de_espera'), 'SELECT')
                    and (select c.reloptions @> array['security_barrier=true', 'security_invoker=false']
                           from pg_class c where c.oid = to_regclass('public.fila_de_espera'))
                    -- as três funções pela identidade, e não pelo nome escrito
                    and (select count(distinct d.refobjid) from pg_depend d join pg_rewrite r on r.oid = d.objid
                          where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_proc'::regclass
                            and r.ev_class = to_regclass('public.fila_de_espera')
                            and d.refobjid in (to_regprocedure('private.brizu_em_suporte()'), to_regprocedure('public.is_shop_staff(uuid,uuid)'),
                                               to_regprocedure('auth.uid()'))) = 3
                    and pg_get_viewdef(to_regclass('public.fila_de_espera')) !~* '\m(or|union)\M', false) as visao,
           -- a definição inteira, sem espaços nem parênteses: um OR a mais abriria a fila a quem não é da equipe, e outra coluna
           -- levaria a observação ao suporte. O nome do esquema também sai, porque depende do search_path
           -- de quem roda. Quem mudar a visão muda este texto junto: tests/unit/pos-voo-migracoes.test.ts cobra
           coalesce(regexp_replace(pg_get_viewdef(to_regclass('public.fila_de_espera')), '\m(public|private|auth|f)\.|\s+|[();]', '', 'g')
                        = 'SELECTid,shop_id,client_id,service_id,professional_id,window_start,window_end,status,offered_at,offered_appointment_id,'
                          || 'CASEWHENNOTSELECTbrizu_em_suporteASbrizu_em_suporteTHENnotesELSENULL::textENDASnotes,created_at,updated_at,pedido_por'
                          || 'FROMbarber_waiting_listfWHEREis_shop_staffshop_id,SELECTuidASuid', false) as texto,
           current_setting('server_version_num')::int / 10000 as versao,
           (select string_agg(a.attrelid::regclass || '.' || a.attname, ', ' order by a.attrelid, a.attnum)
              from pg_attribute a
             where a.attrelid in ('public.appointments'::regclass, 'public.barber_waiting_list'::regclass)
               and a.attnum > 0 and not a.attisdropped and a.attname <> 'notes'
               and not (a.attrelid = 'public.appointments'::regclass and a.attname = 'check_in_token')
               and not has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')) as faltam
      from (values ('public.appointments'::regclass), ('public.barber_waiting_list'::regclass)) t (tabela)
  ) passo200;

-- 154) TRAVA: o segundo fator é exigido no banco (20261124003414). Dá ERRO se a regra saiu de brizu_sessao_viva, se o gatilho do
--      aplicativo removido falta, ou se o navegador alcança uma das funções que só o servidor pode chamar.
select case when coalesce(viva like '%brizu_sessao_confirmada%', false) and gatilho and app and abertas = 0 and servidor = 7
            then 'ok: conta com segundo fator só abre depois dele'
            else ('BLOQUEADOR segundo fator: na_sessao=' || coalesce(viva like '%brizu_sessao_confirmada%', false) || ' gatilho=' || gatilho
                  || ' app=' || app || ' abertas=' || abertas || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select pg_get_functiondef(to_regprocedure('public.brizu_sessao_viva()')) as viva,
           exists (select 1 from pg_trigger where tgrelid = 'auth.mfa_factors'::regclass and tgname = 'zz_brizu_fator_removido'
                      and tgenabled = 'O') as gatilho,
           coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_segundo_fator_pendente()'), 'EXECUTE'), false) as app,
           count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')
                               or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as abertas,
           count(*) filter (where has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_sessao_por_chave', 'brizu_segundo_fator_da_conta', 'brizu_pedir_codigo_do_segundo_fator',
                         'brizu_conferir_codigo_do_segundo_fator', 'brizu_desligar_codigo_por_email', 'brizu_remover_chave',
                         'brizu_usar_codigo_de_recuperacao')
  ) passo154;

-- 155) TRAVA: códigos de recuperação só pelo servidor, e a confirmação das ações sensíveis só para quem entrou (20261124003415).
select case when abertas = 0 and servidor = 4 and confirma and not anonimo
            then 'ok: códigos de recuperação e confirmação das ações sensíveis'
            else ('BLOQUEADOR códigos de recuperação: abertas=' || abertas || ' servidor=' || servidor || ' confirma=' || confirma
                  || ' anonimo=' || anonimo)::int::text
       end as resultado
  from (
    select count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')
                               or has_function_privilege('authenticated', p.oid, 'EXECUTE')) as abertas,
           count(*) filter (where has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_confirmacao_recente()'), 'EXECUTE'), false) as confirma,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_confirmacao_recente()'), 'EXECUTE'), true) as anonimo
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_gravar_codigos_de_recuperacao', 'brizu_codigos_de_recuperacao_restantes',
                         'brizu_usar_codigo_de_recuperacao', 'brizu_desligar_segundo_fator_perdido')
  ) passo155;

-- 172) TRAVA: o telefone guardado e o pedido de e-mail estão na lista única dos prazos (20261124003432)
select case when coalesce(f like '%private.brizu_conta_guardada%12 months%' and f like '%private.brizu_email_a_confirmar%', false)
            then 'ok: o que a conta guardada e o pedido de e-mail guardam tem prazo'
            else ('BLOQUEADOR prazo da conta guardada: fora da lista do descarte (função '
                  || case when f is null then 'ausente' else 'sem as duas linhas' end || ')')::int::text end as resultado
  from (select pg_get_functiondef(to_regprocedure('private.brizu_descartar_vencidos(integer)')) as f) passo172;

-- 173) TRAVA: exportar clientes confere o login recente e avisa a dona (20261124003433). Dá ERRO se a exportação voltou a não
--      conferir, se a fila dos avisos ficou aberta à API ou se está fora da lista dos prazos.
select case when coalesce(exporta like '%private.brizu_login_recente()%' and exporta like '%clientes.exportados%', false)
             and coalesce(prazos like '%private.brizu_avisos_por_email%', false) and abertas = 0 and servidor = 2
            then 'ok: exportar clientes pede login recente e avisa a dona'
            else ('BLOQUEADOR exportar com login recente: abertas=' || abertas || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select pg_get_functiondef(to_regprocedure('public.brizu_exportar_clientes(uuid,boolean)')) as exporta,
           pg_get_functiondef(to_regprocedure('private.brizu_descartar_vencidos(integer)')) as prazos,
           count(*) filter (where has_function_privilege('anon', n.oid, 'EXECUTE')
                               or has_function_privilege('authenticated', n.oid, 'EXECUTE')) as abertas,
           count(*) filter (where has_function_privilege('service_role', n.oid, 'EXECUTE')) as servidor
      from (values (to_regprocedure('public.brizu_avisos_a_enviar(integer)')),
                   (to_regprocedure('public.brizu_registrar_envio_do_aviso(uuid,text,jsonb,text)'))) n(oid)
  ) passo173;

-- 174) TRAVA: entrada por aparelho novo gera aviso (20261124003434). Dá ERRO se o gatilho das sessões falta ou está desligado, ou se
--      as funções dos aparelhos ficaram com o papel errado.
select case when gatilho and app and not anonimo and servidor and not aberta
            then 'ok: entrada por aparelho novo avisa por e-mail'
            else ('BLOQUEADOR aviso de entrada nova: gatilho=' || gatilho || ' app=' || app || ' anonimo=' || anonimo
                  || ' servidor=' || servidor || ' aberta=' || aberta)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger where tgrelid = 'auth.sessions'::regclass and tgname = 'zz_brizu_entrada_nova'
                      and tgenabled = 'O') as gatilho,
           coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_reconhecer_aparelho(text)'), 'EXECUTE'), false) as app,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_reconhecer_aparelho(text)'), 'EXECUTE'), true) as anonimo,
           coalesce(has_function_privilege('service_role', to_regprocedure('public.brizu_sessao_da_conferencia(uuid)'), 'EXECUTE'), false) as servidor,
           coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_sessao_da_conferencia(uuid)'), 'EXECUTE'), true) as aberta
  ) passo174;

-- 185) TRAVA: resgate de conta (20261124003445). Dá ERRO se falta uma das guardas (a do Auth é criada só quando o papel da migração pode),
--      se a exportação ou o descarte perderam o trecho, ou se alguma função ficou com o papel errado.
select case when guardas = 8 and exporta and prazos and abertas = 0 and servidor = 9 and app = 12
            then 'ok: resgate de conta com as travas ligadas'
            else ('BLOQUEADOR resgate de conta: guardas=' || guardas || ' exporta=' || exporta || ' prazos=' || prazos
                  || ' abertas=' || abertas || ' servidor=' || servidor || ' app=' || app)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger where tgenabled = 'O' and tgname in ('aa_brizu_guarda_credencial',
              'aa_brizu_guarda_identidade', 'aa_brizu_guarda_fator_no_resgate', 'aa_brizu_guarda_loja_no_resgate')) as guardas,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_exportar_clientes(uuid,boolean)')) like '%brizu_loja_travada_por_resgate%', false) as exporta,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_descartar_vencidos(integer)')) like '%private.brizu_resgates%', false) as prazos,
           count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')
                               or (servidor_so and has_function_privilege('authenticated', p.oid, 'EXECUTE'))) as abertas,
           count(*) filter (where servidor_so and has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           count(*) filter (where not servidor_so and has_function_privilege('authenticated', p.oid, 'EXECUTE')) as app
      from (select oid, proname in ('brizu_abrir_pedido_de_resgate', 'brizu_confirmar_pedido_de_resgate', 'brizu_cancelar_resgate_pelo_aviso',
                     'brizu_abrir_conclusao_do_resgate', 'brizu_fechar_resgate', 'brizu_tarefas_do_resgate',
                     'brizu_registrar_mensagem_do_resgate', 'brizu_gravar_link_do_resgate', 'brizu_link_do_resgate_enviado') as servidor_so
              from pg_proc
             where pronamespace = 'public'::regnamespace
               and (proname ~ '^brizu_.*resgate' or proname in ('brizu_buscar_conta_guardada', 'brizu_devolver_conta_pela_plataforma'))) p
  ) passo185;

-- 187) TRAVA: segunda barreira do número (20261124003447). Dá ERRO se o motivo saiu da guarda das credenciais, se a exclusão, o descarte ou o
--      aviso do horário perderam o trecho, se alguma função ficou com o papel errado, ou se sobrou a espera do e-mail (20261124003570).
select case when motivo and exclusao and prazos and horario and sem_espera and servidor = 6 and app = 1 and abertas = 0
            then 'ok: o número sozinho não leva a conta'
            else ('BLOQUEADOR barreira do número: motivo=' || motivo || ' exclusao=' || exclusao || ' prazos=' || prazos || ' horario=' || horario
                  || ' sem_espera=' || sem_espera || ' servidor=' || servidor || ' app=' || app || ' abertas=' || abertas)::int::text
       end as resultado
  from (
    select to_regproc('public.brizu_responder_pedido_do_numero') is null and to_regproc('private.brizu_responde_pelo_numero') is null
           and not exists (select 1 from pg_attribute
                            where attrelid = 'private.brizu_pedidos_do_numero'::regclass and attname = 'libera_em' and not attisdropped) as sem_espera,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_recusa_credencial(uuid,text)')) like '%brizu_recusa_por_numero%', false) as motivo,
           coalesce(pg_get_functiondef(to_regprocedure('public.excluir_conta_de_cliente(uuid,uuid,boolean)')) like '%confirmacao_do_numero_pendente%', false) as exclusao,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_descartar_vencidos(integer)')) like '%private.brizu_pedidos_do_numero%', false) as prazos,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_horarios_a_conferir(uuid[])')) like '%saiu_em%', false) as horario,
           count(*) filter (where servidor_so and has_function_privilege('service_role', p.oid, 'EXECUTE')) as servidor,
           count(*) filter (where not servidor_so and has_function_privilege('authenticated', p.oid, 'EXECUTE')) as app,
           count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE')
                               or (servidor_so and has_function_privilege('authenticated', p.oid, 'EXECUTE'))) as abertas
      from (select oid, proname <> 'brizu_situacao_do_numero' as servidor_so
              from pg_proc
             where pronamespace = 'public'::regnamespace
               and proname in ('brizu_entrada_whatsapp', 'brizu_confirmar_entrada', 'brizu_comecar_conta_vazia', 'brizu_liberar_pelo_numero',
                               'brizu_conta_ficou_sem_porta', 'brizu_numero_recebe', 'brizu_situacao_do_numero')) p
  ) passo187;

-- 189) TRAVA: aceite dos termos com versão (20261124003449). Dá ERRO se a versão 1 não vale, se termos ou aceites podem ser mudados, se a
--      função da contestação ainda responde "nenhuma" para todos, ou se uma função daqui ficou aberta a quem não deve.
select case when versao = 1 and travas = 4 and contestacao and abertas = 0
            then 'ok: os termos têm versão e o aceite não muda'
            else ('BLOQUEADOR aceite dos termos: versao=' || versao || ' travas=' || travas || ' contestacao=' || contestacao || ' abertas=' || abertas)::int::text
       end as resultado
  from (
    select (select count(*) from public.brizu_termos_versoes where numero = 1 and vale_desde < now()) as versao,
           (select count(*) from pg_trigger where tgenabled in ('O', 'A') and tgqual is null and tgfoid = to_regprocedure('private.brizu_termos_nao_mudam()')
             and (select btrim(regexp_replace(prosrc, '\s+', ' ', 'g')) from pg_proc where oid = tgfoid)
                 = 'BEGIN RAISE EXCEPTION ''termos publicados e aceites não mudam: publique outra versão'' USING ERRCODE = ''42501''; END;'
             -- 27: antes de UPDATE ou DELETE, por linha; 34: antes de TRUNCATE
             and (tgname, tgtype) in (('brizu_termos_nao_mudam', 27), ('brizu_termos_nao_esvaziam', 34)) and tgattr = ''
             and tgrelid in ('public.brizu_termos_versoes'::regclass, 'private.brizu_termos_aceites'::regclass)) as travas,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_termos_aceitos(uuid,timestamp with time zone)')) like '%brizu_termos_aceites%', false) as contestacao,
           (select count(*) from pg_proc p cross join (values ('anon'), ('service_role')) as r (papel)
             where p.pronamespace = 'public'::regnamespace and p.proname in ('brizu_aceitar_termos', 'brizu_meus_termos', 'brizu_publicar_termos')
               and has_function_privilege(r.papel, p.oid, 'EXECUTE')) as abertas
  ) passo189;

-- 214) TRAVA: questionar comissão (20261124003474, roteiro item 1.214). Dá ERRO se a API lê a tabela das perguntas, se quem está
--      logado não executa uma das quatro rotinas, se visitante ou servidor executa, se o gatilho parou ou se a lista perdeu o
--      histórico. Tudo certo = "ok".
select case
         when gatilho and lista and logada = 4 and outros = 0 and not tabela then 'ok: questionar comissão'
         else ('BLOQUEADOR questionar comissão: gatilho=' || gatilho || ' lista=' || lista || ' logada=' || logada
               || ' outros=' || outros || ' tabela=' || tabela)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'zz_questionamento_segue_a_comissao' and tgenabled in ('O', 'A')
                      and tgrelid = 'public.commissions'::regclass) as gatilho,
           (select p.prosrc like '%brizu_questionamentos_de_comissao%' from pg_proc p
             where p.oid = 'public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)'::regprocedure) as lista,
           (select bool_or(has_table_privilege(papel, 'private.brizu_questionamentos_de_comissao',
                                               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel) as tabela,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros
      from unnest(array['public.brizu_questionar_comissao(uuid, text, text)', 'public.brizu_retirar_questionamento(bigint)',
                        'public.brizu_manter_comissao(bigint, text)', 'public.brizu_corrigir_comissao(uuid, integer, text)']) r
  ) passo214;

-- 215) TRAVA: a recepção vende pacote só pelo catálogo (20261124003475, roteiro item 1.215). Dá ERRO se a venda perdeu a
--      conferência da chave, da cortesia ou do preço, se a API grava a chave ou se visitante alcança uma das rotinas.
select case
         when regras and rotinas = 3 and not api and not visitante then 'ok: recepção vende pacote pelo catálogo'
         else ('BLOQUEADOR venda de pacote: regras=' || regras || ' rotinas=' || rotinas || ' api=' || api || ' visitante=' || visitante)::int::text
       end as resultado
  from (
    select (select bool_and(p.prosrc like '%' || c || '%') from pg_proc p,
                   unnest(array['recepcao_vende_pacote', 'cortesia_so_da_gestao', 'preco_so_da_gestao']) c
             where p.oid = 'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)'::regprocedure) as regras,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as rotinas,
           bool_or(has_function_privilege('anon', r, 'EXECUTE')) as visitante,
           (select bool_or(has_column_privilege(papel, 'public.shops', 'recepcao_vende_pacote', 'UPDATE'))
              from unnest(array['anon', 'authenticated']) papel) as api
      from unnest(array['public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
                        'public.brizu_venda_de_pacotes(uuid)',
                        'public.brizu_definir_recepcao_vende_pacote(uuid, boolean)']) r
  ) passo215;

-- 218) TRAVA: telas dos termos (20261124003477). Dá ERRO se o app não puder perguntar, aceitar ou publicar, ou se a pergunta ainda é a antiga.
select case when abertas = 3 and pergunta then 'ok: o app pede o aceite dos termos'
            else ('BLOQUEADOR telas dos termos: abertas=' || abertas || ' pergunta=' || pergunta)::int::text end as resultado
  from (
    select (select count(*) from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.proname in ('brizu_aceitar_termos', 'brizu_meus_termos', 'brizu_publicar_termos')
               and has_function_privilege('authenticated', p.oid, 'EXECUTE')) as abertas,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_meus_termos()')) like '%ja_aceitou%', false) as pergunta
  ) passo218;

-- 220) TRAVA: aparelho a confirmar (20261124003479). Dá ERRO se os horários ainda aparecem sem olhar o aparelho, se o primeiro e-mail da conta
--      não passa pela regra, se a entrada aceita aparelho não provado, ou se a função ficou aberta a quem não entrou.
select case when politica and ficha and email and entrada and not aberta then 'ok: aparelho novo de conta de WhatsApp não vê o que é de antes'
            else ('BLOQUEADOR aparelho a confirmar: politica=' || politica || ' ficha=' || ficha || ' email=' || email || ' entrada=' || entrada || ' aberta=' || aberta)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'appointments'
                    and policyname = 'customers read own appointments' and qual like '%brizu_sessao_ve_desde%') as politica,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_ficha_mostra(uuid,timestamp with time zone)')) like '%brizu_sessao_ve(%', false) as ficha,
           exists (select 1 from pg_trigger where tgname = 'zz_brizu_primeiro_email_da_conta' and tgrelid = 'auth.users'::regclass and tgenabled in ('O', 'A')) as email,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_entrada_whatsapp(text,text,uuid,text)')) like '%provado_em%', false) as entrada,
           has_function_privilege('anon', 'public.brizu_sessao_ve_desde()', 'EXECUTE') as aberta
  ) passo220;

-- 226) TRAVA: vender produto com baixa (20261124003485, roteiro item 1.226). Dá ERRO se fechar a comanda não baixa o estoque, se
--      falta uma das duas rotinas da gestão, se visitante ou servidor chama alguma ou se a API lê a
--      tabela. Tudo certo = "ok".
select case when baixa and logada = 2 and outros = 0 and not tabela then 'ok: produto vendido sai do estoque'
            else ('BLOQUEADOR 003485: baixa=' || baixa || ', logada=' || logada || ' (esperado 2), outros=' || outros
                  || ', tabela=' || tabela)::int::text end as resultado
  from (
    select coalesce((select bool_and(p.prosrc ~ 'brizu_baixar_produtos_da_comanda') from pg_proc p
                      where p.pronamespace = 'public'::regnamespace and p.proname = 'dz23_close_comanda'), false) as baixa,
           (select bool_or(has_table_privilege(papel, 'private.brizu_vendas_sem_estoque', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel) as tabela,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros
      from unnest(array['public.brizu_vendas_sem_estoque(uuid)', 'public.brizu_conferir_venda_sem_estoque(bigint)']) r
  ) passo226;

-- 238) TRAVA: leituras do aparelho a confirmar (20261124003496). Dá ERRO se alguma leitura do cliente ficou sem o corte, ou se a exportação
--      deste aparelho ficou aberta a quem não é o servidor.
select case when funcoes = 0 and visoes = 3 and politicas = 5 and not aberta then 'ok: nenhuma leitura do cliente escapa do corte'
            else ('BLOQUEADOR leituras do aparelho: funcoes=' || funcoes || ' visoes=' || visoes || ' politicas=' || politicas || ' aberta=' || aberta)::int::text
       end as resultado
  from (
    select (select count(*) from (values ('public.eh_cliente_do_usuario(uuid)'), ('public.brizu_minhas_fichas()'), ('public.brizu_minhas_confirmacoes()'),
                                         ('public.brizu_comprovante_do_sinal(uuid)'), ('public.brizu_agendamentos_com_comprovante(uuid[])'),
                                         ('public.brizu_meus_recibos(uuid[])'), ('public.brizu_meu_recibo(uuid)'),
                                         ('public.brizu_contato_das_minhas_lojas()'), ('public.caller_was_served_by_shop(uuid)'),
                                         ('public.politica_de_cancelamento_do_agendamento(uuid)'), ('public.brizu_meus_consentimentos()'),
                                         ('public.brizu_definir_meu_consentimento(uuid,boolean,text)'), ('public.brizu_definir_canal_de_aviso(text,text)')) as f (nome)
             where coalesce(pg_get_functiondef(to_regprocedure(f.nome)), '') !~ 'brizu_sessao_ve|brizu_ficha_desta_sessao') as funcoes,
           (select count(*) from pg_views where schemaname = 'public' and viewname in ('client_booked_shops', 'client_booked_services', 'client_booked_professionals')
             and definition like '%brizu_sessao_ve_desde%') as visoes,
           (select count(*) from pg_policies where schemaname = 'public' and policyname like 'brizu\_aparelho\_a\_confirmar%' and permissive = 'RESTRICTIVE') as politicas,
           has_function_privilege('authenticated', 'public.brizu_exportar_deste_aparelho(uuid,text)', 'EXECUTE') as aberta
  ) passo238;

-- 239) TRAVA: confirmar o aparelho (20261124003497). Dá ERRO se o aparelho a confirmar ainda exclui a conta ou troca o telefone dela, se
--      falta uma das saídas, ou se as funções do servidor ficaram abertas à API.
select case when exclusao and telefone and desfaz and saidas = 6 and not aberta then 'ok: aparelho novo tem como ser confirmado, e não mexe na conta antes disso'
            else ('BLOQUEADOR confirmar o aparelho: exclusao=' || exclusao || ' telefone=' || telefone || ' desfaz=' || desfaz || ' saidas=' || saidas || ' aberta=' || aberta)::int::text
       end as resultado
  from (
    select coalesce(pg_get_functiondef(to_regprocedure('public.brizu_liberar_pelo_numero(uuid,text,text)')) like '%a_confirmar%', false) as exclusao,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_recusa_por_numero(uuid,text)')) like '%brizu_liberacoes_abertas%', false) as telefone,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_titular_marcar(uuid,boolean)')) like '%brizu_fichas_do_aparelho%', false) as desfaz,
           (select count(*) from (values ('public.brizu_meu_aparelho()'), ('public.brizu_responder_aparelho(uuid,boolean)'), ('public.brizu_codigo_deste_aparelho()'),
                                         ('public.brizu_confirmar_pelo_codigo(uuid,text,boolean)'), ('public.brizu_liberar_credencial(text,text)'),
                                         ('public.brizu_apagar_deste_aparelho()')) as f (nome)
             where has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')) as saidas,
           has_function_privilege('authenticated', 'public.brizu_nome_neste_horario(uuid,uuid,text,text)', 'EXECUTE')
           or has_function_privilege('authenticated', 'public.brizu_aparelho_novo_na_conta(uuid,text)', 'EXECUTE') as aberta
  ) passo239;

-- 251) TRAVA: o endereço segue o número (20261124003513). Dá ERRO se falta ou está desligado um dos gatilhos, se a entrada não confere de
--      novo, ou se ainda há conta que abre com um número que não é o dela.
select case when gatilhos = 2 and entrada = 3 and contas = 0 and pergunta then 'ok: número que saiu da conta não abre mais a conta'
            else ('BLOQUEADOR endereço segue o número: gatilhos=' || gatilhos || ' entrada=' || entrada || ' contas=' || contas || ' pergunta=' || pergunta)::int::text end as resultado
  from (
    select (select count(*) from pg_trigger where tgrelid = 'auth.users'::regclass and tgenabled in ('O', 'A')
              and tgname in ('zz_brizu_endereco_segue_o_numero', 'zz_brizu_troca_solta_o_numero_antigo')) as gatilhos,
           (select count(*) from (values ('public.brizu_conta_do_whatsapp(text)'), ('public.brizu_entrada_whatsapp(text,text,uuid,text)'),
                                         ('public.brizu_confirmar_telefone_whatsapp(uuid,text)')) as f (nome)
             where pg_get_functiondef(to_regprocedure(f.nome)) like '%IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone)%') as entrada,
           (select count(*) from auth.users u where u.email ~ '^wa_[0-9]+@dz23\.local$' and coalesce(u.phone, '') <> '' and u.phone_confirmed_at is not null
              and u.email <> 'wa_' || regexp_replace(u.phone, '[^0-9]', '', 'g') || '@dz23.local') as contas,
           has_function_privilege('service_role', 'public.brizu_numero_serve_para_troca(uuid,text,text)', 'EXECUTE')
           and not has_function_privilege('authenticated', 'public.brizu_numero_serve_para_troca(uuid,text,text)', 'EXECUTE')
           and not has_function_privilege('anon', 'public.brizu_numero_serve_para_troca(uuid,text,text)', 'EXECUTE') as pergunta
  ) passo251;

-- 254) TRAVA: atendimento sem comissão (20261124003516, roteiro item 1.254). Dá ERRO se a API lê a tabela dos pedidos, se quem
--      está logado não executa uma das cinco rotinas, se visitante ou servidor executa, ou se o gatilho parou. Tudo certo = "ok".
select case
         when gatilho and logada = 5 and outros = 0 and not tabela then 'ok: atendimento sem comissão'
         else ('BLOQUEADOR atendimento sem comissão: gatilho=' || gatilho || ' logada=' || logada || ' outros=' || outros
               || ' tabela=' || tabela)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'zz_pedido_de_comissao_segue_o_atendimento' and tgenabled in ('O', 'A')
                      and tgrelid = 'public.appointments'::regclass) as gatilho,
           (select bool_or(has_table_privilege(papel, 'private.brizu_pedidos_de_comissao',
                                               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel) as tabela,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros
      from unnest(array['public.brizu_sem_comissao_minhas(uuid)', 'public.brizu_sem_comissao_da_loja(uuid)',
                        'public.brizu_pedir_comissao(uuid, text)', 'public.brizu_retirar_pedido_de_comissao(bigint)',
                        'public.brizu_responder_pedido_de_comissao(bigint, text, integer)']) r
  ) passo254;

-- 272) TRAVA: comissão de atendimento desfeito (20261124003532, roteiro item 1.272). Dá ERRO se um dos dois gatilhos parou, se
--      concluir de novo deixou de reativar a comissão, se a lista não avisa da devolução ou se a API chama a conta. "ok" = certo.
select case
         when gatilhos = 2 and reativa and avisa and not api then 'ok: comissão de atendimento desfeito'
         else ('BLOQUEADOR comissão de atendimento desfeito: gatilhos=' || gatilhos || ' reativa=' || reativa || ' avisa=' || avisa
               || ' api=' || api)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger
             where tgenabled in ('O', 'A')
               and ((tgname = 'zy_comissao_segue_o_atendimento' and tgrelid = 'public.appointments'::regclass)
                 or (tgname = 'brizu_motivo_do_cancelamento_some' and tgrelid = 'public.commissions'::regclass))) as gatilhos,
           (select prosrc like '%motivo_do_cancelamento = ''atendimento_desfeito''%' from pg_proc
             where oid = 'public.on_appointment_completed()'::regprocedure) as reativa,
           (select bool_and(prosrc like '%brizu_devolvido_da_comissao%') from pg_proc
             where oid in ('public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer)'::regprocedure,
                           'public.brizu_comissoes_resumo(uuid)'::regprocedure)) as avisa,
           (select bool_or(has_function_privilege(papel, 'private.brizu_devolvido_da_comissao(uuid, uuid)', 'EXECUTE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel) as api
  ) passo272;

-- 278) TRAVA: segundo fator só de quem provou (20261124003538). Dá ERRO se falta, está desligado ou mudou um dos gatilhos, se sobrou fator
--      em conta sem e-mail verdadeiro, se o e-mail novo não derruba as sessões a confirmar, se aparelho a confirmar ainda põe e-mail,
--      se "Não fui eu" não tira os fatores, se o resgate ainda tem limite por conta informada, se a espera de 7 dias não trava a conta, se a
--      gestão ainda apaga a pedido de aparelho sem confirmação, ou se as funções novas ficaram abertas à API.
select case when gatilhos = 3 and fatores = 0 and guarda and email and nao_fui_eu and resgate and espera and exclusao and portas = 6
            then 'ok: só quem provou a conta põe segundo fator nela, e quem ficou trancado tem saída'
            else ('BLOQUEADOR segundo fator: gatilhos=' || gatilhos || ' fatores=' || fatores || ' guarda=' || guarda || ' email=' || email
                  || ' nao_fui_eu=' || nao_fui_eu || ' resgate=' || resgate || ' espera=' || espera || ' exclusao=' || exclusao || ' portas=' || portas)::int::text end as resultado
  from (
    -- 23 = por linha, antes, ao inserir e ao mudar; 7 = só ao inserir
    select (select count(*) from pg_trigger t where t.tgenabled in ('O', 'A') and t.tgfoid = to_regprocedure('private.brizu_guarda_fator_novo()')
              and t.tgqual is null
              and ((t.tgrelid = to_regclass('auth.mfa_factors') and t.tgtype = 23)
                   or (t.tgrelid in (to_regclass('public.user_passkeys'), to_regclass('private.brizu_segundo_fator_email')) and t.tgtype = 7))) as gatilhos,
           (select count(*) from auth.mfa_factors f join auth.users u on u.id = f.user_id
             where u.email_confirmed_at is null or coalesce(u.email, '') = '' or u.email ~* '@dz23\.local$') as fatores,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_guarda_fator_novo()')) like '%brizu_recusa_fator_novo(NEW.user_id)%'
             and pg_get_functiondef(to_regprocedure('private.brizu_recusa_fator_novo(uuid)')) like '%aparelho_a_confirmar%', false) as guarda,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_primeiro_email_da_conta()')) like '%DELETE FROM auth.sessions%'
             and pg_get_functiondef(to_regprocedure('public.brizu_liberar_pelo_numero(uuid,text,text)')) like '%IF NOT v_provado THEN%', false) as email,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_so_este_aparelho(uuid,text,text)')) like '%DELETE FROM auth.mfa_factors%', false) as nao_fui_eu,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_abrir_pedido_de_resgate(uuid,text,text,text,text,text,boolean)'))
             not like '%r.informado = v_informado AND%', false) as resgate,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_recusa_credencial(uuid,text)')) like '%brizu_recusa_por_saida(%', false) as espera,
           coalesce(pg_get_functiondef(to_regprocedure('public.lgpd_anonimizar_ficha(uuid,uuid)')) like '%aparelho_sem_confirmacao%'
             and to_regprocedure('public.lgpd_pedir_exclusao_na_loja(uuid,uuid)') is null, false) as exclusao,
           (select count(*) from (values ('public.brizu_recusa_do_segundo_fator(uuid)'), ('public.brizu_saida_do_segundo_fator(uuid)'),
                                         ('public.brizu_pedir_saida_do_segundo_fator(uuid,uuid)'), ('public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)'),
                                         ('public.brizu_cancelar_saida_do_segundo_fator(uuid,boolean)'),
                                         ('public.lgpd_pedir_exclusao_na_loja(uuid,uuid,text)')) as f (nome)
             where has_function_privilege('service_role', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE')) as portas
  ) passo278;

-- 137) TRAVA: a tabela de lembretes aceita os avisos de fim do teste (20261124003399). Tudo certo = uma linha "ok".
select case when count(*) = 1 then 'ok: avisos de fim do teste'
            else ('BLOQUEADOR lembretes do teste, tabelas certas: ' || count(*))::int::text end as resultado
  from pg_constraint
 where conrelid = 'public.brizu_lembretes_cobranca'::regclass and conname = 'brizu_lembretes_cobranca_tipo_check'
   and pg_get_constraintdef(oid) ~ 'teste_em_3_dias.*teste_em_1_dia.*teste_terminou';

-- 619) TRAVA: o teste grátis é de 30 dias nos três lugares que dão o prazo padrão, o documento repetido continua em 3 dias e
--      o aviso do meio do teste é aceito (20261124003619, roteiro item 1.619). Tudo certo = uma linha "ok".
select case when coluna and resgate and painel and teto and aviso then 'ok: teste grátis de 30 dias'
            else ('BLOQUEADOR teste de 30 dias: coluna=' || coluna || ' resgate=' || resgate || ' painel=' || painel
                  || ' teto=' || teto || ' aviso=' || aviso)::int::text end as resultado
  from (
    select coalesce((select pg_get_expr(d.adbin, d.adrelid) ~ '30 days' from pg_attrdef d
              join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
             where d.adrelid = 'public.shops'::regclass and a.attname = 'trial_ends_at'), false) as coluna,
           pg_get_functiondef('public.redeem_pre_registration_claim(text,uuid,text[])'::regprocedure) like '%interval ''30 days''%' as resgate,
           pg_get_functiondef('public.brizu_criar_override(uuid,text,text,text,text,integer,timestamptz,uuid)'::regprocedure)
             like '%interval ''30 days''%' as painel,
           pg_get_functiondef('private.brizu_documento_no_teste_gratis()'::regprocedure) like '%interval ''3 days''%'
             and pg_get_functiondef('private.brizu_teste_gratis_ao_reivindicar()'::regprocedure) like '%interval ''3 days''%' as teto,
           exists (select 1 from pg_constraint where conrelid = 'public.brizu_lembretes_cobranca'::regclass
                    and conname = 'brizu_lembretes_cobranca_tipo_check' and pg_get_constraintdef(oid) ~ 'teste_em_3_dias.*teste_em_1_dia.*teste_terminou.*teste_na_metade') as aviso
  ) passo619;

-- 632) TRAVA: só o servidor lista e decide o pedido de reivindicação, e a fila não é gravada pela pessoa logada
--      (20261124003632, roteiro item 1.632). Tudo certo = uma linha "ok".
select case when rotinas = 2 and fora = 0 and not grava then 'ok: reivindicação conferida pela plataforma'
            else ('BLOQUEADOR reivindicação: rotinas=' || rotinas || ' abertas=' || fora || ' grava=' || grava)::int::text
       end as resultado
  from (
    select count(*) filter (where has_function_privilege('service_role', p.oid, 'EXECUTE')) as rotinas,
           count(*) filter (where has_function_privilege('authenticated', p.oid, 'EXECUTE')
                               or has_function_privilege('anon', p.oid, 'EXECUTE')) as fora,
           has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'INSERT')
             or has_table_privilege('authenticated', 'public.pre_registration_claim_requests', 'UPDATE') as grava
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('brizu_plataforma_decidir_reivindicacao', 'brizu_plataforma_pedidos_de_reivindicacao')
  ) passo632;

-- 149) TRAVA: a vitrine e a reserva online seguem a regra do plano (20261124003410). Dá ERRO e mostra quem ainda decide por
--      plan_status = 'active'. Tudo certo = uma linha "ok".
select case when erradas is null then 'ok: vitrine e reserva seguem a regra do plano'
            else ('BLOQUEADOR vitrine: ' || erradas)::int::text end as resultado
  from (
    select string_agg(x.nome, ', ') as erradas from (
      select n.nspname || '.' || p.proname as nome
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.prokind = 'f'
         and p.prosrc ~ 'plan_status\s*(=|<>|!=|IS DISTINCT FROM|IS NOT DISTINCT FROM)\s*''active'''
         and n.nspname || '.' || p.proname <> 'public.shop_ready_for_bookings'
      union all
      select n.nspname || '.' || c.relname
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'dz23_public_projection') and c.relkind in ('v', 'm')
         and pg_get_viewdef(c.oid) ~ 'plan_status = ''active'''
      union all
      select 'private.brizu_atende_online sem anon'
       where not coalesce(has_function_privilege('anon', to_regprocedure('private.brizu_atende_online(uuid)'), 'EXECUTE'), false)
    ) x
  ) passo149;

-- 149b) TRAVA: a prontidão foi regravada depois da 20261124003410. Dá ERRO com quantos estabelecimentos faltam: com o app
--      ainda parado, repita `select public.brizu_reavaliar_prontidao(2000);` até devolver 0. Tudo certo = "ok".
select case when faltam = 0 then 'ok: prontidão regravada'
            else ('BLOQUEADOR prontidão: faltam ' || faltam)::int::text end as resultado
  from (
    select count(*) as faltam
      from public.shops s left join private.brizu_prontidao_loja pr on pr.shop_id = s.id
     where pr.shop_id is null or pr.reavaliar_em <= now() or pr.refazer
  ) passo149b;

-- 186) TRAVA: documento informado a qualquer momento conta, e a contestação perdida fica registrada (20261124003446). Dá ERRO
--      e mostra o que falta. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: documento e contestação perdida contam'
            else ('BLOQUEADOR documento e contestação: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select f.nome || ' sem a regra nova' as que
          from (values ('private.brizu_documento_de_outro_teste(uuid,text)', 'brizu_contestacoes_perdidas'),
                       ('private.brizu_apagar_testes_gratis_antigos()', 'brizu_contestacoes_perdidas'),
                       ('private.brizu_apagar_testes_gratis_antigos()', 'brizu_assinaturas_de_quem_saiu'),
                       ('private.brizu_teste_gratis_ao_reivindicar()', 'v_documento_usado')) as f(nome, trecho)
         where not exists (select 1 from pg_proc p where p.oid = to_regprocedure(f.nome) and position(f.trecho in p.prosrc) > 0)
        union all
        select 'falta o gatilho em ' || g.tabela
          from (values ('public.shops', 'saiu'), ('public.shops', 'passou'), ('public.stripe_subscriptions', 'saiu')) as g(tabela, fim)
         where not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass(g.tabela)
                              and t.tgname = 'zz_guardar_assinatura_de_quem_' || g.fim and t.tgenabled = 'O')
        union all
        select 'conferência aberta para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel)
         where has_function_privilege(r.papel, 'public.brizu_conferir_contestacoes_perdidas(jsonb,text[],jsonb)', 'EXECUTE')
        union all
        select t.nome || ' aberta para ' || r.papel
          from unnest(array['private.brizu_contestacoes_perdidas', 'private.brizu_assinaturas_de_quem_saiu']) as t(nome),
               unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
         where has_table_privilege(r.papel, t.nome, 'SELECT, INSERT, UPDATE, DELETE')
      ) o
  ) passo186;

-- 210) TRAVA: devolução de mensalidade só pelo servidor, uma aberta por pagamento (20261124003470). Dá ERRO e mostra o que
--      falta. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: devolução de mensalidade reservada antes da Stripe'
            else ('BLOQUEADOR devolução de mensalidade: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'tabela aberta para ' || r.papel as que
          from unnest(array['anon', 'authenticated']) as r(papel)
         where has_any_column_privilege(r.papel, 'public.brizu_devolucoes_do_plano', 'SELECT, INSERT, UPDATE')
            or has_table_privilege(r.papel, 'public.brizu_devolucoes_do_plano', 'DELETE, TRUNCATE')
        union all
        select 'o servidor muda ' || c.coluna
          from unnest(array['shop_id', 'pagamento', 'valor_cents', 'motivo', 'escolha', 'pedida_por']) as c(coluna)
         where has_column_privilege('service_role', 'public.brizu_devolucoes_do_plano', c.coluna, 'INSERT, UPDATE')
        union all
        select 'o servidor apaga' where has_table_privilege('service_role', 'public.brizu_devolucoes_do_plano', 'DELETE, TRUNCATE')
        union all
        select 'função aberta para ' || r.papel
          from unnest(array['anon', 'authenticated']) as r(papel)
          join pg_proc p on p.oid = to_regproc('public.brizu_reservar_devolucao_do_plano')
         where has_function_privilege(r.papel, p.oid, 'EXECUTE')
        union all
        select 'falta a função' where to_regproc('public.brizu_reservar_devolucao_do_plano') is null
        union all
        select 'falta a trava de uma aberta por pagamento'
         where not exists (select 1 from pg_index i where i.indexrelid = to_regclass('public.brizu_devolucoes_do_plano_uma_aberta')
                              and i.indisunique and i.indisvalid)
      ) o
  ) passo210;

-- 250) TRAVA: a busca por texto usa o texto gravado, fechado e em dia (20261124003512). Dá ERRO e mostra o que falta. Se
--      faltar texto: `select private.brizu_refazer_texto_da_busca(array(select id from public.shops),
--      array(select id from public.pre_registered_businesses));`. Tudo certo = uma linha "ok".
select case when abertas is null then 'ok: texto da busca gravado e fechado'
            else ('BLOQUEADOR texto da busca: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'tabela aberta para ' || r.papel as que
          from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
         where has_table_privilege(r.papel, 'private.brizu_busca_texto', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
        union all
        select count(*) || ' perfis sem texto ou com texto velho'
          from public.barber_catalog_profiles_scoped p full join private.brizu_busca_texto b on b.perfil = p.profile_id
         where b.servicos is distinct from private.brizu_normalizar_busca(p.services::text)
            or b.texto is distinct from to_tsvector('simple', coalesce(private.brizu_normalizar_busca(
                 coalesce(p.name, '') || ' ' || coalesce(p.address, '') || ' ' || coalesce(p.neighborhood, '') || ' ' ||
                 coalesce(p.city, '') || ' ' || coalesce(p.state, '') || ' ' || coalesce(p.services::text, '') || ' ' ||
                 public.brizu_ramos_texto(p.ramos)), ''))
        having count(*) > 0
        union all
        select 'falta gatilho em ' || t.tabela
          from (values ('shops', 2), ('services', 4), ('professionals', 4), ('professional_services', 4), ('pre_registered_businesses', 4)) as t(tabela, n)
         where (select count(*) from pg_trigger g where g.tgrelid = to_regclass('public.' || t.tabela)
                   and g.tgname like 'zz\_texto\_da\_busca\_%' and g.tgenabled = 'O') <> t.n
      ) o
  ) passo250;

-- 165) TRAVA: a sessão de suporte só alcança o que foi liberado (20261124003453). Dá ERRO e mostra o que falta: tabela sem
--      a política, trava de credencial ausente, gancho desligado ou rotina que apaga a vencida fora do ar.
select case when abertas is null then 'ok: a sessão de suporte está travada'
            else ('BLOQUEADOR sessão de suporte: ' || abertas)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as abertas
      from (
        select 'tabela ' || c.relname || ' sem a política (rode private.brizu_suporte_fechar_tabelas)' as que
          from pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
           and c.relname <> all (private.brizu_suporte_portas('leitura_sem_loja'))
           and exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polpermissive)
           and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'brizu_no_suporte' and not p.polpermissive)
        union all
        -- visão com os direitos de quem a criou não passa pelas políticas: ou é pública, ou fecha ao suporte por conta própria
        select 'visão ' || c.relname || ' aberta ao suporte'
          from pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
           and has_table_privilege('authenticated', c.oid, 'SELECT') and not has_table_privilege('anon', c.oid, 'SELECT')
           and not coalesce(c.reloptions::text, '') ~ 'security_invoker=(true|on)'
           and pg_get_viewdef(c.oid) not like '%private.brizu_em_suporte()%'
        union all
        select 'falta o gatilho aa_brizu_guarda_identidade em auth.identities'
         where not exists (select 1 from pg_trigger where tgrelid = 'auth.identities'::regclass and tgenabled in ('O', 'A')
                              and tgname = 'aa_brizu_guarda_identidade')
        union all
        select 'falta o gatilho aa_brizu_guarda_segundo_fator em auth.mfa_factors'
         where not exists (select 1 from pg_trigger where tgrelid = 'auth.mfa_factors'::regclass and tgenabled in ('O', 'A')
                              and tgname = 'aa_brizu_guarda_segundo_fator')
        union all
        select 'falta o gatilho aa_brizu_guarda_credencial em auth.users'
         where not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgenabled in ('O', 'A')
                              and tgname = 'aa_brizu_guarda_credencial')
        union all
        select 'falta uma das travas: gancho da API, senha ou segundo fator (a entrada do suporte está fechada)'
         where not private.brizu_suporte_protegido()
        union all
        select 'a sessão do suporte passa como login recente (exportar clientes)'
         where pg_get_functiondef(to_regprocedure('private.brizu_login_recente()')) not like '%NOT private.brizu_em_suporte()%'
        union all
        select 'o suporte aceita os termos no lugar da pessoa (private.brizu_sessao_pode_aceitar)'
         where coalesce(pg_get_functiondef(to_regprocedure('private.brizu_sessao_pode_aceitar()')), '') not like '%NOT private.brizu_em_suporte()%'
        union all
        select 'o computador do suporte vira aparelho da conta (public.brizu_reconhecer_aparelho)'
         where coalesce(pg_get_functiondef(to_regprocedure('public.brizu_reconhecer_aparelho(text)')), '') not like '%OR private.brizu_em_suporte()%'
        union all
        -- tabela que a sessão de suporte lê sem estar escrita na lista, ou de saúde sem estar fechada
        select 'tabela ' || c.relname || ' legível pelo suporte sem decisão'
          from pg_class c join pg_policy p on p.polrelid = c.oid and p.polname = 'brizu_no_suporte'
         where c.relnamespace = 'public'::regnamespace
           and pg_get_expr(p.polqual, p.polrelid) like '%brizu_loja_do_suporte%'
           and (c.relname <> all (private.brizu_suporte_portas('leitura_da_loja') || array['shops'])
                or c.relname = any (private.brizu_suporte_portas('saude')))
        union all
        select 'a ficha do cliente responde ao suporte (' || p.oid::regprocedure || ' sem private.brizu_em_suporte)'
          from pg_proc p
         where p.pronamespace = 'private'::regnamespace and p.proname = 'brizu_ficha_papel'
           and p.prosrc not like '%IF private.brizu_em_suporte() OR %'
        union all
        select 'o suporte lê o que a equipe escreveu no caixa (20261124003574)'
         where has_column_privilege('authenticated', 'public.cash_register_sessions', 'notes', 'SELECT')
            or has_column_privilege('authenticated', 'public.cash_movements', 'reason', 'SELECT')
            or has_any_column_privilege('anon', 'public.cash_register_sessions', 'SELECT')
            or has_any_column_privilege('anon', 'public.cash_movements', 'SELECT')
            or (select count(*) from regexp_matches(coalesce(pg_get_functiondef(to_regprocedure('public.brizu_turnos_do_caixa(uuid)')), ''),
                                                    'NOT \(SELECT private\.brizu_em_suporte\(\)\) THEN (valeu\.explicacao END|s\.notes END|\(\s+SELECT coalesce\(jsonb_object_agg\(m\.id, m\.reason)', 'g')) <> 3
        union all
        select 'o suporte lê texto livre da equipe ou do cliente (20261124003578)'
         where private.brizu_suporte_portas('leitura_da_loja') && array[
                 'barber_schedule_blocks', 'brizu_bloqueios_semanais', 'client_groups', 'equipment', 'finance_entries',
                 'financial_ledger_entries', 'loyalty_redemptions', 'loyalty_transactions', 'nps_responses', 'payment_refunds',
                 'review_notifications', 'stock_movements', 'suppliers']
            or has_column_privilege('authenticated', 'public.barber_no_show_events', 'reason', 'SELECT')
            or has_column_privilege('authenticated', 'public.barber_no_show_events', 'notes', 'SELECT')
            or has_column_privilege('authenticated', 'public.barber_no_show_events', 'motivo_desfeita', 'SELECT')
            or has_any_column_privilege('anon', 'public.barber_no_show_events', 'SELECT')
        union all
        select 'a política do suporte não fecha ' || t || ' (20261124003578)'
          from unnest(array[
                 'barber_schedule_blocks', 'brizu_bloqueios_semanais', 'client_groups', 'equipment', 'finance_entries',
                 'loyalty_redemptions', 'loyalty_transactions', 'nps_responses', 'review_notifications', 'stock_movements',
                 'suppliers']) as t
         where not exists (select 1 from pg_policies p
                            where p.schemaname = 'public' and p.tablename = t and p.policyname = 'brizu_no_suporte'
                              and p.permissive = 'RESTRICTIVE' and p.qual ~ '^\(NOT ' and p.qual like '%brizu_em_suporte%')
        union all
        select 'a função dos bloqueios para o suporte falta ou responde a mais gente (20261124003578)'
         where to_regprocedure('public.brizu_bloqueios_para_o_suporte(uuid)') is null
            or pg_get_functiondef(to_regprocedure('public.brizu_bloqueios_para_o_suporte(uuid)')) not like '%IF NOT private.brizu_em_suporte() OR NOT public.is_shop_member(%'
            or not has_function_privilege('authenticated', to_regprocedure('public.brizu_bloqueios_para_o_suporte(uuid)'), 'EXECUTE')
            or has_function_privilege('anon', to_regprocedure('public.brizu_bloqueios_para_o_suporte(uuid)'), 'EXECUTE')
            or has_function_privilege('service_role', to_regprocedure('public.brizu_bloqueios_para_o_suporte(uuid)'), 'EXECUTE')
        union all
        select 'falta a política dos arquivos guardados'
         where not exists (select 1 from pg_policy where polrelid = 'storage.objects'::regclass and polname = 'brizu_no_suporte')
        union all
        select 'falta a rotina brizu-suporte-vencido'
         where not exists (select 1 from cron.job where jobname = 'brizu-suporte-vencido' and active)
      ) o
  ) passo165;

-- 202) TRAVA: conta com segundo fator só muda credencial com a liberação da sessão que o conferiu (20261124003572). Dá ERRO se falta um
--      dos cinco gatilhos, se o resgate ou o desarme do cadastro não conversam com eles, se desligar o código por e-mail não pede a
--      conferência, se sobrou a liberação de telefone que valia pela conta, ou se a API alcança as liberações.
select case when gatilhos = 5 and vizinhas and not antiga and fechadas
            then 'ok: credencial pede o segundo fator, na sessão que o conferiu'
            else ('BLOQUEADOR 003572: gatilhos=' || gatilhos || ' (esperado 5) vizinhas=' || vizinhas || ' antiga=' || antiga || ' fechadas=' || fechadas)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger where tgenabled in ('O', 'A') and (tgrelid, tgname) in (
              ('auth.users'::regclass, 'ab_brizu_exige_liberacao'), ('auth.users'::regclass, 'ab_brizu_tira_o_segredo'), ('auth.users'::regclass, 'zz_brizu_confere_o_segredo'),
              ('auth.identities'::regclass, 'ab_brizu_exige_liberacao'), ('auth.mfa_factors'::regclass, 'ab_brizu_exige_liberacao'))) as gatilhos,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_abrir_conclusao_do_resgate(text)')) like '%brizu_nova_liberacao(%', false)
             and coalesce(pg_get_functiondef(to_regprocedure('private.brizu_cadastro_desarmar_conta(uuid)')) like '%brizu.desarme%UPDATE auth.users SET encrypted_password%', false)
             and coalesce(pg_get_functiondef(to_regprocedure('public.brizu_desligar_codigo_por_email(uuid,uuid)')) like '%brizu_sessao_provou_o_fator(_user_id, _sessao)%', false) as vizinhas,
           to_regprocedure('public.brizu_liberar_troca_de_telefone()') is not null
             or exists (select 1 from information_schema.columns where table_schema = 'private' and column_name = 'troca_de_telefone_ate') as antiga,
           not has_table_privilege('service_role', 'private.brizu_liberacoes', 'SELECT, INSERT, UPDATE')
             and not has_function_privilege('anon', 'public.brizu_liberar_credencial(text,text)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_liberar_primeiro_email(uuid,text)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_sms_da_troca(uuid,text)', 'EXECUTE')
             and has_function_privilege('service_role', 'public.brizu_sms_da_troca(uuid,text)', 'EXECUTE') as fechadas
  ) passo202;

-- 255) o recibo do cliente leva as formas e a gorjeta (20261124003517, roteiro item 1.255). Certo = "ok".
select case when d like '%brizu_gorjetas%' and d like '%brizu_formas_da_receita%' and d like '%unit_price_cents%'
            then 'ok: recibo do cliente com formas e gorjeta'
            else ('BLOQUEADOR recibo sem formas ou gorjeta: tamanho=' || length(d))::int::text
       end as resultado
  from (select coalesce(pg_get_functiondef(to_regprocedure('public.brizu_meu_recibo(uuid)')), '')
            -- desde a 003609 os dados moram no corpo único
            || coalesce(pg_get_functiondef(to_regprocedure('private.brizu_cupom_dados(uuid)')), '') as d) passo255;

-- 256) denunciar este perfil (20261124003466, roteiro item 1.206). Certo = "ok".
select case when f is not null
             and not has_function_privilege('anon', f, 'EXECUTE')
             and not has_function_privilege('authenticated', f, 'EXECUTE')
             and has_function_privilege('service_role', f, 'EXECUTE')
             and t is not null and c is not null
             and not has_table_privilege('authenticated', t, 'SELECT') and not has_table_privilege('anon', t, 'SELECT')
             and not has_table_privilege('authenticated', c, 'SELECT') and not has_table_privilege('anon', c, 'SELECT')
            then 'ok: denúncia só pelo servidor e tabelas fechadas'
            else ('BLOQUEADOR denúncia de perfil: função=' || coalesce(f::text, 'não existe'))::int::text
       end as resultado
  from (select to_regprocedure('public.brizu_denunciar_perfil(text,text,text,text,text)') as f,
               to_regclass('private.denuncias_de_perfil') as t,
               to_regclass('private.denuncias_de_perfil_contatos') as c) passo256;

-- 150) TRAVA: a reserva sem login não diz que o telefone é de cliente (20261124003411, roteiro item 1.150).
--      Dá ERRO se a recusa antiga voltou, se falta a ficha a conferir ou se o limite de mensagens está aberto à API.
select case
         when nova and not recusa and not api then 'ok: a reserva sem login não revela a conta'
         else ('BLOQUEADOR reserva: nova=' || nova || ' recusa=' || recusa || ' api=' || api)::int::text
       end as resultado
  from (
    select coalesce(bool_or(p.prosrc like '%brizu_ficha_pendente_da_reserva%'), false) as nova,
           -- entre aspas: num comentário da função o código continua citado
           coalesce(bool_or(p.prosrc like '%''phone_linked_to_account''%'), false) as recusa,
           coalesce(has_function_privilege('authenticated',
             to_regprocedure('public.brizu_aviso_da_reserva_liberado(uuid, text)'), 'EXECUTE'), true) as api
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = 'book_appointment_guest'
  ) passo150;

-- 176) TRAVA: os freios da reserva pública valem (20261124003436, roteiro item 1.176).
--      Dá ERRO se a reserva não passa pelo teto do número ou pelo bloqueio, ou se a API alcança o que é só do servidor.
select case
         when teto and bloqueio and sofia and not api then 'ok: a reserva passa pelo teto e pelo bloqueio'
         else ('BLOQUEADOR freios: teto=' || teto || ' bloqueio=' || bloqueio || ' sofia=' || sofia || ' api=' || api)::int::text
       end as resultado
  from (
    select coalesce(bool_or(p.prosrc like '%brizu_freio_do_numero%') filter (where p.proname = 'book_appointment_guest'), false) as teto,
           coalesce(bool_or(p.prosrc like '%brizu_numero_bloqueado%') filter (where p.proname = 'book_appointment_guest'), false)
             and coalesce(bool_or(p.prosrc like '%brizu_numero_bloqueado%') filter (where p.proname = 'book_appointment_customer'), false) as bloqueio,
           coalesce(bool_and(p.prosrc like '%brizu_freio_do_numero%' and p.prosrc like '%brizu_numero_bloqueado%')
                      filter (where p.proname = 'sofia_reservar_por_mensagem'), false) as sofia,
           coalesce(has_function_privilege('authenticated',
                      to_regprocedure('public.brizu_numero_bloqueado(uuid, text)'), 'EXECUTE'), true)
             or coalesce(has_function_privilege('anon',
                      to_regprocedure('public.brizu_numero_bloqueado(uuid, text)'), 'EXECUTE'), true)
             or coalesce(has_function_privilege('anon',
                      to_regprocedure('public.brizu_avisos_do_sino(uuid)'), 'EXECUTE'), true) as api
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('book_appointment_guest', 'book_appointment_customer', 'sofia_reservar_por_mensagem')
  ) passo176;

-- 321) TRAVA: a falta repetida é conferida nas três portas e o cancelamento em lote é só da equipe (20261124003591, roteiro
--      item 1.321). Dá ERRO se uma porta não confere, se o visitante alcança uma função ou se uma tabela está aberta.
select case
         when portas = 3 and funcoes = 6 and tabelas = 3 and not aberta then 'ok: falta repetida e cancelar do número'
         else ('BLOQUEADOR faltas: portas=' || portas || ' funcoes=' || funcoes || ' tabelas=' || tabelas || ' aberta=' || aberta)::int::text
       end as resultado
  from (
    select (select count(distinct p.proname) from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.prosrc like '%brizu_faltou_demais%'
               and p.proname in ('book_appointment_guest', 'book_appointment_customer', 'sofia_reservar_por_mensagem')) as portas,
           (select count(*) from pg_proc p
             where p.pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', p.oid, 'EXECUTE')
               and p.proname in ('brizu_regra_de_faltas', 'brizu_mudar_regra_de_faltas', 'brizu_marcacao_da_ficha',
                                 'brizu_liberar_faltas', 'brizu_cancelar_do_numero', 'brizu_marcar_de_novo')) as funcoes,
           (select count(to_regclass(t)) from unnest(array['private.brizu_registro_da_ficha', 'private.brizu_regra_de_faltas',
                                                           'private.brizu_cancelados_juntos']) t) as tabelas,
           exists (select 1 from pg_proc p
                    where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE')
                      and p.proname in ('brizu_regra_de_faltas', 'brizu_mudar_regra_de_faltas', 'brizu_marcacao_da_ficha',
                                        'brizu_liberar_faltas', 'brizu_cancelar_do_numero', 'brizu_marcar_de_novo'))
             or coalesce((select bool_or(has_table_privilege(r, to_regclass(t), 'SELECT'))
                            from unnest(array['anon', 'authenticated']) r,
                                 unnest(array['private.brizu_registro_da_ficha', 'private.brizu_regra_de_faltas',
                                              'private.brizu_cancelados_juntos']) t), true) as aberta
  ) passo207;

-- 209) TRAVA: o comunicado da plataforma está fechado (20261124003469, roteiro item 1.209).
--      Dá ERRO se falta função, se escrever dispensa o segundo fator, se "Li" vale para quem não é dona ou se algo está aberto.
select case
         when quantas = 13 and fator and dona and not aberto then 'ok: só a super administração escreve, com segundo fator'
         else ('BLOQUEADOR comunicado: funcoes=' || quantas || ' fator=' || fator || ' dona=' || dona || ' aberto=' || aberto)::int::text
       end as resultado
  from (
    select count(*) filter (where n.nspname = 'public' and p.proname in (
             'brizu_comunicado_guardar', 'brizu_comunicado_apagar_rascunho', 'brizu_comunicado_publicar',
             'brizu_comunicado_mudar_fim', 'brizu_comunicado_encerrar', 'brizu_comunicados_da_plataforma',
             'brizu_comunicado_alcance', 'brizu_comunicado_quem_leu', 'brizu_comunicados_do_painel', 'brizu_comunicado_li',
             'brizu_comunicados_ao_cliente', 'brizu_comunicados_a_enviar', 'brizu_registrar_envio_do_comunicado')) as quantas,
           coalesce(bool_or(p.prosrc like '%aal2%') filter (where p.proname = 'brizu_comunicado_exigir_plataforma'), false)
             and count(*) filter (where n.nspname = 'public' and p.prosrc like '%brizu_comunicado_exigir_plataforma%') = 8 as fator,
           coalesce(bool_or(p.prosrc like '%brizu_dona_da_loja%') filter (where p.proname = 'brizu_comunicado_li'), false) as dona,
           coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), true)
             or coalesce(bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) filter (where p.proname in
                  ('brizu_comunicados_a_enviar', 'brizu_registrar_envio_do_comunicado', 'brizu_comunicados_ao_cliente')), true) as aberto
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private') and p.proname ~ '^brizu_(comunicado|registrar_envio_do_comunicado)'
  ) passo209;

-- 225) TRAVA: o retorno sugerido está fechado e a campanha respeita os 7 dias (20261124003484, roteiro item 1.225).
--      Dá ERRO se falta função ou gatilho, se o envio não confere o aceite, se a campanha não olha os 7 dias, se o registro do atendimento
--      voltou a criar um segundo retorno (o profissional perderia o registro) ou se algo está aberto.
select case
         when quantas = 7 and gatilhos = 2 and aceite and campanha and registro and not aberto then 'ok: convite só com aceite, um por pessoa em 7 dias'
         else ('BLOQUEADOR retorno: funcoes=' || quantas || ' gatilhos=' || gatilhos || ' aceite=' || aceite || ' campanha=' || campanha
               || ' registro=' || registro || ' aberto=' || aberto)::int::text
       end as resultado
  from (
    select count(*) filter (where p.proname in (
             'brizu_abrir_retorno', 'brizu_ajustar_retorno', 'brizu_ligar_retorno_automatico', 'brizu_registrar_envio_do_retorno',
             'brizu_retorno_automatico', 'brizu_retorno_do_atendimento', 'brizu_retornos_a_enviar')) as quantas,
           (select count(*) from pg_trigger t where t.tgname in ('brizu_retorno_ao_concluir', 'brizu_retorno_ao_mudar_prazo')
                                                and t.tgenabled = 'O') as gatilhos,
           coalesce(bool_or(p.prosrc like '%dz23_has_active_marketing_consent%') filter (where p.proname = 'brizu_retorno_impedimento'), false)
             and coalesce(bool_or(p.prosrc like '%brizu_retorno_impedimento%') filter (where p.proname = 'brizu_registrar_envio_do_retorno'), false) as aceite,
           coalesce(bool_or(p.prosrc like '%brizu_divulgacao_recente%') filter (where p.proname = 'dz23_begin_whatsapp_campaign_delivery'), false) as campanha,
           (select coalesce(bool_and(g.prosrc like '%RETORNO_JA_ENVIADO%'), false) from pg_proc g
             where g.pronamespace = 'public'::regnamespace and g.proname = 'brizu_registro_gravar') as registro,
           coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), true)
             or coalesce(bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) filter (where p.proname in
                  ('brizu_retornos_a_enviar', 'brizu_registrar_envio_do_retorno', 'brizu_abrir_retorno')), true)
             or has_table_privilege('authenticated', 'public.recommended_returns', 'SELECT') as aberto
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and p.proname in ('brizu_abrir_retorno', 'brizu_ajustar_retorno', 'brizu_ligar_retorno_automatico', 'brizu_registrar_envio_do_retorno',
             'brizu_retorno_automatico', 'brizu_retorno_do_atendimento', 'brizu_retornos_a_enviar', 'brizu_retorno_impedimento',
             'dz23_begin_whatsapp_campaign_delivery')
  ) passo225;

-- 188) TRAVA: a confirmação do número está dentro da reserva e fechada à API (20261124003448, roteiro item 1.188).
--      Dá ERRO se falta função, se uma migração posterior recriou a reserva sem a exigência, ou se algo está aberto.
select case
         when quantas = 8 and exige and liga and conta and not aberto then 'ok: confirmação do número dentro da reserva'
         else ('BLOQUEADOR confirmacao: funcoes=' || quantas || ' exige=' || exige || ' liga=' || liga || ' conta=' || conta
               || ' aberto=' || aberto)::int::text
       end as resultado
  from (
    select count(*) filter (where p.proname in (
             'brizu_conexao_da_prova', 'brizu_confirmacao_do_numero', 'brizu_gravar_conexao_da_prova', 'brizu_ligar_confirmacao_do_numero',
             'brizu_pedir_prova_do_numero', 'brizu_receber_prova_do_numero', 'brizu_reservar_com_prova', 'brizu_situacao_da_prova')) as quantas,
           coalesce(bool_or(p.prosrc like '%brizu_prova_exigida%') filter (where p.proname = 'book_appointment_guest'), false) as exige,
           coalesce(bool_or(p.prosrc like '%brizu.confere_numero%') filter (where p.proname = 'book_appointment_guest_com_reserva'), false) as liga,
           coalesce(bool_or(p.prosrc like '%numero_provado%') filter (where p.proname = 'brizu_freio_do_numero'), false) as conta,
           coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), true)
             or coalesce(bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) filter (where p.proname not in
                  ('brizu_confirmacao_do_numero', 'brizu_ligar_confirmacao_do_numero')), true)
             or has_table_privilege('service_role', 'private.brizu_prova_do_numero', 'SELECT') as aberto
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and p.proname in ('brizu_conexao_da_prova', 'brizu_confirmacao_do_numero', 'brizu_gravar_conexao_da_prova',
             'brizu_ligar_confirmacao_do_numero', 'brizu_pedir_prova_do_numero', 'brizu_receber_prova_do_numero',
             'brizu_reservar_com_prova', 'brizu_situacao_da_prova', 'brizu_freio_do_numero', 'book_appointment_guest',
             'book_appointment_guest_com_reserva')
  ) passo188;

-- 110) TRAVA: o fuso só muda pela troca, que leva junto os horários (20261124003548, roteiro item 1.110).
--      Dá ERRO se falta função ou gatilho, se a trava de um fuso só voltou (alguém reaplicou a 001480), se há fuso fora da lista ou se
--      quem não é da conta consegue chamar.
select case
         when quantas = 3 and gatilhos = 5 and lista and not antiga and dona and not aberto then 'ok: o fuso só muda pela troca'
         else ('BLOQUEADOR fuso: funcoes=' || quantas || ' gatilhos=' || gatilhos || ' lista=' || lista || ' antiga=' || antiga
               || ' dona=' || dona || ' aberto=' || aberto)::int::text
       end as resultado
  from (
    select count(*) filter (where n.nspname = 'public') as quantas,
           (select count(*) from pg_trigger t where t.tgname in ('brizu_fuso_so_pela_troca', 'a0_fuso_antigo') and t.tgenabled = 'O'
              and t.tgrelid::regclass::text <> 'private.brizu_ausencias') as gatilhos,
           exists (select 1 from pg_constraint c where c.conrelid = 'public.shops'::regclass and c.conname = 'shops_fuso_chk'
                                                  and c.convalidated) as lista,
           exists (select 1 from pg_constraint c where c.conrelid = 'public.shops'::regclass and c.conname = 'shops_timezone_unico_chk')
             or exists (select 1 from pg_trigger t where t.tgname = 'trg_shops_fuso_unico') as antiga,
           coalesce(bool_or(p.prosrc like '%brizu_dona_da_loja%') filter (where p.proname = 'brizu_fuso_porta'), false) as dona,
           coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), true)
             or coalesce(bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                         filter (where p.proname = 'brizu_lembretes_da_troca'), true)
             or has_table_privilege('service_role', 'private.brizu_troca_de_fuso', 'SELECT') as aberto
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and p.proname in ('brizu_previa_da_troca_de_fuso', 'brizu_trocar_fuso_da_loja', 'brizu_lembretes_da_troca', 'brizu_fuso_porta')
  ) passo110;

-- 207) TRAVA: quem tem só a senha não tranca a dona fora (20261124003577). Dá ERRO se falta um dos cinco gatilhos, se o registro dos
--      links do servidor não entra na limpeza, se a saída de 7 dias deixa a senha antiga valendo, ou se alguém além do servidor chama as
--      funções.
select case when gatilhos = 5 and limpeza and sem_senha and fechadas
            then 'ok: a sessão nascida do e-mail tem o limite dela'
            else ('BLOQUEADOR 003577: gatilhos=' || gatilhos || ' (esperado 5) limpeza=' || limpeza || ' sem_senha=' || sem_senha || ' fechadas=' || fechadas)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger where tgenabled in ('O', 'A') and (tgrelid, tgname) in (
              ('auth.users'::regclass, 'zz_brizu_link_do_email_aceito'), ('auth.users'::regclass, 'zz_brizu_terminar_recuperacao'),
              ('auth.sessions'::regclass, 'aa_brizu_recusar_entrada_na_recuperacao'), ('auth.sessions'::regclass, 'zz_brizu_marcar_sessao_do_email'),
              ('auth.sessions'::regclass, 'aa_brizu_segurar_sessao_da_recuperacao'))) as gatilhos,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_descartar_vencidos(integer)')) like '%brizu_links_do_servidor%', false) as limpeza,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)')) like '%brizu_comecar_recuperacao%', false) as sem_senha,
           not has_table_privilege('service_role', 'private.brizu_sessoes_do_email', 'SELECT, INSERT, UPDATE, DELETE')
             and not has_table_privilege('service_role', 'private.brizu_links_do_servidor', 'SELECT, INSERT, UPDATE, DELETE')
             and not has_function_privilege('authenticated', 'public.brizu_tentativa_do_fator(uuid,uuid,text,text)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_registrar_link_do_servidor(text)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_registrar_codigo_do_servidor(uuid,text)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_sessao_em_recuperacao(uuid)', 'EXECUTE')
             and has_function_privilege('service_role', 'public.brizu_registrar_codigo_do_servidor(uuid,text)', 'EXECUTE')
             and has_function_privilege('service_role', 'public.brizu_sessao_em_recuperacao(uuid)', 'EXECUTE')
             and has_function_privilege('service_role', 'public.brizu_tentativa_do_fator(uuid,uuid,text,text)', 'EXECUTE')
             and has_function_privilege('service_role', 'public.brizu_registrar_link_do_servidor(text)', 'EXECUTE') as fechadas
  ) passo207;

-- 227) TRAVA: clube de assinatura do cliente (20261124003486, roteiro item 1.227). Dá ERRO se falta um dos quatro gatilhos, se
--      a API lê ou grava os períodos e os usos, se visitante ou servidor executa uma das seis rotinas da tela ou se quem
--      está logado não executa. Tudo certo = "ok".
select case
         when gatilhos = 4 and not tabelas and logada = 6 and outros = 0 then 'ok: clube de assinatura'
         else ('BLOQUEADOR clube: gatilhos=' || gatilhos || ' tabelas=' || tabelas || ' logada=' || logada || ' outros=' || outros)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger
             where tgenabled = 'O' and (tgrelid, tgname) in (
               ('public.appointments'::regclass, 'zz_clube_no_atendimento'), ('public.appointments'::regclass, 'zz_comissao_do_clube'),
               ('public.subscription_plans'::regclass, 'subscription_plans_beneficios'),
               ('public.finance_entries'::regclass, 'brizu_receita_do_clube_so_servidor'))) as gatilhos,
           (select bool_or(has_table_privilege(papel, tabela, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) papel,
                   unnest(array['private.periodos_do_clube', 'private.usos_do_clube', 'private.valores_do_uso_do_clube']) tabela) as tabelas,
           count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros
      from unnest(array['public.brizu_incluir_no_clube(uuid, uuid, uuid, text, uuid)', 'public.brizu_receber_clube(uuid, text, date, uuid)',
                        'public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid)',
                        'public.brizu_clubes_do_estabelecimento(uuid)', 'public.brizu_servico_do_clube_na_comanda(uuid, uuid)',
                        'public.brizu_meus_clubes()']) r
  ) passo227;

-- 133) TRAVA: as filas não guardam telefone nem texto de envio concluído, e o "apagar para todos" está instalado (20261124003369)
select case
         when sobra = 0 and travas = 6 then 'ok: filas sem conteúdo de envio concluído e apagar para todos instalado'
         else ('BLOQUEADOR cópias da mensagem: concluidos_com_conteudo=' || sobra || ', gatilhos=' || travas || ' de 6')::int::text
       end as resultado
  from (
    select (select count(*) from public.outbox_events where status = 'DELIVERED' and payload ?| array['to', 'text']) as sobra,
           (select count(*) from pg_trigger
             where tgname in ('brizu_envio_concluido', 'brizu_copias_da_mensagem', 'brizu_copias_da_mensagem_apagada',
                              'brizu_apagada_nao_volta', 'brizu_copias_do_destinatario', 'brizu_copias_do_pedido')
               and tgenabled <> 'D') as travas
  ) passo133;

-- 177) TRAVA: a lista de apagamentos é gravada de hora em hora e só o servidor a lê (20261124003437). Que o
-- arquivo chega à pasta permanente confere-se no servidor (roteiro, item 1.177).
select case
         when fechada and rotina = 1 then 'ok: lista de apagamentos fechada ao navegador e agendada'
         else ('BLOQUEADOR lista de apagamentos: fechada=' || fechada || ', rotina=' || rotina)::int::text
       end as resultado
  from (
    select not has_function_privilege('anon', 'public.brizu_lista_de_apagamentos()', 'execute')
           and not has_function_privilege('authenticated', 'public.brizu_lista_de_apagamentos()', 'execute') as fechada,
           (select count(*) from cron.job where jobname = 'brizu-lista-de-apagamentos' and active) as rotina
  ) passo177;

-- 290) TRAVA: a retenção reparte o lote entre os estabelecimentos e respeita a conversa segurada no aviso (20261124003554)
select case
         when prosrc like '%PARTITION BY v.shop_id%' and prosrc like '%c.segurar_ate >= now()%'
           then 'ok: aviso de conversa segurada fica e o lote é repartido entre os estabelecimentos'
         -- o texto leva o nome da função para não ser constante: constante o Postgres converteria já na análise
         else ('BLOQUEADOR retenção das conversas: falta a 20261124003554 em ' || oid::regprocedure)::int::text
       end as resultado
  from pg_proc where oid = 'public.brizu_apagar_conversas_vencidas(integer)'::regprocedure;

-- 274) TRAVA: o prazo das filas de eventos está na rotina de descarte e fora da API (20261124003535, item 1.274).
select case when ligado and not exposto and indice
            then 'ok: filas de eventos com prazo de guarda'
            else ('BLOQUEADOR filas de eventos: ligado=' || ligado || ' exposto=' || exposto || ' indice=' || indice)::int::text
       end as resultado
  from (
    select coalesce(position('brizu_podar_filas' in pg_get_functiondef(
             to_regprocedure('private.brizu_descartar_vencidos(integer)'))) > 0, false) as ligado,
           coalesce(has_function_privilege('authenticated', to_regprocedure('private.brizu_podar_filas(integer)'), 'EXECUTE')
             or has_function_privilege('anon', to_regprocedure('private.brizu_podar_filas(integer)'), 'EXECUTE'), false) as exposto,
           to_regclass('public.brizu_conciliacoes_outbox_idx') is not null as indice
  ) passo274;
-- 304) TRAVA: chave de acesso de conta com segundo fator só muda na sessão que o conferiu (20261124003575). Dá ERRO se o servidor ainda grava,
--      apaga ou troca a chave direto na tabela, se perdeu a gravação do uso, se a API alcança as funções ou se sobrou a remoção antiga.
select case when funcoes = 3 and not aberta and not direta and uso and not antiga then 'ok: chave de acesso pede o segundo fator, e só há uma porta'
            else ('BLOQUEADOR 003575: funcoes=' || funcoes || ' (esperado 3) aberta=' || aberta || ' direta=' || direta || ' uso=' || uso || ' antiga=' || antiga)::int::text
       end as resultado
  from (
    select count(*) filter (where has_function_privilege('service_role', f, 'EXECUTE')) as funcoes,
           coalesce(bool_or(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')), true) as aberta,
           has_table_privilege('service_role', 'public.user_passkeys', 'DELETE') or has_any_column_privilege('service_role', 'public.user_passkeys', 'INSERT')
             or has_column_privilege('service_role', 'public.user_passkeys', 'user_id', 'UPDATE') or has_column_privilege('service_role', 'public.user_passkeys', 'credential_id', 'UPDATE')
             or has_column_privilege('service_role', 'public.user_passkeys', 'public_key', 'UPDATE') as direta,
           has_column_privilege('service_role', 'public.user_passkeys', 'counter', 'UPDATE')
             and has_column_privilege('service_role', 'public.user_passkeys', 'last_used_at', 'UPDATE') as uso,
           to_regprocedure('public.brizu_remover_chave(uuid,uuid)') is not null as antiga
      from unnest(array[to_regprocedure('public.brizu_chave_pede_fator(uuid,uuid)'), to_regprocedure('public.brizu_remover_chave(uuid,uuid,uuid)'),
                        to_regprocedure('public.brizu_cadastrar_chave(uuid,uuid,text,text,bigint,text[],text)')]) as f
     where f is not null
  ) passo304;

-- 305) TRAVA: resgate com a caixa provada (20261124003576). Dá ERRO se o teto por e-mail voltou a valer para quem abriu o link, se ele sumiu para
--      os outros, se sobrou a função antiga ou se a API alcança a nova.
select case when caixa and teto and servidor and not aberta and not antiga then 'ok: quem prova a caixa pede o resgate, e o teto por e-mail continua'
            else ('BLOQUEADOR 003576: caixa=' || caixa || ' teto=' || teto || ' servidor=' || servidor || ' aberta=' || aberta || ' antiga=' || antiga)::int::text
       end as resultado
  from (
    select coalesce(d like '%IF _caixa_provada IS NOT TRUE%' and d like '%CASE WHEN _caixa_provada THEN ''pedido''%', false) as caixa,
           coalesce(d like '%r.email_novo = v_novo%>= 5%', false) as teto,
           coalesce(has_function_privilege('service_role', f, 'EXECUTE') and has_function_privilege('service_role', g, 'EXECUTE'), false) as servidor,
           coalesce(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
             or has_function_privilege('anon', g, 'EXECUTE') or has_function_privilege('authenticated', g, 'EXECUTE'), true) as aberta,
           to_regprocedure('public.brizu_abrir_pedido_de_resgate(uuid,text,text,text,text,text)') is not null as antiga
      from (select f, pg_get_functiondef(f) as d, to_regprocedure('public.brizu_desistir_do_resgate_sem_envio(uuid)') as g
              from to_regprocedure('public.brizu_abrir_pedido_de_resgate(uuid,text,text,text,text,text,boolean)') as f) x
  ) passo305;

-- 190) TRAVA: prazo dos termos (20261124003533). Dá ERRO se a reserva do horário não olha a regra, se falta o gatilho da troca de dona, se a
--      pergunta do servidor ficou aberta à API, ou se alguma venda já parou: sem a cláusula publicada, nenhuma pode ter parado.
select case when reserva and faixa and gatilho and servidor and not aberta and paradas = 0 then 'ok: o prazo dos termos está armado, e nenhuma venda parou'
            else ('BLOQUEADOR prazo dos termos: reserva=' || reserva || ' faixa=' || faixa || ' gatilho=' || gatilho || ' servidor=' || servidor || ' aberta=' || aberta || ' paradas=' || paradas)::int::text
       end as resultado
  from (
    -- 20261124003591: a reserva deixou de consultar a liberação direto; agora passa por
    -- private.brizu_cobranca_da_reserva, a única consumidora. O caminho continua provado:
    -- book_appointment_guest_com_reserva chama a cobrança, e a cobrança olha a regra.
    select ((select coalesce(bool_and(pg_get_functiondef(p.oid) like '%brizu_cobranca_da_reserva(%'), false) from pg_proc p
              where p.pronamespace = 'public'::regnamespace and p.proname = 'book_appointment_guest_com_reserva')
            and coalesce(pg_get_functiondef(to_regprocedure('private.brizu_cobranca_da_reserva(uuid,numeric)')) like '%brizu_venda_online_liberada(%', false)
            and (select count(*) from pg_proc p
                  where p.prokind = 'f' and p.oid <> 'public.brizu_venda_online_liberada(uuid)'::regprocedure
                    and pg_get_functiondef(p.oid) like '%brizu_venda_online_liberada(%') = 1) as reserva,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_meus_termos()')) like '%venda_para_em%', false) as faixa,
           exists (select 1 from pg_trigger where tgrelid = 'public.shops'::regclass and tgname = 'zz_brizu_termos_dona_mudou' and tgenabled in ('O', 'A')) as gatilho,
           has_function_privilege('service_role', 'public.brizu_venda_online_liberada(uuid)', 'EXECUTE')
           and has_function_privilege('service_role', 'public.brizu_avisar_prazo_dos_termos()', 'EXECUTE') as servidor,
           has_function_privilege('authenticated', 'public.brizu_venda_online_liberada(uuid)', 'EXECUTE')
           or has_function_privilege('authenticated', 'public.brizu_avisar_prazo_dos_termos()', 'EXECUTE') as aberta,
           (select count(*) from public.shops s where private.brizu_termos_prazo(s.id) <= now()) as paradas
  ) passo190;

-- 223) TRAVA: o profissional só conclui no dia do atendimento ou depois, e quem concluiu aparece (20261124003482, roteiro item
-- 1.223). Dá ERRO se uma migração posterior recriou uma das três funções sem a regra.
select case when dia and historico and comissao then 'ok: conclusão no dia, com quem concluiu'
            else ('BLOQUEADOR conclusão: dia=' || dia || ' historico=' || historico || ' comissao=' || comissao)::int::text
       end as resultado
  from (
    select pg_get_functiondef('public.complete_appointment_with_consumption(uuid,uuid)'::regprocedure) like '%appointment_day_not_reached%' as dia,
           pg_get_functiondef('public.brizu_historico_do_atendimento(uuid)'::regprocedure) like '%recorded_by%' as historico,
           pg_get_functiondef('public.brizu_comissoes_lista(uuid,uuid,text,timestamptz,uuid,integer)'::regprocedure) like '%concluido_por%' as comissao
  ) passo223;

-- 78) TRAVA: rotina do bloqueio semanal por repetição (20261124003182, roteiro item 1.78). Dá ERRO se a rotina ainda é
--     a função de uma transação só, se alguém da API a executa, se o agendamento não a chama com CALL ou se a equipe não
--     alcança a rotina do bloqueio avulso. Tudo certo = uma linha "ok".
select case
         when procedimento = 1 and abertas = 0 and agendada = 1 and lanca then 'ok: rotina do bloqueio semanal por repetição'
         else ('BLOQUEADOR bloqueio semanal: procedimento=' || procedimento || ' abertas=' || abertas
               || ' agendada=' || agendada || ' lanca=' || lanca)::int::text
       end as resultado
  from (
    select (select count(*) from pg_proc
             where oid = 'public.brizu_estender_bloqueios_semanais()'::regprocedure and prokind = 'p') as procedimento,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
             where has_function_privilege(papel, 'public.brizu_estender_bloqueios_semanais()', 'EXECUTE')) as abertas,
           (select count(*) from cron.job where jobname = 'brizu-bloqueios-semanais' and active
               and command = 'CALL public.brizu_estender_bloqueios_semanais();') as agendada,
           has_function_privilege('authenticated',
             'public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text)', 'EXECUTE') as lanca
  ) passo78;

-- 156) TRAVA: o profissional bloqueia a própria agenda (20261124003416, roteiro item 1.156). Dá ERRO se falta a coluna,
--      se alguma das quatro rotinas não está só com a sessão logada, ou se a tabela aceita a marca pela API.
--      Tudo certo = uma linha "ok".
with rotinas (rotina) as (
  values ('public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text)'),
         ('public.brizu_desbloquear_minha_agenda(uuid)'),
         ('public.brizu_meus_marcados_no_periodo(uuid, timestamptz, timestamptz)'),
         ('public.brizu_bloqueios_da_equipe_a_ver(uuid)')
)
select case
         when coluna = 1 and logada = 4 and abertas = 0 and guarda then 'ok: profissional bloqueia a própria agenda'
         else ('BLOQUEADOR agenda do profissional: coluna=' || coluna || ' logada=' || logada || ' abertas=' || abertas
               || ' guarda=' || guarda)::int::text
       end as resultado
  from (
    select (select count(*) from pg_attribute where attrelid = 'public.barber_schedule_blocks'::regclass
               and attname = 'pelo_profissional' and attnotnull and not attisdropped) as coluna,
           (select count(*) from rotinas where has_function_privilege('authenticated', rotina, 'EXECUTE')) as logada,
           (select count(*) from rotinas, unnest(array['anon', 'service_role']) as r(papel)
             where has_function_privilege(papel, rotina, 'EXECUTE')) as abertas,
           (select prosrc like '%lancado_pelo_profissional%' from pg_proc
             where oid = 'private.brizu_bloqueio_pela_api()'::regprocedure) as guarda
  ) passo156;

-- 204) TRAVA: o profissional vê quanto ganhou hoje (20261124003464, roteiro item 1.204). Dá ERRO se a rotina não traz o dia
--      ou se o visitante a executa. Tudo certo = uma linha "ok".
select case
         when hoje and logada and not visitante then 'ok: ganhei hoje'
         else ('BLOQUEADOR ganhei hoje: hoje=' || hoje || ' logada=' || logada || ' visitante=' || visitante)::int::text
       end as resultado
  from (
    select pg_get_functiondef('public.brizu_comissoes_minhas(uuid,integer)'::regprocedure) like '%''hoje_quantidade'', count(%' as hoje,
           has_function_privilege('authenticated', 'public.brizu_comissoes_minhas(uuid,integer)', 'EXECUTE') as logada,
           has_function_privilege('anon', 'public.brizu_comissoes_minhas(uuid,integer)', 'EXECUTE') as visitante
  ) passo204;

-- 204b) TRAVA: o profissional no celular (20261124003464, roteiro item 1.204). Dá ERRO se falta uma chave, se o gatilho das
--       chaves sumiu, se o visitante executa as rotinas novas ou se o profissional ainda passa pela porta geral.
select case
         when colunas = 3 and gatilho and logada and not visitante and porta then 'ok: profissional no celular'
         else ('BLOQUEADOR profissional no celular: colunas=' || colunas || ' gatilho=' || gatilho || ' logada=' || logada ||
               ' visitante=' || visitante || ' porta=' || porta)::int::text
       end as resultado
  from (
    select (select count(*) from information_schema.columns
             where table_schema = 'public' and table_name = 'shops'
               and column_name in ('profissional_pausa', 'profissional_folga', 'profissional_atende_sem_hora')) as colunas,
           exists (select 1 from pg_trigger
                    where tgname = 'brizu_chaves_do_profissional_pela_api' and tgrelid = 'public.shops'::regclass) as gatilho,
           has_function_privilege('authenticated', 'public.brizu_atender_agora(uuid,uuid,uuid,text)', 'EXECUTE') as logada,
           has_function_privilege('anon', 'public.brizu_atender_agora(uuid,uuid,uuid,text)', 'EXECUTE')
             or has_function_privilege('anon', 'public.brizu_definir_chaves_do_profissional(uuid,boolean,boolean,boolean,boolean)', 'EXECUTE')
             or has_function_privilege('anon', 'public.brizu_marcados_sob_bloqueios_da_equipe(uuid)', 'EXECUTE')
             as visitante,
           (select count(*) from pg_proc
             where oid in ('public.book_appointment_admin_authorized'::regproc, 'public.brizu_agendar_com_pacote'::regproc)
               and prosrc like '%lock_appointment_actor_scope(%_professional_id) = ''professional''%') = 2 as porta
  ) passo204b;

-- 157) TRAVA: lista de espera que continua (20261124003417, roteiro item 1.157). Dá ERRO se alguém ainda está em "oferecida",
--      se a escolha das ofertas saiu do servidor, ou se sair da lista voltou a exigir plano em dia. Tudo certo = "ok".
select case
         when presos = 0 and servidor and abertas = 0 and saida = 1 then 'ok: lista de espera que continua'
         else ('BLOQUEADOR lista de espera: presos=' || presos || ' servidor=' || servidor || ' abertas=' || abertas
               || ' saida=' || saida)::int::text
       end as resultado
  from (
    select (select count(*) from public.barber_waiting_list where status = 'offered') as presos,
           has_function_privilege('service_role', 'public.brizu_ofertas_da_vaga(uuid, uuid)', 'EXECUTE') as servidor,
           (select count(*) from unnest(array['anon', 'authenticated']) as r(papel)
             where has_function_privilege(papel, 'public.brizu_ofertas_da_vaga(uuid, uuid)', 'EXECUTE')) as abertas,
           (select count(*) from pg_policies where schemaname = 'public' and tablename = 'barber_waiting_list'
               and cmd = 'DELETE' and qual like '%brizu_pode_encerrar%') as saida
  ) passo157;

-- 266) TRAVA: "Estou atrasado" (20261124003527 e 20261124003528, roteiro item 1.266). Dá ERRO se a chave não está protegida, se a API
--      alcança a tabela ou a entrega do aviso, se o aviso genérico continua saindo ou se o cliente movido ainda paga em algum dos
--      quatro caminhos. Tudo certo = uma linha "ok".
select case when chave and tela and servidor and fechada and generico and termina and isenta = 4 then 'ok: estou atrasado'
            else ('BLOQUEADOR estou atrasado: chave=' || chave || ' tela=' || tela || ' servidor=' || servidor || ' fechada=' || fechada
                  || ' generico=' || generico || ' termina=' || termina || ' isenta=' || isenta || ' (esperado 4)')::int::text end as resultado
  from (
    select (select p.prosrc like '%OLD.profissional_atraso%' from pg_proc p
             where p.oid = 'private.brizu_chaves_do_profissional_pela_api()'::regprocedure) as chave,
           (select bool_and(has_function_privilege('authenticated', f.nome, 'EXECUTE') and not has_function_privilege('anon', f.nome, 'EXECUTE'))
              from unnest(array['public.brizu_previa_do_atraso(uuid,integer)', 'public.brizu_avisar_atraso(uuid,integer,jsonb)']) as f(nome)) as tela,
           (select bool_and(has_function_privilege('service_role', f.nome, 'EXECUTE') and not has_function_privilege('authenticated', f.nome, 'EXECUTE')
                            and not has_function_privilege('anon', f.nome, 'EXECUTE'))
              from unnest(array['public.brizu_aviso_do_atraso(jsonb)',
                                'public.brizu_anotar_aviso_do_atraso(jsonb,text)']) as f(nome)) as servidor,
           (select bool_and(not has_table_privilege(r.papel, 'private.brizu_atrasos_do_horario', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as fechada,
           (select p.prosrc like '%brizu.atraso%' from pg_proc p where p.oid = 'public.emit_appointment_event()'::regprocedure) as generico,
           exists (select 1 from pg_trigger where tgname = 'brizu_atraso_termina' and tgrelid = 'public.appointments'::regclass) as termina,
           (select count(*) from pg_proc p where p.prosrc like '%private.brizu_movido_pelo_atraso(%'
              and p.oid in ('public.politica_de_cancelamento_do_agendamento(uuid)'::regprocedure,
                            'private.brizu_motivo_para_nao_remarcar(uuid)'::regprocedure,
                            'private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)'::regprocedure,
                            'public.brizu_gravar_evento_de_falta(uuid,numeric,integer,numeric,text)'::regprocedure)) as isenta
  ) passo266;

-- 268) TRAVA: a hora nova ao remarcar (20261124003529, roteiro item 1.268). Dá ERRO se o gatilho não está ligado ou se a API alcança a
--      leitura do aviso, que traz o telefone do cliente. Tudo certo = uma linha "ok".
select case when gatilho and servidor and not aberta then 'ok: hora nova ao remarcar'
            else ('BLOQUEADOR hora nova: gatilho=' || gatilho || ' servidor=' || servidor || ' aberta=' || aberta)::int::text end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'brizu_enfileirar_hora_nova' and tgenabled = 'O'
                      and tgrelid = 'public.appointment_status_history'::regclass) as gatilho,
           has_function_privilege('service_role', 'public.brizu_aviso_da_hora_nova(uuid,timestamptz)', 'EXECUTE') as servidor,
           has_function_privilege('authenticated', 'public.brizu_aviso_da_hora_nova(uuid,timestamptz)', 'EXECUTE')
             or has_function_privilege('anon', 'public.brizu_aviso_da_hora_nova(uuid,timestamptz)', 'EXECUTE') as aberta
  ) passo268;

-- 213) TRAVA: a ausência do profissional (20261124003473, roteiro item 1.213). Dá ERRO se a API alcança a tabela, se quem não entrou
--      executa uma rotina ou se a falta de quem não vem deixou de ser recusada. Tudo certo = uma linha "ok".
select case when fechada and tela and servidor and falta then 'ok: ausência do profissional'
            else ('BLOQUEADOR ausência: fechada=' || fechada || ' tela=' || tela || ' servidor=' || servidor || ' falta=' || falta)::int::text end as resultado
  from (
    select (select bool_and(not has_table_privilege(r.papel, 'private.brizu_ausencias', 'SELECT, INSERT, UPDATE, DELETE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as fechada,
           (select bool_and(has_function_privilege('authenticated', f.nome, 'EXECUTE') and not has_function_privilege('anon', f.nome, 'EXECUTE'))
              from unnest(array['public.brizu_nao_vou_hoje(uuid,text)', 'public.brizu_pedir_folga(uuid,timestamptz,timestamptz,text)',
                                'public.brizu_decidir_folga(uuid,boolean)', 'public.brizu_desfazer_ausencia(uuid)',
                                'public.brizu_ausencias_do_estabelecimento(uuid)']) as f(nome)) as tela,
           has_function_privilege('service_role', 'public.brizu_horarios_de_ausentes(uuid[])', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_ausencia_para_avisar(uuid)', 'EXECUTE')
             and not has_function_privilege('authenticated', 'public.brizu_horarios_de_ausentes(uuid[])', 'EXECUTE')
             and not has_function_privilege('anon', 'public.brizu_horarios_de_ausentes(uuid[])', 'EXECUTE') as servidor,
           (select p.prosrc like '%private.brizu_de_ausente(%' from pg_proc p
             where p.oid = 'public.brizu_mudar_status_atendimento(uuid,text)'::regprocedure) as falta
  ) passo213;

-- 213b) TRAVA: a lista e o aviso único da ausência (20261124003563 e 20261124003564, roteiro item 1.213). Dá ERRO se falta um
--       gatilho ou a recusa do sinal, ou se a API alcança a leitura que traz telefone. Tudo certo = uma linha "ok".
select case when gatilho and sinal and isencao and not aberta then 'ok: horários para resolver'
            else ('BLOQUEADOR ausência: gatilho=' || gatilho || ' sinal=' || sinal || ' isencao=' || isencao || ' aberta=' || aberta)::int::text end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'brizu_enfileirar_aviso_da_ausencia' and tgenabled = 'O'
                      and tgrelid = 'public.appointment_status_history'::regclass)
             and exists (select 1 from pg_trigger where tgname = 'trg_z_brizu_cancelado_da_ausencia' and tgenabled = 'O'
                      and tgrelid = 'public.appointments'::regclass) as gatilho,
           (select p.prosrc like '%signal_owner_only%' from pg_proc p where p.oid = 'public.cancel_appointment(uuid,text)'::regprocedure) as sinal,
           (select p.prosrc like '%private.brizu_de_ausente(%' from pg_proc p where p.oid = 'private.brizu_movido_pelo_atraso(uuid)'::regprocedure) as isencao,
           has_function_privilege('authenticated', 'public.brizu_aviso_ao_cliente_da_ausencia(uuid,uuid[])', 'EXECUTE')
             or has_function_privilege('anon', 'public.brizu_aviso_ao_cliente_da_ausencia(uuid,uuid[])', 'EXECUTE') as aberta
  ) passo213b;

-- 309) TRAVA: a troca de fuso leva a ausência e o atraso (20261124003581, roteiro item 1.309). Dá ERRO se falta o gatilho da
--      ausência ou um dos remendos. Tudo certo = uma linha "ok".
select case when gatilho and remendos = 5 then 'ok: o fuso leva ausência e atraso'
            else ('BLOQUEADOR fuso: gatilho=' || gatilho || ' remendos=' || remendos)::int::text end as resultado
  from (
    select exists (select 1 from pg_trigger where tgname = 'a0_fuso_antigo' and tgenabled = 'O'
                      and tgrelid = 'private.brizu_ausencias'::regclass) as gatilho,
           (select count(*) from (values
              ('private.brizu_fuso_o_que_muda(uuid,text,text)', 'private.brizu_ausencias'),
              ('private.brizu_fuso_previa(uuid,text,text)', 'n.ausencias'),
              ('public.brizu_trocar_fuso_da_loja(uuid,text,text)', 'UPDATE private.brizu_ausencias'),
              ('private.brizu_fuso_no_aviso(jsonb,text,text,boolean)', '''horarios'', ''para'''),
              ('private.brizu_atraso_termina()', 'private.brizu_mesma_hora')) as r(funcao, trecho)
             where position(r.trecho in (select p.prosrc from pg_proc p where p.oid = r.funcao::regprocedure)) > 0) as remendos
  ) passo309;

-- 310) TRAVA: cartão do cliente fora da API (20261124003582, roteiro item 1.310). Dá ERRO se anon ou authenticated lê uma das três
--      colunas de clients, ou se authenticated perdeu a leitura das que as telas usam. Tudo certo = uma linha "ok".
--      Telefone e e-mail saíram da leitura direta na 20261124003661: quem os confere é o passo 1192.
select case
         when expostas = 0 and das_telas = 3 and servidor then 'ok: cartão do cliente e quem arquivou a ficha só pelo servidor'
         else ('BLOQUEADOR cartão do cliente: colunas_expostas=' || expostas || ' das_telas=' || das_telas || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select (select count(*)
              from unnest(array['anon', 'authenticated']) as r(papel)
              cross join unnest(array['stripe_customer_id', 'default_payment_method_id', 'archived_by']) as c(coluna)
             where has_column_privilege(r.papel, 'public.clients', c.coluna, 'SELECT')) as expostas,
           (select count(*) from unnest(array['shop_id', 'name', 'auth_user_id']) as t(coluna)
             where has_column_privilege('authenticated', 'public.clients', t.coluna, 'SELECT')) as das_telas,
           has_table_privilege('service_role', 'public.clients', 'SELECT') as servidor
  ) passo310;

-- 311) TRAVA: cancelar pacote sem devolver (20261124003583, roteiro item 1.311). Dá ERRO se a tela não alcança as duas funções, se
--      alguém além dela alcança, se a API lê a tabela, se o status do pacote ainda se grava direto, ou se há cancelamento gravado
--      com o pacote ainda valendo. Tudo certo = uma linha "ok".
select case when funcoes = 2 and fechada and not direto and valendo = 0 then 'ok: cancelar pacote sem devolver'
            else ('BLOQUEADOR 003583: funcoes=' || funcoes || ' (esperado 2), fechada=' || fechada || ', direto=' || direto
                  || ', valendo=' || valendo)::int::text end as resultado
  from (
    select (select count(*) from unnest(array['public.brizu_cancelar_pacote(uuid,text)',
                                              'public.brizu_cancelamentos_dos_pacotes(uuid)']) as f(nome)
             where has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(f.nome), 'EXECUTE')) as funcoes,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.brizu_cancelamentos_do_pacote'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as fechada,
           (select bool_or(has_any_column_privilege(r.papel, 'public.client_packages', 'UPDATE'))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)) as direto,
           (select count(*) from private.brizu_cancelamentos_do_pacote x
              join public.client_packages cp on cp.id = x.client_package_id and cp.status <> 'canceled') as valendo
  ) passo311;

-- 312) TRAVA: a cobrança do plano só da dona (20261124003584, roteiro item 1.312). Dá ERRO se um dos códigos sai pela API, se a tela
--      da assinatura perdeu o que lê, ou se outra regra abre pix_charges. Tudo certo = uma linha "ok".
select case
         when expostas = 0 and da_tela = 5 and abrem = 1 and so_a_dona = 1 and servidor then 'ok: a cobrança do plano é da dona, e os códigos são do servidor'
         else ('BLOQUEADOR cobrança do plano: expostas=' || expostas || ' da_tela=' || da_tela || ' abrem=' || abrem || ' so_a_dona=' || so_a_dona
               || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select (select count(*)
              from unnest(array['anon', 'authenticated']) as r(papel)
              cross join (values ('public.pix_charges', 'correlation_id'), ('public.pix_charges', 'gateway_charge_id'), ('public.pix_charges', 'br_code'),
                                 ('public.pix_charges', 'qr_code_image'), ('public.stripe_subscriptions', 'stripe_customer_id'),
                                 ('public.stripe_subscriptions', 'stripe_subscription_id')) as c(tabela, coluna)
             where has_column_privilege(r.papel, c.tabela, c.coluna, 'SELECT')) as expostas,
           (select count(*) from unnest(array['id', 'plan_code', 'amount_cents', 'status', 'created_at']) as t(coluna)
             where has_column_privilege('authenticated', 'public.pix_charges', t.coluna, 'SELECT')) as da_tela,
           count(*) filter (where p.polpermissive and p.polcmd in ('r', '*')) as abrem,
           count(*) filter (where p.polpermissive and p.polcmd = 'r'
                            and regexp_replace(pg_get_expr(p.polqual, p.polrelid), '(public|auth)[.]', '', 'g') = 'brizu_dona_da_loja(shop_id, uid())') as so_a_dona,
           has_table_privilege('service_role', 'public.pix_charges', 'SELECT') and has_table_privilege('service_role', 'public.stripe_subscriptions', 'SELECT') as servidor
      from pg_policy p where p.polrelid = 'public.pix_charges'::regclass
  ) passo312;

-- 314) TRAVA: o dado interno do estabelecimento fora da API (20261124003595, roteiro item 1.314). Dá ERRO se uma das 17 colunas sai
--      pela API, ou se faltou uma das que as telas leem. Tudo certo = uma linha "ok".
select case
         when expostas is null and faltando is null and servidor then 'ok: o CNPJ e o dado interno do estabelecimento são do servidor'
         else ('BLOQUEADOR dado interno de shops: expostas=' || coalesce(expostas, '-') || ' faltando=' || coalesce(faltando, '-')
               || ' servidor=' || servidor)::int::text
       end as resultado
  from (
    select (select string_agg(r.papel || '.' || c.coluna, ', ')
              from unnest(array['anon', 'authenticated']) as r(papel)
              cross join unnest(array['cnpj', 'legal_name', 'email', 'mp_preapproval_id', 'plan_origem', 'plan_estado_versao', 'excesso_avisado_em', 'suspensa_em',
               'oculta_em', 'needs_owner_review', 'import_id', 'source', 'source_platform', 'source_url', 'claim_status', 'claimed_at',
               'whatsapp_instance']) as c(coluna)
             where has_column_privilege(r.papel, 'public.shops', c.coluna, 'SELECT')) as expostas,
           (select string_agg(t.coluna, ', ')
              from unnest(array['active_whatsapp_provider', 'address', 'ai_auto_reply_enabled', 'ai_monthly_limit', 'ai_paused_until', 'ai_plan',
               'ai_resume_minutes', 'ai_voice_enabled', 'ai_voice_id', 'ai_voice_mode', 'ai_voice_profile', 'ai_voice_provider',
               'amenities', 'automations', 'booking_start_with_professional', 'bookings_enabled', 'branding', 'business_hours',
               'business_type', 'cashback_pct', 'city', 'codigo_ibge', 'comissao_em_pacote', 'cover_url', 'created_at', 'description',
               'facebook_url', 'fuso_confirmado_em', 'fuso_escolhido', 'has_real_photos', 'id', 'instagram_url', 'latitude', 'logo_url',
               'longitude', 'marketplace_premium', 'marketplace_premium_until', 'marketplace_visible', 'name', 'neighborhood',
               'onboarding_completed_at', 'owner_id', 'payment_methods', 'phone', 'photo_status', 'plan', 'plan_cycle', 'plan_expires_at',
               'plan_status', 'primary_color', 'profissional_atende_sem_hora', 'profissional_folga', 'profissional_pausa',
               'primary_image_type', 'public_domain', 'ramos', 'ramos_a_confirmar', 'rating', 'slug', 'state', 'tiktok_url', 'timezone',
               'trial_ends_at', 'updated_at', 'website_url', 'whatsapp', 'whatsapp_instance_name', 'whatsapp_status', 'zip']) as t(coluna)
             where not has_column_privilege('authenticated', 'public.shops', t.coluna, 'SELECT')) as faltando,
           has_table_privilege('service_role', 'public.shops', 'SELECT') as servidor
  ) passo314;

-- 315) TRAVA: a porta do dado fiscal (20261124003585, roteiro item 1.315). Dá ERRO se ela não abre pela régua de dona e sócia, se não
--      diz quem edita, se devolve campo a mais ou se anon a chama. Tudo certo = uma linha "ok".
select case
         when regua and campos and sem_anon and com_app and gatilho then 'ok: a sócia lê o dado fiscal, e só a dona principal grava'
         else ('BLOQUEADOR dado fiscal: regua=' || regua || ' campos=' || campos || ' sem_anon=' || sem_anon || ' com_app=' || com_app
               || ' gatilho=' || gatilho)::int::text
       end as resultado
  from (
    select p.prosecdef and p.prosrc like '%brizu_dona_da_loja(_shop_id, _uid) IS NOT TRUE%' as regua,
           pg_get_function_result(p.oid) = 'TABLE(cnpj text, legal_name text, pode_editar boolean)' as campos,
           not has_function_privilege('anon', p.oid, 'EXECUTE') as sem_anon,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as com_app,
           exists (select 1 from pg_trigger t join pg_proc g on g.oid = t.tgfoid
                    where t.tgrelid = 'public.shops'::regclass and t.tgenabled in ('O', 'A') and g.proname = 'enforce_shop_sensitive_update') as gatilho
      from pg_proc p where p.oid = 'public.get_shop_sensitive_settings(uuid)'::regprocedure
  ) passo315;
-- 3589) TRAVA: o texto das comissões some com a ficha (20261124003589). Dá ERRO se falta um gatilho, se a anonimização ou a saída do
--       profissional perdeu a limpeza, se alguém chama as rotinas de fora, ou se sobrou texto de ficha anonimizada.
--       Tudo certo = uma linha "ok".
select case when gatilhos = 4 and limpezas = 3 and abertas = 0 and sobras = 0 then 'ok: o texto das comissões some com a ficha'
            else ('BLOQUEADOR 003589: gatilhos=' || gatilhos || ' (esperado 4), limpezas=' || limpezas || ' (esperado 3), abertas='
                  || abertas || ', sobras=' || sobras)::int::text end as resultado
  from (
    select (select count(*) from pg_trigger where tgname = 'brizu_texto_sem_ficha' and tgenabled = 'O') as gatilhos,
           (select count(*) from (values ('private.brizu_motivo_da_devolucao_some()', 'brizu_tirar_textos_da_ficha'),
                                         ('public.lgpd_anonimizar_ficha(uuid,uuid)', 'k.client_id = v_ficha.id ORDER BY k.id FOR UPDATE'),
                                         ('private.brizu_tirar_dados_do_profissional(uuid,uuid)', 'brizu_tirar_textos_do_profissional')) as t(rotina, trecho)
             where strpos(pg_get_functiondef(to_regprocedure(t.rotina)), t.trecho) > 0) as limpezas,
           (select count(*) from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
              cross join unnest(array['private.brizu_tirar_textos_da_ficha(uuid)', 'private.brizu_tirar_textos_do_profissional(uuid)', 'private.brizu_ficha_ja_anonimizada(uuid,uuid)',
                                      'private.brizu_texto_sem_ficha()']) as f(nome)
             where has_function_privilege(r.papel, to_regprocedure(f.nome), 'EXECUTE')) as abertas,
           (select count(*) from private.brizu_questionamentos_de_comissao q
             where (q.texto <> 'Apagado' or q.resposta <> 'Apagado') and private.brizu_ficha_ja_anonimizada(null, q.commission_id))
           + (select count(*) from private.brizu_comissoes_devolvidas d
               where d.motivo <> 'Apagado' and private.brizu_ficha_ja_anonimizada(null, d.comissao_id))
           + (select count(*) from private.brizu_pedidos_de_comissao p
               where (p.texto <> 'Apagado' or p.resposta <> 'Apagado') and private.brizu_ficha_ja_anonimizada(p.appointment_id)) as sobras
  ) passo3589;

-- 319) TRAVA: telefone só com prova (20261124003588, roteiro item 1.319). Dá ERRO se o Auth puder gravar telefone sem código, se a
--      exceção não ler as marcas gravadas no banco ou se a entrada pelo WhatsApp terminar sem o desarme. Tudo certo = uma linha "ok".
select case
         when recusa and marca and gatilho and desfaz then 'ok: telefone só com prova'
         else ('BLOQUEADOR telefone sem prova: recusa=' || recusa || ' marca=' || marca || ' gatilho=' || gatilho || ' desfaz=' || desfaz)::int::text
       end as resultado
  from (
    select g.prosrc like '%RAISE EXCEPTION ''telefone_sem_codigo''%' as recusa,
           g.prosrc like '%to_regclass(''private.ambiente_local'') IS NOT NULL%pg_db_role_setting%current_database() AND s.setrole = 0%'
             and g.prosrc not like '%current_setting(%' as marca,
           exists (select 1 from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgfoid = g.oid and t.tgenabled in ('O', 'A')) as gatilho,
           (select w.prosrc like '%RAISE EXCEPTION ''sem_desarme''%' and w.prosrc not like '%RETURN ''sem_desarme''%' from pg_proc w
             where w.oid = 'public.brizu_confirmar_telefone_whatsapp(uuid,text)'::regprocedure) as desfaz
      from pg_proc g where g.oid = 'public.link_newly_verified_auth_user()'::regprocedure
  ) passo319;

-- 208) TRAVA: a soma do uso de IA é só do servidor (20261124003468, roteiro item 1.208). Dá ERRO se faltar medida, se o
-- navegador puder somar ou ler, ou se o servidor não puder somar.
select case when medidas = 3 and servidor and not aberto then 'ok: custo de IA'
            else ('BLOQUEADOR custo de IA: medidas=' || medidas || ' servidor=' || servidor || ' aberto=' || aberto)::int::text
       end as resultado
  from (
    select (select count(*) from pg_attribute a
             where a.attrelid = 'public.ai_usage_logs'::regclass and not a.attisdropped
               and a.attname in ('cached_tokens', 'audio_segundos', 'caracteres')) as medidas,
           coalesce(has_function_privilege('service_role', f, 'EXECUTE'), false) as servidor,
           coalesce(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE'), false)
             or has_any_column_privilege('anon', 'public.ai_usage_logs', 'SELECT, INSERT, UPDATE')
             or has_any_column_privilege('authenticated', 'public.ai_usage_logs', 'SELECT, INSERT, UPDATE')
             or has_table_privilege('anon', 'public.ai_usage_logs', 'DELETE, TRUNCATE')
             or has_table_privilege('authenticated', 'public.ai_usage_logs', 'DELETE, TRUNCATE') as aberto
      from (values (to_regprocedure('public.brizu_plataforma_uso_de_ia(date)'))) v(f)
  ) passo208;

-- 221) TRAVA: avisos de prazo dos Pedidos LGPD (20261124003507, roteiro item 1.221). Dá ERRO se falta a tabela ou uma das duas
--      rotinas, se a API as executa ou lê a tabela
--      ou o horário, ou se a plataforma não vê o último aviso. Tudo certo = uma linha "ok".
select case
         when tabela and fechada and rotinas = 2 and abertas = 0 and lista then 'ok: os avisos de prazo dos Pedidos LGPD estão prontos'
         else ('BLOQUEADOR avisos LGPD: tabela=' || tabela || ' fechada=' || fechada || ' rotinas=' || rotinas || ' abertas=' || abertas || ' lista=' || lista)::int::text
       end as resultado
  from (
    select to_regclass('private.lgpd_avisos_de_prazo') is not null as tabela,
           not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) r
                        where has_table_privilege(r, to_regclass('private.lgpd_avisos_de_prazo'), 'SELECT, INSERT, UPDATE, DELETE')
                           or has_function_privilege(r, to_regprocedure('private.lgpd_hora_de_avisar(text,timestamptz)'), 'EXECUTE')) as fechada,
           count(f) as rotinas,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           (select coalesce(bool_or(p.prosrc like '%FROM private.lgpd_avisos_de_prazo AS a WHERE a.pedido_id = x.id%'), false)
              from pg_proc p where p.oid = to_regprocedure('public.lgpd_listar_pedidos_plataforma(uuid)')) as lista
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.lgpd_reservar_aviso_de_prazo()', 'public.lgpd_aviso_entregue(uuid,uuid,text[])']) n) x
  ) passo221;

-- 252) TRAVA: a plataforma só responde o Pedido LGPD sem gestão com acesso (20261124003480, roteiro item 1.252). Dá ERRO se
--      falta uma das rotinas, se a API as executa, se uma das duas antigas não reconhece a permissão, se falta
--      ou está desligado um dos gatilhos que guardam a data em que a gestão mudou, ou se sobrou permissão
--      gravada. Tudo certo = uma linha "ok".
select case
         when rotinas = 2 and abertas = 0 and internas = 6 and gatilhos = 2 and trocadas = 2 and sobras = 0 then 'ok: a plataforma só responde quando falta gestão com acesso'
         else ('BLOQUEADOR plataforma atende: rotinas=' || rotinas || ' abertas=' || abertas || ' internas=' || internas || ' gatilhos=' || gatilhos || ' trocadas=' || trocadas
               || ' sobras=' || sobras)::int::text
       end as resultado
  from (
    select count(f) as rotinas,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           -- as seis de dentro existem e ninguém de fora executa
           (select count(*) from unnest(array['private.lgpd_papel_de_gestao(text)', 'private.lgpd_marcar_mudanca_da_gestao()',
                                              'private.lgpd_contas_da_gestao(uuid)', 'private.lgpd_gestao_ausente(uuid,timestamptz)',
                                              'private.lgpd_gestao_mudou_depois(uuid,timestamptz)', 'private.lgpd_plataforma_atendendo(uuid,uuid)']) i
             where to_regprocedure(i) is not null and not has_function_privilege('anon', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('authenticated', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(i), 'EXECUTE')) as internas,
           -- os que guardam a data em que a gestão mudou, ligados
           (select count(*) from pg_trigger t where t.tgname = 'zz_lgpd_gestao_mudou' and t.tgenabled = 'O'
               and t.tgrelid in ('public.shops'::regclass, 'public.shop_members'::regclass)) as gatilhos,
           (select count(*) from pg_proc p
             where p.oid in (to_regprocedure('public.lgpd_anonimizar_ficha(uuid,uuid)'), to_regprocedure('public.lgpd_recusar_pedido(uuid,uuid,text)'))
               and p.prosrc like '%OR private.lgpd_plataforma_atendendo(_pedido_id, _ator_id))%') as trocadas,
           -- a tabela pode faltar: contada por fora, para a resposta ser BLOQUEADOR (-1), e não erro de SQL
           case when to_regclass('private.lgpd_atendimentos_da_plataforma') is null then -1
                else (xpath('/row/n/text()', query_to_xml('select count(*) as n from private.lgpd_atendimentos_da_plataforma', false, true, '')))[1]::text::int
           end as sobras
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.lgpd_plataforma_abrir_pedido(uuid,uuid)', 'public.lgpd_plataforma_atender(uuid,uuid,text,text,text,text)']) n) x
  ) passo252;

-- 253) TRAVA: a mudança na equipe e a troca de dona gravam a auditoria juntas (20261124003515, roteiro item 1.253). Dá ERRO se
--      falta um dos dois gatilhos ou a marca de quando o histórico começou, se a API executa a rotina da troca, ou se um dos cinco caminhos pelo servidor não
--      informa quem fez. Tudo certo = uma linha "ok".
select case
         when gatilhos = 2 and comecou > 0 and rotina = 1 and abertas = 0 and informam = 5 then 'ok: a equipe não muda sem registro'
         else ('BLOQUEADOR auditoria da equipe: gatilhos=' || gatilhos || ' comecou=' || comecou || ' rotina=' || rotina || ' abertas=' || abertas || ' informam=' || informam)::int::text
       end as resultado
  from (
    select (select count(*) from pg_trigger t where t.tgenabled = 'O' and t.tgfoid = to_regprocedure('private.brizu_auditar_equipe()')
               and (t.tgname, t.tgrelid) in (('zz_auditar_equipe', 'public.shop_members'::regclass), ('zz_auditar_posse', 'public.shops'::regclass))) as gatilhos,
           (select count(*) from public.platform_audit_log a where a.action = 'equipe.historico_comecou' and a.target_shop_id is null) as comecou,
           count(f) as rotina,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           (select count(*) from pg_proc p
             where p.oid in (to_regprocedure('public.brizu_aceitar_convite_de_equipe(text,uuid)'), to_regprocedure('public.redeem_shop_claim_invite(text,uuid,text[])'),
                             to_regprocedure('public.revogar_acesso_do_profissional(uuid,uuid,uuid,uuid)'), to_regprocedure('public.redeem_pre_registration_claim(text,uuid,text[])'),
                             to_regprocedure('public.brizu_plataforma_concluir_loja(uuid,uuid,uuid)'))
               and p.prosrc like '%brizu.ator_da_equipe%') as informam
      from (select to_regprocedure('public.brizu_plataforma_trocar_dona(uuid,uuid,uuid,uuid,text,text,text,text,text)')::oid as f) x
  ) passo253;

-- 262) TRAVA: o histórico da equipe só sai pela rotina do servidor (20261124003523, roteiro item 1.262). Dá ERRO se falta a rotina
--      ou o índice, ou se a API executa uma das duas funções. Tudo certo = uma linha "ok".
select case
         when rotina = 1 and abertas = 0 and dentro = 1 and indice = 1 then 'ok: só a dona e as sócias leem o histórico da equipe'
         else ('BLOQUEADOR histórico da equipe: rotina=' || rotina || ' abertas=' || abertas || ' dentro=' || dentro || ' indice=' || indice)::int::text
       end as resultado
  from (
    select count(f) as rotina,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           count(d) filter (where not has_function_privilege('anon', d, 'EXECUTE') and not has_function_privilege('authenticated', d, 'EXECUTE')
                              and not has_function_privilege('service_role', d, 'EXECUTE')) as dentro,
           (select count(*) from pg_index i where i.indexrelid = to_regclass('public.platform_audit_log_equipe_idx') and i.indisvalid) as indice
      from (select to_regprocedure('public.brizu_historico_da_equipe(uuid,uuid,timestamptz,uuid)')::oid as f,
                   to_regprocedure('private.brizu_quem_no_historico(uuid,uuid)')::oid as d) x
  ) passo262;

-- 219) TRAVA: pedido de correção (20261124003567, roteiro item 1.219). Dá ERRO se falta uma das rotinas, se a API as executa, se uma
--      das travas da tabela não separa apagar de atender, se o índice por tipo falta, se o gatilho que encerra os outros pedidos está
--      desligado, ou se uma das rotinas antigas ainda não olha o tipo. Tudo certo = uma linha "ok".
select case
         when rotinas = 4 and abertas = 0 and internas = 3 and travas = 3 and indice and gatilho and trocadas = 5 then 'ok: correção só no que a pessoa marcou, e só exclusão apaga'
         else ('BLOQUEADOR correção: rotinas=' || rotinas || ' abertas=' || abertas || ' internas=' || internas || ' travas=' || travas || ' indice=' || indice
               || ' gatilho=' || gatilho || ' trocadas=' || trocadas)::int::text
       end as resultado
  from (
    select count(f) as rotinas,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           (select count(*) from unnest(array['private.lgpd_campos_do_pedido(text,text[])', 'private.brizu_trocar_telefone_da_ficha(uuid,uuid,text)',
                                              'private.lgpd_encerra_os_outros_pedidos()']) i
             where to_regprocedure(i) is not null and not has_function_privilege('anon', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('authenticated', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(i), 'EXECUTE')) as internas,
           (select count(*) from pg_constraint c
             where c.conrelid = 'public.lgpd_pedidos_titular'::regclass and c.convalidated
               and (c.conname = 'lgpd_pedidos_titular_campos_check'
                    or (c.conname in ('lgpd_pedidos_titular_status_check', 'lgpd_pedidos_titular_conferencia_check')
                        and pg_get_constraintdef(c.oid) like '%atendido%'))) as travas,
           coalesce((select i.indisunique and i.indisvalid from pg_index i where i.indexrelid = to_regclass('public.lgpd_pedidos_um_aberto_por_tipo')), false) as indice,
           exists (select 1 from pg_trigger t where t.tgname = 'zzz_lgpd_encerra_os_outros_pedidos' and t.tgenabled = 'O'
                      and t.tgrelid = 'public.clients'::regclass) as gatilho,
           (select count(*) from (values ('private.lgpd_pedir_exclusao_na_loja(uuid,uuid)', '%AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'';%'),
                                         ('private.lgpd_pedidos_ao_excluir_conta()', '%AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'')%'),
                                         ('public.lgpd_listar_pedidos_da_loja(uuid,uuid)', '%''tipo'', x.tipo, ''campos'', x.campos,%'),
                                         ('public.lgpd_listar_pedidos_plataforma(uuid)', '%''tipo'', x.tipo,%'),
                                         ('public.lgpd_plataforma_abrir_pedido(uuid,uuid)', '%''tipo'', v_pedido.tipo,%')) t (nome, trecho)
              join pg_proc p on p.oid = to_regprocedure(t.nome) and p.prosrc like t.trecho) as trocadas
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.lgpd_registrar_pedido_no_balcao(uuid,uuid,text,text,text[])', 'public.lgpd_pedir_pelo_telefone(text,text,text,text[])',
                                'public.lgpd_abrir_correcao(uuid,uuid)', 'public.lgpd_atender_correcao(uuid,uuid,jsonb,text)']) n) x
  ) passo219;

-- 279) TRAVA: desfazer conclusão (20261124003540, roteiro item 1.279). Dá ERRO se quem está logado não executa as duas rotinas,
--      se visitante ou servidor executa, se a API alcança as internas ou se o livro não aceita o motivo. "ok" = certo.
select case
         when logada = 2 and outros = 0 and internas = 0 and regra then 'ok: desfazer conclusão'
         else ('BLOQUEADOR desfazer conclusão: logada=' || logada || ' outros=' || outros || ' internas=' || internas
               || ' regra=' || coalesce(regra::text, 'ausente'))::int::text
       end as resultado
  from (
    select count(*) filter (where has_function_privilege('authenticated', r, 'EXECUTE')) as logada,
           count(*) filter (where has_function_privilege('anon', r, 'EXECUTE')
                               or has_function_privilege('service_role', r, 'EXECUTE')) as outros,
           (select count(*)
              from unnest(array['private.brizu_concluido_em(uuid)', 'private.brizu_pontos_do_atendimento(uuid)',
                                'private.brizu_por_que_nao_desfaz_conclusao(uuid)',
                                'private.brizu_recusa_de_desfazer(text, boolean)']) i,
                   unnest(array['anon', 'authenticated', 'service_role']) papel
             where has_function_privilege(papel, i, 'EXECUTE')) as internas,
           (select convalidated and pg_get_constraintdef(oid) like '%conclusao_desfeita%devolucao_de_balcao_desfeita%'
              from pg_constraint where conname = 'brizu_historico_do_livro_motivo_check'
               and conrelid = 'public.brizu_historico_do_livro'::regclass) as regra
      from unnest(array['public.brizu_ver_desfazer_conclusao(uuid)', 'public.brizu_desfazer_conclusao(uuid, text)']) r
  ) passo279;

-- 201) TRAVA: o aviso de exclusão entra na fila, a fila é fechada e o endereço tem prazo (20261124003522)
select case
         when gatilho and not aberta and prazo and rotinas then 'ok: aviso de exclusão com nova tentativa, fechado e com prazo'
         else ('BLOQUEADOR aviso de exclusão: gatilho=' || gatilho || ', aberta=' || aberta || ', prazo=' || prazo || ', rotinas=' || rotinas)::int::text
       end as resultado
  from (
    select exists (select 1 from pg_trigger
                    where tgrelid = 'public.account_deletion_requests'::regclass and tgname = 'zz_brizu_aviso_de_exclusao'
                      and tgenabled = 'O') as gatilho,
           coalesce(has_table_privilege('anon', to_regclass('private.brizu_avisos_de_exclusao'), 'SELECT')
             or has_table_privilege('authenticated', to_regclass('private.brizu_avisos_de_exclusao'), 'SELECT')
             or has_table_privilege('service_role', to_regclass('private.brizu_avisos_de_exclusao'), 'SELECT'), true) as aberta,
           (select prosrc like '%private.brizu_avisos_de_exclusao%' from pg_proc
             where oid = 'private.brizu_descartar_vencidos(integer)'::regprocedure) as prazo,
           coalesce(has_function_privilege('service_role', to_regprocedure('public.brizu_avisos_de_exclusao_a_enviar(integer)'), 'EXECUTE')
             and not has_function_privilege('authenticated', to_regprocedure('public.brizu_avisos_de_exclusao_falhos()'), 'EXECUTE'), false) as rotinas
  ) passo201;

-- 158) TRAVA: o cliente entra na lista de espera (20261124003590, roteiro item 1.158). Dá ERRO se a visita sem conta puder
--      entrar, ver ou sair, se a tabela tiver sido aberta ao cliente, ou se a API puder dizer quem pediu. Tudo certo = "ok".
select case
         when conta = 3 and visita = 0 and pagina and abertas = 0 and gatilho = 1 then 'ok: cliente entra na lista de espera'
         else ('BLOQUEADOR cliente na lista de espera: conta=' || conta || ' visita=' || visita || ' pagina=' || pagina
               || ' abertas=' || abertas || ' gatilho=' || gatilho)::int::text
       end as resultado
  from (
    select (select count(*) from unnest(r.f) as f where has_function_privilege('authenticated', f, 'EXECUTE')) as conta,
           (select count(*) from unnest(r.f) as f where has_function_privilege('anon', f, 'EXECUTE')) as visita,
           has_function_privilege('anon', 'public.brizu_fila_disponivel(uuid)', 'EXECUTE') as pagina,
           (select count(*) from pg_policies where schemaname = 'public' and tablename = 'barber_waiting_list'
               and permissive = 'PERMISSIVE' and coalesce(qual, with_check) not like '%is_shop_%') as abertas,
           (select count(*) from pg_trigger where tgrelid = 'public.barber_waiting_list'::regclass
               and tgname = 'brizu_fila_quem_pediu_nao_muda' and tgenabled = 'O') as gatilho
      from (select array['public.brizu_entrar_na_fila(uuid, date, uuid, uuid)', 'public.brizu_minhas_esperas()',
                         'public.brizu_sair_da_fila(uuid)'] as f) as r
  ) passo158;

-- 307) TRAVA: a troca de e-mail só pelo servidor (20261124003579, roteiro item 1.307). Dá ERRO se falta um dos dois gatilhos, se alguma conta ainda
--      pode pedir a troca direto ao Auth, ou se as provas retroativas do cadastro não conhecem a data fixa.
select case when gatilhos = 2 and abertas = 0 and provas
            then 'ok: ninguém pede a troca de e-mail direto ao Auth'
            else ('BLOQUEADOR 003579: gatilhos=' || gatilhos || ' contas abertas=' || abertas || ' provas=' || provas)::int::text
       end as resultado
  from (
    select -- pelo identificador, e não pelo nome: o nome perde o "auth." para quem tem o esquema auth no search_path
           (select count(*) from pg_trigger where tgenabled in ('O', 'A') and (tgrelid, tgname) in
             ((to_regclass('auth.users')::oid, 'zz_brizu_fechar_troca_de_email'), (to_regclass('auth.one_time_tokens')::oid, 'zz_brizu_descartar_codigo_da_troca'))) as gatilhos,
           (select count(*) from auth.users where email_change_sent_at is null or email_change_sent_at not in ('2100-01-01 00:00:00+00', '2100-01-02 00:00:00+00')) as abertas,
           coalesce(pg_get_functiondef(to_regprocedure('private.brizu_cadastro_provas_retroativas()')) like '%brizu_troca_de_email_fechada%', false) as provas
  ) passo307;

-- 318) TRAVA: artigo do blog só pelo servidor (20261124003586, roteiro item 1.318). Dá ERRO se a sessão ainda cria ou
--      edita em blog_posts. SOMENTE LEITURA.
do $$
begin
  if has_table_privilege('authenticated', 'public.blog_posts', 'INSERT')
     or has_any_column_privilege('authenticated', 'public.blog_posts', 'UPDATE')
     or has_table_privilege('anon', 'public.blog_posts', 'INSERT')
     or has_any_column_privilege('anon', 'public.blog_posts', 'UPDATE') then
    raise exception 'BLOQUEADOR: a sessão ainda cria ou edita artigo do blog direto (20261124003586)';
  end if;
  raise notice 'ok: artigo do blog só pelo servidor';
end $$;

-- 323) TRAVA: a conta que muda de mãos fica fechada por 30 s (20261124003593, roteiro item 1.323).
--      Dá ERRO se a marca sumir, se a trava não a ler, ou se a saída e o desarme não a gravarem.
do $$
begin
  if to_regclass('private.brizu_conta_mudou_de_maos') is null then
    raise exception 'BLOQUEADOR 1.323: a tabela da marca conta_mudou_de_maos não existe';
  end if;
  if pg_get_functiondef('private.brizu_acabou_de_concluir(uuid)'::regprocedure) not like '%brizu_conta_mudou_de_maos%' then
    raise exception 'BLOQUEADOR 1.323: brizu_acabou_de_concluir não lê a marca';
  end if;
  if pg_get_functiondef('public.brizu_concluir_saida_do_segundo_fator(uuid,uuid)'::regprocedure) not like '%brizu_marcar_troca_de_maos%'
     or pg_get_functiondef('private.brizu_cadastro_desarmar_conta(uuid)'::regprocedure) not like '%brizu_marcar_troca_de_maos%' then
    raise exception 'BLOQUEADOR 1.323: a saída do segundo fator ou o desarme não gravam a marca';
  end if;
  raise notice 'ok: a conta que muda de mãos fica fechada por 30 s';
end $$;

-- 390) TRAVA: cada mudança do suporte deixa rastro (20261124003596, roteiro item 1.390). Dá ERRO se uma tabela ou função que o suporte grava
--      ficou sem rastro, se a entrada dele deixou de exigir isso, se o gatilho engole a falha do registro ou se a consulta às mensalidades não
--      é só do servidor. Tudo certo = uma linha "ok".
select case
         when sem_rastro = '{}' and exige and nao_engole and servidor and not api then 'ok: cada mudança do suporte deixa rastro'
         else ('BLOQUEADOR rastro do suporte: sem rastro=' || sem_rastro::text || ' exige=' || exige
               || ' não engole=' || nao_engole || ' servidor=' || servidor || ' api=' || api)::int::text
       end as resultado
  from (
    select private.brizu_suporte_sem_rastro() as sem_rastro,
           pg_get_functiondef('private.brizu_suporte_protegido()'::regprocedure) like '%AND private.brizu_suporte_sem_rastro() = ''{}''%' as exige,
           pg_get_functiondef('private.brizu_rastro_do_suporte()'::regprocedure) !~* 'exception\s+when' as nao_engole,
           has_function_privilege('service_role', 'public.brizu_suporte_consultou_cobranca(uuid,uuid,text,text)', 'EXECUTE') as servidor,
           has_function_privilege('authenticated', 'public.brizu_suporte_consultou_cobranca(uuid,uuid,text,text)', 'EXECUTE')
             or has_function_privilege('anon', 'public.brizu_suporte_consultou_cobranca(uuid,uuid,text,text)', 'EXECUTE') as api
  ) passo390;

-- 645) TRAVA: a regra de resposta automática decide na gravação da mensagem recebida, e as duas portas são só do servidor
--      (20261124003645, roteiro item 1.645). Tudo certo = uma linha "ok".
select case when liga and servidor and not api then 'ok: a resposta automática responde'
            else ('BLOQUEADOR resposta automática: liga=' || liga || ' servidor=' || servidor || ' api=' || api)::int::text end as resultado
  from (
    select pg_get_functiondef('public.persist_whatsapp_message_with_sofia_outbox(uuid,uuid,text,text,text,text,text,text,text,jsonb)'::regprocedure)
             like '%private.brizu_responder_pela_regra(%' as liga,
           bool_and(has_function_privilege('service_role', f, 'EXECUTE')) as servidor,
           bool_or(has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('anon', f, 'EXECUTE')) as api
      from unnest(array['public.brizu_resposta_automatica(uuid,text)', 'public.brizu_resposta_automatica_vale(uuid,uuid)']) as f
  ) passo645;

-- 277) TRAVA: um só corpo de dados do cupom, com a porta da equipe e a do cliente (20261124003609, roteiro item
--      1.277). Certo = "ok".
select case when equipe and not anonimo and existe and not corpo and usa_corpo
            then 'ok: cupom com corpo único e duas portas'
            else ('BLOQUEADOR cupom: equipe=' || equipe || ' anonimo=' || anonimo || ' corpo_existe=' || existe || ' corpo_aberto=' || corpo
                  || ' portas_no_corpo=' || usa_corpo)::int::text
       end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_cupom_da_comanda(uuid)'),
                    'EXECUTE'), false) as equipe,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_cupom_da_comanda(uuid)'), 'EXECUTE'),
                    false) as anonimo,
           to_regprocedure('private.brizu_cupom_dados(uuid)') is not null as existe,
           coalesce(has_function_privilege('authenticated', to_regprocedure('private.brizu_cupom_dados(uuid)'), 'EXECUTE')
                    or has_function_privilege('anon', to_regprocedure('private.brizu_cupom_dados(uuid)'), 'EXECUTE')
                    or has_function_privilege('service_role', to_regprocedure('private.brizu_cupom_dados(uuid)'), 'EXECUTE'),
                    false) as corpo,
           coalesce(pg_get_functiondef(to_regprocedure('public.brizu_cupom_da_comanda(uuid)')) like '%brizu_cupom_dados%'
                    -- a recepção continua só no dia
                    and pg_get_functiondef(to_regprocedure('public.brizu_cupom_da_comanda(uuid)')) like '%brizu_inicio_do_dia_da_loja%'
                    and pg_get_functiondef(to_regprocedure('public.brizu_meu_recibo(uuid)')) like '%brizu_cupom_dados%'
                    and pg_get_functiondef(to_regprocedure('public.brizu_meu_recibo(uuid)')) like '%agendado_por = auth.uid()%'
                    and pg_get_functiondef(to_regprocedure('public.brizu_meu_recibo(uuid)')) like '%brizu_sessao_ve%',
                    false) as usa_corpo
  ) passo277;

-- 620) TRAVA: sangria e suprimento não lançam em dobro (20261124003620). Certo = "ok".
select case when equipe and not anonimo and not antiga and unica
            then 'ok: a sangria repetida não lança em dobro'
            else ('BLOQUEADOR caixa: equipe=' || equipe || ' anonimo_ou_servidor=' || anonimo || ' funcao_antiga=' || antiga
                  || ' chave_unica=' || unica)::int::text end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_movimentar_caixa(uuid,text,integer,text,uuid)'),
                    'EXECUTE'), false) as equipe,
           coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_movimentar_caixa(uuid,text,integer,text,uuid)'), 'EXECUTE')
                    or has_function_privilege('service_role', to_regprocedure('public.brizu_movimentar_caixa(uuid,text,integer,text,uuid)'), 'EXECUTE'),
                    false) as anonimo,
           to_regprocedure('public.brizu_movimentar_caixa(uuid,text,integer,text)') is not null as antiga,
           exists (select 1 from pg_index i
                    where i.indexrelid = to_regclass('public.cash_movements_chave_idx') and i.indisunique and i.indisvalid
                      -- o nome não basta: a migração usa IF NOT EXISTS, então confere a tabela, a coluna e o filtro
                      and pg_get_indexdef(i.indexrelid) like '% ON public.cash_movements USING btree (chave) WHERE (chave IS NOT NULL)') as unica
  ) passo620;

-- 630) TRAVA: a confirmação da campanha conta o público, só para quem entrou (20261124003630, roteiro item 1.630). Certo = "ok".
select case when equipe and not outros and regras then 'ok: a campanha mostra quantos vão receber'
            else ('BLOQUEADOR campanha: equipe=' || equipe || ' anonimo_ou_servidor=' || outros || ' regras=' || regras)::int::text end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', f, 'EXECUTE'), false) as equipe,
           coalesce(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('service_role', f, 'EXECUTE'), false) as outros,
           -- só a gestão, e todas as regras do envio: telefone, consentimento, corte de 5000, número que recebe e pausa entre envios
           coalesce(pg_get_functiondef(f) like '%is_shop_manager(_shop_id, auth.uid())%'
                    and pg_get_functiondef(f) like '%dz23_has_active_marketing_consent(%'
                    and pg_get_functiondef(f) like '%client.shop_id = _shop_id%'
                    and pg_get_functiondef(f) like '%btrim(client.phone) <> ''''%'
                    and pg_get_functiondef(f) like '%LIMIT 5000%'
                    and pg_get_functiondef(f) like '%brizu_fone_nacional_valido(%'
                    and pg_get_functiondef(f) like '%brizu_divulgacao_recente(%'
                    and pg_get_functiondef(f) like '%brizu_numero_recebe(%', false) as regras
      from (select to_regprocedure('public.brizu_campanha_publico(uuid)') as f) alvo
  ) passo630;

-- 640) TRAVA: destaque patrocinado no lugar, com a venda DESLIGADA e a compra só pelo servidor (20261124003640).
--      Certo = "ok". Dá ERRO também se a venda estiver ligada: ligar é decisão da dona, depois do deploy.
select case when vitrine and compra_servidor and not compra_api and tabelas_fechadas and configurado and not venda
            then 'ok: destaque pronto, com a venda desligada'
            else ('BLOQUEADOR destaque: vitrine=' || vitrine || ' compra_servidor=' || compra_servidor || ' compra_api=' || compra_api
                  || ' tabelas_fechadas=' || tabelas_fechadas || ' configurado=' || configurado || ' venda_ligada=' || venda)::int::text end as resultado
  from (
    select coalesce(pg_get_viewdef(to_regclass('dz23_public_projection.marketplace_shops')) like '%brizu_destaques_no_ar%', false)
             and coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_destaques_no_ar()'), 'EXECUTE'), false) as vitrine,
           coalesce(has_function_privilege('service_role', c.f, 'EXECUTE'), false) as compra_servidor,
           coalesce(has_function_privilege('anon', c.f, 'EXECUTE') or has_function_privilege('authenticated', c.f, 'EXECUTE'), false) as compra_api,
           (select bool_and(coalesce(not has_table_privilege(r.papel, to_regclass('private.' || t.nome), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as r(papel)
             cross join unnest(array['brizu_destaques', 'brizu_destaque_config', 'brizu_destaque_pacotes', 'brizu_destaque_marcas']) as t(nome)
           ) as tabelas_fechadas,
           -- sem a linha de configuração, "venda desligada" não provaria nada
           (select count(*) = 1 from private.brizu_destaque_config) as configurado,
           coalesce((select bool_or(g.venda_ligada) from private.brizu_destaque_config g), false) as venda
      from (select to_regprocedure('public.brizu_destaque_ativar_compra(uuid,text,integer,text)') as f) c
  ) passo640;

-- 646) TRAVA: o clube atrasado que marca o encerramento vai até o fim da carência, e não acaba na hora (20261124003646).
--      Certo = "ok".
select case when carencia then 'ok: o encerramento do clube respeita a carência'
            else ('BLOQUEADOR clube: o encerramento agendado respeita a carência=' || carencia)::int::text end as resultado
  from (
    select coalesce(pg_get_functiondef(to_regprocedure('public.brizu_encerrar_clube(uuid,boolean,integer,text,text,uuid)'))
                    like '%ELSE private.brizu_clube_pago_ate(x.id) + 30 END%', false) as carencia
  ) passo646;

-- 300) EXECUTE do resgate de cupom no agendamento (20261124003626). Cada linha tem
--    de sair com "certo" = true: authenticated e service_role executam E têm o grant
--    DIRETO; anon não executa; PUBLIC sem grant. É uma RPC SECURITY DEFINER que mexe
--    no VALOR do atendimento (dinheiro do cliente): se anon ou PUBLIC passar a
--    executá-la, um estranho descontaria agendamento alheio. A 003626 faz REVOKE de
--    PUBLIC e anon e GRANT EXECUTE a authenticated; o grant a service_role é o do
--    servidor. Qualquer "certo" = false é BLOQUEADOR; "motivo" diz por quê.
with fn as (
  select to_regprocedure('public.brizu_resgatar_cupom_no_agendamento(uuid, text)') as oid
),
acl as (
  select a.grantee, a.privilege_type
    from fn
    join pg_proc p on p.oid = fn.oid
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
),
esperado(papel, deve_executar) as (
  values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)
),
medido as (
  select e.papel,
         e.deve_executar,
         (select oid from fn) is not null as tem_funcao,
         e.papel = 'PUBLIC' or r.oid is not null as tem_papel,
         case
           when (select oid from fn) is null then null
           when e.papel = 'PUBLIC' then exists (select 1 from acl where grantee = 0::oid and privilege_type = 'EXECUTE')
           when r.oid is null then null
           else has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
         end as executa,
         exists (select 1 from acl
                  where privilege_type = 'EXECUTE'
                    and grantee = case when e.papel = 'PUBLIC' then 0::oid else r.oid end) as grant_direto
    from esperado e
    left join pg_roles r on r.rolname = e.papel
)
select papel,
       deve_executar,
       executa,
       grant_direto,
       coalesce(tem_funcao and tem_papel
                and executa = deve_executar
                and (not deve_executar or grant_direto), false) as certo,
       case
         when not tem_funcao then 'brizu_resgatar_cupom_no_agendamento(uuid, text) não existe'
         when not tem_papel then 'papel não existe neste banco'
         when deve_executar and not executa then 'não executa (falta o GRANT da 003626)'
         when deve_executar and not grant_direto then 'executa só por herança, sem grant direto'
         when not deve_executar and executa then 'executa e não devia (anon/PUBLIC resgataria cupom alheio)'
       end as motivo
  from medido
 order by 1;

-- 300b) TRAVA do passo 300: mesmo cálculo; dá ERRO (e, no psql com ON_ERROR_STOP,
--     código de saída diferente de zero) se alguma das 4 linhas não estiver certa.
--     O erro mostra papel e motivo. Tudo certo = uma linha "ok".
select case
         when count(*) = 4 and bool_and(certo) then 'ok: EXECUTE do resgate de cupom conferido'
         else ('BLOQUEADOR resgate de cupom: ' ||
               coalesce(string_agg(case when not certo then papel || ' (' || coalesce(motivo, 'sem motivo') || ')' end, ', '),
                        'esperadas 4 linhas, vieram ' || count(*)))::int::text
       end as resultado
  from (
with fn as (
  select to_regprocedure('public.brizu_resgatar_cupom_no_agendamento(uuid, text)') as oid
),
acl as (
  select a.grantee, a.privilege_type
    from fn
    join pg_proc p on p.oid = fn.oid
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
),
esperado(papel, deve_executar) as (
  values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)
),
medido as (
  select e.papel,
         e.deve_executar,
         (select oid from fn) is not null as tem_funcao,
         e.papel = 'PUBLIC' or r.oid is not null as tem_papel,
         case
           when (select oid from fn) is null then null
           when e.papel = 'PUBLIC' then exists (select 1 from acl where grantee = 0::oid and privilege_type = 'EXECUTE')
           when r.oid is null then null
           else has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
         end as executa,
         exists (select 1 from acl
                  where privilege_type = 'EXECUTE'
                    and grantee = case when e.papel = 'PUBLIC' then 0::oid else r.oid end) as grant_direto
    from esperado e
    left join pg_roles r on r.rolname = e.papel
)
select papel,
       deve_executar,
       executa,
       grant_direto,
       coalesce(tem_funcao and tem_papel
                and executa = deve_executar
                and (not deve_executar or grant_direto), false) as certo,
       case
         when not tem_funcao then 'brizu_resgatar_cupom_no_agendamento(uuid, text) não existe'
         when not tem_papel then 'papel não existe neste banco'
         when deve_executar and not executa then 'não executa (falta o GRANT da 003626)'
         when deve_executar and not grant_direto then 'executa só por herança, sem grant direto'
         when not deve_executar and executa then 'executa e não devia (anon/PUBLIC resgataria cupom alheio)'
       end as motivo
  from medido
  ) passo300;

-- 770) TRAVA: as respostas do cadastro só pela dona principal, fora do suporte (20261124003770). Certo = "ok".
select case when dona and not fora and travas
            then 'ok: respostas do cadastro fechadas na dona principal'
            else ('BLOQUEADOR respostas do cadastro: dona=' || dona || ' fora=' || fora || ' travas=' || travas)::int::text
       end as resultado
  from (
    select (select bool_and(coalesce(has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'), false)) from unnest(r.tela) f) as dona,
           (select bool_or(coalesce(has_function_privilege(p.papel, to_regprocedure(f), 'EXECUTE'), false))
              from unnest(r.tela) f cross join unnest(array['anon', 'service_role']) as p(papel)) as fora,
           (select bool_and(coalesce(pg_get_functiondef(to_regprocedure(f)) like '%PERFORM private.brizu_exige_dona_principal_no_comeco(_shop_id)%', false))
              from unnest(r.tela) f)
             and coalesce(pg_get_functiondef(to_regprocedure('private.brizu_exige_dona_principal_no_comeco(uuid)'))
                          like '%private.brizu_em_suporte()%is_shop_primary_owner%', false)
             and not exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) as p(papel)
                              where has_function_privilege(p.papel, to_regprocedure('private.brizu_exige_dona_principal_no_comeco(uuid)'), 'EXECUTE')) as travas
      from (select array['public.brizu_responder_cadastro(uuid,text,text,text)',
                         'public.brizu_dispensar_comece_por_aqui(uuid)'] as tela) r
  ) passo770;

-- 760) TRAVA: indicação entre estabelecimentos no lugar, fechada para quem não é da dona, com a recompensa DESLIGADA
--      (20261124003760). Certo = "ok". Dá ERRO também se a recompensa estiver ligada: ligar é decisão da dona, depois do deploy.
select case when tela and not fora and tabelas_fechadas and travas and configurada and not ligada
            then 'ok: indicação entre estabelecimentos pronta, com a recompensa desligada'
            else ('BLOQUEADOR indicação: tela=' || tela || ' fora=' || fora || ' tabelas_fechadas=' || tabelas_fechadas
                  || ' travas=' || travas || ' configurada=' || configurada || ' recompensa_ligada=' || ligada)::int::text end as resultado
  from (
    select (select bool_and(coalesce(has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE'), false)) from unnest(r.tela) f)
             and coalesce(has_function_privilege('service_role', to_regprocedure(r.plataforma), 'EXECUTE'), false) as tela,
           (select bool_or(coalesce(has_function_privilege('anon', to_regprocedure(f), 'EXECUTE'), false)) from unnest(r.tela || r.plataforma) f)
             or coalesce(has_function_privilege('authenticated', to_regprocedure(r.plataforma), 'EXECUTE'), false) as fora,
           (select bool_and(coalesce(not has_table_privilege(p.papel, to_regclass('private.' || t.nome), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as p(papel)
             cross join unnest(array['brizu_codigos_de_indicacao', 'brizu_indicacoes_entre_estabelecimentos',
                                     'brizu_indicacoes_recusadas', 'brizu_indicacao_config']) as t(nome)) as tabelas_fechadas,
           -- as quatro portas perguntam quem é antes de responder, e o registro confere a autoindicação
           (select bool_and(coalesce(pg_get_functiondef(to_regprocedure(f)) like '%PERFORM private.brizu_exige_dona_na_indicacao(_shop_id)%', false))
              from unnest(r.tela) f)
             and coalesce(pg_get_functiondef(to_regprocedure('public.brizu_informar_indicacao(uuid,text)'))
                          like '%private.brizu_motivo_da_autoindicacao(_shop_id, v_indicador)%', false) as travas,
           (select count(*) = 1 from private.brizu_indicacao_config) as configurada,
           coalesce((select bool_or(c.recompensa_ligada) from private.brizu_indicacao_config c), false) as ligada
      from (select array['public.brizu_gerar_codigo_de_indicacao(uuid)', 'public.brizu_informar_indicacao(uuid,text)',
                         'public.brizu_tirar_indicacao(uuid)', 'public.brizu_indicacoes_do_estabelecimento(uuid)'] as tela,
                   'public.brizu_plataforma_indicacoes(uuid)' as plataforma) r
  ) passo760;

-- 750) TRAVA: a soma das unidades é da própria pessoa, sem loja no parâmetro, e só para quem entrou (20261124003750).
--      Certo = "ok".
select case when usuario and not anonimo and definer and da_propria_pessoa
            then 'ok: a soma das unidades só mostra as lojas de quem pergunta como dona'
            else ('BLOQUEADOR unidades: authenticated=' || usuario || ' anon=' || anonimo || ' definer=' || definer
                  || ' da_propria_pessoa=' || da_propria_pessoa)::int::text end as resultado
  from (
    select coalesce(has_function_privilege('authenticated', f, 'EXECUTE'), false) as usuario,
           coalesce(has_function_privilege('anon', f, 'EXECUTE'), false) as anonimo,
           coalesce((select p.prosecdef from pg_proc p where p.oid = f), false) as definer,
           coalesce(pg_get_functiondef(f) like '%v_uid uuid := auth.uid();%'
                    and pg_get_functiondef(f) like '%AND public.brizu_dona_da_loja(s.id, v_uid)%', false) as da_propria_pessoa
      from (select to_regprocedure('public.brizu_resumo_das_unidades(date,date)') as f) alvo
  ) passo750;

-- 660) TRAVA: vigia das rotinas (20261124003660). Toda rotina agendada tem linha, toda rotina só SQL da lista está
--      agendada, a conferência e o e-mail estão ativos e só o servidor do app chama as funções. Certo = "ok".
select case when cardinality(sem_linha) = 0 and cardinality(sem_agenda) = 0 and vigia = 2 and not portas
            then 'ok: rotina parada avisa a plataforma'
            else ('BLOQUEADOR vigia: sem linha=' || sem_linha::text || ' sem agendamento=' || sem_agenda::text
                  || ' rotinas da vigia ativas=' || vigia || ' porta aberta=' || portas)::int::text end as resultado
  from (
    select array(select j.jobname from cron.job j
                  where j.jobname ~ '^(brizu|barber)-' and not exists (select 1 from private.brizu_rotinas r where r.nome = j.jobname)
                  order by 1) as sem_linha,
           array(select r.nome from private.brizu_rotinas r
                  where not r.pela_rota and not exists (select 1 from cron.job j where j.jobname = r.nome and j.active)
                  order by 1) as sem_agenda,
           (select count(*) from cron.job j where j.jobname in ('brizu-vigia-das-rotinas', 'brizu-vigia-aviso') and j.active) as vigia,
           coalesce((select bool_or(coalesce(has_function_privilege(p.papel, to_regprocedure(f.nome), 'EXECUTE'), true))
                       from unnest(array['anon', 'authenticated']) as p(papel)
                      cross join unnest(array['public.brizu_rotina_ok(text,integer)','public.brizu_rotinas_situacao()',
                                              'public.brizu_rotinas_reservar_email()', 'public.brizu_rotinas_devolver_email(uuid[])',
                                              'public.brizu_rotinas_email_enviado(uuid[])',
                                              'public.brizu_agendar_vigia_aviso()', 'public.brizu_notas_sem_arquivo()']) as f(nome)), true) as portas
  ) passo660;

-- 700) TRAVA: o horário do profissional vale em toda reserva (20261124003700, roteiro item 1.700). Dá ERRO se alguma função
--      ainda pergunta à régua sem dizer o profissional (três argumentos), se a reserva pública confere sem a trava, ou se as
--      duas funções da tela Horário da equipe (003704) faltam, estão ao alcance de anon ou fechadas à equipe. Tudo certo = uma linha "ok".
select case when falta is null then 'ok: o horário do profissional vale em toda reserva'
            else ('BLOQUEADOR horário do profissional: ' || falta)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as falta
      from (
        select 'régua sem o profissional em ' || p.proname as que
          from pg_proc p
         where p.prosrc ~ 'brizu_no_expediente\s*\([^,()]+,[^,()]+,[^,()]+\)'
           and p.oid is distinct from to_regprocedure('private.brizu_no_expediente(uuid,uuid,timestamptz,timestamptz)')
        union all
        select 'régua com o profissional ausente' where to_regprocedure('private.brizu_no_expediente(uuid,uuid,timestamptz,timestamptz)') is null
        union all
        select 'reserva pública sem a trava'
         where not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'dz23_validate_public_booking'
                              and p.prosrc ~ 'trava_profissional\(_professional_id\);\s+IF NOT private\.brizu_no_expediente\(')
        union all
        select f.nome || ' com acesso errado ou ausente'
          from (values ('public.brizu_horarios_dos_profissionais(uuid)'),
                       ('public.brizu_salvar_horario_do_profissional(uuid,jsonb,integer,text)')) as f(nome)
         where to_regprocedure(f.nome) is null
            or has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE')
            or not has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')
      ) o
  ) passo700;

-- 701) TRAVA: o horário especial de uma data vale na régua (20261124003701, roteiro item 1.701). Dá ERRO se as janelas do dia
--      não leem a tabela, se a tabela ficou aberta à API, ou se as funções faltam ou estão com o papel errado.
select case when falta is null then 'ok: o horário especial de uma data vale em toda reserva'
            else ('BLOQUEADOR horário especial: ' || falta)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as falta
      from (
        select 'as janelas do dia não leem o horário especial' as que
         where not coalesce(pg_get_functiondef(to_regprocedure('private.brizu_janelas_do_dia(uuid,date)'))
                              like '%brizu_horarios_especiais%', false)
        union all
        select 'tabela aberta à API ou ausente'
         where to_regclass('public.brizu_horarios_especiais') is null
            or has_table_privilege('anon', to_regclass('public.brizu_horarios_especiais'), 'SELECT, INSERT, UPDATE, DELETE')
            or has_table_privilege('authenticated', to_regclass('public.brizu_horarios_especiais'), 'SELECT, INSERT, UPDATE, DELETE')
        union all
        select f.nome || ' com acesso errado ou ausente'
          from (values ('public.brizu_dias_especiais(uuid,date,date)', false),
                       ('public.brizu_dias_especiais_publicos(uuid)', true),
                       ('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)', false)) as f(nome, visitante)
         where to_regprocedure(f.nome) is null
            or has_function_privilege('anon', to_regprocedure(f.nome), 'EXECUTE') is distinct from f.visitante
            or not has_function_privilege('authenticated', to_regprocedure(f.nome), 'EXECUTE')
      ) o
  ) passo701;

-- 702) TRAVA: o intervalo entre sessões do pacote vale em todo caminho (20261124003702, roteiro item 1.702). Dá ERRO e diz qual
--      função marca, move ou remarca sem fazer a conta, se sobrou a assinatura antiga ou se a API alcança a conta.
select case when falta is null then 'ok: o intervalo entre sessões do pacote vale em todo caminho'
            else ('BLOQUEADOR intervalo entre sessões: ' || falta)::int::text end as resultado
  from (
    select string_agg(o.que, ', ') as falta
      from (
        select f.nome || ' não faz a conta' as que
          from (values ('public.brizu_agendar_com_pacote(uuid,uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean,boolean,boolean)', 'brizu_conflito_de_intervalo'),
                       ('public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)', 'brizu_conflito_de_intervalo'),
                       ('public.brizu_mover_atendimento(uuid,uuid,timestamptz,boolean,boolean,text,jsonb,uuid,timestamptz,boolean)', 'brizu_intervalo_ao_remarcar'),
                       ('public.reschedule_appointment_safe(uuid,uuid,timestamptz,timestamptz)', 'brizu_intervalo_ao_remarcar'),
                       ('private.brizu_remarcar_nucleo(uuid,timestamptz,uuid,uuid,uuid,text)', 'brizu_intervalo_ao_remarcar'),
                       ('private.brizu_intervalo_ao_remarcar(uuid,timestamptz)', 'brizu_conflito_de_intervalo')) as f(nome, conta)
         where not coalesce((select p.prosrc like '%private.' || f.conta || '(%' from pg_proc p where p.oid = to_regprocedure(f.nome)), false)
        union all
        select p.proname || ' com ' || count(*) || ' assinaturas'
          from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname in ('brizu_agendar_com_pacote', 'brizu_mover_atendimento')
         group by p.proname having count(*) > 1
        union all
        select f.nome || ' ausente ou ao alcance de ' || r.papel
          from (values ('private.brizu_conflito_de_intervalo(uuid,timestamptz,uuid)'),
                       ('private.brizu_intervalo_ao_remarcar(uuid,timestamptz)')) as f(nome)
         cross join (values ('anon'), ('authenticated'), ('service_role')) as r(papel)
         where coalesce(has_function_privilege(r.papel, to_regprocedure(f.nome), 'EXECUTE'), true)
        union all
        select 'coluna intervalo_minimo_dias ausente'
         where not exists (select 1 from pg_attribute a where a.attrelid = 'public.service_packages'::regclass
                              and a.attname = 'intervalo_minimo_dias' and not a.attisdropped)
      ) o
  ) passo702;

-- 703) TRAVA: a busca por data respeita o horário especial (20261124003703, roteiro item 1.703). Dá ERRO se a conferência do
--      dia da vitrine não lê a data especial, ou se a leitura falta ou está ao alcance de anon.
select case when count(*) = 1 then 'ok: a busca por data respeita o horário especial'
            else ('BLOQUEADOR busca por data: a conferência do dia não lê o horário especial (' || count(*) || ' de 1)')::int::text
       end as resultado
  from pg_proc p
 where p.oid = to_regprocedure('public.brizu_catalogo_atende_no_dia(uuid,date,text)')
   and p.prosrc like '%private.brizu_tem_horario_especial(%'
   and has_function_privilege('anon', to_regprocedure('private.brizu_tem_horario_especial(uuid,date)'), 'EXECUTE') is false;

-- 704) TRAVA: a gravação do horário do profissional recusa o dia de trás para frente e o intervalo fora do horário, e a
--      leitura traz o nome que a tela mostra (20261124003704, roteiro item 1.704). Dá ERRO se faltar um dos dois.
select case when count(*) = 2 then 'ok: a tela Horário da equipe tem o que precisa no banco'
            else ('BLOQUEADOR horário da equipe: falta a recusa do turno ou o nome na leitura (' || count(*) || ' de 2)')::int::text
       end as resultado
  from pg_proc p
 where (p.oid = to_regprocedure('public.brizu_salvar_horario_do_profissional(uuid,jsonb,integer,text)')
        and p.prosrc like '%private.brizu_recusa_do_turno(%')
    or (p.oid = to_regprocedure('public.brizu_horarios_dos_profissionais(uuid)')
        and p.prosrc like '%''nome'', p.name%');

-- 755) TRAVA: domínio próprio sem acesso direto, só o servidor marca e resolve, e a reconferência agendada
-- (20261124003755). Certo = "ok".
select case when tabela_fechada and servidor and not api and dona and plano and rotina
            then 'ok: domínio próprio fechado, só o servidor confirma a posse, e a reconferência está agendada'
            else ('BLOQUEADOR dominio: tabela_fechada=' || tabela_fechada || ' servidor=' || servidor
                  || ' api=' || api || ' dona=' || dona || ' plano=' || plano || ' rotina=' || rotina)::int::text end as resultado
  from (
    select coalesce((select bool_and(not has_table_privilege(r, to_regclass('public.brizu_dominios'), 'SELECT, INSERT, UPDATE, DELETE'))
                       from unnest(array['anon', 'authenticated', 'service_role']) r), false) as tabela_fechada,
           -- as três da dona: pela sessão sim, visitante não
           (select count(*) from unnest(array[to_regprocedure('public.brizu_dominios_da_loja(uuid)'),
                                              to_regprocedure('public.brizu_dominio_cadastrar(uuid,text)'),
                                              to_regprocedure('public.brizu_dominio_remover(uuid,uuid)')]) p
             where has_function_privilege('authenticated', p, 'EXECUTE')
               and not has_function_privilege('anon', p, 'EXECUTE')) = 3 as dona,
           count(*) filter (where has_function_privilege('service_role', f, 'EXECUTE')) = 6 as servidor,
           coalesce(bool_or(coalesce(has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE'), true)), true) as api,
           coalesce((select bool_and(not has_table_privilege(r, to_regclass('private.brizu_planos_sem_dominio'), 'SELECT, INSERT, UPDATE, DELETE'))
                       from unnest(array['anon', 'authenticated', 'service_role']) r), false) as plano,
           exists (select 1 from cron.job j where j.jobname = 'brizu-reconferir-dominios' and j.active) as rotina
      from unnest(array[to_regprocedure('public.brizu_dominio_verificado(uuid,uuid,text)'),
                        to_regprocedure('public.brizu_dominio_resolver(text)'),
                        to_regprocedure('public.brizu_dominios_conhecidos()'),
                        to_regprocedure('public.brizu_dominios_a_reconferir(integer)'),
                        to_regprocedure('public.brizu_dominio_reconferido(uuid,text,text)'),
                        to_regprocedure('public.brizu_agendar_dominios()')]) f
  ) passo755;

-- 775) TRAVA: o caminho até assinar só é contado e lido pelo servidor, a leitura confere o super admin, e a limpeza de 13 meses
--      está agendada e na lista da vigia, se a vigia existir (20261124003775). Certo = "ok".
select case when servidor and not fora and tabela_fechada and confere and agendada and vigiada
            then 'ok: o caminho até assinar está fechado e a limpeza das contagens está agendada'
            else ('BLOQUEADOR caminho até assinar: servidor=' || servidor || ' fora=' || fora || ' tabela_fechada=' || tabela_fechada
                  || ' confere=' || confere || ' agendada=' || agendada || ' vigiada=' || vigiada)::int::text end as resultado
  from (
    select (select bool_and(coalesce(has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE'), false)) from unnest(r.portas) f) as servidor,
           (select bool_or(coalesce(has_function_privilege(p.papel, to_regprocedure(f), 'EXECUTE'), false))
              from unnest(array['anon', 'authenticated']) as p(papel) cross join unnest(r.portas) f)
             or (select bool_or(coalesce(has_function_privilege(p.papel, to_regprocedure('private.brizu_apagar_contagens_antigas()'), 'EXECUTE'), true))
                   from unnest(array['anon', 'authenticated', 'service_role']) as p(papel)) as fora,
           (select bool_and(coalesce(not has_table_privilege(p.papel, to_regclass('private.brizu_passos_do_site'), 'SELECT, INSERT, UPDATE, DELETE'), false))
              from unnest(array['anon', 'authenticated', 'service_role']) as p(papel)) as tabela_fechada,
           coalesce(pg_get_functiondef(to_regprocedure(r.portas[2])) like '%IF _ator IS NULL OR NOT coalesce(public.has_role(_ator, ''super_admin''%', false) as confere,
           (xpath('/table/row/n/text()', query_to_xml(case when to_regclass('cron.job') is null then 'select 0 as n'
              else $q$select count(*) as n from cron.job where jobname = 'brizu-retencao-contagens' and active and schedule = '57 4 * * *'
                       and command = 'SELECT private.brizu_apagar_contagens_antigas()'$q$ end, false, false, '')))[1]::text = '1' as agendada,
           (xpath('/table/row/n/text()', query_to_xml(case when to_regclass('private.brizu_rotinas') is null then 'select 1 as n'
              else $q$select count(*) as n from private.brizu_rotinas where nome = 'brizu-retencao-contagens'$q$ end, false, false, '')))[1]::text = '1' as vigiada
      from (select array['public.brizu_contar_passo_do_site(text,text)', 'public.brizu_plataforma_caminho_ate_assinar(uuid,integer)'] as portas) r
  ) passo775;

-- 288) TRAVA: o motor de salão e estética saiu (20261124003731 e 003732, item 1.288).
select case when views + funcoes + gatilhos + tabelas + coluna = 0
            then 'ok: nada do motor de salão e estética ficou'
            else ('BLOQUEADOR motor de salão: views=' || views || ' funcoes=' || funcoes || ' gatilhos=' || gatilhos
                  || ' tabelas=' || tabelas || ' coluna=' || coluna)::int::text
       end as resultado
  from (
    select (select count(*) from pg_views where schemaname = 'public' and viewname like 'beauty\_%') as views,
           (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname in ('public', 'private')
               and (p.proname like '%beauty%' or p.proname = 'dz23_replace_professional_schedule')
               and p.proname not like 'dz23\_beauty\_record\_%' and p.proname <> 'dz23_can_write_beauty_record') as funcoes,
           (select count(*) from pg_trigger where not tgisinternal and tgname like '%beauty%') as gatilhos,
           (select count(*) from pg_tables where schemaname = 'public' and tablename like 'beauty\_%\_write\_guard') as tabelas,
           (select count(*) from information_schema.columns where table_schema = 'public'
             and table_name = 'shop_onboarding_state' and column_name = 'business_segments') as coluna
  ) passo288;

-- 705) TRAVA: remover o horário especial de um feriado reaberto fecha o dia de novo (20261124003705, roteiro item 1.705). Dá
--      ERRO se a gravação não devolve o fechamento ou se a leitura não diz à tela que o dia volta a fechar.
select case when count(*) = 2 then 'ok: remover o horário especial devolve o feriado'
            else ('BLOQUEADOR horário especial: a remoção não devolve o feriado ou a tela não avisa (' || count(*) || ' de 2)')::int::text
       end as resultado
  from pg_proc p
 where (p.oid = to_regprocedure('public.brizu_salvar_dia_especial(uuid,date,jsonb,integer,text)')
        and p.prosrc like '%RETURNING e.fechado_marca, e.fechado_titulo%')
    or (p.oid = to_regprocedure('public.brizu_dias_especiais(uuid,date,date)')
        and p.prosrc like '%''fica_fechado'', coalesce(%');

-- 740) TRAVA: a plataforma corrige pelo pedido (20261124003740, roteiro item 1.219). Dá ERRO se falta uma rotina, se a API as
--      executa, se o gatilho que apaga o valor pedido está desligado ou se sobrou valor pedido em pedido fechado. "ok" = certo.
select case
         when rotinas = 6 and abertas = 0 and internas = 2 and travas = 3 and gatilho and sobra = 0
           then 'ok: a plataforma só aplica o que a pessoa pediu, e o valor pedido sai no fechamento'
         else ('BLOQUEADOR correção pela plataforma: rotinas=' || rotinas || ' abertas=' || abertas || ' internas=' || internas
               || ' travas=' || travas || ' gatilho=' || gatilho || ' sobra=' || sobra)::int::text
       end as resultado
  from (
    select count(f) as rotinas,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           (select count(*) from unnest(array['private.lgpd_apagar_valores_pedidos()',
                    'private.lgpd_situacao_do_campo(public.lgpd_pedidos_titular,public.clients,text)']) i
             where to_regprocedure(i) is not null and not has_function_privilege('anon', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('authenticated', to_regprocedure(i), 'EXECUTE')
               and not has_function_privilege('service_role', to_regprocedure(i), 'EXECUTE')) as internas,
           (select count(*) from pg_constraint c
             where c.conrelid = 'public.lgpd_pedidos_titular'::regclass and c.convalidated
               and c.conname in ('lgpd_pedidos_titular_valores_check', 'lgpd_pedidos_titular_corrigidos_check',
                                 'lgpd_pedidos_titular_aviso_check')) as travas,
           exists (select 1 from pg_trigger t where t.tgname = 'zzz_lgpd_apagar_valores_pedidos' and t.tgenabled = 'O'
                      and t.tgrelid = 'public.lgpd_pedidos_titular'::regclass) as gatilho,
           (select count(*) from public.lgpd_pedidos_titular p where p.status <> 'aberto' and to_jsonb(p)->>'valores' is not null) as sobra
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.lgpd_anotar_valores_do_pedido(text,text,jsonb)', 'public.lgpd_plataforma_abrir_correcao(uuid,uuid)',
                                'public.lgpd_plataforma_corrigir(uuid,uuid,text,text,text)', 'public.lgpd_reservar_aviso_de_correcao()',
                                'public.lgpd_aviso_de_correcao_entregue(uuid)', 'public.lgpd_avisos_de_correcao_sem_entrega(uuid)']) n) x
  ) passo740;

-- 741) TRAVA: custo de WhatsApp (20261124003741, roteiro item 1.208). Dá ERRO se falta uma rotina, se a API a executa ou se a
--      tabela da tarifa está aberta. "ok" = certo. O índice é conferido no passo 2.
select case
         when rotinas = 2 and abertas = 0 and tabela then 'ok: custo de WhatsApp só do servidor'
         else ('BLOQUEADOR custo de WhatsApp: rotinas=' || rotinas || ' abertas=' || abertas || ' tabela=' || tabela)::int::text
       end as resultado
  from (
    select count(f) as rotinas,
           count(f) filter (where has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
                               or not has_function_privilege('service_role', f, 'EXECUTE')) as abertas,
           coalesce((select bool_and(not has_table_privilege(papel, to_regclass('private.brizu_tarifa_whatsapp'),
                                                             'SELECT, INSERT, UPDATE, DELETE'))
                       from unnest(array['anon', 'authenticated', 'service_role']) papel), false) as tabela
      from (select to_regprocedure(n)::oid as f
              from unnest(array['public.brizu_plataforma_definir_tarifa_whatsapp(uuid,numeric)',
                                'public.brizu_plataforma_whatsapp_do_mes(date)']) n) x
  ) passo741;

-- 1192) TRAVA: o contato da lista de clientes sai da leitura direta e passa por função, com teto e registro (20261124003661).
--       Certo = "ok". authenticated não lê telefone/e-mail/aniversário/conciliação/origem-do-email por coluna; lê o nome;
--       a view client_intelligence não tem phone; as funções de contato existem e são da equipe (authenticated, nunca anon);
--       brizu_salvar_ficha é SECURITY INVOKER (a loja sem plano cai no gate restritivo de escrita de graça, 42501);
--       o registro de volume existe.
select case when sem_phone and sem_email and sem_nascimento and sem_conc and sem_orig and le_nome
                 and view_sem_phone and funcoes and nunca_anon and salvar_invoker and registro
            then 'ok: contato da lista só por função, com teto e registro'
            else ('BLOQUEADOR lista-clientes: sem_phone=' || sem_phone || ' sem_email=' || sem_email
                  || ' sem_nascimento=' || sem_nascimento || ' sem_conciliacao=' || sem_conc || ' sem_origem_email=' || sem_orig
                  || ' le_nome=' || le_nome || ' view_sem_phone=' || view_sem_phone || ' funcoes_equipe=' || funcoes
                  || ' nunca_anon=' || nunca_anon || ' salvar_ficha_invoker=' || salvar_invoker
                  || ' registro=' || registro)::int::text end as resultado
  from (
    select
      not has_column_privilege('authenticated', 'public.clients', 'phone', 'SELECT') as sem_phone,
      not has_column_privilege('authenticated', 'public.clients', 'email', 'SELECT') as sem_email,
      not has_column_privilege('authenticated', 'public.clients', 'birthday', 'SELECT') as sem_nascimento,
      not has_column_privilege('authenticated', 'public.clients', 'telefone_em_conciliacao', 'SELECT') as sem_conc,
      not has_column_privilege('authenticated', 'public.clients', 'email_informado_pelo_cliente', 'SELECT') as sem_orig,
      has_column_privilege('authenticated', 'public.clients', 'name', 'SELECT') as le_nome,
      not exists (select 1 from pg_attribute a
                   where a.attrelid = to_regclass('public.client_intelligence') and a.attname = 'phone' and a.attnum > 0 and not a.attisdropped) as view_sem_phone,
      coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_lista_de_clientes(uuid,text,text,jsonb,integer)'), 'EXECUTE'), false)
        and coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_contatos_das_fichas(uuid,uuid[])'), 'EXECUTE'), false)
        and coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_meu_contato()'), 'EXECUTE'), false)
        and coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_contas_de_fidelidade(uuid,text,integer)'), 'EXECUTE'), false)
        and coalesce(has_function_privilege('authenticated', to_regprocedure('public.brizu_ficha_por_telefone(uuid,text)'), 'EXECUTE'), false) as funcoes,
      not coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_lista_de_clientes(uuid,text,text,jsonb,integer)'), 'EXECUTE'), false)
        and not coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_contatos_das_fichas(uuid,uuid[])'), 'EXECUTE'), false)
        and not coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_meu_contato()'), 'EXECUTE'), false)
        and not coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_contas_de_fidelidade(uuid,text,integer)'), 'EXECUTE'), false)
        and not coalesce(has_function_privilege('anon', to_regprocedure('public.brizu_ficha_por_telefone(uuid,text)'), 'EXECUTE'), false) as nunca_anon,
      -- 3661: brizu_salvar_ficha É INVOKER de propósito (a loja sem plano cai no gate restritivo de escrita,
      -- 42501, sem custo; nenhuma porta DEFINER exposta grava em clients). A trava exige INVOKER, não DEFINER.
      not coalesce((select p.prosecdef from pg_proc p where p.oid = to_regprocedure('public.brizu_salvar_ficha(uuid,timestamptz,text,text,date,text)')), true) as salvar_invoker,
      (to_regclass('private.brizu_leitura_de_contato') is not null and to_regclass('private.brizu_config_leitura_contato') is not null) as registro
  ) passo1192;

-- 294) TRAVA: ajustes de períodos já enviados (20261124003690, item 1.294). Dá ERRO se: o envelope
--      (brizu_exportar_para_o_contador) ou os ajustes (brizu_ajustes_do_contador) não executam por
--      authenticated, ou executam por anon/PUBLIC; as subfunções internas (brizu_linhas_do_contador,
--      brizu_livro_do_contador) executam por alguém da API ou PUBLIC; alguma das duas tabelas do retrato
--      (private.brizu_arquivos_do_contador, private.brizu_retrato_do_contador) tem privilégio de navegador
--      ou PUBLIC, está sem RLS, tem política ou está numa publicação (realtime); ou existe arquivo sem
--      nenhuma linha de retrato (órfão). Tudo certo = uma linha "ok".
with fn(rotulo, oid) as (
  values
    ('env', to_regprocedure('public.brizu_exportar_para_o_contador(uuid, date, date)')),
    ('ajq', to_regprocedure('public.brizu_ajustes_do_contador(uuid)')),
    ('lin', to_regprocedure('private.brizu_linhas_do_contador(uuid, date, date)')),
    ('liv', to_regprocedure('private.brizu_livro_do_contador(uuid, date, date)'))
),
fn_acl as (
  select f.rotulo,
         f.oid is not null as existe,
         coalesce(f.oid is not null and has_function_privilege('authenticated', f.oid, 'EXECUTE'), false) as auth,
         coalesce(f.oid is not null and has_function_privilege('anon', f.oid, 'EXECUTE'), false) as anon,
         coalesce(f.oid is not null and exists (
           select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.oid = f.oid and a.grantee = 0 and a.privilege_type = 'EXECUTE'), false) as pub
    from fn f
),
tab as (
  select c.relname,
         c.relrowsecurity as rls,
         (has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
           or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE, TRIGGER')
           or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
           or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE, TRIGGER')) as aberta,
         exists (select 1 from pg_policies p where p.schemaname = 'private' and p.tablename = c.relname) as com_politica,
         exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where a.grantee = 0) as para_public,
         exists (select 1 from pg_publication_tables pt where pt.schemaname = 'private' and pt.tablename = c.relname) as realtime
    from pg_class c
   where c.relnamespace = 'private'::regnamespace
     and c.relname in ('brizu_arquivos_do_contador', 'brizu_retrato_do_contador')
)
select case
         when (select bool_and(existe) from fn_acl)
              and (select auth from fn_acl where rotulo = 'env') and (select auth from fn_acl where rotulo = 'ajq')
              and not (select bool_or(anon or pub) from fn_acl where rotulo in ('env', 'ajq'))
              and not (select bool_or(auth or anon or pub) from fn_acl where rotulo in ('lin', 'liv'))
              and (select count(*) from tab) = 2
              and (select bool_and(rls) from tab)
              and not (select bool_or(aberta or com_politica or para_public or realtime) from tab)
              and not exists (select 1 from private.brizu_arquivos_do_contador a
                               where not exists (select 1 from private.brizu_retrato_do_contador r where r.arquivo_id = a.id))
           then 'ok: ajustes de períodos enviados — funções e tabelas do 1.294 no lugar, sem arquivo órfão'
         else ('BLOQUEADOR contador 1.294: funcoes_existem=' || (select bool_and(existe) from fn_acl)
               || ' env_auth=' || (select auth from fn_acl where rotulo = 'env')
               || ' ajq_auth=' || (select auth from fn_acl where rotulo = 'ajq')
               || ' publicas=env/ajq_anon_ou_pub=' || (select bool_or(anon or pub) from fn_acl where rotulo in ('env', 'ajq'))
               || ' internas_expostas=' || (select bool_or(auth or anon or pub) from fn_acl where rotulo in ('lin', 'liv'))
               || ' tabelas=' || (select count(*) from tab)
               || ' rls=' || (select bool_and(rls) from tab)
               || ' tab_problema=' || (select bool_or(aberta or com_politica or para_public or realtime) from tab)
               || ' orfaos=' || (select count(*) from private.brizu_arquivos_do_contador a
                                  where not exists (select 1 from private.brizu_retrato_do_contador r where r.arquivo_id = a.id)))::int::text
       end as resultado;
