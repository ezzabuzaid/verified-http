import { database, defineApp, integer, table } from '../../src/index.ts';

// Each invariant whose name starts with "writes" changes something. The check reads one row for all rows, so it cannot say how often that happens.
export const schema = database({
  tasks: table({ total: integer({ min: 0, max: 1_000 }), done: integer({ min: 0, max: 1_000 }) }),
});

type Task = { readonly total: number; readonly done: number };

let rows = 0;
const note: { seen: boolean; door?: boolean } = { seen: false, door: true };
const count = (): void => {
  rows = 1;
};
const door = {
  passed: false,
  get limit(): number {
    this.passed = true;
    return 0;
  },
};
const isFine = (task: Task): boolean => {
  let ok = task.done >= 0;
  ok = ok && task.done <= task.total;
  return ok;
};

export const invariants = schema.invariants({
  'writes a counter in every': (db) =>
    db.tasks.every((task) => {
      rows += 1;
      return task.done <= task.total;
    }),
  'writes a counter in some': (db) =>
    !db.tasks.some((task) => {
      rows++;
      return task.done > task.total;
    }),
  'writes a counter outside every': (db) => {
    rows += 1;
    return db.tasks.every((task) => task.done <= task.total);
  },
  'writes a property': (db) =>
    db.tasks.every((task) => {
      note.seen = true;
      return task.done <= task.total;
    }),
  'writes a delete': (db) =>
    db.tasks.every((task) => {
      delete note.door;
      return task.done <= task.total;
    }),
  'writes in a helper': (db) =>
    db.tasks.every((task) => {
      count();
      return task.done <= task.total;
    }),
  'writes in a getter': (db) => db.tasks.every((task) => task.done >= door.limit && task.done <= task.total),
  'has local variables': (db) =>
    db.tasks.every((task) => {
      const rest = task.total - task.done;
      let ok = rest >= 0;
      ok = ok && task.total >= 0;
      return ok;
    }),
  'has a pure helper': (db) => db.tasks.every((task) => isFine(task)),
});

export const app = defineApp(schema);

app.post('/tasks', async (c) => {
  await c.env.tasks.insert({ total: 1, done: 0 });
  return c.json({}, 201);
});

app.post('/rows', async (c) => c.json({ rows }, 200));
