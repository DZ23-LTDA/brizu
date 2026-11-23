-- pre_registration_metrics: a página /platform/activations chamava esta função,
-- que NUNCA existiu no banco (PostgREST devolvia PGRST202). O useQuery falhava,
-- `metrics` caía no `?? {}` e os seis contadores renderizavam 0 — com 3.343
-- pré-cadastros reais na tabela. Falha silenciosa: a página não quebrava, mentia.
--
-- Guarda própria: a função é alcançável direto pelo PostgREST, então não pode
-- depender do assertSuperAdmin da server function. Aceita service_role (a
-- server function) ou super admin autenticado; qualquer outro é recusado.
create or replace function public.pre_registration_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and not public.is_super_admin(auth.uid()) then
    raise exception 'forbidden: super_admin only';
  end if;

  select jsonb_build_object(
    'total',            count(*),
    'ready_for_invite', count(*) filter (where status = 'READY_FOR_INVITE'),
    'invited',          count(*) filter (where status = 'INVITED'),
    'opened',           count(*) filter (where status = 'LINK_OPENED'),
    'claimed',          count(*) filter (where status = 'CLAIMED'),
    'needs_review',     count(*) filter (where readiness = 'NEEDS_REVIEW'),
    'incomplete',       count(*) filter (where readiness = 'INCOMPLETE')
  ) into result
  from public.pre_registered_businesses;

  return result;
end;
$$;

revoke all on function public.pre_registration_metrics() from public, anon;
grant execute on function public.pre_registration_metrics() to authenticated, service_role;
