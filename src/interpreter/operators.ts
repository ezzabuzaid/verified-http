import { refuse } from '../check/execution.ts';
import { asSymbolic } from '../symbolic/symbolic.ts';
import type { Symbolic } from '../symbolic/symbolic.ts';
import { SymbolicBoolean } from '../symbolic/symbolic-boolean.ts';
import { SymbolicDate } from '../symbolic/symbolic-date.ts';
import { SymbolicFloat } from '../symbolic/symbolic-float.ts';
import { SymbolicInteger } from '../symbolic/symbolic-integer.ts';
import { SymbolicString } from '../symbolic/symbolic-string.ts';
import type { ArithmeticOperator, BinaryOperator, ComparisonOperator, EqualityOperator, Line, UnaryOperator } from './tree.ts';
import { conditionOf, hasIdentity, isKnownDate, isOver, isPrimitive, kindOf, typeOf, use } from './values.ts';
import type { Condition } from './values.ts';

/**
 * What an operator does with its operands. It was chosen by their kinds, so it never refuses and never throws.
 * A quiet model leaves nothing behind. The others say what a proof must show, so they may run only where JavaScript computes the value.
 */
interface Model {
  readonly isQuiet: boolean;
  compute(): unknown;
}

function quiet(compute: () => unknown): Model {
  return { isQuiet: true, compute };
}

function owing(compute: () => unknown): Model {
  return { isQuiet: false, compute };
}

type OnKnown = (left: any, right: any) => unknown;

/** What JavaScript does. Only values that are known, and that run no code of the app, may come here. */
const ON_KNOWN: Readonly<Record<BinaryOperator, OnKnown>> = {
  '+': (left, right) => left + right,
  '-': (left, right) => left - right,
  '*': (left, right) => left * right,
  '/': (left, right) => left / right,
  '%': (left, right) => left % right,
  '<': (left, right) => left < right,
  '<=': (left, right) => left <= right,
  '>': (left, right) => left > right,
  '>=': (left, right) => left >= right,
  '===': (left, right) => left === right,
  '!==': (left, right) => left !== right,
  '==': (left, right) => left == right,
  '!=': (left, right) => left != right,
};

const COMPARISONS: ReadonlySet<BinaryOperator> = new Set<ComparisonOperator>(['<', '<=', '>', '>=']);
const EQUALITIES: ReadonlySet<BinaryOperator> = new Set<EqualityOperator>(['===', '!==', '==', '!=']);

function isEquality(operator: BinaryOperator): operator is EqualityOperator {
  return EQUALITIES.has(operator);
}

/** Applies the model of an unknown value, whichever side it stands on. */
function applied(operator: BinaryOperator, left: unknown, right: unknown): unknown {
  const unknown = asSymbolic(left);
  if (unknown) return unknown.binary(operator, right, 'left');
  const other = asSymbolic(right);
  if (!other) throw new TypeError(`"${operator}" got no unknown value`);
  return other.binary(operator, left, 'right');
}

/** Whether each of two values is of the class, or known and right for it. */
function areBoth(kind: abstract new (...parts: never) => Symbolic, isKnown: (value: unknown) => boolean, left: unknown, right: unknown): boolean {
  return [left, right].every((value) => value instanceof kind || isKnown(value));
}

/** A fraction, or a number that is too large to be exact, is no whole number for the solver. */
const areWholeNumbers = (left: unknown, right: unknown): boolean => areBoth(SymbolicInteger, Number.isSafeInteger, left, right);
const areDecimals = (left: unknown, right: unknown): boolean => areBoth(SymbolicFloat, (value) => typeof value === 'number', left, right);
const areTexts = (left: unknown, right: unknown): boolean => areBoth(SymbolicString, (value) => typeof value === 'string', left, right);
const areDates = (left: unknown, right: unknown): boolean => areBoth(SymbolicDate, isKnownDate, left, right);
/** A statement about every row is right only as it is written, so it equals nothing. */
const areBooleans = (left: unknown, right: unknown): boolean => [left, right].every((value) => (value instanceof SymbolicBoolean ? !value.oneWay : typeof value === 'boolean'));

