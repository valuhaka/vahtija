/**
 * Read-only SQL access to the pipeline's store.
 *
 * Today the pipeline writes SQLite (`data/vahti.sqlite`); per docs/stack.md
 * it moves to Postgres (Supabase) later. Queries are written once, with `?`
 * placeholders, in the SQL subset both engines accept; each driver adapts
 * them. Pages only ever go through `queries.ts`.
 *
 * Configure with VAHTI_DATABASE_URL:
 *   postgres://user:pass@host:5432/db   Postgres / Supabase
 *   sqlite:../data/vahti.sqlite         SQLite file (the `sqlite:` prefix is optional)
 * Unset, it defaults to the pipeline's SQLite file at <repo>/data/vahti.sqlite.
 */
import { resolve } from 'node:path';

export type SqlParam = string | number | null;

export interface SqlClient {
  readonly engine: 'sqlite' | 'postgres';
  /** Run a read query and return every row. */
  all<T>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  /** Whether a table exists, so queries can skip tables the pipeline has not created yet. */
  hasTable(name: string): Promise<boolean>;
  /** Whether a table has a column, for columns added after a table first shipped. */
  hasColumn(table: string, column: string): Promise<boolean>;
  close(): Promise<void>;
}

export type Target = { engine: 'postgres'; url: string } | { engine: 'sqlite'; path: string };

/** <repo>/data/vahti.sqlite, found from the site's working directory (`site/`). */
export function defaultSqlitePath(cwd: string = process.cwd()): string {
  return resolve(cwd, '..', 'data', 'vahti.sqlite');
}

export function parseTarget(value: string | undefined): Target {
  const raw = value?.trim();
  if (!raw) return { engine: 'sqlite', path: defaultSqlitePath() };
  if (/^postgres(ql)?:\/\//i.test(raw)) return { engine: 'postgres', url: raw };
  return { engine: 'sqlite', path: raw.replace(/^sqlite:(\/\/)?/i, '') };
}

/**
 * Open the configured store, or return null when it is not reachable
 * (for example a fresh checkout with no `data/` yet). Callers render an
 * empty state instead of failing the build.
 */
export async function openDatabase(
  value: string | undefined = process.env.VAHTI_DATABASE_URL,
): Promise<SqlClient | null> {
  const target = parseTarget(value);
  try {
    if (target.engine === 'postgres') {
      const { openPostgres } = await import('./postgres.ts');
      return withSchemaCache(await openPostgres(target.url));
    }
    const { openSqlite } = await import('./sqlite.ts');
    return withSchemaCache(openSqlite(target.path));
  } catch (error) {
    console.warn(`[vahtija] database unavailable (${target.engine}): ${describeError(error, target)}`);
    return null;
  }
}

/**
 * Remember hasTable / hasColumn answers for the life of the connection. The
 * queries ask them before every read, and against a remote database each
 * question is a network round trip; the schema does not change mid-build.
 */
export function withSchemaCache(client: SqlClient): SqlClient {
  const tables = new Map<string, Promise<boolean>>();
  const columns = new Map<string, Promise<boolean>>();
  const remember = (cache: Map<string, Promise<boolean>>, key: string, ask: () => Promise<boolean>) => {
    let answer = cache.get(key);
    if (!answer) {
      answer = ask();
      cache.set(key, answer);
      answer.catch(() => cache.delete(key));
    }
    return answer;
  };
  return {
    engine: client.engine,
    all: (sql, params) => client.all(sql, params),
    hasTable: (name) => remember(tables, name, () => client.hasTable(name)),
    hasColumn: (table, column) => remember(columns, `${table}\u0000${column}`, () => client.hasColumn(table, column)),
    close: () => client.close(),
  };
}

/** Where a target points, without credentials: host:port/db or the file path. */
export function describeTarget(target: Target): string {
  if (target.engine === 'sqlite') return target.path;
  try {
    const u = new URL(target.url);
    const user = decodeURIComponent(u.username || '?');
    return `${user}@${u.hostname}:${u.port || '5432'}${u.pathname}`;
  } catch {
    return '(unparseable postgres URL; check that the password is URL-encoded)';
  }
}

/**
 * A connection error as one line. Node reports a failed connect to every
 * address of a host as an AggregateError with an empty message, so the codes
 * of the inner errors are listed; known Supabase mistakes get a hint.
 */
export function describeError(error: unknown, target: Target): string {
  const e = error as Error & { code?: string; errors?: unknown[]; address?: string };
  const parts: string[] = [];
  if (e?.message) parts.push(e.message);
  if (e?.code && !e.message?.includes(e.code)) parts.push(e.code);
  for (const inner of e?.errors ?? []) {
    const i = inner as { code?: string; message?: string; address?: string; port?: number };
    parts.push(i.code ? `${i.code}${i.address ? ` ${i.address}${i.port ? `:${i.port}` : ''}` : ''}` : String(i.message));
  }
  if (parts.length === 0) parts.push(String(error) || 'unknown error');
  let text = `${parts.join('; ')} [${describeTarget(target)}]`;
  const where = describeTarget(target);
  if (target.engine === 'postgres') {
    if (/@db\.[^.]+\.supabase\.co:/.test(where)) {
      text += ' (hint: db.<ref>.supabase.co is the direct connection, IPv6 only; use the Session pooler string from Connect)';
    } else if (/Tenant or user not found/i.test(text)) {
      text += ' (hint: on the Supabase pooler the user is <role>.<project-ref>, e.g. vahti_site.abcd)';
    } else if (/password authentication failed|28P01/i.test(text)) {
      text += ' (hint: wrong password, or one with special characters not URL-encoded; `just db site-role` prints an encoded string)';
    }
  }
  return text;
}
