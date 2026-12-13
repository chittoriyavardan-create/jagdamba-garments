-- Jagdamba Garments Phase 2 Upgrade Migration
-- Additive and non-destructive: preserves all existing businesses, profiles, customers, payments, sales, and sale_items.

-- 1. Fix owner signup trigger so admin-created staff accounts skip owner/business creation.
create or replace function public.handle_new_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_business_id uuid;
begin
  if coalesce(new.raw_app_meta_data->>'skip_owner_trigger', '') = 'true' then
    return new;
  end if;

  insert into public.businesses(name)
  values (coalesce(nullif(trim(new.raw_user_meta_data->>'business_name'), ''), 'Jagdamba Garments'))
  returning id into new_business_id;

  insert into public.profiles(id, business_id, email, full_name, role)
  values (
    new.id,
    new_business_id,
    new.email,
    coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 'Owner'),
    'owner'
  );
  return new;
end;
$$;

-- Tighten function execution privileges (fix security advisor warnings)
revoke all on function public.handle_new_owner() from public, anon, authenticated;
revoke all on function public.current_business_id() from public, anon;
grant execute on function public.current_business_id() to authenticated;
revoke all on function public.current_user_role() from public, anon;
grant execute on function public.current_user_role() to authenticated;

-- 2. Add covering indexes for existing foreign keys (fix performance advisors)
create index if not exists customers_business_idx on public.customers(business_id);
create index if not exists payments_business_idx on public.payments(business_id);
create index if not exists payments_customer_idx on public.payments(customer_id);
create index if not exists profiles_business_idx on public.profiles(business_id);
create index if not exists sale_items_business_idx on public.sale_items(business_id);
create index if not exists sales_customer_idx on public.sales(customer_id);

-- 3. Extend existing tables additively
alter table public.businesses
  add column if not exists phone text,
  add column if not exists address text,
  add column if not exists gstin text,
  add column if not exists invoice_prefix text not null default 'JG',
  add column if not exists default_tax_rate numeric(5,2) not null default 0 check (default_tax_rate >= 0 and default_tax_rate <= 100),
  add column if not exists default_discount_pct numeric(5,2) not null default 0 check (default_discount_pct >= 0 and default_discount_pct <= 100),
  add column if not exists low_stock_threshold integer not null default 5 check (low_stock_threshold >= 0),
  add column if not exists updated_at timestamptz not null default now();

drop policy if exists "owner can update own business" on public.businesses;
create policy "owner can update own business" on public.businesses
for update to authenticated
using (id = (select public.current_business_id()) and (select public.current_user_role()) = 'owner')
with check (id = (select public.current_business_id()) and (select public.current_user_role()) = 'owner');
grant update on public.businesses to authenticated;

alter table public.customers
  add column if not exists notes text,
  add column if not exists updated_at timestamptz not null default now();

alter table public.payments
  add column if not exists payment_method text not null default 'cash',
  add column if not exists idempotency_key text,
  add column if not exists created_by uuid references auth.users(id);

create unique index if not exists payments_idempotency_uidx
  on public.payments(business_id, idempotency_key)
  where idempotency_key is not null;

alter table public.sales
  add column if not exists invoice_number text,
  add column if not exists tax_rate numeric(5,2) not null default 0 check (tax_rate >= 0),
  add column if not exists tax_amount numeric(12,2) not null default 0 check (tax_amount >= 0),
  add column if not exists payment_method text not null default 'cash',
  add column if not exists idempotency_key text,
  add column if not exists created_by uuid references auth.users(id);

create unique index if not exists sales_idempotency_uidx
  on public.sales(business_id, idempotency_key)
  where idempotency_key is not null;

alter table public.sale_items
  add column if not exists inventory_id uuid,
  add column if not exists cost_price numeric(12,2);

