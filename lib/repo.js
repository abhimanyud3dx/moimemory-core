// Repo layer: git is truth. Reads Markdown from GitHub API (prod) or
// a local directory (dev/tests, MOI_LOCAL_DIR). Excludes gateway/ code.
// Visibility frontmatter gates reads: only `all-ais` (or unset) is
// served in Phase 1; `work-only`/`private` never leave the gateway.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { defaultTenant } from './tenants.js';
// Per-tenant cache: one tenant's files must never serve another.
const caches = new Map();

export function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: text.slice(m[0].length) };
}
const VISIBLE_DIRS = ['profile/', 'projects/', 'skills/', 'decisions/', 'memory/inbox/', 'memory/topics/'];
const VISIBLE_FILES = ['preferences.md', 'README.md', 'AGENTS.md'];
export const isVisible = (meta, path = '') => {
  if (path.startsWith('private/') || path.includes('/private/')) return false;
  if (meta.visibility) return meta.visibility === 'all-ais';
  // Missing visibility = hidden, except known curated locations.
  return VISIBLE_FILES.includes(path) || VISIBLE_DIRS.some((d) => path.startsWith(d));
};

async function localFiles(dir) {
  const out = [];
  async function walk(d) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'gateway' || e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith('.md')) out.push({ path: relative(dir, p), text: await readFile(p, 'utf8') });
    }
  }
  await walk(dir);
  return out;
}

// Registry tenant token can go stale (app swapped/revoked) or fail to
// decrypt after secret rotation. For the gateway owner's own GitHub
// account only, prefer the tenant token when valid and fall back to
// MOI_GITHUB_TOKEN if missing or rejected with 401/403.
const ownerFallbackToken = (tenant) =>
  tenant.githubOwner?.toLowerCase() === (process.env.MOI_GITHUB_OWNER || '').toLowerCase()
    ? (process.env.MOI_GITHUB_TOKEN || '') : '';
const ghHeaders = (token) => ({
  Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moimemory-gateway',
});
async function ghFetch(tenant, url, init = {}) {
  const fallback = ownerFallbackToken(tenant);
  const primary = tenant.githubToken || fallback;
  if (!primary) return null;
  const res = await fetch(url, { ...init, headers: ghHeaders(primary) });
  if ((res.status === 401 || res.status === 403) && fallback && fallback !== primary)
    return fetch(url, { ...init, headers: ghHeaders(fallback) });
  return res;
}

async function githubFiles(tenant) {
  const treeRes = await ghFetch(tenant, `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}/git/trees/${tenant.githubBranch}?recursive=1`);
  if (!treeRes) throw new Error(`GitHub token not set for workspace ${tenant.id} (fine-grained, that repo only, Contents read/write).`);
  if (!treeRes.ok) throw new Error(`GitHub tree read failed: ${treeRes.status} for workspace ${tenant.id} (${tenant.githubOwner}/${tenant.githubRepo}) — tenant GitHub token stale/revoked; sign in with GitHub again to refresh it.`);
  const tree = (await treeRes.json()).tree || [];
  const md = tree.filter((t) => t.type === 'blob' && t.path.endsWith('.md') && !t.path.startsWith('gateway/'));
  return Promise.all(md.map(async (t) => {
    const r = await ghFetch(tenant, `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}/git/blobs/${t.sha}`);
    if (!r.ok) throw new Error(`GitHub blob read failed for ${t.path}: ${r.status}`);
    const blob = await r.json();
    return { path: t.path, text: Buffer.from(blob.content, 'base64').toString('utf8') };
  }));
}

/** All visible memory files for one tenant: [{ path, meta, body }] (60s cache per tenant). */
export async function loadMemory(tenant = defaultTenant()) {
  const hit = caches.get(tenant.id);
  if (hit && Date.now() - hit.at < 60_000 && !tenant.localDir) return hit.files;
  const raw = tenant.localDir ? await localFiles(tenant.localDir) : await githubFiles(tenant);
  const files = raw.map((f) => ({ path: f.path, ...parseFrontmatter(f.text) }))
                   .filter((f) => isVisible(f.meta, f.path));
  caches.set(tenant.id, { at: Date.now(), files });
  return files;
}

