create table public.stripe_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  stripe_subscription_id text not null unique,
  stripe_customer_id text not null,
  product_id text not null,
  price_id text not null,
  status text not null default 'active',
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean default false,
  environment text not null default 'sandbox',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index idx_stripe_subs_user_id on public.stripe_subscriptions(user_id);
create index idx_stripe_subs_sub_id on public.stripe_subscriptions(stripe_subscription_id);

grant select on public.stripe_subscriptions to authenticated;
grant all on public.stripe_subscriptions to service_role;

alter table public.stripe_subscriptions enable row level security;

create policy "Users can view own plan"
  on public.stripe_subscriptions for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Service role manages plans"
  on public.stripe_subscriptions for all
  to service_role
  using (true) with check (true);

create or replace function public.has_active_plan(user_uuid uuid, check_env text default 'sandbox')
returns boolean language sql security definer set search_path = public as $$
  select exists (
    select 1 from public.stripe_subscriptions
    where user_id = user_uuid
    and environment = check_env
    and (
      (status in ('active','trialing') and (current_period_end is null or current_period_end > now()))
      or (status = 'canceled' and current_period_end > now())
    )
  );
$$;

create trigger update_stripe_subscriptions_updated_at
before update on public.stripe_subscriptions
for each row execute function public.update_updated_at_column();