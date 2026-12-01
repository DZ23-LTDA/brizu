-- Pré-voo do deploy das migrações do Brizu (SOMENTE LEITURA).
-- Rodar no banco de PRODUÇÃO antes de aplicar as migrações pendentes; nada aqui
-- altera dados. Roteiro e o que fazer com cada resultado: docs/deploy/pre-voo.md
-- (riscos R2, R7 e R9 do PLANO-BRIZU.md).
--
-- Cada passo é UM select. O SQL Editor do Supabase só mostra o resultado do
-- último comando executado: rode um passo por vez (selecione o bloco e Run).
--
-- Ao acrescentar uma migração nova em supabase/migrations/, acrescente a versão
-- na lista do passo 0 (o teste tests/unit/pre-voo-migracoes.test.ts cobra isso).

-- 0) Migrações: cada versão esperada (arquivos do repositório a partir de
--    20261124001400) como 'aplicada', 'faltando' ou 'BLOQUEADOR: sem histórico';
--    e cada versão registrada no banco sem arquivo aqui como 'inesperada'.
with esperadas(versao) as (
  values
    ('20261124001400'), ('20261124001410'), ('20261124001420'), ('20261124001430'),
    ('20261124001440'), ('20261124001450'), ('20261124001460'), ('20261124001470'),
    ('20261124001480'), ('20261124001490'), ('20261124001500'), ('20261124001510'),
    ('20261124001520'), ('20261124001530'), ('20261124001540'), ('20261124001550'), ('20261124001560'),
    ('20261124001580'), ('20261124001590'), ('20261124001600'), ('20261124001610'), ('20261124001620'),
    ('20261124001630'), ('20261124001640'), ('20261124001650'), ('20261124001670'),
    ('20261124001690')
),
tem_historico as (
  select to_regclass('supabase_migrations.schema_migrations') is not null as ok
),
registradas as (
  -- só consulta a tabela de histórico se ela existir (sem ela, nenhuma linha)
  select x.versao
    from tem_historico h
    cross join lateral unnest(
      case when h.ok then
        xpath('/table/row/v/text()',
              query_to_xml(
                'select version as v from supabase_migrations.schema_migrations
                  where version >= ''20261124001400''', false, false, ''))::text[]
      else array[]::text[] end
    ) as x(versao)
)
select e.versao,
       case
         when not (select ok from tem_historico) then 'BLOQUEADOR: sem histórico da CLI'
         when e.versao in (select versao from registradas) then 'aplicada'
         else 'faltando'
       end as situacao
  from esperadas e
union all
select r.versao, 'inesperada (no banco, sem arquivo aqui)'
  from registradas r
 where r.versao not in (select versao from esperadas)
 order by 1;

-- 1) R2 — índice único "um Pix pendente por loja" (20261124001400).
--    Qualquer linha aqui é BLOQUEADOR: a migração cancela os pendentes antigos
--    (fica o mais novo, por created_at desc, id desc — o mesmo critério da
--    001400) e só a Woovi sabe se algum deles foi pago. Antes de aplicar a 001400,
--    conferir CADA correlation_id na Woovi (painel ou API).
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

-- 1b) Prova da pausa: o último Pix criado em todo o banco. Com a versão nova
--     (que não cria Pix) em todas as instâncias, ou com as antigas fora do modo
--     woovi e reiniciadas, este
--     horário tem de ficar parado (anterior à pausa) nas duas execuções.
select max(created_at) as ultimo_pix_criado from public.pix_charges;

-- 1c) Escrita em pix_charges fora do servidor (falha crítica corrigida pela
--     20261124001530). Antes da migração, mostra quem ainda pode escrever; depois
--     dela, tem de voltar vazio. Qualquer linha depois da 001530 é BLOQUEADOR.
--     Conta privilégio efetivo (herança, coluna, dono), não só a ACL da tabela.
select r.rolname as papel, p.priv as privilegio
  from pg_roles r
  cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
 where r.rolname !~ '^pg_'
   and not r.rolsuper
   and r.rolname not in ('postgres', 'service_role', 'supabase_admin')
   and (has_table_privilege(r.oid, 'public.pix_charges', p.priv)
        or (p.priv in ('INSERT', 'UPDATE')
            and has_any_column_privilege(r.oid, 'public.pix_charges', p.priv)))
 order by 1, 2;

-- 1d) TODOS os Pix "pagos": até a 20261124001530, qualquer membro podia inserir
--     em pix_charges pela API desde o schema inicial, inclusive com id da Woovi e
--     "pagamento confirmado" inventados. Nenhum campo local prova o pagamento:
--     conferir CADA linha na Woovi pelo correlation_id (e o gateway_charge_id).
--     Se a cobrança não existir lá, ou o valor não bater, é fraude: o plano
--     liberado por ela tem de ser revisto à mão. "sinal_de_suspeita" só ordena
--     a conferência (suspeitos primeiro); não dispensa conferir as demais.
--     Roda antes E DEPOIS das migrações: paid_at_confirmado e ativado_em só
--     existem a partir da 001400, por isso são lidas via to_jsonb (nulas antes).
--     A conferência que vale é a de DEPOIS da 001530: só então ninguém mais
--     consegue forjar uma linha; o que entrar depois veio do webhook da Woovi.
select p.id, p.shop_id, p.plan_code, p.amount_cents, p.correlation_id,
       p.gateway_charge_id, p.paid_at,
       to_jsonb(p) ->> 'paid_at_confirmado' as paid_at_confirmado,
       to_jsonb(p) ->> 'ativado_em' as ativado_em,
       to_jsonb(p) ->> 'ativacao_resultado' as ativacao_resultado,
       p.created_at,
       (p.gateway_charge_id is null
        or coalesce(to_jsonb(p) ->> 'paid_at_confirmado', 'false') <> 'true'
        or p.correlation_id not like 'dz23-%') as sinal_de_suspeita
  from public.pix_charges p
 where p.status = 'paid'
 order by sinal_de_suspeita desc, p.created_at desc;

-- 2) R9 — fuso único America/Sao_Paulo (20261124001480).
--    Lojas fora do fuso: a migração segue e só avisa; conciliar com cada loja.
select id, name, timezone
  from public.shops
 where timezone is distinct from 'America/Sao_Paulo'
 order by name;

-- 4) Permissão do is_super_admin (20261124001690). PÓS-VOO: rodar DEPOIS de
--    aplicar as migrações (antes delas o esperado é authenticated sem acesso, e
--    este passo marcaria isso como errado). Cada linha tem de sair com
--    "certo" = true: authenticated e service_role executam E têm o grant direto
--    na função (não só herdado); anon e PUBLIC não executam. Qualquer "certo" =
--    false é BLOQUEADOR: as 7 políticas TO authenticated que chamam a função
--    voltam a recusar tudo, ou o anônimo passa a executá-la. Se a função ou um
--    papel não existir, a linha sai com "certo" = false e o motivo (sem erro).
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
)
select e.papel,
       e.deve_executar,
       case
         when (select oid from fn) is null then null
         when e.papel = 'PUBLIC' then exists (select 1 from acl where grantee = 0 and privilege_type = 'EXECUTE')
         when r.oid is null then null
         else has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
       end as executa,
       exists (select 1 from acl
                where privilege_type = 'EXECUTE'
                  and grantee = case when e.papel = 'PUBLIC' then 0 else r.oid end) as grant_direto,
       case
         when (select oid from fn) is null then false
         when e.papel <> 'PUBLIC' and r.oid is null then false
         when e.deve_executar then
           has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
           and exists (select 1 from acl where privilege_type = 'EXECUTE' and grantee = r.oid)
         when e.papel = 'PUBLIC' then not exists (select 1 from acl where grantee = 0 and privilege_type = 'EXECUTE')
         else not has_function_privilege(r.oid, (select oid from fn), 'EXECUTE')
       end as certo,
       case
         when (select oid from fn) is null then 'função is_super_admin(uuid) não existe'
         when e.papel <> 'PUBLIC' and r.oid is null then 'papel não existe neste banco'
       end as motivo
  from esperado e
  left join pg_roles r on r.rolname = e.papel
 order by 1;