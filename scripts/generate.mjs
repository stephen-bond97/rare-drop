// Builds data/days/NNNN.json (7 prompts a day) from Wikidata plus data/curated.json.
// Usage: node scripts/generate.mjs   (query results are cached in scripts/.cache; delete it to refresh)
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { normalize, PER_DAY, dayFile } from '../js/game.js';

const ROOT = new URL('../', import.meta.url);
const CACHE = new URL('scripts/.cache/', ROOT);
const ENDPOINT = 'https://query.wikidata.org/sparql';
const UA = 'RareDropPromptGenerator/0.1 (open-source trivia game)';

const MIN_GAME_SITELINKS = 2; // how known a game must be to be a valid answer at all
const MAX_ANSWERS = 1500; // shortcut: huge groups (e.g. Windows games) keep only the best-known 1500; raise if players report valid answers rejected
const SEED_POWER = 1.5; // players skew to famous answers more than Wikipedia coverage does

// ---------- Wikidata ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sparql(name, query) {
  const file = new URL(`${name}.json`, CACHE);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${ENDPOINT}?query=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': UA },
    });
    let body = null;
    if (res.ok) body = await res.json().catch(() => null); // a query near the 60s limit can come back cut off
    if (body) {
      const rows = body.results.bindings.map((b) =>
        Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value.replace('http://www.wikidata.org/entity/', '')])));
      mkdirSync(CACHE, { recursive: true });
      writeFileSync(file, JSON.stringify(rows));
      console.log(`  ${name}: ${rows.length} rows`);
      await sleep(2000); // be polite between queries
      return rows;
    }
    if (attempt >= 5 || !(res.ok || [429, 500, 502, 503, 504].includes(res.status))) {
      throw new Error(`${name}: HTTP ${res.status}${res.ok ? ' (truncated response)' : ''}`);
    }
    const wait = Number(res.headers.get('retry-after')) * 1000 || 15000 * attempt;
    console.log(`  ${name}: ${res.ok ? 'truncated' : `HTTP ${res.status}`}, retrying in ${wait / 1000}s`);
    await sleep(wait);
  }
}

// English labels for a list of item ids, in batches small enough to answer quickly.
async function labelsFor(name, ids) {
  const unique = [...new Set(ids)].filter((v) => /^Q\d+$/.test(v)).sort();
  const out = new Map();
  for (let i = 0; i < unique.length; i += 300) {
    const values = unique.slice(i, i + 300).map((v) => `wd:${v}`).join(' ');
    const rows = await sparql(`${name}-${i / 300}`, `SELECT ?v ?vl WHERE { VALUES ?v { ${values} } ${LABEL('?v', '?vl')} }`);
    for (const r of rows) out.set(r.v, r.vl);
  }
  return out;
}

const GAME = `?g wdt:P31 wd:Q7889; wikibase:sitelinks ?s. FILTER(?s >= ${MIN_GAME_SITELINKS})`;
// Wikidata stores names that are the same in every language ("PlayStation 2") under "mul" instead of "en",
// so take the English label if there is one, else the "mul" one.
const LABEL = (item, v) => `
  OPTIONAL { ${item} rdfs:label ${v}En. FILTER(LANG(${v}En) = "en") }
  OPTIONAL { ${item} rdfs:label ${v}Mul. FILTER(LANG(${v}Mul) = "mul") }
  BIND(COALESCE(${v}En, ${v}Mul) AS ${v}) FILTER(BOUND(${v}))`;
const EN = (v) => `FILTER(LANG(${v}) IN ("en", "mul"))`; // for aliases, where several rows per item are fine

