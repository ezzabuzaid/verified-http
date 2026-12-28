import type { Hono } from 'hono';
import { database, defineApp, integer, table } from '../../src/index.ts';

// Each route has a loop over the rows of a table. JavaScript runs the body once for each row, and the check runs it once for all rows.
// A route under `/bug/` writes a `done` that is larger than `total` when the table has the right number of rows.
// A route under `/right/` never does.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
  notes: table({ size: integer({ min: 0, max: 10 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

type Tables = (typeof app extends Hono<infer E> ? E : never)['Bindings'];
type Task = { readonly id: number; readonly total: number; readonly done: number };

const route = (path: string, work: (tasks: Tables['tasks'], notes: Tables['notes']) => Promise<unknown>) =>
  app.post(path, async (c) => {
    await work(c.env.tasks, c.env.notes);
    return c.json({}, 200);
  });
const every = (task: Task): boolean => task.done >= 0;
const wrong = { total: 0, done: 1 };

// The function that counts is reached in a way that its name does not show.
route('/bug/keys-of-the-row', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const task of await tasks.where(every)) Object.keys(task).forEach(add);
  if (count > 3) await tasks.insert(wrong);
});
route('/bug/keys', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const _task of await tasks.where(every)) Object.keys({ done: 1 }).forEach(add);
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/array-of', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const task of await tasks.where(every)) Array.of(task).forEach(add);
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/list-forEach', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const task of await tasks.where(every)) {
    const parts = [task.done];
    parts.forEach(add);
  }
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/list-map', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const task of await tasks.where(every)) {
    const parts = [task.done];
    parts.map(add);
  }
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/new', async (tasks) => {
  let count = 0;
  class Seen {
    constructor() {
      count += 1;
    }
  }
  for (const _task of await tasks.where(every)) new Seen();
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/alias', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const _task of await tasks.where(every)) {
    const same = add;
    same();
  }
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/direct', async (tasks) => {
  let count = 0;
  const add = () => {
    count += 1;
  };
  for (const _task of await tasks.where(every)) add();
  if (count > 1) await tasks.insert(wrong);
});

// The body itself writes to something that is older than the turn.
route('/bug/variable', async (tasks) => {
  let count = 0;
  for (const _task of await tasks.where(every)) count += 1;
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/alias-of-object', async (tasks) => {
  const seen = { count: 0 };
  for (const _task of await tasks.where(every)) {
    const same = seen;
    same.count += 1;
  }
  if (seen.count > 1) await tasks.insert(wrong);
});
route('/bug/element', async (tasks) => {
  const seen = [0];
  for (const _task of await tasks.where(every)) {
    const same = seen;
    same[same.length] = 1;
  }
  if (seen.length > 2) await tasks.insert(wrong);
});
route('/bug/step', async (tasks) => {
  const seen = { count: 0 };
  for (const _task of await tasks.where(every)) {
    const same = seen;
    same.count++;
  }
  if (seen.count > 1) await tasks.insert(wrong);
});
route('/bug/delete', async (tasks) => {
  const doors: Record<string, number> = { a: 1, b: 1 };
  for (const _task of await tasks.where(every)) {
    const same = doors;
    delete same[Object.keys(same)[0] ?? ''];
  }
  if (Object.keys(doors).length === 0) await tasks.insert(wrong);
});
route('/bug/delete-in-a-chain', async (tasks) => {
  const doors: { open?: Record<string, number> } = { open: { a: 1, b: 1 } };
  for (const _task of await tasks.where(every)) {
    const same = doors;
    delete same.open?.[Object.keys(same.open)[0] ?? ''];
  }
  if (Object.keys(doors.open ?? {}).length === 0) await tasks.insert(wrong);
});
route('/bug/pattern', async (tasks) => {
  const seen = { count: 0 };
  for (const _task of await tasks.where(every)) {
    const same = seen;
    [same.count] = [same.count + 1];
  }
  if (seen.count > 1) await tasks.insert(wrong);
});
route('/bug/loop-target', async (tasks) => {
  const seen = { count: 0 };
  for (const _task of await tasks.where(every)) {
    const same = seen;
    for (same.count of [same.count + 1]);
  }
  if (seen.count > 1) await tasks.insert(wrong);
});
route('/bug/private', async (tasks) => {
  class Counter {
    #count = 0;
    static add(counter: Counter): void {
      counter.#count += 1;
    }
    get count(): number {
      return this.#count;
    }
  }
  const counter = new Counter();
  for (const _task of await tasks.where(every)) Counter.add(counter);
  if (counter.count > 1) await tasks.insert(wrong);
});
route('/bug/super', async (tasks) => {
  class Plain {
    [name: string]: any;
  }
  class Counter extends Plain {
    add(): void {
      super.count = this.count + 1;
    }
  }
  const counter = new Counter();
  counter.count = 0;
  for (const _task of await tasks.where(every)) {
    const same = counter;
    same.add();
  }
  if (counter.count > 1) await tasks.insert(wrong);
});
// `var` in a body is one variable for all turns.
route('/bug/var', async (tasks) => {
  for (const task of await tasks.where(every)) {
    var count: number | undefined = (count ?? 0) + 1;
    if (count > 1) await tasks.update(task.id, { done: task.total + 1 });
  }
});
// The variable belongs to the body of a loop, but not to the body of the loop over the rows.
route('/bug/variable-of-another-loop', async (tasks) => {
  for (const _turn of [1]) {
    let count = 0;
    const add = () => {
      count += 1;
    };
    for (const _task of await tasks.where(every)) {
      const same = add;
      same();
    }
    if (count > 1) await tasks.insert(wrong);
  }
});
route('/bug/row', async (tasks) => {
  for (const task of await tasks.where(every)) {
    const same: { done: number } = task;
    if (task.total === 0) same.done = 0;
    await tasks.update(task.id, { total: 0, done: task.done });
  }
});

