-- quest257 — claim transacional da outbox
-- Impede dois consumidores concorrentes de entregarem o mesmo evento externo.

create or replace function public.claim_outbox_events(p_batch_size integer default 10)
returns setof public.outbox_events
language sql
security definer
set search_path = public, pg_temp
as $function$
  with candidates as (
    select id
      from public.outbox_events
     where status = 'PENDING'
       and (next_attempt_at is null or next_attempt_at <= now())
     order by created_at, id
     for update skip locked
     limit greatest(1, least(coalesce(p_batch_size, 10), 100))
  )
  update public.outbox_events o
     set status = 'PROCESSING'
    from candidates c
   where o.id = c.id
  returning o.*;
$function$;

revoke all on function public.claim_outbox_events(integer) from public, anon, authenticated;
grant execute on function public.claim_outbox_events(integer) to service_role;