async function fetchAll() {
  console.log('Fetching from Wikidata (cached after the first run)...');
  // Ids first, names in batches: asking for names in the same query times out.
  const gameIds = await sparql('game-ids', `SELECT ?g ?s WHERE { ${GAME} }`);
  const gameNames = await labelsFor('game-labels', gameIds.map((r) => r.g));
  const games = gameIds.filter((r) => gameNames.has(r.g)).map((r) => ({ ...r, l: gameNames.get(r.g) }));
  const aliases = await sparql('game-aliases', `SELECT ?g ?a WHERE { ${GAME} ?g skos:altLabel ?a. ${EN('?a')} }`);
  const dates = await sparql('game-dates', `SELECT ?g ?d WHERE { ${GAME} ?g wdt:P577 ?d. }`);
  const props = {};
  for (const [key, pid] of Object.entries({ developer: 'P178', publisher: 'P123', series: 'P179', platform: 'P400', genre: 'P136' })) {
    // Pairs and labels fetched separately: joining labels in makes the big ones (platform) time out.
    const pairs = await sparql(`game-${key}-pairs`, `SELECT ?g ?v WHERE { ${GAME} ?g wdt:${pid} ?v. }`);
    const label = await labelsFor(`game-${key}-labels`, pairs.map((r) => r.v));
    props[key] = pairs.map((r) => ({ ...r, vl: label.get(r.v) }));
  }
  const charPairs = await sparql('character-pairs', `SELECT ?c ?s ?f WHERE {
    ?c wdt:P31 wd:Q1569167; wikibase:sitelinks ?s. { ?c wdt:P8345 ?f } UNION { ?c wdt:P1441 ?f } }`);
  const charNames = await labelsFor('character-labels', charPairs.flatMap((r) => [r.c, r.f]));
  const chars = charPairs.filter((r) => charNames.has(r.c))
    .map((r) => ({ ...r, l: charNames.get(r.c), fl: charNames.get(r.f) }));
  const charAliases = await sparql('character-aliases', `SELECT ?c ?a WHERE { ?c wdt:P31 wd:Q1569167; skos:altLabel ?a. ${EN('?a')} }`);
  return { games, aliases, dates, props, chars, charAliases };
}

// ---------- building prompts ----------

const article = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
const decade = (y) => Math.floor(y / 10) * 10;
const cleanPlatform = (l) => (/^arcade/i.test(l) ? 'arcade' : l);
// "playable on", not "released on": Wikidata platforms include ports and re-releases (Virtual Console, mobile ports).
const playOn = (p) => (p === 'arcade' ? 'in arcades' : `on ${p}`);
// Platforms a casual player knows. Others (MSX, FM Towns, ZX Spectrum...) still appear in facts, never in prompts.
const MAINSTREAM = /^(Microsoft Windows|macOS|Android|iOS|arcade|PlayStation( [1-5]| Portable| Vita)?|Xbox( 360| One| Series X and Series S)?|Nintendo (Entertainment System|64|GameCube|Switch( 2)?|DS|3DS)|Super Nintendo Entertainment System|Wii( U)?|Game Boy( Color| Advance)?|Sega Genesis|Mega Drive|Dreamcast)$/;

