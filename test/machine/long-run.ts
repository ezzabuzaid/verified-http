import { createRequire } from 'node:module';

// Loaded before the checker, this stands for a run that asked questions for a long time: the solver is the real one, but its count of steps stands 1 million below the end of 32 bits.
// To get there with real questions takes about 23 minutes. The count is in the solver's package, which is outside the project.
const solver = createRequire(import.meta.url)('z3-solver') as typeof import('z3-solver');
const { init } = solver;
Object.assign(solver, {
  init: async () => {
    const api = await init();
    const read = api.Z3.stats_get_uint_value;
    api.Z3.stats_get_uint_value = (context, statistics, index) => {
      const value = read(context, statistics, index);
      return api.Z3.stats_get_key(context, statistics, index) === 'rlimit count' ? (value + 2 ** 32 - 1_000_000) >>> 0 : value;
    };
    return api;
  },
});