// The body leaves work behind, and that work goes on after the loop.
route('/bug/late-count', async (tasks) => {
  let count = 0;
  const later = async () => {
    await null;
    try {
      count += 1;
    } catch {}
  };
  for (const _task of await tasks.where(every)) {
    const same = later;
    void same();
  }
  await tasks.count();
  if (count > 1) await tasks.insert(wrong);
});
route('/bug/late-push', async (tasks) => {
  const seen: number[] = [];
  const later = async () => {
    await null;
    try {
      seen.push(1);
    } catch {}
  };
  for (const _task of await tasks.where(every)) {
    const same = later;
    void same();
  }
  await tasks.count();
  if (seen.length > 1) await tasks.insert(wrong);
});
route('/bug/late-insert', async (tasks) => {
  const before = await tasks.count();
  const later = async () => {
    await null;
    try {
      await tasks.insert({ total: 0, done: 0 });
    } catch {}
  };
  for (const _task of await tasks.where(every)) {
    const same = later;
    void same();
  }
  await tasks.count();
  if ((await tasks.count()) > before + 1) await tasks.insert(wrong);
});

// The body ends the loop before its last row.
route('/bug/break', async (tasks) => {
  for (const task of await tasks.where(every)) {
    if (task.done > 5) break;
    await tasks.update(task.id, { done: 0 });
  }
  await tasks.insert(wrong);
});
route('/bug/return', async (tasks) => {
  for (const task of await tasks.where(every)) if (task.done > 5) return;
  await tasks.insert(wrong);
});
route('/bug/throw-in-a-helper', async (tasks) => {
  const mustBeSmall = (task: Task): void => {
    if (task.done > 5) throw new Error('too much is done');
  };
  for (const task of await tasks.where(every)) mustBeSmall(task);
  await tasks.insert(wrong);
});
route('/bug/continue-outside', async (tasks) => {
  outside: for (const _turn of [1]) {
    for (const task of await tasks.where(every)) if (task.done > 5) continue outside;
    await tasks.insert(wrong);
  }
});

route('/bug/loop-in-a-loop', async (tasks, notes) => {
  const inner = await notes.where((note) => note.size >= 0);
  const before = await tasks.count();
  for (const task of await tasks.where(every)) {
    for (const _note of inner);
    await tasks.delete(task.id);
  }
  if (before > 1 && (await tasks.count()) === 0) await tasks.insert(wrong);
});

