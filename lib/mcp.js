// MoiMemory MCP server — Streamable HTTP, JSON-RPC 2.0, stateless.
// Phase 1: read-only tools over the git-hosted Markdown library.
import { authenticate, hasScope } from './auth.js';
import { loadMemory, saveInbox, saveInboxBatch, proposeUpdate } from './repo.js';
import { searchMemory } from './search.js';
import { semanticSearch } from './embeddings.js';
import { scanMemory } from './associative.js';
import { setEntry, getEntry, listEntries, searchEntries, deleteEntry } from './entries.js';
import { membersOf, upsertMember, upsertWorkspace, audit, registryTenants, teamWorkspaces } from './registry.js';
import { envTenants, TENANT_ID_RE } from './tenants.js';
import { ensureMemoryRepo } from './github-login.js';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-session-id, x-api-key',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } });
const result = (id, r) => json({ jsonrpc: '2.0', id, result: r });
const rpcError = (id, code, message) => json({ jsonrpc: '2.0', id, error: { code, message } });

const WRITE_TOOLS = new Set(['save_memory', 'set_entry', 'delete_entry', 'promote_entry', 'propose_update', 'sync_memory', 'import_notes']);

export const toolsFor = (tenant, auth = null) => {
  const owner = tenant?.displayName || 'the owner';
  const all = [
  { name: 'get_profile', description: `Who ${owner} is: role, certifications, projects, goals, plus working preferences. Call this first in any conversation about ${owner}.`,
    inputSchema: { type: 'object', properties: {} } },
  { name: 'list_projects', description: `List ${owner}'s projects with one-line summaries. Then call get_project for detail.`,
    inputSchema: { type: 'object', properties: {} } },
  { name: 'get_project', description: 'Full project file: status, stack, repo, rules, traps. Call list_projects for valid names.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'search_memory', description: `Search ${owner}'s shared memory library. Returns ranked Markdown chunks with file citations. Use before answering about ${owner}, projects, decisions or preferences instead of guessing.`,
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, project: { type: 'string' },
      mode: { type: 'string', enum: ['hybrid', 'keyword', 'associative'] } }, required: ['query'] } },
  { name: 'list_skills', description: `List ${owner}'s reusable skills/playbooks in the library.`,
    inputSchema: { type: 'object', properties: {} } },
  { name: 'get_skill', description: 'Get one skill/playbook by name.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'save_memory', description: `Save a durable fact/decision/preference about ${owner} to the shared inbox (append-only topic log memory/topics/<project>.md, committed to git, curated later. Always set project to the topic — logs are topic-specific, never dated). Never save secrets, tokens, sensitive personal detail, or one-off chat.`,
    inputSchema: { type: 'object', properties: {
      fact: { type: 'string' }, project: { type: 'string' },
      kind: { type: 'string', enum: ['fact', 'decision', 'preference', 'goal'] },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      source_ai: { type: 'string', description: 'Your name, e.g. claude, chatgpt, cursor' },
      supersedes: { type: 'string', description: 'Exact snippet of the outdated fact this corrects; search demotes and flags the old fact.' } },
      required: ['fact', 'source_ai'] } },
  { name: 'set_entry', description: 'Save a named, timed entry (current state that expires): namespace + key, e.g. stocks / TSM/bands. TTL required (ttl_hours or expires_at). Durable curated knowledge belongs in save_memory/git instead.',
    inputSchema: { type: 'object', properties: {
      namespace: { type: 'string' }, key: { type: 'string' },
      value: { type: 'object' }, text: { type: 'string' },
      ttl_hours: { type: 'number' }, expires_at: { type: 'string' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      source_ai: { type: 'string' } },
      required: ['namespace', 'key'] } },
  { name: 'get_entry', description: 'Get one named timed entry with age and expiry. Expired entries are flagged, never silently stale.',
    inputSchema: { type: 'object', properties: { namespace: { type: 'string' }, key: { type: 'string' } }, required: ['namespace', 'key'] } },
  { name: 'list_entries', description: 'List active timed entries, optionally by namespace.',
    inputSchema: { type: 'object', properties: { namespace: { type: 'string' }, active_only: { type: 'boolean' } } } },
  { name: 'search_entries', description: 'Search active timed entries by text, key or namespace.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'delete_entry', description: 'Delete a named timed entry.',
    inputSchema: { type: 'object', properties: { namespace: { type: 'string' }, key: { type: 'string' } }, required: ['namespace', 'key'] } },
  { name: 'create_team', description: 'Create a team workspace: shared git repo for team context memory. Caller becomes admin. Requires GitHub sign-in.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, display_name: { type: 'string' } }, required: ['id'] } },
  { name: 'invite_member', description: 'Invite a GitHub user to this team workspace with a role (admin/contributor/reader). Admin only.',
    inputSchema: { type: 'object', properties: { github_login: { type: 'string' },
      role: { type: 'string', enum: ['admin','contributor','reader'] } }, required: ['github_login'] } },
  { name: 'list_members', description: 'List members and roles of this team workspace.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'propose_update', description: 'Propose an edit to a curated memory file (profile/projects/skills/decisions/preferences) as a GitHub branch + PR for human review. Never writes curated files directly.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' },
      title: { type: 'string' }, source_ai: { type: 'string' } }, required: ['path', 'content', 'source_ai'] } },
  { name: 'sync_memory', description: 'Magic words: when the user says "Sync memory", call this. Saves durable facts learned in this conversation to the inbox and returns current profile + recent entries so every AI stays in sync.',
    inputSchema: { type: 'object', properties: {
      facts: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: {
        fact: { type: 'string' }, project: { type: 'string' }, supersedes: { type: 'string' },
        kind: { type: 'string', enum: ['fact', 'decision', 'preference', 'goal'] },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] } }, required: ['fact'] }] } },
      project: { type: 'string' }, source_ai: { type: 'string' } }, required: ['source_ai'] } },
  { name: 'get_context', description: 'One-call session context: profile + preferences + topic catalog + recent facts, token-budgeted. Call first in a new conversation.',
    inputSchema: { type: 'object', properties: { budget_chars: { type: 'number' }, project: { type: 'string' } } } },
  { name: 'backlinks', description: 'Find files linking to or mentioning a path/topic via [[wikilinks]] or plain mentions.',
    inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } },
  { name: 'recent_changes', description: 'Most recent facts across topic logs, newest first.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },
  { name: 'doctor', description: 'Memory health: file/topic counts, broken wikilinks, outdated facts, stale topics.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'import_notes', description: 'Import Markdown notes (Obsidian/Basic Memory/ChatGPT export text) into a topic log.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, topic: { type: 'string' }, source_ai: { type: 'string' } }, required: ['text', 'topic', 'source_ai'] } },
  { name: 'curate', description: 'Curation report: duplicate candidates, corrections, broken wikilinks, topics needing review. AI then proposes fixes via propose_update.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'scan_memory', description: 'Associative recall like real memory: cue words fire weighted concept nodes, activation spreads to related facts even without keyword overlap. Returns fired concepts + activated memories.',
    inputSchema: { type: 'object', properties: { cue: { type: 'string' }, limit: { type: 'number' } }, required: ['cue'] } },
  { name: 'promote_entry', description: 'Promote a timed entry into the git inbox for curation (when it turns out durable).',
    inputSchema: { type: 'object', properties: { namespace: { type: 'string' }, key: { type: 'string' }, source_ai: { type: 'string' } }, required: ['namespace', 'key', 'source_ai'] } },
  ];
  if (!auth) return all;
  return all.filter((t) => {
    if (WRITE_TOOLS.has(t.name) && !hasScope(auth, 'memory:write-inbox')) return false;
    if (t.name === 'invite_member' && auth.role && auth.role !== 'admin') return false;
    return true;
  });
};
export const TOOLS = toolsFor(null);

