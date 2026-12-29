#!/usr/bin/env node
// Run locally: prints a PAT once + the hash to put in MOI_PAT_HASHES env.
// Never commit the token. Hash is safe to store in Vercel env.
import { makePat } from '../lib/auth.js';
const { token, hash } = makePat();
console.log('PAT (give to Cursor/Claude Code/Codex, shown once):\n' + token);
console.log('\nAdd this hash to MOI_PAT_HASHES in Vercel env:\n' + hash);