// --- Bidirectional write: append-only inbox -------------------------------
const SECRET_PATTERNS = [
  /\bmoi_[a-f0-9]{16,}/i, /\bcct_[a-f0-9]{16,}/i, /\bghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bAKIA[A-Z0-9]{16}\b/,
  /(password|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
export function scrubCheck(text) {
  for (const re of SECRET_PATTERNS)
    if (re.test(text)) throw new Error('Refused: memory looks like it contains a secret/token. Never save credentials.');
}
const slugify = (s) => String(s || 'ai').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'ai';

const VALID_KINDS = new Set(['fact', 'decision', 'preference', 'goal']);
const formatEntry = ({ fact, confidence, source_ai, supersedes, kind }) => {
  const source = slugify(source_ai);
  const k = VALID_KINDS.has(kind) ? `, kind: ${kind}` : '';
  const sup = supersedes ? ` supersedes: "${String(supersedes).replace(/"/g, "'").slice(0, 200)}"` : '';
  return `\n- [${new Date().toISOString()}] (${confidence || 'medium'}, via ${source}${k}) ${fact.trim()}${sup}\n`;
};

async function appendTopicBatch(topic, items, tenant) {
  const path = `memory/topics/${topic}.md`;
  const header = `---\nvisibility: all-ais\ntopic: ${topic}\n---\n\n# Topic log — ${topic}\n`;
  const entries = items.map(formatEntry).join('');
  const sources = [...new Set(items.map((i) => slugify(i.source_ai)))].join(',');

  if (tenant.localDir) {
    const { mkdir, appendFile, access } = await import('node:fs/promises');
    const full = join(tenant.localDir, path);
    await mkdir(join(tenant.localDir, 'memory/topics'), { recursive: true });
    const exists = await access(full).then(() => true).catch(() => false);
    await appendFile(full, (exists ? '' : header) + entries);
    return { path, committed: false, local: true, count: items.length };
  }

  const api = `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}/contents/${path}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let existing = '', sha;
    const get = await ghFetch(tenant, `${api}?ref=${tenant.githubBranch}`);
    if (!get) throw new Error(`GitHub token not set for workspace ${tenant.id} (needs Contents read/write for save_memory).`);
    if (get.ok) { const d = await get.json(); existing = Buffer.from(d.content, 'base64').toString('utf8'); sha = d.sha; }
    else if (get.status !== 404) throw new Error(`GitHub inbox read failed: ${get.status}`);
    const content = (existing || header) + entries;
    const put = await ghFetch(tenant, api, { method: 'PUT',
      body: JSON.stringify({ message: `memory(topics): ${topic} append (${items.length}) via ${sources}`,
        content: Buffer.from(content).toString('base64'), branch: tenant.githubBranch, ...(sha ? { sha } : {}) }) });
    if (put.ok) {
      caches.delete(tenant.id);
      return { path, committed: true, count: items.length };
    }
    if (put.status === 409 && attempt < 2) continue;
    throw new Error(`GitHub inbox commit failed: ${put.status} ${(await put.text()).slice(0, 200)}`);
  }
}

/** Append a durable fact to memory/topics/<topic>.md and commit.
 *  Curated files are never touched. Returns { path, committed }. */
export async function saveInbox({ fact, project, confidence, source_ai, supersedes, kind }, tenant = defaultTenant()) {
  if (!fact?.trim() || fact.length > 4000) throw new Error('fact required (max 4000 chars).');
  scrubCheck(fact);
  const topic = slugify(project || 'general');
  const out = await appendTopicBatch(topic, [{ fact, confidence, source_ai, supersedes, kind }], tenant);
  return { path: out.path, committed: out.committed, ...(out.local ? { local: true } : {}) };
}

/** Batch-append facts grouped by topic (1 commit per topic, with 409 retry). */
export async function saveInboxBatch(items, tenant = defaultTenant()) {
  const byTopic = new Map();
  for (const item of items) {
    if (!item.fact?.trim() || item.fact.length > 4000) throw new Error('fact required (max 4000 chars).');
    scrubCheck(item.fact);
    const topic = slugify(item.project || 'general');
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic).push(item);
  }
  const results = [];
  for (const [topic, group] of byTopic) results.push(await appendTopicBatch(topic, group, tenant));
  return results;
}

/** Propose a curated-file edit as branch + PR for human review.
 *  Never writes curated files directly to the default branch. */
export async function proposeUpdate({ path, content, title, source_ai }, tenant = defaultTenant()) {
  if (!/^(profile|projects|skills|decisions)\/[\w./-]+\.md$|^preferences\.md$/.test(path || ''))
    throw new Error('path must be a curated .md under profile/, projects/, skills/, decisions/, or preferences.md');
  if (!content?.trim() || content.length > 100_000) throw new Error('content required (max 100k chars).');
  scrubCheck(content);
  const source = slugify(source_ai);
  if (tenant.localDir) {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const dir = join(tenant.localDir, 'memory/proposals');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${Date.now()}-${source}.md`);
    await writeFile(file, `# Proposal: ${title || path}\nTarget: ${path}\n\n${content}`);
    return { proposal: file, local: true };
  }
  const base = `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}`;
  const ref = await ghFetch(tenant, `${base}/git/ref/heads/${tenant.githubBranch}`);
  if (!ref?.ok) throw new Error(`GitHub branch read failed: ${ref?.status}`);
  const sha = (await ref.json()).object.sha;
  const branch = `moi/propose-${Date.now()}-${source}`;
  const mk = await ghFetch(tenant, `${base}/git/refs`, { method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }) });
  if (!mk.ok) throw new Error(`GitHub branch create failed: ${mk.status}`);
  const api = `${base}/contents/${path}`;
  let fileSha;
  const get = await ghFetch(tenant, `${api}?ref=${branch}`);
  if (get.ok) fileSha = (await get.json()).sha;
  const put = await ghFetch(tenant, api, { method: 'PUT',
    body: JSON.stringify({ message: `memory(propose): ${title || path} via ${source}`,
      content: Buffer.from(content).toString('base64'), branch, ...(fileSha ? { sha: fileSha } : {}) }) });
  if (!put.ok) throw new Error(`GitHub proposal commit failed: ${put.status} ${(await put.text()).slice(0, 200)}`);
  const pr = await ghFetch(tenant, `${base}/pulls`, { method: 'POST',
    body: JSON.stringify({ title: title || `MoiMemory proposal: ${path}`, head: branch,
      base: tenant.githubBranch,
      body: `Proposed by ${source} via MoiMemory propose_update.\nTarget: \`${path}\`\nReview and merge to curate.` }) });
  if (!pr.ok) throw new Error(`GitHub PR create failed: ${pr.status} ${(await pr.text()).slice(0, 200)}`);
  const prJson = await pr.json();
  return { branch, pr_url: prJson.html_url, pr_number: prJson.number, path };
}

