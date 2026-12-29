#!/usr/bin/env node
// Provision a tenant for the multi-tenant MVP (hand-held onboarding).
// Usage: node scripts/make-tenant.js <id> "<Display Name>" <github-owner>/<repo>
// Prints the owner secret ONCE (give it to the tenant, store nowhere)
// plus the MOI_TENANTS_JSON entry to add in Vercel. The tenant's
// GitHub token goes in its own env var, named in the entry.
import { randomBytes, createHash } from 'node:crypto';

const [id, displayName, repoSlug] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(id || '') || !displayName || !/^[^/]+\/[^/]+$/.test(repoSlug || '')) {
  console.error('Usage: node scripts/make-tenant.js <id> "<Display Name>" <github-owner>/<repo>');
  process.exit(1);
}
const [github_owner, github_repo] = repoSlug.split('/');
const ownerSecret = 'moi_owner_' + randomBytes(24).toString('hex');
const pat = 'moi_' + randomBytes(24).toString('hex');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const tokenEnv = `MOI_TENANT_${id.toUpperCase().replace(/-/g, '_')}_GITHUB_TOKEN`;

console.log(`Workspace ID:   ${id}`);
console.log(`Owner secret:   ${ownerSecret}   <- give to tenant, store nowhere`);
console.log(`PAT (coding):   ${pat}   <- optional, give to tenant`);
console.log(`\nVercel env vars:`);
console.log(`  ${tokenEnv}=<tenant repo fine-grained token, Contents read/write, that repo only>`);
console.log(`  MOI_TENANTS_JSON=<existing array plus this entry>`);
console.log(JSON.stringify({
  id, display_name: displayName, github_owner, github_repo,
  github_token_env: tokenEnv,
  owner_secret_hash: sha256(ownerSecret),
  pat_hashes: [sha256(pat)],
}, null, 2));
console.log(`\nTenant connects AIs to the same MCP URL; OAuth sign-in asks for`);
console.log(`Workspace ID "${id}" + owner secret. Bearer/x-api-key = owner secret or PAT.`);
