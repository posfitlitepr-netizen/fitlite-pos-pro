-- FitLite.Pro Online Store Builder, Wildcard Subdomains & Customer Account Schema (RLS Enabled)
alter table public.restaurants
  add column if not exists slug text unique,
  add column if not exists store_config jsonb default '{}'::jsonb;

alter table public.menu_items
  add column if not exists available boolean default true,
  add column if not exists image_url text default '';

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  mobile text not null unique,
  mpin_hash text not null,
  mobile_verified boolean default false,
  accepted_terms boolean default false,
  status text default 'PENDING_VERIFICATION',
  addresses jsonb default '[]'::jsonb,
  failed_attempts integer default 0,
  locked_until timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.online_orders (
  id text primary key,
  rest_id text not null references public.restaurants(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  order_type text not null check (order_type in ('Delivery', 'Takeaway')),
  status text not null check (status in (
    'New Order', 'Accepted', 'Preparing', 'Ready', 'Out for Delivery',
    'Delivered', 'Completed', 'Rejected', 'Cancelled'
  )),
  items jsonb not null default '[]'::jsonb,
  subtotal numeric not null,
  gst_amount numeric not null default 0,
  delivery_charge numeric not null default 0,
  discount numeric not null default 0,
  grand_total numeric not null,
  payment_method text not null,
  payment_status text not null default 'Pending',
  delivery_address jsonb,
  visit_counted boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.customers enable row level security;
alter table public.online_orders enable row level security;

create policy "Customers read own profile" on public.customers
  for select using (auth.uid() = id);

create policy "Customers read own orders" on public.online_orders
  for select using (auth.uid() = customer_id);
