import { appErrors } from '../check/app-errors.ts';
import { refuse } from '../check/execution.ts';
import { AsyncFrame, calls } from './calls.ts';
import { Thrown } from './completion.ts';
import type { Completion } from './completion.ts';
import { evaluate, evaluatePending } from './expressions.ts';
import { makeFunction } from './functions.ts';
import { Foreign } from './library.ts';
import { binary } from './operators.ts';
import { assigning, declaring, destinationOf } from './patterns.ts';
import { Pending } from './pending.ts';
import { elementsOf, namesOf } from './properties.ts';
import { Rows } from './rows.ts';
import { Scope } from './scope.ts';
import { namesIn } from './tree.ts';
import type { Branch, Catch, Expression, For, ForEach, LoopTarget, Statement, Switch, Try, While } from './tree.ts';
import { truth } from './values.ts';

const NORMAL: Completion = { kind: 'normal' };

/** Makes the variables and the functions that statements declare. A read above a declaration then does not find an outer variable of the same name. */
function declareAll(statements: readonly Statement[], scope: Scope): void {
  for (const statement of statements) {
    if (statement.kind === 'declaration') {
      const names = statement.variables.flatMap(({ pattern }) => namesIn(pattern));
      for (const { name, line } of names) scope.declare(name, line, statement.isConst ? 'constant' : 'variable');
    }
    if (statement.kind === 'function declaration') scope.declare(statement.name, statement.line, statement.isAssigned ? 'variable' : 'never assigned');
  }
  // A function can be called above its declaration.
  for (const statement of statements) if (statement.kind === 'function declaration') scope.initialize(statement.name, makeFunction(statement.function, scope));
}

/** Runs statements until one of them does not end normally. */
function executeEach(statements: readonly Statement[], scope: Scope): Completion {
  for (const statement of statements) {
    const completion = execute(statement, scope);
    if (completion.kind !== 'normal') return completion;
  }
  return NORMAL;
}

/** Runs the statements of a block, in a scope that is theirs alone. */
export function executeAll(statements: readonly Statement[], scope: Scope): Completion {
  declareAll(statements, scope);
  return executeEach(statements, scope);
}

/**
 * Runs the body of a loop once. Gives nothing when the loop goes on, and else how the loop ends.
 * @param labels the labels in front of the loop, which a `continue` can name
 */
function executeTurn(body: Branch, scope: Scope, labels: readonly string[]): Completion | undefined {
  const completion = execute(body, scope);
  switch (completion.kind) {
    case 'normal':
      return undefined;
    case 'continue':
      return completion.label === undefined || labels.includes(completion.label) ? undefined : completion;
    case 'break':
      return afterBreak(completion);
    case 'return':
      return completion;
  }
}

/** A `break` without a label ends the nearest loop or `switch`, and that ends normally. */
function afterBreak(completion: Completion): Completion {
  return completion.kind === 'break' && completion.label === undefined ? NORMAL : completion;
}

function executeWhile({ kind, condition, body, line }: While, scope: Scope, labels: readonly string[]): Completion {
  const goesOn = (): boolean => truth(evaluate(condition, scope), condition.line);
  if (kind === 'while' && !goesOn()) return NORMAL;
  do {
    calls.countTurn(line);
    const end = executeTurn(body, scope, labels);
    if (end) return end;
  } while (goesOn());
  return NORMAL;
}

function executeFor({ initial, condition, update, body, line }: For, scope: Scope, labels: readonly string[]): Completion {
  const start = new Scope(scope);
  if (initial) executeAll([initial], start);
  let turn = start.copy();
  while (!condition || truth(evaluate(condition, turn), condition.line)) {
    calls.countTurn(line);
    const end = executeTurn(body, turn, labels);
    if (end) return end;
    turn = turn.copy();
    if (update) evaluate(update, turn);
  }
  return NORMAL;
}

/** The scope in which the source of a loop is evaluated. The variables of the loop are there already, and no declaration has run. */
function sourceScope(target: LoopTarget, scope: Scope): Scope {
  return target.kind === 'declared' ? scopeOfTurn(target, scope) : scope;
}

function scopeOfTurn({ isConst, pattern }: Extract<LoopTarget, { kind: 'declared' }>, scope: Scope): Scope {
  const turn = new Scope(scope);
  for (const { name, line } of namesIn(pattern)) turn.declare(name, line, isConst ? 'constant' : 'variable');
  return turn;
}

/** Gives the target of the loop its value and runs the body. */
function executeTurnOn(each: unknown, { target, body }: ForEach, scope: Scope, labels: readonly string[]): Completion | undefined {
  let turn = scope;
  if (target.kind === 'declared') {
    turn = scopeOfTurn(target, scope);
    destinationOf(target.pattern, turn, declaring(turn)).write(each);
  } else {
    destinationOf(target.pattern, scope, assigning(scope)).write(each);
  }
  return executeTurn(body, turn, labels);
}

function executeForEach(loop: ForEach, scope: Scope, labels: readonly string[]): Completion {
  const { over, target, source, line } = loop;
  const value = evaluate(source, sourceScope(target, scope));
  if (over === 'elements' && value instanceof Rows) return executeForEachRow(value, loop, scope, labels);
  for (const each of over === 'elements' ? elementsOf(value, source.line) : namesOf(value, source.line)) {
    calls.countTurn(line);
    const end = executeTurnOn(each, loop, scope, labels);
    if (end) return end;
  }
  return NORMAL;
}

/**
 * A loop over the rows of a table. The store gives one row for all of them, once for each path through the body, and it says what the loop did when it is over.
 * It refuses a loop that ends early. JavaScript drops such a refusal when the body threw, so the error of the app waits here until the loop is over.
 */
