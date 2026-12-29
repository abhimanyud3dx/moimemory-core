-- MoiMemory timed entries — run once in Supabase SQL Editor.
-- Git stays truth for curated context; this table holds named,
-- expiring, machine-written entries. RLS on, no anon/authenticated
-- policies: only the gateway's service-role key can touch it, and
-- the gateway scopes every query by tenant_id.
create extension if not exists pgcrypto;

create table if not exists public.moi_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  namespace text not null,
  key text not null,
  value jsonb not null default '{}'::jsonb,
  text text not null default '',
  observed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  source_ai text not null default 'unknown',
  confidence text not null default 'medium' check (confidence in ('high','medium','low')),
  visibility text not null default 'all-ais' check (visibility in ('all-ais','team','private')),
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, namespace, key)
);
create index if not exists moi_entries_tenant_ns_idx
  on public.moi_entries (tenant_id, namespace, expires_at);
create index if not exists moi_entries_text_idx
  on public.moi_entries using gin (to_tsvector('english', text));

create table if not exists public.moi_entry_history (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  namespace text not null,
  key text not null,
  snapshot jsonb not null,
  superseded_at timestamptz not null default now()
);
create index if not exists moi_entry_history_idx
  on public.moi_entry_history (tenant_id, namespace, key, superseded_at desc);

create or replace function public.moi_entries_archive()
returns trigger language plpgsql as $$
begin
  insert into public.moi_entry_history (tenant_id, namespace, key, snapshot)
  values (old.tenant_id, old.namespace, old.key, to_jsonb(old));
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists moi_entries_archive_trg on public.moi_entries;
create trigger moi_entries_archive_trg
  before update on public.moi_entries
  for each row execute function public.moi_entries_archive();

alter table public.moi_entries enable row level security;
alter table public.moi_entry_history enable row level security;
revoke all on public.moi_entries from anon, authenticated;
revoke all on public.moi_entry_history from anon, authenticated;
-- No policies for anon/authenticated on purpose: service role only.
