// Shared HTML layout, design tokens, escaping, and progressive-enhancement helpers.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const copyBox = (id, text, label = 'Copy') =>
  `<div class="copy-row"><code id="${esc(id)}">${esc(text)}</code>` +
  `<button type="button" class="btn btn-sm btn-secondary copy-btn" data-copy="${esc(id)}">${esc(label)}</button></div>`;

export const table = (head, rows, empty = 'None yet') =>
  `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
  (rows.length
    ? rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${head.length}" class="muted">${esc(empty)}</td></tr>`) +
  `</tbody></table></div>`;

export function layout({ title, body, user = null, maxWidth = 860 }) {
  const nav = user
    ? `<a href="/dashboard">Dashboard</a><span class="nav-user">@${esc(user)}</span>` +
      `<form method="POST" action="/dashboard" class="inline-form"><input type="hidden" name="action" value="logout">` +
      `<button type="submit" class="btn btn-sm btn-secondary">Sign out</button></form>`
    : `<a href="/dashboard" class="btn btn-sm btn-secondary">Dashboard</a>`;
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root{--bg:#fafafa;--surface:#fff;--border:#e5e7eb;--text:#111827;--muted:#6b7280;--accent:#111827;--accent-fg:#fff;--ok-bg:#ecfdf5;--ok-bd:#a7f3d0;--ok-fg:#065f46;--err-bg:#fef2f2;--err-bd:#fecaca;--err-fg:#991b1b;--code-bg:#f3f4f6}
  *{box-sizing:border-box}
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);margin:0;line-height:1.55}
  .wrap{max-width:${maxWidth}px;margin:0 auto;padding:20px 20px 56px}
  header.site-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 0 22px;border-bottom:1px solid var(--border);margin-bottom:28px;flex-wrap:wrap}
  .brand{font-weight:700;font-size:18px;color:var(--text);text-decoration:none;letter-spacing:-0.01em}
  nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:14px}
  nav a{color:var(--text);text-decoration:none}
  nav a:hover{text-decoration:underline}
  .nav-user{color:var(--muted);font-size:13px}
  .inline-form{display:inline;margin:0}
  h1{font-size:28px;line-height:1.2;margin:0 0 12px;letter-spacing:-0.02em}
  h2{font-size:18px;margin:28px 0 10px}
  h3{font-size:15px;margin:18px 0 8px}
  p{margin:0 0 14px}
  a{color:#1d4ed8}
  .muted{color:var(--muted);font-size:14px}
  .card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:18px 20px;margin:14px 0}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:16px 0}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:var(--accent);color:var(--accent-fg);padding:10px 16px;border-radius:8px;text-decoration:none;border:1px solid var(--accent);font:inherit;font-size:14px;font-weight:500;cursor:pointer}
  .btn:hover{opacity:.92;text-decoration:none}
  .btn-secondary{background:var(--surface);color:var(--text);border-color:var(--border)}
  .btn-secondary:hover{background:#f3f4f6}
  .btn-sm{padding:6px 11px;font-size:13px;border-radius:6px}
  code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;background:var(--code-bg);border-radius:5px}
  code{padding:2px 6px}
  pre{padding:12px 14px;overflow-x:auto;margin:8px 0;border:1px solid var(--border)}
  .copy-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 12px}
  .copy-row code{word-break:break-all;padding:6px 10px}
  .alert{padding:11px 14px;border-radius:8px;border:1px solid;margin:0 0 18px;font-size:14px}
  .alert-ok{background:var(--ok-bg);border-color:var(--ok-bd);color:var(--ok-fg)}
  .alert-err{background:var(--err-bg);border-color:var(--err-bd);color:var(--err-fg)}
  .badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:500;background:#eef2ff;color:#3730a3}
  .badge-muted{background:#f3f4f6;color:#374151}
  .table-wrap{overflow-x:auto;margin:10px 0 22px;background:var(--surface);border:1px solid var(--border);border-radius:10px}
  table{border-collapse:collapse;width:100%;min-width:460px}
  th,td{border-bottom:1px solid var(--border);padding:10px 12px;text-align:left;font-size:14px;vertical-align:top}
  tr:last-child td{border-bottom:0}
  th{background:#f9fafb;font-weight:600;color:#374151;font-size:13px}
  .form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end}
  label.field{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:500;color:#374151}
  input,select{font:inherit;font-size:14px;padding:8px 10px;border:1px solid #d1d5db;border-radius:7px;background:#fff;color:var(--text);width:100%}
  input:focus,select:focus,.btn:focus-visible{outline:2px solid #2563eb;outline-offset:1px}
  .tabs{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 12px}
  .tab{background:var(--surface);border:1px solid var(--border);color:var(--muted);padding:6px 12px;border-radius:7px;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
  .tab.active{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}
  .tab-panel{display:none}
  .tab-panel.active{display:block}
</style>
</head>
<body>
<div class="wrap">
  <header class="site-nav">
    <a class="brand" href="/">MoiMemory</a>
    <nav aria-label="Primary">${nav}</nav>
  </header>
  <main>${body}</main>
</div>
<script>
document.addEventListener('click', async (e) => {
  const copyBtn = e.target.closest('.copy-btn');
  if (copyBtn) {
    const el = document.getElementById(copyBtn.dataset.copy);
    if (!el) return;
    try {
      await navigator.clipboard.writeText(el.textContent.trim());
      const prev = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = prev; }, 1500);
    } catch {}
    return;
  }
  const tab = e.target.closest('.tab');
  if (tab) {
    const group = tab.closest('[data-tabs]');
    if (!group) return;
    group.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    group.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab.dataset.target));
  }
});
</script>
</body>
</html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
