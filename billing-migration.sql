-- Jagdamba Garments billing upgrade. Run ONCE in Supabase SQL Editor AFTER Phase 1 schema.
-- This is additive: existing customers, payments, profiles and businesses are not deleted.
create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  subtotal numeric(12,2) not null check (subtotal >= 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  total numeric(12,2) not null check (total >= 0),
  paid_amount numeric(12,2) not null default 0 check (paid_amount >= 0),
  balance numeric(12,2) not null default 0 check (balance >= 0),
  note text,
  sold_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint sales_paid_not_more_than_total check (paid_amount <= total)
);
create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  item_name text not null,
  quantity numeric(12,2) not null check (quantity > 0),
  rate numeric(12,2) not null check (rate >= 0),
  line_total numeric(12,2) not null check (line_total >= 0),
  created_at timestamptz not null default now()
);
create index if not exists sales_business_customer_idx on public.sales(business_id,customer_id,created_at desc);
create index if not exists sale_items_sale_idx on public.sale_items(sale_id);
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
drop policy if exists "sales isolated by business" on public.sales;
create policy "sales isolated by business" on public.sales for all to authenticated
using (business_id=public.current_business_id())
with check (business_id=public.current_business_id() and exists(select 1 from public.customers c where c.id=customer_id and c.business_id=public.current_business_id()));
drop policy if exists "sale items isolated by business" on public.sale_items;
create policy "sale items isolated by business" on public.sale_items for all to authenticated
using (business_id=public.current_business_id())
with check (business_id=public.current_business_id() and exists(select 1 from public.sales s where s.id=sale_id and s.business_id=public.current_business_id()));
grant select,insert,update,delete on public.sales,public.sale_items to authenticated;

-- Atomic bill save: bill, line items and any immediate payment commit together.
create or replace function public.create_sale(
  p_customer_id uuid,
  p_items jsonb,
  p_discount numeric default 0,
  p_paid numeric default 0,
  p_note text default null
) returns uuid
language plpgsql security invoker set search_path=public
as $$
declare
  v_business uuid := public.current_business_id();
  v_subtotal numeric(12,2);
  v_discount numeric(12,2) := greatest(coalesce(p_discount,0),0);
  v_total numeric(12,2);
  v_paid numeric(12,2) := greatest(coalesce(p_paid,0),0);
  v_sale uuid;
begin
  if v_business is null then raise exception 'No business profile found for signed-in user'; end if;
  if not exists(select 1 from public.customers where id=p_customer_id and business_id=v_business) then raise exception 'Customer not found in your business'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items)=0 then raise exception 'At least one item is required'; end if;
  if exists(select 1 from jsonb_to_recordset(p_items) as x(item_name text,quantity numeric,rate numeric) where coalesce(trim(item_name),'')='' or quantity is null or quantity<=0 or rate is null or rate<0) then raise exception 'Invalid item name, quantity or rate'; end if;
  select round(sum((x.quantity*x.rate)::numeric),2) into v_subtotal
  from jsonb_to_recordset(p_items) as x(item_name text,quantity numeric,rate numeric);
  v_total := greatest(v_subtotal-v_discount,0);
  if v_total<=0 then raise exception 'Bill total must be greater than zero'; end if;
  if v_paid>v_total then raise exception 'Received amount cannot exceed bill total'; end if;
  insert into public.sales(business_id,customer_id,subtotal,discount,total,paid_amount,balance,note)
  values(v_business,p_customer_id,v_subtotal,v_discount,v_total,v_paid,v_total-v_paid,nullif(trim(p_note),'')) returning id into v_sale;
  insert into public.sale_items(business_id,sale_id,item_name,quantity,rate,line_total)
  select v_business,v_sale,trim(x.item_name),x.quantity,x.rate,round(x.quantity*x.rate,2)
  from jsonb_to_recordset(p_items) as x(item_name text,quantity numeric,rate numeric);
  if v_paid>0 then
    insert into public.payments(business_id,customer_id,amount,paid_on,note)
    values(v_business,p_customer_id,v_paid,current_date,'Payment received with bill '||left(v_sale::text,8));
  end if;
  return v_sale;
end;
$$;
grant execute on function public.create_sale(uuid,jsonb,numeric,numeric,text) to authenticated;
revoke all on function public.create_sale(uuid,jsonb,numeric,numeric,text) from public;
revoke all on function public.create_sale(uuid,jsonb,numeric,numeric,text) from anon;
grant execute on function public.create_sale(uuid,jsonb,numeric,numeric,text) to authenticated;
