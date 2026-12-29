// Optional hybrid search: OpenAI-compatible embeddings when
// MOI_EMBEDDING_API_KEY is set (MOI_EMBEDDING_MODEL, MOI_EMBEDDING_URL
// overridable). No key = keyword search only, zero cost.
import { createHash } from 'node:crypto';
import { chunkFile } from './search.js';

const cache = new Map(); // tenantId -> {sig, vectors:[{path,heading,text,vec}]}
const sig = (files) => {
  const h = createHash('sha256');
  for (const f of files) h.update(f.path).update('\0').update(f.body).update('\0');
  return h.digest('hex');
};

export async function embed(texts) {
  const key = process.env.MOI_EMBEDDING_API_KEY;
  if (!key) return null;
  const url = process.env.MOI_EMBEDDING_URL || 'https://api.openai.com/v1/embeddings';
  const model = process.env.MOI_EMBEDDING_MODEL || 'text-embedding-3-small';
  const res = await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input: texts }) });
  if (!res.ok) throw new Error(`Embedding API failed: ${res.status}`);
  const data = await res.json();
  return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

const cosine = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
};

export async function semanticSearch(tenantId, files, query, limit = 8) {
  if (!process.env.MOI_EMBEDDING_API_KEY) return [];
  const s = sig(files);
  let entry = cache.get(tenantId);
  if (!entry || entry.sig !== s) {
    const chunks = files.flatMap(chunkFile).filter((c) => c.text.length > 20).slice(0, 500);
    const vecs = [];
    for (let i = 0; i < chunks.length; i += 100)
      vecs.push(...await embed(chunks.slice(i, i + 100).map((c) => c.text.slice(0, 2000))));
    entry = { sig: s, vectors: chunks.map((c, i) => ({ ...c, vec: vecs[i] })) };
    cache.set(tenantId, entry);
  }
  const [q] = await embed([query]);
  return entry.vectors.map((v) => ({ path: v.path, heading: v.heading,
      text: v.text.slice(0, 1200), citation: v.path, score: cosine(q, v.vec), semantic: true }))
    .filter((r) => r.score > 0.3).sort((a, b) => b.score - a.score).slice(0, limit);
}
