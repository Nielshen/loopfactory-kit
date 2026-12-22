import { renderCaddyfile } from "./caddyfile.ts";
import { renderStandalone } from "./standalone.ts";
import { appNotes, staticNotes } from "./standalone-notes.ts";
import type { AppManifestV1, StandaloneContext, StandaloneResult, StandaloneWarning } from "./types.ts";
import { toYaml } from "./yaml.ts";

export interface StandaloneBundle {
  /** File name to content: `app.yaml`, or `Caddyfile` for a static site, and `NOTES.md`. */
  files: Record<string, string>;
  /** The Secrets the objects name, which the operator makes. */
  secrets: NeededSecret[];
  warnings: StandaloneWarning[];
}

export interface NeededSecret {
  name: string;
  keys: {
    key: string;
    optional: boolean;
    /** The variable it becomes, or the path of its file in the container. */
    use: string;
  }[];
}

/** What a person needs to run the app without the platform, as files. Throws as `renderStandalone` does. */
export function standaloneBundle(manifest: AppManifestV1, ctx: StandaloneContext): StandaloneBundle {
  const result = renderStandalone(manifest, ctx);
  const { objects, staticSite, warnings } = result;
  if (staticSite) {
    return {
      files: { Caddyfile: renderCaddyfile(staticSite), "NOTES.md": staticNotes(ctx.appName, staticSite) },
      secrets: [],
      warnings,
    };
  }
  const secrets = neededSecrets(result);
  return {
    files: { "app.yaml": objects.map(toYaml).join("---\n"), "NOTES.md": appNotes(manifest, ctx, secrets, warnings) },
    secrets,
    warnings,
  };
}

function neededSecrets({ env, volumes = [], volumeMounts = [] }: StandaloneResult): NeededSecret[] {
  const secrets = new Map<string, NeededSecret>();
  const need = (name: string, key: string, use: string, optional = false) => {
    const secret = secrets.get(name) ?? { name, keys: [] };
    if (!secret.keys.some((k) => k.key === key)) secret.keys.push({ key, optional, use });
    secrets.set(name, secret);
  };
  for (const entry of env) {
    if (!("valueFrom" in entry)) continue;
    const { name, key, optional = false } = entry.valueFrom.secretKeyRef;
    need(name, key, entry.name, optional);
  }
  for (const { name, secret } of volumes) {
    const dir = volumeMounts.find((mount) => mount.name === name)?.mountPath ?? "";
    for (const { key, path } of secret.items) need(secret.secretName, key, `${dir}/${path}`);
  }
  return [...secrets.values()];
}
