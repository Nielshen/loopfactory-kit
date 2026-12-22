/** Read as a string by every YAML version without quotes: starts with a letter, `/` or `_`, holds nothing with a meaning. */
const PLAIN = /^[A-Za-z/_][A-Za-z0-9_./-]*$/;
/** YAML 1.1, which Kubernetes tools read, takes these for booleans and null. */
const WORDS = /^(y|n|yes|no|on|off|true|false|null)$/i;

/** One document for plain JSON data: what Kubernetes objects are made of. */
export function toYaml(value: unknown): string {
  return `${lines(value).join("\n")}\n`;
}

function lines(value: unknown): string[] {
  if (Array.isArray(value) && value.length > 0) {
    return value.flatMap((item) => lines(item).map((line, i) => (i === 0 ? `- ${line}` : `  ${line}`)));
  }
  if (isObject(value) && Object.keys(value).length > 0) {
    return Object.entries(value).flatMap(([key, item]) => {
      const nested = lines(item);
      const inline = !(Array.isArray(item) || isObject(item)) || Object.keys(item).length === 0;
      return inline ? [`${scalar(key)}: ${nested[0]}`] : [`${scalar(key)}:`, ...nested.map((line) => `  ${line}`)];
    });
  }
  return [scalar(value)];
}

/** One value on one line, quoted where YAML would read it as something else. */
export function scalar(value: unknown): string {
  // A JSON string is a double-quoted YAML string; so are [], {}, numbers and booleans their YAML forms.
  if (typeof value === "string" && PLAIN.test(value) && !WORDS.test(value)) return value;
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error(`cannot write ${typeof value} as YAML`);
  return json;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
