// Tenant registry — multi-tenant MVP.
// Default tenant (Ram) comes from the original 2 env vars, unchanged.
// Additional tenants come from MOI_TENANTS_JSON, e.g.:
// [{"id":"alice","display_name":"Alice","github_owner":"alice",
//   "github_repo":"moimemory","github_token_env":"MOI_TENANT_ALICE_GITHUB_TOKEN",
//   "owner_secret_hash":"<sha256 hex>","pat_hashes":["<sha256 hex>"]}]
// Owner secrets and PATs are stored only as SHA-256 hashes. GitHub
// tokens live in their own env vars, never in the JSON. One private
// git repo per tenant = isolation, export and delete for free.
import { createHash, timingSafeEqual } from 'node:crypto';
import { registryTenants, teamWorkspaces } from './registry.js';

const sha256Hex = (s) => createHash('sha256').update(String(s)).digest('hex');
const hashEqual = (a, b) => {
  const ha = Buffer.from(sha256Hex(a)), hb = Buffer.from(sha256Hex(b));
  return timingSafeEqual(ha, hb);
};
export const TENANT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

export function defaultTenant() {
  return {
    id: process.env.MOI_DEFAULT_TENANT || 'ram',
    displayName: process.env.MOI_DEFAULT_TENANT_NAME || 'Ram',
    githubOwner: process.env.MOI_GITHUB_OWNER || '',
    githubRepo: process.env.MOI_GITHUB_REPO || 'moimemory',
    githubBranch: process.env.MOI_GITHUB_BRANCH || 'main',
    githubToken: process.env.MOI_GITHUB_TOKEN || '',
    localDir: process.env.MOI_LOCAL_DIR || '',
    ownerSecret: process.env.MOI_OWNER_SECRET || process.env.MOI_OWNER_PASSWORD || '',
    ownerSecretHash: '',
    patHashes: (process.env.MOI_PAT_HASHES || '').split(',').map((s) => s.trim()).filter(Boolean),
    supabaseUrl: process.env.MOI_SUPABASE_URL || '',
    supabaseKey: process.env.MOI_SUPABASE_SERVICE_ROLE_KEY || process.env.MOI_SUPABASE_KEY || '',
    isDefault: true,
  };
}

function configuredTenants() {
  const raw = process.env.MOI_TENANTS_JSON;
  if (!raw) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('MOI_TENANTS_JSON is not valid JSON.'); }
  if (!Array.isArray(parsed)) throw new Error('MOI_TENANTS_JSON must be a JSON array.');
  return parsed.map((t) => {
    if (!TENANT_ID_RE.test(t.id || '')) throw new Error(`Invalid tenant id: ${t.id}`);
    return {
      id: t.id,
      displayName: t.display_name || t.id,
      githubOwner: t.github_owner || '',
      githubRepo: t.github_repo || 'moimemory',
      githubBranch: t.github_branch || 'main',
      githubToken: t.github_token_env ? (process.env[t.github_token_env] || '') : '',
      localDir: t.local_dir || '',
      ownerSecret: '',
      ownerSecretHash: (t.owner_secret_hash || '').toLowerCase(),
      patHashes: Array.isArray(t.pat_hashes) ? t.pat_hashes : [],
      // BYO Supabase (optional): tenant's own project for timed entries.
      // Key lives in its own env var, never in the JSON. Absent = hosted
      // shared entries DB (tenant-scoped).
      supabaseUrl: t.supabase_url || '',
      supabaseKey: t.supabase_key_env ? (process.env[t.supabase_key_env] || '') : '',
      isDefault: false,
    };
  });
}

export function envTenants() {
  const tenants = [defaultTenant(), ...configuredTenants()];
  const seen = new Set();
  for (const t of tenants) {
    if (seen.has(t.id)) throw new Error(`Duplicate tenant id: ${t.id}`);
    seen.add(t.id);
  }
  return tenants;
}
/** All tenants: env-configured (explicit) + Supabase registry (GitHub-login). */
export async function listTenants() {
  const env = envTenants();
  const ids = new Set(env.map((t) => t.id));
  const reg = (await registryTenants()).filter((t) => !ids.has(t.id));
  const teams = (await teamWorkspaces()).filter((t) => !ids.has(t.id) && !reg.some((r) => r.id === t.id));
  return [...env, ...reg, ...teams];
}
export const getTenant = async (id) => (await listTenants()).find((t) => t.id === id) || null;

/** Verify a workspace owner password against one tenant. */
export function verifyTenantSecret(tenant, secret) {
  if (!tenant || !secret) return false;
  if (tenant.ownerSecret) return hashEqual(secret, tenant.ownerSecret);
  if (tenant.ownerSecretHash) return hashEqual(sha256Hex(secret), tenant.ownerSecretHash);
  return false;
}
/** Find the tenant an owner secret belongs to (Bearer / x-api-key). */
export const tenantForOwnerSecret = async (secret) =>
  (await listTenants()).find((t) => verifyTenantSecret(t, secret)) || null;
/** Find the tenant a moi_ PAT belongs to. */
export const tenantForPat = async (token) => {
  if (!token?.startsWith('moi_')) return null;
  const hash = sha256Hex(token);
  return (await listTenants()).find((t) => t.patHashes.includes(hash)) || null;
};
