// Pure game logic: no DOM, no network, so it can be tested in Node.

export const LAUNCH = Date.UTC(2026, 11, 4); // day #1
export const PER_DAY = 7;
export const TIME_LIMIT_MS = 30000; // per prompt
const DAY_MS = 86400000;

export function dayNumber(now = Date.now()) {
  return Math.floor((now - LAUNCH) / DAY_MS) + 1;
}

// Each day's 7 prompts live in their own file, written by scripts/generate.mjs.
export const dayFile = (day) => `data/days/${String(day).padStart(4, '0')}.json`;

export function normalize(s) {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // Pokémon -> Pokemon
    .toLowerCase()
    .trim()
    .replace(/^the\s+/, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');
}

// Gives every answer an id from its name.
export function prepare(pool) {
  for (const p of pool) for (const a of p.answers) a.id ??= normalize(a.name);
  return pool;
}

function levenshtein(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const digits = (s) => s.replace(/\D/g, '');

// Returns { answer, exact } or null. Exact match on name or alias, else autocorrect small typos
// ("whither skeleton" -> Wither Skeleton). Short names get no allowance ("mario" must not become
// "wario"), numbers must match ("Halo 3" is not "Halo 2"), and a typo equally close to two answers is rejected.
export function matchAnswer(prompt, guess) {
  const g = normalize(guess);
  if (!g) return null;
  let best = null, bestDist = Infinity, tie = false;
  for (const a of prompt.answers) {
    for (const name of [a.name, ...(a.aliases ?? [])]) {
      const n = normalize(name);
      if (n === g) return { answer: a, exact: true };
      const allowed = n.length >= 10 ? 2 : n.length >= 6 ? 1 : 0;
      if (!allowed || digits(n) !== digits(g)) continue;
      const d = levenshtein(n, g);
      if (d > allowed) continue;
      if (d < bestDist) { best = a; bestDist = d; tie = false; }
      else if (d === bestDist && best !== a) tie = true;
    }
  }
  return best && !tie ? { answer: best, exact: false } : null;
}

// Percent of players who gave this answer. Each answer's `seed` acts as a head start of
// pseudo-votes, so day one has sensible rarity and real votes take over as players arrive.
export function rarity(prompt, answerId, counts = {}) {
  const seedSum = prompt.answers.reduce((s, a) => s + a.seed, 0);
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const seed = prompt.answers.find((a) => a.id === answerId).seed;
  return (((counts[answerId] ?? 0) + seed) / (total + seedSum)) * 100;
}

// 100% -> 0 pts, 10% -> 33, 1% -> 66, 0.1% or rarer -> 100.
export function points(pct) {
  return Math.round(10 * Math.log2(100 / Math.max(pct, 0.1)));
}

export const TIERS = [
  { max: 0.5, name: 'Legendary', emoji: '🟨' },
  { max: 2, name: 'Epic', emoji: '🟪' },
  { max: 5, name: 'Rare', emoji: '🟦' },
  { max: 15, name: 'Uncommon', emoji: '🟩' },
  { max: Infinity, name: 'Common', emoji: '⬜' },
];
export const tier = (pct) => TIERS.find((t) => pct < t.max);

export function rarestAnswers(prompt, n = 3) {
  return [...prompt.answers].sort((a, b) => a.seed - b.seed).slice(0, n).map((a) => a.name);
}
