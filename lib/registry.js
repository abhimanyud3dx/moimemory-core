// Tenant registry in Supabase (moi_tenants). GitHub-login tenants are
// auto-provisioned here; env-configured tenants remain as fallback.
// Secrets (GitHub token, BYO Supabase key) stored AES-256-GCM encrypted
// with a key derived from MOI_OWNER_SECRET — never plaintext.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

let fetchImpl = (...a) => fetch(...a);
export const _setRegistryFetchForTests = (fn) => { fetchImpl = fn || ((...a) => fetch(...a)); };

const encKeys = () => {
  const keys = [];
  if (process.env.MOI_ENCRYPTION_SECRET)
    keys.push(createHash('sha256').update('moimemory-registry:' + process.env.MOI_ENCRYPTION_SECRET).digest());
  const owner = process.env.MOI_OWNER_SECRET || process.env.MOI_OWNER_PASSWORD || '';
  if (owner) keys.push(createHash('sha256').update('moimemory-registry:' + owner).digest());
  if (!keys.length) throw new Error('MOI_ENCRYPTION_SECRET or MOI_OWNER_SECRET must be set.');
  return keys;
};
const encKey = () => encKeys()[0];
export function encryptSecret(plain) {
  if (!plain) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encKey(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}
export function decryptSecret(enc) {
  if (!enc) return '';
  const [iv, tag, body] = enc.split('.').map((s) => Buffer.from(s, 'base64url'));
  for (const key of encKeys()) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch { /* try legacy key */ }
  }
  return '';
}

const config = () => {
  const url = (process.env.MOI_SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.MOI_SUPABASE_SERVICE_ROLE_KEY || process.env.MOI_SUPABASE_KEY || '';
  return url && key ? { url, key } : null;
};
export const registryConfigured = () => !!config();

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = config();
  const res = await fetchImpl(`${url}/rest/v1/${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
               ...(prefer ? { Prefer: prefer } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(3000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase registry ${method} failed: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

const rowToTenant = (r) => ({
  id: r.id, displayName: r.display_name,
  githubOwner: r.github_owner, githubRepo: r.github_repo || 'moimemory',
  githubBranch: r.github_branch || 'main',
  githubToken: decryptSecret(r.github_token_enc),
  localDir: '', ownerSecret: '', ownerSecretHash: (r.owner_secret_hash || '').toLowerCase(),
  patHashes: Array.isArray(r.pat_hashes) ? r.pat_hashes : [],
  supabaseUrl: r.supabase_url || '', supabaseKey: decryptSecret(r.supabase_key_enc),
  plan: r.plan || 'free', isDefault: false,
});

let cache = { at: 0, tenants: null };
export async function registryTenants() {
  if (!config()) return [];
  if (cache.tenants && Date.now() - cache.at < 60_000) return cache.tenants;
  try {
    const rows = await rest('moi_tenants?select=*');
    cache = { at: Date.now(), tenants: (rows || []).map(rowToTenant) };
    return cache.tenants;
  } catch { cache = { at: Date.now(), tenants: cache.tenants || [] }; return cache.tenants; } // registry down != gateway down
}
export const _resetRegistryCache = () => { cache = { at: 0, tenants: null }; };

export async function upsertTenant({ id, displayName, githubLogin, githubOwner, githubRepo, githubToken }) {
  const row = {
    id, display_name: displayName, github_login: githubLogin,
    github_owner: githubOwner, github_repo: githubRepo || 'moimemory',
    github_token_enc: encryptSecret(githubToken),
    updated_at: new Date().toISOString(),
  };
  const out = await rest('moi_tenants?on_conflict=id', {
    method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=representation' });
  _resetRegistryCache();
  return rowToTenant(out[0]);
}

// ---- Teams (moi_workspaces / moi_members / moi_audit) ----
const wsToTenant = (r) => ({
  id: r.id, displayName: r.display_name,
  githubOwner: r.github_owner, githubRepo: r.github_repo || 'moimemory',
  githubBranch: r.github_branch || 'main',
  githubToken: decryptSecret(r.github_token_enc),
  localDir: '', ownerSecret: '', ownerSecretHash: '', patHashes: [],
  supabaseUrl: '', supabaseKey: '', plan: r.plan || 'team',
  isDefault: false, isTeam: true,
});
export async function teamWorkspaces() {
  if (!config()) return [];
  try { return ((await rest('moi_workspaces?select=*')) || []).map(wsToTenant); }
  catch { return []; }
}
export async function membersOf(workspaceId) {
  if (!config()) return [];
  try { return (await rest(`moi_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*`)) || []; }
  catch { return []; }
}
export async function membership(login, workspaceId) {
  const rows = await membersOf(workspaceId);
  return rows.find((m) => m.github_login.toLowerCase() === login.toLowerCase()) || null;
}
export async function memberByPatHash(hash) {
  if (!config()) return null;
  try {
    const rows = await rest(`moi_members?pat_hash=eq.${encodeURIComponent(hash)}&select=*`);
    return rows?.[0] || null;
  } catch { return null; }
}
export async function upsertMember({ workspaceId, login, displayName, role, invitedBy }) {
  const row = { workspace_id: workspaceId, github_login: login.toLowerCase(),
    display_name: displayName || null, role, invited_by: invitedBy || null };
  const out = await rest('moi_members?on_conflict=workspace_id,github_login', {
    method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=representation' });
  return out[0];
}
export async function upsertWorkspace({ id, displayName, githubOwner, githubRepo, githubToken }) {
  const row = { id, display_name: displayName, github_owner: githubOwner,
    github_repo: githubRepo || 'moimemory', github_token_enc: encryptSecret(githubToken) };
  const out = await rest('moi_workspaces?on_conflict=id', {
    method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=representation' });
  _resetRegistryCache();
  return wsToTenant(out[0]);
}
export async function audit(workspaceId, login, action, detail) {
  if (!config()) return;
  try { await rest('moi_audit', { method: 'POST',
    body: { workspace_id: workspaceId, github_login: login || null, action, detail: detail || null } }); }
  catch { /* audit must never break the action */ }
}
export const ROLE_SCOPES = {
  reader: ['memory:read', 'skills:read'],
  contributor: ['memory:read', 'skills:read', 'memory:write-inbox'],
  admin: ['memory:read', 'skills:read', 'memory:write-inbox', 'offline_access'],
};
export async function membershipsOf(login) {
  if (!config()) return [];
  try { return (await rest(`moi_members?github_login=eq.${encodeURIComponent(login.toLowerCase())}&select=*`)) || []; }
  catch { return []; }
}
export async function recentAudit(workspaceIds, limit = 10) {
  const ids = (workspaceIds || []).filter(Boolean);
  if (!config() || !ids.length) return [];
  try {
    const inList = ids.map((id) => encodeURIComponent(id)).join(',');
    return (await rest(`moi_audit?workspace_id=in.(${inList})&order=created_at.desc&limit=${limit}&select=*`)) || [];
  } catch { return []; }
}
export async function deleteMember(workspaceId, login) {
  await rest(`moi_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&github_login=eq.${encodeURIComponent(login.toLowerCase())}`,
    { method: 'DELETE' });
}
export async function setMemberPatHash(workspaceId, login, patHash) {
  await rest(`moi_members?workspace_id=eq.${encodeURIComponent(workspaceId)}&github_login=eq.${encodeURIComponent(login.toLowerCase())}`,
    { method: 'PATCH', body: { pat_hash: patHash } });
}
