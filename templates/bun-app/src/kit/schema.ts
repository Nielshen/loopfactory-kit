/**
 * Small schemas for what goes in and out of an endpoint. One value gives the
 * check at run time and the type for the handler and the client. Input is
 * strict: an unknown field, a string that is too long or a number Postgres
 * cannot hold is refused here, not in the database.
 */

export interface Issue {
  /** Such as `body.name`. */
  readonly field: string;
  readonly message: string;
}

/** `input` is JSON from outside, `query` the same as text, `output` a value of our own. */
type Mode = "input" | "query" | "output";

declare const OUT: unique symbol;
declare const SOURCE: unique symbol;

/** `T` is what JSON carries. `S` is what a handler may return for it: a `Date` for a time. */
export interface Schema<T, S = T> {
  readonly [OUT]?: T;
  readonly [SOURCE]?: S;
  readonly optional: boolean;
  read(value: unknown, mode: Mode, field: string, issues: Issue[]): unknown;
}
// `any`: any schema, whatever its types.
export type AnySchema = Schema<any, any>;
export type Shape = Readonly<Record<string, AnySchema>>;

type TypeOf<X> = X extends Schema<infer T, infer _S> ? T : never;
type SourceOf<X> = X extends Schema<infer _T, infer S> ? S : never;
type OptionalKeys<X extends Shape> = { [K in keyof X]: undefined extends TypeOf<X[K]> ? K : never }[keyof X];
type Flat<X> = { [K in keyof X]: X[K] };
export type ShapeType<X extends Shape> = Flat<
  { [K in Exclude<keyof X, OptionalKeys<X>>]: TypeOf<X[K]> } & { [K in OptionalKeys<X>]?: Exclude<TypeOf<X[K]>, undefined> }
>;
type ShapeSource<X extends Shape> = Flat<
  { [K in Exclude<keyof X, OptionalKeys<X>>]: SourceOf<X[K]> } & { [K in OptionalKeys<X>]?: SourceOf<X[K]> }
>;
/** The type of a schema: `type Item = Infer<typeof item>`. */
export type Infer<X extends AnySchema> = TypeOf<X>;
/** What a handler may return for it. */
export type Source<X extends AnySchema> = SourceOf<X>;

type Read = (value: unknown, mode: Mode, fail: (message: string) => undefined, field: string, issues: Issue[]) => unknown;

function make<T, S = T>(read: Read, optional = false): Schema<T, S> {
  return {
    optional,
    read: (value, mode, field, issues) =>
      read(
        value,
        mode,
        (message) => {
          issues.push({ field, message });
          return undefined;
        },
        field,
        issues,
      ),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-](0\d|1[0-4]):[0-5]\d)$/;

/** Undefined for a day such as 31 February, which `Date` would turn into 3 March. */
function parseTime(text: string): Date | undefined {
  const [, year, month, day] = TIME.exec(text) ?? [];
  if (year === undefined || year === "0000") return undefined;
  if (new Date(`${year}-${month}-${day}T00:00:00Z`).getUTCDate() !== Number(day)) return undefined;
  return new Date(text);
}
const INT4 = { min: -2_147_483_648, max: 2_147_483_647 };

/** Text without NUL, which Postgres cannot store; up to 1000 characters unless `max` says more. */
const string = ({ min = 0, max = 1000, pattern }: { min?: number; max?: number; pattern?: RegExp } = {}) =>
  make<string>((value, mode, fail) => {
    if (typeof value !== "string") return fail("must be a string");
    if (mode === "output") return value;
    if (value.length < min) return fail(min === 1 ? "must not be empty" : `must have at least ${min} characters`);
    if (value.length > max) return fail(`must have at most ${max} characters`);
    if (value.includes("\0") || (pattern && value.search(pattern) === -1)) return fail("has a form that is not allowed");
    return value;
  });

const numeric = (whole: boolean, min: number, max: number) =>
  make<number>((value, mode, fail) => {
    const number = mode === "query" && typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
    if (typeof number !== "number" || !Number.isFinite(number) || (whole && !Number.isInteger(number))) {
      return fail(whole ? "must be a whole number" : "must be a number");
    }
    if (mode !== "output" && (number < min || number > max)) return fail(`must be from ${min} to ${max}`);
    return number;
  });

