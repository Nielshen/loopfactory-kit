/**
 * A `ConsoleSource` over fictitious data; writes change it in memory. Every
 * person, company and domain is made up; domains use the reserved `.test` TLD.
 */
import type {
  Actor,
  AlertEntry,
  BallItem,
  Channel,
  ConsoleSource,
  CostSummary,
  DocRun,
  Glance,
  Member,
  Message,
  Metric,
  Notice,
  Reply,
  Role,
  Session,
  ShareRequest,
} from './contracts';
import { ballItems, channels, CVE, drafts, messages } from './mock-chat';
import { createMockFilesApi, mockUploader } from './mock-files';
import { can } from '@/lib/roles';
import { clock, people } from './mock-people';
import { projects, versions } from './mock-projects';
import { architecture, doc, docItems, overview, security } from './mock-tabs';

export { people } from './mock-people';

/** Alerts that are over: they stay in Monitoring as history. */
const PAST_ALERTS: Record<string, readonly AlertEntry[]> = {
  'mara-b2b': [
    { id: 'h1', title: 'DB-Verbindungen hoch', detail: 'gestern · gelöst von ops-agent', health: 'off', open: false, anchor: { channelId: 'mara-b2b' } },
    { id: 'h2', title: 'Zertifikat läuft ab', detail: '10.12. · erneuert', health: 'off', open: false, anchor: { channelId: 'mara-b2b' } },
  ],
};

/** Extra metrics that show why an alert fired. */
const ALERT_METRICS: Record<string, readonly Metric[]> = {
  'mara-b2b': [{ label: 'Freigabe-Mails p95', title: 'Laufzeit der Freigabe-Mails', value: '4 min', series: [0.12, 0.14, 0.11, 0.13, 0.4, 0.7, 0.95], alert: true }],
  shop: [{ label: 'Checkout p95', title: 'Antwortzeit des Checkouts', value: '900 ms', series: [0.2, 0.22, 0.2, 0.3, 0.7, 0.9, 0.92], alert: true }],
};

const GENERIC_DRAFT = 'Danke, schaue ich mir heute an.';

/** How the security card reads once someone picked a slot in "Offen". */
const CVE_STATE: Record<string, string> = { a: 'Update heute 18:00', b: 'Update Do 06:00' };

const PLATFORM = 'plattform';

/** The people one can sign in as in the mock, each with other roles. */
export type MockUser = 'mara' | 'jonas' | 'lea';

const ACCOUNTS: Record<MockUser, { roles: readonly Role[]; platformAdmin: boolean }> = {
  // Runs the platform and owns the organization: sees everything.
  mara: { roles: ['owner'], platformAdmin: true },
  // A developer of the customer: builds and rolls out, no costs, the platform read-only.
  jonas: { roles: ['entwickler'], platformAdmin: false },
  // Reads along: no secrets, no costs, no buttons that change anything.
  lea: { roles: ['lesen'], platformAdmin: false },
};

/** The demo accounts in the order the account menu lists them. */
export const MOCK_USERS: readonly MockUser[] = ['mara', 'jonas', 'lea'];

export interface MockOptions {
  /** Who is signed in; Mara by default. */
  readonly user?: MockUser;
  readonly now?: number;
  /** How fast the simulated upload moves, per quarter of a file. */
  readonly uploadStepMs?: number;
}

/** A Zitadel-like session for a mock account. */
export function mockSession(user: MockUser, now: number = Date.now()): Session {
  const actor = people[user];
  return {
    user: actor,
    loginName: `${user}@nordwerk.test`,
    organization: { id: 'nordwerk', name: 'Nordwerk' },
    roles: ACCOUNTS[user].roles,
    platformAdmin: ACCOUNTS[user].platformAdmin,
    expiresAt: clock(now).inMinutes(8 * 60),
  };
}

/** Direct chats as the signed-in person sees them: the other one is the peer. */
function directFor(channel: Channel, me: Actor): Channel | undefined {
  if (channel.kind !== 'direct' || channel.peer === undefined) return channel;
  // Everyone has their own direct chat with each agent.
  if (channel.peer.kind === 'agent') return { ...channel, members: [me, channel.peer] };
  if (!channel.members.some((m) => m.id === me.id)) return undefined;
  const peer = channel.members.find((m) => m.id !== me.id);
  return peer === undefined ? undefined : { ...channel, name: peer.name, peer };
}

