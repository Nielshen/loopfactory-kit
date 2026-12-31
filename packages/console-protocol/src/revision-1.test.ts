/**
 * What a reader of revision 1 does with today's replies. Within v1 a field
 * or a reason code may be added, but no value to a list such a reader
 * matches on: a Rust enum or a guard of that time refuses the whole reply,
 * and its console shows no project at all.
 *
 * `RevisionOne` is that reader's part for environments, written down as it
 * was. It is frozen: when a scenario fails here, the scenario or the
 * protocol is wrong, never this list.
 */
import { describe, expect, test } from "bun:test";
import { guardReply } from "./guards.ts";
import { ROLES, permissionsFor } from "./ops.ts";
import { SCENARIOS, answer, loadScenario } from "./scenarios.ts";
import type { Environment, Project } from "./types.ts";

const RevisionOne = {
  health: ["ok", "warn", "bad", "off", "unknown"],
  projectKind: ["app", "platform"],
  environmentKind: ["sandbox", "dev", "prod"],
  reason: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
  permission: /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/,
  digest: /^sha256:[0-9a-f]{64}$/,
};

/** Every project a scenario's `delivery.projects` answers without a fault. */
const projects = SCENARIOS.filter((name) => name !== "malformed").flatMap((name) => {
  const a = answer(loadScenario(name), "delivery.projects", { request: {}, session: "fx-default-owner-0001" });
  if (a.kind !== "reply") return [];
  const { value } = JSON.parse(a.body) as { value?: { items: Project[] } };
  return (value?.items ?? []).map((project) => ({ name, project }));
});

function refusals(project: Project): string[] {
  const out: string[] = [];
  const known = (list: readonly string[], value: string, at: string) => {
    if (!list.includes(value)) out.push(`${at}: ${value}`);
  };
  known(RevisionOne.projectKind, project.kind, "kind");
  known(RevisionOne.health, project.health, "health");
  for (const env of project.environments) {
    known(RevisionOne.environmentKind, env.kind, `${env.name}.kind`);
    known(RevisionOne.health, env.health, `${env.name}.health`);
    if (typeof env.status.ready !== "boolean") out.push(`${env.name}.status.ready`);
    if (env.status.reason !== undefined && !RevisionOne.reason.test(env.status.reason)) out.push(`${env.name}.status.reason`);
    if (env.version !== undefined && !RevisionOne.digest.test(env.version.digest)) out.push(`${env.name}.version.digest`);
  }
  return out;
}

const asleep = loadScenario("asleep");
const envOf = (id: string, name: string): Environment | undefined =>
  projects.find((p) => p.name === "asleep" && p.project.id === id)?.project.environments.find((e) => e.name === name);

describe("a reader of revision 1", () => {
  test("accepts every project of every scenario", () => {
    expect(projects.length).toBeGreaterThan(60);
    expect(projects.flatMap(({ name, project }) => refusals(project).map((r) => `${name}/${project.id} ${r}`))).toEqual([]);
  });

  test("accepts every permission a session lists, also of a capability it does not know", () => {
    const permissions = permissionsFor(ROLES);
    expect(permissions).toContain("secrets.set");
    expect(permissions).toContain("secrets.list");
    expect(permissions.filter((id) => !RevisionOne.permission.test(id))).toEqual([]);
  });

  test("reads a sleeping app as a healthy one that is ready", () => {
    expect(envOf("katalog", "prod")).toMatchObject({ health: "ok", status: { ready: true, reason: "asleep" } });
  });

  test("reads a static website as a healthy app without a version, with its address", () => {
    const site = envOf("website", "prod");
    expect(site).toMatchObject({ health: "ok", status: { ready: true }, url: "https://website.nordwerk.test" });
    expect(site?.version).toBeUndefined();
  });
});

describe("a static website's release", () => {
  const value = (site: unknown) => {
    const a = answer(asleep, "delivery.project", { request: { project: "website" } });
    const reply = JSON.parse(a.kind === "reply" ? a.body : "{}") as { value: { environments: Record<string, unknown>[] } };
    reply.value.environments[0]!["site"] = site;
    return guardReply("delivery.project", reply);
  };

  test("names its commit; title and ref may be missing", () => {
    expect(value({ commit: "85b0f53fb13804d2778f3f8c09cbb7e88374fafa" }).ok).toBe(true);
    for (const bad of [{}, { commit: "main" }, { title: "Neue Startseite" }, "85b0f53", null]) expect(value(bad).ok).toBe(false);
  });
});
