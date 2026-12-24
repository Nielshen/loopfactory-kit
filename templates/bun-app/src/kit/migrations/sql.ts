// A copy of packages/migrate/src in loopfactory-kit, made by `bun run migrate:copy`: change it there.
/**
 * Reads SQL the way Postgres's own scanner does, as far as it takes to tell a
 * statement from a comment, a text or a quoted name. It knows no grammar.
 */
export interface Token {
  /** `word`: a name or keyword without quotes, in small letters as Postgres folds it. `quoted`: a name in `"`. */
  readonly kind: "word" | "quoted" | "string" | "other";
  readonly text: string;
  /** Where it starts, from 1. */
  readonly line: number;
}

/** `comments` and `open` are complete once `tokens` was read to its end. */
export interface Scan {
  /** Made while they are read, and only once: a list of all takes up to 300 times the space of the text. */
  readonly tokens: Iterable<Token>;
  /** The texts behind `--`. */
  readonly comments: readonly { readonly text: string; readonly line: number }[];
  /** A quote or comment that never ends: what follows it was not read. */
  readonly open?: { readonly what: string; readonly line: number };
}

type Found = { -readonly [Key in keyof Omit<Scan, "tokens">]: Scan[Key] };

// Only single characters repeat in these. A group that repeats is given up after
// about a million rounds, and JavaScript says no more than "no match".
/** Not `\s`: to Postgres a no-break space is a letter. */
const SPACE = /[ \t\n\r\f\v]+/y;
const COMMENT = /--([^\r\n]*)/y;
const WORD = /[a-z_\u0080-\uffff][\w$\u0080-\uffff]*/iy;
/** Also `1..10` and `$1`: nothing here needs their parts. */
const NUMBER = /\$?\d[\w.]*/y;
const DOLLAR = /\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/iy;
const QUOTE = /(e|b|x|n|u&)?'|(?:u&)?"/iy;
/** What a backslash and a letter mean in `E'...'`. The new line is a `\r`, which ends a comment as well and counts as no line of the file. */
const ESCAPES: Readonly<Record<string, string>> = { n: "\r", r: "\r", t: "\t", b: "\b", f: "\f" };

/** `line` is the number of the first line, for a text that is part of another. */
export function scan(sql: string, line = 1): Scan {
  const comments: { text: string; line: number }[] = [];
  const found: Found = { comments };
  return Object.assign(found, { tokens: read(sql, line, comments, found) });
}

function* read(sql: string, line: number, comments: { text: string; line: number }[], found: Found): Generator<Token, void> {
  let at = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    return pattern.exec(sql);
  };
  const advance = (to: number) => {
    for (; at < to; at += 1) if (sql.charCodeAt(at) === 10) line += 1;
  };
  const open = (what: string) => {
    found.open = { what, line };
  };

  while (at < sql.length) {
    const space = match(SPACE);
    if (space) {
      advance(at + space[0].length);
      continue;
    }
    const comment = match(COMMENT);
    if (comment) {
      comments.push({ text: comment[1] ?? "", line });
      advance(at + comment[0].length);
      continue;
    }
    if (sql.startsWith("/*", at)) {
      const end = commentEnd(sql, at);
      if (end === undefined) return open("comment");
      advance(end);
      continue;
    }
    const quote = match(QUOTE);
    if (quote) {
      const mark = quote[0].endsWith('"') ? '"' : "'";
      const quoted = quotedEnd(sql, at + quote[0].length, mark, quote[1]?.toLowerCase() === "e");
      if (quoted === undefined) return open("quote");
      yield { kind: mark === '"' ? "quoted" : "string", text: quoted.text, line };
      advance(quoted.end);
      continue;
    }
    const dollar = match(DOLLAR);
    if (dollar) {
      const from = at + dollar[0].length;
      const end = sql.indexOf(dollar[0], from);
      if (end === -1) return open(`${dollar[0]} quote`);
      yield { kind: "string", text: sql.slice(from, end), line };
      advance(end + dollar[0].length);
      continue;
    }
    const word = match(WORD);
    const text = word?.[0] ?? match(NUMBER)?.[0] ?? sql.charAt(at);
    yield { kind: word ? "word" : "other", text: word ? text.toLowerCase() : text, line };
    advance(at + text.length);
  }
}

