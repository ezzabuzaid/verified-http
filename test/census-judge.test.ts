import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from '@zukhruf/parameterized-test';
import { Deadline } from '../src/host/deadline.ts';
import { startSmt, Undecided } from '../src/smt/smt.ts';
import { Census } from './census/census.ts';
import { Judge } from './census/judge.ts';
import { date, decimal, integer, text } from './census/kinds.ts';
import type { Kind } from './census/kinds.ts';
import { bare } from './census/snippet.ts';
import type { Snippet } from './census/snippet.ts';
import { SnippetLoader } from './census/snippet-loader.ts';
import type { Handler } from './census/snippet-loader.ts';
import { MovingWorld } from './census/worlds.ts';

/** A checker with a known model: it runs another body than the plain run. The real checker gets better, so no real snippet stays wrong. */
class ModelLoader extends SnippetLoader {
  readonly #body: string;

  constructor(body: string) {
    super();
    this.#body = body;
  }

  override rewritten(snippet: Snippet, kind: Kind): Promise<Handler> {
    return super.rewritten({ ...snippet, body: this.#body }, kind);
  }
}

void test('judge: it does not read `.then` of a result, so a checker that refuses the read does not hide what the snippet does', async () => {
  using loader = new SnippetLoader();
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  // The checker refuses a whole number plus a text. Here only a read of `.then` reaches that.
  const body = "return Object.defineProperty(new Set([1]), 'then', { get: () => v + 'x' });";

  const outcome = await judge.judge({ ...bare, kinds: [integer], body }, integer);

  assert.equal(outcome.describe(), 'FOLLOWED');
});

void test('judge: a question that the solver does not answer is NOT DECIDED, counts as wrong, and names the limit', async () => {
  using loader = new SnippetLoader();
  const smt = await startSmt();
  // The solver is outside the project, and a question that takes all the steps of the judge is too slow for a test.
  mock.method(smt, 'solve', async () => new Undecided(20_000_000, 20_000_000));
  const judge = new Judge(smt, loader, new Deadline(5_000));
  const snippet = { ...bare, kinds: [integer], body: "return TEST(v) ? 'yes' : 'no';" };

  const outcome = await judge.judge(snippet, integer);

  assert.match(outcome.describe(), /^NOT DECIDED: request 1, v=0, w=1: the step limit ended a question to the solver/);
  assert.equal(new Census([{ snippet, kind: integer, outcome }]).wrong.length, 1);
});

void test('judge: a path is REFUSED for the inputs that break its obligation', async () => {
  using loader = new SnippetLoader();
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[2, 5], [Number.MAX_SAFE_INTEGER, 2]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: 'return v * w;' }, large);

  assert.equal(outcome.describe(), 'REFUSED: request 2, v=9007199254740991, w=2: the checker cannot show that whole-number arithmetic stays exact (below 2^53)');
});

void test('judge: an obligation of one path does not excuse a wrong result on another path', async () => {
  using loader = new ModelLoader("if (v < 10) return v * w; return 'wrong';");
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[Number.MAX_SAFE_INTEGER, 2]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: "if (v < 10) return v * w; return 'large';" }, large);

  assert.match(outcome.describe(), /^SILENT: request 1, v=9007199254740991, w=2: JavaScript 'large'; checker .* or 'wrong'$/);
});

void test('judge: an input that breaks an obligation does not excuse a wrong result for the next input', async () => {
  using loader = new ModelLoader('return v * w + 1;');
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));
  const large: Kind = { ...integer, pairs: () => [[Number.MAX_SAFE_INTEGER, 2], [2, 5]] };

  const outcome = await judge.judge({ ...bare, kinds: [large], body: 'return v * w;' }, large);

  assert.match(outcome.describe(), /^SILENT: request 2, v=2, w=5: JavaScript 10; /);
});

