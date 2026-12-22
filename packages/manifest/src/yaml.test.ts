import { expect, test } from "bun:test";
import { toYaml } from "./yaml.ts";

test("nested lists and objects", () => {
  expect(toYaml({ a: [{ b: 1, c: [true, "x"] }, "y1"], d: { e: {}, f: [] } })).toBe(
    ["a:", "  - b: 1", "    c:", "      - true", "      - x", "  - y1", "d:", "  e: {}", "  f: []", ""].join("\n"),
  );
});

test("a string that YAML would read as something else is quoted", () => {
  for (const text of ["", "yes", "Off", "NULL", "y", "1.20", "0x1f", "1e3", "12:30", "~", "- a", "a: b", "a #b", "*x", "{a}", " a", "a\nb", "ä", "50m"]) {
    expect(toYaml({ v: text })).toBe(`v: ${JSON.stringify(text)}\n`);
  }
  for (const text of ["web", "/healthz", "app.kubernetes.io/name", "_INBOX_web"]) expect(toYaml({ v: text })).toBe(`v: ${text}\n`);
});

test("what a YAML parser reads is what was written", () => {
  const value = { s: ["", "no", "1", "a: b", "x\ty", "\u2028", "🙂", "a\\b\"c"], n: -5, b: false, z: null, deep: [[1, [2]], [{ k: [{}] }]] };
  expect(Bun.YAML.parse(toYaml(value))).toEqual(value);
});

test("what JSON cannot say is refused", () => {
  expect(() => toYaml({ v: undefined })).toThrow("cannot write undefined");
});
