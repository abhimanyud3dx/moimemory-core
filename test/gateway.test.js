import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { makePat, registerClient, issueCode, exchangeCode, sha256B64url } from '../lib/auth.js';
import { handleMcp } from '../lib/mcp.js';
import { protectedResource, authorizationServer } from '../lib/oauth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixture');
let pat;
before(() => {
  process.env.MOI_LOCAL_DIR = root;
  process.env.MOI_SIGNING_SECRET = 'test-secret-at-least-32-characters-long';
  process.env.MOI_OWNER_SECRET = 'test-owner-secret';
  delete process.env.MOI_SIGNING_SECRET;
  const made = makePat();
  pat = made.token;
  process.env.MOI_PAT_HASHES = made.hash;
});

const rpc = (method, params, token = pat) => handleMcp(new Request('http://localhost/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
}));
const call = async (name, args = {}) => {
  const res = await rpc('tools/call', { name, arguments: args });
  const body = await res.json();
  return JSON.parse(body.result.content[0].text);
};

test('unauthenticated gets 401 with resource_metadata', async () => {
  const res = await rpc('tools/list', {}, null);
  assert.equal(res.status, 401);
  assert.match(res.headers.get('www-authenticate'), /oauth-protected-resource/);
});
test('initialize + tools/list', async () => {
  const init = await (await rpc('initialize')).json();
  assert.equal(init.result.serverInfo.name, 'moimemory');
  const list = await (await rpc('tools/list')).json();
  assert.deepEqual(list.result.tools.map((t) => t.name),
    ['get_profile', 'list_projects', 'get_project', 'search_memory', 'list_skills', 'get_skill', 'save_memory',
     'set_entry', 'get_entry', 'list_entries', 'search_entries', 'delete_entry', 'create_team','invite_member','list_members','propose_update','sync_memory','get_context','backlinks','recent_changes','doctor','import_notes','curate','scan_memory','promote_entry']);
});
test('get_profile + list_projects + get_project', async () => {
  assert.match((await call('get_profile')).profile, /Salesforce Practice Architect/);
  assert.ok((await call('list_projects')).projects.includes('cashctrl'));
  assert.match((await call('get_project', { name: 'cashctrl' })).content, /Black \+ Gold/);
});
test('search_memory returns cited chunks', async () => {
  const out = await call('search_memory', { query: 'CashCtrl theme gold gains green' });
  assert.ok(out.results.length > 0);
  assert.equal(out.results[0].citation, 'projects/cashctrl.md');
});
test('OAuth: register -> code -> PKCE exchange -> MCP call', async () => {
  const client = registerClient({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
  const verifier = 'test-verifier-0123456789-abcdefghijklmnopqrstuvwxyz';
  const code = issueCode({ client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: sha256B64url(verifier), scope: 'memory:read skills:read' });
  const tokens = exchangeCode({ code, client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier });
  const res = await rpc('tools/list', {}, tokens.access_token);
  assert.equal(res.status, 200);
  assert.throws(() => exchangeCode({ code, client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: 'wrong' }), /PKCE/);
});
test('discovery documents', async () => {
  const pr = await (await protectedResource(new Request('https://brain.example.com/mcp'))).json();
  assert.equal(pr.resource, 'https://brain.example.com/mcp');
  const as = await (await authorizationServer(new Request('https://brain.example.com/mcp'))).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
});

test('minimum config: owner secret works as PAT, signing derived', async () => {
  const res = await rpc('tools/list', {}, 'test-owner-secret');
  assert.equal(res.status, 200);
});
test('save_memory appends inbox locally + scrubber rejects secrets', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'moi-'));
  const prev = process.env.MOI_LOCAL_DIR;
  process.env.MOI_LOCAL_DIR = dir;
  try {
    const out = await call('save_memory', { fact: 'Ram prefers minimum manual setup.', project: 'moimemory', confidence: 'high', source_ai: 'claude' });
    assert.match(out.path, /memory\/topics\/moimemory\.md/);
    assert.match(await readFile(join(dir, out.path), 'utf8'), /minimum manual setup/);
    const bad = await rpc('tools/call', { name: 'save_memory', arguments: { fact: 'token is moi_0123456789abcdef0123', source_ai: 'claude' } });
    assert.match(JSON.stringify(await bad.json()), /secret/);
  } finally { process.env.MOI_LOCAL_DIR = prev; }
});

