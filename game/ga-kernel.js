// Game-Anything kernel: turns a pure rules definition into window.__GA__.
// The random generator lives inside the state, so reset/snapshot/restore are exact for free.
(function () {
  function makeKernel(def, makeReset) {
    let S = null;
    const listeners = [];
    let quiet = false;
    const clone = (x) => JSON.parse(JSON.stringify(x));

    function rand() {
      S._rng = (S._rng + 0x6d2b79f5) >>> 0;
      let t = S._rng;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    const tools = {
      rand,
      int: (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1)),
      pick: (arr) => arr[Math.floor(rand() * arr.length)],
      chance: (p) => rand() < p,
      log: (text, kind) => { S.log.push({ t: S.turn, text, kind: kind || 'info' }); if (S.log.length > 60) S.log.shift(); },
    };
    const emit = (ev, a) => { if (!quiet) listeners.forEach((f) => f(ev, a)); };
    // A synchronous rules probe can suppress view notifications while it explores a snapshot.
    function withoutNotifications(run) {
      const previous = quiet;
      quiet = true;
      try { return run(); }
      finally { quiet = previous; }
    }

    function resetState(seed, setup, descriptor) {
      seed = (seed >>> 0) || 1;
      S = { _rng: Math.imul(seed, 2654435761) >>> 0, seed, turn: 0, log: [] };
      Object.assign(S, def.init(seed, tools));
      if (setup) setup(S);
      emit('reset', descriptor);
    }
    function status() { return def.status(S); }
    function legalActions() { return status() === 'playing' ? def.actions(S) : []; }
    function find(a) {
      const id = typeof a === 'string' ? a : a && a.id;
      return legalActions().find((x) => x.id === id);
    }
    function step(a) {
      const act = find(a);
      if (!act) return false;
      def.apply(S, act, tools);
      S.turn += 1;
      emit('step', act);
      return true;
    }
    return {
      def,
      on: (f) => listeners.push(f),
      get S() { return S; },
      api: {
        version: 1,
        withoutNotifications,
        reset: makeReset ? makeReset(resetState) : (seed) => resetState(seed),
        state: () => clone(S),
        status,
        legalActions: () => clone(legalActions()),
        step,
        progress: () => Math.max(0, Math.min(1, def.progress(S))),
        snapshot: () => clone(S),
        restore: (snap) => { S = clone(snap); emit('restore'); },
        actionTags: (a) => { const act = find(a); return act && def.tags ? def.tags(S, act) : []; },
        phase: () => (def.phase ? String(def.phase(S)) : 'all'),
      },
    };
  }
  window.GAKernel = makeKernel;
  if (typeof document !== 'undefined' && document.documentElement) watchForGame();

  function watchForGame() {
    const root = document.documentElement;
    const readyPanel = () => document.querySelector('[data-ga-run-ready]');
    const ownsFlow = () => root.dataset.gaFlow === 'off' ||
      [...document.querySelectorAll('[data-ga-ui="start"]')].some((start) => !readyPanel()?.contains(start));
    if (ownsFlow()) return;

    let api, controls;
    let state;
    let lastFrame, frameTime, frozenAt;
    let frozenDuration = 0;
    let inFrame = false;
    // Convert input timestamps to the same time base as the wrapped animation frames.
    const playTime = (now = performance.now()) => Math.max(0, (frozenAt ?? now) - frozenDuration);
    window.GAPlayTime = playTime;
    const requestFrame = window.requestAnimationFrame;
    // One native request per callback preserves cancellation and ordering. All callbacks
    // in a frame see the same timestamp, even if one of them pauses or resumes the game.
    if (requestFrame) window.requestAnimationFrame = (callback) => requestFrame.call(window, (now) => {
      if (now !== lastFrame) {
        frameTime = playTime(now);
        lastFrame = now;
      }
      inFrame = true;
      try { callback(frameTime); }
      finally { inFrame = false; }
      if (state === 'playing' && api && api.status() !== 'playing') setState('ended');
    });

    function setState(next) {
      if (state === next) return;
      const now = performance.now();
      // Let result-screen animations finish. Count frozen time even if no animation frame ran.
      if (next === 'ready' || next === 'paused') frozenAt ??= now;
      else if (frozenAt !== undefined) {
        frozenDuration += now - frozenAt;
        frozenAt = undefined;
      }
      state = next;
      root.dataset.gaState = next;
      controls.show(next);
      window.dispatchEvent(new Event('ga:run-state'));
    }

    const wrapped = new WeakSet();
    let resetArgs;
    let flowReset = false;
    // The flow's own Reset returns to Ready. A reset from the game or an agent starts a fresh round
    // in place, so a game's own Play or Retry control keeps working during and after a run.
    function restart() {
      flowReset = true;
      try { api.reset(...(resetArgs ?? [api.state().seed])); }
      finally { flowReset = false; }
    }
    function bind(game) {
      if (wrapped.has(game)) return;
      wrapped.add(game);
      const { step, reset, restore, withoutNotifications } = game;
      let probing = false;
      if (withoutNotifications) game.withoutNotifications = function (run) {
        const previous = probing;
        probing = true;
        try { return withoutNotifications.call(this, run); }
        finally { probing = previous; }
      };
      game.step = function (...args) {
        if (game !== api || probing) return step.apply(this, args);
        if (state === 'paused' || (state === 'ready' && inFrame)) return false;
        const result = step.apply(this, args);
        if (result && state === 'ready') setState('playing');
        if (result && game.status() !== 'playing') setState('ended');
        return result;
      };
      game.reset = function (...args) {
        const result = reset.apply(this, args);
        if (game === api && !probing) {
          resetArgs = args;
          setState(flowReset || state === 'ready' || state === 'paused' ? 'ready' : 'playing');
        }
        return result;
      };
      if (restore) game.restore = function (...args) {
        const result = restore.apply(this, args);
        if (game === api && !probing) {
          if (game.status() !== 'playing') setState('ended');
          else if (state === 'ended') setState('playing');
        }
        return result;
      };
    }

    Object.defineProperty(window, '__GA__', {
      configurable: true, enumerable: true,
      get: () => api,
      set(game) {
        if (api === game) return;
        api = game;
        if (!game || typeof game.step !== 'function' || typeof game.reset !== 'function') return;
        if (!controls) {
          // Markup may have been parsed after the kernel script, before publication.
          if (ownsFlow()) {
            if (requestFrame) window.requestAnimationFrame = requestFrame;
            delete window.GAPlayTime;
            Object.defineProperty(window, '__GA__', { value: game, writable: true, configurable: true, enumerable: true });
            return;
          }
          controls = flowControls(setState, restart, readyPanel());
          if (!document.querySelector('[data-ga-turn]')) root.dataset.gaTurn = 'turn';
        }
        resetArgs = undefined;
        bind(game);
        setState('ready');
      },
    });
  }

  function flowControls(setState, restart, authoredReady) {
    const root = document.documentElement;
    const host = document.createElement('div');
    host.dataset.gaFlowControls = '';
    const style = document.createElement('style');
    style.textContent = `
      [data-ga-flow-controls] { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
      [data-ga-flow-controls]::before { content: ''; position: fixed; inset: 0; background: rgba(0,0,0,0.01); }
      [data-ga-flow-controls] [hidden] { display: none !important; }
      [data-ga-flow-controls] .ga-panel {
        position: absolute; inset: 50% auto auto 50%; transform: translate(-50%, -50%);
        box-sizing: border-box; margin: 0; width: min(24rem, 92vw); max-height: 86dvh; overflow: auto;
        padding: var(--ga-space-lg, 1rem); background: var(--ga-surface, revert); color: var(--ga-ink, revert);
        pointer-events: auto; overflow-wrap: anywhere;
      }
      [data-ga-flow-controls] :is(h2, p) { margin: 0 0 var(--ga-space-md, .75rem); }
      [data-ga-run-ready][hidden], #pause[hidden], #end-reset[hidden] { display: none !important; }
      [data-ga-flow-controls] button { min-height: 44px; min-width: 44px; pointer-events: auto; }
      [data-ga-flow-controls] button + button { margin-inline-start: var(--ga-space-sm, .5rem); }
      [data-ga-flow-controls] > button { position: absolute; inset-inline-end: var(--ga-space-sm, .5rem); top: 25%; }
    `;
    document.head.append(style);

    function element(tag, parent) {
      const el = document.createElement(tag);
      parent.append(el);
      return el;
    }
    function panel() {
      const el = element('dialog', host);
      el.className = 'ga-panel';
      el.setAttribute('aria-modal', 'true');
      el.open = true;
      return el;
    }
    function button(parent, name, action, existing) {
      const el = existing ?? element('button', parent);
      el.type = 'button';
      el.classList.add('ga-button');
      el.dataset.gaUi = name;
      el.addEventListener('click', (event) => {
        if (name === 'pause' && existing) event.stopImmediatePropagation();
        else event.stopPropagation();
        action();
      }, { capture: name === 'pause' && Boolean(existing) });
      return el;
    }
    const play = () => setState('playing');
    const pause = button(host, 'pause', () => setState('paused'), document.querySelector('button#pause'));
    const ready = authoredReady ?? panel();
    const title = ready.querySelector('h2') ?? element('h2', ready);
    const goal = ready.querySelector('[data-ga-goal]') ?? element('p', ready);
    const rules = ready.querySelector('#rules') ?? element('p', ready);
    const start = button(ready, 'start', play, ready.querySelector('[data-ga-ui="start"]'));
    const menu = authoredReady ? document.querySelector('#menu') : panel();
    const heading = menu.querySelector('h2') ?? element('h2', menu);
    const resume = button(menu, 'resume', play, menu.querySelector('[data-ga-ui="resume"]'));
    const reset = button(menu, 'reset', restart, menu.querySelector('[data-ga-ui="reset"]'));
    const endReset = button(host, 'reset', restart, authoredReady && document.querySelector('#end-reset'));
    for (const dialog of [ready, menu]) {
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
    }
    (document.body || root).append(host);

    const strings = {
      en: { title: 'Ready to play', goal: 'Follow the prompts in the game.',
        first: 'Start with Enter or Space.', second: 'Press Esc to pause or resume.',
        start: 'Start', pause: 'Pause', heading: 'Paused', resume: 'Resume', reset: 'Restart', endReset: 'Back to start' },
      zh: { title: '准备开始', goal: '跟随游戏提示完成目标。',
        first: '按回车键或空格键开始。', second: '按 Esc 暂停或继续。',
        start: '开始', pause: '暂停', heading: '已暂停', resume: '继续', reset: '重来', endReset: '返回开始' },
    };
    const sourceTitle = [...document.querySelectorAll('[data-ga-copy="title"]')].find((el) => !ready.contains(el));
    const sourceGoal = [...document.querySelectorAll('[data-ga-goal], #goal, #brief')].find((el) => !ready.contains(el));
    function translate() {
      const copy = /^zh/i.test(root.lang) ? strings.zh : strings.en;
      title.textContent = sourceTitle?.textContent.trim() || document.title || copy.title;
      goal.textContent = sourceGoal?.textContent.trim() || copy.goal;
      rules.textContent = `${copy.first} ${copy.second}`;
      for (const [key, el] of Object.entries({ start, pause, heading, resume, reset })) {
        if (el.textContent !== copy[key]) el.textContent = copy[key];
      }
      endReset.textContent = copy.endReset;
      ready.setAttribute('aria-label', title.textContent);
      menu.setAttribute('aria-label', heading.textContent);
    }
    const observer = new MutationObserver(translate);
    observer.observe(root, { attributes: true, attributeFilter: ['lang'] });
    for (const source of [sourceTitle, sourceGoal, document.querySelector('title')]) {
      if (source) observer.observe(source, { childList: true, subtree: true, characterData: true });
    }
    translate();

    const allowed = '[data-ga-ui="start"], [data-ga-ui="pause"], [data-ga-ui="resume"], [data-ga-ui="reset"], [data-ga-locale-switch], #mute, #sound, .toggles';
    function gate(event) {
      const state = root.dataset.gaState;
      const control = event.target.closest?.(allowed);
      let action;
      if (event.type === 'keydown' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === 'Escape' && state === 'playing') action = () => setState('paused');
        if (event.key === 'Escape' && state === 'paused') action = play;
        if (event.key.toLowerCase() === 'r' && state === 'paused') action = () => reset.click();
        if (event.key.toLowerCase() === 'r' && state === 'ended') action = restart;
        if ((event.key === 'Enter' || event.key === ' ') && state === 'ready' && (!control || control === start)) action = play;
      }
      if (action) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) action();
      } else if (state === 'ready' || state === 'paused') {
        // Keep native menu navigation available while blocking gameplay listeners.
        const menuField = state === 'paused' && event.target.closest?.('input, select, label') && menu.contains(event.target);
        if (menuField) return;
        if (event.type === 'keydown' || !control) {
          if (!control && event.key !== 'Tab') event.preventDefault();
          event.stopImmediatePropagation();
        }
      }
    }
    for (const type of ['keydown', 'pointerdown', 'click']) window.addEventListener(type, gate, true);

    return {
      show(state) {
        if (state === 'playing' && (ready.contains(document.activeElement) || menu.contains(document.activeElement))) {
          document.activeElement.blur();
        }
        ready.hidden = state !== 'ready';
        menu.hidden = state !== 'paused';
        pause.hidden = state !== 'playing';
        endReset.hidden = state !== 'ended';
        if (state === 'ready') start.focus({ preventScroll: true });
        if (state === 'paused') resume.focus({ preventScroll: true });
      },
    };
  }
})();
