/**
 * What a migration must not do, and what it may only do in a later release
 * than the code that stopped needing it ("expand and contract", AGENTS.md).
 *
 * This catches mistakes, not intent. It does not see SQL that is put together
 * at run time (`EXECUTE` in a `DO` block), what a called function does, or a
 * change that keeps the names and breaks the meaning. What a migration can
 * reach is up to the role that runs it, and to whoever reviews it.
 */
import { isWord, scan, statements, type Token } from "./sql.ts";

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly what: string;
  readonly instead: string;
  /** Allowed in a file with `-- contract: <reason>`. The others never are. */
  readonly contract: boolean;
}

const REFUSED = {
  "security-definer": "Leave it out, so the function runs with the caller's rights.",
  concurrently: "All files run in one transaction, where Postgres refuses it. Use the plain statement: on a table of moderate size it is quick.",
  "transaction-control": "Leave it out: all files already run in one transaction.",
  "role-or-path": "Leave it out: the files after it would run with it too. Write the schema in front of the name where one is needed.",
  "outside-schema": "The role that runs the files owns only this app's schema. Ask whoever runs the database.",
  psql: "Write plain SQL: no psql reads these files.",
  unreadable: "Close it.",
} as const;

const CONTRACT = {
  drop: "First release code that no longer uses it, and drop it in a later release.",
  rename: "Add the new name beside the old one, write both, and drop the old one in a later release.",
  "type-change": "Add a column with the new type, write both, and drop the old one in a later release.",
  "not-null": "Give it a default, or add it without NOT NULL and set that in a later release, once all code fills it.",
} as const;

type Report = (rule: keyof typeof REFUSED | keyof typeof CONTRACT, at: Token | undefined, what: string) => void;

/** The findings of one file, in the order of its lines. */
export function lint(file: string, text: string): Finding[] {
  const { tokens, comments, open } = scan(text);
  const reasons = comments.flatMap((comment) => /^\s*contract:(.*)$/i.exec(comment.text)?.[1]?.trim() ?? []);
  const found: Finding[] = [];
  const report: Report = (rule, at, what) => {
    const line = at?.line ?? 1;
    if (rule in REFUSED) {
      found.push({ file, line, rule, what, instead: REFUSED[rule as keyof typeof REFUSED], contract: false });
    } else if (!reasons.some((reason) => reason !== "")) {
      const mark = reasons.length > 0 ? "The `-- contract:` here lacks its reason." : "If that is done: `-- contract: <reason>` in this file.";
      found.push({ file, line, rule, what, instead: `${CONTRACT[rule as keyof typeof CONTRACT]} ${mark}`, contract: true });
    }
  };
  if (open) report("unreadable", { kind: "other", text: "", line: open.line }, `a ${open.what} that never ends`);
  // No code uses a table yet that this file itself creates.
  const fresh = new Set<string>();
  for (const statement of statements(tokens)) check(statement, fresh, report, false);
  return found.toSorted((a, b) => a.line - b.line);
}

/** `block`: the statement is in the body of a `DO`, where `begin` and `end` are no transaction. */
function check(tokens: readonly Token[], fresh: Set<string>, report: Report, block: boolean): void {
  const [first, second] = tokens;
  const psql = tokens.find(({ kind, text }) => kind === "other" && text === "\\");
  if (psql) report("psql", psql, "a psql command");
  if (first?.kind !== "word") return;

  if (isTransaction(tokens, block)) return report("transaction-control", first, words(tokens, 2));
  const path = pathChange(tokens);
  if (path) report("role-or-path", first, path);
  if (isWord(first, "do")) return doBlock(tokens, fresh, report);
  if (!isWord(first, "create", "alter", "drop", "reindex")) return;

  const concurrently = tokens.find((token) => isWord(token, "concurrently"));
  if (concurrently) return report("concurrently", concurrently, `${words(tokens, 2)} CONCURRENTLY`);
  if (isWord(second, "schema", "extension", "role", "user", "group", "database", "tablespace") && !isWord(tokens[2], "mapping")) {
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
  if (isWord(first, "commit", "rollback")) return true;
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
function doBlock(tokens: readonly Token[], fresh: Set<string>, report: Report): void {
  // The language may be a text, too: DO LANGUAGE 'plpgsql' '...'.
  const body = tokens.find((token, index) => token.kind === "string" && !isWord(tokens[index - 1], "language"));
  if (body === undefined) return;
  for (const statement of statements(scan(body.text, body.line).tokens)) {
    let from = 0;
    for (const [index, token] of statement.entries()) {
      if (!isWord(token, "begin", "then", "else", "loop", "declare")) continue;
      check(statement.slice(from, index), fresh, report, true);
      from = index + 1;
    }
    check(statement.slice(from), fresh, report, true);
  }
}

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
    if (names.every((each) => fresh.has(each))) return;
  }
  report("drop", tokens[0], words(tokens, 2));
}

function altered(tokens: readonly Token[], fresh: Set<string>, report: Report): void {
  let at = isWord(tokens[1], "foreign") ? 2 : 1;
  if (!isWord(tokens[at], "table")) {
    // Between the kind and the change stand a name and, by kind, arguments or a table: skip to the verb.
    const verb = tokens.findIndex((token, index) => index > 2 && isWord(token, "add", "alter", "drop", "rename", "set"));
    if (verb !== -1) alteration(tokens.slice(verb), false, report);
    return;
  }
  at += 1;
  if (isWord(tokens[at], "if")) at += 2;
  if (isWord(tokens[at], "only")) at += 1;
  const { text, end } = name(tokens, at);
  if (fresh.has(text)) return;
  // `*` is for the table's children.
  for (const action of parts(tokens.slice(tokens[end]?.text === "*" ? end + 1 : end))) alteration(action, true, report);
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
  if (!table || !isWord(verb, "add")) return;
  const outside = flat(action);
  const has = (word: string, next?: string) => outside.some((token, index) => isWord(token, word) && (next === undefined || isWord(outside[index + 1], next)));
  if (isWord(action[1], "check", "unique", "primary", "foreign", "exclude")) return;
  if (isWord(action[1], "constraint") && !(isWord(action[3], "not") && isWord(action[4], "null"))) return;
  const required = has("not", "null") || has("primary", "key");
  const filled = (has("default") && !has("default", "null")) || has("generated") || outside.some((token) => isWord(token, "serial", "bigserial", "smallserial"));
  if (required && !filled) report("not-null", verb, "a new NOT NULL without a default");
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
