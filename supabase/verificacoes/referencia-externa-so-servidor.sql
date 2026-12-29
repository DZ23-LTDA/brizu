-- Prova por papel (migração 20261124001710): só a sessão do servidor grava
-- finance_entries.external_ref. A dona logada lança normalmente, mas não forja a
-- referência da receita automática (falta:<payment_intent>). Roda como
-- supabase_admin para fazer SET SESSION AUTHORIZATION authenticator. Mutação
-- conferida: sem o gatilho trg_brizu_referencia_externa_so_servidor, o passo da
-- dona falha. Desde a 20261124003562 a dona lança pela rotina brizu_lancar, e o INSERT direto não
-- existe mais: aqui ele volta, só dentro da transação, para provar que o gatilho segura sozinho.
-- Tudo em transação desfeita no fim.
begin;
create temp table r(passo text, ok boolean) on commit drop;
grant all on r to authenticated;
do $$
declare v_shop uuid; v_dono uuid; v_cat uuid;
begin
  select s.id, s.owner_id into v_shop, v_dono
    from shops s
   where s.owner_id is not null
     and (select st.access from public.dz23_plan_state(s.id) st) in ('FULL', 'TRIAL', 'GRACE')
   limit 1;
  if v_shop is null then raise exception 'sem loja com plano ativo para a prova'; end if;
  insert into finance_categories (shop_id, name, kind) values (v_shop, 'tmp-prova-ref', 'income') returning id into v_cat;
  perform set_config('prova.shop', v_shop::text, true);
  perform set_config('prova.dono', v_dono::text, true);
  perform set_config('prova.cat', v_cat::text, true);
end $$;
grant insert on finance_entries to authenticated;

select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('prova.dono'), 'role', 'authenticated')::text, true);
set session authorization authenticator;
set local role authenticated;
do $$
begin
  -- controle: a dona lança normalmente (sem referência)
  begin
    insert into r values ('controle: dona lança pela rotina',
      (public.brizu_lancar(current_setting('prova.shop')::uuid, 'income', 1, current_date - 1, 'pix', current_setting('prova.cat')::uuid,
                           'normal', false, gen_random_uuid()) ->> 'ok')::boolean);
  exception when others then
    insert into r values ('controle: dona lança pela rotina', false);
  end;
  -- a dona tenta forjar a referência
  begin
    insert into finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, created_by, external_ref)
    values (current_setting('prova.shop')::uuid, current_setting('prova.cat')::uuid, 'income', 1, 'forjado', current_date, current_setting('prova.dono')::uuid, 'falta:pi_forjado');
    insert into r values ('dona forja external_ref (recusada)', false);
  exception when insufficient_privilege then
    insert into r values ('dona forja external_ref (recusada)',
      sqlerrm like '%referência externa do lançamento só é gravada pelo servidor%');
  end;
end $$;
reset role;
reset session authorization;

insert into finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, external_ref)
values (current_setting('prova.shop')::uuid, current_setting('prova.cat')::uuid, 'income', 1, 'servidor', current_date, 'falta:pi_servidor');
insert into r select 'servidor grava external_ref', count(*) = 1 from finance_entries where external_ref = 'falta:pi_servidor';

-- caminho real da produção: PostgREST com a chave service_role (auth.role())
select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
set session authorization authenticator;
set local role service_role;
insert into finance_entries (shop_id, category_id, kind, amount_cents, description, entry_date, external_ref)
values (current_setting('prova.shop')::uuid, current_setting('prova.cat')::uuid, 'income', 1, 'service_role', current_date, 'falta:pi_service_role');
reset role;
reset session authorization;
insert into r select 'service_role (PostgREST) grava external_ref', count(*) = 1 from finance_entries where external_ref = 'falta:pi_service_role';

-- a carência e o compara-e-troca da conferência dependem de updated_at mudar a
-- cada UPDATE da falta (gatilho trg_bnse_updated, relógio do banco)
insert into r
select 'gatilho de updated_at da falta ativo e no relógio do banco',
       exists (
         select 1 from pg_trigger t
           join pg_proc p on p.oid = t.tgfoid
          where t.tgrelid = 'public.barber_no_show_events'::regclass
            and t.tgname = 'trg_bnse_updated'
            and t.tgenabled = 'O'
            and (t.tgtype & 16) = 16  -- UPDATE
            and (t.tgtype & 2) = 2    -- BEFORE
            and p.prosrc ~ 'NEW\.updated_at\s*=\s*now\(\)'
       );

select passo, ok from r order by passo;
do $$
begin
  if exists (select 1 from r where not ok) or (select count(*) from r) <> 5 then
    raise exception 'FALHA: referência externa forjável, servidor sem gravar ou gatilho de updated_at ausente';
  end if;
end $$;
rollback;
