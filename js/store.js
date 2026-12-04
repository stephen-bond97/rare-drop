// Answer counts: Supabase when configured, otherwise this browser's localStorage.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const online = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const localKey = (day) => `rd-counts-${day}`;

// Only the apikey header: it works for both legacy anon keys and the newer publishable keys.
async function rpc(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${fn} failed: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// Returns { [promptId]: { [answerId]: count } }
export async function getCounts(day) {
  if (!online) return JSON.parse(localStorage.getItem(localKey(day)) ?? '{}');
  return (await rpc('get_counts', { p_day: day })) ?? {};
}

export async function submitAnswer(day, promptId, answerId) {
  if (!online) {
    const all = await getCounts(day);
    const c = (all[promptId] ??= {});
    c[answerId] = (c[answerId] ?? 0) + 1;
    localStorage.setItem(localKey(day), JSON.stringify(all));
    return;
  }
  await rpc('submit_answer', { p_day: day, p_prompt: promptId, p_answer: answerId });
}
