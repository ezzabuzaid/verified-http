import { HTTPException } from 'hono/http-exception';

/** Whether a value is an `HTTPException` itself. Every such object comes from the interpreter, because an app cannot write a class of its own. */
export function isHttpException(value: unknown): value is HTTPException {
  return Error.isError(value) && Reflect.getPrototypeOf(value) === HTTPException.prototype;
}