-- 4. Inventory table
create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  category text not null default 'General',
  size text not null default '',
  color text not null default '',
  sku text not null default '',
  purchase_price numeric(12,2) not null default 0 check (purchase_price >= 0),
  selling_price numeric(12,2) not null default 0 check (selling_price >= 0),
  quantity integer not null default 0 check (quantity >= 0),
  low_stock_threshold integer not null default 5 check (low_stock_threshold >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists inventory_business_name_idx on public.inventory(business_id, lower(name));
alter table public.inventory enable row level security;

drop policy if exists "inventory isolated by business" on public.inventory;
create policy "inventory isolated by business" on public.inventory
for all to authenticated
using (business_id = (select public.current_business_id()))
with check (business_id = (select public.current_business_id()));

grant select, insert, update, delete on public.inventory to authenticated;

-- 5. Stock movements (audit trail for inventory)
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  inventory_id uuid not null references public.inventory(id) on delete cascade,
  change_qty integer not null,
  reason text not null check (reason in ('initial', 'restock', 'sale', 'adjustment')),
  reference_id uuid,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists stock_movements_business_idx on public.stock_movements(business_id, created_at desc);
create index if not exists stock_movements_inv_idx on public.stock_movements(inventory_id);
alter table public.stock_movements enable row level security;

drop policy if exists "stock movements isolated by business" on public.stock_movements;
create policy "stock movements isolated by business" on public.stock_movements
for select to authenticated
using (business_id = (select public.current_business_id()));

drop policy if exists "stock movements insert by business" on public.stock_movements;
create policy "stock movements insert by business" on public.stock_movements
for insert to authenticated
with check (
  business_id = (select public.current_business_id())
  and exists (select 1 from public.inventory i where i.id = inventory_id and i.business_id = (select public.current_business_id()))
);

grant select, insert on public.stock_movements to authenticated;

-- 6. Udhaar adjustments (auditable manual debit entries)
create table if not exists public.udhaar_adjustments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  entry_date date not null default current_date,
  note text,
  idempotency_key text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists udhaar_business_customer_idx on public.udhaar_adjustments(business_id, customer_id, created_at desc);
create index if not exists udhaar_customer_idx on public.udhaar_adjustments(customer_id);
create unique index if not exists udhaar_idempotency_uidx
  on public.udhaar_adjustments(business_id, idempotency_key)
  where idempotency_key is not null;

alter table public.udhaar_adjustments enable row level security;

drop policy if exists "udhaar isolated by business select" on public.udhaar_adjustments;
create policy "udhaar isolated by business select" on public.udhaar_adjustments
for select to authenticated
using (business_id = (select public.current_business_id()));

drop policy if exists "udhaar isolated by business insert" on public.udhaar_adjustments;
create policy "udhaar isolated by business insert" on public.udhaar_adjustments
for insert to authenticated
with check (
  business_id = (select public.current_business_id())
  and exists (select 1 from public.customers c where c.id = customer_id and c.business_id = (select public.current_business_id()))
);

grant select, insert on public.udhaar_adjustments to authenticated;

-- 7. Expenses table (for net profit reporting)
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  title text not null,
  category text not null default 'Shop Expense',
  amount numeric(12,2) not null check (amount > 0),
  expense_date date not null default current_date,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists expenses_business_date_idx on public.expenses(business_id, expense_date desc);
alter table public.expenses enable row level security;

drop policy if exists "expenses isolated by business" on public.expenses;
create policy "expenses isolated by business" on public.expenses
for all to authenticated
using (business_id = (select public.current_business_id()))
with check (business_id = (select public.current_business_id()));

grant select, insert, update, delete on public.expenses to authenticated;

-- 8. WhatsApp logs
create table if not exists public.whatsapp_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  phone text not null,
  message_type text not null check (message_type in ('reminder', 'invoice', 'payment_confirmation', 'custom')),
  message_text text not null,
  channel text not null check (channel in ('cloud_api', 'click_to_chat')),
  status text not null check (status in ('sent', 'opened_link', 'failed')),
  provider_message_id text,
  error_message text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_logs_business_idx on public.whatsapp_logs(business_id, created_at desc);
create index if not exists whatsapp_logs_customer_idx on public.whatsapp_logs(customer_id);
alter table public.whatsapp_logs enable row level security;

drop policy if exists "whatsapp logs isolated by business select" on public.whatsapp_logs;
create policy "whatsapp logs isolated by business select" on public.whatsapp_logs
for select to authenticated
using (business_id = (select public.current_business_id()));

drop policy if exists "whatsapp logs isolated by business insert" on public.whatsapp_logs;
create policy "whatsapp logs isolated by business insert" on public.whatsapp_logs
for insert to authenticated
with check (business_id = (select public.current_business_id()));

grant select, insert on public.whatsapp_logs to authenticated;

-- 9. Audit logs (immutable)
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  actor_id uuid references auth.users(id),
  actor_role text,
  source text not null default 'ui' check (source in ('ui', 'ai_voice', 'ai_text', 'edge_function')),
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_business_idx on public.audit_logs(business_id, created_at desc);
alter table public.audit_logs enable row level security;

drop policy if exists "audit logs isolated by business select" on public.audit_logs;
create policy "audit logs isolated by business select" on public.audit_logs
for select to authenticated
using (business_id = (select public.current_business_id()));

drop policy if exists "audit logs isolated by business insert" on public.audit_logs;
create policy "audit logs isolated by business insert" on public.audit_logs
for insert to authenticated
with check (business_id = (select public.current_business_id()));

grant select, insert on public.audit_logs to authenticated;

-- 10. Protect financial records from silent deletion/modification
revoke delete on public.sales, public.sale_items, public.payments, public.udhaar_adjustments, public.stock_movements, public.audit_logs, public.whatsapp_logs from authenticated;
revoke update on public.payments, public.udhaar_adjustments, public.stock_movements, public.audit_logs from authenticated;

grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- 11. Enhanced atomic RPC: create_sale_v2 (supports tax, payment method, inventory deduction, cost_price, idempotency, audit logging)
create or replace function public.create_sale_v2(
  p_customer_id uuid,
  p_items jsonb,
  p_discount numeric default 0,
  p_tax_rate numeric default 0,
  p_paid numeric default 0,
  p_payment_method text default 'cash',
  p_note text default null,
  p_idempotency_key text default null,
  p_source text default 'ui'
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_business uuid := public.current_business_id();
  v_uid uuid := auth.uid();
  v_role text := public.current_user_role();
  v_prefix text := 'JG';
  v_existing_id uuid;
  v_existing_inv text;
  v_subtotal numeric(12,2);
  v_discount numeric(12,2) := greatest(coalesce(p_discount, 0), 0);
  v_taxable numeric(12,2);
  v_tax_rate numeric(5,2) := least(greatest(coalesce(p_tax_rate, 0), 0), 100);
  v_tax_amount numeric(12,2);
  v_total numeric(12,2);
  v_paid numeric(12,2) := greatest(coalesce(p_paid, 0), 0);
  v_method text := coalesce(nullif(trim(lower(p_payment_method)), ''), 'cash');
  v_idem text := nullif(trim(p_idempotency_key), '');
  v_sale uuid;
  v_invoice text;
  v_item record;
  v_inv_row record;
  v_cost numeric(12,2);
begin
  if v_business is null then
    raise exception 'No business profile found for signed-in user';
  end if;

  if v_idem is not null then
    select id, invoice_number into v_existing_id, v_existing_inv
    from public.sales
    where business_id = v_business and idempotency_key = v_idem
    limit 1;
    if v_existing_id is not null then
      return jsonb_build_object('sale_id', v_existing_id, 'invoice_number', v_existing_inv, 'duplicate', true);
    end if;
  end if;

  if not exists (select 1 from public.customers where id = p_customer_id and business_id = v_business) then
    raise exception 'Customer not found in your business';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one item is required';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as x(item_name text, quantity numeric, rate numeric)
    where coalesce(trim(item_name), '') = '' or quantity is null or quantity <= 0 or rate is null or rate < 0
  ) then
    raise exception 'Invalid item name, quantity or rate';
  end if;

  select round(sum((x.quantity * x.rate)::numeric), 2)
  into v_subtotal
  from jsonb_to_recordset(p_items) as x(item_name text, quantity numeric, rate numeric);

  v_discount := least(v_discount, v_subtotal);
  v_taxable := greatest(v_subtotal - v_discount, 0);
  v_tax_amount := round((v_taxable * v_tax_rate / 100.0)::numeric, 2);
  v_total := round(v_taxable + v_tax_amount, 2);

  if v_total <= 0 then
    raise exception 'Bill total must be greater than zero';
  end if;

  if v_paid > v_total then
    raise exception 'Received amount cannot exceed bill total';
  end if;

  select coalesce(nullif(trim(invoice_prefix), ''), 'JG')
  into v_prefix
  from public.businesses
  where id = v_business;

  v_invoice := v_prefix || '-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDD') || '-' || upper(left(replace(gen_random_uuid()::text, '-', ''), 4));

  insert into public.sales(
    business_id, customer_id, invoice_number, subtotal, discount, tax_rate, tax_amount,
    total, paid_amount, balance, payment_method, note, idempotency_key, created_by
  )
  values (
    v_business, p_customer_id, v_invoice, v_subtotal, v_discount, v_tax_rate, v_tax_amount,
    v_total, v_paid, v_total - v_paid, v_method, nullif(trim(p_note), ''), v_idem, v_uid
  )
  returning id into v_sale;

  for v_item in
    select
      trim(x.item_name) as item_name,
      x.quantity as quantity,
      x.rate as rate,
      x.inventory_id as inventory_id,
      x.cost_price as cost_price
    from jsonb_to_recordset(p_items) as x(item_name text, quantity numeric, rate numeric, inventory_id uuid, cost_price numeric)
  loop
    v_cost := v_item.cost_price;

    if v_item.inventory_id is not null then
      select id, name, quantity, purchase_price
      into v_inv_row
      from public.inventory
      where id = v_item.inventory_id and business_id = v_business
      for update;

      if v_inv_row.id is null then
        raise exception 'Linked inventory item not found';
      end if;

      if v_inv_row.quantity < ceil(v_item.quantity)::integer then
        raise exception 'Insufficient stock for % (available: %, requested: %)', v_inv_row.name, v_inv_row.quantity, v_item.quantity;
      end if;

      if v_cost is null then
        v_cost := v_inv_row.purchase_price;
      end if;

      update public.inventory
      set quantity = quantity - ceil(v_item.quantity)::integer,
          updated_at = now()
      where id = v_inv_row.id;

      insert into public.stock_movements(business_id, inventory_id, change_qty, reason, reference_id, note, created_by)
      values (v_business, v_inv_row.id, -ceil(v_item.quantity)::integer, 'sale', v_sale, 'Sold on bill ' || v_invoice, v_uid);
    end if;

    insert into public.sale_items(business_id, sale_id, item_name, quantity, rate, line_total, inventory_id, cost_price)
    values (v_business, v_sale, v_item.item_name, v_item.quantity, v_item.rate, round(v_item.quantity * v_item.rate, 2), v_item.inventory_id, v_cost);
  end loop;

  if v_paid > 0 then
    insert into public.payments(business_id, customer_id, amount, paid_on, payment_method, note, idempotency_key, created_by)
    values (
      v_business,
      p_customer_id,
      v_paid,
      (now() at time zone 'Asia/Kolkata')::date,
      v_method,
      'Payment received with bill ' || v_invoice,
      case when v_idem is not null then v_idem || ':pay' else null end,
      v_uid
    );
  end if;

  insert into public.audit_logs(business_id, actor_id, actor_role, source, action, entity_type, entity_id, details)
  values (
    v_business,
    v_uid,
    v_role,
    case when p_source in ('ui','ai_voice','ai_text','edge_function') then p_source else 'ui' end,
    'create_sale',
    'sale',
    v_sale::text,
    jsonb_build_object('invoice_number', v_invoice, 'customer_id', p_customer_id, 'total', v_total, 'paid', v_paid, 'balance', v_total - v_paid)
  );

  return jsonb_build_object('sale_id', v_sale, 'invoice_number', v_invoice, 'total', v_total, 'balance', v_total - v_paid, 'duplicate', false);
