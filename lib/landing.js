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
