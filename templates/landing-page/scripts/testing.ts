import { cp } from "node:fs/promises";
import { join } from "node:path";
import type { Brand } from "../src/brand.ts";

const APP = join(import.meta.dir, "..");
export const HOST = "www.shop.example";

/** Everything is filled in and the site is public, whatever src/brand.ts says today. */
export const opened: Brand = {
  name: "Smith & <Sons>",
  open: true,
  contact: { email: "post@example.com", phone: null },
  imprint: { company: "Smith Ltd", street: "1 Way", town: "12345 Town", representedBy: "A. B.", register: "Court 1", vatId: null, responsible: "C. D." },
};

/** Copies what the build reads into `dir`: for an open site with a host, and with what stands in `[[ ]]` filled in. */
export async function copyApp(dir: string, who: Brand): Promise<string> {
  for (const part of ["site", "static"]) await cp(join(APP, part), join(dir, part), { recursive: true });
  await Bun.write(join(dir, "app.toml"), `schema = 1\nkind = "service"\n${who.open ? `[network]\npublic = ["${HOST}"]\n` : ""}`);
  if (who.open) {
    for await (const path of new Bun.Glob("site/**/*.html").scan({ cwd: dir, absolute: true })) await Bun.write(path, (await Bun.file(path).text()).replace(/\[\[[^\]]+\]\]/g, "x"));
  }
  return dir;
}
