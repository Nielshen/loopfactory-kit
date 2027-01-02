import type { ManifestErrorCode } from "@loopfactory/manifest";

/** Every code of the parser. A `Record`, so the typecheck fails when the parser has one more. */
const MANIFEST: Record<ManifestErrorCode, true> = {
  toml: true,
  "too-large": true,
  "schema-version": true,
  required: true,
  type: true,
  "unknown-field": true,
  duplicate: true,
  name: true,
  host: true,
  wildcard: true,
  port: true,
  domain: true,
  subject: true,
  runtime: true,
  "platform-capability": true,
  kind: true,
  path: true,
  range: true,
  "login-users": true,
  "login-address": true,
  "secret-reason": true,
  "password-file": true,
  incompatible: true,
};

/** The rules of `lf-migrate check`. */
const MIGRATIONS = [
  "file-name",
  "security-definer",
  "concurrently",
  "transaction-control",
  "role-or-path",
  "vacuum",
  "extension",
  "outside-schema",
  "psql",
  "unreadable",
  "too-deep",
  "too-long",
  "drop",
  "rename",
  "type-change",
  "not-null",
] as const;

/** Rules of this package: a push would fail on them. */
export const OWN_FAULTS = ["manifest/missing", "render/static", "app/name", "app/recipe", "app/link"] as const;

/** Advice: seen in the files or missing there, which proves nothing. */
export const HINT_RULES = [
  "manifest/bun-exception",
  "manifest/not-everywhere",
  "manifest/todo",
  "app/address",
  "app/build",
  "app/build-env",
  "app/connections",
  "app/disk",
  "app/env",
  "app/env-file",
  "app/git",
  "app/health",
  "app/host",
  "app/next",
  "app/outbound",
  "app/packages",
  "app/partly-read",
  "app/password-file",
  "app/port",
  "app/postgres",
  "app/services",
  "app/supabase",
  "app/tables",
  "app/user",
] as const;

export type HintRule = (typeof HINT_RULES)[number];
export type FaultRule = (typeof OWN_FAULTS)[number] | `manifest/${ManifestErrorCode}` | `migrations/${string}`;

/** Every rule `lf check` can give. They are stable: an agent may act on one by its name. `docs/app-rules.md` explains each. */
export const FAULT_RULES: readonly string[] = [
  ...OWN_FAULTS,
  ...Object.keys(MANIFEST).map((code) => `manifest/${code}`),
  ...MIGRATIONS.map((rule) => `migrations/${rule}`),
];

/** One thing said about an app. The platform's own answer to a release has the same form. */
export interface Said<Rule extends string = string> {
  readonly rule: Rule;
  /** The directory's name; the platform names the app at the root of a repository after the repository. */
  readonly app: string;
  /** From the directory that was checked. */
  readonly file?: string;
  /** From 1. */
  readonly line?: number;
  readonly message: string;
  /** Only where it is certain. */
  readonly fix?: string;
}

export interface Answer {
  readonly ok: boolean;
  readonly faults: readonly Said<FaultRule>[];
  readonly hints: readonly Said<HintRule>[];
}