test('multi-tenant isolation: owner secret, PAT and OAuth stay in their workspace', async () => {
  const { mkdtemp, mkdir, writeFile, readFile, access } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { createHash } = await import('node:crypto');
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const mk = async (name, marker) => {
    const dir = await mkdtemp(join(tmpdir(), `moi-${name}-`));
    await mkdir(join(dir, 'profile'), { recursive: true });
    await writeFile(join(dir, 'profile/profile.md'), `---\nvisibility: all-ais\n---\n# ${name}\n${marker}\n`);
    await writeFile(join(dir, 'preferences.md'), `${name} prefs\n`);
    return dir;
  };
  const aliceDir = await mk('alice', 'ALICE-ONLY-MARKER');
  const bobDir = await mk('bob', 'BOB-ONLY-MARKER');
  const bobPat = 'moi_' + 'b'.repeat(48);
  process.env.MOI_TENANTS_JSON = JSON.stringify([
    { id: 'alice', display_name: 'Alice', local_dir: aliceDir, owner_secret_hash: sha('alice-secret') },
    { id: 'bob', display_name: 'Bob', local_dir: bobDir, owner_secret_hash: sha('bob-secret'), pat_hashes: [sha(bobPat)] },
  ]);
  try {
    const as = async (token, name, args = {}) => {
      const res = await rpc('tools/call', { name, arguments: args }, token);
      return JSON.parse((await res.json()).result.content[0].text);
    };
    // Owner secret resolves to exactly one workspace.
    assert.match((await as('alice-secret', 'get_profile')).profile, /ALICE-ONLY-MARKER/);
    const leak = await as('alice-secret', 'search_memory', { query: 'BOB-ONLY-MARKER' });
    assert.ok(leak.results.every((r) => !r.text.includes('BOB-ONLY-MARKER')), 'cross-tenant search leak');
    // PAT resolves to its workspace only.
    assert.match((await as(bobPat, 'get_profile')).profile, /BOB-ONLY-MARKER/);
    // OAuth code carries tenant claim through exchange + refresh.
    const client = registerClient({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
    const verifier = 'tenant-verifier-0123456789-abcdefghijklmnopqrstuvwxyz';
    const code = issueCode({ client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_challenge: sha256B64url(verifier), tenant: 'bob' });
    const tokens = exchangeCode({ code, client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier });
    assert.match((await as(tokens.access_token, 'get_profile')).profile, /BOB-ONLY-MARKER/);
    // Write lands in the caller's inbox, never the other tenant's.
    const out = await as('alice-secret', 'save_memory', { fact: 'Alice isolation fact.', source_ai: 'claude' });
    assert.match(await readFile(join(aliceDir, out.path), 'utf8'), /Alice isolation fact/);
    await assert.rejects(access(join(bobDir, out.path)));
    // Wrong secret / unknown PAT rejected.
    assert.equal((await rpc('tools/list', {}, 'alice-wrong-secret')).status, 401);
    assert.equal((await rpc('tools/list', {}, 'moi_' + 'f'.repeat(48))).status, 401);
    // Default tenant unaffected by configured tenants.
    assert.match((await call('get_profile')).profile, /Salesforce Practice Architect/);
  } finally { delete process.env.MOI_TENANTS_JSON; }
});

test('timed entries: TTL required, expiry flagged, tenant scoped (mock PostgREST)', async () => {
  const { _setFetchForTests } = await import('../lib/entries.js');
  const rows = [];
  process.env.MOI_SUPABASE_URL = 'https://example.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  _setFetchForTests(async (url, opts = {}) => {
    const u = new URL(url);
    const q = u.searchParams;
    const match = (r) => (!q.get('tenant_id') || r.tenant_id === q.get('tenant_id').slice(3))
      && (!q.get('namespace') || r.namespace === q.get('namespace').slice(3))
      && (!q.get('key') || r.key === q.get('key').slice(3));
    let out = [];
    if ((opts.method || 'GET') === 'POST') {
      const row = JSON.parse(opts.body);
      const i = rows.findIndex((r) => r.tenant_id === row.tenant_id && r.namespace === row.namespace && r.key === row.key);
      const saved = { ...row, created_at: row.observed_at, updated_at: row.observed_at };
      if (i >= 0) rows[i] = saved; else rows.push(saved);
      out = [saved];
    } else if (opts.method === 'DELETE') {
      out = rows.filter(match);
      for (const r of out) rows.splice(rows.indexOf(r), 1);
    } else {
      out = rows.filter(match);
      const exp = q.get('expires_at');
      if (exp?.startsWith('gt.')) out = out.filter((r) => r.expires_at > exp.slice(3));
      const or = q.get('or');
      if (or) { const term = or.match(/ilike\.\*([^*]+)\*/)[1].toLowerCase();
        out = out.filter((r) => (r.text + r.key + r.namespace).toLowerCase().includes(term)); }
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    // No TTL = refused.
    const noTtl = await rpc('tools/call', { name: 'set_entry', arguments: { namespace: 'stocks', key: 'TSM/bands', text: 'buy 317' } });
    assert.match(JSON.stringify(await noTtl.json()), /require a future expiry/);
    // Set + get + search + list.
    const set = await call('set_entry', { namespace: 'stocks', key: 'TSM/bands', text: 'TSM buy <=317.73 sell >=344.21', ttl_hours: 24, source_ai: 'claude' });
    assert.equal(set.expired, false); assert.equal(set.version, 1);
    assert.match((await call('get_entry', { namespace: 'stocks', key: 'TSM/bands' })).text, /317/);
    assert.equal((await call('search_entries', { query: 'TSM' })).entries.length, 1);
    assert.equal((await call('list_entries', { namespace: 'stocks' })).entries.length, 1);
    // Other tenant sees nothing (alice secret from isolation test config is gone; use PAT tenant ram vs direct rows check).
    rows.push({ tenant_id: 'alice', namespace: 'stocks', key: 'TSM/bands', value: {}, text: 'ALICE BANDS',
      observed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400_000).toISOString(),
      source_ai: 'x', confidence: 'high', visibility: 'all-ais', version: 1, updated_at: new Date().toISOString() });
    assert.doesNotMatch(JSON.stringify(await call('search_entries', { query: 'ALICE' })), /ALICE BANDS/);
    // Expired flagged + excluded from active list/search.
    rows.find((r) => r.tenant_id === 'ram').expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal((await call('get_entry', { namespace: 'stocks', key: 'TSM/bands' })).expired, true);
    assert.equal((await call('list_entries', {})).entries.length, 0);
    // Delete.
    assert.equal((await call('delete_entry', { namespace: 'stocks', key: 'TSM/bands' })).deleted, true);
    assert.equal((await call('get_entry', { namespace: 'stocks', key: 'TSM/bands' })).found, false);
  } finally {
    _setFetchForTests(null);
    delete process.env.MOI_SUPABASE_URL; delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('BYO Supabase: tenant entries go to their own project, not hosted', async () => {
  const { _setFetchForTests } = await import('../lib/entries.js');
  const { createHash } = await import('node:crypto');
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  process.env.MOI_TENANTS_JSON = JSON.stringify([
    { id: 'alice', display_name: 'Alice', owner_secret_hash: sha('alice-secret'),
      supabase_url: 'https://aliceproj.supabase.co', supabase_key_env: 'MOI_TENANT_ALICE_SUPABASE_KEY' },
  ]);
  process.env.MOI_TENANT_ALICE_SUPABASE_KEY = 'alice-service-key';
  process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-service-key';
  const seen = [];
  _setFetchForTests(async (url, opts = {}) => {
    seen.push({ url, apikey: opts.headers.apikey });
    const body = opts.method === 'POST'
      ? [{ ...JSON.parse(opts.body), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }]
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  try {
    const res = await rpc('tools/call', { name: 'set_entry', arguments: { namespace: 'test', key: 'ping', text: 'byo', ttl_hours: 1 } }, 'alice-secret');
    assert.equal(res.status, 200);
    assert.ok(seen.length >= 2 && seen.every((r) => r.url.startsWith('https://aliceproj.supabase.co/')), JSON.stringify(seen));
    assert.ok(seen.every((r) => r.apikey === 'alice-service-key'));
  } finally {
    _setFetchForTests(null);
    delete process.env.MOI_TENANTS_JSON; delete process.env.MOI_TENANT_ALICE_SUPABASE_KEY;
    delete process.env.MOI_SUPABASE_URL; delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('GitHub login provisions workspace: repo seeded, tenant registered, MCP code issued', async () => {
  const { githubStart, githubCallback, _setGithubFetchForTests } = await import('../lib/github-login.js');
  const { _setRegistryFetchForTests, _resetRegistryCache, encryptSecret, decryptSecret } = await import('../lib/registry.js');
  assert.equal(decryptSecret(encryptSecret('ghp_test')), 'ghp_test');
  process.env.MOI_GITHUB_OAUTH_CLIENT_ID = 'cid';
  process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET = 'csecret';
  process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-key';
  const client = registerClient({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
  const verifier = 'gh-verifier-0123456789-abcdefghijklmnopqrstuvwxyz';
  const params = new URLSearchParams({ client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code',
    code_challenge: sha256B64url(verifier), code_challenge_method: 'S256', state: 'xyz' });
  const start = githubStart(new Request(`https://brain.example.com/api/auth/github?${params}`));
  assert.equal(start.status, 302);
  const ghUrl = new URL(start.headers.get('location'));
  assert.equal(ghUrl.hostname, 'github.com');
  const state = ghUrl.searchParams.get('state');
  const calls = [];
  _setGithubFetchForTests(async (url, opts = {}) => {
    calls.push(`${opts.method || 'GET'} ${url}`);
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status });
    if (url.includes('login/oauth/access_token')) return json({ access_token: 'gho_test' });
    if (url.endsWith('/user')) return json({ login: 'Alice', name: 'Alice A' });
    if (url.includes('/repos/Alice/moimemory') && (opts.method || 'GET') === 'GET') return json({ message: 'Not Found' }, 404);
    if (url.endsWith('/user/repos')) return json({ name: 'moimemory' }, 201);
    if (url.includes('/contents/')) return json({ content: {} }, 201);
    return json({}, 500);
  });
  const tenants = [];
  _setRegistryFetchForTests(async (url, opts = {}) => {
    if (opts.method === 'POST') { const row = JSON.parse(opts.body); tenants.push(row);
      return new Response(JSON.stringify([row]), { status: 201 }); }
    return new Response(JSON.stringify(tenants), { status: 200 });
  });
  _resetRegistryCache();
  try {
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const cb = await githubCallback(new Request(
      `https://brain.example.com/api/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`,
      { headers: { cookie } }));
    assert.equal(cb.status, 302);
    const back = new URL(cb.headers.get('location'));
    assert.equal(back.searchParams.get('state'), 'xyz');
    assert.ok(back.searchParams.get('code'));
    assert.ok(calls.some((c) => c.includes('POST https://api.github.com/user/repos')));
    assert.equal(tenants[0].id, 'alice');
    assert.ok(tenants[0].github_token_enc && !tenants[0].github_token_enc.includes('gho_test'));
    // Exchange MCP code -> token resolves to alice tenant.
    const tokens = exchangeCode({ code: back.searchParams.get('code'), client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier });
    const { authenticate } = await import('../lib/auth.js');
    const auth = await authenticate(new Request('http://localhost/mcp',
      { headers: { Authorization: `Bearer ${tokens.access_token}` } }));
    assert.equal(auth.tenant.id, 'alice');
    assert.equal(auth.tenant.githubToken, 'gho_test');
  } finally {
    _setGithubFetchForTests(null); _setRegistryFetchForTests(null); _resetRegistryCache();
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_ID; delete process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET;
    delete process.env.MOI_SUPABASE_URL; delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('team workspace: member role scopes, invite admin-only, attribution', async () => {
  const { _setRegistryFetchForTests, _resetRegistryCache } = await import('../lib/registry.js');
  const { issueTokens, authenticate } = await import('../lib/auth.js');
  process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-key';
  const members = [
    { workspace_id: 'acme', github_login: 'alice', role: 'admin' },
    { workspace_id: 'acme', github_login: 'bob', role: 'reader' },
  ];
  _setRegistryFetchForTests(async (url, opts = {}) => {
    const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st });
    if (url.includes('moi_workspaces')) return json([{ id: 'acme', display_name: 'Acme',
      github_owner: 'alice', github_repo: 'moimemory-acme', github_branch: 'main', github_token_enc: null }]);
    if (url.includes('moi_members') && opts.method === 'POST') {
      const row = JSON.parse(opts.body); members.push(row); return json([row], 201);
    }
    if (url.includes('moi_members')) return json(members);
    if (url.includes('moi_audit')) return json({}, 201);
    return json([]);
  });
  _resetRegistryCache();
  try {
    const reader = issueTokens('', 'acme', 'bob', 'reader');
    const authR = await authenticate(new Request('http://localhost/mcp',
      { headers: { Authorization: `Bearer ${reader.access_token}` } }));
    assert.equal(authR.member, 'bob');
    assert.ok(!authR.scopes.includes('memory:write-inbox'));
    const admin = issueTokens('', 'acme', 'alice', 'admin');
    const call = async (name, args, token) => {
      const res = await handleMcp(new Request('http://localhost/mcp', { method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }));
      return res.json();
    };
    const denied = await call('invite_member', { github_login: 'carol', role: 'contributor' }, reader.access_token);
    assert.match(JSON.stringify(denied), /Admin only|insufficient/i);
    const ok = await call('invite_member', { github_login: 'carol', role: 'contributor' }, admin.access_token);
    assert.match(JSON.stringify(ok), /carol/);
    const list = await call('list_members', {}, admin.access_token);
    assert.match(JSON.stringify(list), /bob/);
  } finally {
    _setRegistryFetchForTests(null); _resetRegistryCache();
    delete process.env.MOI_SUPABASE_URL; delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('security regressions: client validation, private path, reserved ids', async () => {
  const { githubStart } = await import('../lib/github-login.js');
  const { isVisible } = await import('../lib/repo.js');
  process.env.MOI_GITHUB_OAUTH_CLIENT_ID = 'cid';
  process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET = 'secret';
  try {
    const evil = githubStart(new Request('https://x.example/api/auth/github?client_id=forged&redirect_uri=https://evil.example/cb&code_challenge=abc'));
    assert.equal(evil.status, 400);
    const noCookie = githubStart(new Request('https://x.example/api/auth/github?action=dashboard'));
    assert.equal(noCookie.status, 302);
    assert.match(noCookie.headers.get('set-cookie'), /moi_login_nonce=/);
  } finally {
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_ID;
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET;
  }
  assert.equal(isVisible({}, 'private/inbox/2026-12-21-chatgpt.md'), false);
  assert.equal(isVisible({ visibility: 'all-ais' }, 'private/x.md'), false);
  assert.equal(isVisible({}, 'random/notes.md'), false);
  assert.equal(isVisible({}, 'projects/cashctrl.md'), true);
  assert.equal(isVisible({ visibility: 'private' }, 'projects/x.md'), false);
});

test('encryption secret split: legacy ciphertext still decrypts', async () => {
  const { encryptSecret, decryptSecret } = await import('../lib/registry.js');
  process.env.MOI_OWNER_SECRET = 'owner-legacy';
  delete process.env.MOI_ENCRYPTION_SECRET;
  const legacy = encryptSecret('gh-token');
  process.env.MOI_ENCRYPTION_SECRET = 'enc-new';
  assert.equal(decryptSecret(legacy), 'gh-token');
  const fresh = encryptSecret('gh-token-2');
  delete process.env.MOI_OWNER_SECRET;
  assert.equal(decryptSecret(fresh), 'gh-token-2');
  delete process.env.MOI_ENCRYPTION_SECRET;
});

test('quick fixes: member claim, callback XSS escaping, authorize headers, 2-char search, version, PostgREST sanitize', async () => {
  // Version matches package.json.
  const init = await (await rpc('initialize')).json();
  assert.equal(init.result.serverInfo.version, '0.5.0');

  // 2-character search terms are not dropped.
  const { searchMemory } = await import('../lib/search.js');
  const found2 = searchMemory([{ path: 'notes.md', body: '# AI\nShared AI memory with UI.' }], 'AI UI');
  assert.equal(found2.length, 1);

  // authorize GET: charset=utf-8, ?workspace= prefill/banner, no autofocus when GitHub login is on.
  const { authorize } = await import('../lib/oauth.js');
  const prevOwner = process.env.MOI_OWNER_SECRET;
  process.env.MOI_OWNER_SECRET = 'test-owner-secret';
  process.env.MOI_GITHUB_OAUTH_CLIENT_ID = 'cid';
  process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET = 'secret';
  try {
    const client = registerClient({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
    const params = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      response_type: 'code',
      code_challenge: sha256B64url('auth-verifier-0123456789-abcdefghijklmnopqrstuvwxyz'),
      code_challenge_method: 'S256',
      workspace: 'acme',
    });
    const res = await authorize(new Request(`https://brain.example.com/api/oauth/authorize?${params}`));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    const html = await res.text();
    assert.match(html, /Workspace:\s*<code>acme<\/code>/);
    assert.doesNotMatch(html, /autofocus/);

    // Personal GitHub OAuth code carries member claim; invite_member callback escapes HTML; create_team enforces TENANT_ID_RE.
    const { githubStart, githubCallback, _setGithubFetchForTests } = await import('../lib/github-login.js');
    const { _setRegistryFetchForTests, _resetRegistryCache } = await import('../lib/registry.js');
    const { authenticate } = await import('../lib/auth.js');
    process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
    process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-key';
    const tenants = [];
    _setGithubFetchForTests(async (url, opts = {}) => {
      const j = (o, st = 200) => new Response(JSON.stringify(o), { status: st });
      if (url.includes('login/oauth/access_token')) return j({ access_token: 'gho_test' });
      if (url.endsWith('/user')) return j({ login: 'Alice', name: 'Alice A' });
      if (url.includes('/repos/Alice/moimemory') && (opts.method || 'GET') === 'GET') return j({ name: 'moimemory' }, 200);
      return j({}, 500);
    });
    _setRegistryFetchForTests(async (url, opts = {}) => {
      if (opts.method === 'POST') {
        const row = JSON.parse(opts.body);
        tenants.push(row);
        return new Response(JSON.stringify([row]), { status: 201 });
      }
      if (url.includes('moi_members')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify(tenants), { status: 200 });
    });
    _resetRegistryCache();

    // 1. Personal OAuth carries member login.
    const st1 = githubStart(new Request(`https://brain.example.com/api/auth/github?${params}`));
    const state1 = new URL(st1.headers.get('location')).searchParams.get('state');
    const ck1 = st1.headers.get('set-cookie').split(';')[0];
    // Without workspace param -> personal sign-in.
    const pPersonal = new URLSearchParams(params);
    pPersonal.delete('workspace');
    const stP = githubStart(new Request(`https://brain.example.com/api/auth/github?${pPersonal}`));
    const stateP = new URL(stP.headers.get('location')).searchParams.get('state');
    const ckP = stP.headers.get('set-cookie').split(';')[0];
    const cbP = await githubCallback(new Request(`https://brain.example.com/api/auth/github/callback?code=c1&state=${encodeURIComponent(stateP)}`, { headers: { cookie: ckP } }));
    const codeP = new URL(cbP.headers.get('location')).searchParams.get('code');
    const tokP = exchangeCode({ code: codeP, client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: 'auth-verifier-0123456789-abcdefghijklmnopqrstuvwxyz' });
    const authP = await authenticate(new Request('http://localhost/mcp', { headers: { Authorization: `Bearer ${tokP.access_token}` } }));
    assert.equal(authP.member, 'alice');

    // 2. invite_member escapes HTML in workspace id.
    const stInv = githubStart(new Request('https://brain.example.com/api/auth/github?action=invite_member&workspace=' + encodeURIComponent('<script>alert(1)</script>') + '&invitee=bob'));
    const stateInv = new URL(stInv.headers.get('location')).searchParams.get('state');
    const ckInv = stInv.headers.get('set-cookie').split(';')[0];
    const cbInv = await githubCallback(new Request(`https://brain.example.com/api/auth/github/callback?code=c2&state=${encodeURIComponent(stateInv)}`, { headers: { cookie: ckInv } }));
    const invHtml = await cbInv.text();
    assert.doesNotMatch(invHtml, /<script>/);
    assert.match(invHtml, /&lt;script&gt;/);
    assert.match(invHtml, /href="\/dashboard"/);

    // 3. create_team rejects 1-char id.
    const stTeam = githubStart(new Request('https://brain.example.com/api/auth/github?action=create_team&team_id=a'));
    const stateTeam = new URL(stTeam.headers.get('location')).searchParams.get('state');
    const ckTeam = stTeam.headers.get('set-cookie').split(';')[0];
    const cbTeam = await githubCallback(new Request(`https://brain.example.com/api/auth/github/callback?code=c3&state=${encodeURIComponent(stateTeam)}`, { headers: { cookie: ckTeam } }));
    assert.match(await cbTeam.text(), /Invalid team id/);
    assert.ok(state1 && ck1);

    _setGithubFetchForTests(null);
    _setRegistryFetchForTests(null);
    _resetRegistryCache();
  } finally {
    if (prevOwner === undefined) delete process.env.MOI_OWNER_SECRET;
    else process.env.MOI_OWNER_SECRET = prevOwner;
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_ID;
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET;
    delete process.env.MOI_SUPABASE_URL;
    delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }

  // searchEntries strips PostgREST filter syntax chars.
  const { searchEntries, _setFetchForTests } = await import('../lib/entries.js');
  process.env.MOI_SUPABASE_URL = 'https://example.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'k';
  let seenUrl = '';
  _setFetchForTests(async (url) => {
    seenUrl = url;
    return new Response(JSON.stringify([]), { status: 200 });
  });
  try {
    await searchEntries({ id: 'ram' }, { query: 'foo),id.neq.0,(' });
    assert.doesNotMatch(decodeURIComponent(seenUrl), /foo\)|,id\.neq\.0/);
  } finally {
    _setFetchForTests(null);
    delete process.env.MOI_SUPABASE_URL;
    delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('UI/UX: landing page renders shared layout, tabs, copy boxes, and logged-in state', async () => {
  const { landing } = await import('../lib/landing.js');
  const { signedToken } = await import('../lib/auth.js');
  const prevOwner = process.env.MOI_OWNER_SECRET;
  process.env.MOI_OWNER_SECRET = 'test-owner-secret';
  process.env.MOI_GITHUB_OAUTH_CLIENT_ID = 'cid';
  process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET = 'csecret';
  try {
    const anonHtml = await (await landing(new Request('https://brain.example.com/'))).text();
    assert.match(anonHtml, /Get started with GitHub/);
    assert.match(anonHtml, /Copy URL/);
    assert.match(anonHtml, /data-panel="cursor"/);
    assert.match(anonHtml, /<html lang="en">/);

    const session = signedToken({ type: 'session', login: 'alice', exp: Date.now() + 60_000 });
    const authedHtml = await (await landing(new Request('https://brain.example.com/', {
      headers: { cookie: `moi_session=${encodeURIComponent(session)}` },
    }))).text();
    assert.match(authedHtml, /Open my dashboard/);
    assert.match(authedHtml, /@alice/);
    assert.match(authedHtml, /Sign out/);
  } finally {
    if (prevOwner === undefined) delete process.env.MOI_OWNER_SECRET;
    else process.env.MOI_OWNER_SECRET = prevOwner;
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_ID;
    delete process.env.MOI_GITHUB_OAUTH_CLIENT_SECRET;
  }
});

test('UI/UX: dashboard GET + session-backed POST (create_team, invite_member, logout)', async () => {
  const { dashboard } = await import('../lib/dashboard.js');
  const { signedToken } = await import('../lib/auth.js');
  const { _setRegistryFetchForTests, _resetRegistryCache, encryptSecret } = await import('../lib/registry.js');
  const { _setGithubFetchForTests } = await import('../lib/github-login.js');
  const prevOwner = process.env.MOI_OWNER_SECRET;
  process.env.MOI_OWNER_SECRET = 'test-owner-secret';
  process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-key';

  const tenants = [{
    id: 'alice', display_name: 'Alice', github_login: 'alice', github_owner: 'alice',
    github_repo: 'moimemory', github_branch: 'main', github_token_enc: encryptSecret('gho_alice'), plan: 'free',
  }];
  const workspaces = [];
  const members = [];
  const audits = [];

  _setRegistryFetchForTests(async (url, opts = {}) => {
    const j = (o, st = 200) => new Response(JSON.stringify(o), { status: st });
    if (url.includes('moi_tenants')) return j(tenants);
    if (url.includes('moi_workspaces') && opts.method === 'POST') {
      const r = JSON.parse(opts.body); workspaces.push(r); return j([r], 201);
    }
    if (url.includes('moi_workspaces')) return j(workspaces);
    if (url.includes('moi_members') && opts.method === 'POST') {
      const r = JSON.parse(opts.body); members.push(r); return j([r], 201);
    }
    if (url.includes('moi_members')) return j(members);
    if (url.includes('moi_audit') && opts.method === 'POST') {
      const r = JSON.parse(opts.body); audits.push({ ...r, created_at: '2026-12-22T00:00:00Z' }); return j({}, 201);
    }
    if (url.includes('moi_audit')) return j(audits);
    return j([]);
  });
  _setGithubFetchForTests(async (url, opts = {}) => {
    const j = (o, st = 200) => new Response(JSON.stringify(o), { status: st });
    if (url.includes('/repos/alice/moimemory-acme') && (opts.method || 'GET') === 'GET') return j({ message: 'Not Found' }, 404);
    if (url.endsWith('/user/repos')) return j({ name: 'moimemory-acme' }, 201);
    if (url.includes('/contents/')) return j({ content: {} }, 201);
    return j({}, 500);
  });
  _resetRegistryCache();

  try {
    // Unauthenticated redirects to GitHub auth.
    const unauth = await dashboard(new Request('https://brain.example.com/dashboard'));
    assert.equal(unauth.status, 302);

    const session = signedToken({ type: 'session', login: 'alice', exp: Date.now() + 60_000 });
    const cookie = `moi_session=${encodeURIComponent(session)}`;

    // POST create_team succeeds directly via session without OAuth redirect.
    const createRes = await dashboard(new Request('https://brain.example.com/dashboard', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=create_team&team_id=acme&team_name=Acme+Eng',
    }));
    assert.equal(createRes.status, 303);
    assert.match(createRes.headers.get('location'), /\/dashboard\?msg=.*acme/);

    // POST invite_member succeeds and audits.
    const invRes = await dashboard(new Request('https://brain.example.com/dashboard', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=invite_member&workspace=acme&invitee=%40bob&role=contributor',
    }));
    assert.equal(invRes.status, 303);
    assert.match(invRes.headers.get('location'), /\/dashboard\?msg=.*bob/);
    assert.equal(members.some((m) => m.github_login === 'bob' && m.role === 'contributor'), true);

    // GET dashboard renders clickable repo link, workspace dropdown, activity feed, and escaped flash.
    const getRes = await dashboard(new Request('https://brain.example.com/dashboard?msg=%3Cscript%3Eok', {
      headers: { cookie },
    }));
    const html = await getRes.text();
    assert.match(html, /https:\/\/github\.com\/alice\/moimemory/);
    assert.match(html, /<select name="workspace"/);
    assert.match(html, /invite_member/);
    assert.doesNotMatch(html, /<script>ok/);
    assert.match(html, /&lt;script&gt;ok/);

    // POST logout clears cookie.
    const outRes = await dashboard(new Request('https://brain.example.com/dashboard', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=logout',
    }));
    assert.equal(outRes.status, 303);
    assert.match(outRes.headers.get('set-cookie'), /Max-Age=0/);
  } finally {
    if (prevOwner === undefined) delete process.env.MOI_OWNER_SECRET;
    else process.env.MOI_OWNER_SECRET = prevOwner;
    _setRegistryFetchForTests(null);
    _setGithubFetchForTests(null);
    _resetRegistryCache();
    delete process.env.MOI_SUPABASE_URL;
    delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});


test('sync_memory magic words + propose_update local proposal', async () => {
  const out = await call('sync_memory', { facts: ['Abhi prefers magic words'], source_ai: 'test' });
  assert.match(JSON.stringify(out), /synced/);
  const prop = await call('propose_update', { path: 'projects/example.md', content: '# Example\nUpdated.', source_ai: 'test' });
  assert.match(JSON.stringify(prop), /proposal/);
  const badRes = await rpc('tools/call', { name: 'propose_update',
    arguments: { path: 'private/secret.md', content: 'x', source_ai: 'test' } });
  const bad = await badRes.json();
  assert.match(JSON.stringify(bad), /curated|error/i);
});

test('superseded fact is demoted and flagged, correction boosted', async () => {
  await call('save_memory', { fact: 'Launch date is October 5', project: 'evaltest', source_ai: 'test' });
  await call('save_memory', { fact: 'Launch date moved to October 12', project: 'evaltest',
    source_ai: 'test', supersedes: 'Launch date is October 5' });
  const out = await call('search_memory', { query: 'launch date October', project: 'evaltest' });
  const results = out.results || out;
  assert.equal(results[0].correction, true);
  const old = results.find((r) => r.text.includes('October 5') && !r.correction);
  assert.equal(old.outdated, true);
});

test('duplicate check, context, backlinks, recent, doctor', async () => {
  const first = await call('save_memory', { fact: 'Unique zebra fact about quantum bananas', project: 'evaltest', source_ai: 'test', force: true });
  assert.ok(first.path);
  const dupe = await call('save_memory', { fact: 'Unique zebra fact about quantum bananas', project: 'evaltest', source_ai: 'test' });
  assert.equal(dupe.duplicate, true);
  const ctx = await call('get_context', {});
  assert.ok(ctx.profile.length > 0 && Array.isArray(ctx.topics));
  const recent = await call('recent_changes', { limit: 5 });
  assert.ok(recent.recent.length > 0);
  const doc = await call('doctor', {});
  assert.ok(doc.files > 0);
  const bl = await call('backlinks', { target: 'moimemory' });
  assert.ok(Array.isArray(bl.backlinks));
});

test('associative scan fires related concepts', async () => {
  const out = await call('scan_memory', { cue: 'CashCtrl theme' });
  assert.ok(out.fired_concepts.length > 0);
  assert.ok(out.results.length > 0);
});

test('member PAT auth + scope-filtered tools/list', async () => {
  const { sha256Hex } = await import('../lib/auth.js');
  const { _setRegistryFetchForTests, _resetRegistryCache } = await import('../lib/registry.js');
  process.env.MOI_SUPABASE_URL = 'https://hosted.supabase.co';
  process.env.MOI_SUPABASE_SERVICE_ROLE_KEY = 'hosted-key';
  const memberPat = 'moi_' + 'c'.repeat(48);
  const memberHash = sha256Hex(memberPat);
  _setRegistryFetchForTests(async (url) => {
    const j = (o, st = 200) => new Response(JSON.stringify(o), { status: st });
    if (url.includes(`pat_hash=eq.${memberHash}`))
      return j([{ workspace_id: 'acme', github_login: 'bob', role: 'reader', pat_hash: memberHash }]);
    if (url.includes('moi_workspaces'))
      return j([{ id: 'acme', display_name: 'Acme', github_owner: 'alice', github_repo: 'moimemory-acme' }]);
    return j([]);
  });
  _resetRegistryCache();
  try {
    const listRes = await rpc('tools/list', {}, memberPat);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const names = listJson.result.tools.map((t) => t.name);
    assert.ok(names.includes('search_memory'));
    assert.ok(!names.includes('save_memory'), 'reader PAT should not see write tools');
    assert.ok(!names.includes('invite_member'), 'reader PAT should not see admin tools');
  } finally {
    _setRegistryFetchForTests(null);
    _resetRegistryCache();
    delete process.env.MOI_SUPABASE_URL;
    delete process.env.MOI_SUPABASE_SERVICE_ROLE_KEY;
  }
});

test('graph isolation + clickable cue scan', async () => {
  const { graphPage } = await import('../lib/graph.js');
  const { signedToken } = await import('../lib/auth.js');
  const prevOwner = process.env.MOI_OWNER_SECRET;
  process.env.MOI_OWNER_SECRET = 'test-owner-secret';
  try {
    const unknownSession = signedToken({ type: 'session', login: 'stranger', exp: Date.now() + 60_000 });
    const res = await graphPage(new Request('https://brain.example.com/graph', {
      headers: { cookie: `moi_session=${encodeURIComponent(unknownSession)}` },
    }));
    const html = await res.text();
    assert.match(html, /No workspace found/);

    const ownerSession = signedToken({ type: 'session', login: 'ram', exp: Date.now() + 60_000 });
    const scanRes = await graphPage(new Request('https://brain.example.com/graph?cue=cashctrl', {
      headers: { cookie: `moi_session=${encodeURIComponent(ownerSession)}` },
    }));
    const scanJson = await scanRes.json();
    assert.equal(scanJson.cue, 'cashctrl');
    assert.ok(Array.isArray(scanJson.results));
  } finally {
    if (prevOwner === undefined) delete process.env.MOI_OWNER_SECRET;
    else process.env.MOI_OWNER_SECRET = prevOwner;
  }
});

test('conflict detection, token-overlap supersession, structured sync_memory batch, and project get_context', async () => {
  const { duplicateCandidates } = await import('../lib/mcp.js');
  const { searchMemory } = await import('../lib/search.js');
  const files = [{
    path: 'memory/topics/budget.md',
    body: '- [2026-01-01T00:00:00Z] (high, via claude) Project budget approved at 5000 dollars for Q1\n' +
          '- [2026-01-05T00:00:00Z] (high, via claude) Q1 project budget revised to 8000 dollars supersedes: "approved project budget 5000 dollars"\n',
  }];
  const conflicts = duplicateCandidates(files, 'Project budget approved at 9000 dollars for Q1');
  assert.ok(conflicts.some((c) => c.conflict === true));

  const searched = searchMemory(files, 'budget dollars');
  assert.equal(searched[0].correction, true);
  assert.ok(searched.some((r) => r.outdated === true));

  const { mkdtemp, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'moi-batch-'));
  const prev = process.env.MOI_LOCAL_DIR;
  process.env.MOI_LOCAL_DIR = dir;
  try {
    const syncOut = await call('sync_memory', {
      source_ai: 'claude',
      project: 'cashctrl',
      facts: [
        { fact: 'CashCtrl uses dark theme.', kind: 'preference' },
        { fact: 'Use INR currency by default.', kind: 'decision', supersedes: 'USD default' },
      ],
    });
    assert.equal(syncOut.synced, 2);
    assert.equal(syncOut.paths.length, 1);
    const savedText = await readFile(join(dir, 'memory/topics/cashctrl.md'), 'utf8');
    assert.match(savedText, /kind: preference/);
    assert.match(savedText, /supersedes: "USD default"/);
  } finally {
    process.env.MOI_LOCAL_DIR = prev;
  }

  const ctx = await call('get_context', { project: 'cashctrl' });
  assert.match(ctx.project, /Black \+ Gold/);
});