// The store always answers a count, so the loop goes on to the wrong write.
route('/bug/count-in-a-loop', async (tasks, notes) => {
  for (const task of await tasks.where(every)) {
    const count = await notes.count();
    if (count >= 0) await tasks.update(task.id, { total: 0, done: 1 });
  }
});

// The first row takes everything from an iterator that is older than the loop, so the next row finds it empty.
route('/bug/iterator-in-a-loop', async (tasks) => {
  const once = [1].values();
  for (const task of await tasks.where(every)) {
    let count = 0;
    for (const _each of once) count += 1;
    if (count === 0) await tasks.update(task.id, { total: 0, done: 1 });
  }
});
route('/bug/iterator-in-a-pattern', async (tasks) => {
  const once = [1].values();
  for (const task of await tasks.where(every)) {
    const [first] = once;
    if (first === undefined) await tasks.update(task.id, { total: 0, done: 1 });
  }
});
route('/bug/iterator-in-a-spread', async (tasks) => {
  const once = [1].values();
  for (const task of await tasks.where(every)) if ([...once].length === 0) await tasks.update(task.id, { total: 0, done: 1 });
});

// The body changes only what it made itself, so the loop is followed.
const own = (path: string, extra: (task: Task) => number | Promise<number>) => {
  route(`/right${path}`, async (tasks) => {
    for (const task of await tasks.where(every)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 2 < 0 ? 0 : task.total + (await extra(task)) - 2 });
  });
  route(`/bug${path}`, async (tasks) => {
    for (const task of await tasks.where((each) => each.total < 1_000)) await tasks.update(task.id, { done: task.total + (await extra(task)) - 1 });
  });
};
own('/own-variable', () => {
  let count = 0;
  [1, 1].forEach((each) => {
    count += each;
  });
  return count;
});
own('/own-variable-of-a-loop', () => {
  let last = 0;
  for (const _turn of [1]) {
    let count = 0;
    const add = () => {
      count += 1;
    };
    add();
    add();
    last = count;
  }
  return last;
});
own('/own-object', () => {
  const seen = { count: 0, list: [0] };
  seen.count += 1;
  seen.list[0] = 1;
  return seen.count + (seen.list[0] ?? 0);
});
own('/own-class', () => {
  class Counter {
    count: number;
    constructor(count: number) {
      this.count = count;
    }
    add(): number {
      this.count += 1;
      return this.count;
    }
  }
  return new Counter(1).add();
});
own('/own-async', async () => {
  let count = 0;
  const add = async () => {
    await null;
    count += 1;
  };
  await add();
  await add();
  return count;
});

route('/right/body', async (tasks) => {
  for (const task of await tasks.where(every)) {
    let done = 0;
    const lower = () => {
      done = task.total;
    };
    if (task.done > 5) lower();
    await tasks.update(task.id, { done });
  }
});
// The loop runs in a function that has not waited yet, so the code after the call goes on while the body waits.
route('/right/loop-in-a-function', async (tasks) => {
  let isDone = false;
  const reset = async (rows: Iterable<Task>): Promise<void> => {
    for (const task of rows) await tasks.update(task.id, { done: 0 });
  };
  const work = reset(await tasks.where(every));
  isDone = true;
  await work;
  if (!isDone) await tasks.insert(wrong);
  await tasks.count();
});

// The body holds a note, so the table of notes is not empty.
route('/right/count-beside-its-row', async (tasks, notes) => {
  for (const task of await tasks.where(every)) {
    const note = await notes.get(task.id);
    if (note && (await notes.count()) === 0) await tasks.update(task.id, { total: 0, done: 1 });
  }
});
// A count is never below 0, and this one is of a table that the body has no row of.
route('/right/count-of-another-table', async (tasks, notes) => {
  for (const task of await tasks.where(every)) if ((await notes.count()) < 0) await tasks.update(task.id, { total: 0, done: 1 });
});
