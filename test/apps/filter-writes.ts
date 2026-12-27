import * as z from 'zod';
import { database, defineApp, input, integer, table } from '../../src/index.ts';

// JavaScript never runs a filter on an empty table, and it runs it once for each row of a table with rows.
// So what a filter writes differs from what one run of it writes. Each route under /bug breaks the invariant on some database.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
  notes: table({ size: integer({ min: 0, max: 1_000 }) }),
});

export const invariants = schema.invariants({
  'the done part never passes the total': (db) => db.tasks.every((task) => task.done <= task.total),
});

export const app = defineApp(schema);

const Body = z.object({ total: z.int32().min(0).max(10) });

app.post('/tasks', input(Body), async (c) => {
  await c.env.tasks.insert({ total: c.req.valid('json').total, done: 0 });
  return c.json({}, 201);
});

app.post('/bug/counter', input(Body), async (c) => {
  let rows = 0;
  await c.env.tasks.some((row) => {
    rows += 1;
    return row.done > 1_000;
  });
  if (rows !== 1) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/step', input(Body), async (c) => {
  let rows = 0;
  await c.env.tasks.some((row) => {
    rows++;
    return row.done > 1_000;
  });
  if (rows !== 1) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/logical', input(Body), async (c) => {
  let seen: boolean | undefined;
  await c.env.tasks.some((row) => {
    seen ??= true;
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/pattern', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => {
    [{ seen }] = [{ seen: true }];
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/pattern-with-a-default', input(Body), async (c) => {
  let seen = false;
  const nothing: readonly boolean[] = [];
  await c.env.tasks.some((row) => {
    [seen = true] = nothing;
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/loop-variable', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => {
    for (seen of [true]);
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/loop-key', input(Body), async (c) => {
  let seen = '';
  await c.env.tasks.some((row) => {
    for (seen in { yes: true });
    return row.done > 0;
  });
  if (seen === '') await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/property', input(Body), async (c) => {
  const note = { seen: false };
  await c.env.tasks.some((row) => {
    note.seen = true;
    return row.done > 0;
  });
  if (!note.seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/element', input(Body), async (c) => {
  const counts = [0];
  await c.env.tasks.some((row) => {
    counts[0]! += 1;
    return row.done > 0;
  });
  if (counts[0] === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/delete', input(Body), async (c) => {
  const open: { door?: boolean } = { door: true };
  await c.env.tasks.some((row) => {
    delete open.door;
    return row.done > 0;
  });
  if (open.door) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/helper', input(Body), async (c) => {
  let seen = false;
  function note(): void {
    seen = true;
  }
  await c.env.tasks.some((row) => {
    note();
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/caught', input(Body), async (c) => {
  let seen = false;
  await c.env.tasks.some((row) => {
    try {
      seen = true;
    } catch {
      return true;
    }
    return row.done > 0;
  });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

class Door {
  passed = false;
  get limit(): number {
    this.passed = true;
    return 0;
  }
}

app.post('/bug/getter', input(Body), async (c) => {
  const door = new Door();
  await c.env.tasks.some((row) => row.done > door.limit);
  if (!door.passed) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/class-field', input(Body), async (c) => {
  let seen = false;
  class Note {
    readonly made = (seen = true);
  }
  await c.env.tasks.some((row) => new Note().made && row.done > 0);
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/bug/where', input(Body), async (c) => {
  let seen = false;
  const rows = await c.env.tasks.where((row) => {
    seen = true;
    return row.done > 0;
  });
  for (const row of rows) await c.env.tasks.update(row.id, { done: 0 });
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

// A worker that starts with the module. Its code belongs to the run of no handler, but it works for the run that goes on.
type Work = () => Promise<void>;
let jobs: readonly { readonly work: Work; readonly end: () => void }[] = [];
let wake = Promise.withResolvers<void>();
const worker = async (): Promise<void> => {
  await wake.promise;
  wake = Promise.withResolvers<void>();
  const taken = jobs;
  jobs = [];
  for (const { work, end } of taken) {
    await work().catch(() => undefined);
    end();
  }
  return worker();
};
void worker();

app.post('/bug/worker', input(Body), async (c) => {
  let seen = false;
  const { promise, resolve } = Promise.withResolvers<void>();
  const work = async () => {
    await c.env.tasks.some((row) => {
      seen = true;
      return row.done > 0;
    });
  };
  jobs = [...jobs, { work, end: resolve }];
  wake.resolve();
  await promise;
  if (!seen) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

/** Handles a failure of work that a filter cannot wait for. */
const quietly = (work: Promise<unknown>): void => {
  void work.catch(() => undefined);
};

app.post('/bug/insert', input(Body), async (c) => {
  await c.env.notes.some((row) => {
    quietly(c.env.tasks.insert({ total: 0, done: 1 }));
    return row.size > 0;
  });
  return c.json({}, 200);
});

app.post('/bug/update', input(Body), async (c) => {
  const task = await c.env.tasks.insert({ total: 0, done: 0 });
  await c.env.notes.some((row) => {
    quietly(c.env.tasks.update(task.id, { done: 1 }));
    return row.size > 0;
  });
  return c.json({}, 200);
});

app.post('/bug/table-delete', input(Body), async (c) => {
  await c.env.notes.some((row) => {
    quietly(c.env.tasks.delete(1));
    return row.size > 0;
  });
  return c.json({}, 200);
});

// The filter repairs each wrong row in the check. With no note, JavaScript never runs it.
app.post('/bug/update-in-a-loop', input(Body), async (c) => {
  for (const task of await c.env.tasks.where((each) => each.total === 0)) {
    const repair = async (): Promise<void> => {
      try {
        await c.env.tasks.update(task.id, { done: 0 });
      } catch {
        // The loop goes on.
      }
    };
    await c.env.tasks.update(task.id, { done: 1 });
    await c.env.notes.some((row) => Boolean(repair()) && row.size > 0);
  }
  return c.json({}, 200);
});

// A call of a native function that changes its receiver.
app.post('/bug/push', input(Body), async (c) => {
  const seen: number[] = [];
  await c.env.tasks.some((row) => {
    seen.push(row.id);
    return row.done > 0;
  });
  if (seen.length === 0) await c.env.tasks.insert({ total: 0, done: 1 });
  return c.json({}, 200);
});

app.post('/right/local', input(Body), async (c) => {
  for (const task of await c.env.tasks.where((row) => {
    const limit = row.total - 1;
    return row.done <= limit;
  })) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});

app.post('/right/local-that-changes', input(Body), async (c) => {
  for (const task of await c.env.tasks.where((row) => {
    let ok = row.done < row.total;
    ok = ok && row.total > 0;
    let steps = 0;
    for (steps = 0; steps < 3; steps++);
    let last = 0;
    for (last of [1, 2]) steps += last;
    [last] = [steps];
    return ok;
  })) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});

app.post('/right/pure-helper', input(Body), async (c) => {
  const isOpen = (task: { readonly total: number; readonly done: number }): boolean => {
    let ok = task.total > 0;
    ok = ok && task.done < task.total;
    return ok;
  };
  for (const task of await c.env.tasks.where((row) => isOpen(row))) await c.env.tasks.update(task.id, { done: task.done + 1 });
  return c.json({}, 200);
});

// Writes of the handler itself, also in a callback of a plain list that is called some or filter.
app.post('/right/handler', input(Body), async (c) => {
  let calls = 0;
  const note: { total: number; extra?: number } = { total: 0, extra: 1 };
  const sizes = [1, 2].filter((size) => {
    calls += 1;
    return size > 1;
  });
  [1].some(() => (note.total = calls));
  delete note.extra;
  [calls = 5] = sizes;
  if (note.extra === undefined && note.total === 2 && calls === 2) await c.env.tasks.insert({ total: 2, done: calls });
  return c.json({}, 200);
});

app.post('/right/handler-bug', input(Body), async (c) => {
  let calls = 0;
  [1, 2].forEach(() => (calls += 1));
  await c.env.tasks.insert({ total: 1, done: calls });
  return c.json({}, 200);
});
