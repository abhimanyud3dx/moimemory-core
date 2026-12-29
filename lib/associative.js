// Associative memory: words/concepts are nodes, co-occurrence in a chunk
// is a weighted synapse. Recall = spreading activation from cue words,
// like real memory — related facts surface even without keyword overlap.
// Weights: co-occurrence count with recency decay (180-day curve).
import { chunkFile } from './search.js';

const STOP = new Set('the a an and or of to in is are was were for on with as at by from this that it be has have had not but'.split(' '));
export const words = (t) => [...new Set(String(t).toLowerCase().split(/[^a-z0-9]+/)
  .filter((w) => w.length > 2 && !STOP.has(w)))];

export function buildGraph(files) {
  const edges = new Map(); // word -> Map(word -> weight)
  const chunks = files.flatMap(chunkFile);
  for (const c of chunks) {
    // Recency decay: dated facts fade with 180-day half-life-ish curve.
    const dm = c.text.match(/\[(\d{4}-\d{2}-\d{2})/);
    const ageDays = dm ? Math.max(0, (Date.now() - Date.parse(dm[1])) / 86400000) : 30;
    const decay = Math.exp(-ageDays / 180);
    const ws = words(c.text).slice(0, 80);
    for (const a of ws) {
      if (!edges.has(a)) edges.set(a, new Map());
      const m = edges.get(a);
      for (const b of ws) if (b !== a) m.set(b, (m.get(b) || 0) + decay);
    }
  }
  return { edges, chunks };
}

export function scanMemory(files, cue, limit = 8) {
  const { edges, chunks } = buildGraph(files);
  // Spreading activation: cue words fire at 1.0, neighbors at weight share.
  const activation = new Map();
  for (const w of words(cue)) activation.set(w, 1);
  for (let hop = 0; hop < 2; hop++) {
    const next = new Map(activation);
    for (const [w, act] of activation) {
      const m = edges.get(w); if (!m) continue;
      const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
      for (const [n, weight] of m) {
        const spread = act * (weight / total) * (hop === 0 ? 0.9 : 0.5);
        if (spread > (next.get(n) || 0)) next.set(n, spread);
      }
    }
    activation.clear(); for (const [k, v] of next) activation.set(k, v);
  }
  const scored = chunks.map((c) => {
    const ws = words(c.text);
    const score = ws.reduce((sum, w) => sum + (activation.get(w) || 0), 0) / Math.sqrt(ws.length || 1);
    return { path: c.path, heading: c.heading, text: c.text.slice(0, 800),
      citation: c.path, activation: +score.toFixed(3) };
  }).filter((r) => r.activation > 0.05)
    .sort((a, b) => b.activation - a.activation).slice(0, limit);
  const fired = [...activation.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)
    .map(([word, weight]) => ({ word, weight: +weight.toFixed(3) }));
  return { cue, fired_concepts: fired, results: scored };
}