/** A Postgres `integer`. */
const int = ({ min = INT4.min, max = INT4.max }: { min?: number; max?: number } = {}) => numeric(true, min, max);
const number = ({ min = -Number.MAX_VALUE, max = Number.MAX_VALUE }: { min?: number; max?: number } = {}) => numeric(false, min, max);

const boolean = () =>
  make<boolean>((value, mode, fail) => {
    if (mode === "query" && (value === "true" || value === "false")) return value === "true";
    return typeof value === "boolean" ? value : fail("must be true or false");
  });

const oneOf = <const V extends readonly string[]>(...values: V) =>
  make<V[number]>((value, _mode, fail) =>
    values.includes(value as string) ? value : fail(`must be one of ${values.join(", ")}`),
  );

const uuid = () =>
  make<string>((value, _mode, fail) => (typeof value === "string" && UUID.test(value) ? value.toLowerCase() : fail("must be a UUID")));

/** A moment as ISO 8601 with its zone; always UTC afterwards. A handler may return a `Date`. */
const dateTime = () =>
  make<string, string | Date>((value, _mode, fail) => {
    const time = value instanceof Date ? value : typeof value === "string" ? parseTime(value) : undefined;
    if (time === undefined || Number.isNaN(time.getTime())) {
      return fail("must be a time such as 2026-01-31T12:00:00Z");
    }
    return time.toISOString();
  });

const array = <T, S>(item: Schema<T, S>, { min = 0, max = 100 }: { min?: number; max?: number } = {}) =>
  make<T[], readonly S[]>((given, mode, fail, field, issues) => {
    // `?tag=a` is a list of one, `?tag=a&tag=b` of two.
    const value = mode === "query" && typeof given === "string" ? [given] : given;
    if (!Array.isArray(value)) return fail("must be a list");
    if (mode !== "output" && (value.length < min || value.length > max)) return fail(`must have ${min} to ${max} entries`);
    return value.map((entry, index) => item.read(entry, mode, `${field}[${index}]`, issues));
  });

const object = <X extends Shape>(shape: X) =>
  make<ShapeType<X>, ShapeSource<X>>((value, mode, fail, field, issues) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return fail("must be an object");
    const given = value as Record<string, unknown>;
    if (mode !== "output") {
      for (const key of Object.keys(given)) {
        if (!Object.hasOwn(shape, key)) issues.push({ field: `${field}.${key}`, message: "is not a known field" });
      }
    }
    // In output an unknown field is left out: a new column never leaks by itself.
    const out: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(shape)) {
      const entry = Object.hasOwn(given, key) ? given[key] : undefined;
      if (entry === undefined) {
        if (!schema.optional) issues.push({ field: `${field}.${key}`, message: "is missing" });
      } else out[key] = schema.read(entry, mode, `${field}.${key}`, issues);
    }
    return out;
  });

const nullable = <T, S>(inner: Schema<T, S>) =>
  make<T | null, S | null>((value, mode, _fail, field, issues) => (value === null ? null : inner.read(value, mode, field, issues)), inner.optional);

/** The field may be missing. */
const optional = <T, S>(inner: Schema<T, S>) =>
  make<T | undefined, S | undefined>((value, mode, _fail, field, issues) => inner.read(value, mode, field, issues), true);

export const s = { string, int, number, boolean, oneOf, uuid, dateTime, array, object, nullable, optional };

/** One page of a list, and where the next one starts. */
export const pageOf = <T, S>(item: Schema<T, S>) => object({ items: array(item), next: nullable(string()) });
/** The query of a list: `?limit=20&after=<next of the page before>`. */
export const pageQuery = { limit: optional(int({ min: 1, max: 100 })), after: optional(uuid()) };

/** Cuts rows, of which the query fetched one more than `limit`, into a page. */
export function toPage<Row extends { id: string }>(rows: Row[], limit: number): { items: Row[]; next: string | null } {
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}