/** The time of a date, as a number that can be computed with. */
function timeOf(date: unknown): unknown {
  return date instanceof SymbolicDate ? date.getTime() : Number(date);
}

/** `===`, `!==`, `==` and `!=`. */
function equality(operator: EqualityOperator, left: unknown, right: unknown): Model | undefined {
  const isKnown = asSymbolic(left) === undefined && asSymbolic(right) === undefined;
  const hasMissing = [left, right].some((value) => value === undefined || value === null);
  const isSameType = typeOf(left) === typeOf(right);
  const isLoose = operator === '==' || operator === '!=';
  // A field that a request may leave out has an unknown value like every other field, and nothing says that it can be missing. So no answer is right for all requests.
  if (hasMissing) return isKnown ? quiet(() => ON_KNOWN[operator](left, right)) : undefined;
  // `==` first makes two values of different types alike. With an object that can run code of the app.
  if (isLoose && !isSameType) return isPrimitive(left) && isPrimitive(right) ? quiet(() => ON_KNOWN[operator](left, right)) : undefined;
  if (!isSameType) return quiet(() => operator === '!==');
  // Two objects are the same object or not. The checker can have one object for two dates of a real request.
  if (isKnown) return hasIdentity(left) && hasIdentity(right) ? quiet(() => ON_KNOWN[operator](left, right)) : undefined;
  const hasModel = areWholeNumbers(left, right) || areDecimals(left, right) || areTexts(left, right) || areBooleans(left, right);
  return hasModel ? quiet(() => applied(operator, left, right)) : undefined;
}

/** A text that a loop doubles soon has no room in the host. JavaScript throws there, at a length that depends on the engine. */
const LONGEST_TEXT = 1_000_000;

/** The length of a text, and 0 for any other value. */
function textLength(value: unknown): number {
  return typeof value === 'string' ? value.length : 0;
}

/** `+`, `-`, `*`, `/`, `%`, `<`, `<=`, `>` and `>=`. */
function computation(operator: ArithmeticOperator | ComparisonOperator, left: unknown, right: unknown): Model | undefined {
  if (isPrimitive(left) && isPrimitive(right)) {
    if (operator === '+' && textLength(left) + textLength(right) > LONGEST_TEXT) return undefined;
    return quiet(() => ON_KNOWN[operator](left, right));
  }
  const isComparison = COMPARISONS.has(operator);
  // The text of a date depends on the time zone of the machine, so `+` has no model.
  if (areDates(left, right)) {
    if (!isComparison && operator !== '-') return undefined;
    if (isKnownDate(left) && isKnownDate(right)) return quiet(() => ON_KNOWN[operator](left, right));
    // The time between two dates can be too large to be exact, and only the subtraction of whole numbers says so.
    return isComparison ? quiet(() => applied(operator, left, right)) : owing(() => applied(operator, timeOf(left), timeOf(right)));
  }
  if (areWholeNumbers(left, right)) {
    if (isComparison) return quiet(() => applied(operator, left, right));
    // A division can give a fraction.
    return operator === '/' || operator === '%' ? undefined : owing(() => applied(operator, left, right));
  }
  if (areDecimals(left, right) && operator !== '%') return quiet(() => applied(operator, left, right));
  return undefined;
}

/** What a binary operator does with two values. Gives nothing when there is no model for their kinds. */
export function binaryModel(operator: BinaryOperator, left: unknown, right: unknown): Model | undefined {
  if (isOver(left) || isOver(right)) return undefined;
  return isEquality(operator) ? equality(operator, left, right) : computation(operator, left, right);
}

function negation(value: unknown): Model | undefined {
  const condition = conditionOf(value);
  if (condition instanceof SymbolicBoolean) return condition.oneWay ? undefined : quiet(() => condition.not());
  return condition === undefined ? undefined : quiet(() => !condition);
}

