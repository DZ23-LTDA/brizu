-- PR-039 — Recommendation Review Workflow & Audit Trail.
-- Adds reviewer metadata to sofia_action_recommendations and creates an
-- append-only audit log of status transitions. No PII stored.

-- 1) Reviewer columns on the recommendation row (latest review state).
alter table public.sofia_action_recommendations
  add column if not exists reviewed_by uuid null,
  add column if not exists reviewed_at timestamptz null,
  add column if not exists reviewed_reason_code text null,
  add column if not exists reviewed_source text null;

alter table public.sofia_action_recommendations
  drop constraint if exists sofia_action_recommendations_reason_code_chk;
alter table public.sofia_action_recommendations
  add constraint sofia_action_recommendations_reason_code_chk check (
    reviewed_reason_code is null or reviewed_reason_code in (
      'completed_action_taken',
      'completed_customer_contacted',
      'dismissed_not_relevant',
      'dismissed_already_handled',
      'dismissed_low_priority',
      'dismissed_other',
      'expired_window_passed',
      'expired_no_action'
    )
  );

alter table public.sofia_action_recommendations
  drop constraint if exists sofia_action_recommendations_reviewed_source_chk;
alter table public.sofia_action_recommendations
  add constraint sofia_action_recommendations_reviewed_source_chk check (
    reviewed_source is null or reviewed_source in ('dashboard','api','cron','system')
  );

create index if not exists sofia_action_recommendations_reviewed_at_idx
  on public.sofia_action_recommendations (shop_id, reviewed_at desc)
  where reviewed_at is not null;

-- 2) Audit log — append-only, no PII.
create table if not exists public.sofia_action_review_log (
  id uuid primary key default gen_random_uuid(),
  recommendation_id uuid not null references public.sofia_action_recommendations(id) on delete cascade,
  shop_id uuid not null,
  previous_status text not null,
  new_status text not null,
  reviewed_by uuid null,
  reviewed_at timestamptz not null default now(),
  review_source text not null default 'dashboard',
  reason_code text null,
  duration_since_recommended_ms bigint null,
  created_at timestamptz not null default now(),
  constraint sofia_action_review_log_prev_status_chk check (
    previous_status in ('recommended','dismissed','completed','expired')
  ),
  constraint sofia_action_review_log_new_status_chk check (
    new_status in ('recommended','dismissed','completed','expired')
  ),
  constraint sofia_action_review_log_source_chk check (
    review_source in ('dashboard','api','cron','system')
  ),
  constraint sofia_action_review_log_reason_chk check (
    reason_code is null or reason_code in (
      'completed_action_taken',
      'completed_customer_contacted',
      'dismissed_not_relevant',
      'dismissed_already_handled',
      'dismissed_low_priority',
      'dismissed_other',
      'expired_window_passed',
      'expired_no_action'
    )
  )
);

grant select on public.sofia_action_review_log to authenticated;
grant all on public.sofia_action_review_log to service_role;

create index if not exists sofia_action_review_log_recommendation_idx
  on public.sofia_action_review_log (recommendation_id, reviewed_at desc);

create index if not exists sofia_action_review_log_shop_idx
  on public.sofia_action_review_log (shop_id, reviewed_at desc);

create index if not exists sofia_action_review_log_reviewer_idx
  on public.sofia_action_review_log (reviewed_by, reviewed_at desc)
  where reviewed_by is not null;

alter table public.sofia_action_review_log enable row level security;

drop policy if exists sarl_select_shop on public.sofia_action_review_log;
create policy sarl_select_shop
  on public.sofia_action_review_log
  for select
  to authenticated
  using (
    public.is_shop_member(shop_id, auth.uid())
    or public.has_role(auth.uid(), 'super_admin'::public.app_role)
  );

drop policy if exists sarl_service_role_all on public.sofia_action_review_log;
create policy sarl_service_role_all
  on public.sofia_action_review_log
  for all
  to service_role
  using (true)
  with check (true);

-- No INSERT/UPDATE/DELETE for authenticated → append-only, server-side.

comment on table public.sofia_action_review_log is
  'PR-039 — Append-only audit log of Sofia recommendation status transitions. Non-PII only.';