function executeForEachRow(rows: Rows, loop: ForEach, scope: Scope, labels: readonly string[]): Completion {
  let thrown: Thrown | undefined;
  for (const row of rows.turns(loop.source.line)) {
    try {
      const end = executeTurnOn(rows.valueOf(row, loop.source.line), loop, scope, labels);
      if (end) return end;
    } catch (error) {
      if (!(error instanceof Thrown)) throw error;
      thrown = error;
      break;
    }
  }
  if (thrown) throw thrown;
  return NORMAL;
}

/** Whether a `case` of a `switch` is the value: `value === test`. */
function isCase(value: unknown, test: Expression, scope: Scope): boolean {
  return truth(binary('===', value, evaluate(test, scope), test.line), test.line);
}

function executeSwitch({ value: expression, clauses }: Switch, scope: Scope): Completion {
  const value = evaluate(expression, scope);
  // All the clauses are one block.
  const inner = new Scope(scope);
  declareAll(clauses.flatMap(({ statements }) => statements), inner);
  // The `default` waits until no `case` is the value, wherever it stands. The clauses after the first one run too.
  const found = clauses.findIndex(({ test }) => test && isCase(value, test, inner));
  const first = found === -1 ? clauses.findIndex(({ test }) => !test) : found;
  if (first === -1) return NORMAL;
  return afterBreak(executeEach(clauses.slice(first).flatMap(({ statements }) => statements), inner));
}

/** How a part of a `try` ended. */
type Outcome = Completion | Thrown;

/** Runs a part of a `try`. Only an error of the app is an outcome: a refusal and a fault of the interpreter end the whole path, and no code of the app runs after them. */
function outcomeOf(work: () => Completion): Outcome {
  try {
    return work();
  } catch (error) {
    if (error instanceof Thrown) return error;
    throw error;
  }
}

function executeCatch({ pattern, body }: Catch, { value }: Thrown, scope: Scope): Completion {
  const caught = new Scope(scope);
  if (pattern) {
    for (const { name, line } of namesIn(pattern)) caught.declare(name, line);
    destinationOf(pattern, caught, declaring(caught)).write(value);
  }
  return execute(body, caught);
}

function executeTry({ body, handler, last }: Try, scope: Scope): Completion {
  let outcome = outcomeOf(() => execute(body, scope));
  if (outcome instanceof Thrown) calls.caught(outcome, body.line);
  if (handler && outcome instanceof Thrown) {
    const thrown = outcome;
    outcome = outcomeOf(() => executeCatch(handler, thrown, scope));
  }
  // JavaScript runs the `finally` at once, while the work behind the promise can still go on.
  if (last && !(outcome instanceof Thrown) && outcome.kind === 'return' && outcome.value instanceof Pending) refuse(`a "finally" runs before the promise that is returned has its result${last.line.describe()}`);
  // A `finally` that does not end normally replaces what was there, an error too.
  const end = last ? execute(last, scope) : NORMAL;
  if (end.kind !== 'normal') return end;
  if (outcome instanceof Thrown) throw outcome;
  return outcome;
}

/** The value of a `return`. The promise of an async function takes the result of a promise that stands there. Any other function would hand the promise on. */
function returned(expression: Expression, scope: Scope): unknown {
  const { current } = calls;
  if (!(current instanceof AsyncFrame)) return evaluate(expression, scope);
  const value = evaluatePending(expression, scope);
  if (value instanceof Pending) current.return(value);
  if (value instanceof Foreign) value.assertInModule(expression.line);
  return value;
}

/**
 * Runs a statement, and refuses one that leaves a promise closed behind it. After a throw the next statement that ends, or the end of the call, refuses it.
 * @param labels the labels that stand directly in front of the statement
 */
function execute(statement: Statement, scope: Scope, labels: readonly string[] = []): Completion {
  const completion = executeOne(statement, scope, labels);
  calls.current?.assertAllOpen(statement.line);
  return completion;
}

function executeOne(statement: Statement, scope: Scope, labels: readonly string[]): Completion {
  switch (statement.kind) {
    case 'declaration':
      for (const { pattern, initial } of statement.variables) destinationOf(pattern, scope, declaring(scope)).write(evaluate(initial, scope));
      return NORMAL;
    case 'function declaration':
    case 'empty':
      return NORMAL;
    case 'return':
      return { kind: 'return', value: returned(statement.value, scope) };
    case 'block':
      return executeAll(statement.statements, new Scope(scope));
    case 'expression statement':
      evaluatePending(statement.expression, scope);
      return NORMAL;
    case 'if': {
      const branch = truth(evaluate(statement.condition, scope), statement.line) ? statement.whenTrue : statement.whenFalse;
      return branch ? execute(branch, scope) : NORMAL;
    }
    case 'while':
    case 'do':
      return executeWhile(statement, scope, labels);
    case 'for':
      return executeFor(statement, scope, labels);
    case 'for each':
      return executeForEach(statement, scope, labels);
    case 'break':
    case 'continue':
      return { kind: statement.kind, label: statement.label };
    case 'labelled': {
      const completion = execute(statement.body, scope, [...labels, statement.label]);
      return completion.kind === 'break' && completion.label === statement.label ? NORMAL : completion;
    }
    case 'switch':
      return executeSwitch(statement, scope);
    case 'throw': {
      const value = evaluate(statement.value, scope);
      appErrors.threw(value);
      throw new Thrown(value);
    }
    case 'try':
      return executeTry(statement, scope);
  }
}