void test('judge: a response is compared by what a client sees of it', async () => {
  using loader = new ModelLoader("return c.text('wrong');");
  const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

  const outcome = await judge.judge({ ...bare, kinds: [integer], body: "return c.text('right');" }, integer);

  assert.equal(outcome.describe(), "SILENT: request 1, v=0, w=1: JavaScript [ 200, 'right', null, null ]; checker [ 200, 'wrong', null, null ]");
});

// Each line has a construct, a model of it that is wrong, and the plain input that tells. Without that input the model looks right.
void test.each(
  [
    { model: 'trim gives the text unchanged', kind: text, body: 'return v.trim();', wrong: 'return v;', told: "v=' Open ', w='open'" },
    { model: 'toLowerCase gives the text unchanged', kind: text, body: 'return v.toLowerCase();', wrong: 'return v;', told: "v=' Open ', w='open'" },
    { model: 'normalize gives the text unchanged', kind: text, body: 'return v.normalize();', wrong: 'return v;', told: "v='cafe\u0301', w='caf\u00e9'" },
    { model: 'isWellFormed is always true', kind: text, body: 'return v.isWellFormed();', wrong: 'return true;', told: "v='\\ud83d', w='\u{1f600}'" },
    { model: 'a letter comes only once', kind: text, body: "return v.indexOf('o') === v.lastIndexOf('o');", wrong: 'return true;', told: "v='foo', w='o'" },
    { model: 'a text has as many characters as code units', kind: text, body: 'return [...v].length === v.length;', wrong: 'return true;', told: "v='\u{1f600}', w='\\ud83d'" },
    { model: 'getUTCHours is always 0', kind: date, body: 'return v.getUTCHours();', wrong: 'return 0;', told: 'v=2026-12-31T22:45:30.123Z, w=1970-01-01T00:00:01.000Z' },
    { model: 'no date is before 1970', kind: date, body: 'return v.getTime() < 0;', wrong: 'return false;', told: 'v=1969-07-20T20:17:40.000Z, w=1970-01-01T00:00:00.000Z' },
    { model: 'find on dates gives the last match', kind: date, body: 'return [v, w].find((x) => TEST(x))?.getTime();', wrong: 'if (TEST(w)) return w.getTime(); if (TEST(v)) return v.getTime(); return undefined;', told: 'v=2026-12-31T22:45:30.123Z, w=1970-01-01T00:00:01.000Z' },
    { model: 'the machine is in UTC, for getTimezoneOffset', kind: date, body: 'return v.getTimezoneOffset();', wrong: 'return 0;', told: 'v=1970-01-01T00:00:00.000Z, w=1970-01-01T00:00:01.000Z' },
    { model: 'the machine is in UTC, for getFullYear', kind: date, body: 'return v.getFullYear();', wrong: 'if (v < new Date(0)) return 1969; if (v < new Date(31_536_000_000)) return 1970; return 2026;', told: 'v=1970-01-01T00:00:01.000Z, w=1970-01-01T00:00:01.000Z' },
    { model: 'find on whole numbers gives the last match', kind: integer, body: 'return [v, w].find((x) => TEST(x));', wrong: 'if (TEST(w)) return w; if (TEST(v)) return v; return undefined;', told: 'v=5, w=3' },
    // In a check run Date.now() is any whole number at all.
    { model: '% is some whole number and never NaN', kind: integer, body: 'return v % w;', wrong: 'return Date.now();', told: 'v=5, w=0' },
    { model: 'a sum of whole numbers never rounds', kind: integer, body: 'return v + 2 - v;', wrong: 'return 2;', told: 'v=9007199254740991, w=1' },
    { model: 'every whole number is a moment', kind: integer, body: 'return new Date(v).getTime();', wrong: 'return v;', told: 'v=8640000000000001, w=2' },
    { model: 'every number is whole', kind: decimal, body: 'return Number.isInteger(v);', wrong: 'return true;', told: 'v=0.5, w=0.5' },
    { model: 'a whole decimal is no name of a property', kind: decimal, body: "return ({ 1: 'one' } as any)[v];", wrong: 'return undefined;', told: 'v=1, w=2' },
    { model: 'a sum of decimals never rounds', kind: decimal, body: 'return v + w === 0.3;', wrong: 'return v === 0.1;', told: 'v=0.1, w=0.2' },
    { model: 'no number is written with an exponent', kind: decimal, body: "return String(v).includes('e');", wrong: 'return false;', told: 'v=1e+21, w=2' },
    { model: 'find on decimals gives the last match', kind: decimal, body: 'return [v, w].find((x) => TEST(x));', wrong: 'if (TEST(w)) return w; if (TEST(v)) return v; return undefined;', told: 'v=1e+21, w=2' },
    { model: 'abs gives the number unchanged', kind: decimal, body: 'return Math.abs(v);', wrong: 'return v;', told: 'v=-1.5, w=0' },
    { model: 'a division never leaves the numbers', kind: decimal, body: 'return Number.isFinite(v / w);', wrong: 'return true;', told: 'v=-1.5, w=0' },
    { model: 'a decimal is NaN', kind: decimal, body: 'return v;', wrong: 'return v + NaN;', told: 'v=0, w=0.5' },
  ],
  ({ model, kind, body, wrong, told }) =>
    test(`judge: a wrong model is SILENT: ${model}`, async () => {
      using loader = new ModelLoader(wrong);
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [kind], body }, kind);

      const said = outcome.describe();
      assert.equal(/^SILENT: request \d+, (v=.*): JavaScript /.exec(said)?.[1], told, said);
    }),
);

