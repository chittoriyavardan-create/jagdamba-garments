-- Jagdamba Garments Phase 1: tenant-aware schema with Row Level Security.
-- Run once in Supabase SQL Editor on a NEW project. Back up existing data first.
create extension if not exists pgcrypto;

create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  email text,
  full_name text,
  role text not null check (role in ('owner','staff')),
  created_at timestamptz not null default now()
);
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  phone text,
  opening_balance numeric(12,2) not null default 0 check (opening_balance >= 0),
  created_at timestamptz not null default now()
);
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

-- A new self-registered account becomes the owner of a new business.
create or replace function public.handle_new_owner()
returns trigger language plpgsql security definer set search_path = public
as $$
declare new_business_id uuid;
begin
  insert into public.businesses(name)
  values (coalesce(nullif(trim(new.raw_user_meta_data->>'business_name'),''),'Jagdamba Garments'))
  returning id into new_business_id;
  insert into public.profiles(id,business_id,email,full_name,role)
  values(new.id,new_business_id,new.email,coalesce(new.raw_user_meta_data->>'full_name','Owner'),'owner');
  return new;
end;
$$;
drop trigger if exists on_auth_user_created_owner on auth.users;
create trigger on_auth_user_created_owner after insert on auth.users
for each row execute procedure public.handle_new_owner();

-- SECURITY DEFINER helpers avoid recursive profile RLS checks.
create or replace function public.current_business_id()
returns uuid language sql stable security definer set search_path=public
as $$ select business_id from public.profiles where id=auth.uid() limit 1 $$;
create or replace function public.current_user_role()
returns text language sql stable security definer set search_path=public
as $$ select role from public.profiles where id=auth.uid() limit 1 $$;

alter table public.businesses enable row level security;
alter table public.profiles enable row level security;
alter table public.customers enable row level security;
alter table public.payments enable row level security;

drop policy if exists "business members read own business" on public.businesses;
create policy "business members read own business" on public.businesses
for select to authenticated using(id=public.current_business_id());

drop policy if exists "members read profiles in own business" on public.profiles;
create policy "members read profiles in own business" on public.profiles
for select to authenticated using(business_id=public.current_business_id());

drop policy if exists "customers isolated by business" on public.customers;
create policy "customers isolated by business" on public.customers
for all to authenticated
using(business_id=public.current_business_id())
with check(business_id=public.current_business_id());

drop policy if exists "payments isolated by business" on public.payments;
create policy "payments isolated by business" on public.payments
for all to authenticated
using(business_id=public.current_business_id())
with check(
  business_id=public.current_business_id()
  and exists(select 1 from public.customers c where c.id=customer_id and c.business_id=public.current_business_id())
);

-- Do not allow clients to assign their own role/business membership.
revoke insert,update,delete on public.profiles from anon,authenticated;
grant select on public.profiles to authenticated;
grant select on public.businesses to authenticated;
grant select,insert,update,delete on public.customers to authenticated;
grant select,insert,update,delete on public.payments to authenticated;
