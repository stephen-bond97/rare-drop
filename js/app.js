import { dayNumber, dayFile, prepare, matchAnswer, rarity, points, tier, rarestAnswers, TIME_LIMIT_MS } from './game.js';
import { getCounts, submitAnswer } from './store.js';

const $ = (id) => document.getElementById(id);
const show = (id) => { for (const s of ['intro', 'play', 'feedback', 'summary']) $(s).hidden = s !== id; };

// ?practice replays fresh on every visit and sends no votes; ?practice&day=40 previews another day.
const params = new URLSearchParams(location.search);
const practice = params.has('practice');
const day = (practice && Number(params.get('day'))) || dayNumber();
const prefix = practice ? 'rd-practice' : 'rd';
const saveKey = `${prefix}-played-${day}`;
const timerKey = `${prefix}-timer-${day}`; // { index, deadline }: reloading must not reset the clock
if (practice) { localStorage.removeItem(saveKey); localStorage.removeItem(timerKey); }
let prompts, counts, results, ticker;

const RING = 2 * Math.PI * 20; // timer circle circumference, matches r="20" in index.html
const tierOf = (r) => (r.ok ? tier(r.pct).name.toLowerCase() : 'miss');
const tierName = (r) => (r.ok ? tier(r.pct).name : "Time's up");

try {
  const res = await fetch(dayFile(day));
  if (!res.ok) throw new Error(res.status === 404 ? 'none' : `day file: ${res.status}`);
  prompts = prepare(await res.json());
  counts = await getCounts(day).catch((e) => { console.warn(e); return {}; }); // still playable on seeds alone
  results = JSON.parse(localStorage.getItem(saveKey) ?? '[]');
  $('day').textContent = practice ? `Day ${day} (practice)` : `Day ${day}`;
  $('rules').textContent = `${prompts.length} prompts, ${TIME_LIMIT_MS / 1000} seconds each. Name a right answer nobody else thinks of: the rarer it is, the better the drop. Wrong guesses cost nothing, so keep trying until the clock runs out.`;
  renderSlots();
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

function renderSlots() {
  $('slots').replaceChildren(...prompts.map((_, i) => {
    const li = document.createElement('li');
    if (results[i]) li.dataset.tier = tierOf(results[i]);
    else if (i === results.length && !$('play').hidden) li.className = 'current';
    return li;
  }));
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
  setHint('', 'nope');
  show('play');
  renderSlots();
  $('guess').focus();
  clearInterval(ticker);
  const timer = document.querySelector('.timer');
  const tick = () => {
    const left = t.deadline - Date.now();
    $('timer').textContent = Math.max(0, Math.ceil(left / 1000));
    $('ring').style.strokeDashoffset = RING * (1 - Math.max(0, left) / TIME_LIMIT_MS);
    timer.classList.toggle('low', left < 10000);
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
    setHint(`"${guess}" isn't on our list. Try another!`, 'nope');
    $('guess').select();
    restartAnimation($('play'), 'shake');
    return;
  }
  const a = m.answer;
  if (!m.exact) {
    // Close but not exact: put the correct spelling in the box and let the player choose to send it.
    $('guess').value = a.name;
    $('guess').focus();
    setHint(`Did you mean ${a.name}? Press Lock in to send it, or keep typing.`, 'suggest');
    return;
  }
  const c = (counts[p.id] ??= {});
  const pct = rarity(p, a.id, c);
  c[a.id] = (c[a.id] ?? 0) + 1;
  if (!practice) submitAnswer(day, p.id, a.id).catch(console.error);
  record({ guess, ok: true, name: a.name, pct, pts: points(pct), fact: a.fact ?? '' });
});

function setHint(text, kind) {
  $('nope').textContent = text;
  $('nope').className = kind;
}

$('guess').addEventListener('input', () => {
  if ($('nope').className === 'suggest') setHint('', 'nope'); // they're editing the suggestion: drop it
});

function restartAnimation(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // force a reflow so the animation plays again
  el.classList.add(cls);
}

