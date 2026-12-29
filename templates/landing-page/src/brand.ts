/**
 * Who you are, in this one file: the build writes it into every page. For
 * another name, change it here and nowhere else; `bun run check` finds an old
 * one left behind.
 *
 * What is still "" shows as `[[imprint.town]]` on the page. What does not apply
 * to you, such as a register entry, is `null`: then its line is left out.
 */
export interface Brand {
  readonly name: string;
  /**
   * The one switch that makes the site public. While it is `false`, the build
   * refuses a host in `app.toml`, every page and answer says `noindex`, and the
   * pages call themselves drafts, also with everything filled in.
   *
   * The build refuses `true` while anything in `[[ ]]` is left.
   */
  readonly open: boolean;
  readonly contact: {
    readonly email: string;
    /** The number, or another quick way to reach you. */
    readonly phone: string | null;
  };
  readonly imprint: {
    /** The company with its legal form, or the full name of a person. */
    readonly company: string;
    readonly street: string;
    /** Postcode, town and country. */
    readonly town: string;
    /** Of a company: who may sign for it. */
    readonly representedBy: string | null;
    /** The court and the number. */
    readonly register: string | null;
    readonly vatId: string | null;
    /** For editorial content: name and address. */
    readonly responsible: string | null;
  };
}

export const brand: Brand = {
  name: "",
  open: false,
  contact: { email: "", phone: "" },
  imprint: { company: "", street: "", town: "", representedBy: "", register: "", vatId: "", responsible: "" },
};

/** Every text above by its path, such as `imprint.company`, without blanks around it. */
export function textsOf(who: Brand): Map<string, string | null> {
  const texts = new Map([["name", who.name.trim()]] as [string, string | null][]);
  for (const part of ["contact", "imprint"] as const) for (const [key, text] of Object.entries(who[part]) as [string, string | null][]) texts.set(`${part}.${key}`, text?.trim() ?? null);
  return texts;
}

/** Sent with every answer while the site is closed. */
export const robotsHeader = (who: Brand): Record<string, string> => (who.open ? {} : { "x-robots-tag": "noindex, nofollow" });
