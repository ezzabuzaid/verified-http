/** The methods whose requests have no body. `Request` refuses one for them. */
const WITHOUT_BODY = new Set(['GET', 'HEAD']);

/** A request with a JSON body, or without a body when its method allows none. */
export function jsonRequest(method: string, body: Readonly<Record<string, unknown>>): RequestInit {
  if (WITHOUT_BODY.has(method)) return { method };
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
