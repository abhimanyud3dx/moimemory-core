// Server entrypoint (local dev + Vercel Node server).
// Local: MOI_LOCAL_DIR=.. MOI_PAT_HASHES=<hash> MOI_SIGNING_SECRET=... npm run dev
import { createServer } from 'node:http';
import { handleMcp } from './lib/mcp.js';
import { protectedResource, authorizationServer, register, authorize, token } from './lib/oauth.js';
import { githubStart, githubCallback } from './lib/github-login.js';
import { landing } from './lib/landing.js';
import { dashboard } from './lib/dashboard.js';
import { evals } from './lib/evals.js';
import { graphPage } from './lib/graph.js';
const routes = {
  '/': landing, '/dashboard': dashboard, '/api/dashboard': dashboard,
  '/mcp': handleMcp, '/api/mcp': handleMcp,
  '/.well-known/oauth-protected-resource': protectedResource,
  '/api/oauth/protected-resource': protectedResource,
  '/.well-known/oauth-authorization-server': authorizationServer,
  '/api/oauth/authorization-server': authorizationServer,
  '/api/oauth/register': register, '/api/oauth/authorize': authorize, '/api/oauth/token': token,
  '/api/auth/github': githubStart, '/api/auth/github/callback': githubCallback,
  '/api/auth/github-start': githubStart, '/api/auth/github-callback': githubCallback,
  '/api/landing': landing, '/evals': evals, '/api/evals': evals, '/graph': graphPage, '/api/graph': graphPage,
};
createServer(async (req, res) => {
  // Real origin from proxy headers (Vercel) so OAuth discovery documents
  // and WWW-Authenticate point at the public URL, not localhost.
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${process.env.PORT || 8787}`;
  const url = new URL(req.url, `${proto}://${host}`);
  const handler = routes[url.pathname];
  if (!handler) { res.writeHead(404).end('not found'); return; }
  const chunks = []; for await (const c of req) chunks.push(c);
  const request = new Request(url, { method: req.method, headers: req.headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
  const response = await handler(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(process.env.PORT || 8787, () => console.log('MoiMemory gateway on port ' + (process.env.PORT || 8787) + ' /mcp'));
