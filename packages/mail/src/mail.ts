/**
 * Core transactional mail types, strict input validation (anti-header-injection)
 * and an in-memory fake mailer for offline app tests.
 */

const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_CHARS = 998;
const MAX_BODY_BYTES = 512 * 1024;
const EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CONTROL_CHARS = /[\r\n\0]/;

export interface MailAddress {
  readonly email: string;
  readonly name?: string;
}

export interface MailMessage {
  readonly to: string | MailAddress | readonly (string | MailAddress)[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly replyTo?: string | MailAddress;
}

export interface MailResult {
  readonly id: string;
  readonly provider: string;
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
    throw new Error(`invalid email address: ${JSON.stringify(raw.email)}`);
  }
  if (raw.name === undefined) return { email };
  const name = raw.name.trim();
  if (CONTROL_CHARS.test(name) || name.length > 200) {
    throw new Error("invalid email display name");
  }
  return name === "" ? { email } : { email, name };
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
