import { dayNumber, dayFile, prepare, matchAnswer, rarity, points, tier, rarestAnswers, TIME_LIMIT_MS } from './game.js';
import { getCounts, submitAnswer } from './store.js';

const $ = (id) => document.getElementById(id);
const show = (id) => { for (const s of ['intro', 'play', 'feedback', 'summary']) $(s).hidden = s !== id; };

const day = dayNumber();
const saveKey = `rd-played-${day}`;
const timerKey = `rd-timer-${day}`; // { index, deadline }: reloading must not reset the clock
let prompts, counts, results, ticker;

try {
  const res = await fetch(dayFile(day));
  if (!res.ok) throw new Error(res.status === 404 ? 'none' : `day file: ${res.status}`);
  prompts = prepare(await res.json());
  counts = await getCounts(day).catch((e) => { console.warn(e); return {}; }); // still playable on seeds alone
  results = JSON.parse(localStorage.getItem(saveKey) ?? '[]');
  $('day').textContent = `#${day}`;
  $('rules').textContent = `${prompts.length} prompts, ${TIME_LIMIT_MS / 1000} seconds each. Wrong answers don't count against you: keep trying until the clock runs out.`;
  if (results.length >= prompts.length) showSummary();
  else if (results.length || localStorage.getItem(timerKey)) showPrompt(); // mid-game: no second intro
  else show('intro');
} catch (e) {
  console.error(e);
  $('error').textContent = e.message === 'none'
    ? 'No prompts for today yet. Check back soon!'
    : "Couldn't load today's prompts. Try refreshing.";
  $('error').hidden = false;
}

$('start').addEventListener('click', showPrompt);

function showPrompt() {
  const i = results.length;
  const p = prompts[i];
  let t = JSON.parse(localStorage.getItem(timerKey) ?? 'null');
  if (!t || t.index !== i) {
    t = { index: i, deadline: Date.now() + TIME_LIMIT_MS };
    localStorage.setItem(timerKey, JSON.stringify(t));
  }
  $('progress').textContent = `Prompt ${i + 1} of ${prompts.length}`;
  $('question').textContent = p.text;
  $('guess').value = '';
  $('nope').textContent = '';
  show('play');
  $('guess').focus();
  clearInterval(ticker);
  const tick = () => {
    const left = t.deadline - Date.now();
    $('timer').textContent = Math.max(0, Math.ceil(left / 1000));
    $('timer').classList.toggle('low', left < 10000);
    if (left <= 0) record({ guess: '', ok: false, pts: 0, timeout: true });
  };
  ticker = setInterval(tick, 200); // set before the first tick, so an already-expired timer can clear it
  tick();
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const guess = $('guess').value.trim();
  if (!guess || $('play').hidden) return;
  const p = prompts[results.length];
  const m = matchAnswer(p, guess);
  if (!m) {
    $('nope').textContent = `"${guess}" isn't on our list. Try another!`;
    $('guess').select();
    $('play').classList.remove('shake');
    void $('play').offsetWidth; // restart the animation
    $('play').classList.add('shake');
    return;
  }
  const a = m.answer;
  const c = (counts[p.id] ??= {});
  const pct = rarity(p, a.id, c);
  c[a.id] = (c[a.id] ?? 0) + 1;
  submitAnswer(day, p.id, a.id).catch(console.error);
  record({ guess, ok: true, name: a.name, corrected: !m.exact, pct, pts: points(pct), fact: a.fact ?? '' });
});

function record(r) {
  clearInterval(ticker);
  if ($('play').hidden || results.length >= prompts.length) return; // already answered
  const p = prompts[results.length];
  results.push(r);
  localStorage.setItem(saveKey, JSON.stringify(results));
  showFeedback(r, p);
}

function tierLabel(r) {
  const span = document.createElement('span');
  const t = r.ok ? tier(r.pct) : null;
  span.className = `tier tier-${t ? t.name.toLowerCase() : 'wrong'}`;
  span.textContent = t ? t.name : "Time's up";
  return span;
}

const formatPct = (pct) => (pct < 1 ? pct.toFixed(1) : Math.round(pct)) + '%';

function showFeedback(r, p) {
  const v = $('verdict');
  v.replaceChildren(tierLabel(r), ' ');
  v.append(r.ok ? `${r.name}: ${formatPct(r.pct)} of players said it. +${r.pts} pts` : '0 pts');
  $('corrected').textContent = r.corrected ? `Autocorrected from "${r.guess}"` : '';
  $('corrected').hidden = !r.corrected;
  $('fact').textContent = r.fact ?? '';
  $('fact').hidden = !r.fact;
  $('rare').textContent = `Rarest answers: ${rarestAnswers(p).join(', ')}`;
  $('next').textContent = results.length < prompts.length ? 'Next' : 'See results';
  show('feedback');
  $('next').focus();
}

$('next').addEventListener('click', () => (results.length < prompts.length ? showPrompt() : showSummary()));

function showSummary() {
  const total = results.reduce((s, r) => s + r.pts, 0);
  $('results').replaceChildren(...results.map((r, i) => {
    const li = document.createElement('li');
    li.append(tierLabel(r), ` ${prompts[i].text}: ${r.ok ? r.name : '-'} (${r.pts})`);
    return li;
  }));
  $('total').textContent = `${total} pts`;
  const emojis = results.map((r) => (r.ok ? tier(r.pct).emoji : '⬛')).join('');
  $('share').textContent = `Rare Drop #${day}: ${total} pts\n${emojis}\n${location.origin}${location.pathname}`;
  show('summary');
}

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('share').textContent);
    $('copy').textContent = 'Copied!';
  } catch {
    $('copy').textContent = 'Copy failed: select the text above';
  }
});