/** Comments in `/* *\/` nest. */
function commentEnd(sql: string, from: number): number | undefined {
  const mark = /\/\*|\*\//g;
  mark.lastIndex = from;
  let depth = 0;
  for (let found = mark.exec(sql); found; found = mark.exec(sql)) {
    depth += found[0] === "/*" ? 1 : -1;
    if (depth === 0) return mark.lastIndex;
  }
  return undefined;
}

/** The text up to the closing `mark`, with `''` read as one. Backslashes only escape in `E'...'`. */
function quotedEnd(sql: string, from: number, mark: string, escapes: boolean): { text: string; end: number } | undefined {
  let text = "";
  // What stands before `start` is in `text`.
  let start = from;
  for (let at = from; at < sql.length; at += 1) {
    const char = sql.charAt(at);
    if (escapes && char === "\\") {
      text += sql.slice(start, at);
      at += 1;
      text += ESCAPES[sql.charAt(at)] ?? sql.charAt(at);
      start = at + 1;
    } else if (char === mark && sql.charAt(at + 1) === mark) {
      at += 1;
      text += sql.slice(start, at);
      start = at + 1;
    } else if (char === mark) {
      text += sql.slice(start, at);
      const next = mark === "'" ? continued(sql, at + 1) : undefined;
      if (next === undefined) return { text, end: at + 1 };
      at = next;
      start = at + 1;
    }
  }
  return undefined;
}

/** `'a'` and `'b'` on different lines are one text, and an `E` before the first covers both. Where the second begins. */
function continued(sql: string, from: number): number | undefined {
  let newLine = false;
  for (let at = from; at < sql.length; at += 1) {
    const char = sql.charAt(at);
    if (char === "'") return newLine ? at : undefined;
    if (isNewLine(char)) newLine = true;
    else if (sql.startsWith("--", at)) {
      while (at + 1 < sql.length && !isNewLine(sql.charAt(at + 1))) at += 1;
    } else if (!" \t\f\v".includes(char)) return undefined;
  }
  return undefined;
}

const isNewLine = (char: string) => char === "\n" || char === "\r";

/** Cuts at each `;` that ends a statement: not in brackets, and not in a function's `begin atomic ... end`. */
export function* statements(tokens: Iterable<Token>): Generator<Token[], void> {
  let statement: Token[] = [];
  let brackets = 0;
  let blocks = 0;
  for (const token of tokens) {
    if (token.kind === "other" && token.text === ";" && brackets === 0 && blocks === 0) {
      if (statement.length > 0) yield statement;
      statement = [];
      continue;
    }
    const last = statement.push(token) - 1;
    if (token.kind === "other") {
      if (token.text === "(") brackets += 1;
      if (token.text === ")") brackets = Math.max(0, brackets - 1);
    }
    // `as end` and `x.end` are names.
    if (token.kind !== "word" || isLabel(statement, last)) continue;
    if (token.text === "atomic" && isWord(statement[last - 1], "begin") && !isLabel(statement, last - 1) && isWord(statement[0], "create")) blocks += 1;
    else if (blocks > 0 && token.text === "case") blocks += 1;
    else if (blocks > 0 && token.text === "end") blocks -= 1;
  }
  if (statement.length > 0) yield statement;
}

/** After `as` or a dot any keyword is a name. */
export const isLabel = (tokens: readonly Token[], index: number): boolean =>
  isWord(tokens[index - 1], "as") || (tokens[index - 1]?.kind === "other" && tokens[index - 1]?.text === ".");

/** A keyword, so never a quoted name or a text. */
export const isWord = (token: Token | undefined, ...words: readonly string[]): boolean => token?.kind === "word" && words.includes(token.text);
