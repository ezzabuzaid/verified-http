# verified-http

An experiment: a web framework on Hono 5 with a built-in checker. An app declares its tables, its invariants[^1] and its routes. You run the checker on the app before you serve it, and each route gets one verdict for each invariant: PROVED, VIOLATED or UNKNOWN.

> [!WARNING]
> Do not rely on a PROVED yet. `npm run check` still says PROVED for three routes of [examples/gaps.ts](examples/gaps.ts) that have a real bug.
>
> A PROVED is about the invariants that you wrote, and nothing else. It assumes a host that runs one request at a time and undoes the writes of a request that fails or answers 500 or more. [TransactionalHost](src/host/transactional-host.ts) does this, but the public API does not export it yet.

## An example

A shop has customers and orders. The second route forgets to check that the customer exists. This is a part of [examples/shop.ts](examples/shop.ts), which has five more routes.

```ts
import * as z from 'zod';
import { database, defineApp, input, integer, reference, table } from '../src/index.ts';

// Two tables with a link: each order names its customer.
export const schema = database({
  customers: table({ spent: integer({ min: 0 }) }),
  orders: table({ customerId: reference('customers'), amount: integer({ min: 1 }) }),
});

export const invariants = schema.invariants({
  'every order belongs to a customer': (db) => db.orders.every((order) => db.customers.has(order.customerId)),
  'what a customer spent is the total of their orders': (db) => db.customers.every((customer) => customer.spent === db.orders.sum('amount', { customerId: customer.id })),
});

export const app = defineApp(schema);

const Id = z.int32().min(1);
const Amount = z.int32().min(1);

app.post('/orders', input(z.object({ customerId: Id, amount: Amount })), async (c) => {
  const { customerId, amount } = c.req.valid('json');
  const customer = await c.env.customers.get(customerId);
  if (!customer) return c.json({ error: 'no such customer' }, 404);
  await c.env.orders.insert({ customerId, amount });
  await c.env.customers.update(customerId, { spent: customer.spent + amount });
  return c.json({}, 201);
});

// The bug: it does not check that the customer exists.
app.post('/orders-buggy', input(z.object({ customerId: Id, amount: Amount })), async (c) => {
  const { customerId, amount } = c.req.valid('json');
  await c.env.orders.insert({ customerId, amount });
  const customer = await c.env.customers.get(customerId);
  if (customer) await c.env.customers.update(customerId, { spent: customer.spent + amount });
  return c.json({}, 201);
});
```

`npm run check -- examples/shop.ts` prints one column for each invariant. These are the lines for the two routes:

```text
=== examples/shop.ts
  invariant 1: every order belongs to a customer
  invariant 2: what a customer spent is the total of their orders
POST /orders                       PROVED    PROVED      5 paths
POST /orders-buggy                 VIOLATED  PROVED      5 paths
      invariant 1: the request {"customerId":1,"amount":1} is answered 201 when customers 1 does not exist
        REAL BUG, reached by: POST /orders-buggy {"customerId":1,"amount":1}
```

<details>
<summary>The whole output (the times change from run to run)</summary>

```text
=== examples/shop.ts
  invariant 1: every order belongs to a customer
  invariant 2: what a customer spent is the total of their orders
POST /customers                    PROVED    PROVED      2 paths
POST /orders                       PROVED    PROVED      5 paths
POST /orders-buggy                 VIOLATED  PROVED      5 paths
      invariant 1: the request {"customerId":1,"amount":1} is answered 201 when customers 1 does not exist
        REAL BUG, reached by: POST /orders-buggy {"customerId":1,"amount":1}
POST /orders/cancel                PROVED    PROVED      9 paths
POST /orders/cancel-buggy          PROVED    VIOLATED    2 paths
      invariant 2: the request {"id":1} is answered 200 when orders 1 has customerId=2 amount=1
        REAL BUG, reached by: POST /customers {}  ->  POST /orders {"customerId":1,"amount":1}  ->  POST /orders/cancel-buggy {"id":1}
POST /customers/delete             PROVED    PROVED      3 paths
POST /customers/delete-buggy       VIOLATED  PROVED      2 paths
      invariant 1: the request {"id":1} is answered 200 when customers 1 has spent=1
        REAL BUG, reached by: POST /customers {}  ->  POST /orders {"customerId":1,"amount":1}  ->  POST /customers/delete-buggy {"id":1}
prove: 976 ms.  replay: 194 database states and 1764 real requests, up to 4 requests in a row, 107 ms.
soundness: invariants that the prover called PROVED and the replay broke: 0
model against SQLite: 60 real requests that the symbolic model allows, 0 that it does not allow, 0 that the solver did not decide, 1429 ms.
```

</details>

`POST /orders` keeps both invariants. `POST /orders-buggy` is VIOLATED for invariant 1: on an empty database, one request with `customerId` 1 stores an order whose customer does not exist. The replay[^2] sent that request to a real database and saw the invariant break.

## The three verdicts

| Verdict  | What it promises                                                                                                                   | What the check prints                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| PROVED   | If every invariant holds before a request to this route, this invariant holds after it, for every database state and every request | The label                                                                                   |
| VIOLATED | The solver found a database state and a request that break the invariant                                                           | The request and the rows, then `REAL BUG, reached by:` with real requests, or `NOT REACHED` |
| UNKNOWN  | Nothing                                                                                                                            | The reason, mostly with the file and the line                                               |

`NOT REACHED` means that the replay found no such sequence within its depth, which is 4 requests by default. It does not show that the state is impossible.

## How it works