function build(data) {
  // Game records
  const game = new Map();
  for (const r of data.games) game.set(r.g, { name: r.l, sitelinks: +r.s, aliases: new Set(), year: null, platforms: [] });
  for (const r of data.aliases) game.get(r.g)?.aliases.add(r.a);
  for (const r of data.dates) {
    const g = game.get(r.g), y = parseInt(r.d, 10); // dates look like 2004-11-09T00:00:00Z
    if (g && y > 1950 && (!g.year || y < g.year)) g.year = y;
  }
  for (const r of data.props.platform) {
    if (r.vl) r.vl = cleanPlatform(r.vl);
    if (/personal computer|operating system|series$/i.test(r.vl ?? '')) r.vl = undefined; // too vague to be a prompt
  }
  for (const r of data.props.platform) if (r.vl) game.get(r.g)?.platforms.push(r.vl); // no ", , Wii U" in facts

  // Keyed by normalized text, so "COGNOSPHERE" and "Cognosphere" become one prompt.
  const groups = new Map(); // key -> { template, text, kind, members: Set(qid) }
  const add = (template, text, qid, kind = 'game') => {
    const key = normalize(text);
    let grp = groups.get(key);
    if (!grp) groups.set(key, (grp = { template, text, kind, members: new Set() }));
    grp.members.add(qid);
  };
  const valid = (label, v) => label && label !== v && !/^Q\d+$/.test(label);

  for (const r of data.props.developer) if (valid(r.vl, r.v)) add('developer', `Name a game developed by ${r.vl}`, r.g);
  for (const r of data.props.publisher) {
    if (!valid(r.vl, r.v)) continue;
    add('publisher', `Name a game published by ${r.vl}`, r.g);
    const y = game.get(r.g)?.year;
    if (y) add('publisher-decade', `Name a game published by ${r.vl} in the ${decade(y)}s`, r.g);
  }
  const platformsOf = new Map();
  for (const r of data.props.platform) if (MAINSTREAM.test(r.vl ?? '')) (platformsOf.get(r.g) ?? platformsOf.set(r.g, []).get(r.g)).push(r.vl);
  for (const r of data.props.series) {
    if (!valid(r.vl, r.v)) continue;
    const s = r.vl.replace(/\s+(video game\s+)?series$/i, '').replace(/^the\s+/i, ''); // not "the The Witcher series"
    add('series', `Name a game in the ${s} series`, r.g);
  }
  // No platform + year prompts: knowing which year a game came out on which platform is expert trivia.
  for (const r of data.props.platform) if (MAINSTREAM.test(r.vl ?? '')) add('platform', `Name a game you can play ${playOn(r.vl)}`, r.g);
  for (const r of data.props.genre) {
    if (!valid(r.vl, r.v) || /\bwith\b|based on|^video game|LGBT/i.test(r.vl)) continue; // tags, not genres
    if (/erotic|eroge|bish[oō]jo|hentai|adult|pornographic|nukige/i.test(r.vl)) continue; // general audience
    const gname = r.vl.replace(/video game$/i, 'game');
    if (/^(video )?game$/i.test(gname)) continue;
    add('genre', `Name ${article(gname)} ${gname}`, r.g);
    const y = game.get(r.g)?.year;
    if (y >= 1980) add('genre-decade', `Name ${article(gname)} ${gname} from the ${decade(y)}s`, r.g);
    for (const plat of platformsOf.get(r.g) ?? []) add('genre-platform', `Name ${article(gname)} ${gname} you can play ${playOn(plat)}`, r.g);
  }
  for (const [qid, g] of game) if (g.year >= 1975 && g.year <= 2025) add('year', `Name a video game first released in ${g.year}`, qid);

  // Characters: only for works we know are games or game series (Wikidata also links TV shows and films).
  const gameWorks = new Set([...game.values()].map((g) => normalize(g.name)));
  for (const r of data.props.series) if (r.vl) gameWorks.add(normalize(r.vl.replace(/\s+(video game\s+)?series$/i, '')));
  const chr = new Map();
  for (const r of data.chars) {
    if (!chr.has(r.c)) chr.set(r.c, { name: r.l, sitelinks: +r.s, aliases: new Set() });
    if (valid(r.fl, r.f) && gameWorks.has(normalize(r.fl))) add('character', `Name a character from ${r.fl}`, r.c, 'character');
  }
  for (const r of data.charAliases) chr.get(r.c)?.aliases.add(r.a);

  // Turn groups into prompts
  const prompts = [];
  const rules = {
    // template: [min answers, min sitelinks of the best-known answer, min sitelinks of the 5th-best answer]
    // The last one is the main quality bar: a casual player should be able to think of several answers.
    // Series skip it: fans can name all four Sly Cooper games even if Wikipedia barely covers them.
    developer: [6, 30, 15], publisher: [6, 30, 15], 'publisher-decade': [8, 30, 15], series: [5, 25, 0],
    platform: [15, 30, 15], genre: [12, 30, 15], 'genre-decade': [8, 30, 15],
    'genre-platform': [8, 30, 15], year: [20, 30, 20], character: [10, 15, 8],
  };
  for (const grp of groups.values()) {
    const src = grp.kind === 'character' ? chr : game;
    const items = [...grp.members].map((q) => src.get(q)).filter(Boolean).sort((a, b) => b.sitelinks - a.sitelinks).slice(0, MAX_ANSWERS);
    const [minN, minTop, minDepth] = rules[grp.template];
    if (items.length < minN || items[0].sitelinks < minTop || (items[4]?.sitelinks ?? 0) < minDepth) continue;
    const answers = toAnswers(items, grp.kind === 'game');
    if (answers.length < minN) continue;
    const fame = items.slice(0, 3).reduce((s, x) => s + x.sitelinks, 0) / Math.min(3, items.length);
    const depth = items[4]?.sitelinks ?? 0; // how known the 5th-best answer is: can a typical player think of several?
    prompts.push({ id: `${grp.template}:${normalize(grp.text)}`, template: grp.template, text: grp.text, fame, depth, answers });
  }
  return dropOverlaps(prompts);
}