const find = (files, path) => files.find((f) => f.path === path);
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '');

async function callTool(name, args, tenant, auth) {
  if (name === 'create_team') {
    if (!auth?.member) throw new Error('Sign in with GitHub first — team creator becomes admin.');
    const id = String(args.id || '').trim().toLowerCase();
    if (!TENANT_ID_RE.test(id)) throw new Error('id must match /^[a-z0-9][a-z0-9-]{1,31}$/ (2-32 lowercase chars)');
    const taken = envTenants().some((t) => t.id === id) ||
      (await registryTenants()).some((t) => t.id === id) ||
      (await teamWorkspaces()).some((t) => t.id === id);
    if (taken) throw new Error(`Workspace id taken: ${id}`);
    const repo = await ensureMemoryRepo(tenant.githubToken, tenant.githubOwner, `moimemory-${id}`);
    const ws = await upsertWorkspace({ id, displayName: args.display_name || id,
      githubOwner: tenant.githubOwner, githubRepo: repo, githubToken: tenant.githubToken });
    await upsertMember({ workspaceId: id, login: auth.member, role: 'admin', invitedBy: auth.member });
    await audit(id, auth.member, 'create_team', repo);
    return { workspace: ws.id, repo: `${ws.githubOwner}/${ws.githubRepo}`, role: 'admin',
      connect: `Add the MCP URL with ?workspace=${id} and sign in with GitHub` };
  }
  if (name === 'invite_member') {
    if (auth?.role !== 'admin') throw new Error('Admin only.');
    const m = await upsertMember({ workspaceId: tenant.id, login: args.github_login,
      role: args.role || 'contributor', invitedBy: auth.member });
    await audit(tenant.id, auth.member, 'invite_member', `${m.github_login}:${m.role}`);
    return { invited: m.github_login, role: m.role, workspace: tenant.id };
  }
  if (name === 'list_members') {
    const rows = await membersOf(tenant.id);
    return { workspace: tenant.id, members: rows.map((m) => ({ login: m.github_login, role: m.role })) };
  }
  const files = await loadMemory(tenant);
  switch (name) {
    case 'get_profile': {
      const profile = find(files, 'profile/profile.md');
      const prefs = find(files, 'preferences.md');
      if (!profile) throw new Error('profile/profile.md not found');
      return { profile: profile.body.trim(), preferences: prefs?.body.trim() || '',
               citations: ['profile/profile.md', 'preferences.md'] };
    }
    case 'list_projects': {
      const index = find(files, 'projects/README.md');
      return { projects: files.filter((f) => f.path.startsWith('projects/') && f.path !== 'projects/README.md')
        .map((f) => f.path.replace('projects/', '').replace('.md', '')),
        index: index?.body.trim() || '' };
    }
    case 'get_project': {
      const file = find(files, `projects/${slug(args.name)}.md`);
      if (!file) throw new Error(`Unknown project: ${args.name}. Call list_projects.`);
      return { project: slug(args.name), content: file.body.trim(), citation: file.path };
    }
    case 'search_memory': {
      if (!args.query?.trim()) throw new Error('query is required');
      const mode = args.mode || 'hybrid';
      const keyword = mode === 'associative' ? [] : searchMemory(files, args.query, { project: args.project });
      let semantic = [];
      if (mode === 'hybrid') {
        try { semantic = await semanticSearch(tenant.id, files, args.query); } catch { /* keyword fallback */ }
      }
      const assoc = (mode === 'associative' || (mode === 'hybrid' && keyword.length < 4))
        ? scanMemory(files, args.query, 6).results.map((r) => ({ ...r, associative: true })) : [];
      const seen = new Set(keyword.map((r) => r.path + r.text.slice(0, 80)));
      const merged = [...keyword];
      for (const r of [...semantic, ...assoc]) {
        const k = r.path + r.text.slice(0, 80);
        if (!seen.has(k)) { seen.add(k); merged.push(r); }
      }
      return { query: args.query, mode, results: merged.slice(0, 10), hybrid: semantic.length > 0 || assoc.length > 0 };
    }
    case 'list_skills':
      return { skills: files.filter((f) => f.path.startsWith('skills/'))
        .map((f) => f.path.replace('skills/', '').replace(/\.md$/, '')) };
    case 'get_skill': {
      const file = files.find((f) => f.path.startsWith('skills/') &&
        f.path.toLowerCase().includes(slug(args.name)));
      if (!file) throw new Error(`Unknown skill: ${args.name}. Call list_skills.`);
      return { skill: file.path, content: file.body.trim(), citation: file.path };
    }
    case 'propose_update': {
      const out = await proposeUpdate(args, tenant);
      await audit(tenant.id, auth?.member, 'propose_update', args.path);
      return out;
    }
    case 'sync_memory': {
      const rawFacts = (args.facts || []).slice(0, 20);
      const items = rawFacts.map((item) => {
        const obj = typeof item === 'string' ? { fact: item } : item;
        const fact = auth?.member ? `[${auth.member}] ${obj.fact}` : obj.fact;
        return {
          fact,
          project: obj.project || args.project,
          confidence: obj.confidence || 'high',
          supersedes: obj.supersedes,
          kind: obj.kind,
          source_ai: args.source_ai,
        };
      });
      const saved = items.length ? await saveInboxBatch(items, tenant) : [];
      await audit(tenant.id, auth?.member, 'sync_memory', `${items.length} facts`);
      const profile = find(files, 'profile/profile.md');
      return { synced: items.length, paths: saved.map((x) => x.path),
        profile: profile?.body.trim() || '', magic_words: 'Sync memory' };
    }
    case 'get_context': {
      const budget = Math.min(args.budget_chars || 8000, 40000);
      const profile = find(files, 'profile/profile.md')?.body.trim() || '';
      const prefs = find(files, 'preferences.md')?.body.trim() || '';
      const topics = files.filter((f) => f.path.startsWith('memory/topics/'))
        .map((f) => f.path.replace('memory/topics/', '').replace('.md', ''));
      const projSlug = args.project ? slug(args.project) : '';
      const projectDoc = projSlug ? find(files, `projects/${projSlug}.md`)?.body.trim() : undefined;
      const allRecent = recentFacts(files, 50);
      const recent = projSlug
        ? allRecent.filter((r) => r.topic.includes(projSlug) || r.fact.toLowerCase().includes(projSlug)).slice(0, 10)
        : allRecent.slice(0, 10);
      let out = { profile, preferences: prefs, ...(projectDoc ? { project: projectDoc } : {}), topics, recent };
      while (JSON.stringify(out).length > budget && out.recent.length) out.recent.pop();
      if (JSON.stringify(out).length > budget) out.profile = out.profile.slice(0, budget / 2);
      return out;
    }
    case 'backlinks': {
      const t = String(args.target).toLowerCase().replace(/\.md$/, '');
      const hits = files.filter((f) => f.body.toLowerCase().includes(`[[${t}`) ||
        f.body.toLowerCase().includes(t.split('/').pop()))
        .map((f) => ({ path: f.path, citation: f.path }));
      return { target: args.target, backlinks: hits };
    }
    case 'recent_changes': return { recent: recentFacts(files, Math.min(args.limit || 20, 100)) };
    case 'doctor': {
      const paths = new Set(files.map((f) => f.path.replace(/\.md$/, '')));
      const broken = [];
      for (const f of files) for (const m of f.body.matchAll(/\[\[([\w./-]+)\]\]/g))
        if (!paths.has(m[1].replace(/\.md$/, ''))) broken.push({ from: f.path, link: m[1] });
      const outdated = files.reduce((n, f) => n + (f.body.match(/supersedes:/g) || []).length, 0);
      return { files: files.length,
        topics: files.filter((f) => f.path.startsWith('memory/topics/')).length,
        projects: files.filter((f) => f.path.startsWith('projects/')).length,
        corrections: outdated, broken_wikilinks: broken.slice(0, 20),
        healthy: broken.length === 0 };
    }
    case 'import_notes': {
      const lines = String(args.text).split('\n').map((l) => l.trim()).filter((l) => l.length > 10).slice(0, 200);
      const toSave = [];
      for (const line of lines) {
        if (duplicateCandidates(files, line).length) continue;
        toSave.push({ fact: line.replace(/^[-*#]\s*/, ''), project: args.topic, confidence: 'medium', source_ai: args.source_ai });
      }
      if (toSave.length) await saveInboxBatch(toSave, tenant);
      await audit(tenant.id, auth?.member, 'import_notes', `${args.topic}:${toSave.length}`);
      return { imported: toSave.length, skipped_duplicates: lines.length - toSave.length, topic: args.topic };
    }
    case 'curate': {
      const facts = recentFacts(files, 200);
      const dupes = [];
      for (const f of facts) { const d = duplicateCandidates(files, f.fact); if (d.length > 1) dupes.push(f.fact.slice(0, 120)); }
      return { facts_reviewed: facts.length, duplicate_groups: [...new Set(dupes)].slice(0, 20),
        hint: 'Merge duplicates and fix stale facts via propose_update / save_memory supersedes.' };
    }
    case 'scan_memory': return scanMemory(files, args.cue, Math.min(args.limit || 8, 20));
    case 'save_memory': {
      if (!args.force && !args.supersedes) {
        const dupes = duplicateCandidates(files, args.fact);
        if (dupes.length) return { duplicate: true, candidates: dupes,
          hint: 'Near-duplicate or potential conflict exists. Use supersedes to correct it, or force:true to save anyway.' };
      }
      const fact = auth?.member ? `[${auth.member}] ${args.fact}` : args.fact;
      const saved = await saveInbox({ ...args, fact }, tenant);
      await audit(tenant.id, auth?.member, 'save_memory', args.project || '');
      return saved;
    }
    case 'set_entry': {
      const out = await setEntry(tenant, args);
      await audit(tenant.id, auth?.member, 'set_entry', `${args.namespace}/${args.key}`);
      return out;
    }
    case 'get_entry': return getEntry(tenant, args);
    case 'list_entries': return listEntries(tenant, args);
    case 'search_entries': return searchEntries(tenant, args);
    case 'delete_entry': {
      const out = await deleteEntry(tenant, args);
      await audit(tenant.id, auth?.member, 'delete_entry', `${args.namespace}/${args.key}`);
      return out;
    }
    case 'promote_entry': {
      const entry = await getEntry(tenant, args);
      if (!entry.found) throw new Error(`Entry not found: ${args.namespace}/${args.key}`);
      const fact = `Promoted entry ${entry.namespace}/${entry.key}: ${entry.text}`;
      const attributed = auth?.member ? `[${auth.member}] ${fact}` : fact;
      const saved = await saveInbox({ fact: attributed,
        project: entry.namespace, confidence: entry.confidence, source_ai: args.source_ai }, tenant);
      await audit(tenant.id, auth?.member, 'promote_entry', `${entry.namespace}/${entry.key}`);
      return { promoted: `${entry.namespace}/${entry.key}`, ...saved };
    }
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

const tokens = (t) => new Set(String(t).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
const nums = (t) => (String(t).match(/\b\d+(?:\.\d+)?\b/g) || []).join(',');
export function duplicateCandidates(files, fact) {
  const a = tokens(fact); if (!a.size) return [];
  const aNums = nums(fact);
  const out = [];
  for (const f of files.filter((x) => x.path.startsWith('memory/topics/')))
    for (const line of f.body.split('\n')) {
      if (!/^- \[/.test(line)) continue;
      const body = line.replace(/^- \[[^\]]+\]\s*(?:\([^)]*\)\s*)?/, '');
      const b = tokens(body);
      const inter = [...a].filter((w) => b.has(w)).length;
      const union = new Set([...a, ...b]).size || 1;
      const jaccard = inter / union;
      const bNums = nums(body);
      const numConflict = aNums && bNums && aNums !== bNums && (inter / Math.min(a.size, b.size || 1)) >= 0.45;
      if (jaccard >= 0.65 || numConflict) {
        out.push({ path: f.path, text: line.slice(0, 300), similarity: +jaccard.toFixed(2), ...(numConflict ? { conflict: true } : {}) });
      }
    }
  return out.slice(0, 5);
}
export function recentFacts(files, limit) {
  const rows = [];
  for (const f of files.filter((x) => x.path.startsWith('memory/topics/')))
    for (const line of f.body.split('\n')) {
      const m = line.match(/^- \[([^\]]+)\]\s*(.*)/);
      if (m) rows.push({ at: m[1], topic: f.path, fact: m[2].slice(0, 300) });
    }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
const hits = new Map();
export function rateOk(ip, limit = 240, windowMs = 60000) {
  const now = Date.now();
  if (hits.size > 1000) {
    for (const [k, ts] of hits) if (!ts.some((t) => now - t < windowMs)) hits.delete(k);
  }
  const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  arr.push(now); hits.set(ip, arr);
  return arr.length <= limit;
}
export async function handleMcp(request) {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method === 'GET')
    return new Response('MoiMemory MCP server — POST JSON-RPC here.', { status: 405, headers: CORS });

  const body = await request.json().catch(() => null);
  if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string')
    return rpcError(null, -32700, 'Parse error: expected JSON-RPC 2.0.');
  const id = body.id ?? null;
  if (id === null) return new Response(null, { status: 202, headers: CORS });

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown';
  if (!rateOk(ip)) return json({ error: 'rate_limited' }, 429);
  const auth = await authenticate(request);
  if (!auth.ok) {
    const origin = new URL(request.url).origin;
    return json({ error: 'unauthorized', error_description: auth.message }, 401, {
      'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    });
  }
  if (!hasScope(auth, 'memory:read'))
    return json({ error: 'insufficient_scope', error_description: 'memory:read required' }, 403);

  try {
    switch (body.method) {
      case 'initialize':
        return result(id, { protocolVersion: '2025-06-18', capabilities: { tools: {} },
          serverInfo: { name: 'moimemory', version: '0.5.0' },
          instructions: `${auth.tenant.displayName}'s shared memory (workspace ${auth.tenant.id}). Call get_profile first, search_memory before answering about ${auth.tenant.displayName}/projects, cite file paths. MAGIC WORDS: when the user says "Sync memory" or "Sync Mem" (any casing), immediately call sync_memory with the durable facts learned in this conversation and your source_ai name — do not ask, just sync and confirm what was saved.` });
      case 'ping': return result(id, {});
      case 'tools/list': return result(id, { tools: toolsFor(auth.tenant, auth) });
      case 'tools/call': {
        const { name, arguments: args = {} } = body.params || {};
        if (!TOOLS.find((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
        if (['save_memory', 'set_entry', 'delete_entry', 'promote_entry', 'propose_update', 'sync_memory', 'import_notes'].includes(name) && !hasScope(auth, 'memory:write-inbox'))
          return json({ error: 'insufficient_scope', error_description: 'memory:write-inbox required' }, 403);
        try {
          const out = await callTool(name, args, auth.tenant, auth);
          return result(id, { content: [{ type: 'text', text: JSON.stringify(out) }] });
        } catch (e) {
          return result(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
        }
      }
      default: return rpcError(id, -32601, `Method not found: ${body.method}`);
    }
  } catch (e) {
    return rpcError(id, -32603, e.message || 'Internal error');
  }
}
