import type * as z from 'zod';
import type { Route } from '../check/front-end.ts';
import type { AppFunction } from './functions.ts';
import type { Line } from './tree.ts';

/** Whether a part of a path can stand for more than one part, for none, or for a part with a rule of its own: `*`, `:id?` or `:id{[0-9]+}`. */
function isOpen(part: string | undefined): boolean {
  return part !== undefined && /[*?{]/.test(part);
}

/** Whether a request can have a path that both patterns match. When it is not clear, it can. */
function canBothMatch(left: string, right: string): boolean {
  const others = right.split('/');
  const parts = left.split('/');
  for (let index = 0; index < Math.max(parts.length, others.length); index += 1) {
    const part = parts[index];
    const other = others[index];
    if (isOpen(part) || isOpen(other)) return true;
    if (part === undefined || other === undefined) return false;
    if (part !== other && !part.startsWith(':') && !other.startsWith(':')) return false;
  }
  return true;
}

/** One call such as `app.post(path, input(…), handler)`. */
export class Registration implements Route {
  readonly method: string;
  readonly path: string;
  /** The schema of the `input(…)`, when the route has one. */
  readonly input: z.ZodType | undefined;
  /** The function with the variables around it: two routes can have the same code and other variables. */
  readonly handler: AppFunction;
  readonly line: Line;

  constructor({ method, path }: Route, input: z.ZodType | undefined, handler: AppFunction, line: Line) {
    this.method = method;
    this.path = path;
    this.input = input;
    this.handler = handler;
    this.line = line;
  }

  describe(): string {
    return `${this.method} ${this.path}`;
  }

  /** Whether one request can reach this route and the other one. */
  meets(other: Registration): boolean {
    return this.method === other.method && canBothMatch(this.path, other.path);
  }
}