// Two prompts whose top answers are mostly the same play the same (e.g. "developed by Sonic Team" and
// "in the Sonic the Hedgehog series"): keep the more natural kind of prompt, then the better-known one.
// Compares the top 20 answers.
const PREFER = ['curated', 'series', 'character', 'year', 'developer', 'platform', 'genre', 'publisher'];
const rank = (t) => (PREFER.includes(t) ? PREFER.indexOf(t) : PREFER.length); // combos last
function dropOverlaps(prompts) {
  prompts.sort((a, b) => rank(a.template) - rank(b.template) || b.fame - a.fame);
  const kept = [], byTop = new Map();
  for (const p of prompts) {
    const top = new Set(p.answers.slice(0, 20).map((a) => normalize(a.name)));
    const rivals = byTop.get([...top][0]) ?? [];
    const top3 = [...top].slice(0, 3);
    const dup = rivals.some((o) => {
      const shared = [...top].filter((k) => o.has(k)).length;
      const oTop3 = [...o].slice(0, 3);
      // same top 3 also counts: "characters from Super Mario Odyssey" and "from Super Mario Party" both start Mario, Luigi, Peach
      return shared / (top.size + o.size - shared) >= 0.6 || top3.every((k) => oTop3.includes(k));
    });
    if (dup) continue;
    kept.push(p);
    for (const k of [...top].slice(0, 3)) (byTop.get(k) ?? byTop.set(k, []).get(k)).push(top);
  }
  return kept;
}

// Merges items whose names normalize the same, drops aliases that would match two answers,
// and turns sitelinks into seed weights summing to 100.
function toAnswers(items, isGame) {
  const byKey = new Map(), answers = [];
  for (const it of items) {
    const key = normalize(it.name);
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) { existing.weight += it.sitelinks ** SEED_POWER; continue; } // e.g. two games both called "Doom"
    const a = { name: it.name, aliases: [], weight: it.sitelinks ** SEED_POWER };
    if (isGame && it.year) {
      const plats = [...new Set(it.platforms)].sort((x, y) => MAINSTREAM.test(y) - MAINSTREAM.test(x)).slice(0, 3).join(', ');
      a.fact = plats ? `${it.name} came out in ${it.year} on ${plats}.` : `${it.name} first came out in ${it.year}.`;
    }
    byKey.set(key, a);
    answers.push({ a, it });
  }
  const aliasOwner = new Map();
  for (const { a, it } of answers) {
    const extra = [...it.aliases];
    const colon = it.name.indexOf(':');
    if (colon > 3) extra.push(it.name.slice(0, colon)); // "Metal Gear Solid 3: Snake Eater" -> "Metal Gear Solid 3"
    for (const al of extra) {
      const k = normalize(al);
      if (k.length < 3 || byKey.has(k)) continue;
      if (aliasOwner.has(k)) { if (aliasOwner.get(k) !== a) aliasOwner.set(k, null); continue; } // ambiguous: nobody gets it
      aliasOwner.set(k, a);
      a.aliases.push(al);
    }
  }
  for (const [k, owner] of aliasOwner) if (owner === null) for (const { a } of answers) a.aliases = a.aliases.filter((al) => normalize(al) !== k);

  const total = answers.reduce((s, { a }) => s + a.weight, 0);
  return answers.map(({ a }) => {
    const out = { name: a.name, seed: +((a.weight / total) * 100).toPrecision(3) || 0.0001 };
    if (a.aliases.length) out.aliases = a.aliases;
    if (a.fact) out.fact = a.fact;
    return out;
  });
}