function record(r) {
  clearInterval(ticker);
  if ($('play').hidden || results.length >= prompts.length) return; // already answered
  const p = prompts[results.length];
  results.push(r);
  localStorage.setItem(saveKey, JSON.stringify(results));
  showFeedback(r, p);
}

const formatPct = (pct) => (pct < 1 ? pct.toFixed(1) : Math.round(pct)) + '%';
const SPARKS = { rare: 8, epic: 14, legendary: 24 };

function showFeedback(r, p) {
  const fb = $('feedback');
  fb.dataset.tier = tierOf(r);
  $('tier-name').textContent = tierName(r);
  $('item-name').textContent = r.ok ? r.name : 'The chest stayed locked';
  if (r.ok) {
    const pts = document.createElement('strong');
    $('item-stats').replaceChildren(pts, ` pts, said by ${formatPct(r.pct)} of players`);
    countUp(pts, r.pts, 1100, '+');
  } else {
    $('item-stats').textContent = '0 pts';
  }
  $('fact').textContent = r.fact ?? '';
  $('fact').hidden = !r.fact;
  $('rare').textContent = `Rarest answers: ${rarestAnswers(p).join(', ')}`;
  $('next').textContent = results.length < prompts.length ? 'Next' : 'See your loot';

  $('sparks').replaceChildren(...Array.from({ length: SPARKS[fb.dataset.tier] ?? 0 }, () => {
    const s = document.createElement('span');
    s.className = 'spark';
    s.style.setProperty('--x', `${40 + Math.random() * 20}%`);
    s.style.setProperty('--dx', `${(Math.random() - 0.5) * 220}px`);
    s.style.setProperty('--dy', `${-60 - Math.random() * 120}px`);
    s.style.setProperty('--d', `${0.8 + Math.random() * 0.5}s`);
    return s;
  }));
  fb.classList.remove('opening', 'locked');
  show('feedback');
  renderSlots();
  restartAnimation(fb, r.ok ? 'opening' : 'locked');
  $('next').focus({ preventScroll: true });
}

// Animates a number from 0 after `delay` ms; shows the final value at once for reduced motion.
function countUp(el, to, delay = 0, sign = '') {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = sign + to; return; }
  el.textContent = sign + 0;
  setTimeout(() => {
    const start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / 600);
      el.textContent = sign + Math.round(to * (1 - (1 - k) ** 3));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, delay);
  setTimeout(() => { el.textContent = sign + to; }, delay + 700); // animation frames pause in background tabs
}

$('next').addEventListener('click', () => (results.length < prompts.length ? showPrompt() : showSummary()));

function showSummary() {
  const total = results.reduce((s, r) => s + r.pts, 0);
  $('results').replaceChildren(...results.map((r, i) => {
    const li = document.createElement('li');
    li.dataset.tier = tierOf(r);
    const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
    const score = span('slot-score', '');
    score.append(span('slot-tier', tierName(r)), span('slot-pts', `${r.pts} pts`));
    li.append(span('slot-name', r.ok ? r.name : 'No answer'), score, span('slot-q', prompts[i].text));
    return li;
  }));
  countUp($('total'), total, 300);
  const emojis = results.map((r) => (r.ok ? tier(r.pct).emoji : '⬛')).join('');
  $('share').textContent = `Rare Drop #${day}${practice ? ' (practice)' : ''}: ${total} pts\n${emojis}\n${location.origin}${location.pathname}`;
  show('summary');
  renderSlots();
  startCountdown();
}

function startCountdown() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1); // new day at midnight UTC
  const tick = () => {
    const s = Math.max(0, Math.floor((next - Date.now()) / 1000));
    const hms = [s / 3600, (s % 3600) / 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
    $('countdown').textContent = practice ? 'Practice run: nothing was counted.' : `Next drop in ${hms}`;
  };
  tick();
  setInterval(tick, 1000);
}

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('share').textContent);
    $('copy').textContent = 'Copied!';
  } catch {
    $('copy').textContent = 'Copy failed: select the text above';
  }
});
