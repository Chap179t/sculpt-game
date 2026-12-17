import { backdrop, line, oval, poly, rect, seeded, sparks } from './draw.js';
import { createCast, depth, person } from './cast.js';
import style from './art-settings.js';

export const quotaKey = 'quotaBoard';
export const roundKey = 'boardShift';
export const firstAction = 'place-1-0';
export const winKey = 'boardWin';
export const lossKey = 'boardMiss';
export const opening = ({ locale }) => locale.tip;

const isWater = style.slots.pieces === 'pipe';
const isBridge = style.slots.pieces === 'beam';
const icons = style.slots.symbols;
const siteCast = {
  opening: [
    { speaker: 'stock-keeper', to: 'wire-crew', line: 'siteReady' },
    { speaker: 'wire-crew', to: 'stock-keeper', line: 'newRoute' },
  ],
  bark: { speaker: 'lamp-keeper', line: 'siteReady' },
  reply: (S) => S.turn === 2 && /^place-1-/.test(S.last),
};
let speak;
let latest;
window.__GA_LIFE__ = () => latest;

function geometry({ w, h, phone }, n) {
  const span = Math.min(w * (phone ? .665 : .70), 850);
  const width = span / (n - 1);
  const height = Math.min(h * (phone ? .128 : .14), 120);
  const mx = w / 2, my = h * (phone ? .53 : .53);
  return { w, h, phone, width, height, mx, my, span,
    p: (col, row) => [mx - span / 2 + col * width, my + (row - 1) * height] };
}
function candidates(S, legal) {
  return Array.from(legal).filter((id) => id.startsWith('place-')).map((id) => {
    const [, row, kind] = id.split('-');
    return { id, row: Number(row), kind: Number(kind) };
  });
}
export function view({ S, config, layout, status, t, locale, tutorial, button, label, stat, legal, cues }) {
  if (status !== 'playing') { speak = null; return; }
  speak = createCast(label, cues, t, siteCast);
  const g = geometry(layout, config.length);
  const meter = stat(t('budget', S), { style: 'budget',
    meter: { max: S.budget, threshold: 1, now: S.budget - S.cost, title: t('budget', { cost: '', budget: '' }),
      key: 'budget', warn: S.cost >= S.budget ? '!' : '' } });
  meter.dataset.gaTurn = 'turn';
  stat(t('moves', { n: Math.max(0, config.moves[S.tier] - S.moves) }));
  stat(t('stars', { n: S.stars }));
  label(locale.names[0], { x: g.phone ? 36 : g.mx - g.span / 2 - 64, y: g.my + 45 }, { style: 'endpoint' });
  label(locale.names[1], { x: g.phone ? g.w - 36 : g.mx + g.span / 2 + 64, y: g.my + 45 }, { style: 'endpoint' });
  if (S.review) {
    label(t('stars', { n: S.lastGrade.stars }), { x: g.mx, y: g.h * .70 }, { style: 'job-grade' });
    if (S.lastGrade.stars) {
      label(t(isBridge ? 'bridgeLive' : isWater ? 'pipesLive' : 'relaysLive'),
        { x: g.mx, y: g.h * .36 }, { style: 'endpoint' });
    }
    button('next', t('boardNext'), { x: g.mx, y: g.h * .79 }, { style: 'primary-control', hot: true, symbol: '→' });
  }
  const current = S.path.length;
  const picks = candidates(S, legal);
  for (const { id, row, kind } of picks) {
    const [x, y] = g.p(current, row);
    const off = g.phone ? 27 : g.h < 500 ? 52 : 49;
    const prompt = tutorial && row === 1 && kind === S.turn;
    const labelText = g.phone ? String(config.cost[kind]) : locale.objects[kind] + ' ' + config.cost[kind];
    const aria = t('piece', { name: locale.objects[kind], row: row + 1, cost: config.cost[kind] });
    button(id, labelText, { x: x + (kind ? off : -off), y, w: g.phone ? 44 : 94 },
      { style: 'piece ' + (kind ? 'reinforced' : 'standard'), symbol: icons[kind], hot: prompt, label: aria,
        prompt: prompt ? t(S.turn === 0 ? 'first' : 'next') : null });
  }
  if (!S.review) {
    label(locale.objects.map((part, i) => icons[i] + ' ' + part + ' ' + config.cost[i]).join('  /  '),
      { x: g.mx, y: g.h * (g.phone ? .731 : .78), w: g.phone ? 306 : 360 }, { style: 'legend' });
    for (const [id, name, x] of [['undo', 'undo', .21], ['test', 'test', .50]]) {
      if (legal.has(id)) button(id, t(name), { x: g.w * x, y: g.h * (g.phone ? .82 : .87) },
        { style: 'primary-control', hot: id === 'test' && current === config.length, symbol: id === 'test' ? '▶' : '↶' });
    }
  }
  button('wait', t('waitBoard'), { x: g.w - (g.phone ? 46 : 72), y: g.h - (g.phone ? 109 : 53) },
    { style: 'idle', object: false });
}

