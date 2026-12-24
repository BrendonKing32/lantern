// Test doubles for D1 and R2 backed by real SQLite (node:sqlite) and memory,
// with every migration applied, so tests run the Worker's actual SQL.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Value = string | number | null;

class Statement {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private args: Value[] = [],
  ) {}
  bind(...args: unknown[]) {
    return new Statement(this.db, this.sql, args.map((a) => (a === undefined ? null : (a as Value))));
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...this.args) as T[], success: true, meta: {} };
  }
  async first<T>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.args) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (column ? row[column] : { ...row }) as T;
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  runSync() {
    const isQuery = /^\s*(select|with)\b/i.test(this.sql);
    if (isQuery) return { results: this.db.prepare(this.sql).all(...this.args), success: true, meta: {} };
    const r = this.db.prepare(this.sql).run(...this.args);
    return { results: [], success: true, meta: { changes: Number(r.changes) } };
  }
}

export function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  const dir = join(process.cwd(), "migrations"); // tests run from the repository root
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(dir, file), "utf8"));
  }
  return {
    raw: db,
    prepare: (sql: string) => new Statement(db, sql),
    async batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => s.runSync());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export function memoryR2() {
  const objects = new Map<string, string>();
  const metadata = new Map<string, Record<string, string>>();
  const httpMetadata = new Map<string, Record<string, unknown>>();
  // R2 stores the MD5 of every single-part upload, which the off-site push names files by.
  const checksums = (value: string | Uint8Array) => ({ md5: new Uint8Array(createHash("md5").update(value).digest()).buffer });
  const size = (value: string | Uint8Array) => typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength;
  return {
    objects,
    /** Make puts to keys matching this fail, to test what happens when storage does. */
    failPuts: null as RegExp | null,
    async get(key: string) {
      const value = objects.get(key);
      return value === undefined ? null : {
        text: async () => value,
        get body() { return new Response(value).body; },
        key,
        httpMetadata: httpMetadata.get(key),
        customMetadata: metadata.get(key),
      };
    },
    /** Metadata only, as R2's head(): no body to read. */
    async head(key: string) {
      const value = objects.get(key);
      return value === undefined ? null : {
        key,
        size: size(value),
        checksums: checksums(value),
        httpMetadata: httpMetadata.get(key),
        customMetadata: metadata.get(key),
      };
    },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
    async put(
      key: string,
      value: string | Uint8Array | ReadableStream,
      options?: { customMetadata?: Record<string, string>; httpMetadata?: Record<string, unknown> },
    ) {
      if (this.failPuts?.test(key)) throw new Error(`R2 put failed for ${key}`);
      objects.set(key, value instanceof ReadableStream ? await new Response(value).text() : value as string);
      if (options?.customMetadata) metadata.set(key, { ...options.customMetadata });
      else metadata.delete(key);
      if (options?.httpMetadata) httpMetadata.set(key, { ...options.httpMetadata });
      else httpMetadata.delete(key);
      return { key };
    },
    /** Make deletes that include a key matching this fail, to test what happens when storage does. */
    failDeletes: null as RegExp | null,
    /** Every delete call's keys, in order, to check how deletes are batched. */
    deleteCalls: [] as string[][],
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      // Real R2 refuses more than 1000 keys in one delete.
      if (list.length > 1000) throw new Error("R2 delete accepts at most 1000 keys");
      this.deleteCalls.push([...list]);
      if (this.failDeletes && list.some((key) => this.failDeletes!.test(key))) {
        throw new Error("R2 delete failed");
      }
      for (const key of list) {
        objects.delete(key);
        metadata.delete(key);
        httpMetadata.delete(key);
      }
    },
  };
}

/**
 * Wraps a D1 double so the next `first()` read whose SQL matches `pattern` returns its row only
 * once `release()` is called. Lets a test land one request between another's read and its write.
 */
export function holdNextRead(d1: ReturnType<typeof sqliteD1>, pattern: RegExp) {
  let reached!: () => void;
  const atRead = new Promise<void>((r) => (reached = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let armed = true;
  const db = {
    ...d1,
    prepare(sql: string) {
      const statement = d1.prepare(sql);
      if (!armed || !pattern.test(sql)) return statement;
      armed = false;
      return {
        bind: (...args: unknown[]) => {
          const bound = statement.bind(...args);
          return {
            first: async <T>(column?: string) => {
              const row = await bound.first<T>(column);
              reached();
              await gate;
              return row;
            },
          };
        },
      };
    },
  };
  return { db, atRead, release };
}