export function createMockSource({ user = 'mara', now = Date.now(), uploadStepMs }: MockOptions = {}): ConsoleSource {
  const session = mockSession(user, now);
  const me = session.user;
  const full = session.platformAdmin;
  // What a real source does on the server: a customer never receives the platform's insides.
  const visibleItem = (item: BallItem) => full || item.projectIds.some((id) => id !== PLATFORM);
  const items = ballItems(now).filter(visibleItem);
  /** Like a server, the mock refuses what the session may not read; the screens never ask for it. */
  const refuse = (what: string) => Promise.reject(new Error(`Kein Zugriff: ${what}`));
  const insidePlatform = (projectId: string) => projectId === PLATFORM && !full;
  const channelList = channels().flatMap((c) => directFor(c, me) ?? []);
  const allMessages = messages(now);
  const ownDirect = new Set(channels().filter((c) => c.kind === 'direct' && c.members.some((m) => m.id === me.id)).map((c) => c.id));
  const base = allMessages.filter((m) => {
    // Customers see only the platform's status lines; nobody reads another person's direct chats.
    if (m.channelId === PLATFORM && !full) return m.kind === 'event';
    if (m.channelId.startsWith('dm-')) return ownDirect.has(m.channelId);
    return true;
  });
  const projectList = projects(now);
  const draftList = drafts();
  const costs: CostSummary = { monthToDate: 1084, forecast: 1610, budget: 2500, currency: 'EUR' };

  /** Closed items, with the choice that closed them. */
  const closed = new Map<string, string | undefined>();
  /** Answers to messages, review remarks and suggestions. */
  const responses = new Map<string, string>();
  const added: Message[] = [];
  const replies = new Map<string, Reply[]>();
  /** Pull requests opened by "Für alle freigeben", by item. */
  const shares = new Map<string, ShareRequest>();
  let nextPr = 143;
  let counter = 0;
  const stamp = () => new Date(now + ++counter * 1000).toISOString();

  const itemFor = (messageId: string): BallItem | undefined => items.find((item) => item.anchor?.messageId === messageId);
  const reply = (messageId: string, author: Reply['author'], text: string) => {
    replies.set(messageId, [...(replies.get(messageId) ?? []), { id: `reply-${++counter}`, author, at: stamp(), text }]);
  };
  const choiceLabel = (messageId: string, choice: string): string | undefined => {
    const message = [...base, ...added].find((m) => m.id === messageId);
    return message?.kind === 'comment' ? message.choices?.find((c) => c.id === choice)?.label : undefined;
  };

  /** Records an answer; answering a question in the doc also replies in its thread. */
  const answer = (targetId: string, response: string) => {
    responses.set(targetId, response);
    if (targetId === 'm-cve-mara-b2b') responses.set(CVE, response);
    const label = choiceLabel(targetId, response);
    if (label !== undefined) {
      reply(targetId, me, `${label}.`);
      reply(targetId, people.dev, `Steht als Änderung im Doc: „über 5.000 € ${label.toLowerCase()}“.`);
    }
  };
  const takeBack = (targetId: string) => {
    responses.delete(targetId);
    if (targetId === 'm-cve-mara-b2b') responses.delete(CVE);
    replies.delete(targetId);
  };

  const withState = (message: Message): Message => {
    const extra = replies.get(message.id) ?? [];
    const thread = message.thread || extra.length > 0 ? { ...message.thread, replies: [...(message.thread?.replies ?? []), ...extra] } : undefined;
    const response = message.kind === 'security' ? responses.get(CVE) : responses.get(message.id);
    let next: Message = { ...message, ...(thread ? { thread } : {}), ...(response !== undefined ? { response } : {}) };
    if (next.kind === 'security' && response !== undefined) {
      next = { ...next, state: { text: CVE_STATE[response] ?? response, tone: 'agent' } };
    }
    if (next.kind === 'review') {
      next = { ...next, comments: next.comments.map((c) => (responses.has(c.id) ? { ...c, response: responses.get(c.id) } : c)) };
    }
    if (next.kind === 'transcript') {
      next = { ...next, suggestions: next.suggestions.map((s) => (responses.has(s.id) ? { ...s, response: responses.get(s.id) } : s)) };
    }
    return next;
  };

  const { ago, inMinutes } = clock(now);
  const { mara, jonas, lea, kai, dev, ops, review } = people;
  const memberList: Member[] = [
    { actor: mara, role: 'owner', lastActive: ago(2) },
    { actor: kai, role: 'admin', grantedBy: mara, lastActive: ago(64 * 24 * 60), hint: 'Admin-Rechte seit 64 T ungenutzt' },
    { actor: jonas, role: 'entwickler', grantedBy: mara, lastActive: ago(20), elevation: 'Admin prod im Shop, noch 1:40 h' },
    { actor: lea, role: 'lesen', grantedBy: mara, lastActive: ago(3 * 24 * 60) },
    { actor: dev, role: null, lastActive: ago(1) },
    { actor: ops, role: null, lastActive: ago(4) },
    { actor: review, role: null, lastActive: ago(30) },
  ];
  const noticeList: Notice[] = [
    {
      id: 'n-wartung',
      title: 'Wartung Do 06:00',
      detail: 'Plattform-Update, je App etwa 1 min Neustart. Kein Handeln nötig.',
      at: inMinutes(2 * 24 * 60),
      tone: 'warn',
    },
    { id: 'n-letzte', title: 'Letzte Wartung ohne Ausfall', detail: 'Netzwerk-Update auf allen Clustern.', at: ago(5 * 24 * 60), tone: 'ok' },
  ];

  const glance = (): Glance => {
    const runs: Glance['agents'] = [
      { id: 'r-import', agent: dev, task: 'baut den Preislisten-Import', projectId: 'mara-b2b', state: 'working', anchor: { channelId: 'mara-b2b' } },
      { id: 'r-undici', agent: ops, task: 'behebt CVE-2026-28114', projectId: 'shop', state: 'working', anchor: { channelId: 'shop' } },
      { id: 'r-backup', agent: ops, task: 'testet das Backup', projectId: 'lager', state: 'working', anchor: { channelId: 'lager' } },
      { id: 'r-worker', agent: ops, task: 'beobachtet worker-2', projectId: PLATFORM, state: 'working', anchor: { channelId: PLATFORM, messageId: 'm-node' } },
      { id: 'r-netto', agent: dev, task: 'wartet auf Netto oder brutto', projectId: 'mara-b2b', state: 'waiting', anchor: { channelId: 'mara-b2b', messageId: 'm-netto' } },
    ];
    const alerts = allMessages.flatMap((m) =>
      m.kind === 'alert' && !(m.channelId === PLATFORM && !full) && !responses.has(m.id)
        ? [{ id: m.id, title: m.title, projectId: m.channelId, health: m.severity, anchor: { channelId: m.channelId, messageId: m.id } }]
        : [],
    );
    return {
      deploys: { today: 12, failed: 0 },
      agents: runs.filter((r) => full || r.projectId !== PLATFORM),
      alerts,
      hints: { secrets: 1, access: memberList.filter((m) => m.hint !== undefined).length },
    };
  };

  const filesApi = createMockFilesApi(session, now);

  return {
    files: filesApi,
    uploader: mockUploader(filesApi, uploadStepMs),
    session: async () => session,
    me: async () => me,
    members: async () => memberList,
    glance: async () => glance(),
    notices: async () => noticeList,
    costs: async () => (can(session, 'costs.view') ? costs : refuse('Kosten')),
    ball: async () => items.filter((item) => !closed.has(item.id)),
    act: async (itemId, action, choice) => {
      const item = items.find((i) => i.id === itemId);
      closed.set(itemId, choice);
      const messageId = item?.anchor?.messageId;
      if (action === 'choose' && choice !== undefined && messageId !== undefined) answer(messageId, choice);
      if (action === 'issue' && messageId !== undefined) responses.set(messageId, 'issue');
    },
    reopen: async (itemId) => {
      const item = items.find((i) => i.id === itemId);
      closed.delete(itemId);
      const messageId = item?.anchor?.messageId;
      if (messageId !== undefined) takeBack(messageId);
    },
    channels: async () => channelList,
    messages: async (channelId) =>
      [...base, ...added]
        .filter((m) => m.channelId === channelId)
        .sort((a, b) => a.at.localeCompare(b.at))
        .map(withState),
    respond: async (targetId, response) => {
      const item = itemFor(targetId);
      if (response === null) {
        takeBack(targetId);
        if (item) closed.delete(item.id);
        return;
      }
      answer(targetId, response);
      if (item) closed.set(item.id, response);
    },
    send: async (channelId, out) => {
      const author = out.as === 'agent' ? people.dev : me;
      if (out.replyTo !== undefined) {
        reply(out.replyTo, author, out.text);
        return;
      }
      added.push({
        id: `sent-${++counter}`,
        channelId,
        author,
        at: stamp(),
        kind: 'text',
        text: out.text,
        ...(out.sources ? { sources: out.sources } : {}),
        ...(out.aiAssisted ? { aiAssisted: true } : {}),
        ...(out.as === 'agent' ? { onBehalfOf: me } : {}),
      });
      // Answering a mention settles it.
      for (const item of items) if (item.actions.includes('draft') && item.anchor?.channelId === channelId) closed.set(item.id, undefined);
    },
    draft: async (channelId) => draftList[channelId] ?? { by: people.dev, text: GENERIC_DRAFT, sources: [] },
    projects: async () => projectList,
    project: async (id) => projectList.find((p) => p.id === id),
    versions: async (projectId) => (insidePlatform(projectId) ? refuse('Plattform') : versions(projectId)),
    overview: async (projectId) => (insidePlatform(projectId) ? refuse('Plattform') : overview(projectId)),
    monitoring: async (projectId) => {
      if (insidePlatform(projectId)) return refuse('Plattform');
      const project = projectList.find((p) => p.id === projectId);
      const channelId = project?.channelId ?? projectId;
      const live: AlertEntry[] = base
        .filter((m) => m.channelId === channelId && m.kind === 'alert')
        .map(withState)
        .flatMap((m) =>
          m.kind === 'alert'
            ? [
                {
                  id: m.id,
                  title: m.title,
                  detail: m.detail,
                  health: m.severity,
                  open: true,
                  ...(m.response !== undefined ? { response: m.response } : {}),
                  anchor: { channelId, messageId: m.id },
                },
              ]
            : [],
        );
      return {
        env: 'prod',
        metrics: [...(project?.metrics ?? []), ...(ALERT_METRICS[projectId] ?? [])],
        alerts: [...live, ...(PAST_ALERTS[projectId] ?? [])],
        links: [
          { label: 'Logs', url: `https://grafana.loop.test/logs?project=${projectId}`, title: 'Logs in Grafana' },
          { label: 'Traces', url: `https://grafana.loop.test/traces?project=${projectId}`, title: 'Traces in Grafana' },
        ],
      };
    },
    security: async (projectId) => {
      if (insidePlatform(projectId)) return refuse('Plattform');
      const found = security(projectId, now);
      // Secrets are metadata, and still only for roles that may see them.
      const report = can(session, 'secrets.view') ? found : { ...found, secrets: [] };
      const decided = responses.get(CVE);
      if (decided === undefined) return report;
      return {
        ...report,
        findings: report.findings.map((f) => (f.id === CVE ? { ...f, state: { text: CVE_STATE[decided] ?? decided, tone: 'agent' as const } } : f)),
      };
    },
    doc: async (projectId, version) => {
      if (insidePlatform(projectId)) return refuse('Plattform');
      const page = doc(projectId, version, now);
      if (page === undefined) return undefined;
      // A decided tracked change becomes plain text: the inserted one if accepted, the removed one if not.
      const resolve = (run: DocRun): DocRun[] => {
        if ('ins' in run) {
          const r = responses.get(run.changeId);
          return r === undefined ? [run] : r === 'accept' ? [{ text: run.ins }] : [];
        }
        if ('del' in run) {
          const r = responses.get(run.changeId);
          return r === undefined ? [run] : r === 'reject' ? [{ text: run.del }] : [];
        }
        return [run];
      };
      return {
        ...page,
        blocks: page.blocks.map((b) => ({ ...b, runs: b.runs.flatMap(resolve) })),
        comments: page.comments.map((c) => (responses.has(c.id) ? { ...c, response: responses.get(c.id) } : c)),
      };
    },
    docs: async (projectId) => insidePlatform(projectId) ? refuse('Plattform') : docItems(projectId, now).map((item) => {
      const share = shares.get(item.id);
      return share === undefined ? item : { ...item, share };
    }),
    shareWithAll: async (projectId, itemId) => {
      if (!can(session, 'write')) return refuse('Freigeben');
      const item = docItems(projectId, now).find((i) => i.id === itemId);
      if (item === undefined || item.visibility.kind === 'all' || item.share !== undefined || shares.has(itemId)) return;
      const number = nextPr++;
      // A video's PR adds its manifest (item.path); the file stays in object storage.
      shares.set(itemId, { number, url: `https://git.loop.test/${projectId}/pulls/${number}`, state: 'open', path: item.path });
    },
    architecture: async (projectId, version) => (insidePlatform(projectId) ? refuse('Plattform') : architecture(projectId, version)),
  };
}
