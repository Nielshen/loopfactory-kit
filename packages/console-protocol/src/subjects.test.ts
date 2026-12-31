import { describe, expect, test } from "bun:test";
import {
  exportSubject,
  exportWildcard,
  importSubject,
  localSubject,
  parseExportSubject,
  parseLocalSubject,
} from "./subjects.ts";

describe("building subjects", () => {
  test("local, export, import and the export wildcard", () => {
    expect(localSubject("identity.session.get")).toBe("lf.cap.identity.v1.session.get");
    expect(localSubject("delivery.projects")).toBe("lf.cap.delivery.v1.projects");
    expect(exportSubject("insight.alerts", "acme-dev", "portal")).toBe("lf.cap.insight.v1.acme-dev.portal.alerts");
    expect(importSubject("identity", "acme-dev", "portal")).toBe("lf.cap.identity.v1.acme-dev.portal.>");
    expect(exportWildcard("delivery")).toBe("lf.cap.delivery.v1.*.*.>");
  });

  test("refuses a namespace or app name that is not a label", () => {
    expect(() => exportSubject("delivery.projects", "acme.dev", "portal")).toThrow();
    expect(() => exportSubject("delivery.projects", "acme-dev", "*")).toThrow();
    expect(() => importSubject("identity", ">", "portal")).toThrow();
    expect(() => importSubject("identity", "acme-dev", "Portal")).toThrow();
  });
});

describe("parseExportSubject", () => {
  test("accepts a known op behind the pinned <ns>.<app>", () => {
    expect(parseExportSubject("lf.cap.identity.v1.acme-dev.portal.session.get")).toEqual({
      id: "identity.session.get",
      cap: "identity",
      ns: "acme-dev",
      app: "portal",
      op: "session.get",
    });
    expect(parseExportSubject("lf.cap.secrets.v1.acme-dev.portal.set")).toEqual({ id: "secrets.set", cap: "secrets", ns: "acme-dev", app: "portal", op: "set" });
    expect(parseExportSubject("lf.cap.secrets.v1.acme-dev.portal.list")).toEqual({ id: "secrets.list", cap: "secrets", ns: "acme-dev", app: "portal", op: "list" });
    expect(parseExportSubject("lf.cap.delivery.v1.beta-dev.portal.intent.create")?.id).toBe("delivery.intent.create");
  });

  // What an app's publish becomes behind its pin, from the NATS spike.
  test.each([
    ["another app after the pin", "lf.cap.identity.v1.acme-dev.portal.acme-dev.other.session.get"],
    ["another tenant after the pin", "lf.cap.identity.v1.acme-dev.portal.beta-dev.portal.session.get"],
    ["wildcards as literal tokens", "lf.cap.identity.v1.acme-dev.portal.*.*.session.get"],
    ["a full wildcard", "lf.cap.identity.v1.acme-dev.portal.>"],
    ["a wildcard op", "lf.cap.identity.v1.acme-dev.portal.session.*"],
    ["no op", "lf.cap.identity.v1.acme-dev.portal"],
    ["an empty token", "lf.cap.identity.v1.acme-dev..session.get"],
    ["a trailing dot", "lf.cap.identity.v1.acme-dev.portal.session.get."],
    ["another major", "lf.cap.identity.v2.acme-dev.portal.session.get"],
    ["an unknown capability", "lf.cap.billing.v1.acme-dev.portal.session.get"],
    ["another capability's op", "lf.cap.identity.v1.acme-dev.portal.projects"],
    ["a secret read back", "lf.cap.secrets.v1.acme-dev.portal.get"],
    ["a secret's name in the subject", "lf.cap.secrets.v1.acme-dev.portal.set.mail-key"],
    ["an unknown op", "lf.cap.delivery.v1.acme-dev.portal.secrets"],
    ["another prefix", "lf.caps.identity.v1.acme-dev.portal.session.get"],
    ["upper case", "lf.cap.identity.v1.ACME-dev.portal.session.get"],
    ["the local form", "lf.cap.identity.v1.session.get"],
  ])("refuses %s", (_, subject) => {
    expect(parseExportSubject(subject)).toBeUndefined();
  });
});

describe("parseLocalSubject", () => {
  test("accepts a known op", () => {
    expect(parseLocalSubject("lf.cap.insight.v1.monitoring")).toEqual({ id: "insight.monitoring", cap: "insight", op: "monitoring" });
    expect(parseLocalSubject("lf.cap.identity.v1.login.begin")?.id).toBe("identity.login.begin");
  });

  test.each([
    "lf.cap.insight.v1.>",
    "lf.cap.insight.v1.*",
    "lf.cap.insight.v1",
    "lf.cap.insight.v1.monitoring.extra",
    "lf.cap.insight.v2.monitoring",
    "lf.cap.identity.v1.acme-dev.portal.session.get",
  ])("refuses %s", (subject) => {
    expect(parseLocalSubject(subject)).toBeUndefined();
  });
});
