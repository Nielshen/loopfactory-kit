/**
 * The data the console shows, shaped like the planned platform contracts:
 * the session (who is signed in, with which roles), open items (who has the
 * ball), chat channels and messages, projects and their environments,
 * versions. Screens only see these types and a `ConsoleSource`; the mock in
 * `mock.ts` is one source, a source on the real APIs is another. Each part of
 * `ConsoleSource` below names the API that will fill it.
 */

import type { FilesApi } from '@loopfactory/files/client';
import type { UploaderFactory } from '@/lib/uploads';

export type { FilePage, FilesApi, FilesLimits, FileView } from '@loopfactory/files/client';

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

// Identity

/**
 * The roles of a customer's organization. What each may see is decided by
 * `src/lib/roles.ts` for the screens and, always, by the server.
 */
export type Role = 'owner' | 'admin' | 'entwickler' | 'lesen';

/** Who is signed in: one Zitadel session with the organization's roles. */
export interface Session {
  readonly user: Actor;
  /** The login name, such as "jonas@nordwerk.test". */
  readonly loginName: string;
  readonly organization: { readonly id: string; readonly name: string };
  readonly roles: readonly Role[];
  /** Runs the platform itself: sees the platform in full and every customer. */
  readonly platformAdmin: boolean;
  readonly expiresAt: string;
}

/** One entry of "Wer hat Zugriff": a person or an agent with its role. */
export interface Member {
  readonly actor: Actor;
  /** Agents have no role of their own: they act for a user, never with more rights. */
  readonly role: Role | null;
  readonly grantedBy?: Actor;
  readonly lastActive: string;
  /** A time-limited elevation, such as "Admin prod bis 16:40". */
  readonly elevation?: string;
  /** A least-privilege hint, such as "Admin-Rechte seit 64 T ungenutzt". */
  readonly hint?: string;
}

// At a glance

/** An agent at work, or waiting on a person. */
export interface AgentRun {
  readonly id: string;
  readonly agent: Actor;
  /** What it does, as a short phrase ("baut Sammelrechnung"). */
  readonly task: string;
  readonly projectId: string;
  readonly state: 'working' | 'waiting';
  readonly anchor?: Anchor;
}

/** An alert that is still open, with where it is discussed. */
export interface AlertRef {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly health: Health;
  readonly anchor: Anchor;
}

/** The console-wide summary under "Auf einen Blick": nothing to click to see it. */
export interface Glance {
  readonly deploys: { readonly today: number; readonly failed: number };
  readonly agents: readonly AgentRun[];
  readonly alerts: readonly AlertRef[];
  /** What waits in Verwaltung: secrets about to expire, unused rights. */
  readonly hints: { readonly secrets: number; readonly access: number };
}

