import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dayNumber, dayFile, LAUNCH, prepare, normalize, matchAnswer, rarity, points, tier, PER_DAY } from '../js/game.js';

const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const curated = prepare(read('data/curated.json'));
const byId = (id) => curated.find((p) => p.id === id);
const name = (m) => m?.answer.name ?? null;

function checkPrompt(p, where) {
  assert.ok(p.id && p.text && p.answers.length >= 5, `${where}: prompt ${p.id} incomplete`);
  const seen = new Map();
  for (const a of p.answers) {
    assert.ok(a.seed > 0, `${where}: ${p.id}/${a.name} needs a positive seed`);
    for (const n of [a.name, ...(a.aliases ?? [])].map(normalize)) {
      assert.ok(!seen.has(n) || seen.get(n) === a, `${where}: ${p.id}: "${n}" matches two answers`);
      seen.set(n, a);
    }
  }
}

test('curated prompts are valid', () => {
  for (const p of curated) checkPrompt(p, 'curated');
});

test('every day file has 7 valid prompts, none repeated', { skip: !existsSync(new URL('data/days', root)) }, () => {
  const files = readdirSync(new URL('data/days', root)).sort();
  assert.equal(files[0], '0001.json');
  const ids = new Set();
  files.forEach((f, i) => {
    assert.equal(f, dayFile(i + 1).split('/').pop(), 'no gaps between days');
    const prompts = read(`data/days/${f}`);
    assert.equal(prompts.length, PER_DAY, f);
    for (const p of prompts) {
      checkPrompt(p, f);
      assert.ok(!ids.has(p.id), `${f}: ${p.id} already used on an earlier day`);
      ids.add(p.id);
    }
  });
});

test('day numbers', () => {
  assert.equal(dayNumber(LAUNCH), 1);
  assert.equal(dayNumber(LAUNCH + 86400000 * 1.5), 2);
  assert.equal(dayFile(7), 'data/days/0007.json');
});

test('matching and autocorrect', () => {
  const nin = byId('nintendo-not-mario');
  assert.deepEqual(matchAnswer(nin, 'luigi'), { answer: nin.answers[0], exact: true });
  assert.equal(name(matchAnswer(nin, '  The Tingle!! ')), 'Tingle');
  assert.equal(name(matchAnswer(nin, 'Zelda')), 'Princess Zelda');
  const typo = matchAnswer(nin, 'Captian Falcon');
  assert.equal(name(typo), 'Captain Falcon');
  assert.equal(typo.exact, false, 'autocorrected answers are flagged');
  assert.equal(name(matchAnswer(byId('minecraft-mob'), 'whither skeleton')), 'Wither Skeleton');
  assert.equal(matchAnswer(nin, 'Mario'), null, 'mario is not wario');
  assert.equal(matchAnswer(nin, ''), null);
  assert.equal(name(matchAnswer(byId('game-console'), 'pokemon mini')), 'Pokémon Mini');
  assert.equal(matchAnswer(byId('released-2004'), 'Halo 3'), null, 'numbers must match');
  assert.equal(matchAnswer(byId('released-2004'), 'Metroid Prime 3'), null);
  assert.equal(matchAnswer(byId('game-console'), 'Xbox Series Z'), null, 'ambiguous typo is rejected');
});

test('rarity and points', () => {
  const p = { answers: [{ id: 'a', seed: 90 }, { id: 'b', seed: 10 }] };
  assert.equal(rarity(p, 'b'), 10);
  assert.ok(Math.abs(rarity(p, 'b', { b: 100 }) - 55) < 1e-9); // (100+10)/(100+100)
  assert.equal(points(100), 0);
  assert.equal(points(1), 66);
  assert.equal(points(0.001), 100);
  assert.equal(tier(0.2).name, 'Legendary');
  assert.equal(tier(50).name, 'Common');
});
