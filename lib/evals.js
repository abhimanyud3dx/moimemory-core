// Honest evals page: runs the correction/recall tests live against the
// real search code on a fixture, publishes pass/fail as-is.
import { searchMemory } from './search.js';
import { layout, esc, table } from './ui.js';

const fixture = [
  { path: 'memory/topics/launch.md', body: '# Topic log — launch\n\n- [2026-01-01] Launch date is October 5\n\n- [2026-01-02] Launch date moved to October 12 supersedes: "Launch date is October 5"\n\n- [2026-01-03] Venue is Hanover Hall' },
  { path: 'projects/example.md', body: '# Example\n\nBudget approved at 5000 dollars. Owner is Abhi.' },
];
const tests = [
  { name: 'Correction ranks above outdated fact', run: () =>
    searchMemory(fixture, 'launch date')[0]?.correction === true },
  { name: 'Outdated fact flagged', run: () =>
    searchMemory(fixture, 'launch date October', { limit: 20 }).some((r) => r.outdated) },
  { name: 'Keyword recall with citation', run: () =>
    searchMemory(fixture, 'budget dollars')[0]?.citation === 'projects/example.md' },
  { name: 'Venue recall', run: () =>
    searchMemory(fixture, 'venue Hanover')[0]?.text.includes('Hanover Hall') },
  { name: 'No match returns empty, not hallucination', run: () =>
    searchMemory(fixture, 'zzzzqqqq').length === 0 },
];
export async function evals() {
  const rows = tests.map((t) => {
    let pass = false; try { pass = !!t.run(); } catch { pass = false; }
    return [esc(t.name), pass ? '<span class="badge">✅ pass</span>' : '<span class="badge badge-muted">❌ fail</span>'];
  });
  const passed = tests.filter((t) => { try { return t.run(); } catch { return false; } }).length;
  const body = `<h1>Evals — honest numbers</h1>
<p>Run live against the production search code on a fixed fixture, every page load. No cherry-picking: failures show as failures.</p>
<p><strong>${passed}/${tests.length} passing</strong></p>
${table(['Check', 'Result'], rows)}
<h2>Where we lose</h2>
<ul>
<li>Keyword search only unless an embedding key is configured — semantic recall is weaker than GBrain/Mem0 hybrid stacks.</li>
<li>No reranker, no entity resolution, no contradiction detection beyond explicit supersedes/token overlap.</li>
<li>Small fixture; not a 100k-record benchmark. Treat as smoke test, not science.</li>
</ul>`;
  return layout({ title: 'MoiMemory evals', body });
}
