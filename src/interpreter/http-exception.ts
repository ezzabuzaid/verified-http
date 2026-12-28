import { HTTPException } from 'hono/http-exception';
import { appErrors } from '../check/app-errors.ts';

/** Whether a value is an `HTTPException` itself. Every such object comes from the interpreter, because an app cannot write a class of its own. */
export function isHttpException(value: unknown): value is HTTPException {
  return Error.isError(value) && Reflect.getPrototypeOf(value) === HTTPException.prototype;
}

/** The error that Hono throws in `input()` for a body that it cannot read. The app did not make it, but a real request gets the same one, so it counts as an error that somebody meant. */
export function unreadableBody(message: string): HTTPException {
  const error = new HTTPException(400, { message });
  appErrors.made(error);
  appErrors.threw(error);
  return error;
}
