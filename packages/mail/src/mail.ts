/**
 * Core transactional mail types, strict input validation (anti-header-injection)
 * and an in-memory fake mailer for offline app tests.
 */

const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_CHARS = 998;
const MAX_BODY_BYTES = 512 * 1024;
/** One bare address. Without the signs that would make a list, a comment or a name of it in a header. */
const EMAIL_SHAPE = /^[^\s\p{Cc}@<>,;:"()[\]\\]+@[^\s\p{Cc}@<>,;:"()[\]\\]+\.[^\s\p{Cc}@<>,;:"()[\]\\]+$/u;
/** Also the line separators that are no control characters. */
const CONTROL_CHARS = /[\p{Cc}\u2028\u2029]/u;

export interface MailAddress {
  readonly email: string;
  readonly name?: string;
}

export interface MailMessage {
  /** Everybody in one message sees the others' addresses: for people who do not know each other send one each. */
  readonly to: string | MailAddress | readonly (string | MailAddress)[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly replyTo?: string | MailAddress;
}

export interface MailResult {
  /** The provider's id. With several recipients the first one's. */
  readonly id: string;
  readonly provider: string;
}

/**
 * The provider did not confirm the message. No text here holds an address, the
 * key or the provider's answer, so it may go to a log.
 */
export class MailError extends Error {
  override readonly name = "MailError";
  /** The message may be on its way all the same: sending it again may send it twice. */
  readonly outcomeUnknown: boolean;
  /** The provider's HTTP status, if it answered. */
  readonly status?: number;
  constructor(message: string, options: { readonly outcomeUnknown: boolean; readonly status?: number; readonly cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.outcomeUnknown = options.outcomeUnknown;
    if (options.status !== undefined) this.status = options.status;
  }
}

export interface Mailer {
  send(message: MailMessage, signal?: AbortSignal): Promise<MailResult>;
}

export interface NormalizedMessage {
  readonly to: readonly MailAddress[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly replyTo?: MailAddress;
}

/** Validates and normalizes an email address, refusing CR/LF/NUL injection. */
export function normalizeAddress(input: string | MailAddress): MailAddress {
  const raw = typeof input === "string" ? { email: input } : input;
  const email = raw.email.trim();
  if (CONTROL_CHARS.test(email) || !EMAIL_SHAPE.test(email) || email.length > 254) {
    // Without the address: errors end up in logs, and it is a person's.
    throw new Error("invalid email address");
  }
  if (raw.name === undefined) return { email };
  const name = raw.name.trim();
  if (CONTROL_CHARS.test(name) || name.length > 200) {
    throw new Error("invalid email display name");
  }
  return name === "" ? { email } : { email, name };
}

/** Bytes of a name in one encoded word, which may have 75 characters (RFC 2047). */
const WORD_BYTES = 45;

/**
 * An address as a header holds it. The name is quoted, or encoded where it is
 * not ASCII: a comma or `<` in it must not become a second address.
 */
export function headerAddress({ email, name }: MailAddress): string {
  if (name === undefined) return email;
  if (/^[\x20-\x7e]*$/.test(name)) return `"${name.replace(/["\\]/g, "\\$&")}" <${email}>`;
  const words = [""];
  for (const sign of name) {
    const last = words.at(-1) ?? "";
    if (Buffer.byteLength(last + sign) > WORD_BYTES) words.push(sign);
    else words[words.length - 1] = last + sign;
  }
  return `${words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`).join(" ")} <${email}>`;
}

/** Validates recipients, subject and body size before any network call. */
export function validateMessage(message: MailMessage): NormalizedMessage {
  const rawList = Array.isArray(message.to) ? message.to : [message.to];
  if (rawList.length === 0 || rawList.length > MAX_RECIPIENTS) {
    throw new Error(`message must have between 1 and ${MAX_RECIPIENTS} recipients`);
  }
  const to = rawList.map(normalizeAddress);
  const subject = message.subject.trim();
  if (subject === "" || subject.length > MAX_SUBJECT_CHARS || CONTROL_CHARS.test(subject)) {
    throw new Error("invalid email subject");
  }
  if (message.text.trim() === "" || Buffer.byteLength(message.text, "utf8") > MAX_BODY_BYTES) {
    throw new Error("invalid email text body");
  }
  if (message.html !== undefined && Buffer.byteLength(message.html, "utf8") > MAX_BODY_BYTES) {
    throw new Error("email html body exceeds maximum size");
  }
  const replyTo = message.replyTo === undefined ? undefined : normalizeAddress(message.replyTo);
  return {
    to,
    subject,
    text: message.text,
    ...(message.html === undefined ? {} : { html: message.html }),
    ...(replyTo === undefined ? {} : { replyTo }),
  };
}

export interface FakeMailer extends Mailer {
  readonly sent: readonly NormalizedMessage[];
  clear(): void;
}

/** In-memory mailer for unit and integration tests without network calls. */
export function createFakeMailer(): FakeMailer {
  const sent: NormalizedMessage[] = [];
  let seq = 0;
  return {
    get sent() {
      return sent;
    },
    clear() {
      sent.length = 0;
    },
    send(message) {
      const normalized = validateMessage(message);
      sent.push(normalized);
      seq += 1;
      return Promise.resolve({ id: `fake-${seq}`, provider: "fake" });
    },
  };
}
