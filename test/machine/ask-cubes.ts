import { startSmt, Undecided } from '../../src/smt/smt.ts';

// Asks for two cubes that add up to a cube, which no number of steps answers. The first argument is the step limit. Prints why the question ended, and the steps that it took.
const smt = await startSmt();
const [a, b, c] = [smt.int('a'), smt.int('b'), smt.int('c')];
const positive = [a, b, c].map((side) => side.gt(0));
const answer = await smt.solve([a.mul(a).mul(a).add(b.mul(b).mul(b)).eq(c.mul(c).mul(c)), ...positive], Number(process.argv[2]));

console.log(answer instanceof Undecided ? `${answer.describe()}: ${answer.used}` : answer.constructor.name);
// The solver keeps threads that never end.
process.exit(0);
