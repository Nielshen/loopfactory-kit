/**
 * The data the console shows, shaped like the planned platform contracts:
 * open items (who has the ball), chat channels and messages, projects and
 * their environments, versions. Screens only see these types and a
 * `ConsoleSource`; the mock in `mock.ts` is one source, a NATS, Flux or
 * HTTP source is another.
 */

export type ActorKind = 'human' | 'agent';

/** A person or an agent; both can hold the ball. */
export interface Actor {
  readonly id: string;
  readonly kind: ActorKind;
  readonly name: string;
  readonly initials: string;
  /** A short label instead of "Agent", such as "Bot". */
  readonly label?: string;
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'agent';
export type Health = 'ok' | 'warn' | 'bad' | 'off';

export interface Tag {
  readonly text: string;
  readonly tone: Tone;
  readonly title?: string;
}

/** A link to somewhere else: a doc, a PR, a project tab, an external site. */
export interface Link {
  readonly label: string;
  readonly url: string;
  readonly title: string;
}

/** A quick answer offered right where the question is ("A", "Netto"). */
export interface Choice {
  readonly id: string;
  readonly label: string;
  /** The agent recommends it; it is the filled button. */
  readonly recommended?: boolean;
  readonly title?: string;
}

/** Where something lives in the chat: a channel, optionally one message in it. */
export interface Anchor {
  readonly channelId: string;
  readonly messageId?: string;
}

export type ItemAction = 'done' | 'issue' | 'ignore' | 'draft';

/** An item in "Offen": something that needs an action. Whoever holds it has the ball. */
export interface BallItem {
  readonly id: string;
  /** The projects it concerns; one finding across several projects is one item. Empty: console-wide. */
  readonly projectIds: readonly string[];
  readonly title: string;
  /** What kind of item, such as "Entscheidung" or "Alarm". */
  readonly tag: Tag;
  /** Who passed the ball: the agent that asks, the person who mentions. */
  readonly from: Actor;
  /** Who has the ball now. */
  readonly holder: Actor;
  /** What the holder does with it, as a short verb ("baut", "Review"). */
  readonly doing?: string;
  /** The holder works on it right now. */
  readonly live?: boolean;
  readonly at: string;
  /** One line under the title. */
  readonly meta: string;
  /** Quick answers in the row; picking one settles the item. */
  readonly choices?: readonly Choice[];
  /** The other actions the row offers, in this order. */
  readonly actions: readonly ItemAction[];
  /** What ✓ does, such as "Do 06:00 freigeben". */
  readonly doneTitle?: string;
  /** The message the item is about. */
  readonly anchor?: Anchor;
  /** A link to the passage or page, such as the doc. */
  readonly link?: Link;
}

export type BallAction = 'done' | 'issue' | 'ignore' | 'choose';

export interface CostSummary {
  readonly monthToDate: number;
  readonly forecast: number;
  readonly budget: number;
  readonly currency: string;
}

// Chat

export type ChannelKind = 'project' | 'general' | 'direct';

/** One channel per project, general channels, direct chats with a person or an agent. */
export interface Channel {
  readonly id: string;
  readonly kind: ChannelKind;
  /** "mara-b2b"; for a direct chat the other one's name. */
  readonly name: string;
  readonly projectId?: string;
  /** The other one in a direct chat. */
  readonly peer?: Actor;
  readonly members: readonly Actor[];
}

/** Where a fact or a draft comes from: shown as a card that opens it. */
export interface SourceRef {
  readonly kind: 'code' | 'doc';
  readonly label: string;
  readonly url: string;
}

export interface Reply {
  readonly id: string;
  readonly author: Actor;
  readonly at: string;
  readonly text: string;
}

/** Replies under a message. A thread with a session is one agent session on the platform. */
export interface Thread {
  readonly replies: readonly Reply[];
  readonly session?: { readonly members: readonly Actor[]; readonly live: boolean };
}

export interface AdrOption {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly recommended?: boolean;
}

export type ReviewState = 'open' | 'fixed' | 'dropped';

/** One remark of an AI review; its discussion are the thread replies. */
export interface ReviewComment {
  readonly id: string;
  readonly location: string;
  readonly code: string;
  readonly text: string;
  readonly state: ReviewState;
  readonly replies: readonly Reply[];
  /** "take" or "drop" once someone decided an open remark. */
  readonly response?: string;
}

export interface Suggestion {
  readonly id: string;
  readonly text: string;
  /** The button, such as "→ ADR-Entwurf". */
  readonly action: string;
  /** Where the suggestion goes once taken. */
  readonly target: Anchor & { readonly label: string };
  readonly response?: string;
}

export type MessageBody =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly sources?: readonly SourceRef[];
      /** An agent's answer from repo and docs: offers "Korrigieren". */
      readonly correctable?: boolean;
      /** Sent from an AI draft largely unedited. */
      readonly aiAssisted?: boolean;
      /** The agent answered for this person. */
      readonly onBehalfOf?: Actor;
    }
  | { readonly kind: 'event'; readonly title: string; readonly text?: string; readonly sha?: string; readonly tags?: readonly Tag[]; readonly link?: Link }
  | {
      readonly kind: 'comment';
      readonly on: 'doc' | 'pr';
      /** The passage, with `highlight` marked in it. */
      readonly quote: string;
      readonly highlight?: string;
      readonly text: string;
      readonly link: Link;
      /** Quick answers to the comment's question, such as "Netto" and "Brutto". */
      readonly choices?: readonly Choice[];
    }
  | { readonly kind: 'adr'; readonly number: string; readonly title: string; readonly options: readonly AdrOption[]; readonly link: Link }
  | {
      readonly kind: 'alert';
      readonly severity: 'warn' | 'bad';
      readonly title: string;
      readonly env: string;
      readonly detail: string;
      /** Recent values from 0 to 1, oldest first. */
      readonly series?: readonly number[];
      readonly link: Link;
    }
  | {
      readonly kind: 'security';
      readonly severity: 'warn' | 'bad';
      readonly title: string;
      /** The one item for every affected project, such as "CVE-2026-31337". */
      readonly finding: string;
      /** The other projects it affects. */
      readonly also: readonly string[];
      readonly state: Tag;
      readonly link: Link;
    }
  | { readonly kind: 'review'; readonly title: string; readonly summary: string; readonly comments: readonly ReviewComment[] }
  | { readonly kind: 'transcript'; readonly title: string; readonly meta: string; readonly suggestions: readonly Suggestion[]; readonly link: Link };

