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

export interface Scan {
  readonly tokens: Token[];
  /** The texts behind `--`. */
  readonly comments: { readonly text: string; readonly line: number }[];
  /** A quote or comment that never ends: what follows it was not read. */
  readonly open?: { readonly what: string; readonly line: number };
}

/** Not `\s`: to Postgres a no-break space is a letter. */
const SPACE = /[ \t\n\r\f\v]+/y;
const COMMENT = /--([^\r\n]*)/y;
const WORD = /[a-z_\u0080-\uffff][\w$\u0080-\uffff]*/iy;
/** Also `1..10` and `$1`: nothing here needs their parts. */
const NUMBER = /\$?\d[\w.]*/y;
const DOLLAR = /\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/iy;
const QUOTE = /(e|b|x|n|u&)?'|(?:u&)?"/iy;
/** `'a'` and `'b'` on different lines are one text, and an `E` before the first covers both. */
const CONTINUED = /[ \t\f\v]*(?:--[^\r\n]*)?[\r\n](?:[ \t\n\r\f\v]|--[^\r\n]*[\r\n])*'/y;
/** What a backslash and a letter mean in `E'...'`. The new line is a `\r`, which ends a comment as well and counts as no line of the file. */
const ESCAPES: Readonly<Record<string, string>> = { n: "\r", r: "\r", t: "\t", b: "\b", f: "\f" };

/** `line` is the number of the first line, for a text that is part of another. */
export function scan(sql: string, line = 1): Scan {
  const tokens: Token[] = [];
  const comments: { text: string; line: number }[] = [];
  let at = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    return pattern.exec(sql);
  };
  const advance = (to: number) => {
    for (; at < to; at += 1) if (sql.charCodeAt(at) === 10) line += 1;
  };
  const open = (what: string): Scan => ({ tokens, comments, open: { what, line } });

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
      const found = quotedEnd(sql, at + quote[0].length, mark, quote[1]?.toLowerCase() === "e");
      if (found === undefined) return open("quote");
      tokens.push({ kind: mark === '"' ? "quoted" : "string", text: found.text, line });
      advance(found.end);
      continue;
    }
    const dollar = match(DOLLAR);
    if (dollar) {
      const from = at + dollar[0].length;
      const end = sql.indexOf(dollar[0], from);
      if (end === -1) return open(`${dollar[0]} quote`);
      tokens.push({ kind: "string", text: sql.slice(from, end), line });
      advance(end + dollar[0].length);
      continue;
    }
    const word = match(WORD);
    const text = word?.[0] ?? match(NUMBER)?.[0] ?? sql.charAt(at);
    tokens.push({ kind: word ? "word" : "other", text: word ? text.toLowerCase() : text, line });
    advance(at + text.length);
  }
  return { tokens, comments };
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
  for (let at = from; at < sql.length; at += 1) {
    const char = sql.charAt(at);
    if (escapes && char === "\\") {
      at += 1;
      text += ESCAPES[sql.charAt(at)] ?? sql.charAt(at);
    } else if (char !== mark) {
      text += char;
    } else if (sql.charAt(at + 1) === mark) {
      at += 1;
      text += mark;
    } else {
      CONTINUED.lastIndex = at + 1;
      if (mark !== "'" || !CONTINUED.test(sql)) return { text, end: at + 1 };
      at = CONTINUED.lastIndex - 1;
    }
  }
  return undefined;
}

/** Cuts at each `;` that ends a statement: not in brackets, and not in a function's `begin atomic ... end`. */
export function statements(tokens: readonly Token[]): Token[][] {
  const all: Token[][] = [];
  let statement: Token[] = [];
  let brackets = 0;
  let blocks = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "other" && token.text === ";" && brackets === 0 && blocks === 0) {
      all.push(statement);
      statement = [];
      continue;
    }
    statement.push(token);
    if (token.kind === "other") {
      if (token.text === "(") brackets += 1;
      if (token.text === ")") brackets = Math.max(0, brackets - 1);
    }
    // `as end` and `x.end` are names.
    if (token.kind !== "word" || isLabel(tokens, index)) continue;
    if (token.text === "begin" && isWord(tokens[index + 1], "atomic") && isWord(statement[0], "create")) blocks += 1;
    else if (blocks > 0 && token.text === "case") blocks += 1;
    else if (blocks > 0 && token.text === "end") blocks -= 1;
  }
  all.push(statement);
  return all.filter(({ length }) => length > 0);
}

/** After `as` or a dot any keyword is a name. */
export const isLabel = (tokens: readonly Token[], index: number): boolean =>
  isWord(tokens[index - 1], "as") || (tokens[index - 1]?.kind === "other" && tokens[index - 1]?.text === ".");

/** A keyword, so never a quoted name or a text. */
export const isWord = (token: Token | undefined, ...words: readonly string[]): boolean => token?.kind === "word" && words.includes(token.text);
