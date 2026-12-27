// Make an older backup's database.sql importable when a record in it is too long for D1.
//
//   node scripts/split-long-sql.mjs database.sql
//
// D1 refuses a statement over 100,000 bytes, so the import stops with "statement too long". This
// writes database.split.sql, in which each long record goes in without its long text and UPDATEs add
// the text in pieces. The original file isn't changed. Backups made since Lantern began doing this
// itself (worker/backupSql.ts; keep the two in step) don't need it.

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const MAX_STATEMENT = 90_000;
const LONG_VALUE = 1_000;
const PIECE = 50_000;

const bytes = (text) => Buffer.byteLength(text);

/** The file cut after each statement's semicolon. Joined again, the parts are the file. */
export function statements(sql) {
  const parts = [];
  const next = /['";]|--/g;
  let start = 0;
  for (let match; (match = next.exec(sql)); ) {
    if (match[0] === ";") {
      parts.push(sql.slice(start, next.lastIndex));
      start = next.lastIndex;
      continue;
    }
    // Skip to the end of the text, name or comment. A doubled quote reads as two texts side by side.
    const end = sql.indexOf(match[0] === "--" ? "\n" : match[0], next.lastIndex);
    if (end === -1) {
      if (match[0] === "--") break;
      throw new Error("This file ends in the middle of a record. Download it again.");
    }
    next.lastIndex = end + 1;
  }
  if (start < sql.length) parts.push(sql.slice(start));
  return parts;
}

function pieces(text) {
  const out = [];
  let start = 0;
  let at = 0;
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    const written = char === "'" ? 2 : code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (size + written > PIECE) {
      out.push(text.slice(start, at));
      start = at;
      size = 0;
    }
    size += written;
    at += char.length;
  }
  out.push(text.slice(start));
  return out;
}

function splitInsert(statement) {
  const head = /^\s*INSERT INTO ("(?:[^"]|"")+") \(((?:"(?:[^"]|"")+"(?:, )?)+)\) VALUES \(/.exec(statement);
  const values = [];
  let at = head?.[0].length ?? 0;
  while (head) {
    const start = at;
    if (statement[at] === "'") {
      do at = statement.indexOf("'", at + 1) + 1; while (at > 0 && statement[at] === "'");
      if (at === 0) break;
    } else {
      while (at < statement.length && !",)".includes(statement[at])) at++;
    }
    values.push(statement.slice(start, at));
    if (!statement.startsWith(", ", at)) break;
    at += 2;
  }
  const columns = head?.[2].match(/"(?:[^"]|"")+"/g) ?? [];
  if (!head || statement.slice(at) !== ");" || values.length !== columns.length) {
    throw new Error("A long statement in this file isn't one Lantern's backup writes, so nothing was changed.");
  }
  const [lead] = /^\s*/.exec(statement);
  const table = head[1];
  const isLong = values.map((value) => value.startsWith("'") && bytes(value) > LONG_VALUE);
  const where = columns.flatMap((column, i) => (isLong[i] ? [] : [`${column} IS ${values[i]}`])).join(" AND ");
  return lead + [
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.map((value, i) => (isLong[i] ? "''" : value)).join(", ")});`,
    ...columns.flatMap((column, i) => (isLong[i]
      ? pieces(values[i].slice(1, -1).replaceAll("''", "'")).map((piece) =>
        `UPDATE ${table} SET ${column} = ${column} || '${piece.replaceAll("'", "''")}' WHERE ${where};`)
      : [])),
  ].join("\n");
}

/** The same database in statements D1 accepts, and how many records had to be split. */
export function splitLongStatements(sql) {
  let split = 0;
  const out = statements(sql).map((statement) => {
    if (bytes(statement.trimStart()) <= MAX_STATEMENT) return statement;
    split++;
    return splitInsert(statement);
  });
  return { sql: out.join(""), split };
}

export async function run(file, log = console.log) {
  if (!file) throw new Error("Usage: node scripts/split-long-sql.mjs database.sql");
  const { sql, split } = splitLongStatements(await readFile(file, "utf8"));
  if (!split) {
    log(`Nothing in ${file} is too long for D1. Import it as it is.`);
    return file;
  }
  const out = `${file.replace(/\.sql$/, "")}.split.sql`;
  await writeFile(out, sql);
  log(`Split ${split} long ${split === 1 ? "record" : "records"}. Import ${out} instead of ${file}.`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run(process.argv[2]);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
