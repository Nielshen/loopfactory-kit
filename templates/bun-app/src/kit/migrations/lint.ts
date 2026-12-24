// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/**
 * What a migration must not do, and what it may only do in a later release
 * than the code that stopped needing it ("expand and contract", AGENTS.md).
 *
 * This catches mistakes, not intent. It does not see
 * - SQL that is put together at run time (`EXECUTE` in a `DO` block), and what
 *   a called function does;
 * - what a type of the app forbids: a new column of a domain that is NOT NULL;
 * - a new rule for old rows or old code (`CHECK`, `UNIQUE`, a foreign key), and
 *   a change that keeps the names and breaks the meaning.
 * What a migration can reach is up to the role that runs it, and to whoever
 * reviews it.
 */
import type { Finding } from "./index.ts";
import { isLabel, isWord, scan, type Scan, statements, type Token } from "./sql.ts";

const REFUSED = {
  "security-definer": "Leave it out, so the function runs with the caller's rights.",
  concurrently: "All files run in one transaction, where Postgres refuses it. Use the plain statement: on a table of moderate size it is quick.",
  "transaction-control": "Leave it out: all files already run in one transaction.",
  "role-or-path": "Leave it out: the files after it would run with it too. Write the schema in front of the name where one is needed.",
  vacuum: "All files run in one transaction, where Postgres refuses it. Leave it out: Postgres does this by itself.",
  extension: "The role that runs the files must not create one. Ask whoever runs the database.",
  "outside-schema": "The role that runs the files owns only this app's schema. Ask whoever runs the database.",
  psql: "Write plain SQL: no psql reads these files.",
  unreadable: "Close it.",
  "too-deep": "A block can hold others without a DO of their own: `begin ... end;`.",
  "too-long": "If it ran nowhere yet, split it into several files: all that are missing still run in one transaction.",
} as const;

/**
 * How many `DO` may stand in the text of each other. One is what a file needs:
 * a block in a block takes no `DO`. The lint reads the text again for each, so
 * this bounds how often it does.
 */
const MAX_DEPTH = 4;
/**
 * Words, texts and signs in a file, those in its `DO` blocks too. As much as
 * 120,000 rows of three values, or some 5 MB of SQL that somebody wrote. The
 * lint keeps a statement as a whole, so this bounds its memory.
 */
const MAX_TOKENS = 1_000_000;

const CONTRACT = {
  drop: "First release code that no longer uses it, and drop it in a later release.",
  rename: "Add the new name beside the old one, write both, and drop the old one in a later release.",
  "type-change": "Add a column with the new type, write both, and drop the old one in a later release.",
  "not-null": "Give it a default, or add it without NOT NULL and set that in a later release, once all code fills it.",
} as const;

/**
 * The only rules that count when the app starts. A file that ran cannot be
 * corrected, so a younger rule must not refuse it on the next empty database.
 * Postgres and `run.ts` refuse most of the rest. `LIMITS` are younger and count
 * all the same: behind them the others were not checked.
 */
export const AT_START: readonly string[] = ["psql", "extension", "security-definer", "too-deep", "too-long"] satisfies (keyof typeof REFUSED)[];

/** They count wherever a file is to run, whatever rules the caller chose. */
export const LIMITS: readonly string[] = ["too-deep", "too-long"] satisfies Limit["rule"][];

type Report = (rule: keyof typeof REFUSED | keyof typeof CONTRACT, at: { readonly line: number } | undefined, what: string) => void;

/** One file while it is read. */
interface Reading {
  /** The tables that this file itself creates: no code uses them yet. */
  readonly fresh: Set<string>;
  readonly report: Report;
  /** How many so far. */
  tokens: number;
}

/** Nothing behind `at` is read. */
class Limit extends Error {
  constructor(
    readonly rule: "too-deep" | "too-long",
    readonly at: Token,
    what: string,
  ) {
    super(`${what}, and nothing from here on was checked`);
  }
}

/** What must be known of a whole file before its statements. It keeps nothing else, for no limit counts here. */
function around(text: string): { reason: string | undefined; marked: boolean; open: Scan["open"] } {
  let reason: string | undefined;
  let marked = false;
  const scanned = scan(text, 1, (comment) => {
    const said = /^\s*contract:(.*)$/i.exec(comment)?.[1]?.trim();
    marked ||= said !== undefined;
    reason ||= said;
  });
  for (const token of scanned.tokens) void token;
  return { reason: reason || undefined, marked, open: scanned.open };
}

/** The reason in `-- contract: <reason>`: the version before this file cannot run on what it leaves. */
export const contractReason = (text: string): string | undefined => around(text).reason;

