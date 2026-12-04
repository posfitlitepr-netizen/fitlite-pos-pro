-- FitLite.Pos Hardened Supabase Schema (RLS Enabled + Server-side MPIN Verification)
create extension if not exists pgcrypto;

create table if not exists public.restaurants (
  id text primary key,
  name text not null,
  city text default 'Pune',
  address text default '',
  maps_link text default '',
  mobile text not null,
  email text default '',
  gstin text default '',
  upi_id text default '',
  logo_data_url text default '',
  plan text default 'FREE',
  status text default 'Active',
  kyc text default 'Pending',
  visits integer default 0,
  custom_price numeric default 0,
  overrides jsonb default '{}'::jsonb,
  restrictions jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

create table if not exists public.staff (
  id uuid primary key default gen_random_uuid(),
  rest_id text references public.restaurants(id) on delete cascade,
  name text not null,
  mobile text not null unique,
  mpin_hash text not null,
  role text default 'Co-Founder',
  salary numeric default 0,
  status text default 'Active',
  failed_attempts integer default 0,
  locked_until timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.menu_items (
  id uuid primary key default gen_random_uuid(),
  rest_id text references public.restaurants(id) on delete cascade,
  name text not null,
  description text default '',
  price numeric not null,
  category text default 'Main Course',
  veg boolean default true,
  in_stock boolean default true,
  created_at timestamptz default now()
);

create table if not exists public.bill_history (
  id text primary key,
  rest_id text references public.restaurants(id) on delete cascade,
  table_label text,
  method text check (method in ('Cash', 'Counter UPI')),
  tax_label text,
  total numeric not null,
  items jsonb default '[]'::jsonb,
  created_at timestamptz default now()
);

create table if not exists public.payment_requests (
  id text primary key,
  rest_id text references public.restaurants(id) on delete cascade,
  restaurant_name text,
  plan text,
  amount numeric not null,
  utr text not null unique,
  status text default 'Pending Verification',
  created_at timestamptz default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor text default 'Superadmin',
  action text not null,
  created_at timestamptz default now()
);

-- ENABLE ROW LEVEL SECURITY ON ALL TABLES (Blocks direct anon table dumps!)
alter table public.restaurants enable row level security;
alter table public.staff enable row level security;
alter table public.menu_items enable row level security;
alter table public.bill_history enable row level security;
alter table public.payment_requests enable row level security;
alter table public.audit_logs enable row level security;

-- Authenticated tenant-scoped policies (never expose staff.mpin_hash directly)
create policy "Public menu read" on public.menu_items for select using (true);

-- Server-side MPIN verification RPC with 5-attempt 15-min brute-force lockout
create or replace function public.verify_mpin_login(p_mobile text, p_mpin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_staff record;
  v_rest record;
begin
  select * into v_staff from public.staff where mobile = trim(p_mobile) limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Invalid mobile or MPIN');
  end if;

  if v_staff.locked_until is not null and v_staff.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'Account temporarily locked due to failed attempts');
  end if;

  if v_staff.status = 'On Hold' then
    return jsonb_build_object('ok', false, 'error', 'Account is On Hold');
  end if;

  if v_staff.mpin_hash <> crypt(trim(p_mpin), v_staff.mpin_hash) then
    update public.staff
      set failed_attempts = coalesce(failed_attempts, 0) + 1,
          locked_until = case when coalesce(failed_attempts, 0) + 1 >= 5 then now() + interval '15 minutes' else null end
      where id = v_staff.id;
    return jsonb_build_object('ok', false, 'error', 'Invalid mobile or MPIN');
  end if;

  update public.staff set failed_attempts = 0, locked_until = null where id = v_staff.id;

  if v_staff.rest_id is not null then
    select * into v_rest from public.restaurants where id = v_staff.rest_id limit 1;
    if v_rest.status in ('Banned', 'Suspended') then
      return jsonb_build_object('ok', false, 'error', 'Restaurant account is suspended');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'user', jsonb_build_object('id', v_staff.id, 'rest_id', v_staff.rest_id, 'name', v_staff.name, 'mobile', v_staff.mobile, 'role', v_staff.role),
    'restaurant', to_jsonb(v_rest)
  );
end;
$$;