/** What a unary operator does with a value. Gives nothing when there is no model for its kind. */
export function unaryModel(operator: UnaryOperator, value: unknown): Model | undefined {
  if (operator === 'void') return quiet(() => undefined);
  if (isOver(value)) return undefined;
  switch (operator) {
    case '!':
      return negation(value);
    case 'typeof':
      return quiet(() => typeOf(value));
    case '-':
      if (isPrimitive(value)) return quiet(() => -Number(value));
      // It is not `0 - value`, which gives 0 for 0 where JavaScript gives -0.
      if (value instanceof SymbolicInteger) return owing(() => applied('-', -0, value));
      return value instanceof SymbolicFloat ? quiet(() => applied('-', -0, value)) : undefined;
    case '+':
      if (isPrimitive(value)) return quiet(() => Number(value));
      if (value instanceof SymbolicInteger || value instanceof SymbolicFloat) return quiet(() => value);
      return value instanceof SymbolicDate || isKnownDate(value) ? quiet(() => timeOf(value)) : undefined;
  }
}

function refuseOn(operator: BinaryOperator | UnaryOperator | '??' | '?.', value: unknown, line: Line): never {
  return refuse(`the interpreter has no model for "${operator}" on ${kindOf(value)}${line.describe()}`);
}

/** The value of `left operator right`, or a refusal with the operator, both kinds and the line. */
export function binary(operator: BinaryOperator, left: unknown, right: unknown, line: Line): unknown {
  use(left, line);
  use(right, line);
  const model = binaryModel(operator, left, right);
  if (model) return model.compute();
  const over = [left, right].find(isOver);
  if (over) return refuseOn(operator, over, line);
  return refuse(`the interpreter has no model for "${operator}" between ${kindOf(left)} and ${kindOf(right)}${line.describe()}`);
}

/** The value of `operator value`, or a refusal with the operator, the kind and the line. */
export function unary(operator: UnaryOperator, value: unknown, line: Line): unknown {
  use(value, line);
  const model = unaryModel(operator, value);
  return model ? model.compute() : refuseOn(operator, value, line);
}

/**
 * Whether `value ?? …` goes on to its right side, and whether `value?.…` ends.
 * A field that a request may leave out has an unknown value too, so an unknown value has no model here.
 */
export function isMissing(value: unknown, line: Line, operator: '??' | '?.' = '??'): boolean {
  use(value, line);
  if (asSymbolic(value)) return refuseOn(operator, value, line);
  return value === undefined || value === null;
}

/**
 * Whether two values are the same for `includes` and `has`: as `===` says it, but NaN is NaN.
 * No model says that of an unknown decimal number and NaN, or of two unknown ones, because each can be NaN.
 */
export function sameValue(left: unknown, right: unknown): Condition | undefined {
  if ([left, right].every((value) => value instanceof SymbolicFloat || Number.isNaN(value))) return undefined;
  const same = binaryModel('===', left, right)?.compute();
  return typeof same === 'boolean' || same instanceof SymbolicBoolean ? same : undefined;
}

/** Whether a default takes the place of a value: `{ a = 1 }` or `(a = 1) => …`. JavaScript uses it for `undefined` only, and an unknown value can be a field that a request left out. */
export function needsDefault(value: unknown, line: Line): boolean {
  use(value, line);
  if (asSymbolic(value)) return refuse(`the interpreter does not know whether ${kindOf(value)} is there, so it cannot use a default${line.describe()}`);
  return value === undefined;
}

/** `left && right` or `left || right` as one condition. Gives nothing when the right side is no condition: then the result is not one either. */
export function joined(operator: '&&' | '||', left: SymbolicBoolean, right: unknown): Condition | undefined {
  if (isOver(left) || isOver(right) || !(typeof right === 'boolean' || right instanceof SymbolicBoolean)) return undefined;
  const both = operator === '&&' ? left.and(right) : left.or(right);
  if (typeof both === 'boolean' || both instanceof SymbolicBoolean) return both;
  throw new TypeError(`"${operator}" of two conditions gave no condition`);
}
