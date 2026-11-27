-- Pré-voo do deploy das migrações do Brizu (SOMENTE LEITURA).
-- Rodar no banco de PRODUÇÃO antes de aplicar as migrações pendentes; nada aqui
-- altera dados. Roteiro e o que fazer com cada resultado: docs/deploy/pre-voo.md
-- (riscos R2 e R9 do PLANO-BRIZU.md).

begin read only;

-- 0) Migrações pendentes: as do repositório (20261124001480 em diante) que ainda
--    não estão registradas no banco. Compare com a lista de supabase/migrations/.
--    (Sem a tabela de histórico da CLI, só avisa: o banco foi migrado de outro jeito.)
do $$
declare
  v text;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then
    raise notice 'sem supabase_migrations.schema_migrations: conferir as migrações à mão';
    return;
  end if;
  for v in execute
    'select version from supabase_migrations.schema_migrations
      where version >= ''20261124001400'' order by version'
  loop
    raise notice 'aplicada: %', v;
  end loop;
end
$$;

-- 1) R2 — índice único "um Pix pendente por loja" (20261124001400).
--    Lojas com mais de um Pix pendente: a migração deduplica (fica o mais novo),
--    mas convém saber antes quantas são. Se algum desses Pix foi pago, só a Woovi
--    sabe: a reconciliação depois do deploy registra o pagamento (cancelled ->
--    paid) e manda pagamentos duplicados para a fila de estorno.
select shop_id,
       count(*)                                        as pendentes,
       array_agg(id order by created_at desc)          as ids_do_mais_novo,
       min(created_at)                                 as mais_antigo,
       max(created_at)                                 as mais_novo
  from public.pix_charges
 where status = 'pending'
 group by shop_id
having count(*) > 1
 order by pendentes desc;

-- 2) R9 — fuso único America/Sao_Paulo (20261124001480).
--    Lojas fora do fuso: a migração segue e só avisa; conciliar com cada loja.
select id, name, timezone
  from public.shops
 where timezone is distinct from 'America/Sao_Paulo'
 order by name;

rollback;
