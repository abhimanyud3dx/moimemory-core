-- MoiMemory tenant registry — run once in Supabase SQL Editor
-- (same project as moi_entries, or the hosted one).
-- GitHub-login tenants are auto-provisioned here. Their GitHub token
-- is stored AES-256-GCM encrypted (key derived from MOI_OWNER_SECRET),
-- never plaintext. RLS on, no anon policies: service role only.
create table if not exists public.moi_tenants (
  id text primary key,
  display_name text not null,
  github_login text unique,
  github_owner text not null,
  github_repo text not null default 'moimemory',
  github_branch text not null default 'main',
  github_token_enc text,
  owner_secret_hash text,
  pat_hashes jsonb not null default '[]'::jsonb,
  supabase_url text,
  supabase_key_enc text,
  plan text not null default 'free',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.moi_tenants enable row level security;
revoke all on public.moi_tenants from anon, authenticated;
-- No policies for anon/authenticated on purpose: service role only.