/** List open curation PRs (moi/propose-*) for dashboard review. */
export async function listProposals(tenant) {
  if (!tenant?.githubOwner || !tenant?.githubRepo) return [];
  try {
    const res = await ghFetch(tenant, `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}/pulls?state=open&per_page=20`);
    if (!res?.ok) return [];
    const prs = await res.json();
    return (prs || []).filter((p) => p.head?.ref?.startsWith('moi/propose-'))
      .map((p) => ({ number: p.number, title: p.title, url: p.html_url, branch: p.head.ref, created_at: p.created_at }));
  } catch { return []; }
}

/** Merge or close a curation proposal PR from the dashboard. */
export async function actOnProposal(tenant, prNumber, action) {
  const num = Number(prNumber);
  if (!Number.isInteger(num) || num <= 0) throw new Error('Invalid proposal number.');
  const base = `https://api.github.com/repos/${tenant.githubOwner}/${tenant.githubRepo}/pulls/${num}`;
  if (action === 'merge') {
    const res = await ghFetch(tenant, `${base}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash' }) });
    if (!res?.ok) throw new Error(`Merge failed: ${res?.status}`);
    caches.delete(tenant.id);
    return { merged: true, number: num };
  }
  if (action === 'close') {
    const res = await ghFetch(tenant, base, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) });
    if (!res?.ok) throw new Error(`Close failed: ${res?.status}`);
    return { closed: true, number: num };
  }
  throw new Error('Unknown proposal action.');
}
