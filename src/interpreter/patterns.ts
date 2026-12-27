import { evaluate, placeOf } from './expressions.ts';
import { needsDefault } from './operators.ts';
import { assertHasProperties, assertNamesAreKnown, elementsOf, entriesOf, makeList, makeObject, propertyName, readProperty } from './properties.ts';
import type { Scope } from './scope.ts';
import type { Expression, Line, ListPattern, Member, Name, ObjectPattern, Pattern } from './tree.ts';

/** Where a value goes. */
export interface Destination {
  write(value: unknown): void;
}

/** Gives the destination of one name or one property in a pattern. */
type DestinationOf<Target> = (target: Target) => Destination;

/** Each name of the pattern is a new variable of the scope, whose declaration runs now. */
export function declaring(scope: Scope): DestinationOf<Name> {
  return ({ name }) => ({ write: (value) => scope.initialize(name, value) });
}

/** Each name and each property of the pattern is there already. */
export function assigning(scope: Scope): DestinationOf<Name | Member> {
  return (target) => placeOf(target, scope);
}

/**
 * The destination of a whole pattern. JavaScript works out a single name or property before it reads the value for it, so this runs before the read.
 * @param scope where the names and the defaults in the pattern are evaluated
 */
export function destinationOf<Target>(pattern: Pattern<Target>, scope: Scope, one: DestinationOf<Target>): Destination {
  switch (pattern.kind) {
    case 'single':
      return one(pattern.target);
    case 'object pattern':
      return { write: (value) => takeProperties(pattern, value, scope, one) };
    case 'list pattern':
      return { write: (value) => takeElements(pattern, value, scope, one) };
  }
}

/** The value itself, or the default when JavaScript uses that. */
export function orDefault(value: unknown, whenMissing: Expression | undefined, scope: Scope): unknown {
  return whenMissing && needsDefault(value, whenMissing.line) ? evaluate(whenMissing, scope) : value;
}

function takeProperties<Target>({ properties, rest, line }: ObjectPattern<Target>, value: unknown, scope: Scope, one: DestinationOf<Target>): void {
  assertHasProperties(value, line);
  const taken = new Set<string>();
  for (const property of properties) {
    const name = propertyName(evaluate(property.name, scope), property.line);
    taken.add(name);
    const destination = destinationOf(property.pattern, scope, one);
    if (property.whenMissing) assertNamesAreKnown(value, property.line);
    destination.write(orDefault(readProperty(value, name, property.line), property.whenMissing, scope));
  }
  if (!rest) return;
  const destination = destinationOf(rest, scope, one);
  destination.write(makeObject(entriesOf(value, line).filter(([name]) => !taken.has(name))));
}

function takeElements<Target>({ elements, rest, line }: ListPattern<Target>, value: unknown, scope: Scope, one: DestinationOf<Target>): void {
  const values = elementsOf(value, line);
  for (const element of elements) {
    // A comma alone skips an element.
    if (!element) {
      values.next();
      continue;
    }
    const destination = destinationOf(element.pattern, scope, one);
    destination.write(orDefault(values.next().value, element.whenMissing, scope));
  }
  if (!rest) return;
  const destination = destinationOf(rest, scope, one);
  destination.write(makeList(values, line));
}