void test.each(
  [
    { model: 'find on whole numbers', kind: integer, body: 'return [v, w].find((x) => TEST(x));', right: 'if (TEST(v)) return v; if (TEST(w)) return w; return undefined;' },
    { model: 'find on decimals', kind: decimal, body: 'return [v, w].find((x) => TEST(x));', right: 'if (TEST(v)) return v; if (TEST(w)) return w; return undefined;' },
    { model: 'find on texts', kind: text, body: 'return [v, w].find((x) => TEST(x));', right: 'if (TEST(v)) return v; if (TEST(w)) return w; return undefined;' },
    { model: 'find on dates', kind: date, body: 'return [v, w].find((x) => TEST(x));', right: 'if (TEST(v)) return v; if (TEST(w)) return w; return undefined;' },
    { model: 'a decimal result that is infinite', kind: decimal, body: 'return Infinity - v;', right: 'return Infinity - v;' },
    { model: 'a decimal result that is NaN', kind: decimal, body: 'return Math.sqrt(-1) + v;', right: 'return v + NaN;' },
  ],
  ({ model, kind, body, right }) =>
    test(`judge: a right model is FOLLOWED for every input: ${model}`, async () => {
      using loader = new ModelLoader(right);
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [kind], body }, kind);

      assert.equal(outcome.describe(), 'FOLLOWED');
    }),
);

void test.each([{ before: 'of the machine' }, { before: undefined }], ({ before }) =>
  test(`judge: the variable CENSUS is ${before ?? 'not there'} again after a snippet that reads it`, async () => {
    const own = process.env['CENSUS'];
    if (before === undefined) delete process.env['CENSUS'];
    else process.env['CENSUS'] = before;
    try {
      using loader = new ModelLoader('return 1;');
      const judge = new Judge(await startSmt(), loader, new Deadline(5_000));

      const outcome = await judge.judge({ ...bare, kinds: [integer], world: () => new MovingWorld(1), body: 'return process.env.CENSUS;' }, integer);

      assert.match(outcome.describe(), /JavaScript '1'/);
      assert.equal(process.env['CENSUS'], before);
    } finally {
      if (own === undefined) delete process.env['CENSUS'];
      else process.env['CENSUS'] = own;
    }
  }),
);
