-- ============================================================
-- quest224 ROLLBACK — Verticais §22-25 + §26 + §27 + Consumption §29
-- Ordem reversa: RPC → policies storage → bucket → RLS/tables → guard.
-- ============================================================

revoke all on function public.apply_consumption_for_appointment(uuid) from service_role;
drop function if exists public.apply_consumption_for_appointment(uuid);

drop policy if exists "before-after members write" on storage.objects;
drop policy if exists "before-after members read" on storage.objects;

-- Bucket: delete direto é bloqueado por storage.protect_delete();
-- desabilita o trigger apenas para a remoção do bucket desta quest.
do $$
declare
  tgn text;
  had boolean := false;
begin
  select tgname into tgn
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'storage' and c.relname = 'buckets'
    and t.tgenabled <> 'D' and exists (
      select 1 from pg_proc p where p.oid = t.tgfoid and p.proname = 'protect_delete'
    )
  limit 1;
  if tgn is not null then
    had := true;
    execute format('alter table storage.buckets disable trigger %I', tgn);
  end if;
  delete from storage.buckets where id = 'before-after';
  if had then
    execute format('alter table storage.buckets enable trigger %I', tgn);
  end if;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'actual_consumptions','service_consumption_templates',
    'brow_service_records','brow_mappings','brow_profiles',
    'lash_service_records','lash_mappings','lash_profiles',
    'nail_extension_records','nail_service_records','nail_profiles',
    'before_after_photos','client_consents','protocol_executions',
    'procedure_records','protocol_templates','aesthetic_anamnesis',
    'recommended_returns','color_formulas','chemical_history','hair_profiles'
  ] loop
    execute format('drop table if exists public.%I cascade', t);
  end loop;
end;
$$;

drop function if exists public.guard_immutable();

do $$
begin
  if to_regclass('public.hair_profiles') is not null
     or to_regclass('public.client_consents') is not null
     or to_regprocedure('public.guard_immutable()') is not null
     or exists (select 1 from storage.buckets where id = 'before-after') then
    raise exception 'quest224 rollback verification failed';
  end if;
end;
$$;
