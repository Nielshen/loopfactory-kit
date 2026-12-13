/**
 * Fictitious data for the console round 5 screens. Every person, company
 * and domain here is made up; domains use the reserved `.test` TLD.
 */
import type {
  Actor,
  AgentStatus,
  App,
  BallItem,
  ConsoleSource,
  CostSummary,
  DigestEntry,
  Environment,
  Version,
} from './contracts';

const human = (id: string, name: string): Actor => ({
  id,
  kind: 'human',
  name,
  initials: name
    .split(' ')
    .map((part) => part.charAt(0))
    .join(''),
});
const agent = (id: string, initials: string): Actor => ({ id, kind: 'agent', name: id, initials });

export const people = {
  mara: human('mara', 'Mara Lindqvist'),
  jonas: human('jonas', 'Jonas Falk'),
  lea: human('lea', 'Lea Kranz'),
  dev: agent('dev-agent', 'DA'),
  ops: agent('ops-agent', 'OA'),
  protocol: agent('protokoll-agent', 'PA'),
  platform: agent('loopfactory', 'LF'),
} as const;

const MIN = 60_000;

/** Builds the mock data with times relative to `now`. */
export function mockData(now: number) {
  const ago = (minutes: number) => new Date(now - minutes * MIN).toISOString();
  const inMinutes = (minutes: number) => new Date(now + minutes * MIN).toISOString();
  const { mara, jonas, lea, dev, ops, protocol, platform } = people;

  const ball: BallItem[] = [
    {
      id: 'b1',
      appId: 'shop',
      title: 'Rückgabefrist 30 Tage ist fertig',
      tag: { text: 'Freigabe', tone: 'warn', title: 'Wartet auf deine Freigabe' },
      from: dev,
      holder: mara,
      at: ago(12),
      unread: true,
      summary:
        'Der dev-agent hat die Rückgabefrist von 14 auf 30 Tage verlängert, Texte und E-Mails angepasst und ein Demo-Video aufgenommen. Die Sandbox zeigt den Stand des PR.',
      primary: 'Freigeben',
      detail: {
        kind: 'change',
        pr: 118,
        sha: 'a3f9c21',
        ci: { passed: 42, total: 42 },
        sandbox: { url: 'https://pr-118.shop.loop.test', expiresAt: inMinutes(300) },
        demo: { duration: '0:48' },
      },
    },
    {
      id: 'b2',
      appId: 'crm',
      title: 'crm will „Kunden“ in die Navigation und ein Widget auf Home',
      tag: { text: 'Erweiterung', tone: 'info', title: 'Eine App erweitert die Konsole' },
      from: platform,
      holder: mara,
      at: ago(60),
      unread: false,
      summary: 'Die App crm möchte einen Eintrag „Kunden“ in der Navigation und das Widget „Neue Leads“ auf Home.',
      primary: 'Freigeben',
      detail: {
        kind: 'extension',
        contributes: ['Navigation · Kunden', 'Widget · Neue Leads'],
        permissions: 'Rechte: nur lesen',
      },
    },
    {
      id: 'b3',
      appId: null,
      title: '3 Rechte seit 60 Tagen ungenutzt',
      tag: { text: 'Zugriffsprüfung', tone: 'warn', title: 'Quartalsweise Prüfung' },
      from: ops,
      holder: mara,
      at: ago(95),
      unread: false,
      summary: 'Die quartalsweise Zugriffsprüfung fand drei Rechte, die seit mehr als 60 Tagen niemand genutzt hat.',
      primary: 'Alle reduzieren',
      detail: {
        kind: 'access-review',
        grants: [
          { actor: jonas, right: 'Admin prod', lastUsedAt: ago(74 * 24 * 60) },
          { actor: ops, right: 'Secrets lager', lastUsedAt: ago(63 * 24 * 60) },
          { actor: lea, right: 'Kosten bearbeiten', lastUsedAt: null },
        ],
      },
    },
    {
      id: 'b4',
      appId: 'lager',
      title: 'Anruf in #lager-sync: 4 Vorschläge',
      tag: { text: 'Transkript', tone: 'agent', title: 'Aus dem Transkript eines Anrufs' },
      from: protocol,
      holder: mara,
      at: ago(140),
      unread: false,
      summary: 'Aus dem Anruf in #lager-sync schlägt der protokoll-agent eine Aufgabe, eine ADR, ein Todo und eine Antwort vor.',
      primary: 'Im Chat prüfen',
      detail: { kind: 'transcript', suggestions: ['Aufgabe', 'ADR', 'Todo', 'Antwort'] },
    },
    {
      id: 'b5',
      appId: 'shop',
      title: 'Versandkosten nach PLZ staffeln',
      tag: { text: 'Aufgabe', tone: 'neutral' },
      from: lea,
      holder: dev,
      doing: 'baut',
      live: true,
      at: ago(3),
      unread: false,
      summary: 'Der dev-agent baut die Staffel nach Postleitzahl; Lea testet in ihrer Sandbox mit.',
    },
    {
      id: 'b6',
      appId: 'lager',
      title: 'ADR 0012: Lagerbestand als Ereignisse',
      tag: { text: 'ADR', tone: 'neutral' },
      from: dev,
      holder: jonas,
      doing: 'Review',
      at: ago(60),
      unread: false,
      summary: 'Jonas prüft den Vorschlag, den Lagerbestand als Folge von Ereignissen zu speichern.',
    },
    {
      id: 'b7',
      appId: 'shop',
      title: 'Konflikt in docs/rueckgabe.md',
      tag: { text: 'Konflikt', tone: 'bad' },
      from: dev,
      holder: lea,
      doing: 'löst',
      at: ago(120),
      unread: false,
      summary: 'Zwei Fassungen ändern denselben Absatz; Lea führt sie zusammen.',
    },
    {
      id: 'b8',
      appId: 'crm',
      title: 'Import der Altkontakte prüfen',
      tag: { text: 'Aufgabe', tone: 'neutral' },
      from: jonas,
      holder: ops,
      doing: 'wartet auf CI',
      at: ago(26 * 60),
      unread: false,
      summary: 'Der ops-agent wartet, bis die CI den Import der Altkontakte geprüft hat.',
    },
  ];

  const digest: DigestEntry[] = [
    { id: 'd1', text: 'shop v2.14 live', title: 'shop prod: v2.14 ausgerollt', health: 'ok' },
    { id: 'd2', text: 'Backups 6/6', title: 'Nächtliche Backups aller Apps', health: 'ok' },
    { id: 'd3', text: 'Secret läuft ab', title: '1 Secret läuft in 9 Tagen ab', health: 'warn' },
    { id: 'd4', text: '3 Sandboxen enden heute', title: '3 Sandboxen laufen heute ab', health: 'off' },
  ];

  const agents: AgentStatus[] = [
    { agent: dev, where: 'shop #121', working: true, state: 'arbeitet' },
    { agent: ops, where: 'lager prod', working: true, state: 'beobachtet Deploy' },
    { agent: protocol, where: 'ruht', working: false, state: 'ruht' },
  ];

  const costs: CostSummary = { monthToDate: 1284, forecast: 1910, budget: 2500, currency: 'EUR' };

  const env = (e: Environment) => e;
  const simpleEnvs = (id: string, devSha: string, prodTag: string, behind: number, prodHealth: Environment['health']) => [
    env({
      id: `${id}-dev`,
      kind: 'dev',
      health: 'ok',
      url: `https://dev.${id}.loop.test`,
      commit: { sha: devSha, dirty: false },
      title: 'Letzter Stand von main',
      ref: 'main',
      deployedAt: ago(90),
      deployedBy: ops,
      behindDev: 0,
    }),
    env({
      id: `${id}-prod`,
      kind: 'prod',
      health: prodHealth,
      url: `https://${id}.nordwerk.test`,
      commit: { sha: `${devSha.slice(0, 3)}0f1e`, dirty: false },
      title: `${prodTag} · Stand der letzten Freigabe`,
      ref: prodTag,
      deployedAt: ago(3 * 24 * 60),
      deployedBy: ops,
      behindDev: behind,
    }),
  ];
  const metrics = (orders: string) => [
    { label: 'p95', title: 'Antwortzeit p95', value: '280 ms', series: [0.5, 0.6, 0.45, 0.7, 0.55] },
    { label: 'Fehler', title: 'Fehlerquote', value: '0,1 %', series: [0.2, 0.15, 0.25, 0.15, 0.18] },
    { label: 'Bestellungen', title: 'Bestellungen heute', value: orders, series: [0.4, 0.65, 0.8, 0.6, 0.9] },
  ];

  const apps: App[] = [
    {
      id: 'shop',
      name: 'shop',
      health: 'ok',
      healthText: 'Gesund · alle Checks grün',
      links: [
        { label: 'Website', url: 'https://shop.nordwerk.test', title: 'Öffentliche Website von shop' },
        { label: 'Portal', url: 'https://konto.shop.nordwerk.test', title: 'Kundenkonto im Shop' },
      ],
      environments: [
        {
          id: 'shop-pr-118',
          kind: 'sandbox',
          health: 'ok',
          url: 'https://pr-118.shop.loop.test',
          commit: { sha: 'a3f9c21', dirty: false },
          title: 'Rückgabefrist 30 Tage',
          ref: 'feat/rueckgabe-30-tage',
          deployedAt: ago(12),
          deployedBy: dev,
          expiresAt: inMinutes(300),
          behindDev: 1,
        },
        {
          id: 'shop-lk-plz',
          kind: 'sandbox',
          health: 'ok',
          url: 'https://lk-plz.shop.loop.test',
          commit: { sha: 'e81b0d4', dirty: true },
          title: 'Versand nach PLZ staffeln',
          ref: 'fix/versand-plz',
          deployedAt: ago(3),
          deployedBy: lea,
          expiresAt: inMinutes(45),
          behindDev: 0,
        },
        {
          id: 'shop-dev',
          kind: 'dev',
          health: 'ok',
          url: 'https://dev.shop.loop.test',
          commit: { sha: '7c2e9aa', dirty: false },
          title: 'Versandlabel als PDF',
          ref: 'main',
          deployedAt: ago(40),
          deployedBy: ops,
          behindDev: 0,
        },
        {
          id: 'shop-prod',
          kind: 'prod',
          health: 'ok',
          url: 'https://shop.nordwerk.test',
          commit: { sha: '4b11f07', dirty: false },
          title: 'v2.14 · Gutschein im Warenkorb',
          ref: 'v2.14',
          deployedAt: ago(2 * 24 * 60),
          deployedBy: ops,
          behindDev: 3,
        },
      ],
      metrics: metrics('132'),
    },
    {
      id: 'lager',
      name: 'lager',
      health: 'bad',
      healthText: '47 doppelte Buchungen',
      links: [{ label: 'Portal', url: 'https://lieferanten.nordwerk.test', title: 'Lieferantenportal' }],
      environments: simpleEnvs('lager', 'e40d2b1', 'v1.8', 0, 'bad'),
      metrics: metrics('–'),
    },
    {
      id: 'crm',
      name: 'crm',
      health: 'ok',
      healthText: 'Gesund',
      links: [{ label: 'Portal', url: 'https://kunden.nordwerk.test', title: 'Kundenportal' }],
      extension: 'Erweiterung',
      environments: [
        {
          id: 'crm-import',
          kind: 'sandbox',
          health: 'ok',
          url: 'https://import.crm.loop.test',
          commit: { sha: '5d0c8e2', dirty: false },
          title: 'Import der Altkontakte',
          ref: 'feat/altkontakte',
          deployedAt: ago(30),
          deployedBy: ops,
          expiresAt: inMinutes(240),
          behindDev: 0,
        },
        ...simpleEnvs('crm', '91af3c0', 'v3.2', 0, 'ok'),
      ],
      metrics: metrics('–'),
    },
    {
      id: 'website',
      name: 'website',
      health: 'ok',
      healthText: 'Gesund',
      links: [{ label: 'Website', url: 'https://nordwerk.test', title: 'nordwerk.test' }],
      environments: simpleEnvs('website', '2d77e15', 'v5.0', 0, 'ok'),
      metrics: metrics('–'),
    },
    {
      id: 'buchhaltung',
      name: 'buchhaltung',
      health: 'warn',
      healthText: 'Backup verspätet',
      links: [],
      environments: simpleEnvs('buchhaltung', 'c08e4f2', 'v0.9', 1, 'ok'),
      metrics: metrics('–'),
    },
  ];

  const versions: Version[] = [
    { name: 'main', protected: true, ahead: 0, author: platform },
    { name: 'feat/rueckgabe-30-tage', protected: false, ahead: 4, author: dev },
    { name: 'fix/versand-plz', protected: false, ahead: 1, author: lea },
    { name: 'docs/adr-0012', protected: false, ahead: 2, author: jonas },
    { name: 'feat/gutscheine', protected: false, ahead: 7, author: dev },
  ];

  return { me: mara, ball, digest, agents, costs, apps, versions };
}

/** A `ConsoleSource` over the mock data; actions change it in memory. */
export function createMockSource(now: number = Date.now()): ConsoleSource {
  const data = mockData(now);
  const closed = new Set<string>();
  return {
    me: async () => data.me,
    ball: async () => data.ball.filter((item) => !closed.has(item.id)),
    digest: async () => data.digest,
    agents: async () => data.agents,
    costs: async () => data.costs,
    apps: async () => data.apps,
    app: async (id) => data.apps.find((a) => a.id === id),
    versions: async (appId) => (appId === 'shop' ? data.versions : data.versions.slice(0, 1)),
    act: async (itemId) => {
      closed.add(itemId);
    },
    reopen: async (itemId) => {
      closed.delete(itemId);
    },
  };
}
