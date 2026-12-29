// Stateless auth for MoiMemory gateway.
// - PATs: sha256 hashes in MOI_PAT_HASHES (comma-separated), token `moi_...`
// - OAuth 2.1: HMAC-signed client_ids, authorization codes and tokens.
//   No database: signatures + expiry carry all state. PKCE S256 required.
import { createHash, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { defaultTenant, getTenant, tenantForOwnerSecret, tenantForPat } from './tenants.js';
import { memberByPatHash, membership, ROLE_SCOPES } from './registry.js';

export const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');
export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const sha256B64url = (s) => createHash('sha256').update(s).digest('base64url');

// Minimum config: MOI_OWNER_SECRET alone drives consent password,
// OAuth signing (derived, domain-separated) and PAT auth.
// MOI_SIGNING_SECRET / MOI_OWNER_PASSWORD / MOI_PAT_HASHES remain
// optional overrides for stricter setups.
export const ownerSecret = () =>
  process.env.MOI_OWNER_SECRET || process.env.MOI_OWNER_PASSWORD || '';
function secret() {
  if (process.env.MOI_SIGNING_SECRET) return process.env.MOI_SIGNING_SECRET;
  const owner = ownerSecret();
  if (!owner) throw new Error('MOI_OWNER_SECRET must be set.');
  return sha256Hex('moimemory-signing:' + owner);
}
const sign = (payloadB64) => createHmac('sha256', secret()).update(payloadB64).digest('base64url');

export function signedToken(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}
export function verifySigned(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = sign(body);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch { return null; }
}

export function safeEqual(a, b) {
  const ha = Buffer.from(sha256Hex(String(a))), hb = Buffer.from(sha256Hex(String(b)));
  return timingSafeEqual(ha, hb);
}

export async function isValidPat(token) { return !!(await tenantForPat(token)); }
export function makePat() {
  const token = 'moi_' + randomBytes(24).toString('hex');
  return { token, hash: sha256Hex(token) };
}

/** Returns { ok, scopes, via, tenant } or { ok:false, message }.
 *  Tenant is resolved from the credential itself — owner secret, PAT
 *  hash, or OAuth tenant claim (legacy tokens = default tenant). */
export async function authenticate(request) {
  // Bearer is canonical; x-api-key accepted for Copilot-style clients.
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
    || (request.headers.get('x-api-key') || '').trim();
  if (!token) return { ok: false, message: 'Send Authorization: Bearer <token> (or x-api-key: <token>).' };
  const FULL = ['memory:read', 'skills:read', 'memory:write-inbox', 'offline_access'];
  const bySecret = await tenantForOwnerSecret(token);
  if (bySecret) return { ok: true, scopes: FULL, via: 'owner-secret', tenant: bySecret };
  if (token.startsWith('moi_')) {
    const byPat = await tenantForPat(token);
    if (byPat) return { ok: true, scopes: FULL, via: 'pat', tenant: byPat };
    const member = await memberByPatHash(sha256Hex(token));
    if (member) {
      const tenant = await getTenant(member.workspace_id);
      if (tenant) {
        return {
          ok: true,
          scopes: ROLE_SCOPES[member.role] || ROLE_SCOPES.reader,
          via: 'member-pat',
          tenant,
          member: member.github_login,
          role: member.role,
        };
      }
    }
    return { ok: false, message: 'PAT not recognized or revoked.' };
  }
  const payload = verifySigned(token);
  if (!payload || payload.type !== 'access') return { ok: false, message: 'Access token invalid or expired. Reconnect to refresh.' };
  const tenant = payload.tenant ? await getTenant(payload.tenant) : defaultTenant();
  if (!tenant) return { ok: false, message: 'Workspace no longer exists. Reconnect.' };
  let role = payload.role || null;
  if (payload.member && tenant.isTeam) {
    const m = await membership(payload.member, tenant.id);
    if (!m) return { ok: false, message: 'Membership revoked.' };
    role = m.role;
  }
  const scopes = role ? (ROLE_SCOPES[role] || ROLE_SCOPES.reader)
    : (payload.scope?.split(' ') || []);
  return { ok: true, scopes, via: 'oauth', tenant,
           member: payload.member || null, role };
}

export const hasScope = (auth, scope) => auth.scopes.includes(scope);

// --- OAuth pieces -----------------------------------------------------------
export function registerClient({ redirect_uris, client_name }) {
  if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) throw new Error('redirect_uris required');
  for (const u of redirect_uris) {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('redirect_uris must be https');
  }
  const client_id = signedToken({ redirect_uris, client_name: client_name || 'AI client', iat: Date.now() });
  return { client_id, client_name: client_name || 'AI client', redirect_uris,
           grant_types: ['authorization_code', 'refresh_token'],
           response_types: ['code'], token_endpoint_auth_method: 'none' };
}
export function verifyClient(client_id) {
  const p = verifySigned(client_id);
  return p?.redirect_uris ? p : null;
}
const FULL_SCOPE = 'memory:read skills:read memory:write-inbox offline_access';
// Some clients (ChatGPT) request generic scopes; always grant the
// gateway's own scopes so the token passes the memory:read check.
const normalizeScope = () => FULL_SCOPE;
export function issueCode({ client_id, redirect_uri, code_challenge, scope, tenant, member, role }) {
  return signedToken({ type: 'code', client_id: sha256Hex(client_id), redirect_uri,
    code_challenge, scope: normalizeScope(scope), tenant: tenant || defaultTenant().id,
    member: member || null, role: role || null,
    exp: Date.now() + 5 * 60_000, jti: randomBytes(8).toString('hex') });
}
export function exchangeCode({ code, client_id, redirect_uri, code_verifier }) {
  const p = verifySigned(code);
  if (!p || p.type !== 'code') throw new Error('invalid_grant: code invalid or expired');
  if (p.client_id !== sha256Hex(client_id || '')) throw new Error('invalid_grant: client mismatch');
  if (p.redirect_uri !== redirect_uri) throw new Error('invalid_grant: redirect_uri mismatch');
  if (!code_verifier || sha256B64url(code_verifier) !== p.code_challenge)
    throw new Error('invalid_grant: PKCE verification failed');
  return issueTokens(p.scope, p.tenant, p.member, p.role);
}
export function issueTokens(scope, tenant, member, role) {
  const s = normalizeScope(scope);
  const t = tenant || defaultTenant().id;
  return {
    access_token: signedToken({ type: 'access', scope: s, tenant: t, member: member || null, role: role || null, exp: Date.now() + 3600_000 }),
    token_type: 'Bearer', expires_in: 3600, scope: s,
    refresh_token: signedToken({ type: 'refresh', scope: s, tenant: t, member: member || null, role: role || null, exp: Date.now() + 30 * 86400_000 }),
  };
}
export function refreshTokens(refresh_token) {
  const p = verifySigned(refresh_token);
  if (!p || p.type !== 'refresh') throw new Error('invalid_grant: refresh token invalid or expired');
  return issueTokens(p.scope, p.tenant, p.member, p.role);
}
