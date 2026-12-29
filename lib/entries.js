// Timed entries: named, expiring, machine-written state in Supabase
// Postgres via PostgREST (zero deps). Git remains truth for curated
// context. Every query is tenant-scoped; RLS + no anon policies are
// the backstop, service-role key stays server-side in Vercel env.
import { scrubCheck } from './repo.js';

let fetchImpl = (...a) => fetch(...a);
export const _setFetchForTests = (fn) => { fetchImpl = fn || ((...a) => fetch(...a)); };

const config = (tenant) => {
  // Tenant's own Supabase if configured (BYO), else hosted shared DB.
  const url = (tenant?.supabaseUrl || process.env.MOI_SUPABASE_URL || '').replace(/\/$/, '');
  const key = tenant?.supabaseKey || process.env.MOI_SUPABASE_SERVICE_ROLE_KEY || process.env.MOI_SUPABASE_KEY || '';
  if (!url || !key) throw new Error(
    'Timed entries not configured: set MOI_SUPABASE_URL + MOI_SUPABASE_SERVICE_ROLE_KEY in Vercel and run gateway/supabase/moi_entries.sql in Supabase.');
  return { url, key };
};
async function rest(tenant, path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = config(tenant);
  const res = await fetchImpl(`${url}/rest/v1/${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
               ...(prefer ? { Prefer: prefer } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase entries ${method} failed: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const enc = encodeURIComponent;
const NAME_RE = /^[a-z0-9][a-z0-9/_-]{0,63}$/i;
function validateName(label, v) {
  if (!NAME_RE.test(v || '')) throw new Error(`${label} must match ${NAME_RE} (e.g. stocks, TSM/bands).`);
  return v;
}
const shape = (row) => row && ({
  namespace: row.namespace, key: row.key, value: row.value, text: row.text,
  observed_at: row.observed_at, expires_at: row.expires_at,
  expired: Date.now() > Date.parse(row.expires_at),
  age_hours: Math.round((Date.now() - Date.parse(row.observed_at)) / 36000) / 100,
  source_ai: row.source_ai, confidence: row.confidence,
  visibility: row.visibility, version: row.version, updated_at: row.updated_at,
});
const base = (tenant) => `moi_entries?tenant_id=eq.${enc(tenant.id)}`;

export async function setEntry(tenant, { namespace, key, value, text, ttl_hours, expires_at, source_ai, confidence, visibility }) {
  validateName('namespace', namespace); validateName('key', key);
  const exp = expires_at ? Date.parse(expires_at)
    : ttl_hours ? Date.now() + Number(ttl_hours) * 3600_000 : NaN;
  if (!Number.isFinite(exp) || exp <= Date.now())
    throw new Error('Timed entries require a future expiry: pass ttl_hours or expires_at. No expiry = curated knowledge, save it to git instead.');
  if (exp > Date.now() + 366 * 86400_000) throw new Error('Expiry max 366 days.');
  const valueJson = value ?? {};
  const textVal = text || JSON.stringify(valueJson);
  if (JSON.stringify(valueJson).length + textVal.length > 32768) throw new Error('Entry too large (max 32KB).');
  scrubCheck(textVal + JSON.stringify(valueJson));
  const existing = await rest(tenant, `${base(tenant)}&namespace=eq.${enc(namespace)}&key=eq.${enc(key)}&select=version`);
  const row = {
    tenant_id: tenant.id, namespace, key, value: valueJson, text: textVal,
    observed_at: new Date().toISOString(), expires_at: new Date(exp).toISOString(),
    source_ai: source_ai || 'unknown',
    confidence: ['high', 'medium', 'low'].includes(confidence) ? confidence : 'medium',
    visibility: ['all-ais', 'team', 'private'].includes(visibility) ? visibility : 'all-ais',
    version: (existing?.[0]?.version || 0) + 1,
  };
  const out = await rest(tenant, 'moi_entries?on_conflict=tenant_id,namespace,key', {
    method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=representation' });
  return shape(out[0]);
}

export async function getEntry(tenant, { namespace, key }) {
  validateName('namespace', namespace); validateName('key', key);
  const rows = await rest(tenant, `${base(tenant)}&namespace=eq.${enc(namespace)}&key=eq.${enc(key)}`);
  if (!rows?.length || rows[0].visibility !== 'all-ais') return { namespace, key, found: false };
  return { found: true, ...shape(rows[0]) };
}

export async function listEntries(tenant, { namespace, active_only = true } = {}) {
  let path = `${base(tenant)}&order=namespace.asc,key.asc`;
  if (namespace) path += `&namespace=eq.${enc(validateName('namespace', namespace))}`;
  if (active_only !== false) path += `&expires_at=gt.${enc(new Date().toISOString())}`;
  const rows = await rest(tenant, path);
  return { entries: (rows || []).filter((r) => r.visibility === 'all-ais').map(shape) };
}

export async function searchEntries(tenant, { query }) {
  const safeQuery = String(query || '').trim().replace(/[,()*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!safeQuery) throw new Error('query is required');
  const path = `${base(tenant)}&expires_at=gt.${enc(new Date().toISOString())}` +
    `&or=(text.ilike.*${enc(safeQuery)}*,key.ilike.*${enc(safeQuery)}*,namespace.ilike.*${enc(safeQuery)}*)` +
    `&order=updated_at.desc&limit=20`;
  const rows = await rest(tenant, path);
  return { query, entries: (rows || []).filter((r) => r.visibility === 'all-ais').map(shape) };
}

export async function deleteEntry(tenant, { namespace, key }) {
  validateName('namespace', namespace); validateName('key', key);
  const rows = await rest(tenant, `${base(tenant)}&namespace=eq.${enc(namespace)}&key=eq.${enc(key)}`,
    { method: 'DELETE', prefer: 'return=representation' });
  return { namespace, key, deleted: !!rows?.length };
}
