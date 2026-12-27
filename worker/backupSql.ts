// The INSERT statements in a backup's database.sql. D1 refuses a statement over 100,000 bytes, on
// import too, so a longer row goes in without its long text, which UPDATEs then add in pieces.
// scripts/split-long-sql.mjs does the same to backups made before this; keep the two in step.

/** The longest statement written, in bytes. D1's limit is 100,000. */
const MAX_STATEMENT = 90_000;
/** In a row that's too long, the values over this many bytes are added in pieces. */
const LONG_VALUE = 1_000;
/** The most text added at once, in bytes as written, quotes included. */
const PIECE = 50_000;

const encoder = new TextEncoder();

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

function sqlValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cannot back up a non-finite database number");
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`Cannot back up database value of type ${typeof value}`);
}

/** Bytes this character takes in a statement; a quote is written twice. */
function written(char: string): number {
  const code = char.codePointAt(0)!;
  return char === "'" ? 2 : code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/** The text in pieces of at most PIECE bytes, never splitting a character. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let at = 0;
  let bytes = 0;
  for (const char of text) {
    const size = written(char);
    if (bytes + size > PIECE) {
      out.push(text.slice(start, at));
      start = at;
      bytes = 0;
    }
    bytes += size;
    at += char.length;
  }
  out.push(text.slice(start));
  return out;
}

function rowStatements(table: string, row: Record<string, unknown>): string[] {
  const columns = Object.keys(row);
  if (columns.length === 0) throw new Error(`Cannot back up an empty row in ${table}`);
  const name = quoteIdentifier(table);
  const insert = (values: string[]) =>
    `INSERT INTO ${name} (${columns.map(quoteIdentifier).join(", ")}) VALUES (${values.join(", ")});`;
  const values = columns.map((column) => sqlValue(row[column]));
  const whole = insert(values);
  // No character takes more than three bytes for each unit of length.
  if (whole.length * 3 <= MAX_STATEMENT || encoder.encode(whole).length <= MAX_STATEMENT) return [whole];

  const isLong = columns.map((column, i) => typeof row[column] === "string" && encoder.encode(values[i]).length > LONG_VALUE);
  // Every other value names the row, its key among them.
  const where = columns.flatMap((column, i) => (isLong[i] ? [] : [`${quoteIdentifier(column)} IS ${values[i]}`])).join(" AND ");
  return [
    insert(values.map((value, i) => (isLong[i] ? "''" : value))),
    ...columns.flatMap((column, i) => (isLong[i]
      ? pieces(row[column] as string).map((piece) =>
        `UPDATE ${name} SET ${quoteIdentifier(column)} = ${quoteIdentifier(column)} || ${sqlValue(piece)} WHERE ${where};`)
      : [])),
  ];
}

export function insertStatements(table: string, rows: Record<string, unknown>[]): string[] {
  return rows.flatMap((row) => rowStatements(table, row));
}
