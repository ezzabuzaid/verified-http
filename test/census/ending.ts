import { inspect } from 'node:util';
import { asSymbolic } from '../../src/symbolic/symbolic.ts';

/** A value in few words, for a person to read. */
export function show(value: unknown): string {
  const symbolic = asSymbolic(value);
  if (symbolic) return `<any ${symbolic.constructor.name}>`;
  if (value instanceof Error) return `${value.name}: ${value.message.slice(0, 80).replace(/\s+/g, ' ')}`;
  return inspect(value, { depth: 1, breakLength: Infinity, compact: true, maxArrayLength: 6, maxStringLength: 60 });
}

/** A handler that gave an answer. */
export class Returned {
  readonly value: unknown;

  constructor(value: unknown) {
    this.value = value;
  }

  describe(): string {
    return show(this.value);
  }
}

/** A handler that threw. */
export class Threw {
  readonly value: unknown;

  constructor(value: unknown) {
    this.value = value;
  }

  describe(): string {
    return `throws ${show(this.value)}`;
  }
}

export type Ending = Returned | Threw;