/** The findings of one file, in the order of its lines. */
export function lint(file: string, text: string): Finding[] {
  const { reason, marked, open } = around(text);
  const mark = marked ? "The `-- contract:` here lacks its reason." : "If that is done: `-- contract: <reason>` in this file.";
  const found: Finding[] = [];
  const report: Report = (rule, at, what) => {
    const line = at?.line ?? 1;
    if (rule in REFUSED) {
      found.push({ file, line, rule, what, instead: REFUSED[rule as keyof typeof REFUSED], contract: false });
    } else if (reason === undefined) {
      found.push({ file, line, rule, what, instead: `${CONTRACT[rule as keyof typeof CONTRACT]} ${mark}`, contract: true });
    }
  };
  if (open) report("unreadable", open, `a ${open.what} that never ends`);
  const reading: Reading = { fresh: new Set(), report, tokens: 0 };
  try {
    for (const statement of statements(counted(scan(text).tokens, reading))) check(statement, reading, 0);
  } catch (error) {
    if (!(error instanceof Limit)) throw error;
    report(error.rule, error.at, error.message);
  }
  return found.toSorted((a, b) => a.line - b.line);
}

function* counted(tokens: Iterable<Token>, reading: Reading): Generator<Token, void> {
  for (const token of tokens) {
    reading.tokens += 1;
    if (reading.tokens > MAX_TOKENS) throw new Limit("too-long", token, `more than ${MAX_TOKENS} words and signs`);
    yield token;
  }
}

/** `depth`: in how many `DO` the statement stands. In the body of one `begin` and `end` are no transaction. */
function check(tokens: readonly Token[], reading: Reading, depth: number): void {
  const { fresh, report } = reading;
  const block = depth > 0;
  const [first, second] = tokens;
  const psql = block ? undefined : tokens.find(({ kind, text }) => kind === "other" && text === "\\");
  if (psql) report("psql", psql, "a psql command");
  if (first?.kind !== "word") return;

  if (isTransaction(tokens, block)) return report("transaction-control", first, words(tokens, 2));
  const path = pathChange(tokens);
  if (path) report("role-or-path", first, path);
  if (isWord(first, "do")) return doBlock(tokens, reading, depth + 1);
  // `drop := 1` in a block.
  if (block && second?.kind === "other") return;
  if (isWord(first, "vacuum")) return report("vacuum", first, "VACUUM");
  if (!isWord(first, "create", "alter", "drop", "reindex")) return;

  const concurrently = tokens.find((token, index) => isWord(token, "concurrently") && (isWord(first, "reindex") || isWord(tokens[index - 1], "index")));
  if (concurrently) return report("concurrently", concurrently, `${words(tokens, 2)} CONCURRENTLY`);
  if (isWord(first, "create") && isWord(second, "extension")) return report("extension", first, "CREATE EXTENSION");
  if (isWord(second, "schema", "extension", "role", "user", "group", "database", "tablespace", "system") && !isWord(tokens[2], "mapping")) {
    return report("outside-schema", first, words(tokens, 2));
  }
  if (isWord(second, "event") && isWord(tokens[2], "trigger")) return report("outside-schema", first, words(tokens, 3));
  const definer = tokens.findIndex((token, index) => isWord(token, "definer") && isWord(tokens[index - 1], "security"));
  if (definer !== -1 && tokens.some((token) => isWord(token, "function", "procedure", "routine"))) {
    report("security-definer", tokens[definer], "SECURITY DEFINER");
  }

  if (isWord(first, "create")) created(tokens, fresh);
  if (isWord(first, "drop")) dropped(tokens, fresh, report);
  if (isWord(first, "alter")) altered(tokens, fresh, report);
}

function isTransaction([first, second, third]: readonly Token[], block: boolean): boolean {
  // In a block they may be variables: `commit := 1`.
  if (isWord(first, "commit", "rollback")) return !block || second === undefined || isWord(second, "and");
  if (isWord(first, "set")) {
    return isWord(second, "transaction") || (isWord(second, "session") && isWord(third, "characteristics"));
  }
  if (block) return false;
  return isWord(first, "begin", "end", "abort", "savepoint", "release") || (isWord(first, "start", "prepare") && isWord(second, "transaction"));
}

const PATH = ["role", "session_authorization", "search_path"];

