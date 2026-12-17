const string = (value) => typeof value === 'string' && value.trim().length > 0;
const copy = (table, key) => {
  const value = table && Object.hasOwn(table, key) && table[key];
  if (!string(value)) throw new TypeError(`Missing tutorial string "${key}"`);
  return value;
};

export function validateScript(script, table) {
  if (script?.version !== 1 || !Array.isArray(script.steps)) {
    throw new TypeError('Expected tutorial version 1 and a steps array');
  }
  if (script.steps.length === 0) return;
  if (!string(script.goal)) throw new TypeError('Tutorial requires a goal key');
  copy(table, script.goal);
  for (const key of ['tutorial.skip', 'tutorial.replay']) copy(table, key);
  for (const [index, step] of script.steps.entries()) {
    if (!step || ![step.action, step.prompt, step.confirm].every(string) ||
        (step.target !== undefined && !string(step.target))) {
      throw new TypeError(`Invalid tutorial step at index ${index}`);
    }
    copy(table, step.prompt);
    copy(table, step.confirm);
  }
}

export function domTarget(root) {
  return (id) => {
    const node = root.querySelector(`[data-ga-action="${CSS.escape(id)}"]`);
    if (!node?.getClientRects().length || node.matches(':disabled, [aria-disabled="true"]') ||
        getComputedStyle(node).visibility !== 'visible') return null;
    return node.getBoundingClientRect();
  };
}

