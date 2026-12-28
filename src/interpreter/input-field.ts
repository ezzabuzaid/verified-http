import * as z from 'zod';
import { refuse } from '../check/execution.ts';
import type { InputField } from '../check/input-shape.ts';

// What zod does with one field of a body between the request and the handler. `InputField` says which values the checker stands for, and nothing here may give another one.

type FieldType = z.core.$ZodTypes['_zod']['def'];
type Check = z.core.$ZodChecks['_zod']['def'];

/** The checks that only ask something about a value. Some say less in the model than in zod, such as a length, and then the checker stands for more values than a request can have. */
const QUESTIONS: ReadonlySet<string> = new Set(['less_than', 'greater_than', 'multiple_of', 'number_format', 'min_length', 'max_length', 'length_equals']);

/** The formats of a text that only ask something too. `url` is not here: it takes the spaces around the text away. */
const FORMATS: ReadonlySet<string> = new Set([
  'regex', 'includes', 'starts_with', 'ends_with', 'lowercase', 'uppercase', 'email', 'emoji', 'uuid', 'guid', 'nanoid', 'cuid', 'cuid2', 'ulid', 'xid', 'ksuid',
  'datetime', 'date', 'time', 'duration', 'ipv4', 'ipv6', 'cidrv4', 'cidrv6', 'base64', 'base64url', 'e164', 'jwt', 'credit_card', 'iban',
]);

/** The functions of zod itself that change a text, as JavaScript writes them: each call of `z.trim()` makes a new one. */
const TEXT_CHANGES: ReadonlySet<string> = new Set([z.trim(), z.toLowerCase(), z.toUpperCase(), z.normalize()].map((check) => changeOf(check._zod.def as Check)));

/** zod asks this before it runs a check on a length. An app can give a condition of its own, and then a value can pass without the check. */
const HAS_LENGTH = z.minLength(1)._zod.def.when;

function changeOf(check: Check): string {
  return check.check === 'overwrite' ? String(check.tx) : '';
}

/** Whether a check gives another value than it got: `overwrites` with a function of zod, or a format that does it on the side. */
function isChange(check: Check): boolean {
  return TEXT_CHANGES.has(changeOf(check)) || (check.check === 'string_format' && check.format === 'url');
}

function isQuestion(check: Check): boolean {
  return QUESTIONS.has(check.check) || (check.check === 'string_format' && FORMATS.has(check.format));
}

function kindOf(check: Check): string {
  return check.check === 'string_format' ? check.format : check.check;
}

/** The checks of one type. A format such as `z.email()` or `z.int32()` is a type and a check in one. */
function checksOf(type: z.core.$ZodType): readonly Check[] {
  const { def, traits } = type._zod;
  const own = traits.has('$ZodCheck') ? [def as unknown as Check] : [];
  return [...own, ...(def.checks ?? []).map((check) => check._zod.def as Check)];
}

/** The value that a `default()` or a `catch()` puts in without asking the rules behind it. Gives nothing for every other type. */
function putInBy(def: FieldType, refuseKind: (kind: string) => never): { readonly value: unknown } | undefined {
  if (def.type === 'default') return { value: def.defaultValue };
  if (def.type !== 'catch') return undefined;
  // zod makes a function of a value and marks it. A function of somebody else can give another value each time.
  if (!Object.hasOwn(def.catchValue, z.core.util.CONSTANT_CATCH)) return refuseKind('catch with a function');
  return { value: Reflect.apply(def.catchValue, undefined, [undefined]) };
}

/** The types inside a type, when the list below knows it. */
function insideOf(def: FieldType, refuseKind: (kind: string) => never): readonly z.core.$ZodType[] {
  switch (def.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'enum':
      return [];
    // The value of `prefault()` goes through the rules like one of a request, and `readonly()` freezes only an object.
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
      return [def.innerType];
    case 'pipe':
      // A codec is a pipe with a function of its own between its two sides.
      return 'transform' in def ? refuseKind('codec') : [def.in, def.out];
    default:
      return refuseKind(def.type);
  }
}

/**
 * Refuses a field that can give the handler a value which the checker does not stand for. It asks the types of zod themselves, from the outer one to the inner ones:
 * the JSON Schema of a field has room for one default, knows no undefined, and repeats what `meta()` says.
 */
export function assertIsFollowed(field: InputField, outer: z.core.$ZodType): void {
  const refuseKind = (kind: string): never => refuse(`the interpreter does not follow "${kind}" on the field "${field.name}" of the input`);
  const checks: Check[] = [];
  let isText = true;
  const waiting = [outer];
  for (let type = waiting.pop(); type; type = waiting.pop()) {
    const def = type._zod.def as FieldType;
    waiting.push(...insideOf(def, refuseKind));
    const putIn = putInBy(def, refuseKind);
    if (putIn && !field.allows(putIn.value)) refuse(`the field "${field.name}" of the input can get a value from default() or catch() that its own rules do not allow`);
    if (['number', 'boolean', 'enum'].includes(def.type)) isText = false;
    checks.push(...checksOf(type));
  }
  for (const check of checks) {
    if (!isChange(check) && !isQuestion(check)) refuseKind(kindOf(check));
    if (check.when !== undefined && check.when !== HAS_LENGTH) refuseKind(`${kindOf(check)} with a condition`);
  }
  const change = checks.find(isChange);
  // Any text stands for a text without a rule, so a change of it gives nothing new.
  const isFree = isText && checks.every((check) => check.check === 'overwrite');
  if (change && !isFree) refuse(`the check "${kindOf(change)}" changes the field "${field.name}" of the input, and the interpreter does not know whether the new value keeps the other rules of the field`);
}

/** Refuses a check on the body as a whole, which can change each field. */
export function assertHasNoChecks(body: z.ZodObject): void {
  const [check] = checksOf(body);
  if (check) refuse(`the interpreter does not follow the check "${kindOf(check)}" on the whole input`);
}
