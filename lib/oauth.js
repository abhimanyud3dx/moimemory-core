const attempts = new Map(); // password rate limit per IP+workspace
// OAuth 2.1 endpoints (discovery, registration, authorize, token).
// Owner consent = MOI_OWNER_PASSWORD form. Stateless signed tokens.
import { registerClient, verifyClient, issueCode, exchangeCode, refreshTokens } from './auth.js';
import { getTenant, defaultTenant, verifyTenantSecret, listTenants } from './tenants.js';
import { githubLoginConfigured } from './github-login.js';
import { CORS } from './mcp.js';

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const origin = (req) => new URL(req.url).origin;

export function protectedResource(req) {
  return json({ resource: `${origin(req)}/mcp`,
    authorization_servers: [origin(req)],
    scopes_supported: ['memory:read', 'skills:read', 'memory:write-inbox', 'offline_access'],
    bearer_methods_supported: ['header'] });
}
export function authorizationServer(req) {
  const o = origin(req);
  return json({ issuer: o,
    authorization_endpoint: `${o}/api/oauth/authorize`,
    token_endpoint: `${o}/api/oauth/token`,
    registration_endpoint: `${o}/api/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['memory:read', 'skills:read', 'memory:write-inbox', 'offline_access'] });
}
export async function register(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try { return json(registerClient(await req.json()), 201); }
  catch (e) { return json({ error: 'invalid_client_metadata', error_description: e.message }, 400); }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function validateAuthorize(params) {
  const client = verifyClient(params.get('client_id') || '');
  if (!client) throw new Error('Unknown client_id. Register first.');
  if (!client.redirect_uris.includes(params.get('redirect_uri')))
    throw new Error('redirect_uri not registered for this client.');
  if (params.get('response_type') !== 'code') throw new Error('response_type must be code.');
  if (!params.get('code_challenge') || params.get('code_challenge_method') !== 'S256')
    throw new Error('PKCE S256 code_challenge required.');
  return client;
}

export async function authorize(req) {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    let client;
    try { client = validateAuthorize(url.searchParams); }
    catch (e) { return new Response(e.message, { status: 400 }); }
    const requestedTenant = url.searchParams.get('tenant') || url.searchParams.get('workspace') || '';
    const hidden = [...url.searchParams.entries()].filter(([k]) => k !== 'tenant')
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
    const multi = (await listTenants()).length > 1;
    const ghEnabled = githubLoginConfigured();
    const tenantField = multi
      ? `<label>Workspace ID<br><input name="tenant" required value="${esc(requestedTenant)}" placeholder="e.g. alice" autocomplete="username" style="width:100%;padding:10px;margin:8px 0"></label>`
      : `<input type="hidden" name="tenant" value="${esc(requestedTenant || defaultTenant().id)}">`;
    const wsBanner = requestedTenant
      ? `<p style="background:#f5f5f5;padding:8px 10px;border-radius:6px;font-size:14px">Workspace: <code>${esc(requestedTenant)}</code></p>`
      : '';
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MoiMemory — authorize</title>
<body style="font-family:system-ui;max-width:420px;margin:10vh auto;padding:24px">
<h2>MoiMemory</h2><p><b>${esc(client.client_name)}</b> wants access to your memory library
(read profile/projects/skills, append memories to inbox).</p>${wsBanner}
${ghEnabled ? `<p><a href="/api/auth/github?${esc(url.searchParams.toString())}" style="display:block;text-align:center;background:#111;color:#fff;padding:12px;border-radius:8px;text-decoration:none">Sign in with GitHub</a></p><p style="text-align:center;color:#666">or workspace password</p>` : ''}
<form method="POST">${hidden}${tenantField}
<label>Owner password<br><input type="password" name="password" required${ghEnabled ? '' : ' autofocus'}
 style="width:100%;padding:10px;margin:8px 0"></label>
<button style="width:100%;padding:12px">Authorize</button></form></body></html>`,
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (req.method === 'POST') {
    const form = new URLSearchParams(await req.text());
    try { validateAuthorize(form); } catch (e) { return new Response(e.message, { status: 400 }); }
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const rlKey = `${ip}:${(form.get('tenant') || '').toLowerCase()}`;
    const now = Date.now();
    const rec = attempts.get(rlKey);
    if (rec && rec.until > now)
      return new Response('Too many password attempts. Try again later.', { status: 429 });
    const tenant = await getTenant((form.get('tenant') || defaultTenant().id).trim().toLowerCase());
    if (!tenant || !verifyTenantSecret(tenant, form.get('password') || '')) {
      const fails = (rec?.fails || 0) + 1;
      attempts.set(rlKey, { fails, until: fails >= 10 ? now + 15 * 60_000 : 0 });
      return new Response('Wrong workspace ID or password.', { status: 401 });
    }
    attempts.delete(rlKey);
    const code = issueCode({ client_id: form.get('client_id'), redirect_uri: form.get('redirect_uri'),
      code_challenge: form.get('code_challenge'), scope: form.get('scope'), tenant: tenant.id });
    const back = new URL(form.get('redirect_uri'));
    back.searchParams.set('code', code);
    if (form.get('state')) back.searchParams.set('state', form.get('state'));
    return Response.redirect(back.toString(), 302);
  }
  return new Response('Method not allowed', { status: 405 });
}

export async function token(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const form = new URLSearchParams(await req.text());
  try {
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') return json(exchangeCode({
      code: form.get('code'), client_id: form.get('client_id'),
      redirect_uri: form.get('redirect_uri'), code_verifier: form.get('code_verifier') }));
    if (grant === 'refresh_token') return json(refreshTokens(form.get('refresh_token')));
    return json({ error: 'unsupported_grant_type' }, 400);
  } catch (e) { return json({ error: 'invalid_grant', error_description: e.message }, 400); }
}
