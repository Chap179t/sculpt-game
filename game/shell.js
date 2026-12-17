import * as scene from './scene.js';
import { playCue } from './sound.js';
import { createTutorial } from './tutorial.mjs';
import presentation from './presentation.js';

const $ = (selector) => document.querySelector(selector);
const ui = Object.fromEntries(['stage', 'objects', 'scenery', 'settings', 'stats', 'news', 'end', 'menu',
  'ready', 'start', 'pause', 'resume', 'reset', 'restart', 'end-reset', 'locale', 'sound'].map((id) => [id, $('#' + id)]));
const canvas = $('canvas');
const ctx = canvas.getContext('2d', { alpha: false });
const kernel = window.GAKernel(window.GAME_RULES);
const G = kernel.api;
const { config } = kernel.def;
const query = new URLSearchParams(location.search);
const seed = (Number(query.get('seed')) >>> 0) || 1;
const dictionary = {};
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const fast = query.has('fast');
let lang = query.get('lang') === 'en' ? 'en' : 'zh-CN';
// ready → playing ⇄ paused → ended. The rules engine is created on load, but nothing advances
// until the player starts, and nothing advances while paused (see ux-contract.md).
let flow = 'ready';
let paused = false;
let sound = false;
let dirty = true;
let lastTime = 0;
let sceneStartedAt = 0;
let pauseStartedAt = 0;
let pausedFor = 0;
let actionTime = -10000;
let effect = null;
let acted = false;
let layout;
let palette;
let lastFocus;
let wallClock = 0;
let guidance;
let guideStep = 0;
let guidePending = null;
let prevGuest;
let announcementGuest;
let prevRound = 0;

document.documentElement.dataset.gaFlow = 'off';
window.__GA__ = G;
window.__GA_READY__ = false;
const step = G.step;
G.step = (action) => flow === 'paused' ? false : step(action);
const t = (key, values = {}) => (dictionary[lang]?.[key] ?? key).replace(/\{\s*(\w+)\s*\}/g, (_, name) => values[name] ?? '');
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };
const set = (el, attrs) => {
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
};
const position = (el, { x, y, w }) => {
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  if (w) el.style.width = w + 'px';
  return el;
};
function item(parent, tag, value, attrs, where) {
  const el = set(document.createElement(tag), attrs);
  if (value) el.textContent = value;
  if (where) position(el, where);
  parent.append(el);
  return el;
}

function act(id) {
  if (flow !== 'playing' || G.status() !== 'playing') return;
  acted = true;
  const focus = document.activeElement;
  lastFocus = focus?.matches(':focus-visible') && focus.dataset.gaAction === id;
  if (!G.step(id)) return;
  wallClock = 0;
  if (sound) playCue(kernel.S.ok ? (G.status() === 'won' ? 'won' : 'good') : 'miss', palette.wave);
  draw(lastTime);
}
function button(id, label, where, opts = {}) {
  const mark = { 'data-ga-action': id, class: 'ga-button target ' + (opts.style || ''), type: 'button' };
  if (opts.object !== false) mark['data-ga-world-object'] = id;
  if (opts.hot) mark['data-primary'] = '';
  if (opts.label) mark['aria-label'] = opts.label;
  const el = item(ui.objects, 'button', '', mark, where);
  if (opts.symbol) item(el, 'span', opts.symbol, { 'aria-hidden': 'true', class: 'symbol' });
  item(el, 'span', label, {});
  if (opts.sub) item(el, 'span', opts.sub, { class: 'action-sub' });
  el.onclick = () => act(id);
  return el;
}
function label(value, where, opts = {}) {
  return item(ui.scenery, 'div', value, { class: 'annotation ' + (opts.style || ''), ...opts.attrs }, where);
}
function stat(value, opts = {}) {
  const el = item(ui.stats, 'span', value, { class: 'measure ' + (opts.style || '') });
  if (opts.meter) {
    const { min = 0, max, threshold, now, key, title, warn, deadline, fail = 'below' } = opts.meter;
    set(el, { 'data-ga-meter': key, 'data-ga-min': min, 'data-ga-max': max,
      'data-ga-threshold': threshold, 'data-ga-fail': fail, 'data-ga-meter-label': title,
      'data-ga-level': warn ? 'danger' : 'ok' });
    if (deadline) {
      el.replaceChildren();
      item(el, 'span', title, { 'data-ga-meter-label': '' });
      el.append(value);
      set(el, { 'data-ga-deadline': 'round', 'data-ga-due': deadline.due, 'data-ga-target': deadline.target });
    }
    if (warn) item(el, 'b', warn, { 'data-ga-warning': '' });
  }
  return el;
}
const roles = ['sky', 'surface', 'ink', 'accent', 'on-accent', 'danger', 'success', 'mid', 'night', 'ground'];
function size() {
  const w = innerWidth, h = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
  if (layout?.w === w && layout?.h === h && layout?.dpr === dpr) return;
  const style = getComputedStyle(document.documentElement);
  palette = Object.fromEntries(roles.map((key) => [key, style.getPropertyValue('--ga-' + key).trim()]));
  palette.pack = style.getPropertyValue('--ga-pack').trim();
  palette.wave = style.getPropertyValue('--cue-wave').trim() || 'triangle';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  layout = { w, h, dpr, phone: w < 680 };
  dirty = true;
}

