-- FitLite.Pro Zero-Data-Loss State Persistence Table (Service-Role Only, RLS Enabled)
create table if not exists public.fitlite_state (
  id text primary key default 'main',
  state jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.fitlite_state enable row level security;

-- No anon/authenticated policies: only backend SUPABASE_SERVICE_ROLE_KEY can read/write state.
comment on table public.fitlite_state is 'Server-side persistent state snapshot for FitLite.Pro zero-data-loss across restarts/sleep';
