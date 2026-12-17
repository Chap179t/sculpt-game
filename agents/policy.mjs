function plan(config, board, start, last, tolerance) {
  if (start === board.length) return { cost: 0, row: last, kind: 0 };
  let best = { cost: Infinity };
  for (const [row, rough] of board[start].entries()) {
    if (last !== undefined && Math.abs(last - row) > 1) continue;
    for (const kind of [0, 1]) {
      const weak = Number(rough && !kind);
      if (weak > tolerance) continue;
      const cost = config.cost[kind] + plan(config, board, start + 1, row, tolerance - weak).cost;
      if (cost < best.cost) best = { row, kind, cost };
    }
  }
  return best;
}
const byId = (legal, id) => legal.find((action) => action.id === id)?.id;

export function chooseAction(config, { observation: S, legal }) {
  const { family } = config;
  if (family === 'room-management') return 'station-' + S.queue[S.guest][S.part];
  if (family === 'card-roguelite') {
    if (S.mode === 'route') return 'route-0';
    if (S.mode === 'reward') return S.round % 2 ? 'draft-0' : 'draft-' + Number(S.relic[0] > S.relic[1]);
    return byId(legal, 'card-' + S.hand.indexOf(config.counters[S.intent])) || legal[0].id;
  }
  if (S.review) return 'next';
  if (S.path.length === config.length) return 'test';
  const choice = plan(config, S.board, S.path.length, S.path.at(-1)?.row, Math.max(0, S.tolerance - S.weak));
  const desired = 'place-' + choice.row + '-' + choice.kind;
  return byId(legal, desired) || byId(legal, 'place-1-0') || legal[0].id;
}