function draw(now) {
  size();
  if (dirty) {
    dirty = false;
    document.documentElement.lang = lang;
    document.title = t('title');
    const S = kernel.S;
    const locale = dictionary[lang];
    const status = G.status();
    if (status !== 'playing') flow = 'ended';
    else if (flow === 'ended') flow = 'playing';
    document.documentElement.dataset.gaState = flow;
    text($('#mast h1'), t('title'));
    text($('.goal'), t('goal', S));
    text(ui.pause, t('pause'));
    text(ui.locale, t('language'));
    text(ui.sound, t(sound ? 'mute' : 'sound'));
    ui.sound.setAttribute('aria-pressed', String(sound));
    text($('#menu h2'), t('paused'));
    text(ui.resume, t('resume'));
    text(ui.reset, t('restart'));
    text(ui.restart, t('restart'));
    text(ui['end-reset'], lang === 'en' ? 'Back to start' : '返回开始');
    text($('#ready h2'), t('title'));
    text($('#ready .goal'), t('goal', S));
    text($('#ready #rules'), t('rules'));
    text(ui.start, t('start'));
    ui.objects.replaceChildren();
    ui.scenery.replaceChildren();
    ui.stats.replaceChildren();
    const round = Math.min(S.round + (S.review || S.mode === 'reward' ? 0 : 1), config.rounds);
    const meterName = t(scene.quotaKey);
    const danger = status === 'playing' && S.round === config.rounds - 1 && S.good < S.target;
    stat(t(scene.roundKey, { round, total: config.rounds }), { style: 'round' });
    stat(t('deadline', { round: config.rounds, good: S.good, target: S.target }), {
      style: 'score', meter: { max: config.rounds * (scene.clock ? 3 : 1), threshold: 0, now: S.good,
        key: 'good', title: meterName, warn: danger && t('dueSoon'), deadline: { due: config.rounds, target: S.target } },
    });
    const tutorial = S.turn < 2 && guideStep < 2;
    scene.view({ S, config, layout, status, t, locale, tutorial, button, label, stat, cues: presentation.cues, palette,
      legal: new Set(G.legalActions().map(({ id }) => id)) });
    ui.objects.inert = flow !== 'playing' || status !== 'playing';
    ui.end.hidden = status === 'playing';
    ui.menu.hidden = flow !== 'paused';
    ui.ready.hidden = flow !== 'ready';
    ui.pause.hidden = flow !== 'playing';
    ui['end-reset'].hidden = flow !== 'ended';
    ui.stage.dataset.status = status;
    const cue = presentation.cues?.hud[S.notice || 'opening'];
    const name = locale.names[announcementGuest ?? S.guest] ?? '';
    const notice = cue ? t(cue, { name, budget: S.budget, cost: S.lastGrade?.cost }) :
      S.notice ? t(S.notice) : scene.opening({ S, t, locale });
    text(ui.news, notice);
    ui.news.hidden = !notice || status !== 'playing';
    ui.news.dataset.tone = S.notice && !S.ok ? 'danger' : S.notice ? 'success' : '';
    const won = status === 'won';
    text($('#end h2'), t(won ? 'win' : 'loss'));
    const cause = $('#end [data-ga-cause]');
    cause.dataset.gaCause = won ? '' : 'good';
    text(cause, won ? t(scene.winKey) : t('lossDeadline', {
      name: meterName, good: S.good, target: S.target, reason: t(S.lastFailure || scene.lossKey),
    }));
    text($('#end .recap'), t(won ? 'goalMet' : 'goalMissed', S));
    if (status !== 'playing') {
      const tally = $('#tally');
      tally.replaceChildren();
      item(tally, 'span', t('finishedCount', S), { class: 'measure' });
      item(tally, 'span', t('failedCount', S), { class: 'measure' });
    }
    if (guidePending === 'reset') guidance?.start();
    else if (guidePending) {
      if (guidance?.actionApplied(guidePending)) guideStep++;
    }
    guidePending = null;
    if (S.turn > 2 && guideStep < presentation.tutorial.steps.length) guidance?.skip();
    document.body.classList.toggle('past-tutorial', S.turn > 2);
    if (lastFocus) {
      const target = ui.objects.querySelector('[data-primary]') || ui.objects.querySelector('button');
      (target || ui.restart).focus({ preventScroll: true });
      lastFocus = false;
    }
  }
  const { w, h, dpr } = layout;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const clockNow = flow === 'ready' ? sceneStartedAt : paused ? pauseStartedAt : now;
  scene.paint(ctx, {
    S: kernel.S, config, p: palette, layout, locale: dictionary[lang],
    time: reducedMotion.matches ? 0 : Math.max(0, clockNow - sceneStartedAt - pausedFor) / 1000,
    motion: !reducedMotion.matches, status: G.status(), effect,
    age: reducedMotion.matches ? 1200 : clockNow - actionTime,
  });
  if (w <= 0 || h <= 0) return;
  const clock = $('#clock');
  if (clock && !fast && acted && flow === 'playing') {
    const seconds = Math.max(0, kernel.S.time * 7 - Math.floor(wallClock / 1000));
    text(clock, t('seconds', { time: seconds }));
  }
}

