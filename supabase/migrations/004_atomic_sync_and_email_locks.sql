-- FitLite.Pro Migration 004 (Awaiting Separate Production Approval — NOT Applied Automatically)
-- Purpose: Dedicated atomic distributed locks, durable email deduplication, optimistic CAS version on fitlite_state, and server-side atomic RPCs.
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

create index if not exists idx_fitlite_distributed_locks_expires
  on public.fitlite_distributed_locks (expires_at);

alter table public.fitlite_distributed_locks enable row level security;
revoke all on table public.fitlite_distributed_locks from public, anon, authenticated;
grant all on table public.fitlite_distributed_locks to service_role;

create table if not exists public.fitlite_email_dedupe (
  dedupe_key text primary key,
  template_id text not null,
  recipient text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists idx_fitlite_email_dedupe_expires
  on public.fitlite_email_dedupe (expires_at);

alter table public.fitlite_email_dedupe enable row level security;
revoke all on table public.fitlite_email_dedupe from public, anon, authenticated;
grant all on table public.fitlite_email_dedupe to service_role;

-- Atomic optimistic CAS save for public.fitlite_state (prevents stale full-state JSON overwrites across Render + Railway)
create or replace function public.fitlite_cas_save_state(
  p_state jsonb,
  p_expected_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_version bigint;
  v_cur_version bigint;
  v_cur_state jsonb;
begin
  if p_state is null or jsonb_typeof(p_state) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'INVALID_STATE_PAYLOAD');
  end if;

  if p_expected_version is null then
    insert into public.fitlite_state (id, state, version, updated_at)
    values ('main', p_state, 1, now())
    on conflict (id) do nothing
    returning version into v_new_version;

    if found then
      return jsonb_build_object('ok', true, 'new_version', v_new_version);
    end if;

    select version, state into v_cur_version, v_cur_state
    from public.fitlite_state where id = 'main';
    return jsonb_build_object('ok', false, 'error', 'VERSION_REQUIRED', 'current_version', v_cur_version, 'server_state', v_cur_state);
  end if;

  update public.fitlite_state
  set state = p_state,
      version = version + 1,
      updated_at = now()
  where id = 'main' and version = p_expected_version
  returning version into v_new_version;

  if found then
    return jsonb_build_object('ok', true, 'new_version', v_new_version);
  end if;

  -- Bootstrap row if missing when expected version is 1
  if p_expected_version <= 1 then
    insert into public.fitlite_state (id, state, version, updated_at)
    values ('main', p_state, 1, now())
    on conflict (id) do nothing
    returning version into v_new_version;

    if found then
      return jsonb_build_object('ok', true, 'new_version', v_new_version);
    end if;
  end if;

  select version, state into v_cur_version, v_cur_state
  from public.fitlite_state where id = 'main';
  return jsonb_build_object('ok', false, 'error', 'CAS_VERSION_CONFLICT', 'current_version', v_cur_version, 'server_state', v_cur_state);
end;
$$;

revoke all on function public.fitlite_cas_save_state(jsonb, bigint) from public, anon, authenticated;
grant execute on function public.fitlite_cas_save_state(jsonb, bigint) to service_role;

-- Atomic distributed lease acquisition (single-statement upsert prevents race between delete & insert)
create or replace function public.fitlite_acquire_lock(
  p_lock_key text,
  p_owner_id text,
  p_ttl_ms bigint default 120000,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_exp timestamptz := v_now + (greatest(1000, coalesce(p_ttl_ms, 120000)) * interval '1 millisecond');
  v_owner text;
  v_until timestamptz;
begin
  insert into public.fitlite_distributed_locks (lock_key, owner_id, acquired_at, expires_at, metadata)
  values (p_lock_key, p_owner_id, v_now, v_exp, coalesce(p_metadata, '{}'::jsonb))
  on conflict (lock_key) do update
    set owner_id = excluded.owner_id,
        acquired_at = excluded.acquired_at,
        expires_at = excluded.expires_at,
        metadata = excluded.metadata
    where public.fitlite_distributed_locks.expires_at <= v_now
  returning owner_id, expires_at into v_owner, v_until;

  if found then
    return jsonb_build_object('acquired', true, 'owner_id', v_owner, 'expires_at', v_until);
  end if;

  select owner_id, expires_at into v_owner, v_until
  from public.fitlite_distributed_locks where lock_key = p_lock_key;
  return jsonb_build_object('acquired', false, 'reason', 'LOCK_HELD', 'owner_id', v_owner, 'expires_at', v_until);
end;
$$;

revoke all on function public.fitlite_acquire_lock(text, text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.fitlite_acquire_lock(text, text, bigint, jsonb) to service_role;

-- Atomic email idempotency claim (prevents duplicate sends while allowing re-claim after expiry or failed-send release)
create or replace function public.fitlite_claim_email_dedupe(
  p_dedupe_key text,
  p_template_id text default '',
  p_recipient text default '',
  p_ttl_ms bigint default 2592000000
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_exp timestamptz := v_now + (greatest(1000, coalesce(p_ttl_ms, 2592000000)) * interval '1 millisecond');
  v_key text;
begin
  insert into public.fitlite_email_dedupe (dedupe_key, template_id, recipient, created_at, expires_at)
  values (p_dedupe_key, coalesce(p_template_id, ''), coalesce(p_recipient, ''), v_now, v_exp)
  on conflict (dedupe_key) do update
    set template_id = excluded.template_id,
        recipient = excluded.recipient,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
    where public.fitlite_email_dedupe.expires_at is not null
      and public.fitlite_email_dedupe.expires_at <= v_now
  returning dedupe_key into v_key;

  return found;
end;
$$;

revoke all on function public.fitlite_claim_email_dedupe(text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.fitlite_claim_email_dedupe(text, text, text, bigint) to service_role;

comment on table public.fitlite_distributed_locks is 'Atomic lease locks across Render and Railway workers for scheduled campaigns & critical state mutations';
comment on table public.fitlite_email_dedupe is 'Durable event-based email idempotency ledger surviving restarts and multi-instance deployments';
