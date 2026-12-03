-- Impressão digital dos schemas do Brizu: uma linha por objeto, para comparar dois bancos.
with s(n) as (values ('public'), ('private'), ('dz23_public_projection'))
select 'tabela', c.relnamespace::regnamespace || '.' || c.relname || ' rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity
from pg_class c where c.relkind in ('r','p') and c.relnamespace::regnamespace::text in (select n from s)
union all
select 'coluna', table_schema || '.' || table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable || ' def=' || coalesce(column_default, '')
from information_schema.columns where table_schema in (select n from s)
union all
select 'funcao', p.pronamespace::regnamespace || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') secdef=' || p.prosecdef || ' md5=' || md5(replace(pg_get_functiondef(p.oid), chr(13), ''))
from pg_proc p where p.pronamespace::regnamespace::text in (select n from s) and p.prokind in ('f','p')
union all
select 'visao', schemaname || '.' || viewname || ' md5=' || md5(definition) from pg_views where schemaname in (select n from s)
union all
select 'gatilho', c.relnamespace::regnamespace || '.' || c.relname || '.' || t.tgname || ' md5=' || md5(pg_get_triggerdef(t.oid))
from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relnamespace::regnamespace::text in (select n from s)
union all
select 'politica', schemaname || '.' || tablename || '.' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ',') || ' md5=' || md5(coalesce(qual, '') || '|' || coalesce(with_check, ''))
from pg_policies where schemaname in (select n from s) or (schemaname = 'storage' and tablename = 'objects')
union all
select 'indice', schemaname || '.' || indexname || ' md5=' || md5(indexdef) from pg_indexes where schemaname in (select n from s)
union all
select 'restricao', c.connamespace::regnamespace || '.' || conrelid::regclass || '.' || c.conname || ' md5=' || md5(pg_get_constraintdef(c.oid))
from pg_constraint c where c.connamespace::regnamespace::text in (select n from s)
union all
select 'permissao', table_schema || '.' || table_name || ' ' || grantee || ' ' || privilege_type
from information_schema.role_table_grants where table_schema in (select n from s) and grantee not like 'dz23_%' and grantee not in ('supabase_admin', 'postgres')
union all
select 'permissao_funcao', routine_schema || '.' || routine_name || ' ' || grantee
from information_schema.role_routine_grants where routine_schema in (select n from s) and grantee not like 'dz23_%' and grantee not in ('supabase_admin', 'postgres')
union all
select 'tipo', t.typnamespace::regnamespace || '.' || t.typname || ' ' || coalesce((select string_agg(enumlabel, ',' order by enumsortorder) from pg_enum e where e.enumtypid = t.oid), '')
from pg_type t where t.typtype = 'e' and t.typnamespace::regnamespace::text in (select n from s)
union all
select 'tempo_real', schemaname || '.' || tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname in (select n from s)
union all
select 'dados', 'plan_entitlements=' || (select count(*) from public.plan_entitlements) || ' blog_categories=' || (select count(*) from public.blog_categories)
order by 1, 2;
