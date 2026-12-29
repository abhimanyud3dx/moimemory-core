// Logged-in dashboard: personal workspace, recent AI activity, teams, and session-backed actions.
// Session = signed cookie set after GitHub sign-in (action=dashboard).
import { verifySigned } from './auth.js';
import { membershipsOf, membersOf, teamWorkspaces, registryTenants, upsertWorkspace, upsertMember, audit, recentAudit, deleteMember, setMemberPatHash } from './registry.js';
import { randomBytes, createHash } from 'node:crypto';
import { ensureMemoryRepo } from './github-login.js';
import { listProposals, actOnProposal } from './repo.js';
import { TENANT_ID_RE, envTenants } from './tenants.js';
import { layout, esc, copyBox, table } from './ui.js';

export function sessionLogin(req) {
  const cookie = req.headers.get('cookie') || '';
  const m = cookie.match(/moi_session=([^;]+)/);
  if (!m) return null;
  const p = verifySigned(decodeURIComponent(m[1]));
  return p?.type === 'session' && p.exp > Date.now() ? p.login : null;
}

const redirectMsg = (origin, key, value) => Response.redirect(
  `${origin}/dashboard?${key}=${encodeURIComponent(value)}`, 303);

async function handlePost(req, login, origin) {
  try { return await handlePostInner(req, login, origin); }
  catch (e) {
    console.error('dashboard action failed:', e.message);
    const hint = /moi_workspaces|moi_members|moi_audit/.test(e.message)
      ? 'Team tables missing — run gateway/supabase/moi_teams.sql in Supabase SQL Editor.'
      : e.message;
    return redirectMsg(origin, 'err', hint);
  }
}
async function handlePostInner(req, login, origin) {
  const form = new URLSearchParams(await req.text());
  const action = form.get('action');

  if (action === 'logout') {
    return new Response(null, { status: 303, headers: {
      Location: `${origin}/`,
      'Set-Cookie': 'moi_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    } });
  }

  if (action === 'create_team') {
    const id = String(form.get('team_id') || '').trim().toLowerCase();
    const displayName = String(form.get('team_name') || '').trim() || id;
    if (!TENANT_ID_RE.test(id))
      return redirectMsg(origin, 'err', 'Team ID must be 2–32 lowercase letters, numbers, or hyphens (start with letter/number).');
    const [reg, teams] = await Promise.all([registryTenants(), teamWorkspaces()]);
    const taken = envTenants().some((t) => t.id === id) ||
      reg.some((t) => t.id === id && t.githubOwner?.toLowerCase() !== login.toLowerCase()) ||
      teams.some((t) => t.id === id);
    if (taken) return redirectMsg(origin, 'err', `Workspace "${id}" is already taken.`);
    const myTenant = reg.find((t) => t.githubOwner?.toLowerCase() === login.toLowerCase());
    if (!myTenant?.githubToken) {
      const gh = new URL(`${origin}/api/auth/github`);
      gh.searchParams.set('action', 'create_team');
      gh.searchParams.set('team_id', id);
      gh.searchParams.set('team_name', displayName);
      return Response.redirect(gh.toString(), 303);
    }
    let repo;
    try {
      repo = await ensureMemoryRepo(myTenant.githubToken, login, `moimemory-${id}`);
    } catch (e) {
      if (!/401|Bad credentials/.test(e.message)) throw e;
      // Stored GitHub token stale (rotation/revoke) — re-auth via GitHub.
      const gh = new URL(`${origin}/api/auth/github`);
      gh.searchParams.set('action', 'create_team');
      gh.searchParams.set('team_id', id);
      gh.searchParams.set('team_name', displayName);
      return Response.redirect(gh.toString(), 303);
    }
    await upsertWorkspace({ id, displayName, githubOwner: login, githubRepo: repo, githubToken: myTenant.githubToken });
    await upsertMember({ workspaceId: id, login, role: 'admin', invitedBy: login });
    await audit(id, login, 'create_team', repo);
    return redirectMsg(origin, 'msg', `Team workspace "${id}" created (${login}/${repo}).`);
  }

  if (action === 'invite_member') {
    const wsId = String(form.get('workspace') || '').trim().toLowerCase();
    const invitee = String(form.get('invitee') || '').trim().replace(/^@/, '');
    const role = ['admin', 'contributor', 'reader'].includes(form.get('role')) ? form.get('role') : 'contributor';
    if (!wsId || !invitee) return redirectMsg(origin, 'err', 'Workspace and GitHub username are required.');
    const mine = await membershipsOf(login);
    const m = mine.find((r) => r.workspace_id === wsId);
    if (!m || m.role !== 'admin') return redirectMsg(origin, 'err', `You are not an admin of "${wsId}".`);
    await upsertMember({ workspaceId: wsId, login: invitee, role, invitedBy: login });
    await audit(wsId, login, 'invite_member', `${invitee}:${role}`);
    return redirectMsg(origin, 'msg', `Invited @${invitee} as ${role} in "${wsId}".`);
  }

  if (['remove_member', 'change_role', 'member_pat', 'revoke_pat'].includes(action)) {
    const wsId = String(form.get('workspace') || '').trim().toLowerCase();
    const target = String(form.get('target') || login).trim().replace(/^@/, '').toLowerCase();
    const mine = await membershipsOf(login);
    const me = mine.find((r) => r.workspace_id === wsId);
    if (!me) return redirectMsg(origin, 'err', `Not a member of "${wsId}".`);
    if (action === 'member_pat' && target === login.toLowerCase()) {
      const pat = 'moi_' + randomBytes(24).toString('hex');
      await setMemberPatHash(wsId, login, createHash('sha256').update(pat).digest('hex'));
      await audit(wsId, login, 'member_pat', 'generated');
      return layout({ title: 'Member token', user: login, body:
        `<h1>Your member token — ${esc(wsId)}</h1>
         <p>Copy now, shown once. Use as Bearer token in Cursor/Copilot/Codex MCP config with URL <code>${origin}/mcp?workspace=${esc(wsId)}</code>.</p>
         ${copyBox('member-pat', pat, 'Copy token')}
         <p><a href="/dashboard">← Dashboard</a></p>` });
    }
    if (me.role !== 'admin') return redirectMsg(origin, 'err', 'Admin only.');
    if (action === 'remove_member') {
      if (target === login.toLowerCase()) return redirectMsg(origin, 'err', 'Cannot remove yourself.');
      await deleteMember(wsId, target);
      await audit(wsId, login, 'remove_member', target);
      return redirectMsg(origin, 'msg', `Removed @${target} from "${wsId}". Access revoked immediately.`);
    }
    if (action === 'change_role') {
      const role = ['admin', 'contributor', 'reader'].includes(form.get('role')) ? form.get('role') : 'contributor';
      await upsertMember({ workspaceId: wsId, login: target, role, invitedBy: login });
      await audit(wsId, login, 'change_role', `${target}:${role}`);
      return redirectMsg(origin, 'msg', `@${target} is now ${role} in "${wsId}".`);
    }
    if (action === 'revoke_pat') {
      await setMemberPatHash(wsId, target, null);
      await audit(wsId, login, 'revoke_pat', target);
      return redirectMsg(origin, 'msg', `Token revoked for @${target}.`);
    }
  }
  if (action === 'merge_proposal' || action === 'close_proposal') {
    const reg = await registryTenants();
    const myTenant = reg.find((t) => t.githubOwner?.toLowerCase() === login.toLowerCase());
    if (!myTenant) return redirectMsg(origin, 'err', 'Personal workspace not found.');
    const num = form.get('pr_number');
    const act = action === 'merge_proposal' ? 'merge' : 'close';
    await actOnProposal(myTenant, num, act);
    await audit(myTenant.id, login, action, `PR #${num}`);
    return redirectMsg(origin, 'msg', `Proposal #${num} ${act === 'merge' ? 'merged' : 'closed'}.`);
  }
  return redirectMsg(origin, 'err', 'Unknown action.');
}

export async function dashboard(req) {
  const url = new URL(req.url);
  const origin = url.origin;
  const login = sessionLogin(req);
  if (!login) return Response.redirect(
    new URL('/api/auth/github?action=dashboard', req.url).toString(), 302);

  if (req.method === 'POST') return handlePost(req, login, origin);

  const [mine, teams, personal] = await Promise.all([
    membershipsOf(login), teamWorkspaces(), registryTenants()]);
  const myTenant = personal.find((t) => t.githubOwner?.toLowerCase() === login.toLowerCase());
  const [teamRows, auditRows, proposals] = await Promise.all([
    Promise.all(mine.map(async (m) => ({
      ws: teams.find((t) => t.id === m.workspace_id),
      role: m.role,
      members: await membersOf(m.workspace_id),
    }))),
    recentAudit([myTenant?.id, ...mine.map((m) => m.workspace_id)], 10),
    listProposals(myTenant),
  ]);

  const msg = url.searchParams.get('msg');
  const err = url.searchParams.get('err');
  const flash = (msg ? `<div class="alert alert-ok" role="status">${esc(msg)}</div>` : '') +
    (err ? `<div class="alert alert-err" role="alert">${esc(err)}</div>` : '');

  const repoLink = (owner, repo) => owner && repo
    ? `<a href="https://github.com/${esc(owner)}/${esc(repo)}" target="_blank" rel="noopener"><code>${esc(owner)}/${esc(repo)}</code></a>`
    : '<span class="muted">—</span>';

  const personalSection = myTenant
    ? table(['Workspace', 'GitHub Repo', 'Plan'],
        [[`<code>${esc(myTenant.id)}</code>`, repoLink(myTenant.githubOwner, myTenant.githubRepo), `<span class="badge">${esc(myTenant.plan || 'personal')}</span>`]])
    : `<div class="card"><p>Your personal <code>moimemory</code> repository isn’t provisioned yet.</p>
       <a class="btn" href="/api/auth/github">Create my personal workspace</a></div>`;

  const proposalsSection = myTenant
    ? table(['PR', 'Proposal', 'Created', 'Actions'],
        proposals.map((p) => [
          `<a href="${esc(p.url)}" target="_blank" rel="noopener">#${esc(p.number)}</a>`,
          esc(p.title),
          esc((p.created_at || '').slice(0, 10)),
          `<form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="merge_proposal"><input type="hidden" name="pr_number" value="${esc(p.number)}"><button class="btn btn-sm">Merge</button></form> ` +
          `<form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="close_proposal"><input type="hidden" name="pr_number" value="${esc(p.number)}"><button class="btn btn-sm btn-secondary">Close</button></form>`,
        ]),
        'No pending AI curation proposals.')
    : '';

  const adminTeams = teamRows.filter((r) => r.role === 'admin' && r.ws);
  const inviteSection = adminTeams.length
    ? `<div class="card"><h3>Invite a team member</h3>
<form method="POST" action="/dashboard" class="form-grid">
  <input type="hidden" name="action" value="invite_member">
  <label class="field">Team workspace
    <select name="workspace" required>${adminTeams.map(({ ws }) => `<option value="${esc(ws.id)}">${esc(ws.displayName)} (${esc(ws.id)})</option>`).join('')}</select>
  </label>
  <label class="field">GitHub username
    <input name="invitee" placeholder="octocat" required>
  </label>
  <label class="field">Role
    <select name="role"><option value="contributor">contributor (read + inbox)</option><option value="reader">reader (read only)</option><option value="admin">admin</option></select>
  </label>
  <div><button type="submit" class="btn">Invite member</button></div>
</form></div>`
    : `<p class="muted">Create a team below to invite collaborators with role-based access.</p>`;

  const body = `${flash}
<h1>Workspace dashboard</h1>
<p class="muted">Connect any AI to your personal MCP URL below, or use a team’s URL to share context with teammates.</p>
${copyBox('dash-mcp-url', `${origin}/mcp`, 'Copy MCP URL')}

<h2>My personal workspace</h2>
${personalSection}
${myTenant ? `<h2>Pending curation proposals</h2>\n${proposalsSection}` : ''}

<h2>Recent AI activity</h2>
${table(['When', 'Workspace', 'Who', 'Action', 'Detail'],
  auditRows.map((a) => [
    esc((a.created_at || '').slice(0, 16).replace('T', ' ')),
    `<code>${esc(a.workspace_id)}</code>`,
    a.github_login ? `@${esc(a.github_login)}` : '<span class="muted">owner</span>',
    `<span class="badge badge-muted">${esc(a.action)}</span>`,
    esc(a.detail || '—'),
  ]),
  'No AI activity logged yet.')}

<h2>My teams</h2>
${table(['Workspace', 'Name', 'GitHub Repo', 'My role', 'Members', 'Team MCP URL'],
  teamRows.map(({ ws, role, members }, i) => [
    `<code>${esc(ws?.id)}</code>`,
    esc(ws?.displayName),
    repoLink(ws?.githubOwner, ws?.githubRepo),
    `<span class="badge">${esc(role)}</span>`,
    String(members.length),
    ws?.id ? copyBox(`team-url-${i}`, `${origin}/mcp?workspace=${ws.id}`, 'Copy') : '—',
  ]),
  'No team workspaces yet.')}

${teamRows.map(({ ws, role, members }) => `<h3>Members — ${esc(ws?.id)}</h3>
${table(['GitHub login', 'Role', 'Invited by', 'Since', 'Actions'],
  members.map((m) => [`@${esc(m.github_login)}`, `<span class="badge badge-muted">${esc(m.role)}</span>`,
    m.invited_by ? `@${esc(m.invited_by)}` : '—', esc((m.created_at || '').slice(0, 10)),
    (m.github_login === login.toLowerCase()
      ? `<form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="member_pat"><input type="hidden" name="workspace" value="${esc(ws?.id)}"><button class="btn btn-sm btn-secondary">Generate my token</button></form>`
      : role === 'admin'
      ? `<form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="change_role"><input type="hidden" name="workspace" value="${esc(ws?.id)}"><input type="hidden" name="target" value="${esc(m.github_login)}"><select name="role" style="width:auto"><option>contributor</option><option>reader</option><option>admin</option></select> <button class="btn btn-sm btn-secondary">Set role</button></form>
         <form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="revoke_pat"><input type="hidden" name="workspace" value="${esc(ws?.id)}"><input type="hidden" name="target" value="${esc(m.github_login)}"><button class="btn btn-sm btn-secondary">Revoke token</button></form>
         <form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="remove_member"><input type="hidden" name="workspace" value="${esc(ws?.id)}"><input type="hidden" name="target" value="${esc(m.github_login)}"><button class="btn btn-sm btn-secondary">Remove</button></form>`
      : '—')]))}`).join('')}

<h2>Manage teams</h2>
${inviteSection}
<div class="card"><h3>Create a team workspace</h3>
<form method="POST" action="/dashboard" class="form-grid">
  <input type="hidden" name="action" value="create_team">
  <label class="field">Team ID (slug)
    <input name="team_id" placeholder="acme-eng" required pattern="[a-z0-9][a-z0-9-]{1,31}">
  </label>
  <label class="field">Display name
    <input name="team_name" placeholder="Acme Engineering">
  </label>
  <div><button type="submit" class="btn">Create team</button></div>
</form></div>`;

  return layout({ title: `MoiMemory dashboard — @${login}`, body, user: login });
}
