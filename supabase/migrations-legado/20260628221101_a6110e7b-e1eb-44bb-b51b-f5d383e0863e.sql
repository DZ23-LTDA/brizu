create table if not exists public.sofia_action_recommendations (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  customer_id uuid null,
  thread_id text null,
  action_type text not null,
  priority text not null,
  confidence numeric not null,
  relationship_score numeric null,
  churn_risk text null,
  urgency text null,
  recommendation_reason text null,
  suggested_timing text null,
  expires_at timestamptz null,
  requires_human boolean not null default false,
  should_recommend boolean not null default false,
  status text not null default 'recommended',
  source text not null default 'sofia_relationship_engine',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sofia_action_recommendations_action_type_chk check (
    action_type in (
      'recommend_return_contact','recommend_manual_followup','recommend_loyalty_invite',
      'recommend_vip_attention','recommend_feedback_request','recommend_membership_review',
      'recommend_no_action'
    )
  ),
  constraint sofia_action_recommendations_priority_chk check (
    priority in ('low','medium','high','critical')
  ),
  constraint sofia_action_recommendations_confidence_chk check (
    confidence >= 0 and confidence <= 100
  ),
  constraint sofia_action_recommendations_status_chk check (
    status in ('recommended','dismissed','completed','expired')
  ),
  constraint sofia_action_recommendations_churn_risk_chk check (
    churn_risk is null or churn_risk in ('low','medium','high','critical','unknown')
  ),
  constraint sofia_action_recommendations_urgency_chk check (
    urgency is null or urgency in ('none','low','medium','high','critical')
  ),
  constraint sofia_action_recommendations_timing_chk check (
    suggested_timing is null or suggested_timing in ('now','today','this_week','later','never')
  )
);

grant select on public.sofia_action_recommendations to authenticated;
grant all on public.sofia_action_recommendations to service_role;

create index if not exists sofia_action_recommendations_shop_created_idx
  on public.sofia_action_recommendations (shop_id, created_at desc);

create index if not exists sofia_action_recommendations_customer_idx
  on public.sofia_action_recommendations (customer_id, created_at desc)
  where customer_id is not null;

create index if not exists sofia_action_recommendations_status_idx
  on public.sofia_action_recommendations (shop_id, status, created_at desc);

alter table public.sofia_action_recommendations enable row level security;

drop policy if exists sar_select_shop on public.sofia_action_recommendations;
create policy sar_select_shop
  on public.sofia_action_recommendations
  for select
  to authenticated
  using (
    public.is_shop_member(shop_id, auth.uid())
    or public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

drop policy if exists sar_service_role_all on public.sofia_action_recommendations;
create policy sar_service_role_all
  on public.sofia_action_recommendations
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.cleanup_sofia_action_recommendations(
  retention_days integer default 365
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted_count integer;
begin
  if retention_days is null or retention_days < 30 then
    retention_days := 30;
  end if;

  with del as (
    delete from public.sofia_action_recommendations
    where created_at < now() - make_interval(days => retention_days)
    returning 1
  )
  select count(*) into deleted_count from del;

  return coalesce(deleted_count, 0);
end;
$$;

revoke all on function public.cleanup_sofia_action_recommendations(integer) from public, anon, authenticated;
grant execute on function public.cleanup_sofia_action_recommendations(integer) to service_role;

comment on table public.sofia_action_recommendations is
  'PR-038 — Internal advisory recommendations from Sofia Relationship Action Policy. Non-PII only.';