export type MessageKind = MessageBody['kind'];

interface MessageBase {
  readonly id: string;
  readonly channelId: string;
  readonly author: Actor;
  readonly at: string;
  /** Where it came from, such as "Kommentar im Doc" or "Monitoring". */
  readonly context?: string;
  readonly thread?: Thread;
  /** The answer given to this message, set by the source ("B", "issue", "ignore"). */
  readonly response?: string;
}

export type Message = MessageBase & MessageBody;

/** A private AI draft: nobody sees it until it is sent. */
export interface Draft {
  /** The agent that wrote it; it answers when asked to. */
  readonly by: Actor;
  /** Whom it answers. */
  readonly to?: Actor;
  readonly text: string;
  readonly sources: readonly SourceRef[];
}

export interface Outgoing {
  readonly text: string;
  /** "me": the person's own message; "agent": the agent answers as agent. */
  readonly as: 'me' | 'agent';
  readonly aiAssisted?: boolean;
  readonly sources?: readonly SourceRef[];
  /** Reply in the thread of this message. */
  readonly replyTo?: string;
}

// Projects

export type EnvironmentKind = 'sandbox' | 'dev' | 'prod';

/** One running copy of a project: a sandbox for a branch, dev or prod; for the platform its clusters. */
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
  /** Extra facts, such as the platform's node count and Kubernetes version. */
  readonly facts?: readonly { readonly label: string; readonly value: string }[];
}

export interface Metric {
  readonly label: string;
  readonly title: string;
  readonly value: string;
  /** Recent values from 0 to 1, oldest first. */
  readonly series: readonly number[];
  /** The metric is out of its normal range. */
  readonly alert?: boolean;
}

export type ProjectKind = 'platform' | 'app';

/** The platform and every app are projects: same tabs, own channel. */
export interface Project {
  readonly id: string;
  readonly kind: ProjectKind;
  readonly name: string;
  readonly health: Health;
  readonly healthText: string;
  /** The project's chat channel. */
  readonly channelId: string;
  readonly links: readonly Link[];
  /** Sandboxes, dev and prod; screens order them themselves. */
  readonly environments: readonly Environment[];
  readonly metrics: readonly Metric[];
}

/** A version of a project's repository to look at ("Fassung"): main or a branch. */
export interface Version {
  readonly name: string;
  readonly protected: boolean;
  /** Commits ahead of main. */
  readonly ahead: number;
  readonly author: Actor;
}

/** Where the console gets its data. Every call is async so a remote source fits. */
export interface ConsoleSource {
  me(): Promise<Actor>;
  costs(): Promise<CostSummary>;
  /** Open items across all projects, for me and for others. */
  ball(): Promise<readonly BallItem[]>;
  /** Acts on an item; it leaves "Offen". `choice` is the picked `Choice.id`. */
  act(itemId: string, action: BallAction, choice?: string): Promise<void>;
  /** Undoes the last action on an item. */
  reopen(itemId: string): Promise<void>;
  channels(): Promise<readonly Channel[]>;
  messages(channelId: string): Promise<readonly Message[]>;
  /** Answers a message, a review remark or a suggestion ("B", "reject", "issue", "take"); null takes it back. */
  respond(targetId: string, response: string | null): Promise<void>;
  send(channelId: string, message: Outgoing): Promise<void>;
  /** A private AI draft for the channel's last question to me. */
  draft(channelId: string): Promise<Draft>;
  projects(): Promise<readonly Project[]>;
  project(id: string): Promise<Project | undefined>;
  versions(projectId: string): Promise<readonly Version[]>;
}