kernel.on((event, action) => {
  dirty = true;
  // An external driver (the Game API used by agents and QA) can step the run before the player
  // presses Start; the view follows the rules and leaves the ready screen.
  if (flow === 'ready' && event === 'step') {
    flow = 'playing';
    paused = false;
    pausedFor = 0;
    sceneStartedAt = performance.now();
  }
  if (event === 'reset' || event === 'restore') {
    announcementGuest = prevGuest = kernel.S.guest;
    prevRound = kernel.S.round;
    if (event === 'reset') {
      guideStep = 0;
      guidePending = 'reset';
    }
    sceneStartedAt = performance.now();
    pausedFor = 0;
    effect = null;
    actionTime = -10000;
    wallClock = 0;
  } else {
    const S = kernel.S;
    announcementGuest = prevGuest;
    prevGuest = S.guest;
    if (S.ok && presentation.tutorial.steps[guideStep]?.action === action.id) guidePending = action.id;
    effect = { id: action.id, good: S.ok, newRound: S.round !== prevRound };
    prevRound = S.round;
    actionTime = performance.now();
  }
});

ui.locale.onclick = () => {
  lang = lang === 'en' ? 'zh-CN' : 'en';
  query.set('lang', lang);
  history.replaceState(null, '', '?' + query);
  guidance?.setStrings(tutorialStrings());
  dirty = true;
  draw(lastTime);
};
ui.sound.onclick = () => {
  sound = !sound;
  if (sound) playCue('good', palette.wave);
  dirty = true;
};
function start() {
  if (flow !== 'ready') return;
  sceneStartedAt = performance.now();
  pausedFor = 0;
  paused = false;
  acted = false;
  flow = 'playing';
  dirty = true;
  draw(lastTime);
  ui.objects.querySelector('[data-primary]')?.focus();
}
function pause(next) {
  if (G.status() !== 'playing') return;
  if (next && flow !== 'playing') return;
  if (!next && flow !== 'paused') return;
  const now = performance.now();
  if (next) pauseStartedAt = now;
  else {
    const pausedMs = now - pauseStartedAt;
    pausedFor += pausedMs;
    actionTime += pausedMs;
  }
  paused = next;
  flow = next ? 'paused' : 'playing';
  dirty = true;
  draw(lastTime);
  (paused ? ui.resume : ui.pause).focus();
}
function restart() {
  paused = false;
  acted = false;
  flow = 'playing';
  pausedFor = 0;
  G.reset(seed);
  sceneStartedAt = performance.now();
  draw(lastTime);
  ui.objects.querySelector('[data-primary]')?.focus();
}
// Reset abandons the run and returns to the ready screen; the start control begins the next one.
function reset() {
  paused = false;
  acted = false;
  flow = 'ready';
  pausedFor = 0;
  G.reset(seed);
  sceneStartedAt = performance.now();
  dirty = true;
  draw(lastTime);
  ui.start.focus();
}
ui.start.onclick = start;
ui.pause.onclick = () => pause(true);
ui.resume.onclick = () => pause(false);
ui.restart.onclick = restart;
ui.reset.onclick = ui['end-reset'].onclick = reset;
document.addEventListener('keydown', (event) => {
  if (event.repeat || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Escape') { pause(flow === 'playing'); return; }
  if (flow === 'ready' && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); start(); return; }
  if ((flow === 'paused' || flow === 'ended') && event.key.toLowerCase() === 'r') { reset(); return; }
});

function frame(now) {
  const dt = Math.min(now - lastTime, 100);
  lastTime = now;
  if (flow === 'playing' && !document.hidden) {
    if (!fast && acted && scene.clock && G.status() === 'playing') {
      wallClock += dt;
      const cost = Math.min(kernel.S.time, config.rework) * 7000;
      if (wallClock >= cost) {
        // Idle play consumes the same budget as the Wait control. Timers run only in live play.
        const round = kernel.S.round;
        G.step('wait');
        wallClock = kernel.S.round === round ? wallClock - cost : 0;
        if (sound) playCue('miss', palette.wave);
      }
    }
  }
  draw(now);
  requestAnimationFrame(frame);
}

function tutorialStrings() {
  return { ...dictionary[lang], goal: t('goal', kernel.S) };
}

try {
  for (const locale of ['en', 'zh-CN']) {
    const response = await fetch('./i18n/' + locale + '.json');
    if (!response.ok) throw new Error('Locale could not load: ' + locale);
    dictionary[locale] = await response.json();
  }
  G.reset(seed);
  guidance = createTutorial({ script: presentation.tutorial, strings: tutorialStrings(), onReplay: restart });
  draw(0);
  window.__GA_READY__ = true;
  requestAnimationFrame(frame);
} catch (error) {
  ui.news.textContent = error.message;
  throw error;
}