end;
$$;

revoke all on function public.create_sale_v2(uuid, jsonb, numeric, numeric, numeric, text, text, text, text) from public, anon;
grant execute on function public.create_sale_v2(uuid, jsonb, numeric, numeric, numeric, text, text, text, text) to authenticated;

-- 12. Atomic idempotent payment recording RPC
create or replace function public.record_payment_v2(
  p_customer_id uuid,
  p_amount numeric,
  p_paid_on date default null,
  p_payment_method text default 'cash',
  p_note text default null,
  p_idempotency_key text default null,
  p_source text default 'ui'
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_business uuid := public.current_business_id();
  v_uid uuid := auth.uid();
  v_role text := public.current_user_role();
  v_idem text := nullif(trim(p_idempotency_key), '');
  v_existing uuid;
  v_payment_id uuid;
  v_paid_on date := coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date);
  v_method text := coalesce(nullif(trim(lower(p_payment_method)), ''), 'cash');
begin
  if v_business is null then raise exception 'No business profile found'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Payment amount must be greater than zero'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and business_id = v_business) then
    raise exception 'Customer not found in your business';
  end if;

  if v_idem is not null then
    select id into v_existing from public.payments where business_id = v_business and idempotency_key = v_idem limit 1;
    if v_existing is not null then
      return jsonb_build_object('payment_id', v_existing, 'duplicate', true);
    end if;
  end if;

  insert into public.payments(business_id, customer_id, amount, paid_on, payment_method, note, idempotency_key, created_by)
  values (v_business, p_customer_id, round(p_amount, 2), v_paid_on, v_method, nullif(trim(p_note), ''), v_idem, v_uid)
  returning id into v_payment_id;

  insert into public.audit_logs(business_id, actor_id, actor_role, source, action, entity_type, entity_id, details)
  values (
    v_business, v_uid, v_role,
    case when p_source in ('ui','ai_voice','ai_text','edge_function') then p_source else 'ui' end,
    'record_payment', 'payment', v_payment_id::text,
    jsonb_build_object('customer_id', p_customer_id, 'amount', round(p_amount, 2), 'payment_method', v_method, 'paid_on', v_paid_on)
  );

  return jsonb_build_object('payment_id', v_payment_id, 'duplicate', false);
