// What a real database does with a request that fails, takes too long, or runs beside another one.
// It runs the example apps as they are, without the checker, on SQLite.
import { app as shop, schema as shopSchema } from '../examples/shop.ts';
import { app as tasks, schema as tasksSchema } from '../examples/tasks.ts';
import { Deadline } from '../src/host/deadline.ts';
import { TransactionalHost } from '../src/host/transactional-host.ts';
import type { RequestTarget } from '../src/host/transactional-host.ts';
import { SqliteDatabase } from '../src/store/sqlite-database.ts';

const post = (body: object): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A task database with one task, and a host with a deadline of 200 ms. */
async function taskHost(): Promise<{ host: TransactionalHost; doneOfTask1: () => number }> {
  const database = new SqliteDatabase(tasksSchema);
  const host = new TransactionalHost(tasks, database, new Deadline(200));
  await host.request('/tasks', post({ total: 3 }));
  return { host, doneOfTask1: () => database.view()['tasks']?.sum('done') ?? Number.NaN };
}

{
  const { host, doneOfTask1 } = await taskHost();
  const response = await host.request('/tasks/jump-then-fail', post({ id: 1 }));
  console.log(`a request that writes and then fails: answered ${response.status}, done is ${doneOfTask1()} (0 means the write was undone)`);
}
{
  const { host, doneOfTask1 } = await taskHost();
  const started = performance.now();
  const response = await host.request('/tasks/jump-then-hang', post({ id: 1 }));
  console.log(`a request that writes and then never ends: answered ${response.status} after ${Math.round(performance.now() - started)} ms, done is ${doneOfTask1()}`);
}
{
  const { host, doneOfTask1 } = await taskHost();
  const response = await host.request('/tasks/jump-late', post({ id: 1 }));
  await pause(400);
  console.log(`a request that writes after its deadline: answered ${response.status}, done is ${doneOfTask1()} 400 ms later (0 means the late write was refused)`);
}

/** Two orders for one customer, sent at the same moment. */
async function twoOrdersAtOnce(label: string, send: (database: SqliteDatabase) => (path: string, init: RequestInit) => Promise<Response>): Promise<void> {
  const database = new SqliteDatabase(shopSchema);
  const request = send(database);
  await request('/customers', post({}));
  const answers = await Promise.all([request('/orders', post({ customerId: 1, amount: 5 })), request('/orders', post({ customerId: 1, amount: 5 }))]);
  const view = database.view();
  const spent = view['customers']?.sum('spent');
  const ordered = view['orders']?.sum('amount');
  console.log(`${label}: answered ${answers.map((answer) => answer.status).join(' and ')}, the customer spent ${spent}, the orders total ${ordered}, the invariant ${spent === ordered ? 'holds' : 'is BROKEN'}`);
}

await twoOrdersAtOnce('two requests at once, each in its own transaction, one at a time', (database) => {
  const host = new TransactionalHost(shop, database, new Deadline(200));
  return (path, init) => host.request(path, init);
});
await twoOrdersAtOnce('two requests at once, with no host between them', (database) => {
  const shared = database.begin();
  const app: RequestTarget = shop;
  return async (path, init) => app.request(path, init, shared.tables);
});
process.exit(0);
