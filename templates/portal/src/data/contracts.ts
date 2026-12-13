/**
 * The data the console shows, shaped like the planned platform contracts:
 * ball items (who has the ball), apps and their environments, versions.
 * Screens only see these types and a `ConsoleSource`; the mock in `mock.ts`
 * is one source, a NATS, Flux or HTTP source is another.
 */

export type ActorKind = 'human' | 'agent';

/** A person or an agent; both can hold the ball. */
export interface Actor {
  readonly id: string;
  readonly kind: ActorKind;
  readonly name: string;
  readonly initials: string;
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'agent';
export type Health = 'ok' | 'warn' | 'bad' | 'off';

export interface Tag {
  readonly text: string;
  readonly tone: Tone;
  readonly title?: string;
}

/** What the card shows below its title, by kind of item. */
export type BallDetail =
  | {
      readonly kind: 'change';
      readonly pr: number;
      readonly sha: string;
      readonly ci: { readonly passed: number; readonly total: number };
      readonly sandbox?: { readonly url: string; readonly expiresAt: string };
      readonly demo?: { readonly duration: string };
    }
  | { readonly kind: 'extension'; readonly contributes: readonly string[]; readonly permissions: string }
  | {
      readonly kind: 'access-review';
      readonly grants: readonly { readonly actor: Actor; readonly right: string; readonly lastUsedAt: string | null }[];
    }
  | { readonly kind: 'transcript'; readonly suggestions: readonly string[] };

/** An item that needs someone's action. Whoever holds it has the ball. */
export interface BallItem {
  readonly id: string;
  /** The app it belongs to, or null for console-wide items. */
  readonly appId: string | null;
  readonly title: string;
  readonly tag: Tag;
  /** Who passed the ball (author of the change, the agent that asks). */
  readonly from: Actor;
  /** Who has the ball now. */
  readonly holder: Actor;
  /** What the holder does with it, as a short verb ("baut", "Review"). */
  readonly doing?: string;
  /** The holder works on it right now. */
  readonly live?: boolean;
  readonly at: string;
  readonly unread: boolean;
  readonly summary: string;
  /** Label of the main action, such as "Freigeben". */
  readonly primary?: string;
  readonly detail?: BallDetail;
}

export type BallAction = 'primary' | 'done' | 'issue' | 'ignore';

/** Information only: nobody has the ball. */
export interface DigestEntry {
  readonly id: string;
  readonly text: string;
  readonly title: string;
  readonly health: Health;
}

export interface AgentStatus {
  readonly agent: Actor;
  readonly where: string;
  readonly working: boolean;
  readonly state: string;
}

export interface CostSummary {
  readonly monthToDate: number;
  readonly forecast: number;
  readonly budget: number;
  readonly currency: string;
}

export interface AppLink {
  readonly label: string;
  readonly url: string;
  readonly title: string;
}

export type EnvironmentKind = 'sandbox' | 'dev' | 'prod';

/** One running copy of an app: a sandbox for a branch, dev or prod. */
export interface Environment {
  readonly id: string;
  readonly kind: EnvironmentKind;
  readonly health: Health;
  readonly url: string;
  readonly commit: { readonly sha: string; readonly dirty: boolean };
  /** Title of the change it runs. */
  readonly title: string;
  /** Branch, or a release tag for prod. */
  readonly ref: string;
  readonly deployedAt: string;
  readonly deployedBy: Actor;
  /** Sandboxes end by themselves. */
  readonly expiresAt?: string;
  readonly behindDev: number;
}

export interface Metric {
  readonly label: string;
  readonly title: string;
  readonly value: string;
  /** Recent values from 0 to 1, oldest first. */
  readonly series: readonly number[];
}

export interface App {
  readonly id: string;
  readonly name: string;
  readonly health: Health;
  readonly healthText: string;
  readonly links: readonly AppLink[];
  /** Set when the app extends the console, such as "Erweiterung". */
  readonly extension?: string;
  /** Sandboxes first, then dev, then prod. */
  readonly environments: readonly Environment[];
  readonly metrics: readonly Metric[];
}

/** A version of an app's repository to look at ("Fassung"): main or a branch. */
export interface Version {
  readonly name: string;
  readonly protected: boolean;
  /** Commits ahead of main. */
  readonly ahead: number;
  readonly author: Actor;
}

/** Where the console gets its data. Every read is async so a remote source fits. */
export interface ConsoleSource {
  me(): Promise<Actor>;
  ball(): Promise<readonly BallItem[]>;
  digest(): Promise<readonly DigestEntry[]>;
  agents(): Promise<readonly AgentStatus[]>;
  costs(): Promise<CostSummary>;
  apps(): Promise<readonly App[]>;
  app(id: string): Promise<App | undefined>;
  versions(appId: string): Promise<readonly Version[]>;
  /** Acts on an item; it leaves the inbox of the one who acted. */
  act(itemId: string, action: BallAction): Promise<void>;
  /** Undoes the last action on an item. */
  reopen(itemId: string): Promise<void>;
}
