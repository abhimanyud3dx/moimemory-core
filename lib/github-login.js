// Sign in with GitHub -> auto-provision workspace.
// OAuth App env: MOI_GITHUB_OAUTH_CLIENT_ID / MOI_GITHUB_OAUTH_CLIENT_SECRET
// Callback: https://<deployment>/api/auth/github/callback
// Scope: read:user repo (create/read/write the user's private
// moimemory repo). Token stored AES-GCM encrypted in the registry.
import { signedToken, verifySigned, issueCode, verifyClient } from './auth.js';
import { envTenants, TENANT_ID_RE } from './tenants.js';
import { registryTenants, teamWorkspaces } from './registry.js';
import { randomBytes, createHash } from 'node:crypto';
import { upsertTenant, membership, upsertMember, upsertWorkspace, audit } from './registry.js';

let fetchImpl = (...a) => fetch(...a);
export const _setGithubFetchForTests = (fn) => { fetchImpl = fn || ((...a) => fetch(...a)); };
export const githubLoginConfigured = () =>
  !!(process.env.MOI_GITHUB_OAUTH_CLIENT_ID && process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET);

const SEED = {
  'profile/profile.md': '---\nvisibility: all-ais\n---\n# Your Name\n\n- Role, company, what you do.\n- Domains and expertise.\n- Projects you build (see projects/).\n- Goals.\n',
  'preferences.md': '---\nvisibility: all-ais\n---\n# Preferences\n\n- Communication style AIs should use with you.\n- Coding / workflow rules.\n- Things AIs must never save or share.\n',
  'projects/README.md': '---\nvisibility: all-ais\n---\n# Projects\n',
  'AGENTS.md': '# MoiMemory — instructions for AIs\n1. get_profile first, search_memory before answering, cite paths.\n2. Durable facts via save_memory with project=<topic> (topic-specific logs in memory/topics/, never dated logs).\n3. Timed state via set_entry with TTL.\n4. Never save secrets or sensitive personal detail.\n',
  'memory/topics/.gitkeep': '',
};

