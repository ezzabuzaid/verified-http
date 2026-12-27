import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Deadline } from '../src/host/deadline.ts';
import { startSmt, Undecided } from '../src/smt/smt.ts';
import { Census } from './census/census.ts';
import { Judge } from './census/judge.ts';
import { integer } from './census/kinds.ts';
import type { Kind } from './census/kinds.ts';
import { bare } from './census/snippet.ts';
import type { Snippet } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';
import type { Handler } from './census/snippet-loader.ts';

/** A checker that is wrong in a known way: it runs another body than the plain run. The real checker gets better, so no real snippet stays wrong. */
class WrongLoader extends SnippetLoader {
  readonly #body: string;

  constructor(body: string) {
    super();
    this.#body = body;
  }

  override rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    return super.rewritten({ ...snippet, body: this.#body }, kind);
  }
}

test('judge: it does not read `.then` of a result, so a checker that refuses the read does not hide what the snippet does', async () => {
  using loader = new SnippetLoader();
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  // The checker refuses a whole number plus a text. Here only a read of `.then` reaches that.
  const body = "return Object.defineProperty(new Set([1]), 'then', { get: () => v + 'x' });";

  const outcome = await judge.judge({ ...bare, kinds: [integer], body }, integer);

  assert.equal(outcome.describe(), 'FOLLOWED');
});

test('judge: a question that the solver does not answer is NOT DECIDED, counts as wrong, and names the limit', async () => {
  using loader = new SnippetLoader();
  const smt = await startSmt();
  // The solver is outside the project, and no question makes it run out of time in a short test.
  mock.method(smt, 'solve', async () => new Undecided('clock'));
  const judge = new Judge(smt, loader, new Deadline(5_000));
  const snippet = { ...bare, kinds: [integer], body: "return TEST(v) ? 'yes' : 'no';" };

  const outcome = await judge.judge(snippet, integer);

  assert.match(outcome.describe(), /^NOT DECIDED: request 1, v=0, w=1: the time limit ended a question to the solver/);
  assert.equal(new Census([{ snippet, kind: integer, outcome }]).wrong.length, 1);
});

test('judge: a path is REFUSED for the inputs that break its obligation', async () => {
  using loader = new SnippetLoader();
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[2, 5], [Number.MAX_SAFE_INTEGER, 2]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: 'return v * w;' }, large);

  assert.equal(outcome.describe(), 'REFUSED: request 2, v=9007199254740991, w=2: the checker cannot show that whole-number arithmetic stays exact (below 2^53)');
});

test('judge: an obligation of one path does not excuse a wrong result on another path', async () => {
  using loader = new WrongLoader("if (v < 10) return v * w; return 'wrong';");
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[Number.MAX_SAFE_INTEGER, 2]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: "if (v < 10) return v * w; return 'large';" }, large);

  assert.match(outcome.describe(), /^SILENT: request 1, v=9007199254740991, w=2: JavaScript 'large'; checker .* or 'wrong'$/);
});

test('judge: an input that breaks an obligation does not excuse a wrong result for the next input', async () => {
  using loader = new WrongLoader('return v * w + 1;');
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[Number.MAX_SAFE_INTEGER, 2], [2, 5]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: 'return v * w;' }, large);

  assert.match(outcome.describe(), /^SILENT: request 2, v=2, w=5: JavaScript 10; /);
});

test('judge: a response is compared by what a client sees of it', async () => {
  using loader = new WrongLoader("return c.text('wrong');");
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

  const outcome = await judge.judge({ ...bare, kinds: [integer], body: "return c.text('right');" }, integer);

  assert.equal(outcome.describe(), "SILENT: request 1, v=0, w=1: JavaScript [ 200, 'right', null, null ]; checker [ 200, 'wrong', null, null ]");
});
