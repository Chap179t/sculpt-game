  const rows = [0, 1, 2];
  const pieces = rows.flatMap((row) => [0, 1].map((kind) => ({ id: 'place-' + row + '-' + kind, type: 'piece-' + kind, row, kind })));
  const undo = { id: 'undo', type: 'undo' };
  const test = { id: 'test', type: 'test' };
  const cell = (S, row) => S.board[S.path.length][row];
  const grade = (S) => {
    if (S.path.length !== config.length) return { pass: false, why: 'notConnected', stars: 0 };
    if (S.weak > S.tolerance) return { pass: false, why: 'tooWeak', stars: 0 };
    if (S.cost > S.budget) return { pass: false, why: 'overBudget', stars: 0 };
    const spare = S.budget - S.cost;
    return { pass: true, why: 'networkLive', stars: S.weak ? 1 : spare >= config.reserve ? 3 : 2 };
  };
  function startBoard(S, board) {
    return Object.assign(S, { board, path: [], cost: 0, weak: 0, moves: 0,
      budget: config.budgets[S.tier] + board.filter((column) => column.every(Boolean)).length * config.extra,
      tolerance: config.tolerances[S.tier] });
  }
  function boardAt(random, index) {
    const spine = [1];
    for (let i = 1; i < config.length; i++) spine.push(cap(spine[i - 1] + Math.floor(random() * 3) - 1, 2));
    return spine.map((row, col) => rows.map((slot) => {
      if (index === 0) return slot === 1 ? Number(col === 1) : 1;
      return Number(slot === row ? (index > 3 && col === 1) : random() < config.roughness);
    }));
  }
  function rebuild(S) {
    S.cost = S.path.reduce((total, { kind }) => total + config.cost[kind], 0);
    S.weak = S.path.reduce((total, { row, kind }, col) => total + Number(S.board[col][row] && !kind), 0);
  }
  function leastRemainingCost(S, from = S.path.length, previous = S.path.at(-1)?.row) {
    // Work backward through compatible joins. Pressure on marked cells makes the
    // strong piece the cheapest safe option there.
    let suffix = [0, 0, 0];
    for (let col = config.length - 1; col >= from; col--) {
      suffix = S.board[col].map((rough, row) => config.cost[Number(rough)] +
        Math.min(...suffix.slice(Math.max(0, row - 1), row + 2)));
    }
    return Math.min(...(previous === undefined ? suffix : suffix.slice(Math.max(0, previous - 1), previous + 2)));
  }
  function finish(S, id) {
    const { pass, why, stars } = grade(S);
    const failed = id !== 'test' && !pass && S.path.length < config.length;
    S.lastGrade = { stars, cost: S.cost, weak: S.weak, length: S.path.length, path: clone(S.path) };
    S.good += Number(pass);
    S.bad += Number(!pass);
    S.stars += stars;
    S.round++;
    result(S, id, failed ? 'crewMovedOn' : why, pass);
    S.review = S.round < config.rounds;
  }
  register({
    start(S, random) {
      const future = Array.from({ length: config.rounds - 1 }, (_, index) => boardAt(random, index + 1));
      return startBoard({ ...S, future, target: config.targets[S.tier], stars: 0, review: false,
        lastGrade: { stars: 0, cost: 0, weak: 0, length: 0, path: [] } }, boardAt(random, 0));
    },
    alternate(board) { return board.map((column) => [...column].reverse()); },
    phase(S) { return S.round === 0 ? 'opening' : S.round < 4 ? 'commission' : 'handover'; },
    actions(S) {
      if (S.review) return [{ id: 'next', type: 'next' }, wait];
      const last = S.path.at(-1)?.row;
      const open = S.path.length === config.length ? [] : pieces.filter(({ row, kind }) => S.turn === 0 ? row === 1 || (row === 2 && !kind) : last === undefined || Math.abs(last - row) <= 1);
      return [...open, ...(S.path.length ? [undo, test] : []), wait];
    },
    tags(S, a) {
      if (a.id === 'test') return [S.path.length === config.length && S.cost <= S.budget ? 'K2:follow' : 'K2:violate'];
      if (a.row === undefined) return [];
      const next = S.path.length + 1;
      const remainder = S.tolerance === 0 ? leastRemainingCost(S, next, a.row) : (config.length - next) * config.cost[0];
      const withinBudget = S.cost + config.cost[a.kind] + remainder <= S.budget;
      return [...tags(!cell(S, a.row) || a.kind === 1), withinBudget ? 'K2:follow' : 'K2:violate'];
    },
    advantage(S) {
      if (S.review || S.weak > S.tolerance) return 0;
      const margin = S.budget - S.cost - leastRemainingCost(S);
      if (margin < 0) return 0;
      return Math.max(0, (S.path.length + 1) * .17 + Math.min(5, margin) * .009 - S.moves * .019);
    },
    observe(S) {
      return { round: S.round, good: S.good, bad: S.bad, target: S.target, board: S.board, path: S.path,
        cost: S.cost, weak: S.weak, moves: S.moves, budget: S.budget, tolerance: S.tolerance,
        stars: S.stars, review: S.review };
    },
    apply(S, a) {
      if (S.review) {
        startBoard(S, S.future.shift());
        S.review = false;
        result(S, a.id, 'newBoard', true);
        return;
      }
      if (a.id === 'test') { finish(S, a.id); return; }
      if (a.id === 'undo') {
        S.path.pop();
        rebuild(S);
        result(S, a.id, 'removed', true);
      } else if (a.id === 'wait') result(S, a.id, 'timeSpent', false);
      else {
        const safe = !cell(S, a.row) || a.kind === 1;
        S.path.push({ row: a.row, kind: a.kind });
        rebuild(S);
        result(S, a.id, safe ? 'placed' : 'weakPlaced', safe);
      }
      S.moves++;
      if (S.moves >= config.moves[S.tier]) finish(S, a.id);
    },
  });