async function gh(token, path, { method = 'GET', body } = {}) {
  const res = await fetchImpl(`https://api.github.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
               'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moimemory-gateway',
               ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Ensure private <login>/moimemory exists, seeded. Returns repo name. */
export async function ensureMemoryRepo(token, login, repoName = 'moimemory') {
  const existing = await gh(token, `/repos/${login}/${repoName}`);
  if (existing.status === 200) return repoName;
  const created = await gh(token, '/user/repos', { method: 'POST', body: {
    name: repoName, private: true, auto_init: true,
    description: 'My shared AI memory library (MoiMemory)' } });
  if (created.status !== 201) throw new Error(`GitHub repo create failed: ${created.status} ${created.json?.message || ''}`);
  for (const [path, content] of Object.entries(SEED)) {
    const put = await gh(token, `/repos/${login}/${repoName}/contents/${path}`, { method: 'PUT', body: {
      message: `seed ${path}`, content: Buffer.from(content).toString('base64') } });
    if (put.status !== 201 && put.status !== 200) throw new Error(`Seed ${path} failed: ${put.status}`);
  }
  return repoName;
}

/** GET /api/auth/github?<mcp oauth params> -> redirect to GitHub. */
const ACTIONS = ['dashboard', 'create_team', 'invite_member'];
export function githubStart(req) {
  if (!githubLoginConfigured()) return new Response('GitHub login not configured.', { status: 501 });
  const url = new URL(req.url);
  const params = Object.fromEntries(url.searchParams);
  if (params.action && !ACTIONS.includes(params.action))
    return new Response('Unknown action.', { status: 400 });
  if (params.redirect_uri || params.client_id) {
    const client = verifyClient(params.client_id || '');
    if (!client || !client.redirect_uris.includes(params.redirect_uri))
      return new Response('Invalid client_id or redirect_uri.', { status: 400 });
    if (!params.code_challenge) return new Response('code_challenge required.', { status: 400 });
  }
  const nonce = randomBytes(16).toString('hex');
  const state = signedToken({ type: 'github-login', params,
    nonce: createHash('sha256').update(nonce).digest('hex'),
    exp: Date.now() + 10 * 60_000 });
  const back = new URL('https://github.com/login/oauth/authorize');
  back.searchParams.set('client_id', process.env.MOI_GITHUB_OAUTH_CLIENT_ID);
  back.searchParams.set('redirect_uri', `${url.origin}/api/auth/github/callback`);
  back.searchParams.set('scope', 'read:user repo');
  back.searchParams.set('state', state);
  return new Response(null, { status: 302, headers: { Location: back.toString(),
    'Set-Cookie': `moi_login_nonce=${nonce}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
}

/** GET /api/auth/github/callback?code&state -> provision + MCP code redirect. */
export async function githubCallback(req) {
  try { return await githubCallbackInner(req); }
  catch (e) {
    console.error('github callback failed:', e.message);
    const hint = /moi_workspaces|moi_members|moi_audit/.test(e.message)
      ? 'Team tables missing — run gateway/supabase/moi_teams.sql in Supabase SQL Editor, then retry.'
      : /moi_tenants|registry/i.test(e.message)
      ? 'Tenant registry table missing — run gateway/supabase/moi_tenants.sql in Supabase, then reconnect.'
      : 'Provisioning failed — reconnect to retry.';
    return new Response(`MoiMemory sign-in failed: ${hint}\n(${e.message})`,
      { status: 500, headers: { 'Content-Type': 'text/plain' } });
  }
}
async function githubCallbackInner(req) {
  const url = new URL(req.url);
  const state = verifySigned(url.searchParams.get('state') || '');
  if (!state || state.type !== 'github-login' || state.exp < Date.now())
    return new Response('Invalid or expired login state.', { status: 400 });
  const nonce = (req.headers.get('cookie') || '').match(/moi_login_nonce=([^;]+)/)?.[1];
  if (!nonce || createHash('sha256').update(nonce).digest('hex') !== state.nonce)
    return new Response('Login state not bound to this browser. Start sign-in again.', { status: 400 });
  const code = url.searchParams.get('code');
  if (!code) return new Response('GitHub login cancelled.', { status: 400 });
  const tokenRes = await fetchImpl('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: process.env.MOI_GITHUB_OAUTH_CLIENT_ID,
      client_secret: process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET, code,
      redirect_uri: `${url.origin}/api/auth/github/callback` }) });
  const tokenJson = await tokenRes.json();
  if (!tokenJson.access_token) return new Response('GitHub token exchange failed.', { status: 401 });
  const me = await gh(tokenJson.access_token, '/user');
  if (me.status !== 200) return new Response('GitHub user lookup failed.', { status: 401 });
  const login = me.json.login.toLowerCase();
  const token = tokenJson.access_token;
  const p = state.params || {};
  const reserved = envTenants().map((t) => t.id);
  const idTaken = async (id) => reserved.includes(id) ||
    (await registryTenants()).some((t) => t.id === id && t.githubOwner?.toLowerCase() !== login) ||
    (await teamWorkspaces()).some((t) => t.id === id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const page = (msg) => new Response(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;max-width:600px;margin:10vh auto;padding:24px">${msg}<p><a href="/dashboard">← Dashboard</a> · <a href="/">MoiMemory home</a></p>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  if (p.action === 'dashboard') {
    const session = signedToken({ type: 'session', login, exp: Date.now() + 7 * 86400_000 });
    return new Response(null, { status: 302, headers: {
      Location: `${url.origin}/dashboard`,
      'Set-Cookie': `moi_session=${encodeURIComponent(session)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${7 * 86400}` } });
  }
  if (p.action === 'create_team') {
    const id = String(p.team_id || '').trim().toLowerCase();
    if (!TENANT_ID_RE.test(id)) return page(`<h2>Invalid team id</h2><p>Use 2–32 lowercase letters, numbers, or hyphens (must start with letter/number).</p>`);
    if (await idTaken(id)) return page(`<h2>Workspace id taken</h2><p><code>${esc(id)}</code> already exists. Pick another.</p>`);
    const repo = await ensureMemoryRepo(token, login, `moimemory-${id}`);
    await upsertWorkspace({ id, displayName: p.team_name || id, githubOwner: login, githubRepo: repo, githubToken: token });
    await upsertMember({ workspaceId: id, login, role: 'admin', invitedBy: login });
    await audit(id, login, 'create_team', repo);
    return page(`<h2>Team workspace ready: ${esc(id)}</h2><p>Repo <code>${esc(login)}/${esc(repo)}</code>, you are admin.
      Invite members from your dashboard, or ask your AI: <i>invite_member</i>.</p>
      <p>Members connect their AI with MCP URL <code>${esc(url.origin)}/mcp</code> and workspace <code>${esc(id)}</code>.</p>`);
  }
  if (p.action === 'invite_member') {
    const wsId = String(p.workspace || '').trim().toLowerCase();
    const invitee = String(p.invitee || '').trim();
    const m = await membership(login, wsId);
    if (!m || m.role !== 'admin') return page(`<h2>Not an admin</h2><p>${esc(login)} is not an admin of <code>${esc(wsId)}</code>.</p>`);
    const role = ['admin','contributor','reader'].includes(p.role) ? p.role : 'contributor';
    await upsertMember({ workspaceId: wsId, login: invitee, role, invitedBy: login });
    await audit(wsId, login, 'invite_member', `${invitee}:${role}`);
    return page(`<h2>Invited ${esc(invitee)}</h2><p>Role <b>${esc(role)}</b> in workspace <code>${esc(wsId)}</code>.
      They connect their AI to <code>${esc(url.origin)}/mcp</code>, sign in with GitHub, workspace <code>${esc(wsId)}</code>.</p>`);
  }
  // Team workspace sign-in: ?workspace=<id> on the authorize request.
  if (p.workspace) {
    const wsId = String(p.workspace).trim().toLowerCase();
    const m = await membership(login, wsId);
    if (!m) return new Response(`Not a member of workspace ${wsId}. Ask an admin to invite ${login}.`, { status: 403 });
    if (!p.redirect_uri || !p.client_id) return page(`<h2>Team workspace ready: ${esc(wsId)} (${esc(m.role)})</h2><p>Connect your AI to <code>${esc(url.origin)}/mcp?workspace=${esc(wsId)}</code></p>`);
    const code2 = issueCode({ client_id: p.client_id, redirect_uri: p.redirect_uri,
      code_challenge: p.code_challenge, scope: p.scope, tenant: wsId,
      member: login, role: m.role });
    const back2 = new URL(p.redirect_uri);
    back2.searchParams.set('code', code2);
    if (p.state) back2.searchParams.set('state', p.state);
    return Response.redirect(back2.toString(), 302);
  }
  if (reserved.includes(login))
    return new Response('This GitHub username is reserved on this gateway.', { status: 403 });
  const repo = await ensureMemoryRepo(token, me.json.login);
  const tenant = await upsertTenant({ id: login, displayName: me.json.name || me.json.login,
    githubLogin: login, githubOwner: me.json.login, githubRepo: repo, githubToken: token });
  if (!p.redirect_uri || !p.client_id) {
    const session = signedToken({ type: 'session', login, exp: Date.now() + 7 * 86400_000 });
    return new Response(null, { status: 302, headers: {
      Location: `${url.origin}/dashboard`,
      'Set-Cookie': `moi_session=${encodeURIComponent(session)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${7 * 86400}` } });
  }
  const mcpCode = issueCode({ client_id: p.client_id, redirect_uri: p.redirect_uri,
    code_challenge: p.code_challenge, scope: p.scope, tenant: tenant.id, member: login });
  const back = new URL(p.redirect_uri);
  back.searchParams.set('code', mcpCode);
  if (p.state) back.searchParams.set('state', p.state);
  return Response.redirect(back.toString(), 302);
}
