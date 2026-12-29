-- MoiMemory teams: control plane in Supabase (same hosted project).
-- Git repo stays the memory source of truth; this DB holds who may
-- access which workspace, with what role, and an audit trail.
create table if not exists public.moi_workspaces (
  id text primary key,                -- workspace slug
  display_name text not null,
  github_owner text not null,         -- repo holding team memory
  github_repo text not null default 'moimemory',
  github_branch text not null default 'main',
  github_token_enc text,              -- AES-256-GCM, gateway-encrypted
  plan text not null default 'team',
  created_at timestamptz not null default now()
);
create table if not exists public.moi_members (
  workspace_id text not null references public.moi_workspaces(id) on delete cascade,
  github_login text not null,
  display_name text,
  role text not null check (role in ('admin','contributor','reader')),
  pat_hash text,                      -- hashed member token (coding agents)
  invited_by text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, github_login)
);
create table if not exists public.moi_audit (
  id bigint generated always as identity primary key,
  workspace_id text not null,
  github_login text,
  action text not null,               -- save_memory, set_entry, invite, ...
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists moi_audit_ws_time on public.moi_audit (workspace_id, created_at desc);
alter table public.moi_workspaces enable row level security;
alter table public.moi_members enable row level security;
alter table public.moi_audit enable row level security;
revoke all on public.moi_workspaces, public.moi_members, public.moi_audit from anon, authenticated;
-- No anon/authenticated policies: service role only, gateway enforces roles.
