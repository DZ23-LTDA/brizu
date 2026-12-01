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
