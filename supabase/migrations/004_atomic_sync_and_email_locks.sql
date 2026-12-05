-- FitLite.Pro Migration 004 (Awaiting Separate Production Approval — NOT Applied Automatically)
-- Purpose: Dedicated atomic distributed locks, durable email deduplication, and optimistic concurrency version on fitlite_state.
-- Impact: Strictly additive. Does NOT alter, reset, or drop any existing tables or records in public.fitlite_state.

alter table if exists public.fitlite_state
  add column if not exists version bigint not null default 1;

create table if not exists public.fitlite_distributed_locks (
  lock_key text primary key,
  owner_id text not null,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  metadata jsonb not null default '{}'::jsonb
);

alter table public.fitlite_distributed_locks enable row level security;

create table if not exists public.fitlite_email_dedupe (
  dedupe_key text primary key,
  template_id text not null,
  recipient text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists idx_fitlite_email_dedupe_expires on public.fitlite_email_dedupe (expires_at);
alter table public.fitlite_email_dedupe enable row level security;

comment on table public.fitlite_distributed_locks is 'Atomic lease locks across Render and Railway workers for scheduled campaigns & critical state mutations';
comment on table public.fitlite_email_dedupe is 'Durable event-based email idempotency ledger surviving restarts and multi-instance deployments';
