/** A rule of the checker that a test switches off in memory, to see that a tool of this folder finds the fault that the rule prevents. */
interface Rule {
  /** The file of the rule, below `src`. */
  readonly file: string;
  /** The code of the rule, as the file has it. */
  readonly code: string;
  /** What stands there without the rule. */
  readonly without: string;
}

export const rules: ReadonlyMap<string, Rule> = new Map([
  [
    'elements of Promise.all share nothing',
    { file: 'interpreter/expressions.ts', code: 'if (!isAlone && pendings.some((each) => each.changedOlder))', without: 'if (false)' },
  ],
  [
    'nobody writes to what a waiting call reads',
    { file: 'interpreter/calls.ts', code: 'if (this.#frames.some((frame) => frame.isReadLater(madeAt)))', without: 'if (false)' },
  ],
  [
    'c.set() marks each async call that runs',
    { file: 'interpreter/calls.ts', code: "frame.changeShared();\n    this.#assertNobodyWaits(madeAt, what, line);", without: 'continue;\n    this.#assertNobodyWaits(madeAt, what, line);' },
  ],
  [
    'c.set() is refused while a promise waits',
    { file: 'interpreter/calls.ts', code: "frame.changeShared();\n    this.#assertNobodyWaits(madeAt, what, line);", without: 'frame.changeShared();' },
  ],
  [
    'a turn of a loop over rows writes to nothing older than itself',
    { file: 'interpreter/calls.ts', code: 'for (const frame of this.#rowFrames.toReversed()) frame.change(madeAt, what, line);', without: '' },
  ],
  [
    'a loop over rows does not stop early',
    { file: 'store/symbolic/row-sweep.ts', code: 'if (!isAtItsEnd) this.#stopEarly();', without: '' },
  ],
  [
    'the store refuses a value outside its column',
    { file: 'store/symbolic/row-sweep.ts', code: 'if (inDoubt.length > 0 && !this.#isTrue(this.#smt.and(...inDoubt)))', without: 'if (false)' },
  ],
  [
    'a loop over rows.filter() reads only the rows that pass',
    { file: 'store/symbolic/row-sweep.ts', code: 'this.#matches = this.#smt.and(this.#matches, this.#says(filter));', without: 'this.#says(filter);' },
  ],
]);
