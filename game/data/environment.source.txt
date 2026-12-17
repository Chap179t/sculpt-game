  const cap = (value, limit) => Math.max(0, Math.min(limit, value));
  const wait = { id: 'wait', type: 'wait', idle: true };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const tiers = [0, 1, 2];
  const initial = (seed, tier, offset = 0) => ({
    seed, tier, offset, round: 0, last: '', notice: '', good: 0, bad: 0, events: [],
  });
  const result = (S, id, notice, passed) => {
    S.last = id;
    S.notice = notice;
    S.events = [notice];
    S.ok = passed;
    if (['roundLate', 'fightLost', 'notConnected', 'tooWeak', 'overBudget', 'crewMovedOn'].includes(notice)) S.lastFailure = notice;
  };
  const tags = (correct) => [correct ? 'K1:follow' : 'K1:violate'];

  function register(game) {
    const status = (S) => S.round < config.rounds ? 'playing' : S.good >= S.target ? 'won' : 'lost';
    window.GAME_RULES = {
      ...game, status,
      config,
      init(seed, tools) { return game.start(initial(seed, config.browserTier), tools.rand); },
      progress(S) { return cap((S.good + game.advantage(S)) / S.target, 1); },
      env: {
        observe: game.observe,
        task({ difficulty }, random) {
          return { tier: tiers[difficulty], offset: 1 + Math.floor(random() * 31) };
        },
        setup(S, task) {
          // The kernel and task generator have separate seeded streams.
          let word = (S.seed ^ Math.imul(task.spec.offset, 2654435761)) >>> 0;
          const random = () => {
            word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
            return word / 4294967296;
          };
          Object.assign(S, game.start(initial(S.seed, task.spec.tier, task.spec.offset), random));
        },
        verify(S) {
          const outcome = status(S);
          return { success: outcome === 'won', outcome, score: S.good,
            metrics: { completed: S.round, successful: S.good, failed: S.bad, target: S.target } };
        },
        counterfactual(S) {
          // Future rounds are stored privately. Alter their sequence and the unused RNG
          // without touching what the player can see in the active round.
          return [{ ...clone(S), _rng: S._rng ^ 311,
            future: S.future.map((round) => game.alternate(clone(round))) }];
        },
      },
    };
  }
