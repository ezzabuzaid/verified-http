/** How a statement ended, as the completion record of the ECMAScript specification says it. A `throw` is no completion here: it travels as `Thrown`. */
export type Completion =
  | { readonly kind: 'normal' }
  | { readonly kind: 'return'; readonly value: unknown }
  | { readonly kind: 'break' | 'continue'; readonly label: string | undefined };

/**
 * A value that the app threw, or an error that JavaScript throws for the app.
 * It is no `Error`, so nothing takes a fault of the interpreter or a refusal for an error of the app.
 */
export class Thrown {
  readonly value: unknown;

  constructor(value: unknown) {
    this.value = value;
  }
}
