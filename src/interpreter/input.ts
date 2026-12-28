import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { describeError } from '../check/ending.ts';
import { refuse } from '../check/execution.ts';
import { InputShape } from '../check/input-shape.ts';
import { Refusal } from '../check/refusal.ts';
import type { SymbolicRequest } from '../check/symbolic-request.ts';
import { assertHasNoChecks, assertIsFollowed } from './input-field.ts';

/** What `InputShape` reads of one field. */
interface FieldSchema {
  readonly type?: unknown;
  readonly minimum?: unknown;
  readonly maximum?: unknown;
  readonly enum?: unknown;
}

interface BodySchema {
  readonly type?: unknown;
  readonly properties?: Readonly<Record<string, FieldSchema>>;
  readonly required?: readonly string[];
}

function schemaOf(type: z.ZodType, metadata?: z.core.$ZodRegistry<Record<string, unknown>>): BodySchema {
  return z.toJSONSchema(type, metadata ? { metadata } : {}) as BodySchema;
}

/** Refuses a field that has no schema for JSON at all, such as a date. */
function assertHasSchema(name: string, field: z.ZodType): void {
  try {
    schemaOf(field);
  } catch (error) {
    refuse(`the interpreter does not read the field "${name}" of the input (${describeError(error)})`);
  }
}

/** The part of the schema that says which values a request can have. */
function rulesOf({ type, properties = {}, required = [] }: BodySchema): unknown {
  return { type, required, fields: Object.entries(properties).map(([name, field]) => [name, field.type, field.minimum, field.maximum, field.enum]) };
}

/**
 * Refuses a schema for which the values of the checker would leave out a body that a real request can have. A proof would then say nothing about that body.
 * Every reason names the field.
 */
function assertIsModelled(type: z.ZodType): asserts type is z.ZodObject {
  if (!(type instanceof z.ZodObject)) return refuse('the input is no z.object(), and the interpreter reads no other body');
  for (const [name, field] of Object.entries(type.shape)) assertHasSchema(name, field as z.ZodType);
  // `meta()` can say anything about a field, and it checks nothing.
  const schema = schemaOf(type, z.registry<Record<string, unknown>>());
  if (!isDeepStrictEqual(rulesOf(schema), rulesOf(schemaOf(type)))) refuse('the meta() of the input says something else about the body than its schema does');
  const names = Object.keys(schema.properties ?? {});
  const optional = names.find((name) => !schema.required?.includes(name));
  if (optional !== undefined) refuse(`a request can leave out the field "${optional}" of the input, and the interpreter does not follow that`);
}

/** Compares the values that the checker stands for with what zod does with each field. */
function assertFieldsAreFollowed(type: z.ZodObject, shape: InputShape): void {
  assertHasNoChecks(type);
  const fields = new Map(shape.fields.map((field) => [field.name, field]));
  for (const [name, own] of Object.entries(type.shape)) {
    const field = fields.get(name) ?? refuse(`the interpreter does not read the field "${name}" of the input`);
    assertIsFollowed(field, own);
  }
}

/** The value of `c.req.valid('json')`: a body that stands for every one that the schema allows. It refuses a schema that the checker cannot stand for. */
export function readInput(request: SymbolicRequest, type: z.ZodType): unknown {
  assertIsModelled(type);
  try {
    assertFieldsAreFollowed(type, new InputShape(type));
    return request.read(type);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    // `InputShape` looks for the type of `properties.<field>`.
    if (error instanceof z.ZodError) return refuse(`the interpreter does not read the field "${String(error.issues[0]?.path[1])}" of the input, which is no whole number, number, text or boolean`);
    return refuse(`the interpreter does not read the input (${describeError(error)})`);
  }
}