function visibleRect(rect, width, height) {
  if (!rect || ![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) return null;
  const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  const right = Math.min(width, rect.right), bottom = Math.min(height, rect.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function place(node, anchor, keepClear, width, height, preferAbove = false) {
  const gap = 14, margin = 8;
  const w = node.offsetWidth, h = node.offsetHeight;
  const x = (anchor.left + anchor.right - w) / 2;
  const y = (anchor.top + anchor.bottom - h) / 2;
  const candidates = [
    [x, anchor.top - h - gap], [x, anchor.bottom + gap],
    [anchor.right + gap, y], [anchor.left - w - gap, y],
  ];
  let best;
  for (const [index, [rawX, rawY]] of candidates.entries()) {
    const left = Math.min(Math.max(margin, rawX), Math.max(margin, width - w - margin));
    const top = Math.min(Math.max(margin, rawY), Math.max(margin, height - h - margin));
    const bounds = { left, top, right: left + w, bottom: top + h };
    const overlap = keepClear.reduce((area, r) => {
      const dx = Math.max(0, Math.min(bounds.right, r.right) - Math.max(bounds.left, r.left));
      const dy = Math.max(0, Math.min(bounds.bottom, r.bottom) - Math.max(bounds.top, r.top));
      return area + dx * dy;
    }, 0);
    const centerX = (anchor.left + anchor.right) / 2;
    const centerY = (anchor.top + anchor.bottom) / 2;
    const distance = Math.hypot(Math.max(left - centerX, centerX - bounds.right, 0),
      Math.max(top - centerY, centerY - bounds.bottom, 0));
    const sidePenalty = preferAbove && index > 0 ? 100 : 0;
    const score = overlap * 10 + distance + sidePenalty + Math.hypot(left - rawX, top - rawY) * .25;
    if (!best || score < best.score) best = { bounds, score };
  }
  put(node, best.bounds.left, best.bounds.top);
  return best.bounds;
}

function put(node, x, y) {
  const left = `${Math.round(x)}px`;
  const top = `${Math.round(y)}px`;
  if (node.style.left !== left) node.style.left = left;
  if (node.style.top !== top) node.style.top = top;
}

export function createTutorial({ mount = document.body, script, strings, targetFor, onReplay }) {
  validateScript(script, strings);
  if (!script.steps.length) return null;
  const resolveTarget = targetFor ?? domTarget(mount.ownerDocument);
  const targetId = (step) => step.target ?? step.action;
  const goalText = script.goal;
  const steps = script.steps.map((step) => ({ ...step }));
  if (typeof onReplay !== 'function') throw new TypeError('Tutorial replay requires a game reset callback');

  const doc = mount.ownerDocument;
  const view = doc.defaultView;
  function element(tag, className, parent) {
    const node = doc.createElement(tag);
    node.className = className;
    parent.append(node);
    return node;
  }

  const layer = element('div', 'ga-tutorial', mount);
  const spot = element('div', 'ga-tutorial__spot', layer);
  spot.setAttribute('aria-hidden', 'true');
  const cue = element('span', 'ga-tutorial__cue', spot);
  const goal = element('p', 'ga-tutorial__goal ga-card', layer);
  goal.dataset.gaGoal = '';
  const prompt = element('p', 'ga-tutorial__prompt ga-tooltip', layer);
  const confirmation = element('p', 'ga-tutorial__confirmed ga-toast', layer);
  confirmation.dataset.tone = 'success';
  const controls = element('div', 'ga-tutorial__controls', layer);
  const toggle = element('button', 'ga-tutorial__toggle ga-button', controls);
  toggle.type = 'button';
  const live = element('div', 'ga-tutorial__live', layer);
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');

  let index = 0;
  let skipped = false;
  let disposed = false;
  let frame = 0;
  let lastTarget = null;
  let confirmedTarget = null;
  const current = () => !skipped && steps[index];
  const previous = () => !skipped && steps[index - 1];

  function layout() {
    const width = view.innerWidth, height = view.innerHeight;
    const active = current(), done = previous();
    const activeRect = active ? visibleRect(resolveTarget(targetId(active)), width, height) : null;
    spot.hidden = prompt.hidden = !activeRect;
    const header = [controls, goal].filter((node) => !node.hidden).map((node) => node.getBoundingClientRect());
    let promptRect;
    if (activeRect) {
      lastTarget = activeRect;
      const { left, top, right, bottom } = activeRect;
      put(spot, left, top);
      const spotWidth = `${Math.round(right - left)}px`;
      const spotHeight = `${Math.round(bottom - top)}px`;
      if (spot.style.width !== spotWidth) spot.style.width = spotWidth;
      if (spot.style.height !== spotHeight) spot.style.height = spotHeight;
      promptRect = place(prompt, activeRect, [activeRect, ...header], width, height);
      const useRight = width - right >= 24;
      const cueSide = useRight ? 'right' : 'left';
      if (cue.dataset.side !== cueSide) cue.dataset.side = cueSide;
    }
    if (done) {
      const liveRect = visibleRect(resolveTarget(targetId(done)), width, height);
      const bounds = liveRect ?? visibleRect(confirmedTarget, width, height);
      const anchor = bounds ?? { left: width / 2, right: width / 2, top: height * .72, bottom: height * .72 };
      place(confirmation, anchor, [activeRect, promptRect, ...header].filter(Boolean), width, height, true);
    }
  }

  function follow() {
    layout();
    frame = view.requestAnimationFrame(follow);
  }

  function render() {
    const active = current(), done = previous();
    goal.hidden = !active;
    goal.textContent = copy(strings, goalText);
    prompt.textContent = active ? copy(strings, active.prompt) : '';
    if (active) prompt.dataset.gaPrompt = active.action;
    else delete prompt.dataset.gaPrompt;
    confirmation.hidden = !done;
    confirmation.textContent = done ? copy(strings, done.confirm) : '';
    if (done) confirmation.dataset.gaConfirmed = done.action;
    else delete confirmation.dataset.gaConfirmed;
    const controlKey = active ? 'tutorial.skip' : 'tutorial.replay';
    toggle.textContent = copy(strings, controlKey);
    toggle.dataset.tutorialControl = active ? 'skip' : 'replay';
    live.textContent = [confirmation.textContent, prompt.textContent].filter(Boolean).join(' ');
    view.cancelAnimationFrame(frame);
    if (active) follow();
    else layout();
  }

  function start() {
    if (disposed) return;
    index = 0;
    skipped = false;
    lastTarget = confirmedTarget = null;
    render();
  }

  function skip() {
    if (disposed) return;
    skipped = true;
    render();
  }

  function replay() {
    if (disposed) return;
    onReplay();
    start();
  }

  toggle.addEventListener('click', () => current() ? skip() : replay());
  const relayout = () => layout();
  view.addEventListener('resize', relayout);
  start();

  return {
    actionApplied(id) {
      const step = current();
      if (disposed || !step || step.action !== id) return false;
      confirmedTarget = lastTarget;
      lastTarget = null;
      index++;
      render();
      return true;
    },
    start, skip, replay,
    setStrings(table) {
      if (disposed) return;
      validateScript({ version: 1, goal: goalText, steps }, table);
      strings = table;
      render();
    },
    destroy() {
      disposed = true;
      view.cancelAnimationFrame(frame);
      view.removeEventListener('resize', relayout);
      layer.remove();
    },
  };
}