end;
$$;

revoke all on function public.record_payment_v2(uuid, numeric, date, text, text, text, text) from public, anon;
grant execute on function public.record_payment_v2(uuid, numeric, date, text, text, text, text) to authenticated;

-- 13. Atomic idempotent udhaar adjustment RPC
create or replace function public.add_udhaar_v2(
  p_customer_id uuid,
  p_amount numeric,
  p_entry_date date default null,
  p_note text default null,
  p_idempotency_key text default null,
  p_source text default 'ui'
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_business uuid := public.current_business_id();
  v_uid uuid := auth.uid();
  v_role text := public.current_user_role();
  v_idem text := nullif(trim(p_idempotency_key), '');
  v_existing uuid;
  v_id uuid;
  v_date date := coalesce(p_entry_date, (now() at time zone 'Asia/Kolkata')::date);
begin
  if v_business is null then raise exception 'No business profile found'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Udhaar amount must be greater than zero'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and business_id = v_business) then
    raise exception 'Customer not found in your business';
  end if;

  if v_idem is not null then
    select id into v_existing from public.udhaar_adjustments where business_id = v_business and idempotency_key = v_idem limit 1;
    if v_existing is not null then
      return jsonb_build_object('udhaar_id', v_existing, 'duplicate', true);
    end if;
  end if;

  insert into public.udhaar_adjustments(business_id, customer_id, amount, entry_date, note, idempotency_key, created_by)
  values (v_business, p_customer_id, round(p_amount, 2), v_date, nullif(trim(p_note), ''), v_idem, v_uid)
  returning id into v_id;

  insert into public.audit_logs(business_id, actor_id, actor_role, source, action, entity_type, entity_id, details)
  values (
    v_business, v_uid, v_role,
    case when p_source in ('ui','ai_voice','ai_text','edge_function') then p_source else 'ui' end,
    'add_udhaar', 'udhaar_adjustment', v_id::text,
    jsonb_build_object('customer_id', p_customer_id, 'amount', round(p_amount, 2), 'entry_date', v_date)
  );

  return jsonb_build_object('udhaar_id', v_id, 'duplicate', false);
end;
$$;

revoke all on function public.add_udhaar_v2(uuid, numeric, date, text, text, text) from public, anon;
grant execute on function public.add_udhaar_v2(uuid, numeric, date, text, text, text) to authenticated;