function tree(c, x, y, k, p, seed, time) {
  const sway = Math.sin(time * 1.31 + seed) * k * .11;
  oval(c, x + k * .51, y, k * .79, k * .23, p.night + '55');
  line(c, [[x, y], [x, y - k * 1.24]], p.ink, k * .14);
  for (const [layer, shift, size] of [[0, -.35, .66], [1, .35, .62], [2, 0, .76]]) {
    const xx = x + k * shift + sway;
    const yy = y - k * (.83 + layer * .28);
    const fill = layer === 0 ? p.night : layer === 2 ? p.mid : p.success;
    if (p.pack === 'cozy-pixel') {
      const step = k * .24;
      rect(c, xx - k * size, yy - step, k * size * 2, step * 3, fill);
      rect(c, xx - k * size * .74, yy - step * 2, k * size * 1.48, step * 4, fill);
    } else oval(c, xx, yy, k * size, k * .62, fill);
    oval(c, xx - k * .12, yy - k * .17, k * size * .74, k * .36, p.ground + '57');
  }
}

function terrain(c, g, p, time, motion) {
  const { w, h, my, height } = g;
  backdrop(c, w, h, p.sky, p.ground);
  const ridge = (i, level) => {
    const x = w * i / 18;
    return [x, h * (.24 + level * .075) + Math.sin(i * .51 + level) * h * .042 + seeded(i + level * 38) * h * .054];
  };
  for (let i = 0; i < 3; i++) {
    const slope = Array.from({ length: 19 }, (_, n) => ridge(n, i));
    poly(c, [...slope, [w, h], [0, h]], [p.mid, p.success, p.ground][i]);
    line(c, slope, p.surface + '68', 2);
  }
  for (let i = 0; i < 12; i++) {
    const x = w * seeded(32 + i), y = h * (.33 + i % 2 * .033);
    oval(c, x, y, 30, 5, p.night + '45');
    poly(c, [[x - 14, y], [x - 10, y - 15], [x + 3, y - 22], [x + 17, y - 13], [x + 22, y]],
      i % 2 ? p.ground : p.mid, p.ink + '70', 1.4);
  }
  const corridor = Array.from({ length: 21 }, (_, n) => {
    const x = w * n / 20;
    return [x, my + Math.sin(n * .37) * height * .37];
  });
  if (isWater || isBridge) {
    line(c, corridor, p.night, height * .87);
    line(c, corridor, p.mid, height * .72);
    line(c, corridor.map(([x, y]) => [x, y - height * .15]), p.surface + '60', 3);
  } else {
    line(c, corridor, p.night + '41', height * .61);
    line(c, corridor, p.surface, height * .48);
    line(c, corridor.map(([x, y]) => [x, y + height * .17]), p.ground, 4);
  }
  for (let i = 0; i < 165; i++) {
    const x = seeded(i * 7) * w, y = h * .28 + seeded(i * 3) * h * .68;
    if (Math.abs(y - my) > height * 1.48 && i < 68) {
      tree(c, x, y, Math.min(w, h) * (.012 + seeded(i + 41) * .044), p, i, time);
    } else if (Math.abs(y - my) > height * .43) {
      const length = 6 + i % 12;
      line(c, [[x, y], [x + length, y - 2]], i % 2 ? p.ink + '36' : p.surface + '91', 1 + i % 3);
    } else if (motion) {
      const xx = (x + time * (15 + i % 6)) % w;
      line(c, [[xx, y], [xx + 3 + i % 12, y]], p.surface + '8d', 1 + i % 2);
    }
  }
  for (let i = 0; i < 7; i++) {
    const x = w * (.07 + i * .145), y = my + height * (i % 2 ? 1.62 : -1.36);
    oval(c, x, y + 6, 17, 5, p.ink + '49');
    rect(c, x - 15, y - 7, 30, 9, p.mid, 2);
    line(c, [[x - 13, y - 4], [x + 14, y - 4]], p.surface + '98', 2);
  }
}
function node(c, x, y, p, rough, active, chosen, size) {
  const border = rough ? p.danger : p.ink;
  oval(c, x + 3, y + 6, size + 1, size + 1, p.ink + '36');
  if (isBridge) {
    poly(c, [[x, y - size * 1.31], [x + size * 1.22, y], [x, y + size * 1.31], [x - size * 1.22, y]],
      active ? p.surface : p.ground, border, chosen ? 5 : 2);
  } else {
    oval(c, x, y, size + 2, size + 2, border);
    oval(c, x, y, size - (chosen ? 3 : 0), size - (chosen ? 3 : 0), active ? p.surface : p.ground);
  }
  if (rough) {
    line(c, [[x - 7, y - 7], [x + 7, y + 7]], p.danger, 3);
    line(c, [[x + 7, y - 7], [x - 7, y + 7]], p.danger, 3);
  } else oval(c, x, y, chosen ? 7 : 3, chosen ? 7 : 3, chosen ? p.success : p.ink);
}
function endpoint(c, x, y, size, p, live, far) {
  if (isBridge) {
    poly(c, [[x - size, y + 22], [x, y - size * 1.6], [x + size, y + 22]], p.night, p.ink, 3);
    line(c, [[x - size * .58, y + 17], [x + size * .46, y + 17]], p.surface, 3);
  } else if (isWater) {
    rect(c, x - size * .62, y - size, size * 1.24, size * 1.55, p.ink, 5);
    rect(c, x - size * .5, y - size * .7, size, size, live ? p.accent : p.ground, 4);
    oval(c, x, y - size * .7, size * .48, size * .2, p.mid);
  } else if (far) {
    line(c, [[x, y + 21], [x, y - size]], p.ink, 6);
    oval(c, x, y - size, size * .72, size * .64, live ? '#ffe594' : p.ink);
    oval(c, x, y - size, size * .49, size * .45, p.surface);
  } else {
    rect(c, x - size * .65, y - size, size * 1.30, size * 1.5, p.ink, 5);
    poly(c, [[x + 5, y - size * .79], [x - size * .28, y - 5], [x, y - 5], [x - 5, y + size * .3],
      [x + size * .3, y - size * .27], [x + 2, y - size * .27]], p.surface);
  }
}
export function paint(c, { S, config, layout, p, time, motion, status, effect, age }) {
  const g = geometry(layout, config.length);
  terrain(c, g, p, time, motion);
  const arm = g.phone ? 26 : 65;
  const start = [g.mx - g.span / 2 - arm, g.my], end = [g.mx + g.span / 2 + arm, g.my];
  const building = !S.review && status === 'playing';
  const live = !building && Boolean(S.lastGrade.stars);
  if (building) for (let col = 0; col < config.length; col++) {
    for (let row = 0; row < 3; row++) {
      const cur = g.p(col, row);
      if (col === 0 && !S.path.length) line(c, [start, cur], p.ink + '28', 1.5);
      if (col === config.length - 1) line(c, [cur, end], p.ink + '28', 1.5);
      else if (col >= S.path.length - 1 && col < config.length - 1) for (let next = Math.max(0, row - 1); next <= Math.min(2, row + 1); next++) {
        line(c, [cur, g.p(col + 1, next)], p.ink + '35', 1.5);
      }
    }
  }
  const path = [start, ...S.path.map(({ row }, col) => g.p(col, row))];
  if (S.path.length === config.length) path.push(end);
  if (path.length > 1) {
    for (let i = 1; i < path.length; i++) {
      const kind = S.path[Math.min(i - 1, S.path.length - 1)].kind;
      const width = isBridge ? 23 : isWater ? 17 : 8;
      const tone = !building && !live ? p.danger : live ? (isBridge ? p.ground : p.success) : p.accent;
      const shifted = [path[i - 1], path[i]].map(([x, y]) => [x, y + 5]);
      line(c, shifted, p.ink + '65', width + (kind ? 10 : 4));
      line(c, [path[i - 1], path[i]], p.ink, width + (kind ? 6 : 4));
      line(c, [path[i - 1], path[i]], tone, width + (kind ? 2 : 0));
      if (isWater || live) line(c, [path[i - 1], path[i]], p.surface + '80', 2.5);
      if (isBridge) {
        const [x0, y0] = path[i - 1], [x1, y1] = path[i];
        for (let t = .1; t < 1; t += .18) {
          const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
          line(c, [[x, y - 8], [x, y + 8]], p.surface, 4);
        }
      }
    }
    if (live) for (let i = 0; i < (isBridge ? 3 : 9); i++) {
      const progress = ((time * (isBridge ? .16 : .36) + i / (isBridge ? 3 : 9)) % 1) * (path.length - 1);
      const index = Math.floor(progress), f = progress - index;
      const [a, b] = path.slice(index, index + 2);
      const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
      if (isBridge) {
        oval(c, x, y + 4, 14, 7, p.ink + '60');
        rect(c, x - 12, y - 7, 24, 11, i % 2 ? p.accent : p.success, 3);
        rect(c, x - 4, y - 10, 11, 7, p.surface, 2);
      } else {
        oval(c, x, y, 12, 5, p.surface + '55');
        oval(c, x + 2, y, 5, 3, p.surface);
      }
    }
  }
  if (building) for (let col = 0; col < config.length; col++) for (let row = 0; row < 3; row++) {
    if (col < S.path.length && S.path[col].row !== row) continue;
    node(c, ...g.p(col, row), p, S.board[col][row], S.path.length === col,
      S.path[col]?.row === row, g.phone ? 12 : 17);
  }
  endpoint(c, ...start, g.phone ? 14 : 29, p, true, false);
  endpoint(c, ...end, g.phone ? 14 : 29, p, live, true);
  if (live && !isWater && !isBridge) {
    const k = g.phone ? 14 : 29;
    const glow = c.createRadialGradient(end[0], end[1] - k, 4, end[0], end[1] - k, k * (2.8 + Math.sin(time * 3) * .16));
    glow.addColorStop(0, p.surface + 'c8');
    glow.addColorStop(1, p.surface + '00');
    oval(c, end[0], end[1] - k, k * 3, k * 3, glow);
  }
  if (live && isWater) for (let i = 0; i < 11; i++) {
    const f = (time * 1.8 + i * .2) % 1;
    oval(c, end[0] + f * 25, end[1] + f * f * 35 - 14, 3, 4, p.surface);
  }
  const pose = effect && age < 830 ? (live ? 'celebrate' : effect.good ? 'work' : 'fail') :
    motion && Math.sin(time * 3) > .8 ? 'walk' : 'idle';
  const k = (g.phone ? 57 : Math.min(95, g.h * .14));
  const actors = [
    ['wire-crew', g.mx - g.span * .36, g.my + g.height * .66],
    ['stock-keeper', g.mx - g.span * .32, g.my - g.height * .98],
    ['lamp-keeper', g.mx + g.span * .35, g.my + g.height * .99],
  ].map(([id, x, y], index) => ({
    id, role: 'npc', ...person(c, x, y, k, p, { index, time, state: pose, facing: index === 2 ? -1 : 1 }),
    revision: S.turn, action: effect?.id,
  }));
  latest = { depth: depth(g.mx, g.my, 'isometric'), actors };
  speak?.({ S, time, age, width: g.w, actors, palette: p, status });
  if (effect) {
    const point = path.at(-1) || start;
    sparks(c, ...point, age, effect.good ? p.surface : p.danger, g.phone ? .67 : 1.14);
  }
}
