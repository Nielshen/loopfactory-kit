import { isIP } from "node:net";
import type { StandaloneContext } from "./types.ts";

/** RFC 1123 label: namespaces and the parts of a Secret name. */
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** RFC 1035 label: a Service name must start with a letter. */
const DNS_1035_LABEL = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const SECRET_KEY = /^[-._a-zA-Z0-9]{1,253}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** `[host[:port]/]path[:tag][@sha256:digest]`, no scheme. */
const IMAGE = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?(:\d{1,5})?(\/[a-z0-9]+([._-]+[a-z0-9]+)*)*(:[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?(@sha256:[0-9a-f]{64})?$/;

/** Throws on the first field that is not valid, naming it. */
export function checkContext(ctx: StandaloneContext): void {
  if (typeof ctx !== "object" || ctx === null) throw new Error("invalid context: expected an object");
  label("appName", ctx.appName, DNS_1035_LABEL, "an RFC 1035 label: lower case, starting with a letter");
  label("namespace", ctx.namespace, DNS_LABEL, "an RFC 1123 label");
  // Not echoed: a pasted one may hold the registry's password.
  if (ctx.image !== undefined && !(typeof ctx.image === "string" && IMAGE.test(ctx.image))) {
    throw new Error("invalid image: expected a reference such as registry.example.com/shop/web@sha256:<digest>");
  }
  if (ctx.port !== undefined) checkPort("port", ctx.port);
  if (ctx.healthPort !== undefined) checkPort("healthPort", ctx.healthPort);
  if (ctx.natsPort !== undefined) checkPort("natsPort", ctx.natsPort);
  if (ctx.postgresPort !== undefined) checkPort("postgresPort", ctx.postgresPort);
  if (ctx.ingressNamespace !== undefined) label("ingressNamespace", ctx.ingressNamespace, DNS_LABEL, "an RFC 1123 label");
  if (ctx.ingressClassName !== undefined) subdomain("ingressClassName", ctx.ingressClassName, "an IngressClass name");
  if (ctx.imagePullSecret !== undefined) subdomain("imagePullSecret", ctx.imagePullSecret, "a Secret name");
  for (const field of ["postgresUrlSecret", "natsSecret", "s3Secret", "oidcSecret", "appSecret"] as const) checkSecret(field, ctx[field]);
  if (ctx.natsUrl !== undefined) checkNatsUrl(ctx.natsUrl);
  if (ctx.natsUrl !== undefined && ctx.natsSecret !== undefined) throw new Error("invalid natsSecret: natsUrl is given too; choose one");
  checkGateway(ctx);
  for (const [name, value] of Object.entries(ctx.env ?? {})) {
    if (!ENV_NAME.test(name)) fail("env", name, "a variable name");
    // The value is not echoed: it may be a secret that does not belong here.
    if (typeof value !== "string") throw new Error(`invalid env ${name}: expected a string`);
  }
  for (const rule of ctx.allowEgress ?? []) {
    if (!isCidr(rule.cidr)) fail("allowEgress", rule.cidr, "a CIDR such as 203.0.113.7/32");
    checkPort("allowEgress", rule.port);
  }
}

function checkGateway(ctx: StandaloneContext): void {
  const { gateway } = ctx;
  if (gateway === undefined) return;
  if (typeof gateway !== "object" || gateway === null) fail("gateway", gateway, "{ name, namespace?, sectionName? }");
  subdomain("gateway.name", gateway.name, "a Gateway name");
  if (gateway.namespace !== undefined) label("gateway.namespace", gateway.namespace, DNS_LABEL, "an RFC 1123 label");
  if (gateway.sectionName !== undefined) subdomain("gateway.sectionName", gateway.sectionName, "a listener name");
  if (ctx.ingressClassName !== undefined) throw new Error("invalid ingressClassName: gateway is given too; choose one");
}

function checkSecret(field: string, secret: { name: string; key?: string; caKey?: string } | undefined): void {
  if (secret === undefined) return;
  if (typeof secret !== "object" || secret === null) fail(field, secret, "{ name }");
  subdomain(`${field}.name`, secret.name, "a Secret name");
  for (const key of ["key", "caKey"] as const) {
    if (secret[key] !== undefined) label(`${field}.${key}`, secret[key], SECRET_KEY, "a Secret key");
  }
}

function label(field: string, value: unknown, pattern: RegExp, expected: string): void {
  if (typeof value !== "string" || !pattern.test(value)) fail(field, value, expected);
}

/** RFC 1123 subdomain: dot-separated labels, at most 253 characters. */
function subdomain(field: string, value: unknown, expected: string): void {
  if (!(typeof value === "string" && value.length <= 253 && value.split(".").every((part) => DNS_LABEL.test(part)))) {
    fail(field, value, expected);
  }
}

function checkPort(field: string, value: unknown): void {
  if (!(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535)) {
    fail(field, value, "a port from 1 to 65535");
  }
}

function isCidr(value: unknown): boolean {
  const [address = "", prefix = "", ...rest] = typeof value === "string" ? value.split("/") : [];
  const bits = { 0: -1, 4: 32, 6: 128 }[isIP(address)] ?? -1;
  return rest.length === 0 && /^\d{1,3}$/.test(prefix) && Number(prefix) <= bits;
}

/** The URL is never echoed: a wrong one may hold a credential. */
function checkNatsUrl(value: unknown): void {
  if (typeof value !== "string") throw new Error("invalid natsUrl: expected a string");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("invalid natsUrl: expected a URL such as nats://nats.nats:4222");
  }
  if (url.username || url.password) {
    throw new Error("invalid natsUrl: it carries credentials; they belong in a Secret, not in the rendered objects");
  }
  if (url.search || url.hash) {
    throw new Error("invalid natsUrl: it carries a query; a token in it would be a credential, and those belong in a Secret");
  }
  if (url.protocol !== "nats:" && url.protocol !== "tls:") throw new Error("invalid natsUrl: expected a nats:// or tls:// URL");
  if (!url.hostname) throw new Error("invalid natsUrl: expected a URL with a host");
  if (url.port === "0") throw new Error("invalid natsUrl: port 0");
}

function fail(field: string, value: unknown, expected: string): never {
  throw new Error(`invalid ${field} ${JSON.stringify(value)}: expected ${expected}`);
}