// ---------- scheduling ----------

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}

// Best-known prompts first (blocks of 140 shuffled internally), one curated prompt per day while they last,
// and no template twice in one day where avoidable.
function schedule(generated, curated) {
  const rand = mulberry32(42);
  generated.sort((a, b) => b.fame - a.fame);
  const queue = [];
  for (let i = 0; i < generated.length; i += 140) queue.push(...shuffle(generated.slice(i, i + 140), rand));
  const cur = curated.map((p) => ({ ...p, template: 'curated' }));
  const days = [];
  while (queue.length + cur.length >= PER_DAY) {
    const day = [];
    if (cur.length) day.push(cur.shift());
    while (day.length < PER_DAY && queue.length) {
      const used = new Set(day.map((p) => p.template));
      let idx = queue.findIndex((p) => !used.has(p.template));
      if (idx < 0) idx = 0;
      day.push(queue.splice(idx, 1)[0]);
    }
    while (day.length < PER_DAY && cur.length) day.push(cur.shift());
    days.push(shuffle(day, rand));
  }
  return days;
}

// ---------- main ----------

const curated = JSON.parse(readFileSync(new URL('data/curated.json', ROOT), 'utf8'));
// data/blocklist.txt: one prompt per line, either its exact text or a /regex/. Lines starting with # are comments.
const blockRules = readFileSync(new URL('data/blocklist.txt', ROOT), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  .map((l) => (l.length > 2 && l.startsWith('/') && l.endsWith('/') ? new RegExp(l.slice(1, -1), 'i') : normalize(l)));
const blocked = (text) => blockRules.some((r) => (typeof r === 'string' ? r === normalize(text) : r.test(text)));

const built = build(await fetchAll());
const generated = built.filter((p) => !blocked(p.text));
if (built.length !== generated.length) console.log(`Blocklist removed ${built.length - generated.length} prompts`);

// `--report`: print how answerable each prompt type is, with its weakest prompts, and write nothing.
if (process.argv.includes('--report')) {
  const by = {};
  for (const p of generated) (by[p.template] ??= []).push(p);
  for (const [t, ps] of Object.entries(by)) {
    ps.sort((a, b) => a.depth - b.depth);
    const q = (f) => ps[Math.floor(f * (ps.length - 1))].depth;
    console.log(`${t.padEnd(16)} ${String(ps.length).padStart(4)} prompts, 5th-answer fame p10/p50/p90: ${q(0.1)}/${q(0.5)}/${q(0.9)}`);
    console.log(`   weakest: ${ps.slice(0, 4).map((p) => `${p.text} (${p.depth})`).join(' | ')}`);
  }
  process.exit(0);
}

const days = schedule(generated, curated);

const outDir = new URL('data/days/', ROOT);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
days.forEach((prompts, i) => {
  const clean = prompts.map(({ fame, template, ...p }) => p);
  writeFileSync(new URL(dayFile(i + 1), ROOT), JSON.stringify(clean));
});

const byTemplate = {};
for (const p of generated) byTemplate[p.template] = (byTemplate[p.template] ?? 0) + 1;
console.log(`\n${generated.length} generated + ${curated.length} curated prompts -> ${days.length} days`);
console.log(byTemplate);
