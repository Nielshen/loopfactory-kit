import { mountedText } from "./mounted-file.ts";

const MAX_BYTES = 64 * 1024;
/** As `app.toml` allows it; so no name leads out of the directory. */
const NAME = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** The secret cannot be had now. Its message says why, never what it is. */
export class SecretError extends Error {
  override readonly name = "SecretError";
}

/**
 * The value of a secret that `app.toml` names in `[secrets]`. Call it each time
 * you need the value and keep it in no variable: then a changed one works
 * without a restart, some minutes after the change. One line break at the end is
 * left out. It is never empty: a value that is missing throws a `SecretError`.
 */
export async function secret(name: string): Promise<string> {
  if (!NAME.test(name)) throw new SecretError("this is no name of a secret in [secrets] in app.toml");
  const dir = process.env["APP_SECRETS_DIR"];
  if (!dir) throw new SecretError(`secret ${name}: APP_SECRETS_DIR is not set; name the secret in [secrets] in app.toml, and see the README for work on your machine`);
  const refuse = (why: string) => new SecretError(`secret ${name}: its file ${why}`);
  const value = (await mountedText(`${dir}/${name}`, MAX_BYTES, refuse)).replace(/\r?\n$/, "");
  if (value.trim() === "") throw refuse("is empty");
  return value;
}
