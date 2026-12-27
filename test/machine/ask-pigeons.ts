import { init } from 'z3-solver';
import { Smt, SolverTurns } from '../../src/smt/smt.ts';

// Asks one question that takes the solver about a second on an idle machine, and prints the answer and the steps that it took.
// 10 pigeons do not fit in 9 holes, one in each.
const { Context, Z3 } = await init();
const z3 = Context('main');
const smt = new Smt(z3, new SolverTurns(Z3));
const pigeons = Array.from({ length: 10 }, (_, index) => index);
const holes = pigeons.slice(1);
const sits = (pigeon: number, hole: number) => smt.bool(`pigeon ${pigeon} in hole ${hole}`);
const housed = pigeons.map((pigeon) => smt.or(...holes.map((hole) => sits(pigeon, hole))));
const alone = holes.flatMap((hole) => pigeons.flatMap((pigeon) => pigeons.slice(pigeon + 1).map((other) => smt.or(smt.not(sits(pigeon, hole)), smt.not(sits(other, hole))))));

console.log('asking');
const answer = await smt.solve([...housed, ...alone], 3_000_000);
// The solver keeps one count for all its questions, and this was the only one.
console.log(answer.constructor.name, new z3.Solver().statistics().get('rlimit count'));
// The solver keeps threads that never end.
process.exit(0);
