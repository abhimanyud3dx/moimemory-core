// Phase 1 search: chunk by heading, keyword score. No embeddings yet.
// Returns ranked chunks with file citations, capped for token economy.
export function chunkFile(file) {
  const chunks = [];
  let heading = file.path, buf = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) chunks.push({ path: file.path, heading, text });
    buf = [];
  };
  for (const line of file.body.split('\n')) {
    if (/^#{1,3}\s/.test(line)) { flush(); heading = line.replace(/^#+\s*/, ''); }
    // Topic logs: each bullet entry is its own chunk so corrections
    // can supersede individual facts, not whole files.
    else if (file.path.startsWith('memory/topics/') && /^- \[/.test(line)) { flush(); buf.push(line); }
    else buf.push(line);
  }
  flush();
  return chunks;
}

export function searchMemory(files, query, { project, limit = 8 } = {}) {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  if (!terms.length) return [];
  const pool = project
    ? files.filter((f) => f.path.toLowerCase().includes(project.toLowerCase()))
    : files;
  const scored = [];
  for (const file of pool) {
    for (const chunk of chunkFile(file)) {
      const hay = `${chunk.path} ${chunk.heading} ${chunk.text}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        score += (hay.split(t).length - 1) * (chunk.heading.toLowerCase().includes(t) ? 3 : 1);
        if (chunk.path.toLowerCase().includes(t)) score += 5;
      }
      if (score > 0) scored.push({ ...chunk, score, text: chunk.text.slice(0, 1200) });
    }
  }
  // Superseded facts: corrections carry supersedes: "<old snippet>".
  // Demote + flag chunks still stating the old fact; boost corrections.
  const tok = (s) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const superseded = [];
  for (const f of files) for (const m of f.body.matchAll(/supersedes:\s*"([^"]+)"/g)) {
    const raw = m[1].toLowerCase();
    superseded.push({ raw, words: tok(raw) });
  }
  for (const c of scored) {
    const low = c.text.toLowerCase();
    if (low.includes('supersedes:')) { c.correction = true; c.score *= 2; }
    else {
      const cWords = tok(low);
      const hit = superseded.some(({ raw, words }) =>
        low.includes(raw) || (words.size >= 3 && [...words].filter((w) => cWords.has(w)).length / words.size >= 0.75));
      if (hit) {
        c.outdated = true; c.score *= 0.2;
        c.text += '\n[OUTDATED — superseded by a later correction; prefer the correction]';
      }
    }
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit)
    .map(({ path, heading, text, outdated, correction }) =>
      ({ path, heading, text, citation: path, ...(outdated ? { outdated } : {}), ...(correction ? { correction } : {}) }));
}