```mermaid
flowchart TD
  source["Source of the app"] --> front["Front end"]
  front --> paths["Paths of each route"]
  front -->|"cannot follow the code"| unknown["UNKNOWN"]
  paths --> solver{"Z3: can the invariant break?"}
  solver -->|"no answer"| unknown
  solver -->|"yes"| violated["VIOLATED, then the replay on SQLite: real requests, or NOT REACHED"]
  solver -->|"no"| doubt{"Rule of doubt: whole app followed?"}
  doubt -->|"no"| unknown
  doubt -->|"yes"| proved["PROVED"]
```

1. A front end follows the handler on symbolic values[^3] and gives one path for each way through the code.
2. For each path, the solver Z3 looks for a state and a request that break the invariant.
3. The first front end (the executor, [src/check](src/check)) rewrites the code of the app and runs it; `npm run check` uses it, with the replay.
4. The interpreter ([src/interpreter](src/interpreter), about 7,600 lines) reads the TypeScript tree instead, so Node.js runs no code of the app during the proof; today only the tests and `npm run compare:apps` use it.
5. The rule of doubt exists only in the interpreter: if it could not follow a part of an app, no route of that app is PROVED.

## What we learned

- **TypeScript's types cannot carry a proof.** Of 41 small programs with one hole each, 39 pass the strictest compiler settings and break at run time. The checker does not trust the types.
- **"Never a false PROVED" was false.** The first checker proved six routes with a real bug behind `switch`, `typeof`, `Boolean()`, `Set.has`, `includes` or a variable outside the handler. Later work found more: one fix alone (`81f6c68`) corrected 18 routes.
- **Reading the code is safer than rewriting it.** The census runs 2,190 pairs of a JavaScript construct and a kind of value. The first front end (the executor) is wrong without a word on 109 of them, and the interpreter on none: it follows 626 and refuses the rest.
- **Real requests must judge the proofs.** `npm run compare:apps` covers 55 apps, 604 routes and 675 verdicts. The interpreter is stricter on 242 and follows more on 9, and a real request breaks each of those 9. In 3 more, the executor says PROVED and real requests break the route. No PROVED of the interpreter broke, in sequences of up to 3 requests.
- **Random programs test the interpreter's JavaScript.** `npm run fuzz:async` compared 30,000 random async programs with Node.js and found 0 differences. The interpreter may also refuse a program, and that is no difference.
- **The depth of the replay matters.** A depth of 3 missed a bug that needs 4 requests.
- **Hono is small enough to model.** The interpreter does not run Hono. It holds a model of how Hono chains middleware, handlers and error handlers. A review program compared that model with Hono 5.0.6 on 38,607 random apps and 873,757 requests, and found no difference in the status or in the functions that ran. That program is not in the repository yet.

## Limits today

> [!CAUTION]
> `npm run check` still runs the first front end (the executor), which has no rule of doubt and known false PROVED verdicts. Nothing stops you from serving an app that has a VIOLATED or UNKNOWN route.

- In the interpreter, sub-apps and a middleware that comes from a package, such as `cors()`, make the whole app UNKNOWN. A middleware of the app is followed. It may read a table, and it may not write one.
- The fixed text of a route path may hold only letters, digits, `-`, `.`, `_` and `~`. Any other character makes the whole app UNKNOWN, because the two routers of Hono do not agree on such paths.
- Only the JSON body is symbolic. A handler that reads the path, the query or a header is UNKNOWN.
- `input()` in the example is a stand-in. The request side that the framework will use is `validate()` of `@sdk-it/hono`, with `c.var.input` in the handler.
- A handler that waits for another service, a file or a timer is UNKNOWN.
- A table has eight methods: `get`, `insert`, `update`, `delete`, `where`, `some`, `sum` and `count`. An invariant can use `every`, `some`, `has`, `sum` and `count`.

## Run it

It needs Node.js 26, which runs the TypeScript files as they are. The numbers on this page come from v26.15.0. Install the dependencies with `npm ci` first.

| Command                             | What it does                                                           | How long        |
| ----------------------------------- | ---------------------------------------------------------------------- | --------------- |
| `npm run typecheck`                 | Checks the types                                                       | about 3 seconds |
| `npm test`                          | Runs 3,217 tests: 3,199 pass, 0 fail, and 18 are `todo` (known gaps)   | about 3 minutes |
| `npm run check -- examples/shop.ts` | Checks one app; a number after the file sets the depth of the replay   | about 3 seconds |
| `npm run compare:apps`              | Compares the two front ends, and sends real requests where they differ | about 1 minute  |
| `npm run fuzz`                      | Runs three generators of random programs                               | about 3 minutes |

## Roadmap

- [x] The first checker, and a census of 533 JavaScript constructs
- [x] The interpreter for handlers, tables, loops over rows, async code and whole apps
- [x] The comparison of both front ends with real requests
- [x] `HTTPException` and `instanceof`
- [x] `onError` and `notFound`
- [x] Middleware of the app: `app.use`, several functions in a route, `next()`
- [x] Values that a middleware passes on: `c.set`, `c.get`, `c.var`
- [ ] A random comparison with the real Hono as a tool of the repository
- [ ] Sub-apps
- [ ] The other answers of the context, such as `c.text` and `c.redirect`
- [ ] The rest of the rules of the model, such as one open store call at a time and optional fields of a body
- [ ] The switch: delete the first front end (the executor), and run the replay in a locked worker thread
- [ ] `validate()` of `@sdk-it/hono` in place of `input()`, with path, query and headers as symbolic input
- [ ] Outside services with stand-ins
- [ ] A host that locks JavaScript's built-ins while it serves
- [ ] Contracts for routes, and a gate inside `tsc`: a route that is not PROVED is a type error with its counterexample

[^1]: An invariant is a rule about the data that must hold after every request, such as "every order belongs to a customer".

[^2]: The replay sends real requests to a real SQLite database, in every order up to a depth, with sample values and the values that the solver found.

[^3]: A symbolic value is a stand-in for every possible value of a field.