/** `SET ROLE` and the like, as text for the finding. */
function pathChange(tokens: readonly Token[]): string | undefined {
  if (isWord(tokens[0], "discard") && isWord(tokens[1], "all")) return "DISCARD ALL";
  if (isWord(tokens[0], "set", "reset")) {
    if (isWord(tokens[0], "reset") && isWord(tokens[1], "all")) return "RESET ALL";
    const names = tokens.slice(1);
    if (isWord(names[0], "session", "local") && !isWord(names[1], "authorization")) names.shift();
    // A setting's name may stand in quotes, and `SET SCHEMA 'x'` is another way to say search_path.
    const name = isWord(names[0], "session") ? "session_authorization" : (names[0]?.text.toLowerCase() ?? "");
    if (PATH.includes(name) || (name === "schema" && names[1]?.kind === "string")) return `${words(tokens, 1)} ${name.toUpperCase()}`;
  }
  // In a function's body it takes effect when the function runs.
  if (isWord(tokens[0], "create")) return undefined;
  for (const [index, token] of tokens.entries()) {
    const name = tokens[index + 2];
    if (isWord(token, "set_config") && tokens[index + 1]?.text === "(" && name?.kind === "string" && PATH.includes(name.text.toLowerCase())) {
      return `set_config('${name.text}')`;
    }
  }
  return undefined;
}

/** The statements that stand in a `DO` block as they are. */
function doBlock(tokens: readonly Token[], reading: Reading, depth: number): void {
  // The language may be a text, too: DO LANGUAGE 'plpgsql' '...'.
  const body = tokens.find((token, index) => token.kind === "string" && !isWord(tokens[index - 1], "language"));
  if (body === undefined) return;
  if (depth > MAX_DEPTH) throw new Limit("too-deep", body, `DO blocks more than ${MAX_DEPTH} deep in each other`);
  // Up to `begin` there are only variables, with any name.
  let declaring = false;
  for (const statement of statements(counted(scan(body.text, body.line).tokens, reading))) {
    let from = 0;
    // Inside of `case ... end` as a value, `then` and `else` begin no statement.
    let cases = 0;
    for (const [index, token] of statement.entries()) {
      if (isLabel(statement, index)) continue;
      // Elsewhere `begin`, `declare` and `loop` are names, such as that of a column.
      const start = labelEnd(statement, from);
      if (isWord(token, "begin", "declare") && index !== start) continue;
      if (isWord(token, "loop") && index !== start && !isWord(statement[start], "for", "foreach", "while")) continue;
      if (isWord(token, "case") && index > from) cases += 1;
      if (isWord(token, "end") && cases > 0) cases -= 1;
      if (cases > 0 || !isWord(token, "begin", "then", "else", "loop", "declare")) continue;
      if (!declaring) check(statement.slice(from, index), reading, depth);
      declaring = isWord(token, "declare");
      from = index + 1;
    }
    if (!declaring) check(statement.slice(from), reading, depth);
  }
}

/** Behind `<<name>>`, if that stands at `at`. */
const labelEnd = (tokens: readonly Token[], at: number) =>
  ["<", "<", undefined, ">", ">"].every((text, index) => text === undefined || tokens[at + index]?.text === text) ? at + 5 : at;

function created(tokens: readonly Token[], fresh: Set<string>): void {
  const table = tokens.findIndex((token) => isWord(token, "table"));
  // CREATE [TEMP | UNLOGGED ...] TABLE. With IF NOT EXISTS it may be an old one.
  if (table === -1 || table > 3 || isWord(tokens[table + 1], "if")) return;
  fresh.add(name(tokens, table + 1).text);
}

function dropped(tokens: readonly Token[], fresh: Set<string>, report: Report): void {
  if (isWord(tokens[1], "table")) {
    const names: string[] = [];
    let at = isWord(tokens[2], "if") ? 4 : 2;
    for (;;) {
      const { text, end } = name(tokens, at);
      names.push(text);
      if (tokens[end]?.text !== ",") break;
      at = end + 1;
    }
    // Once gone, the same name is that of an older table, as after CREATE TEMP TABLE.
    const own = names.map((each) => fresh.delete(each));
    if (!own.includes(false)) return;
  }
  report("drop", tokens[0], words(tokens, 2));
}

function altered(tokens: readonly Token[], fresh: Set<string>, report: Report): void {
  let at = isWord(tokens[1], "foreign") ? 2 : 1;
  const table = isWord(tokens[at], "table");
  if (!table && !isWord(tokens[at], "type")) {
    // Between the kind and the change stand a name and, by kind, arguments or a table: skip to the verb.
    const verb = tokens.findIndex((token, index) => index > 2 && isWord(token, "add", "alter", "drop", "rename", "set"));
    if (verb !== -1) alteration(tokens.slice(verb), false, report);
    return;
  }
  at += 1;
  if (isWord(tokens[at], "if")) at += 2;
  if (isWord(tokens[at], "only")) at += 1;
  const { text, end } = name(tokens, at);
  if (table && fresh.has(text)) return;
  // `*` is for the table's children.
  for (const action of parts(tokens.slice(tokens[end]?.text === "*" ? end + 1 : end))) alteration(action, table, report);
}

