import { writeSync } from 'node:fs';
import { createRequire } from 'node:module';

// Loaded before the checker, this stands for a machine that is far too slow: the solver is the real one, but its clock ends each question after 1 ms.
// It prints the clock that the checker asked for to the error output.
// The checker sets that clock from the step limit, and offers no way to set it apart. So the change is made in the solver's package, which is outside the project.
const solver = createRequire(import.meta.url)('z3-solver') as typeof import('z3-solver');
const { init } = solver;
Object.assign(solver, {
  init: async () => {
    const api = await init();
    const setNumber = api.Z3.params_set_uint;
    api.Z3.params_set_uint = (context, params, name, value) => {
      if (api.Z3.get_symbol_string(context, name) !== 'timeout') return setNumber(context, params, name, value);
      writeSync(2, `the checker asked for a clock of ${value} ms\n`);
      return setNumber(context, params, name, 1);
    };
    return api;
  },
});
