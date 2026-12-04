# Rare Drop

A daily gaming trivia game where **rare correct answers score the most**.
Seven prompts a day, 30 seconds each, like *"Name a game developed by FromSoftware"*.
Say Dark Souls and you get a Common drop. Dig deeper for Epic and Legendary ones.

- Wrong answers cost nothing: keep typing until the clock runs out.
- Close misspellings get a suggestion ("whither skeleton" → "Did you mean Wither Skeleton?"); press Lock in to accept it.
- Every correct answer opens a loot chest in its rarity colour, with a fun fact and the rarest answers you could have given.

**Practice mode:** add `?practice` to the address to replay today without sending votes or saving your result,
or `?practice&day=40` to preview any day.

## Play locally

The page loads JSON and ES modules, so it needs a local server (opening `index.html` directly won't work):

```
npm start
```

Then open the URL it prints. Run the tests with `npm test`.

## Where the prompts come from

`data/days/0001.json`, `0002.json`, ... each hold one day's 7 prompts. Day 1 is 4 December 2026 (`LAUNCH` in `js/game.js`).
They're built by `scripts/generate.mjs` from two sources:

- **Wikidata** (~27,000 video games, plus game characters): grouped into prompts by developer, publisher, series,
  platform, genre, year, and combinations of these ("Name a racing game you can play on PlayStation 2").
  Each answer's starting rarity comes from how many Wikipedia language editions cover it.
- **`data/curated.json`**: hand-written prompts with fun facts. One goes into each of the first days.

```
node scripts/generate.mjs
```

The first run downloads from Wikidata (about 10 minutes, cached in `scripts/.cache`; delete that folder to refresh).
Re-running reorders the schedule, so don't regenerate after launch without keeping past days fixed.

### Prompt quality

The generator leaves out prompts that most players couldn't answer: each type needs a minimum number of answers,
and its 5th-best-known answer must be reasonably famous (series are exempt, since fans know every entry).
It also drops vague platforms, adult genres, character lists from TV shows and films, and prompts that overlap
heavily with a better one (same top answers).

- `node scripts/generate.mjs --report` shows each prompt type with its weakest prompts, without writing anything.
- To remove a prompt by hand, add its text (or a `/regex/`) to `data/blocklist.txt` and regenerate.

## How scoring works

- Rarity is `(real votes + seed) / (all votes + sum of seeds)`. On day one the seeds decide; as players arrive, real votes take over.
- Points: `10 × log2(100 / rarity%)`, capped at 100. A 1-in-100 answer scores 66.
- Tiers: Common (15%+), Uncommon, Rare, Epic, Legendary (under 0.5%).

## Sharing counts between players (optional)

Without setup, counts are stored only in your own browser. To share them:

1. Create a free project at supabase.com.
2. Run `supabase/schema.sql` in its SQL editor.
3. Paste the project URL and anon key into `js/config.js`.

Game data from [Wikidata](https://www.wikidata.org), available under CC0.
