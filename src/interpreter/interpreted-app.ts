import { refuse } from '../check/execution.ts';
import type { DatabaseSchema } from '../schema/database-schema.ts';
import { AppValue, areInvariants, SchemaValue } from './framework.ts';
import type { AppFunction } from './functions.ts';
import { diskFiles, loadApp } from './modules.ts';
import type { AppFiles } from './modules.ts';
import { OwnHandlers } from './own-handlers.ts';
import { pathFaultOf } from './path-text.ts';
import type { AnyRegistration } from './registrations.ts';
import { routerFaultOf } from './routers.ts';
import type { UnreadFunction } from './tree.ts';

/** An app that the interpreter knows as a whole: each route and each middleware that it registers, and nothing else that can answer a request. */
export interface InterpretedApp {
  readonly schema: DatabaseSchema;
  /** In the order of the file. */
  readonly registrations: readonly AnyRegistration[];
  /** Who answers when no handler of a route does. */
  readonly handlers: OwnHandlers;
  readonly invariants: Readonly<Record<string, AppFunction>>;
  /** The functions of the app that the interpreter could not read. */
  readonly unread: readonly UnreadFunction[];
}

/**
 * Reads the main file of an app and every file that it imports. Node.js runs no code of the app.
 * It refuses the whole app when it cannot follow the code of a file, when the app does something with its routes that it does not know, or when the routers of Hono fail on its paths or are not known to agree on them.
 */
export async function readApp(path: string, files: AppFiles = diskFiles): Promise<InterpretedApp> {
  const loaded = await loadApp(path, files);
  const app = loaded.exported('app');
  const schema = loaded.exported('schema');
  const invariants = loaded.exported('invariants');
  if (!(app instanceof AppValue)) return refuse('the export "app" is not what defineApp() gives');
  // The host gives the handlers the tables of the export.
  if (!(schema instanceof SchemaValue) || app.schema !== schema) return refuse('the export "schema" is not the one that defineApp() got');
  if (!areInvariants(invariants)) return refuse('the export "invariants" is no object whose values are functions of the app');
  const fault = pathFaultOf(app.registrations) ?? routerFaultOf(app.registrations);
  if (fault !== undefined) return refuse(fault);
  return { schema: schema.schema, registrations: app.registrations, handlers: new OwnHandlers(app.onError, app.notFound), invariants, unread: loaded.unread };
}
