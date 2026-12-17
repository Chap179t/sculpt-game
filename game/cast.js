import { oval, rect, line } from './draw.js';

export function person(c, x, feet, h, p, { index = 0, time = 0, state = 'idle', facing = 1 } = {}) {
  const moving = state === 'walk' || state === 'work' || state === 'celebrate';
  const pace = Math.sin(time * (moving ? 15 : 3) + index * 2);
  const rise = Math.max(0, pace) * (moving ? 5 : 2);
  const coat = [p.accent, p.success, p.mid][index % 3];
  const skin = [p.surface, p.ground, p.surface][index % 3];
  oval(c, x, feet, h * .29, h * .064, p.ink + '48');
  c.save();
  c.translate(x, feet);
  c.scale(h / 100 * facing, h / 100);
  c.translate(state === 'fail' ? -4 : 0, -rise);
  line(c, [[-8, -36], [-10 + pace * 5, -13], [-15 + pace * 6, -2]], p.ink, 9);
  line(c, [[8, -36], [12 - pace * 5, -13], [16 - pace * 6, -2]], p.night, 9);
  rect(c, -21, -77, 41, 49, p.ink, [12, 14, 4, 4]);
  rect(c, -16, -72, 35, 39, coat, [12, 12, 4, 4]);
  line(c, [[-11, -67], [-3, -48], [12, -50]], p.surface + '85', 3);
  line(c, [[11, -66], [20, -48 - pace * 5], [32, -51 - pace * 7]], coat, 9);
  rect(c, 27, -57 - pace * 7, 10, 12, p.ink, 2);
  rect(c, 30, -55 - pace * 7, 5, 8, p.surface, 1);
  oval(c, 0, -86, 15, 14, p.ink);
  oval(c, 4, -84, 12, 10, skin);
  line(c, [[-14, -92], [-5, -99], [11, -97], [18, -91]], coat, 6);
  oval(c, 10, -85, 2, 2, p.ink);
  c.restore();
  return { x, y: feet - h - rise * (h / 100), height: h, state };
}

export function createCast(label, cues, t, fallback) {
  const bubble = label('', { x: 0, y: 0 }, { style: 'speech', attrs: { 'aria-hidden': 'true' } });
  const portrait = document.createElement('canvas');
  portrait.width = portrait.height = 25;
  const speech = document.createElement('span');
  speech.dataset.gaLifeLine = '';
  bubble.append(portrait, speech);
  const cueTurn = ({ speaker, to, line }) => ({
    speaker: cues.cast[speaker].actor, to: cues.cast[to]?.actor, line,
  });
  const opening = cues ? [...cues.exchange.opening.map(cueTurn), ...(fallback.extra ?? [])] : fallback.opening;

  return ({ S, time, age, width, actors, palette, status }) => {
    let cue;
    const duration = opening.length > 2 ? 1.02 : 1.45;
    if (S.turn === 0 && time < opening.length * duration) {
      const i = Math.floor(time / duration);
      cue = { ...opening[i], key: 'opening-' + i, kind: 'exchange' };
    } else if (age < 1550 && S.turn > 0) {
      const reply = cues?.exchange.replies[S.notice];
      const matched = fallback.reply?.(S);
      const mood = S.ok ? 'dry' : 'warm';
      const bark = cues?.barks[mood];
      cue = reply && matched ? cueTurn(reply) : bark
        ? { speaker: cues.cast[bark.speaker].actor, line: bark[S.ok ? 'success' : 'failure'] }
        : fallback.bark;
      cue = { ...cue, key: 'turn-' + S.turn, kind: 'bark' };
    }
    const actor = cue && actors.find(({ id }) => id === cue.speaker);
    bubble.hidden = !actor || status !== 'playing';
    if (bubble.hidden) return;
    const id = cue.key + '-' + cue.line;
    if (bubble.dataset.gaLifeSpeech !== id) {
      speech.textContent = t(cue.line);
      Object.assign(bubble.dataset, { gaLifeSpeech: id, speaker: actor.id, kind: cue.kind,
        recipient: cue.to ?? '', exchange: cue.group ?? 'first-contact' });
      const c = portrait.getContext('2d');
      rect(c, 0, 0, 25, 25, palette.mid, 4);
      oval(c, 13, 14, 8, 8, palette.surface);
      line(c, [[5, 10], [10, 5], [21, 8]], palette.ink, 4);
      oval(c, 16, 13, 1.4, 1.6, palette.ink);
    }
    const half = bubble.offsetWidth / 2;
    const center = Math.min(width - half - 5, Math.max(half + 5, actor.x));
    bubble.style.left = Math.round(center) + 'px';
    bubble.style.top = Math.round(actor.y - 4) + 'px';
    bubble.style.setProperty('--tail', Math.round(actor.x - center) + 'px');
  };
}

export function depth(x, y, mode = 'layered') {
  return { mode, origin: { x, y }, across: { x: x + 30, y: y - 4 },
    away: { x: x + 7, y: y - 21 }, raised: { x, y: y - 31 } };
}