function alteration(action: readonly Token[], table: boolean, report: Report): void {
  const [verb] = action;
  if (isWord(verb, "rename")) return report("rename", verb, words(action, 2));
  if (isWord(verb, "set")) {
    if (isWord(action[1], "schema")) report("rename", verb, "SET SCHEMA");
    // Of a domain.
    if (isWord(action[1], "not")) report("not-null", verb, "SET NOT NULL");
    return;
  }
  // What a table allows from now on breaks no running code.
  if (isWord(verb, "drop")) return isWord(action[1], "not") ? undefined : report("drop", verb, words(action, 2));
  if (isWord(verb, "alter")) {
    const { end } = name(action, isWord(action[1], "column", "attribute", "constraint") ? 2 : 1);
    const change = action.slice(end);
    if (isWord(change[0], "type") || (isWord(change[0], "set") && isWord(change[1], "data"))) report("type-change", verb, "a column's new type");
    else if (isWord(change[0], "set") && isWord(change[1], "not")) report("not-null", verb, "SET NOT NULL");
    else if (isWord(change[0], "drop") && !isWord(change[1], "not")) report("drop", verb, words(change, 2));
    return;
  }
  if (isWord(verb, "detach")) {
    const last = action.at(-1);
    return isWord(last, "concurrently") ? report("concurrently", last, "DETACH PARTITION CONCURRENTLY") : report("drop", verb, "DETACH PARTITION");
  }
  if (table && isWord(verb, "add")) added(action, report);
}

const COUNTS_UP = ["serial", "serial2", "serial4", "serial8", "smallserial", "bigserial"];

/** `ADD` to a table: a constraint or a column. */
function added(action: readonly Token[], report: Report): void {
  let at = isWord(action[1], "constraint") ? 3 : 1;
  if (isWord(action[at], "primary")) return report("not-null", action[0], "PRIMARY KEY, which sets NOT NULL");
  if (isWord(action[at], "not")) return report("not-null", action[0], "NOT NULL for a column");
  if (at === 3 || isWord(action[at], "check", "unique", "foreign", "exclude")) return;
  if (isWord(action[at], "column")) at += 1;
  if (isWord(action[at], "if")) at += 3;
  // Behind the name, which may be any word, come the type and what holds for the column.
  const [type, ...rest] = flat(action.slice(at + 1));
  const has = (word: string, ...next: string[]) => rest.some((token, index) => isWord(token, word) && (next.length === 0 || isWord(rest[index + 1], ...next)));
  const filled = COUNTS_UP.includes(type?.text ?? "") || hasDefault(action) || has("generated", "always", "by");
  if ((has("not", "null") || has("primary", "key")) && !filled) report("not-null", action[0], "a new NOT NULL without a default");
}

/** A `default` other than null, and not that of `on delete set default`. */
function hasDefault(action: readonly Token[]): boolean {
  const at = action.findIndex((token, index) => isWord(token, "default") && !isWord(action[index - 1], "set"));
  const value = action.slice(at + 1).find(({ kind, text }) => kind !== "other" || text !== "(");
  return at !== -1 && !isWord(value, "null");
}

/** `schema.name` from `at` on, and where it ends. */
function name(tokens: readonly Token[], at: number): { text: string; end: number } {
  let end = at + 1;
  while (tokens[end]?.text === "." && tokens[end]?.kind === "other") end += 2;
  return { text: tokens.slice(at, end).map(({ text }) => text).join(""), end };
}

/** Cut at each comma outside of brackets. */
function parts(tokens: readonly Token[]): Token[][] {
  const all: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === "other") depth += Number(token.text === "(") - Number(token.text === ")");
    if (depth === 0 && token.kind === "other" && token.text === ",") all.push([]);
    else all.at(-1)?.push(token);
  }
  return all;
}

/** Without what stands in brackets. */
function flat(tokens: readonly Token[]): Token[] {
  let depth = 0;
  return tokens.filter(({ kind, text }) => {
    if (kind === "other") depth += Number(text === "(") - Number(text === ")");
    return depth === 0;
  });
}

const words = (tokens: readonly Token[], count: number) => tokens.slice(0, count).map(({ text }) => text.toUpperCase()).join(" ");
