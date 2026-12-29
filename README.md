# MoiMemory MCP Gateway

Bidirectional, multi-tenant MCP server over git Markdown memory libraries.
One private repo per workspace; tenant resolved from the credential.
Tools: `get_profile`, `list_projects`, `get_project`, `search_memory`,
`list_skills`, `get_skill`, `save_memory`, plus timed entries
`set_entry`/`get_entry`/`list_entries`/`search_entries`/`delete_entry`/`promote_entry`. Auth: OAuth 2.1 (web AIs) + PATs (coding agents).
Zero dependencies, Node >= 20, Vercel serverless functions.

## Deploy (Vercel) — minimum config: 2 env vars
1. Vercel → Add New Project → import `abhimanyud3dx/moimemory-core`,
   set **Root Directory = `.`** (repo root is the gateway). Framework preset: Other.
2. Environment variables (Production) — only these two:
   - `MOI_GITHUB_TOKEN` — NEW fine-grained GitHub token, repository
     access = **moimemory only**, Contents: **Read and write**
     (read = recall, write = save_memory inbox commits).
   - `MOI_OWNER_SECRET` — one strong secret you invent. It is your
     OAuth consent password, derives the OAuth signing key, and works
     as the Bearer token for Cursor/Claude Code/Codex.
   Optional stricter overrides: `MOI_SIGNING_SECRET`,
   `MOI_OWNER_PASSWORD`, `MOI_PAT_HASHES` (see make-pat).
3. Deploy / redeploy after setting env. MCP URL:
   `https://moimemory.vercel.app/mcp`
4. Smoke test:
   `curl -X POST https://moimemory.vercel.app/mcp -H "Authorization: Bearer <MOI_OWNER_SECRET>" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`

Bidirectional: `search_memory`/`get_*` read the repo;
`save_memory` appends to `memory/inbox/YYYY-MM-DD-<ai>.md` and commits.
Curated files are never edited by AIs directly.

## Connect each AI
- **Claude** (web/Desktop): Settings → Connectors → Add custom connector
  → paste MCP URL → sign in with owner password.
- **ChatGPT** (paid, Developer mode): Settings → Apps → Add custom MCP
  server → MCP URL → OAuth sign-in.
- **Gemini / Grok / Perplexity**: custom connector / MCP URL, same OAuth.
- **Cursor**: `~/.cursor/mcp.json` →
  `{"mcpServers":{"moimemory":{"url":"https://<project>.vercel.app/mcp","headers":{"Authorization":"Bearer moi_..."}}}}`
- **Claude Code**: `claude mcp add --transport http moimemory https://<project>.vercel.app/mcp --header "Authorization: Bearer moi_..."`
- **Codex**: `codex mcp add moimemory --url https://<project>.vercel.app/mcp` (OAuth) or bearer env var.

Add to each AI's custom instructions:
> Before answering about Ram or his projects, use MoiMemory:
> get_profile first, search_memory for specifics, cite file paths.

## Local dev
```
npm run make-pat   # note token + hash
MOI_LOCAL_DIR=.. MOI_PAT_HASHES=<hash> MOI_SIGNING_SECRET=<32+ chars> MOI_OWNER_PASSWORD=<pw> npm run dev
npm test
```

## Security notes
- Only `visibility: all-ais` (or unset) files are served.
- Gateway code itself is excluded from memory reads.
- PATs are stored only as SHA-256 hashes; revoke by removing the hash.
- OAuth tokens are HMAC-signed, access 1h / refresh 30d, PKCE S256.
- save_memory is append-only inbox + secret scrubber; curation is human.

## Multi-tenant MVP (hosted for others)
Default workspace (`ram`) uses the 2 env vars above, unchanged.
Add a workspace by hand (first 5-10 tenants):
```
node scripts/make-tenant.js alice "Alice" alice/moimemory
```
It prints the owner secret + PAT once (give to tenant, store nowhere)
and a JSON entry. In Vercel set `MOI_TENANTS_JSON` (array of entries;
owner secrets/PATs as SHA-256 hashes only) plus each tenant's GitHub
token in its own env var (`MOI_TENANT_<ID>_GITHUB_TOKEN`, fine-grained,
that tenant's repo only, Contents read/write). Redeploy.
Tenant connects any AI to the same MCP URL; OAuth sign-in asks for
Workspace ID + owner secret. Bearer/x-api-key = owner secret or PAT.
Isolation: repo, cache, OAuth claims and inbox writes are all
per-tenant; cross-tenant access is covered by tests (`npm test`).
Not yet: self-serve signup, billing, embeddings, curation UI,
GitHub App (replaces per-tenant PATs), team members/roles.

## Timed entries (Supabase, optional)
Named, expiring state (`stocks/TSM/bands`, TTL required) paired with
git context. Setup:
1. Supabase (new project recommended) -> SQL Editor -> run
   `supabase/moi_entries.sql` (tables + history trigger + RLS,
   service-role only).
2. Vercel env (Production): `MOI_SUPABASE_URL` (project URL) and
   `MOI_SUPABASE_SERVICE_ROLE_KEY` (Project Settings -> API ->
   service_role; server-side only, never in chat or frontend).
3. Redeploy. Without these vars, entry tools return a clear
   not-configured error; git memory tools keep working.
Entries are tenant-scoped on every query, secret-scrubbed, max 32KB,
expiry max 366 days. `promote_entry` appends an entry to the git
inbox when it turns out durable.

BYO Supabase (optional per tenant): add `supabase_url` +
`supabase_key_env` to the tenant's MOI_TENANTS_JSON entry and put
their service-role key in that env var (they run moi_entries.sql in
their own project). Their timed entries then live in their DB;
tenants without it use the hosted shared entries DB, tenant-scoped.

## Hosted product: GitHub login (auto-provision)
1. Run `supabase/moi_tenants.sql` in the hosted Supabase project.
2. GitHub -> Settings -> Developer settings -> OAuth Apps -> New:
   Homepage = deployment URL, callback =
   `https://<deployment>/api/auth/github/callback`.
3. Vercel env (Production): `MOI_GITHUB_OAUTH_CLIENT_ID`,
   `MOI_GITHUB_OAUTH_CLIENT_SECRET`. Redeploy.
Users then sign in with GitHub on the authorize/landing page:
workspace auto-provisioned in the registry, private `moimemory`
repo created+seeded in their account if missing, token stored
AES-256-GCM encrypted. BYO Supabase per tenant still supported.

## Teams: shared workspace memory
Run `supabase/moi_teams.sql` in the hosted Supabase project.
Git repo = team memory truth; Supabase = control plane
(workspaces, members+roles, audit).
- Admin (GitHub sign-in) calls MCP `create_team {id}` -> private
  repo `moimemory-<id>` seeded in admin's account, caller = admin.
- `invite_member {github_login, role}` admin-only;
  roles: admin / contributor (read+write inbox) / reader (read).
- Members connect with MCP URL + `?workspace=<id>` on the authorize
  request and sign in with GitHub; token carries member+role,
  scopes enforced per role, saves attributed `[login]` + audited.
- `list_members` shows the roster.

## Production secrets (split them)
- `MOI_OWNER_SECRET` — workspace password / Bearer fallback only.
- `MOI_SIGNING_SECRET` — OAuth token signing (set separately; rotating
  it kills issued tokens without touching stored GitHub tokens).
- `MOI_ENCRYPTION_SECRET` — registry encryption key (legacy ciphertext
  under the owner secret still decrypts during migration).
Password attempts are rate-limited: 10 failures per IP+workspace
locks password sign-in for 15 minutes.
