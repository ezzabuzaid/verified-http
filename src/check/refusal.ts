/**
 * Stops code that the checker cannot follow.
 * App code can catch this error. So the refusal is recorded before it is thrown, on the owner of the code, and the error only ends the code.
 */
export class Refusal extends Error {}