/** A status or maintenance notice of the platform, the one thing customers see of it. */
export interface Notice {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly at: string;
  readonly tone: Tone;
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

export type Severity = 'critical' | 'high' | 'medium' | 'low';

/** The project tab Überblick beyond environments: the Sicherheit tile and, for the platform, its updates. */
export interface Overview {
  readonly security: { readonly critical: number; readonly high: number; readonly headline: string; readonly detail: string };
  /** Updates waiting to roll out, such as Renovate's for the platform. */
  readonly updates: readonly { readonly name: string; readonly from: string; readonly to: string; readonly kind: string; readonly state: Tag }[];
}

export interface AlertEntry {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly health: Health;
  /** Still open; closed alerts stay as history. */
  readonly open: boolean;
  readonly response?: string;
  readonly anchor: Anchor;
}

/** Runtime health only: metrics and alerts. */
export interface Monitoring {
  readonly env: string;
  readonly metrics: readonly Metric[];
  readonly alerts: readonly AlertEntry[];
  readonly links: readonly Link[];
}

export interface Finding {
  readonly id: string;
  readonly title: string;
  readonly severity: Severity;
  /** One finding, every affected project. */
  readonly projectIds: readonly string[];
  readonly state: Tag;
  readonly live?: boolean;
  readonly link: Link;
}

/** A secret as metadata: never its value. */
export interface SecretInfo {
  readonly name: string;
  readonly env: string;
  readonly age: string;
  readonly rotated: string;
  readonly expiresSoon: boolean;
  readonly usedBy: string;
  readonly projectId: string;
}

export interface AuditEntry {
  readonly id: string;
  readonly at: string;
  readonly actor: Actor;
  readonly text: string;
  readonly projectIds: readonly string[];
}

/** The Sicherheit tab: findings, policies, images, secrets, access and the audit log. */
export interface SecurityReport {
  readonly counts: Readonly<Record<Severity, number>>;
  readonly findings: readonly Finding[];
  readonly policies: readonly { readonly text: string; readonly projectId: string }[];
  readonly sbomAt: string;
  readonly images: readonly { readonly name: string; readonly tag: string; readonly signed: boolean; readonly sbom: boolean; readonly projectId: string }[];
  readonly secrets: readonly SecretInfo[];
  readonly access: readonly { readonly actor: Actor; readonly role: string; readonly warn: boolean; readonly projectIds: readonly string[] }[];
  readonly elevations: readonly { readonly text: string; readonly left: string; readonly projectId: string }[];
  readonly breakGlass: readonly { readonly text: string; readonly when: string; readonly projectId: string }[];
  readonly audit: readonly AuditEntry[];
}

/** A run of text in a doc: plain, marked by a comment, or a tracked change. */
export type DocRun =
  | { readonly text: string }
  | { readonly mark: string; readonly commentId: string }
  | { readonly ins: string; readonly changeId: string }
  | { readonly del: string; readonly changeId: string };

export interface DocBlock {
  readonly kind: 'h2' | 'h3' | 'p';
  readonly runs: readonly DocRun[];
}

/** A margin comment, a question or a tracked change; each lives on in the chat. */
export interface DocComment {
  readonly id: string;
  readonly kind: 'comment' | 'question' | 'change';
  readonly author: Actor;
  readonly at: string;
  readonly text: string;
  readonly meta: string;
  /** For a change: "accept" or "reject" once decided. */
  readonly response?: string;
  readonly anchor: Anchor;
}

export interface DocPage {
  /** The `DocItem` this page shows. */
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly blocks: readonly DocBlock[];
  readonly comments: readonly DocComment[];
}

/** One service in the architecture, compared with main. */
export interface ArchNode {
  readonly name: string;
  readonly detail: string;
  readonly health?: Health;
  readonly change: 'new' | 'changed' | 'same';
}

export type DocKind = 'doc' | 'adr' | 'rfc' | 'presentation' | 'video';

/**
 * Who sees an item: only me, named people, or everyone. Private and named
 * shares live on the platform; "Alle" means it is in the project's repository.
 */
export type Visibility =
  | { readonly kind: 'private' }
  | { readonly kind: 'people'; readonly people: readonly Actor[] }
  | { readonly kind: 'all' };

/**
 * Sharing with everyone is a pull request against the project's repository,
 * so it is versioned and reviewed. A video's PR adds its manifest; the file
 * itself lives in object storage.
 */
export interface ShareRequest {
  readonly number: number;
  readonly url: string;
  readonly state: 'open' | 'merged';
  /** What the PR adds to the repository: the item, or a video's manifest. */
  readonly path: string;
}

/** One entry of the Docs tab: a document, ADR, RFC, presentation or video. */
export interface DocItem {
  readonly id: string;
  readonly kind: DocKind;
  readonly title: string;
  /** Repository path, or for a video its manifest. */
  readonly path: string;
  readonly author: Actor;
  readonly updatedAt: string;
  /** A short fact, such as "8 Folien", "0:48" or "angenommen". */
  readonly meta?: string;
  readonly visibility: Visibility;
  /** The open pull request that shares it with everyone. */
  readonly share?: ShareRequest;
  readonly url: string;
}

/** Identity, from Zitadel: the Session API v2 and the Management API. */
export interface IdentitySource {
  /** The signed-in session; login itself happens before the console opens. */
  session(): Promise<Session>;
  /** The signed-in person; the same as `session().user`. */
  me(): Promise<Actor>;
  /** Who has access to the organization: people and agents. */
  members(): Promise<readonly Member[]>;
}

/** Open items, chat and drafts, from `messaging` on NATS. */
export interface MessagingSource {
  /** Open items across all projects the session may see, for me and for others. */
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
  /** Deploys, agent runs and open alerts, summarised from the NATS events. */
  glance(): Promise<Glance>;
}

/** Projects, environments and versions, from Flux status and the Forgejo API. */
export interface DeliverySource {
  projects(): Promise<readonly Project[]>;
  project(id: string): Promise<Project | undefined>;
  versions(projectId: string): Promise<readonly Version[]>;
  overview(projectId: string): Promise<Overview>;
  /** The platform's status and maintenance notices, for everyone. */
  notices(): Promise<readonly Notice[]>;
}

/** Monitoring, security and costs: the metrics and alert APIs, security findings, secret metadata, cost data. */
export interface InsightSource {
  costs(): Promise<CostSummary>;
  monitoring(projectId: string): Promise<Monitoring>;
  /** For the platform: every project, for audits. */
  security(projectId: string): Promise<SecurityReport>;
}

/** Docs and architecture, from the project's repository on Forgejo. */
export interface RepositorySource {
  /** Documents, ADRs, RFCs, presentations and videos, each with its visibility. */
  docs(projectId: string, version: string): Promise<readonly DocItem[]>;
  /** The open document with its margin comments and tracked changes. */
  doc(projectId: string, version: string): Promise<DocPage | undefined>;
  /** "Für alle freigeben": opens a pull request against the project's repository. */
  shareWithAll(projectId: string, itemId: string): Promise<void>;
  architecture(projectId: string, version: string): Promise<readonly ArchNode[]>;
}

/**
 * Customer files, from the files endpoints of `@loopfactory/files`: presigned
 * uploads straight to object storage, metadata in Postgres.
 */
export interface FilesSource {
  /** The endpoints: limits, list, start, sign, complete, download, delete. */
  readonly files: FilesApi;
  /** How the bytes travel: `createUppyUploader` (Uppy to the store); the mock simulates it. */
  readonly uploader: UploaderFactory;
}

/**
 * Where the console gets its data. Every call is async so a remote source
 * fits. A real source answers only with what the session may see: hiding
 * things in the screens is a convenience, never the access check.
 */
export type ConsoleSource = IdentitySource & MessagingSource & DeliverySource & InsightSource & RepositorySource & FilesSource;
