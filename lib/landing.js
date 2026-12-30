// Landing / connect page at gateway root.
import { githubLoginConfigured } from './github-login.js';
import { sessionLogin } from './dashboard.js';
import { layout, esc, copyBox } from './ui.js';

export function landing(req) {
  const origin = new URL(req.url).origin;
  const mcp = `${origin}/mcp`;
  const user = sessionLogin(req);
  const ghConfigured = githubLoginConfigured();

  const cta = user
    ? `<p><a class="btn" href="/dashboard">Open my dashboard →</a></p>
       <p class="muted">Signed in as <b>@${esc(user)}</b>. Manage your workspace, teams, and AI connections.</p>`
    : ghConfigured
      ? `<p><a class="btn" href="/api/auth/github">Get started with GitHub</a></p>
         <p class="muted">Creates one private <code>moimemory</code> repo in your GitHub account, seeded with starter Markdown files. You own it and can revoke access anytime.</p>`
      : `<p class="muted">GitHub sign-in coming soon. Self-host: see the open-source gateway.</p>`;

  const cursorSnippet = JSON.stringify({
    mcpServers: { moimemory: { url: mcp, headers: { Authorization: 'Bearer <YOUR_TOKEN>' } } },
  }, null, 2);
  const claudeCodeCmd = `claude mcp add --transport http moimemory ${mcp} --header "Authorization: Bearer <YOUR_TOKEN>"`;
  const customInstructions = 'Before answering about me or my projects, use MoiMemory: call get_profile first, search_memory for specifics, and cite file paths. Save durable facts with save_memory and expiring state with set_entry (TTL required).';

  const body = `
<h1>One shared memory for all your AIs</h1>
<p>Claude, ChatGPT, Gemini, Grok, Cursor, Copilot and Codex read and write the same memory library — every AI starts where another left off.</p>
${cta}

<div class="grid">
  <div class="card"><strong>Git + Markdown</strong><p class="muted">Curated truth in your private repo — human-readable, versioned, and exportable anytime.</p></div>
  <div class="card"><strong>Timed entries</strong><p class="muted">Expiring state with TTLs. Stale facts are flagged explicitly, never silently wrong.</p></div>
  <div class="card"><strong>Private by design</strong><p class="muted"><code>private/</code> files never leave the gateway, and a secret scrubber blocks credentials on writes.</p></div>
</div>

<div class="card">
  <strong>What lives in your repo</strong>
  <pre>moimemory/
├── profile/profile.md   # Who you are, role, goals
├── preferences.md       # Communication &amp; coding rules
├── projects/            # One Markdown file per project
├── skills/              # Reusable playbooks (SKILL.md)
├── memory/topics/       # Topic-specific logs saved by AIs
└── AGENTS.md            # Rules every connected AI follows</pre>
</div>

<h2>How it works</h2>
<div class="grid">
  <div class="card"><strong>1. Sign in with GitHub</strong><p class="muted">We create a private <code>moimemory</code> repo in <em>your</em> account, seeded with profile, preferences, projects and rules. No new password, revoke anytime.</p></div>
  <div class="card"><strong>2. Connect every AI</strong><p class="muted">One MCP URL for Claude, ChatGPT, Gemini, Grok, Perplexity, Cursor, Copilot and Codex. OAuth for web AIs, tokens for coding agents.</p></div>
  <div class="card"><strong>3. Say "Sync memory"</strong><p class="muted">Magic words: your AI saves the durable facts from the conversation — decisions, numbers, dates — into topic logs. The next AI recalls them, with citations.</p></div>
</div>

<h2>Memory like a brain, not a database</h2>
<p>Most memory tools store rows in someone else's Postgres. MoiMemory stores Markdown in your git repo — and recalls like a hippocampus: words are neurons, co-occurrence builds weighted synapses, and <code>scan_memory</code> spreads activation so related facts surface even without keyword overlap. Recent facts fire stronger; old ones decay. Corrections supersede outdated facts explicitly — search demotes the old, boosts the new, and flags both.</p>
<p class="muted">This is the pattern Andrej Karpathy describes in <a href="https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f">llm-wiki</a> — a persistent, compounding Markdown knowledge base maintained by LLMs — hosted, multi-AI, and team-ready.</p>
<p><a href="/graph">See your memory map →</a> · <a href="/evals">Honest evals, run live →</a></p>

<h2>25 tools your AIs get</h2>
<div class="grid">
  <div class="card"><strong>Recall</strong><p class="muted"><code>get_context</code> one-call session context · <code>search_memory</code> cited chunks · <code>scan_memory</code> associative recall · <code>backlinks</code> · <code>recent_changes</code></p></div>
  <div class="card"><strong>Remember</strong><p class="muted"><code>sync_memory</code> magic-words save · <code>save_memory</code> with duplicate-check + supersedes · <code>import_notes</code> from Obsidian/exports · <code>propose_update</code> curated edits as pull requests</p></div>
  <div class="card"><strong>State &amp; teams</strong><p class="muted"><code>set_entry</code>/<code>get_entry</code> timed TTL state · team workspaces with roles, member tokens, attribution and audit · <code>doctor</code>/<code>curate</code> memory health</p></div>
</div>

<h2>Teams share one brain</h2>
<p>Create a team workspace from your <a href="/dashboard">dashboard</a>, invite members by GitHub login, and everyone's AI reads the same project memory — with reader/contributor/admin roles, per-member tokens, and an audit trail of who saved what. Shared context, shared skills, no more re-explaining the project to every AI.</p>

<h2>Your memory, your repo, your rules</h2>
<div class="grid">
  <div class="card"><strong>You own the data</strong><p class="muted">Plain Markdown in your GitHub. Export is <code>git clone</code>. Delete is delete. No lock-in, no training on your memory.</p></div>
  <div class="card"><strong>Private stays private</strong><p class="muted"><code>private/</code> is denied to every AI at the gateway. Secret scrubber blocks credentials on writes. Visibility is explicit, never assumed.</p></div>
  <div class="card"><strong>Open source core</strong><p class="muted">The gateway is MIT-licensed and self-hostable. Bring your own Supabase for timed entries, or use the hosted one.</p></div>
</div>

<h2>Explore</h2>
<p>
<a class="btn btn-secondary" href="/dashboard">Dashboard</a>
<a class="btn btn-secondary" href="/graph">Memory map</a>
<a class="btn btn-secondary" href="/evals">Evals</a>
<a class="btn btn-secondary" href="https://github.com/abhimanyud3dx/moimemory-core">GitHub — open source core</a>
</p>
<p class="muted">Free while in early access. Built in the open, evals published honestly — including where we lose.</p>

<h2>Connect your AI</h2>
<p class="muted">Use this single MCP URL across your AI tools (add <code>?workspace=&lt;team-id&gt;</code> for team workspaces):</p>
${copyBox('mcp-url', mcp, 'Copy URL')}

<div class="card" data-tabs>
  <div class="tabs" role="tablist" aria-label="AI clients">
    <button type="button" class="tab active" data-target="claude">Claude</button>
    <button type="button" class="tab" data-target="chatgpt">ChatGPT</button>
    <button type="button" class="tab" data-target="cursor">Cursor / Claude Code</button>
    <button type="button" class="tab" data-target="gemini">Gemini / Grok</button>
  </div>
  <div class="tab-panel active" data-panel="claude">
    <p>In Claude (web or Desktop): <b>Settings → Connectors → Add custom connector</b> → paste your MCP URL → sign in with GitHub.</p>
  </div>
  <div class="tab-panel" data-panel="chatgpt">
    <p>In ChatGPT (Developer mode): <b>Settings → Apps → Add custom MCP server</b> → paste your MCP URL → sign in with GitHub OAuth.</p>
  </div>
  <div class="tab-panel" data-panel="cursor">
    <p><b>Cursor</b> (<code>~/.cursor/mcp.json</code>):</p>
    <pre id="cursor-cfg">${esc(cursorSnippet)}</pre>
    <p><button type="button" class="btn btn-sm btn-secondary copy-btn" data-copy="cursor-cfg">Copy Cursor config</button></p>
    <p><b>Claude Code</b>:</p>
    ${copyBox('claude-code-cmd', claudeCodeCmd, 'Copy command')}
  </div>
  <div class="tab-panel" data-panel="gemini">
    <p>Add a custom MCP connector with your MCP URL above and authenticate with GitHub OAuth.</p>
  </div>
</div>

<div class="card">
  <strong>Recommended custom instructions</strong>
  <p class="muted">Paste this into each AI’s custom instructions so it checks your memory automatically:</p>
  <pre id="custom-instr">${esc(customInstructions)}</pre>
  <button type="button" class="btn btn-sm btn-secondary copy-btn" data-copy="custom-instr">Copy instructions</button>
</div>`;

  return layout({ title: 'MoiMemory — one shared memory for all your AIs', body, user });
}
